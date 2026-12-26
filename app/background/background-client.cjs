'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),net=require('node:net'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const MAX_BYTES=12*1024*1024;
function socketLocation(directory){
 const uid=typeof process.getuid==='function'?process.getuid():'user';
 const root=process.env.NEXO_BACKGROUND_SOCKET_ROOT||path.join('/private/tmp','research-assistant-bg-'+uid);
 if(!path.isAbsolute(root))throw Error('后台通信目录必须是绝对路径');
 const file=path.join(root,crypto.createHash('sha256').update(path.resolve(directory)).digest('hex').slice(0,28)+'.sock');
 if(Buffer.byteLength(file)>103)throw Error('后台通信目录路径过长，请选择较短的专用目录');
 return file;
}
async function privateDirectory(directory){
 const full=path.resolve(directory);let current=path.parse(full).root;
 for(const part of full.slice(current.length).split(path.sep).filter(Boolean)){
  current=path.join(current,part);try{await fs.mkdir(current,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  const st=await fs.lstat(current);if(st.isSymbolicLink()||!st.isDirectory())throw Error('后台目录不可使用符号链接');
 }
 const st=await fs.stat(full);if(typeof process.getuid==='function'&&st.uid!==process.getuid())throw Error('后台目录不属于当前用户');
 if((st.mode&0o077)!==0)throw Error('后台目录必须仅当前用户可访问，请选择新的专用目录');return full;
}
function request(directory,method,params={},timeout=5000){return new Promise((resolve,reject)=>{
 const socket=net.createConnection(socketLocation(directory));socket.setEncoding('utf8');let data='',settled=false;
 const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);socket.destroy();error?reject(error):resolve(value)};
 const timer=setTimeout(()=>finish(Object.assign(Error('后台未响应；操作结果可能未知，请刷新状态后再决定是否重试'),{code:'BACKGROUND_TIMEOUT'})),timeout);
 socket.on('connect',()=>socket.write(JSON.stringify({id:crypto.randomUUID(),method,params})+'\n'));
 socket.on('data',chunk=>{data+=chunk.toString('utf8');if(Buffer.byteLength(data)>MAX_BYTES)return finish(Error('后台响应超过限制'));const n=data.indexOf('\n');if(n<0)return;try{const response=JSON.parse(data.slice(0,n));if(response.error)return finish(Object.assign(Error(response.error),{code:response.code}));finish(null,response.result)}catch(e){finish(e)}});
 socket.on('error',error=>finish(error));socket.on('end',()=>{if(!settled)finish(Object.assign(Error('后台连接中断，请刷新状态；写入结果可能未知'),{code:'BACKGROUND_DISCONNECTED'}))});
})}
function createClient({projectRoot,directory}){
 directory=path.resolve(directory);let starting;
 async function status(){try{return await request(directory,'status',{},1000)}catch(e){if(['ENOENT','ECONNREFUSED','BACKGROUND_STARTING','BACKGROUND_STOPPING','BACKGROUND_DISCONNECTED','ECONNRESET','EPIPE'].includes(e.code))return {running:false,starting:e.code==='BACKGROUND_STARTING',stopping:e.code==='BACKGROUND_STOPPING',uncertain:['BACKGROUND_DISCONNECTED','ECONNRESET','EPIPE'].includes(e.code),mode:'local',availability:'仅本机开机且未睡眠时运行',directory};throw e}}
 async function start(){
  if(starting)return starting;
  starting=(async()=>{
   await privateDirectory(directory);await privateDirectory(path.dirname(socketLocation(directory)));
   let spawned=false,spawnError;
   async function ownerAlive(){
    let handle;try{handle=await fs.open(path.join(directory,'service.lock'),require('node:fs').constants.O_RDONLY|require('node:fs').constants.O_NOFOLLOW);const stat=await handle.stat();if(!stat.isFile()||stat.size>4096||stat.nlink!==1)return true;const owner=JSON.parse(await handle.readFile('utf8'));if(!Number.isSafeInteger(owner.pid)||owner.pid<1)return true;try{process.kill(owner.pid,0);return true}catch(e){return e.code!=='ESRCH'}}catch(e){if(e.code==='ENOENT')return false;return true}finally{await handle?.close()}
   }
   for(let i=0;i<60;i++){
    if(spawnError)throw spawnError;let state;try{state=await status()}catch(e){if(e.code!=='BACKGROUND_TIMEOUT')throw e;state={uncertain:true}}if(state.running)return state;
    // A disconnected IPC stream can precede actual process exit. Never race a
    // replacement against that still-live owner; only readiness probes repeat.
    if(!spawned&&!state.starting&&!state.stopping&&!(await ownerAlive())){
     const env={HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8'};
     if(process.env.NEXO_BACKGROUND_SOCKET_ROOT)env.NEXO_BACKGROUND_SOCKET_ROOT=process.env.NEXO_BACKGROUND_SOCKET_ROOT;
     const child=spawn(process.execPath,[path.join(projectRoot,'shared/background-server.cjs'),'--data',directory],{detached:true,stdio:'ignore',cwd:projectRoot,env});child.on('error',e=>{spawnError=e});child.unref();spawned=true;
    }
    await new Promise(r=>setTimeout(r,100));
   }
   throw Error('后台未能启动，或原进程尚未退出。没有重试创建任务；请检查本地后台诊断文件。');
  })().finally(()=>{starting=null});return starting;
 }
 return {directory,status,start,call:(method,params)=>request(directory,method,params),stop:()=>request(directory,'shutdown'),socket:socketLocation(directory)};
}
module.exports={createClient,request,socketLocation,privateDirectory};
