'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {root,build,output}=require('./test-paths.cjs');
const {createLiterature}=require('../../app/literature/literature.cjs');
const python=path.join(root,'work/.venv/bin/python'),backendDir=path.join(root,'backend');
const runRoot=path.join(build,'literature-regression-'+Date.now()),fixtures=path.join(runRoot,'synthetic-inputs');
execFileSync(python,['-B',path.join(__dirname,'literature-fixtures.py'),fixtures],{cwd:root});
const digest=async p=>crypto.createHash('sha256').update(await fs.readFile(p)).digest('hex');
const apiFor=name=>createLiterature({root:path.join(runRoot,name),python,backendDir});
async function settled(api,id){for(let i=0;i<500;i++){const j=await api.job({jobId:id});if(!['queued','running','cancelling'].includes(j.status))return j;await new Promise(r=>setTimeout(r,20));}throw Error('Synthetic literature job did not settle');}
async function imported(api,projectId,paths){const j=await api.import({projectId,paths});return settled(api,j.jobId);}

test('Store import uses the selected PDF copy, keeps the original source identity and reports capture warnings',async()=>{
 const {createStudio}=require('../studio-core.cjs');
 const dataRoot=path.join(runRoot,'synthetic-store-container');
 const studio=createStudio({projectRoot:root,dataRoot,storeBuild:true,emit:()=>{},openPath:()=>{},openExternal:()=>{}});
 try{
  await studio.initialize();
  const h=studio.handlers,p=(await h.literatureProjectCreate({name:'Synthetic Mac Store import'})).project;
  const original=path.join(fixtures,'battery.pdf'),hash=await digest(original);
  const target=path.join(dataRoot,'literature','staged-inputs',crypto.randomUUID());
  await fs.mkdir(target,{recursive:true});
  const copied=path.join(target,'battery.pdf');
  await fs.copyFile(original,copied);
  const input={path:copied,sourceKey:original,sourceLabel:'battery.pdf'};
  const job=await h.literatureImport({projectId:p.id,selectedInputs:[input],inputWarnings:['Missing second PDF']});
  const complete=await settled({job:args=>h.literatureJob(args)},job.id);
  assert.equal(complete.completed,1);
  assert.equal(complete.items[0].sourceKey,original);
  assert.deepEqual(complete.warnings,['Missing second PDF']);
  for(let i=0;i<80&&await fs.stat(copied).then(()=>true,()=>false);i++)await new Promise(r=>setTimeout(r,10));
  await assert.rejects(fs.stat(copied),{code:'ENOENT'});
  assert.equal(await digest(original),hash);
  const source=await h.literatureSource({projectId:p.id,documentId:complete.items[0].documentId,page:2});
  assert.equal(source.document.sha256,hash);
  assert.equal(source.page,2);
 }finally{await studio.close();}
});

test('real PDF import, Chinese/English page search, project isolation, statuses and duplicate accounting',async()=>{
 const api=apiFor('catalog');try{
 const p=(await api.projectCreate({name:'Synthetic literature A'})).project,q=(await api.projectCreate({name:'Synthetic literature B'})).project;
 const inputs=['battery.pdf','mechanics.pdf','scan.pdf','corrupt.pdf'].map(n=>path.join(fixtures,n)),before=await Promise.all(inputs.map(digest));
 const created=await api.import({projectId:p.id,paths:inputs});assert.equal(created.status,'queued');const job=await settled(api,created.id);assert.equal(job.status,'completed_with_errors');assert.equal(job.completed,3);assert.equal(job.failed,1);assert.equal(job.total,4);assert.match(job.items.find(i=>i.status==='failed').error,/EOF|PDF|stream/i);
 const docs=await api.documents({projectId:p.id});assert.equal(docs.total,3);assert.equal(docs.items.filter(d=>d.status==='indexed').length,2);assert.equal(docs.items.filter(d=>d.status==='needs_ocr').length,1);
 const hits=await api.search({projectId:p.id,queries:['电池','electrolyte']});assert(hits.items.length>=2);assert.equal(hits.method,'fts5_rrf');assert.equal(hits.semanticSearch,false);assert.equal(hits.items[0].page,1);assert.match(hits.items[0].quote,/电池电解液/);assert.equal(hits.items[0].sha256,before[0]);assert.equal(hits.items[0].projectId,p.id);
 const source=await api.source({projectId:p.id,documentId:hits.items[0].documentId,chunkId:hits.items[0].chunkId,expectedSha256:before[0]});assert.equal(await digest(source.path),before[0]);assert.equal(source.page,1);assert.match(source.pageText,/electrolyte/);assert.notEqual(source.path,inputs[0]);
 await assert.rejects(api.source({projectId:q.id,documentId:source.document.id}),/不属于/);await assert.rejects(api.source({projectId:p.id,documentId:source.document.id,page:99}),/页码/);await assert.rejects(api.source({projectId:p.id,documentId:source.document.id,expectedSha256:'0'.repeat(64)}),/校验值/);
 await imported(api,q.id,[path.join(fixtures,'isolated.pdf')]);assert.equal((await api.search({projectId:p.id,query:'SECRETOTHERPROJECT'})).items.length,0);assert.equal((await api.search({projectId:q.id,query:'SECRETOTHERPROJECT'})).items.length,1);assert.equal((await api.search({projectId:p.id,query:'" OR * - : SELECT'})).items.length,0);
 const reused=await imported(api,p.id,[inputs[0],inputs[0]]);assert.equal(reused.total,1);assert.equal(reused.items[0].status,'reused');assert.equal((await api.documents({projectId:p.id})).total,3);
 const meta=await api.importSources({projectId:p.id,candidates:[{sourceKey:'synthetic-metadata',sourceType:'endnote_ris',metadata:{title:'Synthetic citation without PDF',authors:['Example A'],year:'2025',doi:'10.example/synthetic'}},{sourceKey:'synthetic-missing',sourceType:'zotero',status:'missing',metadata:{title:'Synthetic unavailable attachment'},error:'PDF 尚未下载'}]});const mj=await settled(api,meta.id);assert.deepEqual(mj.items.map(i=>i.status),['metadata_only','missing']);const all=await api.documents({projectId:p.id,limit:2});assert.equal(all.total,5);assert.equal(all.nextOffset,2);assert.equal((await api.search({projectId:p.id,query:'unavailable'})).items.length,0);
 assert.deepEqual(await Promise.all(inputs.map(digest)),before);const projects=(await api.projects()).projects;assert.equal(projects.find(x=>x.id===p.id).indexedCount,2);assert.equal(projects.find(x=>x.id===p.id).documentCount,5);
 await fs.writeFile(path.join(output,'literature-local-regression.json'),JSON.stringify({syntheticOnly:true,noCloud:true,pypdf:'6.21.4',actualChinesePdfExtraction:true,fts5:true,semanticSearch:false,immutableSource:true,statuses:['indexed','needs_ocr','failed','metadata_only','missing'],projectIsolation:true,sourceRoot:runRoot},null,2));
 }finally{await api.close();}
});

test('source updates create immutable revisions; archive keeps historical citations and same-name files distinct',async()=>{
 const api=apiFor('revisions');try{
 const p=(await api.projectCreate({name:'Synthetic revisions'})).project,folder=path.join(runRoot,'mutable-synthetic');await fs.mkdir(folder,{recursive:true});const input=path.join(folder,'paper.pdf');await fs.copyFile(path.join(fixtures,'revision.pdf'),input);const first=await imported(api,p.id,[input]);const old=first.items[0].documentId,oldSha=await digest(input);
 await fs.copyFile(path.join(fixtures,'revision-new.pdf'),input);const second=await imported(api,p.id,[input]);assert.notEqual(second.items[0].documentId,old);assert.equal((await api.documents({projectId:p.id})).total,1);assert.equal((await api.search({projectId:p.id,query:'OLDREVISION'})).items.length,0);assert.equal((await api.search({projectId:p.id,query:'NEWREVISION'})).items.length,1);
 const historical=await api.source({projectId:p.id,documentId:old,expectedSha256:oldSha});assert.match(historical.pageText,/OLDREVISION/);assert.equal(await digest(historical.path),oldSha);
 const otherFolder=path.join(runRoot,'other-synthetic');await fs.mkdir(otherFolder,{recursive:true});const other=path.join(otherFolder,'paper.pdf');await fs.copyFile(path.join(fixtures,'mechanics.pdf'),other);await imported(api,p.id,[other]);assert.equal((await api.documents({projectId:p.id})).total,2);
 await api.projectArchive({projectId:p.id});assert.equal((await api.projects()).projects.length,0);assert.equal((await api.projects({includeArchived:true})).projects.length,1);await assert.rejects(api.search({projectId:p.id,query:'revision'}),/归档/);await assert.rejects(api.source({projectId:p.id,documentId:old}),/归档/);assert.equal((await api.source({projectId:p.id,documentId:old,includeArchived:true,expectedSha256:oldSha})).path,historical.path);
 await api.projectArchive({projectId:p.id,archived:false});await api.projectUpdate({projectId:p.id,name:'Restored synthetic'});assert.equal((await api.projects()).projects[0].name,'Restored synthetic');assert.equal((await api.search({projectId:p.id,query:'NEWREVISION'})).items.length,1);
 const pin=(await api.search({projectId:p.id,query:'NEWREVISION'})).items[0];
 const refreshed=await settled(api,(await api.reindex({projectId:p.id,documentId:pin.documentId})).jobId);
 assert.equal(refreshed.items[0].documentId,pin.documentId);assert.equal(refreshed.items[0].status,'indexed');
 const after=(await api.search({projectId:p.id,query:'NEWREVISION'})).items[0];
 assert.notEqual(after.indexRevision,pin.indexRevision);assert.equal(after.sha256,pin.sha256);
 const saved=await api.source({projectId:p.id,documentId:pin.documentId,chunkId:pin.chunkId,page:pin.page,indexRevision:pin.indexRevision,expectedSha256:pin.sha256});
 assert.equal(saved.chunk.text,pin.excerpt);assert.equal((await api.documents({projectId:p.id})).total,2);
 await assert.rejects(api.source({projectId:p.id,documentId:pin.documentId,chunkId:pin.chunkId,page:pin.page+1}),/物理 PDF 页/);
 await fs.copyFile(path.join(fixtures,'corrupt.pdf'),input);const bad=await imported(api,p.id,[input]);assert.equal(bad.failed,1);assert.equal((await api.search({projectId:p.id,query:'NEWREVISION'})).items.length,1);assert.equal((await api.documents({projectId:p.id})).total,2);
 }finally{await api.close();}
});

test('cancel/resume, close/reopen and failed-source retry preserve completed items',async()=>{
 const api=apiFor('recovery');try{
 const p=(await api.projectCreate({name:'Synthetic recovery'})).project;const j=await api.import({projectId:p.id,paths:[path.join(fixtures,'long.pdf'),path.join(fixtures,'battery.pdf')]});await api.jobCancel({jobId:j.id});let cancelled=await settled(api,j.id);assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.canResume,true);const doneBefore=cancelled.items.filter(i=>i.documentId).map(i=>i.documentId);await api.jobResume({jobId:j.id});const done=await settled(api,j.id);assert.equal(done.status,'completed');assert.equal(done.completed,2);for(const id of doneBefore)assert(done.items.some(i=>i.documentId===id));
 const fix=path.join(runRoot,'synthetic-fix.pdf');await fs.copyFile(path.join(fixtures,'corrupt.pdf'),fix);const bad=await imported(api,p.id,[path.join(fixtures,'mechanics.pdf'),fix]);assert.equal(bad.failed,1);const successId=bad.items[0].documentId;await fs.copyFile(path.join(fixtures,'battery.pdf'),fix);await api.jobResume({jobId:bad.id});const good=await settled(api,bad.id);assert.equal(good.failed,0);assert.equal(good.items[0].documentId,successId);assert.equal(good.items[1].status,'reused');
 }finally{await api.close();}
 const restarted=apiFor('recovery');try{const p=(await restarted.projects()).projects[0];assert.equal(p.indexedCount,3);}finally{await restarted.close();}
});

test('symlink traversal is rejected and managed source tampering fails verification',async()=>{
 const api=apiFor('paths');try{
 const p=(await api.projectCreate({name:'Synthetic path safety'})).project,folder=path.join(runRoot,'selected-folder'),outside=path.join(runRoot,'outside-selected');await fs.mkdir(folder,{recursive:true});await fs.mkdir(outside,{recursive:true});await fs.copyFile(path.join(fixtures,'battery.pdf'),path.join(folder,'real.pdf'));await fs.copyFile(path.join(fixtures,'isolated.pdf'),path.join(outside,'outside.pdf'));await fs.symlink(path.join(outside,'outside.pdf'),path.join(folder,'linked.pdf'));await fs.symlink(outside,path.join(folder,'linked-dir'));
 const job=await api.import({projectId:p.id,folder}),done=await settled(api,job.id);assert.equal(done.total,1);assert(done.warnings.some(w=>w.includes('符号链接')));assert.equal((await api.search({projectId:p.id,query:'SECRETOTHERPROJECT'})).items.length,0);const bad=await imported(api,p.id,[path.join(folder,'linked.pdf'),path.join(folder,'linked-dir','outside.pdf')]);assert.equal(bad.failed,2);assert(bad.items.every(i=>/符号链接/.test(i.error)));
 const source=await api.source({projectId:p.id,documentId:done.items[0].documentId});await fs.chmod(source.path,0o644);await fs.writeFile(source.path,'synthetic tamper');await assert.rejects(api.source({projectId:p.id,documentId:source.document.id,expectedSha256:source.document.sha256}),/校验失败/);
 }finally{await api.close();}
});

test('service close cancels startup and running indexing; restart exposes recoverable work',async()=>{
 const immediate=apiFor('startup-cancel'),firstRead=immediate.projects();const closing=immediate.close();await assert.rejects(firstRead,/取消|关闭/);await closing;
 const reopened=apiFor('startup-cancel');await reopened.projects();await reopened.close();
 const api=apiFor('process-recovery');const p=(await api.projectCreate({name:'Synthetic close recovery'})).project;
 const job=await api.import({projectId:p.id,paths:[path.join(fixtures,'long.pdf')]});await api.close();
 const restart=apiFor('process-recovery');try{
  let j=await restart.job({jobId:job.id});assert(['queued','running','interrupted','completed'].includes(j.status),j.status);assert.equal((await restart.projects()).projects[0].latestJobId,job.id);
  if(j.canResume)await restart.jobResume({jobId:job.id});j=await settled(restart,job.id);assert.equal(j.status,'completed');assert.equal(j.completed,1);
 }finally{await restart.close();}
});

test('closing an already-ready service prevents queued same-tick mutations from starting',async()=>{const api=apiFor('ready-close-race');await api.ready;const pending=api.projectCreate({name:'Must not persist'});const rejected=assert.rejects(pending,/关闭/);await api.close();await rejected;const restarted=apiFor('ready-close-race');try{assert.equal((await restarted.projects()).projects.length,0);}finally{await restarted.close();}});
