'use strict';
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const assert=require('node:assert/strict');

function verify(exe,invoke=spawnSync){
 const env={};
 for(const key of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']){
  if(process.env[key])env[key]=process.env[key];
 }
 function transform(op,input,expectError=false){
  const result=invoke(exe,[op],{input,cwd:path.dirname(exe),env,windowsHide:true,shell:false,
   timeout:15000,maxBuffer:4*1024*1024});
  assert.ifError(result.error);
  assert.equal(result.signal,null);
  if(expectError){
   assert.equal(result.status,1,'Expected malformed input rejection');
   assert.equal(result.stdout.length,0);
   return;
  }
  assert.equal(result.status,0,op+' exited with status '+result.status);
  assert(result.stdout.length>0,op+' returned an empty result');
  return result.stdout;
 }
 const input=Buffer.from(Array.from({length:256},(_,i)=>i));
 const sealed=transform('protect',input);
 assert(!sealed.equals(input),'Unchanged payload');
 assert(transform('unprotect',sealed).equals(input),'Binary round-trip failed');
 transform('unprotect',input,true);
}
if(require.main===module){
 assert.equal(process.platform,'win32');
 verify(path.resolve(process.argv[2]));
 console.log('DPAPI synthetic binary round-trip and malformed input rejection passed.');
}
module.exports=verify;
