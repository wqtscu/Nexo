'use strict';
// Temporary AC-only OS assertion. Never changes sleep preferences, login items,
// display sleep, credentials, or network configuration.
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const runFile=promisify(execFile);
function parsePower(text){
 const values=[...String(text).matchAll(/^\s*"ExternalConnected"\s*=\s*(Yes|No)\s*$/gm)];
 return values.length===1?(values[0][1]==='Yes'?'ac':'battery'):'unknown';
}
function hasAssertion(text,pid){
 return Number.isSafeInteger(pid)&&String(text).split('\n').some(line=>new RegExp('^\\s*pid '+pid+'\\(caffeinate\\):').test(line)&&/\bPreventSystemSleep\b/.test(line));
}
function createHost({run=runFile,spawnProcess=spawn,pid=process.pid,platform=process.platform}={}){
 let child=null,lastError=null,expectedExit=false;
 const live=()=>Boolean(child&&Number.isSafeInteger(child.pid)&&child.pid>0&&child.exitCode===null&&child.signalCode===null);
 async function bounded(promise,ms,message){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(message)),Math.max(1,ms))})])}finally{clearTimeout(timer)}}
 async function read(file,args,deadline){
  const timeout=Math.max(1,Math.min(900,deadline-Date.now()));
  if(deadline<=Date.now())throw Error('系统状态核验超时');
  const result=await bounded(run(file,args,{timeout,maxBuffer:1024*1024,encoding:'utf8',env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'}}),timeout+20,'系统状态核验超时');
  return result.stdout;
 }
 async function probe({deadline=Date.now()+2000}={}){
  if(platform!=='darwin')return {available:false,powerSource:'unknown',assertionActive:false,lastError:'此主机不是 macOS'};
  try{
   // -d 1 selects root properties. Discard registry output after extracting the
   // single power field; hardware dictionaries/identifiers never leave here.
   const powerSource=parsePower(await read('/usr/sbin/ioreg',['-r','-c','AppleSmartBattery','-d','1'],deadline));
   const assertionActive=Boolean(live()&&powerSource==='ac'&&hasAssertion(await read('/usr/bin/pmset',['-g','assertions'],deadline),child.pid));
   return {available:true,powerSource,assertionActive,lastError,assertionPid:child?.pid||null,processAlive:live()};
  }catch(e){return {available:true,powerSource:'unknown',assertionActive:live()?null:false,lastError:'无法核验电源或系统保活状态：'+e.message,processAlive:live()};}
 }
 async function release(){
  if(!child){lastError=null;return}const old=child;expectedExit=true;
  if(live()){
   await new Promise((resolve,reject)=>{
    let timer;const done=()=>{clearTimeout(timer);resolve()};old.once('exit',done);
    try{old.kill('SIGTERM')}catch(e){old.removeListener('exit',done);reject(e);return}
    timer=setTimeout(()=>{old.removeListener('exit',done);reject(Error('保活进程尚未退出，状态未确认'))},600);
   });
  }
  if(child===old)child=null;lastError=null;
 }
 async function acquire({durationMs}){
  if(!Number.isSafeInteger(durationMs)||durationMs<1||durationMs>86400000)throw Error('无效的保活时长');
  if(child)throw Error('已有保活进程，请先结束当前会话');
  // Includes initial power verification, spawn and assertion verification. Any
  // failing launch is cleaned up within another bounded 600 ms.
  const deadline=Date.now()+2400;
  const power=await probe({deadline});if(!power.available||power.powerSource!=='ac')throw Error('请连接外部电源后开始长时间工作；电池供电或电源未知时不保活');
  lastError=null;expectedExit=false;
  const owned=spawnProcess('/usr/bin/caffeinate',['-s','-t',String(Math.ceil(durationMs/1000)),'-w',String(pid)],{stdio:'ignore',detached:false,env:{PATH:'/usr/bin:/bin',LANG:'C'}});child=owned;
  owned.on('error',e=>{lastError='系统保活启动失败：'+e.message});
  owned.on('exit',(code,signal)=>{if(child===owned&&!expectedExit)lastError=`系统保活已退出（${signal||code}），不会自动重新开启`;});
  try{
   await bounded(new Promise((resolve,reject)=>{owned.once('spawn',resolve);owned.once('error',reject)}),deadline-Date.now(),'系统保活启动超时');
   for(let i=0;i<8&&Date.now()<deadline;i++){
    const state=await probe({deadline});if(state.assertionActive)return state;
    if(state.powerSource!=='ac'||!live())break;
    await new Promise(resolve=>setTimeout(resolve,Math.max(1,Math.min(50,deadline-Date.now()))));
   }
   throw Error(lastError||'未能核验 macOS 保活断言，已停止会话');
  }catch(e){const message=e.message;await release().catch(()=>{});throw Error(message);}
 }
 return {probe,acquire,release};
}
module.exports={createHost,parsePower,hasAssertion};
