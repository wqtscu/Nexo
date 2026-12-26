"""Assemble immutable scientific panels; preserve SVG and native PPTX objects."""
import base64,copy,hashlib,json,math,os,posixpath,shutil,zipfile
from pathlib import Path
import xml.etree.ElementTree as ET
from PIL import Image,ImageDraw,ImageFont,PngImagePlugin
SVG='http://www.w3.org/2000/svg'
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def write(p,v):Path(p).write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n')
def link_or_copy(a,b):
    try:os.link(a,b)
    except OSError:shutil.copy2(a,b)
def layout(s,n):
    if not isinstance(s,dict) or set(s)-{'columns','width_mm','height_mm','gap_mm','margin_mm','label_pt','labels','frames'}:raise ValueError('Invalid composition layout')
    if not isinstance(n,int) or not 1<=n<=12:raise ValueError('Invalid panel count')
    def num(k,d,lo,hi):
        v=s.get(k,d)
        if isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) or not lo<=v<=hi:raise ValueError('Invalid composition '+k)
        return v
    cols=num('columns',min(2,n),1,4)
    if int(cols)!=cols:raise ValueError('columns must be integer')
    cols=int(cols);rows=math.ceil(n/cols);w=num('width_mm',180,60,400);gap=num('gap_mm',3,0,20);margin=num('margin_mm',4,0,20)
    h=num('height_mm',rows*(w-2*margin-(cols-1)*gap)/cols*.8+2*margin+(rows-1)*gap,50,500);font=num('label_pt',10,4,24);labels=s.get('labels',True)
    if not isinstance(labels,bool):raise ValueError('labels must be boolean')
    cw=(w-2*margin-(cols-1)*gap)/cols;ch=(h-2*margin-(rows-1)*gap)/rows;lh=font*25.4/72+1 if labels else 0
    spec=dict(columns=cols,width_mm=w,height_mm=h,gap_mm=gap,margin_mm=margin,label_pt=font,labels=labels)
    if s.get('frames') is not None:
        frames=s['frames'];cells=[]
        if not isinstance(frames,list) or len(frames)!=n:raise ValueError('每个组图面板需要对应一个位置框')
        for frame in frames:
            if not isinstance(frame,dict) or set(frame)!={'x_mm','y_mm','width_mm','height_mm'}:raise ValueError('组图位置框格式无效')
            x,y,fw,fh=[frame[k] for k in ['x_mm','y_mm','width_mm','height_mm']]
            if any(isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) for v in [x,y,fw,fh]) or x<0 or y<0 or fw<10 or fh<10+lh or x+fw>w+1e-6 or y+fh>h+1e-6:raise ValueError('组图面板超出页面或尺寸过小')
            cells.append((x,y,fw,fh,lh))
        spec['frames']=frames
        return spec,cells
    if min(cw,ch-lh)<10:raise ValueError('组图画布不足，请增大尺寸或减少间距')
    return spec,[(margin+i%cols*(cw+gap),margin+i//cols*(ch+gap),cw,ch,lh) for i in range(n)]
def draw(recipe,base,target):
    from native_pptx import NativeRenderer,sub,units,NS,pack
    from matplotlib import font_manager
    from visualizer import register_system_arial
    register_system_arial();base=Path(base);target=Path(target);target.mkdir(parents=True,exist_ok=True)
    spec,cells=layout(recipe['layout'],len(recipe['panels']));w,h=spec['width_mm'],spec['height_mm'];pt=72/25.4;px=300/25.4
    canvas=Image.new('RGB',(round(w*px),round(h*px)),'white');painter=ImageDraw.Draw(canvas)
    font=ImageFont.truetype(font_manager.findfont(font_manager.FontProperties(family='Arial',weight='bold'),fallback_to_default=False),round(spec['label_pt']*300/72))
    svg=ET.Element('{'+SVG+'}svg',{'width':f'{w}mm','height':f'{h}mm','viewBox':f'0 0 {w*pt} {h*pt}'})
    ET.SubElement(svg,'{'+SVG+'}rect',{'width':'100%','height':'100%','fill':'white'});ET.SubElement(svg,'{'+SVG+'}metadata').text=recipe.get('attribution','')
    renderer=NativeRenderer(w*pt,h*pt)
    for i,(panel,(x,y,cw,ch,lh)) in enumerate(zip(recipe['panels'],cells)):
        with Image.open(base/panel['png']) as image:
            iw,ih=image.size;f=min(cw/iw,(ch-lh)/ih);pw,ph=iw*f,ih*f;ox,oy=x+(cw-pw)/2,y+lh+(ch-lh-ph)/2
            canvas.paste(image.convert('RGB').resize((max(1,round(pw*px)),max(1,round(ph*px))),Image.Resampling.LANCZOS),(round(ox*px),round(oy*px)))
        label=panel.get('label',chr(97+i)) if spec['labels'] else ''
        if label:
            painter.text((round(x*px),round(y*px)),label,fill='black',font=font,anchor='lt')
            ET.SubElement(svg,'{'+SVG+'}text',{'x':str(x*pt),'y':str(y*pt+spec['label_pt']*.85),'font-family':'Arial','font-weight':'bold','font-size':str(spec['label_pt'])}).text=label
            shape,props=renderer.shape('text',f'Panel {label}');xf=sub(props,'a:xfrm');sub(xf,'a:off',{'x':units(x*pt),'y':units(y*pt)});sub(xf,'a:ext',{'cx':units(cw*pt),'cy':units(lh*pt)});sub(sub(props,'a:prstGeom',{'prst':'rect'}),'a:avLst');sub(props,'a:noFill')
            body=sub(shape,'p:txBody');sub(body,'a:bodyPr',{'lIns':0,'rIns':0,'tIns':0,'bIns':0});sub(body,'a:lstStyle');r=sub(sub(body,'a:p'),'a:r');rp=sub(r,'a:rPr',{'sz':round(spec['label_pt']*100),'b':1});sub(rp,'a:latin',{'typeface':'Arial'});sub(sub(rp,'a:solidFill'),'a:srgbClr',{'val':'000000'});sub(r,'a:t',text=label);renderer.text_count+=1
        if panel.get('svg'):
            child=ET.fromstring((base/panel['svg']).read_bytes());ids={e.get('id'):f'p{i}_{e.get("id")}' for e in child.iter() if e.get('id')}
            for e in child.iter():
                for key,value in list(e.attrib.items()):
                    if key=='id':e.set(key,ids[value]);continue
                    for old,new in ids.items():value=value.replace('url(#'+old+')','url(#'+new+')');value='#'+new if value=='#'+old else value
                    e.set(key,value)
            for k,v in dict(x=ox*pt,y=oy*pt,width=pw*pt,height=ph*pt).items():child.set(k,str(v))
            svg.append(child)
        else:
            ET.SubElement(svg,'{'+SVG+'}image',{'x':str(ox*pt),'y':str(oy*pt),'width':str(pw*pt),'height':str(ph*pt),'{http://www.w3.org/1999/xlink}href':'data:image/png;base64,'+base64.b64encode((base/panel['png']).read_bytes()).decode()})
        if panel.get('pptx'):
            with zipfile.ZipFile(base/panel['pptx']) as z:
                src=ET.fromstring(z.read('ppt/slides/slide1.xml'));size=ET.fromstring(z.read('ppt/presentation.xml')).find('p:sldSz',NS)
                group=sub(renderer.shapes,'p:grpSp');nv=sub(group,'p:nvGrpSpPr');renderer.object_count+=1;sub(nv,'p:cNvPr',{'id':renderer.object_count+1,'name':f'Panel {label or i+1} / {panel["title"]}'});sub(nv,'p:cNvGrpSpPr');sub(nv,'p:nvPr');xf=sub(sub(group,'p:grpSpPr'),'a:xfrm');sub(xf,'a:off',{'x':units(ox*pt),'y':units(oy*pt)});sub(xf,'a:ext',{'cx':units(pw*pt),'cy':units(ph*pt)});sub(xf,'a:chOff',{'x':0,'y':0});sub(xf,'a:chExt',{k:size.get(k) for k in ['cx','cy']})
                relmap={}
                for rel in ET.fromstring(z.read('ppt/slides/_rels/slide1.xml.rels')):
                    if rel.get('Type','').endswith('/image'):
                        media=posixpath.normpath(posixpath.join('ppt/slides',rel.get('Target','')))
                        if not media.startswith('ppt/media/') or not media.endswith('.png'):raise ValueError('Unsupported panel media')
                        renderer.images.append(z.read(media));relmap[rel.get('Id')]='image'+str(len(renderer.images))
                for e in src.find('p:cSld/p:spTree',NS):
                    if e.tag in ['{'+NS['p']+'}nvGrpSpPr','{'+NS['p']+'}grpSpPr']:continue
                    node=copy.deepcopy(e)
                    for item in node.iter():
                        if item.tag=='{'+NS['p']+'}cNvPr':renderer.object_count+=1;item.set('id',str(renderer.object_count+1))
                        if item.tag=='{'+NS['a']+'}t':renderer.text_count+=1
                        rid=item.get('{'+NS['r']+'}embed')
                        if rid:item.set('{'+NS['r']+'}embed',relmap[rid])
                    group.append(node)
        else:
            renderer.images.append((base/panel['png']).read_bytes());renderer.object_count+=1;pic=sub(renderer.shapes,'p:pic');nv=sub(pic,'p:nvPicPr');sub(nv,'p:cNvPr',{'id':renderer.object_count+1,'name':panel['title']});sub(nv,'p:cNvPicPr');sub(nv,'p:nvPr');fill=sub(pic,'p:blipFill');sub(fill,'a:blip',{'{'+NS['r']+'}embed':'image'+str(len(renderer.images))});sub(sub(fill,'a:stretch'),'a:fillRect');props=sub(pic,'p:spPr');xf=sub(props,'a:xfrm');sub(xf,'a:off',{'x':units(ox*pt),'y':units(oy*pt)});sub(xf,'a:ext',{'cx':units(pw*pt),'cy':units(ph*pt)});sub(sub(props,'a:prstGeom',{'prst':'rect'}),'a:avLst')
    meta=PngImagePlugin.PngInfo();meta.add_text('Attribution',recipe.get('attribution',''));canvas.save(target/'figure.png',pnginfo=meta,dpi=(300,300));canvas.thumbnail((1200,1200));canvas.save(target/'preview.png');ET.ElementTree(svg).write(target/'figure.svg',encoding='utf-8',xml_declaration=True)
    return pack(renderer,target/'figure.pptx',recipe.get('attribution',''))
def render(req):
    from exporter import verified
    from plot_engine import portable_source, seal_sources
    origins = []
    out=Path(req['out']);out.mkdir(parents=True,exist_ok=False);panels=[];credits=[]
    for i,s in enumerate(req['sources']):
        target=out/'panels'/str(i+1);target.parent.mkdir(exist_ok=True);common={k:s[k] for k in ['figure_id','artifact_id','version','dataset_id','title','label'] if k in s}
        if 'artifact' in s:
            src, child, _ = verified(s['artifact'])
            entries = child.get('provenance', {}).get('sources') or [
                portable_source(item.get('origin'), item['data'], item['input_sha256'])
                for item in child.get('inputs', []) if item.get('input_sha256')]
            for entry in entries:
                origins.append(dict(entry, panel=i+1))
            shutil.copytree(src,target,copy_function=link_or_copy);panels.append({**common,**{e:f'panels/{i+1}/figure.{e}' for e in ['png','svg','pptx']}});credits.append((src/'caption.txt').read_text() if (src/'caption.txt').exists() else '')
        else:
            origins.append(dict(portable_source(s.get('origin'), s['raw'], sha(s['raw'])), panel=i+1))
            target.mkdir();link_or_copy(s['image'],target/'figure.png');link_or_copy(s['raw'],target/('source'+Path(s['raw']).suffix));link_or_copy(s['metadata'],target/'metadata.json');panels.append({**common,'png':f'panels/{i+1}/figure.png','raster':True});metadata=json.loads(Path(s['metadata']).read_text());credits.append('; '.join(str(metadata.get(k,'')) for k in ['title','creator','source_url','license','license_url','sample_identity'] if metadata.get(k)))
    write(out/'config.json', req['config'])
    provenance = seal_sources(out, origins, method='composition')
    credits.insert(0, provenance['token'])
    spec,_=layout(req.get('layout',{}),len(panels));recipe={'schema_version':1,'layout':spec,'panels':panels,'attribution':'\n'.join(credits)};write(out/'composition.json',recipe);result=draw(recipe,out,out);(out/'caption.txt').write_text(recipe['attribution'])
    code=out/'code';code.mkdir();src=Path(__file__).parent
    for name in ['composition.py','native_pptx.py','visualizer.py','visualization_requirements.txt']:shutil.copy2(src/name,code/name)
    from exporter import code_license
    code_license(code)
    (code/'reproduce.py').write_text("from pathlib import Path\nimport json,sys\nfrom composition import draw\nb=Path(__file__).resolve().parent.parent\nr=b/'composition.json' if (b/'composition.json').exists() else b/'metadata/composition.json'\ndraw(json.loads(r.read_text()),b,Path(sys.argv[1]) if len(sys.argv)>1 else b/'regenerated')\n")
    proof={'expected_figures':{e:sha(out/('figure.'+e)) for e in ['png','svg','pptx']},'files':{str(f.relative_to(out)):sha(f) for f in sorted(out.rglob('*')) if f.is_file()}}
    project={'composition':True,'provenance':provenance,'panel_sources':[{k:v for k,v in p.items() if k not in ['png','svg','pptx']} for p in panels],'embedded_attribution':True,'raster_source':any(p.get('raster') for p in panels),'series':[],'calculations':[{'steps':[{'method':'frozen-panel-assembly','panel_count':len(panels),'measurement_values_unchanged':True}]}],'reproducibility':proof,'native_pptx':result,'warnings':['照片为独立像素图片；图表曲线、坐标、文字保持矢量。']};write(out/'project.json',project)
    return {'config':req['config'],'project':project,'rows':0,'warnings':project['warnings']}
def verified(artifact):
    src=Path(artifact).resolve();project=json.loads((src/'project.json').read_text());proof=project['reproducibility']
    for name,value in proof['files'].items():
        f=(src/name).resolve()
        if not f.is_relative_to(src) or sha(f)!=value:raise ValueError('组图快照校验失败：'+name)
    return src,project,proof
def export(artifact,target,formats,project=False):
    src,record,proof=verified(artifact);dst=Path(target).resolve()
    if dst==src or src in dst.parents:raise ValueError('Cannot overwrite source')
    if any(e not in ['png','svg','pptx'] for e in formats):raise ValueError('组图支持 PNG、SVG 和原生 PPTX；PDF 尚未提供，请使用 SVG 或 PPTX。')
    dst.mkdir(parents=True,exist_ok=False)
    try:
        figures=dst/'figures' if project else dst;figures.mkdir(exist_ok=True)
        for e in formats:shutil.copy2(src/('figure.'+e),figures/('figure.'+e))
        if project:
            from exporter import bundle
            (dst/'metadata').mkdir();(dst/'data').mkdir();shutil.copytree(src/'code',dst/'code');recipe=json.loads((src/'composition.json').read_text())
            for i,p in enumerate(recipe['panels']):
                source=src/'panels'/str(i+1);prefix=f'sources/{i+1}'
                if (source/'project.json').exists():bundle(source,dst/prefix,['png','svg','pptx']);prefix+='/figures'
                else:
                    prefix=f'data/images/{i+1}';(dst/prefix).mkdir(parents=True);shutil.copy2(source/'figure.png',dst/prefix/'figure.png')
                    for f in source.glob('source.*'):shutil.copy2(f,dst/prefix/f.name)
                    shutil.copy2(source/'metadata.json',dst/'metadata'/f'image-{i+1}.json')
                for e in ['png','svg','pptx']:
                    if e in p:p[e]=prefix+'/figure.'+e
            write(dst/'metadata/composition.json',recipe);write(dst/'metadata/project.json',record);write(dst/'metadata/manifest.json',{'sources':'sources/* includes each panel data, metadata and plotting code','assembly':'code/reproduce.py','hashes':{f.relative_to(dst).as_posix():sha(f) for f in dst.rglob('*') if f.is_file()}})
        return {'path':str(dst),'formats':formats}
    except Exception:shutil.rmtree(dst);raise
