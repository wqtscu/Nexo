'use strict';
// Standalone local service. Unlike shared/server.cjs it does not depend on a
// window/stdin lifetime, acquire native.lock, load credentials, or open research DBs.
const fs=require('node:fs/promises'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const {privateDirectory,socketLocation}=require('../app/background/background-client.cjs');
const {createExecutors}=require('../app/background/background-executors.cjs');
function alive(pid){if(!Number.isSafeInteger(pid)||pid<1)return true;try{process.kill(pid,0);return true}catch(e){return e.code!=='ESRCH'}}
function publicState(state){const result=structuredClone(state);if(Array.isArray(result.tasks))result.tasks=result.tasks.map(({checkpoint,...task})=>task);return result}
async function serve(directory){
 directory=await privateDirectory(directory);const socket=socketLocation(directory);await privateDirectory(path.dirname(socket));
 const startup=path.join(directory,'.starting'),lock=path.join(directory,'service.lock'),token=crypto.randomUUID(),startedAt=Date.now();let own=false,starting=false,server,store,scheduler,runtime,closing=false,ready=false;const clients=new Set();
 async function clean(){
  closing=true;await runtime?.close().catch(()=>{});await scheduler?.close();for(const client of clients)client.destroy();
  if(server)await new Promise(resolve=>server.close(resolve));await store?.close();
  if(own){const value=JSON.parse(await fs.readFile(lock,'utf8').catch(()=>'{}'));if(value.token===token){await fs.rm(socket,{force:true});await fs.rm(lock,{force:true})}}
  if(starting)await fs.rm(startup,{recursive:true,force:true});
 }
 try{
  // Serializes stale lock/socket recovery. An interrupted startup is fail-closed;
  // a stale .starting is not silently removed while another launch may own it.
  try{await fs.mkdir(startup,{mode:0o700});starting=true;await fs.writeFile(path.join(startup,'owner.json'),JSON.stringify({pid:process.pid,token}),{mode:0o600})}catch(e){if(e.code==='EEXIST')throw Error('后台正在启动，或上次启动中断。请先检查 .starting 所有者，不要重复启动。');throw e}
  let prior;try{const stat=await fs.lstat(lock);if(stat.isSymbolicLink()||!stat.isFile())throw Error('后台锁无效');prior=JSON.parse(await fs.readFile(lock,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
  if(prior&&alive(prior.pid))throw Error('后台已有活动进程，不能创建第二个执行器');
  if(prior)await fs.unlink(lock);
  const handle=await fs.open(lock,'wx',0o600);try{await handle.writeFile(JSON.stringify({pid:process.pid,token,startedAt}));await handle.sync()}finally{await handle.close()}own=true;
  try{const stat=await fs.lstat(socket);if(!stat.isSocket())throw Error('后台通信路径不是套接字');await fs.unlink(socket)}catch(e){if(e.code!=='ENOENT')throw e}
  server=net.createServer(client=>{
   if(clients.size>=32){client.destroy();return}clients.add(client);client.setEncoding('utf8');let buffer='',handled=false;
   client.setTimeout(10000,()=>client.destroy());client.on('error',()=>{});client.on('close',()=>clients.delete(client));
   client.on('data',async chunk=>{
    if(handled)return;buffer+=chunk.toString('utf8');if(Buffer.byteLength(buffer)>65536){handled=true;client.end(JSON.stringify({error:'请求超过 64 KB 限制'})+'\n');return}const n=buffer.indexOf('\n');if(n<0)return;handled=true;
    try{const req=JSON.parse(buffer.slice(0,n));if(!req||typeof req.id!=='string'||!req.params||typeof req.params!=='object'||Array.isArray(req.params)||typeof req.method!=='string')throw Error('后台请求格式无效');if(!scheduler||!ready||closing)throw Object.assign(Error('后台正在启动或停止，请稍后刷新'),{code:closing?'BACKGROUND_STOPPING':'BACKGROUND_STARTING'});
     const p=req.params;let result;
     switch(req.method){
      case 'status':result={...scheduler.status(),activeRuns:scheduler.status().running,running:true,pid:process.pid,startedAt,mode:'local',runtime:await runtime.status(),availability:'仅本机开机且未睡眠时运行；退出窗口不停止，睡眠期间不执行',directory};break;
      case 'state':result={...publicState(scheduler.state()),runtime:await runtime.status()};break;
      case 'startSession':result=await runtime.startSession(p);break;
      case 'stopSession':result=await runtime.stopSession();break;
      case 'createTask':if(p.schedule?.type==='interval'&&p.schedule.everyMs<60000)throw Error('后台周期至少一分钟');result=await scheduler.createTask(p);break;
      case 'upsertTask':if(p.schedule?.type==='interval'&&p.schedule.everyMs<60000)throw Error('后台周期至少一分钟');result=await scheduler.upsertTask(p);break;
      case 'pauseTask':result=await scheduler.pauseTask(p.id);break;
      case 'resumeTask':result=await scheduler.resumeTask(p.id);break;
      case 'runNow':result=await scheduler.runNow(p.id);break;
      case 'cancelRun':result=await scheduler.cancelRun(p.id);break;
      case 'markInboxRead':result=await scheduler.markInboxRead(p.id);break;
      case 'shutdown':result={accepted:true};break;
      default:throw Error('不支持的后台操作');
     }
     client.end(JSON.stringify({id:req.id,result})+'\n');if(req.method==='shutdown')setTimeout(()=>{void stop()},20);
    }catch(error){client.end(JSON.stringify({error:String(error.message||error).slice(0,1000),code:error.code})+'\n')}
   });
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socket,resolve)});await fs.chmod(socket,0o600);
  const {createBackgroundStore}=require('../app/background/background-store.cjs');const {createScheduler}=require('../app/background/background-scheduler.cjs');
  store=await createBackgroundStore({directory});scheduler=await createScheduler({store,executors:createExecutors()});
  runtime=await require('../app/background/background-runtime.cjs').createRuntime({directory});
  await fs.rm(startup,{recursive:true,force:true});starting=false;
  await fs.writeFile(path.join(directory,'service-diagnostic.json'),JSON.stringify({ok:true,startedAt,pid:process.pid,network:false,credentialsLoaded:false}),{mode:0o600});
  scheduler.start();ready=true;
  let stopPromise;function stop(){if(stopPromise)return stopPromise;stopPromise=clean().finally(()=>process.exit(0));return stopPromise}
  process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
  return {stop};
 }catch(error){await clean().catch(()=>{});throw error}
}
if(require.main===module){const args=process.argv.slice(2);if(args.length!==2||args[0]!=='--data'||!path.isAbsolute(args[1])){process.stderr.write('Usage: node shared/background-server.cjs --data /absolute/private/directory\n');process.exitCode=2}else{void serve(args[1]).catch(async error=>{try{await fs.writeFile(path.join(args[1],'service-diagnostic.json'),JSON.stringify({ok:false,at:Date.now(),error:String(error.message||error).slice(0,1000)}),{mode:0o600})}catch{}process.exitCode=1})}}
module.exports={serve,publicState,alive};
