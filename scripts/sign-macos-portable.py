#!/usr/bin/env python3
"""Ad-hoc sign a pristine local portable candidate; optionally archive verified bytes.
No installation, app launch, credentials, downloads, or security-policy changes.
"""
from pathlib import Path
import argparse,hashlib,importlib.util,json,os,stat,subprocess,time,zipfile
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('local_installer',ROOT/'scripts/install-macos-local.py')
installer=importlib.util.module_from_spec(spec);spec.loader.exec_module(installer)

def main():
    version=json.loads((ROOT/'package.json').read_text())['version']
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,default=ROOT/f'build/v{version}/portable/{installer.APP_NAME}')
    parser.add_argument('--archive-only',action='store_true',help='Verify previously signed bytes and create a ZIP without resigning')
    parser.add_argument('--archive',type=Path,help='ZIP destination; must not already exist')
    parser.add_argument('--report-dir',type=Path,default=ROOT/f'outputs/v{version}',help='Directory for this candidate’s signing and archive receipts')
    args=parser.parse_args();app=args.source.resolve();output=args.report_dir.resolve()
    if installer.info(app)['CFBundleShortVersionString']!=version:raise RuntimeError('Candidate version mismatch')
    resources=app/'Contents/Resources'
    if not (resources/'portable-manifest.json').is_file():raise RuntimeError('Portable manifest is required')
    if any((resources/name).exists() for name in ['data-root.txt','project-root.txt']):raise RuntimeError('Pristine candidate must not contain a local path override')
    output.mkdir(parents=True,exist_ok=True)
    report_path=output/'portable-signature.json'
    if not args.archive_only:
        before=installer.files(app)
        # Only local Finder display metadata on this generated candidate is
        # cleared. Quarantine, provenance, entitlements and TCC stay untouched.
        attrs=subprocess.check_output(['/usr/bin/xattr',str(app)],text=True).splitlines()
        if 'com.apple.FinderInfo' in attrs:subprocess.run(['/usr/bin/xattr','-d','com.apple.FinderInfo',str(app)],check=True)
        changed=installer.sign_bundle(app)
        installer.verify_signature(app)
        after=installer.files(app)
        installer.validate_signing_changes(before,after,changed)
        report={'version':version,'path':str(app),'signature':'ad-hoc local','signatureVerified':True,'notarized':False,'containsUserData':False,'dataRootOverride':False,'signedCodeFiles':sorted(changed),'files':after,'signedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
        report_path.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    else:
        report=json.loads(report_path.read_text())
        if report['path']!=str(app) or report['version']!=version:raise RuntimeError('Signature report does not match candidate')
        installer.verify_signature(app)
        if installer.files(app)!=report['files']:raise RuntimeError('Candidate changed after verified signing')
    if args.archive:
        archive=args.archive.resolve()
        if archive.exists():raise RuntimeError('Archive already exists; refusing to replace it')
        archive.parent.mkdir(parents=True,exist_ok=True)
        # Store standard ZIP file modes and relative symlinks. No source file
        # or filesystem security attribute is changed by creating the archive.
        with zipfile.ZipFile(archive,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=6,allowZip64=True) as saved:
            for rel in sorted(report['files']):
                file=app/rel;name=installer.APP_NAME+'/'+rel;mode=file.lstat().st_mode
                if file.is_symlink():
                    info=zipfile.ZipInfo(name);info.create_system=3;info.external_attr=mode<<16;info.compress_type=zipfile.ZIP_DEFLATED;saved.writestr(info,os.readlink(file).encode())
                else:saved.write(file,name)
        with zipfile.ZipFile(archive) as saved:
            if saved.testzip() is not None:raise RuntimeError('Archive CRC failure')
            for rel,expected in report['files'].items():
                entry=saved.getinfo(installer.APP_NAME+'/'+rel)
                if hashlib.sha256(saved.read(entry)).hexdigest()!=expected['sha256']:raise RuntimeError('Archive byte mismatch: '+rel)
                actual_type=stat.S_IFMT(entry.external_attr>>16)
                if actual_type!=(stat.S_IFLNK if 'symlink' in expected else stat.S_IFREG):raise RuntimeError('Archive mode mismatch: '+rel)
                if not 'symlink' in expected and (app/rel).stat().st_mode & 0o111 and not (entry.external_attr>>16)&0o111:raise RuntimeError('Executable mode lost: '+rel)
        artifact={'version':version,'archive':str(archive),'bytes':archive.stat().st_size,'sha256':installer.digest(archive),'files':len(report['files']),'signatureVerifiedBeforeArchive':True,'archiveBytesVerified':True,'containsUserData':False,'dataRootOverride':False,'notarized':False}
        (output/'portable-archive.json').write_text(json.dumps(artifact,ensure_ascii=False,indent=2)+'\n')
        print(json.dumps(artifact,ensure_ascii=False))
    else:print(json.dumps({k:report[k] for k in ['version','path','signatureVerified','notarized','dataRootOverride']},ensure_ascii=False))

if __name__=='__main__':main()
