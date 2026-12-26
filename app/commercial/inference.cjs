'use strict';
const {randomUUID}=require('node:crypto');
function metadata(channel,requestId=randomUUID(),receipt){
 const settled=channel==='managed'&&receipt?.requestId===requestId&&typeof receipt.id==='string'&&Number.isSafeInteger(receipt.chargedCredits)&&receipt.chargedCredits>=0;
 return {channel,requestId,settlement:channel!=='managed'?'external':settled?'settled':'pending',receiptId:settled?receipt.id:null,chargedCredits:settled?receipt.chargedCredits:null,rateVersion:settled?receipt.rateVersion:null,chargedMilliCredits:settled?receipt.chargedMilliCredits:null};
}
async function request(auth,model,body,signal,streamOptions){
 if(typeof auth.commercialAdapter?.request!=='function')throw Object.assign(Error('平台 API 服务尚未配置'),{code:'COMMERCIAL_UNAVAILABLE'});
 const requestId=randomUUID();
 // Account authorization, quota reservation and pricing all belong to the gateway.
 // The adapter must reuse this id when retrying transport; never fall back to BYOK.
 const result=await auth.commercialAdapter.request({requestId,model,body,signal,onText:streamOptions?.onText,language:auth.language});
 if(!result?.response)throw Object.assign(Error('平台 API 未返回模型响应'),{code:'INVALID_API_RESPONSE'});
 // A missing receipt does not replay a completed paid model request.
 return {response:result.response,billing:metadata('managed',requestId,result.receipt)};
}
module.exports={request,metadata};
