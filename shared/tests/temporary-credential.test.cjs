'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
const {createStudio}=require('../studio-core.cjs');
test('host-loaded and temporary credentials never enter saved files or public state',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'memory-credential-'));
 t.after(()=>fs.rm(dataRoot,{recursive:true,force:true}));
 const options={projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}};
 const core=createStudio(options),key='synthetic-never-persist-this-credential';
 try{
  await core.initialize();
  const loaded=await core.handlers.credentialsKeychainLoad({provider:'deepseek',apiKey:key});
  assert(loaded.hasApiKey);assert(!JSON.stringify(loaded).includes(key));
  const temporary=await core.handlers.credentialsSave({provider:'openai',apiKey:key});
  assert(temporary.configuredProviders.includes('openai'));assert(!JSON.stringify(temporary).includes(key));
  for(const file of await fs.readdir(dataRoot,{recursive:true})){
   const target=path.join(dataRoot,file);
   if((await fs.stat(target)).isFile())assert(!(await fs.readFile(target)).includes(Buffer.from(key)),file);
  }
  assert.equal(await fs.access(path.join(dataRoot,'model-keys.json')).then(()=>true,()=>false),false);
 }finally{await core.close()}
 const reopened=createStudio(options);
 try{await reopened.initialize();assert.equal((await reopened.handlers.settingsGet()).hasApiKey,false)}finally{await reopened.close()}
});
