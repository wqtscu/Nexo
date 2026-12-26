"""Verify the actual selected-point/segment artifact and its portable export."""
import json,subprocess,sys,zipfile,xml.etree.ElementTree as ET
from pathlib import Path
root=Path(__file__).resolve().parents[1];sys.path.insert(0,str(root/'backend'))
from exporter import bundle
version=json.loads((root/'package.json').read_text())['version'];out=root/'outputs'/('v'+version)
p=Path(json.loads((out/'selection-levels.json').read_text())['artifact']['out'])
ns={'p':'http://schemas.openxmlformats.org/presentationml/2006/main','a':'http://schemas.openxmlformats.org/drawingml/2006/main'}
with zipfile.ZipFile(p/'figure.pptx') as z:
 slide=ET.fromstring(z.read('ppt/slides/slide1.xml'));names=[x.attrib.get('name','') for x in slide.findall('.//p:cNvPr',ns)]
 assert any(x.startswith('segment_style_') for x in names)
 assert any(x.startswith('series_markers_') for x in names)
 assert not slide.findall('.//p:pic',ns)
 assert len(slide.findall('.//a:t',ns))>10
target=out/('selection-export-'+p.name[:8]);bundle(p,target,['png','svg','pptx'])
r=subprocess.run([sys.executable,str(target/'code/reproduce.py'),'--verify'],capture_output=True,text=True,cwd=target)
report={'passed':r.returncode==0,'path':str(target),'independent_segment_shapes':sum(x.startswith('segment_style_') for x in names),'marker_shapes':sum(x.startswith('series_markers_') for x in names),'native_pptx_no_raster':True,'reproduction_stdout':r.stdout,'reproduction_stderr':r.stderr}
(out/'selection-export.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report,ensure_ascii=False));assert r.returncode==0
