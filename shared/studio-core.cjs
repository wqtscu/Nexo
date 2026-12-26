// Shared headless application core. This file contains no UI runtime imports.
// The SwiftUI host supplies dialogs, file opening and progress events.
function createStudio(options){
const fs=require('node:fs/promises');const path=require('node:path');const crypto=require('node:crypto');
const {callDeepSeek,setUsageReporter}=require('../app/models/services.cjs');
const {managed,sha256File,copyDataset,recoverEntries}=require('../app/data/storage.cjs');
const lifecycle=require('../app/workspace/session-lifecycle.cjs');
const figures=require('../app/figures/figures.cjs');const preferences=require('../app/workspace/preferences.cjs');const usage=require('../app/models/usage.cjs');const pendingCleanup=new Set();
const {MediaStore,compactLegacy}=require('../app/figures/media-store.cjs');const media=new MediaStore();
const platform=require('../app/runtime/platform.cjs');
const defaultConfig=require('../resources/config-contract.json').default;
const {catalog:modelOptions,validateOptions,savedOptions,withReasoning,modelInfo,providerFor,chatGPTProvider}=require('../app/models/model-options.cjs');
const runtimePaths=platform.resolveRuntimePaths({projectRoot:options.projectRoot});
const storeBuild=options.storeBuild===true;
let root=options.dataRoot,authRoot=options.dataRoot,trash=[],settings={model:'deepseek-flash'},sessions=[],datasets=new Map(),activeCalls=new Map();
let managedToken = null;
const gateway = require('../app/commercial/gateway-client.cjs').createGatewayClient(options.managedGatewayURL,()=>managedToken);
const commercial=require('../app/commercial/access.cjs').createAccess({adapter:options.commercialAdapter || gateway,getSettings:()=>settings,saveSettings:()=>json(path.join(authRoot,'settings.json'),settings),activeCalls,storeBuild});
if(storeBuild)settings.networkMode='offline';
const canFetchLiterature=()=>settings.networkMode!=='offline'||settings.literatureOnline===true;
const keyFile=require('../app/models/model-key-file.cjs').create(options.keyFilePath||path.join(authRoot,'model-keys.json'));
const providerReachability=require('../app/models/provider-reachability.cjs').createProviderReachability({getConfig:()=>{
 const file=keyFile.status();
 return {networkMode:settings.networkMode,providerSharksEnabled:preferences.read(settings.preferences).providerSharksEnabled,qwenRegion:(file.configuredProviders.includes('qwen')?file.qwenRegion:undefined)||settings.qwenRegion||'cn'};
}});
const sessionKeys=new Map(),keychainKeys=new Map();const wb=require('../app/figures/workbench.cjs'),stateFile=require('../app/workspace/atomic-state.cjs');let recoveryNotice='';
const initialized=Promise.resolve();
const permissions=require('../app/agent/agent-permissions.cjs');
const approvalBroker=permissions.createBroker({emit:(e,d)=>options.emit(e,d),save:()=>saveSessions()});
const dialog={showOpenDialog:async(_window,spec)=>options.dialog(spec)};
const shell={openPath:async file=>options.openPath(file),openExternal:async url=>options.openExternal(url)};
const chatGPT=require('../app/models/chatgpt-account.cjs').createChatGPTAccount({
 file:path.join(authRoot,'credentials-chatgpt.json'),openBrowser:shell.openExternal,online:()=>settings.networkMode!=='offline',
 ...options.chatGPTAccount,
});
const window={webContents:{send:(event,data)=>options.emit(event,data)}};
media.url=file=>path.resolve(file);
const exposeArtifact=media.artifact.bind(media);
media.artifact=a=>{if(!a)return null;const value=exposeArtifact(a);return {id:a.id,out:a.out,png:value.png,preview:value.preview,svg:value.svg,versionNumber:a.versionNumber,rows:a.rows,warnings:a.warnings,createdAt:a.createdAt};};
const RESEARCH_STYLES={paper:{width_mm:118,height_mm:88,font_pt:9,palette_colors:['#526DCE','#D58450','#4F9F8B'],show_top:false,show_right:false,grid:false},wide:{width_mm:180,height_mm:100,font_pt:10,palette_colors:['#526DCE','#D58450','#4F9F8B'],show_top:false,show_right:false,grid:false},clean:{width_mm:130,height_mm:92,font_pt:10,palette_colors:['#3F7F78','#D59C49','#8C73B0'],show_top:false,show_right:false,grid:true,grid_alpha:.15}};
const progress=(id,phase,text)=>window?.webContents.send('studio:progress',{id,phase,text});
const uuid=()=>crypto.randomUUID();const writes=new Map();
function json(file,object){const bytes=JSON.stringify(object),previous=writes.get(file)||Promise.resolve();const next=previous.catch(()=>{}).then(async()=>{if(['sessions.json','trash.json'].includes(path.basename(file))){await stateFile.writeState(file,bytes);return;}const temp=file+'.'+uuid()+'.tmp';try{await fs.writeFile(temp,bytes,{mode:0o600});await fs.rename(temp,file)}finally{await fs.rm(temp,{force:true})}});writes.set(file,next);next.finally(()=>{if(writes.get(file)===next)writes.delete(file)}).catch(()=>{});return next;}
const resources=()=>runtimePaths.assetsDir;
async function saveSessions(){
 for(const s of sessions)figures.sync(s);
 let archiveFailure=false;
 for(const s of sessions)try{await research.persistAssets(s);delete s.researchRetentionIssue}catch(error){archiveFailure=true;s.researchRetentionIssue='资料尚未完整归入项目，聊天和文件已保留：'+error.message;}
 await json(path.join(root,'sessions.json'),sessions.map(lifecycle.pack));
 await userMemory.observe(sessions);
 if(archiveFailure||!research.cleanupSafe())return; // Never prune artifacts while project references cannot be fully verified.
 const live=new Set([...sessions,...trash].flatMap(s=>[s.artifact,...(s.versions||[]),...[...(s.figures||[]),...(s.deletedFigures||[])].flatMap(f=>[f.artifact,...(f.versions||[])])]).filter(Boolean).map(a=>a.out));
 for(const snapshot of research.retained())if(snapshot.figure?.artifact?.out)live.add(snapshot.figure.artifact.out);
 for(const out of [...pendingCleanup]){if(!live.has(out)&&path.resolve(out).startsWith(path.join(root,'projects')+path.sep)){await fs.rm(out,{recursive:true,force:true});pendingCleanup.delete(out)}}
}
function makeSession(){const s={id:uuid(),title:'新聊天',titleSource:'placeholder',focusMode:'chat',researchMode:true,agentMode:true,agentPermission:'workspace',createdAt:Date.now(),template:'nature_compact',config:lifecycle.initialConfig(),datasetId:null,messages:[],versions:[],artifact:null};figures.ensure(s);return s}
function current(id){const s=sessions.find(x=>x.id===id);if(!s)throw new Error('项目不存在');return s}
function dataset(id){const d=datasets.get(id);if(!d)throw new Error('请先导入或选择数据');return d}
async function engine(request,signal){
 const plan=await platform.workerLaunch({paths:runtimePaths,dataRoot:root});
 if(request.action==='lab'&&process.env.NEXO_SAMPLE_LABEL_HOST&&path.isAbsolute(process.env.NEXO_SAMPLE_LABEL_HOST))
  plan.options.env.NEXO_SAMPLE_LABEL_HOST=process.env.NEXO_SAMPLE_LABEL_HOST;
 const budget=request.action==='lab'&&request.method?.startsWith('battery_')?{timeoutMs:120000,maxRssBytes:1536*1024**2}:undefined;
 return require('../app/runtime/worker-client.cjs').runWorker(plan,request,signal,['bundle','images'].includes(request.action)?{waitForExitOnStop:true}:budget);
}
async function loadDataset(file){const info=await engine({action:'inspect',path:file});const id=uuid();const value={...info,id};datasets.set(id,value);return value}
function publicDataset(d){if(!d)return null;const {path:_,metadata:__,...safe}=d;return safe}
const history=require('../app/workspace/chat-history.cjs');
let historyPageSize=0;
function publicSession(s,windowOptions){figures.ensure(s);figures.sync(s);const {lastLearnedTask,lessonDraft,lessonIndex,localTask,datasetPath,metadataPath,datasetEntries,agentFolders,pendingResearchAssets,databaseContextState,workflowAttachments,teamCheckpoint,taskCheckpoint,figures:items,deletedFigures:deleted,...safe}=s;
 if(s.agentRun?.canResume&&!require('../app/agent/task-checkpoint.cjs').canResume(s)){
  safe.agentRun={...s.agentRun,canResume:false};
 }
 const page=history.page(s.messages||[],historyPageSize,windowOptions);
 if(historyPageSize)delete safe.contextMemory;
 const messages=page.messages.map(m=>{
  if(!m.historyAnchor)return m;
  const {historyAnchor,...visible}=m;
  return {...visible,referenceIds:historyAnchor.references||[]};
 });
 return {...safe,historyPage:page.historyPage,messages:require('../app/figures/conversation-gallery.cjs').project(messages,items),agentMode:true,agentPermission:permissions.profile(s),permissionProfiles:permissions.PROFILES,contextUsage:sessionContextStatus(s),agentFolders:(agentFolders||[]).map(({id,name})=>({id,name})),artifact:media.artifact(s.artifact),versions:s.versions.map(a=>({id:a.id,versionNumber:a.versionNumber,createdAt:a.createdAt})),deletedFigures:(deleted||[]).map(f=>({id:f.id,title:f.title,deletedAt:f.deletedAt,versions:f.versions?.length||0})),figures:items.map(f=>({id:f.id,title:f.title,plotType:f.config.plot_type,selectedVersionId:f.artifact?.id,versions:f.versions.map(a=>({id:a.id,versionNumber:a.versionNumber,createdAt:a.createdAt,pdfPages:a.pdfPages,thumbnail:media.thumbnail(a)})),thumbnail:media.thumbnail(f.artifact),hasArtifact:!!f.artifact})),dataWarnings:(datasetEntries||[]).filter(e=>e.unavailable).map(e=>e.unavailable),dataset:publicDataset(datasets.get(s.datasetId)),datasets:(datasetEntries||[]).map(e=>publicDataset(datasets.get(e.id))).filter(Boolean)}}
function credential(provider){
 const file=keyFile.status();
 const temporary=sessionKeys.get(provider);
 if(temporary)return {apiKey:temporary,region:provider==='qwen'&&file.configuredProviders.includes(provider)?file.qwenRegion:undefined};
 if(file.configuredProviders.includes(provider))return keyFile.get(provider);
 const saved=keychainKeys.get(provider);
 if(saved)return {apiKey:saved};
 return keyFile.get(provider)||{apiKey:undefined};
}
function getKey(model=settings.model){
 if(!modelInfo(model))throw Error('未知模型');
 if(settings.networkMode==='offline')throw Object.assign(Error('当前为离线模式，未发送模型请求'),{code:'OFFLINE_BLOCKED'});
 const provider=providerFor(model),options={provider,networkMode:settings.networkMode||'cloud',language:preferences.read(settings.preferences).language};
 if(provider===chatGPTProvider.id)return {...options,billingChannel:'chatgpt',...chatGPT.credential(model)};
 const managed= commercial.authorization(model);if(managed)return {...managed,...options};
 const stored=credential(provider),apiKey=stored.apiKey;if(!apiKey)throw Error('请在设置中配置当前模型服务商的 API Key');
 return {...options,apiKey,billingChannel:'byok',region:stored.region||settings.qwenRegion||'cn'};
}
function publicSettings(){
 const file=keyFile.status(),configuredProviders=[...new Set([...sessionKeys.keys(),...file.configuredProviders,...keychainKeys.keys()])];
 const credentialSources=Object.fromEntries(configuredProviders.map(provider=>[provider,sessionKeys.has(provider)?'temporary':file.configuredProviders.includes(provider)?'file':'keychain']));
 const subscriptionModels=chatGPT.availableModels(),selected=modelInfo(settings.model),isSubscription=selected?.provider===chatGPTProvider.id;
 const subscriptionReady=subscriptionModels.some(item=>item.id===settings.model);
 const inactiveSelection=isSubscription&&!subscriptionReady ? [{...selected,unavailable:true}] : [];
 if(subscriptionModels.length){configuredProviders.push(chatGPTProvider.id);credentialSources[chatGPTProvider.id]='chatgpt';}
 return {...savedOptions(settings),commercial:commercial.summary(),researchProfile:settings.researchProfile||null,networkMode:settings.networkMode||'cloud',literatureOnline:canFetchLiterature(),
  modelOptions:{...modelOptions,providers:[...modelOptions.providers,chatGPTProvider],models:[...modelOptions.models,...subscriptionModels,...inactiveSelection]},chatGPT:chatGPT.status(),
  hasApiKey:isSubscription?subscriptionReady:commercial.summary().channel==="managed"?commercial.summary().connected:configuredProviders.includes(providerFor(settings.model)),configuredProviders,credentialSources,sessionCredentialProviders:[...sessionKeys.keys()],keyFile:file,qwenRegion:(file.configuredProviders.includes('qwen')&&file.qwenRegion)||settings.qwenRegion||'cn',encryptionStatus:file.configuredProviders.length?'local_plaintext_file':'native_host_memory',chatStoragePath:root,preferences:preferences.read(settings.preferences),usage:settings.usage||{requests:0,reported:0}};
}
async function saveTrash(){await json(path.join(root,'trash.json'),trash.map(lifecycle.pack))}
function attachDataset(s,d){s.datasetEntries??=[];if(!s.datasetEntries.some(e=>e.id===d.id))s.datasetEntries.push({id:d.id,path:d.path,metadata:d.metadata,cached:{...d}});if(!s.artifact){s.datasetId=d.id;s.datasetPath=d.path;s.metadataPath=d.metadata;}}
async function reloadDataset(s){for(const a of figures.ensure(s))pendingCleanup.add(a.out);if(!s.titleSet&&s.messages?.some(m=>m.role==='user')){s.title=s.messages.find(m=>m.role==='user').text.trim().replace(/\s+/g,' ').slice(0,36);s.titleSet=true;}if(!s.datasetEntries&&s.datasetPath)s.datasetEntries=[{id:s.datasetId||uuid(),path:s.datasetPath,metadata:s.metadataPath}];for(const e of s.datasetEntries||[]){if(!managed(e,root)||e.unavailable)continue;try{let info=datasets.get(e.id);if(!info&&e.cached){const bytes=await fs.readFile(e.path),meta=await fs.readFile(e.metadata);if(crypto.createHash('sha256').update(bytes).digest('hex')===e.cached.sha256&&crypto.createHash('sha256').update(meta).digest('hex')===e.cached.metadata_sha256)info=e.cached;}if(!info)info=await engine({action:'inspect',path:e.path,metadata:e.metadata});e.cached={...info};datasets.set(e.id,{...info,id:e.id})}catch{}}if(s.datasetId&&!datasets.has(s.datasetId)){s.datasetId=null}}
async function galleryCatalog(){const c=JSON.parse(await fs.readFile(path.join(resources(),'template-catalog.json'),'utf8'));for(const item of c.items){item.image=media.url(path.join(resources(),'gallery',item.thumbnail));delete item.defaults;}return c}
const {exportBundle,exportSelected,openExport}=require('../app/figures/export-actions.cjs').createExports({
 storeRoot:storeBuild?()=>root:null,commitExport:options.commitExport,
 current,activeCalls,dialog:spec=>dialog.showOpenDialog(window,spec),engine,publicSession,json,
 openPath:file=>shell.openPath(file),
 onExport:(s,figure,artifact)=>userMemory.confirm(s,figure,artifact),
});
const handlers={
 attachRefinement:async({id,datasetId})=>{
  const s=current(id);if(activeCalls.has(id))throw Error('请等待当前计算完成');if(!s.datasetEntries.some(x=>x.id===datasetId))throw Error('数据不属于当前研究');const d=dataset(datasetId);if(d.context.kind!=='xrd')throw Error('请先选中 XRD 数据');
  const structures=await dialog.showOpenDialog(window,{title:'选择 1–4 个结构 CIF（需原子坐标与热位移参数）',properties:['openFile','multiSelections'],filters:[{name:'Crystal structure',extensions:['cif']}]});if(structures.canceled)return publicSession(s);
  if(!structures.filePaths.length||structures.filePaths.length>4)throw Error('结构 CIF 数量需为 1–4');
  const instrument=await dialog.showOpenDialog(window,{title:'选择对应仪器参数（波长与峰形必须有依据）',properties:['openFile'],filters:[{name:'GSAS instrument',extensions:['instprm','prm','inst','ins']}]});if(instrument.canceled)return publicSession(s);
  const info=await engine({action:'refinement_attach',path:d.path,metadata:d.metadata,cif_files:structures.filePaths,instrument_file:instrument.filePaths[0]});const updated={...info,id:datasetId};datasets.set(datasetId,updated);
  for(const ss of sessions)for(const entry of ss.datasetEntries||[])if(entry.id===datasetId)entry.cached={...updated};await saveSessions();return publicSession(s);
 },

 researchCatalog:async()=>{const items=[...JSON.parse(await fs.readFile(path.join(resources(),'research/presets.json'),'utf8')),...JSON.parse(await fs.readFile(path.join(resources(),'materials/presets.json'),'utf8'))];return items.map(({id,title,description,category,category_label,dataset_label,tags,scientific_note,patch})=>({id,title,description,category,category_label,dataset_label,tags,scientific_note,plot_type:patch.plot_type,image:media.url(path.join(resources(),'research/previews',id+'.png'))}))},
 dataPreview:async({id,datasetId,offset=0})=>{const s=current(id);if(!s.datasetEntries?.some(e=>e.id===datasetId))throw Error('数据不属于当前研究');const d=dataset(datasetId);if(d.context.kind==='micrograph'){const info=await engine({action:'table_preview',path:d.path,metadata:d.metadata});return {...info,image:media.url(path.join(path.dirname(d.path),'preview.png'))}}return {...await engine({action:'table_preview',path:d.path,metadata:d.metadata,offset,limit:50}),offset,limit:50}},
 figureDetails:async({id})=>{const s=current(id);if(!s.artifact)return null;const a=s.artifact;return {config:a.config,calculations:a.project.calculations,inputs:a.project.inputs,environment:a.project.environment,warnings:a.warnings,code:await fs.readFile(path.join(a.out,'code/visualizer.py'),'utf8'),codeHash:a.project.reproducibility?.visualizer_sha256,version:a.versionNumber,measurements:a.measurements||[],measurementCount:a.measurement_count||0,materialAnalysis:!!a.project.material_analysis,scientificAnalysis:!!a.project.scientific_analysis}},
 researchExample:async({id,preset})=>{const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');const previous=structuredClone(s),controller=new AbortController();activeCalls.set(id,controller);let copied,info;
  try{
   const catalog=[...JSON.parse(await fs.readFile(path.join(resources(),'research/presets.json'),'utf8')),...JSON.parse(await fs.readFile(path.join(resources(),'materials/presets.json'),'utf8'))],item=catalog.find(x=>x.id===preset);if(!item)throw Error('样例不存在');
   if(controller.signal.aborted)throw Error('已取消');
   progress(id,'validate','正在载入 '+(item.dataset_label||'真实公开数据')+'…');
   const source=path.join(resources(),'research',item.file),meta=source.replace(/\.[^.]+$/,'.metadata.json');
   const [dataHash,metaHash]=await Promise.all([sha256File(source,controller.signal),sha256File(meta,controller.signal)]);
   // Reuse only this conversation's verified, byte-identical managed snapshot.
   // Repeated views of one public table must not duplicate all imported data.
   for(const entry of s.datasetEntries||[]){
    const d=datasets.get(entry.id);
    if(!d||!managed(entry,root)||d.sha256!==dataHash||d.metadata_sha256!==metaHash)continue;
    try {
     if(await sha256File(d.path,controller.signal)===dataHash&&await sha256File(d.metadata,controller.signal)===metaHash){info=d;break}
    }catch{controller.signal.throwIfAborted()}
   }
   if(!info){if(item.materials){const target=path.join(root,'datasets',uuid());info=await engine({action:'material_import',path:source,metadata:meta,target});info.id=uuid();copied={path:info.path};datasets.set(info.id,info)}else{copied=await copyDataset(source,meta,root);info=await loadDataset(copied.path)}}
   info.sourceFilename??=path.basename(source);figures.ensure(s);if(s.artifact)figures.create(s,item.title);attachDataset(s,info);s.datasetId=info.id;s.datasetPath=info.path;s.metadataPath=info.metadata;s.researchMode=true;s.templateSample=null;s.recipe=null;
   s.config=await engine({action:'validate',config:defaultConfig,patch:{...item.patch,style:{...item.patch.style,...(item.materials?{}:(RESEARCH_STYLES[s.researchStyle]||{}))}}});s.template=s.config.template;s.figures.find(f=>f.id===s.activeFigureId).title=item.title;
   await render(s,{},(item.dataset_label||info.title)+' 公开样例；明确使用固定方法，无模型调用');if(!s.titleSet){s.title=(item.dataset_label||info.title)+' · 科研绘图';s.titleSet=true;s.titleSource='sample'}await saveSessions();return publicSession(s)
  }catch(e){for(const key of Object.keys(s))if(!Object.hasOwn(previous,key))delete s[key];Object.assign(s,previous);if(copied){await fs.rm(path.dirname(copied.path),{recursive:true,force:true});if(info)datasets.delete(info.id)}throw e}finally{activeCalls.delete(id);progress(id,'done','已完成')}
 },
 researchStyle:async({id,style})=>{const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');const presets=RESEARCH_STYLES;if(!presets[style])throw Error('未知风格');const patch={template:'nature_compact',style:presets[style]};if(s.artifact)await render(s,patch,'用户选择基础风格');else s.config=await engine({action:'validate',config:s.config,patch});s.template='nature_compact';s.researchStyle=style;await saveSessions();return publicSession(s)},
 bootstrap:async({summaries=false,historyPageSize:size}={})=>{await initialized;if(Number.isInteger(size))historyPageSize=Math.min(200,Math.max(20,size));return ({settings:publicSettings(),recoveryNotice:[recoveryNotice,research.recoveryNotice].filter(Boolean).join("\n"),sessions:[...sessions].sort((a,b)=>lifecycle.activity(b)-lifecycle.activity(a)).map(summaries?lifecycle.summary:publicSession),folderProjects:(await handlers.folderProjects()).projects,platform:process.platform,version:require('../package.json').version+'-native',catalog:await galleryCatalog(),trash:trash.map(x=>({id:x.trashId,title:x.title,deletedAt:x.deletedAt}))})},
 settingsGet:async()=>publicSettings(),
 chatGPTLogin:async({id,consent})=>{if(activeCalls.size)throw Error('请先完成当前任务再连接 ChatGPT。');await chatGPT.begin({id,consent:consent===true});return publicSettings()},
 chatGPTCancel:async()=>{chatGPT.cancel();return publicSettings()},
 chatGPTSelect:async({id})=>{if(activeCalls.size)throw Error('请先完成当前任务再切换 ChatGPT 账户。');await chatGPT.select(id);return publicSettings()},
 chatGPTLogout:async({id})=>{if(activeCalls.size)throw Error('请先完成当前任务再退出 ChatGPT。');await chatGPT.logout(id);return publicSettings()},
 chatGPTModels:async()=>{await chatGPT.reloadModels();return publicSettings()},
 commercialCredentialLoad:async({token,verify=false})=>{
  if(!gateway)throw Error('此安装尚未配置 Nexo 计量服务地址');
  if(activeCalls.size)throw Error('请等待当前任务完成');
  if(token != null && (typeof token!=='string'||!/^nexo_[A-Za-z0-9_-]{32,240}$/.test(token)))throw Error('Nexo 账户凭证格式无效');
  const previous=managedToken;managedToken=token || null;
  if(verify){try{if(settings.networkMode==='offline')throw Error('请先启用云端模型联网');await gateway.status()}catch(error){managedToken=previous;throw error}}
  return publicSettings();
 },
 credentialsKeychainLoad:async({provider,apiKey,supersedesTemporary=false})=>{
  if(activeCalls.size)throw Error('请等待当前任务完成');
  if(!modelOptions.providers.some(p=>p.id===provider))throw Error('未知服务商');
  if(apiKey){if(typeof apiKey!=='string'||apiKey.length<12||apiKey.length>300||/\s/.test(apiKey))throw Error('系统钥匙串中的密钥格式无效');keychainKeys.set(provider,apiKey);}
  else keychainKeys.delete(provider);
  if(supersedesTemporary)sessionKeys.delete(provider);
  return publicSettings();
 },
 providerReachability:async(params={})=>providerReachability.check(params),
 credentialsFileOpen:async()=>{const state=keyFile.ensure();await shell.openPath(state.path);return publicSettings()},
 credentialsFileReload:async()=>{if(activeCalls.size)throw Error('请等待当前任务完成');keyFile.refresh(true);providerReachability.refresh();return publicSettings()},
 credentialsRegionSave:async({qwenRegion})=>{if(activeCalls.size)throw Error('请等待当前任务完成');if(!['cn','intl'].includes(qwenRegion))throw Error('未知千问服务地域');const file=keyFile.get('qwen');if(file)keyFile.save('qwen',file.apiKey,qwenRegion);settings.qwenRegion=qwenRegion;await json(path.join(authRoot,'settings.json'),settings);providerReachability.refresh();return publicSettings()},
 credentialsFileSave:async({provider,apiKey,qwenRegion})=>{if(activeCalls.size)throw Error('请等待当前任务完成');keyFile.save(provider,apiKey,qwenRegion);sessionKeys.delete(provider);providerReachability.refresh();return publicSettings()},
 preferencesSave:async({patch})=>{settings.preferences={...preferences.read(settings.preferences),...preferences.validate(patch)};providerReachability.refresh();await json(path.join(authRoot,'settings.json'),settings);return publicSettings()},
 usageReset:async()=>{delete settings.usage;await json(path.join(authRoot,'settings.json'),settings);return publicSettings()},
 openNotices:async()=>{await shell.openPath(path.join(runtimePaths.docsDir,'THIRD_PARTY_NOTICES.txt'));return true},
 settingsSave:async({apiKey,model,reasoningEffort,qwenRegion,networkMode,literatureOnline,cloudConsentVersion})=>{
  if(activeCalls.size)throw Error('请等待当前指令完成后切换模型与推理强度');
  const next=validateOptions({model:model??savedOptions(settings).model,reasoningEffort:reasoningEffort??(modelInfo(model??settings.model)?.efforts.includes(settings.reasoningEffort)?settings.reasoningEffort:'none')});
  if(model!==undefined&&providerFor(model)===chatGPTProvider.id&&!chatGPT.availableModels().some(item=>item.id===model))throw Error('请为当前 ChatGPT 账户选择可用模型。');
  if(model!==undefined && commercial.summary().channel==='managed' && providerFor(model)!==chatGPTProvider.id && !commercial.summary().modelIDs.includes(model))throw Error('请选择平台支持的模型或切换到自有 API Key');
  if(qwenRegion!==undefined&&!['cn','intl'].includes(qwenRegion))throw Error('未知千问服务地域');
  if(networkMode!==undefined&&!['cloud','offline'].includes(networkMode))throw Error('网络模式无效');
  if(literatureOnline!==undefined&&(networkMode===undefined||typeof literatureOnline!=='boolean'))throw Error('文献联网策略无效');
  if(storeBuild&&networkMode==='cloud'&&cloudConsentVersion!==1)throw Error('请在设置中确认第三方模型的数据发送范围');
  if(apiKey!==undefined){if(providerFor(next.model)===chatGPTProvider.id)throw Error('请通过浏览器连接 ChatGPT 套餐。');if(apiKey&&(apiKey.length<12||apiKey.length>300||/\s/.test(apiKey)))throw Error('API Key 格式无效');if(apiKey)sessionKeys.set(providerFor(next.model),apiKey);else sessionKeys.delete(providerFor(next.model));}
  if(model!==undefined&&providerFor(model)===chatGPTProvider.id)settings.commercial={channel:'byok'};
  const wasLiteratureOnline=canFetchLiterature();
  if(networkMode!==undefined){
   settings.networkMode=networkMode;
   if(networkMode==='offline')chatGPT.cancel();
   settings.literatureOnline=networkMode==='offline'&&literatureOnline===true?true:undefined;
   if(storeBuild)settings.cloudConsentVersion=networkMode==='cloud'?1:undefined;
  }
  const paused=wasLiteratureOnline&&!canFetchLiterature()?library.pauseOpenDownloads():undefined;
  if(qwenRegion!==undefined)settings.qwenRegion=qwenRegion;Object.assign(settings,next);providerReachability.refresh();
  await Promise.all([json(path.join(authRoot,'settings.json'),settings),paused]);return publicSettings();
 },
 credentialsSave:async({provider,apiKey,qwenRegion})=>{if(!modelOptions.providers.some(p=>p.id===provider))throw Error('未知服务商');if(activeCalls.size)throw Error('请等待当前任务完成');if(apiKey!==undefined){if(typeof apiKey!=='string'||apiKey.length<12||apiKey.length>300||/\s/.test(apiKey))throw Error('API Key 格式无效');sessionKeys.set(provider,apiKey);}if(qwenRegion!==undefined){if(!['cn','intl'].includes(qwenRegion))throw Error('未知千问服务地域');settings.qwenRegion=qwenRegion;}providerReachability.refresh();await json(path.join(authRoot,'settings.json'),settings);return publicSettings();},
 credentialsClear:async({provider})=>{if(activeCalls.size)throw Error('请等待当前任务完成');if(!modelOptions.providers.some(p=>p.id===provider))throw Error('未知服务商');keyFile.save(provider,'');sessionKeys.delete(provider);keychainKeys.delete(provider);providerReachability.refresh();return publicSettings();},
 credentialsTest:async({provider})=>{if(settings.networkMode==='offline')throw Error('模型处于离线状态，无法测试连接');const job='credentials:test';if(activeCalls.has(job))throw Error('连接测试正在进行');const model=modelOptions.models.find(m=>m.provider===provider)?.id,stored=credential(provider),key=stored.apiKey;if(!model||!key)throw Error('请先保存此服务商的 API Key');const controller=new AbortController();activeCalls.set(job,controller);try{const r=await callDeepSeek({apiKey:key,provider,networkMode:settings.networkMode||'cloud',region:stored.region||settings.qwenRegion||'cn'},model,withReasoning({model,messages:[{role:'user',content:'Return JSON: {"connected":true}'}],response_format:{type:'json_object'},max_tokens:64},'none'),controller.signal);if(JSON.parse(r.choices[0].message.content).connected!==true)throw Error('连接返回未确认');return {connected:true};}finally{activeCalls.delete(job)}},
 settingsClear:async()=>{if(activeCalls.size)throw Error('请等待当前任务完成');const provider=providerFor(settings.model);keyFile.save(provider,'');sessionKeys.delete(provider);keychainKeys.delete(provider);providerReachability.refresh();return publicSettings()},
 settingsTest:async()=>{const job='credentials:test';if(activeCalls.has(job))throw Error('连接测试正在进行');const key=getKey(),controller=new AbortController();activeCalls.set(job,controller);try{const r=await callDeepSeek(key,settings.model,{model:settings.model,messages:[{role:'user',content:'Respond with JSON: {"connected":true}'}],response_format:{type:'json_object'},thinking:{type:'disabled'},max_tokens:64},controller.signal);if(JSON.parse(r.choices[0].message.content).connected!==true)throw Error('连接返回未确认');return {connected:true}}finally{activeCalls.delete(job)}},
 sessionGet:async({id,beforeMessageId,aroundMessageId})=>publicSession(current(id),{beforeMessageId,aroundMessageId}),
 branchChat:async({id,...params})=>{
  if(activeCalls.has(id))throw Error('请等当前任务结束后再建立分支。');
  const original=current(id);
  const child=await history.branch(original,makeSession(),params,root);
  sessions.unshift(child);
  try{await saveSessions();}catch(error){sessions=sessions.filter(s=>s!==child);throw error;}
  return publicSession(child);
 },
 createSession:async({excludeId}={})=>{const draft=sessions.find(s=>s.id!==excludeId&&!s.projectRootId&&lifecycle.isBlank(s)&&!activeCalls.has(s.id));if(draft)return publicSession(draft);const s=makeSession();sessions.unshift(s);await saveSessions();return publicSession(s)},
 selectTemplate:async({id,template,plotType,cardId})=>{if(!['nature_compact','am_clear','nature_2025','nature_2026','am_2025','am_2026'].includes(template))throw new Error('未知模板');const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');
  const card=cardId?(await galleryCatalog()).items.find(c=>c.id===cardId):null;
  if(cardId&&!card)throw Error('模板不存在');
  if(card?.recipe){
   activeCalls.set(id,new AbortController());const previous=structuredClone(s);let copied,info;
   try{if(!/^[a-z0-9_]+\.json$/.test(card.recipe))throw Error('模板文件名无效');const recipe=JSON.parse(await fs.readFile(path.join(resources(),'recipes',card.recipe),'utf8'));if(recipe.id!==card.id||recipe.config.template!==template||recipe.config.plot_type!==plotType)throw Error('模板来源不一致');
    const sample=path.resolve(resources(),recipe.sample);if(!sample.startsWith(path.resolve(resources())+path.sep)||!sample.endsWith('.csv'))throw Error('模板数据路径无效');
    copied=await copyDataset(sample,sample.replace(/\.csv$/,'.metadata.json'),root);info=await loadDataset(copied.path);
    info.sourceFilename=path.basename(sample);figures.ensure(s);if(s.artifact)figures.create(s,PLOT_NAMES[plotType]);attachDataset(s,info);s.datasetId=info.id;s.datasetPath=info.path;s.metadataPath=info.metadata;s.config=await engine({action:'validate',config:recipe.config,patch:{}});s.recipe=recipe.reference;s.templateSample={recipeId:recipe.id,datasetId:info.id};
    await render(s,{},'从文献图幅模板生成公开实验样例；数据不是文献原数据');await saveSessions();return publicSession(s);
   }catch(e){Object.assign(s,previous);if(copied)await fs.rm(path.dirname(copied.path),{recursive:true,force:true});if(info)datasets.delete(info.id);throw e}finally{activeCalls.delete(id)}
  }
  const patch={template,style:{palette:['nature_2025','nature_2026','am_2025','am_2026'].includes(template)?template:'accessible'}};
  if(!s.artifact){patch.plot_type=plotType||s.config.plot_type;s.config=await engine({action:'validate',config:s.config,patch});s.template=template}
  else await render(s,patch,'更换期刊基础风格');await saveSessions();return publicSession(s)},
 useSample:async({id})=>{const s=current(id);const snapshot=await copyDataset(path.join(resources(),'faraday_rate_curves.csv'),path.join(resources(),'faraday_rate_curves.metadata.json'),root);const d=await loadDataset(snapshot.path);attachDataset(s,d);if(!s.artifact)s.config={...s.config,plot_type:d.context.capabilities.includes(s.config.plot_type)?s.config.plot_type:'rate',y_mode:'capacity',cycles:[],cells:[],phases:['charge','discharge']};await saveSessions();return publicSession(s)},
 selectVersion:async({id,artifactId})=>{const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');const a=s.versions.find(v=>v.id===artifactId);if(!a)throw new Error('版本不存在');const d=datasets.get(a.datasetId)||(s.datasetEntries||[]).map(e=>datasets.get(e.id)).find(d=>d?.sha256===a.project.input_sha256);if(!d&&!['custom','composition'].includes(a.config.plot_type))throw new Error('此版本的输入数据未就绪，请重新导入');delete s.selection;s.artifact=a;s.datasetId=d?.id||null;s.datasetPath=d?.path;s.metadataPath=d?.metadata;s.config=structuredClone(a.config);s.template=a.config.template;s.recipe=a.recipe||null;s.templateSample=a.templateSample?{datasetId:a.datasetId}:null;await saveSessions();return publicSession(s)},

 renameSession:async({id,title})=>{const s=current(id);if(typeof title!=='string'||!title.trim()||title.length>100)throw new Error('标题需要 1–100 个字符');s.title=title.trim();s.titleSet=true;s.titleSource='manual';await saveSessions();return publicSession(s)},
 visionMode:async({id,enabled})=>{const s=current(id);if(enabled&&!modelInfo(settings.model)?.vision)throw new Error('当前模型不支持图片，请先切换支持视觉的模型');s.readFigure=!!enabled;await saveSessions();return publicSession(s)},
 editConfig:async({id,patch})=>{const s=current(id);if(!s.template)throw new Error('请先选择模板');if(activeCalls.has(id))throw Error('请等待上一项操作完成');activeCalls.set(id,new AbortController());try{wb.guard(s,patch);if(s.datasetId){if(!s.artifact&&!s.recipe&&!s.templateSample)patch={...patch,style:{...require('../app/figures/plot-skills.cjs').defaults(settings,s,patch.plot_type||s.config.plot_type),...patch.style}};await render(s,patch,'编辑面板修改');}else s.config=await engine({action:'validate',config:s.config,patch});await saveSessions();return publicSession(s)}finally{activeCalls.delete(id)}},
 clearSession:async({id})=>{if(activeCalls.has(id))throw new Error('请等待绘图结束');const s=current(id);trash.unshift({...structuredClone(s),trashId:uuid(),deletedAt:Date.now()});s.messages=[];delete s.localTask;delete s.lessonDraft;delete s.lessonIndex;delete s.contextUsage;delete s.contextMemory;delete s.pendingApproval;delete s.agentRun;delete s.teamRun;delete s.teamCheckpoint;delete s.taskCheckpoint;s.versions=[];s.artifact=null;s.templateSample=null;s.figures=[];delete s.figures;s.activeFigureId=null;s.deletedFigures=[];figures.ensure(s);if(!s.dotThread){s.title='新聊天';s.titleSet=false;s.titleSource='placeholder'}delete s.titleStatus;await saveTrash();await saveSessions();return publicSession(s)},
 clearAll:async()=>{if(activeCalls.size)throw new Error('请等待绘图结束');trash.unshift(...sessions.map(s=>({...structuredClone(s),trashId:uuid(),deletedAt:Date.now()})));sessions=[];await saveTrash();await saveSessions();return true},
 restoreSession:async({id})=>{const index=trash.findIndex(x=>x.trashId===id);if(index<0)throw new Error('回收记录不存在');const s=trash.splice(index,1)[0];delete s.trashId;delete s.deletedAt;if(sessions.some(x=>x.id===s.id))s.id=uuid();sessions.unshift(s);await recoverEntries([s],root,resources());await reloadDataset(s);await saveTrash();await saveSessions();return publicSession(s)},
 chooseStorage:async()=>{throw Error('暂不支持在运行中迁移数据位置。请先退出应用并备份完整数据文件夹，聊天、文献库和原始关联需要一起保留。')},
 renameFigure:async({id,figureId,title})=>{const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');figures.rename(s,figureId,title);await saveSessions();return publicSession(s)},
 deleteFigure:async({id,figureId})=>{const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');figures.remove(s,figureId);await saveSessions();return publicSession(s)},
 restoreFigure:async({id,figureId})=>{const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');figures.restore(s,figureId);await saveSessions();return publicSession(s)},
 createFigure:async({id})=>{const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');figures.create(s);await saveSessions();return publicSession(s)},
 selectFigure:async({id,figureId})=>{const s=current(id);if(activeCalls.has(id))throw Error('请等待当前操作完成');figures.select(s,figureId);await saveSessions();return publicSession(s)},
 openExport,
 exportSelected,
 cancelChat:async({id})=>{activeCalls.get(id)?.abort();return true},
 exportFigure:async(args)=>exportBundle(args,false),
 exportProject:async(args)=>exportBundle(args,true),
 openDataReference:async({cardId})=>{const card=(await galleryCatalog()).items.find(c=>c.id===cardId);if(!card||!card.dataSource?.startsWith('https://'))throw Error('数据来源不存在');await shell.openExternal(card.dataSource);return true},
 openReference:async({cardId})=>{const card=(await galleryCatalog()).items.find(c=>c.id===cardId);if(!card||!card.source.startsWith('https://'))throw new Error('参考来源不存在');await shell.openExternal(card.source);return true},
 showFolder:async()=>shell.openPath(root)
};

const {createPlotActions,PLOT_NAMES,RESEARCH_TYPES}=require('../app/figures/plot-actions.cjs');
const saveSettings=()=>json(path.join(authRoot,'settings.json'),settings);
Object.assign(handlers,commercial.handlers);
const dataMemory=require('../app/data/data-memory.cjs').create({getSettings:()=>settings,saveSettings,engine,dataset,verifyNyquist});
const styleMemory=require('../app/figures/style-memory.cjs');
async function verifyNyquist(figure,source,method,signal){
 const {artifact}=figure;
 const {verified}=require('../app/figures/reference-style-application.cjs');
 const {project}=await verified(artifact.out),input=project.inputs?.[0];
 if(project.inputs?.length!==1||input.input_sha256!==source.sha256)return false;
 const frozen={id:source.id,title:source.title,path:path.join(artifact.out,input.data),metadata:path.join(artifact.out,input.metadata)};
 const fingerprints=panels=>panels?.length===1?panels[0].series?.map(line=>line.coordinates_sha256):null;
 let actual=fingerprints(project.presentation);
 if(!actual?.length||actual.some(hash=>!hash)){
  const cache=path.join(root,'cache');
  await fs.mkdir(cache,{recursive:true});
  const proof=await fs.mkdtemp(path.join(cache,'memory-proof-'));
  try{
   const request=JSON.parse(await fs.readFile(path.join(artifact.out,'request.json'),'utf8'));
   const baseArtifact=request.base?path.join(artifact.out,'base'):undefined;
   if(baseArtifact)await verified(baseArtifact);
   const code=await fs.readFile(path.join(artifact.out,'plot.py'),'utf8');
   const replay=await require('../app/figures/code-plot.cjs').execute({paths:runtimePaths,job:path.join(proof,'job'),
    out:path.join(proof,'figure'),inputs:[frozen],style:request.style||{},baseArtifact,code,signal});
   actual=fingerprints(replay.presentation);
  }finally{await fs.rm(proof,{recursive:true,force:true});}
 }
 const expected=await engine({action:'nyquist_memory_coordinates',path:frozen.path,pairs:method.pairs},signal);
 return !!actual&&JSON.stringify([...actual].sort())===JSON.stringify([...expected].sort());
}
const {applyComposition}=require('../app/figures/composition-actions.cjs').install({
 handlers,getRoot:()=>root,getSettings:()=>settings,getKey,dataset,datasets,current,media,activeCalls,
 engine,progress,saveSessions,publicSession,pendingCleanup,callDeepSeek,
});
const {render,applyPlot}=createPlotActions({
 getRoot:()=>root,getSettings:()=>settings,engine,activeCalls,dataset,datasets,attachDataset,
 applyComposition,progress,json,pendingCleanup,dataMemory,
});

async function initialize(){
 const stage=phase=>options.emit('studio:startup',{phase});
 stage('folders');
 await fs.mkdir(root,{recursive:true,mode:0o700});
 for(const sub of ['projects','datasets','font-cache'])await fs.mkdir(path.join(root,sub),{recursive:true,mode:0o700});
 stage('settings');
 try{settings=JSON.parse(await fs.readFile(path.join(root,'settings.json'),'utf8'));delete settings.key;}catch{}
 if(storeBuild&&settings.cloudConsentVersion!==1)settings.networkMode='offline';
 Object.assign(settings,savedOptions(settings));
 const migrateInterface = settings.interfaceRevision !== 19;
 const chooseInitialLanguage = !settings.preferences?.language && options.initialLanguage;
 if (migrateInterface || chooseInitialLanguage) {
  settings.preferences = preferences.read(settings.preferences);
  if (chooseInitialLanguage) settings.preferences.language = preferences.read({language: options.initialLanguage}).language;
  if (migrateInterface) settings.preferences.theme = 'system';
  settings.interfaceRevision = 19;
  await json(path.join(authRoot, 'settings.json'), settings);
 }
 if(!storeBuild&&settings.chatStoragePath)root=settings.chatStoragePath;
 for(const sub of ['projects','datasets','font-cache'])await fs.mkdir(path.join(root,sub),{recursive:true,mode:0o700});
 stage('chats');
 try{const recovered=await stateFile.readState(path.join(root,'sessions.json'));sessions=recovered.value.map(lifecycle.unpack);if(recovered.recovered)recoveryNotice='工作区记录异常，已恢复最近一次完整保存。原文件已保留。'}catch(e){if(e.code!=='ENOENT')throw Error('工作区记录无法读取，已保留原文件，请检查 sessions.json');}
 try{trash=(await stateFile.readState(path.join(root,'trash.json'))).value.map(lifecycle.unpack)}catch{}
 stage('research_index');await research.initialize();
 stage('restore');
 let interrupted=false;for(const s of sessions)if(['running','awaiting_approval'].includes(s.agentRun?.status)){delete s.pendingApproval;s.agentRun.status='interrupted';
 if(s.agentRun.protocol==='native-tools'){
  s.agentRun.canResume=require('../app/agent/task-checkpoint.cjs').canResume(s);
  if(s.taskCheckpoint?.pending)s.agentRun.resumeBlocked=true;
  if(!s.agentRun.canResume)delete s.taskCheckpoint;
 }
 if(s.teamRun?.id===s.agentRun.id && s.teamRun.status==='running'){s.teamRun.status='interrupted';s.teamRun.finishedAt=new Date().toISOString();for(const node of s.teamRun.nodes)if(['pending','running'].includes(node.status))node.status='interrupted';}
 s.agentRun.finishedAt=Date.now();s.messages.push({id:uuid(),role:'assistant',kind:'agent',runId:s.agentRun.id,...(s.teamRun?.id===s.agentRun.id?{teamRun:s.teamRun}:{}),text:s.teamCheckpoint?.runId===s.agentRun.id?'上次团队任务已中断。可以说“继续”以检查并接续。':s.agentRun.canResume?'上次任务已中断。发送“继续”可核验资料并接着处理。':'上次任务被中断，已完成的结果保留。请继续描述下一步；程序不会自动重放修改。',createdAt:Date.now()});interrupted=true;}if(interrupted)await saveSessions();
 const draftKeys=new Set(),duplicates=[];
 sessions=sessions.filter(s=>{const k=lifecycle.draftKey(s);if(!k)return true;if(draftKeys.has(k)){duplicates.push({...s,trashId:uuid(),deletedAt:Date.now(),cleanupReason:'duplicate-empty-draft'});return false;}draftKeys.add(k);return true;});
 for(const s of sessions){figures.ensure(s);for(const e of s.datasetEntries||[])if(e.cached&&!e.unavailable)datasets.set(e.id,{...e.cached,id:e.id});}
 if(duplicates.length){for(const s of duplicates)figures.ensure(s);trash.unshift(...duplicates);await saveTrash();await saveSessions();}
 setUsageReporter(async entry=>{settings.usage=usage.add(settings.usage,entry);await json(path.join(authRoot,'settings.json'),settings)});
 stage('folder_index');await folderProjects.initialize();
 // Legacy records remain on disk. Chat-first desktop never starts mobile/record processing in the background.
 if(options.enableLabRecovery===true)await labRuntime.recover();
 userMemory.start(sessions);
 knowledge.start();
 stage('ready');
}
async function advisorCatalog(){const research=await handlers.researchCatalog(),paper=(await galleryCatalog()).items;return [...research.map(c=>({...c,id:'research:'+c.id,presetId:c.id,kind:'research'})),...paper.map(c=>({...c,id:'paper:'+c.id,presetId:c.id,kind:'paper',title:c.journal+' '+c.year+' · '+c.figure+' · '+c.plotType,plot_type:c.plotType,description:c.figure}))];}
handlers.recommendTemplates=async({id,text})=>{if(typeof text!=='string'||!text.trim()||text.length>2000)throw Error('请描述想表达的内容（最多 2000 字）');const key=getKey(),s=id?current(id):null,catalog=await advisorCatalog(),advisor=require('../app/figures/template-advisor.cjs');const response=await callDeepSeek(key,settings.model,withReasoning(advisor.body(settings.model,text,catalog,s?(s.datasetEntries||[]).map(e=>datasets.get(e.id)).filter(Boolean):[]),'none'),AbortSignal.timeout(30000));return advisor.parse(response,catalog);};
handlers.applyTemplateRecommendation=async({id,choice,text})=>{const item=(await advisorCatalog()).find(x=>x.id===choice);if(!item)throw Error('模板推荐已失效');const s=current(id);if(!s.datasetEntries?.length)return item.kind==='paper'?handlers.selectTemplate({id,cardId:item.presetId,template:item.template,plotType:item.plotType}):handlers.researchExample({id,preset:item.presetId});return handlers.chat({id,text:String(text||'').slice(0,1800)+'\n用户选择的表现形式：'+item.title+'。使用当前工作区的真实数据创建一张新图，采用 '+(item.template||'nature_compact')+' 风格；图型 '+item.plot_type+'。自行匹配字段；数据不满足时明确说明，不使用示例数据。'});};
const {referenceFilename}=require('../app/workspace/reference-display.cjs');
handlers.referenceIndex=async({id})=>{const s=current(id);return [
 ...s.figures.filter(f=>f.artifact).map(f=>({id:f.id,kind:'figure',title:f.title,detail:PLOT_NAMES[f.config.plot_type]||f.config.plot_type,thumbnail:media.thumbnail(f.artifact)})),
 ...(s.datasetEntries||[]).map(e=>{const d=datasets.get(e.id);return d?{id:e.id,kind:d.context.kind==='micrograph'?'image':'data',title:d.title,filename:referenceFilename(d),...(d.context.kind==='micrograph'?{thumbnail:path.join(path.dirname(d.path),'preview.png')}:{}),detail:d.context.kind==='micrograph'?`${d.context.image_info?.width} × ${d.context.image_info?.height} px`:(d.context.row_count||d.rows||'')+' · '+(d.context.kind||'table')}:null}).filter(Boolean),
 ...(s.referenceStyleImages||[]).map(r=>({id:r.referenceId,kind:'image',title:r.name,filename:r.name,thumbnail:r.path,detail:`${r.width} × ${r.height} px · 视觉参考，非定量数据`})),
 ...require('../app/workflows/chat-capabilities.cjs').references(s),
 ...require('../app/workflows/artifact-edits.cjs').references(s)
]};
handlers.clearMessages=async({id})=>{const s=current(id);if(activeCalls.has(id))throw Error('请先停止当前任务');s.messages=[];delete s.localTask;delete s.lessonDraft;delete s.lessonIndex;delete s.contextUsage;delete s.contextMemory;delete s.pendingApproval;delete s.agentRun;delete s.teamRun;delete s.teamCheckpoint;delete s.taskCheckpoint;await saveSessions();return publicSession(s)};
handlers.purgeTrash=async({ids,confirmed=false})=>{
 if(activeCalls.size)throw Error('请等待当前任务完成');if(confirmed!==true)throw Error('永久删除需要确认');
 if(!research.cleanupSafe())throw Error(research.recoveryNotice);
 if(!Array.isArray(ids)||!ids.length||ids.length>1000||new Set(ids).size!==ids.length||ids.some(id=>!trash.some(s=>s.trashId===id)))throw Error('回收记录已改变，请刷新后重试');
 const removed=trash.filter(s=>ids.includes(s.trashId)),retained=trash.filter(s=>!ids.includes(s.trashId));
 for(const s of removed)if(s.pendingResearchAssets?.length)await research.persistAssets(s);
 const targets=await require('../app/workspace/trash-purge.cjs').plan(root,removed,[...sessions,...retained,...research.retained()]);
 trash=retained;await saveTrash();await stateFile.syncBackup(path.join(root,'trash.json'));
 // Prevent recovery from resurrecting an explicitly purged conversation.
 const dead=new Set(removed.map(s=>s.id).filter(id=>!sessions.some(s=>s.id===id)&&!trash.some(s=>s.id===id)));
 const backup=path.join(root,'sessions.json.bak');try{const old=(await stateFile.readDocument(backup)).value;await stateFile.writeDocument(backup,JSON.stringify(old.filter(s=>!dead.has(s.id))))}catch(e){if(e.code!=='ENOENT')throw e}
 const failures=[];for(const target of targets)try{await fs.rm(target,{recursive:true,force:true})}catch(e){failures.push(path.basename(target)+': '+e.code)}
 for(const [id,d] of datasets)if(targets.some(p=>d.path===p||d.path.startsWith(p+path.sep)))datasets.delete(id);
 return {deleted:removed.length,cleaned:targets.length-failures.length,failures};
};
async function trashChats(chats) {
 if(!chats.length)return [];
 if(chats.some(s=>activeCalls.has(s.id)))throw Error('请先停止当前任务');
 const ids=new Set(chats.map(s=>s.id));
 const deleted=chats.map(s=>({...structuredClone(s),trashId:uuid(),deletedAt:Date.now()}));
 const previousTrash=trash;
 trash=[...deleted,...trash];
 try{await saveTrash();}catch(error){trash=previousTrash;throw error;}
 sessions=sessions.filter(s=>!ids.has(s.id));
 await saveSessions();
 return deleted;
}
handlers.deleteSession=async({id,includeSummary=false})=>{
 const [removed]=await trashChats([current(id)]);
 return includeSummary?{deletedId:id,trash:{id:removed.trashId,title:removed.title,deletedAt:removed.deletedAt}}:true;
};
handlers.interpretLocal=async({id,datasetId})=>{const s=current(id),d=datasetId?dataset(datasetId):null;if(datasetId&&!s.datasetEntries.some(e=>e.id===datasetId))throw Error('数据不属于此工作区');return engine(d?{action:'interpret',path:d.path,metadata:d.metadata}:{action:'interpret',artifact:s.artifact?.out});};
handlers.inspectionView=async({id,kind})=>{
 if(!['interpretation','methods'].includes(kind))throw Error('未知摘要页面');
 const s=current(id),a=s.artifact;if(!a)throw Error('请先生成图表');
 if(a.config.plot_type==='custom')return {artifactID:a.id,title:kind==='methods'?'绘图方法':'图表与数据',sections:[{title:'通用 Python 绘图',text:'此图使用保存的 Python 脚本绘制；输入副本与图形均有 SHA256 记录。可在聊天中继续修改或查询数据。',rows:[{label:'输入数据',value:String(a.project.inputs.length)+' 个'},{label:'绘图结构',value:String(a.presentation?.length||0)+' 个坐标轴'},{label:'修改方式',value:'自然语言修改脚本；每次成功生成独立版本'}]}]};
 const summary=require('../app/analysis/inspection-summary.cjs'),options={language:preferences.read(settings.preferences).language};
 const report=kind==='methods'?summary.methodsView(a,options):summary.interpretationView(a.config.plot_type==='composition'?{available:false,limitations:['组图保留各面板的独立数据；请选择其中的原始图表查看数值解读。']} : await engine({action:'interpret',artifact:a.out}),options);
 return {...report,artifactID:a.id};
};
// Native assembly editors use the same immutable sources and renderer as chat.
handlers.agentMode=async({id})=>{const s=current(id);s.agentMode=true;await saveSessions();return publicSession(s)}; // Backward-compatible RPC; Agent is always on.
handlers.agentPermission=async({id,mode})=>{const s=current(id);if(activeCalls.has(id))throw Error('请先停止当前任务');s.agentPermission=permissions.validate(mode);await saveSessions();return publicSession(s)};
handlers.agentApproval=async args=>approvalBroker.respond(args);
handlers.agentGrantFolder=async({id})=>{
 const s=current(id);
 if(activeCalls.has(id))throw Error('请先停止当前任务');
 const r=await dialog.showOpenDialog(window,{title:'仅授权此聊天读取所选文件夹及子目录',properties:['openDirectory']});
 if(r.error)throw Error(r.error);
 if(r.canceled||!r.filePaths?.[0])return {...publicSession(s),grantCancelled:true};
 const folder=await fs.realpath(r.filePaths[0]);
 if(folder===path.parse(folder).root||folder===require('node:os').homedir())throw Error('请选择具体的数据子目录');
 const check=await fs.opendir(folder);await check.close();
 const previous=s.agentFolders||[];
 let grant=previous.find(x=>x.path===folder);
 if(!grant){
  if(previous.length>=10)throw Error('最多授权 10 个文件夹，请先撤销不使用的授权');
  grant={id:uuid(),name:path.basename(folder),path:folder};
  s.agentFolders=[...previous,grant];
  try{await saveSessions()}catch(e){s.agentFolders=previous;throw e}
 }
 return {...publicSession(s),grantedFolderId:grant.id};
};
handlers.agentRevokeFolder=async({id,rootId})=>{const s=current(id);if(activeCalls.has(id))throw Error('请先停止当前任务');s.agentFolders=(s.agentFolders||[]).filter(x=>x.id!==rootId);if(s.projectRootId===rootId){delete s.projectRootId;delete s.projectName}await saveSessions();return publicSession(s)};
handlers.projectFiles=async({id,query='',offset=0})=>{const s=current(id);if(!s.projectRootId)throw Error('当前聊天未关联项目文件夹');return projectFiles.searchFiles(s.agentFolders||[],{rootId:s.projectRootId,query,offset});};
handlers.projectDetach=async({id})=>{const s=current(id);if(activeCalls.has(id))throw Error('请先停止当前任务');s.agentFolders=(s.agentFolders||[]).filter(x=>x.id!==s.projectRootId);delete s.projectRootId;delete s.projectName;await saveSessions();return publicSession(s)};
handlers.focusMode=async({id,mode})=>{if(!['chart','chat'].includes(mode))throw Error('未知工作模式');const s=current(id);s.focusMode=mode;await saveSessions();return publicSession(s)};
require('../app/figures/workbench-handlers.cjs').install({handlers,current,dataset,engine,render,publicSession,saveSessions,activeCalls,figures,media,customEdit:async(s,args,c)=>{const custom=require('../app/figures/custom-interaction.cjs'),source=await readPlotCode(s,{figureId:s.activeFigureId});return applyCodePlot(s,{figureId:s.activeFigureId,datasetIds:source.datasetIds,title:s.figures.find(f=>f.id===s.activeFigureId)?.title||'图表',code:custom.code(source.code,custom.operations(s,args))},c)},customScene:s=>require('../app/figures/custom-interaction.cjs').recover({artifact:s.artifact,paths:runtimePaths,root})});
require('../app/figures/plot-skill-handlers.cjs').install({handlers,current,activeCalls,get settings(){return settings},saveSettings:()=>json(path.join(authRoot,'settings.json'),settings),saveSessions,publicSession,request:(body,signal)=>callDeepSeek(getKey(),settings.model,withReasoning(body,'none'),signal)});
async function applyPlotBatch(s,a,text,key,controller,reuseCompositionId=null){
 require('../app/agent/agent-tools.cjs').validateTool('plot_batch',a);
 if(a.composition&&a.plots.length<2)throw Error('组图至少需要两个子图');
 const working=structuredClone(s),results=[];
 try{
  for(const [index,raw] of a.plots.entries()){
   controller.signal.throwIfAborted();if(raw.plots||raw.composition)throw Error('批次内不能嵌套多图或组图');
   if(raw.figure_action==='edit'&&!raw.figure_id)throw Error('批量修改必须明确指定 figure_id');
   const patch={...raw,...(!raw.figure_id&&!raw.figure_action?{figure_action:'new'}:{})};
   // Local callers must provide identified data; never trigger implicit online mapping.
   if(!key){const d=dataset(patch.dataset_id);if(!d.context.capabilities.includes(patch.plot_type)||d.context.kind==='table'&&!RESEARCH_TYPES.includes(patch.plot_type))throw Error('本地批量绘图需要明确指定兼容的已识别数据');}
   progress(s.id,'render',`正在绘制 ${index+1}/${a.plots.length}`);
   const r=await applyPlot(working,patch,text,key,controller);results.push({figureId:r.figureId,artifactId:r.artifact.id,title:r.title,rows:r.artifact.rows,datasetIds:r.artifact.datasetIds,warnings:r.artifact.warnings});
  }
  let composed;
  if(a.composition){progress(s.id,'render','正在生成完整组图…');const r=await applyComposition(working,{...(reuseCompositionId?{figure_action:'edit',figure_id:reuseCompositionId}:{figure_action:'new'}),figure_title:a.composition.title||'科研组图',composition:{panels:results.map((r,i)=>({figure_id:r.figureId,label:String.fromCharCode(97+i)})),layout:a.composition.layout||{columns:2}}},text,controller);composed={figureId:r.figureId,artifactId:r.artifact.id,title:r.title};}
  controller.signal.throwIfAborted();require('../app/workspace/commit-session.cjs')(s,working);await saveSessions();
  return {complete:true,figures:results,...(composed||results.at(-1)),composition:composed||null};
 }catch(error){for(const f of working.figures)for(const artifact of f.versions)if(!s.figures.some(old=>old.versions.some(v=>v.id===artifact.id)))pendingCleanup.add(artifact.out);await saveSessions();throw error;}
}
async function plotBatteryFiles(s,args,controller,previous=null){
 require('../app/agent/agent-tools.cjs').validateTool('plot_battery_files',args);
 if(new Set(args.datasetIds).size!==args.datasetIds.length)throw Error('每个数据文件只允许出现一次');
 const selected=args.datasetIds.map(id=>{if(!s.datasetEntries.some(e=>e.id===id))throw Error('数据不属于当前聊天');if(s.nativeAllowedDatasets?.length&&!s.nativeAllowedDatasets.includes(id))throw Error('数据超出 @ 引用范围');return dataset(id)});
 const files=[],plots=[];
 for(const d of selected){
  const c=d.context,cycles=[...new Set(c.cycles||[])].filter(Number.isInteger).sort((a,b)=>a-b).slice(0,args.firstCycles);
  if(!c.capabilities.includes('gcd')||!cycles.length){files.push({datasetId:d.id,title:d.title,status:'excluded',reason:c.phases?.every(p=>p==='rest')?'只有静置记录，没有充放电段':'缺少恒流充放电数据或循环编号'});continue;}
  const index=plots.length,unit=args.capacity_unit||(c.has_recorded_specific_capacity?'mAh_g':'mAh');
  const labels=Object.fromEntries((c.cells||[]).flatMap(cell=>cycles.map(cycle=>[`${cell}, cycle ${cycle}`,`${c.cells.length>1?cell+' · ':''}Cycle ${cycle}`])));
  const prior=previous?.figures?.find(f=>f.datasetIds?.includes(d.id));
  plots.push({...(prior?{figure_action:'edit',figure_id:prior.figureId}:{figure_action:'new'}),dataset_id:d.id,figure_title:(d.title+' · 前'+cycles.length+'圈').slice(0,80),plot_type:'gcd',cycles,phases:['charge','discharge'],capacity_unit:unit,layers:[],style:{title:`${String.fromCharCode(97+index)} · ${(c.cells?.[0]||d.title).slice(0,48)}${cycles.length<args.firstCycles?' ('+cycles.length+' cycles)':''}`,title_font_pt:10,legend_font_pt:8,legend_columns:cycles.length>5?2:1,legend_labels:labels,...args.style}});
  files.push({datasetId:d.id,title:d.title,status:'plotted',panel:String.fromCharCode(97+index),cycles,cycleCount:cycles.length,requestedCycles:args.firstCycles,capacity_unit:unit,...(cycles.length<args.firstCycles?{warning:'文件可用循环少于请求数量，未补造数据'}:{})});
 }
 if(!plots.length)return {complete:true,requested:args.datasetIds.length,files,plotted:0,excluded:files.length,figures:[],composition:null};
 const columns=Math.min(args.columns||Math.min(3,plots.length),plots.length),rows=Math.ceil(plots.length/columns);
 const result=await applyPlotBatch(s,{plots,...(plots.length>1?{composition:{title:'逐文件充放电 · 前'+args.firstCycles+'圈',layout:{columns,width_mm:Math.min(400,columns*118+10),height_mm:rows*104+10,gap_mm:4,margin_mm:5,labels:false}}}:{})},'按文件绘制前'+args.firstCycles+'个已记录循环，应用内置电池默认风格',null,controller,previous?.composition?.figureId);
 return {...result,files,plotted:plots.length,excluded:files.filter(f=>f.status==='excluded').length};
}
async function localBatchOperation(id,action){const s=current(id);if(activeCalls.has(id))throw Error('请等待当前任务完成');const controller=new AbortController();activeCalls.set(id,controller);try{return await action(s,controller)}finally{activeCalls.delete(id)}}
handlers.importFiles=async({id,...args})=>localBatchOperation(id,(s,c)=>importAgentFiles(s,args,c));
handlers.plotBatteryFiles=async({id,...args})=>localBatchOperation(id,async(s,c)=>{const r=await plotBatteryFiles(s,args,c);const lines=r.files.map(f=>f.status==='excluded'?f.title+'：未绘制，'+f.reason:f.panel+' · '+f.title+'：'+f.cycles.join(', ')+'圈，'+f.capacity_unit+(f.warning?'；'+f.warning:''));const summary=(r.plotted===0?`已检查全部 ${r.excluded} 个文件，均不具备充放电曲线绘图条件，本次没有生成图形。`:r.plotted===1?`已绘制 1 张充放电曲线；${r.excluded} 个文件不具备绘图条件。`:`已按文件绘制 ${r.plotted} 个子图并合成一张大图；${r.excluded} 个文件不具备绘图条件。`)+"\n\n"+lines.join('\n')+'\n\n按已记录循环编号选择前 '+args.firstCycles+' 圈；不足的只绘制实际记录。容量未作未知质量换算。结果由本地确定性引擎生成，未调用云端模型。';s.messages.push({id:uuid(),role:'assistant',kind:'local_batch',text:summary,figureResults:require('../app/figures/conversation-gallery.cjs').results(r),figureId:r.figureId,artifactId:r.artifactId,createdAt:Date.now()});await saveSessions();return {...r,session:publicSession(s)}});
handlers.plotBatch=async({id,instruction='本地批量绘图',...args})=>localBatchOperation(id,async(s,c)=>{const r=await applyPlotBatch(s,args,instruction,null,c);s.messages.push({id:uuid(),role:'assistant',kind:'local_batch',text:instruction,figureResults:require('../app/figures/conversation-gallery.cjs').results(r),figureId:r.figureId,artifactId:r.artifactId,createdAt:Date.now()});await saveSessions();return {...r,session:publicSession(s)}});
async function readPlotCode(s,{figureId}){
 if(s.nativeAllowedFigures?.length&&!s.nativeAllowedFigures.includes(figureId))throw Error('图表超出 @ 引用范围');
 const f=s.figures.find(x=>x.id===figureId);if(!f?.artifact)throw Error('图表尚未生成');
 const custom=f.config.plot_type==='custom';
 const code=custom?await fs.readFile(path.join(f.artifact.out,'plot.py'),'utf8'):'fig = base_figure()\nax = fig.axes[0]\n# Add the requested changes while preserving existing artists.\n';
 return {figureId,title:f.title,datasetIds:f.artifact.datasetIds||[f.datasetId].filter(Boolean),code,config:f.config,editing:custom?'Revise this script and call run_plot_code with figureId.':'Use base_figure() to preserve the existing native artists, then make the requested changes. Native materials/compositions without plot_spec must be recreated from authorized inputs.',presentation:f.artifact.presentation};
}
async function applyCodePlot(s,args,controller,sourceReference,expectedPages){
 if(storeBuild)throw Error('商店版使用内置绘图工具，请选择数据与图型。');
 require('../app/agent/agent-tools.cjs').validateTool('run_plot_code',args);
 if(new Set(args.datasetIds).size!==args.datasetIds.length)throw Error('数据源不能重复');
 const inputs=args.datasetIds.map(id=>{if(!s.datasetEntries?.some(x=>x.id===id)||s.nativeAllowedDatasets?.length&&!s.nativeAllowedDatasets.includes(id))throw Error('数据源超出当前工作区或 @ 范围');return dataset(id)});
 const working=structuredClone(s);figures.ensure(working);let f,baseArtifact;
 if(args.figureId){
  if(s.nativeAllowedFigures?.length&&!s.nativeAllowedFigures.includes(args.figureId))throw Error('图表超出 @ 引用范围');
  f=working.figures.find(x=>x.id===args.figureId);if(!f?.artifact)throw Error('编辑目标不存在');
  if(args.figureId===s.activeFigureId&&Object.values(s.editLocks||{}).some(Boolean)||f.labAnalysis)throw Error('此图有用户显式锁或已归档分析。通用代码不能绕过锁；可创建独立新图。');
  figures.select(working,f.id);
  if(f.config.plot_type==='custom'){try{await fs.access(path.join(f.artifact.out,'base'));baseArtifact=path.join(f.artifact.out,'base')}catch{}}
  else if(args.code.includes('base_figure')){await fs.access(path.join(f.artifact.out,'plot_spec.json')).catch(()=>{throw Error('此原图没有可恢复的Matplotlib结构，请依据已授权数据重新绘制')});baseArtifact=f.artifact.out;}
  // A frozen base must not silently add data outside explicit references.
  if(baseArtifact&&s.nativeAllowedDatasets?.length&&(f.artifact.datasetIds||[f.datasetId]).some(id=>!s.nativeAllowedDatasets.includes(id)))throw Error('原图包含 @ 数据范围之外的来源，请同时引用需要保留的数据');
 }else f=working.artifact?figures.create(working,args.title):working.figures.find(x=>x.id===working.activeFigureId);
 const before=working.artifact,out=path.join(root,'projects',s.id,uuid()),job=path.join(root,'cache','code-jobs',uuid());
 progress(s.id,'render','正在本地运行绘图脚本…');
 const kind=args.chartKind||styleMemory.chartKind({plot_type:'custom'},args.title,before);
 const styleType=kind||(inputs.some(d=>['timeseries','gcd_curves','cycling_summary'].includes(d.context?.kind))?'gcd':'scatter');
 let code=args.code;
 if(!args.figureId&&inputs.length===1&&kind==='nyquist'&&args.useRememberedMethod!==false){
  const remembered=dataMemory.ruleFor(inputs[0],kind)?.processing;
  if(remembered?.type==='nyquist_pairs')code=require('../app/data/data-memory.cjs').nyquistCode(inputs[0].id,remembered);
 }
 const useMemory=!!kind&&!sourceReference&&!args.figureId&&args.useRememberedStyle!==false;
 const providedReference=!!sourceReference;
 sourceReference??=args.figureId?before?.project?.provenance?.reference:useMemory?require('../app/figures/style-references.cjs').source(settings,kind):undefined;
 const style=require('../app/figures/plot-skills.cjs').defaults(settings,s,styleType,{remembered:useMemory});
 const savedReference=useMemory?require('../app/figures/style-references.cjs').current(settings,kind):null;
 const remembered=useMemory?styleMemory.codeStyle({...(savedReference?.styleDefaults||styleMemory.savedStyle(settings,kind)),...styleMemory.editedStyle(settings,kind)}):{};
 if(Object.keys(remembered).length)code+=require('../app/figures/reference-style.cjs').codeAppearanceEdit(remembered,{geometry:savedReference?.provenance?.geometry,chartKind:kind});
 const result=await require('../app/figures/code-plot.cjs').execute({paths:runtimePaths,job,out,inputs,code,sourceReference,style,referenceStyle:Object.keys(remembered).length?remembered:undefined,chartKind:kind,baseArtifact,signal:controller.signal});
 try{
  const {pages}=await engine({action:'registered_pdf',path:path.join(out,'figure.pdf')},controller.signal);
  if(pages!==result.pdfPages)throw Error('保存的 PDF 页数与提交页数不符，请用 report_pages 重试');
  if(expectedPages&&pages!==expectedPages)throw Error('实际 PDF 为 '+pages+' 页，要求 '+expectedPages+' 页。请设置 report_pages=[fig1,fig2,...] 后重试，不要覆盖 savefig。');
 }catch(e){await fs.rm(out,{recursive:true,force:true});throw e}
 if(providedReference||savedReference){
  if(providedReference)result.project.providedReference=true;
  if(savedReference)result.project.referenceStyle={...structuredClone(savedReference.provenance),reusedFromLibrary:true};await fs.writeFile(path.join(out,'project.json'),JSON.stringify(result.project));}
 try{
  controller.signal.throwIfAborted();working.config=result.config;working.recipe=null;working.templateSample=null;working.datasetId=inputs[0]?.id||null;working.datasetPath=inputs[0]?.path;working.metadataPath=inputs[0]?.metadata;
  working.artifact={...result,out,id:uuid(),createdAt:Date.now(),datasetId:working.datasetId,datasetIds:args.datasetIds,...(args.useRememberedStyle===false?{skipStyleLearning:true}:{})};f.title=args.title;
  working.lastEdit=before?{beforeId:before.id,afterId:working.artifact.id,changes:[{path:'code',group:'code',before:'previous script',after:'updated script'}]}:null;working.selection=null;
  const removed=figures.commit(working,working.artifact);require('../app/workspace/commit-session.cjs')(s,working);await saveSessions();for(const old of removed)pendingCleanup.add(old.out);
  return {figureId:f.id,artifactId:s.artifact.id,title:f.title,version:s.artifact.versionNumber,pdfPages:result.pdfPages,entry:"打开该版本图卡的 PDF",presentation:result.presentation,stdout:result.stdout,warnings:result.warnings,formats:Object.keys(result.project.reproducibility.expected_figures)};
 }catch(e){await fs.rm(out,{recursive:true,force:true});throw e}
}
handlers.runPlotCode=async({id,...args})=>localBatchOperation(id,async(s,c)=>({...await applyCodePlot(s,args,c),session:publicSession(s)}));
handlers.readPlotCode=async({id,...args})=>readPlotCode(current(id),args);
const userMemory=require('../app/workspace/user-memory.cjs').install({
 handlers,current,activeCalls,getSettings:()=>settings,saveSettings,saveSessions,publicSession,dataMemory,dataset,
 replay:async(s,source,rule,controller)=>{
  const method=rule.processing;
  if(method.type==='nyquist_pairs')return applyCodePlot(s,{datasetIds:[source.id],title:'奈奎斯特图 · '+rule.name,
   chartKind:'nyquist',code:require('../app/data/data-memory.cjs').nyquistCode(source.id,method)},controller);
  const result=await applyPlotBatch(s,{plots:[{...method.patch,plot_type:method.kind,dataset_id:source.id}]},'按记住的方式绘图',null,controller);
  return {figureId:result.figureId,artifactId:result.artifactId};
 },
});
const referenceApplication=require('../app/figures/reference-style-application.cjs').create({root:()=>root,paths:runtimePaths,engine,figures,saveSessions,onPruned:items=>{for(const item of items)pendingCleanup.add(item.out);}});
const referenceRuntime=require('../app/figures/reference-style-handlers.cjs').install({handlers,current,activeCalls,get root(){return root},get settings(){return settings},request:(body,signal)=>callDeepSeek(getKey(body.model),body.model,withReasoning(body,'none'),signal),saveSettings:()=>json(path.join(authRoot,'settings.json'),settings),saveSessions,publicSession,applyStyle:referenceApplication.apply,previewStyle:referenceApplication.preview,cleanupPreview:referenceApplication.cleanupPreview,sampleBarGradient:(file,box,signal)=>engine({action:'reference_bar_colors',path:file,box},signal),measureReference:(file,style,width,signal)=>engine({action:'reference_measurements',path:file,palette:style.palette_colors,width_mm:width},signal)});
const projectFileAccess=storeBuild?options.projectFileAccess:undefined;
const projectFiles=require('../app/agent/agent-files.cjs').createAccess({dataRoot:()=>root,host:projectFileAccess,bookmarkFor:projectFileAccess?id=>folderProjects.bookmarkFor(id):undefined});
const {importAgentFile,importAgentFiles,importVisualReference,importWorkflowTable}=require('../app/data/file-imports.cjs').install({
 handlers,engine,dialog:spec=>dialog.showOpenDialog(window,spec),activeCalls,current,getRoot:()=>root,datasets,
 dataset,loadDataset,attachDataset,render,saveSessions,publicSession,publicDataset,progress,referenceRuntime,dataMemory,files:projectFiles,
});
const library=require('../app/literature/library-handlers.cjs').install({
 handlers,authRoot,getRoot:()=>root,getSessions:()=>sessions,current,activeCalls,runtimePaths,saveSessions,publicSession,storeBuild,
 completeJSON:completeWithCurrentModel,canFetchFullText:canFetchLiterature,emit:(event,data)=>options.emit(event,data),
});
const {literature}=library;

const fixedQuickEdit=handlers.quickEdit;
handlers.quickEdit=async args=>{
 const s=current(args.id);if(s.config.plot_type!=='custom'||s.selection)return fixedQuickEdit(args);
 wb.checkVersion(s,args.artifactId);wb.quickPatch({...s,selection:null},args.key,args.value);
 const script=await readPlotCode(s,{figureId:s.activeFigureId}),v=JSON.stringify(args.value);
 const edit={font_pt:`from matplotlib.text import Text\nfor artist in fig.findobj(Text): artist.set_fontsize(${v})`,line_pt:`for ax in fig.axes:\n    for line in ax.lines: line.set_linewidth(${v})`,marker_pt:`for ax in fig.axes:\n    for line in ax.lines: line.set_markersize(${v})\n    for points in ax.collections:\n        if hasattr(points, 'set_sizes'): points.set_sizes([${v} ** 2])`,legend_font_pt:`for ax in fig.axes:\n    legend = ax.get_legend()\n    if legend:\n        for text in legend.get_texts(): text.set_fontsize(${v})`}[args.key];
 return (await handlers.runPlotCode({id:s.id,figureId:s.activeFigureId,datasetIds:script.datasetIds,title:script.title,code:script.code+'\n# User quick edit\n'+edit+'\n'})).session;
};

// A figure preview never changes the agent's active figure/version or edit context.
handlers.researchOutputLibrary=async args=>require('../app/research/output-library.cjs').search(sessions,args,a=>media.thumbnail(a));
handlers.figureSnapshot=async({id,figureId,artifactId})=>{
 const s=current(id),f=s.figures?.find(f=>f.id===figureId);if(!f)throw Error('图表不存在');
 const a=artifactId?f.versions.find(a=>a.id===artifactId):f.artifact;if(!a)throw Error('图表版本不可用');
 return {figureId:f.id,title:f.title,artifact:media.artifact(a)};
};
handlers.health=async()=>({ui:'native',protocol:1,node:process.versions.node,platform:process.platform,dataRoot:root,python:(await platform.workerLaunch({paths:runtimePaths,dataRoot:root})).command});
const lab=(method,params)=>engine({action:'lab',root:path.join(root,'research-workbench'),method,params});
const folderProjects=require('../app/workspace/folder-projects.cjs').install({handlers,lab,bind:(s,id)=>research.bind(s,id),root:()=>root,sessions:()=>sessions,current,makeSession,saveSessions,trashChats,publicSession,activeCalls,projectFileAccess,files:projectFiles,dialog:spec=>dialog.showOpenDialog(window,spec)});
// Host-only callbacks use no public RPC names. The Windows adapter validates scope and revision.
Object.defineProperties(handlers,{
 _windowsLibraryDialog:{value:spec=>dialog.showOpenDialog(window,spec)},
 _windowsSaveTranscript:{value:params=>lab('notebook_transcript',params)}
});
const labRuntime=require('../app/notebook/lab-handlers.cjs').install({handlers,engine,root:()=>root,dialog:spec=>dialog.showOpenDialog(window,spec),createSession:()=>handlers.createSession(),current,saveSessions,publicSession,getKey,getSettings:()=>settings,request:callDeepSeek,applyPlot,activeCalls,
 findProjectPlot:project=>sessions.find(s=>s.projectCanvas&&s.labRecords?.project_id===project&&!s.labAnalysis)||sessions.find(s=>s.labRecords?.project_id===project&&!s.labAnalysis),
 findAnalysis:(project,id)=>{for(const s of sessions){const f=s.figures?.find(f=>f.labAnalysis?.projectId===project&&f.labAnalysis?.id===id&&f.artifact);if(f){if(activeCalls.has(s.id))throw Error('该图正在处理中，请稍后返回画布');figures.select(s,f.id);return s;}}return null;},
 attach:async(s,file,label,source)=>{const target=path.join(root,'datasets',uuid());const value=await engine({action:'table_import',path:file,target,header_mode:'labels'});if(label){const meta=JSON.parse(await fs.readFile(value.metadata,'utf8'));meta.title=label;
  if(source){
   if(value.rows!==source.rows)throw Error('归档与聊天输入的行数不一致，请重新预览');
   meta.databaseSource=source;
   if(source.headerMode==='none')meta.extraction={...meta.extraction,header_mode:'none',first_data_row:source.firstDataRow||1,row_breaks:source.rowBreaks||[]};
   value.origin=source;
  }
  await json(value.metadata,meta);Object.assign(value,await engine({action:'inspect',path:value.path,metadata:value.metadata}));}value.id=uuid();datasets.set(value.id,value);attachDataset(s,value);return value;}});
const createResearchSession=async()=>{const s=makeSession();sessions.unshift(s);return {id:s.id};};
const notebookHandlers=require('../app/notebook/notebook-handlers.cjs');
const research=require('../app/research/research-workspace.cjs').install({handlers,folderProjects,cloudEvidenceAccess:async refs=>(await library.literature()).cloudEvidenceAccess(refs),newRecordCard:()=>notebookHandlers.newRecordCard(settings),lab,root:()=>root,current,sessions:()=>sessions,allSessions:()=>[...sessions,...trash],createSession:createResearchSession,saveSessions,publicSession,attachDataset,dataset,registerDataset:d=>datasets.set(d.id,structuredClone(d)),activeCalls,loadLegacy:(s,a)=>labRuntime.loadRecordData(s,a)});
notebookHandlers.install({handlers,getSettings:()=>settings,lab,current,createSession:createResearchSession,saveSessions,publicSession,attachDataset,dataset,research});
require('../app/research/research-proposals.cjs').install({handlers,lab:(method,params)=>engine({action:'lab',root:path.join(root,'research-workbench'),method,params}),research});
require('../app/research/condition-comparison.cjs').install({handlers,root:()=>root,lab:(method,params)=>engine({action:'lab',root:path.join(root,'research-workbench'),method,params})});
require('../app/workspace/module-conversations.cjs').install({handlers,sessions:()=>sessions,current,activeCalls,research,saveSessions,publicSession});
const naturalWorkspace=require('../app/notebook/natural-workspace.cjs').install({handlers,lab:(method,params)=>engine({action:'lab',root:path.join(root,'research-workbench'),method,params}),getSettings:()=>settings,saveSettings});
const configureTeamFromChat=require('../app/agent/team-config.cjs').install({handlers,current,publicSession,saveSessions,activeCalls,publicSettings,getKey,callDeepSeek});
async function openDots(){
 let thread=sessions.find(s=>s.dotThread);
 if(!thread){
  thread=Object.assign(makeSession(),{dotThread:true,title:'Nexo Dots',titleSet:true,titleSource:'dots'});
  sessions.unshift(thread);await saveSessions();
 }
 return publicSession(thread);
}
const knowledge=require('../app/research/knowledge-service.cjs').install({engine,openDots,handlers,activeCalls,sessions:()=>sessions,getRoot:()=>root,authRoot,getSettings:()=>settings,publicSession,current,storeBuild});
const {sessionContextStatus}=require('../app/agent/chat-runtime.cjs').install({
 projectRoot:options.projectRoot,configureTeamFromChat,
 handlers,current,dataset,datasets,naturalWorkspace,getSettings:()=>settings,getRoot:()=>root,getKey,activeCalls,saveSessions,storeBuild,
 publicSession,progress,compactClient:()=>historyPageSize>0,emit:(event,data)=>{if(!historyPageSize||event!=='studio:stream')options.emit(event,data)},engine,callDeepSeek:require('../app/agent/compact-request.cjs').withCompactRequest(callDeepSeek),pendingCleanup,approvalBroker,research,
 literature,fetchOpenFullText:library.fetchOpenFullText,waitForJob:library.waitForJob,referenceRuntime,applyPlot,applyPlotBatch,plotBatteryFiles,applyCodePlot,readPlotCode,
 importAgentFile,importAgentFiles,importVisualReference,importWorkflowTable,userMemory,knowledge,files:projectFiles,
});
if(!storeBuild)require('../app/analysis/table-chat.cjs').install({handlers,current,dataset,getKey,getSettings:()=>settings,getRoot:()=>root,projectRoot:options.projectRoot,activeCalls,saveSessions,publicSession,progress,approvalBroker});
// Independent scheduler has its own state/IPC and deliberately survives this UI core.
if(!storeBuild)require('../app/background/background-handlers.cjs').install({handlers,projectRoot:options.projectRoot,root:()=>root});
async function completeWithCurrentModel(messages,signal,maxTokens=5000,model=settings.model) {
  const value=await callDeepSeek(getKey(model),model,withReasoning({model,messages,response_format:{type:'json_object'},max_tokens:maxTokens},'none'),signal);
  const choice=value.choices?.[0];
  if(choice?.finish_reason==='length')throw Object.assign(Error('模型输出超过长度限制'),{code:'MODEL_JSON_FORMAT'});
  if(choice?.finish_reason!=='stop'||typeof choice.message?.content!=='string')throw Error('模型还未返回完整参数');
  const fenced=choice.message.content.trim().match(/^\x60{3}(?:json)?\s*\n([\s\S]*?)\n\x60{3}$/i);
  try{return JSON.parse(fenced?fenced[1]:choice.message.content)}catch{throw Object.assign(Error('模型没有返回有效 JSON'),{code:'MODEL_JSON_FORMAT'})}
}
require('../app/notebook/record-capture.cjs').install({handlers,completeJSON:completeWithCurrentModel,getSettings:()=>settings,modelInfo,activeCalls,
 lab:(method,params)=>engine({action:'lab',root:path.join(root,'research-workbench'),method,params})});
require('../app/research/project-links.cjs').install({handlers,completeJSON:completeWithCurrentModel});
const marketplace=require('../app/workflows/workbench-market.cjs');
const closeMarket=(storeBuild?marketplace.installStore:marketplace.install)({
 handlers,options,current,publicSession,saveSessions,activeCalls,progress,engine,getRoot:()=>root,
 research,notebookState:args=>handlers.notebookState(args),
 createSession:()=>{const session=makeSession();sessions.unshift(session);return session},
 getLanguage:()=>preferences.read(settings.preferences).language,
 completeJSON:completeWithCurrentModel,canRecommend:(model=settings.model)=>{
  if(settings.networkMode==='offline')return false;
  try{return Boolean(getKey(model))}catch{return false}
 },
 supportsImages:(model=settings.model)=>Boolean(modelInfo(model)?.vision),
});
return {handlers,initialize,close:()=>{providerReachability.close();chatGPT.close();for(const c of activeCalls.values())c.abort();sessionKeys.clear();keychainKeys.clear();return Promise.allSettled([knowledge.close(),labRuntime.close(),Promise.resolve(referenceRuntime.close?.()),library.close(),Promise.resolve().then(closeMarket)]);},get root(){return root}};
}
module.exports={createStudio};
