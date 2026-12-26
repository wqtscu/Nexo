const {test}=require('node:test');const assert=require('node:assert/strict');const {parsePatch,payload,requestPatch,requestDataset,callDeepSeek,setUsageReporter}=require('../app/models/services.cjs');
const response=(text,finish='stop')=>({choices:[{finish_reason:finish,message:{content:text}}]});
test('valid style patch parses',()=>assert.equal(parsePatch(response('{"style":{"line_pt":1.1}}')).style.line_pt,1.1));
test('model cannot supply mass or code',()=>{for(const key of ['active_mass_g','method','data_path','javascript'])assert.throws(()=>parsePatch(response(JSON.stringify({[key]:1}))))});
test('invalid envelopes rejected',()=>{for(const t of ['null','[]','not json','{"error":"缺少质量"}'])assert.throws(()=>parsePatch(response(t)))});
test('truncated JSON rejected',()=>assert.throws(()=>parsePatch(response('{}','length'))));
test('invalid style or unknown keys rejected',()=>{for(const t of ['{"style":[]}','{"style":{"smooth":true}}'])assert.throws(()=>parsePatch(response(t)))});
test('cloud payload disables thinking and transmits context only',()=>{const p=payload('倍率性能',{plot_type:'rate'},{columns:['current_A'],has_verified_mass:false},['线宽调整'],'deepseek-flash');assert.equal(p.thinking.type,'disabled');assert.equal(p.response_format.type,'json_object');assert.ok(!JSON.stringify(p).includes('API_KEY'));assert.ok(!JSON.stringify(p).includes('raw_rows'))});

test('invalid schema gets one bounded repair attempt',async()=>{const original=global.fetch;let calls=0;global.fetch=async()=>({ok:true,json:async()=>response(++calls===1?'{"type":"rate"}':'{"plot_type":"rate"}')});try{const p=await require('../app/models/services.cjs').requestPatch('dummy-local-test-key','deepseek-flash',{messages:[]});assert.equal(p.plot_type,'rate');assert.equal(calls,2)}finally{global.fetch=original}});
test('model clarification does not trigger repair',async()=>{const original=global.fetch;let calls=0;global.fetch=async()=>({ok:true,json:async()=>{calls++;return response('{"error":"缺少质量"}')}});try{await assert.rejects(require('../app/models/services.cjs').requestPatch('dummy-local-test-key','deepseek-flash',{messages:[]}));assert.equal(calls,1)}finally{global.fetch=original}});

test('vision uses real image block only when enabled',()=>{const image='data:image/png;base64,TEST';const b=payload('移动图例',{}, {},[],'deepseek-flash',image);assert.equal(b.messages[1].content[1].type,'image_url');assert.equal(b.messages[1].content[1].image_url.url,image);const off=payload('移动图例',{}, {},[],'deepseek-flash');assert.equal(typeof off.messages[1].content,'string')});
test('advanced figure properties and dataset choice accepted; executable keys remain rejected',()=>{const r=parsePatch({choices:[{finish_reason:'stop',message:{content:JSON.stringify({dataset_id:'opaque-id',style:{title:'ABC',xlabel:'Q',colors:{'*':'#112233'},annotations:[{text:'x',x:.2,y:.3}],y2lim:[90,100]}})}}]});assert.equal(r.style.title,'ABC');assert.throws(()=>parsePatch({choices:[{finish_reason:'stop',message:{content:'{"style":{"eval":"run"}}'}}]}))});


test('Automatic dataset selection cannot rewrite the chart or choose an invented table',async()=>{const original=global.fetch;let calls=0;global.fetch=async()=>({ok:true,json:async()=>response(++calls===1?'{"dataset_id":"fake","plot_type":"rate"}':'{"dataset_id":"available-id"}')});try{const id=await require('../app/models/services.cjs').requestDataset('dummy-local-key','deepseek-flash','循环图',{plot_type:'cycling'},[{id:'available-id',capabilities:['cycling']}]);assert.equal(id,'available-id');assert.equal(calls,2)}finally{global.fetch=original}});
test('No compatible dataset is reported directly without a manual selection question',async()=>{const original=global.fetch;let calls=0;global.fetch=async()=>({ok:true,json:async()=>{calls++;return response('{"error":"没有兼容数据，无法绘制"}')}});try{await assert.rejects(require('../app/models/services.cjs').requestDataset('dummy-local-key','deepseek-flash','循环图',{plot_type:'cycling'},[{id:'available-id'}]),/没有兼容数据/);assert.equal(calls,1)}finally{global.fetch=original}});

test('chat import tool and independent curve configuration are representable',()=>{assert.equal(parsePatch(response('{"import_data":"file"}')).import_data,'file');const c=parsePatch(response('{"layers":[{"dataset_id":"opaque"}],"derived_series":[{"id":"scaled","source":"*","label":"scaled","y_scale":1.2}],"style":{"ylim":[3000,null],"point_labels":{"enabled":true,"fields":["rate","y"]}}}'));assert.equal(c.style.ylim[1],null);assert.equal(c.derived_series[0].y_scale,1.2)});

test('Only normal completion may apply a patch, even when interrupted output is valid JSON',()=>{
 for(const reason of ['length','content_filter','insufficient_system_resource','aborted','tool_calls','future_reason',null]){
  assert.throws(()=>parsePatch(response('{"style":{"title":"partial"}}',reason)),e=>e.code==='MODEL_INCOMPLETE'&&e.finishReason===reason);
 }
 for(const value of [{choices:[{message:{content:'{}'}}]},{choices:[]},null])assert.throws(()=>parsePatch(value),e=>e.code==='MODEL_INCOMPLETE');
});

test('Incomplete model responses never consume JSON repair budget or trigger another request',async()=>{
 const original=global.fetch;
 try{for(const reason of ['length','content_filter','insufficient_system_resource','aborted','tool_calls',null]){
  let calls=0;global.fetch=async()=>{calls++;return {ok:true,json:async()=>response('{"style":{"title":"partial"}}',reason)}};
  const budget={remaining:1};await assert.rejects(requestPatch('local-dummy-key','deepseek-flash',{messages:[]},undefined,budget),e=>e.code==='MODEL_INCOMPLETE');
  assert.equal(calls,1);assert.equal(budget.remaining,1);
 }}finally{global.fetch=original}
});

test('The shared API boundary rejects interrupted output for all callers while retaining reported usage',async()=>{
 const original=global.fetch,entries=[];setUsageReporter(entry=>entries.push(entry));
 global.fetch=async()=>({ok:true,json:async()=>({...response('{"connected":true}','aborted'),usage:{prompt_tokens:30,completion_tokens:5,total_tokens:35}})});
 try{await assert.rejects(callDeepSeek('local-dummy-key','deepseek-flash',{}),e=>e.code==='MODEL_INCOMPLETE');assert.equal(entries.length,1);assert.equal(entries[0].total,35)}finally{global.fetch=original;setUsageReporter(null)}
});

test('Dataset selection rejects incomplete status without accepting a valid-looking ID or repairing it',async()=>{
 const original=global.fetch;
 try{for(const reason of ['length','content_filter','insufficient_system_resource','aborted',null]){
  let calls=0;global.fetch=async()=>{calls++;return {ok:true,json:async()=>response('{"dataset_id":"real-table"}',reason)}};
  await assert.rejects(requestDataset('local-dummy-key','deepseek-flash','科研图',{},[{id:'real-table'}]),e=>e.code==='MODEL_INCOMPLETE');assert.equal(calls,1);
 }}finally{global.fetch=original}
});

test('HTTP failures report actionable Chinese categories without reparsing error bodies or retrying',async()=>{
 const original=global.fetch;
 try{for(const [status,pattern] of [[400,/请求格式/],[401,/Key 无效/],[402,/余额不足/],[422,/请求参数/],[429,/请求过多/],[500,/服务暂时不可用/],[503,/服务繁忙/],[418,/HTTP 418/]]){
  let calls=0;global.fetch=async()=>{calls++;return {ok:false,status,json:async()=>{throw Error('Error bodies must not be consumed or exposed')}}};
  await assert.rejects(requestPatch('local-dummy-key','deepseek-flash',{messages:[]}),e=>e.code==='API_HTTP_ERROR'&&e.status===status&&pattern.test(e.message));assert.equal(calls,1);
 }}finally{global.fetch=original}
});

test('Network errors, timeouts and cancellation have distinct safe errors and no implicit retries',async()=>{
 const original=global.fetch;
 try{for(const [error,code,name,pattern] of [[new TypeError('network details with private token'),'NETWORK_ERROR','Error',/网络/],[new DOMException('private timeout detail','TimeoutError'),'REQUEST_TIMEOUT','TimeoutError',/超时/],[new DOMException('private abort detail','AbortError'),'REQUEST_CANCELLED','AbortError',/取消/]]){
  let calls=0;global.fetch=async()=>{calls++;throw error};
  await assert.rejects(requestPatch('local-dummy-key','deepseek-flash',{messages:[]}),e=>e.code===code&&e.name===name&&pattern.test(e.message)&&!e.message.includes('private'));assert.equal(calls,1);
 }}finally{global.fetch=original}
});

test('A previously cancelled request never contacts the provider',async()=>{
 const original=global.fetch,controller=new AbortController();controller.abort(Error('private cancellation reason'));let calls=0;
 global.fetch=async()=>{calls++;throw Error('Should not fetch')};
 try{await assert.rejects(callDeepSeek('local-dummy-key','deepseek-flash',{},controller.signal),e=>e.code==='REQUEST_CANCELLED'&&e.name==='AbortError'&&!e.message.includes('private'));assert.equal(calls,0)}finally{global.fetch=original}
});

test('Response-body failures distinguish invalid API JSON from an interrupted transport',async()=>{
 const original=global.fetch;
 try{for(const [error,code] of [[new SyntaxError('private invalid JSON'),'INVALID_API_RESPONSE'],[new TypeError('private dropped connection'),'NETWORK_ERROR'],[new DOMException('private timeout','TimeoutError'),'REQUEST_TIMEOUT'],[new DOMException('private cancel','AbortError'),'REQUEST_CANCELLED']]){
  let calls=0;global.fetch=async()=>{calls++;return {ok:true,json:async()=>{throw error}}};
  await assert.rejects(requestPatch('local-dummy-key','deepseek-flash',{messages:[]}),e=>e.code===code&&!e.message.includes('private'));assert.equal(calls,1);
 }}finally{global.fetch=original}
});

test('Usage persistence failure cannot hide a successful billed response or cause another model call',async()=>{
 const original=global.fetch,warn=console.warn,logs=[];console.warn=message=>logs.push(message);
 try{for(const reporter of [()=>{throw Error('private storage path')},async()=>{throw Error('private storage path')}]){
  let calls=0;setUsageReporter(reporter);global.fetch=async()=>{calls++;return {ok:true,json:async()=>response('{"style":{"title":"Kept"}}')}};
  assert.equal((await requestPatch('local-dummy-key','deepseek-flash',{messages:[]})).style.title,'Kept');assert.equal(calls,1);
 }assert.equal(logs.length,2);assert(logs.every(x=>x.includes('用量统计未保存')&&!x.includes('private')))}finally{global.fetch=original;console.warn=warn;setUsageReporter(null)}
});

test('JSON repair preserves the scientific request and introduces no battery-specific example',async()=>{
 const original=global.fetch,requests=[];
 global.fetch=async(_url,options)=>{requests.push(JSON.parse(options.body));return {ok:true,json:async()=>response(requests.length===1?'{"config":{"plot_type":"scatter"}}':'{"plot_type":"scatter","mapping":{"x":"length_mm","y":["mass_g"]}}')}};
 const body={messages:[{role:'user',content:'按长度与体重绘制散点图'}]};
 try{const patch=await requestPatch('local-dummy-key','deepseek-flash',body);assert.equal(patch.plot_type,'scatter');assert.equal(requests.length,2);assert.equal(body.messages.length,1);const repair=requests[1].messages.at(-1).content;assert.match(repair,/original requested plot type, variables, units, methods/);assert.doesNotMatch(repair,/"plot_type":"rate"|"capacity_unit"|"cycles"/)}finally{global.fetch=original}
});

test('native Agent transport accepts completed tool calls only when tools were advertised',async()=>{
 const original=global.fetch;global.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[{id:'a',type:'function',function:{name:'list_workspace',arguments:'{}'}}]}}]})});
 try{const r=await callDeepSeek('local-test-key','deepseek-flash',{messages:[],tools:require('../app/agent/agent-tools.cjs').TOOLS});assert.equal(r.choices[0].finish_reason,'tool_calls');await assert.rejects(callDeepSeek('local-test-key','deepseek-flash',{messages:[]}),e=>e.code==='MODEL_INCOMPLETE');}finally{global.fetch=original}
});

test('native Agent repairs truncated tool output across the real transport boundary before executing',async()=>{
 const original=global.fetch,requests=[];
 global.fetch=async(_url,options)=>{requests.push(JSON.parse(options.body));return {ok:true,json:async()=>({choices:[{finish_reason:requests.length===1?'length':'tool_calls',message:{content:null,tool_calls:[{id:'retry-'+requests.length,type:'function',function:{name:'list_workspace',arguments:requests.length===1?'{':'{}'}}]}}]})}};
 try{
  const next=require('../app/agent/native-agent.cjs').createNativeNext({model:'deepseek-flash',instruction:'inspect',initialContext:{},reasoning:b=>b,request:(body,signal)=>callDeepSeek('local-dummy-key','deepseek-flash',body,signal)});
  const command=await next({history:[],remaining:24});
  assert.deepEqual(command,{tool:'list_workspace',args:{}});assert.equal(requests.length,2);assert(requests[1].max_tokens>requests[0].max_tokens);
  assert(!requests[1].messages.some(m=>m.tool_calls?.some(t=>t.id==='retry-1')));
 }finally{global.fetch=original}
});
