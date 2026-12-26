"""Local experimental records, append-only revisions and content-addressed originals."""
import base64, csv, hashlib, json, math, os, re, shutil, sqlite3, statistics, tempfile, uuid
from datetime import datetime,timezone
from pathlib import Path
import lab_parsers as parsers
import table_io
import lab_field_links as field_links

SCHEMA=1
KINDS={'project','material','sample','operation','test','asset','dataset','association','analysis','figure','finding','capture','experiment','record_request','record_file','data_folder','extraction','processing','research_resource'}
ORIGINS={'human','ai','import','simulation','computed'}
STATES={'draft','confirmed','rejected'}
def now():return datetime.now(timezone.utc).isoformat()
def uid():return str(uuid.uuid4())
def dumps(x):return json.dumps(x,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)
def sha(x):return hashlib.sha256(dumps(x).encode()).hexdigest()
def text(x,label,limit=300):
    if not isinstance(x,str) or not x.strip() or len(x)>limit:raise ValueError(label+' 无效')
    return x.strip()

def current_capture(payload):
    analysis = payload.get('captureAnalysis')
    if not isinstance(analysis, dict):
        return payload
    text = payload.get('captureText') or ''
    if (isinstance(text, str) and analysis.get('textHash') == hashlib.sha256(text.encode()).hexdigest()
            and analysis.get('imageIds') == (payload.get('captureImageIds') or [])):
        return payload
    # Source edits invalidate the derived view, while immutable revisions retain their own evidence.
    return {key: value for key, value in payload.items() if key != 'captureAnalysis'}

class Store:
    def __init__(self,root):
        self.root=Path(root).resolve();self.root.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.db=sqlite3.connect(self.root/'lab.sqlite',timeout=10)
        self.db.row_factory=sqlite3.Row
        self.db.execute('PRAGMA foreign_keys=ON');self.db.execute('PRAGMA journal_mode=WAL')
        self.db.executescript('''CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,kind TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,origin TEXT NOT NULL,state TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS record_project ON records(project_id,kind);
        CREATE TABLE IF NOT EXISTS revisions(id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(id,revision));
        CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT UNIQUE NOT NULL,record_id TEXT NOT NULL,revision INTEGER NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,time TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS imported_events(id TEXT PRIMARY KEY,hash TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS field_link_inputs(dataset_id TEXT PRIMARY KEY REFERENCES records(id),project_id TEXT NOT NULL,sample_id TEXT NOT NULL,source_field TEXT NOT NULL,enabled INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS field_link_sample ON field_link_inputs(project_id,sample_id,enabled);
        CREATE TABLE IF NOT EXISTS field_image_labels(asset_id TEXT PRIMARY KEY REFERENCES records(id),project_id TEXT NOT NULL,sha256 TEXT NOT NULL,labels TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS field_link_decisions(dataset_id TEXT PRIMARY KEY REFERENCES records(id),status TEXT NOT NULL);''')
        from lab_history import preserve_analysis_inputs
        preserve_analysis_inputs(self.db)
        self.db.execute("DELETE FROM revisions WHERE EXISTS(SELECT 1 FROM records r WHERE r.id=revisions.id AND r.kind IN ('operation','experiment','test') AND revisions.revision<r.revision-2)")
        self.db.execute('CREATE TABLE IF NOT EXISTS trash(record_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,deleted_at TEXT NOT NULL)')
        self.db.commit()
        try:os.chmod(self.root/'lab.sqlite',0o600)
        except OSError:pass
    def close(self):self.db.close()
    def decode(self,row):
        if not row:return None
        r=dict(row);r['payload']=current_capture(json.loads(r['payload']));return r
    def get(self,id,project=None,kind=None):
        r=self.decode(self.db.execute('SELECT * FROM records WHERE id=?',(id,)).fetchone())
        if self.db.execute('SELECT 1 FROM trash WHERE record_id=?',(id,)).fetchone():raise ValueError('记录已移入回收站')
        if not r or (project and r['project_id']!=project) or (kind and r['kind']!=kind):raise ValueError('记录不存在或不属于当前项目')
        return r
    def list(self,project=None,kind=None):
        sql='SELECT * FROM records WHERE id NOT IN (SELECT record_id FROM trash)';params=[]
        if project:sql+=' AND project_id=?';params.append(project)
        if kind:sql+=' AND kind=?';params.append(kind)
        return [self.decode(r) for r in self.db.execute(sql+' ORDER BY created_at,id',params)]
    def validate(self,kind,p,project,origin,state):
        if kind not in KINDS or origin not in ORIGINS or state not in STATES:raise ValueError('记录类型或审核状态无效')
        if not isinstance(p,dict) or len(dumps(p))>500000:raise ValueError('记录内容过大或无效')
        if origin=='ai' and state=='confirmed':raise ValueError('AI 只能提交草稿，确认必须由用户操作')
        if kind!='project':self.get(project,kind='project')
        if kind in ('project','sample','material','operation','test','finding','experiment','record_request'):text(p.get('name'), '名称')
        if kind in ('experiment','test','record_request','operation') or p.get('experiment_id') or p.get('request_id'):
            from lab_workflow import validate
            validate(self,kind,p,project)
        if 'userCard' in p:
            from user_card import validate as validate_card
            validate_card(p['userCard'])
        if 'structuredExperiment' in p:
            from lab_structured import validate as validate_structured
            validate_structured(p['structuredExperiment'])
        if kind=='project':
            from lab_notebook import project_config
            project_config(p)
        if kind=='sample':
            if p.get('replicate_kind','unknown') not in ('unknown','independent','repeated'):raise ValueError('重复类型无效')
            if p.get('replicate_kind','unknown')!='unknown':text(p.get('experimental_unit_id'),'实验单元 ID')
            if p.get('status','active') not in ('active','failed','consumed','archived'):raise ValueError('样品状态无效')
            for parent in p.get('parents',[]):self.get(parent,project,'sample')
            for material in p.get('materials',[]):self.get(material,project,'material')
        if kind=='operation':
            if p.get('schema_snapshot') is not None:
                from lab_notebook import project_config
                snap=p['schema_snapshot']
                if not isinstance(snap,dict):raise ValueError('记录规范无效')
                project_config({'template_id':snap.get('id','general'),'record_fields':snap.get('fields'),'defaults':snap.get('defaults',{})})
            for sample in p.get('inputs',[])+p.get('outputs',[]):self.get(sample,project,'sample')
            if p.get('outcome','recorded') not in ('recorded','failed','aborted','unknown'):raise ValueError('操作结果无效')
        if kind=='test':
            for sample in p.get('samples',[]):self.get(sample,project,'sample')
        if kind=='finding':
            if p.get('claim_type') not in ('observation','hypothesis'):raise ValueError('结论须区分观察与推测')
            for a in p.get('analysis_ids',[]):self.get(a,project,'analysis')
    def put(self,kind,p,project=None,id=None,expected=None,origin='human',state='confirmed',actor='local-user',action='record'):
        if not self.db.in_transaction:self.db.execute('BEGIN IMMEDIATE')
        id=id or uid();project=project or id;self.validate(kind,p,project,origin,state)
        p=current_capture(p)
        if kind=='sample':
            pending=list(p.get('parents',[]));seen=set()
            while pending:
                ancestor=pending.pop()
                if ancestor==id:raise ValueError('样品谱系不能形成循环')
                if ancestor in seen:continue
                seen.add(ancestor);pending.extend(self.get(ancestor,project,'sample')['payload'].get('parents',[]))
        if kind=='association' and state=='confirmed':
            self.get(p['sample_id'],project,'sample')
            if any(a['id']!=id and a['state']=='confirmed' and a['payload']['dataset_id']==p['dataset_id'] and a['payload']['group']==p['group'] for a in self.list(project,'association')):raise ValueError('此数据段已有确认配对，不能重复确认')
        old=self.db.execute('SELECT * FROM records WHERE id=?',(id,)).fetchone()
        if old:
            if expected!=old['revision']:raise ValueError('版本冲突：记录已改变，请重新读取后确认')
            if old['project_id']!=project or old['kind']!=kind:raise ValueError('不能更改记录归属')
            rev=old['revision']+1;created=old['created_at']
        else:
            if expected not in (None,0):raise ValueError('版本冲突：记录尚不存在')
            rev=1;created=now()
        r={'id':id,'project_id':project,'kind':kind,'revision':rev,'payload':p,'origin':origin,'state':state,'created_at':created,'updated_at':now()}
        self.db.execute('INSERT INTO records VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,origin=excluded.origin,state=excluded.state,updated_at=excluded.updated_at',(id,project,kind,rev,dumps(p),origin,state,created,r['updated_at']))
        self.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',(id,rev,dumps(r),sha(r)))
        if rev==1 and kind=='experiment' and origin=='ai' and p.get('draftSource')=='codex' and p.get('draftEvidence'):
            from lab_history import retain_draft_records
            retain_draft_records(self,r)
        if kind=='analysis':
            from lab_history import preserve_analysis_inputs
            preserve_analysis_inputs(self.db)
        if kind in ('operation','experiment','test'):
            self.db.execute('DELETE FROM revisions WHERE id=? AND revision<?',(id,max(1,rev-2)))
        self.db.execute('INSERT INTO audit(event_id,record_id,revision,actor,action,time) VALUES(?,?,?,?,?,?)',(uid(),id,rev,actor,action,now()))
        if kind in field_links.RECORD_KINDS:
            field_links.changed(self,project,self.decode(old),r)
        return r
    def path(self,relative):
        p=(self.root/relative).resolve()
        if self.root not in p.parents:raise ValueError('存储路径超出范围')
        return p
    def archive(self,file):
        file=Path(file)
        if file.is_symlink() or not file.is_file() or file.stat().st_size>parsers.MAX_BYTES:raise ValueError('文件无效、为符号链接或超过 100 MB')
        folder=self.root/'blobs';folder.mkdir(exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=folder,delete=False) as target:
            temporary=Path(target.name)
            try:
                size=0
                with file.open('rb') as source:
                    for chunk in iter(lambda:source.read(1024*1024),b''):
                        size+=len(chunk)
                        if size>parsers.MAX_BYTES:raise ValueError('文件增长超过 100 MB 上限')
                        target.write(chunk)
            except Exception:temporary.unlink(missing_ok=True);raise
        digest=parsers.digest(temporary);name=digest+file.suffix.lower();dest=folder/name
        if dest.exists():
            temporary.unlink()
            if parsers.digest(dest)!=digest:raise ValueError('归档文件校验失败')
        else:os.replace(temporary,dest);os.chmod(dest,0o400)
        return dest,digest
    def import_file(self,project,file,options=None,source=None,match_observation=False):
        # All entry points share one serialized hash/parser/options lookup. This
        # also prevents the legacy notebook importer racing a database batch.
        if not self.db.in_transaction:self.db.execute('BEGIN IMMEDIATE')
        self.get(project,kind='project')
        # Reject unsupported/invalid input before creating an archive, then parse the
        # archived bytes again so the recorded data always matches the stored hash.
        options=dict(options or {})
        review=parsers.table_io.header_review(file)
        expected=options.pop('reviewed_sha256',None)
        if review and not options.get('header_mode'):
            options['header_mode']=review['mode']
        parsers.parse(file,options)
        if review and parsers.digest(file)!=(expected or review['sha256']):
            raise ValueError('文件在预览后发生变化，请重新确认首行')
        dest,digest=self.archive(file)
        if review and digest!=review['sha256']:
            raise ValueError('归档时文件发生变化，请重新确认')
        parsed=parsers.parse(dest,options)
        key=sha({'sha':digest,'parser':parsed['parser'],'options':options or {}})
        existing=next((d for d in self.list(project,'dataset') if d['payload']['import_key']==key),None)
        def result(dataset,reused):
            imported={'dataset':dataset,'reused':reused}
            if match_observation:
                imported['fieldMatch']=field_links.enroll(self,project,dataset,field_links.data_identity(parsed))
            return imported
        if existing:return result(existing,True)
        asset=next((a for a in self.list(project,'asset') if a['payload']['sha256']==digest),None)
        if not asset:asset=self.put('asset',{'filename':Path(file).name,'sha256':digest,'bytes':dest.stat().st_size,'relative_path':str(dest.relative_to(self.root)),'source':source or {},'immutable':True},project,origin='import')
        dataset=self.put('dataset',{'asset_id':asset['id'],'import_key':key,'parser':parsed['parser'],**({'image':parsed['instrument_metadata']} if parsed['parser']==parsers.IMAGE_VERSION else {}),'options':parsed['options'],'rows':len(parsed['rows']),'fields':parsed['fields'],'columns':parsed['columns'],'group_column':parsed['group_column'],'groups':parsed['groups'],'units':parsed['units'],'warnings':parsed['warnings'],'preview':parsed['rows'][:5]},project,origin='import')
        return {'asset':asset,**result(dataset,False)}
    def load(self,dataset,project,revision=None):
        d=self.get(dataset,project,'dataset')
        if revision is not None and d['revision']!=revision:
            from lab_history import historical
            d=historical(self.db,dataset,revision)
            if d['project_id']!=project or d['kind']!='dataset':raise ValueError('数据版本不属于当前项目')
        a=self.get(d['payload']['asset_id'],project,'asset');file=self.path(a['payload']['relative_path'])
        if parsers.digest(file)!=a['payload']['sha256']:raise ValueError('原始数据校验失败，停止分析')
        if d['payload']['parser']!=parsers.current_version(file):raise ValueError('解析器版本不同，请创建新解析版本')
        parsed=parsers.parse(file,d['payload']['options'])
        if len(parsed['rows'])!=d['payload']['rows'] or parsed['fields']!=d['payload']['fields']:
            raise ValueError('解析结果与归档版本不一致，已停止加载')
        return d,a,parsed
    def propose(self,project,dataset):
        d=self.get(dataset,project,'dataset')['payload'];samples=self.list(project,'sample');result=[]
        for group in d['groups']:
            candidates=[s for s in samples if group and group.casefold() in [str(s['payload'].get(k,'')).casefold() for k in ('name','external_id')]]
            result.append({'group':group,'candidates':[{'sample_id':s['id'],'name':s['payload']['name'],'reason':'源文件样品字段与样品编号完全一致；仍需确认'} for s in candidates], 'status':'pending','automatic_confirmation':False})
        return {'dataset_id':dataset,'suggestions':result}
    def associate(self,p,project):
        d=self.get(p.get('dataset_id'),project,'dataset');s=self.get(p.get('sample_id'),project,'sample')
        group=p.get('group','')
        if group not in d['payload']['groups']:raise ValueError('源数据分组不存在')
        if s['state']!='confirmed':raise ValueError('请先确认样品记录')
        if p.get('test_id'):
            task=self.get(p['test_id'],project,'test')
            if task['state']!='confirmed':raise ValueError('请先确认测试任务')
            if task['payload'].get('samples') and s['id'] not in task['payload']['samples']:raise ValueError('样品不属于所选测试任务')
        old=next((a for a in self.list(project,'association') if a['payload']['dataset_id']==d['id'] and a['payload']['group']==group and a['state']=='confirmed'),None)
        if old:
            if old['payload']['sample_id']==s['id'] and old['payload'].get('test_id')==p.get('test_id'):return old
            raise ValueError('此数据段已有确认配对，请先撤销旧配对并保留变更记录')
        return self.put('association',{'dataset_id':d['id'],'sample_id':s['id'],'group':group,'test_id':p.get('test_id'),'evidence':str(p.get('evidence','用户查看后确认'))[:2000]},project,action='confirm_association')
    def analyze(self,project,recipe):
        from lab_analysis import calculate
        return calculate(self,project,recipe)
    def state(self,project=None):
        if project:self.get(project,kind='project')
        return {'schema':SCHEMA,'projects':self.list(kind='project'),'records':self.list(project) if project else [],'capabilities':{'raw_archive':True,'pairing_confirmation':True,'descriptive_analysis':True}}

def run(req):
    store=Store(req['root']);method=req['method'];p=req.get('params',{});project=p.get('project_id')
    try:
        with store.db:
            if method=='state':return store.state(project)
            if method=='codex_draft_lookup':
                row=store.db.execute('''SELECT * FROM records WHERE id=? AND project_id=? AND kind='experiment'
                                      AND id NOT IN (SELECT record_id FROM trash)''',(p['id'],project)).fetchone()
                return {'record':store.decode(row)}
            if method=='draft_record_source':
                from lab_history import draft_record_source
                return draft_record_source(store,project,p)
            if method=='trash':
                if not store.db.in_transaction:store.db.execute('BEGIN IMMEDIATE')
                r=store.get(p['id'],project)
                if r['kind'] not in ('operation','experiment','test','dataset'):raise ValueError('此入口只删除实验记录或实验数据')
                if p.get('expected_revision')!=r['revision']:raise ValueError('记录已改变，请刷新后重试')
                batch=uid();targets=[r['id']]
                for item in store.list(project):
                    if item['kind'] in ('record_file','association') and (item['payload'].get('dataset_id')==r['id'] or item['payload'].get('record_id')==r['id']):targets.append(item['id'])
                for target in targets:store.db.execute('INSERT INTO trash VALUES(?,?,?)',(target,batch,now()))
                if r['kind'] in field_links.RECORD_KINDS:field_links.changed(store,project,old=r)
                return {'deleted':r['id'],'batchId':batch,'recoverable':True}
            if method=='trash_list':
                return {'items':[store.decode(row) for row in store.db.execute('SELECT records.* FROM records JOIN trash ON records.id=trash.record_id WHERE records.project_id=? AND records.kind IN (\'operation\',\'experiment\',\'test\',\'dataset\')',(project,))]}
            if method=='trash_restore':
                if not store.db.in_transaction:store.db.execute('BEGIN IMMEDIATE')
                row=store.db.execute('SELECT trash.batch_id FROM trash JOIN records ON records.id=trash.record_id WHERE record_id=? AND project_id=?',(p['id'],project)).fetchone()
                if not row:raise ValueError('回收站记录不存在')
                store.db.execute('DELETE FROM trash WHERE batch_id=?',(row['batch_id'],))
                restored=store.get(p['id'],project)
                if restored['kind'] in field_links.RECORD_KINDS:field_links.changed(store,project,new=restored)
                elif restored['kind']=='dataset':
                    source=field_links.enrolled(store,project,restored['id'])
                    if source:field_links.reconcile(store,project,source)
                return {'restored':p['id']}
            if method.startswith('structured_'):
                from lab_structured import run
                return run(store,method,p)
            if method.startswith('battery_'):
                from battery_pack import run
                return run(store,method,p)
            if method.startswith('workspace_'):
                from research_workspace import run
                return run(store,method,p)
            if method.startswith('notebook_'):
                from lab_notebook import run
                return run(store,method,p)
            if method=='request_complete':
                from lab_workflow import complete
                return complete(store,project,p)
            if method=='workflow':
                from lab_workflow import snapshot
                return snapshot(store,project)
            if method=='record':
                kind=p['kind']
                if kind not in ('project','material','sample','operation','test','finding','capture','experiment','record_request'):raise ValueError('此记录类型须通过专用接口创建')
                if kind=='sample' and p.get('id') in p['payload'].get('parents',[]):raise ValueError('样品不能是自身的父样品')
                payload=dict(p['payload'])
                if kind=='operation' and not p.get('id') and not payload.get('schema_snapshot'):
                    from lab_notebook import project_config
                    parent=store.get(project,kind='project');payload['schema_snapshot']=project_config(parent['payload']);payload['project_revision']=parent['revision']
                return store.put(kind,payload,project,p.get('id'),p.get('expected_revision'),p.get('origin','human'),p.get('state','confirmed'))
            if method=='review':
                r=store.get(p['id'],project);state=p['state']
                if r['kind'] in ('analysis','dataset','asset','project','figure','data_folder','research_resource'):raise ValueError('此记录不可通过审核接口修改')
                if r['kind']=='capture' and state=='confirmed':raise ValueError('请通过采集确认接口应用并保留关联')
                if state not in ('confirmed','rejected'):raise ValueError('审核状态无效')
                if r['kind']=='record_file' and r['payload'].get('source')==field_links.SOURCE:
                    field_links.manual(store,project,r['payload']['dataset_id'])
                    if state=='confirmed':
                        return store.put(r['kind'],{**r['payload'],'source':'explicit_database_link'},project,
                                         r['id'],p['expected_revision'],'human',state,action='review_confirmed')
                return store.put(r['kind'],r['payload'],r['project_id'],r['id'],p['expected_revision'],'human',state,action='review_'+state)
            if method=='asset_path':
                asset=store.get(p['id'],project,'asset');file=store.path(asset['payload']['relative_path'])
                if parsers.digest(file)!=asset['payload']['sha256']:raise ValueError('归档文件校验失败')
                return {'path':str(file),'name':asset['payload']['filename']}
            if method=='preview':return parsers.preview(p['path'],p.get('sheet'))
            if method=='import':return store.import_file(project,p['path'],p.get('options'),p.get('source'),match_observation=True)
            if method=='propose':return store.propose(project,p['dataset_id'])
            if method=='associate':
                if p.get('confirmed') is not True:raise ValueError('配对必须由用户明确确认')
                return store.associate(p,project)
            if method=='figure_reference':
                analysis=store.get(p['analysis_id'],project,'analysis')
                if analysis['payload']['fingerprint']!=p['fingerprint']:raise ValueError('图表来源与分析版本不一致')
                payload={k:text(p.get(k),k) for k in ('analysis_id','fingerprint','session_id','figure_id','artifact_id')}
                old=next((r for r in store.list(project,'figure') if r['payload']['figure_id']==p['figure_id'] and r['payload']['session_id']==p['session_id']),None)
                return store.put('figure',payload,project,old['id'] if old else None,old['revision'] if old else None,origin='computed',action='figure_revision')
            if method=='analyze':return store.analyze(project,p['recipe'])
            if method=='history':
                store.get(p['id'],project)
                return {'revisions':[json.loads(r['body']) for r in store.db.execute('SELECT body FROM revisions WHERE id=? ORDER BY revision',(p['id'],))]}
            if method=='analysis_dataset':
                a=store.get(p['id'],project,'analysis')
                if a['payload'].get('analysis_type')=='structured_dataset':raise ValueError('此分析为数据库数值报告，请使用结构化导出；没有曲线图数据')
                file=store.path(a['payload']['plot_data_path'])
                if parsers.digest(file)!=a['payload']['plot_data_sha256']:raise ValueError('分析数据文件校验失败')
                return {'analysis':a,'path':str(file)}
            if method=='recompute':
                if store.get(p['id'],project,'analysis')['payload'].get('analysis_type')=='structured_dataset':raise ValueError('请在数据库中明确选择相同参数重新分析；原计算报告保持不变')
                from lab_analysis import calculate
                old=store.get(p['id'],project,'analysis');new=calculate(store,project,{**old['payload']['recipe'],'parent_id':old['id']},recompute=True);return {'analysis':new,'matches':new['payload']['result_hash']==old['payload']['result_hash'],'code_unchanged':new['payload']['code_sha256']==old['payload'].get('code_sha256')}
            if method=='export_analysis':
                if store.get(p['id'],project,'analysis')['payload'].get('analysis_type')=='structured_dataset':raise ValueError('请使用实验记录结构化导出，包含不可变数据库计算报告')
                from lab_export import export
                return export(store,project,p['id'],p['target'])
            if method in ('exchange_export','exchange_import'):
                import lab_exchange
                return lab_exchange.run(store,method,p)
            if method=='capture_apply':
                from lab_exchange import apply_capture
                return apply_capture(store,p)
            raise ValueError('未知实验工作台操作')
    finally:store.close()
