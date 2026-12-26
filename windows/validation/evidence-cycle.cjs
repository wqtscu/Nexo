'use strict'
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {isolatedStudio}=require('./isolated-studio.cjs')
const read=bytes=>JSON.parse(Buffer.from(bytes.base64,'base64'))
async function main(){
 const {run}=await isolatedStudio('evidence')
 const source=await run(async call=>{
  const study=(await call('windows.studies')).items.find(x=>x.key==='astronomy')
  const tool=(await call('marketList')).items.find(x=>x.id===study.id&&x.official)
  if(!tool.installed)await call('marketInstall',{ref:tool.ref})
  const {id}=await call('marketStart',{ref:tool.ref})
  const s=await call('windows.runStudy',{id,studyKey:study.key,analysis:study.cases[0].metric})
  const m=s.messages.at(-1),original={id,messageId:m.id}
  assert(m.marketResult?.receipt,m.text||"Missing run receipt")
  const output=await call('marketReadResultExport',original)
  assert.equal(read(output).report.value,17)
  const args={...original,newProjectName:'归档验证',newRecordName:'光变曲线筛选'}
  const saved=await call('marketSaveResultToRecord',args)
  const {projectId:project_id,id:record_id}=saved.savedRecord
  const repeat=await call('marketSaveResultToRecord',args)
  assert.equal(repeat.savedRecord.id,record_id)
  const {resources}=await call('researchResources',{project_id})
  const result=resources.find(x=>x.kind==='result'&&x.source.agentReceipt===m.marketResult.receipt)
  assert.equal(result.source.messageId,m.id)
  assert.equal(result.source.chatId,id)
  console.log('PASS 17 observations retained, repeated save resolves to the same record')
  return {project_id,record_id,resourceId:result.id,original,output}
 })
 await run(async call=>{
  const {project_id,record_id,resourceId,original,output}=source
  await call('researchResources',{project_id})
  const key={project_id,resourceId}
  const result=await call('researchReadResult',key)
  assert(result.sourceAvailable)
  const row=(await call('researchRecordResults',{project_id,record_id})).resources.find(x=>x.id===resourceId)
  const ref=row.source.recordRefs.find(x=>x.id===record_id)
  const version={project_id,record_id,revision:ref.revision,sha256:ref.sha256}
  const frozen=await call('researchRecordVersion',version)
  assert(frozen.sha256&&frozen.title==='光变曲线筛选')
  await assert.rejects(call('researchRecordVersion',{...version,sha256:'0'.repeat(64)}),/指纹/)
  const originalChat=await call('researchOpenRunSource',key)
  assert.equal(originalChat.session.id,original.id)
  assert.equal(originalChat.messageId,original.messageId)
  const linked=originalChat.session.messages.find(x=>x.id===original.messageId)
  assert.equal(linked.marketResult.savedRecord.id,record_id)
  assert.equal(linked.marketResult.receipt,result.analysis.workflowRun.receipt)
  const archived=await call('marketReadArchivedExport',key)
  assert.deepEqual(read(archived),read(output))
  await assert.rejects(call('marketReadArchivedExport',{...key,resourceId:randomUUID()}))
  await assert.rejects(call('marketReadArchivedExport',{...key,project_id:randomUUID()}))
  await assert.rejects(call('marketReadArchivedExport',{...key,port:'invalid'}))
  console.log('PASS restart, record revision, digest guard, exact message link, archived results and scope checks')
 })
}
main().catch(e=>{console.error(e);process.exitCode=1})
