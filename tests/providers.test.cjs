'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {catalog,withReasoning,validateOptions}=require('../app/models/model-options.cjs');
const {prepareRequest,normalizeResponse}=require('../app/models/providers.cjs');
const base=model=>({model,messages:[{role:'system',content:'Return JSON only.'},{role:'user',content:'Plot the measured data.'}],temperature:.2,response_format:{type:'json_object'},max_tokens:2048});
const auth=provider=>({provider,apiKey:'test-credential-not-valid',language:'ja'});
test('all catalog model and effort combinations produce provider-native bounded requests',()=>{
 for(const m of catalog.models)for(const effort of m.efforts){const request=prepareRequest(auth(m.provider),m.id,withReasoning(base(m.id),effort));assert(request.url.startsWith('https://'));assert.equal(request.provider,m.provider);assert.equal(request.body.model,m.id);assert(!JSON.stringify(request.body).includes('test-credential'));assert(JSON.stringify(request.body).includes('Japanese'));assert.equal(request.headers.Authorization,'Bearer test-credential-not-valid');if(['deepseek','kimi','anthropic'].includes(m.provider))assert(request.body.max_tokens<=30720);if(m.provider==='openai'){assert.equal(request.body.store,false);assert.equal(request.body.reasoning.effort,effort);assert(!('messages' in request.body));assert(!('thinking' in request.body));}if(m.provider==='qwen'){assert.equal(request.body.enable_thinking,effort!=='none');assert.equal(request.body.preserve_thinking,false);assert.equal(request.body.max_completion_tokens,2048);assert(!('reasoning_effort' in request.body));const budget=request.body.thinking_budget;if(effort==='low')assert(budget<=4096);if(effort==='medium')assert(budget>4096&&budget<=16384);if(effort==='xhigh')assert(budget>16384&&budget<=262144);}if(m.provider==='anthropic'){assert(!('temperature' in request.body));assert.equal(request.body.thinking.type,effort==='none'?'between_tools':'adaptive');}if(m.provider==='kimi'){assert(!('reasoning_effort' in request.body));assert(!('temperature' in request.body));}}
});
test('API keys cannot cross providers; unsupported models and efforts fail locally',()=>{assert.throws(()=>prepareRequest(auth('deepseek'),'gpt-6.1-terra',base('gpt-6.1-terra')),/不匹配/);assert.throws(()=>validateOptions({model:'unknown',reasoningEffort:'none'}));assert.throws(()=>withReasoning(base('kimi-k2.6'),'max'));assert.throws(()=>withReasoning(base('deepseek-flash'),'medium'));const q=prepareRequest({...auth('qwen'),region:'intl'},'qwen3.8-flash',base('qwen3.8-flash'));assert(q.url.includes('dashscope-intl'));});
test('all providers preserve the exhausted-budget prohibition on further tool calls',()=>{
 const tools=[{type:'function',function:{name:'list_workspace',description:'Read workspace',parameters:{type:'object',properties:{}}}}];
 for(const m of catalog.models){const body={...base(m.id),tools,tool_choice:'none'},request=prepareRequest(auth(m.provider),m.id,body);assert.equal(m.provider==='anthropic'?request.body.tool_choice.type:request.body.tool_choice,'none',m.id);assert.equal(request.body.tools.length,1);}
});
test('image blocks remain real multimodal input on native provider APIs',()=>{const b=base('gpt-6.1-terra');b.messages[1].content=[{type:'text',text:'Inspect image'},{type:'image_url',image_url:{url:'data:image/png;base64,aW1hZ2U='}}];const g=prepareRequest(auth('openai'),b.model,b);assert.equal(g.body.input[0].content[1].type,'input_image');b.model='claude-sonnet-5-5';const c=prepareRequest(auth('anthropic'),b.model,b);assert.equal(c.body.messages[0].content[1].source.media_type,'image/png');assert.equal(c.body.messages[0].content[1].source.data,'aW1hZ2U=');});
test('interrupted responses cannot masquerade as completed plot JSON',()=>{for(const status of ['incomplete','failed','cancelled']){const r=normalizeResponse('openai',{status,output:[{type:'message',content:[{type:'output_text',text:'{"style":{}}'}]}]});assert.notEqual(r.choices[0].finish_reason,'stop');}const c=normalizeResponse('anthropic',{stop_reason:'max_tokens',content:[{type:'text',text:'{}'}]});assert.equal(c.choices[0].finish_reason,'length');const okay=normalizeResponse('anthropic',{stop_reason:'end_turn',content:[{type:'thinking',thinking:'hidden'},{type:'text',text:'{}'}],usage:{input_tokens:10,output_tokens:5,cache_read_input_tokens:7,cache_creation_input_tokens:3}});assert.equal(okay.choices[0].message.content,'{}');assert.equal(okay.usage.prompt_tokens,20);assert.equal(okay.usage.total_tokens,25);});

test('Responses JSON mode places JSON instruction in input even if system carries schema',()=>{
 const b=base('gpt-6.1-terra');const r=prepareRequest(auth('openai'),b.model,b);assert.equal(r.body.input.at(-1).content,'Return the requested result as JSON.');
 b.messages[1].content='Return JSON style.';assert.equal(prepareRequest(auth('openai'),b.model,b).body.input.length,1);
 b.tools=[{type:'function',function:{name:'read',parameters:{type:'object'}}}];assert(!prepareRequest(auth('openai'),b.model,b).body.text);
});


test('interface language is a default and cannot override an explicit output-language request',()=>{
 const b=base('deepseek-flash');b.messages[1].content='Use English for generated records and analysis; preserve original source labels.';const r=prepareRequest({...auth('deepseek'),language:'zh-Hans'},b.model,b);const rule=r.body.messages[0].content;assert(rule.startsWith(b.messages[0].content));assert(rule.includes('Simplified Chinese unless the user requests another language'));assert.equal(r.body.messages.length,b.messages.length);assert.equal(r.body.messages[1].content,b.messages[1].content);assert(rule.includes('column and figure labels, and verbatim quotations'));
});

test('low effort for subscription analysis is opt-in and confined to supported structured requests',()=>{
 const model='chatgpt:gpt-6.2-sol';
 const key={...auth('chatgpt'),billingChannel:'chatgpt'};
 const send=(extra,id=model)=>prepareRequest(key,id,{...base(id),...extra}).body;
 const low={reasoning_effort:'low'};
 assert.deepEqual(send(low).reasoning,{effort:'low'});
 for(const request of [send({}),send({reasoning_effort:'none'}),send({...low,response_format:undefined}),
  send(low,'chatgpt:other'),send({...low,tools:[{function:{name:'inspect',parameters:{type:'object'}}}]})]){
  assert.equal(request.reasoning,undefined);
  assert.equal(request.stream,true);
  assert.equal(request.store,false);
 }
});
