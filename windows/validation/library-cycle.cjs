'use strict'
// Entirely synthetic. Never locate or open an existing Zotero installation.
const {isolatedStudio}=require('./isolated-studio.cjs')
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {setTimeout:delay}=require('node:timers/promises')
const {workerArguments}=require('../../app/runtime/worker-client.cjs')
const plan={command:'C:\\工具\\Python.exe',args:['-B','文献.py']}
assert.deepEqual(workerArguments(plan,true),['-X','utf8',...plan.args])
assert.equal(workerArguments(plan,false),plan.args)
assert.equal(workerArguments({...plan,command:'Nexo.Isolate.exe'},true),plan.args)
const isolated=['-I','-X','utf8','-B','sources.py']
assert.equal(workerArguments({...plan,args:isolated},true),isolated)
function fixtures(directory){
 execFileSync(process.env.VOLTF_PYTHON,['-I','-X','utf8','-B','-c',String.raw`
from pathlib import Path
import sqlite3, sys
from pypdf import PdfWriter
from pypdf.generic import NameObject,DictionaryObject,DecodedStreamObject
root=Path(sys.argv[1])
z=root/'Zotero';z.mkdir()
def pdf(path,title):
    path.parent.mkdir(parents=True,exist_ok=True)
    writer=PdfWriter()
    page=writer.add_blank_page(612,792)
    font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
    page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
    body=DecodedStreamObject()
    lines=[title,'Alex Fixture','Introduction','Synthetic Nexo test. No real publication or experimental data.',
           'Methods','We generated synthetic measurements to verify a literature import.',
           'Results','The isolated catalog reproduced the expected test records.']
    body.set_data(('BT /F1 12 Tf 48 760 Td 20 TL '+''.join('('+line+') Tj T* ' for line in lines)+'ET').encode())
    page[NameObject('/Contents')]=writer._add_object(body)
    writer.add_metadata({'/Title':title,'/Author':'Alex Fixture'})
    with path.open('wb') as f:writer.write(f)
linked=root/'Papers'
pdf(linked/'课题 A'/'relative.pdf','Relative Link')
pdf(linked/'absolute.pdf','Absolute Link')
pdf(z/'storage'/'PDF00001'/'local.pdf','Stored Article')
pdf(root/'outside.pdf','Outside Folder')
pdf(root/'manual.pdf','Missing Article')
pdf(linked/'ris.pdf','Exported Article')
(root/'export.ris').write_text('TY  - JOUR\nTI  - Exported Article\nL1  - internal-pdf://ris.pdf\nER  - \n',encoding='utf-8')
db=sqlite3.connect(z/'zotero.sqlite')
for table in ('items(itemID,itemTypeID,libraryID,key)','itemTypes(itemTypeID,typeName)','libraries(libraryID,type)',
'collections(collectionID,collectionName,parentCollectionID,libraryID,key)','collectionItems(collectionID,itemID)',
'itemData(itemID,fieldID,valueID)','itemDataValues(valueID,value)','fields(fieldID,fieldName)',
'itemAttachments(itemID,parentItemID,path,contentType,linkMode)','creators(creatorID,firstName,lastName,fieldMode)',
'itemCreators(itemID,creatorID,creatorTypeID,orderIndex)','creatorTypes(creatorTypeID,creatorType)'):
    db.execute('CREATE TABLE '+table)
db.execute("INSERT INTO itemTypes VALUES(1,'journalArticle'),(2,'attachment')")
db.execute("INSERT INTO libraries VALUES(1,'user')")
db.execute("INSERT INTO fields VALUES(1,'title')")
db.execute("INSERT INTO collections VALUES(1,'Local papers',NULL,1,'SET00001'),(2,'Untrusted links',1,1,'SET00002')")
db.execute("INSERT INTO creators VALUES(1,'Alex','Fixture',0)")
db.execute("INSERT INTO creatorTypes VALUES(1,'author')")
db.execute("INSERT INTO itemCreators VALUES(3,1,1,0)")
for ident,(title,uri) in enumerate([
 ('Stored Article','storage:local.pdf'),('Relative Link','attachments:课题 A/relative.pdf'),
 ('Missing Article','attachments:missing.pdf'),('Absolute Link',str(linked/'absolute.pdf')),
 ('Outside Folder',str(root/'outside.pdf')),('Parent escape','attachments:../outside.pdf'),
 ('Remote URL','https://invalid.example/no.pdf'),('Metadata Only',None)],1):
    db.execute('INSERT INTO items VALUES(?,1,1,?)',(ident,'DOC%05d'%ident))
    db.execute('INSERT INTO collectionItems VALUES(?,?)',(1 if ident<=4 else 2,ident))
    db.execute('INSERT INTO itemData VALUES(?,1,?)',(ident,ident))
    db.execute('INSERT INTO itemDataValues VALUES(?,?)',(ident,title))
    if uri:
        db.execute('INSERT INTO items VALUES(?,2,1,?)',(100+ident,'PDF%05d'%ident))
        db.execute('INSERT INTO itemAttachments VALUES(?,?,?,?,?)',(100+ident,ident,uri,'application/pdf',0 if ident==1 else 2))
db.commit()
db.close()
`,directory],{windowsHide:true})
}
const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex')
async function settle(call,{jobId}){
 assert.ok(jobId)
 for(let n=0;n<90;n++){
  const result=await call('literatureJob',{jobId})
  if(!['queued','running','cancelling'].includes(result.status)){
   assert.equal(result.failed||0,0,result.items.map(x=>x.error).filter(Boolean).join(', '))
   assert(result.completed>0)
   return
  }
  await delay(200)
 }
 throw Error('Import did not complete')
}
async function verifyLibrary(){
 const choices=[]
 let count=0,dialogs=0
 const pass=s=>console.log('PASS',++count,s)
 const {qa,run}=await isolatedStudio('library',async spec=>{
  const answer=choices.shift()
  assert(answer,'unexpected native dialog')
  assert.deepEqual(spec.properties,[answer.type==='dir'?'openDirectory':'openFile'])
  if(answer.type!=='dir')assert(spec.filters[0].extensions.includes(answer.type))
  dialogs++
  return {canceled:!answer.path,filePaths:answer.path?[answer.path]:[]}
 })
 const next=(type,file)=>choices.push({type,path:file})
 fixtures(qa)
 await require('./translated-pdf-cycle.cjs').verifyEdition(qa)
 pass('Chinese edition export, new-file policy, offline text, page order, cancellation and source revision')
 const file=path.join(qa,'Zotero','zotero.sqlite'),folder=path.join(qa,'Papers'),manual=path.join(qa,'manual.pdf')
 const before=await hash(file)
 let projectId,documentId
 await run(async call=>{
  projectId=(await call('literatureProjectCreate',{name:'Library QA'})).project.id
  const kind='zotero',open=params=>call('librarySourcePreview',{kind,...params})
  await assert.rejects(open({path:file}),/系统选择框/)
  await assert.rejects(open({linkedFilesRoot:qa}),/系统选择框/)
  assert.equal(dialogs,0)
  pass('renderer paths and arbitrary roots rejected before file access')
  next('sqlite')
  assert((await open()).canceled)
  next('sqlite',file)
  let preview=await open()
  assert.equal(preview.storageRoot,path.join(qa,'Zotero','storage'))
  assert.equal(preview.linkedRoot,null)
  assert.equal(preview.readOnly,true)
  const scope=()=>({sourceId:preview.sourceId,collectionIds:['collection:1'],includeChildren:true})
  const items=()=>call('librarySourceItems',{...scope(),offset:0,limit:50})
  const folderPreview=mode=>open({sourceId:preview.sourceId,folder:mode})
  const pdfCounts=async()=> (await items()).items.map(x=>x.pdfCount)
  assert.deepEqual(await pdfCounts(),[1,0,0,0,0,0,0,0])
  pass('storage only until explicit authorization, including absolute paths')
  next('dir')
  assert((await folderPreview('pick')).canceled)
  assert.equal((await items()).total,8)
  const old=scope()
  next('dir',path.parse(folder).root)
  await assert.rejects(folderPreview('pick'),/整块磁盘/)
  next('dir',folder)
  preview=await folderPreview('pick')
  assert.equal(preview.linkedRoot,folder)
  await assert.rejects(call('librarySourceItems',{...old,offset:0,limit:50}),/失效/)
  pass('cancel retains snapshot, disk root rejected, prior preview retired on change')
  assert.deepEqual(await pdfCounts(),[1,1,0,1,0,0,0,0])
  assert(!JSON.stringify(await items()).includes(qa))
  pass('relative and absolute links in authorized folder, no parent traversal, outside PDF or URL')
  preview=await folderPreview('clear')
  assert.deepEqual(await pdfCounts(),[1,0,0,0,0,0,0,0])
  pass('clear revokes folder authority')
  next('dir',folder)
  preview=await folderPreview('pick')
  const selected={...scope(),projectId,itemIds:['1','2','3','4']}
  const review=()=>call('windows.libraryReview',selected)
  const commit=(plan,extra={})=>call('librarySourceImport',{...selected,confirmed:true,reviewId:plan.reviewId,...extra})
  await assert.rejects(call('windows.libraryReview',{...selected,itemIds:[]}),/明确选择/)
  await assert.rejects(call('windows.libraryReview',{...selected,itemIds:['6'],includeChildren:false}),/不属于/)
  const plan=await review()
  assert.equal(plan.target.online,false)
  assert.equal(plan.items[1].attachments[0].name,'relative.pdf')
  assert.equal(plan.items[2].status,'missing')
  await assert.rejects(commit(plan,{projectId:'not-authorized'}),/重新核对/)
  await assert.rejects(commit(await review(),{confirmed:false}),/重新核对/)
  pass('selection, project and confirmation bound to preview')
  const permission=await review()
  await call('literatureAutoFullText',{projectId,enabled:true})
  await assert.rejects(commit(permission),/权限已更改/)
  await call('literatureAutoFullText',{projectId,enabled:false})
  pass('changed download policy invalidates previous review, no network enabled')
  const stale=await review()
  await fs.appendFile(path.join(folder,'absolute.pdf'),'\n')
  await assert.rejects(commit(stale),/已变化/)
  pass('changed PDF rejected after review')
  const final=await review()
  const job=await commit(final)
  await assert.rejects(commit(final),/重新核对/)
  await call('librarySourceClose',{sourceId:preview.sourceId})
  await settle(call,job)
  const docs=(await call('literatureDocuments',{projectId,limit:100})).items
  assert.equal(docs.length,4)
  assert.equal(docs.filter(d=>d.pageCount===1).length,3)
  documentId=docs.find(d=>d.title==='Missing Article').id
  pass('three PDFs indexed, missing record preserved, confirmation cannot replay')
  const attach=extra=>call('literatureAttachPDF',{projectId,documentId,role:'main',confirmed:true,...extra})
  await assert.rejects(attach({path:manual}),/系统选择框/)
  next('pdf')
  assert((await attach()).canceled)
  next('pdf',path.join(qa,'outside.pdf'))
  await assert.rejects(settle(call,await attach()),/无法确认 PDF 与题录/)
  assert.equal((await call('literatureSource',{projectId,documentId,page:1})).hasPDF,false)
  pass('wrong title fails identity verification and leaves citation available')
  next('pdf',manual)
  await settle(call,await attach())
  const source=await call('literatureSource',{projectId,documentId,page:1})
  assert.equal(source.hasPDF,true)
  assert.equal(source.document.pageCount,1)
  const paperScope={projectId,documentId,page:1,indexRevision:source.indexRevision,sha256:source.document.sha256}
  const session=await call('createSession')
  assert.equal((await call('literatureBind',{id:session.id,projectId})).literatureProjectId,projectId)
  assert(!(await call('literatureBind',{id:session.id,projectId:''})).literatureProjectId)
  assert.deepEqual((await call('literatureQuestionHistory',paperScope)).turns,[])
  await assert.rejects(call('literatureClearQuestionHistory',paperScope))
  await assert.rejects(call('literatureEnrichMetadata',paperScope),/离线/)
  pass('bind, detach, version-specific reader history, unconfirmed clearing and offline metadata')
  await assert.rejects(attach(),/已变化/)
  pass('manual PDF requires native selection, cancel safe, attachment persisted without overwrite')
  const ris={kind:'endnote_ris'}
  next('ris',path.join(qa,'export.ris'))
  const start=await call('librarySourcePreview',ris)
  next('dir',folder)
  const {sourceId}=await call('librarySourcePreview',{...ris,sourceId:start.sourceId,folder:'pick'})
  const pick={sourceId,projectId,collectionIds:['ris:export'],itemIds:['0']}
  const approved=await call('windows.libraryReview',pick)
  assert.equal(approved.items[0].pdfCount,1)
  await settle(call,await call('librarySourceImport',{...pick,confirmed:true,reviewId:approved.reviewId}))
  await call('librarySourceClose',{sourceId})
  pass('RIS attachment inside selected directory imported')
 })
 await run(async call=>{
  const docs=(await call('literatureDocuments',{projectId,limit:100})).items
  assert.equal(docs.length,5)
  assert(docs.every(d=>d.pageCount===1))
  assert((await call('literatureSource',{projectId,documentId,page:1})).hasPDF)
  assert.equal(await hash(file),before)
  assert.deepEqual((await fs.readdir(path.dirname(file))).sort(),['storage','zotero.sqlite'])
  assert.equal(choices.length,0)
  pass('restart, source database unchanged, no sidecars or remaining dialogs')
 })
 console.log('library acceptance PASS',count,'checks,',dialogs,'native picker replies, offline')
}
module.exports={verifyLibrary}
if(require.main===module)verifyLibrary().catch(error=>{console.error(error);process.exitCode=1})
