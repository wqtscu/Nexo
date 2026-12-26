"""Local, versioned battery workflows. Inputs are copied before computation.

No network/model calls; a tool result is a derived record, never an executed
experiment. Numerical dependencies load only when the relevant tool is run.
"""
from pathlib import Path
import csv, hashlib, io, json, math, re, shutil, sys, tempfile, warnings
import numpy as np

PACK = Path(__file__).resolve().parents[1] / 'resources/toolpacks/battery'
CATALOG = json.loads((PACK / 'catalog.json').read_text())
MAX_BYTES = 32 * 1024 * 1024
MAX_ROWS = 250000

def number(options, key, default=None, low=0, high=1e12):
    v=options.get(key, default)
    if v in ('',None):return default
    try:v=float(v)
    except (ValueError,TypeError):raise ValueError(key+' 需要数值')
    if not math.isfinite(v) or not low < v <= high:raise ValueError(key+' 超出有效范围')
    return v

def checked_file(path, tool):
    p=Path(path)
    if p.is_symlink() or not p.is_file() or not 0 < p.stat().st_size <= MAX_BYTES:raise ValueError('请选择非空本地文件，单个不超过 32 MB，不支持符号链接')
    if p.suffix.lower().lstrip('.') not in tool['formats']:raise ValueError('文件格式不匹配，请使用工具中列出的导出格式')
    return p

def table(path):
    import pandas as pd
    try:content=path.read_text(encoding='utf-8-sig')
    except UnicodeDecodeError:
        try:content=path.read_text(encoding='gb18030')
        except UnicodeDecodeError:raise ValueError('无法读取文本编码；请从仪器导出 UTF-8 CSV/TSV')
    lines=[l.strip() for l in content.splitlines() if l.strip() and not l.lstrip().startswith('#')]
    if not lines:raise ValueError('文件没有表格数据')
    separator=',' if ',' in lines[0] else '\t' if '\t' in lines[0] else ';' if ';' in lines[0] else r'\s+'
    cells=re.split(separator,lines[0])
    def numeric(c):
        try:float(c);return True
        except ValueError:return False
    header=None if all(numeric(c) for c in cells) else 0
    try:df=pd.read_csv(io.StringIO('\n'.join(lines)),sep=separator,header=header,engine='python',nrows=MAX_ROWS+1)
    except Exception:raise ValueError('表格解析失败；请检查表头、分隔符与每行列数')
    if len(df)>MAX_ROWS:raise ValueError('单文件最多 250000 行，请按样品或扫描分拆')
    if df.shape[1]<2 or len(df)<3:raise ValueError('至少需要两列、三个数据点')
    df.columns=[str(c) if header is not None else '列 '+str(c+1) for c in df.columns]
    return df

def arrays(df,options,*keys):
    import pandas as pd
    result=[]
    for key in keys:
        col=options.get(key)
        if col not in df:raise ValueError('请选择有效的'+key+'数据列')
        try:values=pd.to_numeric(df[col],errors='raise').to_numpy(dtype=float)
        except Exception:raise ValueError('所选列包含非数值，请检查单位行或仪器文件头')
        if not np.all(np.isfinite(values)):raise ValueError('所选列含缺失或非有限值；请核查原文件，不自动删除')
        result.append(values)
    return result

def preview(p):
    tool=next((t for t in CATALOG['tools'] if t['id']==p.get('tool')),None)
    if not tool:raise ValueError('分析工具不存在')
    file=checked_file(p['path'],tool)
    if tool['id'] in ('stem','ebsd'):return {'columns':[],'rows':None,'filename':file.name}
    df=table(file)
    return {'columns':list(df.columns),'rows':len(df),'sample':df.head(4).fillna('').astype(str).to_dict('records'),'filename':file.name}

def export_csv(folder,name,columns,rows):
    with (folder/name).open('w',newline='',encoding='utf-8-sig') as f:
        w=csv.writer(f);w.writerow(columns);w.writerows(rows)

def compute(tool,path,o,out):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    style={'font.size':10,'axes.spines.top':True,'axes.spines.right':True,
           'xtick.direction':'in','ytick.direction':'in',
           'axes.prop_cycle':plt.cycler(color=['#5078bb','#dba94c','#7da599','#9f8eb2'])}
    with plt.rc_context(style):
        return _compute(tool,path,o,out,plt)

def _compute(tool,path,o,out,plt):
    from scipy.signal import find_peaks,peak_widths
    sys.path.insert(0,str(PACK/'vendor'))
    summary=[];cautions=[];metrics={};versions={};method=''
    if tool in ('cv','eis','xrd','gcd'):
        df=table(path);x,y=arrays(df,o,'x','y')
        if o['x']==o['y']:raise ValueError('横轴和纵轴不能选择同一列')
    if tool=='cv':
        v={'V':1,'mV':.001}[o['voltage_unit']];a={'A':1,'mA':.001,'uA':1e-6}[o['current_unit']]
        x=x*v;y=y*a
        fig,ax=plt.subplots(figsize=(7,5));ax.plot(x,y/a);ax.set(xlabel='Potential (V)',ylabel='Current ('+o['current_unit']+')')
        metrics={'maximum_current_A':float(y.max()),'potential_at_maximum_V':float(x[y.argmax()]),'minimum_current_A':float(y.min()),'potential_at_minimum_V':float(x[y.argmin()])}
        summary=['电流最大值 %.6g A；对应电位 %.6g V'%(y.max(),x[y.argmax()]),'电流最小值 %.6g A；对应电位 %.6g V'%(y.min(),x[y.argmin()])]
        rate=number(o,'scan_rate')
        if rate:
            signs=np.sign(np.diff(x));segments=[];start=0;previous=0
            for i,s in enumerate(signs):
                if s and previous and s!=previous:segments.append((start,i));start=i
                if s:previous=s
            segments.append((start,len(x)-1));integrals=[]
            for i,(lo,hi) in enumerate(segments):
                if hi<=lo:continue
                signed=float(np.trapezoid(y[lo:hi+1],x[lo:hi+1]))*np.sign(x[hi]-x[lo])/(rate*.001)
                integrals.append([i+1,lo+1,hi+1,signed,abs(signed)])
            export_csv(out,'branch-integrals.csv',['branch','start_row','end_row','signed_charge_C','absolute_net_charge_C'],integrals)
            summary.append('已按电位回转分为 %d 个扫描分支并积分；使用扫速 %.6g mV/s'%(len(integrals),rate))
        cautions=['实测极值不等于已确认的氧化还原峰；不作背景扣除或机制判断。','分支积分使用恒定扫速假设，不等于充放电容量；重复电位处的停留电量无法由扫速恢复。']
        method='CV ordered trace; observed extrema; optional per-monotonic-branch trapezoidal I dE / scan rate'
        export_csv(out,'curve.csv',['potential_V','current_A'],zip(x,y))
    elif tool=='eis':
        zcol=o.get('z')
        if zcol in (o['x'],o['y']):raise ValueError('频率、实部、虚部必须使用不同列')
        imag=arrays(df,o,'z')[0];z=y+1j*(imag if o['imaginary']=='Z″' else -imag)
        if np.any(x<=0) or len(x)<8 or len(set(x))<8:raise ValueError('EIS 至少需要 8 个不同的正频率点')
        if o['circuit']!='仅绘图' and len(x)>5000:raise ValueError('电路拟合最多 5000 个频率点；可先仅绘图或按实际频段另存文件')
        if np.any(abs(z)==0):raise ValueError('存在零模阻抗，请检查原文件')
        order=np.argsort(x);x=x[order];z=z[order]
        fig,axes=plt.subplots(2,2,figsize=(10,7));ax,bode,phase,res=axes.flatten();ax.plot(z.real,-z.imag,'o',ms=3,label='Measured');ax.set(xlabel="Z′ (Ohm)",ylabel="−Z″ (Ohm)");ax.set_aspect('equal',adjustable='datalim')
        bode.loglog(x,abs(z),'o',ms=3);bode.set(xlabel='Frequency (Hz)',ylabel='|Z| (Ohm)');phase.semilogx(x,np.angle(z,deg=True),'o',ms=3);phase.set(xlabel='Frequency (Hz)',ylabel='Phase (°)')
        predicted=None
        if o['circuit']!='仅绘图':
            from impedance.models.circuits import CustomCircuit
            rs=max(float(z.real.min()),1e-6);rp=max(float(np.ptp(z.real)),rs,1e-5);freq=x[np.argmax(-z.imag)];cap=1/(2*np.pi*freq*rp)
            guess=[rs,rp,cap] if o['circuit']=='R0-p(R1,C1)' else [rs,rp,cap,.9]
            circuit=CustomCircuit(o['circuit'],initial_guess=guess)
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter('always');circuit.fit(x,z,weight_by_modulus=True,maxfev=12000);predicted=circuit.predict(x)
            if not np.all(np.isfinite(circuit.parameters_)) or not np.all(np.isfinite(predicted)):raise ValueError('拟合未得到有限参数；请核对数据或只绘图')
            names,units=circuit.get_param_names();metrics={'parameters':dict(zip(names,map(float,circuit.parameters_))),'relative_rmse':float(np.sqrt(np.mean(abs((z-predicted)/z)**2))),'initial_guess':guess}
            export_csv(out,'parameters.csv',['parameter','value','unit'],zip(names,circuit.parameters_,units))
            export_csv(out,'residuals.csv',['frequency_Hz','measured_real_Ohm','measured_imag_Ohm','fit_real_Ohm','fit_imag_Ohm','relative_residual_real','relative_residual_imag'],zip(x,z.real,z.imag,predicted.real,predicted.imag,((z-predicted)/abs(z)).real,((z-predicted)/abs(z)).imag))
            ax.plot(predicted.real,-predicted.imag,label='Fit');ax.legend(frameon=False);bode.loglog(x,abs(predicted));phase.semilogx(x,np.angle(predicted,deg=True));res.semilogx(x,((z-predicted)/abs(z)).real,label='Real');res.semilogx(x,((z-predicted)/abs(z)).imag,label='Imag');res.axhline(0,color='.6',lw=.5);res.legend(frameon=False)
            summary=['拟合电路 '+o['circuit'],'相对 RMSE %.4g'%metrics['relative_rmse']]+['%s = %.6g %s'%(n,v,u) for n,v,u in zip(names,circuit.parameters_,units)]
            cautions.extend(str(w.message)[:300] for w in caught)
            if metrics['relative_rmse']>.1:cautions.append('相对残差较大，请检查频率范围和电路适用性。')
            res.set(xlabel='Frequency (Hz)',ylabel='Relative residual')
            method='impedance.py 1.7.1; bounded least-squares; modulus weighting; all measured points'
            cautions.append('电路是用户选择的等效模型；未执行 Kramers–Kronig 验证，不能仅凭拟合认定机制。')
        else:
            res.set_axis_off()
            res.text(.5,.5,'No fit requested',ha='center',va='center',transform=res.transAxes)
            summary=['已保留 %d 个频率点绘制 Nyquist 与 Bode 图，未进行等效电路拟合。'%len(x)]
            method='仅绘制实测阻抗，未进行等效电路拟合。Nyquist 坐标为 Z′ 和 −Z″（Ω），Bode 图显示阻抗模值（Ω）和相位（°）随频率（Hz）的变化。'
            cautions.append('未执行 Kramers–Kronig 验证。')
        export_csv(out,'impedance.csv',['frequency_Hz','real_Ohm','imag_Ohm'],zip(x,z.real,z.imag))
    elif tool=='xrd':
        if len(x)<10 or np.any(np.diff(x)<=0) or x.min()<=0 or x.max()>=180:raise ValueError('2θ 需严格递增且位于 (0°, 180°)，至少 10 点；重复扫描请分文件')
        baseline=np.zeros_like(y)
        if o['baseline']=='AsLS':
            from pybaselines import Baseline
            baseline,details=Baseline(x_data=x).asls(y,lam=1e5,p=.01)
            if details['tol_history'][-1]>1e-3:cautions.append('AsLS 未达到默认收敛阈值，请核查背景。')
        corrected=y-baseline;prom=number(o,'prominence',.05,0,1)*np.ptp(corrected)
        peaks,props=find_peaks(corrected,prominence=max(prom,1e-12));widths=peak_widths(corrected,peaks,rel_height=.5);left=np.interp(widths[2],np.arange(len(x)),x);right=np.interp(widths[3],np.arange(len(x)),x)
        wave=number(o,'wavelength',None,0,100);rows=[]
        for k,i in enumerate(peaks):rows.append([float(x[i]),float(corrected[i]),float(right[k]-left[k]),float(wave/(2*np.sin(np.deg2rad(x[i]/2)))) if wave else ''])
        export_csv(out,'peaks.csv',['two_theta_deg','corrected_intensity','half_prominence_width_deg','d_Angstrom'],rows)
        export_csv(out,'profile.csv',['two_theta_deg','raw','baseline','corrected'],zip(x,y,baseline,corrected))
        fig,ax=plt.subplots(figsize=(8,5));ax.plot(x,y,label='Raw');ax.plot(x,baseline,label='Baseline');ax.plot(x,corrected,label='Corrected');ax.plot(x[peaks],corrected[peaks],'v',ms=4,label='Candidate peaks');ax.set(xlabel='2θ (°)',ylabel='Intensity (a.u.)');ax.legend(frameon=False)
        metrics={'candidate_peaks':len(peaks)};summary=['识别 %d 个候选峰；峰表已保存'%len(peaks),'波长 '+(str(wave)+' Å' if wave else '未指定，不计算 d 间距')];method='pybaselines AsLS optional (lambda=100000,p=0.01); scipy find_peaks and half-prominence widths'
        cautions=['峰宽为半突出度宽度，未扣仪器展宽；不得直接作为 Scherrer 晶粒尺寸。','背景和重叠峰会影响结果；没有自动物相鉴定或结构精修。']+cautions
    elif tool=='stem':
        if path.suffix.lower() in ('.tif','.tiff'):
            import tifffile
            with tifffile.TiffFile(path) as tif:
                if len(tif.pages)!=1 or len(tif.pages[0].shape)!=2 or np.prod(tif.pages[0].shape)>16000000:raise ValueError('仅支持单页二维灰度 TIFF，最多 1600 万像素')
                arr=tif.pages[0].asarray().astype(float)
        else:
            from PIL import Image
            with Image.open(path) as im:
                if im.mode not in ('L','I','F','I;16') or im.width*im.height>16000000:raise ValueError('请选择单幅灰度图，最多 1600 万像素；不自动转灰度')
                arr=np.asarray(im,dtype=float)
        if not np.all(np.isfinite(arr)) or min(arr.shape)<4:raise ValueError('图像包含非有限值或尺寸不足')
        from skimage.measure import profile_line
        pixel=number(o,'pixel_size');scale=pixel or 1;unit='nm' if pixel else 'px'
        h,w=arr.shape;line=profile_line(arr,(h//2,0),(h//2,w-1),order=1,mode='reflect');fft=np.log1p(abs(np.fft.fftshift(np.fft.fft2((arr-arr.mean())*np.outer(np.hanning(h),np.hanning(w))))))
        fig,axs=plt.subplots(1,3,figsize=(13,4));axs[0].imshow(arr,cmap='gray',extent=(0,w*scale,h*scale,0));axs[0].axhline((h//2+.5)*scale,color='#dba94c',lw=.8);axs[0].set(title='Raw + profile location',xlabel=unit,ylabel=unit)
        fx=np.fft.fftshift(np.fft.fftfreq(w,d=scale));fy=np.fft.fftshift(np.fft.fftfreq(h,d=scale));axs[1].imshow(fft,cmap='gray',extent=(fx[0],fx[-1],fy[-1],fy[0]));axs[1].set(title='Hann-windowed FFT',xlabel='cycles/'+unit,ylabel='cycles/'+unit);axs[2].plot(np.arange(w)*scale,line);axs[2].set(title='Central row profile',xlabel=unit,ylabel='Intensity')
        export_csv(out,'profile.csv',['distance_'+unit,'intensity'],zip(np.arange(w)*scale,line));summary=['二维图像 %d × %d 像素'%(w,h),'标定 '+(str(pixel)+' nm/px' if pixel else '未提供；使用像素坐标')];metrics={'width':w,'height':h,'pixel_size_nm':pixel};method='tifffile/Pillow; skimage profile_line; numpy FFT; mean removal + Hann window, log1p amplitude'
        cautions=['FFT 使用去均值与 Hann 窗；原始图像不修改。','没有执行漂移校正、原子识别、应变分析或晶面索引。']
    elif tool=='ebsd':
        lines=path.read_text(encoding='utf-8-sig').splitlines()
        if path.suffix.lower()=='.ctf':
            start=next((i for i,l in enumerate(lines) if l.startswith('Phase\t') or l.startswith('Phase ')),None)
            if start is None:raise ValueError('CTF 缺少 Phase / X / Y 表头')
            import pandas as pd
            df=pd.read_csv(io.StringIO('\n'.join(lines[start:])),sep=r'\s+',engine='python',nrows=MAX_ROWS+1)
            required=['Phase','X','Y'];quality='BC' if 'BC' in df else 'MAD' if 'MAD' in df else None
            if not all(k in df for k in required) or not quality:raise ValueError('CTF 需 Phase、X、Y 和 BC 或 MAD 列')
            phase,x,y,q=[np.asarray(df[k],dtype=float) for k in ['Phase','X','Y',quality]];indexed=phase>0
        else:
            rows=[l for l in lines if l.strip() and not l.lstrip().startswith('#')]
            if len(rows)>MAX_ROWS:raise ValueError('EBSD 文件超过 250000 点，请裁剪导出')
            try:a=np.loadtxt(io.StringIO('\n'.join(rows)),ndmin=2)
            except Exception:raise ValueError('ANG 数值表解析失败')
            if a.shape[1]<8:raise ValueError('ANG 至少需要 Euler1/2/3、X、Y、IQ、CI、Phase 八列')
            x,y,q,confidence,phase=a[:,3],a[:,4],a[:,5],a[:,6],a[:,7];quality='IQ';indexed=confidence>=0
            if not np.all(np.isfinite(confidence)):raise ValueError('ANG 置信度含缺失或非有限值')
            cautions.append('ANG 按 CI ≥ 0 计为有索引解；相编号 0 可能有效，未按相号判失效。')
        if not 3<=len(x)<=MAX_ROWS or not np.all(np.isfinite([x,y,q,phase])) or np.any(phase!=np.floor(phase)):raise ValueError('EBSD 点数、相编号或坐标无效')
        if len(set(zip(x,y)))!=len(x):raise ValueError('存在重复坐标，请按单幅扫描导出')
        fig,axs=plt.subplots(1,2,figsize=(10,5));labels=np.unique(phase);colors=np.searchsorted(labels,phase);pic=axs[0].scatter(x,y,c=colors,s=7,marker='s',cmap='tab20',vmin=-.5,vmax=len(labels)-.5);bar=fig.colorbar(pic,ax=axs[0],ticks=np.arange(len(labels)));bar.ax.set_yticklabels([str(int(l)) for l in labels]);axs[0].set_title('Phase IDs');fig.colorbar(axs[1].scatter(x,y,c=q,s=7,marker='s',cmap='gray'),ax=axs[1]);axs[1].set_title(quality)
        for ax in axs:ax.set(xlabel='X (µm)',ylabel='Y (µm)');ax.set_aspect('equal');ax.invert_yaxis()
        export_csv(out,'scan-points.csv',['x_um','y_um','phase_id',quality,'indexed'],zip(x,y,phase,q,indexed.astype(int)));metrics={'points':len(x),'indexed_fraction':float(indexed.mean())};summary=['扫描点 %d；有索引解 %.2f%%'%(len(x),100*indexed.mean()),'相编号：'+', '.join(str(int(l)) for l in labels)];method='CTF/ANG exported indexed scan; phase-ID and measured-quality scatter maps (no interpolation)'
        cautions.append('显示原软件相编号与质量指标；未做晶体对称性、取向重构、IPF、KAM 或晶粒划分。')
    elif tool=='gcd':
        unit=o['capacity_unit'];mass=number(o,'mass')
        if unit=='Ah':x=x*1000;unit='mAh'
        if mass:
            if unit=='mAh/g':raise ValueError('源数据已为 mAh/g，不能重复按质量换算')
            x=x/(mass/1000);unit='mAh/g'
        fig,ax=plt.subplots(figsize=(7,5));group=o.get('group')
        if group and group not in df:raise ValueError('分组列不存在于此文件；请核对每个文件的列名')
        groups=df[group].fillna('未标注').astype(str) if group in df else None
        if groups is None:ax.plot(x,y)
        else:
            if len(set(groups))>100:raise ValueError('分组超过 100 个，请先选择所需循环范围')
            for g in dict.fromkeys(groups):keep=groups==g;ax.plot(x[keep],y[keep],label=g)
            if len(set(groups))<=12:ax.legend(frameon=False)
        ax.set(xlabel='Capacity ('+unit+')',ylabel='Voltage (V)');export_csv(out,'curve.csv',['capacity_'+unit,'voltage_V','group'],zip(x,y,groups if groups is not None else ['']*len(x)));summary=['保留源文件顺序，容量单位 '+unit];method='Ordered capacity-voltage traces; explicit optional active-mass normalization'
        cautions=['一个分组应对应一条连续曲线；充电、放电与不同循环请提供明确工步分组。','不根据列名猜活性质量或容量类型。']
    else:raise ValueError('未知工具')
    fig.tight_layout();fig.savefig(out/'figure.png',dpi=160);fig.savefig(out/'figure.svg');plt.close(fig)
    import importlib.metadata as metadata
    for package in ['numpy','scipy','matplotlib','pandas','scikit-image','tifffile','pybaselines','impedance']:
        try:versions[package]=metadata.version(package)
        except metadata.PackageNotFoundError:pass
    return dict(summary=summary,cautions=cautions,metrics=metrics,method=method,dependencies=versions)

def run(store,method,p):
    if method=='battery_preview':return preview(p)
    project=p.get('project_id');parent=store.get(project,kind='project')
    if method=='battery_profile':
        profile=p.get('profile',{})
        if set(profile)-{'direction','role','enabled'} or profile.get('direction') not in [v['id'] for v in CATALOG['directions']] or profile.get('role') not in [v['id'] for v in CATALOG['roles']] or type(profile.get('enabled')) is not bool:raise ValueError('研究偏好无效')
        return store.put('project',{**parent['payload'],'batteryProfile':profile},project,project,p['expected_revision'],action='battery_preferences')
    if method!='battery_run':raise ValueError('未知电池工具操作')
    tool=next((t for t in CATALOG['tools'] if t['id']==p.get('tool')),None)
    if not tool:raise ValueError('分析工具不存在')
    if parent['payload'].get('batteryProfile',{}).get('enabled',True) is False:raise ValueError('请先启用电池研究包')
    original=checked_file(p['path'],tool);options=p.get('options',{})
    if not isinstance(options,dict) or set(options)-{f['id'] for f in tool['fields']}:raise ValueError('未知工具参数')
    options={**{f['id']:f['default'] for f in tool['fields']},**options}
    for field in tool['fields']:
        if field['kind']=='choice' and options[field['id']] not in field['options']:raise ValueError('选项无效：'+field['label'])
    source=None
    if p.get('record_id'):
        r=store.get(p['record_id'],project)
        if r['kind'] not in ('experiment','operation','test') or r['revision']!=p.get('record_revision'):raise ValueError('来源记录已改变，请保存后重新运行')
        source={'id':r['id'],'revision':r['revision'],'name':r['payload']['name']}
    jobs=store.root/'battery-jobs';jobs.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=jobs) as temporary:
        out=Path(temporary);copy=out/('source'+original.suffix.lower());shutil.copyfile(original,copy)
        if copy.stat().st_size>MAX_BYTES:raise ValueError('文件在读取时增大，请重新选择')
        digest=hashlib.sha256(copy.read_bytes()).hexdigest()
        report=compute(tool['id'],copy,options,out)
        report.update({'pack':CATALOG['id'],'packVersion':CATALOG['version'],'tool':tool['id'],'options':options,'input':{'name':original.name,'sha256':digest},'sourceRecord':source,'networkUsed':False})
        (out/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False)+'\n')
        assets=[];preview_path=None
        for file in sorted(out.iterdir()):
            dest,checksum=store.archive(file)
            asset=store.put('asset',{'filename':original.name if file==copy else original.stem+' · '+file.name,'sha256':checksum,'bytes':dest.stat().st_size,'relative_path':str(dest.relative_to(store.root)),'immutable':True},project,origin='import' if file==copy else 'computed');assets.append(asset['id'])
            if file.name=='figure.png':preview_path=str(dest)
        from lab_store import now
        notes='分析工具：'+tool['title']+' · '+CATALOG['version']+'\n原始文件：'+original.name+'\n\n结果\n'+'\n'.join(report['summary'])+'\n\n使用边界\n'+'\n'.join(report['cautions'])+'\n\n参数\n'+json.dumps(options,ensure_ascii=False,indent=2)+'\n\n附件包含原始数据、图、计算表与报告。此记录仅表示数据分析完成，不表示实验已执行或机理已验证。'
        payload={'name':original.stem+' · '+tool['title'],'entryType':'entry','status':'complete','experimentDate':now()[:10],'notes':notes,'researchLinks':[],'attachment_ids':assets,'batteryAnalysis':report,'batterySourceRecord':source}
        result=store.put('experiment',payload,project,origin='computed',action='battery_analysis')
        return {'record':result,'report':report,'previewPath':preview_path}
