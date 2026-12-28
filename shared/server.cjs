// JSON Lines over inherited stdin/stdout. No listening port, browser or npm dependency.
'use strict';
const path=require('node:path'), fs=require('node:fs/promises'),readline=require('node:readline'),crypto=require('node:crypto');
const {redact}=require('../app/runtime/secrets.cjs');
const {createStudio}=require('./studio-core.cjs');
const storeBuild=process.env.NEXO_STORE_BUILD==='1';
const bundledRoot=path.resolve(__dirname,'..');
const windowsBridge=require.main?.filename===path.join(bundledRoot,'windows','server.cjs')?require('../windows/protocol.cjs'):null;
const root=storeBuild ? bundledRoot : path.resolve(process.env.VOLTF_ROOT||bundledRoot);
const agentCatalog=storeBuild ? path.join(bundledRoot,'..','agent-catalog') : process.env.NEXO_AGENT_CATALOG;
const nativeUI=process.env.NEXO_NATIVE_UI==='1';
const workflowData=process.env.NEXO_WORKFLOW_DATA||(nativeUI?path.join(require('node:os').homedir(),'Library','Application Support','Nexo','workflow-data'):undefined);
async function resolveDataRoot(){
 const explicit=process.env.VOLTF_NATIVE_DATA;
 if(explicit)return path.resolve(explicit);
 const support=path.join(require('node:os').homedir(),'Library','Application Support','Nexo','native-data');
 const previous=path.join(path.dirname(root),'VoltFigure-Studio','native-data');
 // The older app and its saved artifacts still use this absolute path.
 try{
  if((await fs.lstat(previous)).isSymbolicLink()&&(await fs.realpath(previous))===await fs.realpath(support))return previous;
 }catch(error){if(error.code!=='ENOENT')throw error;}
 return support;
}
const scheduler=require("../app/runtime/native-dispatch.cjs").createDispatcher();let closing=false;const pending=new Map();
const send=x=>{if(!closing)process.stdout.write(JSON.stringify(x)+'\n')};
const automation=require('../app/automation/mcp.cjs').createMcp({
 submit:scheduler.submit,
 call:(method,params)=>studio.handlers[method](params),
 changed:(projectId,recordId)=>send({event:'studio:notebook-updated',data:{projectId,recordId}}),
});
const host=(method,args)=>new Promise((resolve,reject)=>{
 const requestId=crypto.randomUUID();
 // A companion remains active until the user closes its native view or the host exits.
 const timer=windowsBridge&&method==='workflowApp'?null:setTimeout(()=>{
  pending.delete(requestId);reject(Error('原生窗口操作已超时'));
 },300000);
 pending.set(requestId,{resolve:x=>{clearTimeout(timer);resolve(x)},reject});
 send({event:'host',requestId,method,args});
});
let studio,lockFile,ownsLock=false;
async function acquireLock(dataRoot){
 send({event:'studio:startup',data:{phase:'workspace_lock'}});
 await fs.mkdir(dataRoot,{recursive:true,mode:0o700});
 for(let attempt=0;attempt<2;attempt++){
  try{const file=await fs.open(lockFile,'wx',0o600);await file.writeFile(JSON.stringify({pid:process.pid,createdAt:Date.now()}));await file.close();ownsLock=true;return;}
  catch(e){if(e.code!=='EEXIST')throw e;let state;try{state=JSON.parse(await fs.readFile(lockFile,'utf8'));}catch{throw Error('原生工作区锁无法读取，请确认没有其他窗口在使用此目录');}
   let running=false;try{process.kill(state.pid,0);running=true;}catch(error){if(error.code!=='ESRCH')running=true;}
   if(running)throw Error('此原生工作区已在另一窗口运行，请切回原窗口；不会并发写入数据');
   await fs.unlink(lockFile);
  }
 }
 throw Error('无法取得工作区锁');
}
const ready=resolveDataRoot().then(async directory=>{
 lockFile=path.join(directory,'native.lock');
 await acquireLock(directory);
 studio=createStudio({projectRoot:root,dataRoot:directory,initialLanguage:process.env.NEXO_INITIAL_UI_LANGUAGE,managedGatewayURL:process.env.NEXO_MANAGED_GATEWAY_URL,workflowData,agentCatalog,storeBuild,emit:(event,data)=>send({event,data}),dialog:spec=>host('dialog',spec),commitExport:args=>host('commitExport',args),projectFileAccess:args=>host('projectFileAccess',args),openPath:file=>host('openPath',{path:file}),openExternal:url=>host('openExternal',{url})});
 Object.assign(studio.handlers,{nexoMcpScopes:automation.scopes,nexoMcpStart:automation.start,nexoMcpStop:automation.stop});
 const bootstrap=studio.handlers.bootstrap;
 studio.handlers.bootstrap=async args=>({...await bootstrap(args),literatureDirectory:path.join(directory,'literature'),theme:JSON.parse(await fs.readFile(path.join(__dirname,'design-tokens.json'),'utf8'))});
 await studio.initialize();
});
ready.catch(e=>process.stderr.write(redact(e.message)+'\n'));
process.on('exit',()=>{if(ownsLock)try{require('node:fs').unlinkSync(lockFile)}catch{}});
const dispatchWithProxy = require('../app/runtime/local-proxy.cjs').createBoundary();
async function dispatch(req){
 if(!req||typeof req.id!=='string'||typeof req.method!=='string')throw Error('协议消息格式无效');
 await ready;
 if(windowsBridge)return windowsBridge.dispatch(studio.handlers,req,host);
 if(req.method.startsWith('_')||!Object.hasOwn(studio.handlers,req.method))throw Error('不支持的操作：'+req.method);
 return dispatchWithProxy(req.localProxyPort,()=>studio.handlers[req.method](req.params||{}));
}
const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
lines.on('line',line=>{
 if(closing)return;
 if(Buffer.byteLength(line)>(windowsBridge?26:24)*1024*1024){send({id:null,error:'请求超过大小限制'});return;}
 let req;try{req=JSON.parse(line.replace(/^\ufeff/u,''))}catch{send({id:null,error:'无效 JSON'});return;}
 const audio=windowsBridge&&['voiceFinish','windows.addRecording'].includes(req?.method);
 if(!audio&&Buffer.byteLength(line)>(req?.method==='importChatImage'?24:2)*1024*1024){send({id:req?.id,error:'请求超过大小限制'});return;}
 if(req?.method==='host.reply'){const p=pending.get(req.params?.requestId);if(p){pending.delete(req.params.requestId);p.resolve(req.params.result)}return;}
 const execute=async()=>{if(closing)return;return dispatch(req)};
 // Do not queue cancellation behind the recording or PDF job it should stop.
 const task=windowsBridge&&['windows.cancelTranscription','windows.pdfEditionCancel'].includes(req?.method)?execute():scheduler.submit(req,execute);
 task.then(result=>send({id:req?.id,result}),e=>send({id:req?.id,error:redact(e.message||e).slice(0,2000)}));
});
let shutdownPromise,shutdownCode=0;
function shutdown(code=0){
 shutdownCode=Math.max(shutdownCode,code);
 if(shutdownPromise)return shutdownPromise;
 closing=true;
 if(windowsBridge)windowsBridge.shutdown();
 const stopAutomation=automation.stop();
 for(const p of pending.values())p.reject(Error('应用已退出'));pending.clear();
 // Finish preview cleanup and in-flight aborted mutation finalizers before exit.
 // This budget is deliberately shorter than the native host's 1.5s escalation.
 const deadline=setTimeout(()=>process.exit(shutdownCode||1),1100);
 shutdownPromise=Promise.allSettled([stopAutomation,ready.then(()=>studio?.close(),()=>studio?.close()),scheduler.drain(),ready]).then(results=>{
  if(results.some(result=>result.status==='rejected'))shutdownCode=1;
 }).finally(()=>{clearTimeout(deadline);process.exit(shutdownCode)});
 return shutdownPromise;
}
lines.on('close',()=>{void shutdown()});process.on('SIGTERM',()=>{void shutdown()});process.on('SIGINT',()=>{void shutdown()});
process.on('uncaughtException',e=>{process.stderr.write('Native core failed: '+redact(e.message)+'\n');void shutdown(1)});
