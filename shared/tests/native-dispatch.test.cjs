'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{createDispatcher}=require('../../app/runtime/native-dispatch.cjs');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
test('active chat does not queue navigation, reads or another chat; edits to its data stay guarded',async()=>{
 const s=createDispatcher(),wait=deferred();let started=false;
 const job=s.submit({method:'chat',params:{id:'A'}},async()=>{started=true;await wait.promise;return 'A done'});assert(started);
 for(const method of ['sessionGet','referenceIndex','figureSnapshot','createSession','literatureDocuments','notebookState','notebookSave','notebookProjectCreate','marketResultPreview'])assert.equal(await s.submit({method,params:{id:'A'}},async()=>'responsive'),'responsive');
 assert.equal(await s.submit({method:'chat',params:{id:'B'}},async()=>'B done'),'B done');
 for(const method of ['selectFigure','agentPermission','chat'])await assert.rejects(s.submit({method,params:{id:'A'}},async()=>assert.fail('mutated active conversation')),/聊天正在/);
 await assert.rejects(s.submit({method:'settingsSave'},async()=>{}),/全局配置/);
 let stopped=false;await s.submit({method:'cancelChat',params:{id:'A'}},async()=>stopped=true);assert(stopped);
 let drained=false;const drain=s.drain().then(()=>drained=true);await Promise.resolve();assert(!drained);wait.resolve();assert.equal(await job,'A done');await drain;
 assert.equal(await s.submit({method:'selectFigure',params:{id:'A'}},async()=>'now editable'),'now editable');
});
test('Windows Dots preflight, progress and citations are reads during another job, without granting edits',async()=>{
 const scheduler=createDispatcher(),wait=deferred();
 const job=scheduler.submit({method:'chat',params:{id:'A'}},()=>wait.promise);
 try{
  for(const action of ['localIntent','dotThread','dotCount','dots','progress']){
   assert.equal(await scheduler.submit({method:'researchSpace',params:{action}},()=>action),action);
  }
  assert.equal(await scheduler.submit({method:'chatSource',params:{id:'A'}},()=>true),true);
  for(const params of [{action:'save'},{action:'follow'},{action:'progress',remote:true}]){
   await assert.rejects(scheduler.submit({method:'researchSpace',params},()=>assert.fail()),/任务进行中/);
  }
 }finally{wait.resolve();await job}
});
test('failed requests release reservations; a global write blocks new chat but leaves reads responsive',async()=>{
 const s=createDispatcher();await assert.rejects(s.submit({method:'chat',params:{id:'A'}},async()=>{throw Error('synthetic')}));assert.equal(await s.submit({method:'chat',params:{id:'A'}},async()=>true),true);
 const wait=deferred();const saving=s.submit({method:'settingsSave'},()=>wait.promise);await Promise.resolve();await assert.rejects(s.submit({method:'chat',params:{id:'B'}},async()=>{}),/全局配置/);assert.equal(await s.submit({method:'sessionGet',params:{id:'A'}},async()=>true),true);wait.resolve();await saving;
});
test('the relationship map and open access queue remain available during a generating chat', async()=>{
 const dispatcher=createDispatcher(), wait=deferred();
 const chat=dispatcher.submit({method:'chat',params:{id:'draft'}},()=>wait.promise);
 try {
  for (const method of ['literatureFolders','literaturePaperRelations','literatureReferenceTrail',
      'literatureBatchStatus','literatureBatchStart','literatureBatchCancel','literatureBatchResume','literatureSaveReference']) {
   assert.equal(await dispatcher.submit({method,params:{projectId:'papers'}},async()=>method),method);
  }
 } finally {wait.resolve();await chat}
});
test('transcription can be cancelled in flight while edits and chat stay available', {timeout:2500}, async()=>{
 const s=createDispatcher(),voice=deferred(),writing=deferred();
 const job=s.submit({method:'voiceFinish'},()=>voice.promise);
 const edit=s.submit({method:'settingsSave'},()=>writing.promise);
 try {
  assert.equal(await s.submit({method:'voiceFinish',params:{cancel:true}},()=>{
   voice.resolve('cancelled');return 'accepted';
  }),'accepted');
 } finally {voice.resolve('cancelled');writing.resolve('saved')}
 assert.equal(await job,'cancelled');
 assert.equal(await edit,'saved');
 const chat=deferred();
 const turn=s.submit({method:'chat',params:{id:'active'}},()=>chat.promise);
 try {assert.equal(await s.submit({method:'voiceBegin'},()=>true),true)}
 finally {chat.resolve();await turn}
});
