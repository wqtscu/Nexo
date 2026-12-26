'use strict';
// No download or network during transcription. Process exits to release weights.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');

function execute(file, args, {signal, timeout=180000}={}) {
 return new Promise((resolve,reject)=>{
  const child=spawn(file,args,{stdio:['ignore','pipe','ignore'],signal,killSignal:'SIGKILL'});
  const timer=setTimeout(()=>child.kill('SIGKILL'),timeout);
  let output='', spawnError;
  child.stdout.on('data',data=>{output=(output+data).slice(-500000)});
  child.once('error',error=>{spawnError=error});
  child.once('close',code=>{
   clearTimeout(timer);
   // The child has closed its handles before the caller removes speech files.
   if(signal?.aborted) reject(Error('转写已取消'));
   else if(spawnError) reject(spawnError);
   else if(code===0) resolve(output);
   else reject(Error('本地语音识别未完成，请重试'));
  });
 });
}
function create(root){const home=path.join(root,'work','speech'),model=path.join(home,'models','ggml-base-q5_1.bin'),binary=path.join(home,'bin','whisper-cli');
 return {
  async status(){const ready=await Promise.all([fs.access(model),fs.access(binary)]).then(()=>true,()=>false);return {ready,engine:'whisper.cpp 1.8.4 / base q5_1',local:true}},
  async transcribe(input,workspace,signal){if(!(await this.status()).ready)throw Error('本地语音模型未安装，请运行项目中的语音组件安装脚本');const dir=await fs.mkdtemp(path.join(workspace,'speech-'));try{const wav=path.join(dir,'audio.wav');
   await execute('/usr/bin/afconvert',['-f','WAVE','-d','LEI16@16000','-c','1',input,wav],{signal});
   await execute(binary,['-m',model,'-f',wav,'-l','auto','-t',String(Math.min(4,os.availableParallelism())),'-ng','-nt','-otxt','-of',path.join(dir,'result')],{signal,timeout:240000});
   const value=(await fs.readFile(path.join(dir,'result.txt'),'utf8')).trim();if(!value||value==='[BLANK_AUDIO]')throw Error('没有识别到有效语音，请检查录音或补充文字');return {text:value,engine:'whisper.cpp/base-q5_1',local:true};
  }finally{await fs.rm(dir,{recursive:true,force:true})}}
 };
}

function createCaptures(speech, dataRoot) {
 const recordings=new Map();
 let closed=false;

 async function begin() {
  if(closed) throw Error('应用已退出');
  if(!(await speech.status()).ready) throw Error('本机语音组件未就绪');
  const dir=path.join(dataRoot(),'cache','voice');
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  if(closed) throw Error('应用已退出');
  const token=randomUUID(), file=path.join(dir,token+'.m4a');
  recordings.set(token,{file});
  return {token,path:file};
 }

 async function finish({token,cancel=false}={}) {
  const entry=recordings.get(token);
  if(!entry) {
   if(cancel) return {cancelled:true};
   throw Error('录音已结束或失效');
  }
  const discard=async()=>{
   try {await fs.rm(entry.file,{force:true})}
   finally {recordings.delete(token)}
  };
  if(cancel) {
   entry.controller?.abort(Error('转写已取消'));
   entry.cleanup??=discard();
   await entry.cleanup;
   return {cancelled:true};
  }
  if(entry.cleanup) throw Error('正在结束此录音');
  entry.controller=new AbortController();
  const signal=entry.controller.signal;
  const transcription=(async()=>{
   const stat=await fs.lstat(entry.file);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>30*1024*1024) throw Error('录音无效或过长');
   signal.throwIfAborted();
   return speech.transcribe(entry.file,path.dirname(entry.file),signal);
  })();
  entry.cleanup=transcription.then(discard,discard);
  let result;
  try {result=await transcription}
  finally {await entry.cleanup}
  signal.throwIfAborted();
  return result;
 }

 async function close() {
  closed=true;
  await Promise.allSettled([...recordings.keys()].map(token=>finish({token,cancel:true})));
 }
 return {begin,finish,close};
}
module.exports={create,execute,createCaptures};
