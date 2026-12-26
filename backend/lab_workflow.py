"""Project work, evidence requests and human completion; no model calculations."""
def validate(store,kind,p,project):
    from lab_store import text
    if p.get('experiment_id'):store.get(p['experiment_id'],project,'experiment')
    if p.get('test_id'):store.get(p['test_id'],project,'test')
    if kind in ('experiment','test') and p.get('status','planned') not in ('planned','running','complete','failed','archived'):
        raise ValueError('实验或任务状态无效')
    if kind=='record_request':
        for key in ('field','reason'):text(p.get(key),key,2000)
        if p.get('status','open') not in ('open','answered','not_recorded','deferred'):raise ValueError('补充记录状态无效')
        if p.get('timing','next_run') not in ('existing_record','next_run'):raise ValueError('请区分查找已有记录与下次记录')
        ids=p.get('evidence_ids',[])
        if not isinstance(ids,list) or len(ids)>20:raise ValueError('依据记录列表无效')
        for id in ids:store.get(id,project)
        if not ids:raise ValueError('补充建议必须指向当前项目的依据记录')
    if p.get('request_id'):
        request=store.get(p['request_id'],project,'record_request')
        if request['state']!='confirmed':raise ValueError('补充建议须先确认')

def complete(store,project,p):
    from lab_store import text,now
    request=store.get(p['id'],project,'record_request')
    if p.get('confirmed') is not True or request['state']!='confirmed':raise ValueError('请先确认建议和补充内容')
    if request['revision']!=p.get('expected_revision'):raise ValueError('补充任务版本已改变，请重新读取')
    if request['payload'].get('status','open')!='open':raise ValueError('补充任务已经处理；原回答保留')
    source=p.get('source','')
    if source not in ('measured','instrument_record','recollection','not_recorded'):raise ValueError('请注明现场测量、已有记录、回忆或未测量')
    value='' if source=='not_recorded' else text(p.get('value'),'补充值',2000)
    body={'name':'补充 · '+request['payload']['field'],'notes':p.get('notes',''),'inputs':[],'outputs':[],
          'request_id':request['id'],'record_source':source,'occurred_at':p.get('occurred_at') or now(),
          'parameters':[] if source=='not_recorded' else [{'name':request['payload']['field'],'value':value,'unit':request['payload'].get('unit',''),'source':source}],
          'outcome':'unknown' if source=='not_recorded' else 'recorded'}
    for key in ('recorded_at','capture_source','attachment_ids'):
        if key in p:body[key]=p[key]
    for key in ('experiment_id','test_id'):
        if request['payload'].get(key):body[key]=request['payload'][key]
    r=store.put('operation',body,project,origin='human',action='answer_record_request')
    q=store.put('record_request',{**request['payload'],'status':'not_recorded' if source=='not_recorded' else 'answered','response_id':r['id']},project,request['id'],request['revision'],'human','confirmed',action='request_completed')
    return {'record':r,'request':q}

def snapshot(store,project):
    records=store.list(project);tests=[r for r in records if r['kind']=='test'];associations=[r for r in records if r['kind']=='association' and r['state']=='confirmed']
    return {'experiments':sum(r['kind']=='experiment' for r in records),'tasks':len(tests),
            'tasks_with_data':sum(any(a['payload'].get('test_id')==t['id'] for a in associations) for t in tests),
            'open_requests':sum(r['kind']=='record_request' and r['state']=='confirmed' and r['payload'].get('status','open')=='open' for r in records),
            'drafts':sum(r['state']=='draft' for r in records),
            'interpretation':'Counts describe recorded links only; they do not prove an experiment or measurement is complete.'}
