'use strict'
// Called from the isolated library cycle. Both the paper and translations are
// synthetic. Save dialog responses stay entirely within the temporary profile.
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const {createHash,randomUUID}=require('node:crypto')
const fs=require('node:fs/promises')
const path=require('node:path')
const {dispatch}=require('../protocol.cjs')

async function verifyEdition(qa){
 const source=path.join(qa,'edition-source.pdf'),destination=path.join(qa,'导出 中文版.pdf')
 const python=(code,...files)=>execFileSync(process.env.VOLTF_PYTHON,
  ['-I','-X','utf8','-B','-c',code,...files],{encoding:'utf8',windowsHide:true})
 python(String.raw`
from pypdf import PdfReader, PdfWriter
import sys
writer = PdfWriter()
writer.add_page(PdfReader(sys.argv[1]).pages[0])
writer.add_blank_page(320, 200)
writer.write(sys.argv[2])
`,path.join(qa,'outside.pdf'),source)
 const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex')
 const sha256=await hash(source)
 const scope={projectId:'isolated',documentId:'synthetic',indexRevision:'qa',sha256,percent:100,confirmed:true}
 const rows=[{id:'title',role:'title',original:'Outside Folder',translation:'材料 H₂O'}]
 let revision='qa',chosen=destination
 const handlers={
  async literatureSource(p){
   assert.equal(p.expectedSha256,sha256)
   return {document:{id:scope.documentId,projectId:scope.projectId,title:'Paper',pageCount:2,sha256},
    indexRevision:revision,path:source,page:1}
  },
  async literatureReadingPage(p){
   assert.equal(p.translate,false)
   return {page:p.page,indexRevision:revision,rows:p.page===1?rows:[]}
  }
 }
 const call=(name,params)=>dispatch(handlers,{id:randomUUID(),method:'windows.pdfEdition'+name,params},async(method,spec)=>{
  assert.equal(method,'translatedPDFDestination')
  assert.deepEqual(spec,{name:'Paper 中文版.pdf'})
  return chosen?{destination:chosen}:{canceled:true}
 })
 const geometry={width:612,height:792,rotation:0,items:[{x:48,y:22,w:82,h:12,text:'Outside Folder'}]}
 await assert.rejects(call('Start',{...scope,destination}),/系统保存/)
 chosen=null
 assert.equal((await call('Start',scope)).canceled,true)
 chosen=source
 await assert.rejects(call('Start',scope),/不会被覆盖/)
 chosen=destination
 const start=async()=>{
  const job=await call('Start',scope)
  assert.equal(job.count,2)
  assert.deepEqual(Object.keys(job).sort(),['count','exportId'])
  return {exportId:job.exportId}
 }
 const first=await start()
 await assert.rejects(call('Page',{...first,page:1,geometry,rows}),/系统保存/)
 assert.equal((await call('Page',{...first,page:1,geometry})).changed,1)
 await assert.rejects(call('Page',{...first,page:1,geometry}),/页码/)
 assert.equal((await call('Cancel',first)).canceled,true)
 await assert.rejects(call('Finish',first),/过期/)
 const stale=await start()
 await call('Page',{...stale,page:1,geometry})
 revision='changed'
 await assert.rejects(call('Finish',stale),/版本/)
 revision='qa'
 await assert.rejects(fs.stat(destination),{code:'ENOENT'})
 const job=await start()
 await call('Page',{...job,page:1,geometry})
 await call('Page',{...job,page:2,geometry:{width:320,height:200,rotation:0,items:[]}})
 assert.deepEqual(await call('Finish',job),{changed:1,count:2})
 assert.equal(await hash(source),sha256)
 const summary=JSON.parse(python(String.raw`
import json,sys
from pypdf import PdfReader
pages=PdfReader(sys.argv[1]).pages
print(json.dumps([len(pages),pages[0].extract_text(),pages[1].extract_text(),float(pages[1].mediabox.width)]))
`,destination))
 assert.equal(summary[0],2)
 assert.match(summary[1],/Outside Folder/)
 assert.match(summary[1].replace(/\s/g,''),/材料H₂O/)
 assert.deepEqual(summary.slice(2),['',320])
 await assert.rejects(start(),/不会被覆盖/)
}
module.exports={verifyEdition}
