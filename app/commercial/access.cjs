'use strict';
// The desktop stores a route preference, never an authoritative balance or license.
const rates = require('./rates.cjs');
const PLANS=Object.freeze(['plus','pro','pay_as_you_go','buyout']);
const fail=(message,code='COMMERCIAL_UNAVAILABLE')=>Object.assign(Error(message),{code});
function credits(value){if(!Number.isSafeInteger(value)||value<0)throw fail('额度必须是非负整数','INVALID_CREDIT_LIMIT');return value;}
function createAccess({adapter,getSettings,saveSettings,activeCalls,storeBuild=false}){
 const channel=()=>getSettings().commercial?.channel==='managed'?'managed':'byok';
 const available=()=>typeof adapter?.request==='function';
 const requireAdapter=()=>{if(!available())throw fail('平台订阅与用量服务尚未启用，可继续使用自己的 API Key');return adapter;};
 const summary=()=>({channel:channel(),managedAvailable:available(),connected:available() && (adapter.ready?.() ?? true),
  credentialID:adapter?.credentialID,modelIDs:rates.modelIDs,rateVersion:rates.version,rates:rates.catalog,plans:PLANS,usageIsAuthoritative:false});
 function selectChannel(next,model) {
  if(activeCalls.size)throw fail('请等待当前任务完成','COMMERCIAL_BUSY');
  if(!['byok','managed'].includes(next))throw fail('未知 API 使用方式','INVALID_BILLING_CHANNEL');
  if(next==='managed'){
   requireAdapter();
   if(!summary().connected)throw fail('请先连接 Nexo 账户');
   model ??= rates.modelIDs.includes(getSettings().model) ? getSettings().model : rates.modelIDs[0];
   if(!rates.modelIDs.includes(model))throw fail('平台仅支持 DeepSeek 和千问');
  }
  getSettings().commercial={channel:next};
  if(model && model!==getSettings().model){getSettings().model=model;getSettings().reasoningEffort='none';}
 }
 function authorization(model){if(channel()==='managed' && model && !rates.modelIDs.includes(model))throw fail('该模型不在 Nexo 平台费率表中');return channel()==='managed'?{billingChannel:'managed',commercialAdapter:requireAdapter()}:null;}
 const handlers={
  commercialStatus:async()=>({...summary(),account:getSettings().networkMode!=='offline'&&summary().connected&&adapter.status?await adapter.status():null}),
  commercialSetChannel:async({channel:next,model})=>{
   if(next==='byok' && model && !require('../models/model-options.cjs').catalog.models.some(m=>m.id===model))throw fail('请选择支持的 API 模型');
   selectChannel(next,model);await saveSettings();return summary();
  },
  commercialSetSpendLimit:async({limitCredits})=>{
   const a=requireAdapter();if(!a.setSpendLimit)throw fail('当前服务尚未提供消费上限设置');
   return a.setSpendLimit({limitCredits:credits(limitCredits)});
  },
  commercialCheckout:async({plan,paymentChannel})=>{
   if(storeBuild)throw fail('此 Mac App Store 版本尚未开通应用内购买','STORE_PURCHASE_UNAVAILABLE');
   if(!PLANS.includes(plan)||!['alipay','wechat_pay','card','app_store'].includes(paymentChannel))throw fail('未知套餐或支付渠道','INVALID_CHECKOUT');
   const a=requireAdapter();if(!a.createCheckout)throw fail('支付入口尚未启用');
   // The authenticated service resolves account, SKU, price and quota. No client amount.
   const result=await a.createCheckout({plan,paymentChannel});
   if(!result||typeof result.orderId!=='string'||new URL(result.url).protocol!=='https:')throw fail('支付服务返回了无效入口');
   return {orderId:result.orderId,url:result.url};
  },
 };
 return {summary,authorization,handlers};
}
module.exports={PLANS,credits,createAccess};
