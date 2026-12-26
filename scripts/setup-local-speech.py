#!/usr/bin/env python3
"""Explicit first-time download; never runs on transcription or app launch."""
import hashlib,json,os,platform,shutil,subprocess,urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];SPEECH_ROOT=ROOT/'work/speech';SPEECH_ROOT.mkdir(parents=True,exist_ok=True)
COMMIT='9386f239401074690479731c1e41683fbbeac557';REV='c521a4b02f422512d734391fdf08bb08c0862f68';MODEL=SPEECH_ROOT/'models/ggml-base-q5_1.bin';SHA='a3733eda680ef76256db5fc5dd9de8629e62c5e7'
def run(args):subprocess.run([str(x) for x in args],check=True)
if platform.system()!='Darwin':raise SystemExit('Local speech setup requires macOS.')
if not MODEL.exists():
 MODEL.parent.mkdir(exist_ok=True);temp=MODEL.with_suffix('.download');urllib.request.urlretrieve(f'https://huggingface.co/ggerganov/whisper.cpp/resolve/{REV}/ggml-base-q5_1.bin',temp)
 if hashlib.sha1(temp.read_bytes()).hexdigest()!=SHA:temp.unlink();raise SystemExit('Model checksum mismatch')
 temp.replace(MODEL)
if hashlib.sha1(MODEL.read_bytes()).hexdigest()!=SHA:raise SystemExit('Installed model checksum mismatch')
SRC=SPEECH_ROOT/'whisper.cpp'
if not SRC.exists():run(['git','clone','--depth','1','--branch','v1.8.4','https://github.com/ggml-org/whisper.cpp.git',SRC])
if subprocess.check_output(['git','-C',str(SRC),'rev-parse','HEAD'],text=True).strip()!=COMMIT:raise SystemExit('Source revision mismatch')
local_cmake=ROOT/'work/.venv/bin/cmake'
cmake=shutil.which('cmake') or (str(local_cmake) if local_cmake.is_file() else None)
if not cmake:raise SystemExit('CMake is required to rebuild the local speech engine.')
build=ROOT/'build'/('v'+json.loads((ROOT/'package.json').read_text())['version'])/'whisper'
run([cmake,'-S',SRC,'-B',build,'-DCMAKE_BUILD_TYPE=Release',
     '-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0',f'-DCMAKE_OSX_ARCHITECTURES={platform.machine()}',
     '-DGGML_NATIVE=OFF','-DGGML_METAL=OFF','-DGGML_OPENMP=OFF',
     '-DBUILD_SHARED_LIBS=OFF','-DWHISPER_BUILD_TESTS=OFF'])
run([cmake,'--build',build,'--config','Release','--target','whisper-cli','-j','4'])
(SPEECH_ROOT/'bin').mkdir(exist_ok=True)
shutil.copy2(build/'bin/whisper-cli',SPEECH_ROOT/'bin/whisper-cli')
print('Local speech ready:',MODEL.stat().st_size,'bytes; model SHA-1 verified.')
