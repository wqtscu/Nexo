'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
test('chat deletion supports local updates and preserves recoverable research content',async t=>{
 const dir=await fs.mkdtemp(path.join(build,'chat-deletion-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const current=await h.createSession();await h.renameSession({id:current.id,title:'Retained current chat'});
  const before=await h.sessionGet({id:current.id});
  let deleted;
  await t.test('a distinct replacement is allocated even when deleting an untouched draft',async()=>{
   deleted=await h.createSession();const next=await h.createSession({excludeId:deleted.id});assert.notEqual(next.id,deleted.id);assert.equal((await h.sessionGet({id:deleted.id})).id,deleted.id);
  });
  let receipt;
  await t.test('deletion returns only the changed trash entry without reloading the workspace',async()=>{
   receipt=await h.deleteSession({id:deleted.id,includeSummary:true});assert.equal(receipt.deletedId,deleted.id);assert(receipt.trash.id);assert.deepEqual(Object.keys(receipt.trash).sort(),['deletedAt','id','title']);const after=await h.sessionGet({id:current.id});delete before.contextUsage.updatedAt;delete after.contextUsage.updatedAt;assert.deepEqual(after,before);
   const state=await h.bootstrap({summaries:true});assert(!state.sessions.some(x=>x.id===deleted.id));assert(state.trash.some(x=>x.id===receipt.trash.id));
  });
  await t.test('the removed chat remains restorable',async()=>{const restored=await h.restoreSession({id:receipt.trash.id});assert.equal(restored.id,deleted.id);});
  await t.test('replacement drafts preserve the explicitly selected research project',async()=>{
   const p=await h.notebookProjectCreate({name:'Deletion scope fixture'}),first=await h.researchCreateChat({project_id:p.id});
   const second=await h.researchCreateChat({project_id:p.id,excludeId:first.id});assert.notEqual(first.id,second.id);assert.equal(second.researchProjectId,p.id);
   await h.deleteSession({id:first.id,includeSummary:true});assert.equal((await h.sessionGet({id:second.id})).researchProjectId,p.id);
  });
  await t.test('legacy clients retain their boolean delete response',async()=>{assert.equal(await h.deleteSession({id:deleted.id}),true)});
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true});}
});
