'use strict'
// Actual local PDF index, research comparison and Windows byte bridge. No model calls.
const {isolatedStudio}=require('./isolated-studio.cjs')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {setTimeout:delay}=require('node:timers/promises')
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const excerpt='The reference group was evaluated under the original protocol.'
function paper(){
 const pages=[
  ['Controlled comparison','Sample A','The reference group was evaluated','under the original protocol.','The capacity data are reported on page two.'],
  ['Capacity measurements','Summary of cycle tests','Sample A: retention was 92.4% after 100 cycles.','The initial capacity was measured at 25 degrees C.','Check the original protocol on page one.']
 ]
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 2 /Kids [4 0 R 6 0 R] >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
 for(const [i,rows] of pages.entries()){
  const [title,subtitle,...lines]=rows
  const stream='0.12 0.24 0.43 rg 52 700 508 3 re f\nBT /F1 11 Tf 52 734 Td (RESEARCH NOTE   /   SYNTHETIC DATA                                      0'+(i+1)+') Tj\n'+
   '0.08 0.12 0.17 rg /F1 26 Tf 0 -86 Td ('+title+') Tj\n/F1 16 Tf 0 -55 Td ('+subtitle+') Tj\n'+
   '/F1 13 Tf 0 -35 Td 21 TL\n'+lines.map(x=>'('+x+') Tj T*').join('\n')+'\nET\n'
  objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+2*i)+' 0 R >>',
    '<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream')
 }
 let pdf='%PDF-1.4\n',xref='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'
 for(const [i,s] of objects.entries()){
  xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n'
  pdf+=(i+1)+' 0 obj\n'+s+'\nendobj\n'
 }
 return Buffer.from(pdf+xref+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n','ascii')
}
async function seed(call,qa){
 const projectTitle='原页核验 · 模拟数据'
 const {id:project_id}=await call('notebookProjectCreate',{name:projectTitle})
 const {project:{id:projectId}}=await call('literatureProjectCreate',{name:'本机文献'})
 const file=path.join(qa,'Comparison.pdf'),bytes=paper()
 await fs.writeFile(file,bytes,{flag:'wx'})
 const {jobId}=await call('literatureImport',{projectId,paths:[file]})
 const deadline=Date.now()+90000
 let job
 do{
  await delay(200)
  job=await call('literatureJob',{jobId})
  assert(Date.now()<deadline,'Local indexing timeout')
 }while(['running','queued','cancelling'].includes(job.status))
 assert.equal(job.status,'completed',job.items?.[0]?.error)
 const doc=(await call('literatureDocuments',{projectId,limit:10,offset:0})).items[0]
 const v=await call('literatureSource',{projectId,documentId:doc.id,page:1})
 assert.equal(v.document.sha256,sha(bytes))
 const scope={projectId,documentId:doc.id,indexRevision:v.indexRevision,page:1,sha256:sha(bytes)}
 const values={sample:'Sample A',retention:'92.4',temperature:'25',targetCycle:'100'}
 const data=await call('researchComparisonSave',{project_id,expected_revision:0,source:{kind:'literature',...scope,excerpt},values,
   page_overrides:{retention:2,temperature:2,targetCycle:2},confirmed:false})
 const comparison={project_id,id:data.rows[0].id,expected_revision:data.revision}
 return {args:{projectId:project_id,projectTitle},comparison,scope,values}
}
async function main(){
 const {run,qa}=await isolatedStudio('source')
 const {scope,comparison:c,values}=await run(call=>seed(call,qa))
 console.log('PASS two-page local PDF import, normalized multiline quote and page overrides')
 const pinned={...scope,comparison:c,includeArchived:true}
 const second={...pinned,page:2,comparison:{...c,field:'retention'}}
 async function bytes(call,params){
  const {transfer,length,sha256}=await call('windows.pdfOpen',params)
  try{
   const result=await call('windows.pdfChunk',{transfer,offset:0})
   const data=Buffer.from(result.base64,'base64')
   assert.equal(data.length,length)
   assert.equal(sha(data),sha256)
   assert.deepEqual(data,paper())
  }finally{await call('windows.pdfClose',{transfer})}
  await assert.rejects(call('windows.pdfChunk',{transfer,offset:0}))
 }
 await run(async call=>{
  const original=await call('researchComparisonEvidence',c)
  const other=await call('researchComparisonEvidence',second.comparison)
  assert.equal(original.page,1);assert.equal(original.excerpt,excerpt)
  assert.equal(other.page,2);assert.equal(other.excerpt,'')
  assert(!('path' in original||'path' in other))
  const text=await call('literatureSource',{...scope,page:2,expectedSha256:scope.sha256})
  assert(text.pageText.includes('92.4%')&&!('path' in text))
  await bytes(call,pinned);await bytes(call,second)
  console.log('PASS restart, field-specific PDF pages, original bytes, no leaked path and closed transfers')
  for(const override of [{page:0},{page:3},{path:'other.pdf'},{file:'x'},{indexRevision:'stale'},{sha256:'0'.repeat(64)},
   {projectId:c.project_id},{documentId:c.id},{includeArchived:true}]){
   await assert.rejects(call('windows.pdfOpen',{...scope,...override}))
  }
  console.log('PASS invalid page, file, hash, revision, collection, document and unscoped archive requests denied')
  for(const patch of [{page:1},{comparison:{...c,field:'missing'}},{comparison:{...c,id:scope.documentId}},
   {comparison:{...c,project_id:scope.projectId}},{comparison:{...c,expected_revision:0}},{indexRevision:'stale'},{sha256:'0'.repeat(64)}]){
   await assert.rejects(call('windows.pdfOpen',{...second,...patch}))
  }
  console.log('PASS mismatched evidence pins, project, observation and field denied')
  await call('literatureProjectArchive',{projectId:scope.projectId,archived:true,confirmed:true})
  await assert.rejects(call('windows.pdfOpen',scope))
  await bytes(call,second)
  console.log('PASS archived originals reopen through saved evidence only')
  const data=await call('researchComparisonSave',{...c,values,page_overrides:{retention:1}})
  await assert.rejects(call('researchComparisonEvidence',second.comparison))
  await assert.rejects(call('windows.pdfOpen',second))
  const fresh={...c,expected_revision:data.revision,field:'retention'}
  const latest=await call('researchComparisonEvidence',fresh)
  assert.equal(latest.page,1)
  await bytes(call,{...pinned,comparison:fresh})
  console.log('PASS concurrent edit invalidates prior observation and PDF request')
  await call('researchComparisonRemove',{...fresh,confirmed:true})
  await assert.rejects(call('researchComparisonEvidence',{...fresh,expected_revision:data.revision+1}))
  await assert.rejects(call('windows.pdfOpen',{...pinned,comparison:{...fresh,expected_revision:data.revision+1}}))
  console.log('PASS removed observation no longer grants archived access')
 })
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1})
module.exports={seed}
