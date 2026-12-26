'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
const make=dataRoot=>require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});
const entry=(name,researchLinks=[])=>({name,notes:'Temperature 25 C; humidity not recorded.',status:'planned',experimentDate:'2026-11-07',researchLinks});

test('a corrupt resource index does not prevent unrelated work and disables destructive cleanup',async()=>{
 const dir=await fs.mkdtemp(path.join(build,'research-index-recovery-'));let studio=make(dir);
 try{
  await studio.initialize();let h=studio.handlers;const p=await h.notebookProjectCreate({name:'Corrupt index fixture'});let chat=await h.researchCreateChat({project_id:p.id});chat=await h.useSample({id:chat.id});await studio.close();
  require('node:child_process').execFileSync(path.join(root,'work/.venv/bin/python'),['-c',"import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute(\"UPDATE workspace_snapshots SET body='{}'\"); c.commit()",path.join(dir,'research-workbench/lab.sqlite')]);
  studio=make(dir);await studio.initialize();h=studio.handlers;assert.match((await h.bootstrap()).recoveryNotice,/索引校验失败/);
  const other=await h.createSession();await h.renameSession({id:other.id,title:'Preserved new work'});assert.equal((await h.sessionGet({id:other.id})).title,'Preserved new work');
  await h.deleteSession({id:chat.id});const trash=(await h.bootstrap()).trash;await assert.rejects(h.purgeTrash({ids:trash.map(x=>x.id),confirmed:true}),/清理操作已暂停/);assert((await h.bootstrap()).trash.length);
  assert((await fs.readdir(path.join(dir,'datasets'))).length,'raw copies must remain present');
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true})}
});

test('an unavailable project asset preserves chat saves and blocks destructive cleanup until archive recovery',async()=>{
 const dir=await fs.mkdtemp(path.join(build,'research-archive-failure-'));let studio=make(dir);
 try{
  await studio.initialize();let h=studio.handlers;await h.settingsSave({networkMode:'offline'});const p=await h.notebookProjectCreate({name:'Archive recovery'});
  let s=await h.createSession();s=await h.useSample({id:s.id});const persisted=(await require('../../app/workspace/atomic-state.cjs').readDocument(path.join(dir,'sessions.json'))).value.find(x=>x.id===s.id),file=persisted.datasetEntries[0].path;
  await fs.rename(file,file+'.fixture-original');s=await h.researchBindChat({id:s.id,project_id:p.id});assert(s.researchRetentionIssue);assert(!s.pendingResearchAssets,'internal archive payload is not exposed to the UI');
  const other=await h.createSession();await h.renameSession({id:other.id,title:'Other chat still saves'});
  await h.deleteSession({id:s.id});let trash=(await h.bootstrap()).trash;const deleted=trash.find(x=>x.title===s.title);assert(deleted);
  await assert.rejects(h.purgeTrash({ids:[deleted.id],confirmed:true}),/ENOENT/);assert((await h.bootstrap()).trash.some(x=>x.id===deleted.id));
  await studio.close();studio=make(dir);await studio.initialize();h=studio.handlers;
  await fs.rename(file+'.fixture-original',file);await h.purgeTrash({ids:[deleted.id],confirmed:true});const catalog=await h.researchResources({project_id:p.id});assert.equal(catalog.resources.length,1);
  const opened=await h.researchOpenResource({project_id:p.id,resourceId:catalog.resources[0].id});assert.equal(opened.datasets.length,1);assert(!opened.researchRetentionIssue);
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true})}
});

test('new notebook records share a project query and load durable data after source-chat purge and restart',async()=>{
 const dir=await fs.mkdtemp(path.join(build,'research-workspace-'));let studio=make(dir);const originalFetch=global.fetch;let calls=0;global.fetch=async()=>{calls++;throw Error('Network disabled in workspace acceptance')};
 try{
  await studio.initialize();let h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const p=await h.notebookProjectCreate({name:'Electrode study'}),other=await h.notebookProjectCreate({name:'Private other study'});
  let source=await h.createSession();source=await h.useSample({id:source.id});const data=source.datasets[0];
  const a=await h.notebookSave({project_id:p.id,payload:entry('Control',[{kind:'data',id:data.id,chatId:source.id}])});
  const b=await h.notebookSave({project_id:p.id,payload:entry('Modified',[{kind:'data',id:data.id,chatId:source.id}])});
  const hidden=await h.notebookSave({project_id:other.id,payload:entry('Isolation sentinel')});
  await h.notebookSave({project_id:p.id,payload:{...entry('Protocol'),entryType:'protocol'}});
  await h.notebookSave({project_id:p.id,payload:{...entry('Archived'),status:'archived'}});
  assert.equal(a.payload.researchLinks[0].resourceId,b.payload.researchLinks[0].resourceId);
  let chat=await h.notebookOpenChat({project_id:p.id,id:a.id});
  assert.equal(chat.researchProjectId,p.id);assert.equal(chat.labRecords.project_id,p.id);
  const queried=await h.researchQueryRecords({id:chat.id});assert.equal(queried.total,2);assert(!JSON.stringify(queried).includes('Isolation sentinel'));assert(!JSON.stringify(queried).includes(dir));
  assert.equal((await h.researchQueryRecords({id:chat.id,includeArchived:true,includeProtocols:true})).total,4);
  let loaded=await h.researchLoadRecordData({id:chat.id,record_ids:[a.id,b.id]});assert.equal(loaded.datasets.length,1);assert.equal(loaded.labRecords.records.length,2);
  loaded=await h.researchLoadRecordData({id:chat.id,record_ids:[a.id,b.id]});assert.equal(loaded.datasets.length,1);assert.equal(loaded.labRecords.records.length,2);
  await assert.rejects(h.researchLoadRecordData({id:chat.id,record_ids:[a.id,hidden.id]}),/不属于/);
  const backlinks=await h.researchBacklinks({project_id:p.id,kind:'data',id:data.id});assert.deepEqual(new Set(backlinks.records.map(r=>r.id)),new Set([a.id,b.id]));
  await h.deleteSession({id:source.id});await h.deleteSession({id:chat.id});
  const trash=(await h.bootstrap()).trash;await h.purgeTrash({ids:trash.map(x=>x.id),confirmed:true});
  await studio.close();studio=make(dir);await studio.initialize();h=studio.handlers;
  chat=await h.notebookOpenChat({project_id:p.id,id:a.id});assert.equal(chat.datasets[0].id,data.id);
  const preview=await h.dataPreview({id:chat.id,datasetId:data.id});assert(preview);
  await h.notebookSave({project_id:p.id,id:a.id,expected_revision:a.revision,payload:{...a.payload,notes:'Updated after source deletion'}});
  const catalog=await h.researchResources({project_id:p.id});assert.equal(catalog.resources.length,1);
  const opened=await h.researchOpenResource({project_id:p.id,resourceId:catalog.resources[0].id});assert.equal(opened.datasets[0].id,data.id);
  assert.equal((await h.researchOpenResource({project_id:p.id,resourceId:catalog.resources[0].id})).id,opened.id,'unchanged source view is reused');
  await h.renameSession({id:opened.id,title:'Independent user analysis'});
  assert.notEqual((await h.researchOpenResource({project_id:p.id,resourceId:catalog.resources[0].id})).id,opened.id,'renamed working chat is never repurposed');
  await assert.rejects(h.researchOpenResource({project_id:other.id,resourceId:catalog.resources[0].id}),/不属于/);
  const standalone=await h.createSession();assert(!standalone.researchProjectId);assert.notEqual(standalone.id,chat.id);
  assert.equal(calls,0);
 }finally{await studio.close();global.fetch=originalFetch;await fs.rm(dir,{recursive:true,force:true});}
});

test('project configuration is revisioned, scope inheritance explicit and standalone drafts isolated',async()=>{
 const dir=await fs.mkdtemp(path.join(build,'research-project-'));const studio=make(dir);
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const p=await h.notebookProjectCreate({name:'Project A'}),q=await h.notebookProjectCreate({name:'Project B'}),lit=(await h.literatureProjectCreate({name:'Shared references'})).project;
  const originalDraft=await h.createSession();
  const changed=await h.researchProjectConfigure({project_id:p.id,expected_revision:p.revision,literatureProjectIds:[lit.id]});assert.equal(changed.revision,2);
  await assert.rejects(h.researchProjectConfigure({project_id:p.id,expected_revision:p.revision,name:'Outdated edit'}),/冲突/);
  await assert.rejects(h.researchProjectConfigure({project_id:p.id,expected_revision:changed.revision,folderProjectIds:['missing']}),/不存在/);
  let s=await h.researchCreateChat({project_id:p.id});assert.equal(s.literatureProjectId,lit.id);
  assert.notEqual(originalDraft.id,s.id);assert(!((await h.sessionGet({id:originalDraft.id})).researchProjectId));
  assert.equal((await h.researchCreateChat({project_id:p.id})).id,s.id);
  const another=await h.researchCreateChat({project_id:q.id});assert.notEqual(another.id,s.id);assert(!another.literatureProjectId);
  const standalone=await h.createSession();assert.notEqual(standalone.id,s.id);assert.notEqual(standalone.id,another.id);
  await h.researchBindChat({id:s.id,project_id:q.id});assert(!((await h.sessionGet({id:s.id})).literatureProjectId));
  await h.literatureBind({id:s.id,projectId:null});await h.researchBindChat({id:s.id,project_id:p.id});assert(!((await h.sessionGet({id:s.id})).literatureProjectId));
  const listing=await h.researchProjects();assert.equal(listing.projects.length,2);assert.equal(listing.projects.find(x=>x.id===p.id).literatureProjectIds[0],lit.id);
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true});}
});

test('project figures retain old inputs and artifacts through version trimming, purge and restart; corruption is detected',async()=>{
 const dir=await fs.mkdtemp(path.join(build,'research-figure-'));let studio=make(dir);
 try{
  await studio.initialize();let h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const p=await h.notebookProjectCreate({name:'Reproducible figure test'});let s=await h.researchCreateChat({project_id:p.id});
  s=await h.researchExample({id:s.id,preset:'regression'});const firstId=s.artifact.id;
  const before=await h.researchResources({project_id:p.id});const first=before.resources.find(r=>r.kind==='figure'&&r.source.artifactId===firstId);assert(first);
  for(const style of ['wide','clean','paper','wide'])s=await h.researchStyle({id:s.id,style});
  assert(!s.versions.some(v=>v.id===firstId));
  const resources=await h.researchResources({project_id:p.id});assert.equal(resources.resources.filter(r=>r.kind==='figure').length,5);
  await h.deleteSession({id:s.id});await h.purgeTrash({ids:(await h.bootstrap()).trash.map(t=>t.id),confirmed:true});
  await studio.close();studio=make(dir);await studio.initialize();h=studio.handlers;
  const restored=await h.researchOpenResource({project_id:p.id,resourceId:first.id});assert.equal(restored.artifact.id,firstId);assert(restored.datasets.length>0);
  assert.equal((await h.researchResources({project_id:p.id})).resources.filter(r=>r.kind==='figure').length,5);
  const png=restored.artifact.png;assert((await fs.stat(png)).size>0);
  await fs.writeFile(png,'corrupted test fixture');
  await assert.rejects(h.researchOpenResource({project_id:p.id,resourceId:first.id}),/校验失败/);
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true});}
});
