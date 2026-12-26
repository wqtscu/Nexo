#!/usr/bin/env python3
"""Prepare offline, synthetic-only QA outside Desktop. Never installs or launches.
Reuse installed portable dependencies or copy the project's audited runtime
for a source-linked development installation.
"""
import argparse
import ctypes
import os
import datetime
import hashlib
import json
from pathlib import Path
import re
import runpy
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
APP = Path('/Applications/Nexo.app')
if not APP.is_dir():
    APP = Path('/Applications/Research Assistant.app')
CORE = APP / 'Contents/Resources/voltfigure-core'
QA_BASE = Path.home() / 'Library/Application Support/Research Assistant QA'
EXCLUDED = {'__pycache__', '.DS_Store', '.git', 'node_modules'}
SOURCE_DIRS = ('app', 'backend', 'resources', 'shared', 'tests', 'macOS/Sources', 'macOS/Tests', 'workflows/official')
TEST_SOURCE_FILES = ('windows/ui/research-space.js', 'scripts/build-ascii-ocean.mjs', 'scripts/launch-macos-isolated-qa.swift',
                     'scripts/build-official-agents.cjs', 'scripts/build-official-workflows.cjs')


# Independent APFS copies share unmodified blocks between QA snapshots.
_clonefile = getattr(ctypes.CDLL(None), 'clonefile', None)


def clone_or_copy(source, target):
    if _clonefile and _clonefile(os.fsencode(source), os.fsencode(target), 0) == 0:
        return target
    return shutil.copy2(source, target)


def safe_destination(path):
    path = path.resolve()
    if not path.is_relative_to(QA_BASE.resolve()) or path == QA_BASE.resolve():
        raise ValueError('QA must stay in the dedicated Application Support directory.')
    for name in ('Desktop', 'Documents', 'Downloads'):
        if path.is_relative_to((Path.home() / name).resolve()):
            raise ValueError('QA must not resolve into a protected folder.')
    return path


def copy_sources(source, target):
    # Reject rather than follow unexpected links into user data or Desktop.
    if source.is_symlink():
        raise ValueError('Source root symlink needs explicit review: ' + str(source))
    for item in source.rglob('*'):
        if item.is_symlink():
            raise ValueError('Source symlink needs explicit review: ' + str(item))
    shutil.copytree(source, target, ignore=shutil.ignore_patterns(*EXCLUDED, '*.pyc'))


def prepare(name):
    version = json.loads((ROOT / 'package.json').read_text())['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('Invalid package version')
    if not re.fullmatch(r'[A-Za-z0-9_-]+', name):
        raise ValueError('Use a simple QA name without path separators.')
    target = safe_destination(QA_BASE / ('v' + version) / name)
    if target.exists():
        raise ValueError('Existing QA is preserved. Choose another --name: ' + str(target))
    portable_install = CORE.is_dir()
    if portable_install:
        for item in ('runtime/darwin-arm64/node/bin/node', 'runtime/darwin-arm64/python/bin/python3'):
            resolved = (CORE / item).resolve(strict=True)
            if not resolved.is_relative_to(APP.resolve()):
                raise ValueError('Installed runtime resolves outside its app: ' + str(resolved))
    target.mkdir(parents=True)
    try:
        return populate(target, version, portable_install)
    except BaseException:
        shutil.rmtree(target)
        raise


def populate(target, version, portable_install):
    for folder in SOURCE_DIRS:
        copy_sources(ROOT / folder, target / folder)
    test_sources = [ROOT / relative for relative in TEST_SOURCE_FILES]
    for source in test_sources:
        for entry in (source, *source.parents):
            if entry == ROOT:
                break
            if entry.is_symlink():
                raise ValueError('Test source symlink needs explicit review: ' + str(entry))
        if not source.is_file():
            raise ValueError('Required test source missing: ' + str(source))
        destination = target / source.relative_to(ROOT)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
    for filename in ('package.json', 'package-lock.json', 'requirements-verified.txt'):
        shutil.copy2(ROOT / filename, target / filename)
    (target / 'scripts').mkdir(exist_ok=True)
    for source in (ROOT / 'scripts').glob('test-*.sh'):
        shutil.copy2(source, target / 'scripts' / source.name)
    for source in (ROOT / 'macOS').glob('test-*.sh'):
        shutil.copy2(source, target / 'macOS' / source.name)
    shutil.copy2(ROOT / 'macOS/build.sh', target / 'macOS/build.sh')
    if portable_install:
        (target / 'runtime').mkdir()
        (target / 'runtime/darwin-arm64').symlink_to(CORE / 'runtime/darwin-arm64', target_is_directory=True)
        (target / 'work').mkdir()
        for name in ('speech', 'rietveld15'):
            if (CORE / 'work' / name).is_dir():
                (target / 'work' / name).symlink_to(CORE / 'work' / name, target_is_directory=True)
        (target / 'docs').symlink_to(CORE / 'docs', target_is_directory=True)
    else:
        packager = runpy.run_path(str(ROOT / 'scripts/package-macos-portable.py'))
        packager['validate_runtime']()
        packager['copy_runtime_support'](target, copy_file=clone_or_copy)
        for folder in ('runtime', 'work', 'docs'):
            for entry in (target / folder).rglob('*'):
                if entry.is_symlink() and not entry.resolve(strict=True).is_relative_to(target):
                    raise ValueError('Copied QA dependency points outside the snapshot: ' + str(entry))
    (target / 'work/.venv').symlink_to('../runtime/darwin-arm64/python', target_is_directory=True)
    for directory in ('native-data', 'tmp', 'build/local-candidates/isolated', 'outputs'):
        (target / directory).mkdir(parents=True)
    state = target / 'build/local-candidates/isolated/native-data'
    state.mkdir()
    (state / 'settings.json').write_text(json.dumps({
        'networkMode': 'offline', 'preferences': {'providerSharksEnabled': False}
    }) + '\n')
    (target / 'native-data/settings.json').write_bytes((state / 'settings.json').read_bytes())
    runner = r'''#!/bin/zsh
set -euo pipefail
QA="$(cd "$(dirname "$0")" && pwd -P)"
cd "$QA"
RUN=(/usr/bin/env -i HOME="$HOME" PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin" TMPDIR="$QA/tmp" LANG=en_US.UTF-8 PYTHONDONTWRITEBYTECODE=1 VOLTF_ROOT="$QA" VOLTF_NATIVE_DATA="$QA/native-data" VOLTF_PYTHON="$QA/runtime/darwin-arm64/python/bin/python3")
MODE="${1:-help}"
[[ $# -eq 0 ]] || shift
case "$MODE" in
  build) "${RUN[@]}" /bin/zsh "$QA/macOS/build.sh" --local-candidate isolated ;;
  launch)
    if [[ -d /Applications/Xcode.app/Contents/Developer ]]; then export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer; fi
    exec /usr/bin/env TMPDIR="$QA/tmp/" /usr/bin/xcrun --sdk macosx swift -swift-version 5 \
      -target "$(/usr/bin/uname -m)-apple-macos14.0" -module-cache-path "$QA/build/local-candidates/isolated/module-cache" \
      "$QA/scripts/launch-macos-isolated-qa.swift" "${1:-$QA/build/local-candidates/isolated/Nexo QA.app}" ;;
  node) exec "${RUN[@]}" "$QA/runtime/darwin-arm64/node/bin/node" "$@" ;;
  python) exec "${RUN[@]}" "$QA/runtime/darwin-arm64/python/bin/python3" -B "$@" ;;
  native-test) [[ "${1:-}" == macOS/test-*.sh || "${1:-}" == scripts/test-*.sh ]] || exit 2; exec "${RUN[@]}" /bin/zsh "$@" ;;
  *) print 'Offline isolated QA: run-qa.sh build | launch [APP] | node ARGS | python ARGS | native-test macOS/test-NAME.sh'; exit 2 ;;
esac
'''
    launch = target / 'run-qa.sh'
    launch.write_text(runner)
    launch.chmod(0o755)
    # Manifest covers only the copied source snapshot, never production data.
    sources = {str(p.relative_to(target)): hashlib.sha256(p.read_bytes()).hexdigest()
               for folder in SOURCE_DIRS for p in (target / folder).rglob('*') if p.is_file()}
    sources.update({str(p.relative_to(ROOT)): hashlib.sha256((target / p.relative_to(ROOT)).read_bytes()).hexdigest()
                    for p in test_sources})
    report = {'version': version, 'createdAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'qaRoot': str(target), 'runtimeSource': str(CORE if portable_install else ROOT),
              'runtimeCopied': not portable_install, 'syntheticDataOnly': True,
              'userDataCopied': False, 'credentialsCopied': False, 'systemPermissionsChanged': False,
              'installedAppModified': False, 'appLaunched': False, 'sourceHashes': sources}
    (target / 'qa-preparation.json').write_text(json.dumps(report, indent=2) + '\n')
    (target / 'README-QA.txt').write_text('Synthetic offline QA only. No Desktop data or API keys.\n'
        'Use run-qa.sh. build never installs. Explicit launch verifies the candidate and waits for older Nexo versions and runners to quit normally.\n'
        'Import only synthetic files created within this QA folder. Do not select Desktop files.\n'
        'Installed runtime links are read-only inputs; do not sign or change their targets.\n'
        'Prepare a fresh named snapshot after source changes. Existing QA is never overwritten.\n')
    return {k: v for k, v in report.items() if k != 'sourceHashes'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--name', default='isolated-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
    args = parser.parse_args()
    try:
        print(json.dumps(prepare(args.name), ensure_ascii=False, indent=2))
    except (OSError, ValueError) as error:
        sys.exit(str(error))
