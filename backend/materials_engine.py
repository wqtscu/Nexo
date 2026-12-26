"""Deterministic, local materials characterization. No executable model output.
Raw measurements remain immutable. Image measurements are 2D projections.
"""
import copy,csv,hashlib,json,math,re,shutil,sys
from pathlib import Path
from datetime import datetime,timezone
TYPES=('xrd','micrograph')
IMAGE_EXT={'.png','.jpg','.jpeg','.tif','.tiff','.bmp'}
XRD_EXT={'.xy','.xye','.dat','.txt'}
XRD_DEFAULT={'range':None,'baseline':'none','baseline_lambda':100000.,'baseline_p':.01,'detect_peaks':False,'prominence':.08,'min_distance_deg':.25,'fit':'none','fit_window_deg':.7,'normalize':False,'show_background':True,'label_peaks':True,'wavelength_angstrom':None,'wavelength_source':None}
from microscopy_tools import IMAGE_DEFAULT,validate_image,read_gray
from rietveld_engine import DEFAULTS as RIETVELD_DEFAULT,validate_options as validate_rietveld
XRD_DEFAULT['rietveld']=dict(RIETVELD_DEFAULT)
XRD_DEFAULT.update(show_refinement_metrics=True,show_bragg=True,show_difference=True)

def sha(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()
def write(file,value):Path(file).write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8')
def metadata(file,mp=None):
    p=Path(mp) if mp else Path(file).with_suffix('.metadata.json')
    return json.loads(p.read_text()) if p.is_file() else {}
def kind(file,mp=None):
    m=metadata(file,mp)
    if m.get('kind') in TYPES:return m['kind']
    ext=Path(file).suffix.lower()
    if ext in IMAGE_EXT:return 'micrograph'
    if ext in XRD_EXT:return 'xrd'
    if ext=='.csv':
        import io, table_io
        with Path(file).open('rb') as raw:
            encoding=table_io.text_encoding(raw.read(2))
            raw.seek(0)
            with io.TextIOWrapper(raw,encoding=encoding) as stream:
                first=stream.readline(65536).lower()
        if ('two_theta' in first or '2theta' in first or '2-theta' in first) and 'intensity' in first:return 'xrd'
    return None

def number(v,name,lo,hi):
    if type(v) not in (int,float) or not math.isfinite(v) or not lo<=v<=hi:raise ValueError(f'{name} 必须是 {lo}–{hi} 的有限数值')

def merge(config,patch):
    import research_engine
    c=copy.deepcopy(config);p=copy.deepcopy(patch);t=p.get('plot_type',c['plot_type'])
    old=c.pop('materials',{}) if c.get('plot_type')==t else {}
    c.pop('materials',None);inc=p.pop('materials',{})
    if not isinstance(inc,dict):raise ValueError('materials 配置需为对象')
    if t not in TYPES:raise ValueError('未知材料表征图型')
    default=XRD_DEFAULT if t=='xrd' else IMAGE_DEFAULT
    if set(inc)-set(default):raise ValueError('未知材料分析字段：'+', '.join(set(inc)-set(default)))
    m={**default,**old,**inc}
    if t=='xrd':m['rietveld']=validate_rietveld({**(old.get('rietveld') or {}),**(inc.get('rietveld') or {})})
    # Reuse all shared appearance validation without exposing free algorithms.
    c['plot_type']='line';p['plot_type']='line'
    for key in ('mapping','analysis','filters'):c.pop(key,None)
    c=research_engine.merge(c,p)
    for key in ('mapping','analysis','filters'):c.pop(key,None)
    c['plot_type']=t;c['materials']=m
    if c.get('derived_series'):raise ValueError('材料表征当前不接受自由派生公式；请使用明确的分析步骤')
    if t=='xrd':
        if m['baseline'] not in ('none','asls') or m['fit'] not in ('none','pseudo_voigt','rietveld'):raise ValueError('未知 XRD 方法；精修请使用 rietveld 并提供完整结构与仪器资料')
        for k,lo,hi in [('baseline_lambda',1,1e10),('baseline_p',.00001,.49),('prominence',.0001,1),('min_distance_deg',.001,20),('fit_window_deg',.02,10)]:number(m[k],k,lo,hi)
        for k in ('detect_peaks','normalize','show_background','label_peaks','show_refinement_metrics','show_bragg','show_difference'):
            if type(m[k]) is not bool:raise ValueError(k+' 必须是布尔值')
        if m['range'] is not None:
            if not isinstance(m['range'],list) or len(m['range'])!=2:raise ValueError('range 需要 [min,max]')
            for x in m['range']:number(x,'2θ',0,180)
            if m['range'][0]>=m['range'][1]:raise ValueError('2θ 范围需递增')
        if m['wavelength_angstrom'] is not None:
            number(m['wavelength_angstrom'],'波长 Å',.01,10)
            if not isinstance(m['wavelength_source'],str) or not m['wavelength_source'].strip():raise ValueError('用户指定波长时必须记录依据，不能推测辐射源')
    else:validate_image(m)
    return c

def read_xrd(file,meta=None):
    import numpy as np
    from table_io import text_encoding
    raw=Path(file).read_bytes()
    text=raw.decode(text_encoding(raw))
    header=text[:3000].lower();meta=metadata(file) if meta is None else meta
    if meta.get('axis')!='two_theta_deg' and not re.search(r'(two.?theta|2.?theta|2θ)',header):raise ValueError('无法核实 XRD 横轴为 2θ 角度；请在表头注明 two_theta_deg，或提供 axis=two_theta_deg 的元数据。不会把 Q、d 或时间猜成角度。')
    rows=[];skipped=[]
    for lineno,line in enumerate(text.splitlines(),1):
        line=line.strip()
        if not line or line.startswith(('#',';','!')):continue
        vals=re.split(r'[,;\t ]+',line)
        try:
            if len(vals) not in (2,3):raise ValueError()
            x,y=float(vals[0]),float(vals[1]);sigma=float(vals[2]) if len(vals)>2 else None
        except ValueError:
            if rows:raise ValueError(f'第 {lineno} 行不是完整数值，未跳过或补值')
            skipped.append(line);continue
        if not math.isfinite(x) or not math.isfinite(y) or not 0<x<180:raise ValueError('XRD 需要 0<2θ<180 的角度（degree）与有限强度；Q/d/弧度请先提供正确转换条件')
        if sigma is not None and (not math.isfinite(sigma) or sigma<=0):raise ValueError('XRD σ 需为正数')
        rows.append((x,y,sigma))
    if not 20<=len(rows)<=200000:raise ValueError('XRD 数值点数量需为 20–200000')
    a=np.array([[r[0],r[1]] for r in rows])
    if np.any(np.diff(a[:,0])<=0):raise ValueError('XRD 2θ 必须严格递增；多谱请分别导入，不自动排序或合并')
    return a,np.array([r[2] for r in rows]) if all(r[2] is not None for r in rows) else None

def read_image(file):
    return read_gray(file)

def preview(file,mp=None,offset=0,limit=50):
    k=kind(file,mp);m=metadata(file,mp)
    if k=='xrd':
        a,sigma=read_xrd(file,m);offset=max(0,min(int(offset),len(a)));limit=max(1,min(int(limit),100));fields=['two_theta_deg','intensity'];rows=[dict(zip(fields,map(float,r))) for r in a[offset:offset+limit]]
        if sigma is not None:
            fields.append('sigma');rows=[{**r,'sigma':float(sigma[offset+i])} for i,r in enumerate(rows)]
        return {'kind':k,'sigma_available':sigma is not None,'fields':fields,'rows':len(a),'preview':rows,'offset':offset,'limit':limit,'profile':{'columns':[{'name':f,'numeric':True,'missing':0} for f in fields]},'sheets':[]}
    a=read_image(file)
    return {'kind':k,'fields':['x_px','y_px','intensity'],'rows':int(a.size),'preview':[],'profile':{'columns':[]},'sheets':[],'image_info':{'width':a.shape[1],'height':a.shape[0],'dtype':str(a.dtype),'min':float(a.min()),'max':float(a.max())}}

def inspect(file,mp=None):
    p=preview(file,mp);m=metadata(file,mp);k=p['kind']
    from refinement_inputs import summary
    extras={'refinement_inputs':summary(file,m),'sigma_available':p.get('sigma_available',False)} if k=='xrd' else {}
    return {'path':str(file),'metadata':str(mp or Path(file).with_suffix('.metadata.json')),'title':m.get('title',Path(file).stem),'rows':p['rows'],'fields':p['fields'],'meta':m,'sha256':sha(file),'metadata_sha256':sha(mp or Path(file).with_suffix('.metadata.json')),'context':{**extras,'kind':k,'capabilities':[k],'fields':p['fields'],'columns':p['profile']['columns'],'image_info':p.get('image_info'),'calibration':m.get('calibration',{}),'conditions':m.get('conditions',''),'row_count':p['rows']}}

def import_data(req):
    import numpy as np
    file=Path(req['path']);m=metadata(file,req.get('metadata'));k=kind(file,req.get('metadata'))
    preview(file,req.get('metadata'));target=Path(req['target']);target.mkdir(parents=True,exist_ok=False)
    dest=target/('data'+file.suffix.lower());shutil.copy2(file,dest)
    m={**m,'kind':k,'id':m.get('id',sha(file)[:16]),'title':m.get('title',file.stem),'source_url':m.get('source_url',''),'license':m.get('license','User supplied; rights not specified'),'conditions':m.get('conditions','用户导入；未推测仪器、样品、波长或像素标定。')}
    if k=='xrd':m['axis']='two_theta_deg'
    if k=='xrd' and m.get('refinement_inputs'):
        from refinement_inputs import copy_to
        m['refinement_inputs']=copy_to(file,m,target)
    write(dest.with_suffix('.metadata.json'),m)
    if k=='micrograph':
        from PIL import Image
        a=read_image(dest).astype(float);a=(a-a.min())/(np.ptp(a) or 1);im=Image.fromarray(np.uint8(a*255));im.thumbnail((1000,1000));im.save(target/'preview.png')
    return inspect(dest)

def asls(y,lam,p):
    import numpy as np
    from scipy import sparse
    from scipy.sparse.linalg import spsolve
    n=len(y);d=sparse.diags([np.ones(n-2),-2*np.ones(n-2),np.ones(n-2)],[0,1,2],shape=(n-2,n),format='csc');w=np.ones(n)
    for _ in range(15):
        z=spsolve(sparse.diags(w,format='csc')+lam*(d.T@d),w*y);w=np.where(y>z,p,1-p)
    return z

def pseudo_voigt(x,amp,center,fwhm,eta,offset,slope):
    import numpy as np
    u=(x-center)/fwhm
    return amp*(eta/(1+4*u*u)+(1-eta)*np.exp(-4*np.log(2)*u*u))+offset+slope*(x-center)

def compute_xrd(file,m,meta):
    import numpy as np
    from scipy.signal import find_peaks,peak_widths
    from scipy.optimize import curve_fit
    a,sigma=read_xrd(file,meta);x,y=a.T
    if m['range']:
        keep=(x>=m['range'][0])&(x<=m['range'][1]);x,y=x[keep],y[keep];sigma=sigma[keep] if sigma is not None else None
    if len(x)<20:raise ValueError('选定 XRD 区间不足 20 点')
    if m['baseline']=='asls' and not np.allclose(np.diff(x),np.median(np.diff(x)),rtol=.02):raise ValueError('AsLS 当前需要近似等间隔 2θ；不自动插值')
    bg=asls(y,m['baseline_lambda'],m['baseline_p']) if m['baseline']=='asls' else np.zeros_like(y)
    corrected=y-bg;scale=float(np.max(corrected)) if m['normalize'] else 1.
    if scale<=0:raise ValueError('归一化需要正的最大强度')
    points=[];peaks=[];warnings=[]
    def series(name,xx,yy):
        points.extend({'series':name,'x':float(a),'y':float(b),'phase':'data','cell_id':name} for a,b in zip(xx,yy))
    series('Observed',x,y/scale)
    if m['baseline']=='asls':
        if m['show_background']:series('AsLS background',x,bg/scale)
        series('Background corrected',x,corrected/scale)
        warnings.append('AsLS 是估计背景；扣背景与归一化仅生成派生曲线，原始强度保留。')
    indices=[]
    if m['detect_peaks'] or m['fit']!='none':
        found,props=find_peaks(corrected,prominence=np.ptp(corrected)*m['prominence'])
        # Enforce angular distance on actual coordinates, not a guessed sampling interval.
        for idx in sorted(found,key=lambda i:corrected[i],reverse=True):
            if all(abs(x[idx]-x[j])>=m['min_distance_deg'] for j in indices):indices.append(int(idx))
        indices=sorted(indices)
        if len(indices)>60:raise ValueError('候选峰超过 60 个，请提高 prominence 或缩小范围')
    for pi,idx in enumerate(indices):
        width=peak_widths(corrected,[idx],rel_height=.5);fwhm=float(np.interp(width[3][0],np.arange(len(x)),x)-np.interp(width[2][0],np.arange(len(x)),x))
        row={'peak':pi+1,'two_theta_deg':float(x[idx]),'height':float(corrected[idx]),'width_half_prominence_deg':fwhm,'method':'half-prominence width','fit_ok':False}
        if m['fit']=='pseudo_voigt':
            region=np.abs(x-x[idx])<=m['fit_window_deg'];xx,yy=x[region],y[region]
            if len(xx)<9:row['failure']='fewer than 9 points'
            elif any(j!=idx and abs(x[j]-x[idx])<2*m['fit_window_deg'] for j in indices):row['failure']='overlapping candidate windows; single-peak fit refused'
            else:
                step=float(np.median(np.diff(xx)));amp=float(np.ptp(yy));base=float(np.min(yy));p0=[amp,x[idx],max(step*2,min(fwhm,m['fit_window_deg'])),.5,base,0]
                try:
                    pars,cov=curve_fit(pseudo_voigt,xx,yy,p0=p0,bounds=([0,xx[0],step*.5,0,-np.inf,-np.inf],[max(amp*5,1),xx[-1],m['fit_window_deg']*2,1,np.inf,np.inf]),sigma=sigma[region] if sigma is not None else None,absolute_sigma=sigma is not None,maxfev=5000)
                    if not np.isfinite(cov).all():raise ValueError('unidentifiable fit covariance')
                    fit=pseudo_voigt(xx,*pars);row.update(two_theta_deg=float(pars[1]),height=float(pars[0]),fwhm_deg=float(pars[2]),eta=float(pars[3]),method='local pseudo-Voigt + linear background',fit_ok=True,center_se=float(np.sqrt(max(0,cov[1,1]))),rmse=float(np.sqrt(np.mean((yy-fit)**2))))
                    series(f'Peak {pi+1} fit',xx,fit/scale)
                except (ValueError,RuntimeError) as e:row['failure']=str(e)[:160]
        wave=m['wavelength_angstrom'] or meta.get('calibration',{}).get('wavelength_angstrom')
        if wave:number(wave,'波长 Å',.01,10)
        if wave:row['d_angstrom']=float(wave/(2*np.sin(np.deg2rad(row['two_theta_deg']/2))))
        peaks.append(row)
    if m['fit']!='none':warnings.append('局部单峰拟合不是物相鉴定或 Rietveld 精修；重叠峰窗口拒绝拟合，宽度未扣除仪器展宽。')
    if any(not p['fit_ok'] for p in peaks) and m['fit']!='none':warnings.append('部分峰未通过局部拟合检查；峰表保留检测位置并记录原因，不当作成功拟合。')
    if meta.get('calibration',{}).get('secondary_wavelength_angstrom') and not m['wavelength_angstrom']:
        warnings.append('源数据记录了双波长；d 间距仅按已记录的主波长近似换算，未分离双线或校正仪器效应。')
    steps=[{'method':'XRD raw intensity / AsLS / bounded local pseudo-Voigt','n':len(x),'baseline':m['baseline'],'normalization_factor':scale,'peak_count':len(peaks),'fit_count':sum(p['fit_ok'] for p in peaks),'wavelength_angstrom':m['wavelength_angstrom'] or meta.get('calibration',{}).get('wavelength_angstrom'),'rietveld':False}]
    return points,peaks,warnings,steps

def compute_image(file,m,meta):
    from microscopy_tools import compute_image as compute
    return compute(file,m,meta)

def csv_write(file,rows,fields=None):
    fields=fields or list(dict.fromkeys(k for row in rows for k in row)) or ['region']
    with Path(file).open('w',newline='',encoding='utf-8') as f:
        w=csv.DictWriter(f,fieldnames=fields);w.writeheader();w.writerows(rows)

def render(req,c):
    import numpy as np
    from exporter import prepare_fonts,snapshot
    from visualizer import draw_plot
    import scipy,skimage,matplotlib
    sources=req.get('inputs') or [{'path':req['path'],'metadata':req.get('metadata'),'dataset_id':'primary'}]
    if len(sources)>1:raise ValueError('当前材料表征每张图对应一份数据；请分别生成多图，避免混合标定')
    src=sources[0];meta=metadata(src['path'],src.get('metadata'))
    if kind(src['path'],src.get('metadata'))!=c['plot_type']:raise ValueError('所选数据与表征图型不一致')
    target=Path(req['out']);target.mkdir(parents=True,exist_ok=False)
    rawname='input'+Path(src['path']).suffix.lower();shutil.copy2(src['path'],target/rawname)
    refined=None
    if c['plot_type']=='xrd' and c['materials']['fit']=='rietveld':
        from refinement_inputs import copy_to,resolve
        from rietveld_engine import refine
        m=c['materials']
        if m['baseline']!='none' or m['normalize']:raise ValueError('Rietveld 必须使用原始强度；请关闭预扣背景与归一化，精修自身拟合背景')
        meta['refinement_inputs']=copy_to(src['path'],meta,target)
        cifs,inst=resolve(target/rawname,meta);options=dict(m['rietveld'])
        if m['range']:
            if options['range'] and options['range']!=m['range']:raise ValueError('XRD 与精修角度范围冲突')
            options['range']=m['range']
        reused=False
        if req.get('parent'):
            from exporter import verified
            parent=Path(req['parent']).parent
            try:
                _,old_project,_=verified(parent);old_cfg=json.loads((parent/'config.json').read_text());old_meta=json.loads((parent/'metadata.json').read_text())
                display_keys={'label_peaks','show_refinement_metrics','show_bragg','show_difference'}
                same_analysis=old_cfg.get('materials',{}).get('fit')=='rietveld' and all(m.get(k)==old_cfg['materials'].get(k) for k in (set(m)|set(old_cfg['materials']))-display_keys)
                old_inputs=old_meta.get('refinement_inputs',{})
                same_inputs=old_project['input_sha256']==sha(target/rawname) and [x['sha256'] for x in old_inputs.get('cif_files',[])]==[sha(x) for x in cifs] and old_inputs.get('instrument_file',{}).get('sha256')==sha(inst)
                if same_analysis and same_inputs:refined=json.loads((parent/'rietveld_result.json').read_text());reused=True
            except (ValueError,KeyError,OSError):pass
        if not reused:refined=refine({'data_file':str(target/rawname),'cif_files':[str(x) for x in cifs],'instrument_file':str(inst),'axis':'two_theta_deg','options':options},target/'engine-run')
        a=refined['arrays'];xx=a['two_theta_deg'];observed=np.asarray(a['observed']);span=max(float(np.ptp(observed)),1.);offset=float(min(observed))-span*.25
        points=[]
        def add(name,x,y):points.extend({'series':name,'x':float(xi),'y':float(yi),'phase':'data','cell_id':name} for xi,yi in zip(x,y))
        add('Observed',xx,a['observed']);add('Calculated',xx,a['calculated']);add('Difference (offset)',xx,np.asarray(a['difference'])+offset)
        phases=list(dict.fromkeys(r['phase'] for r in refined['reflections']))
        for i,phase in enumerate(phases):
            positions=[r['two_theta_deg'] for r in refined['reflections'] if r['phase']==phase];add('Bragg '+phase,positions,[offset-span*(.14+i*.09)]*len(positions))
        rows=refined['measurement_rows'];warnings=refined['warnings'];steps=[{'method':'GSAS-II structural Rietveld refinement','rietveld':True,'n':len(xx),'metrics':refined['metrics'],'stages':refined['stages'],'options':options,'difference_display_offset':offset,'reused_verified_analysis':reused}]
        write(target/'rietveld_result.json',refined);write(target/'material_display.json',{'peaks':[],'analysis_config':m,'metrics':refined['metrics'],'difference_offset':offset})
        assets=['material_display.json','rietveld_result.json',*[str(p.relative_to(target)) for p in (target/'refinement').iterdir()]];raster=False;xlabel='2θ (°)';ylabel='Intensity (recorded units)'
    elif c['plot_type']=='xrd':
        points,rows,warnings,steps=compute_xrd(src['path'],c['materials'],meta);xlabel='2θ (°)';ylabel='Normalized intensity' if c['materials']['normalize'] else 'Intensity (recorded units)'
        if len(points)>50000:raise ValueError('XRD 绘图超过 5 万点，请明确选择角度范围；不自动降采样')
        write(target/'material_display.json',{'peaks':rows,'analysis_config':c['materials']});assets=['material_display.json'];raster=False
    else:
        display,rows,warnings,steps=compute_image(src['path'],c['materials'],meta);xlabel='x (px)';ylabel='y (px)'
        np.savez_compressed(target/'image_arrays.npz',**display['arrays'])
        write(target/'material_display.json',{**{k:display[k] for k in ('contours','stats','atoms','profile')},'analysis_config':c['materials']});assets=['material_display.json','image_arrays.npz'];raster=True
        points=display['plot_points']
    csv_write(target/'measurements.csv',rows);csv_write(target/'plot_data.csv',points,['series','x','y','phase','cell_id']);write(target/'metadata.json',meta);write(target/'config.json',c)
    attribution='Data: '+meta.get('title','User supplied')+'; Creator: '+meta.get('creator','User supplied')+'; Source: '+meta.get('source_url','')+'; License: '+meta.get('license','Not specified')
    attribution+='; Derived visualization; method='+('Rietveld' if refined else c['materials'].get('operation','XRD'))+'; parameters and ROI recorded with project'
    inputs=[{'dataset_id':src['dataset_id'],'label':meta.get('title','User supplied'),'data':rawname,'metadata':'metadata.json','input_sha256':sha(target/rawname),'metadata_sha256':sha(target/'metadata.json'),'source_url':meta.get('source_url',''),'license':meta.get('license','Not specified')}]
    from plot_engine import source_manifest
    provenance = source_manifest(target, [src], inputs)
    attribution += '\n' + provenance['token']
    prepare_fonts(target,c,[xlabel,ylabel]);tpl=draw_plot(points,xlabel,ylabel,c,target,attribution);proof=snapshot(target,points,xlabel,ylabel,c,attribution)
    code=target/'code';shutil.copy2(Path(__file__).with_name('material_visualizer.py'),code/'material_visualizer.py')
    proof['extra_files']={**proof.get('extra_files',{}),**{a:sha(target/a) for a in assets},'measurements.csv':sha(target/'measurements.csv'),'code/material_visualizer.py':sha(code/'material_visualizer.py')}
    if refined:
        shutil.copy2(Path(__file__).with_name('rietveld_visualizer.py'),code/'rietveld_visualizer.py');proof['extra_files']['code/rietveld_visualizer.py']=sha(code/'rietveld_visualizer.py')
    project={'project_version':3,'provenance':provenance,'material_analysis':True,'raster_source':raster,'embedded_attribution':True,'calculation_version':'materials-1.0','created_utc':datetime.now(timezone.utc).isoformat(),'inputs':inputs,'data':rawname,'metadata':'metadata.json','config':'config.json','instruction':req.get('instruction',''),'provider':'deterministic-local','reproducibility':proof,'calculations':[{'dataset_id':src['dataset_id'],'steps':steps}],'warnings':warnings,'input_sha256':sha(target/rawname),'metadata_sha256':sha(target/'metadata.json'),'plot_data_sha256':sha(target/'plot_data.csv'),'config_sha256':sha(target/'config.json'),'series':[{'key':key,'points':sum(p['series']==key for p in points),'cell_id':key,'source_dataset_id':src['dataset_id']} for key in dict.fromkeys(p['series'] for p in points)],'resolved_template':tpl,'environment':{'python':sys.version.split()[0],'numpy':np.__version__,'scipy':scipy.__version__,'scikit-image':skimage.__version__,'matplotlib':matplotlib.__version__},'analysis_files':['measurements.csv',*assets]}
    write(target/'project.json',project);(target/'caption.txt').write_text(attribution+'\n'+ '\n'.join(warnings))
    return {'project':project,'config':c,'rows':len(points),'warnings':warnings,'measurements':rows[:60],'measurement_count':len(rows)}

def interpret(req):
    import table_io as table,interpretation_query as iq
    from exporter import verified
    root,project,_=verified(req['artifact'])
    with (root/'measurements.csv').open(newline='',encoding='utf-8') as f:
        reader=csv.DictReader(f);rows=list(reader);fields=reader.fieldnames or []
    if not rows:return {'schema_version':1,'available':False,'sources':[],'limitations':project['warnings']+['当前版本没有候选峰或分割区域测量；请先寻峰或分割，再查询对应测量表。']}
    rows,fields,_=table.read(root/'measurements.csv')
    sid=project['inputs'][0]['dataset_id'];meta=json.loads((root/'metadata.json').read_text());q=req.get('query')
    if q and q.get('source_id')!=sid:raise ValueError('查询来源不属于当前表征结果')
    step=iq.calculate(rows,fields,q,'material_measurements') if q else table.describe_columns(rows,fields)
    steps=[*project['calculations'][0]['steps'],step]
    return {'schema_version':1,'scope':'figure','plot_type':json.loads((root/'config.json').read_text())['plot_type'],'available':bool(rows),'source_count':1,'sources_truncated':False,'data_scope':'verified stored characterization measurements; detected regions or peaks, not independent experimental replicates','sources':[{'dataset_id':sid,'title':meta.get('title',''),'source_url':meta.get('source_url',''),'license':meta.get('license',''),'steps':steps,'query_catalog':iq.catalog(rows,fields)}],'limitations':project['warnings']+['候选峰、区域、原子列不是自动物相/元素鉴定。仅可描述当前版本 calculations 中明确已执行的方法；拟合参数不是独立重复实验。']}
