'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {sha256File}=require('../data/storage.cjs');
const figures=require('../figures/figures.cjs');
const {references}=require('../figures/conversation-gallery.cjs');
const {scope}=require('../workflows/chat-applications.cjs');

// A desktop client asks for one page. Keep a complete turn together, including
// tool receipts that precede its final gallery. Full history stays available to
// the local search, authorization and export code.
function page(list,size,{beforeMessageId,aroundMessageId}={}){
 if(!size||list.length<=size)return {messages:list};
 const anchor=id=>list.findIndex(m=>m.id===id);
 let end=beforeMessageId?anchor(beforeMessageId):list.length;
 if(end<1)end=list.length;
 if(aroundMessageId){
  const i=anchor(aroundMessageId);
  if(i>=0){
   end=Math.min(list.length,i+Math.ceil(size/2));
   while(end<list.length&&list[end].runId&&list[end].runId===list[end-1].runId)end++;
  }
 }
 let start=Math.max(0,end-size);
 while(start>0&&list[start].runId&&list[start].runId===list[start-1].runId)start--;
 return {messages:list.slice(start,end),historyPage:{earlier:start,newer:list.length-end,total:list.length}};
}
function anchor(session,selected){
 const data=(session.datasetEntries||[]).map(e=>e.id);
 return {scope:scope(session),tool:session.marketAgent?.ref?.digest,...(data.length?{data,active:session.datasetId}:{}),
  ...(selected?.length?{references:selected.map(x=>x.id)}:{}),
  activeFigure:session.activeFigureId,figures:session.figures?.filter(x=>x.artifact).map(x=>[x.id,x.artifact.id])||[]};
}
function userReferences(s,selected){
 const historyAnchor=anchor(s,selected),ids=new Set(historyAnchor.references);
 const workflowFiles=(s.workflowAttachments||[]).filter(x=>ids.has(x.id)).map(({id,name})=>({id,name}));
 const attachments=(s.referenceStyleImages||[]).filter(x=>ids.has(x.referenceId))
  .map(({referenceId:id,name,path:thumbnail,sha256})=>({id,name,thumbnail,sha256}));
 return {historyAnchor,...(workflowFiles.length?{workflowFiles}:{}),...(attachments.length?{attachments}:{})};
}
async function copyAttachment(root,parent,child,item,image){
 const key=image?item.referenceId:item.id;
 const name=image?'reference'+(item.mime==='image/png'?'.png':'.jpg'):item.name;
 const folder=id=>image?path.join('reference-styles',id,key):path.join('projects',id,'workflow-files',key);
 if(!/^[\da-f-]{36}$/iu.test(key)||!name||name!==path.basename(name)||['.','..'].includes(name))throw Error('附件记录无效。');
 const relative=path.join(folder(parent.id),name);
 if(path.resolve(item.path)!==path.join(root,relative)||await fs.realpath(item.path)!==path.join(await fs.realpath(root),relative))throw Error('原附件位置已变化。');
 const directory=path.join(root,folder(child.id)),target=path.join(directory,name);
 await fs.mkdir(directory,{recursive:true,mode:0o700});
 await fs.copyFile(item.path,target,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
 if(await sha256File(target)!==item.sha256)throw Error('原附件内容已变化，请重新添加。');
 const result={...item,path:target};
 if(image){
  result.sessionId=child.id;
  await fs.writeFile(path.join(directory,'reference.json'),JSON.stringify({...result,path:name}),{flag:'wx',mode:0o600});
 }
 return result;
}
async function branch(parent,child,{messageId,before=false,referenceIds=[]},root){
 const index=parent.messages.findIndex(m=>m.id===messageId),target=parent.messages[index];
 if(!target||before&&target.role!=='user'||!Array.isArray(referenceIds)||referenceIds.length>12)throw Error('请选择可用的历史消息。');
 const last=before?index:index+1;
 child.title=('分支 · '+parent.title.replace(/^分支 · /u,'')).slice(0,70);
 child.titleSet=true;child.titleSource='manual';
 child.branchOf={id:parent.id,title:parent.title,messageId,before:!!before};
 child.agentPermission=parent.agentPermission;
 const source=parent.messages.slice(0,last);
 const base=target.historyAnchor?index:source.findLastIndex(m=>m.historyAnchor);
 const point=parent.messages[base]?.historyAnchor;
 if(point?.tool&&point.tool===parent.marketAgent?.ref?.digest)child.marketAgent=structuredClone(parent.marketAgent);
 if(point&&JSON.stringify(point.scope)!==JSON.stringify(scope(parent)))throw Error('原消息的研究范围已经变化，请先回到相应项目。');
 for(const key of ['projectRootId','projectName','researchProjectId','researchProjectName','literatureProjectId','literatureProjectName','experimentContext','labRecords','databaseContext','databaseContextState','editLocks']){
  if(parent[key]!==undefined)child[key]=structuredClone(parent[key]);
 }
 const keep=new Set(referenceIds),versions=new Map(point?.figures||[]);
 for(const [position,m] of source.entries()){
  for(const item of [...m.attachments||[],...m.workflowFiles||[]])keep.add(item.id);
  for(const id of m.historyAnchor?.references||[])keep.add(id);
  if(position>=base){
   for(const ref of references(m))versions.set(ref.figureId,ref.artifactId);
  }
 }
 const ids=new Set(point?.data||[]);
 const chosen=[];
 for(const f of parent.figures||[]){
  const v=f.versions?.find(a=>a.id===versions.get(f.id));
  if(!v)continue;
  for(const id of v.datasetIds||[v.datasetId])ids.add(id);
  const artifact=structuredClone(v);
  chosen.push({id:f.id,title:f.title,versions:[artifact],artifact,config:artifact.config,
   datasetId:v.datasetId,template:artifact.config?.template,nextVersion:(v.versionNumber||1)+1});
 }
 child.datasetEntries=structuredClone((parent.datasetEntries||[]).filter(e=>ids.has(e.id)||!point&&keep.has(e.id)));
 if(chosen.length){
  for(const f of chosen){
   const entry=child.datasetEntries.find(e=>e.id===f.datasetId);
   f.datasetPath=entry?.path;f.metadataPath=entry?.metadata;
  }
  child.figures=chosen;delete child.activeFigureId;
  const latest=source.slice(Math.max(0,base)).flatMap(references).at(-1)?.figureId||point?.activeFigure;
  figures.select(child,chosen.find(f=>f.id===latest)?.id||chosen.at(-1).id);
  child.editLocks=structuredClone(parent.editLocks||{});
 }else{
  const entry=child.datasetEntries.find(e=>e.id===point?.active)||child.datasetEntries.at(-1);
  if(entry)Object.assign(child,{datasetId:entry.id,datasetPath:entry.path,metadataPath:entry.metadata});
  figures.sync(child);
 }
 const images=new Map(),files=[];
 try{
  for(const item of parent.referenceStyleImages||[])if(keep.has(item.referenceId)){
   const ref=await copyAttachment(root,parent,child,item,true);
   images.set(ref.referenceId,ref);
  }
  for(const item of parent.workflowAttachments||[])if(keep.has(item.id))files.push(await copyAttachment(root,parent,child,item,false));
  child.referenceStyleImages=[...images.values()];child.workflowAttachments=files;
  const visible=new Set([...images.keys(),...files.map(x=>x.id),...child.datasetEntries.map(x=>x.id),...chosen.map(x=>x.id)]);
  for(const id of referenceIds)if(!visible.has(id)&&!source.some(m=>m.marketResult&&id.startsWith('workflow-result:'+m.id+':')))throw Error('所选附件或结果在该历史节点不可用，请重新添加。');
  child.messages=source.map(m=>{
   const copy=structuredClone(m);
   // A branch can cite a result. It must never resume a job or mutate a shared draft.
   for(const key of ['toolDraft','pendingApplication','extensionQuestion','cloudPagesPending'])delete copy[key];
   if(copy.marketResult)copy.receiptSessionId??=parent.id;
   for(const item of copy.attachments||[])if(images.has(item.id))item.thumbnail=images.get(item.id).path;
   return copy;
  });
  return child;
 }catch(error){
  for(const dir of ['projects','reference-styles'])await fs.rm(path.join(root,dir,child.id),{recursive:true,force:true});
  throw Error('未建立分支，原对话已保留。'+(error.code?'历史附件已无法读取。':error.message));
 }
}
module.exports={anchor,page,branch,userReferences};
