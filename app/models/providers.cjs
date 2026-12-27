'use strict';
const {catalog,modelInfo,providerFor,chatGPTProvider}=require('./model-options.cjs');
const languages={'zh-Hans':'Simplified Chinese','zh-Hant':'Traditional Chinese',en:'English',ja:'Japanese',ko:'Korean'};
function prepareRequest(credential,model,body){
 const auth=typeof credential==='string'?{apiKey:credential}:credential;
 const item=modelInfo(model);if(!item)throw Error('未知模型');
 const provider=providerFor(model);
 if(auth.provider&&auth.provider!==provider)throw Error('密钥与模型服务商不匹配');
 const chatGPT=provider===chatGPTProvider.id;
 const p=chatGPT?chatGPTProvider:catalog.providers.find(x=>x.id===provider),b=structuredClone(body);
 b.model=model;b.messages??=[];
 if(provider==='deepseek'&&b.response_format?.type==='json_object'&&!b.messages.some(({role,content})=>
  (role==='system'||role==='user')&&(typeof content==='string'?/json/i.test(content):
   Array.isArray(content)&&content.some(part=>part.type==='text'&&/json/i.test(part.text))))){
  const first=b.messages[0];
  if(first?.role==='system'&&typeof first.content==='string')first.content+='\nReturn valid JSON.';
  else b.messages.unshift({role:'system',content:'Return valid JSON.'});
 }
 if(auth.language&&languages[auth.language]){
  // Keep the language preference in the stable prefix across tool turns.
  const hint=`Default prose to ${languages[auth.language]} unless the user requests another language. Preserve JSON keys, units, measurements, column and figure labels, and verbatim quotations.`;
  const first=b.messages[0];
  if(first?.role==='system'&&typeof first.content==='string')first.content+='\n'+hint;
  else b.messages.unshift({role:'system',content:hint});
 }
 const effort=b.reasoning_effort||(b.thinking?.type==='enabled'?'high':'none');
 const headers={'Authorization':'Bearer '+auth.apiKey,'Content-Type':'application/json'};
 let url=p.endpoint;
 if(provider==='qwen'){
  if(auth.region==='intl')url='https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions';
  delete b.thinking;delete b.reasoning_effort;
  b.enable_thinking=effort!=='none';b.preserve_thinking=false;
  if(b.enable_thinking)b.thinking_budget=catalog.efforts.find(x=>x.id===effort)?.extraTokens||4096;
  // Qwen's answer cap excludes thinking, unlike OpenAI/DeepSeek.
  b.max_completion_tokens=Math.max(64,(body.max_tokens||2048)-(b.enable_thinking?(catalog.efforts.find(x=>x.id===effort)?.extraTokens||0):0));delete b.max_tokens;
  if(b.enable_thinking)delete b.response_format;
 }else if(provider==='kimi'){
  delete b.reasoning_effort;delete b.temperature;delete b.top_p;b.thinking={type:effort==='none'?'disabled':'enabled'};
 }else if(provider==='openai'||chatGPT){
  if(chatGPT&&auth.billingChannel!=='chatgpt')throw Error('请通过 Nexo 连接 ChatGPT 套餐。');
  const input=b.messages.filter(x=>x.role!=='system').flatMap(x=>{
   if(x.providerItems)return x.providerItems;
   if(x.role==='tool')return [{type:'function_call_output',call_id:x.tool_call_id,output:x.content}];
   const items=[];
   if(x.content)items.push({role:x.role,content:typeof x.content==='string'?x.content:x.content.map(c=>c.type==='text'?{type:x.role==='assistant'?'output_text':'input_text',text:c.text}:{type:'input_image',image_url:c.image_url.url})});
   for(const t of x.tool_calls||[])items.push({type:'function_call',call_id:t.id,name:t.function.name,arguments:t.function.arguments,...(chatGPT?{namespace:'nexo'}:{})});
   return items;
  });
  // Responses validates JSON mode against input messages, not instructions.
  // Keep the requested format explicit even when the schema lives in system text.
  if(!b.tools && b.response_format && !input.some(x=>typeof x.content==='string'?/json/i.test(x.content):Array.isArray(x.content)&&x.content.some(c=>/json/i.test(c.text||''))))input.push({role:'user',content:'Return the requested result as JSON.'});
  const functions=b.tools?.map(t=>({type:'function',name:t.function.name,description:t.function.description,parameters:t.function.parameters,strict:false}));
  const tools=functions?.length ? (chatGPT ? [{type:'namespace',name:'nexo',description:'Tools executed by the local Nexo research workspace.',tools:functions}] : functions) : undefined;
  const lowEffort=chatGPT&&item.slug==='gpt-6.2-sol'&&!b.tools&&b.response_format?.type==='json_object'&&b.reasoning_effort==='low';
  const instructions=b.messages.filter(x=>x.role==='system').map(x=>x.content).join('\n');
  return {provider,url,headers,body:{model:chatGPT?item.slug:model,instructions,input,store:false,include:['reasoning.encrypted_content'],
   ...(chatGPT?{stream:true,...(lowEffort?{reasoning:{effort}}:{})}:{reasoning:{effort},max_output_tokens:Math.max(256,b.max_tokens||2048)}),
   ...(tools?{tools,tool_choice:b.tool_choice==='none'?'none':'auto'}:b.response_format?{text:{format:{type:'json_object'}}}:{})}};
 }else if(provider==='anthropic'){
  const messages=b.messages.filter(x=>x.role!=='system').map(x=>{
   if(x.providerContent)return {role:'assistant',content:x.providerContent};
   if(x.role==='tool')return {role:'user',content:[{type:'tool_result',tool_use_id:x.tool_call_id,content:x.content}]};
   const content=typeof x.content==='string'?(x.content?[{type:'text',text:x.content}]:[]):(x.content||[]).map(c=>{
   if(c.type==='text')return c;
   const match=/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/s.exec(c.image_url.url);if(!match)throw Error('图片格式不支持');
   return {type:'image',source:{type:'base64',media_type:match[1],data:match[2]}};
   });
   for(const t of x.tool_calls||[])content.push({type:'tool_use',id:t.id,name:t.function.name,input:JSON.parse(t.function.arguments)});
   return {role:x.role,content};
  });
  headers['anthropic-version']='2023-06-01';
  return {provider,url,headers,body:{model,system:b.messages.filter(x=>x.role==='system').map(x=>x.content).join('\n'),messages,...(b.tools?{tools:b.tools.map(t=>({name:t.function.name,description:t.function.description,input_schema:t.function.parameters})),tool_choice:{type:b.tool_choice==='none'?'none':'auto'}}:{}),max_tokens:Math.max(256,b.max_tokens||2048),thinking:{type:effort==='none'?'between_tools':'adaptive'},output_config:{effort:effort==='none'?'low':effort}}};
 }
 return {provider,url,headers,body:b};
}
function normalizeResponse(provider,r){
 if(provider==='openai'||provider==='chatgpt'){
  const content=(r.output||[]).filter(x=>x.type==='message').flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join('');
  const calls=(r.output||[]).filter(x=>x.type==='function_call').map(x=>({id:x.call_id,type:'function',function:{name:x.name,arguments:x.arguments}}));
  return {choices:[{finish_reason:r.status==='completed'?(calls.length?'tool_calls':'stop'):r.status==='incomplete'?'length':'aborted',message:{content,...(calls.length?{tool_calls:calls,providerItems:r.output}:{})}}],usage:r.usage?{prompt_tokens:r.usage.input_tokens,completion_tokens:r.usage.output_tokens,total_tokens:r.usage.total_tokens,prompt_tokens_details:r.usage.input_tokens_details}:undefined};
 }
 if(provider==='anthropic'){const prompt=(r.usage?.input_tokens||0)+(r.usage?.cache_read_input_tokens||0)+(r.usage?.cache_creation_input_tokens||0),calls=(r.content||[]).filter(x=>x.type==='tool_use').map(x=>({id:x.id,type:'function',function:{name:x.name,arguments:JSON.stringify(x.input)}}));return {choices:[{finish_reason:r.stop_reason==='end_turn'?'stop':r.stop_reason==='tool_use'?'tool_calls':r.stop_reason==='max_tokens'?'length':r.stop_reason||'aborted',message:{content:(r.content||[]).filter(x=>x.type==='text').map(x=>x.text).join(''),...(calls.length?{tool_calls:calls,providerContent:r.content}:{})}}],usage:r.usage?{prompt_tokens:prompt,completion_tokens:r.usage.output_tokens,total_tokens:prompt+(r.usage.output_tokens||0),prompt_cache_hit_tokens:r.usage.cache_read_input_tokens}:undefined};}
 return r;
}
module.exports={prepareRequest,normalizeResponse};
