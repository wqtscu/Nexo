'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
test('structured notebook local database roundtrip, revisioned typed steps, export and chat provenance',async()=>{
 const dir=await fs.mkdtemp(path.join(root,'build','v'+require('../../package.json').version,'structured-'));
 const originalFetch=global.fetch;let calls=0;global.fetch=async()=>{calls++;throw Error('No network permitted')};
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  assert.equal((await h.notebookDomainCatalog()).domains.length,3);
  const project_id=(await h.notebookProjectCreate({name:'Synthetic typed workflow'})).id;
  const structuredExperiment={schemaVersion:1,domain:'corrosion',role:'technician',sampleId:'SIM-01',experimentalUnitId:'',replicateKind:'unknown',fields:{exposedArea:2,ph:null},steps:[{id:'one',type:'immerse',values:{duration:24},observation:'Synthetic only'}]};
  let r=await h.notebookSave({project_id,payload:{name:'Synthetic corrosion',notes:'Original rich text retained',notesRTF:'e30=',status:'planned',experimentDate:'2026-11-10',researchLinks:[],structuredExperiment}});
  const imported=await h.notebookDatabaseDemo({project_id}),dataset_id=imported.dataset.id;
  assert.equal((await h.notebookDatabaseState({project_id})).datasets[0].linkedRecords.length,0);
  await h.notebookDatabaseLink({project_id,record_id:r.id,dataset_id});
  assert.equal((await h.notebookDatabaseState({project_id})).datasets[0].linkedRecords[0].id,r.id);
  assert.equal((await h.notebookDatasetPreview({project_id,dataset_id})).rows,6);
  const report=await h.notebookDatasetAnalyze({project_id,dataset_id,mode:'pearson',x:'temperature_C',y:'capacity_mAh'});assert.equal(report.correlation.n,5);assert.equal(report.modelTrained,false);const pca=await h.notebookDatasetAnalyze({project_id,dataset_id,mode:'pca',features:['temperature_C','capacity_mAh']});assert.equal(pca.pca.completeRows,5);assert.equal(pca.pca.componentCount,2);assert.equal((await h.notebookTranscribeLocal({project_id,id:r.id})).transcribedCount,0);
  await assert.rejects(h.notebookSave({project_id,id:r.id,expected_revision:r.revision,payload:{structuredExperiment:{...structuredExperiment,fields:{ph:'7'}}}}),/数字/);
  r=await h.notebookSave({project_id,id:r.id,expected_revision:r.revision,payload:{notes:'Edited free text'}});assert.deepEqual(r.payload.structuredExperiment,structuredExperiment);assert.equal(r.payload.notesRTF,'e30=');const candidateRecord=await h.notebookSave({project_id,id:r.id,expected_revision:r.revision,payload:{notes:'暴露面积 3 cm²'}});const candidates=await h.notebookStructuredCandidates({project_id,id:r.id});assert.equal(candidates.recordRevision,candidateRecord.revision);assert.equal(candidates.candidates[0].value,3);assert.equal(candidates.candidates[0].existingValue,2);r=candidateRecord;
  const exported=await h.notebookStructuredExport({project_id,record_ids:[r.id]});const doc=JSON.parse(await fs.readFile(path.join(exported.directory,'experiment.json'),'utf8'));assert.equal(doc.records[0].revision,r.revision);assert.equal(doc.links.length,1);assert.equal(doc.datasets[0].asset.payload.source.measured,false);
  const chat=await h.notebookOpenChat({project_id,id:r.id});assert.deepEqual(chat.experimentContext.structuredExperiment,structuredExperiment);assert.equal(chat.experimentContext.databaseLinks[0].datasetId,dataset_id);assert.equal(chat.experimentContext.databaseLinks[0].sha256.length,64);const full=await h.researchReadRecord({id:chat.id,record_id:r.id});assert.deepEqual(full.structuredExperiment,structuredExperiment);assert.equal(full.databaseLinks[0].datasetId,dataset_id);const loaded=await h.researchLoadRecordData({id:chat.id,record_ids:[r.id]});assert(loaded.canvasReferences.length>0);assert.equal(calls,0);
 }finally{await studio.close();global.fetch=originalFetch;await fs.rm(dir,{recursive:true,force:true})}
});

test('explicit local-only speech preserves newer notes and never queues extraction or recovery',async()=>{
 const dir=await fs.mkdtemp(path.join(root,'build','v'+require('../../package.json').version,'speech-local-'));
 let requests=0,transcribes=0,record={id:'r',revision:1,payload:{notes:'before',attachment_ids:['a'],structuredExperiment:{domain:'general'}}};
 const methods=[];const lab=async(method,p={})=>{methods.push(method);if(method==='state')return {projects:[],records:[]};if(method==='notebook_context')return {record:structuredClone(record),assets:[{id:'a',payload:{filename:'synthetic.wav'}}]};if(method==='asset_path')return {path:'synthetic.wav'};if(method==='notebook_transcript'){record={...record,revision:record.revision+1,payload:{...record.payload,transcripts:[{asset_id:p.asset_id,text:p.text,engine:p.engine,status:'machine_transcript'}]}};return record;}throw Error('Forbidden '+method)};
 const runtime=require('../../app/notebook/notebook-processing.cjs').create({lab,root:()=>dir,projectRoot:root,getSettings:()=>({networkMode:'cloud'}),getKey:()=>({}),request:async()=>{requests++;throw Error('No model calls')},speechAdapter:{status:async()=>({ready:true,local:true}),transcribe:async()=>{transcribes++;record.payload.notes='edited while ASR runs';return {text:'Synthetic local transcript',engine:'synthetic test adapter',local:true}}}});
 try{const result=await runtime.transcribeLocal('p','r');assert.equal(result.record.payload.notes,'edited while ASR runs');assert.equal(result.transcribedCount,1);assert.equal(result.cloudExtraction,false);assert.equal(result.transcripts[0].status,'machine_transcript');assert.equal((await runtime.transcribeLocal('p','r')).transcribedCount,0);await runtime.recover();assert.equal(requests,0);assert.equal(transcribes,1);assert(!methods.includes('notebook_status'));assert(!methods.includes('notebook_extract'));}finally{runtime.close();await fs.rm(dir,{recursive:true,force:true})}
});

test('research task refresh freezes structured steps and database provenance at task start',async()=>{
 const r={id:'r',project_id:'p',kind:'experiment',revision:2,payload:{name:'Synthetic',notes:'context',captureText:'frozen raw observation',captureAnalysis:{summary:'machine inference'},structuredExperiment:{schemaVersion:1,domain:'battery',fields:{activeMass:1},steps:[{id:'s',type:'mix',values:{duration:2}}]}}};
 const st={projects:[{id:'p'}],records:[r,{id:'l',kind:'record_file',state:'confirmed',revision:1,payload:{record_id:'r',record_revision:1,dataset_id:'d'}},{id:'d',kind:'dataset',revision:1,payload:{asset_id:'a',fields:['x'],rows:3,units:{}}},{id:'a',kind:'asset',payload:{filename:'synthetic.csv',sha256:'1'.repeat(64),source:{measured:false}}}]};
 const session={id:'s',researchProjectId:'p',experimentContext:{recordId:'r',revision:1},agentRun:{},messages:[]};
 const api=require('../../app/research/research-workspace.cjs').install({handlers:{},lab:async(method)=>method==='structured_catalog'?{schemaVersion:1,domains:[{id:'battery',title:'Battery',fields:[{key:'activeMass',unit:'mg',type:'number'}],operations:[{id:'mix',fields:[{key:'duration',unit:'min',type:'number'}]}]}]}:structuredClone(st),current:()=>session,sessions:()=>[session]});
 await api.beginRun(session,'test');r.payload.structuredExperiment.fields.activeMass=99;st.records[3].payload.sha256='2'.repeat(64);
 const context=api.runOverview(session).experiment;assert.equal(context.notes,'context\n\nfrozen raw observation');assert.ok(!JSON.stringify(context).includes('machine inference'));assert.equal(context.structuredExperiment.fields.activeMass,1);assert.equal(context.databaseLinks[0].sha256,'1'.repeat(64));assert.equal(context.updatedSinceChat,true);
 const full=await api.read(session,{record_id:'r'});assert.equal(full.structuredExperiment.fields.activeMass,1);assert.equal(full.databaseLinks[0].sha256,'1'.repeat(64));
});
