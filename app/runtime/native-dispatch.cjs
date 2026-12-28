'use strict';
// Reading/navigating must not sit behind a model request. Mutations still retain
// their serialization and an active conversation cannot be edited concurrently.
const READ=new Set(['commercialStatus','backgroundStatus','backgroundState','researchProjects','researchRecordVersion','researchReadResult','researchRecordResults','researchResources','researchBacklinks','researchQueryRecords','researchReadRecord','notebookState','notebookHistory','bootstrap','sessionGet','referenceIndex','workbenchState','plotSkills','settingsGet','prepareImportPaths','researchCatalog','folderProjects','projectFolderFiles','projectFiles','figureSnapshot','dataPreview','readPlotCode','contextStatus','health','providerReachability','literatureProjects','literatureDocuments','literatureSearch','literatureSource','literatureCitation','literatureJob','librarySourcePreview','librarySourceItems']);
const RESEARCH=new Set(['researchProjectConfigure','researchBindChat','researchCreateChat','researchRetain','researchOpenResource','researchLoadRecordData']);
const CONTROL=new Set(['supplementChat','importChatImage','importReferenceStyleImage','backgroundStart','backgroundStop','backgroundStartSession','backgroundStopSession','backgroundCreateTask','backgroundUpsertTask','backgroundPauseTask','backgroundResumeTask','backgroundRunNow','backgroundCancelRun','backgroundMarkInboxRead','cancelChat','labCancel','agentApproval','literatureJobCancel','literatureImport','literatureJobResume','literatureFetchFullText','literatureFetchCancel','literatureAttachPDF','literatureReindex','librarySourceImport','librarySourceClose']);
// Library reads and its independently serialized jobs remain available during chat generation.
for(const method of ['literatureFolders','literatureAnalytics','literaturePaperRelations','literatureCollectionMap','literatureReadingPage','literatureAlignSelection','literatureAskReader','literatureQuestionHistory','literatureReferenceTrail','literatureBatchStatus'])READ.add(method);
for(const method of ['literatureBatchStart','literatureBatchResume','literatureBatchCancel','literatureSaveReference'])CONTROL.add(method);
for(const method of ['nexoMcpScopes','nexoMcpStart','nexoMcpStop'])CONTROL.add(method);
for(const method of ['marketList','marketVisual','marketInspectFile','marketWorkflows','marketExport','marketExportResult','marketResultDestinations','marketPreviewDraft','marketResultPreview','marketParticlePreview'])READ.add(method);
// Capture tokens own their work. Cancellation must run while a transcription is in progress.
READ.add('marketToolPreferences');
READ.add('marketImageLocation');
READ.add('windows.workflowApp');
READ.add('marketModelConfiguration');
READ.add('marketMethodPreview');
READ.add('researchOutputLibrary');
READ.add('marketInputEvidence');
for(const method of ['voiceBegin','voiceFinish'])CONTROL.add(method);
// The Agent opens this window before its chat turn finishes. Its queue already
// serializes mutations internally; it must remain operable during that turn.
READ.add('projectFolderFilePreview');
READ.add('chatSearch');
READ.add('chatSource');
function createDispatcher(){
 let queue=Promise.resolve(),globalMutation=false;const active=new Set(),jobs=new Set();
 function submit(req,run){
  if(!req||typeof req.method!=='string')return Promise.reject(Error('协议消息格式无效'));
  const method=req.method,id=req.params?.id;
  // Opening the dedicated Dots thread only looks it up or creates a new
  // independent chat. Never bypass the lock for edits to an active chat.
  const browsing=method==='researchSpace'&&req.params?.remote!==true&&
   ['localIntent','dotThread','dotCount','dots','board','spaces','history','entries','sources','inspect','progress','review'].includes(req.params?.action);
  const execute=async()=>{
   if(browsing||method.startsWith('notebook')||RESEARCH.has(method)||READ.has(method)||CONTROL.has(method)||['createSession','marketStart','focusMode'].includes(method))return run();
   if(id&&active.has(id))throw Error('该聊天正在处理任务，仍可浏览和查看已保存结果；请完成或停止后再修改。');
   if(globalMutation||!id&&active.size)throw Error('任务进行中，暂不能更改全局配置；仍可切换聊天和浏览文献。');
   if(id)active.add(id);else globalMutation=true;
   try{return await run()}finally{if(id)active.delete(id);else globalMutation=false}
  };
  const parallel=browsing||READ.has(method)||CONTROL.has(method)||['chat','marketRun','createSession','marketStart','focusMode'].includes(method);
  const task=parallel?execute():queue.then(execute,execute);
  if(!parallel)queue=task.catch(()=>{});
  jobs.add(task);task.then(()=>jobs.delete(task),()=>jobs.delete(task));return task;
 }
 return {submit,drain:()=>Promise.allSettled([...jobs])};
}
module.exports={createDispatcher};
