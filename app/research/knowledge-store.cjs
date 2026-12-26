'use strict';
// One trusted identity per request. Never take the caller's identity from UI parameters.
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const types=['question','sample','hypothesis','evidence','decision','experience','failure','idea','memory','verification'];
const scopeKinds=['personal','group','institution'];
const roles=['reader','editor','owner'];
const statuses=['open','reviewed','disputed','retired'];
const clean=(v,max=180,required=true)=>{
 if(typeof v!=='string'||v.trim().length>max||v.includes('\0')||(required&&!v.trim()))throw Error('请填写有效内容，最多 '+max+' 个字符');
 return v.trim();
};
function one(v,list){if(!list.includes(v))throw Error('请选择有效的类型');return v;}
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const terms=q=>q.normalize('NFKC').toLowerCase().split(/[\s，。、；,;!！?？]+/u).filter(Boolean);
function rank(q,text){
 const t=text.normalize('NFKC').toLowerCase();
 return terms(q).reduce((sum,w)=>{
  if(t.includes(w))return sum+10+w.length;
  if(!/[\u3400-\u9fff]/.test(w)||w.length<3)return sum;
  const grams=Array.from({length:w.length-1},(_,i)=>w.slice(i,i+2));
  const coverage=grams.filter(s=>t.includes(s)).length/grams.length;
  return sum+(coverage>=0.45?coverage:0);
 },0);
}
const decode=row=>JSON.parse(row.doc);
function openKnowledge(directory,{clock=Date.now}={}){
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const {DatabaseSync}=require('node:sqlite');
 const db=new DatabaseSync(path.join(directory,'knowledge.sqlite'));
 db.exec('PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
 db.exec([
  'CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,kind TEXT,name TEXT,parent TEXT REFERENCES spaces(id),created INTEGER)',
  'CREATE TABLE IF NOT EXISTS members(space TEXT REFERENCES spaces(id),actor TEXT,role TEXT,PRIMARY KEY(space,actor))',
  'CREATE TABLE IF NOT EXISTS objects(id TEXT PRIMARY KEY,space TEXT REFERENCES spaces(id),doc TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS history(space TEXT,id TEXT,version INTEGER,doc TEXT NOT NULL,PRIMARY KEY(space,id,version))',
  'CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,space TEXT REFERENCES spaces(id),actor TEXT,doc TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY,space TEXT,actor TEXT,time INTEGER,doc TEXT NOT NULL,seen INTEGER DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,space TEXT,actor TEXT,time INTEGER,action TEXT,detail TEXT)',
  'CREATE INDEX IF NOT EXISTS objects_space ON objects(space)',
  'CREATE INDEX IF NOT EXISTS tasks_space ON tasks(space,actor)',
  'CREATE INDEX IF NOT EXISTS inbox_space ON inbox(space,actor,time)',
 ].join(';'));
 const run=(s,...a)=>db.prepare(s).run(...a),all=(s,...a)=>db.prepare(s).all(...a),get=(s,...a)=>db.prepare(s).get(...a);
 function write(fn){
  db.exec('BEGIN IMMEDIATE');
  try{const result=fn();db.exec('COMMIT');return result;}
  catch(e){db.exec('ROLLBACK');throw e;}
 }
 function spaces(actor){
  return all('SELECT s.*,m.role FROM spaces s JOIN members m ON s.id=m.space WHERE m.actor=? ORDER BY created,s.id',actor);
 }
 function ensure(actor){
  const id='private-'+hash(actor).slice(0,32);
  if(!get('SELECT id FROM spaces WHERE id=?',id))write(()=>{
   run('INSERT OR IGNORE INTO spaces VALUES(?,?,?,?,?)',id,'personal','个人',null,0);
   run('INSERT OR IGNORE INTO members VALUES(?,?,?)',id,actor,'owner');
  });
  return id;
 }
 function access(actor,id,min='reader'){
  const space=get('SELECT s.*,m.role FROM spaces s JOIN members m ON s.id=m.space WHERE s.id=? AND m.actor=?',id,actor);
  if(!space||roles.indexOf(space.role)<roles.indexOf(min))throw Error('没有该空间的操作权限，或成员授权已被撤销');
  return space;
 }
 const log=(space,actor,action,detail)=>run('INSERT INTO changes(space,actor,time,action,detail) VALUES(?,?,?,?,?)',space,actor,clock(),action,detail);
 function object(space,id){
  const x=get('SELECT doc FROM objects WHERE space=? AND id=?',space,clean(id));
  if(!x)throw Error('该条目不在当前空间');
  return decode(x);
 }
 const list=space=>all('SELECT doc FROM objects WHERE space=?',space).map(decode).sort((a,b)=>b.updated-a.updated);
 function save(actor,space,p){
  const before=p.id?object(space,p.id):null;
  if(before&&before.version!==p.version)throw Error('条目已更新，请刷新后再编辑');
  const x={id:before?.id||randomUUID(),space,kind:before?.kind||one(p.kind,types),title:clean(p.title),
   body:clean(p.body??'',6000,false),source:clean(p.source??'',1200,false),status:one(p.status??'open',statuses),
   created:before?.created??clock(),author:before?.author||actor,updated:clock(),editor:actor,version:(before?.version||0)+1};
  if(before?.origin)x.origin=before.origin;
  if(!before&&p.origin)x.origin=p.origin;
  if(before?.publishedFrom)x.publishedFrom=before.publishedFrom;
  if(!before&&p.publishedFrom)x.publishedFrom=p.publishedFrom;
  if(['decision','failure'].includes(x.kind)&&!x.body)throw Error('请说明决定或失败的原因，也可以注明原因未知');
  if(x.kind==='evidence'&&!x.source&&!x.origin)throw Error('证据需要注明来源');
  if(x.kind==='verification'){
   x.assignee=clean(p.assignee??'',80,false);
   x.due=clean(p.due??'',10,false);
   if(x.due&&(!/^\d{4}-\d{2}-\d{2}$/.test(x.due)||!Number.isFinite(Date.parse(x.due))||new Date(x.due).toISOString().slice(0,10)!==x.due))throw Error('请填写有效的计划日期');
   x.outcome=clean(p.outcome??'',1500,false);
   if(x.status==='reviewed'&&!x.outcome)throw Error('请记录核查结果或未能验证的原因');
  }
  if(x.kind==='sample'){
   x.code=clean(p.code,100);
   if(list(space).some(y=>y.id!==x.id&&y.code?.normalize('NFKC').toLowerCase()===x.code.normalize('NFKC').toLowerCase()))throw Error('该空间已有相同的样品编号');
  }
  if(!Array.isArray(p.links??[])||(p.links||[]).length>80)throw Error('关联数无效');
  const used=new Set();
  x.links=(p.links||[]).map(({relation,target,recheckVersion})=>{
   const other=object(space,target);
   if(target===x.id||used.has(target))throw Error('不能重复关联或关联自身');
   used.add(target);
   one(relation,['about','derived','supports','opposes','uses','related','supersedes']);
   if(relation==='derived'){
    if(other.kind!=='sample'||x.kind!=='sample')throw Error('只有样品才能建立来源谱系');
    const stack=[other],seen=new Set();
    while(stack.length){
     const n=stack.pop();
     if(n.id===x.id)throw Error('样品谱系不能循环');
     if(seen.has(n.id))continue;
     seen.add(n.id);
     for(const l of n.links)if(l.relation==='derived')stack.push(object(space,l.target));
    }
   }
   if(relation==='about'&&other.kind!=='question')throw Error('请选择科学问题');
   if(relation==='uses'&&other.kind!=='sample')throw Error('请选择样品');
   if(['supports','opposes'].includes(relation)&&(x.kind!=='evidence'||!['hypothesis','question'].includes(other.kind)))throw Error('支持或反驳需要从证据指向假设或问题');
   if(relation==='supersedes'&&other.kind!==x.kind)throw Error('只能修订同类型条目');
   const previous=before?.links.find(l=>l.target===target&&l.relation===relation);
   if(recheckVersion!=null&&recheckVersion!==other.version)throw Error('被关联的记录已有新版，请刷新并重新复核');
   return {relation,target,version:recheckVersion??previous?.version??other.version};
  });
  if(x.kind==='verification'&&!x.links.some(l=>l.relation==='about'))throw Error('请把待验证事项关联到研究问题');
  const doc=JSON.stringify(x);
  run('INSERT INTO objects VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc',x.id,space,doc);
  run('INSERT INTO history VALUES(?,?,?,?)',space,x.id,x.version,doc);
  log(space,actor,before?'修订':'新建',x.kind+' · '+(x.kind==='memory'?x.id:x.title)+' v'+x.version);
  return x;
 }
 function search(space,q,includeRetired=false){
  const rows=list(space).filter(x=>includeRetired||x.status!=='retired');
  if(!q)return rows;
  return rows.map(x=>[x,rank(q,[x.title,x.code].join(' '))*2+rank(q,[x.body,x.source,x.assignee,x.outcome,x.due].filter(Boolean).join(' '))]).filter(r=>r[1]>0)
   .sort((a,b)=>b[1]-a[1]).map(r=>r[0]);
 }
 function relevant(space,q,focus){
  const hits=focus?[object(space,focus)]:search(space,q);
  return require('./research-progress.cjs').linkedRows(list(space),hits);
 }
 function brief(rows){
  return require('./research-progress.cjs').assess(rows).slice(0,12);
 }
 function task(space,actor,id){
  const r=get('SELECT doc FROM tasks WHERE id=? AND space=? AND actor=?',clean(id),space,actor);
  if(!r)throw Error('长期任务不可用');
  return decode(r);
 }
 const storeTask=t=>run('INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc',t.id,t.space,t.actor,JSON.stringify(t));
 function updateTask(t,extra=[],reason='',force=false){
  if(!t.enabled||(!force&&clock()<t.next))return;
  const progress=t.progress&&!reason?extra:null;
  const rows=!t.progress&&['watch','review'].includes(t.mode)?relevant(t.space,t.query,t.focus):[];
  const found=progress?progress.items:rows.map(x=>({id:x.id,title:x.title,version:x.version,kind:x.kind,status:x.status,
   relation:x.links.map(l=>l.relation)})).concat(extra);
  const previous=new Map(t.snapshot||[]);
  const current=new Set(found.map(x=>x.id));
  const changed=found.filter(x=>previous.get(x.id)!==String(x.version));
  const added=changed.filter(x=>!previous.has(x.id)).length;
  const removed=[...previous.keys()].filter(id=>!current.has(id)).length;
  const baseline=t.progress&&!t.snapshot;
  const notify=reason?reason!==t.error:t.mode==='remind'||t.error||(!baseline&&(changed.length||removed));
  if(progress){
   t.query=progress.title;
   t.lastSummary=progress.summary;
  }
  if(notify){
   const oppositions=changed.filter(x=>x.relation?.includes('opposes')).length;
   const message=reason?'检查未完成 · '+reason:t.mode==='remind'?t.query:[
    t.error?'已恢复检查':'',baseline?'已建立跟进起点':'',!baseline&&added?'新增 '+added+' 项':'',
    !baseline&&changed.length>added?'更新 '+(changed.length-added)+' 项':'',
    removed?'有 '+removed+' 项不再匹配或不可用':'',oppositions?'其中 '+oppositions+' 项有反对证据，请复核':''
   ].filter(Boolean).join('，');
   // The inbox stores pointers and short labels, never full transcripts, notes or file contents.
   const items=reason||baseline?[]:changed.slice(0,40).map(({id,title,kind,status,version})=>({
    id,title,kind,status,version,change:previous.has(id)?'更新':'新增'
   }));
   const event={taskId:t.id,query:t.query,message,brief:reason?[]:(progress?.brief||brief(rows)).slice(0,12),items};
   if(t.progress){
    event.scope={mode:t.mode,id:t.focus||t.sourceId};
    if(progress)event.next=progress.next.slice(0,3);
   }
   run('INSERT INTO inbox(id,space,actor,time,doc) VALUES(?,?,?,?,?)',randomUUID(),t.space,t.actor,clock(),JSON.stringify(event));
  }
  if(!reason)t.snapshot=found.map(x=>[x.id,String(x.version)]);
  t.last=clock();t.next=t.last+t.interval*60000;t.error=reason;
  storeTask(t);
 }
 function execute(actor,p,{trustedOrigin=null,canCreate=true,sharedOnly=false}={}){
  clean(actor,100);
  const home=sharedOnly?null:ensure(actor);
  if(p.action==='spaces')return {actor,spaces:spaces(actor).filter(x=>!sharedOnly||x.kind!=='personal'),canCreate};
  const id=p.space||home;
  return write(()=>{
   if(p.action==='createSpace'){
    const kind=one(p.kind,['group','institution']),name=clean(p.name,90);
    const parent=kind==='group'&&p.parent?clean(p.parent):null;
    if(parent&&access(actor,parent,'owner').kind!=='institution')throw Error('上级空间必须是单位');
    if(!parent&&!canCreate)throw Error('请联系单位管理员创建空间');
    const key=randomUUID();
    run('INSERT INTO spaces VALUES(?,?,?,?,?)',key,kind,name,parent,clock());
    run('INSERT INTO members VALUES(?,?,?)',key,actor,'owner');
    log(key,actor,'创建空间',name);return {id:key};
   }
   const space=access(actor,id);
   if(sharedOnly&&space.kind==='personal')throw Error('不能访问其他个人空间');
   if(p.action==='unread')return get('SELECT count(*) AS count,max(time) AS latest FROM (SELECT seen,time FROM inbox WHERE space=? AND actor=? ORDER BY time DESC,rowid DESC LIMIT 100) WHERE seen=0',id,actor);
   if(p.action==='objects')return {objects:search(id,'')};
   if(p.action==='board'){
    return {space,objects:search(id,clean(p.query??'',300,false),true),
     members:space.role==='owner'?all('SELECT actor,role FROM members WHERE space=?',id):[],
     tasks:all('SELECT doc FROM tasks WHERE space=? AND actor=?',id,actor).map(decode).map(({snapshot,...t})=>t),
     inbox:all('SELECT id,time,seen,doc FROM inbox WHERE space=? AND actor=? ORDER BY time DESC,rowid DESC LIMIT 100',id,actor).map(({doc,...r})=>({...r,...JSON.parse(doc)})),
     audit:space.role==='owner'?all('SELECT time,actor,action,detail FROM changes WHERE space=? ORDER BY seq DESC LIMIT 60',id):[]};
   }
   if(p.action==='history')return {versions:all('SELECT doc FROM history WHERE space=? AND id=? ORDER BY version DESC',id,clean(p.id)).map(decode)};
   if(p.action==='review')return {brief:brief(relevant(id,'',clean(p.id)))};
   if(p.action==='forget'){
    if(space.kind!=='personal'||space.role!=='owner'||p.confirm!==true)throw Error('请确认要删除的个人记忆');
    const item=object(id,p.id);
    if(item.kind!=='memory'||p.version!==item.version)throw Error('记忆版本已变化，请刷新后核对');
    if(list(id).some(x=>x.links.some(l=>l.target===item.id)))throw Error('请先解除其他记录对此记忆的关联，或将其标为已停用');
    run('DELETE FROM history WHERE space=? AND id=?',id,item.id);
    run('DELETE FROM objects WHERE space=? AND id=?',id,item.id);
    for(const row of all('SELECT id,doc FROM tasks WHERE space=?',id)){
     const t=decode(row);
     if(t.focus===item.id)run('DELETE FROM tasks WHERE id=?',t.id);
     else if(t.snapshot?.some(([key])=>key===item.id)){t.snapshot=t.snapshot.filter(([key])=>key!==item.id);t.version++;storeTask(t);}
    }
    for(const row of all('SELECT id,doc FROM inbox WHERE space=?',id))if(decode(row).items.some(x=>x.id===item.id))run('DELETE FROM inbox WHERE id=?',row.id);
    log(id,actor,'删除个人记忆',item.id);
    return {ok:true};
   }
   if(p.action==='member'){
    access(actor,id,'owner');
    const who=clean(p.member,100);
    if(space.kind==='personal'||who===actor)throw Error('个人空间及自己的权限不能在此修改');
    const role=one(p.role,[...roles,'remove']);
    if(role==='remove'){
     for(const table of ['members','tasks','inbox'])run('DELETE FROM '+table+' WHERE space=? AND actor=?',id,who);
    }else run('INSERT OR REPLACE INTO members VALUES(?,?,?)',id,who,role);
    log(id,actor,'成员权限',who+' · '+role);return {ok:true};
   }
   if(p.action==='save'){
    access(actor,id,'editor');
    return save(actor,id,{...p,origin:trustedOrigin,publishedFrom:null});
   }
   if(p.action==='publish'){
    const dest=access(actor,clean(p.to),'editor');
    if(dest.id===id||dest.kind==='personal'||p.confirm!==true)throw Error('请确认发布目标与内容');
    const x=object(id,p.id);
    if(x.version!==p.version||space.role==='reader'||(space.kind!=='personal'&&space.role!=='owner'))throw Error('来源已变化或没有发布权限');
    // No automatic traversal of related nodes, project metadata, local IDs or revision history.
    const copy=save(actor,dest.id,{...x,id:null,links:[],origin:null,publishedFrom:{author:x.author,version:x.version,digest:hash(x)}});
    log(id,actor,'发布副本',x.title+' → '+dest.name);
    return copy;
   }
   if(p.action==='follow'){
    const mode=one(p.mode??'watch',['watch','review','remind','project','literature','conversations']);
    if(['project','literature','conversations'].includes(mode)&&space.kind!=='personal')throw Error('本机来源只允许在个人空间跟踪');
    const t={id:randomUUID(),space:id,actor,mode,query:clean(p.query,220),focus:p.focus?object(id,p.focus).id:null,
     interval:one(p.interval??60,[1,15,60,1440,10080]),sourceId:mode==='conversations'?'visible':['project','literature'].includes(mode)?clean(p.sourceId):null,
     enabled:true,created:clock(),last:0,next:clock(),version:1,error:''};
    if(p.progress===true){
     if(space.kind!=='personal'||!(mode==='project'&&!t.focus||mode==='review'&&t.focus&&object(id,t.focus).kind==='question'))throw Error('请选择个人空间中的项目或研究问题');
     if(all('SELECT doc FROM tasks WHERE space=? AND actor=?',id,actor).map(decode).some(x=>x.progress&&x.mode===mode&&x.sourceId===t.sourceId&&x.focus===t.focus))throw Error('已有相同跟进，可在列表中查看或恢复。');
     t.progress=true;
    }
    if(mode==='conversations'&&p.chatId){
     t.chatId=clean(p.chatId,100);
     if(all('SELECT doc FROM tasks WHERE space=? AND actor=?',id,actor).map(decode).some(x=>x.chatId===t.chatId))throw Error('此对话已有跟进任务，可在列表中恢复。');
    }
    if(mode==='remind')t.next+=t.interval*60000;
    storeTask(t);return {id:t.id};
   }
   if(p.action==='unfollow'){
    const t=task(id,actor,p.id);
    if(space.kind!=='personal'||p.version!==t.version||p.confirm!==true)throw Error('请刷新并确认撤销跟进');
    run('DELETE FROM tasks WHERE id=? AND actor=? AND space=?',t.id,actor,id);
    return {ok:true};
   }
   if(p.action==='toggle'){
    const t=task(id,actor,p.id);
    if(p.version!==t.version)throw Error('任务有更新，请刷新');
    t.enabled=!t.enabled;t.version++;t.next=clock()+(t.mode==='remind'?t.interval*60000:0);storeTask(t);return {ok:true};
   }
   if(p.action==='seen'){
    run('UPDATE inbox SET seen=1 WHERE id=? AND space=? AND actor=?',clean(p.id),id,actor);return {ok:true};
   }
   throw Error('未知的科研空间操作');
  });
 }
 async function tick({actor,space,id,resolve}={}){
  const tasks=all('SELECT t.doc FROM tasks t JOIN members m ON (m.space=t.space AND m.actor=t.actor) WHERE (? IS NULL OR t.actor=?)',actor??null,actor??null).map(decode);
  for(const t of tasks){
   if((space&&t.space!==space)||(id&&t.id!==id)||!t.enabled||(!id&&clock()<t.next))continue;
   let extra=[],reason='';
   if(t.sourceId||t.progress){
    if(!resolve)continue;
    try{extra=await resolve(t);}catch{reason='请检查本地来源和访问权限';}
   }
   write(()=>{
    const row=get('SELECT doc FROM tasks WHERE id=?',t.id);
    // A completed check never invalidates the user's pause button. Reject races with
    // another check or an explicit pause/revoke while the source was being read.
    if(!row||row.doc!==JSON.stringify(t))return;
    updateTask(t,extra,reason,!!id);
   });
  }
 }
 return {execute,tick,close:()=>db.close(),recall:(actor,q,focus)=>relevant(ensure(actor),q,focus),home:ensure};
}
module.exports={openKnowledge,rank,types,scopeKinds};
