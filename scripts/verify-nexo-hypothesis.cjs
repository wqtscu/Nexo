'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const separate=process.argv.includes('--local-pages');
const local=separate||process.argv.includes('--local');
const fixture={};
if(local){
 const service=require('../app/models/services.cjs');
 let step=0;
 service.callDeepSeek=async (_key,_model,body)=>{
  const request=JSON.parse(body.messages[1].content);
  if(body.response_format?.type==='json_object'&&request.excerpts){
   return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    assessment:['The measured trend is compatible with both explanations. No matched blank was recorded.'],
    columnStats:[],findings:request.excerpts.slice(0,2).map(x=>({marker:x.marker,quote:x.excerpt.slice(0,110),
     claim:x.title.includes('counterexample')?'In the synthetic comparison, blank subtraction removed the apparent effect.':'In the synthetic study, the association was observed with a matched blank.'}))
   })}}]};
  }
  const tools=[
   separate?['read_record',{record_id:fixture.recordId}]:
    ['gather_hypothesis_evidence',{supportQueries:['increasing adsorbent dose'],challengeQueries:['evaporation matched humidity blank'],recordQuery:'adsorption dose independent batches'}],
   ['analyze_data',{datasetId:request.workspace.datasets[0].id,query:{method:'linear_fit',columns:['dose_mg','apparent_uptake_mg']}}],
   ...(separate?[['manage_literature',{action:'documents',projectId:fixture.projectId}],
    ...fixture.papers.map(p=>['read_literature',{documentId:p.id,page:1}])]:[]),
   ['prepare_experiment',{title:'Matched blank trial',objective:'Distinguish adsorption from evaporation',steps:['Repeat with an independent batch and matched blank.']}]
  ];
  if(step===tools.length){
   const results=body.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
   const items=separate?results.map(r=>r.evidence).filter(Boolean):[...results[0].supporting.items,...results[0].counter.items];
   return {choices:[{finish_reason:'stop',message:{content:'Synthetic local assessment. '+[...new Set(items.map(x=>x.citation))].join(' ')}}]};
  }
  const [name,args]=tools[step++];
  return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:'probe-'+step,type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]};
 };
}
const {createStudio}=require('../shared/studio-core.cjs');
const root=path.resolve(__dirname,'..'),base=path.join(root,'build','research-evidence');
const sha256=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');

// An independent ordinary least-squares calculation over the archived fixture.
function referenceFit(csv){
 const [headers,...lines]=csv.trim().split(/\r?\n/);
 assert.equal(headers,'dose_mg,apparent_uptake_mg');
 const rows=lines.map(line=>line.split(',').map(Number));
 assert.equal(rows.length,15);
 function train(points){
  const xm=points.reduce((sum,[x])=>sum+x,0)/points.length;
  const ym=points.reduce((sum,[,y])=>sum+y,0)/points.length;
  const slope=points.reduce((sum,[x,y])=>sum+(x-xm)*(y-ym),0)/points.reduce((sum,[x])=>sum+(x-xm)**2,0);
  return {slope,intercept:ym-slope*xm};
 }
 const fits=Array.from({length:5},(_,fold)=>train(rows.filter((_,i)=>i%5!==fold)));
 const mse=rows.reduce((sum,[x,y],i)=>{
  const {slope,intercept}=fits[i%5];
  return sum+(y-intercept-slope*x)**2;
 },0)/rows.length;
 return {slope:train(rows).slope,holdoutRMSE:Math.sqrt(mse)};
}

async function auditSaved(qa,allowOlderReceipt=false){
 const evidence=JSON.parse(await fs.readFile(path.join(qa,'result.json'),'utf8'));
 const bytes=await fs.readFile(path.join(qa,'data','sessions.json.gz'));
 const session=JSON.parse(require('node:zlib').gunzipSync(bytes)).find(s=>s.id===evidence.chatId);
 const run=session.agentRun,snapshot=session.databaseContext.snapshot;
 const reply=session.messages.findLast(m=>m.runId===run.id&&m.kind==='agent');
 assert.equal(run.status,'completed');
 assert.equal(run.jointEvidenceReview,'completed');
 assert(reply.researchResultId);
 const events=session.messages.filter(m=>m.runId===run.id&&m.kind==='agent_tool'&&m.status==='completed').map(m=>m.tool);
 assert(events.includes('analyze_data')&&events.includes('prepare_experiment'));
 assert.equal(snapshot.records.length,1);
 assert.deepEqual(run.researchEvidence.records.map(r=>[r.id,r.revision]),snapshot.records.map(r=>[r.id,r.revision]));
 assert.equal(run.researchEvidence.databaseSnapshotFingerprint,snapshot.fingerprint);
 if(run.hypothesisSearch){
  assert(run.hypothesisSearch.supportHits>0&&run.hypothesisSearch.challengeHits>0);
  assert.deepEqual(run.hypothesisSearch.linkedRecordIds,[snapshot.records[0].id]);
 }else{
  assert(events.includes('read_record')&&events.filter(n=>n==='read_literature').length>=2);
 }
 assert(run.researchProposals?.some(p=>p.status==='suggested'&&p.steps?.length));
 const {DatabaseSync}=require('node:sqlite');
 const db=new DatabaseSync(path.join(qa,'data','research-workbench','lab.sqlite'),{readOnly:true});
 let archived;
 try{
  const row=db.prepare('SELECT r.payload,s.body,s.sha256 FROM workspace_snapshots s JOIN records r ON r.id=s.resource_id WHERE r.id=?').get(reply.researchResultId);
  assert(row&&sha256(row.body)===row.sha256&&JSON.parse(row.payload).snapshotSHA256===row.sha256);
  archived=JSON.parse(row.body).analysis;
 }finally{db.close();}
 assert.equal(archived.text,reply.text);
 assert.deepEqual(archived.citations,reply.citations);
 assert.deepEqual(archived.researchEvidence,run.researchEvidence);
 assert.deepEqual(archived.proposals,run.researchProposals);
 if(run.hypothesisComputations)assert.deepEqual(archived.hypothesisEvidence?.computations,run.hypothesisComputations);
 const raw=await fs.readFile(path.join(qa,'dose-pilot.csv'));
 assert.equal(sha256(raw),snapshot.dataset.sha256);
 const reference=referenceFit(raw.toString('utf8'));
 const close=(actual,expected)=>assert(Number.isFinite(actual)&&Math.abs(actual-expected)<1e-7,`Expected ${expected}, got ${actual}`);
 close(Number(reply.text.match(/原坐标斜率\s*([-\d.eE+]+)/u)?.[1]),reference.slope);
 close(Number(reply.text.match(/五折留出 RMSE\s*([-\d.eE+]+)\s*mg/u)?.[1]),reference.holdoutRMSE);
 const computation=run.hypothesisComputations?.find(c=>c.sources.some(s=>s.steps.some(t=>t.groups?.some(g=>g.fit?.validation?.status==='computed'))));
 if(computation){
  const fits=computation.sources.flatMap(s=>s.steps.flatMap(t=>(t.groups||[]).map(g=>g.fit).filter(Boolean)));
  const fit=fits.find(f=>f.x_column==='dose_mg'&&f.y_column==='apparent_uptake_mg'&&f.coefficient_unit==='mg');
  assert.equal(fit?.validation?.folds,5);
  close(fit.validation.rmse,reference.holdoutRMSE);
  close(fit.original_x_slope,reference.slope);
 }
 if(!allowOlderReceipt||computation?.sourceDataset){
  assert.deepEqual(computation?.sourceDataset,{id:snapshot.dataset.id,revision:snapshot.dataset.revision,sha256:snapshot.dataset.sha256});
 }
 const pages=[];
 for(const [filename,phrase] of [['support.pdf','associated with higher net adsorption'],['counter.pdf','apparent uptake advantage disappeared']]){
  const file=path.join(qa,filename);
  const digest=sha256(await fs.readFile(file));
  const cite=reply.citations?.find(c=>c.sha256===digest&&c.page===1&&c.excerpt.includes(phrase));
  assert(cite?.indexRevision&&cite.projectId===session.literatureProjectId);
  assert(reply.cloudPages.some(p=>p.documentId===cite.documentId&&p.indexRevision===cite.indexRevision&&p.page===cite.page&&p.sha256===digest));
  const original=execFileSync(path.join(root,'work/.venv/bin/python'),['-B','-c','from pypdf import PdfReader; import sys; print(PdfReader(sys.argv[1]).pages[0].extract_text())',file],{encoding:'utf8'});
  assert(original.replace(/\s+/gu,' ').includes(phrase));
  pages.push({file:filename,page:cite.page,indexRevision:cite.indexRevision,sha256:digest});
 }
 const proof={chatId:session.id,model:evidence.model,status:run.status,tools:events,projectResult:reply.researchResultId,
  recordId:snapshot.records[0].id,datasetSHA256:snapshot.dataset.sha256,rows:snapshot.dataset.rows,
  independentFit:reference,typedComputation:!!computation,sourceRevisionInComputation:!!computation?.sourceDataset,
  verifiedPhysicalPages:pages,projectArchiveVerified:true,proposalStatus:'suggested'};
 await fs.writeFile(path.join(qa,'validation.json'),JSON.stringify(proof,null,2)+'\n');
 console.log(path.join(qa,'validation.json'));
}
async function settle(h,id){
 for(let i=0;i<200;i++){
  const job=await h.literatureJob({jobId:id});
  if(!['queued','running','cancelling'].includes(job.status))return job;
  await new Promise(resolve=>setTimeout(resolve,80));
 }
 throw Error('Timed out importing synthetic articles');
}
async function main(){
 await fs.mkdir(base,{recursive:true});
 const qa=await fs.mkdtemp(path.join(base,'hypothesis-'));
 const file=path.join(qa,'dose-pilot.csv');
 await fs.writeFile(file,'dose_mg,apparent_uptake_mg\n'+Array.from({length:15},(_,i)=>`${i+1},${2*(i+1)+(i%3-1)*.1}`).join('\n')+'\n');
 const python=path.join(root,'work/.venv/bin/python');
 execFileSync(python,['-B','-c',`import runpy,sys
from pathlib import Path
make=runpy.run_path(sys.argv[1])['make_pdf']
q=Path(sys.argv[2])
make(q/'support.pdf',['Results\\nUnder matched humidity and an independently measured blank, increasing adsorbent dose was associated with higher net adsorption. The matched control was essential.'],'Synthetic controlled adsorption report')
make(q/'counter.pdf',['Results\\nThe apparent uptake advantage disappeared after subtracting the matched humidity blank. Evaporation can imitate a dose effect. Repeat with a blank run and an independent batch.'],'Synthetic evaporation counterexample')`,path.join(root,'shared/tests/literature-fixtures.py'),qa]);
 const studio=createStudio({projectRoot:root,dataRoot:path.join(qa,'data'),
  keyFilePath:local?path.join(qa,'model-keys.json'):path.join(os.homedir(),'Library','Application Support','Nexo','native-data','model-keys.json'),
  emit:(event,data)=>{if(event==='studio:agent')console.log(data.tool,data.status);},
  dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;
  await h.preferencesSave({patch:{providerSharksEnabled:false}});
  await h.settingsSave({networkMode:'cloud',model:'deepseek-flash',reasoningEffort:'none',...(local?{apiKey:'synthetic-no-network'}:{})});
  const project_id=(await h.notebookProjectCreate({name:'Synthetic dose pilot'})).id;
  const record=await h.notebookSave({project_id,payload:{name:'剂量与表观吸附 · 合成试跑',status:'planned',
   notes:'合成验收记录。剂量和表观吸附量两列均以 mg 计。只给了单批次表观读数，未做同湿度空白，样品独立性与机制未知。',researchLinks:[]}});
  const batch=await h.notebookDatabaseImportBatch({project_id,files:[{path:file,record_ids:[record.id]}]});
  const dataset_id=batch.results[0].dataset_id;assert.equal(batch.imported,1);assert(dataset_id);
  const report=await h.notebookDatasetAnalyze({project_id,dataset_id,mode:'summary'});
  const projectId=(await h.literatureProjectCreate({name:'Synthetic supporting and challenging sources'})).project.id;
  const job=await h.literatureImport({projectId,paths:[path.join(qa,'support.pdf'),path.join(qa,'counter.pdf')]});
  assert.equal((await settle(h,job.jobId)).completed,2);
  if(separate){
   Object.assign(fixture,{recordId:record.id,projectId,papers:(await h.literatureDocuments({projectId})).items});
   assert.equal(fixture.papers.length,2);
  }
  const prep=await h.notebookDatabaseContextPreview({project_id,dataset_id,record_ids:[record.id],analysis_ids:[report.analysisId]});
  const session=(await h.notebookDatabasePrepareChat({contextToken:prep.contextToken})).session;
  await h.renameSession({id:session.id,title:'验收 · 正反证据与后续实验'});
  await h.literatureBind({id:session.id,projectId});
  const prompt='我猜这组数据里剂量加大就真的吸附得更多。你帮我看看这份表、项目里记的条件和文献里的支持与反例，给剂量和表观吸附量做个简单线性拟合，看看留出误差。有没有别的解释？请帮我准备一个能区分两种解释的下一轮实验建议，先放在这里让我审阅。文献带上原文链接。';
  const final=await h.chat({id:session.id,text:prompt});
  const reply=final.messages.findLast(m=>m.role==='assistant'&&m.kind==='agent');
  const evidence={qa,model:local?'local protocol fixture':'deepseek-flash',chatId:session.id,status:final.agentRun.status,review:final.agentRun.jointEvidenceReview,
   search:final.agentRun.hypothesisSearch,computations:final.agentRun.hypothesisComputations,
   proposals:final.agentRun.researchProposals?.map(p=>({title:p.title,status:p.status,steps:p.steps,questions:p.questions})),
   answer:reply?.text,citations:reply?.citations?.map(x=>({title:x.title,page:x.page,excerpt:x.excerpt}))};
  await fs.writeFile(path.join(qa,'result.json'),JSON.stringify(evidence,null,2)+'\n');
  console.log(path.join(qa,'result.json'));
  await auditSaved(qa);
 }finally{await studio.handlers.settingsSave({networkMode:'offline'}).catch(()=>{});await studio.close();}
}
const savedIndex=process.argv.indexOf('--audit-saved');
const result=savedIndex<0?main():auditSaved(path.resolve(process.argv[savedIndex+1]),true);
result.catch(error=>{console.error(error.stack);process.exitCode=1;});
