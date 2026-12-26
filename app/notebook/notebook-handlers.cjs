'use strict';
const {notebookNotes} = require('../research/project-query.cjs');
// Desktop ELN shares the revisioned lab store with future mobile clients.
// Saving a human note never starts extraction, a model, or a sync listener.
function newRecordCard(settings) {
 const fields=settings.researchProfile?.fields;
 return fields ? {fields:structuredClone(fields),values:{},quotes:{}} : undefined;
}
function install({handlers,getSettings=()=>({}),lab,current,createSession,saveSessions,publicSession,attachDataset,dataset,research}){
 handlers.notebookState=args=>lab('state',args||{});
 handlers._codexDraftLookup=args=>lab('codex_draft_lookup',args);
 handlers.notebookDelete=args=>lab('trash',args);
 handlers.notebookTrash=args=>lab('trash_list',args);
 handlers.notebookRestoreDeleted=args=>lab('trash_restore',args);
 for(const [rpc,method] of Object.entries({notebookDomainCatalog:'catalog',notebookStructuredCandidates:'candidates',notebookDatabaseState:'state',notebookDatabaseImport:'import',notebookDatabaseReparse:'reparse',notebookDatabaseLink:'link',notebookDatabaseSetLinks:'set_links',notebookDatabaseFolderLinks:'folder_links',notebookDatasetPreview:'preview',notebookDatasetSummary:'summary',notebookStructuredExport:'export',notebookDatasetAnalyze:'analyze',notebookDatabaseDemo:'demo'})){
  handlers[rpc]=args=>lab('structured_'+method,args||{});
 }
 handlers.notebookWorkbookPreview=async({path:file,sheet}={})=>{
  const path=require('node:path'),fs=require('node:fs/promises');
  if(typeof file!=='string'||!path.isAbsolute(file)||!['.xlsx','.csv','.tsv'].includes(path.extname(file).toLowerCase())||!(await fs.lstat(file)).isFile())throw Error('请选择本地表格文件');
  return lab('preview',{path:file,sheet});
 };
 // Each selected file is one committed transaction, including its explicitly
 // chosen record links. A later failure cannot hide or roll back earlier files.
 // Paths are supplied by the native picker; never enumerate a folder here.
 handlers.notebookDatabaseImportBatch=async({project_id,files}={})=>{
  if(!Array.isArray(files)||!files.length||files.length>200)throw Error('每批请选择 1–200 个具体数据文件');
  // Freeze the user's reviewed choices before the first asynchronous call.
  const selected=structuredClone(files),results=[];
  for(const [index,item] of selected.entries()){
   const target=item?.project_id===undefined?project_id:item.project_id;
   const result={index,path:typeof item?.path==='string'?item.path:'',project_id:typeof target==='string'?target:''};
   try{
    if(!item||typeof item!=='object'||Array.isArray(item))throw Error('导入项目格式无效');
    if(typeof target!=='string'||!target.trim())throw Error('请为此文件选择研究项目');
    if(item.record_ids!==undefined&&!Array.isArray(item.record_ids))throw Error('实验记录列表格式无效');
    const imported=await handlers.notebookDatabaseImport({project_id:target,path:item.path,
     ...(item.record_ids===undefined?{}:{record_ids:item.record_ids}),
     ...(item.link_mode===undefined?{}:{link_mode:item.link_mode}),...(item.folder===undefined?{}:{folder:item.folder}),...(item.options===undefined?{}:{options:item.options})});
    results.push({...result,status:imported.reused?'reused':'imported',dataset_id:imported.dataset.id,linked_record_ids:imported.linked_record_ids,...(imported.fieldMatch?{fieldMatch:imported.fieldMatch}:{})});
   }catch(error){
    // A lost worker response may follow a successful commit. Do not claim the
    // source was not archived; retries are idempotent within the chosen project.
    results.push({...result,status:'error',error:error?.message||String(error),retryable:true});
   }
  }
  return {results,imported:results.filter(x=>x.status==='imported').length,reused:results.filter(x=>x.status==='reused').length,failed:results.filter(x=>x.status==='error').length};
 };
 handlers.notebookBatteryCatalog=async()=>JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname,'../../resources/toolpacks/battery/catalog.json'),'utf8'));
 handlers.notebookBatteryProfile=args=>lab('battery_profile',args);
 handlers.notebookBatteryPreview=args=>lab('battery_preview',args);
 handlers.notebookBatteryRun=args=>lab('battery_run',args);
 handlers.notebookProjectCreate=({name})=>lab('record',{kind:'project',payload:{name,template_id:'general',status:'running'},origin:'human'});
 handlers.notebookHistory=args=>lab('history',args);
 handlers.notebookFolderCreate=async({project_id,name})=>{
  if(typeof name!=='string'||!name.trim()||name.length>100||/[\\/]/.test(name))throw Error('文件夹名称无效');
  const state=await lab('state',{project_id}),p=state.projects.find(x=>x.id===project_id);
  return lab('record',{kind:'project',project_id,id:p.id,expected_revision:p.revision,payload:{...p.payload,notebookFolders:[...new Set([...(p.payload.notebookFolders||[]),name.trim()])]},origin:'human'});
 };
 handlers.notebookDuplicate=async({project_id,id,revision,entryType='entry',name})=>{
  const history=await lab('history',{project_id,id});
  const source=revision?history.revisions.find(x=>x.revision===revision):history.revisions.at(-1);
  if(!source||!['experiment','operation','test'].includes(source.kind))throw Error('来源版本不存在');
  const payload={...source.payload,name:name||source.payload.name+' · 副本',entryType,status:'planned',experimentDate:'',derivedFrom:{id:source.id,revision:source.revision}};
  // Converting text to a procedure is an explicit user action. Do not copy data associations.
  if(entryType==='protocol'||source.payload.entryType==='protocol'){
   payload.researchLinks=(payload.researchLinks||[]).filter(x=>x.kind==='literature');
   delete payload.attachment_ids;
   delete payload.captureImageIds;
   delete payload.captureAnalysis;
  }
  return handlers.notebookSave({project_id,payload});
 };
 handlers.notebookRestore=async({project_id,id,revision,expected_revision})=>{
  const history=await lab('history',{project_id,id}),source=history.revisions.find(x=>x.revision===revision);
  if(!source)throw Error('来源版本不存在');
  return handlers.notebookSave({project_id,id,expected_revision,replacePayload:true,payload:{...source.payload,restoredFrom:revision}});
 };
 handlers.notebookSave=async({project_id,id,expected_revision,payload,replacePayload=false})=>{
  if(!payload||typeof payload!=='object'||Array.isArray(payload))throw Error('记录内容无效');
  const state=await lab('state',{project_id});const old=id?state.records.find(r=>r.id===id):null;
  if(id&&(!old||!['experiment','operation','test'].includes(old.kind)))throw Error('实验记录不存在');
  const next={...(replacePayload?{}:old?.payload||{}),...payload};
  if(old&&expected_revision===old.revision&&require('node:util').isDeepStrictEqual(next,old.payload))return old;
  require('./record-capture.cjs').validateCapture(next);
  // Only the scoped, revision-checked extraction can create model provenance.
  if(old?.payload.captureAnalysis)next.captureAnalysis=old.payload.captureAnalysis;
  else delete next.captureAnalysis;
  // Run links are written with their verified receipt in the lab transaction.
  if(old?.payload.agentResultIds)next.agentResultIds=old.payload.agentResultIds;
  else delete next.agentResultIds;
  if(!old&&!next.userCard){const card=newRecordCard(getSettings());if(card)next.userCard=card;}
  if(!['entry','protocol'].includes(next.entryType||'entry'))throw Error('文档类型无效');
  if(typeof (next.folder||'')!=='string'||(next.folder||'').length>100)throw Error('文件夹名称无效');
  if(next.notesRTF!==undefined&&(typeof next.notesRTF!=='string'||next.notesRTF.length>350000))throw Error('富文本内容过大');
  if(next.attachment_ids!==undefined&&(!Array.isArray(next.attachment_ids)||next.attachment_ids.length>100||next.attachment_ids.some(id=>!state.records.some(r=>r.id===id&&r.kind==='asset'))))throw Error('附件不存在或不属于当前项目');
  if(next.protocolLinks!==undefined){
   if(!Array.isArray(next.protocolLinks)||next.protocolLinks.length>100)throw Error('方案关联过多');
   const checked=[];
   for(const link of next.protocolLinks){
    const history=await lab('history',{project_id,id:link.id}),source=history.revisions.find(r=>r.revision===link.revision&&r.payload.entryType==='protocol');
    if(!source)throw Error('实验方案版本不存在');
    checked.push({id:source.id,revision:source.revision,name:source.payload.name});
   }
   next.protocolLinks=checked;
  }
  if(typeof next.notes!=='string'||next.notes.length>100000)throw Error('实验正文最多 100000 字');
  if(!['planned','running','complete','failed','archived'].includes(next.status))throw Error('实验状态无效');
  const date=next.experimentDate;
  if(date===undefined||date===null||(typeof date==='string'&&!date.trim()))next.experimentDate='';
  else if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw Error('实验日期未知可留空；填写时请使用有效的 YYYY-MM-DD 日期');
  if(!Array.isArray(next.researchLinks)||next.researchLinks.length>100)throw Error('每条记录最多关联 100 项');
  const links=[];
  for(const link of next.researchLinks){
   if(link.kind==='literature'){
    links.push(await require('./notebook-evidence.cjs').validate(handlers,link,old?.payload?.researchLinks||[]));
   }else if(['data','figure','chat'].includes(link.kind)){
    if(research&&link.kind!=='chat'){
     const resource=await research.capture(project_id,link),src=resource.payload.source;
     links.push({kind:link.kind,chatId:src.chatId,id:src.id,title:resource.payload.name,resourceId:resource.id,...(src.artifactId?{artifactId:src.artifactId}:{})});
     continue;
    }
    const s=current(link.chatId);let item;
    if(link.kind!=='chat'){item=(await handlers.referenceIndex({id:s.id})).find(r=>r.id===link.id&&r.kind===link.kind);if(!item)throw Error('关联数据或图表已失效，请重新选择');}
    links.push({kind:link.kind,chatId:s.id,id:item?.id||s.id,title:item?.title||s.title,...(link.kind==='figure'?{artifactId:s.figures.find(f=>f.id===link.id)?.artifact?.id}: {})});
   }else throw Error('不支持的关联类型');
  }
  next.researchLinks=links;
  if(old?.payload.proposalSource)next.proposalSource=old.payload.proposalSource;
  if(old?.payload.draftSource==='codex')next.draftSource='codex';
  else delete next.draftSource;
  if(old?.payload.draftSource==='codex'&&old.payload.draftEvidence)next.draftEvidence=old.payload.draftEvidence;
  else delete next.draftEvidence;
  if(old?.state==='draft'&&(old.payload.proposalSource||old.payload.draftSource==='codex')&&!['planned','archived'].includes(next.status))throw Error('请先审核实验草稿，再记录执行状态');
  if(old&&expected_revision===old.revision&&require('node:util').isDeepStrictEqual(next,old.payload))return old;
  return lab('record',{kind:old?.kind||'experiment',project_id,id,expected_revision,payload:next,origin:'human',state:old?.state==='draft'?'draft':'confirmed'});
 };
 handlers.notebookAttach=async args=>{
  if(args.captureImage)await require('../figures/reference-style.cjs').readImage(args.path);
  return lab('notebook_attachment',args);
 };
 handlers.notebookCreateEvidenceRecord=async({requestID,project_id,newProjectName,name,link,experimentDate})=>{
  if(typeof name!=='string'||!name.trim()||name.length>300)throw Error('请输入新记录名称');
  if(newProjectName!==undefined&&(project_id||typeof newProjectName!=='string'||!newProjectName.trim()||newProjectName.length>300))throw Error('请输入新数据库名称');
  if(newProjectName===undefined&&!project_id)throw Error('请选择数据库');
  if(typeof experimentDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(experimentDate)||!Number.isFinite(Date.parse(experimentDate))||new Date(experimentDate).toISOString().slice(0,10)!==experimentDate)throw Error('实验日期无效');
  const evidence=await require('./notebook-evidence.cjs').validate(handlers,link);
  const payload={name:name.trim(),entryType:'entry',status:'planned',notes:'',experimentDate,researchLinks:[evidence]};
  const userCard=newRecordCard(getSettings());
  if(userCard)payload.userCard=userCard;
  return lab('notebook_create_evidence_record',{requestID,project_id,newProjectName,payload});
 };
 handlers.notebookAttachEvidence=async({project_id,id,expected_revision,link})=>{
  if(!Number.isInteger(expected_revision))throw Error('请重新读取实验记录版本');
  const state=await lab('state',{project_id}),r=state.records.find(x=>x.id===id&&['experiment','operation','test'].includes(x.kind));
  if(!r)throw Error('实验记录不存在或不属于当前项目');
  if(r.revision!==expected_revision)throw Error('实验记录版本冲突，请重新读取后关联');
  if(r.payload.entryType==='protocol'||r.payload.status==='archived')throw Error('记录已不可关联，请重新选择');
  const evidence=await require('./notebook-evidence.cjs').validate(handlers,{...link,kind:'literature'},r.payload.researchLinks||[]);
  if((r.payload.researchLinks||[]).some(x=>require('node:util').isDeepStrictEqual(x,evidence)))return r;
  const links=(r.payload.researchLinks||[]).filter(x=>x.id!==evidence.id);links.push(evidence);
  return handlers.notebookSave({project_id,id,expected_revision,payload:{researchLinks:links}});
 };
 handlers.notebookOpenChat=async({project_id,id})=>{
  const state=await lab('state',{project_id}),r=state.records.find(x=>x.id===id&&['experiment','operation','test'].includes(x.kind));if(!r)throw Error('实验记录不存在');
  const links=r.payload.researchLinks||[];const sources=[];for(const link of links.filter(x=>x.kind==='data')){if(research)sources.push(await research.capture(project_id,link));else{const refs=await handlers.referenceIndex({id:link.chatId});if(!refs.some(x=>x.id===link.id))throw Error('关联数据已失效，请先修正记录关联');}}
  const s=current((await createSession()).id);s.title=r.payload.name;s.titleSet=true;s.titleSource='manual';
  if(research)await research.bind(s,project_id);
  const databaseState=await handlers.notebookDatabaseState({project_id});
  const databaseLinks=databaseState.datasets.flatMap(d=>{
   const link=d.linkedRecords.find(l=>l.id===r.id);
   return link?[{datasetId:d.id,title:d.title,sha256:d.sha256,rows:d.rows,fields:d.fields,units:d.units,source:d.source,...(link.matchEvidence?{matchEvidence:link.matchEvidence}:{})}]:[];
  });
  s.experimentContext={structuredSchema:research?await research.schemaFor(r.payload.structuredExperiment):null,structuredExperiment:r.payload.structuredExperiment||null,databaseLinks,projectId:project_id,recordId:r.id,revision:r.revision,title:r.payload.name,status:r.payload.status,state:r.state,origin:r.origin,entryType:r.payload.entryType||'entry',notes:notebookNotes(r.payload),experimentDate:r.payload.experimentDate,protocolLinks:r.payload.protocolLinks||[],derivedFrom:r.payload.derivedFrom||null,links,notice:'User-recorded experimental context; links do not prove causal association. Snapshot at chat creation.'};
  if(research){for(const source of sources)research.attach(s,source);}else for(const link of links.filter(x=>x.kind==='data'))attachDataset(s,dataset(link.id));
  const projects=[...new Set(links.filter(x=>x.kind==='literature').map(x=>x.projectId))];if(projects.length===1){s.literatureProjectId=projects[0];s.literatureScopeOrigin='record';const all=await handlers.literatureProjects({includeArchived:true});s.literatureProjectName=all.projects.find(p=>p.id===projects[0])?.name||'关联文献';}
  await saveSessions();return publicSession(s);
 };
}
module.exports={install,newRecordCard};
