"""Explicit offline capture exchange, not a network synchronization service."""
import base64,hashlib,json,tempfile
from datetime import datetime
from pathlib import Path
from lab_store import SCHEMA,sha,text

def run(store,method,p):
    project=p['project_id'];store.get(project,kind='project')
    if method=='exchange_export':
        from lab_notebook import project_config
        parent=store.get(project,kind='project')
        return {'format':'voltfigure.capture','schema':1,'device':'desktop','project_id':project,'project_name':parent['payload']['name'],'project_revision':parent['revision'],'project_config':project_config(parent['payload']),
                'samples':[{'id':s['id'],'revision':s['revision'],'payload':s['payload'],'state':s['state']} for s in store.list(project,'sample')],
                'experiments':[{'id':r['id'],'revision':r['revision'],'payload':r['payload'],'state':r['state']} for r in store.list(project,'experiment') if r['state']=='confirmed'],
                'tests':[{'id':r['id'],'revision':r['revision'],'payload':r['payload'],'state':r['state']} for r in store.list(project,'test') if r['state']=='confirmed'],
                'requests':[{'id':r['id'],'revision':r['revision'],'payload':r['payload'],'state':r['state']} for r in store.list(project,'record_request') if r['state']=='confirmed' and r['payload'].get('status','open')=='open'],
                'records':[r for r in store.list(project,'operation') if r['state']=='confirmed'][-500:],
                'extractions':[r for r in store.list(project,'extraction')][-500:],'processing':store.list(project,'processing'),
                'events':[],'attachments':[],'note':'Human records sync directly. Machine extraction remains labelled as a draft.'}
    file=Path(p['path'])
    if file.is_symlink() or file.stat().st_size>30*1024*1024:raise ValueError('采集包无效或超过 30 MB')
    try:bundle=json.loads(file.read_text('utf-8'))
    except Exception:raise ValueError('采集包不是有效 JSON')
    if bundle.get('format')!='voltfigure.capture' or bundle.get('schema')!=1 or bundle.get('project_id')!=project:raise ValueError('采集包版本或项目不匹配；请先从当前项目导出手机采集卡')
    events=bundle.get('events',[]);attachments=bundle.get('attachments',[])
    if not isinstance(events,list) or len(events)>500 or not isinstance(attachments,list) or len(attachments)>30:raise ValueError('采集包内容超过上限')
    checked=[];event_ids=set()
    for e in events:
        if not isinstance(e,dict) or e.get('kind') not in ('sample','operation','note','response'):raise ValueError('不支持的移动记录类型')
        text(e.get('id'),'采集事件 ID',100);text(e.get('record_id'),'采集记录 ID',100)
        if e['id'] in event_ids:raise ValueError('同一采集包包含重复事件 ID')
        event_ids.add(e['id'])
        if not isinstance(e.get('payload'),dict) or len(json.dumps(e))>100000:raise ValueError('采集记录内容无效')
        if type(e.get('base_revision',0)) is not int or e.get('base_revision',0)<0:raise ValueError('采集基线版本无效')
        if e.get('recorded_at') is not None:
            try:
                stamp=datetime.fromisoformat(e['recorded_at'].replace('Z','+00:00'))
                if stamp.tzinfo is None:raise ValueError()
            except (ValueError,TypeError,AttributeError):raise ValueError('手机记录时间须为带时区的有效时间')
        if not isinstance(e.get('attachments',[]),list) or len(e.get('attachments',[]))>20 or any(not isinstance(a,str) for a in e.get('attachments',[])):raise ValueError('单条附件列表无效或过多')
        previous=store.db.execute('SELECT hash FROM imported_events WHERE id=?',(e['id'],)).fetchone()
        if previous and previous['hash']!=sha(e):raise ValueError('同一事件 ID 内容冲突，未覆盖历史记录')
        checked.append((e,previous is not None))
    saved={}
    for a in attachments:
        if not isinstance(a,dict):raise ValueError('附件无效')
        id=text(a.get('id'),'附件 ID',100);suffix=Path(a.get('filename','')).suffix.lower()
        if id in saved:raise ValueError('同一采集包包含重复附件 ID')
        if suffix not in ('.jpg','.jpeg','.png','.heic','.m4a','.wav','.caf','.csv','.tsv','.xlsx','.txt','.xy','.xye','.dm4','.tiff','.tif','.nda','.ndax'):raise ValueError('只接受照片、音频或受支持的仪器数据文件')
        try:raw=base64.b64decode(a['base64'],validate=True)
        except Exception:raise ValueError('附件编码无效')
        if len(raw)>12*1024*1024 or hashlib.sha256(raw).hexdigest()!=a.get('sha256'):raise ValueError('附件大小或校验摘要不符')
        staging=store.root/'incoming';staging.mkdir(exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=staging,suffix=suffix,delete=False) as f:f.write(raw);temp=Path(f.name)
        try:dest,digest=store.archive(temp)
        finally:temp.unlink(missing_ok=True)
        existing=next((r for r in store.list(project,'asset') if r['payload']['sha256']==digest),None)
        asset=existing or store.put('asset',{'filename':Path(a['filename']).name,'sha256':digest,'bytes':len(raw),'relative_path':str(dest.relative_to(store.root)),'source':{'type':'mobile_capture'},'immutable':True},project,origin='import')
        saved[id]=asset['id']
    imported=[];applied=[];duplicates=0;conflicts=0
    for e,seen in checked:
        if seen:duplicates+=1;continue
        if any(a not in saved for a in e.get('attachments',[])):raise ValueError('采集记录引用的附件缺失')
        payload={'name':e['payload'].get('name','移动采集'),'event':e,'attachment_ids':[saved[a] for a in e.get('attachments',[])],'device':str(bundle.get('device','iPhone'))[:100], 'recorded_at':e.get('recorded_at'), 'conflict':False}
        old=store.db.execute('SELECT revision FROM records WHERE id=?',(e['record_id'],)).fetchone()
        payload['conflict']=bool(old and old['revision']!=e.get('base_revision',0))
        r=store.put('capture',payload,project,origin='import',state='draft',action='import_capture');imported.append(r)
        # A saved phone record is already the user's entry. Transport must not
        # add another approval. Conflicting revisions retain both originals.
        if payload['conflict']:conflicts+=1
        else:
            store.db.execute('SAVEPOINT capture_apply')
            try:
                result=apply_capture(store,{'project_id':project,'id':r['id'],'confirmed':True})
                applied.append(result)
                store.db.execute('RELEASE capture_apply')
            except ValueError as error:
                store.db.execute('ROLLBACK TO capture_apply');store.db.execute('RELEASE capture_apply')
                store.put('capture',{**payload,'conflict':True,'sync_issue':str(error)},project,r['id'],r['revision'],origin='import',state='draft',action='capture_conflict')
                conflicts+=1
        store.db.execute('INSERT INTO imported_events VALUES(?,?)',(e['id'],sha(e)))
    return {'imported':imported,'applied':applied,'duplicates':duplicates,'requires_review':conflicts,'synced':len(applied),'network_used':False}

def apply_capture(store,p):
    project=p['project_id'];capture=store.get(p['id'],project,'capture')
    if capture['state']!='draft':raise ValueError('此采集记录已审核')
    if p.get('confirmed') is not True:raise ValueError('请确认采集记录后再写入实验数据库')
    e=capture['payload']['event'];kind=e['kind'];payload=dict(e['payload']);payload['attachment_ids']=capture['payload'].get('attachment_ids',[])
    payload['capture_source']=capture['id']
    if e.get('recorded_at'):payload['recorded_at']=e['recorded_at']
    if payload.get('supplement_to'):
        original=store.get(payload['supplement_to'],project,'operation');old=original['payload'];payload={**old,'notes':old.get('notes','')+'\n'+payload.get('notes',''),'attachment_ids':list(dict.fromkeys(old.get('attachment_ids',[])+payload.get('attachment_ids',[]))),'supplements':old.get('supplements',[])+[{'capture_id':capture['id'],'recorded_at':payload.get('recorded_at')}]}
        e={**e,'record_id':original['id'],'base_revision':original['revision']}
    if kind=='note':kind='operation';payload.setdefault('name','实验记录');payload.setdefault('inputs',[]);payload.setdefault('outputs',[])
    if kind=='response':
        from lab_workflow import complete
        r=complete(store,project,{**payload,'id':payload.get('request_id'),'expected_revision':payload.get('request_revision'),'confirmed':True})['record']
    else:r=store.put(kind,payload,project,e['record_id'],e.get('base_revision',0),'human','confirmed',action='sync_record')
    if kind=='operation':
        from lab_notebook import link_file
        for asset_id in payload.get('attachment_ids',[]):
            asset=store.get(asset_id,project,'asset')
            if Path(asset['payload']['filename']).suffix.lower() not in ('.csv','.tsv','.xlsx','.txt','.xy','.xye','.dm4','.tiff','.tif','.nda','.ndax'):continue
            try:
                result=store.import_file(project,store.path(asset['payload']['relative_path']))
                link_file(store,project,r['id'],result['dataset']['id'],asset['payload']['filename'])
            except ValueError:pass # Preserve unparseable originals; select parser on desktop.
    store.put('capture',capture['payload'],project,capture['id'],capture['revision'],'human','confirmed',action='capture_applied')
    return r
