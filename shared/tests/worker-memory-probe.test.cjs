'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),childProcess=require('node:child_process');
test('unavailable RSS process probe cannot crash the host or abandon a valid worker', {skip:process.platform!=='darwin'},async()=>{
 const previous=childProcess.execFile;let probes=0;
 childProcess.execFile=()=>{probes++;throw Object.assign(Error('spawn EPERM'),{code:'EPERM'});};
 try{
  const {runWorker}=require('../../app/runtime/worker-client.cjs');
  const result=await runWorker({command:process.execPath,args:['-e','process.stdin.resume();setTimeout(()=>console.log(JSON.stringify({ok:true,result:{completed:true}})),700)'],options:{stdio:['pipe','pipe','pipe']}},{},undefined,{maxRssBytes:1,timeoutMs:3000});
  assert.deepEqual(result,{completed:true});assert(probes>=1);
 }finally{childProcess.execFile=previous;}
});
test('memory cancellation waits for the worker to flush its own shutdown receipt', {skip:process.platform!=='darwin'},async t=>{
 const fs=require('node:fs'),path=require('node:path'),{build}=require('./test-paths.cjs');
 const dir=fs.mkdtempSync(path.join(build,'rss-stop-')),ready=path.join(dir,'ready'),closed=path.join(dir,'closed');
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const previous=childProcess.execFile,modulePath=require.resolve('../../app/runtime/worker-client.cjs');
 const originalModule=require.cache[modulePath];
 childProcess.execFile=(_cmd,_args,_options,callback)=>callback(null,fs.existsSync(ready)?'4096':'0');
 delete require.cache[modulePath];
 try{
  const {runWorker}=require(modulePath);
  const script=`const fs=require('node:fs');process.on('SIGTERM',()=>setTimeout(()=>{fs.writeFileSync(process.argv[2],'closed');process.exit(0)},100));fs.writeFileSync(process.argv[1],'ready');setInterval(()=>{},500)`;
  await assert.rejects(runWorker({command:process.execPath,args:['-e',script,ready,closed]}, {},undefined,
   {maxRssBytes:1024*1024,timeoutMs:5000,waitForExitOnStop:true}),/内存/);
  assert.equal(fs.readFileSync(closed,'utf8'),'closed');
 }finally{childProcess.execFile=previous;delete require.cache[modulePath];if(originalModule)require.cache[modulePath]=originalModule;}
});
