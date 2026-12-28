'use strict'
// The WebView supplies physical page geometry, never an output path, file
// contents or translated text. The core re-reads the selected edition and
// accepts a new destination exclusively from the native save dialog.
const {randomUUID}=require('node:crypto')
const fs=require('node:fs/promises')
const {constants}=require('node:fs')
const os=require('node:os'),path=require('node:path')
const {resolvePython,resolveRuntimePaths,windowsEnvironment}=require('../app/runtime/platform.cjs')
const {prepareWorker}=require('../app/runtime/worker-client.cjs')
const jobs=new Map()
const limit=16*1024*1024
function drop(job){
 clearTimeout(job.timer)
 job.abort.abort()
 if(jobs.get(job.owner)===job)jobs.delete(job.owner)
}
function touch(job){
 clearTimeout(job.timer)
 job.timer=setTimeout(()=>drop(job),10*60*1000)
 job.timer.unref()
}
function active(job){
 job.abort.signal.throwIfAborted()
 if(jobs.get(job.owner)!==job)throw Error('已退出文献导出。')
}
async function original(h,scope){
 const {projectId,documentId,indexRevision,sha256}=scope
 if(![projectId,documentId,indexRevision,sha256].every(x=>typeof x==='string'&&x&&x.length<=256)||
    !/^[\da-f]{64}$/.test(sha256))throw Error('请重新打开文献原件。')
 const source=await h.literatureSource({projectId,documentId,indexRevision,page:1,expectedSha256:sha256})
 const doc=source.document
 if(!source.path||!path.isAbsolute(source.path)||doc?.sha256!==sha256||doc.id!==documentId||
    doc.projectId!==projectId||source.indexRevision!==indexRevision||
    !Number.isSafeInteger(doc.pageCount)||doc.pageCount<1)throw Error('文献版本已变更，请重新打开。')
 return source
}
async function start(h,p,host,layout){
 const {projectId,documentId,indexRevision,sha256,percent}=p
 if(!host||!layout.fontSizes.includes(percent)||p.confirmed!==true)throw Error('请先确认导出范围和字号。')
 if(jobs.has(h))throw Error('另一个文献导出仍在进行中。')
 const scope={projectId,documentId,indexRevision,sha256}
 const job={scope,owner:h,percent,abort:new AbortController(),id:randomUUID(),bytes:0,pages:[],last:0}
 jobs.set(h,job);touch(job)
 try{
  const {document:doc}=await original(h,scope)
  active(job)
  const title=String(doc.title||'文献').replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu,' ').trim()
  const reply=await host('translatedPDFDestination',{name:Array.from(title).slice(0,72).join('')+' 中文版.pdf'})
  active(job)
  if(!reply||reply.canceled){drop(job);return {canceled:true}}
  const target=reply.destination
  if(!target||!path.isAbsolute(target)||path.extname(target).toLowerCase()!=='.pdf'||
   (process.platform==='win32'&&(!/^[A-Za-z]:[\\/]/.test(target)||target.slice(2).includes(':'))))throw Error('请另存为本地 PDF。')
  await fs.lstat(target).then(()=>{throw Error('请选择尚未使用的文件名，原件不会被覆盖。')},e=>{if(e.code!=='ENOENT')throw Error('无法核验另存位置，请选择其他本地文件夹。')})
  active(job)
  job.target=target;job.count=doc.pageCount
  return {exportId:job.id,count:doc.pageCount}
 }catch(error){drop(job);throw error}
}
async function add(job,{page,geometry},layout){
 if(!Number.isSafeInteger(page)||page<=job.last||page>job.count)throw Error('请核对导出页码。')
 const result=await job.owner.literatureReadingPage({...job.scope,page,translate:false})
 active(job)
 if(result.page!==page||result.indexRevision!==job.scope.indexRevision)throw Error('本页索引已更改。')
 const {width,height,blocks}=layout.planTranslation(geometry,result.rows,job.percent)
 if(blocks.length){
  const entry={page,width,height,blocks:blocks.map(({rects,lines})=>({rects,lines:lines.map(({text,...box})=>({...box,runs:layout.typography(text)}))}))}
  const bytes=Buffer.byteLength(JSON.stringify(entry))
  if(bytes+job.bytes>limit)throw Error('译文版面过大，请分批阅读。')
  job.pages.push(entry);job.bytes+=bytes
 }
 job.last=page
 return {changed:job.pages.length}
}
async function finish(job){
 if(!job.pages.length)throw Error('没有可排入中文版的译文。')
 const source=await original(job.owner,job.scope)
 const paths=resolveRuntimePaths()
 const python=await resolvePython({paths})
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'nexo-edition-'))
 const output=path.join(directory,'edition.pdf')
 try{
  active(job)
  const worker=prepareWorker({source:source.path,sha256:job.scope.sha256,output,count:job.count,
    pages:job.pages,font:path.join(paths.assetsDir,'fonts','NotoSansSC-Regular.ttf')},job.abort.signal,limit+65536,'译文版面过大。')
  const env=process.platform==='win32'?windowsEnvironment(python,process.env,directory):{HOME:directory,TMPDIR:directory}
  const result=await worker({command:python,args:['-I','-X','utf8','-B',path.join(__dirname,'python','translated_pdf.py')],
   options:{cwd:directory,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']}},
   {timeoutMs:180000,maxOutputBytes:4096,waitForExitOnStop:true,strictReply:true})
  if(!Number.isInteger(result.changed)||result.changed<1||result.changed>job.pages.length)throw Error('未能生成中文版。')
  await original(job.owner,job.scope)
  active(job)
  // Recheck without a race even if a file was created during translation.
  await fs.copyFile(output,job.target,constants.COPYFILE_EXCL).catch(()=>{
   throw Error('无法另存 PDF。请检查目标文件夹，选择未使用的文件名。')
  })
  return {changed:result.changed,count:job.count}
 }finally{await fs.rm(directory,{force:true,recursive:true,maxRetries:3})}
}
async function handle(h,method,p,host){
 if(['path','file','destination','rows','output','source'].some(k=>Object.hasOwn(p,k)))throw Error('请通过文献库和系统保存窗口选择文件。')
 const layout=await import('./ui/translation-layout.js')
 if(method==='windows.pdfEditionStart')return start(h,p,host,layout)
 const job=jobs.get(h)
 if(!job||p.exportId!==job.id||!job.target)throw Error('文献导出已过期，请重新打开。')
 if(method==='windows.pdfEditionCancel'){drop(job);return {canceled:true}}
 if(job.running)throw Error('请等待上一页处理完成。')
 job.running=true;touch(job)
 try{
  if(method==='windows.pdfEditionPage')return await add(job,p,layout)
  if(method==='windows.pdfEditionFinish')return await finish(job)
  throw Error('不支持的文献导出请求。')
 }finally{
  job.running=false
  if(method==='windows.pdfEditionFinish'&&jobs.get(h)===job)drop(job)
 }
}
module.exports={handle,shutdown(){for(const job of jobs.values())drop(job)}}
