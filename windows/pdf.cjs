'use strict';
// The WebView can request only a document that the shared catalog has resolved
// and verified. It never supplies a filesystem path. Keep a short-lived byte
// snapshot so the whole transfer represents exactly one immutable PDF revision.
const {createHash,randomUUID}=require('node:crypto')
const {open}=require('node:fs/promises')
const transfers=new Map()
const maxBytes=128*1024*1024,part=2*1024*1024
function close(id){
 const item=transfers.get(id)
 if(item)clearTimeout(item.timer)
 return transfers.delete(id)
}
function renew(item){
 clearTimeout(item.timer)
 item.timer=setTimeout(()=>close(item.id),90000)
 item.timer.unref()
}
// An archived collection is readable here only through a saved observation.
// The row, field, physical page and immutable catalog version must all match.
async function comparisonPin(h,p){
 const c=p.comparison
 if(!c||!Number.isSafeInteger(c.expected_revision)||typeof c.project_id!=='string'||typeof c.id!=='string')throw Error('请从已保存的对照表打开归档原件')
 const data=await h.researchComparisonList({project_id:c.project_id})
 const row=data.rows.find(r=>r.id===c.id)
 if(data.revision!==c.expected_revision||!row||c.field!==undefined&&!data.fields.some(f=>f.id===c.field))throw Error('对照表已更新，请重新打开')
 const s=row.source
 if(s.kind!=='literature'||s.projectId!==p.projectId||s.documentId!==p.documentId||
   s.sha256!==p.sha256||s.indexRevision!==p.indexRevision||(row.pageOverrides?.[c.field]||s.page)!==p.page)
  throw Error('原件与已保存的文献证据不一致')
}
async function handle(h,method,p){
 if('path' in p||'file' in p)throw Error('阅读器只接受文献库中的论文')
 if(method==='windows.pdfClose')return {closed:close(p.transfer)}
 if(method==='windows.pdfChunk'){
  const t=transfers.get(p.transfer)
  if(!t||t.owner!==h)throw Error('原件读取已过期，请重新打开')
  const i=p.offset
  if(i!==t.offset||!Number.isSafeInteger(i)||i<0||i>=t.bytes.length)throw Error('无效的原件位置')
  const bytes=t.bytes.subarray(i,i+part)
  t.offset+=bytes.length
  if(t.offset===t.bytes.length)close(t.id);else renew(t)
  return {base64:bytes.toString('base64'),offset:i}
 }
 if(method!=='windows.pdfOpen'||typeof p.documentId!=='string'||!p.documentId||
   typeof p.projectId!=='string'||!p.projectId||!/^[a-f0-9]{64}$/.test(p.sha256))throw Error('请先从集合中选择原件')
 const {documentId,projectId,indexRevision}=p
 if(p.includeArchived===true||p.comparison!==undefined)await comparisonPin(h,p)
 const source=await h.literatureSource({projectId,documentId,indexRevision,expectedSha256:p.sha256,page:p.page??1,includeArchived:p.includeArchived===true})
 if(!source.path||source.document?.id!==documentId||source.document?.projectId!==projectId||
   source.document?.sha256!==p.sha256||source.indexRevision!==indexRevision||source.page!==(p.page??1))throw Error('原件版本已变化，请刷新文献列表')
 const file=await open(source.path,'r')
 let bytes
 try{
  const st=await file.stat()
  if(!st.isFile()||st.size<5||st.size>maxBytes)throw Error('原件大小超出阅读器限制')
  bytes=Buffer.alloc(st.size)
  let pos=0
  while(pos<st.size){
   const r=await file.read(bytes,pos,st.size-pos,pos)
   if(!r.bytesRead)throw Error('原件在读取时已改变')
   pos+=r.bytesRead
  }
 }finally{await file.close()}
 if(bytes.subarray(0,1024).indexOf('%PDF-')<0||createHash('sha256').update(bytes).digest('hex')!==p.sha256)throw Error('论文校验失败，请重新索引')
 if(p.comparison!==undefined)await comparisonPin(h,p)
 while(transfers.size>=2)close(transfers.keys().next().value)
 const item={id:randomUUID(),bytes,owner:h,offset:0}
 transfers.set(item.id,item);renew(item)
 return {transfer:item.id,length:bytes.length,sha256:p.sha256}
}
module.exports={handle}
