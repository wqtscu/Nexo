"""Verify real sketch artifacts: native PPTX objects and portable regeneration."""
import json,sys,subprocess,zipfile,xml.etree.ElementTree as ET
from pathlib import Path
root=Path(__file__).resolve().parents[1];sys.path.insert(0,str(root/'backend'))
from exporter import bundle
version=json.loads((root/'package.json').read_text())['version'];out=root/'outputs'/('v'+version);build=root/'build'/('v'+version)
ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
paths={}
for f in (build/'selection-live-gesture/projects').glob('*/*/config.json'):
 c=json.loads(f.read_text())
 if any(a.get('coordinate')=='figure' for a in c['style']['annotations']):paths['arrow']=f.parent
paths['freehand']=Path(json.loads((out/'gesture-edit.json').read_text())['artifact']['out'])
results=[]
for kind,p in paths.items():
 with zipfile.ZipFile(p/'figure.pptx') as z:
  slide=ET.fromstring(z.read('ppt/slides/slide1.xml'));names=[x.attrib.get('name','') for x in slide.findall('.//p:cNvPr',ns)]
  assert not slide.findall('.//p:pic',ns),'scientific vectors must not become raster images'
  prefix='annotation_arrow_' if kind=='arrow' else 'shape_'
  assert any(x.startswith(prefix) for x in names),(kind,names)
  assert len(slide.findall('.//a:t',ns))>10,'axes and legend must keep editable text'
 target=out/('gesture-export-'+kind)
 if not target.exists():bundle(p,target,['png','svg','pptx'])
 r=subprocess.run([sys.executable,str(target/'code/reproduce.py'),'--verify'],capture_output=True,text=True,cwd=target)
 results.append({'kind':kind,'native_vector':True,'editable_text':True,'reproducible':r.returncode==0,'output':r.stdout,'error':r.stderr,'path':str(target)})
 assert r.returncode==0,r.stderr+r.stdout
assert set(paths)=={'arrow','freehand'}
(out/'gesture-export.json').write_text(json.dumps({'passed':True,'cases':results},ensure_ascii=False,indent=2));print(json.dumps(results,ensure_ascii=False))
