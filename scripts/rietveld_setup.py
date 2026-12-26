"""Configure the optional local GSAS-II scripting engine; no GUI/system install.
Run with work/.venv/bin/python. Current pinned binary validation: macOS arm64,
CPython 3.12, NumPy 2.x. Other platforms must provide a separately tested engine.
"""
import hashlib,json,pathlib,platform,ssl,subprocess,sys,tarfile,urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1];DEST=ROOT/'work/rietveld15'
COMMIT='262382a8ecb8459d820dfd3b8c5d745d16165f47'
ASSETS={
 'gsas-source.tar.gz':(f'https://api.github.com/repos/AdvancedPhotonSource/GSAS-II/tarball/{COMMIT}','7d51f67dde825bcea64ac9429c60dfd0240c59f42eea8c9f2dc2c7f5f991dbf9'),
 'mac_arm_p3.12_n2.2.tgz':('https://github.com/AdvancedPhotonSource/GSAS-II-buildtools/releases/download/v1.0.1/mac_arm_p3.12_n2.2.tgz','4c915f401f601b998a552c8cbabe2ac26fdbb81d95a52414665e1972a1764bfb')}

def has_verified_rebuild(numpy_version):
 try:
  manifest=json.loads((DEST/'installation.json').read_bytes())
 except (OSError,ValueError):
  return False
 if not isinstance(manifest,dict):return False
 rebuild=manifest.get('native_rebuild')
 if not isinstance(rebuild,dict):return False
 images=rebuild.get('images')
 if manifest.get('source_commit')!=COMMIT or manifest.get('python')!=platform.python_version() or manifest.get('numpy')!=numpy_version:
  return False
 if not isinstance(images,dict) or len(images)!=11 or not (DEST/'deps/CifFile').is_dir():
  return False
 engine=DEST/'gsas-source/GSASII'
 for name,record in images.items():
  if pathlib.Path(name).name!=name or not isinstance(record,dict):return False
  file=engine/name
  if not file.is_file() or file.is_symlink():return False
  if hashlib.sha256(file.read_bytes()).hexdigest()!=record.get('sha256'):return False
 return True

def main():
 import numpy
 if platform.system()!='Darwin' or platform.machine()!='arm64' or sys.version_info[:2]!=(3,12) or not numpy.__version__.startswith('2.'):
  raise SystemExit('此固定引擎包仅验收 macOS arm64 / Python3.12 / NumPy2.x；未为其他平台假装可用。')
 if has_verified_rebuild(numpy.__version__):
  print('已核对项目内重编译的 GSAS-II 组件，继续使用当前引擎。')
  return
 DEST.mkdir(parents=True,exist_ok=True)
 context=ssl.create_default_context(cafile='/etc/ssl/cert.pem') if pathlib.Path('/etc/ssl/cert.pem').exists() else ssl.create_default_context()
 for name,(url,expected) in ASSETS.items():
  target=DEST/name
  if not target.exists():
   with urllib.request.urlopen(url,context=context,timeout=90) as response:target.write_bytes(response.read())
  if hashlib.sha256(target.read_bytes()).hexdigest()!=expected:raise ValueError('下载哈希不匹配：'+name)
 source=DEST/'gsas-source';source.mkdir(exist_ok=True)
 if not (source/'GSASII/GSASIIscriptable.py').exists():
  with tarfile.open(DEST/'gsas-source.tar.gz') as archive:
   prefix=archive.getnames()[0]+'/'
   for member in archive.getmembers():
    if member.name.startswith(prefix):
     member.name=member.name[len(prefix):]
     if member.name:archive.extract(member,source,filter='data')
 with tarfile.open(DEST/'mac_arm_p3.12_n2.2.tgz') as archive:archive.extractall(source/'GSASII',filter='data')
 if not (DEST/'deps/CifFile').exists():
  subprocess.run([sys.executable,'-m','pip','install','--target',str(DEST/'deps'),'--no-deps','PyCifRW==5.0.1','ply==3.11','prettytable==3.18.0','wcwidth==0.9.2'],check=True)
 manifest={'source_commit':COMMIT,'source_url':f'https://github.com/AdvancedPhotonSource/GSAS-II/tree/{COMMIT}','archives':{n:{'url':u,'sha256':s,'bytes':(DEST/n).stat().st_size} for n,(u,s) in ASSETS.items()},'python':platform.python_version(),'numpy':numpy.__version__,'platform':'macOS arm64','added_packages':{'PyCifRW':'5.0.1','ply':'3.11','prettytable':'3.18.0','wcwidth':'0.9.2'},'gui_installed':False,'installed_in':'project/work/rietveld15','license_file':'docs/rietveld15/LICENSE-GSAS-II.txt'}
 (DEST/'installation.json').write_text(json.dumps(manifest,indent=2)+'\n')
 print('已配置项目内可选 GSAS-II 脚本引擎；未创建应用程序、系统依赖或登录项。')
if __name__=='__main__':main()
