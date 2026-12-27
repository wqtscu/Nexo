'use strict';
// Forward only internally consistent token counts, never the failed response,
// its error text or its partial tool arguments. Missing cache data stays unknown.
function failedUsage(usage){
 const {input_tokens:prompt,output_tokens:completion,total_tokens:total,input_tokens_details:details}=usage??{};
 const count=n=>Number.isSafeInteger(n)&&n>=0;
 if(!count(prompt)||!count(completion)||!count(total)||prompt+completion!==total)return;
 if(details!=null&&(typeof details!=='object'||Array.isArray(details)))return;
 const cached=details?.cached_tokens;
 if(cached!==undefined&&(!count(cached)||cached>prompt))return;
 return {prompt_tokens:prompt,completion_tokens:completion,total_tokens:total,prompt_cache_hit_tokens:cached};
}
// Assemble a complete protocol response before any tool is validated or run.
// Only public answer text is forwarded; thinking and tool JSON stay internal.
async function readStream(response,provider,{onText=()=>{},signal,onFailedUsage}={}){
 const decoder=new TextDecoder(),calls=new Map();let pending='',bytes=0,terminal=false,result=null;
 const chat={choices:[{finish_reason:null,message:{role:'assistant',content:''}}]};
 let claude={content:[],usage:{}},argumentText=new Map(),closedBlocks=new Set();
 const emit=text=>{if(typeof text==='string'&&text)onText(text)};
 function invalidStream(message){
  return provider==='chatgpt'?Object.assign(Error('ChatGPT 回复不完整或格式异常，请重试。'),{code:'CHATGPT_INVALID_STREAM'}):Error(message);
 }
 function event(packet){
  const data=packet.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).replace(/^ /,'')).join('\n');
  if(!data)return;if(data==='[DONE]'){terminal=true;return}
  let e;
  try{e=JSON.parse(data)}catch(error){if(provider==='chatgpt')throw invalidStream();throw error}
  if(e?.error||e?.type==='error'||e?.type==='response.failed'){
   if((provider==='openai'||provider==='chatgpt')&&e.type==='response.failed'&&e.response?.status==='failed'){
    const counts=failedUsage(e.response.usage);
    if(counts)onFailedUsage?.(counts);
   }
   if(provider==='chatgpt')throw require('./chatgpt-plan.cjs').planError(e.response?.error||e.error||e,undefined,response.headers?.get('x-request-id'));
   throw Error('模型流式响应失败，未执行未完成的工具。');
  }
  if(provider==='chatgpt'&&typeof e?.type!=='string')throw invalidStream();
  if(provider==='openai'||provider==='chatgpt'){
   if(e.type==='response.output_text.delta')emit(e.delta);
   if(e.type==='response.completed'||e.type==='response.incomplete'){
    if(provider==='chatgpt'&&(e.response?.status!==e.type.slice('response.'.length)||!Array.isArray(e.response.output)))throw invalidStream();
    result=e.response;terminal=true;
   }
  }else if(provider==='anthropic'){
   if(e.type==='message_start')claude={...e.message,content:[],usage:{...e.message.usage}};
   if(e.type==='content_block_start'){claude.content[e.index]={...e.content_block};if(e.content_block.type==='text')emit(e.content_block.text)}
   if(e.type==='content_block_delta'){
    const b=claude.content[e.index],d=e.delta;if(!b)throw Error('Invalid streaming block');
    if(d.type==='text_delta'){b.text=(b.text||'')+d.text;emit(d.text)}
    else if(d.type==='input_json_delta')argumentText.set(e.index,(argumentText.get(e.index)||'')+d.partial_json);
    else if(d.type==='thinking_delta')b.thinking=(b.thinking||'')+d.thinking;
    else if(d.type==='signature_delta')b.signature=(b.signature||'')+d.signature;
   }
   if(e.type==='content_block_stop'){closedBlocks.add(e.index);if(argumentText.has(e.index))claude.content[e.index].input=JSON.parse(argumentText.get(e.index));}
   if(e.type==='message_delta'){Object.assign(claude,e.delta);Object.assign(claude.usage,e.usage)}
   if(e.type==='message_stop'){if([...argumentText.keys()].some(i=>!closedBlocks.has(i)))throw Error('Incomplete tool input block');result=claude;terminal=true}
  }else{
   if(e.usage)chat.usage=e.usage;
   for(const c of e.choices||[]){if((c.index||0)!==0)continue;const m=chat.choices[0].message,d=c.delta||{};
    if(typeof d.content==='string'){m.content+=d.content;emit(d.content)}
    if(typeof d.reasoning_content==='string')m.reasoning_content=(m.reasoning_content||'')+d.reasoning_content;
    for(const t of d.tool_calls||[]){const key=t.index??0,old=calls.get(key)||{id:'',type:'function',function:{name:'',arguments:''}};if(t.id)old.id=t.id;if(t.function?.name)old.function.name+=t.function.name;if(t.function?.arguments)old.function.arguments+=t.function.arguments;calls.set(key,old)}
    if(c.finish_reason)chat.choices[0].finish_reason=c.finish_reason;
   }
   result=chat;
  }
 }
 if(!response.body)throw invalidStream('模型没有返回响应流');
 stream: for await(const chunk of response.body){
  signal?.throwIfAborted();bytes+=chunk.byteLength;if(bytes>32*1024*1024)throw Error('模型响应超过大小限制');
  pending+=decoder.decode(chunk,{stream:true});let match;
  while((match=/\r?\n\r?\n/.exec(pending))){const packet=pending.slice(0,match.index);pending=pending.slice(match.index+match[0].length);event(packet);
   // The protocol terminator is authoritative. Some providers keep HTTP open
   // afterwards; leaving the iterator also releases/cancels its reader.
   if(terminal){pending='';break stream;}
  }
 }
 pending+=decoder.decode();if(pending.trim())event(pending);signal?.throwIfAborted();
 if(!terminal||!result)throw invalidStream('模型响应流中断，未采用未完成的工具参数。');
 if(calls.size)chat.choices[0].message.tool_calls=[...calls.entries()].sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
 return result;
}
module.exports={readStream};
