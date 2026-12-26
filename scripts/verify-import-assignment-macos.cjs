'use strict';
// Offline verification against candidate core, with disposable synthetic inputs only.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),version=require('../package.json').version;
const app=path.resolve(process.argv[2]),core=path.join(app,'Contents/Resources/voltfigure-core'),dataRoot=path.join(root,'build','v'+version,'import-portable',String(Date.now()));
let calls=0;global.fetch=async()=>{calls++;throw Error('Network forbidden')};
Object.assign(process.env,{VOLTF_ROOT:core,VOLTF_NATIVE_DATA:dataRoot,VOLTF_PYTHON:path.join(core,'runtime/darwin-arm64/python/bin/python3'),PYTHONDONTWRITEBYTECODE:'1'});
(async()=>{assert.equal(await fs.realpath(process.execPath),await fs.realpath(path.join(core,'runtime/darwin-arm64/node/bin/node')));await fs.mkdir(dataRoot,{recursive:true});await fs.writeFile(path.join(dataRoot,'settings.json'),JSON.stringify({networkMode:'offline'}));
const studio=require(path.join(core,'shared/studio-core.cjs')).createStudio({projectRoot:core,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{throw Error('External prohibited')}});let report;
try {await studio.initialize();const h=studio.handlers,p=(await h.notebookProjectCreate({name:'SIM portable54'})).id;
const payload=name=>({name,status:'complete',experimentDate:'',notes:'Synthetic only',researchLinks:[],structuredExperiment:{schemaVersion:1,domain:'corrosion',role:'researcher',sampleId:'SIM',experimentalUnitId:'',replicateKind:'independent',fields:{temperature:0,exposedArea:null},steps:[]}});
const a=await h.notebookSave({project_id:p,payload:payload('A')}),b=await h.notebookSave({project_id:p,payload:payload('B')});assert.equal(a.payload.experimentDate,'');
const good=path.join(dataRoot,'有效 A.csv'),bad=path.join(dataRoot,'empty.csv');await fs.writeFile(good,'sample_id,value\nSIM,0\nSIM,\n');await fs.writeFile(bad,'');
let batch=await h.notebookDatabaseImportBatch({project_id:p,files:[{path:good,record_ids:[a.id,b.id]},{path:bad,record_ids:[]}]});assert.equal(batch.imported,1);assert.equal(batch.failed,1);const id=batch.results[0].dataset_id;
await fs.writeFile(bad,'sample_id,value\nREPAIRED,5\n');const retry=await h.notebookDatabaseImportBatch({project_id:p,files:[{path:bad,record_ids:[]}]});assert.equal(retry.imported,1);assert.equal(retry.failed,0);
const duplicate=await h.notebookDatabaseImportBatch({project_id:p,files:[{path:good,record_ids:[a.id]}]});assert.equal(duplicate.reused,1);assert.equal(duplicate.results[0].dataset_id,id);assert.deepEqual(duplicate.results[0].linked_record_ids,[a.id]);
const state=await h.notebookDatabaseState({project_id:p});assert.equal(state.datasets.length,2);assert.equal(state.datasets.find(d=>d.id===id).linkedRecords.length,2);
const summary=await h.notebookDatasetAnalyze({project_id:p,dataset_id:id,mode:'summary'});const v=summary.summary.find(v=>v.field==='value');assert.deepEqual([v.n,v.missing,v.mean],[1,1,0]);
const final=(await h.notebookState({project_id:p})).records.find(r=>r.id===a.id).payload;assert.equal(final.experimentDate,'');assert.equal(final.structuredExperiment.experimentalUnitId,'');assert.equal(final.structuredExperiment.fields.temperature,0);assert.equal(final.structuredExperiment.fields.exposedArea,null);assert.equal(calls,0);
report={version,app,dataRoot,passed:6,networkCalls:calls,modelCalls:0,checks:['Bundled Node/Python and offline core','Sparse completed record saves unknown date/unit/null plus explicit zero','Partial batch retains success','Failed-only retry completes fixed file','Duplicate reuses dataset while preserving previous links','Numeric zero and missing remain distinct']};
} finally {await studio.close()}
await fs.writeFile(path.join(root,'outputs','v'+version,'import-assignment-portable.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
