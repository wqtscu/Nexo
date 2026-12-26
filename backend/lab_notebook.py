"""Record-first notebook: explicit containment, never guessed sample association."""
import csv,json,re,uuid
from pathlib import Path
from lab_store import text,sha,uid

TEMPLATES={
 'general': {'name':'通用实验记录','fields':[('action','本次操作',''),('sample','样品 / 批次',''),('outcome','结果或异常','')]},
 'thermal': {'name':'热处理 / 烧结','fields':[('sample','样品 / 批次',''),('furnace_brand','炉子品牌',''),('furnace_id','炉子编号',''),('temperature','处理温度','°C'),('duration','保温时长',''),('atmosphere','处理气氛',''),('humidity','实验室湿度','%RH'),('outcome','结果或异常','')]},
 'electrode': {'name':'电极制备','fields':[('sample','样品 / 批次',''),('materials','原料与配比',''),('mixing','混合工艺',''),('coating','涂布工艺',''),('drying','干燥工艺',''),('humidity','实验室湿度','%RH'),('outcome','结果或异常','')]},
 'measurement': {'name':'仪器测试','fields':[('sample','样品 / 批次',''),('instrument','仪器品牌 / 型号',''),('instrument_id','仪器编号',''),('method','测试方法与设置',''),('outcome','结果或异常','')]}
}
def template(id):
    if id not in TEMPLATES:raise ValueError('记录模板不存在')
    t=TEMPLATES[id];return {'id':id,'name':t['name'],'fields':[{'key':k,'label':n,'unit':u} for k,n,u in t['fields']]}
def project_config(p):
    base=template(p.get('template_id','general'))
    fields=p.get('record_fields',base['fields'])
    if not isinstance(fields,list) or not 1<=len(fields)<=40:raise ValueError('项目记录字段须为 1–40 项')
    checked=[];keys=set()
    for f in fields:
        key=text(f.get('key'),'字段标识',64)
        if not re.fullmatch('[a-zA-Z][a-zA-Z0-9_]*',key) or key in keys:raise ValueError('字段标识重复或无效')
        keys.add(key);checked.append({'key':key,'label':text(f.get('label'),'字段名称',100),'unit':str(f.get('unit',''))[:40],'required':f.get('required',True) is True})
    defaults=p.get('defaults',{})
    if not isinstance(defaults,dict) or set(defaults)-keys:raise ValueError('默认值必须对应项目字段')
    for value in defaults.values():text(value,'项目默认值',1000)
    return {'id':base['id'],'name':base['name'],'fields':checked,'defaults':defaults}

def record(store,project,id):
    r=store.get(id,project)
    if r['kind'] not in ('operation','experiment','test'):raise ValueError('请在实验记录中导入文件')
    return r

def link_file(store,project,id,dataset,description=''):
    if not store.db.in_transaction:store.db.execute('BEGIN IMMEDIATE')
    r=record(store,project,id);d=store.get(dataset,project,'dataset')
    if not isinstance(description,str) or len(description)>1000:raise ValueError('文件说明最长 1000 字')
    matches=[v for v in store.list(project,'record_file') if v['payload']['record_id']==id and v['payload']['dataset_id']==dataset]
    old=next((v for v in matches if v['state']=='confirmed'),matches[-1] if matches else None)
    p={'record_id':id,'dataset_id':dataset,'description':description.strip(),'source':'import_inside_record'}
    if old and old['state']=='confirmed' and old['payload']==p:return old
    result=store.put('record_file',p,project,old['id'] if old else None,old['revision'] if old else None,action='record_file_link')
    import lab_field_links
    source=lab_field_links.enrolled(store,project,dataset)
    if source:lab_field_links.reconcile(store,project,source)
    return result

def run(store,method,p):
    project=p.get('project_id')
    if method=='notebook_templates':return {'templates':[template(k) for k in TEMPLATES]}
    if method=='notebook_create_evidence_record':
        request = str(uuid.UUID(p['requestID']))
        record_id = str(uuid.uuid5(uuid.NAMESPACE_URL, 'nexo-citation-record:' + request))
        new_project = p.get('newProjectName')
        if new_project is not None:
            project = str(uuid.uuid5(uuid.NAMESPACE_URL, 'nexo-citation-project:' + request))
        payload = p['payload']
        store.db.execute('BEGIN IMMEDIATE')
        if store.db.execute('SELECT 1 FROM records WHERE id=?',(record_id,)).fetchone():
            saved = store.get(record_id,project,'experiment')
            if (saved['payload']['name'] != payload['name'] or
                payload['researchLinks'][0] not in saved['payload'].get('researchLinks',[]) or
                (new_project is not None and store.get(project,kind='project')['payload']['name'] != new_project.strip())):
                raise ValueError('这次引用已写入另一条记录，请重新打开引用。')
            return saved
        if new_project is not None:
            store.put('project',{'name':text(new_project,'数据库名称'),'template_id':'general','status':'running'},project,project,expected=0)
        else:
            store.get(project,kind='project')
        return store.put('experiment',payload,project,record_id,expected=0)
    if method=='notebook_project':
        id=text(p.get('id'),'项目 ID',100)
        if not re.fullmatch(r'[A-Za-z0-9-]{1,100}',id):raise ValueError('项目 ID 无效')
        old=store.db.execute('SELECT id FROM records WHERE id=?',(id,)).fetchone()
        if old:return store.get(id,kind='project')
        return store.put('project',{'name':text(p.get('name'),'项目名称'),'source':'mobile','status':'running',**p.get('config',{})},id,id,origin='human',action='mobile_project_created')
    store.get(project,kind='project')
    if method=='notebook_attachment':
        r=record(store,project,p['id'])
        if r['revision']!=p.get('expected_revision'):raise ValueError('版本冲突：请保存当前记录后重试')
        file=Path(p['path'])
        if p.get('captureImage') and (file.suffix.lower() not in {'.png','.jpg','.jpeg'} or file.stat().st_size>12*1024*1024):
            raise ValueError('请选择 12 MB 以内的 PNG 或 JPEG 图片')
        capture_text=None
        if p.get('captureTextFile'):
            if file.suffix.lower() not in {'.txt','.md','.markdown'} or file.stat().st_size>160000:
                raise ValueError('请选择 40000 字以内的 UTF-8 或 UTF-16 文本')
            raw=file.read_bytes()
            capture_text=raw.decode('utf-16' if raw.startswith((b'\xff\xfe',b'\xfe\xff')) else 'utf-8-sig')
            if not capture_text.strip() or '\x00' in capture_text:raise ValueError('文本为空或编码不受支持')
        dest,digest=store.archive(file)
        asset=next((a for a in store.list(project,'asset') if a['payload']['sha256']==digest),None)
        if not asset:asset=store.put('asset',{'filename':file.name,'sha256':digest,'bytes':dest.stat().st_size,'relative_path':str(dest.relative_to(store.root)),'immutable':True},project,origin='import')
        payload=dict(r['payload']);payload['attachment_ids']=list(dict.fromkeys(payload.get('attachment_ids',[])+[asset['id']]))
        if capture_text is not None:
            previous=payload.get('captureText','')
            if capture_text not in previous:
                combined=previous+'\n\n'+capture_text if previous else capture_text
                if len(combined.encode('utf-16-le'))//2>40000:raise ValueError('实验记录文字最多 40000 字')
                payload['captureText']=combined
        if p.get('captureImage'):
            ids=list(dict.fromkeys([*payload.get('captureImageIds',[]),asset['id']]))
            if len(ids)>6:raise ValueError('每次整理最多使用 6 张图片')
            payload['captureImageIds']=ids
        return store.put(r['kind'],payload,project,r['id'],r['revision'],origin='human',state=r['state'],action='notebook_attach')
    if method=='notebook_capture_result':
        r=record(store,project,p['id'])
        return store.put(r['kind'],{**r['payload'],'captureAnalysis':p['analysis']},project,r['id'],p['expected_revision'],
                         origin='computed',state=r['state'],action='capture_summary')
    if method=='notebook_status':
        record(store,project,p['id'])
        old=next((r for r in store.list(project,'processing') if r['payload']['record_id']==p['id']),None)
        status=p.get('status')
        if status not in ('queued','transcribing','extracting','complete','failed','offline'):raise ValueError('处理状态无效')
        payload={'record_id':p['id'],'status':status,'message':str(p.get('message',''))[:500]}
        return store.put('processing',payload,project,old['id'] if old else None,old['revision'] if old else None,origin='computed')
    if method=='notebook_import':
        record(store,project,p['record_id'])
        result=store.import_file(project,p['path'],p.get('options'),p.get('source'))
        result['link']=link_file(store,project,p['record_id'],result['dataset']['id'],p.get('description',''))
        return result
    if method=='notebook_link':return link_file(store,project,p['record_id'],p['dataset_id'],p.get('description',''))
    if method=='notebook_canvas_files':
        ids=p.get('dataset_ids',[])
        if not isinstance(ids,list) or len(ids)>100 or len(set(ids))!=len(ids):raise ValueError('请选择最多 100 个不同数据文件')
        result=[]
        for id in ids:
            d,a,parsed=store.load(id,project)
            import io,os
            folder=store.root/'derived'/'canvas-inputs';folder.mkdir(parents=True,exist_ok=True)
            file=folder/(d['id']+'.csv');buf=io.StringIO(newline='');w=csv.DictWriter(buf,fieldnames=parsed['fields']);w.writeheader();w.writerows(parsed['rows'])
            raw=buf.getvalue().encode('utf-8')
            if not file.exists() or file.read_bytes()!=raw:
                temp=file.with_suffix('.pending');temp.write_bytes(raw);os.replace(temp,file)
            links=[r for r in store.list(project,'record_file') if r['payload']['dataset_id']==id and r['state']=='confirmed']
            import lab_field_links
            for link in links:
                if link['payload'].get('source')==lab_field_links.SOURCE:
                    link['payload']['verifiedObservation']=lab_field_links.verify_link(store,link,a['payload']['sha256'])
            if parsed.get('instrument_metadata'):
                meta={**parsed['instrument_metadata'],'title':a['payload']['filename'],'original_filename':a['payload']['filename']}
                file.with_suffix('.metadata.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2))
            mapping={}
            if str(a['payload']['filename']).lower().endswith(('.csv','.tsv')):
                from table_io import read
                lines=[]
                read(store.path(a['payload']['relative_path']),headerless=parsed['options'].get('header_mode')=='none',source_lines=lines)
                if len(lines)!=len(parsed['rows']):raise ValueError('归档数据和原始文件的行映射不一致')
                mapping={'firstDataRow':lines[0],'rowBreaks':[[i+1,v] for i,v in enumerate(lines) if i and lines[i-1]+1!=v]}
            result.append({'dataset':d,'asset':a,'path':str(file),'links':links,**mapping})
        return {'files':result}
    if method=='notebook_files':
        ids=p.get('record_ids',[])
        if not isinstance(ids,list) or len(ids)>100 or len(set(ids))!=len(ids):raise ValueError('请选择最多 100 条不同记录')
        for id in ids:record(store,project,id)
        links=[r for r in store.list(project,'record_file') if r['payload']['record_id'] in ids and r['state']=='confirmed']
        result=[]
        for link in links:
            d,a,parsed=store.load(link['payload']['dataset_id'],project)
            # Export parsed values, including workbook selection. The raw asset is immutable.
            folder=store.root/'derived'/'record-inputs';folder.mkdir(parents=True,exist_ok=True)
            file=folder/(d['id']+'.csv')
            if not file.exists():
                import io,os
                buf=io.StringIO(newline='');w=csv.DictWriter(buf,fieldnames=parsed['fields']);w.writeheader();w.writerows(parsed['rows'])
                raw=buf.getvalue().encode('utf-8');temp=file.with_suffix('.pending');temp.write_bytes(raw);os.replace(temp,file)
            if parsed.get('instrument_metadata'):
                meta={**parsed['instrument_metadata'],'title':a['payload']['filename'],'original_filename':a['payload']['filename']}
                file.with_suffix('.metadata.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2))
            result.append({'link':link,'dataset':d,'asset':a,'path':str(file),'record':record(store,project,link['payload']['record_id'])})
        return {'files':result}
    if method=='notebook_context':
        r=record(store,project,p['id']);payload=r['payload'];t=payload.get('schema_snapshot') or template(payload.get('template_id','general'))
        transcripts=payload.get('transcripts',[])
        if not isinstance(transcripts,list):transcripts=[]
        source='\n'.join([payload.get('notes','')]+[v.get('text','') for v in transcripts if isinstance(v,dict)])[:20000]
        return {'record':r,'template':t,'source':source,'assets':[store.get(a,project,'asset') for a in payload.get('attachment_ids',[])], 'fingerprint':sha({'revision':r['revision'],'source':source,'template':t})}
    if method=='notebook_extract':
        context=run(store,'notebook_context',p)
        if p.get('fingerprint')!=context['fingerprint']:raise ValueError('记录已修改，请重新整理')
        proposed=p.get('fields',[]);source=context['source'];definitions={f['key']:f for f in context['template']['fields']}
        if not isinstance(proposed,list) or len(proposed)>40:raise ValueError('提取结果无效')
        fields={}
        for f in proposed:
            if not isinstance(f,dict) or f.get('key') not in definitions:raise ValueError('提取字段不在当前模板内')
            k=f['key']
            if k in fields:raise ValueError('重复提取字段')
            quote=f.get('quote','');value=f.get('value');unit=f.get('unit','')
            if value in (None,''):continue
            if not isinstance(value,str) or not isinstance(quote,str) or not quote.strip() or quote not in source or value not in quote:raise ValueError('提取值须直接引用记录原话，不允许猜测或换算')
            if not isinstance(unit,str) or len(unit)>40 or (unit and unit not in quote):raise ValueError('单位须来自原话；未提供单位应留空')
            if re.search(r'未测|没有.{0,4}测|未知|不清楚|not measured|unknown',value,re.I):continue
            status='ai_draft'
            if k=='atmosphere' and not re.search(r'氩|氬|氮|空气|空氣|真空|氧|氢|氫|氦|惰性|還原|还原|argon|nitrogen|vacuum|air|\b(?:Ar|N2|O2|H2|He)\b',value,re.I):status='needs_review'
            fields[k]={**definitions[k],'value':value,'unit':unit,'quote':quote,'status':status}
        inherited=[{**definitions[k],'value':v,'status':'project_default','source_revision':context['record']['payload'].get('project_revision')} for k,v in context['template'].get('defaults',{}).items() if k in definitions and k not in fields]
        default_keys={f['key'] for f in inherited}
        missing=[f for k,f in definitions.items() if k not in fields and k not in default_keys and f.get('required',True)]
        missing += [{**definitions[k],'label':definitions[k]['label']+'（语音识别待核对）','reason':'unrecognized_value'} for k,f in fields.items() if f['status']=='needs_review']
        payload={'name':'记录信息整理','record_id':p['id'],'record_revision':context['record']['revision'],'fingerprint':context['fingerprint'],'template':context['template']['id'],'fields':list(fields.values()),'inherited':inherited,'missing':missing,'message':'缺少的内容可补充，未测量的历史条件请注明未记录。','source':'transcript_or_notes','transcription_status':p.get('transcription_status','text')}
        old=next((e for e in store.list(project,'extraction') if e['payload'].get('fingerprint')==context['fingerprint']),None)
        return old or store.put('extraction',payload,project,origin='ai',state='draft',action='template_extract')
    if method=='notebook_transcript':
        r=record(store,project,p['id']);asset=store.get(p['asset_id'],project,'asset')
        if 'expected_revision' in p and r['revision']!=p['expected_revision']:raise ValueError('版本冲突：转写期间记录已改变')
        if asset['id'] not in r['payload'].get('attachment_ids',[]):raise ValueError('音频不属于当前记录')
        value=text(p.get('text'),'转写文本',20000);transcripts=r['payload'].get('transcripts',[])
        if any(t.get('asset_id')==asset['id'] for t in transcripts):return r
        payload={**r['payload'],'transcripts':transcripts+[{'asset_id':asset['id'],'text':value,'engine':text(p.get('engine'),'转写引擎',100),'status':'machine_transcript'}]}
        return store.put(r['kind'],payload,project,r['id'],r['revision'],r['origin'],r['state'],action='attach_transcript')
    raise ValueError('未知记录操作')
