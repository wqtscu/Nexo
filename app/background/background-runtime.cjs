'use strict';
// Bounded keep-awake sessions only. The durable receipt never restores an OS
// assertion; uncertain task execution is handled by the scheduler separately.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createHost}=require('./background-runtime-macos.cjs');
const MIN=15*60*1000,MAX=24*60*60*1000,HEALTH_INTERVAL=5000,IDLE_INTERVAL=60000,MAX_HEALTH_GAP=90000;
async function createRuntime({directory,host=createHost(),now=Date.now,timers={setTimeout,clearTimeout},probeTimeoutMs=2500}={}){
 if(typeof directory!=='string'||!path.isAbsolute(directory))throw Error('保活状态需要绝对目录');
 const file=path.join(directory,'runtime-session.json'),nofollow=fs.constants.O_NOFOLLOW||0;
 let receipt=null,fatal=null,active=false,closed=false,timer=null,serial=Promise.resolve(),checkedAt=null,lastTick=null,stopUncertain=false,stopError=null,pendingInspection=null;
 let observed={available:false,powerSource:'unknown',assertionActive:false,lastError:null};
 function safeFile(target){const st=fs.lstatSync(target);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096||(typeof process.getuid==='function'&&st.uid!==process.getuid())||(st.mode&0o077)!==0)throw Error('保活状态文件不安全，已拒绝使用');return st;}
 function validate(r){if(!r||r.version!==1||typeof r.requested!=='boolean'||!Number.isSafeInteger(r.startedAt)||!Number.isSafeInteger(r.expiresAt)||r.expiresAt-r.startedAt<MIN||r.expiresAt-r.startedAt>MAX||!(r.endedAt===null||Number.isSafeInteger(r.endedAt))||!(r.lastEndedReason===null||typeof r.lastEndedReason==='string')||!(r.lastError===null||typeof r.lastError==='string'))throw Error('保活状态文件损坏，原文件已保留');return r;}
 function write(value){
  try{safeFile(file)}catch(e){if(e.code!=='ENOENT')throw e}
  const temp=path.join(directory,'.runtime-'+crypto.randomUUID()+'.tmp');
  const fd=fs.openSync(temp,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|nofollow,0o600);
  try{fs.writeFileSync(fd,JSON.stringify(validate(value)));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  try{fs.renameSync(temp,file);const dir=fs.openSync(directory,fs.constants.O_RDONLY|nofollow);try{fs.fsyncSync(dir)}finally{fs.closeSync(dir)}}finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
  receipt=value;
 }
 try{
  safeFile(file);const fd=fs.openSync(file,fs.constants.O_RDONLY|nofollow);try{receipt=validate(JSON.parse(fs.readFileSync(fd,'utf8')))}finally{fs.closeSync(fd)}
  if(receipt.requested)write({...receipt,requested:false,endedAt:now(),lastEndedReason:'interrupted',lastError:'上次保活会话未正常结束，未自动恢复。请检查任务和电源后手动开始。'});
 }catch(e){if(e.code!=='ENOENT')fatal=e.message;}
 const enqueue=fn=>{const work=serial.then(fn);serial=work.catch(()=>{});return work};
 function clear(){if(timer!==null)timers.clearTimeout(timer);timer=null;}
 async function end(reason,error=null){
  clear();const hadSession=active||receipt?.requested||stopUncertain;active=false;
  try{await host.release();stopUncertain=false;stopError=null;observed={...observed,assertionActive:false,processAlive:false};}
  catch(e){stopUncertain=true;stopError='无法确认保活已停止，可能仍在生效：'+e.message;}
  if(hadSession&&receipt){try{write({...receipt,requested:stopUncertain,endedAt:stopUncertain?null:now(),lastEndedReason:stopUncertain?'stop_unconfirmed':reason,lastError:stopError||error})}catch(e){fatal=e.message;throw e}}
  if(stopUncertain)throw Object.assign(Error(stopError),{code:'BACKGROUND_STOP_UNCERTAIN'});
 }
 async function inspect(){
  try{let deadline;try{observed=await Promise.race([host.probe(),new Promise((_,reject)=>{deadline=setTimeout(()=>reject(Error('电源核验超时')),probeTimeoutMs)})])}finally{clearTimeout(deadline)}}catch(e){observed={available:false,powerSource:'unknown',assertionActive:active||stopUncertain?null:false,lastError:e.message}}
  checkedAt=now();
  if(active){
   if(now()>=receipt.expiresAt)await end('expired');
   else if(lastTick!==null&&(now()-lastTick>MAX_HEALTH_GAP||now()<lastTick))await end('suspended','检测到睡眠、进程暂停或系统时间改变，保活会话已结束；请检查任务状态。');
   else if(observed.powerSource!=='ac')await end('power_lost','外部电源已断开或无法核验，会话已结束，不会自动重开。');
   else if(!observed.assertionActive||observed.lastError)await end('assertion_failed',observed.lastError||'系统保活断言已丢失，未自动重试。');
  }
  lastTick=now();return snapshot();
 }
 function snapshot(){return {available:observed.available===true&&!fatal&&!stopUncertain,active,requested:receipt?.requested===true,startedAt:receipt?.startedAt??null,expiresAt:receipt?.expiresAt??null,powerSource:observed.powerSource||'unknown',assertionActive:observed.assertionActive??null,stopUncertain,lastError:fatal||stopError||observed.lastError||null,lastSessionError:receipt?.lastError||null,lastEndedReason:receipt?.lastEndedReason||null,checkedAt,limits:{minDurationMs:MIN,maxDurationMs:MAX},autoStart:false,autoResume:false,displayMaySleep:true};}
 function inspectSoon(){
  if(pendingInspection)return pendingInspection;
  pendingInspection=enqueue(()=>closed?snapshot():inspect()).catch(e=>{if(!stopUncertain)fatal=e.message;return snapshot()}).finally(()=>{pendingInspection=null});
  return pendingInspection;
 }
 function arm(){clear();if(closed)return;timer=timers.setTimeout(()=>{timer=null;void inspectSoon().finally(arm)},active?Math.min(HEALTH_INTERVAL,Math.max(1,receipt.expiresAt-now())):IDLE_INTERVAL);timer?.unref?.();}
 const api={
  // Cache-only IPC reads never wait behind OS probes or a control operation.
  status:async()=>{if(!closed&&checkedAt!==null&&now()-checkedAt>=HEALTH_INTERVAL)void inspectSoon();return snapshot()},
  startSession:({durationMs}={})=>enqueue(async()=>{
   if(closed||fatal||stopUncertain)throw Error(fatal||stopError||'后台保活已关闭');
   if(!Number.isSafeInteger(durationMs)||durationMs<MIN||durationMs>MAX)throw Error('长时工作时长必须为 15 分钟至 24 小时');
   // Do not refresh or extend an existing session, including a lost reply retry.
   if(active||receipt?.requested)throw Error('已有长时工作会话；不会重复启动或延长，请先结束当前会话');
   await inspect();if(closed)throw Error('后台保活已关闭');
   if(!observed.available||observed.powerSource!=='ac')throw Error(observed.lastError||'请连接外部电源。电池供电或电源未知时不能开始长时间保活。');
   const startedAt=now();
   try{write({version:1,requested:true,startedAt,expiresAt:startedAt+durationMs,endedAt:null,lastEndedReason:null,lastError:null})}catch(e){fatal=e.message;throw e}
   try{
    observed=await host.acquire({durationMs});checkedAt=now();
    if(closed)throw Error('后台正在停止，未继续保活');
    if(observed.powerSource!=='ac'||!observed.assertionActive)throw Error('系统保活未确认，已拒绝继续');
    active=true;lastTick=now();arm();return snapshot();
   }catch(e){await end('start_failed',e.message);throw e}
  }),
  stopSession:()=>enqueue(async()=>{try{await end('cancelled');return snapshot()}finally{arm()}}),
  close:()=>{closed=true;clear();return enqueue(()=>end('service_stopped'))}
 };
 await inspect();arm();return api;
}
module.exports={createRuntime,MIN,MAX};
