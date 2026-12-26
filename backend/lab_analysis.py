"""Explicit deterministic descriptive analysis; never infer independence or causality."""
import csv, math, statistics
from pathlib import Path
import table_io
from lab_store import sha,uid,dumps

ENGINE='descriptive-curves/1.0'
def calculate(store,project,request,recompute=False):
    store.get(project,kind='project')
    allowed={'association_ids','x','y','at_x','missing','technical_reducer','bindings','parent_id','record_link_ids'}
    if not isinstance(request,dict) or set(request)-allowed:raise ValueError('未知分析参数')
    mode='record' if request.get('record_link_ids') else 'sample'
    if request.get('record_link_ids') and request.get('association_ids'):raise ValueError('请分别运行记录比较或样品比较')
    ids=request.get('record_link_ids',[]) if mode=='record' else request.get('association_ids',[])
    if not isinstance(ids,list) or not 1<=len(ids)<=100 or len(set(ids))!=len(ids):raise ValueError('请选择 1–100 个不同的已确认配对')
    if request.get('missing','error') not in ('error','omit'):raise ValueError('缺失策略无效')
    if request.get('technical_reducer','error') not in ('error','mean'):raise ValueError('重复测量归并策略无效')
    if 'bindings' in request and not recompute:raise ValueError('历史绑定只能由复算接口读取')
    def historical(id,revision,kind):
        store.get(id,project,kind)
        from lab_history import historical as read_history
        return read_history(store.db,id,revision,request.get('parent_id'))
    associations=[];bindings=[]
    for i,id in enumerate(ids):
        if mode=='record':
            if recompute:
                b=request['bindings'][i];link=historical(id,b['association_revision'],'record_file');r=historical(link['payload']['record_id'],b['sample_revision'],b['record_kind'])
            else:
                link=store.get(id,project,'record_file');r=store.get(link['payload']['record_id'],project)
            a={**link,'payload':{**link['payload'],'group':None}}
            s={**r,'payload':{**r['payload'],'name':r['payload']['name']+' · '+(link['payload']['description'] or id[:8]),'replicate_kind':'unknown','experimental_unit_id':None}}
        elif recompute:
            b=request['bindings'][i];a=historical(id,b['association_revision'],'association');s=historical(a['payload']['sample_id'],b['sample_revision'],'sample')
        else:a=store.get(id,project,'association');s=store.get(a['payload']['sample_id'],project,'sample')
        if a['state']!='confirmed' or s['state']!='confirmed':raise ValueError('未确认或已撤销的配对/样品不能进入正式分析')
        bindings.append({'association_id':id,'association_revision':a['revision'],'sample_id':s['id'],'sample_revision':s['revision']})
        if mode=='record':bindings[-1]['record_kind']=r['kind']
        associations.append((a,s))
    x=request.get('x');y=request.get('y')
    if not isinstance(x,str) or not isinstance(y,str) or x==y:raise ValueError('请选择不同的数值横纵字段')
    recipe={'association_ids':ids,'x':x,'y':y,'at_x':request.get('at_x'),'missing':request.get('missing','error'),'technical_reducer':request.get('technical_reducer','error'),'bindings':bindings}
    if mode=='record':recipe['record_link_ids']=recipe.pop('association_ids')
    cache={};series=[];quality=[];inputs=[];points=[];units=set()
    for a,s in associations:
        aid=a['payload']['dataset_id']
        if aid not in cache:cache[aid]=store.load(aid,project)
        d,asset,parsed=cache[aid]
        if x not in parsed['fields'] or y not in parsed['fields']:raise ValueError('选定字段不存在于每个数据文件中')
        columns={c['name']:c for c in parsed['columns']}
        if not columns[x]['numeric'] or not columns[y]['numeric']:raise ValueError('选定字段含非数值内容；先核对源文件和解析方式')
        units.add((parsed['units'].get(x),parsed['units'].get(y)))
        inputs.append({'dataset_id':aid,'asset_id':asset['id'],'sha256':asset['payload']['sha256'],'parser':parsed['parser'],'options':parsed['options']})
        group=a['payload']['group'];gc=parsed['group_column'];raw=[(i+1,r) for i,r in enumerate(parsed['rows']) if group is None or not gc or r[gc]==group]
        valid=[];missing=[];seen=set();duplicates=0
        for rowno,row in raw:
            pair=(table_io.number(row.get(x)),table_io.number(row.get(y)))
            if None in pair:missing.append(rowno);continue
            signature=dumps(row)
            if signature in seen:duplicates+=1
            seen.add(signature);valid.append((pair[0],pair[1],rowno))
        if missing and recipe['missing']=='error':raise ValueError('存在缺失/非有限值；请查看质量检查，并明确选择省略后重试')
        if not valid:raise ValueError('一个配对没有可用数值')
        repeated_x=len(valid)-len(set(p[0] for p in valid));reversals=sum(valid[i][0]<valid[i-1][0] for i in range(1,len(valid)))
        quality.append({'sample_id':s['id'],'sample':s['payload']['name'],'input_rows':len(raw),'used_rows':len(valid),'missing_rows':len(missing),'missing_examples':missing[:20],'exact_duplicate_rows':duplicates,'repeated_x':repeated_x,'x_decreases':reversals,'negative_y':sum(v[1]<0 for v in valid),'interpretation':'检测信号供核查；负值、回程与重复横坐标不自动视为错误，不删除异常值。'})
        label=s['payload']['name'];batch=s['payload'].get('batch') or '未记录批次'
        series_label=label if sum(t['payload']['name']==label for _,t in associations)==1 else label+' · '+a['id'][:8]
        for xx,yy,rowno in valid:points.append({'series':series_label,'x':xx,'y':yy,'sample':label,'sample_id':s['id'],'batch':batch,'dataset_id':aid,'parsed_record':rowno})
        series.append({'sample':s,'values':valid,'batch':batch})
    if len(units)>1:raise ValueError('字段单位不一致，未进行隐式换算')
    at=recipe['at_x']
    if at is None:
        common=set(v[0] for v in series[0]['values'])
        for item in series[1:]:common&={v[0] for v in item['values']}
        if not common:raise ValueError('没有共同实测横坐标，请选择可比较的数据；不自动插值')
        at=max(common);recipe['at_x']=at
    if isinstance(at,bool) or not isinstance(at,(int,float)) or not math.isfinite(at):raise ValueError('比较位置须为有限数值')
    observations=[];warnings=[];unit_values={};unknown=[]
    for item in series:
        values=[v[1] for v in item['values'] if v[0]==at]
        if not values:raise ValueError('有样品缺少指定比较位置的实测值；不插值或采用最近点')
        if len(values)>1 and recipe['technical_reducer']!='mean':raise ValueError('同一位置存在多次测量，请明确是否求均值，不能当成独立重复')
        value=statistics.fmean(values);sample=item['sample'];p=sample['payload'];kind=p.get('replicate_kind','unknown');unit=p.get('experimental_unit_id')
        observations.append({'sample_id':sample['id'],'sample':p['name'],'batch':item['batch'],'value':value,'measurement_count':len(values),'replicate_kind':kind,'experimental_unit_id':unit})
        if kind=='unknown' or not unit:unknown.append(p['name']);continue
        key=(item['batch'],unit);unit_values.setdefault(key,[]).append((kind,value,p['name']))
    unit_summary=[]
    for (batch,unit),items in unit_values.items():
        if len(items)>1 and recipe['technical_reducer']!='mean':raise ValueError('同一实验单元被多次测量，请明确采用均值归并；不会重复计 n')
        if not any(k=='independent' for k,_,_ in items):warnings.append('实验单元 '+unit+' 只有重复测量记录，缺少独立实验声明');continue
        unit_summary.append({'batch':batch,'experimental_unit_id':unit,'value':statistics.fmean(v for _,v,_ in items),'measurement_count':len(items)})
    batches=[]
    for batch in dict.fromkeys(item['batch'] for item in series):
        vals=[u['value'] for u in unit_summary if u['batch']==batch];sd=statistics.stdev(vals) if len(vals)>=2 else None;mean=statistics.fmean(vals) if vals else None
        batches.append({'batch':batch,'independent_n':len(vals),'mean':mean,'sd':sd,'sem':sd/math.sqrt(len(vals)) if sd is not None else None,'cv_percent':100*sd/abs(mean) if sd is not None and mean!=0 else None,'inferential_test':False})
    if unknown:warnings.append('未确认实验独立性：'+', '.join(unknown)+'；不计入独立 n、SD/SEM 或重复性判断。')
    if any(b['independent_n']<2 for b in batches):warnings.append('部分批次不足两个已声明独立实验单元，不能评估其重复性。')
    warnings+=['仅描述性比较，不推断因果、统计显著性或最优配方。','批次与独立实验单元来自用户确认；未由文件名或曲线数量推测。']
    from lab_parsers import digest
    code_files=['lab_analysis.py','lab_parsers.py','dm4.py','microscopy_tools.py','table_io.py','workbook_io.py','lab_workflow.py','lab_store.py','lab_replay.py','lab_notebook.py','lab_history.py','lab_field_links.py']
    neware_inputs=any('NewareNDA-' in i['parser'] for i in inputs)
    if neware_inputs:code_files.append('neware_io.py')
    code_hashes={name:digest(Path(__file__).parent/name) for name in code_files}
    # Store one copy per distinct engine, shared by analyses. Future software
    # updates must not silently substitute different code in historical exports.
    code_folder=store.root/'engines'/sha(code_hashes);code_folder.mkdir(parents=True,exist_ok=True)
    import shutil
    for name,expected_hash in code_hashes.items():
        target=code_folder/name
        if not target.exists():shutil.copyfile(Path(__file__).parent/name,target)
        if digest(target)!=expected_hash:raise ValueError('归档分析代码校验失败')
    result={'scope':'records' if mode=='record' else 'samples','engine':ENGINE,'x':x,'y':y,'x_unit':next(iter(units))[0],'y_unit':next(iter(units))[1],'at_x':at,'quality':quality,'observations':observations,'experimental_units':unit_summary,'batch_summary':batches,'warnings':warnings,'point_count':len(points)}
    result_hash=sha({'result':result,'points':points});fingerprint=sha({'engine':ENGINE,'code':code_hashes,'inputs':inputs,'recipe':recipe});folder=store.root/'derived'/fingerprint;folder.mkdir(parents=True,exist_ok=True)
    file=folder/'curves.csv'
    import os,tempfile
    with tempfile.NamedTemporaryFile(mode='w',dir=folder,encoding='utf-8',newline='',delete=False) as handle:
        writer=csv.DictWriter(handle,fieldnames=list(points[0]));writer.writeheader();writer.writerows(points);temporary=Path(handle.name)
    if file.exists():
        valid_cache=digest(temporary)==digest(file);temporary.unlink()
        if not valid_cache:raise ValueError('历史分析缓存校验失败，请先恢复已归档版本；未覆盖历史结果')
    else:os.replace(temporary,file)
    from lab_parsers import digest
    payload={'recipe':recipe,'inputs':inputs,'engine':ENGINE,'code_sha256':code_hashes,'engine_code_path':str(code_folder.relative_to(store.root)),'fingerprint':fingerprint,'result':result,'result_hash':result_hash,'plot_data_path':str(file.relative_to(store.root)),'plot_data_sha256':digest(file),'parent_id':request.get('parent_id')}
    if neware_inputs:
        from importlib.metadata import version
        payload['runtime_dependencies']={name:version(name) for name in ('NewareNDA','pandas','xmltodict','numpy','python-dateutil','six')}
    return store.put('analysis',payload,project,origin='computed',action='recompute' if recompute else 'analyze')
