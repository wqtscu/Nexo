'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {callDeepSeek,setUsageReporter}=require('../app/models/services.cjs');
const {retryAfterMs}=require('../app/models/deepseek-retry.cjs');

const tools=[{type:'function',function:{name:'list_workspace',parameters:{type:'object',properties:{}}}}];
const invoke=(options,signal,body={messages:[],tools},model='deepseek-flash')=>
 callDeepSeek('test-placeholder',model,body,signal,options);
const declined=(status,retryAfter)=>new Response(null,{status,headers:retryAfter?{'Retry-After':retryAfter}:{}});
function fake(t,send){
 const requests=[];
 t.mock.method(global,'fetch',async(_url,{body,signal})=>{
  requests.push({body,signal});
  return send(requests.length);
 });
 return requests;
}

test('Retry-After respects delta seconds and future HTTP dates',()=>{
 const now=Date.UTC(2026,11,12);
 assert.equal(retryAfterMs(' 5 ',now),5000);
 assert.equal(retryAfterMs(new Date(now+7000).toUTCString(),now),7000);
 for(const v of ['-1','1.2','bad date GMT',null,'',new Date(now-1000).toUTCString()])assert.equal(retryAfterMs(v,now),0);
});

test('retry only the declined model request, keeping the accepted stream and its usage single',async t=>{
 const events=[],tokens=[],text=[];
 let checked=0,cancelled=false;
 setUsageReporter(entry=>tokens.push(entry.total));
 t.after(()=>setUsageReporter(null));
 const requests=fake(t,n=>{
  if(n===1)return new Response(new ReadableStream({cancel(){cancelled=true}}),{status:429,headers:{'Retry-After':'1'}});
  const msg={choices:[{delta:{content:'done'},finish_reason:'stop'}],usage:{prompt_tokens:7,completion_tokens:3,total_tokens:10}};
  return new Response('data: '+JSON.stringify(msg)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 });
 await invoke({onRetry:e=>events.push(e),onText:s=>text.push(s),beforeRetry:async()=>{checked++}});
 assert.equal(requests.length,2);
 assert.equal(requests[0].body,requests[1].body);
 assert.equal(requests[0].signal,requests[1].signal);
 assert.equal(checked,1);
 assert.ok(cancelled);
 assert.deepEqual(events,[{attempt:2,status:429,delayMs:1000}]);
 assert.deepEqual(text,['done']);
 assert.deepEqual(tokens,[10]);
});

test('a refused connection and server overload respect the shared attempt limit',async t=>{
 const events=[];
 const requests=fake(t,n=>{
  if(n===1)throw new TypeError('private network detail',{cause:{code:'ECONNREFUSED'}});
  return declined(n===2?503:500);
 });
 await assert.rejects(invoke({onRetry:e=>events.push(e)}),{code:'API_HTTP_ERROR',status:500});
 assert.equal(requests.length,3);
 assert.deepEqual(events.map(e=>[e.attempt,e.status]),[[2,null],[3,503]]);
 assert.ok(events[1].delayMs>events[0].delayMs);
 assert.ok(!JSON.stringify(events).includes('private'));
});

test('never shorten a long Retry-After or retry an ambiguous refusal',async t=>{
 let reply;
 const requests=fake(t,()=>reply);
 const events=[];
 for(const status of [400,401,402,403,422,502,504,429,503]){
  reply=declined(status,status===429?'11':status===503?'600':null);
  await assert.rejects(invoke({onRetry:e=>events.push(e)}),{code:'API_HTTP_ERROR',status});
 }
 assert.equal(requests.length,9);
 assert.deepEqual(events,[]);
});

test('the total wait bound covers every Retry-After, not just one response',async t=>{
 const requests=fake(t,n=>declined(429,n===1?'1':'10'));
 const events=[];
 await assert.rejects(invoke({onRetry:e=>events.push(e)}),{status:429});
 assert.equal(requests.length,2);
 assert.deepEqual(events,[{attempt:2,status:429,delayMs:1000}]);
});

test('a transient refusal after a completed tool resends only the model request and its single observation',async t=>{
 const {runAgent}=require('../app/agent/workspace-agent.cjs');
 const {createNativeNext}=require('../app/agent/native-agent.cjs');
 let executions=0;
 const requests=fake(t,n=>{
  if(n===2)return declined(429);
  const message=n===1?{content:null,tool_calls:[{id:'list-1',type:'function',function:{name:'list_workspace',arguments:'{}'}}]}:{content:'done'};
  return Response.json({choices:[{finish_reason:n===1?'tool_calls':'stop',message}]});
 });
 const next=createNativeNext({model:'deepseek-flash',instruction:'inspect',initialContext:{},reasoning:b=>b,
  request:(body,signal)=>invoke(undefined,signal,body)});
 const result=await runAgent({context:()=>({}),onStep:()=>{},next,execute:async name=>{
  assert.equal(name,'list_workspace');executions++;return {example:'ok'};
 }});
 assert.equal(result,'done');
 assert.equal(executions,1);
 assert.equal(requests.length,3);
 assert.equal(requests[1].body,requests[2].body);
 assert.equal(JSON.parse(requests[2].body).messages.filter(m=>m.role==='tool'&&m.tool_call_id==='list-1').length,1);
});

test('a failed or incomplete response cannot repeat a submitted operation',async t=>{
 let send;
 const requests=fake(t,()=>send());
 const events=[],text=[];
 const responses=[
  ()=>{throw new TypeError('ambiguous',{cause:{code:'ECONNRESET'}})},
  ()=>{throw new TypeError('ambiguous',{cause:{code:'ETIMEDOUT',syscall:'read'}})},
  ()=>{throw new TypeError('ambiguous',{cause:new AggregateError([{code:'EAI_AGAIN'},{code:'EPIPE'}])})},
  ()=>({ok:true,json:async()=>{throw new Error('body failed',{cause:{code:'ECONNREFUSED'}})}}),
  ()=>new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',{headers:{'content-type':'text/event-stream'}})
 ];
 for(send of responses)await assert.rejects(invoke({onText:e=>text.push(e),onRetry:e=>events.push(e)}),{code:'NETWORK_ERROR'});
 assert.deepEqual(text,['partial']);
 assert.equal(requests.length,responses.length);
 assert.deepEqual(events,[]);
});

test('cancel and timeout stop the wait before a second fetch',async t=>{
 const requests=fake(t,()=>declined(500));
 for(const [name,code] of [['AbortError','REQUEST_CANCELLED'],['TimeoutError','REQUEST_TIMEOUT']]){
  const controller=new AbortController();
  await assert.rejects(invoke({onRetry:()=>controller.abort(new DOMException('private',name))},controller.signal),
   e=>e.code===code&&!e.message.includes('private'));
 }
 assert.equal(requests.length,2);
});

test('permission withdrawal during the wait blocks replay even with a broken progress listener',async t=>{
 const requests=fake(t,()=>declined(503));
 const options={onRetry:()=>Promise.reject(new Error('listener failure')),beforeRetry:async()=>{throw Error('access revoked')}};
 await assert.rejects(invoke(options),/access revoked/);
 assert.equal(requests.length,1);
});

test('unrelated providers and ordinary non-agent JSON requests stay single-shot',async t=>{
 const requests=fake(t,()=>declined(429));
 await assert.rejects(invoke(undefined,undefined,{messages:[]}),{status:429});
 await assert.rejects(invoke({onText:()=>{}},undefined,{messages:[],tools},'kimi-k2.6'),{status:429});
 assert.equal(requests.length,2);
});
