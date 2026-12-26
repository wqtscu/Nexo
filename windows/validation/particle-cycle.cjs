'use strict'
// A local extension runs on a two-disk calibration phantom. The chat command,
// Python segmentation, persisted results and evidence validation are real.
const assert=require('node:assert/strict')
const path=require('node:path')
const fs=require('node:fs/promises')
const {setTimeout:wait}=require('node:timers/promises')
const {isolatedStudio}=require('./isolated-studio.cjs')

async function workflow(){
 const component=await fs.readFile(path.join(__dirname,'../../app/workflows/instance-labels.py'),'utf8')
 const {runtimePackages}=require('../../app/workflows/library.cjs')
 const requires=['numpy','scipy','pillow','scikit-image'].map(p=>runtimePackages.find(v=>v.startsWith(p+'==')))
 const inputs={file:{type:'file',extensions:['png']},nm_per_px:{type:'number',unit:'nm/px'}}
 const schema={type:'object'}
 const source=`import base64, io, statistics
import numpy as np
from PIL import Image
from skimage.measure import regionprops

def run(inputs):
    scale=inputs["nm_per_px"]
    image=np.asarray(Image.open(io.BytesIO(base64.b64decode(inputs["file"]["base64"]))).convert("L"))
    labels=nexo_round_labels(image)
    points=[dict(x_px=float(r.centroid[1]),y_px=float(r.centroid[0]),
                 diameter_nm=float(r.equivalent_diameter_area)*scale) for r in regionprops(labels)]
    return {"report":{"count":len(points),"nm_per_px":scale,
                      "d50_nm":statistics.median(p["diameter_nm"] for p in points),"particles":points}}

`+component
 const draft={format:'nexo.workflow/1',id:'qa/round-disks',version:'1.0.0',task:'qa/disk-measurements',
  title:'颗粒测量 · 离线验收',description:'合成圆盘分割、等效圆直径和颗数中位径。',inputs,
  nodes:[{id:'measure',title:'测量',inputs,outputs:{report:schema},
   bind:{file:{from:'inputs.file'},nm_per_px:{from:'inputs.nm_per_px'}},python:{source,requires}}],
  outputs:{report:{schema,bind:{from:'measure.report'}}},
  examples:[{id:'example',inputs:{file:{exampleFile:'disks_png'},nm_per_px:1},
   checks:[{port:'report',path:['count'],equals:2},{port:'report',path:['nm_per_px'],equals:1}]}]}
 const fixture=require('../../app/workflows/chat-fixtures.cjs').fixtures([{extension:'png'}])
 fixture.materializeExampleFiles(draft)
 return {draft,phantom:fixture.exampleFiles[0]}
}

async function chat(call,id,text,references=[]){
 let done=false
 const completion=call('chat',{id,text,references}).finally(()=>{done=true})
 // Only the isolated test profile may approve its own offline fixture.
 async function approve(){
  while(!done){
   await wait(125)
   if(done)break
   const a=(await call('sessionGet',{id})).pendingApproval
   if(a)await call('agentApproval',{id,requestId:a.id,runId:a.runId,decision:'allow_once'})
  }
 }
 await Promise.all([completion,approve()])
 return call('sessionGet',{id})
}
async function prepare(call,qa){
 const {draft,phantom}=await workflow()
 const saved=await call('marketSaveDraft',{workflow:draft})
 const result=await call('marketPublishDraft',{id:saved.id,revision:saved.revision,agentCategory:'离线验收'})
 const {id}=await call('marketStart',{ref:result.installedAgent.ref})
 const file=path.join(qa,'圆盘.png')
 const raw=draft.examples[0].inputs.file.base64
 await fs.writeFile(file,Buffer.from(raw,'base64'),{flag:'wx'})
 const {references}=await call('attachWorkflowChatFiles',{id,paths:[file]})
 const question=await chat(call,id,'运行',[references[0].id])
 assert.equal(question.messages.at(-1)?.extensionQuestion?.port,'nm_per_px',question.messages.at(-1)?.text)
 const questionId=question.messages.at(-1).id
 const response=await chat(call,id,'0.5')
 const message=response.messages.find(m=>m.marketResult?.particlePreview)
 assert(message,response.messages.at(-1)?.text)
 const params={id,messageId:message.id}
 const data=await call('marketParticlePreview',params)
 assert.equal(data.count,phantom.disks.length)
 assert.equal(data.nm_per_px,.5)
 assert.equal(data.width,phantom.width)
 assert.equal(data.height,phantom.height)
 assert.equal(data.image,raw)
 const ordered=data.particles.slice().sort((a,b)=>a.x_px-b.x_px)
 for(const [i,disk] of phantom.disks.entries()){
  const point=ordered[i]
  assert(Math.hypot(point.x_px-disk.x,point.y_px-disk.y)<1)
  assert(Math.abs(point.diameter_nm-2*Math.sqrt(disk.area_px/Math.PI)*.5)<1.8)
 }
 assert(Math.abs(data.d50_nm-(ordered[0].diameter_nm+ordered[1].diameter_nm)/2)<1e-8)
 console.log('PASS PNG, calibrated chat run, centers, count, area-equivalent diameter and D50',data.d50_nm)
 await assert.rejects(call('marketParticlePreview',{id,messageId:questionId}))
 console.log('PASS unrelated message cannot retrieve the image')
 return {params,data}
}

async function main(){
 const {qa,run}=await isolatedStudio('particle')
 const {params,data}=await run(call=>prepare(call,qa))
 await run(async call=>{
  assert.deepEqual(await call('marketParticlePreview',params),data)
  console.log('PASS restart and archived PNG with original measurements')
 })
}
module.exports={prepare}
if(require.main===module)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1})
