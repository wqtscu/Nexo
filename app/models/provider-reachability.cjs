'use strict';

const https=require('node:https');
const {catalog}=require('./model-options.cjs');
const {prepareRequest}=require('./providers.cjs');
const PROVIDERS=Object.freeze([
 Object.freeze({id:'deepseek',label:'DeepSeek',service:'deepseek'}),
 Object.freeze({id:'qwen',label:'Qwen',service:'qwen'}),
 Object.freeze({id:'openai',label:'GPT',service:'openai'}),
 Object.freeze({id:'anthropic',label:'Claude',service:'anthropic'}),
 Object.freeze({id:'moonshot',label:'Kimi',service:'kimi'})
]);
const CACHE_MS=60_000,DEADLINE_MS=4_000;

// Use the exact routing used by services.cjs, including Qwen's region override.
// Empty synthetic credentials are never sent; only the resulting API origin is used.
function probeTargets(region){return PROVIDERS.map(({id,label,service})=>{
 const model=catalog.models.find(item=>item.provider===service)?.id;
 const endpoint=prepareRequest({apiKey:'',provider:service,region},model,{messages:[]}).url;
 const url=new URL(endpoint);
 if(url.protocol!=='https:'||url.username||url.password)throw Error('服务商探测地址无效');
 return {id,label,url:url.origin+'/'};
});}

// A one-shot HEAD request: no credentials, content, redirects, pooled sockets or
// generation endpoint. An HTTP response proves reachability, never model access.
function publicHead(url,{signal}){return new Promise((resolve,reject)=>{
 const request=https.request(url,{method:'HEAD',agent:false,signal},response=>{
  resolve({status:response.statusCode});
  response.destroy();
 });
 request.on('error',reject);request.end();
});}

function errorCategory(error){
 for(let current=error,depth=0;current&&depth<4;current=current.cause,depth++){
  const code=typeof current.code==='string'?current.code:'';
  if(['ENOTFOUND','EAI_AGAIN','EAI_FAIL'].includes(code))return 'dns';
  if(code==='PROBE_TIMEOUT'||code==='ETIMEDOUT'||code==='UND_ERR_CONNECT_TIMEOUT')return 'timeout';
  if(/^(ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_(GET|VERIFY)_)/.test(code))return 'tls';
 }
 return 'network';
}

function createProviderReachability({getConfig=()=>({}),transport=publicHead,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}){
 let cache=null,active=null,configurationKey=null,closed=false;
 function configuration(){
  const value=getConfig();
  const config={networkMode:value.networkMode==='offline'?'offline':'cloud',enabled:value.providerSharksEnabled!==false,region:value.qwenRegion==='intl'?'intl':'cn'};
  return {...config,key:JSON.stringify(config)};
 }
 function invalidate(){
  cache=null;
  if(active){active.cancelled=true;for(const controller of active.controllers)controller.abort();}
 }
 function refresh(){
  const config=configuration();
  if(config.key!==configurationKey){configurationKey=config.key;invalidate();}
  return config;
 }
 function blocked(config){
  const reason=closed?'closed':config.networkMode==='offline'?'offline':!config.enabled?'disabled':null;
  return reason?{checkedAt:0,nextCheckAt:0,providers:PROVIDERS.map(({id,label})=>({id,label,state:'offline',checkedAt:0,reason}))}:null;
 }
 async function probe(target,batch){
  const controller=new AbortController(),startedAt=now();batch.controllers.add(controller);
  let timer,onAbort;
  const stopped=new Promise((_,reject)=>{
   onAbort=()=>reject(controller.signal.reason||Object.assign(Error('cancelled'),{name:'AbortError'}));
   controller.signal.addEventListener('abort',onAbort,{once:true});
   timer=setTimer(()=>controller.abort(Object.assign(Error('timeout'),{code:'PROBE_TIMEOUT'})),DEADLINE_MS);
  });
  try{
   const response=await Promise.race([Promise.resolve().then(()=>{
    if(controller.signal.aborted)throw controller.signal.reason;
    return transport(target.url,{method:'HEAD',headers:{},redirect:'manual',credentials:'omit',signal:controller.signal});
   }),stopped]);
   if(!Number.isInteger(response?.status)||response.status<100||response.status>599)throw Error('invalid response');
   return {id:target.id,label:target.label,state:'reachable',checkedAt:now(),latencyMs:Math.max(0,now()-startedAt)};
  }catch(error){
   return {id:target.id,label:target.label,state:'unreachable',checkedAt:now(),reason:errorCategory(error)};
  }finally{
   clearTimer(timer);controller.signal.removeEventListener('abort',onAbort);batch.controllers.delete(controller);
  }
 }
 async function check(params={}){
  if(!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).some(key=>key!=='force')||(params.force!==undefined&&typeof params.force!=='boolean'))throw Error('网络状态参数无效');
  for(;;){
   const config=refresh(),offline=blocked(config);if(offline)return offline;
   if(!active&&!params.force&&cache?.key===config.key&&now()<cache.result.nextCheckAt)return structuredClone(cache.result);
   let batch=active;
   if(!batch){
    const targets=probeTargets(config.region);
    batch={key:config.key,controllers:new Set(),cancelled:false};active=batch;
    batch.promise=Promise.all(targets.map(target=>probe(target,batch))).then(providers=>{
     const checkedAt=now(),result={checkedAt,nextCheckAt:checkedAt+CACHE_MS,providers};
     if(!batch.cancelled&&!closed&&refresh().key===batch.key)cache={key:batch.key,result};
     return result;
    }).finally(()=>{if(active===batch)active=null;});
   }
   const result=await batch.promise;
   const latest=refresh(),stopped=blocked(latest);if(stopped)return stopped;
   if(!batch.cancelled&&latest.key===batch.key)return structuredClone(result);
  }
 }
 function close(){closed=true;invalidate();}
 return {check,refresh,close};
}

module.exports={createProviderReachability,probeTargets,PROVIDERS,CACHE_MS,DEADLINE_MS};
