"""Compare a Nexo installer payload with the actual signed candidate without installing it."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile
from xml.etree import ElementTree


def inventory(app):
    entries = {}
    for path in app.rglob('*'):
        name = path.relative_to(app).as_posix()
        if path.is_symlink():
            target = path.readlink()
            if target.is_absolute() or not path.resolve(strict=True).is_relative_to(app):
                raise ValueError(f'Bundle link points outside application: {name}')
            entries[name] = ('link', str(target))
        elif path.is_dir():
            entries[name] = ('directory',)
        elif path.is_file():
            digest = hashlib.sha256()
            with path.open('rb') as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(chunk)
            entries[name] = ('file', digest.hexdigest(), path.stat().st_mode & 0o111)
        else:
            raise ValueError(f'Unexpected entry in application: {name}')
    return entries


def verify(candidate, receipt):
    source = candidate.resolve(strict=True)
    if source.name != 'Nexo.app' or not source.is_dir():
        raise ValueError('Select the Nexo.app from a completed store candidate.')
    release = json.loads((source.parent / 'store-build.json').read_text())
    layout = json.loads((source.parent / 'package-audit.json').read_text())['nativeCodeLayout']
    info = plistlib.loads((source / 'Contents/Info.plist').read_bytes())
    if (info['CFBundleVersion'], info['CFBundleIdentifier']) != (release['build'], release['bundleID']):
        raise ValueError('Candidate Info.plist does not match its build receipt.')
    if not layout or len(layout) != release['verifiedNestedRuntimeCode']:
        raise ValueError('Incomplete runtime inventory.')
    signature = ['/usr/bin/codesign', '--verify', '--deep', '--strict']
    subprocess.run([*signature, source], check=True)
    before = inventory(source)
    with tempfile.TemporaryDirectory(prefix='installer-', dir=receipt.parent) as temp:
        work = Path(temp)
        env = {**os.environ, 'TMPDIR': temp, 'LC_ALL': 'C'}
        installer = source.parent / 'Nexo.pkg' if release['installerBuilt'] else work / 'Nexo-QA.pkg'
        if not release['installerBuilt']:
            subprocess.run(['/usr/bin/productbuild', '--component', source, '/Applications', installer],
                           env=env, check=True, timeout=180)
        status = subprocess.run(['/usr/sbin/pkgutil', '--check-signature', installer], env=env,
                                capture_output=True, text=True, timeout=60)
        if release['installerBuilt']:
            status.check_returncode()
        elif 'no signature' not in (status.stdout + status.stderr).lower():
            raise ValueError('Unexpected status for the unsigned QA package.')
        expanded = work / 'expanded'
        subprocess.run(['/usr/sbin/pkgutil', '--expand-full', installer, expanded], env=env, check=True, timeout=240)
        [component] = expanded.rglob('PackageInfo')
        metadata = ElementTree.parse(component).getroot()
        if metadata.get('install-location') != '/Applications' or metadata.find('scripts') is not None or (component.parent/'Scripts').exists():
            raise ValueError('Unexpected installation location or install scripts.')
        [payload] = (component.parent / 'Payload').iterdir()
        if payload.name != source.name or payload.is_symlink():
            raise ValueError('Unexpected installer payload.')
        subprocess.run([*signature, payload], check=True)
        after = inventory(payload)
        if before != after:
            changed = sorted(key for key in before.keys() | after.keys() if before.get(key) != after.get(key))
            raise ValueError(f'Installer payload differs from candidate: {changed[:12]}')
        for alias, binary in layout.items():
            link, target = payload/'Contents'/alias, payload/'Contents'/binary
            if not link.is_symlink() or not target.is_file() or link.resolve(strict=True) != target:
                raise ValueError(f'Runtime alias changed during packaging: {alias}')
        if inventory(source) != before:
            raise ValueError('Source application changed during verification.')
        counts = Counter(item[0] for item in after.values())
        result = dict(bundleID=info['CFBundleIdentifier'], build=info['CFBundleVersion'],
                      comparedFiles=counts['file'], comparedLinks=counts['link'], runtimeAliases=len(layout),
                      signedInstaller=release['installerBuilt'], installerBytes=installer.stat().st_size,
                      payloadCodeSignatureVerified=True, sourceBundleUnchanged=True, installed=False, uploaded=False)
    with receipt.open('x') as output:
        json.dump(result, output, indent=2)
        output.write('\n')
    print(json.dumps(result))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('receipt', type=Path, help='New receipt inside an existing build directory.')
    args = parser.parse_args()
    verify(args.candidate, args.receipt.absolute())
