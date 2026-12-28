'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..');
test('desktop notebook persists revisions, attachments and linked chat context without model calls',async()=>{
 const dir=await fs.mkdtemp(path.join(root,'build','v'+require('../../package.json').version,'eln-'));
 const originalFetch=global.fetch;let calls=0;global.fetch=async()=>{calls++;throw Error('No network permitted')};
 const make=()=>require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});
 let studio=make();
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const p=await h.notebookProjectCreate({name:'Synthetic notebook acceptance'}),project_id=p.id;
  let r=await h.notebookSave({project_id,payload:{name:'Local experiment',notes:'Original observation',status:'planned',experimentDate:'2026-11-06',researchLinks:[]}});
  assert.equal(r.revision,1);const id=r.id;
  r=await h.notebookSave({project_id,id,expected_revision:1,payload:{...r.payload,notes:'Updated observation'}});assert.equal(r.revision,2);
  await assert.rejects(h.notebookSave({project_id,id,expected_revision:1,payload:r.payload}),/冲突/);
  await assert.rejects(h.notebookSave({project_id,id,expected_revision:2,payload:{...r.payload,experimentDate:'2026-99-99'}}),/日期/);
  const history=await h.notebookHistory({project_id,id});assert.equal(history.revisions.length,2);assert.equal(history.revisions[0].payload.notes,'Original observation');
  const source=path.join(dir,'source.txt');await fs.writeFile(source,'unaltered original attachment');const sha=b=>crypto.createHash('sha256').update(b).digest('hex'),before=sha(await fs.readFile(source));
  r=await h.notebookAttach({project_id,id,path:source,expected_revision:r.revision});assert.equal(r.payload.attachment_ids.length,1);
  const attachment=await h.labOpenRecordAsset({project_id,id:r.payload.attachment_ids[0]});assert.equal(sha(await fs.readFile(attachment.path)),before);assert.equal(sha(await fs.readFile(source)),before);
  let chat=await h.createSession();const refs=await h.referenceIndex({id:chat.id});
  r=await h.notebookSave({project_id,id,expected_revision:r.revision,payload:{...r.payload,researchLinks:[{kind:'chat',chatId:chat.id}]}});
  const opened=await h.notebookOpenChat({project_id,id});assert.equal(opened.experimentContext.revision,r.revision);assert.equal(opened.experimentContext.notes,'Updated observation');assert.equal(opened.messages.length,0);
  await assert.rejects(h.notebookSave({project_id,id,expected_revision:r.revision,payload:{...r.payload,researchLinks:[{kind:'data',chatId:chat.id,id:'invalid'}]}}),/失效/);
  const fixtureDir=path.join(dir,'pdf-fixtures');
  const python=process.env.VOLTF_PYTHON||path.join(root,'work/.venv/bin/python');
  require('node:child_process').execFileSync(python,['-B',path.join(__dirname,'literature-fixtures.py'),fixtureDir],{windowsHide:true});
  const lp=(await h.literatureProjectCreate({name:'Synthetic linked evidence'})).project;
  const job=await h.literatureImport({projectId:lp.id,paths:[path.join(fixtureDir,'battery.pdf')]});let result;
  for(let i=0;i<100;i++){result=await h.literatureJob({jobId:job.jobId});if(!['queued','running'].includes(result.status))break;await new Promise(r=>setTimeout(r,30));}
  assert.equal(result.status,'completed');const docs=await h.literatureDocuments({projectId:lp.id});assert.equal(docs.items.length,1);
  r=await h.notebookSave({project_id,id,expected_revision:r.revision,payload:{...r.payload,researchLinks:[{kind:'literature',projectId:lp.id,documentId:docs.items[0].id}]}});
  assert(r.payload.researchLinks[0].sha256);assert(r.payload.researchLinks[0].indexRevision);
  const page2=await h.literatureSource({projectId:lp.id,documentId:docs.items[0].id,page:2});
  const excerpt=page2.pageText.trim().split('\n').filter(Boolean).slice(0,2).join('\n');
  const link={kind:'literature',projectId:lp.id,documentId:docs.items[0].id,page:2,excerpt,purpose:'comparison',note:'Synthetic comparison only',sha256:docs.items[0].sha256,indexRevision:page2.indexRevision};
  r=await h.notebookAttachEvidence({project_id,id,expected_revision:r.revision,link});
  assert.equal(r.payload.researchLinks.length,2);const evidence=r.payload.researchLinks[1];assert.equal(evidence.page,2);assert.equal(evidence.excerpt,excerpt);assert.equal(evidence.purpose,'comparison');assert.equal(evidence.verification,'exact-normalized-page-text');
  r=await h.notebookAttachEvidence({project_id,id,expected_revision:r.revision,link});assert.equal(r.payload.researchLinks.length,2,'same passage is not duplicated');
  assert.equal((await h.researchBacklinks({project_id,kind:'literature',id:docs.items[0].id})).records[0].id,id);
  let methodRecord=await h.notebookSave({project_id,payload:{name:'Synthetic method backlink',notes:'',status:'planned',experimentDate:'2026-11-10',researchLinks:[]}});
  methodRecord=await h.notebookAttachEvidence({project_id,id:methodRecord.id,expected_revision:methodRecord.revision,link:{...link,purpose:'method',note:'Synthetic method basis; not measured validation'}});
  const storedMethod=(await h.notebookState({project_id})).records.find(x=>x.id===methodRecord.id).payload.researchLinks[0];assert.equal(storedMethod.purpose,'method');assert.equal(storedMethod.note,'Synthetic method basis; not measured validation');
  for(const target of [{id:docs.items[0].id},{documentId:docs.items[0].id}])assert((await h.researchBacklinks({project_id,kind:'literature',...target})).records.some(x=>x.id===methodRecord.id),'Exact document identifier resolves saved method record backlink');
  await assert.rejects(h.notebookAttachEvidence({project_id,id,expected_revision:r.revision-1,link}),/冲突/);
  for(const wrong of [{page:1},{excerpt:'Invented measurement: 9123.456 mAh/g'},{sha256:'a'.repeat(64),excerpt:page2.pageText.trim()+' invalid'},{purpose:'proven-cause'}])await assert.rejects(h.notebookAttachEvidence({project_id,id,expected_revision:r.revision,link:{...link,...wrong}}));
  const otherEvidenceProject=(await h.notebookProjectCreate({name:'Unrelated experiment'})).id;
  await assert.rejects(h.notebookAttachEvidence({project_id:otherEvidenceProject,id,expected_revision:r.revision,link}),/不属于|不存在/);
  for(const fields of [{status:'archived'},{entryType:'protocol'}]){
   const excluded=await h.notebookSave({project_id,payload:{name:'Unavailable attachment target',notes:'',status:'planned',researchLinks:[],...fields}});
   await assert.rejects(h.notebookAttachEvidence({project_id,id:excluded.id,expected_revision:excluded.revision,link}),/不可关联/);
   const versions=(await h.notebookHistory({project_id,id:excluded.id})).revisions;
   assert.equal(versions.length,1);
   assert.deepEqual(versions[0].payload.researchLinks,[]);
  }
  const evidenceChat=await h.notebookOpenChat({project_id,id});assert.equal(evidenceChat.literatureProjectId,lp.id);
  await h.literatureProjectArchive({projectId:lp.id});r=await h.notebookSave({project_id,id,expected_revision:r.revision,payload:{...r.payload,notes:'Updated observation'}});assert.equal(r.payload.researchLinks[0].sha256,docs.items[0].sha256);
  assert.equal(r.payload.researchLinks[1].indexRevision,page2.indexRevision);assert.equal(r.payload.researchLinks[1].excerpt,excerpt);
  await studio.close();studio=make();await studio.initialize();const reopened=(await studio.handlers.notebookState({project_id})).records.find(x=>x.id===id);assert.equal(reopened.revision,r.revision);assert.equal(reopened.payload.notes,'Updated observation');
  assert.equal((await studio.handlers.sessionGet({id:opened.id})).experimentContext.recordId,id);assert.equal(calls,0);
 }finally{await studio.close();global.fetch=originalFetch;await fs.rm(dir,{recursive:true,force:true})}
});

test('notebook protocols, folders, copy and restore retain source revisions and isolate projects',async()=>{
 const dir=await fs.mkdtemp(path.join(root,'build','v'+require('../../package.json').version,'eln-workflow-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const project_id=(await h.notebookProjectCreate({name:'Notebook workflow fixture'})).id;
  const folder=await h.notebookFolderCreate({project_id,name:'Series A'});assert.deepEqual(folder.payload.notebookFolders,['Series A']);
  const protocol=await h.notebookSave({project_id,payload:{name:'Reusable procedure',entryType:'protocol',folder:'Series A',notes:'Prepare sample. Record observations in the new entry.',status:'planned',experimentDate:'2026-11-06',researchLinks:[]}});
  let copy=await h.notebookDuplicate({project_id,id:protocol.id,entryType:'entry',name:'Run 1'});
  assert.notEqual(copy.id,protocol.id);assert.equal(copy.payload.entryType,'entry');assert.deepEqual(copy.payload.derivedFrom,{id:protocol.id,revision:1});
  copy=await h.notebookSave({project_id,id:copy.id,expected_revision:copy.revision,payload:{...copy.payload,notes:'Observed a change',protocolLinks:[{id:protocol.id,revision:1,name:'untrusted title'}]}});
  assert.equal(copy.payload.protocolLinks[0].name,protocol.payload.name);
  assert.equal((await h.notebookHistory({project_id,id:protocol.id})).revisions.length,1);
  const source=path.join(dir,'observation.txt');await fs.writeFile(source,'test-only attachment');copy=await h.notebookAttach({project_id,id:copy.id,expected_revision:copy.revision,path:source});
  const lastRevision=copy.revision;copy=await h.notebookRestore({project_id,id:copy.id,revision:1,expected_revision:lastRevision});
  assert.equal(copy.revision,lastRevision+1);assert.equal(copy.payload.notes,protocol.payload.notes);assert.equal(copy.payload.attachment_ids,undefined);assert.equal(copy.payload.protocolLinks,undefined);
  const history=await h.notebookHistory({project_id,id:copy.id});assert.equal(history.revisions.length,3);assert.equal(history.revisions[1].payload.attachment_ids.length,1);
  await assert.rejects(h.notebookRestore({project_id,id:copy.id,revision:2,expected_revision:lastRevision}),/冲突/);
  await assert.rejects(h.notebookRestore({project_id,id:copy.id,revision:900,expected_revision:copy.revision}),/不存在/);
  const other=(await h.notebookProjectCreate({name:'Another project'})).id;
  await assert.rejects(h.notebookDuplicate({project_id:other,id:copy.id}),/不存在|不属于/);
  await assert.rejects(h.notebookSave({project_id,id:copy.id,expected_revision:copy.revision,payload:{...copy.payload,attachment_ids:['missing']}}),/附件/);
  await assert.rejects(h.notebookSave({project_id,id:copy.id,expected_revision:copy.revision,payload:{...copy.payload,protocolLinks:[{id:protocol.id,revision:900}]}}),/方案/);
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true})}
});
