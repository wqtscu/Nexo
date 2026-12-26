#!/usr/bin/env python3
"""Keep the current release plus at most one previous release; never delete user data."""
import argparse, gzip, hashlib, json, os, plistlib, re, shutil, stat, zipfile
from pathlib import Path
from datetime import datetime, timezone
ROOT=Path(__file__).resolve().parents[1]
REGISTRY=ROOT/'releases/registry.json'
KEEP_PREVIOUS=1
PROTECTED=['build/recovery','build/macos','outputs/retention','releases/registry.json']
SOURCES=['app','backend','shared','resources','workflows','docs','scripts','tests','macOS','.github']
FILES=['.gitignore','.gitattributes','package.json','package-lock.json','requirements-verified.txt','README.md','AGENTS.md','启动调试.command']
BUILT_APP='build/macos/Nexo.app'
def stamp():return datetime.now(timezone.utc).isoformat()
def save(path,data):
 path.parent.mkdir(parents=True,exist_ok=True);temp=path.with_suffix(path.suffix+'.partial');temp.write_text(json.dumps(data,ensure_ascii=False,indent=2));temp.replace(path)
def version_key(v):
 if not re.fullmatch(r'\d+\.\d+\.\d+',v):raise ValueError('Invalid release version: '+v)
 return tuple(map(int,v.split('.')))
def state():
 reg=json.loads(REGISTRY.read_text()) if REGISTRY.exists() else {'schema':1,'versions':{}}
 reg['keepPrevious']=KEEP_PREVIOUS
 # Portable releases need no extra source-and-build archive to participate.
 for parent,prefix in [('build','v'),('outputs','v'),('releases','')]:
  folder=ROOT/parent
  if not folder.exists():continue
  for p in folder.iterdir():
   if not p.is_dir() or p.is_symlink():continue
   match=re.fullmatch(re.escape(prefix)+r'(\d+\.\d+\.\d+)',p.name)
   if match:
    entry=reg['versions'].setdefault(match.group(1),{'artifacts':[]})
    entry['artifacts']=sorted(set(entry.get('artifacts',[])+[str(p.relative_to(ROOT))]))
 return reg
def overlap(a,b):return a==b or a.startswith(b+'/') or b.startswith(a+'/')
def safe_target(rel):
 p=Path(rel)
 if p.is_absolute() or '..' in p.parts or not p.parts:raise ValueError('Unsafe relative path: '+rel)
 if any(overlap(rel,k) for k in PROTECTED):raise ValueError('Protected path: '+rel)
 if not (p.parts[0] in ['build','outputs','releases']):raise ValueError('Unregistered deletion scope: '+rel)
 full=ROOT/p
 for parent in [full,*full.parents]:
  if parent==ROOT:break
  if parent.is_symlink():raise ValueError('Symlink deletion target refused: '+rel)
 return full

def footprint(path):
 if path.is_file():return {'files':1,'bytes':path.stat().st_size}
 files=[p for p in path.rglob('*') if p.is_file() and not p.is_symlink()]
 return {'files':len(files),'bytes':sum(p.stat().st_size for p in files)}
def tree_digest(path):
 h=hashlib.sha256()
 files=[path] if path.is_file() else sorted(p for p in path.rglob('*') if p.is_file() or p.is_symlink())
 for p in files:
  h.update(str(p.relative_to(ROOT)).encode());h.update(b'\0')
  if p.is_symlink():h.update(os.readlink(p).encode())
  else:
   with p.open('rb') as f:
    for part in iter(lambda:f.read(1024*1024),b''):h.update(part)
 return h.hexdigest()
def plan(reg,current):
 ordered=sorted((v for v in reg['versions'] if version_key(v)<=version_key(current)),key=version_key,reverse=True)
 if current not in ordered:raise ValueError('Current release has no verified checkpoint')
 keep=ordered[:1+KEEP_PREVIOUS];protected=[]
 for v in keep:protected+=reg['versions'][v].get('artifacts',[])
 candidates=[]
 for version,entry in reg['versions'].items():
  if version in keep or version_key(version)>version_key(current):continue
  for rel in entry.get('artifacts',[]):
   if rel.startswith(('shared/UI','work/materials15')):continue
   if any(overlap(rel,p) for p in protected):continue
   p=safe_target(rel)
   if p.exists():candidates.append({'version':version,'path':rel,**footprint(p),'sha256Tree':tree_digest(p)})
 unique=[]
 for item in sorted(candidates,key=lambda x:(len(Path(x['path']).parts),x['path'])):
  if not any(item['path'].startswith(x['path']+'/') or item['path']==x['path'] for x in unique):unique.append(item)
 return {'current':current,'keep':keep,'targets':unique,'logicalBytes':sum(x['bytes'] for x in unique),'createdAt':stamp()}
def check_user_references(targets):
 # No secret values are printed. Protect any old location still referenced by a saved workspace.
 support=Path.home()/'Library/Application Support'
 for home in [support/'Nexo/native-data',support/'voltfigure-studio']:
  for name in ['sessions.json','trash.json']:
   file=home/(name+'.gz') if (home/(name+'.gz')).exists() else home/name
   if not file.exists():continue
   values=[]
   def collect(value):
    if isinstance(value,dict):
     for v in value.values():collect(v)
    elif isinstance(value,list):
     for v in value:collect(v)
    elif isinstance(value,str):values.append(value)
   collect(json.loads(gzip.decompress(file.read_bytes()) if file.suffix=='.gz' else file.read_bytes()))
   text='\n'.join(values)
   previous_root=ROOT.with_name('VoltFigure-Studio')
   roots=[ROOT,previous_root] if previous_root.resolve()==ROOT else [ROOT]
   for item in targets:
    if any(str(base/item['path']) in text for base in roots):raise RuntimeError('Deletion target is still referenced by a user workspace: '+item['path'])
def apply_plan(document):
 if document['current']!=json.loads((ROOT/'package.json').read_text())['version']:raise RuntimeError('Version changed since scan')
 for item in document['targets']:
  p=safe_target(item['path'])
  if not p.exists() or tree_digest(p)!=item['sha256Tree']:raise RuntimeError('Deletion target changed since scan: '+item['path'])
 check_user_references(document['targets'])
 for item in document['targets']:
  p=safe_target(item['path']);shutil.rmtree(p) if p.is_dir() else p.unlink()
 result={**document,'completedAt':stamp(),'allTargetsAbsent':all(not (ROOT/x['path']).exists() for x in document['targets'])}
 history_path=ROOT/'outputs/retention/history.json'
 history=json.loads(history_path.read_text()) if history_path.exists() else []
 previous=ROOT/'outputs/retention/latest-result.json'
 if previous.exists() and not history:history.append(json.loads(previous.read_text()))
 if result['targets']:history.append(result)
 save(history_path,history)
 save(ROOT/'outputs/retention/latest-result.json',result)
 reg=state();reg['current']=document['current'];reg['retained']=document['keep'];save(REGISTRY,reg)
 return result

def checkpoint():
 reg=state();version=json.loads((ROOT/'package.json').read_text())['version'];version_key(version)
 app=ROOT/BUILT_APP
 if not app.exists() or plistlib.loads((app/'Contents/Info.plist').read_bytes()).get('CFBundleShortVersionString')!=version:raise RuntimeError('Built macOS app does not match project version')
 folder=ROOT/'releases'/version;folder.mkdir(parents=True,exist_ok=True);archive=folder/'source-and-build.zip';temp=folder/'source-and-build.partial.zip'
 paths=set()
 for name in SOURCES+[BUILT_APP]:
  for p in (ROOT/name).rglob('*'):
   if name==BUILT_APP:
    if p.is_symlink():
     if Path(os.readlink(p)).is_absolute() or not p.resolve(strict=True).is_relative_to(app):raise ValueError('App symlink escapes the app: '+str(p))
     paths.add(p)
    elif p.is_file() and p.name!='.DS_Store':paths.add(p)
   elif p.is_file() and not p.is_symlink() and not any(x in ['__pycache__','obj','bin','.git','.venv','node_modules','xcuserdata'] for x in p.relative_to(ROOT).parts) and not p.name.startswith('.') and not p.name.endswith('.pyc') and p.name not in ('sync-relay.json','model-keys.json'):paths.add(p)
 for name in FILES:
  p=ROOT/name
  if p.is_file():paths.add(p)
 manifest=[]
 try:
  with zipfile.ZipFile(temp,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
   for p in sorted(paths):
    rel=p.relative_to(ROOT).as_posix()
    if p.is_symlink():
     data=os.fsencode(os.readlink(p));entry=zipfile.ZipInfo(rel);entry.create_system=3;entry.external_attr=(stat.S_IFLNK|0o755)<<16;z.writestr(entry,data)
    else:
     data=p.read_bytes();z.write(p,rel)
    manifest.append({'path':rel,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
   z.writestr('RELEASE-MANIFEST.json',json.dumps({'version':version,'platformBuilt':'macos','files':manifest,'excludes':['user data','keys','scientific Python environment','historical tests']},ensure_ascii=False))
  with zipfile.ZipFile(temp) as z:
   assert z.testzip() is None
   for f in manifest:assert hashlib.sha256(z.read(f['path'])).hexdigest()==f['sha256']
  temp.replace(archive)
 finally:
  if temp.exists():temp.unlink()
 entry=reg['versions'].setdefault(version,{'artifacts':[]})
 artifacts=[f'releases/{version}',f'build/v{version}',f'outputs/v{version}']
 entry['artifacts']=sorted(set(entry.get('artifacts',[])+artifacts));entry.update({'checkpoint':str(archive.relative_to(ROOT)),'sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'checkpointBytes':archive.stat().st_size,'verifiedAt':stamp(),'platformBuilt':'macos'});reg['current']=version;save(REGISTRY,reg)
 return reg,version

def main():
 cli=argparse.ArgumentParser();cli.add_argument('action',choices=['scan','prune','checkpoint']);cli.add_argument('--apply',action='store_true');args=cli.parse_args()
 if args.action=='checkpoint':reg,current=checkpoint()
 else:reg=state();current=json.loads((ROOT/'package.json').read_text())['version']
 document=plan(reg,current);save(ROOT/'outputs/retention/latest-plan.json',document)
 if args.apply:
  installed=ROOT/f'outputs/v{current}/mac-install.json'
  checkpoint_file=ROOT/reg['versions'][current].get('checkpoint','__missing__')
  verified=False
  if installed.is_file():
   receipt=json.loads(installed.read_text());app=Path(receipt.get('path','__missing__'))/'Contents/Info.plist'
   verified=receipt.get('signatureVerified') is True and receipt.get('version')==current and app.is_file() and plistlib.loads(app.read_bytes()).get('CFBundleShortVersionString')==current
  if checkpoint_file.is_file():verified=verified or hashlib.sha256(checkpoint_file.read_bytes()).hexdigest()==reg['versions'][current].get('sha256')
  if not verified:raise RuntimeError('Install/verify the current release or create a verified checkpoint before pruning.')
 result=apply_plan(document) if args.apply else document
 print(json.dumps({'current':current,'retained':document['keep'],'targets':len(document['targets']),'logicalBytes':document['logicalBytes'],'deleted':args.apply},ensure_ascii=False))
if __name__=='__main__':main()
