'use strict';
// Index scoped operations by intent and file type. Only pin code by digest.
// No filenames, sample values, run arguments or experimental results in this index.
const {randomUUID}=require('node:crypto');
const {extname}=require('node:path');
const c=require('./contract.cjs');
const apps=require('./chat-applications.cjs');
const methods=require('./run-method.cjs');
const {sensitive,transient,correcting}=require('../agent/feedback-memory.cjs');

function signature(session,text,files){
 if(session.agentPermission!=='workspace'||session.marketAgent||session.teamConfig?.enabled||files.length!==1||
    !files[0].filename||files[0].messageId||!text||text.length>180||sensitive.test(text)||transient.test(text)||correcting.test(text)||
    /[?？]|(?:不要|不必|别|不用|不要再|无需|禁止|只看|上次|以前|刚才|之前|前面|同样|图表|绘制|工具|默认|安装|执行代码|脚本|导出|发给|上传|保存|附件外)|\b(?:not|never|avoid|instead|previous|last|save|send|publish|tool|script)\b/iu.test(text)||
    !/(?:计算|分析|提取|分类|整理|统计|筛选|识别|检测|转换|测量|处理|清洗|求均值|calculate|analy[sz]e|convert|count|extract|classify|measure)/iu.test(text))return;
 const extension=extname(files[0].filename).slice(1).toLowerCase();
 if(!/^[a-z0-9]{1,8}$/.test(extension)||!apps.focused('请把重复任务整理成工具，并运行附件。'+text,files))return;
 const intent=text.normalize('NFKC').trim().replace(/^(?:(?:请你|请|帮我|麻烦你|麻烦|给我|please\b)\s*)+/iu,'')
  .replace(/(?:这份|这个|当前的?|新上传的?)?(?:附件|文件)/gu,'附件').replace(/一下/gu,'').replace(/[。！!.\s]+$/gu,'').replace(/\s+/gu,' ');
 if(intent.length<4)return;
 return c.digest([apps.scope(session),extension,intent]);
}
function store(database,atomic){
 const get=database.prepare("SELECT value FROM settings WHERE key='learned-tools'");
 const put=database.prepare("INSERT INTO settings VALUES ('learned-tools',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
 const read=()=>JSON.parse(get.get()?.value||'[]');
 const find=k=>k&&read().find(row=>row.key===k);
 function write(key,row){
  return atomic(()=>{
   const values=read().filter(x=>x.key!==key);
   if(row)values.unshift({...row,key});
   put.run(JSON.stringify(values.slice(0,128)));
  });
 }
 return {find,write};
}
function command(library,session,row,available){
 if(!row?.ready||available?.files?.length!==1||available.files[0].messageId)return;
 const [file]=available.files;
 let choice=available.capabilities.find(item=>item.ref.digest===row.agentDigest);
 if(!choice&&row.application&&apps.visible(session,row.application)){
  try{choice=apps.capability(library,row.application);}catch{return;}
 }
 if(!choice||choice.userPreferences?.parameters&&Object.keys(choice.userPreferences.parameters).length)return;
 const ports=Object.entries(choice.inputs);
 if(ports.length!==1||ports[0][1].type!=='file'||ports[0][1].extensions&&!ports[0][1].extensions.includes(file.extension))return;
 if(!available.capabilities.includes(choice))available.capabilities.unshift(choice);
 return {agentDigest:choice.ref.digest,files:[{port:ports[0][0],id:file.id}],parameters:{}};
}
function install(handlers,store,history){
 handlers._habit=(s,text,files)=>{
  const key=signature(s,text,files);
  if(!key)return;
  const row=store().habits.find(key);
  return {key,build:row?.count===2&&!row.route,ready:row?.ready};
 };
 handlers._habitCommand=(s,key,available)=>command(store(),s,store().habits.find(key),available);
 handlers._recordHabit=async(s,key,signal)=>{
  const library=store(),run=s.agentRun;
  if(!key||s.agentPermission!=='workspace'||run.status!=='completed'||signal.aborted)return;
  const turns=s.messages.filter(m=>m.runId===run.id);
  if(turns.some(m=>m.kind==='agent_supplement'||m.error||m.extensionQuestion||m.status==='failed'))return;
  const results=turns.filter(m=>m.marketResult?.receipt);
  const before=library.habits.find(key);
  if(before?.run===run.id||before?.ready)return;
  const evidence=turns.some(m=>m.kind==='agent_tool'&&m.status==='completed'&&
    ['analyze_data','run_battery_analysis','inspect_file','inspect_data'].includes(m.tool));
  if(!results.length&&!evidence)return;
  let route,chain,choice;
  if(results.length){
   chain=history(s.id,results.at(-1).id);
   if(chain.steps.length!==results.length||chain.inputs.size!==1||[...chain.inputs.values()][0].spec.type!=='file')return;
   if(results.some(m=>library.runContext(m.marketResult.receipt)?.origin!=='chat'))return;
   const incoming=turns.find(m=>m.role==='user')?.workflowFiles?.[0]?.id;
   const source=library.runContext(results[0].marketResult.receipt)?.attachments;
   if(!incoming||!Object.values(source||{}).includes(incoming))return;
   route=c.digest(chain.steps.map(x=>[x.ref.digest,x.bindings]));
   if(chain.steps.length===1){
    const workflow=chain.last.ref;
    const candidates=library.installedAgents().filter(x=>x.agent.workflow.digest===workflow.digest);
    if(candidates.length>1)return;
    const [installed]=candidates;
    if(installed)choice={agentDigest:installed.ref.digest};
    else {
     const application=turns.find(m=>m.localApplication?.ref.digest===workflow.digest)?.localApplication;
     if(application&&apps.visible(s,application))choice={application};
    }
   }
  }
  const count=Math.min(3,1+(before&&(!before.route||before.route===route)?before.count:0));
  let draft;
  if(count===3&&choice?.agentDigest&&chain?.steps.length===1&&Object.keys(chain.last.workflow.inputs).length===1){
   const spec=require('./tool-graph.cjs').specialization(chain.last.workflow,turns.find(m=>m.role==='user')?.text||'');
   if(spec&&Object.keys(spec.inputs).length===1){
    const trial=await library.testWorkflow(spec,signal);
    if(trial.successRate===1&&!signal.aborted)draft=library.saveDraft({workflow:spec});
   }
  }
  if(count===3&&chain?.steps.length>1){
   draft=await methods.draft(chain,{title:'组合 · '+chain.last.workflow.title.slice(0,36),
    identifier:'local/chain-'+randomUUID(),requestId:randomUUID()},library,[s.id,results.at(-1).id]);
  }
  if(draft){
   const {ref}=await library.publish(draft,signal,{unlisted:true});
   choice={application:{ref,scope:apps.scope(s),verification:{derived:true}}};
   results.at(-1).toolDraft={id:draft.id,revision:draft.revision,scope:apps.scope(s)};
  }
  if(!signal.aborted)library.habits.write(key,{count,route,run:run.id,...(count>=3&&choice?{...choice,ready:true}:{})});
 };
 handlers._forgetHabit=key=>store().habits.write(key);
}
module.exports={install,signature,store,command};
