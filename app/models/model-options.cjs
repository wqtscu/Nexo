'use strict';
const catalog=require('../../shared/model-options.json');
const chatGPTProvider=Object.freeze({id:'chatgpt',title:'ChatGPT 套餐',endpoint:'https://api.openai.com/v1/responses'});
function chatGPTModel(id) {
 if(typeof id!=='string'||!/^chatgpt:[a-zA-Z0-9._-]{1,100}$/.test(id))return undefined;
 const slug=id.slice('chatgpt:'.length), known=catalog.models.find(item=>item.provider==='openai'&&item.id===slug);
 return {id,slug,title:known?.title||slug,detail:'计入当前 ChatGPT 账户用量',provider:chatGPTProvider.id,efforts:['none'],
  vision:known?.vision===true,contextWindow:known?.contextWindow||128000,nativeTools:true};
}
const modelInfo=id=>catalog.models.find(x=>x.id===id)||chatGPTModel(id);
function validateOptions({model,reasoningEffort}) {
 const item=modelInfo(model);if(!item)throw Error('请选择支持的模型');
 if(!item.efforts.includes(reasoningEffort))throw Error('请选择支持的推理强度');
 return {model,reasoningEffort};
}
function savedOptions(value={}) {
 return {
  model:modelInfo(value.model)?value.model:catalog.defaultModel,
  reasoningEffort:modelInfo(value.model)?.efforts.includes(value.reasoningEffort)?value.reasoningEffort:catalog.defaultEffort
 };
}
function withReasoning(body,effort=catalog.defaultEffort) {
 validateOptions({model:body.model,reasoningEffort:effort});
 const level=catalog.efforts.find(x=>x.id===effort),request={...body,thinking:{type:effort==='none'?'disabled':'enabled'},reasoning_effort:effort};
 if(effort!=='none') {
  // max_tokens includes reasoning and the final JSON. Keep a bounded allowance
  // in addition to the existing final-answer budget, never the API's 128K default.
  request.max_tokens=(body.max_tokens||2048)+level.extraTokens;
  delete request.temperature;delete request.presence_penalty;delete request.frequency_penalty;
 }
 return request;
}
const providerFor=id=>modelInfo(id)?.provider||'deepseek';
module.exports={catalog,validateOptions,savedOptions,withReasoning,modelInfo,providerFor,chatGPTModel,chatGPTProvider};
