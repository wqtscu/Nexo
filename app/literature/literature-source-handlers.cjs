'use strict';
// The user selects a source in a file dialog or the native local-Zotero button.
// No network access, credentials, or automatic selection of an entire library.
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {homedir}=require('node:os');
const {runWorker}=require('../runtime/worker-client.cjs');
const TTL=30*60*1000,MAX_SOURCES=16;
function installLiteratureSources({handlers,root,python,backendDir,library,storeBuild=false}){
 const sources=new Map(),active=new Set();let closed=false;
 const dataRoot=()=>typeof root==='function'?root():root;
 async function call(method,args,signal){
  const executable=typeof python==='function'?await python():python;
  const env={PATH:path.dirname(executable)+path.delimiter+'/usr/bin:/bin',LANG:'en_US.UTF-8',PYTHONDONTWRITEBYTECODE:'1'};
  return runWorker({command:executable,args:['-I','-X','utf8','-B',path.join(backendDir,'literature_sources.py')],options:{cwd:backendDir,env,stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true}}, {method,args},signal,{timeoutMs:60000,maxOutputBytes:16*1024*1024,maxRssBytes:512*1024*1024});
 }
 async function remove(id){const source=sources.get(id);if(!source)return false;for(const c of source.controllers)c.abort();sources.delete(id);await fs.rm(source.cache,{recursive:true,force:true});return true;}
 async function prune(){for(const [id,value] of sources)if(value.expiresAt<=Date.now()&&!value.busy)await remove(id);}
 async function source(id){await prune();const value=sources.get(id);if(!value||closed)throw Error('文献来源预览已过期，请重新选择来源');return value;}
 async function preview(args){
  if(closed)throw Error('文献来源服务已关闭');await prune();if(sources.size>=MAX_SOURCES)throw Error('已打开过多文献来源预览，请先关闭不用的预览');
  if(!['zotero','endnote_ris'].includes(args.kind))throw Error('请选择 Zotero 或 EndNote RIS 来源');
  if(typeof args.path!=='string'||!path.isAbsolute(args.path))throw Error('请选择本地来源文件');
  const cacheParent=path.join(dataRoot(),'cache','literature-sources');await fs.mkdir(cacheParent,{recursive:true});
  // The app's established data root may be a migration compatibility link.
  // Canonicalize our own cache, while keeping source/attachment checks strict.
  const sourceId=randomUUID(),cache=path.join(await fs.realpath(cacheParent),sourceId),controller=new AbortController();
  const zotero=args.kind==='zotero',storeScoped=storeBuild,windowsScoped=!storeScoped&&args.windowsScoped===true;
  const value={cache,storeScoped,windowsScoped,zotero,controllers:new Set([controller]),busy:1,expiresAt:Date.now()+TTL};sources.set(sourceId,value);
  try{
   let input=args.path;
   if(storeScoped){
    const base=await fs.realpath(dataRoot());
    input=await fs.realpath(args.path);
    if(zotero){
     const parent=path.join(base,'cache','store-zotero');
     if(path.dirname(path.dirname(input))!==parent||path.basename(input)!=='zotero.sqlite')throw Error('请通过文件选择器授权 Zotero 数据目录');
    }else if(!input.startsWith(base+path.sep)){
     throw Error('请通过文件选择器选取 RIS 或 TXT 题录');
    }
   }
   const zoteroProfilesRoot=zotero&&!storeScoped&&!windowsScoped&&process.platform==='darwin'?
    path.join(homedir(),'Library','Application Support','Zotero'):undefined;
   const result=await call('preview',{kind:args.kind,path:input,attachmentsRoot:storeScoped&&zotero?undefined:args.attachmentsRoot,
    linkedFilesRoot:args.linkedFilesRoot,zoteroProfilesRoot,storeScoped,windowsScoped,sourceNamespace:args.sourceNamespace,cache},controller.signal);
   if(closed||!sources.has(sourceId))throw Error('文献来源预览已取消');value.busy=0;value.controllers.delete(controller);return {...result,sourceId,expiresAt:value.expiresAt};
  }
  catch(error){await remove(sourceId);await fs.rm(cache,{recursive:true,force:true});throw error;}
 }
 async function selected(args,importing,plan=false){
  const value=await source(args.sourceId);value.busy++;const controller=new AbortController();value.controllers.add(controller);
  try{
   const result=await call(importing?'candidates':value.windowsScoped&&args.review===true?'windows_review':'items',{cache:value.cache,collectionIds:args.collectionIds,includeChildren:args.includeChildren===true,itemIds:args.itemIds,offset:args.offset,limit:args.limit},controller.signal);
   if(!sources.has(args.sourceId)||closed)throw Error('文献来源预览已取消');
   if(!importing)return result;
   if(value.windowsScoped&&(!result.revision||result.revision!==args.expectedRevision))
    throw Error('本地附件已变化，请重新查看附件计划后再导入');
   if(plan){
    if(!value.storeScoped)throw Error('此来源不需要原生附件授权');
    const items=result.candidates.filter(c=>c.attachmentRef).map(({attachmentRef,storagePath,attachmentScope})=>({
     ref:attachmentRef,parts:storagePath,...(attachmentScope?{scope:attachmentScope}:{})}));
    if(items.length>100)throw Error('单次最多读取 100 份 PDF 附件，请分批导入');
    return {items};
   }
   if(typeof args.projectId!=='string'||!args.projectId)throw Error('请选择导入目标文献项目');
   if(value.storeScoped){
    const root=path.join(dataRoot(),'literature','staged-zotero'), staged=new Map();
    const attachments=args.stagedAttachments??(value.zotero?undefined:[]);
    if(!Array.isArray(attachments)||attachments.length>100)throw Error('附件授权数据无效');
    for(const item of attachments){
     if(!/^[0-9a-f]{64}$/.test(item?.ref||'')||typeof item?.path!=='string')throw Error('附件授权数据无效');
     const file=await fs.realpath(item.path);
     if(file!==path.normalize(item.path)||path.dirname(path.dirname(file))!==root||
      !/^[0-9a-f-]{36}$/i.test(path.basename(path.dirname(file)))||
      !/^[0-9a-f]{64}\.pdf$/.test(path.basename(file))||path.basename(file)!==item.ref+'.pdf')
      throw Error('附件不在受管的临时目录中');
     staged.set(item.ref,file);
    }
    for(const candidate of result.candidates){
     if(!candidate.attachmentRef)continue;
     const file=staged.get(candidate.attachmentRef);
     if(file){candidate.path=file;candidate.stagedZotero=true;}
     else {candidate.status='missing';candidate.error='PDF 不可读或已移动，请手动补挂';}
     delete candidate.attachmentRef;delete candidate.storagePath;delete candidate.attachmentScope;
    }
   }
   // Candidates contain immutable metadata values and original PDF paths, not
   // references to the snapshot. The UI may close the preview after jobCreate.
   return await library.importSources({projectId:args.projectId,candidates:result.candidates});
  }finally{value.busy--;value.controllers.delete(controller);}
 }
 function tracked(fn){return args=>{const promise=fn(args||{});active.add(promise);promise.then(()=>active.delete(promise),()=>active.delete(promise));return promise;};}
 handlers.librarySourcePreview=tracked(preview);
 handlers.librarySourceItems=tracked(args=>selected(args,false));
 if(storeBuild)handlers.librarySourceAttachmentPlan=tracked(args=>selected(args,true,true));
 handlers.librarySourceImport=tracked(args=>selected(args,true));
 handlers.librarySourceClose=async({sourceId}={})=>({closed:await remove(sourceId)});
 async function close(){closed=true;for(const value of sources.values())for(const c of value.controllers)c.abort();await Promise.allSettled([...active]);for(const id of [...sources.keys()])await remove(id);}
 return {close};
}
module.exports={installLiteratureSources};
