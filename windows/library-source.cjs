'use strict'
// Dialog results live in this process. A renderer can choose items from an
// active snapshot, but cannot supply filesystem paths or staged attachments.
const path=require('node:path')
const fs=require('node:fs/promises')
const {randomUUID}=require('node:crypto')
const sessions=new WeakMap(),changing=new WeakSet()
const validId=x=>typeof x==='string'&&x.length>0&&x.length<=160&&!/[\x00-\x1f]/.test(x)
function only(p,keys){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!keys.includes(k)))
  throw Error('请使用系统选择框指定文献来源与 PDF，不能手动传入路径')
}
function source(map,sourceId){
 const s=map.get(sourceId)
 if(!s||s.expiresAt<=Date.now())throw Error('文献预览已失效，请重新选择来源')
 return s
}
async function pick(h,title,extensions){
 const spec={title,properties:[extensions?'openFile':'openDirectory']}
 if(extensions)spec.filters=[{name:'文献来源',extensions}]
 const answer=await h._windowsLibraryDialog(spec)
 if(answer.canceled)return null
 const file=answer.filePaths?.[0]
 if(answer.filePaths?.length!==1||typeof file!=='string'||!path.isAbsolute(file)||/[\x00-\x1f]/.test(file)||
    file.split(/[\\/]/).includes('..')||/^[\\/]{2}/.test(file)||path.parse(file).root===file||
    (process.platform==='win32'&&(!/^[A-Za-z]:[\\/]/.test(file)||file.slice(2).includes(':')))||
    (extensions&&!extensions.includes(path.extname(file).slice(1).toLowerCase())))
  throw Error('请选择本机文件或具体的 PDF 文件夹，不能选择整块磁盘或网络路径')
 const parts=[]
 for(let part=file;path.dirname(part)!==part;part=path.dirname(part))parts.unshift(part)
 for(const part of parts){
  const stat=await fs.lstat(part)
  if(stat.isSymbolicLink()||!(part===file&&extensions?stat.isFile():stat.isDirectory()))
   throw Error('请选择普通文件和目录，路径不能经过符号链接')
 }
 return file
}
function grants(s){
 return {sourceFile:s.file,storageRoot:s.kind==='zotero'?path.join(path.dirname(s.file),'storage'):null,linkedRoot:s.folder||null}
}
async function preview(h,map,p){
 only(p,['kind','sourceId','folder'])
 const {kind,sourceId}=p,zotero=kind==='zotero'
 if(!zotero&&kind!=='endnote_ris')throw Error('请选择 Zotero 或 RIS 文件')
 let file,folder=null
 if(sourceId!==undefined||p.folder!==undefined){
  const old=source(map,sourceId)
  if(old.kind!==kind||!['pick','clear'].includes(p.folder))throw Error('请选择当前来源的附件目录')
  file=old.file
  if(p.folder==='pick'){
   folder=await pick(h,zotero?'选择 Zotero 关联 PDF 的基准文件夹':'选择 RIS 导出的 PDF 附件文件夹')
   if(!folder)return {canceled:true}
  }
 }else{
  file=await pick(h,zotero?'选择 Zotero 数据库 zotero.sqlite':'选择导出的 RIS 文件',zotero?['sqlite']:['ris','txt'])
  if(!file)return {canceled:true}
  if(zotero&&path.basename(file).toLowerCase()!=='zotero.sqlite')throw Error('请选择名为 zotero.sqlite 的本地数据库')
 }
 const result=await h.librarySourcePreview({kind,path:file,windowsScoped:true,
  ...(folder?{[zotero?'linkedFilesRoot':'attachmentsRoot']:folder}:{})})
 if(result.windowsScoped!==true||(sourceId&&!map.has(sourceId))){
  await h.librarySourceClose({sourceId:result.sourceId})
  throw Error('文献来源已关闭或当前后端不支持文件夹权限校验，请重新打开')
 }
 const entry={kind,file,folder,expiresAt:result.expiresAt,collections:new Set(result.collections.map(x=>x.id))}
 map.set(result.sourceId,entry)
 if(sourceId){
  map.delete(sourceId)
  await h.librarySourceClose({sourceId})
 }
 return {kind,sourceId:result.sourceId,collections:result.collections,readOnly:true,...grants(entry)}
}
function selection(p,s,listing){
 if(!Array.isArray(p.collectionIds)||p.collectionIds.length!==1||!s.collections.has(p.collectionIds[0])||
    (p.includeChildren!==undefined&&typeof p.includeChildren!=='boolean'))throw Error('请明确选择一个来源集合')
 const scope={sourceId:p.sourceId,collectionIds:p.collectionIds,includeChildren:p.includeChildren===true}
 if(listing){
  if(!Number.isInteger(p.offset)||p.offset<0||p.offset>50000||!Number.isInteger(p.limit)||p.limit<1||p.limit>100)
   throw Error('分页参数无效')
  return {...scope,offset:p.offset,limit:p.limit}
 }
 if(!validId(p.projectId)||!Array.isArray(p.itemIds)||!p.itemIds.length||p.itemIds.length>10000||
    p.itemIds.some(id=>typeof id!=='string'||!/^(0|[1-9]\d{0,18})$/.test(id))||new Set(p.itemIds).size!==p.itemIds.length)
  throw Error('请明确选择导入目标和 1–10000 篇文献')
 return {...scope,projectId:p.projectId,itemIds:p.itemIds}
}
async function destination(h,projectId){
 const {projects}=await h.literatureProjects({})
 const project=projects.find(x=>x.id===projectId)
 if(!project)throw Error('目标文献集合不存在或已归档')
 const {online,enabled}=await h.literatureAutoFullText({projectId})
 return {projectId,name:project.name,online,automatic:enabled}
}
async function attach(h,p){
 only(p,['projectId','documentId','role','confirmed'])
 if(!validId(p.projectId)||!validId(p.documentId)||p.role!=='main'||p.confirmed!==true)throw Error('请选择要补挂全文的题录')
 const scope={projectId:p.projectId,documentId:p.documentId}
 const {document,path:original}=await h.literatureSource({...scope,page:1})
 if(original||document?.id!==p.documentId)throw Error('题录已变化，请重新打开确认')
 const title=String(document.title||'未命名文献').replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,80)
 const file=await pick(h,'为「'+title+'」补挂正文 PDF',['pdf'])
 if(!file)return {canceled:true}
 return h.literatureAttachPDF({...scope,role:'main',path:file})
}
async function handle(h,method,p={}){
 if(!sessions.has(h))sessions.set(h,new Map())
 const map=sessions.get(h)
 for(const [id,s] of map)if(s.expiresAt<=Date.now())map.delete(id)
 const common=['sourceId','collectionIds','includeChildren']
 if(method==='librarySourceItems'){
  only(p,[...common,'offset','limit'])
  return h.librarySourceItems(selection(p,source(map,p.sourceId),true))
 }
 if(method==='librarySourceClose'){
  only(p,['sourceId'])
  return map.delete(p.sourceId)?h.librarySourceClose({sourceId:p.sourceId}):{closed:false}
 }
 if(changing.has(h))throw Error('正在处理文献来源，请稍后重试')
 changing.add(h)
 try{
  if(method==='librarySourcePreview')return await preview(h,map,p)
  if(method==='literatureAttachPDF')return await attach(h,p)
  if(!['windows.libraryReview','librarySourceImport'].includes(method))throw Error('未知的文献来源操作')
  const review=method==='windows.libraryReview'
  only(p,[...common,'itemIds','projectId',...(review?[]:['reviewId','confirmed'])])
  const s=source(map,p.sourceId)
  const scope=selection(p,s,false)
  const prior=s.review
  s.review=null
  if(!review&&(p.confirmed!==true||!prior||p.reviewId!==prior.id||prior.expiresAt<=Date.now()||
       prior.scope!==JSON.stringify(scope)))throw Error('请重新核对所选题录、目标集合和附件权限')
  const target=await destination(h,scope.projectId)
  if(!review){
   if(prior.target!==JSON.stringify(target))throw Error('目标或联网权限已更改，请重新核对附件计划')
   return await h.librarySourceImport({...scope,expectedRevision:prior.revision})
  }
  const result=await h.librarySourceItems({...scope,review:true})
  if(!result.revision||result.items.length!==scope.itemIds.length)throw Error('附件信息不完整，请重新选择')
  s.review={id:randomUUID(),scope:JSON.stringify(scope),target:JSON.stringify(target),revision:result.revision,expiresAt:Date.now()+300000}
  return {reviewId:s.review.id,target,items:result.items,...grants(s)}
 }finally{changing.delete(h)}
}
module.exports={handle}
