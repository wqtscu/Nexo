'use strict'
// Compare a user-chosen cell with an independent filter over the original table.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {isolatedStudio}=require('./isolated-studio.cjs')
const digest=b=>createHash('sha256').update(b).digest('hex')

async function verifySelection(){
 const {run,qa}=await isolatedStudio('battery')
 const samples=path.resolve(__dirname,'../../resources/samples')
 const table=path.join(samples,'keysight_eis.csv')
 const bytes=await fs.readFile(table)
 const {project_id,record_id,id}=await run(async call=>{
  const {id:project_id}=await call('notebookProjectCreate',{name:'公开样品 · 单电芯选择'})
  const get=(file,tool)=>call('notebookBatteryPreview',{path:path.join(samples,file+'.csv'),tool})
  for(const [file,tool,groups] of [['binder_cv','cv',[8005,8007,8006]],['binder_gcd','gcd',[5161,4531]]]){
   const preview=await get(file,tool)
   assert.equal(preview.cellColumn,'cell_id')
   assert.deepEqual(preview.cells.map(c=>c.rows),groups)
   await assert.rejects(call('notebookBatteryRun',{project_id,tool,path:path.join(samples,file+'.csv'),confirmed:true}),/多个样品/)
  }
  const preview=await get('keysight_eis','eis')
  assert.equal(preview.inputSHA256,digest(bytes))
  assert.equal(preview.rows,132)
  assert.deepEqual(preview.cells,['ID01','ID02','ID03'].map(id=>({id,rows:44})))
  const chosen={project_id,tool:'eis',path:table,cellId:'ID01',confirmed:true,expectedSHA256:preview.inputSHA256,
    options:{x:'frequency_Hz',y:'z_real_Ohm',z:'z_imag_Ohm',imaginary:'Z″',circuit:'仅绘图'}}
  await assert.rejects(call('notebookBatteryRun',{...chosen,cellId:'ID99'}),/编号|样品/)
  await assert.rejects(call('notebookBatteryRun',{...chosen,expectedSHA256:'0'.repeat(64)}),/变化/)
  const bad=path.join(qa,'nested.csv')
  await fs.writeFile(bad,'cell_id,sample_id,x,y\nA,1,1,3\nA,2,1,2\nB,3,1,2\n')
  await assert.rejects(call('notebookBatteryRun',{...chosen,path:bad,cellId:'A',expectedSHA256:undefined}),/电芯/)
  assert(!(await call('notebookState',{project_id})).records.some(r=>r.payload.batteryAnalysis))
  console.log('PASS selection: three real tables, missing, ambiguous and stale sample requests refused before storage')
  const {record,report,assets,subset}=await call('notebookBatteryRun',chosen)
  assert.deepEqual(subset,{source:'keysight_eis.csv',column:'cell_id',sha256:digest(bytes),id:'ID01',selectedRows:44,sourceRows:132})
  assert.equal(report.networkUsed,false)
  assert(!report.summary.join('').includes('RMSE'))
  const original=assets.find(a=>a.sha256===report.input.sha256)
  assert(original)
  assert(!(await fs.readdir(process.env.VOLTF_NATIVE_DATA)).some(n=>n.startsWith('battery-scope-')))
  return {project_id,record_id:record.id,id:original.id}
 })
 await run(async call=>{
  const source=await call('labOpenRecordAsset',{project_id,record_id,id})
  const lines=Buffer.from(source.base64,'base64').toString('utf8').trim().split(/\r?\n/)
  const note=JSON.parse(lines.shift().replace(/^# Nexo /,''))
  assert.equal(note.sha256,digest(bytes));assert.equal(note.id,'ID01')
  const rows=bytes.toString('utf8').trim().split(/\r?\n/)
  assert.deepEqual(lines,[rows[0],...rows.filter(row=>row.startsWith('ID01,'))])
  assert.equal((await fs.readFile(table)).compare(bytes),0)
  console.log('PASS selection: 44 of 132 rows, exact ID01 source values, original SHA-256 and subset evidence after restart')
 })
}
module.exports={verifySelection}
if(require.main===module)verifySelection().catch(e=>{console.error(e.stack||e.message);process.exitCode=1})
