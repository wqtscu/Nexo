'use strict';
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs/promises'),path=require('node:path');
const dictionaries=require('./table-dictionaries.json');
const {solve}=require('./table-solver.cjs');

function install({handlers,current,dataset,getKey,getSettings,getRoot,projectRoot,activeCalls,saveSessions,publicSession,progress,approvalBroker}){
 const normalChat=handlers.chat;
 handlers.chat=async function(args){
  const command=typeof args?.text==='string' && args.text.trim().match(/^\/计算(?:\s+([\s\S]*))?$/u);
  if(!command)return normalChat(args);
  const s=current(args.id),refs=args.references??[];
  if(!['darwin','win32'].includes(process.platform))throw Error('本机暂未提供自由代码隔离，请使用工具中的已验证分析。');
  if(activeCalls.has(s.id))throw Error('请等待上一项操作完成。');
  if(s.marketAgent||s.teamConfig?.enabled)throw Error('请在普通 Agent 聊天中使用 /计算。');
  if(!Array.isArray(refs)||refs.length>1)throw Error('请只引用一张数据表。');
  const text=command[1]?.trim()||'';
  const unitSuffix=text.match(/[（(]结果单位为\s*([^()（）\n]{1,36})[）)]$/u);
  const unit=unitSuffix?.[1]?.trim();
  const question=unitSuffix?text.slice(0,unitSuffix.index).trim():text;
  if(!question||question.length>5900)throw Error('请在 /计算 后写出问题和结果单位。');
  const owned=(s.datasetEntries||[]).map(x=>x.id);
  const id=refs.length?refs[0]:owned.length===1?owned[0]:null;
  if(!id||!owned.includes(id))throw Error('请先导入数据，并用 @ 选择当前聊天中的一张表。');
  const d=dataset(id);
  if(d.context.kind!=='table'||path.extname(d.path).toLowerCase()!=='.csv')throw Error('请选择一张已导入的 CSV 或 Excel 数据表。');
  const model=getSettings().model, key=getKey(model);
  const ctrl=new AbortController(),signal=ctrl.signal,runId=randomUUID();
  activeCalls.set(s.id,ctrl);
  const add=(role,text,rest={})=>s.messages.push({id:randomUUID(),role,runId,text,createdAt:Date.now(),kind:'agent',...rest});
  try{
   s.agentRun={id:runId,status:'running',protocol:'table-compute',startedAt:Date.now(),step:0};
   const filename=String(d.title||'表格').slice(0,180);
   add('user',args.text,{attachments:[{id,kind:'data',title:filename}]});
   if(!s.titleSet&&s.messages.length===1)s.title=question.slice(0,34);
   const stat=await fs.stat(d.path);
   if(stat.size>16*1024**2)throw Error('这张表超过 16 MiB，请先缩小选区。');
   const bytes=await fs.readFile(d.path,{signal});
   const digest=createHash('sha256').update(bytes).digest('hex');
   const originalDigest=createHash('sha256').update(bytes.toString('utf8').replace(/\r\n/g,'\n')).digest('hex');
   const reference=dictionaries[digest]||dictionaries[originalDigest];
   await approvalBroker.authorize(s,runId,'run_table_code',{title:filename},signal,{
    title:'发送字段摘要并在本机隔离计算',singleDecision:true,
    detail:filename+' · '+model,
    scope:'将问题、列名、缺失统计、每列最多 16 个样本值和匹配到的公开字段说明发送给模型。模型编写的代码在隔离环境读取整张表，出错时可修正一次。'
   });
   progress(s.id,'analysis','正在核对列类型与分组口径');
   const result=await solve({question,unit,bytes,model,key,signal,projectRoot,dictionary:reference?.dictionary,directory:path.join(getRoot(),'table-compute')});
   signal.throwIfAborted();
   if(result.error)throw Error(result.error);
   const value=String(Number(result.value.toPrecision(12)));
   const code=result.code.replaceAll('```','\u02cb\u02cb\u02cb');
   const answer=[value+(result.unit?' '+result.unit:''),result.method,filename+' · '+result.rows+' 行输入'+(reference?' · 数据字典 DOI '+reference.doi:''),'计算代码\n```python\n'+code+'\n```','输入 SHA-256 '+digest].filter(Boolean).join('\n\n');
   add('assistant',answer,{tableCalculation:{datasetId:id,model,sha256:digest,value:result.value,unit:result.unit,rows:result.rows,attempts:result.attempts.length,...(result.usageComplete?{usage:result.usage}:{})}});
   s.agentRun.status='completed';
  }catch(e){
   s.agentRun.status=signal.aborted?'cancelled':e.code==='AGENT_PERMISSION_DENIED'?'denied':'failed';
   add('assistant',signal.aborted?'本次计算已停止。':String(e.message).slice(0,600),{error:s.agentRun.status==='failed'});
  }finally{
   approvalBroker.finish(runId);s.agentRun.finishedAt=Date.now();
   try{await saveSessions()}finally{activeCalls.delete(s.id)}
  }
  return publicSession(s);
 };
}
module.exports={install};
