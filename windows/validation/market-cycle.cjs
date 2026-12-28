'use strict'
// Run from a packaged desktop or a development checkout with its offline runtime.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const {isolatedStudio} = require('./isolated-studio.cjs')

async function imageCycle(call,qa) {
  const file = path.join(qa,'sample.png')
  await fs.copyFile(path.join(__dirname,'ocr-sample.png'),file)
  const base64 = await fs.readFile(file,'base64')
  const {draft:{id,revision,workflow}} = await call('marketAddComponent',{component:'plot'})
  const image = {type:'file',extensions:['png']}
  workflow.title = workflow.description = '本地图片回读'
  workflow.inputs.values = workflow.nodes[0].inputs.values = image
  workflow.nodes[0].outputs.chart = workflow.outputs.chart.schema = image
  workflow.nodes[0].python.source = 'def run(inputs):\n    return {"chart": inputs["values"]}'
  workflow.examples = [{id:'sample',inputs:{values:{name:'series.png',base64}},checks:[{port:'chart',path:['name'],equals:'series.png'}]}]
  const saved = await call('marketSaveDraft',{id,revision,workflow})
  const report=await call('marketTestDraft',{id})
  assert.equal(report.successRate,1,report.cases[0]?.error||'Saved image example failed validation')
  const {installedAgent:{ref}} = await call('marketPublishDraft',{id,revision:saved.revision,agentCategory:'本地验证'})
  const session = await call('marketStart',{ref})
  const run = async options => {
    const output = await call('marketRun',{id:session.id,...options})
    assert(output.messages.at(-1).marketResult,output.messages.at(-1).text)
    const visual = await call('marketVisual',{ref})
    assert.equal(visual.imagePort,'chart')
    assert(visual.image === base64,'Unexpected preview image')
    return visual.example
  }
  assert.equal(await run({exampleId:session.marketAgent.exampleId}),true)
  assert.equal(await run({files:{values:file}}),false)
  console.log('PASS example and file previews use the last actual run')
  return ref
}

async function main() {
  const {run,qa} = await isolatedStudio('market')
  const {ref,created,imageRef} = await run(async call => {
    const pathToBundle = path.join(__dirname,'../../resources/agent-catalog/region-measurement.nexoagent')
    const file = path.join(qa,'local.nexoagent')
    await fs.copyFile(pathToBundle,file)
    const {item} = await call('marketInspectFile',{path:file})
    assert.equal(item.matchesBundledAgent,true)
    assert.equal(item.example.kind,'region')
    assert(item.diagram.nodes.length)
    const instruction = item.title
    await assert.rejects(call('marketDiscover',{instruction}))
    await assert.rejects(call('marketDiscover',{instruction,localOnly:false}),/确认/)
    await assert.rejects(call('marketDiscover',{instruction,localOnly:false,confirmed:true,expectedModel:'qa'}),/本地/)
    const result = await call('marketDiscover',{instruction,localOnly:true})
    assert.equal(result.mode,'local')
    assert(result.matches.some(m=>m.item.ref.digest===item.ref.digest))
    console.log('PASS local matching, explicit mode, consent and offline guard')
    await assert.rejects(call('marketVisual',{ref:item.ref}))
    await assert.rejects(call('windows.importAgent',{path:file,ref:item.ref}),/确认/)
    await assert.rejects(call('marketInspectFile',{path:path.join(__dirname,'ocr-sample.png')}))
    const bundle = JSON.parse(await fs.readFile(file,'utf8'))
    bundle.agent.id = 'qa/reviewed'
    bundle.agent.title = '本地测量 QA'
    await fs.writeFile(file,JSON.stringify(bundle))
    await assert.rejects(call('windows.importAgent',{path:file,ref:item.ref,confirmed:true}),/更改/)
    const reviewed = (await call('marketInspectFile',{path:file})).item
    assert.equal(reviewed.matchesBundledAgent,false)
    assert.equal((await call('marketWorkflows')).items.length,0)
    const {ref} = reviewed
    await call('windows.importAgent',{path:file,ref,confirmed:true})
    console.log('PASS inspect without installing, reject stale digest, install reviewed bundle')
    const wf = (await call('marketWorkflows')).items.find(w=>w.digest===reviewed.workflow.digest)
    assert(wf)
    const agent = {...bundle.agent,id:'qa/converted',workflow:{id:wf.id,version:wf.version,digest:wf.digest}}
    await assert.rejects(call('marketCreate',{agent}),/确认/)
    await assert.rejects(call('marketCreate',{agent:{...agent,workflow:{...agent.workflow,digest:'0'.repeat(64)}},confirmed:true}))
    const {ref:created} = await call('marketCreate',{agent,confirmed:true})
    const session = await call('marketStart',{ref:created})
    const output = await call('marketRun',{id:session.id,exampleId:session.marketAgent.exampleId})
    const last = output.messages.at(-1)
    assert.equal(last.marketResult?.preview?.areas?.rows?.[0]?.area_um2,item.example.regions[0].area,JSON.stringify(last).slice(0,1800))
    assert(!(await call('marketVisual',{ref:created})).image)
    console.log('PASS exact workflow conversion, region example and non-image result')
    return {ref,created,imageRef:await imageCycle(call,qa)}
  })
  await run(async call=>{
    const {items} = await call('marketList')
    for (const expected of [ref,created,imageRef]) assert(items.some(i=>i.installed&&i.ref.digest===expected.digest))
    assert((await call('marketVisual',{ref:imageRef})).image)
    console.log('PASS restart restores installed agents and last preview')
  })
}
main().catch(error=>{ console.error(error); process.exitCode=1 })
