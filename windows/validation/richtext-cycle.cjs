'use strict'
const assert=require('node:assert/strict')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')
const {isolatedStudio}=require('./isolated-studio.cjs')
async function main(){
 const {run}=await isolatedStudio('richtext')
 const {richMap,fromPlain,editRich,formatRange}=await import(pathToFileURL(path.resolve(__dirname,'../ui/note-format.js')))
 const text='A01 · 合成验证\n浓度 2 mg L-1，H2O 25 °C\n🧪 符号 {a}\t\\super 与 β'
 const encoded=s=>Buffer.from(s,'ascii').toString('base64')
 const start=fromPlain(text)
 assert(start)
 let rich=start
 const apply=(fragment,key,mask)=>{
  const i=text.indexOf(fragment)
  assert(i>=0)
  rich=formatRange(rich.map,text,i,i+fragment.length,key)
  const map=richMap(rich.encoded,text)
  for(const r of map.runs.slice(i,i+fragment.length))assert.equal(r.mask,mask)
 }
 apply('合成验证','bold',1)
 apply('验证','italic',3)
 apply('验证','strike',11)
 rich=formatRange(rich.map,text,text.indexOf('合成验证'),text.indexOf('合成验证')+4,'underline')
 const num=text.indexOf('H2O')+1
 rich=formatRange(rich.map,text,num,num+1,'sub')
 assert.equal(rich.map.runs[num].mask,32)
 apply('-1','super',16)
 apply('-1','sub',32)
 apply('-1','super',16)
 assert.equal(rich.map.runs[text.indexOf('验证')].mask,15)
 const cleared=formatRange(rich.map,text,0,text.length,'clear')
 assert(cleared.map.runs.every(r=>!r.mask))
 assert.equal(fromPlain('温'.repeat(90000)),null)
 assert.equal(richMap(rich.encoded,'wrong'),null)
 console.log('PASS RTF styles, mixed overlapping selections, sub/superscript exclusion and output limits')
 const revised=text.replace('浓度','复测浓度')
 const next=editRich(rich.map,text,revised,{start:text.indexOf('浓度')})
 assert.equal(next.map.runs[revised.indexOf('H2O')+1].mask,32)
 assert.equal(next.map.runs[revised.indexOf('验证')].mask,15)
 const repeated=richMap(encoded('{\\rtf1\\ansi {\\b A}AA}'),'AAA')
 const remaining=editRich(repeated,'AAA','AA',{start:1})
 assert.equal(remaining.map.runs[0].mask,1)
 assert.equal(remaining.map.runs[1].mask,0)
 const removed=editRich(next.map,revised,'',{start:0})
 assert(editRich(removed.map,'','再次录入',{start:0}))
 console.log('PASS inserted text, escaped controls, repeated styled characters, empty body and new input')
 if(process.platform==='darwin'){
  const cocoa=(input,from,to)=>execFileSync('/usr/bin/textutil',['-convert',to,'-format',from,'-stdin','-stdout'],{input})
  const file=cocoa(Buffer.from(text),'txt','rtf')
  const map=richMap(file.toString('base64'),text)
  assert(map)
  const edited=editRich(map,text,revised,{start:text.indexOf('浓度')})
  for(const item of [next,edited])assert.equal(cocoa(Buffer.from(item.encoded,'base64'),'rtf','txt').toString('utf8'),revised)
  const canonical=cocoa(Buffer.from(next.encoded,'base64'),'rtf','rtf')
  const roundtrip=richMap(canonical.toString('base64'),revised)
  assert(roundtrip)
  assert.equal(roundtrip.runs[revised.indexOf('验证')].mask,15)
  assert.equal(roundtrip.runs[revised.indexOf('H2O')+1].mask,32)
  assert.equal(roundtrip.runs[revised.indexOf('-1')].mask,16)
  console.log('PASS Cocoa textutil interoperability for generated and imported Chinese RTF, emoji, tab and line breaks')
 }
 const plain='original'
 const unsupported=['{\\pict 0011}','{\\object 0011}','{\\field \\fldinst test}','{\\*\\unknown unsafe}','\\trowd ','\\v ']
 for(const x of unsupported)assert.equal(richMap(encoded('{\\rtf1\\ansi '+x+plain+'}'),plain),null)
 const complex=encoded('{\\rtf1\\ansi {\\pict 0011}'+plain+'}')
 console.log('PASS complex tables, hidden text, fields and embedded objects are not editable')
 const info=await run(async call=>{
  const project_id=(await call('notebookProjectCreate',{name:'格式回归 · 合成验证'})).id
  const payload={name:'实验条件',entryType:'entry',status:'complete',notes:text,notesRTF:rich.encoded,researchLinks:[],
   structuredExperiment:{schemaVersion:1,domain:'battery',role:'researcher',sampleId:'SIM-01',experimentalUnitId:'',replicateKind:'unknown',fields:{activeMass:3},steps:[]}}
  const first=await call('notebookSave',{project_id,payload})
  const id=first.id
  const changed=await call('notebookSave',{project_id,id,expected_revision:first.revision,payload:{notes:revised,notesRTF:next.encoded}})
  assert.deepEqual(changed.payload.structuredExperiment,first.payload.structuredExperiment)
  await assert.rejects(call('notebookSave',{project_id,id,expected_revision:first.revision,payload:{notes:'stale'}}))
  await assert.rejects(call('notebookSave',{project_id,id,expected_revision:changed.revision,payload:{notesRTF:'A'.repeat(350001)}}))
  const copy=await call('notebookDuplicate',{project_id,id,revision:first.revision})
  assert.equal(copy.payload.notesRTF,rich.encoded)
  const restored=await call('notebookRestore',{project_id,id,expected_revision:changed.revision,revision:first.revision})
  assert.equal(restored.payload.notesRTF,rich.encoded)
  assert.deepEqual(restored.payload.structuredExperiment,first.payload.structuredExperiment)
  const history=await call('notebookHistory',{project_id,id})
  assert.equal(history.revisions.find(r=>r.revision===changed.revision).payload.notesRTF,next.encoded)
  console.log('PASS scoped save, structured experiment, stale revision and length rejection, duplicate, restore and exact history bytes')
  const opaque=await call('notebookSave',{project_id,payload:{...payload,notes:plain,notesRTF:complex}})
  const title=await call('notebookSave',{project_id,id:opaque.id,expected_revision:opaque.revision,payload:{name:'仅修改标题'}})
  assert.equal(title.payload.notesRTF,complex)
  assert.equal(title.payload.notes,plain)
  return {project_id,id,opaque:opaque.id}
 })
 await run(async call=>{
  const state=await call('notebookState',{project_id:info.project_id})
  const find=id=>state.records.find(r=>r.id===id).payload
  assert.equal(find(info.id).notesRTF,rich.encoded)
  assert.equal(find(info.id).notes,text)
  assert.equal(find(info.opaque).notesRTF,complex)
  assert.equal(find(info.opaque).notes,plain)
  console.log('PASS restart retained restored body, archival fields and opaque RTF bytes')
 })
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1})
