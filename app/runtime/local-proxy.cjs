'use strict';

// Native messages supply only the port from CFNetwork. Never accept a host,
// a URI or an override from tool arguments or a web provider.
function createBoundary({env=process.env,platform=process.platform,
                         reset=require('node:http').setGlobalProxyFromEnv}={}){
 let active=0;
 let current=Number(env.NEXO_LOCAL_PROXY_PORT);
 const inherited=platform==='darwin'&&env.NEXO_NATIVE_UI==='1'&&env.NODE_USE_ENV_PROXY==='1'&&
   !env.https_proxy&&Number.isInteger(current)&&current>=1&&current<=65535&&
   env.HTTPS_PROXY==='http://127.0.0.1:'+current;
 return async function atBoundary(port,execute){
  if(inherited&&Number.isInteger(port)&&port>0&&port<=65535&&port!==current){
   if(active)throw Error('本机代理端口已变化。请在当前任务结束后重试。');
   if(typeof reset!=='function')throw Error('本机代理端口已变化，请重新打开 Nexo。');
   // Apply the change between foreground calls. No global OS settings are changed.
   const config={...env,HTTPS_PROXY:'http://127.0.0.1:'+port};
   reset(config);
   current=port;
  }
  active++;
  try{return await execute()}finally{active--}
 };
}
module.exports={createBoundary};
