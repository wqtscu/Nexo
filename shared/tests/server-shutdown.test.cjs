'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process'),{once}=require('node:events'),readline=require('node:readline');
const root=path.resolve(__dirname,'../..'),base=path.join(root,'build','v'+require('../../package.json').version,'shutdown-tests');
async function launch(t,behavior){
 await fs.mkdir(base,{recursive:true});const data=await fs.mkdtemp(path.join(base,'fixture-'));
 const code=`const fs=require('node:fs/promises'),path=require('node:path');
 const core=${JSON.stringify(path.join(root,'shared/studio-core.cjs'))};
 const close=async()=>{${behavior==='hung'?'await new Promise(()=>{})':`await new Promise(r=>setTimeout(r,80));await fs.writeFile(${JSON.stringify(path.join(data,'cleanup-complete'))},'finished')`}};
 const createStudio=()=>({root:${JSON.stringify(data)},initialize:async()=>{},handlers:{bootstrap:async()=>({ready:true}),hang:async()=>new Promise(()=>{})},close});
 require.cache[core]={id:core,filename:core,loaded:true,exports:{createStudio}};
 require(${JSON.stringify(path.join(root,'shared/server.cjs'))});`;
 const child=spawn(process.execPath,['-e',code],{cwd:root,env:{...process.env,VOLTF_NATIVE_DATA:data},stdio:['pipe','pipe','pipe']});
 let error='';child.stderr.on('data',x=>{error+=x});const exited=once(child,'exit');
 t.after(()=>{if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL')});
 const lines=readline.createInterface({input:child.stdout});
 const response=new Promise((resolve,reject)=>{
  const receive=line=>{let message;try{message=JSON.parse(line)}catch(e){lines.off('line',receive);reject(e);return}
   // Startup progress is an event, not the bootstrap RPC response.
   if(message.id!=='boot')return;lines.off('line',receive);resolve([message]);};
  lines.on('line',receive);
 });
 child.stdin.write(JSON.stringify({id:'boot',method:'bootstrap'})+'\n');
 const [reply]=await Promise.race([response,exited.then(([code,signal])=>{throw Error('fixture exited '+code+'/'+signal+': '+error)})]);assert.equal(reply.error,undefined,error);assert.equal(reply.result.ready,true,error);
 return {child,data,exited,lines};
}
for(const trigger of ['stdin','SIGTERM','SIGINT'])test('server awaits cleanup and removes lock on '+trigger,{timeout:5000},async t=>{
 const {child,data,exited,lines}=await launch(t,'normal');
 if(trigger==='stdin')child.stdin.end();else child.kill(trigger);
 const [code,signal]=await exited;lines.close();assert.equal(signal,null);assert.equal(code,0);
 assert.equal(await fs.readFile(path.join(data,'cleanup-complete'),'utf8'),'finished');
 await assert.rejects(fs.stat(path.join(data,'native.lock')),{code:'ENOENT'});
});
test('server bounds stalled cleanup below host escalation',{timeout:5000},async t=>{
 const {child,data,exited,lines}=await launch(t,'hung');const begin=Date.now();child.stdin.end();
 const [code,signal]=await exited;lines.close();assert.equal(signal,null);assert.equal(code,1);
 assert(Date.now()-begin<2000,'shutdown timer failed');await assert.rejects(fs.stat(path.join(data,'native.lock')),{code:'ENOENT'});
});
test('core close propagates preview cleanup Promise',{timeout:5000},async()=>{
 const moduleID=require.resolve('../../app/figures/reference-style-handlers.cjs'),original=require.cache[moduleID];let cleaned=false;
 require.cache[moduleID]={id:moduleID,filename:moduleID,loaded:true,exports:{install:()=>({close:async()=>{await new Promise(r=>setTimeout(r,25));cleaned=true}})}};
 try{
  const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:path.join(base,'core-close'),emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
  const cleanup=studio.close();assert.equal(typeof cleanup.then,'function');await cleanup;assert.equal(cleaned,true);
 }finally{if(original)require.cache[moduleID]=original;else delete require.cache[moduleID]}
});
