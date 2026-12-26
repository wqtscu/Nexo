'use strict'
// Real local handlers in a temporary, offline studio. No existing library or model account.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {isolatedStudio}=require('./isolated-studio.cjs')

async function main(){
 let folder
 const {qa,run}=await isolatedStudio('research',async arg=>{
  assert(arg.properties.includes('openDirectory'))
  return {filePaths:[folder],canceled:false}
 })
 folder=path.join(qa,'河口采样 · 合成测试')
 await fs.mkdir(folder)
 const csv='SYNTHETIC-estuary.csv',bytes='time_h,temperature_C,conductivity\n0,21.1,45\n1,21.8,43\n2,22.4,41\n'
 await fs.writeFile(path.join(folder,csv),bytes,{flag:'wx'})
 const saved=await run(async call=>{
  const create=name=>call('notebookProjectCreate',{name})
  const p=await create('河口水质 · 合成测试'),other=await create('独立研究')
  const project_id=p.id
  const first=(await call('literatureProjectCreate',{name:'水质监测方法'})).project
  const second=(await call('literatureProjectCreate',{name:'河口长期观测'})).project
  const grant=await call('projectOpen',{projectId:project_id,activate:false})
  assert.equal(grant.projectId,project_id)
  const scopes=await call('researchProjects')
  assert(!JSON.stringify(scopes).includes(JSON.stringify(folder).slice(1,-1)))
  const current=scopes.projects.find(r=>r.id===project_id)
  const [folderId]=current.folderProjectIds
  assert(folderId&&scopes.folders.some(f=>f.id===folderId))
  const patch={project_id,expected_revision:current.revision,name:'潮汐监测 · 合成测试',literatureProjectIds:[first.id],folderProjectIds:[folderId]}
  await assert.rejects(call('researchProjectConfigure',patch))
  const updated=await call('researchProjectConfigure',{...patch,confirmed:true})
  await assert.rejects(call('researchProjectConfigure',{...patch,confirmed:true}))
  await assert.rejects(call('researchProjectConfigure',{...patch,project_id:other.id,expected_revision:other.revision,confirmed:true}))
  await assert.rejects(call('researchProjectConfigure',{...patch,expected_revision:updated.revision,literatureProjectIds:['missing'],confirmed:true}))
  const projectChat=await call('researchCreateChat',{project_id})
  assert.equal(projectChat.researchProjectId,project_id)
  assert.equal(projectChat.literatureProjectId,first.id)
  assert.equal(projectChat.agentFolders?.length||0,0)
  console.log('PASS project revision, consent, exclusive folder ownership, single collection inheritance, no implicit file grant')
  const record=await call('notebookSave',{project_id,payload:{entryType:'entry',name:'河口站位 A',notes:'合成观测',status:'complete',researchLinks:[]}})
  const imported=await call('projectFolderFileImport',{projectId:project_id,folderId,relative:csv,recordIds:[record.id]})
  const args={project_id,id:record.id,expected_revision:record.revision}
  const one=await call('notebookOpenChat',args)
  assert.equal(one.experimentContext.recordId,record.id)
  assert.equal(one.experimentContext.databaseLinks[0].datasetId,imported.dataset.id)
  assert.equal(one.literatureProjectId,first.id)
  const changed=await call('notebookSave',{...args,payload:{notes:'已复核的合成观测'}})
  await assert.rejects(call('notebookOpenChat',args))
  await assert.rejects(call('notebookOpenChat',{...args,project_id:other.id,expected_revision:changed.revision}))
  const fresh=await call('notebookOpenChat',{...args,expected_revision:changed.revision})
  assert.notEqual(fresh.id,one.id)
  assert.equal(fresh.experimentContext.revision,changed.revision)
  assert.equal((await call('sessionGet',{id:one.id})).experimentContext.revision,record.revision)
  console.log('PASS record chat carries linked database context, stale and foreign revisions rejected, previous snapshot unchanged')
  await assert.rejects(call('notebookDatabaseDemo',{project_id}))
  const demo=await call('notebookDatabaseDemo',{project_id,confirmed:true})
  const listing=await call('notebookDatabaseState',{project_id})
  const entry=listing.datasets.find(d=>d.id===demo.dataset.id)
  assert.equal(entry.source.source,'synthetic_demonstration')
  assert.equal(entry.source.measured,false)
  assert.equal(entry.rows,6)
  const dataset_ids=[imported.dataset.id,demo.dataset.id]
  const plot={project_id,dataset_ids,confirmed:true}
  await assert.rejects(call('labOpenCanvas',{...plot,confirmed:false}))
  await assert.rejects(call('labOpenCanvas',{...plot,dataset_ids:[]}))
  await assert.rejects(call('labOpenCanvas',{...plot,project_id:other.id}))
  const s=await call('labOpenCanvas',plot)
  assert.equal(new Set(s.canvasReferences).size,2)
  assert.equal(s.datasets.length,2)
  assert(s.labRecords.records.some(r=>r.record_id===record.id))
  const repeated=await call('labOpenCanvas',plot)
  assert.equal(s.id,repeated.id)
  assert.equal(repeated.datasets.length,2)
  await call('researchProjectConfigure',{project_id,expected_revision:updated.revision,literatureProjectIds:[first.id,second.id],confirmed:true})
  await call('researchProjectConfigure',{project_id:other.id,expected_revision:other.revision,literatureProjectIds:[first.id,second.id],confirmed:true})
  const multiple=await call('researchCreateChat',{project_id:other.id})
  assert(!multiple.literatureProjectId)
  console.log('PASS six-row synthetic demo flagged, two-dataset canvas reused, foreign data rejected, multiple collections not guessed')
  return {project_id,recordId:record.id,rev:changed.revision,session:s.id}
 })
 await run(async call=>{
  const index=await call('researchProjects')
  const p=index.projects.find(r=>r.id===saved.project_id)
  assert.equal(p.literatureProjectIds.length,2)
  const state=await call('notebookState',{project_id:p.id})
  assert.equal(state.records.find(r=>r.id===saved.recordId).revision,saved.rev)
  assert.equal((await call('sessionGet',{id:saved.session})).datasets.length,2)
  assert.equal(await fs.readFile(path.join(folder,csv),'utf8'),bytes)
  console.log('PASS fresh profile reload preserved associations, source table, record revision and canvas')
 })
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1})
