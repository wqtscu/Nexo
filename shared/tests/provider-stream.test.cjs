'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {readStream}=require('../../app/models/provider-stream.cjs');
const packet=x=>'data: '+(typeof x==='string'?x:JSON.stringify(x))+'\r\n\r\n';
function response(events,after=()=>{}){return {body:(async function*(){for(const x of events){const b=Buffer.from(packet(x));for(let n=0;n<b.length;n+=7)yield b.subarray(n,n+7);after(x)}})()}}
test('chat SSE forwards Chinese text before completion, preserves usage/tool JSON and hides reasoning',async()=>{
 let displayed='',seenBeforeDone=false;
 const chunks=[{choices:[{delta:{content:'正在分析',reasoning_content:'hidden'}}]},{choices:[{delta:{content:'数据。',tool_calls:[{index:0,id:'t1',function:{name:'plot',arguments:'{"x":'}}]}}]},{choices:[{delta:{tool_calls:[{index:0,function:{arguments:'1}'}}]},finish_reason:'tool_calls'}]},{choices:[],usage:{prompt_tokens:123}},'[DONE]'];
 const result=await readStream(response(chunks,x=>{if(x===chunks[0])seenBeforeDone=displayed==='正在分析'}),'deepseek',{onText:x=>displayed+=x});
 assert(seenBeforeDone);assert.equal(displayed,'正在分析数据。');assert.equal(result.usage.prompt_tokens,123);assert.equal(result.choices[0].message.tool_calls[0].function.arguments,'{"x":1}');assert.equal(result.choices[0].finish_reason,'tool_calls');
});
test('OpenAI forwards only public text and returns authoritative terminal object',async()=>{
 let text='';const final={id:'r',status:'completed',output:[]};const r=await readStream(response([{type:'response.reasoning_text.delta',delta:'secret'},{type:'response.output_text.delta',delta:'Public'},{type:'response.function_call_arguments.delta',delta:'{}'},{type:'response.completed',response:final}]),'openai',{onText:x=>text+=x});assert.equal(text,'Public');assert.deepEqual(r,final);
});
test('Anthropic assembles interleaved text, thinking, tool input and usage',async()=>{
 const e=[{type:'message_start',message:{id:'a',usage:{input_tokens:10}}},{type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}},{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'private'}},{type:'content_block_start',index:1,content_block:{type:'text',text:''}},{type:'content_block_delta',index:1,delta:{type:'text_delta',text:'hello'}},{type:'content_block_start',index:2,content_block:{type:'tool_use',id:'x',name:'plot',input:{}}},{type:'content_block_delta',index:2,delta:{type:'input_json_delta',partial_json:'{"a":'}},{type:'content_block_delta',index:2,delta:{type:'input_json_delta',partial_json:'2}'}},{type:'content_block_stop',index:2},{type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:5}},{type:'message_stop'}];let text='';const r=await readStream(response(e),'anthropic',{onText:x=>text+=x});assert.equal(text,'hello');assert.deepEqual(r.content[2].input,{a:2});assert.equal(r.usage.input_tokens,10);assert.equal(r.usage.output_tokens,5);
});
test('truncated, malformed and aborted streams never return a tool response',async()=>{
 await assert.rejects(readStream(response([{choices:[{delta:{tool_calls:[{index:0,function:{arguments:'{"x":'}}]}}]}]),'deepseek'),/中断/);
 await assert.rejects(readStream(response(['{broken','[DONE]']),'deepseek'),SyntaxError);
 const c=new AbortController();c.abort();await assert.rejects(readStream(response(['[DONE]']),'openai',{signal:c.signal}),{name:'AbortError'});
});
test('service requests streaming, normalizes usage, and accepts JSON fallback without re-request',async()=>{
 const old=global.fetch,service=require('../../app/models/services.cjs');let count=0,seen='';global.fetch=async(_url,opts)=>{count++;assert.equal(JSON.parse(opts.body).stream,true);return {ok:true,headers:new Headers({'Content-Type':'text/event-stream'}),...response([{choices:[{delta:{content:'hello'},finish_reason:'stop'}]},{usage:{prompt_tokens:2,completion_tokens:1},choices:[]},'[DONE]'])}};
 try{const r=await service.callDeepSeek('synthetic-test-key','deepseek-flash',{},undefined,{onText:x=>seen+=x});assert.equal(seen,'hello');assert.equal(r.choices[0].message.content,'hello');assert.equal(count,1);
 global.fetch=async()=>{count++;return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'fallback'}}]})}};assert.equal((await service.callDeepSeek('synthetic-test-key','deepseek-flash',{},undefined,{onText:()=>{}})).choices[0].message.content,'fallback');assert.equal(count,2);
 }finally{global.fetch=old}
});
test('DeepSeek structured requests explicitly ask for JSON',()=>{
 const {prepareRequest}=require('../../app/models/providers.cjs');
 const body={response_format:{type:'json_object'},messages:[{role:'system',content:'Translate these passages.'},{role:'user',content:'A passage.'}]};
 const prepare=value=>prepareRequest('synthetic-test-key','deepseek-flash',value).body;
 assert.equal(prepare(body).messages[0].content,'Translate these passages.\nReturn valid JSON.');
 assert.equal(body.messages[0].content,'Translate these passages.');
 body.messages[1].content='Please return JSON.';
 assert.deepEqual(prepare(body).messages,body.messages);
});
test('oversized DeepSeek requests fail before transport with actionable feedback',async()=>{
 const {callDeepSeek}=require('../../app/models/services.cjs');
 const original=global.fetch;let calls=0;
 global.fetch=async()=>{calls++;throw Error('Transport must stay unused')};
 try {
  const body={messages:[{role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,'+'A'.repeat(48*1024**2)}}]}]};
  await assert.rejects(callDeepSeek('synthetic-test-key','deepseek-flash',body),{code:'MODEL_REQUEST_TOO_LARGE'});
  assert.equal(calls,0);
 } finally {global.fetch=original}
});
for(const provider of ['deepseek','openai','anthropic'])test(provider+' completes at the protocol terminator even when HTTP remains open',async()=>{
 const events=provider==='deepseek'?[{choices:[{delta:{content:'done'},finish_reason:'stop'}]},'[DONE]']:provider==='openai'?[{type:'response.completed',response:{status:'completed',output:[]}}]:[{type:'message_start',message:{content:[],usage:{}}},{type:'message_delta',delta:{stop_reason:'end_turn'}},{type:'message_stop'}];
 let closed=false,controller;const body=new ReadableStream({start(c){controller=c;for(const event of events)c.enqueue(Buffer.from(packet(event)))},cancel(){closed=true}});
 let timer;const job=readStream({body},provider);
 try{await Promise.race([job,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Completed stream still waits for EOF')),150)})]);assert(closed,'completed response releases the transport reader');}
 finally{clearTimeout(timer);if(!closed)controller.close();await job.catch(()=>{});}
});
