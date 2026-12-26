'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {runWorker}=require('../runtime/worker-client.cjs');

/** Local-only catalog. root is the dedicated writable literature directory.
 * All job mutations are durable before returning; read workers remain independent.
 * Host grants native-file import permission before calling import/importSources.
 */
function createLiterature({root,python,backendDir,workerTimeoutMs=30*60*1000,maxRssBytes=1200*1024*1024,onJobSettled,embeddingHost=process.env.NEXO_EMBEDDING_HOST}={}){
 if(!root||!python||!backendDir)throw Error('文献库缺少本地目录或 Python 配置');
 root=path.resolve(root);backendDir=path.resolve(backendDir);fs.mkdirSync(root,{recursive:true});
 let closed=false,pumping=false,current=null;const pending=[];const controllers=new Set(),workers=new Set();
 const plan={command:python,args:['-B',path.join(backendDir,'literature_store.py')],options:{cwd:backendDir,env:{...require('../runtime/secrets.cjs').workerEnvironment(),PYTHONDONTWRITEBYTECODE:'1',PYTHONUNBUFFERED:'1',PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',PYTHONNOUSERSITE:'1'},windowsHide:true}};
 plan.options.env.PYTHONPYCACHEPREFIX=path.join(root,'python-cache');
 if(embeddingHost&&path.isAbsolute(embeddingHost)&&fs.existsSync(embeddingHost))plan.options.env.NEXO_EMBEDDING_HOST=embeddingHost;
 const multilingual=path.resolve(backendDir,'../work/retrieval/multilingual-e5-small');
 if(['model.onnx','sentencepiece.model'].every(name=>fs.existsSync(path.join(multilingual,name)))){
  plan.options.env.NEXO_MULTILINGUAL_MODEL=multilingual;
  plan.options.env.ORT_DISABLE_TELEMETRY='1';
 }
 let indexing=null,indexAgain=false;
 const waitingSearches=new Set();
 let activeSearches=0;
 const hasEncoder=Boolean(plan.options.env.NEXO_EMBEDDING_HOST||plan.options.env.NEXO_MULTILINGUAL_MODEL);
 function call(method,args={},signal,timeoutMs=30000){
  const controller=new AbortController(),relay=()=>controller.abort();if(signal?.aborted)relay();else signal?.addEventListener('abort',relay,{once:true});
  const record={controller,promise:null};workers.add(record);
  record.promise=runWorker(plan,{root,method,args},controller.signal,{timeoutMs,maxRssBytes,maxOutputBytes:16*1024*1024,waitForExitOnStop:true}).finally(()=>{workers.delete(record);signal?.removeEventListener('abort',relay);});
  return record.promise;
 }
 function scheduleSentences(){
  if(closed||!hasEncoder)return null;
  if(indexing){indexAgain=true;return indexing;}
  indexing=(async()=>{
   let result;
   do{
    indexAgain=false;
    result=await call('indexSentences',{},undefined,workerTimeoutMs);
   }while(indexAgain&&!closed);
   return result;
  })().finally(()=>{indexing=null;});
  indexing.catch(()=>{});
  return indexing;
 }
 const ready=call('recover').then(r=>{
  for(const id of r.queuedJobIds||[])enqueue(id);
  // Each batch checkpoints in SQLite. Search also covers pending legacy rows.
  if(r.searchBackfill&&!closed)call('backfillSearch',{},undefined,workerTimeoutMs).catch(()=>{});
  if(r.hasPassages)scheduleSentences();
  return r;
 });
 // Avoid an unhandled rejection if runtime startup fails before the first RPC.
 ready.catch(()=>{});
 function enqueue(id){if(!pending.includes(id)&&current?.id!==id)pending.push(id);queueMicrotask(pump);}
 async function pump(){
  if(pumping||closed)return;pumping=true;
  try{
   while(pending.length&&!closed){
    const id=pending.shift(),controller=new AbortController();controllers.add(controller);current={id,controller};
    let settled;
    try{settled=await call('jobRun',{jobId:id},controller.signal,workerTimeoutMs);}
    catch(error){try{if(!closed)settled=await call('jobInterrupted',{jobId:id,error:String(error.message||error)});}catch{/* Durable running record is recovered on the next startup. */}}
    if(settled?.completed>0)scheduleSentences();
    if(!closed && settled && onJobSettled) {
     // Preparing local reading inputs does not change the durable index result.
     try{await onJobSettled(settled,controller.signal);}catch{/* The reader can prepare any remaining pages. */}
    }
    controllers.delete(controller);current=null;
   }
  }finally{pumping=false;}
 }
 async function invoke(method,args={},signal){if(closed)throw Error('文献库已关闭');await ready;if(closed)throw Error('文献库已关闭');return call(method,args,signal);}
 function acquireSearch(signal){
  if(closed||signal?.aborted)return Promise.reject(Error(closed?'文献库已关闭':'已取消本地检索'));
  if(activeSearches<2){activeSearches++;return Promise.resolve();}
  return new Promise((resolve,reject)=>{
   function remove(){waitingSearches.delete(waiter);signal?.removeEventListener('abort',waiter.cancel);}
   const waiter={
    start(){remove();resolve();},
    cancel(){remove();reject(Error(closed?'文献库已关闭':'已取消本地检索'));}
   };
   waitingSearches.add(waiter);
   signal?.addEventListener('abort',waiter.cancel,{once:true});
  });
 }
 async function search(args,signal){
  // Each hybrid query can load its own model. Metadata and literal reads stay independent.
  if(!hasEncoder||args?.retrieval!=='hybrid')return invoke('search',args,signal);
  await acquireSearch(signal);
  try{
   const result=await invoke('search',args,signal);
   if(!indexing&&['encoder_changed','index_pending','partial'].includes(result.semanticStatus))scheduleSentences();
   return result;
  }finally{
   const next=waitingSearches.values().next().value;
   if(next)next.start();else activeSearches--;
  }
 }
 async function start(args){const job=await invoke('jobCreate',args);enqueue(job.jobId);return job;}
 const api={
  projects:args=>invoke('projects',args),
  projectCreate:args=>invoke('projectCreate',args),
  projectUpdate:args=>invoke('projectUpdate',args),
  projectArchive:args=>invoke('projectArchive',args),
  import:args=>start(args),
  reindex:({projectId,documentId})=>{
   if(typeof documentId!=='string'||!documentId)throw Error('请选择要重建索引的文献');
   return start({projectId,reindexDocumentId:documentId});
  },
  attachPDF:async args=>{const {candidate}=await invoke('attachmentCandidate',args);return start({projectId:args.projectId,candidates:[candidate]});},
  importSources:({projectId,candidates})=>start({projectId,candidates}),
  job:args=>invoke('job',args),
  jobCancel:async args=>{const j=await invoke('jobCancel',args);if(current?.id===j.id){const active=current;const timer=setTimeout(()=>{if(current===active)active.controller.abort();},1500);timer.unref();}return j;},
  jobResume:async args=>{const j=await invoke('jobResume',args);enqueue(j.id);return j;},
  documents:args=>invoke('documents',args),
  analytics:args=>invoke('analytics',args),
  paperRelations:args=>invoke('paperRelations',args),
  collectionMap:args=>invoke('collectionMap',args),
  journalImpactFactor:args=>invoke('journalImpactFactor',args),
  paperReferences:args=>invoke('paperReferences',args),
  referenceMatches:args=>invoke('referenceMatches',args),
  missingFullText:args=>invoke('missingFullText',args),
  batchAttachments:args=>invoke('batchAttachments',args),
  markManualPDF:args=>invoke('markManualPDF',args),
  search,
  settleSearchIndex:async()=>{await ready;return indexing||scheduleSentences()||{status:'model_unavailable'};},
  folders:args=>invoke('folders',args),
  updateMetadata:args=>invoke('updateMetadata',args),
  classify:(args,signal)=>invoke('classify',args,signal),
  source:(args,signal)=>invoke('source',args,signal),
  readingPages:(args,signal)=>invoke('readingPages',args,signal),
  saveWritingExcerpt:args=>invoke('saveWritingExcerpt',args),
  writingExcerpts:args=>invoke('writingExcerpts',args),
  writingExcerpt:args=>invoke('writingExcerpt',args),
  removeWritingExcerpt:args=>invoke('removeWritingExcerpt',args),
  methodPassages:args=>invoke('methodPassages',args),
  cloudEvidenceAccess:references=>invoke('cloudEvidenceAccess',{references}),
  close:async()=>{if(closed)return;closed=true;for(const waiter of waitingSearches)waiter.cancel();for(const c of controllers)c.abort();for(const worker of workers)worker.controller.abort();await Promise.allSettled([...workers].map(w=>w.promise));while(pumping)await new Promise(resolve=>setTimeout(resolve,20));},
  ready
 };
 return api;
}
module.exports={createLiterature};
