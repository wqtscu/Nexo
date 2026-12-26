"""Auditable battery analysis; fixed methods, explicit columns, no model code.

All outputs are derived estimates. Raw rows, residuals and numerical settings are
retained. The routines do not infer phase identities or electrochemical mechanisms.
"""
import math,re
import numpy as np

DEFAULT={'operation':'none','circuit':'R0-p(R1,C1)','imaginary':'signed','weighting':'modulus',
         'frequency_range':None,'initial':None,'rate_column':None,'scan_rate_mV_s':None,
         'length_cm':None,'length_source':None,'gitt_assumptions_confirmed':False,
         'baseline':'none','baseline_lambda':100000.,'baseline_p':.01,
         'smoothing_window':0,'polynomial':2,'prominence':.05,'integration_range':None}
OPERATIONS=('none','eis_fit','cv_bvalue','cv_dunn','gitt','spectrum')
CIRCUITS={'R0-p(R1,C1)':(['R0','R1','C1'],['Ohm','Ohm','F']),
          'R0-p(R1,CPE1)':(['R0','R1','Q1','alpha1'],['Ohm','Ohm','S s^alpha','1']),
          'R0-p(R1,CPE1)-W1':(['R0','R1','Q1','alpha1','W1'],['Ohm','Ohm','S s^alpha','1','Ohm s^-1/2'])}

def finite(v,label,low=None,high=None):
    if type(v) not in (int,float) or not math.isfinite(v) or low is not None and v<low or high is not None and v>high:raise ValueError(label+' 必须是范围内的有限数值')

def validate(value):
    if value is None:return None
    if not isinstance(value,dict) or set(value)-set(DEFAULT):raise ValueError('未知 scientific 分析参数')
    s={**DEFAULT,**value}
    if s['operation'] not in OPERATIONS:raise ValueError('尚未接入这一科学分析方法')
    if s['circuit'] not in CIRCUITS:raise ValueError('仅支持已验证的三种 R / C / CPE / Warburg 电路')
    if s['imaginary'] not in ('signed','negative') or s['weighting'] not in ('uniform','modulus'):raise ValueError('未知阻抗符号或权重')
    for k in ('frequency_range','integration_range'):
        v=s[k]
        if v is not None:
            if not isinstance(v,list) or len(v)!=2:raise ValueError(k+' 需要 [min,max]')
            for x in v:finite(x,k)
            if v[0]>=v[1]:raise ValueError(k+' 必须递增')
    if s['initial'] is not None:
        if not isinstance(s['initial'],list) or len(s['initial'])!=len(CIRCUITS[s['circuit']][0]):raise ValueError('初值数量与等效电路不一致')
        for x in s['initial']:finite(x,'拟合初值',1e-20,1e15)
        if 'CPE' in s['circuit'] and not 0<s['initial'][3]<=1:raise ValueError('CPE alpha 初值必须在 (0,1]')
    if s['rate_column'] is not None and (not isinstance(s['rate_column'],str) or not s['rate_column'] or len(s['rate_column'])>200):raise ValueError('扫描速率列名无效')
    if s['scan_rate_mV_s'] is not None:finite(s['scan_rate_mV_s'],'扫描速率 mV/s',1e-12,1e9)
    if s['length_cm'] is not None:
        finite(s['length_cm'],'有效扩散长度 cm',1e-12,1e3)
        if not isinstance(s['length_source'],str) or not s['length_source'].strip():raise ValueError('GITT 有效长度需要明确来源，不能猜测颗粒半径或电极厚度')
    if type(s['gitt_assumptions_confirmed']) is not bool:raise ValueError('GITT 假设确认需布尔值')
    if s['baseline'] not in ('none','asls'):raise ValueError('谱线仅接入 none/asls 背景，不会替代为 Shirley / Tougaard')
    finite(s['baseline_lambda'],'AsLS lambda',1,1e10);finite(s['baseline_p'],'AsLS p',.00001,.49);finite(s['prominence'],'峰突出度',.0001,1)
    if type(s['smoothing_window']) is not int or s['smoothing_window'] not in (0,1) and (s['smoothing_window']<3 or s['smoothing_window']>501 or s['smoothing_window']%2==0):raise ValueError('Savitzky–Golay 窗口需 0（关闭）或 3–501 的奇数')
    if s['smoothing_window']==1:raise ValueError('平滑窗口 1 无分析意义；关闭请用 0')
    if type(s['polynomial']) is not int or not 1<=s['polynomial']<=5:raise ValueError('平滑多项式阶数为 1–5')
    if s['smoothing_window'] and s['polynomial']>=s['smoothing_window']:raise ValueError('多项式阶数必须小于窗口点数')
    return s

def unit(header,kind):
    import unicodedata
    # SI prefixes are case-sensitive: MΩ must never become mΩ.
    text=unicodedata.normalize('NFKC',header).replace('µ','u').replace('μ','u').replace('−','-')
    tokens=re.sub(r'[_()[\]{}]',' ',text)
    # A normalized ordinate has different dimensions, even when an A/Ohm
    # token is present. NFKC expands superscripts; also accept explicit powers
    # and common multiplication glyphs when checking for mass/length factors.
    dimensions=re.sub(r'[*/·⋅×]', ' ', tokens)
    has_normalization=bool(re.search(r'\b(?:kg|mg|g|cm|mm|nm|um|m)(?:\s*(?:\^|\*\*)?\s*[-+]?\s*[123])?\b',dimensions))
    if kind in ('current','impedance') and has_normalization:
        raise ValueError('列「'+header+'」含质量/面积/长度归一化单位；当前分析只接受绝对电流 A 或绝对阻抗 Ohm，不将归一化数据静默当作绝对量')
    if kind=='rate':
        match=re.search(r'(?<![A-Za-z])([um]?)[Vv]\s*[/ ]\s*s\b',tokens)
        if match:return {'u':1e-6,'m':.001,'':1.}[match[1]]
    bases={'frequency':r'(?:Hz|hz)','impedance':r'(?:Ohm|ohm|Ω|ω)','current':r'(?:A|a)','voltage':r'(?:V|v)','time':'s'}
    if kind in bases:
        match=re.search(r'(?<![A-Za-z])([numkMG]?)'+bases[kind]+r'(?![A-Za-z])',tokens)
        if match:return {'n':1e-9,'u':1e-6,'m':.001,'':1.,'k':1000.,'M':1e6,'G':1e9}[match[1]]
    raise ValueError('列「'+header+'」的 '+kind+' 单位不明确；请提供带明确单位的列名，不从数值猜测')

def circuit_z(f,p,circuit):
    omega=2*np.pi*np.asarray(f)
    z=p[0]+1/(1/p[1]+(1j*omega*p[2] if circuit=='R0-p(R1,C1)' else p[2]*(1j*omega)**p[3]))
    if circuit.endswith('-W1'):z=z+p[4]*(1-1j)/np.sqrt(omega)
    return z

def eis(f,re_z,im_z,s):
    from scipy.optimize import least_squares
    if len(f)<8 or len(f)>5000 or np.any(f<=0) or len(np.unique(f))!=len(f):raise ValueError('EIS 拟合每组需要 8–5000 个不重复的正频率点')
    if s['frequency_range']:
        use=(f>=s['frequency_range'][0])&(f<=s['frequency_range'][1]);f,re_z,im_z=f[use],re_z[use],im_z[use]
        if len(f)<8:raise ValueError('选定频段不足 8 点')
    z=re_z+1j*im_z;scale=np.abs(z) if s['weighting']=='modulus' else np.full(len(z),max(float(np.median(abs(z))),1e-12))
    if np.any(scale==0):raise ValueError('零阻抗点不能进行模值加权')
    r0=max(float(np.min(re_z)),1e-6);r1=max(float(np.ptp(re_z)),r0,1e-6);freq=float(f[np.argmax(-im_z)])
    c0=1/(max(freq,1e-12)*2*np.pi*r1)
    initial=s['initial'] or ([r0,r1,c0] if s['circuit']=='R0-p(R1,C1)' else [r0,r1,c0,.85]+([max(r1*.1,1e-9)] if s['circuit'].endswith('-W1') else []))
    initial=np.asarray(initial,float);low=np.full(len(initial),-20.);high=np.full(len(initial),15.)
    if 'CPE' in s['circuit']:low[3]=np.log10(.05);high[3]=0.
    def residual(logp):
        delta=(circuit_z(f,10**logp,s['circuit'])-z)/scale
        return np.r_[delta.real,delta.imag]
    starts=[initial] if s['initial'] else [initial*np.array([1,1,k]+([1]+([1] if len(initial)==5 else []) if len(initial)>3 else [])) for k in (.1,1,10)]
    fits=[least_squares(residual,np.clip(np.log10(p),low+1e-8,high-1e-8),bounds=(low,high),max_nfev=3000,ftol=1e-10,xtol=1e-10,gtol=1e-10) for p in starts]
    opt=min(fits,key=lambda x:x.cost)
    if not opt.success or not np.isfinite(opt.x).all():raise ValueError('等效电路拟合未收敛，未生成成功结果')
    pars=10**opt.x;pred=circuit_z(f,pars,s['circuit']);rank=int(np.linalg.matrix_rank(opt.jac));condition=float(np.linalg.cond(opt.jac))
    flags=[]
    if rank<len(pars) or condition>1e8:flags.append('参数可辨识性较差；拟合曲线不能证明参数具有唯一物理解释。')
    if np.any(np.minimum(opt.x-low,high-opt.x)<.001):flags.append('至少一个参数靠近数值边界，请检查电路与频段。')
    parameter_rows=[{'parameter':n,'value':float(p),'unit':u} for n,p,u in zip(*[CIRCUITS[s['circuit']][0],pars,CIRCUITS[s['circuit']][1]])]
    summary={'method':'complex nonlinear least squares; fixed equivalent circuit','circuit':s['circuit'],'n':len(f),'weighting':s['weighting'],'converged':bool(opt.success),'jacobian_rank':rank,'jacobian_condition':condition if math.isfinite(condition) else None,'weighted_rmse':float(np.sqrt(np.mean(residual(opt.x)**2))),'rmse_Ohm':float(np.sqrt(np.mean(abs(z-pred)**2))),'initialization':'user supplied' if s['initial'] else 'three deterministic numerical starts from measured spectrum; not experimental metadata','parameters':parameter_rows,'kk_validation_performed':False}
    residual_rows=[{'frequency_Hz':float(ff),'observed_real_Ohm':float(zz.real),'observed_imag_Ohm':float(zz.imag),'calculated_real_Ohm':float(pp.real),'calculated_imag_Ohm':float(pp.imag),'residual_real_Ohm':float((zz-pp).real),'residual_imag_Ohm':float((zz-pp).imag)} for ff,zz,pp in zip(f,z,pred)]
    return z,pred,parameter_rows,residual_rows,summary,flags+['电路拟合不唯一，也不是 Kramers–Kronig 有效性检验；未自动剔除感抗段或异常点。']

def compute(rows,fields,c,meta=None):
    import interpretation_query as iq,table_io as table
    s=validate(c['analysis']['scientific']);m=c['mapping'];op=s['operation']
    required=[m['x'],*m['y']]+([m['group']] if m['group'] else [])+([s['rate_column']] if op=='cv_dunn' else [])
    if any(not f or f not in fields for f in required):raise ValueError('分析字段没有完整匹配到实际表头')
    groups={};selected=list(iq.filtered_records(rows,c['filters']))
    if not selected:raise ValueError('筛选后没有可分析数据')
    for rn,row in selected:
        for key in required:
            if key!=m['group'] and table.number(row.get(key)) is None:raise ValueError(f'第 {rn} 行 {key} 缺失或非有限；分析未自动补值或删点')
        group=str(row[m['group']]) if m['group'] else 'Analysis';groups.setdefault(group,[]).append(row)
    if len(groups)>12:raise ValueError('分析最多同时处理 12 组；请筛选数据')
    points=[];results=[];residuals=[];warnings=[];methods=[{'method':'complete_case','omitted_rows':[],'used_rows':len(selected),'policy':'error'}]
    def series(name,x,y):
        for xx,yy in zip(x,y):
            if not np.isfinite([xx,yy]).all():raise ValueError('计算产生非有限结果')
            points.append({'series':name,'x':float(xx),'y':float(yy),'phase':'data','cell_id':name})
    for group,records in groups.items():
        prefix=group+' · ' if len(groups)>1 or m['group'] else ''
        x=np.array([float(r[m['x']]) for r in records]);ys=[np.array([float(r[f]) for r in records]) for f in m['y']]
        if op=='eis_fit':
            if len(ys)!=2:raise ValueError('EIS mapping.x 为频率，y=[实部,虚部]')
            f=x*unit(m['x'],'frequency');rr=ys[0]*unit(m['y'][0],'impedance');ii=ys[1]*unit(m['y'][1],'impedance')
            neg=bool(re.search(r'(?:-|−)\s*z|negative.*imag',m['y'][1],re.I))
            if neg and s['imaginary']!='negative':raise ValueError('源列明确为 −Z″，不能按有符号 Z″ 使用')
            if not neg and not re.search(r'imag|虚部|z\s*(?:im|\x27\x27|′′|″)',m['y'][1],re.I):raise ValueError('虚部列需明确 Z″ 或 −Z″ 含义，不依据数值猜测符号')
            convention=(meta or {}).get('imaginary_convention') or s['imaginary']
            if convention not in ('signed','negative'):raise ValueError('未核实阻抗虚部符号')
            if convention=='negative':ii=-ii
            z,pred,pr,res,step,ws=eis(f,rr,ii,s)
            series(prefix+'Observed',z.real,-z.imag);series(prefix+'Circuit fit',pred.real,-pred.imag)
            results.extend(dict(r,group=group) for r in pr);residuals.extend(dict(r,group=group) for r in res);methods.append(dict(step,group=group,imaginary_convention=convention));warnings.extend(ws)
            xlabel,ylabel="Z′ (Ohm)","−Z″ (Ohm)"
        elif op=='cv_bvalue':
            if len(ys)!=1 or len(x)<3:raise ValueError('b 值需要至少 3 个不同扫描速率的同一已选峰电流；x=扫速,y=[峰电流]')
            rates=x*unit(m['x'],'rate');current=ys[0]*unit(m['y'][0],'current')
            if np.any(rates<=0) or np.any(current==0) or len(set(rates))<3 or np.any(np.sign(current)!=np.sign(current[0])):raise ValueError('需要正扫速、非零同号峰电流及至少三个不同扫速；氧化/还原峰不能混拟合')
            lx,ly=np.log10(rates),np.log10(abs(current));b,a=np.polyfit(lx,ly,1);fit=a+b*lx;sst=float(np.sum((ly-ly.mean())**2));r2=1-float(np.sum((ly-fit)**2))/sst if sst else None
            series(prefix+'Peak current',lx,ly);order=np.argsort(lx);series(prefix+'Power-law fit',lx[order],fit[order]);results.append({'group':group,'b':float(b),'log10_a':float(a),'n':len(x),'r_squared':r2});methods.append({'method':'log10(abs(peak current A)) = log10(a) + b log10(scan rate V/s); OLS','group':group,'n':len(x),'slope':float(b),'intercept':float(a),'r_squared':r2})
            warnings.append('b 值为选定峰的经验拟合；不自动从完整 CV 扫描识别峰，不单凭 b 值证明储能机制。');xlabel,ylabel='log10(scan rate / (V s⁻¹))','log10(|peak current| / A)'
        elif op=='cv_dunn':
            if len(ys)!=1 or not s['rate_column'] or s['scan_rate_mV_s'] is None:raise ValueError('Dunn 分析需要 x=电位,y=[电流]、rate_column，以及明确的显示扫速 scan_rate_mV_s')
            potentials=x*unit(m['x'],'voltage');current=ys[0]*unit(m['y'][0],'current');rates=np.array([float(r[s['rate_column']]) for r in records])*unit(s['rate_column'],'rate');target=s['scan_rate_mV_s']*.001
            if np.any(rates<=0) or len(np.unique(rates))<3:raise ValueError('Dunn 分析至少需要 3 个不同正扫速')
            global_rates=set(rates);value_rows=[]
            if not any(np.isclose(target,r,rtol=1e-9,atol=0) for r in global_rates):raise ValueError('展示扫速必须是实测扫速；不自动外推')
            for potential in np.unique(potentials):
                keep=potentials==potential;v=rates[keep];i=current[keep]
                if len(v)!=len(global_rates) or set(v)!=global_rates:raise ValueError('各扫速需有同一电位网格且每电位每扫速仅一条记录；请分开正反扫描，不自动插值或混合')
                if np.any(np.sign(i)!=np.sign(i[0])):raise ValueError('同一电位的电流跨越正负，Dunn 分解停止；请核对扫描分支与范围')
                root=np.sqrt(v);k1,k2=np.polyfit(root,i/root,1);total=k1*target+k2*np.sqrt(target);actual=float(i[np.isclose(v,target,rtol=1e-9,atol=0)][0])
                predicted=k1*v+k2*root;delta=i-predicted;sst=float(np.sum((i-i.mean())**2));sse=float(np.sum(delta**2))
                rmse=float(np.sqrt(np.mean(delta**2)));r2=1-sse/sst if sst else None
                value_rows.append({'group':group,'potential_V':float(potential),'k1_A_per_V_s':float(k1),'k2_A_per_sqrt_V_s':float(k2),'capacitive_A':float(k1*target),'diffusive_A':float(k2*np.sqrt(target)),'predicted_A':float(total),'observed_A':actual,'scan_rate_mV_s':s['scan_rate_mV_s'],'n_scan_rates':len(v),'rmse_A':rmse,'r_squared':r2})
                residuals.extend({'group':group,'potential_V':float(potential),'scan_rate_V_s':float(rate),'observed_A':float(obs),'predicted_A':float(pred),'residual_A':float(err)} for rate,obs,pred,err in zip(v,i,predicted,delta))
            results.extend(value_rows)
            for key,label in [('observed_A','Observed'),('predicted_A','Dunn fit'),('capacitive_A','k1 v component'),('diffusive_A','k2 sqrt(v) component')]:series(prefix+label,[r['potential_V'] for r in value_rows],[r[key] for r in value_rows])
            warnings.append('Dunn 分解为指定扫描分支与公共电位网格上的经验回归；未强制系数为正，负值提示模型或输入不适配，不代表负物理贡献率。');methods.append({'method':'Dunn: i/sqrt(v)=k1 sqrt(v)+k2 at each supplied common potential; no interpolation','group':group,'n':len(records),'scan_rates':sorted(global_rates),'target_scan_rate_V_s':target,'residual_domain':'current A across all supplied scan rates; residual=observed-predicted','regression_domain':'OLS of i/sqrt(v) against sqrt(v); current-domain R2 and RMSE are reported separately','residual_count':sum(r['group']==group for r in residuals),'rmse_A':float(np.sqrt(np.mean([r['residual_A']**2 for r in residuals if r['group']==group])))});xlabel,ylabel='Potential (V; source reference)','Current (A)'
        elif op=='gitt':
            if len(ys)!=3:raise ValueError('GITT 需要 x=电位，y=[ΔEs_V,ΔEt_IR_corrected_V,pulse_s] 的已核查逐脉冲汇总，不自动猜测脉冲与平衡终点')
            if not s['length_cm'] or not s['gitt_assumptions_confirmed']:raise ValueError('需要有效长度 L=nVm/S（cm）及来源，并明确确认短时半无限扩散、充分静置与 IR 修正；不把粒径或膜厚猜作 L')
            if not re.search(r'ir.*correct|correct.*ir|去.*[iI][rR]|扣.*[iI][rR]',m['y'][1],re.I):raise ValueError('ΔEt 列必须明确标为 IR_corrected')
            potential=x*unit(m['x'],'voltage');es=ys[0]*unit(m['y'][0],'voltage');et=ys[1]*unit(m['y'][1],'voltage');tau=ys[2]*unit(m['y'][2],'time')
            if np.any(tau<=0) or np.any(et==0) or np.any(es==0) or np.any(es*et<=0):raise ValueError('GITT 脉冲需正时长、同号非零 ΔEs 与 ΔEt')
            D=4*s['length_cm']**2/(np.pi*tau)*(es/et)**2;indicator=tau*D/s['length_cm']**2
            series(prefix+'Apparent diffusion coefficient',potential,D)
            results.extend({'group':group,'potential_V':float(v),'D_cm2_s':float(d),'tau_D_over_L2':float(t),'pulse_s':float(tt),'short_time_check':bool(t<.1)} for v,d,t,tt in zip(potential,D,indicator,tau))
            methods.append({'method':'GITT short-time planar approximation: D=4 L²/(pi tau)*(deltaEs/deltaEt_IR_corrected)²','group':group,'n':len(x),'length_cm':s['length_cm'],'length_source':s['length_source'],'short_time_indicator_max':float(max(indicator))});warnings.append('GITT 输出为指定几何与短时假设下的表观 D；τD/L²<0.1 仅为数值筛查，不能证明静置充分、扩散控制或多孔电极假设成立。');xlabel,ylabel='Potential (V; source reference)','Apparent D (cm² s⁻¹)'
        elif op=='spectrum':
            from scipy.signal import savgol_filter,find_peaks
            from materials_engine import asls
            if len(ys)!=1 or len(x)<20:raise ValueError('谱线处理需要至少20点的 x 与一个 y 列')
            if np.all(np.diff(x)<0):x=x[::-1];y=ys[0][::-1]
            elif np.all(np.diff(x)>0):y=ys[0]
            else:raise ValueError('谱线横轴需严格单调，不自动合并多条谱线')
            if (s['baseline']=='asls' or s['smoothing_window']) and not np.allclose(np.diff(x),np.median(np.diff(x)),rtol=.02):raise ValueError('AsLS / SG 目前要求近似均匀采样，不自动插值')
            bg=asls(y,s['baseline_lambda'],s['baseline_p']) if s['baseline']=='asls' else np.zeros_like(y);corrected=y-bg
            if s['smoothing_window']>len(x):raise ValueError('平滑窗口大于数据长度')
            processed=savgol_filter(corrected,s['smoothing_window'],s['polynomial']) if s['smoothing_window'] else corrected
            series(prefix+'Raw spectrum',x,y)
            if s['baseline']=='asls':series(prefix+'Estimated baseline',x,bg)
            if s['baseline']=='asls' or s['smoothing_window']:series(prefix+'Processed spectrum',x,processed)
            idx,_=find_peaks(processed,prominence=np.ptp(processed)*s['prominence']);results.extend({'group':group,'peak':j+1,'position':float(x[i]),'height':float(processed[i]),'x_column':m['x'],'y_column':m['y'][0]} for j,i in enumerate(idx))
            step={'method':'spectrum AsLS / optional Savitzky-Golay / candidate peaks','group':group,'n':len(x),'baseline':s['baseline'],'smoothing_window':s['smoothing_window'],'polynomial':s['polynomial'],'peak_count':len(idx)}
            if s['integration_range']:
                lo,hi=s['integration_range'];use=(x>=lo)&(x<=hi)
                if lo<x[0] or hi>x[-1] or sum(use)<2:raise ValueError('积分区间需在实测范围内且至少两点')
                xx=np.r_[lo,x[(x>lo)&(x<hi)],hi];area=float(np.trapezoid(np.interp(xx,x,processed),xx));step['integral']=area;step['integration_range']=[lo,hi];results.append({'group':group,'integral':area,'range_min':lo,'range_max':hi,'x_column':m['x'],'y_column':m['y'][0]})
            methods.append(step);warnings.append('此为通用谱线预处理；XPS 能量校正、化学态分峰/含量、Raman 物相与 FTIR 官能团不由候选峰自动推断。');xlabel,ylabel=m['x'],m['y'][0]
    if len(points)>30000:raise ValueError('分析绘图超过3万点；请明确筛选')
    methods.append({'method':'scientific_analysis_results','operation':op,'results':results[:60],'result_count':len(results),'results_truncated':len(results)>60})
    return points,xlabel,ylabel,list(dict.fromkeys(warnings)),methods,results,residuals

def interpret(req):
    import json,table_io as table,interpretation_query as iq
    from exporter import verified
    root,project,_=verified(req['artifact']);rows,fields,_=table.read(root/'measurements.csv')
    if not rows:return {'schema_version':1,'available':False,'sources':[],'limitations':project['warnings']+['当前分析没有可查询的测量结果。']}
    sources=[]
    for entry in project['inputs']:
        sid=entry['dataset_id'];selected=[r for r in rows if r.get('source_dataset_id')==sid]
        if not selected:continue
        q=req.get('query')
        if q and q.get('source_id')!=sid:continue
        meta=json.loads((root/entry['metadata']).read_text());step=iq.calculate(selected,fields,q,'stored_analysis_results') if q else table.describe_columns(selected,fields)
        methods=next(x['steps'] for x in project['calculations'] if x['dataset_id']==sid)
        sources.append({'dataset_id':sid,'title':meta.get('title',''),'source_url':meta.get('source_url',''),'license':meta.get('license',''),'steps':[*methods,step],'query_catalog':iq.catalog(selected,fields)})
    if req.get('query') and not sources:raise ValueError('查询来源不属于已保存分析结果')
    return {'schema_version':1,'scope':'figure','available':True,'sources':sources,'source_count':len(sources),'data_scope':'hash-verified saved fitted parameters and derived analysis results; not new measurements','limitations':project['warnings']+['拟合参数不是独立重复样本；统计描述不能证明参数的准确性或机制。']}
