"""Bounded OOXML image inventory. Images are appearance evidence, never data.
Supports drawing anchors and Excel rich-value in-cell images without saving XLSX.
Only internal PNG/JPEG media are read; relationships are never fetched.
"""
import hashlib
import io
import posixpath
import zipfile
from pathlib import Path
import xml.etree.ElementTree as ET
from PIL import Image

S='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
R='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
P='http://schemas.openxmlformats.org/package/2006/relationships'
D='http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
A='http://schemas.openxmlformats.org/drawingml/2006/main'
MAX_IMAGE=12*1024*1024

def _path(part,target):
    if not target or '\\' in target or ':' in target or '?' in target or '#' in target:raise ValueError('Invalid workbook relationship')
    resolved=posixpath.normpath(posixpath.join(posixpath.dirname(part),target)) if not target.startswith('/') else target[1:]
    if resolved.startswith('../') or not resolved.startswith('xl/'):raise ValueError('Workbook relationship leaves xl/')
    return resolved

def _bytes(z,part,limit):
    info=z.getinfo(part)
    if info.file_size>limit or info.flag_bits&1:raise ValueError('Oversized or encrypted workbook part')
    return z.read(info)

def _xml(z,part):
    data=_bytes(z,part,32*1024*1024)
    if b'<!DOCTYPE' in data.upper() or b'<!ENTITY' in data.upper():raise ValueError('Unsupported XML declaration')
    return ET.fromstring(data)

def _rels(z,part):
    name=posixpath.join(posixpath.dirname(part),'_rels',posixpath.basename(part)+'.rels')
    if name not in z.namelist():return {}
    return {r.get('Id'):{'path':_path(part,r.get('Target','')),'type':r.get('Type','')} for r in _xml(z,name) if r.get('TargetMode')!='External'}

def _at(items,value):
    index=int(value)
    if index<0 or index>=len(items):raise ValueError('Invalid workbook relationship index')
    return items[index]

def _children(element,name):return [x for x in element if x.tag.rsplit('}',1)[-1]==name]
def _find(element,name):return next((x for x in element.iter() if x.tag.rsplit('}',1)[-1]==name),None)

def _inventory(z):
    from openpyxl.utils.cell import get_column_letter
    wr=_rels(z,'xl/workbook.xml');sheets=[]
    for node in _xml(z,'xl/workbook.xml').findall(f'{{{S}}}sheets/{{{S}}}sheet'):
        relation=wr.get(node.get(f'{{{R}}}id'))
        if relation:sheets.append((node.get('name'),relation['path']))
    found=[];warnings=[]
    def add(sheet,cell,part,kind):
        if len(found)>=128:raise ValueError('Workbook has more than 128 image anchors')
        if not part.startswith('xl/media/') or posixpath.dirname(part)!='xl/media':raise ValueError('Image relationship must point to xl/media/')
        data=_bytes(z,part,MAX_IMAGE)
        try:
            with Image.open(io.BytesIO(data)) as image:
                width,height=image.size;fmt=image.format
                if fmt not in ('PNG','JPEG') or getattr(image,'n_frames',1)!=1:raise ValueError('Only static PNG/JPEG workbook images are supported')
                if width<1 or height<1 or width>16000 or height>16000 or width*height>40000000:raise ValueError('Workbook image exceeds pixel limit')
                image.verify()
        except (OSError,Image.DecompressionBombError) as error:raise ValueError('Invalid workbook image') from error
        key='image-'+hashlib.sha256(f'{sheet}\0{cell}\0{part}\0{kind}'.encode()).hexdigest()[:24]
        found.append({'image_id':key,'sheet':sheet,'cell':cell,'kind':kind,'part':part,'width':width,'height':height,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'extension':'.png' if fmt=='PNG' else '.jpg'})
    # Resolve the complete valueMetadata -> rich value -> image relation chain.
    bytype={v['type'].rsplit('/',1)[-1]:v['path'] for v in wr.values()}
    rich={}
    required=('sheetMetadata','rdRichValue','rdRichValueStructure','richValueRel')
    if all(t in bytype for t in required):
        metadata=_xml(z,bytype['sheetMetadata']);types=_children(metadata.find(f'{{{S}}}metadataTypes'),'metadataType')
        rich_type=next((i+1 for i,t in enumerate(types) if t.get('name')=='XLRICHVALUE'),None)
        futures=next((x for x in metadata if x.tag.endswith('}futureMetadata') and x.get('name')=='XLRICHVALUE'),None)
        future_records=list(futures) if futures is not None else []
        structure=_xml(z,bytype['rdRichValueStructure']);structures=_children(structure,'s')
        records=_children(_xml(z,bytype['rdRichValue']),'rv')
        relation_part=bytype['richValueRel'];relations=_children(_xml(z,relation_part),'rel');rr=_rels(z,relation_part)
        values=metadata.find(f'{{{S}}}valueMetadata')
        for index,block in enumerate(list(values) if values is not None else []):
            try:
                rc=next(x for x in block if int(x.get('t','0'))==rich_type)
                rvb=_find(_at(future_records,rc.get('v')),'rvb');rv=_at(records,rvb.get('i'))
                struct=_at(structures,rv.get('s'))
                if struct.get('t')!='_localImage':continue
                keys=[x.get('n') for x in _children(struct,'k')];values=[x.text for x in _children(rv,'v')]
                rel_index=int(values[keys.index('_rvRel:LocalImageIdentifier')])
                if rel_index<0:raise ValueError('Negative rich image index')
                relationship=rr[relations[rel_index].get(f'{{{R}}}id')]
                if relationship['type'].endswith('/image'):rich[index+1]=relationship['path']
            except (StopIteration,KeyError,IndexError,AttributeError,TypeError,ValueError):
                warnings.append('An in-cell rich value could not be resolved to an internal image.')
    for sheet,part in sheets:
        xml=_xml(z,part)
        for cell in xml.findall(f'.//{{{S}}}c'):
            vm=cell.get('vm')
            if vm and vm.isdigit() and int(vm) in rich:add(sheet,cell.get('r'),rich[int(vm)],'in_cell')
        sr=_rels(z,part)
        for drawing in xml.findall(f'{{{S}}}drawing'):
            relationship=sr.get(drawing.get(f'{{{R}}}id'))
            if not relationship:continue
            dp=relationship['path'];dr=_rels(z,dp)
            for anchor in _xml(z,dp):
                origin=anchor.find(f'{{{D}}}from');cell=None
                if origin is not None:cell=get_column_letter(int(origin.findtext(f'{{{D}}}col'))+1)+str(int(origin.findtext(f'{{{D}}}row'))+1)
                for blip in anchor.findall(f'.//{{{A}}}blip'):
                    relation=dr.get(blip.get(f'{{{R}}}embed'))
                    if relation and relation['type'].endswith('/image'):add(sheet,cell,relation['path'],'drawing')
    return found,list(dict.fromkeys(warnings))

def inventory(path):
    path=Path(path)
    if path.suffix.lower()!='.xlsx' or path.stat().st_size>100*1024*1024:raise ValueError('Expected XLSX up to 100 MB')
    with zipfile.ZipFile(path) as z:
        infos=z.infolist()
        if len(infos)>20000 or sum(i.file_size for i in infos)>256*1024*1024 or len(set(z.namelist()))!=len(infos):raise ValueError('Workbook archive exceeds safe limits or has duplicate parts')
        images,warnings=_inventory(z)
    return {'workbook_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'images':images,'image_warnings':warnings,'image_note':'Embedded images are appearance references, not source measurements. An in-cell image may display #VALUE! in a non-rendering reader.'}

def extract(req):
    result=inventory(req['path'])
    if req.get('workbook_sha256')!=result['workbook_sha256']:raise ValueError('Workbook changed since inspection; inspect again')
    image=next((x for x in result['images'] if x['image_id']==req['image_id']),None)
    if not image:raise ValueError('Image was not found in this workbook')
    with zipfile.ZipFile(req['path']) as z:data=_bytes(z,image['part'],MAX_IMAGE)
    if hashlib.sha256(data).hexdigest()!=image['sha256']:raise ValueError('Workbook image changed during extraction')
    target=Path(req['target']);target.mkdir(parents=True,exist_ok=False)
    output=target/('reference'+image['extension']);output.write_bytes(data)
    return {'path':str(output),'provenance':{**image,'workbook_sha256':result['workbook_sha256'],'workbook_name':Path(req['path']).name}}
