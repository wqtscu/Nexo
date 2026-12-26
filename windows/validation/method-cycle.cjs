'use strict'
// Offline, isolated run → reusable method → fresh input; no accounts or model calls.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID,createHash}=require('node:crypto')
const root=path.resolve(__dirname,'../..')
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')

async function main(){
 const {run,qa}=await require('./isolated-studio.cjs').isolatedStudio('method')
 const {ref,sampleId,metric,origin}=await run(async call=>{
  const study=(await call('windows.studies')).items.find(s=>s.key==='astronomy')
  const metric=study.cases[0].metric
  const original=(await call('marketList')).items.find(s=>s.official&&s.id===study.id)
  if(!original.installed)await call('marketInstall',{ref:original.ref})
  const session=await call('marketStart',{ref:original.ref})
  const s=await call('windows.runStudy',{id:session.id,studyKey:study.key,analysis:metric})
  const last=s.messages.at(-1)
  assert.equal(last.marketResult.preview.report.value,17)
  const origin={id:s.id,messageId:last.id}
  const info=await call('marketMethodPreview',origin)
  assert.equal(info.inputs.find(s=>s.key==='analysis').value,metric)
  assert.ok(!Object.hasOwn(info.inputs.find(s=>s.key==='file'),'value'))
  assert.equal(info.steps[0].ref.digest,last.marketResult.workflow.digest)
  const request={...origin,requestId:randomUUID(),identifier:'qa/astronomy-count',title:'高红移光变曲线复核',fixedInputs:['analysis']}
  await assert.rejects(call('marketCreateMethod',{...request,fixedInputs:['file']}),/标量/)
  await assert.rejects(call('marketMethodPreview',{...origin,messageId:randomUUID()}))
  const draft=await call('marketCreateMethod',request)
  assert.equal((await call('marketCreateMethod',request)).id,draft.id)
  const wf=draft.workflow
  assert.deepEqual(Object.keys(wf.inputs),['file'])
  assert.equal(wf.nodes[0].bind.analysis.value,metric)
  assert.equal(wf.nodes[0].use.digest,last.marketResult.workflow.digest)
  assert.ok(wf.examples.length)
  assert.ok(!JSON.stringify(wf).includes(qa))
  console.log('PASS verified run, immutable reference, file pin rejection, idempotent draft')
  const updated={...wf,resultCard:{fields:[{port:'report',path:['value'],label:'入选条数'}],note:'仅统计通过筛选的观测。',sources:[{input:'file',label:'配套观测表'}]}}
  const saved=await call('marketSaveDraft',{id:draft.id,revision:draft.revision,workflow:updated})
  await assert.rejects(call('marketSaveDraft',{id:draft.id,revision:draft.revision,workflow:updated}))
  const test=await call('marketTestDraft',{id:draft.id})
  assert.equal(test.successRate,1,JSON.stringify(test.cases))
  assert.equal(test.revision,saved.revision)
  const published=await call('marketPublishDraft',{id:draft.id,revision:saved.revision,agentCategory:'研究方法'})
  const ref=published.installedAgent.ref
  const exported=JSON.parse(Buffer.from((await call('windows.exportAgent',{ref})).base64,'base64'))
  assert.equal(exported.workflow.entry.digest,published.ref.digest)
  assert.ok(exported.workflow.workflows.some(w=>w.id===last.marketResult.workflow.id))
  console.log('PASS result fields, revision check, examples, publish, referenced workflows in export')
  return {ref,sampleId:wf.examples[0].id,metric,origin}
 })
 await run(async call=>{
  const info=await call('marketMethodPreview',origin)
  assert.equal(info.inputs.find(x=>x.key==='analysis').value,metric)
  const session=await call('marketStart',{ref})
  const sample=await call('marketRun',{id:session.id,exampleId:sampleId})
  assert.equal(sample.messages.at(-1).marketResult.preview.report.value,17)
  const csv=await fs.readFile(path.join(root,'resources','studies','astronomy','data.csv'),'utf8')
  const [header,...rows]=csv.trim().split(/\r?\n/)
  const selected=rows.filter(line=>{const cells=line.split(',');return Number(cells[2])>=1&&Number(cells[9])>=.05})
  assert.equal(selected.length,17)
  const bytes=Buffer.from([header,...selected.slice(0,3)].join('\n')+'\n')
  const file=path.join(qa,'three-observations.csv')
  await fs.writeFile(file,bytes)
  const rerun=await call('marketRun',{id:session.id,files:{file}})
  const message=rerun.messages.at(-1),key={id:session.id,messageId:message.id}
  assert.equal(message.marketResult.preview.report.value,3)
  assert.equal(message.marketResult.preview.report.sha256,digest(bytes))
  const card=(await call('marketResultPreview',key)).resultCard
  assert.equal(card.fields[0].label,'入选条数');assert.equal(card.fields[0].value,3)
  assert.equal(card.sources[0].label,'配套观测表')
  const copied=await call('marketCreateMethod',{...key,identifier:'qa/fresh-observations',requestId:randomUUID(),title:'复核来源'})
  assert.ok(!JSON.stringify(copied.workflow).includes(bytes.toString('base64')))
  assert.ok(!JSON.stringify(copied.workflow).includes('three-observations.csv'))
  console.log('PASS restart, original 17, replacement 3, hash, evidence and exclusion of new input from shared examples')
 })
}
main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1})

