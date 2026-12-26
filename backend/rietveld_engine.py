"""Optional, subprocess-isolated GSAS-II Rietveld adapter for VoltFigure.
Only trusted file-dialog paths and a bounded declarative refinement schedule are
accepted. No model-generated Python, phase identification, or invented radiation.
"""
from __future__ import annotations
import contextlib, csv, hashlib, io, json, math, os, platform, re, signal, subprocess, sys, threading, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / 'work' / 'rietveld15'
DEFAULTS = {'background_terms': 3, 'max_cycles': 8, 'refine_cell': True,
            'refine_positions': False, 'refine_profile': False,
            'refine_sample_shift': False, 'range': None}
ACK = 'This product includes software produced by UChicago Argonne, LLC under Contract No. DE-AC02-06CH11357 with the Department of Energy.'


def sha(file):
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()


def write(file, value):
    Path(file).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False)+'\n', encoding='utf-8')


def validate_options(options=None):
    if options is None: options = {}
    if not isinstance(options, dict) or set(options)-set(DEFAULTS):
        raise ValueError('未知 Rietveld 参数；仅接受背景阶数、循环数、晶胞/坐标/峰形/样品位移开关及角度范围')
    o = {**DEFAULTS, **options}
    for k, a, b in [('background_terms', 1, 12), ('max_cycles', 1, 20)]:
        if type(o[k]) is not int or not a <= o[k] <= b: raise ValueError(f'{k} 必须是 {a}–{b} 的整数')
    for k in ('refine_cell', 'refine_positions', 'refine_profile', 'refine_sample_shift'):
        if type(o[k]) is not bool: raise ValueError(f'{k} 必须为布尔值')
    if o['range'] is not None:
        x = o['range']
        if not isinstance(x, list) or len(x)!=2 or any(type(v) not in (int, float) or not math.isfinite(v) for v in x) or not 0 < x[0] < x[1] < 180:
            raise ValueError('Rietveld range 需要递增的 2θ 角度范围 [min,max]，0<min<max<180')
    return o


def validate_request(req):
    if not isinstance(req, dict): raise ValueError('Rietveld 请求需为对象')
    unknown=set(req)-{'data_file','cif_files','instrument_file','options','axis'}
    if unknown: raise ValueError('未知 Rietveld 请求字段：'+', '.join(sorted(unknown)))
    if req.get('axis') != 'two_theta_deg': raise ValueError('当前精修仅支持已确认的恒波长 XRD 2θ degree 数据，需 axis=two_theta_deg')
    if not req.get('data_file'): raise ValueError('精修缺少实测衍射谱')
    if not req.get('instrument_file'): raise ValueError('精修必须提供对应仪器参数文件；不会猜测波长或仪器峰形')
    cifs = req.get('cif_files')
    if not isinstance(cifs, list) or not 1 <= len(cifs) <= 4: raise ValueError('精修必须提供 1–4 个包含原子坐标的结构 CIF')
    paths=[req['data_file'],req['instrument_file'],*cifs]
    for item in paths:
        if not isinstance(item, str) or not Path(item).is_file(): raise ValueError('精修输入文件不存在：'+str(item))
        if Path(item).stat().st_size > 32*1024*1024: raise ValueError('单个精修输入文件上限 32 MB')
    if any(Path(p).suffix.lower() != '.cif' for p in cifs): raise ValueError('结构文件必须是 CIF；不读取外部 GPX/pickle 项目')
    if Path(req['instrument_file']).suffix.lower() not in ('.prm','.instprm','.ins','.inst'): raise ValueError('需要 .prm/.instprm 仪器参数文件')
    if Path(req['data_file']).suffix.lower() not in ('.xye','.xy','.dat','.txt','.xra','.fxye','.gsa','.csv'): raise ValueError('精修数据支持 xye/xy/txt/csv 或 GSAS 粉末文本格式；不加载 GPX/pickle')
    _check_instrument(req['instrument_file'])
    return {**req,'data_file':str(Path(req['data_file']).resolve()),'instrument_file':str(Path(req['instrument_file']).resolve()),'cif_files':[str(Path(p).resolve()) for p in cifs],'options':validate_options(req.get('options'))}


def _check_instrument(path):
    """GSAS-II supports CorrectionCode; this adapter never permits it."""
    text=Path(path).read_text(encoding='utf-8-sig')
    if len(text)>128*1024:raise ValueError('仪器参数文件超过 128 KB')
    if Path(path).suffix.lower()=='.instprm':
        numeric={'Lam','Lam1','Lam2','Zero','Polariz.','I(L2)/I(L1)','U','V','W','X','Y','Z','SH/L','Azimuth','Bank','Gonio.radius'}
        seen=set()
        for line in text.splitlines():
            if not line.strip() or line.lstrip().startswith('#'):continue
            for item in line.split(';'):
                if ':' not in item:raise ValueError('仪器文件仅允许声明式 key:value 参数')
                key,value=[s.strip() for s in item.split(':',1)]
                if key in seen:raise ValueError('仪器文件含重复参数或多 Bank；请导出单 Bank 文件')
                seen.add(key)
                if key in numeric:
                    if not re.fullmatch(r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?',value) or not math.isfinite(float(value)):raise ValueError('仪器参数必须为有限数值：'+key)
                elif key=='Type' and value=='PXC':pass
                elif key=='Diff-type' and value in ('Bragg-Brentano','Debye-Scherrer'):pass
                elif key=='InstrName' and re.fullmatch(r'[\w .+()/-]{1,120}',value):pass
                else:raise ValueError('不支持的仪器参数/代码字段：'+key+'；不执行 CorrectionCode 或任意表达式')
    else:
        # Old fixed-column GSAS files contain only numbers and a few text fields.
        for line in text.splitlines():
            if not line.strip() or line.lstrip().startswith('#') or not line.startswith('INS'):continue
            key,value=line[:12],line[12:].strip()
            if 'HEAD' in key:continue
            if 'HTYPE' in key:
                if value!='PXCR':raise ValueError('旧 GSAS 仪器文件仅支持 PXCR 恒波长 XRD')
            elif not re.fullmatch(r'[0-9eEdD+ .\-\t]+',value):raise ValueError('旧 GSAS 仪器文件仅允许纯数值参数：'+key)


def _safe_cif(source, target):
    """Normalize an ordinary, isotropic crystallographic CIF before GSAS reads it.
    Drop all executable transform/ISODISTORT/magnetic metadata. Never forward
    original arbitrary CIF strings to GSAS-II's expression-evaluating paths.
    """
    from CifFile import ReadCif
    # Passing a path makes PyCifRW use urllib and consult system MIME tables.
    with Path(source).open('rb') as stream:
        blocks=ReadCif(stream)
    keys=list(blocks.keys())
    if len(keys)!=1:raise ValueError('每个结构 CIF 需且仅需一个数据块；请明确选择物相')
    block=blocks[keys[0]]
    if any('magn' in k or 'modulation' in k or k.startswith('_iso_') for k in block.keys()):raise ValueError('当前不支持磁结构、调制结构或 ISODISTORT 变换 CIF；请导出普通晶体结构')
    if any(k.startswith('_atom_site_aniso') for k in block.keys()):raise ValueError('当前不支持各向异性热位移张量 CIF；不能静默丢弃其物理模型')
    def num(value,name):
        s=str(value).strip()
        if not re.fullmatch(r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:\(\d+\))?(?:[eE][+-]?\d+)?',s):raise ValueError('CIF 字段必须是数值：'+name)
        v=float(re.sub(r'\(\d+\)','',s))
        if not math.isfinite(v):raise ValueError('CIF 含非有限数值')
        return v
    fields=['_cell_length_a','_cell_length_b','_cell_length_c','_cell_angle_alpha','_cell_angle_beta','_cell_angle_gamma']
    lines=['data_validated_structure']
    for field in fields:
        if field not in block:raise ValueError('CIF 缺少 '+field)
        v=num(block[field],field)
        if v<=0 or (field.startswith('_cell_angle') and v>=180):raise ValueError('CIF 晶胞长度/夹角不合法')
        lines.append(field+' '+str(v))
    sg=block.get('_space_group_name_h-m_alt',block.get('_symmetry_space_group_name_h-m'))
    if not isinstance(sg,str) or not re.fullmatch(r'[A-Za-z0-9 /:_\-]+',sg):raise ValueError('CIF 需要明确的普通 Hermann–Mauguin 空间群')
    lines.append('_symmetry_space_group_name_H-M "'+sg+'"')
    ops=block.get('_space_group_symop_operation_xyz',block.get('_symmetry_equiv_pos_as_xyz'))
    if ops:
        if isinstance(ops,str):ops=[ops]
        if len(ops)>384:raise ValueError('CIF 对称操作数量超限')
        lines+=['loop_','_space_group_symop_operation_xyz']
        for op in ops:
            if not re.fullmatch(r'[xyzXYZ0-9,+\-./\s]+',str(op)):raise ValueError('CIF 对称操作仅允许 x/y/z 与数值分数')
            lines.append('"'+str(op).strip()+'"')
    names=['_atom_site_label','_atom_site_type_symbol','_atom_site_fract_x','_atom_site_fract_y','_atom_site_fract_z','_atom_site_occupancy']
    if any(k not in block for k in names):raise ValueError('CIF 需要原子标签、元素、分数坐标及占位率')
    cols=[block[k] for k in names];n=len(cols[0])
    if not 1<=n<=2000 or any(isinstance(c,str) or len(c)!=n for c in cols):raise ValueError('CIF 原子列表不完整或原子数超限')
    u=block.get('_atom_site_u_iso_or_equiv');b=block.get('_atom_site_b_iso_or_equiv')
    if u is None and b is None:raise ValueError('当前适配需 CIF 提供 Uiso 或 Biso；不会猜测热位移参数')
    thermal=u if u is not None else b
    if isinstance(thermal,str) or len(thermal)!=n:raise ValueError('CIF 热位移参数数量不匹配')
    adps=block.get('_atom_site_adp_type', ['Uiso']*n)
    if isinstance(adps,str) or any(str(v).lower() not in ('uiso','biso') for v in adps):raise ValueError('当前仅验收各向同性热参数；各向异性 CIF 请先明确处理')
    lines+=['loop_',*names,'_atom_site_adp_type','_atom_site_U_iso_or_equiv']
    for i in range(n):
        label,element=str(cols[0][i]),str(cols[1][i])
        if not re.fullmatch(r'[A-Za-z0-9_.+\-]{1,50}',label) or not re.fullmatch(r'[A-Z][a-z]?(?:[0-9]+[+-])?',element):raise ValueError('CIF 原子标签/元素格式不受支持')
        vals=[num(c[i],k) for c,k in zip(cols[2:],names[2:])]
        if not 0<=vals[-1]<=1:raise ValueError('CIF 占位率需在 0–1 之间')
        uv=num(thermal[i],'Uiso/Biso')/(8*math.pi**2 if u is None else 1)
        if uv<0:raise ValueError('CIF 热位移参数不能为负')
        lines.append(' '.join([label,element,*map(str,vals),'Uiso',str(uv)]))
    target.write_text('\n'.join(lines)+'\n',encoding='utf-8')


def status():
    compatible=platform.system()=='Darwin' and platform.machine()=='arm64' and sys.version_info[:2]==(3,12)
    ready=compatible and all(p.exists() for p in (ENGINE/'gsas-source'/'GSASII'/'GSASIIscriptable.py',ENGINE/'deps'/'CifFile',ENGINE/'installation.json',ENGINE/'gsas-source'/'GSASII'/'pypowder.cpython-312-darwin.so'))
    return {'engine':'GSAS-II','available':ready,'mode':'optional-local-subprocess',
            'license':'Argonne GSAS-II license (not plain BSD); source/notice obligations apply to redistribution',
            'manifest':str(ENGINE/'installation.json'),'capabilities':['constant-wavelength-xrd','cif-structure','cell','atomic-positions','profile','background'] if ready else [],
            'message':'已配置本地可选精修引擎' if ready else '当前可选引擎仅验收 macOS arm64/Python3.12；请在匹配环境运行 scripts/rietveld_setup.py'}


def refine(request, output_dir, timeout=180):
    req=validate_request(request)
    if not status()['available']: raise ValueError(status()['message'])
    out=Path(output_dir).resolve();out.mkdir(parents=True,exist_ok=True)
    request_file=out/'rietveld-request.json';write(request_file,req)
    result_file=out/'rietveld-result.json';result_file.unlink(missing_ok=True)
    log=out/'rietveld-engine.log'
    env=os.environ.copy();env['OPENBLAS_NUM_THREADS']='1';env['OMP_NUM_THREADS']='1';env['VECLIB_MAXIMUM_THREADS']='1';env['MPLBACKEND']='Agg';env['VOLTFigure_RIETVELD_PARENT_PID']=str(os.getpid())
    proc=None
    try:
        with log.open('w',encoding='utf-8') as stream:
            proc=subprocess.Popen([sys.executable,str(Path(__file__).resolve()),'--worker',str(request_file),str(out)],stdout=stream,stderr=subprocess.STDOUT,env=env,start_new_session=os.name=='posix')
            proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired as e: raise ValueError(f'GSAS-II 精修超过 {timeout} 秒，已停止；请缩小范围或减少参数') from e
    finally:
        if proc is not None and proc.poll() is None:
            try:
                if os.name=='posix':os.killpg(proc.pid,signal.SIGKILL)
                else:proc.kill()
            except ProcessLookupError:pass
            proc.wait()
    if proc.returncode or not result_file.is_file():
        error_file=out/'rietveld-error.json'
        message=json.loads(error_file.read_text()).get('error') if error_file.exists() else 'GSAS-II 执行失败，请查看精修日志'
        raise ValueError(message)
    return json.loads(result_file.read_text(encoding='utf-8'))


def _plain(v):
    import numpy as np
    if isinstance(v,dict): return {str(k):_plain(x) for k,x in v.items()}
    if isinstance(v,(list,tuple,np.ndarray)): return [_plain(x) for x in v]
    if isinstance(v,np.generic): v=v.item()
    if isinstance(v,float) and not math.isfinite(v): return None
    return v


def _worker(req, out):
    import numpy as np
    started=time.perf_counter()
    sys.path[:0]=[str(ENGINE/'gsas-source'),str(ENGINE/'deps')]
    from GSASII import GSASIIpath
    local=out/'engine-config';local.mkdir(exist_ok=True)
    # Process-local storage hook avoids changing HOME or the user's GSAS settings.
    GSASIIpath.LocalG2Dir=lambda:str(local)
    from GSASII import GSASIIscriptable as G
    opts=req['options'];data_file=Path(req['data_file'])
    # Use explicit sigma for generic tables. Missing uncertainty is not replaced by
    # sqrt(intensity): that assumption can invalidate Rwp/GOF for processed spectra.
    native=data_file.suffix.lower() in ('.xra','.fxye','.gsa')
    if not native:
        sys.path.insert(0,str(ROOT/'backend'))
        from materials_engine import read_xrd
        arr,sigma=read_xrd(data_file,{'axis':'two_theta_deg'})
        if sigma is None: raise ValueError('Rietveld 精修需要 intensity 的标准差 σ（第三列）或原始 GSAS 权重；不能凭强度猜测计数统计')
        imported=out/'observed.xye';np.savetxt(imported,np.column_stack((arr,sigma)),fmt='%.12g',header='two_theta_deg intensity sigma')
        data_file=imported
    gpx=G.G2Project(newgpx=str(out/'refinement.gpx'))
    hist=gpx.add_powder_histogram(str(data_file),req['instrument_file'],fmthint='GSAS powder' if native else 'Topas xye')
    instrument=hist.InstrumentParameters
    if 'X' not in str(instrument.get('Type',[''])[0]) or 'T' in str(instrument.get('Type',[''])[0]):
        raise ValueError('当前适配仅支持恒波长 X 射线；TOF/中子参数不可套用')
    wave=instrument.get('Lam',instrument.get('Lam1'))
    if not wave or not 0 < float(wave[1]) < 10: raise ValueError('仪器文件缺少有效 XRD 波长')
    if opts['refine_sample_shift'] and 'Shift' not in hist.data['Sample Parameters']:raise ValueError('当前仪器几何不支持 Bragg–Brentano 样品位移 Shift；不能套用该精修项')
    if opts['refine_profile'] and not all(k in instrument for k in ('U','V','W')):raise ValueError('当前仪器文件缺少 U/V/W，不能开启该峰形精修')
    if opts['range']: hist.set_refinements({'Limits':opts['range']})
    x=np.asarray(hist.getdata('x'),dtype=float)
    if len(x)>200000: raise ValueError('精修上限 200000 个衍射点')
    phases=[]
    for i,cif in enumerate(req['cif_files']):
        safe=out/f'structure-{i+1}.cif';_safe_cif(cif,safe)
        phase=gpx.add_phase(str(safe),phasename=f'{i+1}: {Path(cif).stem}',histograms=[hist],fmthint='CIF')
        if not phase.data.get('Atoms'): raise ValueError('CIF 不含原子坐标，不能执行结构 Rietveld 精修')
        if len(phase.data['Atoms'])>2000: raise ValueError('单相不对称单元原子数上限 2000')
        phases.append(phase)
    gpx.set_Controls('cycles',opts['max_cycles'])
    stages=[]
    schedule=[('scale_background',{'set':{'Background':{'no. coeffs':opts['background_terms'],'refine':True}}})]
    if opts['refine_cell']:schedule.append(('unit_cell',{'set':{'Cell':True}}))
    if opts['refine_profile']:schedule.append(('instrument_profile',{'set':{'Instrument Parameters':['U','V','W']}}))
    if opts['refine_sample_shift']:schedule.append(('sample_shift',{'set':{'Sample Parameters':['Shift']}}))
    if opts['refine_positions']:schedule.append(('atomic_positions',{'set':{'Atoms':{'all':'X'}}}))
    for name,step in schedule:
        t=time.perf_counter();trace=io.StringIO()
        print('VOLTFIGURE_REFINEMENT_STAGE '+name,flush=True)
        with contextlib.redirect_stdout(trace): gpx.do_refinements([step])
        stage_log=trace.getvalue();print(stage_log,flush=True)
        cov=gpx.data['Covariance']['data'];r=cov.get('Rvals',{})
        if not math.isfinite(float(r.get('Rwp',float('nan')))):raise ValueError('精修未产生有限的 Rwp；请检查仪器参数和结构匹配')
        stages.append({'stage':name,'max_cycles':opts['max_cycles'],'executed_cycles':len(re.findall(r'^Cycle\s+\d+:',stage_log,re.M)),'seconds':round(time.perf_counter()-t,4),
                       **{k:_plain(r.get(k)) for k in ('Rwp','GOF','Nobs','Nvars','converged','DelChi2','Max shft/sig','SVD0')}})
    cov=gpx.data['Covariance']['data'];r=cov['Rvals']
    arrays={key:np.asarray(hist.getdata(field),dtype=float) for key,field in [('two_theta_deg','x'),('observed','yobs'),('calculated','ycalc'),('background','background'),('difference','residual'),('weights','yweight')]}
    limits=opts['range'] or [float(arrays['two_theta_deg'][0]),float(arrays['two_theta_deg'][-1])]
    keep=(arrays['two_theta_deg']>=limits[0])&(arrays['two_theta_deg']<=limits[1])&(arrays['weights']>0)
    arrays={k:v[keep] for k,v in arrays.items()}
    if not all(np.isfinite(v).all() for v in arrays.values()): raise ValueError('精修输出包含非有限值，结果未发布')
    residual=arrays['observed']-arrays['calculated']
    if not np.allclose(residual,arrays['difference'],atol=1e-7): raise ValueError('GSAS-II 残差与 observed-calculated 不一致')
    sse=float(np.sum(arrays['weights']*residual**2));den=float(np.sum(arrays['weights']*arrays['observed']**2))
    rwp_check=100*math.sqrt(sse/den)
    if not math.isclose(rwp_check,float(r['Rwp']),rel_tol=1e-6,abs_tol=1e-5):raise ValueError('独立计算的 Rwp 与 GSAS-II 不一致；请检查数据掩码与范围，未发布结果')
    warnings=['Rietveld 结果依赖输入物相、结构和仪器模型，拟合收敛不等于物相/结构唯一正确。',
              '未执行自动物相鉴定、占位率/热参数/纹理/多相质量分数精修；未校正吸收等系统误差。',
              '精修不修改原始谱；仪器参数只有显式开启 refine_profile/refine_sample_shift 时才调整相应项。']
    if not r.get('converged'):warnings.append('末阶段未达到 GSAS-II 收敛判据，请人工检查。')
    if float(r.get('GOF',0))>2:warnings.append('GOF 明显高于 1：存在模型/仪器/统计误差，不能作为高精度结构结论直接使用。')
    rows=[]
    def row(name,value,unit='',uncertainty=None,phase=None):rows.append({'parameter':name,'value':float(value),'unit':unit,'uncertainty':None if uncertainty is None else float(uncertainty),'phase':phase or 'global'})
    for name,key,unit in [('Rwp','Rwp','%'),('GOF','GOF',''),('observations','Nobs','count'),('parameters','Nvars','count')]:row(name,r[key],unit)
    row('reduced_chi_square',float(r['GOF'])**2)
    reflection_rows=[];phase_results=[]
    for phase in phases:
        cell,esd=phase.get_cell_and_esd();initial={}
        for name,value in cell.items():row(name,value,'Å³' if name=='volume' else 'degree' if name.startswith('angle') else 'Å',esd.get(name),phase.name)
        atom_records=[]
        for atom in phase.atoms():
            atom_records.append({'label':atom.label,'element':atom.element,'xyz':list(atom.coordinates),'occupancy':float(atom.occupancy)})
            for axis,value in zip('xyz',atom.coordinates):row(atom.label+'.'+axis,value,'fractional',None,phase.name)
        refs=hist.data['Reflection Lists'][phase.name]['RefList']
        for ref in refs:
            if limits[0]<=ref[5]<=limits[1]:reflection_rows.append({'phase':phase.name,'h':int(ref[0]),'k':int(ref[1]),'l':int(ref[2]),'multiplicity':int(ref[3]),'d_angstrom':float(ref[4]),'two_theta_deg':float(ref[5])})
        phase_results.append({'name':phase.name,'space_group':phase.data['General']['SGData']['SpGrp'],'cell':_plain(cell),'cell_uncertainty':_plain(esd),'atoms':atom_records})
    variables=[{'name':n,'value':float(v),'uncertainty':float(s)} for n,v,s in zip(cov.get('varyList',[]),cov.get('variables',[]),cov.get('sig',[]))]
    curve_file=out/'rietveld-curves.csv'
    with curve_file.open('w',newline='') as f:
        writer=csv.writer(f);writer.writerow(arrays);writer.writerows(zip(*arrays.values()))
    write(out/'rietveld-reflections.json',reflection_rows)
    manifest=json.loads((ENGINE/'installation.json').read_text()) if (ENGINE/'installation.json').exists() else {}
    inputs=[{'role':role,'name':Path(p).name,'sha256':sha(p),'bytes':Path(p).stat().st_size} for role,p in [('observed',req['data_file']),('instrument',req['instrument_file']),*[('structure',p) for p in req['cif_files']]]]
    result={'schema_version':1,'method':'Rietveld structural refinement','engine':'GSAS-II','engine_commit':manifest.get('source_commit'),
            'axis':'two_theta_deg','options':opts,'arrays':_plain(arrays),'reflections':reflection_rows,'phases':phase_results,
            'metrics':{**{k:_plain(r.get(k)) for k in ('Rwp','GOF','chisq','Nobs','Nvars','converged','Max shft/sig','SVD0')},'independent_Rwp':rwp_check,'reduced_chi_square':float(r['GOF'])**2,'gof_definition':'sqrt(chisq / (Nobs - Nvars)); chisq is the weighted residual sum of squares'},
            'stages':stages,'measurement_rows':rows,'refined_variables':variables,'inputs':inputs,'warnings':warnings,
            'instrument':_plain(instrument),'elapsed_seconds':round(time.perf_counter()-started,3),
            'artifacts':{'project':'refinement.gpx','curves':'rietveld-curves.csv','reflections':'rietveld-reflections.json','log':'rietveld-engine.log'},'acknowledgment':ACK}
    write(out/'rietveld-result.json',result)
    return result


if __name__=='__main__':
    if len(sys.argv)==4 and sys.argv[1]=='--worker':
        parent=int(os.environ.get('VOLTFigure_RIETVELD_PARENT_PID',os.getppid()))
        def watch_parent():
            while True:
                if os.getppid()!=parent:os._exit(125)
                time.sleep(.4)
        threading.Thread(target=watch_parent,daemon=True).start()
        output=Path(sys.argv[3]);output.mkdir(parents=True,exist_ok=True)
        try:_worker(validate_request(json.loads(Path(sys.argv[2]).read_text())),output)
        except Exception as e:
            write(output/'rietveld-error.json',{'error':str(e)});raise
    else: print(json.dumps(status(),ensure_ascii=False))
