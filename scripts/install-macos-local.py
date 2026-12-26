#!/usr/bin/env python3
"""Verify a local native or portable build; --apply atomically replaces the app.
No downloads, runtime relocation, security-policy changes, or app termination.
"""
import argparse
import ctypes
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
IDENTITY = 'studio.voltfigure.native'
APP_NAME = 'Nexo.app'
BUILT_APP = 'build/macos/Nexo.app'
SEAL = {'Contents/MacOS/Nexo', 'Contents/_CodeSignature/CodeResources'}


def digest(file):
    h = hashlib.sha256()
    with file.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def files(bundle):
    result = {}
    for item in sorted(bundle.rglob('*')):
        if item.is_symlink():
            if not item.resolve().is_relative_to(bundle.resolve()):
                raise RuntimeError('External symlink in application bundle: ' + str(item))
            target=os.readlink(item)
            result[str(item.relative_to(bundle))]={'symlink':target,'bytes':len(target.encode()),'sha256':hashlib.sha256(target.encode()).hexdigest()}
            continue
        if item.is_file():
            result[str(item.relative_to(bundle))] = {'bytes': item.stat().st_size, 'sha256': digest(item)}
    return result


def info(bundle):
    value = plistlib.loads((bundle / 'Contents/Info.plist').read_bytes())
    if value.get('CFBundleIdentifier') != IDENTITY or value.get('CFBundleExecutable') not in {'Nexo', 'VoltFigure'}:
        raise RuntimeError('Refusing an unrelated application bundle: ' + str(bundle))
    return value


def verify_signature(bundle):
    subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(bundle)], check=True)


def activate_local_stage(source, apply):
    """Exchange a locally compiled update with its installed predecessor."""
    version = json.loads((ROOT/'package.json').read_text())['version']
    target = Path('/Applications') / APP_NAME
    if (not target.is_dir() or target.is_symlink() or source != source.resolve()
            or source.name != APP_NAME or source.parent.parent != target.parent
            or not source.parent.name.startswith(f'.Nexo-install-{version}-')):
        raise ValueError('Choose the Nexo bundle in the application update staging directory.')
    if info(source)['CFBundleShortVersionString'] != version:
        raise ValueError('Staged version differs from the source version.')
    previous = info(target)['CFBundleShortVersionString']
    if tuple(map(int, previous.split('.'))) > tuple(map(int, version.split('.'))):
        raise ValueError('The installed application is newer.')
    for bundle in (source, target):
        verify_signature(bundle)
        project = (bundle/'Contents/Resources/project-root.txt').read_text().strip()
        if not Path(project).samefile(ROOT):
            raise ValueError('Different Nexo source workspace.')
    resource = 'Contents/Resources/data-root.txt'
    if (source/resource).read_bytes() != (target/resource).read_bytes() or not Path((target/resource).read_text().strip()).is_dir():
        raise ValueError('The data location does not match the installed workspace.')
    requirement = subprocess.check_output(['/usr/bin/codesign', '-d', '-r-', str(target)],
                                          stderr=subprocess.STDOUT, text=True)
    anchor = next(line.removeprefix('designated => ') for line in requirement.splitlines() if line.startswith('designated => '))
    if 'anchor apple' not in anchor:
        raise ValueError('The installed app must have an Apple-issued signing identity.')
    subprocess.run(['/usr/bin/codesign', '--verify', '-R=' + anchor, str(source)], check=True)
    attributes = subprocess.check_output(['/usr/bin/xattr', str(source)], text=True).splitlines()
    if 'com.apple.quarantine' in attributes:
        subprocess.run(['/usr/sbin/spctl', '--assess', '--type', 'execute', str(source)], check=True)
    result = {'version': version, 'previousVersion': previous, 'path': str(target), 'signatureVerified': True,
              'workspaceMatched': True, 'activated': False}
    if apply:
        reject_running(target)
        swap = ctypes.CDLL(None, use_errno=True).renamex_np
        swap.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        def exchange():
            if swap(os.fsencode(source), os.fsencode(target), 2):
                err = ctypes.get_errno()
                raise OSError(err, os.strerror(err))
        exchange()
        try:
            verify_signature(target)
        except BaseException:
            exchange()
            raise
        result.update(activated=True, previousBundle=str(source))
    return result


def sign_bundle(bundle):
    """Sign copied Mach-O dependencies first, then the enclosing local app."""
    magic={b'\xcf\xfa\xed\xfe',b'\xce\xfa\xed\xfe',b'\xca\xfe\xba\xbe',b'\xca\xfe\xba\xbf'}
    native=[]
    for file in bundle.rglob('*'):
        if file.is_file() and not file.is_symlink():
            with file.open('rb') as stream:
                if stream.read(4) in magic:native.append(file)
    for file in native:
        # codesign treats the app's main executable as its enclosing bundle.
        # Seal it only after nested runtime code, through the final app command.
        if file==bundle/'Contents/MacOS/Nexo':continue
        result=subprocess.run(['/usr/bin/codesign','--force','--sign','-',str(file)],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True)
        if result.returncode:raise RuntimeError('Nested code signing failed: '+str(file)+'\n'+result.stderr[:4000])
    subprocess.run(['/usr/bin/codesign','--force','--sign','-',str(bundle)],check=True)
    return {str(file.relative_to(bundle)) for file in native}|SEAL


def validate_signing_changes(before,after,allowed):
    if set(before)!=set(after) or any(before[p]!=after[p] for p in before if p not in allowed):
        raise RuntimeError("Signing changed an unexpected resource.")

def reject_running(target):
    # Read only, never quit or kill the user application.
    if not target.exists():
        return
    executable = str(target / 'Contents/MacOS' / info(target)['CFBundleExecutable'])
    commands = subprocess.check_output(['ps', '-axo', 'command='], text=True).splitlines()
    if any(line.strip() == executable or line.strip().startswith(executable + ' ') for line in commands):
        raise RuntimeError('Please quit Nexo before replacing its bundle.')


def promote(stage, target, backup, verify):
    """Rollback if verification fails after the atomic directory swap."""
    if backup.exists():
        raise RuntimeError('Previous update backup exists; inspect it before continuing: ' + str(backup))
    had_previous = target.exists()
    if had_previous:
        target.rename(backup)
    try:
        stage.rename(target)
        verify(target)
    except BaseException:
        if target.exists():
            target.rename(stage)
        if had_previous:
            backup.rename(target)
        raise
    # Retain backup until all caller checks succeed. Caller owns final cleanup.
    return had_previous


def metadata_probe(executable, reference):
    # During assembly, macOS may block an executable inside an unsealed .app.
    # Probe the byte-identical audited development runtime when it is available.
    if reference.is_file() and os.access(reference, os.X_OK) and digest(reference) == digest(executable):
        return reference
    return executable


def preflight(root=ROOT, source=None):
    version = json.loads((root / 'package.json').read_text())['version']
    source = source or root / BUILT_APP
    if info(source)['CFBundleShortVersionString'] != version:
        raise RuntimeError('Source bundle does not match package.json; build first.')
    portable=source/'Contents/Resources/voltfigure-core'
    if portable.is_dir():
        project=str(portable)
        if (source/'Contents/Resources/data-root.txt').exists():raise RuntimeError('Pristine portable source must not contain a local data-root override.')
        node=portable/'runtime/darwin-arm64/node/bin/node'
        python=portable/'runtime/darwin-arm64/python/bin/python3'
    else:
        project = (source / 'Contents/Resources/project-root.txt').read_text().strip()
        if Path(project).resolve() != root.resolve():
            raise RuntimeError('Built project-root does not point at this source checkout.')
        node_candidates = [os.environ.get('VOLTF_NODE'), str(root / 'runtime/darwin-arm64/node/bin/node'), '/opt/homebrew/bin/node', '/usr/local/bin/node']
        node = next((Path(p) for p in node_candidates if p and os.access(p, os.X_OK)), None)
        python = Path(os.environ.get('VOLTF_PYTHON') or str(root / 'work/.venv/bin/python'))
    if node is None or not os.access(node,os.X_OK) or not os.access(python, os.X_OK):
        raise RuntimeError('Required Node/Python runtime is missing; no dependency will be automatically installed.')
    node_probe=metadata_probe(node,root/'runtime/darwin-arm64/node/bin/node') if portable.is_dir() else node
    python_probe=metadata_probe(python,root/'runtime/darwin-arm64/python/bin/python3') if portable.is_dir() else python
    node_version = subprocess.check_output([str(node_probe), '--version'], text=True, timeout=10).strip()
    if int(node_version.lstrip('v').split('.')[0]) < 22:
        raise RuntimeError('Node >= 22 is required.')
    # Runtime metadata only. Never read credentials or native-data.
    python_info = json.loads(subprocess.check_output([str(python_probe), '-I', '-B', '-c', 'import json,sys;print(json.dumps({"version":sys.version.split()[0],"executable":sys.executable,"basePrefix":sys.base_prefix}))'], text=True, timeout=10))
    return {'version': version, 'source': str(source), 'projectRoot': project,
            'runtime': {'node': str(node), 'nodeRealPath': str(node.resolve()), 'nodeVersion': node_version,
                        'python': str(python), 'pythonRealPath': str(python.resolve()), **python_info},
            'distribution': 'portable local arm64 app; not notarized' if portable.is_dir() else 'project-dependent local installation; not a standalone redistributable',
            'portable':portable.is_dir(),
            'files': files(source)}


def recovery_path(root, name, version):
    path=(root/name).resolve()
    if not path.is_relative_to(root.resolve()) or not any(path.is_relative_to((root/f'{base}/v{version}').resolve()) for base in ['build','outputs']):
        raise RuntimeError('Recovery path is outside the recorded release: '+str(name))
    return path


def verify_portable_recovery(root,target,record):
    version=info(target)['CFBundleShortVersionString']
    if record.get('version',version)!=version:raise RuntimeError('Recovery version mismatch')
    archive=recovery_path(root,record['archive'],version)
    receipt=recovery_path(root,record['installManifest'],version)
    if digest(archive)!=record['sha256']:raise RuntimeError('Portable recovery archive hash mismatch')
    if digest(receipt)!=record['installManifestSHA256']:raise RuntimeError('Portable installation manifest hash mismatch')
    saved=json.loads(receipt.read_text())
    if saved.get('version')!=version or not saved.get('portable') or not saved.get('signatureVerified'):raise RuntimeError('Portable recovery installation manifest is invalid')
    installed=files(target)
    if installed!=saved['files']:raise RuntimeError('Installed bundle differs from its recorded portable installation')
    verify_signature(target)
    original=saved['sourceFiles']
    baseline=dict(original)
    override='Contents/Resources/data-root.txt'
    if override in installed:baseline[override]=installed[override]
    validate_signing_changes(baseline,installed,set(saved['signedCodeFiles']))
    archive_app = APP_NAME if info(target)['CFBundleExecutable']=='Nexo' else 'Research Assistant.app'
    with zipfile.ZipFile(archive) as zipped:
        if zipped.testzip() is not None:raise RuntimeError('Portable recovery archive CRC failure')
        expected={archive_app+'/'+rel for rel in original}
        if set(zipped.namelist())!=expected:raise RuntimeError('Portable recovery archive inventory mismatch')
        for rel,metadata in original.items():
            if hashlib.sha256(zipped.read(archive_app+'/'+rel)).hexdigest()!=metadata['sha256']:
                raise RuntimeError('Portable recovery source mismatch: '+rel)
    return {'version':version,'archive':record['archive'],'sha256':record['sha256'],'installManifest':record['installManifest'],'installManifestSHA256':record['installManifestSHA256'],'portable':True,'files':installed}


def capture_portable_recovery(root,target):
    """Freeze exact archive + receipt evidence before a same-version reinstall."""
    version=info(target)['CFBundleShortVersionString']
    receipt=root/f'outputs/v{version}/mac-install.json'
    artifact=json.loads((root/f'outputs/v{version}/portable-archive.json').read_text())
    archive=Path(artifact['archive']).resolve()
    archive.relative_to((root/f'build/v{version}').resolve())
    record={'version':version,'archive':str(archive.relative_to(root)),'sha256':artifact['sha256'],'installManifest':str(receipt.relative_to(root)),'installManifestSHA256':digest(receipt)}
    verify_portable_recovery(root,target,record)
    folder=root/f'build/v{version}/install-recovery'/f"{record['sha256'][:12]}-{record['installManifestSHA256'][:12]}"
    folder.mkdir(parents=True,exist_ok=True)
    held_archive=folder/'pristine.zip';held_receipt=folder/'mac-install.json'
    if not held_archive.exists():os.link(archive,held_archive)
    if not held_receipt.exists():held_receipt.write_bytes(receipt.read_bytes())
    if digest(held_archive)!=record['sha256'] or digest(held_receipt)!=record['installManifestSHA256']:raise RuntimeError('Recovery snapshot changed or is incomplete')
    record.update({'archive':str(held_archive.relative_to(root)),'installManifest':str(held_receipt.relative_to(root)),'capturedAt':datetime.datetime.now(datetime.timezone.utc).isoformat()})
    encoded=json.dumps(record,ensure_ascii=False,indent=2)+'\n'
    index=folder/'recovery.json'
    if index.exists():
        prior=json.loads(index.read_text());record['capturedAt']=prior.get('capturedAt',record['capturedAt']);encoded=json.dumps(record,ensure_ascii=False,indent=2)+'\n'
        if index.read_text()!=encoded:raise RuntimeError('Refusing to replace different immutable recovery evidence')
    else:index.write_text(encoded)
    active=folder.parent/'current.json';active.write_text(encoded)
    return {**record,'index':str(index.relative_to(root)),'indexSHA256':digest(index),'installedSignatureVerified':True,'archiveBytesVerified':True}


def previous_archive(root, target):
    previous = info(target)['CFBundleShortVersionString']
    registry_file = root / 'releases/registry.json'
    registry = json.loads(registry_file.read_text())['versions'] if registry_file.is_file() else {}
    entry = registry.get(previous)
    if entry and entry.get('portableRecovery'):
        return verify_portable_recovery(root,target,entry['portableRecovery'])
    active=root/f'build/v{previous}/install-recovery/current.json'
    if active.is_file():
        return verify_portable_recovery(root,target,json.loads(active.read_text()))
    if not entry:
        raise RuntimeError('Installed version has no registered recovery archive.')
    archive = root / entry['checkpoint']
    if digest(archive) != entry['sha256']:
        raise RuntimeError('Previous recovery archive hash mismatch.')
    installed = files(target)
    with zipfile.ZipFile(archive) as saved:
        if saved.testzip() is not None:
            raise RuntimeError('Previous recovery archive CRC failure.')
        for rel, metadata in installed.items():
            if hashlib.sha256(saved.read(BUILT_APP+'/' + rel)).hexdigest() != metadata['sha256']:
                raise RuntimeError('Installed bundle differs from its recovery archive: ' + rel)
    return {'version': previous, 'archive': entry['checkpoint'], 'files': installed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--prepare-recovery',action='store_true',help='verify and freeze existing portable install/archive evidence before a same-version update')
    parser.add_argument('--apply', action='store_true', help='replace the /Applications bundle after all preflight checks')
    parser.add_argument('--source',type=Path,help='optional portable app source')
    parser.add_argument('--activate-local-stage', type=Path, help='verify a signed local update, preserving the installed workspace')
    parser.add_argument('--data-root',type=Path,help='existing local data directory, stored as a path only in installed copy')
    args = parser.parse_args()
    if args.activate_local_stage:
        print(json.dumps(activate_local_stage(args.activate_local_stage, args.apply), ensure_ascii=False))
        return
    if args.prepare_recovery:
        print(json.dumps(capture_portable_recovery(ROOT,Path('/Applications') / APP_NAME),ensure_ascii=False,indent=2));return
    report = preflight(source=args.source.resolve() if args.source else None)
    if args.data_root and (not args.data_root.is_absolute() or not args.data_root.is_dir()):raise RuntimeError('Data root must be an existing absolute directory.')
    if args.data_root and not report['portable']:raise RuntimeError('Custom data-root is only used by portable bundles.')
    source = Path(report['source'])
    target = Path('/Applications') / APP_NAME
    stage = target.with_name('Nexo.update.app')
    backup = target.with_name('Nexo.previous-update.app')
    report['path'] = str(target)
    report['launchVerified'] = False
    if not args.apply:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return
    reject_running(target)
    if stage.exists() or backup.exists():
        raise RuntimeError('Update stage/backup already exists; inspect before retrying.')
    previous = previous_archive(ROOT, target) if target.exists() else None
    subprocess.run(['/usr/bin/ditto', str(source), str(stage)], check=True)
    # FinderInfo is display metadata, restored by Desktop File Provider. Only
    # remove this attribute on the new installation stage; preserve quarantine,
    # provenance, entitlements and macOS privacy protections.
    attributes = subprocess.check_output(['/usr/bin/xattr', str(stage)], text=True).splitlines()
    if 'com.apple.FinderInfo' in attributes:
        subprocess.run(['/usr/bin/xattr', '-d', 'com.apple.FinderInfo', str(stage)], check=True)
    if args.data_root:
        (stage/'Contents/Resources/data-root.txt').write_text(str(args.data_root)+'\n')
    before = files(stage)
    if {k:v for k,v in before.items() if k!='Contents/Resources/data-root.txt'} != report['files']:
        raise RuntimeError('Staging copy differs from source.')
    signed_code=sign_bundle(stage)
    verify_signature(stage)
    signed = files(stage)
    validate_signing_changes(before,signed,signed_code)
    def verify_target(bundle):
        verify_signature(bundle)
        if files(bundle) != signed:
            raise RuntimeError('Installed bytes differ from the verified staging bundle.')
    # Recheck just before replacement; a newly opened app aborts the update.
    reject_running(target)
    had_previous = promote(stage, target, backup, verify_target)
    # A customized local data-root belongs only to the installed app. Preserve
    # the pristine portable artifact and its separate signature/manifest.
    if not report['portable']:
        for rel in SEAL:
            (source / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(target / rel, source / rel)
        if files(source) != signed:
            raise RuntimeError('Source seal synchronization failed; verified installation and backup are retained.')
    report['localDataRoot']=str(args.data_root) if args.data_root else None
    report['sourceFiles']=report['files']
    report.update({'installedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'files': signed,
                   'signatureVerified': True, 'signedCodeFiles':sorted(signed_code), 'replacedBundle': previous,
                   'userData': 'No native-data, research, credentials or runtime changes'})
    destination = ROOT / ('outputs/v' + report['version']) / 'mac-install.json'
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix('.json.partial')
    temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    temporary.replace(destination)
    if had_previous:
        shutil.rmtree(backup)
    subprocess.run(['/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', '-f', str(target)], check=True)
    # Only a verified, usable installation may replace historical release packages.
    retention=subprocess.run([sys.executable,str(ROOT/'scripts/version-retention.py'),'prune','--apply'],capture_output=True,text=True)
    if retention.returncode:
        print('Historical packages retained; cleanup needs review: '+retention.stderr[-500:],file=sys.stderr)
    print(json.dumps({k: report[k] for k in ['version', 'path', 'signatureVerified', 'distribution']}, ensure_ascii=False))


if __name__ == '__main__':
    main()
