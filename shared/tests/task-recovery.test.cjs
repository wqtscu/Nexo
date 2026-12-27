'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {readDocument,writeState}=require('../../app/workspace/atomic-state.cjs');
const checkpoint=require('../../app/agent/task-checkpoint.cjs');
const services=require('../../app/models/services.cjs');

let respond;
services.callDeepSeek=(_auth,_model,body,signal,options)=>respond(body,signal,options);
const {createStudio}=require('../studio-core.cjs');
const root=path.resolve(__dirname,'../..');
const base=process.env.NEXO_TEST_CHECKPOINT_ROOT||path.join(root,'build','checkpoint-tests');
const answer=content=>({choices:[{finish_reason:'stop',message:{content}}]});
const tool=(name,args={})=>({choices:[{finish_reason:'tool_calls',message:{reasoning_content:'private-sentinel',
 tool_calls:[{id:randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]});
const observed=body=>JSON.parse(body.messages.findLast(m=>m.role==='tool').content);
const disconnected=()=>{throw Object.assign(Error('test interruption'),{code:'NETWORK_ERROR'})};
const instruction='请核对数据来源并给出简短结果。';
const settings={apiKey:'synthetic-test-only',model:'deepseek-flash',networkMode:'cloud',reasoningEffort:'none',cloudConsentVersion:1};
const options=dir=>({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),openPath(){},openExternal(){assert.fail('unexpected external action')}});
async function open(t,onApproval){
 await fs.mkdir(base,{recursive:true});
 const dir=await fs.mkdtemp(path.join(base,'task-')),file=path.join(dir,'sessions.json');
 const events=[];
 const create=async()=>{
  const studio=createStudio({...options(dir),emit:(type,event)=>{
   events.push({type,event:structuredClone(event)});
   if(type==='studio:approval'&&event.approval)onApproval?.(studio.handlers,event);
  }});
  await studio.initialize();
  await studio.handlers.settingsSave(settings);
  return studio;
 };
 let studio=await create();
 t.after(async()=>{await studio.close();await fs.rm(dir,{recursive:true,force:true})});
 const {id}=await studio.handlers.createSession();
 const raw=async()=>(await readDocument(file)).value.find(s=>s.id===id);
 return {dir,id,raw,events,get h(){return studio.handlers},async reopen(change){
  await studio.close();
  if(change){const {value}=await readDocument(file);change(value.find(s=>s.id===id));await writeState(file,JSON.stringify(value))}
  studio=await create();
 }};
}

// Exit a real process while it is requesting a model response, immediately
// after a successful local read. Neither finally nor studio.close can run.
async function crash(dir){
 const studio=createStudio({...options(dir),emit(){}});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave(settings);
 const {id}=await h.createSession();
 const sample=await h.useSample({id}),data=sample.datasets[0];
 respond=body=>{
  if(!body.messages.some(m=>m.role==='tool'))return tool('inspect_data',{datasetId:data.id});
  if(!observed(body)?.preview?.length)throw Error('local preview missing');
  process.exit(0);
 };
 await h.chat({id,text:instruction,references:[data.id]});
 throw Error('worker never reached the second request');
}

if(process.argv[2]==='--test-checkpoint-worker'){
 crash(process.argv[3]).catch(()=>process.exit(1));
}else{

test('a real process exit after local table inspection preserves the data reference and verified rows', {timeout:50000}, async t=>{
 await fs.mkdir(base,{recursive:true});
 const dir=await fs.mkdtemp(path.join(base,'process-'));
 let studio;
 t.after(async()=>{await studio?.close();await fs.rm(dir,{recursive:true,force:true})});
 await promisify(execFile)(process.execPath,[__filename,'--test-checkpoint-worker',dir],{timeout:30000});
 const [disk]=(await readDocument(path.join(dir,'sessions.json'))).value;
 assert.equal(disk.agentRun.status,'running');
 assert.equal(disk.taskCheckpoint.receipts[0].tool,'inspect_data');
 const [row]=disk.taskCheckpoint.receipts[0].result.preview;
 let requests=0,context;
 respond=body=>{requests++;context=JSON.parse(body.messages[1].content);return answer('已核对原始记录。')};
 studio=createStudio({...options(dir),emit(){}});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave(settings);
 const id=disk.id;
 const restored=await h.sessionGet({id});
 assert.equal(restored.agentRun.status,'interrupted');
 assert.equal(restored.agentRun.canResume,true);
 assert.equal(requests,0);
 const finished=await h.chat({id,text:'继续'});
 assert.equal(finished.agentRun.status,'completed',finished.messages.at(-1).text);
 assert(context.instruction.includes(disk.taskCheckpoint.referenceIds[0]));
 const receipt=context.recent_conversation.find(m=>m.kind==='task_checkpoint');
 assert(receipt.text.includes(JSON.stringify(row)));
 assert(!JSON.stringify(finished).includes('private-sentinel'));
 assert.equal(requests,1);
});

test('restart recognizes an interrupted native task and restores only its scoped tool results on explicit continuation',async t=>{
 const f=await open(t),{id}=f;
 let calls=0;
 respond=async(body,signal,options)=>{
  if(++calls===1)return tool('list_workspace');
  options.onRetry({attempt:2,status:429,delayMs:700});
  await options.beforeRetry();
  return disconnected();
 };
 const stopped=await f.h.chat({id,text:instruction});
 assert.equal(stopped.agentRun.status,'failed');
 assert.equal(stopped.agentRun.modelRetries,1);
 assert.match(stopped.messages.at(-1).text,/已自动重试 1 次/);
 assert.equal(stopped.agentRun.canResume,true);
 assert.equal(stopped.taskCheckpoint,undefined);
 const disk=await f.raw();
 assert.equal(disk.taskCheckpoint.receipts.length,1);
 assert.equal(disk.taskCheckpoint.receipts[0].tool,'list_workspace');
 assert(!JSON.stringify(disk).includes('private-sentinel'));
 assert(!JSON.stringify(f.events).includes('taskCheckpoint'));
 // Simulate a process exit just after committing the tool, before an error reply.
 await f.reopen(s=>{s.messages.pop();s.agentRun.status='running';delete s.agentRun.canResume;});
 assert.equal(calls,2);
 const restored=await f.h.sessionGet({id});
 assert.equal(restored.agentRun.status,'interrupted');
 assert.equal(restored.agentRun.canResume,true);
 assert.equal(restored.taskCheckpoint,undefined);
 await assert.rejects(f.h.chat({id,text:'继续',references:['other']}),/沿用/);
 let got;
 respond=body=>{got=JSON.parse(body.messages[1].content);return answer('核对完成。')};
 const completed=await f.h.chat({id,text:'继续'});
 assert.equal(completed.agentRun.status,'completed',completed.messages.at(-1).text);
 assert.equal(completed.agentRun.resumedFrom,stopped.agentRun.id);
 assert(got.instruction.includes(instruction));
 assert(got.recent_conversation.some(row=>row.kind==='task_checkpoint'&&row.text.includes('list_workspace')));
 assert(!JSON.stringify(got).includes('private-sentinel'));
 assert.equal(completed.agentRun.canResume,false);
 assert.equal((await f.raw()).taskCheckpoint,undefined);
});

test('unidentifiable groups request clarification without a tool restart or evidence on disk',
 {skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000},async t=>{
 let grants=0,calls=0;
 const f=await open(t,(h,{id,approval:a})=>{
  grants++;
  assert.equal(a.tool,'run_table_code');
  queueMicrotask(()=>h.agentApproval({id,requestId:a.id,runId:a.runId,decision:'allow_once'}));
 });
 const bytes=Buffer.from('pressure,mass\n4,3\n6,4\n');
 const {references:[ref]}=await f.h.attachWorkflowChatFiles({id:f.id,files:[{name:'sample.csv',base64:bytes.toString('base64')}]});
 respond=body=>{
  assert(!body.tools);
  assert(++calls<=2);
  return answer(JSON.stringify(calls===1?{steps:'untrusted-sentinel',code:'return {}'}:{missing:'group'}));
 };
 const reply=await f.h.chat({id:f.id,references:[ref.id],text:'用附件整表计算各批次质量均值，判断批次偏差是否可靠。'});
 assert.equal(calls,2);
 assert.equal(grants,1);
 assert.equal(reply.agentRun.status,'incomplete');
 const msg=reply.messages.at(-1);
 assert.match(msg.text,/分组对照表/);
 assert(!msg.error&&!msg.tableCalculation);
 assert(!JSON.stringify(await f.raw()).includes('untrusted-sentinel'));
});

test('a failed plan stream resumes the same table only on request and with fresh approval',
 {skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000},async t=>{
 const grants=[];
 const f=await open(t,(h,{id,approval:a})=>{
  grants.push(a);
  const decision=a.tool==='run_table_code'&&a.singleDecision?'allow_once':'deny';
  queueMicrotask(()=>h.agentApproval({id,requestId:a.id,runId:a.runId,decision}));
 });
 const {id}=f,bytes=Buffer.from('lot,power\n001,3\n002,6\n003,9\n');
 const {references:[ref]}=await f.h.attachWorkflowChatFiles({id,files:[{name:'synthetic.csv',base64:bytes.toString('base64')}]});
 const text='用整表计算末次减首次、总量，判断是否可部署。只返回 JSON，数值键 change、total 和字符串键 reason。';
 let calls=0;
 respond=body=>{
  if(++calls===1){
   const stream=new Response('data: '+JSON.stringify({type:'response.failed',response:{error:{code:'server_error',message:'private-sentinel'}}})+'\n\n');
   return require('../../app/models/provider-stream.cjs').readStream(stream,'chatgpt');
  }
  const data=JSON.parse(body.messages[1].content);
  assert.equal(data.question,text);
  if(calls===2)return answer(JSON.stringify({steps:'按行序求差',code:"x=df['power']\nreturn {'change':x.iloc[-1]-x.iloc[0],'total':x.sum()}"}));
  assert.equal(calls,3);
  assert.deepEqual(data.evidence.scalars,{change:6,total:18});
  return answer(JSON.stringify({verdict:'accept',review:'已核对方向',answer:'仍需独立复核。'}));
 };
 const stopped=await f.h.chat({id,text,references:[ref.id]});
 assert.equal(stopped.agentRun.status,'failed');
 assert.equal(stopped.agentRun.canResume,true);
 assert.equal(stopped.agentRun.failure.code,'CHATGPT_HTTP_ERROR');
 assert.equal(calls,1);
 assert.equal(grants.length,1);
 assert(!JSON.stringify(await f.raw()).includes('private-sentinel'));
 await f.reopen();
 assert.equal(calls,1);
 const resumed=await f.h.chat({id,text:'继续'});
 assert.equal(resumed.agentRun.status,'completed',resumed.messages.at(-1).text);
 assert.equal(resumed.agentRun.resumedFrom,stopped.agentRun.id);
 assert.deepEqual(grants.map(a=>a.runId),[stopped.agentRun.id,resumed.agentRun.id]);
 assert.equal(calls,3);
 assert.equal(resumed.messages.at(-1).tableCalculation.attachmentId,ref.id);
 assert.equal((await f.raw()).taskCheckpoint,undefined);
});

const tableSandbox={skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:120000};
async function interruptedAudit(t,{failures=1,deny=false}={}){
 const calls=[],grants=[];
 const f=await open(t,(h,{id,approval:a})=>{
  assert.equal(a.tool,'run_table_code');
  assert(a.singleDecision);
  grants.push(a.runId);
  const decision=deny&&grants.length>1?'deny':'allow_once';
  queueMicrotask(()=>h.agentApproval({id,requestId:a.id,runId:a.runId,decision}));
 });
 const id=f.id,bytes=Buffer.from('power\n3\n6\n9\n');
 const {references:[ref]}=await f.h.attachWorkflowChatFiles({id,files:[{name:'meter.csv',base64:bytes.toString('base64')}]});
 const text='用整表计算末次减首次、总量，判断是否可部署。只返回 JSON，数值键 change、total 和字符串键 reason。';
 const code="readings=df['power']\nreturn {'change':readings.iloc[-1]-readings.iloc[0],'total':readings.sum()}";
 respond=body=>{
  assert(!body.tools);
  const data=JSON.parse(body.messages[1].content);
  assert.equal(data.question,text);
  calls.push(data.evidence?'audit':'plan');
  if(!data.evidence)return answer(JSON.stringify({steps:'private-method',code}));
  assert.equal(data.evidence.code,code);
  assert.deepEqual(data.evidence.scalars,{change:6,total:18});
  if(failures-- > 0)return disconnected();
  return answer(JSON.stringify({verdict:'accept',review:'方向正确',answer:'仍需独立复核。'}));
 };
 const stopped=await f.h.chat({id,text,references:[ref.id]});
 assert.equal(stopped.agentRun.status,'failed',stopped.messages.at(-1).text);
 assert.equal(stopped.agentRun.failure.code,'NETWORK_ERROR');
 assert(stopped.agentRun.canResume);
 assert.equal(stopped.messages.at(-1).tableCalculation,undefined);
 assert.deepEqual(calls,['plan','audit']);
 assert.deepEqual(grants,[stopped.agentRun.id]);
 const disk=await f.raw();
 assert.equal(disk.taskCheckpoint.tableRequest,true);
 assert.doesNotMatch(JSON.stringify([disk,f.events]),/private-method|readings\.iloc/);
 return {f,grants,calls,resume:()=>f.h.chat({id,text:'继续'})};
}

test('a failed audit can skip planning only on explicit continuation with fresh approval',tableSandbox,async t=>{
 const {calls,grants,resume}=await interruptedAudit(t);
 const done=await resume();
 assert.equal(done.agentRun.status,'completed',done.messages.at(-1).text);
 assert.deepEqual(calls,['plan','audit','audit']);
 assert.deepEqual(grants,[done.agentRun.resumedFrom,done.agentRun.id]);
 assert.deepEqual(done.messages.at(-1).tableCalculation.scalars,{change:6,total:18});
});

test('a second audit failure consumes the stored plan rather than extending it',tableSandbox,async t=>{
 const {calls,grants,resume}=await interruptedAudit(t,{failures:2});
 const again=await resume();
 assert.equal(again.agentRun.status,'failed');
 assert.equal(again.agentRun.canResume,true);
 assert.deepEqual(calls,['plan','audit','audit']);
 const done=await resume();
 assert.equal(done.agentRun.status,'completed');
 assert.deepEqual(calls,['plan','audit','audit','plan','audit']);
 assert.equal(new Set(grants).size,3);
});

test('a refused continuation never sends cached code for review',tableSandbox,async t=>{
 const {calls,grants,resume}=await interruptedAudit(t,{deny:true});
 assert.equal((await resume()).agentRun.status,'denied');
 assert.deepEqual(calls,['plan','audit']);
 assert.equal(new Set(grants).size,2);
});

test('a changed table invalidates an interrupted audit before approval or model access',tableSandbox,async t=>{
 const {calls,grants,f,resume}=await interruptedAudit(t);
 const [file]=(await f.raw()).workflowAttachments;
 await fs.writeFile(file.path,'power\n3\n6\n12\n');
 const stopped=await resume();
 assert.equal(stopped.agentRun.status,'failed');
 assert.match(stopped.messages.at(-1).text,/附件已变化/);
 assert.deepEqual(calls,['plan','audit']);
 assert.equal(grants.length,1);
});

for(const reason of ['restart','expiry']){
 test('an interrupted audit plans again after '+reason,tableSandbox,async t=>{
  const {calls,f,resume}=await interruptedAudit(t);
  if(reason==='restart')await f.reopen();
  else{
   const now=Date.now;
   t.mock.method(Date,'now',()=>now()+6*60*1000);
  }
  assert.equal((await resume()).agentRun.status,'completed');
  assert.deepEqual(calls,['plan','audit','plan','audit']);
 });
}

test('invalid streams preserve the checkpoint, identity and quota errors do not',async t=>{
 const {planError}=require('../../app/models/chatgpt-plan.cjs');
 const f=await open(t);
 for(const [error,canResume] of [
  [Object.assign(Error('incomplete'),{code:'CHATGPT_INVALID_STREAM'}),true],
  [planError({},502),true],[planError({},401),false],[planError({},403),false],
  [planError({code:'subscription_sharing_usage_limit_exceeded'}),false]
 ]){
  let calls=0;
  respond=()=>{calls++;throw error};
  const state=await f.h.chat({id:f.id,text:instruction});
  assert.equal(calls,1);
  assert.equal(state.agentRun.canResume,canResume);
  assert.equal(Boolean((await f.raw()).taskCheckpoint),canResume);
 }
});

test('cancel is resumable, permission changes block continuation, and unrelated chat starts fresh',async t=>{
 const f=await open(t),{id}=f;
 let calls=0;
 respond=async(_body,signal)=>{calls++;await f.h.cancelChat({id});signal.throwIfAborted()};
 const cancelled=await f.h.chat({id,text:instruction});
 assert.equal(cancelled.agentRun.status,'cancelled');
 assert.equal(cancelled.agentRun.canResume,true);
 const locked=await f.h.agentPermission({id,mode:'read_only'});
 assert.equal(locked.agentRun.canResume,false);
 await assert.rejects(f.h.chat({id,text:'resume'}),/权限/);
 assert.equal(calls,1);
 let content;
 respond=body=>{content=JSON.parse(body.messages[1].content);return answer('另一项任务')};
 const fresh=await f.h.chat({id,text:'继续了解其他话题'});
 assert.equal(fresh.agentRun.resumedFrom,undefined);
 assert(!content.recent_conversation.some(row=>row.kind==='task_checkpoint'));
 assert.equal((await f.raw()).taskCheckpoint,undefined);
});

test('a pending mutation without a receipt never silently replays on restart',async t=>{
 const f=await open(t),{id}=f;
 let calls=0;
 respond=()=>{calls++;return disconnected()};
 await f.h.chat({id,text:instruction});
 await f.reopen(s=>{s.messages.pop();s.agentRun.status='running';s.taskCheckpoint.pending='publish_local_app'});
 const restored=await f.h.sessionGet({id});
 assert.equal(restored.agentRun.canResume,false);
 await assert.rejects(f.h.chat({id,text:'继续'}),/回执/);
 assert.equal(calls,1);
 assert.equal((await f.raw()).taskCheckpoint,undefined);
 await f.h.clearMessages({id});
 assert.equal((await f.h.sessionGet({id})).agentRun,undefined);
});

test('changed workflow attachments invalidate a saved task before making any model request',async t=>{
 const f=await open(t),{id}=f;
 const original=path.join(f.dir,'observations.csv');
 await fs.writeFile(original,'measurement\n1\n2\n');
 const {references:[attachment]}=await f.h.attachWorkflowChatFiles({id,paths:[original]});
 let requests=0;
 respond=()=>{requests++;return disconnected()};
 const stopped=await f.h.chat({id,text:instruction,references:[attachment.id]});
 assert.equal(stopped.agentRun.canResume,true);
 const saved=await f.raw();
 await fs.writeFile(saved.workflowAttachments[0].path,'measurement\n3\n4\n');
 const rejected=await f.h.chat({id,text:'继续'});
 assert.equal(rejected.agentRun.status,'failed');
 assert.match(rejected.messages.at(-1).text,/附件已变化/);
 assert.equal(requests,1);
});

test('a stalled batch pauses early with a resumable checkpoint and continuation starts a fresh bounded turn',async t=>{
 const f=await open(t),{id}=f;
 let calls=0;
 respond=body=>{
  calls++;
  if(body.tool_choice==='none')return tool('list_workspace');
  const batch=tool('list_workspace'),message=batch.choices[0].message;
  message.tool_calls=Array.from({length:4},()=>({...message.tool_calls[0],id:randomUUID()}));
  return batch;
 };
 const limit=await f.h.chat({id,text:instruction});
 assert.equal(limit.agentRun.status,'incomplete');
 assert.equal(limit.agentRun.step,3);
 assert.equal(limit.agentRun.completion.stalled,true);
 assert.equal(limit.agentRun.canResume,true);
 assert.equal(calls,1);
 respond=()=>answer('已经核对工作区。');
 const done=await f.h.chat({id,text:'继续'});
 assert.equal(done.agentRun.status,'completed');
 assert.equal(done.agentRun.step,0);
 assert.equal(done.agentRun.resumedFrom,limit.agentRun.id);
});

test('partially failed batch coverage cannot disappear when a new turn repairs only a missing item',async()=>{
 const {runAgent}=require('../../app/agent/workspace-agent.cjs');
 const {accountBatch}=require('../../app/agent/agent-batch.cjs');
 const command={tool:'import_files',args:{rootId:'authorized',files:[{path:'ok.csv'},{path:'retry.csv'}]}};
 const result=accountBatch(command.tool,command.args,{results:[
  {path:'ok.csv',status:'imported',dataset:{id:'first'}},{path:'retry.csv',status:'failed',error:'missing'}
 ]});
 const priorReceipts=checkpoint.append([],{command,result});
 let end;
 const opts={priorReceipts,context:()=>({}),onStep:()=>{},onFinish:value=>{end=value},
  execute:async()=>({dataset:{id:'second'}})};
 await runAgent({...opts,next:()=>({message:'done'})});
 assert.equal(end.status,'incomplete');
 assert.equal(end.completion.pending.length,1);
 await runAgent({...opts,next:({history})=>history.length?{message:'done'}:
  {tool:'import_file',args:{rootId:'authorized',path:'retry.csv'}}});
 assert.equal(end.status,'completed');
 assert.equal(end.completion.succeeded,2);
});

test('a resumed operation reuses committed writes but never treats a failed command as a receipt',async()=>{
 const command={tool:'run_installed_agent',args:{files:[{id:'a',port:'in'}],agentDigest:'abc',parameters:{b:2,a:1}}};
 const entries=checkpoint.append([],{command,result:{receipt:'once',outputs:{mean:9}}});
 const failed=checkpoint.append(entries,{command:{tool:'plot',args:{}},result:{error:'failed'}});
 let sent=0;
 const execute=checkpoint.reuse(failed,async()=>++sent);
 const repeated=await execute(command.tool,{...command.args,parameters:{a:1,b:2},presentation:'data'});
 assert.equal(repeated.reused,true);
 assert.equal(repeated.receipt,'once');
 assert.equal(await execute('plot',{}),1);
 assert.equal(await execute(command.tool,{...command.args,parameters:{a:2}}),2);
});

test('a resumed build reuses only the matching specification, preserving multi-tool tasks',async()=>{
 const command={tool:'build_local_app',args:{specification:'calibration'}};
 const ledger=checkpoint.append([],{command,result:{capability:{ref:{digest:'verified'}}}});
 let sent=0;
 const execute=checkpoint.reuse(ledger,async()=>++sent);
 assert.equal((await execute(command.tool,command.args)).reused,true);
 assert.equal(await execute(command.tool,{specification:'regression'}),1);
});

test('rehydrating unchanged file bytes preserves the stamp, changed bytes invalidate it',async t=>{
 await fs.mkdir(base,{recursive:true});
 const dir=await fs.mkdtemp(path.join(base,'fingerprint-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'table.csv');
 const data='reading\n3\n';
 await fs.writeFile(file,data);
 const sha256=require('node:crypto').createHash('sha256').update(data).digest('hex');
 const options={session:{figures:[],datasetEntries:[{id:'table'}]},referenceIds:['table'],workflowFiles:[],
  getDataset:()=>({path:file,sha256})};
 const original=await checkpoint.stamp(options);
 await fs.utimes(file,1,1);
 assert.equal(await checkpoint.stamp({...options,verify:true}),original);
 await fs.writeFile(file,'reading\n8\n');
 await assert.rejects(checkpoint.stamp({...options,verify:true}),/数据文件已变化/);
});

test('a resumed new app cannot publish an older chat app or count its receipt as completion',
 {skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000},async t=>{
 const f=await open(t),{id}=f;
 const original=path.join(f.dir,'counts.csv');
 await fs.writeFile(original,'name\nA\nB\nC\n');
 const {references:[attachment]}=await f.h.attachWorkflowChatFiles({id,paths:[original]});
 const definition=title=>({title,description:'计算 CSV 文件中的数据行数',task:'general/count-data-rows',
  inputs:{table:{type:'file',extensions:['csv']}},outputs:{rows:{type:'integer'}},
  python:{requires:[],source:'from base64 import b64decode\nfrom csv import DictReader\n\ndef run(inputs):\n    text = b64decode(inputs["table"]["base64"]).decode("utf-8")\n    return {"rows": len(list(DictReader(text.splitlines())))}\n'},
  examples:[{id:'example',inputs:{table:{name:'test.csv',exampleText:'name\nA\nB\n'}},checks:[{port:'rows',equals:2}]}]});
 const build=()=>tool('build_local_app',{specification:'读取 CSV 并计算数据行数。'});
 function stages(title,...steps){
  respond=body=>body.response_format?answer(JSON.stringify({implementation:definition(title)})):
   steps.length?steps.shift()(body):disconnected();
 }
 stages('原始计数',build,()=>answer('已通过样例验收。'));
 const first=await f.h.chat({id,text:'请创建一个 CSV 行数统计工具。',references:[attachment.id]});
 assert.equal(first.agentRun.status,'completed',first.messages.at(-1).text);
 const old=first.messages.find(m=>m.localApplication).localApplication.ref.digest;
 let fresh;
 stages('新计数',build,body=>{
  fresh=observed(body).capability.ref.digest;
  return tool('run_installed_agent',{agentDigest:fresh,files:[{port:'table',id:attachment.id}],parameters:{}});
 });
 const stopped=await f.h.chat({id,text:'请创建一个新的 CSV 行数统计工具，并运行这份附件，然后保存到本地扩展。',references:[attachment.id]});
 assert.equal(stopped.agentRun.canResume,true,stopped.messages.at(-1).text);
 assert.notEqual(old,fresh);
 assert.deepEqual((await f.raw()).taskCheckpoint.ran,[fresh]);
 await f.reopen();
 let refusal;
 const oldPublish=()=>tool('publish_local_app',{applicationDigest:old});
 stages('',oldPublish,body=>{refusal=observed(body);return disconnected()});
 const rejected=await f.h.chat({id,text:'继续'});
 assert.equal(rejected.agentRun.canResume,true);
 assert.match(refusal.error,/本次任务中新建/);
 assert.deepEqual((await f.raw()).taskCheckpoint.published,[]);
 assert(!(await f.h.marketList()).items.some(row=>row.installed&&row.workflow.digest===old));
 // Older versions could record a different digest as published. That alone
 // cannot satisfy the current task even when the model claims it has finished.
 await f.reopen(s=>{s.taskCheckpoint.published=[old]});
 respond=()=>answer('已保存到本地扩展。');
 const stale=await f.h.chat({id,text:'继续'});
 assert.equal(stale.agentRun.status,'incomplete',stale.messages.at(-1).text);
 // A later explicit publish-only request may still install a verified old app.
 stages('',oldPublish,()=>answer('已保存指定的旧应用。'));
 const separate=await f.h.chat({id,text:'将「原始计数」保存到本地扩展。'});
 assert.equal(separate.agentRun.status,'completed',separate.messages.at(-1).text);
 const installed=(await f.h.marketList()).items.filter(row=>row.installed);
 assert(installed.some(row=>row.workflow.digest===old));
 assert(!installed.some(row=>row.workflow.digest===fresh));
});

test('real local application, input run and publication survive three interrupted turns exactly once',
 {skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000},async t=>{
 const f=await open(t),{id}=f;
 const original=path.join(f.dir,'test.csv');
 await fs.writeFile(original,'value\n11\n22\n36\n');
 const {references:[attachment]}=await f.h.attachWorkflowChatFiles({id,paths:[original]});
 const implementation={title:'样本均值',description:'按 value 列计算算术均值',task:'general/mean-test',
  inputs:{file:{type:'file',extensions:['csv']}},outputs:{mean:{type:'number'}},
  python:{requires:[],source:'from base64 import b64decode\nfrom csv import DictReader\nfrom statistics import mean\n\ndef run(inputs):\n    text = b64decode(inputs["file"]["base64"]).decode("utf-8")\n    return {"mean": mean(float(row["value"]) for row in DictReader(text.splitlines()))}\n'},
  examples:[{id:'example',inputs:{file:{name:'example.csv',base64:Buffer.from('value\n2\n4\n').toString('base64')}},checks:[{port:'mean',equals:3}]}]};
 const request='帮我做一个 CSV 均值工具，按 value 列计算均值，并运行这份附件，然后保存到本地扩展。';
 let designs=0,digest;
 const build=()=>tool('build_local_app',{specification:'计算 value 列的算术均值。'});
 const run=()=>tool('run_installed_agent',{agentDigest:digest,files:[{port:'file',id:attachment.id}],parameters:{}});
 const publish=()=>tool('publish_local_app',{applicationDigest:digest});
 const dialogue=(...steps)=>{respond=body=>{
  if(body.response_format){designs++;return answer(JSON.stringify({implementation}))}
  return steps.length?steps.shift()(body):disconnected();
 }};
 dialogue(build);
 const built=await f.h.chat({id,text:request,references:[attachment.id]});
 const app=built.messages.find(m=>m.localApplication);
 assert(app, 'no validated build receipt: '+built.messages.filter(m=>m.kind==='agent_tool').map(m=>m.text).join(' '));
 digest=app.localApplication.ref.digest;
 assert.equal(built.agentRun.canResume,true);
 assert.deepEqual((await f.raw()).taskCheckpoint.built,[digest]);
 await f.reopen();
 let reused;
 dialogue(build,body=>{reused=observed(body);return run()});
 const ran=await f.h.chat({id,text:'继续'});
 assert.equal(reused?.reused,true);
 assert.equal(designs,1);
 assert.equal(ran.agentRun.canResume,true,ran.messages.at(-1).text);
 const result=ran.messages.find(message=>message.marketResult)?.marketResult;
 assert.equal(result?.preview.mean,23);
 assert.deepEqual((await f.raw()).taskCheckpoint.ran,[digest]);
 await f.reopen();
 dialogue(run,body=>{reused=observed(body);return publish()});
 const saved=await f.h.chat({id,text:'继续'});
 assert.equal(reused?.reused,true);
 assert.equal(reused.receipt,result.receipt);
 assert.equal(saved.agentRun.canResume,true,saved.messages.at(-1).text);
 assert.deepEqual((await f.raw()).taskCheckpoint.published,[digest]);
 await f.reopen();
 dialogue(publish,body=>{reused=observed(body);return answer('均值为 23，结果已保存。')});
 const done=await f.h.chat({id,text:'继续'});
 assert.equal(done.agentRun.status,'completed',done.messages.at(-1).text);
 assert.equal(reused?.status,'published');
 assert.equal(reused.reused,true);
 assert.equal(done.messages.filter(m=>m.localApplication).length,1);
 assert.equal(done.messages.filter(m=>m.marketResult).length,1);
 assert.equal(done.messages.filter(m=>m.kind==='agent_update'&&m.text.includes('已保存到本地工具')).length,1);
 assert.equal(designs,1);
 assert.equal((await f.raw()).taskCheckpoint,undefined);
});
}

test('the initial budget still bounds distinct reads that yield no new outputs',async()=>{
 const {runAgent}=require('../../app/agent/workspace-agent.cjs');
 let count=0,finish;
 await runAgent({progressLimit:120,stallLimit:3,context:async()=>({}),onStep:async()=>{},
  next:async()=>({tool:'inspect_data',args:{datasetId:String(count)}}),
  execute:async()=>{count++;return {summary:'ok'}},onFinish:async event=>{finish=event}});
 assert.equal(finish.status,'limit');assert.equal(count,24);
});
