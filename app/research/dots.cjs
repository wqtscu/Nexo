'use strict';
// Private projection of accessible conversations. Re-evaluate visibility for every action and tick.
const discovery=require('./local-discovery.cjs');
const {createHash}=require('node:crypto');
const fingerprint=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function status(s,active){
 if(s.pendingApproval)return '待确认';
 if(active.has(s.id))return '进行中';
 const state=s.teamRun?.status||s.agentRun?.status;
 if(['failed','cancelled','canceled','interrupted','incomplete','completed_with_errors','running','paused'].includes(state))return '待处理';
 return state==='completed'?'已完成':'';
}
function snapshot(list,q){
 const hits=q==='*'?null:new Set(discovery.search(list,q).map(x=>x.id));
 return list.filter(s=>!hits||hits.has(s.id)).map(s=>{
  const latest=s.messages?.at(-1);
  return {id:'chat:'+s.id,kind:'chat',title:'对话 '+s.id.slice(0,8),
   version:fingerprint([s.title,s.messages?.length,latest?.id,latest?.text,s.agentRun?.status,s.teamRun?.status,!!s.pendingApproval])};
 });
}
function row(s,active,hit){
 const text=s.messages?.findLast(m=>m.role==='user'&&!m.knowledgeLocal)?.text;
 const files=s.messages?.findLast(m=>m.role==='user'&&(m.workflowFiles?.length||m.attachments?.length));
 const name=files?.workflowFiles?.[0]?.name||'';
 const state=status(s,active);
 return {id:s.id,title:s.title||'新聊天',pinned:!!s.pinned,status:state,at:hit?.at||s.updatedAt||s.createdAt,
  project:s.researchProjectName||s.projectName||'个人',snippet:hit?.snippet||text?.slice(0,120)||'',
  retry:state==='待处理'&&!s.teamConfig?.enabled&&!s.pendingApproval&&files?.workflowFiles?.length===1&&
   (!s.marketAgent||s.marketAgent.ref?.id==='nexo/neware-review')&&
   (/\.ndax?$/i.test(name)||(/\.xlsx$/i.test(name)&&files.attachments?.length>=2)),match:hit?.kind};
}
function create({handlers,activeCalls,visible,execute}){
 const conversations=async(list)=> (list||await visible()).filter(s=>!s.dotThread).filter(s=>s.messages?.length||s.workflowAttachments?.length||s.titleSet||s.pinned||activeCalls.has(s.id));
 async function handle(p,allowed){
  const list=await conversations(allowed),byId=new Map(list.map(s=>[s.id,s]));
  if(p.action==='dotManage'){
   if(!byId.has(p.id)||activeCalls.has(p.id))throw Error('该对话已不可用或正在处理，请刷新。');
   if(p.operation==='rename')await handlers.renameSession({id:p.id,title:p.title});
   else if(p.operation==='pin')await handlers.pinSession({id:p.id,pinned:p.pinned});
   else throw Error('操作不可用');
   return {ok:true};
  }
  const board=execute({action:'board'});
  const query=String(p.query||'').trim();
  const rows=query?discovery.search(list,query).map(hit=>row(byId.get(hit.id),activeCalls,hit)):
   list.map(s=>row(s,activeCalls)).sort((a,b)=>b.pinned-a.pinned||b.at-a.at);
  const activity=board.inbox.map(event=>({...event,items:event.items.flatMap(x=>{
   if(x.kind!=='chat')return [x];
   const s=byId.get(x.id.slice(5));
   return s?[{chatId:s.id,title:s.title||'新聊天',change:x.change,status:x.status}]:[];
  })}));
  const tasks=board.tasks.filter(t=>!t.chatId||byId.has(t.chatId)).map(t=>t.chatId?{...t,query:byId.get(t.chatId).title||'新聊天'}:t);
  const tracked=new Set(tasks.map(t=>t.chatId));
  const candidates=rows.filter(r=>!tracked.has(r.id)&&r.snippet&&r.status!=='进行中')
   .sort((a,b)=>Number(['待确认','待处理'].includes(b.status))-Number(['待确认','待处理'].includes(a.status))||b.at-a.at)
   .slice(0,3).map(r=>({id:r.id,title:r.title,reason:r.status==='待处理'?'仍有未完成步骤':r.status==='待确认'?'等待确认':'最近更新',interval:r.status==='已完成'?1440:60}));
  return {rows,total:list.length,space:board.space.id,objects:board.objects,tasks,activity,candidates};
 }
 function intent(text){
  const command=text.trim().replace(/^(?:请|帮我|请帮我)?(?:一直|持续)?(?:盯着|盯一下|跟进|关注)(.{0,100}?(?:对话|聊天))(?:[，, ]*(?:有更新|有变化|更新后)?(?:就)?(?:通知|提醒)我)?[！。! ]*$/u,'每小时跟踪$1');
  const watch=/^(?:请|帮我|请帮我)?(每小时|每天|每周|每15分钟)(?:自动)?(?:跟踪|追踪|关注|整理|检查|汇总)(.{0,180}?)(?:对话|聊天)(?:的)?(?:更新|进度|变化)?[！。! ]*$/u.exec(command);
  const listing=/^(?:请|帮我|请帮我)?(?:整理|列出|汇总|查看|查找|看看|有哪些)?(?:一下)?(?:我的)?(?:全部|所有|哪些|还有哪些|未完成的?|待处理的?|失败的?|进行中的?)(?:对话|聊天|任务)(?:还)?(?:失败了?|没完成|未完成|待处理|需要跟进|在运行)?[?？。! ]*$/u.test(text.trim());
  return {watch,listing};
 }
 async function discover(s,text){
  const {watch,listing}=intent(text);
  if(watch){
   if(s.agentPermission==='read_only')return '只读对话不创建自动任务。';
   const query=watch[2].replace(/^(?:关于|我的)|(?:的|相关|有关|全部|所有|我的|\s)+$/gu,'').trim()||'*';
   const interval=({每小时:60,每天:1440,每周:10080,每15分钟:15})[watch[1]];
   const b=execute({action:'board'});
   const duplicate=b.tasks.find(t=>t.mode==='conversations'&&t.interval===interval&&t.query===query);
   if(duplicate)return duplicate.enabled?'已在跟进这些对话，未重复创建。':'相同任务已暂停，可在 Nexo Dots 中恢复。';
   await handlers.researchSpace({action:'follow',space:b.space.id,mode:'conversations',sourceId:'visible',query,interval});
   return '已开始'+watch[1]+'检查'+(query==='*'?'全部可见':'「'+query+'」相关')+'对话的变化。仅在 Nexo 运行时本机执行，动态和暂停开关在 Nexo Dots。';
  }
  if(!listing)return null;
  const rows=(await conversations()).filter(x=>x.id!==s.id).map(x=>row(x,activeCalls))
   .filter(x=>/未完成|没完成|跟进|失败|待处理/.test(text)?['待处理','待确认'].includes(x.status):/进行中|运行/.test(text)?x.status==='进行中':true)
   .sort((a,b)=>b.at-a.at);
  return '本机可见对话 · 不含当前对话、归档项目及回收站 · '+rows.length+' 条\n'+rows.slice(0,12).map(x=>
   [x.status,x.title,x.project,new Date(x.at||0).toLocaleDateString('zh-CN'),x.id.slice(0,8)].filter(Boolean).join(' · ')+'\n'+x.snippet).join('\n\n')+'\n可在 Nexo Dots 中打开原对话。';
 }
 return {handle,discover,intent,resolve:async t=>snapshot((await conversations()).filter(s=>!t.chatId||s.id===t.chatId),t.chatId?'*':t.query)};
}
// Local progress reads must not notify the watch that produced them.
function projectChat(s,active){
 if(s.dotThread||s.researchResourceView)return null;
 const latest=s.messages?.findLast(m=>!m.knowledgeLocal&&['assistant','user'].includes(m.role)&&!['agent_tool','agent_update','agent_progress','agent_step'].includes(m.kind));
 if(!latest)return null;
 const figures=(s.figures||[]).filter(f=>f.artifact).map(f=>[f.id,f.artifact.id]);
 const local=s.messages.at(-1).knowledgeLocal;
 const state=local?'':status(s,active);
 return {id:'chat:'+s.id,kind:'chat',chatId:s.id,title:s.title||'新聊天',at:latest.createdAt||s.createdAt,
  status:state||'已记录',detail:[figures.length?'已登记 '+figures.length+' 张图':'',String(latest.text||'').slice(0,180)].filter(Boolean).join(' · '),
  version:fingerprint([latest.id,latest.text,figures,!!s.pendingApproval])};
}
module.exports={create,projectChat};
