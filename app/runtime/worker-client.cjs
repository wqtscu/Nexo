'use strict';
const {spawn,execFile}=require('node:child_process');
// JSON is UTF-8 on both pipes. The embedded Windows interpreter can ignore
// PYTHONUTF8 and PYTHONIOENCODING when its ._pth file enables isolation.
function workerArguments(plan,windows){
 const args=plan.args;
 if(!windows || !/^python(?:3(?:\.\d+)?)?\.exe$/i.test(require('node:path').win32.basename(plan.command)) ||
    !Array.isArray(args) || args.some(a=>a==='utf8'||a==='-Xutf8'))return args;
 return ['-X','utf8',...args];
}
// Keep the exact JSON checked before asynchronous job setup for the stdin write.
function prepareWorker(request,signal,maxInputBytes,inputError){
 if(signal?.aborted)throw Error('已取消本地计算');
 const input=JSON.stringify(request);
 if(signal?.aborted)throw Error('已取消本地计算');
 if(maxInputBytes!==undefined&&Buffer.byteLength(input)>maxInputBytes)throw Error(inputError);
 return (plan,options)=>runEncodedWorker(plan,input,signal,options);
}
async function runWorker(plan,request,signal,options={}){
 return prepareWorker(request,signal)(plan,options);
}
function runEncodedWorker(plan,input,signal,{timeoutMs=240000,maxOutputBytes=16*1024*1024,maxRssBytes,waitForExitOnStop=false,strictReply=false}={}){return new Promise((resolve,reject)=>{
 if(signal?.aborted){reject(Error('已取消本地计算'));return;}
 const windows=process.platform==='win32';
 const child=spawn(plan.command,workerArguments(plan,windows),{...plan.options,detached:!windows,...(windows?{windowsHide:true}:{})});let out=[],bytes=0,err='',settled=false,timer,reaper,closed=false;
 const signalWorker=(signal,exiting=false)=>{
  if(!child.pid)return;
  if(windows)return require('./windows-worker.cjs').terminateTree(child,exiting);
  try{process.kill(-child.pid,signal)}catch{}
 };
 const forceOnExit=()=>{if(!closed)signalWorker('SIGKILL',true)};
 process.once('exit',forceOnExit);
 const kill=()=>{
  signalWorker('SIGTERM');
  if(reaper)return;
  reaper=setTimeout(()=>{if(!closed)signalWorker('SIGKILL')},1500);
  reaper.unref();
 };
 let memoryWatcher;
 const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);clearInterval(memoryWatcher);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value)};
 let stopped;
 const stop=error=>{if(stopped||closed)return;stopped=error;out=[];kill();if(!waitForExitOnStop)finish(stopped)};
 const abort=()=>stop(Error('已取消本地计算'));signal?.addEventListener('abort',abort,{once:true});
 timer=setTimeout(()=>stop(Error('本地计算超时，已停止本次计算，原图保持不变')),timeoutMs);
 if(maxRssBytes&&process.platform==='darwin'){let probing=false;memoryWatcher=setInterval(()=>{if(probing||settled||stopped||!child.pid)return;probing=true;try{execFile('/bin/ps',['-o','rss=','-p',String(child.pid)],{timeout:1000,maxBuffer:1024},(e,stdout)=>{probing=false;if(!e&&!settled&&Number(stdout.trim())*1024>maxRssBytes)stop(Error('本地计算超过内存预算，已停止'))})}catch{probing=false}},500);memoryWatcher.unref();}
 child.stdout.on('data',d=>{bytes+=d.length;if(bytes>maxOutputBytes){stop(Error('本地结果超过内存预算，请缩小数据范围'))}else if(!settled&&!stopped)out.push(d)});
 child.stderr.on('data',d=>{err=(err+d.toString()).slice(-1200)});child.stdin.on('error',()=>{});
 child.on('error',()=>finish(Error(strictReply?'Windows 隔离进程启动失败，请检查安装目录和系统权限':'本地 Python 程序启动失败，请检查运行环境')));
 child.on('close',code=>{
  closed=true;
  process.removeListener('exit',forceOnExit);
  clearTimeout(reaper);
  if(settled)return;
  if(stopped){finish(stopped);return;}
  try{
   const data=JSON.parse(Buffer.concat(out).toString());
   if(strictReply&&(!data||typeof data.ok!=='boolean'||(data.ok&&(!Object.hasOwn(data,'result')||data.error))))throw Error('Invalid isolated worker response');
   if(code===0&&data.ok){finish(null,data.result);return;}
   const failure=Error(data.error||'本地计算失败');
   if(data.diagnostics)failure.diagnostics=data.diagnostics;
   finish(failure);
  }catch{finish(Error(strictReply?'Windows 隔离进程异常退出或未返回有效结果':'本地程序异常退出或返回无效结果：'+err.slice(-300)))}
 });
 child.stdin.end(input);
 });}
module.exports={runWorker,prepareWorker,workerArguments};
