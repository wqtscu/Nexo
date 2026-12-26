"""Pin an inventory from a clean release build. Never run this against a user installation."""
import argparse
import hashlib
from pathlib import Path
import re

def include(name):
    parts = name.split('/')
    if len(parts)==1:
        return name.endswith(('.pyd','.dll','.zip')) or name=='python.exe'
    if not name.startswith('Lib/site-packages/'):
        return False
    if any(p in {'tests','test','benchmarks','__pycache__','cache','build','dist','bin','tmp','data-files'} or (p.startswith('.') and p!='.libs') for p in parts):
        return False
    # scikit-image's lazy_loader.attach_stub reads these files at import time.
    if name.startswith('Lib/site-packages/skimage/') and parts[-1]=='__init__.pyi':
        return True
    return not name.lower().endswith(('.pyc','.pyi','.pyo','.c','.pyx','.hpp','.a','.lib','.pdb','.db','.pem','.key','.whl','.nupkg','.log','.bak','.h','.tmp','.sqlite'))

def main(root, mode):
    files = []
    for path in sorted(root.rglob('*'), key=lambda p: p.relative_to(root).parts):
        if path.is_symlink():
            raise ValueError('Linked runtime item')
        name = path.relative_to(root).as_posix()
        if path.is_file() and include(name):
            if not name.isascii() or re.search(r'[\x00-\x1f\\:*?"<>|]',name):
                raise ValueError('Unsafe runtime path')
            files.append(hashlib.sha256(path.read_bytes()).hexdigest()+'\t'+name)
    text = '\n'.join(files)+'\n'
    manifest = Path(__file__).with_name("runtime.index")
    if mode=='create':
        with manifest.open('xb') as out:
            out.write(text.encode('ascii'))
    elif text!=manifest.read_text('ascii'):
        raise ValueError('Runtime inventory does not match the pinned release.')
    print('Verified files',len(files),hashlib.sha256(text.encode('ascii')).hexdigest())

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('--mode',choices=['verify','create'],default='verify')
    args=parser.parse_args()
    main(args.root,args.mode)
