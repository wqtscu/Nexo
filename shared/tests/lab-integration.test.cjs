'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
test('real public source -> confirmation -> reproducible analysis -> plot -> scoped style and offline boundary',async()=>{
 const dir=await fs.mkdtemp(path.join(root,'build','v'+require('../../package.json').version,'lab-integration-'));const {createStudio}=require('../studio-core.cjs');const studio=createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});
 const oldFetch=global.fetch;let calls=0;global.fetch=async()=>{calls++;throw Error('Network must remain unused')};
 try{await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const demo=await h.labPublicExample(),project_id=demo.project.id;const state=await h.labState({project_id}),samples=state.records.filter(r=>r.kind==='sample'),dataset=demo.imported.dataset;
  assert.equal(state.records.filter(r=>r.kind==='association').length,0);assert.equal((await h.labPublicExample()).project.id,project_id);const associations=[];
  for(const s of samples)associations.push(await h.labAssociate({project_id,dataset_id:dataset.id,sample_id:s.id,group:s.payload.name,confirmed:true}));
  const a=await h.labAnalyze({project_id,recipe:{association_ids:associations.map(a=>a.id),x:'cycle_index',y:'discharge_capacity_mAh_g'}});assert.equal(a.payload.result.point_count,991);assert(a.payload.result.batch_summary.every(b=>b.independent_n===0));
  assert.equal((await h.labRecompute({project_id,id:a.id})).matches,true);
  let session=await h.labPlot({project_id,analysis_id:a.id});assert(session.artifact);const before=session.labAnalysis.fingerprint;assert(before);
  session=await h.editConfig({id:session.id,patch:{style:{line_pt:2,legend:'upper right'}}});assert.equal(session.labAnalysis.fingerprint,before);
  const reopened=await h.labPlot({project_id,analysis_id:a.id});assert.equal(reopened.id,session.id);assert.equal(reopened.artifact.id,session.artifact.id);assert.equal(reopened.config.style.line_pt,2);
  await assert.rejects(h.editConfig({id:session.id,patch:{analysis:{aggregation:'mean'}}}),/锁定/);const original=session.activeFigureId;session=await h.researchExample({id:session.id,preset:'scatter'});assert(!session.labAnalysis);session=await h.selectFigure({id:session.id,figureId:original});assert.equal(session.labAnalysis.fingerprint,before);await assert.rejects(h.editConfig({id:session.id,patch:{analysis:{fit:'linear'}}}),/锁定/);
  const stored=await h.labState({project_id});assert.equal(stored.records.find(r=>r.id===a.id).payload.result_hash,a.payload.result_hash);
  await assert.rejects(h.labDraft({project_id,text:'记录一次失败实验'}),/离线/);assert.equal(calls,0);
  await h.settingsSave({apiKey:'test-key-for-offline-only',networkMode:'offline'});await assert.rejects(h.credentialsTest({provider:'deepseek'}),/离线/);assert.equal(calls,0);
  // Never report offline while an untracked connection probe can still transmit or retry.
  await h.settingsSave({networkMode:'cloud'});
  for(const probe of [()=>h.credentialsTest({provider:'deepseek'}),()=>h.settingsTest()]){
   let complete,started;const ready=new Promise(resolve=>{started=resolve});
   global.fetch=()=>{started();return new Promise(resolve=>{complete=resolve})};
   const pending=probe();await ready;await assert.rejects(h.settingsSave({networkMode:'offline'}),/请等待/);assert.equal((await h.settingsGet()).networkMode,'cloud');
   complete(new Response(JSON.stringify({choices:[{message:{content:'{"connected":true}'},finish_reason:'stop'}]}),{status:200,headers:{'content-type':'application/json'}}));assert.equal((await pending).connected,true);
  }
  await h.settingsSave({networkMode:'offline'});assert.equal((await h.settingsGet()).networkMode,'offline');
 }finally{global.fetch=oldFetch;studio.close();await fs.rm(dir,{recursive:true,force:true})}
});
