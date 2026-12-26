#!/usr/bin/env python3
"""Verify downloaded official archives and refresh only the staged runtime base.
Run prepare-macos-runtime.py afterwards to audit native dependencies and packages.
"""
from pathlib import Path
import argparse,hashlib,json,shutil,subprocess,tarfile
ROOT=Path(__file__).resolve().parents[1]
VERSION=json.loads((ROOT/'package.json').read_text())['version']
DOWNLOAD=ROOT/f'build/v{VERSION}/runtime-downloads';TARGET=ROOT/'runtime/darwin-arm64'
def sha(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for x in iter(lambda:f.read(1024*1024),b''):h.update(x)
 return h.hexdigest()
def main():
 parser=argparse.ArgumentParser(description=__doc__)
 parser.add_argument('--site-packages',type=Path,help='Prepared Python 3.12 packages, required when bootstrapping a fresh runtime')
 args=parser.parse_args()
 packages=TARGET/'python/lib/python3.12/site-packages'
 if not packages.is_dir():
  if not args.site_packages or not args.site_packages.is_dir():
   parser.error('a fresh runtime requires --site-packages from a separate Python 3.12 environment')
  if args.site_packages.resolve().is_relative_to(TARGET.resolve()):
   parser.error('--site-packages must be outside the runtime being assembled')
 node_name='node-v24.22.1-darwin-arm64.tar.xz';node=DOWNLOAD/node_name
 node_sha=next(x.split()[0] for x in (DOWNLOAD/'node-SHASUMS256.txt').read_text().splitlines() if x.split()[-1]==node_name)
 if sha(node)!=node_sha:raise RuntimeError('Official Node archive digest mismatch')
 with tarfile.open(node) as archive:
  for rel in ['bin/node','LICENSE','README.md']:
   member=archive.getmember('node-v24.22.1-darwin-arm64/'+rel)
   if not member.isfile():raise RuntimeError('Unexpected Node archive entry')
   file=TARGET/'node'/rel;file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes(archive.extractfile(member).read());file.chmod(member.mode)
 (TARGET/'node/provenance.json').write_text(json.dumps({'source':'https://nodejs.org/dist/v24.22.1/'+node_name,'sha256':node_sha,'checksumSource':'https://nodejs.org/dist/v24.22.1/SHASUMS256.txt','version':'v24.22.1','upstreamBinary':True,'cachedCodexBinaryUsed':False},indent=2)+'\n')
 metadata=json.loads((DOWNLOAD/'python-release.json').read_text());name='cpython-3.12.14+20260825-aarch64-apple-darwin-pgo+lto-full.tar.zst'
 asset=next(x for x in metadata['assets'] if x['name']==name);python=DOWNLOAD/'python-3.12.14-full.tar.zst'
 if sha(python)!=asset['digest'].split(':')[1]:raise RuntimeError('Official Python archive digest mismatch')
 extracted=DOWNLOAD/'python-official'
 if not extracted.exists():
  extracted.mkdir();subprocess.run(['/usr/bin/tar','-xf',str(python),'-C',str(extracted),'python/install','python/licenses','python/PYTHON.json'],check=True)
 base=extracted/'python/install';target=TARGET/'python'
 (target/'bin').mkdir(exist_ok=True,parents=True);shutil.copyfile(base/'bin/python3.12',target/'bin/python3.12');(target/'bin/python3.12').chmod(0o755)
 shutil.copytree(base/'lib',target/'lib',dirs_exist_ok=True,symlinks=False,ignore=shutil.ignore_patterns('site-packages','__pycache__','*.pyc','pkgconfig','*.a','test'))
 # Runtime requires neither CPython static build archives nor its self-tests.
 for file in [target/'lib/libpython3.12.a',target/'lib/python3.12/config-3.12-darwin/libpython3.12.a']:
  if file.exists():file.unlink()
 if (target/'lib/python3.12/test').is_dir():shutil.rmtree(target/'lib/python3.12/test')
 if not packages.exists():
  shutil.copytree(args.site_packages,packages,symlinks=True,
   ignore=shutil.ignore_patterns('__pycache__','*.pyc','.DS_Store','cmake','cmake-*.dist-info','pip','pip-*.dist-info'))
 shutil.copytree(extracted/'python/licenses',target/'licenses',dirs_exist_ok=True)
 shutil.copyfile(extracted/'python/PYTHON.json',target/'PYTHON.json')
 shutil.copyfile(base/'lib/python3.12/LICENSE.txt',target/'LICENSE.txt')
 for alias in ['python','python3']:
  link=target/'bin'/alias
  if link.is_symlink():link.unlink()
  if link.exists():raise RuntimeError('Refusing to replace unexpected Python alias')
  link.symlink_to('python3.12')
 (target/'provenance.json').write_text(json.dumps({'source':asset['browser_download_url'],'sha256':asset['digest'].split(':')[1],'releaseMetadata':'https://api.github.com/repos/astral-sh/python-build-standalone/releases/tags/20260825','version':'3.12.14','officialArchiveVerified':True,'originalEnvironmentsModified':False},indent=2)+'\n')
 print('Official Node/Python bases and all standalone dependency notices staged; original environments untouched.')
if __name__=='__main__':main()
