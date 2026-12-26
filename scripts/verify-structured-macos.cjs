'use strict';
// Invoke with the candidate's own Node: node this-script.cjs /path/Candidate.app
// Optional --audio /path/to/synthetic.wav uses an explicitly supplied synthetic
// fixture; otherwise macOS say creates a fixed, non-personal spoken sentence.
// Never opens the app, changes its installed data root, or invokes a model.
const fs=require('node:fs/promises'),fss=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto'),assert=require('node:assert/strict');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const execute=promisify(execFile),sourceRoot=path.resolve(__dirname,'..');
const version=require('../package.json').version,args=process.argv.slice(2);
if(!args[0]||args[0].startsWith('--'))throw Error('Usage: candidate-node verify-structured-macos.cjs candidate.app [--audio synthetic.wav]');
const app=path.resolve(args.shift());let audioInput=null;
if(args.length){assert.equal(args.shift(),'--audio');assert(args[0],'--audio needs a synthetic fixture path');audioInput=path.resolve(args.shift());assert.equal(args.length,0,'Unknown arguments');}
const core=path.join(app,'Contents/Resources/voltfigure-core');
const python=path.join(core,'runtime/darwin-arm64/python/bin/python3');
const dataRoot=path.join(sourceRoot,'build','v'+version,'structured-portable',new Date().toISOString().replace(/[:.]/g,'-')+'-'+process.pid);
const reportPath=path.join(sourceRoot,'outputs','v'+version,'structured-portable-verification.json');
let studio=null,before=null,networkCalls=0;
const checks=[],report={version,app,dataRoot,node:process.execPath,python,checks,status:'running',passed:0,networkCalls:0,modelCalls:0,credentialsUsed:false,GUIValidated:false,cleanDeviceValidated:false,installed:false,science:'Only explicitly synthetic records, table values and speech; no research conclusions',audio:{status:'not-run'}};
const originalFetch=global.fetch;global.fetch=async()=>{networkCalls++;throw Error('Network forbidden in structured portable verification')};
async function hash(file){const h=crypto.createHash('sha256');for await(const block of fss.createReadStream(file))h.update(block);return h.digest('hex');}
async function tree(dir,base=dir,result={}){for(const entry of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(dir,entry.name),relative=path.relative(base,file);if(entry.isSymbolicLink())result[relative]='symlink:'+await fs.readlink(file);else if(entry.isDirectory())await tree(file,base,result);else if(entry.isFile())result[relative]=await hash(file);}return result;}
function checked(name){checks.push(name);report.passed=checks.length;}
function make(){return require(path.join(core,'shared/studio-core.cjs')).createStudio({projectRoot:core,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{throw Error('External browsing forbidden')}});}
const basePayload=(name,structuredExperiment,status='planned',entryType='entry')=>({name,notes:'合成验收记录。用于验证字段、关联与导出，不是真实实验。\n环境温度 28 °C；活性物质质量 4 mg。',status,entryType,experimentDate:'2026-11-10',researchLinks:[],structuredExperiment});
const structure=(domain,fields,steps=[])=>({schemaVersion:1,domain,role:'researcher',sampleId:'SIM-'+domain,experimentalUnitId:'',replicateKind:'unknown',fields,steps});
async function run(){
 try{
  assert.equal(await fs.realpath(process.execPath),await fs.realpath(path.join(core,'runtime/darwin-arm64/node/bin/node')),'Must run the candidate bundled Node');
  assert((await fs.realpath(python)).startsWith(await fs.realpath(core)+path.sep),'Python must resolve inside candidate');
  assert.equal(await fs.stat(path.join(app,'Contents/Resources/data-root.txt')).then(()=>true,()=>false),false,'Use pristine portable candidate, never installed app');
  assert.equal(JSON.parse(await fs.readFile(path.join(core,'package.json'),'utf8')).version,version,'Candidate/source version mismatch');
  before=await tree(core);report.coreFileCount=Object.keys(before).length;
  await fs.mkdir(dataRoot,{recursive:true});await fs.writeFile(path.join(dataRoot,'settings.json'),JSON.stringify({networkMode:'offline'}),{flag:'wx',mode:0o600});
  process.env.PATH=path.join(core,'runtime/darwin-arm64/node/bin')+':'+path.join(core,'runtime/darwin-arm64/python/bin')+':/usr/bin:/bin:/usr/sbin:/sbin';
  for(const name of ['PYTHONPATH','PYTHONHOME','VIRTUAL_ENV'])delete process.env[name];
  Object.assign(process.env,{VOLTF_PYTHON:python,VOLTF_NATIVE_DATA:dataRoot,VOLTF_ROOT:core,PYTHONDONTWRITEBYTECODE:'1'});
  const platform=require(path.join(core,'app/runtime/platform.cjs')),plan=await platform.workerLaunch({paths:platform.resolveRuntimePaths({projectRoot:core}),dataRoot});
  assert.equal(await fs.realpath(plan.command),await fs.realpath(python));checked('candidate own Node and packaged Python selected');
  studio=make();await studio.initialize();let h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const catalog=await h.notebookDomainCatalog();assert.deepEqual(new Set(catalog.domains.map(d=>d.id)),new Set(['battery','corrosion','general']));
  const project_id=(await h.notebookProjectCreate({name:'PORTABLE SYNTHETIC structured verification'})).id;
  let battery=await h.notebookSave({project_id,payload:basePayload('Synthetic battery',structure('battery',{activeMass:2,temperature:null},[{id:'mix-1',type:'mix',values:{duration:5},observation:'Synthetic only'}]),'running')});
  const corrosion=await h.notebookSave({project_id,payload:basePayload('Synthetic planned corrosion protocol',structure('corrosion',{exposedArea:2.5,ph:7},[{id:'immerse-1',type:'immerse',values:{duration:24},observation:'Not performed'}]),'planned','protocol')});
  await assert.rejects(h.notebookSave({project_id,id:battery.id,expected_revision:battery.revision,payload:{structuredExperiment:structure('battery',{activeMass:'4'})}}));
  checked('battery and corrosion typed schemas, ordered operations and invalid-number rejection');
  const candidates=await h.notebookStructuredCandidates({project_id,id:battery.id});
  assert.equal(candidates.recordRevision,battery.revision);assert.equal(candidates.candidates.find(c=>c.key==='temperature').value,28);assert.equal(candidates.candidates.find(c=>c.key==='activeMass').value,4);
  const unchanged=(await h.notebookState({project_id})).records.find(r=>r.id===battery.id);assert.deepEqual(unchanged,battery);checked('corrected sentence-boundary literal candidates are read-only');
  const imported=await h.notebookDatabaseDemo({project_id}),dataset_id=imported.dataset.id;
  let database=await h.notebookDatabaseState({project_id});assert.equal(database.datasets[0].linkedRecords.length,0);assert.equal(database.datasets[0].source.measured,false);
  await h.notebookDatabaseLink({project_id,record_id:battery.id,dataset_id});await h.notebookDatabaseLink({project_id,record_id:corrosion.id,dataset_id});
  database=await h.notebookDatabaseState({project_id});assert.equal(database.datasets[0].linkedRecords.length,2);
  const preview=await h.notebookDatasetPreview({project_id,dataset_id});assert.equal(preview.rows,6);assert.equal(preview.sha256,database.datasets[0].sha256);
  checked('explicit dataset links, six-row parsed preview and synthetic-source disclosure');
  const summary=await h.notebookDatasetAnalyze({project_id,dataset_id,mode:'summary'});assert(summary.analysisId);assert.equal(summary.summary.find(f=>f.field==='capacity_mAh').missing,1);
  const pearson=await h.notebookDatasetAnalyze({project_id,dataset_id,mode:'pearson',x:'temperature_C',y:'capacity_mAh'});assert.equal(pearson.correlation.n,5);assert(Number.isFinite(pearson.correlation.r));
  const pca=await h.notebookDatasetAnalyze({project_id,dataset_id,mode:'pca',features:['temperature_C','capacity_mAh']});assert.equal(pca.pca.completeRows,5);assert.equal(pca.pca.excludedRows,1);assert.equal(pca.pca.predictiveValidation,false);assert.equal(pca.pca.scores.length,5);
  checked('real bundled Python summary, Pearson and exploratory PCA with immutable computation records');
  const speech=await h.labSpeechState();
  if(speech.ready){
   const incoming=path.join(dataRoot,'synthetic-speech');await fs.mkdir(incoming);
   const wav=path.join(incoming,'synthetic-note.wav');
   if(audioInput){report.audio.input=audioInput;report.audio.inputSHA256=await hash(audioInput);await fs.copyFile(audioInput,wav);}
   else{const aiff=path.join(incoming,'generated.aiff');await execute('/usr/bin/say',['-v','Samantha','-o',aiff,'This is a synthetic laboratory test. Ambient temperature is twenty eight degrees Celsius. Active mass is four milligrams.'],{timeout:60000});await execute('/usr/bin/afconvert',['-f','WAVE','-d','LEI16@16000','-c','1',aiff,wav],{timeout:60000});}
   const audioHash=await hash(wav);battery=await h.notebookAttach({project_id,id:battery.id,expected_revision:battery.revision,path:wav});
   const notesBefore=battery.payload.notes,structuredBefore=structuredClone(battery.payload.structuredExperiment);
   const spoken=await h.notebookTranscribeLocal({project_id,id:battery.id});assert.equal(spoken.local,true);assert.equal(spoken.cloudExtraction,false);assert.equal(spoken.transcribedCount,1);assert.equal(spoken.transcripts.length,1);assert(spoken.transcripts[0].text.trim().length>3);assert.equal(spoken.transcripts[0].status,'machine_transcript');
   battery=spoken.record;assert.equal(battery.payload.notes,notesBefore);assert.deepEqual(battery.payload.structuredExperiment,structuredBefore);assert.equal(await hash(wav),audioHash);assert.equal((await h.notebookTranscribeLocal({project_id,id:battery.id})).transcribedCount,0);
   assert(!(await h.notebookState({project_id})).records.some(r=>r.kind==='extraction'));
   if(audioInput)assert.equal(await hash(audioInput),report.audio.inputSHA256);
   report.audio={...report.audio,status:'passed',engine:spoken.transcripts[0].engine,transcript:spoken.transcripts[0].text,syntheticAudioSHA256:audioHash,accuracyClaim:'Nonempty actual local transcription verified; not a general ASR accuracy benchmark'};
   checked('actual packaged local ASR, attachment hash, duplicate suppression and no extraction');
  }else{report.audio={status:'skipped',reason:'Candidate local speech engine/model unavailable',engine:speech.engine};if(audioInput)throw Error('Explicit audio test requested but packaged speech is not ready');}
  const exported=await h.notebookStructuredExport({project_id,record_ids:[battery.id,corrosion.id]});report.export=exported.directory;
  const manifest=JSON.parse(await fs.readFile(path.join(exported.directory,'experiment.json'),'utf8'));assert.equal(manifest.schemaVersion,1);assert.equal(manifest.records.length,2);assert.equal(manifest.links.length,2);assert.equal(manifest.analyses.length,3);
  const ds=manifest.datasets[0];assert.equal(ds.sha256,preview.sha256);assert.equal(ds.exportedRows,6);
  for(const f of ds.exports)assert.equal(await hash(path.join(exported.directory,f.path)),f.sha256);
  const full=JSON.parse(await fs.readFile(path.join(exported.directory,ds.exports.find(f=>f.format==='application/json').path),'utf8'));assert.equal(full.rows.length,6);assert.equal(full.rows[2].capacity_mAh,'');assert.equal(full.source_sha256,preview.sha256);assert.equal(full.dataset_id,dataset_id);
  const record=manifest.records.find(r=>r.id===corrosion.id);assert.equal(record.payload.entryType,'protocol');assert.equal(record.payload.status,'planned');
  for(const name of ['records.csv','record_features.csv']){const text=await fs.readFile(path.join(exported.directory,name),'utf8'),headers=text.split(/\r?\n/)[0].split(',');for(const field of ['status','entry_type','kind','origin','review_state'])assert(headers.includes(field));assert(text.includes('planned,protocol,experiment,human,confirmed'));}
  assert(manifest.provenance.datasetLinks.includes('not predictors'));checked('independent six-row JSON/CSV export, file/source hashes and plan/protocol/review provenance');
  const savedRevision=battery.revision;await studio.close();studio=null;studio=make();await studio.initialize();h=studio.handlers;
  const reopened=(await h.notebookState({project_id})).records;assert.deepEqual(reopened.find(r=>r.id===battery.id),battery);assert.equal(reopened.find(r=>r.id===battery.id).revision,savedRevision);assert(reopened.some(r=>r.id===pca.analysisId&&r.origin==='computed'));assert.equal((await h.notebookDatabaseState({project_id})).datasets[0].linkedRecords.length,2);
  checked('reopen preserves typed records, explicit links, revisions and computed analysis');
  assert.equal(networkCalls,0);checked('zero attempted fetch/model requests; synthetic isolated data root only');report.status='passed';
 }catch(error){report.status='failed';report.error=error.stack||String(error);process.exitCode=1;}
 finally{
  if(studio)try{await studio.close()}catch(error){report.status='failed';report.closeError=String(error);process.exitCode=1;}
  if(before)try{assert.deepEqual(await tree(core),before,'Candidate core source/runtime changed');report.coreHashesUnchanged=true;checked('candidate source/runtime hash inventory unchanged')}catch(error){report.status='failed';report.coreHashesUnchanged=false;report.hashError=String(error);process.exitCode=1;}
  report.networkCalls=networkCalls;report.completedAt=new Date().toISOString();global.fetch=originalFetch;
  await fs.mkdir(path.dirname(reportPath),{recursive:true});await fs.writeFile(reportPath,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,passed:report.passed,report:reportPath,dataRoot,error:report.error},null,2));
 }
}
run().catch(error=>{console.error(error.stack||error);process.exitCode=1});
