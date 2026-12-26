'use strict'
// Offline Windows bridge acceptance, using the licensed tutorial already
// shipped with Nexo. Only the two native picker replies are supplied here.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {isolatedStudio}=require('./isolated-studio.cjs')
const root=path.resolve(__dirname,'../../resources/materials15/rietveld')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')

async function verifyRefinement(){
 const dialogs=[]
 let count=0,picks=0
 const pass=label=>console.log('PASS',++count,label)
 const {run,qa}=await isolatedStudio('refinement',async spec=>{
  const next=dialogs.shift()
  assert(next,'unexpected file picker')
  assert.deepEqual(spec.filters[0].extensions,next.type==='cif'?['cif']:['instprm','prm','inst','ins'])
  assert.equal(spec.properties.includes('multiSelections'),next.type==='cif')
  picks++
  return {canceled:!next.files,filePaths:next.files||[]}
 })
 const meta=JSON.parse(await fs.readFile(path.join(root,'pbso4.metadata.json'),'utf8'))
 const input=await fs.readFile(path.join(root,'pbso4.csv'))
 const {cif_files:[cif],instrument_file:instrument}=meta.refinement_inputs
 const structure=path.join(root,cif.path),profile=path.join(root,instrument.path)
 assert.equal(hash(input),meta.sha256)
 assert.equal(hash(await fs.readFile(structure)),cif.sha256)
 assert.equal(hash(await fs.readFile(profile)),instrument.sha256)
 pass('PbSO4 tutorial, CIF and PRM match source SHA-256')
 const raw=path.join(qa,'PbSO4.csv'),subset=path.join(qa,'NoSigma.csv'),table=path.join(qa,'Table.csv')
 const unsafe=path.join(qa,'Invalid.instprm')
 // Import the raw pattern alone so no sidecar pre-fills the metadata.
 await fs.writeFile(raw,input)
 const lines=input.toString().trim().split(/\r?\n/)
 await fs.writeFile(subset,lines.slice(0,41).map(row=>row.split(',').slice(0,2).join(',')).join('\n')+'\n')
 await fs.writeFile(path.join(qa,'source.json'),JSON.stringify({source:meta.source_data_url,license:meta.license,sha256:meta.sha256,
  'PbSO4.csv':'byte copy of pbso4.csv','NoSigma.csv':'first 40 measurements, first two columns only'}))
 await fs.writeFile(table,'batch,value\nS1,1\nS2,2\n')
 await fs.writeFile(unsafe,'CorrectionCode:disabled\n')
 let id,final
 const read=call=>call('windows.refinementContext',{id})
 const payload=x=>({id,datasetId:x.id,expectedSHA256:x.sha256,expectedMetadataSHA256:x.metadataSHA256,confirmed:true})
 const choose=(files,values)=>{
  dialogs.push({type:'cif',files})
  if(files?.length&&files.length<=4)dialogs.push({type:'inst',files:values})
 }
 const apply=(call,x)=>call('attachRefinement',payload(x))
 await run(async call=>{
  id=(await call('createSession',{})).id
  const imported=await call('importPaths',{id,paths:[raw,subset,table]})
  assert.equal(imported.imported,3,JSON.stringify(imported.errors))
  const session=await call('sessionGet',{id})
  const initial=await read(call)
  assert.deepEqual(initial.engine,{name:'GSAS-II',available:false})
  assert.equal(initial.readonly,false)
  assert.equal(initial.items.length,2)
  const source=initial.items.find(x=>x.sha256===meta.sha256)
  const other=initial.items.find(x=>x.id!==source.id)
  const ordinary=session.datasets.find(x=>x.context.kind!=='xrd')
  assert(ordinary)
  assert.equal(source.rows,6000)
  assert.equal(source.attached,false)
  assert.equal(source.sigma,true)
  assert.equal(other.sigma,false)
  assert.equal(other.rows,40)
  const preview=await call('dataPreview',{id,datasetId:source.id,offset:0})
  assert.equal(preview.kind,'xrd')
  assert.deepEqual(preview.fields,['two_theta_deg','intensity','sigma'])
  assert.equal(preview.rows,source.rows)
  pass('6000 observations, 40-point unweighted derivative, ordinary table excluded')
  const otherID=(await call('createSession',{})).id
  for(const [override,reason,label] of [
   [{confirmed:false},/请确认/,'consent required'],[{path:structure},/请从/,'renderer paths rejected'],
   [{id:otherID},/当前对话/,'foreign session refused'],[{datasetId:ordinary.id},/当前对话/,'ordinary table refused'],
   [{expectedSHA256:'0'.repeat(64)},/变化/,'stale pattern rejected']
  ]){
   await assert.rejects(call('attachRefinement',{...payload(source),...override}),reason)
   pass(label)
  }
  await call('agentPermission',{id,mode:'read_only'})
  await assert.rejects(apply(call,source),/只读/)
  assert.equal((await read(call)).readonly,true)
  await call('agentPermission',{id,mode:'workspace'})
  assert.equal(picks,0)
  pass('read-only session cannot open picker')
  choose(null)
  assert.equal((await apply(call,source)).changed,false)
  choose(Array(5).fill(structure))
  await assert.rejects(apply(call,source),/1–4/)
  assert.deepEqual(await read(call),initial)
  pass('first picker cancellation and five CIFs leave data unchanged')
  choose([structure],[profile])
  const success=await apply(call,source)
  assert.equal(success.changed,true)
  const current=success.items.find(x=>x.id===source.id)
  assert.equal(current.attached,true)
  assert.equal(current.sha256,meta.sha256)
  assert.notEqual(current.metadataSHA256,source.metadataSHA256)
  assert.deepEqual(current.structures,[{name:path.basename(structure),sha256:cif.sha256}])
  assert.deepEqual(current.instrument,{name:path.basename(profile),sha256:instrument.sha256})
  assert.deepEqual(success.items.find(x=>x.id===other.id),other)
  assert(!JSON.stringify(success).includes('path'))
  pass('CIF and instrument linked, metadata revised, source and sibling unchanged')
  const updated=await call('sessionGet',{id})
  const context=updated.datasets.find(x=>x.id===source.id).context
  assert.equal(context.refinement_inputs.ready,true)
  assert.equal(context.refinement_inputs.phase_count,1)
  assert.equal(context.sigma_available,true)
  pass('chat dataset exposes refinement and uncertainty context')
  // Exercise the actual prompt serializer without dispatching any inference.
  const {build}=require('../../app/agent/prompt-skills.cjs')
  const config=require('../../resources/config-contract.json').default
  const request=build('核对 XRD 精修资料与逐点标准差',config,{...context,
   available_datasets:updated.datasets.map(d=>({id:d.id,title:d.title,...d.context}))},[],'offline')
  const payloadText=request.messages.find(m=>m.role==='user').content
  const facts=JSON.parse(payloadText).dataset_context
  assert.deepEqual(facts.refinement_inputs,context.refinement_inputs)
  assert.equal(facts.sigma_available,true)
  assert.equal(facts.available_datasets.find(d=>d.id===other.id).sigma_available,false)
  assert(!payloadText.includes(qa)&&!payloadText.includes(root))
  pass('serialized prompt includes phase count and measured sigma flags, no local paths')
  await assert.rejects(apply(call,source),/变化/)
  pass('stale metadata rejected before dialogs')
  choose([structure],null)
  assert.equal((await apply(call,current)).changed,false)
  choose([structure],[unsafe])
  await assert.rejects(apply(call,current),/CorrectionCode/)
  assert.deepEqual((await read(call)).items,success.items)
  assert.equal(dialogs.length,0)
  assert.equal(picks,8)
  pass('instrument cancellation and forbidden code preserve previous revision')
  final=await read(call)
 })
 await run(async call=>{
  assert.deepEqual(await read(call),final)
  pass('restart retains chat inputs, hashes and unavailable engine status')
 })
 console.log('refinement acceptance PASS',count,'checks,',picks,'dialog responses, GSAS-II not run')
}
module.exports={verifyRefinement}
if(require.main===module)verifyRefinement().catch(e=>{console.error(e);process.exitCode=1})
