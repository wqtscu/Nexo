'use strict';
const {projectOf}=require('./research-workspace.cjs');
const {projectChat}=require('./dots.cjs');
const {linkedRows,compose,format,digest}=require('./research-progress.cjs');

const belongs=(s,project)=>{
 const id=projectOf(s)||s.databaseContext?.snapshot?.project?.id;
 return id?id===project.id:!!s.projectRootId&&(s.projectRootId===project.id||(project.folders||[]).some(f=>f.id===s.projectRootId));
};
const normal=s=>String(s||'').normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
const questions=rows=>rows.filter(x=>x.kind==='question'&&x.status!=='retired');
const key=(mode,id)=>mode+':'+id;
const linkedProject=x=>x.origin?.kind==='project'?x.origin.sourceId:x.origin?.projectId;
function intent(text){
 const input=text.trim();
 const slash=/^\/(组会|研究进展|跟进项目|跟进问题)(?:\s+(.+))?$/su.exec(input);
 const ask=/^(?:请|帮我|请帮我)?(?:准备|整理|汇总|查看|看看)(?:一下)?(?:这次|本次|今天的|下次|本周的)?(?:组会(?:简报|进展|材料)?|(?:当前|这个|本)?项目进展|研究进展)[。！!？?]?$/u.test(input);
 const watch=/^(?:请|帮我|请帮我)?(每小时|每天|每周|每15分钟)?(?:持续)?(?:跟进|追踪|跟踪)(?:当前项目|这个项目|本项目|「([^」\n]{1,180})」(项目|研究问题))(?:的?(?:变化|进度|进展))?[。！! ]*$/u.exec(input);
 return slash||ask||watch?{slash,watch}:null;
}
function create({handlers,activeCalls,access,execute,entries,projectEntries}){
 const objects=()=>execute({action:'objects'}).objects;
 function catalog(scope,rows){
  const names=new Map(scope.projects.map(p=>[p.id,p.title||p.name]));
  return [...questions(rows).map(x=>({mode:'review',id:x.id,title:x.title,project:names.get(linkedProject(x))||''})),
   ...scope.projects.map(x=>({mode:'project',id:x.id,title:x.title||x.name}))];
 }
 async function lookup(mode,id){
  const options=catalog(await access(),objects());
  const item=options.find(x=>x.mode===mode&&x.id===id);
  if(!item)throw Error('当前来源已停用、归档或不在可见范围，未读取进展。');
  return item;
 }
 async function describe(mode,id){
  const scope=await access(),rows=objects();
  const item=catalog(scope,rows).find(x=>x.mode===mode&&x.id===id);
  if(!item)throw Error('当前来源已停用、归档或不在可见范围，未读取进展。');
  let graph,chats,focus;
  const cache=new Map();
  if(mode==='project'){
   const project=scope.projects.find(x=>x.id===id);
   graph=await handlers.notebookProjectGraph({project_id:id});
   cache.set(key(mode,id),projectEntries(graph));
   chats=scope.chats.filter(s=>belongs(s,project)).map(s=>projectChat(s,activeCalls)).filter(Boolean);
   focus=questions(rows).filter(x=>linkedProject(x)===id);
  }else focus=questions(rows).filter(x=>x.id===id);
  const selected=linkedRows(rows,focus);
  const checks=new Map();
  // Verify pins against their own visible source. A changed source never silently
  // rewrites a historical observation or counts as confirmation of a new claim.
  for(const x of selected){
   const ref=x.origin;
   if(!ref||ref.kind==='project')continue;
   const k=key(ref.mode,ref.sourceId);
   if(!cache.has(k)){
    try{cache.set(k,await entries(ref.mode,ref.sourceId));}catch{cache.set(k,null);}
   }
   const data=cache.get(k),match=data?.find(y=>y.id===ref.id&&y.kind===ref.kind);
   checks.set(x.id,!data?'unavailable':!match?'missing':digest(match)===ref.fingerprint?'matched':'changed');
  }
  const view=compose({title:item.title,rows:selected,graph,chats,checks});
  return {...view,mode,id};
 }
 async function request(s,text){
  const parsed=intent(text);
  if(!parsed)return null;
  const {slash,watch}=parsed;
  const writing=!!watch||slash?.[1].startsWith('跟进');
  if(writing&&s.agentPermission==='read_only')return {reply:'只读对话不能创建跟进。可发送 /组会 查看进展。'};
  if(s.teamConfig?.enabled||s.marketAgent||s.databaseContext)return {reply:'当前对话有独立的团队、工具或数据库预览范围，未扩展读取。请在 Dots 的「跟进」中选择研究问题或项目。'};
  const scope=await access();
  const mode=writing?(watch?.[3]==='研究问题'||slash?.[1]==='跟进问题'?'review':'project'):null;
  const options=catalog(scope,objects()).filter(x=>!mode||x.mode===mode);
  const q=normal(slash?.[2]||watch?.[2]);
  let hits;
  if(q){
   hits=options.filter(x=>normal(x.title)===q||normal(x.id)===q);
   if(!hits.length&&!writing)hits=options.filter(x=>normal(x.title).includes(q));
  }else{
   const selected=scope.projects.find(p=>belongs(s,p));
   if(!selected&&(projectOf(s)||s.projectRootId))return {reply:'当前聊天的项目不在可见范围，未改查其他项目。'};
   if(writing&&(!selected||mode==='review'))return {reply:'请在跟进命令后填写完整名称，或到 Dots → 跟进 中选择。尚未创建任务。'};
   hits=selected?options.filter(x=>x.mode==='project'&&x.id===selected.id):options;
  }
  if(hits.length!==1){
   const choices=hits.length?hits:!q?options:[];
   return {reply:choices.length?'有多个可用范围，请在 Dots → 跟进 中选择。'+(writing?'尚未创建任务。':'也可以发送 /组会 加完整名称。')+'\n'+
    choices.slice(0,8).map(x=>(x.mode==='project'?'项目':'问题')+' · '+x.title+(x.project?'（'+x.project+'）':'')).join('\n'):
    '未找到可见的对应项目或个人研究问题。未读取其他项目、共享空间或原始文件。'};
  }
  const selected=hits[0];
  if(!writing)return format(await describe(selected.mode,selected.id));
  const board=execute({action:'board'});
  const previous=board.tasks.find(t=>t.progress&&t.mode===mode&&(t.focus||t.sourceId)===selected.id);
  if(previous)return {reply:previous.enabled?'已有相同跟进任务，未重复创建。':'相同任务已暂停，可在 Dots → 跟进 中恢复。'};
  const frequency=watch?.[1]||'每小时';
  const task=await handlers.researchSpace({action:'follow',space:board.space.id,mode,progress:true,
   interval:({每小时:60,每天:1440,每周:10080,每15分钟:15})[frequency],...(mode==='project'?{sourceId:selected.id}:{focus:selected.id})});
  const state=execute({action:'board'}).tasks.find(t=>t.id===task.id);
  return {reply:'已添加跟进「'+selected.title+'」。Nexo 运行时在本机'+frequency+'检查，有变化才更新动态。可在 Dots → 跟进 中暂停或撤销。\n'+
   (state?.error?'首次检查未完成，请核对来源和权限。':state?.lastSummary||'仍在读取来源。')};
 }
 async function selectedProject(s){
  if(s.teamConfig?.enabled||s.marketAgent||s.databaseContext||s.dotThread||!(projectOf(s)||s.projectRootId))return null;
  const scope=await access();
  if(!scope.chats.some(x=>x.id===s.id))return null;
  return scope.projects.find(p=>belongs(s,p))||null;
 }
 return {catalog,lookup,describe,request,selectedProject,intent};
}
module.exports={create};
