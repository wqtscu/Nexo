#!/usr/bin/env python3
"""Build a portable, data-free arm64 app from a compiled native shell and audited runtime.
The output is local/ad-hoc only, not notarized. No installation or user-data reads.
"""
from pathlib import Path
import argparse, hashlib, importlib.util, json, os, plistlib, shutil, subprocess, tempfile
ROOT=Path(__file__).resolve().parents[1]
SPEECH_FILES=('bin/whisper-cli','models/ggml-base-q5_1.bin')
spec=importlib.util.spec_from_file_location('runtime_audit',ROOT/'scripts/prepare-macos-runtime.py')
audit_module=importlib.util.module_from_spec(spec);spec.loader.exec_module(audit_module)

def copytree(source,destination,copy_file=shutil.copy2):
    shutil.copytree(source,destination,symlinks=True,copy_function=copy_file,ignore=shutil.ignore_patterns('__pycache__','*.pyc','.DS_Store','.git'))

def copy_notices(core):
    source = ROOT / 'docs'
    destination = core / 'docs'
    destination.mkdir()
    names = {'GCC-LIBQUADMATH-LICENSE.txt', 'local-speech-source.json', 'python-licenses.json'}
    for entry in source.iterdir():
        if entry.is_file() and any(word in entry.name.upper() for word in ('LICENSE', 'NOTICE', 'ATTRIBUTION')):
            names.add(entry.name)
    for name in sorted(names):
        shutil.copy2(source / name, destination / name)
    for name in ('neware', 'materials-licenses', 'rietveld15'):
        copytree(source / name, destination / name)
    (destination / 'literature').mkdir()
    for name in ('PYPDF-LICENSE.txt', 'dependency.json'):
        shutil.copy2(source / 'literature' / name, destination / 'literature' / name)

def validate_runtime():
    runtime=ROOT/'runtime/darwin-arm64'
    manifest=json.loads((runtime/'manifest.json').read_text())
    if not json.loads((runtime/'node/provenance.json').read_text()).get('upstreamBinary'):raise RuntimeError('Official Node provenance required')
    if not json.loads((runtime/'python/provenance.json').read_text()).get('officialArchiveVerified'):raise RuntimeError('Official Python provenance required')
    if not manifest.get('requirementsVerified') or 'symlinks' not in manifest:raise RuntimeError('Run current runtime requirements audit before packaging')
    actual_files=set();actual_links={}
    for path in runtime.rglob('*'):
        # Finder display metadata is omitted by copytree and is not runtime code.
        # Still verify every other file and every symlink against the audit.
        if not path.is_symlink() and (path.name=='.DS_Store' or path.suffix=='.pyc' or '__pycache__' in path.relative_to(runtime).parts):continue
        name=str(path.relative_to(runtime))
        if path.is_symlink():actual_links[name]=os.readlink(path)
        elif path.is_file() and name!='manifest.json':actual_files.add(name)
    if actual_files!=set(manifest['files']):
        raise RuntimeError('Runtime file inventory changed since audit; rerun audit before packaging: '+repr(sorted(actual_files.symmetric_difference(manifest['files']))[:12]))
    if actual_links!=manifest['symlinks']:raise RuntimeError('Runtime symlink inventory changed since audit')
    for name,expected in manifest['files'].items():
        if audit_module.sha(runtime/name)!=expected['sha256']:raise RuntimeError('Runtime changed since audit: '+name)
    if (runtime/'node/LICENSE').stat().st_size<100000:raise RuntimeError('Node combined dependency license is incomplete.')
    return manifest

def copy_retrieval(core):
    retrieval=Path('work/retrieval/multilingual-e5-small')
    entries=json.loads((ROOT/'resources/retrieval/multilingual-e5-small.json').read_text())['files']
    (core/retrieval).mkdir(parents=True)
    for name,entry in entries.items():
        asset=ROOT/retrieval/name
        if asset.is_symlink() or not asset.is_file():
            raise RuntimeError('Run scripts/prepare-multilingual-retrieval.py before packaging: '+name)
        target=core/retrieval/name
        shutil.copy2(asset,target)
        if target.stat().st_size!=entry['bytes'] or audit_module.sha(target)!=entry['sha256']:
            raise RuntimeError('Invalid offline retrieval model: '+name)

def copy_runtime_support(core,copy_file=shutil.copy2):
    copy_notices(core)
    copytree(ROOT/'runtime/darwin-arm64',core/'runtime/darwin-arm64',copy_file)
    copy_retrieval(core)
    # Keep only the two speech inputs opened by the offline engine.
    for name in SPEECH_FILES:
        asset=ROOT/'work/speech'/name
        if not asset.is_file() or asset.is_symlink():
            raise RuntimeError('Missing local speech asset: '+name)
        target=core/'work/speech'/name
        target.parent.mkdir(parents=True,exist_ok=True)
        copy_file(asset,target)
    for name in ['deps','gsas-source']:copytree(ROOT/'work/rietveld15'/name,core/'work/rietveld15'/name,copy_file)
    shutil.copy2(ROOT/'work/rietveld15/installation.json',core/'work/rietveld15/installation.json')

def package(source,destination,report_path=None):
    version=json.loads((ROOT/'package.json').read_text())['version']
    if plistlib.loads((source/'Contents/Info.plist').read_bytes())['CFBundleShortVersionString']!=version:
        raise RuntimeError('Build the current native version before packaging.')
    if (source/'Contents/Resources/core/app/workflows/cli.cjs').is_file():
        return package_workflow_app(source,destination,version,report_path)
    manifest=validate_runtime()
    if destination.exists():raise RuntimeError('Package destination exists; retain or explicitly review it before rebuilding: '+str(destination))
    copytree(source,destination)
    resources=destination/'Contents/Resources'
    for name in ['project-root.txt','data-root.txt']:(resources/name).unlink(missing_ok=True)
    core=resources/'voltfigure-core';core.mkdir()
    # Explicit allowlist: no native-data, credentials, build products, research
    # originals, tests, ad-hoc scripts, or handoff/development notes.
    for name in ['app','backend','resources']:copytree(ROOT/name,core/name)
    (core/'shared').mkdir()
    for file in (ROOT/'shared').iterdir():
        if file.is_file() and file.suffix in {'.cjs','.json'}:shutil.copy2(file,core/'shared'/file.name)
    copytree(ROOT/'shared/locales',core/'shared/locales')
    shutil.copy2(ROOT/'package.json',core/'package.json')
    shutil.copy2(ROOT/'requirements-verified.txt',core/'requirements-verified.txt')
    copy_runtime_support(core)
    # Analyze all bundled extension/engine binaries, not only the interpreter.
    bundled=audit_module.audit(core)
    for name in bundled['files']:
        if any(part in {'native-data','user-data','model-keys.json'} for part in Path(name).parts):
            raise RuntimeError('Forbidden data path in portable bundle: '+name)
    report={'schema':1,'version':version,'platform':'macOS arm64','minimumSystem':'14.0','path':str(destination),
            'runtime':{'node':manifest['node'],'python':manifest['python'],'dependencies':manifest['dependencies']},
            'bytes':bundled['bytes'],'fileCount':bundled['fileCount'],'nativeObjects':bundled['nativeObjects'],
            'manifestHashScope':'source bytes before final ad-hoc code signing',
            'portableCoreFiles':bundled['files'],'containsUserData':False,'dataRootOverride':False,
            'notarized':False,'signatureVerified':False,'cleanDeviceValidated':False,
            'delivery':'Local portable candidate; final signing and relocated functional smoke required'}
    (resources/'portable-manifest.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    output=report_path or ROOT/f'outputs/v{version}/portable-package.json';output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps({k:report[k] for k in ['version','path','bytes','fileCount','containsUserData','signatureVerified']},ensure_ascii=False))


def package_workflow_app(source,destination,version,report_path):
    """Relocate the already self-contained workflow application bundle."""
    if destination.exists() or destination.is_symlink():
        raise RuntimeError('Portable application already exists: '+str(destination))
    destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.nexo-portable-',dir=destination.parent) as staging:
        stage=Path(staging)/'Nexo'
        subprocess.run(['/usr/bin/ditto','--noextattr','--norsrc','--noacl',source,stage],check=True)
        subprocess.run(['/usr/bin/codesign','--verify','--deep','--strict',stage],check=True)
        core=stage/'Contents/Resources/core'
        content=[file for file in core.rglob('*') if file.is_file() and not file.is_symlink()]
        forbidden={'site-packages','native-data','user-data','model-keys.json','toolpacks','backend'}
        if any(forbidden.intersection(file.relative_to(core).parts) or file.suffix=='.nexoworkflow' for file in content):
            raise RuntimeError('Workflow host contains an unexpected optional resource')
        report={'schema':1,'version':version,'platform':'macOS arm64','path':str(destination),
                'bytes':sum(file.stat().st_size for file in content),'fileCount':len(content),
                'containsUserData':False,'signatureVerified':True,'notarized':False,'format':'workflow-host'}
        stage.rename(destination)
        output=report_path or ROOT/f'outputs/v{version}/portable-package.json'
        output.parent.mkdir(parents=True,exist_ok=True)
        output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
        print(json.dumps(report,ensure_ascii=False))

def main():
    version=json.loads((ROOT/'package.json').read_text())['version']
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,default=ROOT/'build/macos/Nexo.app')
    parser.add_argument('--destination',type=Path,default=ROOT/f'build/v{version}/portable/Nexo.app')
    args=parser.parse_args();package(args.source.resolve(),args.destination.resolve())

if __name__=='__main__':main()
