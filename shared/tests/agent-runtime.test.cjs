'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const context=require('../../app/agent/agent-context.cjs'),permissions=require('../../app/agent/agent-permissions.cjs');
const {TOOLS}=require('../../app/agent/agent-tools.cjs'),{createNativeNext}=require('../../app/agent/native-agent.cjs');
const {prepareRequest,normalizeResponse}=require('../../app/models/providers.cjs');
test('context meter uses request usage rather than cumulative billing and labels estimates',()=>{
 const body={messages:[{role:'user',content:'中文 and ASCII'}],tools:TOOLS,max_tokens:8192};
 const guessed=context.status({model:'deepseek-flash',body});assert.equal(guessed.basis,'estimated');assert(guessed.usedTokens>0);assert.equal(guessed.capacity,1048576);
 const measured=context.status({model:'kimi-k2.6',body,response:{usage:{prompt_tokens:10000,completion_tokens:2000,total_tokens:999999}}});assert.equal(measured.usedTokens,12000);assert.equal(measured.basis,'reported');assert.equal(measured.remainingTokens,244000);assert.equal(measured.reservedOutputTokens,6192);
 assert(context.estimate('中文中文')>context.estimate('abcd'));assert(context.estimate({image:'data:image/png;base64,AA'})>8000);
});
test('all prior turns are included until explicit summary, preserving corrections',async()=>{
 const session={messages:Array.from({length:20},(_,i)=>({id:'m'+i,role:i%2?'assistant':'user',text:'old constraint '+i}))};
 assert.equal(context.conversation(session).length,20);assert.equal(context.conversation(session)[0].text,'old constraint 0');
 session.messages.forEach(m=>m.text+='x'.repeat(15000));const original=structuredClone(session.messages);let source;
 const history=await context.prepareHistory({session,model:'kimi-k2.6',request:async body=>{source=JSON.parse(body.messages[1].content);return {choices:[{finish_reason:'stop',message:{content:'Keep original mAh; mass unknown. User requested first ten recorded cycles.'}}]}} });
 assert(source.messages.length===12);assert.equal(history.length,9);assert.equal(session.contextMemory.throughId,'m11');assert.deepEqual(session.messages,original);assert(history[0].text.includes('mass unknown'));
});
test('tool compaction preserves protocol pairs and most recent exchanges',()=>{
 const messages=[{role:'system',content:'system'},{role:'user',content:'keep all my data'}];
 for(let i=0;i<6;i++)messages.push({role:'assistant',tool_calls:[{id:'t'+i,function:{name:'inspect_data',arguments:'{}'}}]},{role:'tool',tool_call_id:'t'+i,content:JSON.stringify({rows:'x'.repeat(12000)})});
 const changed=context.compactTools(messages,12000);assert(changed>0);assert.equal(messages[1].content,'keep all my data');const ids=new Set(messages.flatMap(m=>m.tool_calls||[]).map(t=>t.id));assert(messages.filter(m=>m.role==='tool').every(m=>ids.has(m.tool_call_id)));assert(ids.has('t5')&&ids.has('t4'));
});
test('OpenAI and Claude preserve native tools, matching results and opaque reasoning across calls',async()=>{
 for(const provider of ['openai','anthropic']){
  const model=provider==='openai'?'gpt-6.1-terra':'claude-sonnet-5-5',auth={provider,apiKey:'fake-key'},requests=[];
  const raw=provider==='openai'?{status:'completed',output:[{type:'reasoning',id:'r',encrypted_content:'opaque-transport',summary:[]},{type:'function_call',id:'fc',call_id:'a',name:'list_workspace',arguments:'{}'}]}:{stop_reason:'tool_use',content:[{type:'thinking',thinking:'opaque-transport',signature:'signature'},{type:'tool_use',id:'a',name:'list_workspace',input:{}}]};
  const next=createNativeNext({model,instruction:'inspect',initialContext:{},reasoning:b=>b,request:async body=>{requests.push(prepareRequest(auth,model,body));return requests.length===1?normalizeResponse(provider,raw):{choices:[{finish_reason:'stop',message:{content:'done'}}]}}});
  const command=await next({history:[],remaining:24});assert.equal(command.tool,'list_workspace');await next({history:[{command,result:{figures:[]}}],remaining:23});
  assert(requests[0].body.tools.length>10);assert(!requests[0].body.text);assert(JSON.stringify(requests[1].body).includes('opaque-transport'));
  if(provider==='openai')assert(requests[1].body.input.some(x=>x.type==='function_call_output'&&x.call_id==='a'));else assert(requests[1].body.messages.some(m=>m.content.some(x=>x.type==='tool_result'&&x.tool_use_id==='a')));
 }
});

test('compacting tool calls preserves intervening user corrections, images, and incomplete exchanges',()=>{
 const messages=[], followup={role:'user',content:'保留负电流，不换算成比容量'};
 const image={role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,AA'}}]};
 for(let i=0;i<5;i++){
  messages.push({role:'assistant',tool_calls:[{id:'t'+i,function:{name:'inspect_data'}}]},
   {role:'tool',tool_call_id:'t'+i,content:'{}'});
  if(i===0)messages.push(followup,image);
 }
 assert(context.compactTools(messages,0)>0);
 assert(messages.includes(followup));assert(messages.includes(image));
 const incomplete=[{role:'assistant',tool_calls:['a','b'].map(id=>({id,function:{name:'inspect_data'}}))},
  ...['a','a'].map(id=>({role:'tool',tool_call_id:id,content:'{}'})),...messages];
 const before=structuredClone(incomplete);
 context.compactTools(incomplete,0);
 assert.deepEqual(incomplete.slice(0,3),before.slice(0,3));
});

test('the entire model batch must be in the tools actually offered for that request',async()=>{
 const calls=names=>({choices:[{finish_reason:'tool_calls',message:{tool_calls:names.map((name,i)=>({
  id:'call-'+i,type:'function',function:{name,arguments:'{}'},
 }))}}]});
 let requests=0;
 const next=createNativeNext({model:'qwen3.8-flash',instruction:'读取工作区',initialContext:{},
  reasoning:b=>b,availableTools:tools=>tools.filter(t=>t.function.name==='list_workspace'),
  request:async()=>++requests===1 ? calls(['list_workspace','inspect_research_workspace']) : calls(['list_workspace'])});
 const command=await next({history:[],remaining:4});
 assert.equal(requests,2);assert.equal(command.tool,'list_workspace');
});

test('long histories checkpoint whole messages, resume after a failed summary and preserve raw turns',async()=>{
 const session={messages:Array.from({length:48},(_,i)=>({id:'m'+i,role:i%2?'assistant':'user',
  text:'turn '+i+' '+'测'.repeat(9500)}))};
 const original=structuredClone(session.messages), covered=[];
 let attempts=0;
 function summarize(body){
  assert(context.estimate(body)+body.max_tokens<128000);
  const source=JSON.parse(body.messages[1].content);
  for(const row of source.messages)covered.push(Number(row.text.match(/^turn (\d+)/)[1]));
  return {choices:[{finish_reason:'stop',message:{content:'Through turn '+covered.at(-1)}}]};
 }
 const opts={session,model:'chatgpt:custom-test-model'};
 await assert.rejects(context.prepareHistory({...opts,request:async body=>{
  if(++attempts===2)throw Error('test interruption');
  return summarize(body);
 }}),/test interruption/);
 assert.equal(session.contextMemory.throughId,'m'+covered.at(-1));
 const result=await context.prepareHistory({...opts,request:summarize});
 const rest=result.slice(1).map(m=>Number(m.text.match(/^turn (\d+)/)[1]));
 assert.deepEqual([...covered,...rest],original.map((_,i)=>i));
 assert.deepEqual(session.messages,original);
 assert(result[0].text.includes('Through turn '+covered.at(-1)));
 const controller=new AbortController(), other={messages:original};
 await assert.rejects(context.prepareHistory({...opts,session:other,signal:controller.signal,request:async body=>{
  controller.abort();return summarize(body);
 }}),{name:'AbortError'});
 assert.equal(other.contextMemory,undefined);
});
test('permission decisions are scoped, cannot replay, and cancellation never executes',async()=>{
 const events=[],session={id:'s',agentPermission:'confirm',agentRun:{status:'running'}};let saved=0;
 const broker=permissions.createBroker({emit:(name,event)=>events.push(event),save:async()=>saved++});
 await broker.authorize(session,'r','inspect_data',{},new AbortController().signal);assert.equal(events.length,0);
 const pending=broker.authorize(session,'r','plot',{},new AbortController().signal);await new Promise(r=>setImmediate(r));const request=session.pendingApproval;
 assert.equal(session.agentRun.status,'awaiting_approval');assert.throws(()=>broker.respond({id:'other',runId:'r',requestId:request.id,decision:'allow_once'}),/过期/);
 broker.respond({id:'s',runId:'r',requestId:request.id,decision:'allow_once'});await pending;assert(!session.pendingApproval);assert.throws(()=>broker.respond({id:'s',runId:'r',requestId:request.id,decision:'allow_once'}));
 const controller=new AbortController();const cancelled=broker.authorize(session,'r','plot',{},controller.signal);await new Promise(r=>setImmediate(r));controller.abort();await assert.rejects(cancelled);assert(!session.pendingApproval);
 session.agentPermission='read_only';await assert.rejects(broker.authorize(session,'r','run_plot_code',{code:'fig=1'}),/只读/);assert(saved>0);
});
