"""Run before freezing. Embedded hashes bind exported source to this engine build."""
from pathlib import Path
import hashlib,json,importlib.metadata
root=Path(__file__).resolve().parent
files=('neware_io.py','scientific_layout.py','visualizer.py','native_pptx.py','reproduce.py','plot_engine.py','exporter.py','worker.py','template_fill.py')
identity={'source_sha256':{name:hashlib.sha256((root/name).read_bytes()).hexdigest() for name in files}}
(root/'engine_identity.json').write_text(json.dumps(identity,indent=2)+'\n')
packages=('matplotlib','numpy','contourpy','cycler','fonttools','kiwisolver','packaging','pillow','pyparsing','python-dateutil','six')
(root/'visualization_requirements.txt').write_text('\n'.join(p+'=='+importlib.metadata.version(p) for p in packages)+'\n')
print('Bound visualization source to build; pinned '+str(len(packages))+' rendering dependencies.')
