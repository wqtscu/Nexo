"""Native DrawingML shapes/text from the actual Matplotlib artist tree.

Curves, text and annotations are native shapes. Scientific micrographs are
embedded pixels with separate editable overlays; no SVG embedding.
The original computed points and original drawing code remain authoritative.
"""
import contextlib, csv, importlib.util, json, math, os, tempfile, zipfile
from collections import Counter
from pathlib import Path
import xml.etree.ElementTree as ET
from matplotlib.backend_bases import RendererBase
from matplotlib.backends.backend_agg import RendererAgg
from matplotlib.figure import Figure
from matplotlib.path import Path as MplPath

VERSION = '1.0'
NS = {'a':'http://schemas.openxmlformats.org/drawingml/2006/main',
      'p':'http://schemas.openxmlformats.org/presentationml/2006/main',
      'r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
for prefix, uri in NS.items(): ET.register_namespace(prefix, uri)
EMU = 12700  # Drawing at 72 dpi: a display unit is a physical point.

def sub(parent, name, attrs=None, text=None):
    prefix, local = name.split(':'); node = ET.SubElement(parent, '{'+NS[prefix]+'}'+local, {k:str(v) for k,v in (attrs or {}).items()})
    if text is not None: node.text = str(text)
    return node

def xml(node): return ET.tostring(node, encoding='utf-8', xml_declaration=True)
def root(name): prefix,local=name.split(':'); return ET.Element('{'+NS[prefix]+'}'+local)
def units(value): return round(float(value)*EMU)

def color(parent, rgb, alpha=None):
    fill=sub(parent,'a:solidFill'); c=sub(fill,'a:srgbClr',{'val':''.join(f'{max(0,min(255,round(v*255))):02X}' for v in rgb[:3])})
    opacity=(rgb[3] if len(rgb)>3 else 1) if alpha is None else alpha
    if opacity<1: sub(c,'a:alpha',{'val':round(max(0,opacity)*100000)})

def tree(parent):
    node=sub(parent,'p:spTree'); nv=sub(node,'p:nvGrpSpPr'); sub(nv,'p:cNvPr',{'id':1,'name':'Scientific figure'}); sub(nv,'p:cNvGrpSpPr'); sub(nv,'p:nvPr')
    xf=sub(sub(node,'p:grpSpPr'),'a:xfrm')
    for name in ['off','ext','chOff','chExt']:
        sub(xf,'a:'+name,{'x':0,'y':0} if name in ['off','chOff'] else {'cx':0,'cy':0})
    return node

class NativeRenderer(RendererBase):
    def __init__(self, width, height):
        super().__init__(); self.width=width; self.height=height
        self.metrics=RendererAgg(math.ceil(width),math.ceil(height),72)
        self.slide=root('p:sld'); self.shapes=tree(sub(self.slide,'p:cSld',{'name':'Editable scientific figure'}))
        self.groups=[]; self.counts=Counter(); self.object_count=0; self.text_count=0; self.images=[]
    def get_canvas_width_height(self): return self.width,self.height
    def points_to_pixels(self, points): return points
    def get_image_magnification(self): return 300/72
    def flipy(self): return True
    def get_text_width_height_descent(self, text, prop, ismath): return self.metrics.get_text_width_height_descent(text, prop, ismath)
    def open_group(self, name, gid=None): self.groups.append(gid or name)
    def close_group(self, name):
        if self.groups: self.groups.pop()
    def shape(self, kind, gid=None):
        label=gid or next((x for x in reversed(self.groups) if x not in ['figure','axes','line2d','text','patch']),kind)
        self.counts[label]+=1; self.object_count+=1
        name=f'{label} / {kind} {self.counts[label]}'
        s=sub(self.shapes,'p:sp'); nv=sub(s,'p:nvSpPr')
        sub(nv,'p:cNvPr',{'id':self.object_count+1,'name':name,'descr':label})
        sub(nv,'p:cNvSpPr',{'txBox':1} if kind=='text' else {}); sub(nv,'p:nvPr')
        return s,sub(s,'p:spPr')
    def draw_image(self, gc, x, y, im, transform=None):
        # Scientific image pixels remain an embedded image; annotations are native shapes.
        import io
        import numpy as np
        from PIL import Image
        if transform is not None: raise ValueError('PPTX 不支持带自由变换的图像')
        image=Image.fromarray(np.flipud(im));buf=io.BytesIO();image.save(buf,format='PNG')
        self.images.append(buf.getvalue());index=len(self.images);self.object_count+=1
        pic=sub(self.shapes,'p:pic');nv=sub(pic,'p:nvPicPr');sub(nv,'p:cNvPr',{'id':self.object_count+1,'name':f'Micrograph pixels {index}'});sub(nv,'p:cNvPicPr');sub(nv,'p:nvPr')
        fill=sub(pic,'p:blipFill');sub(fill,'a:blip',{'{'+NS['r']+'}embed':f'image{index}'});sub(sub(fill,'a:stretch'),'a:fillRect')
        width=im.shape[1]/self.get_image_magnification();height=im.shape[0]/self.get_image_magnification()
        sp=sub(pic,'p:spPr');xf=sub(sp,'a:xfrm');sub(xf,'a:off',{'x':units(x),'y':units(self.height-y-height)});sub(xf,'a:ext',{'cx':units(width),'cy':units(height)});sub(sub(sp,'a:prstGeom',{'prst':'rect'}),'a:avLst')
    def draw_path(self, gc, path, transform, rgbFace=None):
        clip=gc.get_clip_rectangle(); rect=tuple(clip.extents) if clip is not None else None
        segments=[]
        for vertices, code in path.iter_segments(transform, remove_nans=True, clip=rect, curves=True, simplify=False):
            if code==MplPath.STOP: continue
            coords=[(float(vertices[i]),self.height-float(vertices[i+1])) for i in range(0,len(vertices),2)] if code!=MplPath.CLOSEPOLY else []
            segments.append((code,coords))
        coords=[v for _,items in segments for v in items]
        if not coords or any(not math.isfinite(v) for p in coords for v in p): return
        minx=min(x for x,y in coords); miny=min(y for x,y in coords)
        width=max(.01,max(x for x,y in coords)-minx); height=max(.01,max(y for x,y in coords)-miny)
        s,sp=self.shape('path'); xf=sub(sp,'a:xfrm'); sub(xf,'a:off',{'x':units(minx),'y':units(miny)}); sub(xf,'a:ext',{'cx':units(width),'cy':units(height)})
        geom=sub(sp,'a:custGeom')
        for name in ['avLst','gdLst','ahLst','cxnLst']: sub(geom,'a:'+name)
        sub(geom,'a:rect',{'l':0,'t':0,'r':'r','b':'b'})
        p=sub(sub(geom,'a:pathLst'),'a:path',{'w':units(width),'h':units(height),'fill':'norm' if rgbFace is not None else 'none','stroke':1 if gc.get_linewidth()>0 else 0,'extrusionOk':0})
        for code,items in segments:
            name={MplPath.MOVETO:'moveTo',MplPath.LINETO:'lnTo',MplPath.CURVE3:'quadBezTo',MplPath.CURVE4:'cubicBezTo',MplPath.CLOSEPOLY:'close'}.get(code)
            if name is None: raise ValueError('PPTX 路径包含未知指令')
            command=sub(p,'a:'+name)
            for x,y in items: sub(command,'a:pt',{'x':units(x-minx),'y':units(y-miny)})
        if rgbFace is not None: color(sp,rgbFace, gc.get_alpha() if gc.get_forced_alpha() else None)
        else: sub(sp,'a:noFill')
        line=sub(sp,'a:ln',{'w':units(gc.get_linewidth()),'cap':{'butt':'flat','projecting':'sq','round':'rnd'}.get(gc.get_capstyle(),'flat')})
        if gc.get_linewidth()>0:
            color(line,gc.get_rgb(),gc.get_alpha() if gc.get_forced_alpha() else None)
            _,dashes=gc.get_dashes()
            if dashes:
                custom=sub(line,'a:custDash'); values=list(dashes)
                if len(values)%2: values*=2
                for i in range(0,len(values),2): sub(custom,'a:ds',{'d':max(1,round(values[i]/gc.get_linewidth()*100000)),'sp':max(1,round(values[i+1]/gc.get_linewidth()*100000))})
            sub(line,'a:'+{'round':'round','miter':'miter','bevel':'bevel'}.get(gc.get_joinstyle(),'round'))
        else: sub(line,'a:noFill')
    def draw_text(self, gc, x, y, text, prop, angle, ismath=False, mtext=None):
        if not text: return
        if ismath:
            # Log-axis exponent labels remain native editable text glyphs.
            from matplotlib.mathtext import MathTextParser
            from matplotlib.font_manager import FontProperties
            from matplotlib.transforms import Affine2D
            parsed=MathTextParser('path').parse(text,dpi=72,prop=prop)
            theta=math.radians(-angle)
            for glyph in parsed.glyphs:
                # Matplotlib 3.11 adds the font glyph index after Unicode codepoint.
                # Keep editable Unicode text, not the font-specific glyph index.
                if len(glyph)==5:font,size,code,ox,oy=glyph
                elif len(glyph)==6:font,size,code,_glyph_index,ox,oy=glyph
                else:raise ValueError('Unsupported mathtext glyph record')
                dx=ox; dy=-oy
                self.draw_text(gc,x+dx*math.cos(theta)-dy*math.sin(theta),y+dx*math.sin(theta)+dy*math.cos(theta),chr(code),FontProperties(fname=font.fname,size=size),angle,False,mtext)
            for rx,ry,rw,rh in parsed.rects:
                self.draw_path(gc,MplPath.unit_rectangle(),Affine2D().scale(rw,rh).translate(x+rx,self.height-y+ry),gc.get_rgb())
            return
        self.text_count+=1
        width,inkheight,descent=self.get_text_width_height_descent(text,prop,False)
        fontsize=prop.get_size_in_points(); ascent=fontsize*.93
        # The baseline supplied by Matplotlib is already aligned and rotated.
        # OOXML uses a rotated rectangular textbox, so rotate its centre about that baseline.
        boxwidth=max(width+fontsize*.8,fontsize); boxheight=max(fontsize*1.5,inkheight+descent+fontsize*.4)
        theta=math.radians(-angle); dx=boxwidth/2; dy=boxheight/2-ascent
        cx=x+dx*math.cos(theta)-dy*math.sin(theta); cy=y+dx*math.sin(theta)+dy*math.cos(theta)
        s,sp=self.shape('text',mtext.get_gid() if mtext is not None else None)
        xf=sub(sp,'a:xfrm',{'rot':round(-angle*60000)}); sub(xf,'a:off',{'x':units(cx-boxwidth/2),'y':units(cy-boxheight/2)}); sub(xf,'a:ext',{'cx':units(boxwidth),'cy':units(boxheight)})
        sub(sub(sp,'a:prstGeom',{'prst':'rect'}),'a:avLst'); sub(sp,'a:noFill'); sub(sub(sp,'a:ln'),'a:noFill')
        body=sub(s,'p:txBody'); pr=sub(body,'a:bodyPr',{'wrap':'none','lIns':0,'rIns':0,'tIns':0,'bIns':0,'anchor':'t','rtlCol':0}); sub(pr,'a:noAutofit'); sub(body,'a:lstStyle')
        p=sub(body,'a:p'); paragraph=sub(p,'a:pPr',{'algn':'l','marL':0,'marR':0,'indent':0}); sub(paragraph,'a:buNone')
        run=sub(p,'a:r'); weight=prop.get_weight(); bold=weight in ['bold','heavy','semibold','demibold','black'] or (isinstance(weight,(int,float)) and weight>=600)
        rp=sub(run,'a:rPr',{'lang':'zh-CN','sz':round(fontsize*100),'b':int(bold),'i':int(prop.get_style()!='normal'),'dirty':0})
        color(rp,gc.get_rgb(),gc.get_alpha() if gc.get_forced_alpha() else None)
        sub(rp,'a:latin',{'typeface':prop.get_family()[0]}); sub(rp,'a:ea',{'typeface':'Noto Sans SC'}); sub(rp,'a:cs',{'typeface':prop.get_family()[0]})
        sub(run,'a:t',text=text); sub(p,'a:endParaRPr',{'lang':'zh-CN','sz':round(fontsize*100)})

def rels(entries):
    node=ET.Element('Relationships',xmlns='http://schemas.openxmlformats.org/package/2006/relationships')
    for rid,typ,target in entries: ET.SubElement(node,'Relationship',Id=rid,Type=typ if typ.startswith('http') else NS['r']+'/'+typ,Target=target)
    return xml(node)

def pack(renderer, target, attribution):
    w,h=units(renderer.width),units(renderer.height)
    presentation=root('p:presentation'); masters=sub(presentation,'p:sldMasterIdLst'); sub(masters,'p:sldMasterId',{'id':2147483648,'{'+NS['r']+'}id':'rId1'})
    notesmasters=sub(presentation,'p:notesMasterIdLst'); sub(notesmasters,'p:notesMasterId',{'{'+NS['r']+'}id':'rId3'})
    slides=sub(presentation,'p:sldIdLst'); sub(slides,'p:sldId',{'id':256,'{'+NS['r']+'}id':'rId2'})
    sub(presentation,'p:sldSz',{'cx':w,'cy':h,'type':'custom'}); sub(presentation,'p:notesSz',{'cx':6858000,'cy':9144000}); sub(presentation,'p:defaultTextStyle')
    sub(sub(renderer.slide,'p:clrMapOvr'),'a:masterClrMapping')
    clrmap={'bg1':'lt1','tx1':'dk1','bg2':'lt2','tx2':'dk2',**{f'accent{i}':f'accent{i}' for i in range(1,7)},'hlink':'hlink','folHlink':'folHlink'}
    master=root('p:sldMaster'); tree(sub(master,'p:cSld')); sub(master,'p:clrMap',clrmap); sub(sub(master,'p:sldLayoutIdLst'),'p:sldLayoutId',{'id':2147483649,'{'+NS['r']+'}id':'rId1'})
    styles=sub(master,'p:txStyles')
    for name in ['titleStyle','bodyStyle','otherStyle']:sub(styles,'p:'+name)
    layout=root('p:sldLayout'); layout.set('type','blank'); layout.set('preserve','1'); tree(sub(layout,'p:cSld',{'name':'Scientific figure'})); sub(sub(layout,'p:clrMapOvr'),'a:masterClrMapping')
    notesmaster=root('p:notesMaster'); tree(sub(notesmaster,'p:cSld')); sub(notesmaster,'p:clrMap',clrmap); sub(notesmaster,'p:notesStyle')
    notes=root('p:notes'); nt=tree(sub(notes,'p:cSld')); s=sub(nt,'p:sp'); nv=sub(s,'p:nvSpPr'); sub(nv,'p:cNvPr',{'id':2,'name':'Sources and reproducibility'}); sub(nv,'p:cNvSpPr'); sub(sub(nv,'p:nvPr'),'p:ph',{'type':'body','idx':1}); sub(s,'p:spPr')
    body=sub(s,'p:txBody'); sub(body,'a:bodyPr'); sub(body,'a:lstStyle')
    for text in ('Native editable objects; graph data and parameters remain in the optional project package.\n'+(attribution or '')).splitlines():
        p=sub(body,'a:p'); r=sub(p,'a:r'); sub(r,'a:rPr',{'lang':'zh-CN'}); sub(r,'a:t',text=text)
    sub(sub(notes,'p:clrMapOvr'),'a:masterClrMapping')
    theme=root('a:theme'); theme.set('name','VoltFigure'); el=sub(theme,'a:themeElements'); scheme=sub(el,'a:clrScheme',{'name':'Scientific figure'})
    for name,value in [('dk1','000000'),('lt1','FFFFFF'),('dk2','333333'),('lt2','F2F2F2'),('accent1','0072B2'),('accent2','D55E00'),('accent3','009E73'),('accent4','CC79A7'),('accent5','E69F00'),('accent6','56B4E9'),('hlink','0563C1'),('folHlink','954F72')]: sub(sub(scheme,'a:'+name),'a:srgbClr',{'val':value})
    fonts=sub(el,'a:fontScheme',{'name':'Scientific typography'})
    for name in ['majorFont','minorFont']:
        f=sub(fonts,'a:'+name)
        for script,face in [('latin','DejaVu Sans'),('ea','Noto Sans SC'),('cs','DejaVu Sans')]: sub(f,'a:'+script,{'typeface':face})
    fmt=sub(el,'a:fmtScheme',{'name':'Scientific objects'})
    for name in ['fillStyleLst','bgFillStyleLst']:
        f=sub(fmt,'a:'+name)
        for i in range(3): sub(sub(f,'a:solidFill'),'a:schemeClr',{'val':'phClr'})
    lines=sub(fmt,'a:lnStyleLst')
    for width in [6350,12700,19050]:
        line=sub(lines,'a:ln',{'w':width}); sub(sub(line,'a:solidFill'),'a:schemeClr',{'val':'phClr'}); sub(line,'a:prstDash',{'val':'solid'})
    effects=sub(fmt,'a:effectStyleLst')
    for i in range(3): sub(sub(effects,'a:effectStyle'),'a:effectLst')
    # Schema order of format lists is significant.
    fmt[:]=sorted(fmt,key=lambda n:['fillStyleLst','lnStyleLst','effectStyleLst','bgFillStyleLst'].index(n.tag.split('}')[-1]))
    parts={'ppt/presentation.xml':xml(presentation),'ppt/slides/slide1.xml':xml(renderer.slide),'ppt/slideMasters/slideMaster1.xml':xml(master),'ppt/slideLayouts/slideLayout1.xml':xml(layout),'ppt/notesMasters/notesMaster1.xml':xml(notesmaster),'ppt/notesSlides/notesSlide1.xml':xml(notes),'ppt/theme/theme1.xml':xml(theme),
           '_rels/.rels':rels([('rId1','officeDocument','ppt/presentation.xml'),('rId2','http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties','docProps/core.xml')]),
           'ppt/_rels/presentation.xml.rels':rels([('rId1','slideMaster','slideMasters/slideMaster1.xml'),('rId2','slide','slides/slide1.xml'),('rId3','notesMaster','notesMasters/notesMaster1.xml'),('rId4','theme','theme/theme1.xml')]),
           'ppt/slides/_rels/slide1.xml.rels':rels([('rId1','slideLayout','../slideLayouts/slideLayout1.xml'),('rId2','notesSlide','../notesSlides/notesSlide1.xml')]),
           'ppt/slideMasters/_rels/slideMaster1.xml.rels':rels([('rId1','slideLayout','../slideLayouts/slideLayout1.xml'),('rId2','theme','../theme/theme1.xml')]),
           'ppt/slideLayouts/_rels/slideLayout1.xml.rels':rels([('rId1','slideMaster','../slideMasters/slideMaster1.xml')]),
           'ppt/notesMasters/_rels/notesMaster1.xml.rels':rels([('rId1','theme','../theme/theme2.xml')]),
           'ppt/notesSlides/_rels/notesSlide1.xml.rels':rels([('rId1','slide','../slides/slide1.xml'),('rId2','notesMaster','../notesMasters/notesMaster1.xml')])}
    parts['ppt/theme/theme2.xml']=xml(theme)
    cp=ET.Element('cp:coreProperties',{'xmlns:cp':'http://schemas.openxmlformats.org/package/2006/metadata/core-properties','xmlns:dc':'http://purl.org/dc/elements/1.1/'})
    ET.SubElement(cp,'dc:title').text='Editable scientific figure'; ET.SubElement(cp,'dc:creator').text='VoltFigure Studio'; ET.SubElement(cp,'dc:description').text=attribution or ''; parts['docProps/core.xml']=xml(cp)
    ct=ET.Element('Types',xmlns='http://schemas.openxmlformats.org/package/2006/content-types'); ET.SubElement(ct,'Default',Extension='rels',ContentType='application/vnd.openxmlformats-package.relationships+xml'); ET.SubElement(ct,'Default',Extension='xml',ContentType='application/xml')
    types={'presentation':'presentation.main','slide':'slide','slideMaster':'slideMaster','slideLayout':'slideLayout','notesMaster':'notesMaster','notesSlide':'notesSlide'}
    for part in parts:
        if part.endswith('.rels'): continue
        base=part.split('/')[-1]
        kind=next((value for key,value in sorted(types.items(),key=lambda x:-len(x[0])) if base.startswith(key)),None)
        content='application/vnd.openxmlformats-officedocument.presentationml.'+kind+'+xml' if kind else ('application/vnd.openxmlformats-officedocument.theme+xml' if part.startswith('ppt/theme/') else 'application/vnd.openxmlformats-package.core-properties+xml')
        ET.SubElement(ct,'Override',PartName='/'+part,ContentType=content)
    if renderer.images:
        ET.SubElement(ct,'Default',Extension='png',ContentType='image/png')
        parts['ppt/slides/_rels/slide1.xml.rels']=rels([('rId1','slideLayout','../slideLayouts/slideLayout1.xml'),('rId2','notesSlide','../notesSlides/notesSlide1.xml')]+[(f'image{i}','image',f'../media/image{i}.png') for i in range(1,len(renderer.images)+1)])
        for i,blob in enumerate(renderer.images,1): parts[f'ppt/media/image{i}.png']=blob
    parts['[Content_Types].xml']=xml(ct)
    with zipfile.ZipFile(target,'w',zipfile.ZIP_DEFLATED) as z:
        for name,data in sorted(parts.items()):
            info=zipfile.ZipInfo(name,date_time=(1980,1,1,0,0,0)); info.compress_type=zipfile.ZIP_DEFLATED; info.external_attr=0o644<<16; z.writestr(info,data)
    return {'native_objects':renderer.object_count,'embedded_images':len(renderer.images),'text_boxes':renderer.text_count,'renderer_version':VERSION,'slide_size_pt':[renderer.width,renderer.height]}

def write_pptx(fig, target, attribution=None):
    original=fig.dpi
    try:
        fig.set_dpi(72); w,h=fig.get_size_inches()*72; renderer=NativeRenderer(w,h); fig.draw(renderer)
        return pack(renderer,Path(target),attribution)
    finally: fig.set_dpi(original)

@contextlib.contextmanager
def capture_native(target, attribution=None):
    """Replay a verified older drawer without changing its source or its original images."""
    original=Figure.savefig
    def save(fig, file, *args, **kwargs):
        result=original(fig,file,*args,**kwargs)
        if Path(file).suffix.lower()=='.png': write_pptx(fig,Path(target)/'figure.pptx',attribution)
        return result
    Figure.savefig=save
    try: yield
    finally: Figure.savefig=original

def replay(artifact, output):
    src=Path(artifact); config=json.loads((src/'config.json').read_text()); spec=json.loads((src/'plot_spec.json').read_text()); points=[]
    with (src/'plot_data.csv').open(newline='',encoding='utf-8') as f:
        for row in csv.DictReader(f):
            points.append({k:int(v) if spec['point_field_types'][k]=='integer' else float(v) if spec['point_field_types'][k]=='number' else v for k,v in row.items() if v!=''})
    module_spec=importlib.util.spec_from_file_location('verified_legacy_visualizer',src/'code/visualizer.py'); module=importlib.util.module_from_spec(module_spec)
    previous={k:os.environ.get(k) for k in ['VOLTF_FONT_DIR','VOLTF_FONT_PATH']}
    os.environ['VOLTF_FONT_DIR']=str(src/'code/fonts'); os.environ['VOLTF_FONT_PATH']=str(src/'code/fonts/NotoSansSC-Regular.ttf')
    try:
        module_spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory(prefix='voltfigure-native-') as temp:
            with capture_native(temp,spec.get('attribution') or (src/'caption.txt').read_text()):
                module.draw_plot(points,spec['xlabel'],spec['ylabel'],config,temp,spec.get('attribution'))
            # Protect the claim that replay used this version's actual geometry.
            import hashlib
            expected=json.loads((src/'project.json').read_text())['reproducibility']['expected_figures']
            for ext in ['svg','pdf','png']:
                if hashlib.sha256((Path(temp)/('figure.'+ext)).read_bytes()).hexdigest()!=expected[ext]: raise ValueError('旧版本复现不一致，未导出 PPTX：'+ext)
            Path(output).write_bytes((Path(temp)/'figure.pptx').read_bytes())
    finally:
        for k,v in previous.items():
            if v is None: os.environ.pop(k,None)
            else: os.environ[k]=v
