'use strict';
// Remote PDF locations are untrusted. Resolve and pin a public address for EACH
// hop, retain TLS hostname verification, and never forward credentials/cookies.
const dns=require('node:dns/promises');
const https=require('node:https');
const net=require('node:net');
const {Readable}=require('node:stream');

function publicAddress(address){
 const family=net.isIP(address);
 if(family===4){
  const [a,b,c]=address.split('.').map(Number);
  return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===88&&c===99)||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
 }
 if(family===6){
  const value=new URL('https://['+address+']/').hostname.slice(1,-1),parts=value.split(':'),first=parseInt(parts[0],16),second=parseInt(parts[1]||'0',16);
  return first>=0x2000&&first<=0x3fff&&first!==0x2002&&!(first===0x2001&&(second<0x200||second===0xdb8))&&!(first===0x3fff&&second<0x1000);
 }
 return false;
}
function safeURL(value){
 let url;try{url=new URL(value)}catch{throw Error('开放全文链接格式无效')}
 if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||url.href.length>4096||net.isIP(url.hostname.replace(/^\[|\]$/g,''))||!url.hostname.includes('.')||/(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid)$/.test(url.hostname))throw Error('开放全文链接不是可访问的公共 HTTPS 地址');
 return url;
}
async function pinnedAddress(url,lookup=dns.lookup,signal){
 signal?.throwIfAborted();
 let abort;
 const canceled=new Promise((_,reject)=>{if(signal){abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true})}});
 let addresses;
 try{addresses=await Promise.race([lookup(url.hostname,{all:true,verbatim:true}),canceled])}
 finally{if(abort)signal.removeEventListener('abort',abort)}
 if(!addresses.length||addresses.some(item=>!publicAddress(item.address)))throw Error('开放全文地址指向本机、内网或保留网络，已阻止下载');
 return addresses.find(item=>item.family===4)||addresses[0];
}
function responseAt(url,address,{signal,accept='application/pdf'}={}){
 return new Promise((resolve,reject)=>{
  const lookup=(_name,options,callback)=>options?.all?callback(null,[address]):callback(null,address.address,address.family);
  const req=https.request(url,{method:'GET',agent:false,lookup,signal,headers:{Accept:accept,'User-Agent':'Nexo/0.59 (open literature retrieval)'}},res=>{
   const headers=new Headers();for(const [key,value] of Object.entries(res.headers))if(value!==undefined)headers.set(key,Array.isArray(value)?value.join(', '):String(value));
   resolve(new Response(Readable.toWeb(res),{status:res.statusCode,headers}));
  });
  req.on('error',reject);req.end();
 });
}
async function readPublic(url,{signal,limit=50*1024*1024,lookup=dns.lookup,open=responseAt,checkNetwork=()=>{},accept='application/pdf',blockedHosts,cooldowns}={}){
 const timeout=AbortSignal.timeout(25000),combined=signal?AbortSignal.any([signal,timeout]):timeout;
 let current=safeURL(url);
 for(let hop=0;hop<=4;hop++){
  combined.throwIfAborted();checkNetwork();
  if(blockedHosts?.has(current.hostname))throw Object.assign(Error('开放来源站点等待手动处理'),{code:'OPEN_PDF_ACCESS',host:current.hostname});
  await cooldowns?.check(current);
  const address=await pinnedAddress(current,lookup,combined);
  await cooldowns?.check(current);
  combined.throwIfAborted();checkNetwork();
  const response=await open(current,address,{signal:combined,accept});
  if(response.headers.get('cf-mitigated')==='challenge'){
   await response.body?.cancel();
   throw Object.assign(Error('开放来源要求网站验证'),{code:'OPEN_PDF_ACCESS',host:current.hostname,unexpectedPage:true});
  }
  if([301,302,303,307,308].includes(response.status)){
   await response.body?.cancel();const location=response.headers.get('location');
   if(!location||hop===4)throw Error('开放全文重定向过多或没有目标');
   current=safeURL(new URL(location,current));continue;
  }
  if(!response.ok){
   await response.body?.cancel();
   const cooldown=await cooldowns?.observe(current,response);
   if(cooldown)throw cooldown;
   throw Object.assign(Error(`开放全文下载失败 (HTTP ${response.status})`),{httpStatus:response.status,host:current.hostname,...([401,403].includes(response.status)?{code:'OPEN_PDF_ACCESS'}:{})});
  }
  if(Number(response.headers.get('content-length')||0)>limit){await response.body?.cancel();throw Error('开放全文超过 50 MB 限制')}
  const chunks=[];let size=0;
  for await(const chunk of response.body){combined.throwIfAborted();size+=chunk.length;if(size>limit)throw Error('开放全文超过 50 MB 限制');chunks.push(chunk)}
  const bytes=Buffer.concat(chunks);
  return {bytes,url:current.href};
 }
}
async function download(url,options){const result=await readPublic(url,options);if(!result.bytes.subarray(0,1024).includes(Buffer.from('%PDF-')))throw Object.assign(Error('开放来源返回的是网页或登录页，未保存为 PDF'),{host:new URL(result.url).hostname,unexpectedPage:true});return result}
module.exports={download,readPublic,safeURL,publicAddress,pinnedAddress};
