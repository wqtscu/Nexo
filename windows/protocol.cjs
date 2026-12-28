'use strict';
const {readFile,stat,realpath}=require('node:fs/promises');
const {createHash}=require('node:crypto');
const path=require('node:path');
const methods=new Set(require('./methods.json'));
const tableRoot=path.join(__dirname,'..','resources','studies');
const studies=()=>JSON.parse(require('node:fs').readFileSync(path.join(tableRoot,'index.json'),'utf8'));
const isFilePath=s=>typeof s==='string'&&path.isAbsolute(s)&&!s.includes('\0');
const allowedGateway=service=>service?.managedAvailable&&/^nexo-managed-[a-f0-9]{64}$/.test(service.credentialID)
 ?service.credentialID:'';
// The common dispatcher lets notebook jobs run while settings are edited.
// Keep the consented model and image mode stable for the whole request.
const changing=new WeakSet(),sending=new WeakMap();
async function dispatch(h,req,host){
 const save=['settingsSave','commercialSetChannel','commercialCredentialLoad','credentialsFileSave','credentialsFileReload'].includes(req.method);
 const send=(req.method==='literatureReadingPage'&&req.params?.translate===true)||['notebookSummarizeCapture','notebookSuggestProjectLinks'].includes(req.method)||(req.method==='marketDiscover'&&req.params?.localOnly===false);
 if(save && (sending.get(h)||changing.has(h)))throw Error('正在处理实验材料或设置，请稍后再修改模型配置');
 if(send && changing.has(h))throw Error('模型设置正在变更，请稍后重新确认');
 if(save)changing.add(h);
 if(send)sending.set(h,(sending.get(h)||0)+1);
 try{return await handle(h,req,host)}finally{
  if(send)sending.set(h,sending.get(h)-1);
  if(save)changing.delete(h);
 }
}
async function handle(h,req,host){
 const {method,id}=req,p=req.params??{};
 if(!id||id.length>160||typeof p!=='object'||Array.isArray(p))throw Error('无效的桌面请求');
 if(method==='credentialsSave'&&/^__host_key__:[a-f0-9]{32}$/i.test(id)){
  if(typeof p.apiKey!=='string'||!p.apiKey)throw Error('请填写临时密钥');
  await h.credentialsSave({provider:p.provider,apiKey:p.apiKey});return true;
 }
 if(method==='credentialsKeychainLoad'&&/^__host_key__:[a-f0-9]{32}$/i.test(id)){
  await h.credentialsKeychainLoad(p);return true;
 }
 if(/^__host_key__:[a-f0-9]{32}$/i.test(id)){
  if(method==='credentialsFileOpen'||method==='credentialsFileReload'){
   await h[method]({});return true;
  }
  if(method==='credentialsFileSave'){
   if(!require('../app/models/model-key-file.cjs').providers.includes(p.provider)||
      typeof p.apiKey!=='string'||(p.apiKey&&!/^[^\s\p{Cc}\p{Cf}]{12,300}$/u.test(p.apiKey))||
      (p.qwenRegion&&!['cn','intl'].includes(p.qwenRegion)))throw Error('无效的兼容密钥设置');
   await h.credentialsFileSave({provider:p.provider,apiKey:p.apiKey,qwenRegion:p.qwenRegion});return true;
  }
  if(method==='windows.managedID'||method==='commercialCredentialLoad'){
   const {commercial,networkMode}=await h.settingsGet({});
   const key=allowedGateway(commercial);
   if(method==='windows.managedID')return key;
   if(!key||key!==p.credentialID||typeof p.verify!=='boolean'||typeof p.token!=='string'||
      (p.token&&!/^nexo_[A-Za-z0-9_-]{32,240}$/.test(p.token))||
      (p.verify&&(!p.token||networkMode!=='cloud')))throw Error('请检查平台连接和联网权限');
   if(!p.token&&commercial.channel==='managed')await h.commercialSetChannel({channel:'byok'});
   await h.commercialCredentialLoad({token:p.token||null,verify:p.verify});return true;
  }
 }
 const connector=require('./connector.cjs');
 if(method==='windows.mcpCopy'&&/^__host_mcp__:[a-f0-9]{32}$/i.test(id))return connector.configuration(h,p);
 if(!methods.has(method)||id.startsWith('__host_')||Object.hasOwn(p,'apiKey'))throw Error('该操作未开放给桌面窗口');
 if(method==='commercialStatus'){
  const {commercial,networkMode}=await h.settingsGet({});
  if(p.confirmed!==true||networkMode!=='cloud'||!allowedGateway(commercial)||!commercial.connected)
   throw Error('请先启用云端模型联网并连接 Nexo 账户');
  try {
   const {account}=await h.commercialStatus({});
   if(!account)throw Error();
   const amount=n=>Number.isSafeInteger(n)&&n>=0?n:null;
   const models=Array.isArray(account.models)?account.models.filter(m=>commercial.modelIDs.includes(m?.model))
    .slice(0,commercial.modelIDs.length).map(m=>({model:m.model,inputTokens:amount(m.inputTokens),
     cachedTokens:amount(m.cachedTokens),outputTokens:amount(m.outputTokens),chargedMilliCredits:amount(m.chargedMilliCredits)})):[];
   return {remainingMilliCredits:amount(account.remainingMilliCredits),spentMilliCredits:amount(account.spentMilliCredits),
    heldMilliCredits:amount(account.heldMilliCredits),models};
  }catch{throw Error('无法读取平台用量，请稍后重试')}
 }
 if(method==='commercialSetChannel'){
  const {commercial,modelOptions}=await h.settingsGet({});
  if(p.confirmed!==true||!['byok','managed'].includes(p.channel)||
     (p.channel==='managed'&&(!allowedGateway(commercial)||!commercial.connected||!commercial.modelIDs.includes(p.model)))||
     !modelOptions.models.some(m=>m.provider!=='chatgpt'&&m.id===p.model&&!m.unavailable))throw Error('请确认要使用的连接和模型');
  await h.commercialSetChannel({channel:p.channel,model:p.model});return true;
 }
 if(method==='windows.workflowApp')return require('./workflow-app.cjs').preview(h,p,host);
 if(method==='chatSource'){
  // Resolve the stored citation at click time. Never accept or send a file path from/to the webview.
  const {id,messageId,sessionId,artifactId}=p;
  if(![id,messageId,sessionId].every(x=>typeof x==='string'&&x)||artifactId!==undefined&&(!artifactId||typeof artifactId!=='string'))throw Error('无效的聊天来源');
  const source=await h.chatSource({id,messageId,sessionId,artifactId});
  if(!artifactId&&source.id===sessionId)return {id:sessionId};
  if(!artifactId||!isFilePath(source.path)||path.extname(source.path).toLowerCase()!=='.pdf'||!host)throw Error('已保存的 PDF 不可用');
  return {revealed:await host('openPath',{path:source.path})===true};
 }
 if(method==='windows.refinementContext'||method==='attachRefinement')return require('./refinement.cjs').handle(h,method,p);
 if(method==='focusMode'||method==='inspectionView'){
  const key=method==='focusMode'?'mode':'kind';
  if(!p.id||!(key==='mode'?['chart','chat']:['methods','interpretation']).includes(p[key]))throw Error('请重新选择图形视图');
  return h[method]({id:p.id,[key]:p[key]});
 }
 if(['saveComposition','polishComposition'].includes(method)&&p.baseArtifactId){
  const s=await h.sessionGet({id:p.id});
  if(p.baseArtifactId!==s.artifact?.id||p.draft?.figure_id!==s.activeFigureId)throw Error('组图已变化，请重新打开');
  if(s.editLocks?.style)throw Error('组图样式已锁定，请先解锁');
 }
 if(method==='marketMCPConfig'){
  if(p.confirmed!==true)throw Error('请确认显示工作流连接配置');
  const {toml}=await h.marketMCPConfig({});
  return {toml};
 }
 if(method==='purgeTrash'){
  if(p.confirmed!==true||!Array.isArray(p.ids)||!p.ids.length||p.ids.length>1000||p.ids.some(x=>typeof x!=='string'||!x||x.length>128)||new Set(p.ids).size!==p.ids.length)throw Error('请确认永久删除的聊天');
  return h.purgeTrash({confirmed:true,ids:p.ids});
 }
 if(method==='usageReset'){
  const {usage}=await h.settingsGet({});
  if(p.confirmed!==true||!Number.isSafeInteger(p.requests)||p.requests!==usage.requests||p.at!==(usage.last?.at??null))throw Error('用量已更新，请刷新并重新确认');
  return h.usageReset({});
 }
 if(method==='bootstrap'){
  const boot=await h.bootstrap(p);
  const language=boot.settings?.preferences?.language;
  const locale=language&&language!=='zh-Hans'&&language!==p.currentLanguage?require('../shared/locales/ui.json')[language]:undefined;
  return {...boot,locale,windowsMcpActive:(await connector.handle(h,'windows.mcpStatus',{})).active};
 }
 if(method.startsWith('notebookBattery'))return require('./battery.cjs').handle(h,method,p);
 if(method==='projectVisibility'&&p.action==='delete'&&p.confirmed!==true)throw Error('请先确认将项目聊天移入回收站');
 if(method==='projectDetach'&&p.confirmed!==true)throw Error('请先确认解除当前聊天的文件夹关联');
 if(method==='projectFiles'){
  const {id,query='',offset=0}=p
  if(!id||typeof query!=='string'||query.length>120||!Number.isSafeInteger(offset)||offset<0)throw Error('请重新选择聊天和文件');
  const {files,nextOffset}=await h.projectFiles({id,query,offset});
  return {files:files.map(({path})=>({path})),nextOffset};
 }
 if(method==='projectFolderFilePreview')return require('./project-preview.cjs').preview(h,p);
 if(method.startsWith('windows.pdfEdition'))return require('./translated-pdf.cjs').handle(h,method,p,host);
 if(method.startsWith('windows.pdf'))return require('./pdf.cjs').handle(h,method,p);
 if(method==='literatureClearQuestionHistory'&&p.confirmed!==true)throw Error('请先确认清除当前文献的问答记录');
 if(method==='notebookDatabaseReparse'){
  const {project_id,dataset_id,revision,sha256,header_mode}=p;
  if(!project_id||!dataset_id||!Number.isSafeInteger(revision)||!(/^[a-f0-9]{64}$/i.test(sha256))||
     !['none','labels'].includes(header_mode))throw Error('请核对表格版本和首行设置');
  return h.notebookDatabaseReparse({project_id,dataset_id,revision,sha256,header_mode});
 }
 if(method==='literatureSource'||method==='literatureCitation'){
  const {path:original,...source}=await h[method](p);
  return {...source,hasPDF:!!original};
 }
 if(['librarySourcePreview','librarySourceItems','librarySourceClose','librarySourceImport','literatureAttachPDF','windows.libraryReview'].includes(method))return require('./library-source.cjs').handle(h,method,p);
 if(method==='windows.addRecording')return require('./audio.cjs').addRecording(h,p);
 if(method==='windows.cancelTranscription')return require('./audio.cjs').cancel(h,p);
 if(method==='notebookTranscribeLocal')return require('./audio.cjs').transcribe(h,p);
 if(method==='notebookSave'&&p.payload&&Object.hasOwn(p.payload,'transcripts'))throw Error('转写原文仅可由本地转写任务保存');
 if(method==='labSpeechState')return require('./speech.cjs').status();
 if(method==='voiceBegin'||method==='voiceFinish')return require('./speech.cjs').chat(h,method,p);
 if(['notebookCreateEvidenceRecord','notebookAttachEvidence'].includes(method)&&p.confirmed!==true)throw Error('请确认保存原文证据的目标');
 if(method==='notebookAttach'){
  if(!isFilePath(p.path)||!p.project_id||!p.id||!Number.isSafeInteger(p.expected_revision)||
     (p.captureImage&&p.captureTextFile)||[p.captureImage,p.captureTextFile].some(x=>x!==undefined&&typeof x!=='boolean'))throw Error('请为当前记录选择一个本地附件');
  return require('./capture.cjs').attach(h,p);
 }
 if(method==='labOpenRecordAsset'||method==='windows.readCaptureText')return require('./capture.cjs').asset(h,p,method==='windows.readCaptureText');
 if(method==='notebookSummarizeCapture'){
  if(p.confirmed!==true)throw Error('请确认发送实验记录的范围');
  const settings=await h.settingsGet({});
  if(settings.networkMode!=='cloud')throw Error('当前为本地模式，未发送任何实验材料');
  const model=settings.modelOptions.models.find(x=>x.id===settings.model);
  if(!model||p.expectedModel!==model.id||p.expectedVision!==(model.vision===true))throw Error('当前模型或图片处理方式已改变，请重新确认');
  await require('./capture.cjs').writable(h,p);
 }
 if(method==='notebookDelete'){
  if(!p.project_id||p.confirmed!==true)throw Error('请确认要移入回收站的实验记录');
  const {records}=await h.notebookState({project_id:p.project_id});
  if(!records.some(r=>r.id===p.id&&['operation','experiment','test'].includes(r.kind)))throw Error('仅可将当前项目的实验记录移入回收站');
 }
 if(method==='literatureProjectArchive'&&(typeof p.archived!=='boolean'||p.confirmed!==true))throw Error('请确认文献集合的归档或恢复');
 if(method==='clearMessages'&&p.confirmed===true){
  const s=await h.sessionGet({id:p.id});
  if(s.workflowArtifactFocus)await h.marketFocusResult({id:p.id,referenceId:''});
 }
 if(method==='applyTemplateRecommendation'){
  const s=await h.sessionGet({id:p.id});
  if(s.marketAgent||s.agentPermission==='read_only'||s.pendingApproval||s.workflowArtifactFocus)throw Error('请在可编辑的普通聊天应用图形建议');
  if(!Array.isArray(p.datasetIds)||JSON.stringify(p.datasetIds)!==JSON.stringify((s.datasets||[]).map(d=>d.id)))throw Error('数据已变化，请重新选择模板');
  if(!p.datasetIds.length&&(s.messages?.length||s.artifact))throw Error('请在空白聊天中使用示例');
 }
 if(connector.handles(method))return connector.handle(h,method,p);
 if(method==='researchComparisonEvidence'){
  async function check(){
   if(p.expected_revision===undefined)return;
   const table=await h.researchComparisonList({project_id:p.project_id});
   if(!Number.isSafeInteger(p.expected_revision)||p.expected_revision!==table.revision||!table.rows.some(row=>row.id===p.id))throw Error('对照表已变化，请刷新后重新取证');
  }
  await check();
  const {path:localPath,...evidence}=await h.researchComparisonEvidence(p);
  await check();
  return evidence;
 }
 if(method==='notebookStructuredExport')return require('./features.cjs').pack(h,p);
 if(['deleteFigure','clearMessages','researchComparisonRemove'].includes(method)&&p.confirmed!==true)throw Error('请先确认移除内容');
 if((method==='literatureReferenceTrail'&&p.queryPublic===true)||method==='literatureFetchFullText'){
  if(p.confirmed!==true)throw Error('请先确认联网查询文献信息。');
  const settings=await h.settingsGet({});
  if(settings.networkMode!=='cloud'&&settings.literatureOnline!==true)throw Error('请先启用文献联网。');
 }
 if(method==='marketDiscover'){
  const {localOnly,instruction,previous}=p;
  if(typeof instruction!=='string'||!instruction.trim()||instruction.length>2000||typeof localOnly!=='boolean'||
     (previous!==undefined&&(typeof previous!=='string'||previous.length>1500)))throw Error('请核对推荐问题长度和推荐方式。');
  if(!localOnly){
   if(p.confirmed!==true)throw Error('请先确认发送问题和候选工具信息。');
   const settings=await h.settingsGet({});
   if(settings.networkMode!=='cloud')throw Error('当前为本地模式，不能联网推荐。');
   if(!p.expectedModel||p.expectedModel!==settings.model)throw Error('当前模型已改变，请重新确认。');
  }
  return h.marketDiscover({localOnly,instruction,previous});
 }
 if(method==='marketCreate'&&p.confirmed!==true)throw Error('请先确认将已发布工作流创建为本地扩展。');
 if(method==='marketInspectFile')return require('./extensions.cjs').inspect(h,p);
 if(method==='marketParticlePreview')return h.marketParticlePreview({id:p.id,messageId:p.messageId});
 if(method==='marketConfigureModel'&&p.files!==undefined&&(!p.files||typeof p.files!=='object'||Array.isArray(p.files)||!Object.values(p.files).every(isFilePath)))throw Error('请选择本机权重文件');
 if(method==='attachWorkflowChatFiles'&&p.files===undefined&&(!Array.isArray(p.paths)||p.paths.length<1||p.paths.length>100||!p.paths.every(isFilePath)))throw Error('请重新选择工具输入文件');
 if(method==='literatureReadingPage'&&p.prepare)throw Error('请从当前页开始翻译');
 if((method==='literatureReadingPage'&&p.translate)||method==='literatureAskReader'||(method==='literatureAlignSelection'&&p.allowModel!==false)||['notebookSuggestProjectLinks','recommendTemplates','applyTemplateRecommendation','literatureExtractMethods','polishComposition','teamSuggestConfig','draftPlotSkill','analyzeReferenceStyle'].includes(method)){
  if(p.confirmed!==true)throw Error('发送内容前请确认范围');
  const settings=await h.settingsGet({});
  if(settings.networkMode!=='cloud')throw Error('模型处于本地模式，请先在设置中启用云端模型。');
  if(method==='literatureReadingPage'&&('expectedModel' in p||'expectedAccount' in p)&&
     (p.expectedModel!==settings.model||p.expectedAccount!==(settings.chatGPT?.activeID||'')))throw Error('当前模型或账户已改变，请重新确认。');
 }
 if(method==='notebookSuggestProjectLinks')await require('./capture.cjs').writable(h,p,true);
 if(method==='windows.exportAgent')return require('./extensions.cjs').pack(h,p);
 if(method==='windows.importAgent')return require('./extensions.cjs').install(h,p);
 if(method==='marketEditAgent'&&p.path!==undefined)throw Error('请先安装再编辑扩展');
 if(method==='marketAuthor'&&p.trialPaths!==undefined)throw Error('请在草稿中使用内置样例');
 if(method==='chatGPTLogin'&&p.consent!==true)throw Error('连接 ChatGPT 需要先确认登录授权');
 if(method==='editConfig'&&(!p.patch||typeof p.patch!=='object'||Array.isArray(p.patch)||Object.keys(p.patch).some(k=>!['style','template'].includes(k))))throw Error('只可编辑图形样式和模板');
 if(method==='windows.studies')return studies();
 if(method==='windows.runStudy'){
  const study=studies().items.find(x=>x.key===p.studyKey);
  if(!study||!study.cases.some(c=>c.metric===p.analysis))throw Error('请选择当前学科的研究问题');
  const s=await h.sessionGet({id:p.id});
  if(s.marketAgent?.ref.id!==study.id||!s.marketAgent.official)throw Error('请先打开与数据配套的扩展');
  const file=path.join(tableRoot,study.key,'data.csv');
  if(createHash('sha256').update(await readFile(file)).digest('hex')!==study.sha256)throw Error('论文数据校验失败，请重新解压应用');
  return h.marketRun({id:p.id,inputs:{analysis:p.analysis},files:{file}});
 }
 if(method==='windows.templateImage'||method==='selectTemplate'){
  const cards=JSON.parse(await readFile(path.join(__dirname,'..','resources','template-catalog.json'),'utf8')).items;
  const card=cards.find(item=>item.id===p.cardId);
  if(!card?.recipe||p.path!==undefined||!(/^[a-z0-9_]+\.png$/.test(card.thumbnail)))throw Error('请从内置图形模板中选择');
  if(method==='selectTemplate'){
   const s=await h.sessionGet({id:p.id});
   if(s.agentPermission==='read_only'||s.artifact||s.datasets?.length||s.messages?.length||s.marketAgent)throw Error('请在空白聊天中使用示例');
   return h.selectTemplate({id:p.id,cardId:card.id,template:card.template,plotType:card.plotType});
  }
  const folder=path.join(__dirname,'..','resources','gallery');
  const file=path.join(folder,card.thumbnail);
  if((await stat(file)).size>4*1024**2)throw Error('模板预览过大');
  const image=await readFile(file);
  if(image.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('模板图像无效');
  return {base64:image.toString('base64'),mime:'image/png'};
 }
 if(method==='windows.figure'){
  const session=await h.sessionGet({id:p.id});
  let source=session.artifact?.png;
  if(p.path!==undefined||[p.datasetId,p.panelKey,p.figureId??p.artifactId,p.referenceKind,p.draftId].filter(x=>x!==undefined).length>1)throw Error('预览只接受工作区内的单个图像标识');
  if(p.draftId!==undefined){
   const draft=(await h.referenceStyleState({id:p.id})).drafts.find(d=>d.draftId===p.draftId);
   const preview=draft?.preview;
   if(!preview?.temporary||!/^[a-f0-9-]{36}$/i.test(preview.previewId)||!process.env.VOLTF_NATIVE_DATA||
      preview.artifactId!==session.artifact?.id)throw Error('图形已变化或预览已过期');
   const root=await realpath(process.env.VOLTF_NATIVE_DATA);
   const expected=path.join(root,'cache','reference-style-previews',preview.previewId,'artifact','figure.png');
   if(!preview.png||await realpath(preview.png)!==expected)throw Error('预览路径不匹配');
   source=expected;
  }else if(p.referenceKind!==undefined){
   const ref=(await h.styleReferenceLibrary({})).items.find(item=>item.kind===p.referenceKind)?.reference;
   if(!ref||!/^[a-f0-9]{64}$/i.test(ref.sha256)||!process.env.VOLTF_NATIVE_DATA)throw Error('参考图不存在');
   const root=await realpath(process.env.VOLTF_NATIVE_DATA);
   const expected=path.join(root,'style-library',ref.sha256,ref.mime==='image/jpeg'?'reference.jpg':'reference.png');
   if(!ref.preview||await realpath(ref.preview)!==expected)throw Error('参考图路径不匹配');
   const image=await require('../app/figures/reference-style.cjs').readImage(expected);
   if(image.sha256!==ref.sha256||image.mime!==ref.mime||image.bytes.length!==ref.bytes)throw Error('参考图校验失败');
   return {base64:image.bytes.toString('base64'),mime:image.mime};
  }else if(p.panelKey!==undefined){
   if(typeof p.panelKey!=='string'||!p.panelKey)throw Error('请指定面板');
   source=(await h.compositionEditor({id:p.id})).items.find(x=>x.key===p.panelKey)?.preview;
  }else if(p.datasetId!==undefined){
   if(typeof p.datasetId!=='string'||!p.datasetId)throw Error('请指定图片');
   const ref=(await h.referenceIndex({id:p.id})).find(x=>x.id===p.datasetId&&x.kind==='image');
   if(!ref)throw Error('图片不属于当前聊天');
   const saved=(await h.referenceStyleState({id:p.id})).references.find(x=>x.referenceId===ref.id);
   if(saved){
    if(!/^[a-f0-9-]{36}$/i.test(ref.id)||!/^[a-f0-9-]{36}$/i.test(p.id)||!process.env.VOLTF_NATIVE_DATA)throw Error('聊天图片标识无效');
    const root=await require('node:fs/promises').realpath(process.env.VOLTF_NATIVE_DATA);
    const expected=path.join(root,'reference-styles',p.id,ref.id,saved.mime==='image/jpeg'?'reference.jpg':'reference.png');
    if(!saved.preview||saved.preview!==ref.thumbnail||await require('node:fs/promises').realpath(saved.preview)!==expected)throw Error('聊天图片路径不匹配');
    const image=await require('../app/figures/reference-style.cjs').readImage(expected);
    if(image.sha256!==saved.sha256||image.mime!==saved.mime||image.bytes.length!==saved.bytes)throw Error('图片已修改，请重新添加');
    return {base64:image.bytes.toString('base64'),mime:image.mime};
   }
   // The shared service resolves a micrograph only when this chat owns the dataset.
   const preview=await h.dataPreview({id:p.id,datasetId:ref.id,offset:0});
   if(!preview.image||preview.image!==ref.thumbnail||path.basename(preview.image)!=='preview.png')throw Error('显微图预览不匹配');
   source=preview.image;
  }else if(p.figureId!==undefined||p.artifactId!==undefined){
   const figure=session.figures.find(x=>x.id===p.figureId);
   source=figure?.versions.find(x=>x.id===(p.artifactId??figure.selectedVersionId))?.thumbnail;
  }
  if(!source||!path.isAbsolute(source)||!source.toLowerCase().endsWith('.png')||(await stat(source)).size>18*1024**2)throw Error('当前图像无法预览');
  const image=await readFile(source);
  if(image.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('图像格式错误');
  return {base64:image.toString('base64'),mime:'image/png'};
 }
 if(method==='notebookWorkbookPreview'&&(!isFilePath(p.path)||path.extname(p.path).toLowerCase()!=='.xlsx'))throw Error('请选择 Excel 工作簿');
 if(method==='marketPreviewDraft'){
  if(p.paths!==undefined&&(!Array.isArray(p.paths)||p.paths.length>100||!p.paths.every(isFilePath)))throw Error('请重新选择试跑文件');
  if(p.files!==undefined&&(!p.files||typeof p.files!=='object'||Array.isArray(p.files)||!Object.values(p.files).every(isFilePath)))throw Error('请重新选择试跑文件');
 }
 if(method==='marketInstall'&&p.path!==undefined)throw Error('仅可安装已验证的内置扩展');
 if(method==='settingsSave'&&p.networkMode==='cloud'&&p.cloudConsentVersion!==1)throw Error('启用云端推理前须确认发送范围');
 if(!Object.hasOwn(h,method))throw Error('当前版本不支持这项操作');
 return h[method](p);
}
function shutdown(){require('./speech.cjs').shutdown();require('./translated-pdf.cjs').shutdown()}
module.exports={dispatch,shutdown};
