'use strict';
const {randomUUID}=require('node:crypto');
function install({handlers,current,activeCalls,saveSessions,publicSession,emit,requireVision}){
 handlers.supplementChat=async({id,text,references=[]})=>{
  const s=current(id);
  if(!activeCalls.has(id)||s.agentRun?.status!=='running')return {accepted:false};
  const runId=s.agentRun.id;
  if(typeof text!=='string'||!text.trim()||text.length>6000)throw Error('补充内容为空或过长');
  if(!Array.isArray(references)||references.length>12)throw Error('引用过多');
  const index=await handlers.referenceIndex({id});
  if(!activeCalls.has(id)||s.agentRun?.status!=='running'||s.agentRun.id!==runId)return {accepted:false};
  if(s.messages.filter(m=>m.kind==='agent_supplement'&&m.runId===runId).length>=16)throw Error('本轮补充已达 16 条，请等本轮完成后继续');
  const refs=[...new Set(references)].map(id=>{const ref=index.find(x=>x.id===id);if(!ref)throw Error('引用已失效，请重新选择');return ref;});
  // Changing tables/figure scope needs a new task; photos and prose can join this one.
  if(refs.some(r=>r.kind!=='image'))throw Error('进行中可补充文字和图片；切换数据或图表请等当前步骤完成');
  if(refs.length>8)throw Error('每条消息最多 8 张图片');
  if(refs.length)requireVision(s);
  const message={id:randomUUID(),role:'user',kind:'agent_supplement',runId,text:text.trim(),createdAt:Date.now(),delivery:'pending',referenceIds:refs.map(r=>r.id),attachments:refs.map(r=>({id:r.id,name:r.title,thumbnail:r.thumbnail}))};
  s.messages.push(message);await saveSessions();emit('studio:session',{id,session:publicSession(s)});
  return {accepted:true,message};
 };
 return async function take(s,runId){
  const messages=s.messages.filter(m=>m.kind==='agent_supplement'&&m.runId===runId&&m.delivery==='pending');
  if(!messages.length)return [];
  for(const message of messages)message.delivery='received';
  await saveSessions();emit('studio:session',{id:s.id,session:publicSession(s)});return messages;
 };
}
module.exports={install};
