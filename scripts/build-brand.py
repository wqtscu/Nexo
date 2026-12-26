"""Package resources/brand/Nexo.png as the shared macOS icon and in-app mark."""
from pathlib import Path
import os,struct,subprocess
root=Path(__file__).resolve().parent.parent
build=root/'build/brand';build.mkdir(parents=True,exist_ok=True)
module_cache=root/'build/macos/module-cache';module_cache.mkdir(parents=True,exist_ok=True)
env=dict(os.environ)
if Path('/Applications/Xcode.app/Contents/Developer').is_dir():env['DEVELOPER_DIR']='/Applications/Xcode.app/Contents/Developer'
subprocess.run(['xcrun','swiftc','-module-cache-path',str(module_cache),str(root/'scripts/build-brand.swift'),'-o',str(build/'build-brand'),'-framework','AppKit','-framework','ImageIO'],check=True,env=env)
subprocess.run([str(build/'build-brand'),str(root)],check=True)
representations={
 b'icp4':'icon_16x16.png',b'icp5':'icon_32x32.png',b'icp6':'icon_32x32@2x.png',
 b'ic07':'icon_128x128.png',b'ic08':'icon_256x256.png',b'ic09':'icon_512x512.png',
 b'ic10':'icon_512x512@2x.png',b'ic11':'icon_16x16@2x.png',
 b'ic12':'icon_32x32@2x.png',b'ic13':'icon_128x128@2x.png',b'ic14':'icon_256x256@2x.png',
}
chunks=[]
for code,filename in representations.items():
 data=(build/'Nexo.iconset'/filename).read_bytes()
 chunks.append((code,8+len(data),data))
toc=b'TOC '+struct.pack('>I',8+8*len(chunks))+b''.join(code+struct.pack('>I',length) for code,length,_ in chunks)
body=toc+b''.join(code+struct.pack('>I',length)+data for code,length,data in chunks)
(root/'resources/brand/Nexo.icns').write_bytes(b'icns'+struct.pack('>I',8+len(body))+body)
print('Built Nexo.icns and BrandMark.pdf.')
