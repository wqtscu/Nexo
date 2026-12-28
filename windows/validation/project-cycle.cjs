'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {isolatedStudio}=require('./isolated-studio.cjs')

async function main(){
 let choice=null
 const {qa,run}=await isolatedStudio('project',async spec=>{
  assert(spec.properties.includes('openDirectory'))
  assert(choice===null||choice===samples||choice===extra)
  return {canceled:!choice,filePaths:choice?[choice]:[]}
 })
 const samples=path.join(qa,'观测样本'),extra=path.join(qa,'追加授权')
 for(const f of [samples,extra])await fs.mkdir(f)
 const text='sample_id,voltage,duration\nS-1,3.21,12\nS-2,3.7,16\nS-3,3.8,22\n'
 const csv='复测.csv',full=path.join(samples,csv)
 await fs.writeFile(full,text)
 await fs.writeFile(path.join(samples,'.not-public.csv'),text)
 const digest=createHash('sha256').update(text).digest('hex')
 const {projectId,folderId,id,dataset}=await run(async call=>{
  const status=await call('providerReachability')
  assert.equal(status.providers.length,5)
  assert(status.providers.every(v=>v.state==='offline'))
  assert.equal((await call('projectOpen')).canceled,true)
  choice=samples
  const source=await call('projectOpen')
  const projectId=source.projectId,id=source.session.id
  const folderId=source.projects.find(p=>p.id===projectId).folders[0].id
  const ids={projectId,folderId}
  const visible=await call('projectFolderFiles',ids)
  assert.deepEqual(visible.files.map(v=>v.path),[csv])
  assert.equal((await call('projectFolderFiles',{...ids,query:'unmatched'})).total,0)
  await assert.rejects(call('projectFolderFileImport',{...ids,relative:'../'+csv}))
  const item={...ids,relative:csv}
  const preview=await call('projectFolderFilePreview',item)
  assert.equal(preview.kind,'text')
  assert(preview.text.includes('S-2,3.7,16'))
  assert.equal(preview.bytes,Buffer.byteLength(text))
  assert(!Object.hasOwn(preview,'path'))
  assert(!JSON.stringify(preview).includes(samples))
  assert.equal((await call('notebookDatabaseState',{project_id:projectId})).datasets.length,0)
  await assert.rejects(call('projectFolderFilePreview',{...item,path:full}))
  await assert.rejects(call('projectFolderFilePreview',{...item,relative:'../'+csv}))
  await assert.rejects(call('projectFolderFilePreview',{...item,relative:'.not-public.csv'}))
  await assert.rejects(call('projectFolderFilePreview',{...item,projectId:'other'}))
  const result=await call('projectFolderFileImport',item)
  const dataset=result.dataset.id
  const record=(await call('notebookDatabaseState',{project_id:projectId})).datasets.find(d=>d.id===dataset)
  assert.equal(record.rows,3);assert.equal(record.sha256,digest)
  const renamed=await call('projectUpdate',{projectId,name:'合成测试 · 已复核',pinned:true})
  assert(renamed.projects.find(p=>p.id===projectId).pinned)
  const archived=await call('projectVisibility',{projectId,action:'archive'})
  assert(archived.projects.find(p=>p.id===projectId).archived)
  await assert.rejects(call('projectFolderFilePreview',item))
  await assert.rejects(call('createSession',{projectId}))
  await call('projectVisibility',{projectId,action:'restore'})
  const standalone=await call('createSession',{excludeId:id})
  const moved=await call('moveSession',{id:standalone.id,projectId})
  assert(moved.agentFolders.some(g=>g.id===folderId))
  assert((await call('projectFiles',{id:standalone.id})).files.some(f=>f.path===csv))
  await assert.rejects(call('projectDetach',{id:standalone.id}))
  assert(!(await call('projectDetach',{id:standalone.id,confirmed:true})).projectRootId)
  await assert.rejects(call('projectFiles',{id:standalone.id}))
  await assert.rejects(call('projectVisibility',{projectId,action:'delete'}))
  const detached=await call('moveSession',{id:standalone.id,projectId:null})
  assert(!detached.agentFolders.some(g=>g.id===folderId))
  choice=extra
  const linked=await call('agentGrantFolder',{id})
  const grant=linked.agentFolders.find(f=>f.name===path.basename(extra))
  assert(grant)
  const reduced=await call('agentRevokeFolder',{id,rootId:grant.id})
  assert(!reduced.agentFolders.some(g=>g.id===grant.id))
  console.log('PASS project picker, scoped search, import hash, pin, archive, restore, move and revoke')
  return {projectId,folderId,id,dataset}
 })
 await run(async call=>{
  const entry=(await call('folderProjects')).projects.find(p=>p.id===projectId)
  assert(entry.pinned&&!entry.archived&&entry.name==='合成测试 · 已复核')
  assert((await call('sessionGet',{id})).agentFolders.some(f=>f.id===folderId))
  await call('projectRemove',{projectId:folderId})
  await assert.rejects(call('projectFolderFiles',{projectId,folderId}))
  await assert.rejects(call('projectFolderFilePreview',{projectId,folderId,relative:csv}))
  console.log('PASS read-only preview, hidden file, traversal, wrong project, archived project and revoked folder')
  assert(!(await call('sessionGet',{id})).agentFolders.some(f=>f.id===folderId))
  const kept=(await call('notebookDatabaseState',{project_id:projectId})).datasets.find(d=>d.id===dataset)
  assert.equal(kept.sha256,digest)
  assert.equal(await fs.readFile(full,'utf8'),text)
  console.log('PASS fresh studio retained project, removed grant, preserved imported dataset and original CSV')
 })
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1})
