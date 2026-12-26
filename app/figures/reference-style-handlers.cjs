'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const reference=require('./reference-style.cjs'),skills=require('./plot-skills.cjs'),wb=require('./workbench.cjs'),{profile}=require('../agent/agent-permissions.cjs'),{modelInfo,providerFor}=require('../models/model-options.cjs');
const TTL=15*60*1000;
const library=require('./style-references.cjs'),styleMemory=require('./style-memory.cjs');
function install(options){
 const {handlers:h,current,activeCalls,request,saveSettings,saveSessions,publicSession,applyStyle,previewStyle}=options;
 const drafts=new Map();
 let libraryQueue=Promise.resolve();
 const writable=s=>{if(profile(s)==='read_only')throw Error('当前为只读分析，未导入、保存或应用参考风格。');};
 const idle=s=>{if(activeCalls.has(s.id))throw Error('请等待当前任务完成');};
 const discard=id=>{const draft=drafts.get(id);drafts.delete(id);if(draft?.preview&&options.cleanupPreview)Promise.resolve(options.cleanupPreview(draft.preview)).catch(()=>{});};
 const prune=()=>{for(const [id,d] of drafts)if(d.expiresAt<Date.now())discard(id);while(drafts.size>16)discard(drafts.keys().next().value);};
 const publicReference=r=>({referenceId:r.referenceId,name:r.name,sha256:r.sha256,mime:r.mime,bytes:r.bytes,width:r.width,height:r.height,preview:r.path,source:r.source,createdAt:r.createdAt});
 const publicDraft=d=>({draftId:d.draftId,name:d.name,description:d.description,styleDefaults:structuredClone(d.styleDefaults),caveats:[...d.caveats],provenance:structuredClone(d.provenance),reference:publicReference(d.reference),targetArtifactId:d.target.artifactId,targetFigureId:d.target.figureId,expiresAt:d.expiresAt,...(d.preview?{preview:structuredClone(d.preview)}:{})});
 function checkedDraft(s,draftId,{target=false}={}){
  prune();const d=drafts.get(draftId);if(!d||d.sessionId!==s.id)throw Error('参考风格草稿已过期，请重新分析');
  if(target&&JSON.stringify(reference.target(s))!==JSON.stringify(d.target))throw Error('目标图或版本已改变，请重新分析并预览');
  return d;
 }
 async function use(s,action){idle(s);const controller=new AbortController();activeCalls.set(s.id,controller);try{return await action(controller.signal)}finally{if(activeCalls.get(s.id)===controller)activeCalls.delete(s.id)}}
 async function importImage(s,{path:file,source=''},{analysisOnly=false,displayName,verifiedImage}={}){
  // A verified library PNG may predate lossless compression. Preserve its
  // fingerprint and avoid reading a mutable file twice across validation.
  if(!analysisOnly)writable(s);source=reference.source(source);const image=verifiedImage||await reference.readImage(file),sourceSha256=image.sha256,originalBytes=image.bytes.length,existing=(s.referenceStyleImages||[]).find(r=>(verifiedImage?r.sha256:r.sourceSha256||r.sha256)===sourceSha256&&r.source===source);
  if(existing)return publicReference(existing);
  if((s.referenceStyleImages||[]).length>=64)throw Error('每个聊天最多保存 64 张参考图');
  if(!verifiedImage){image.bytes=await require('./png-storage.cjs').compactPNG(image.bytes);image.sha256=reference.hash(image.bytes);}
  const referenceId=randomUUID(),dir=path.join(options.root,'reference-styles',s.id,referenceId);
  await fs.mkdir(dir,{recursive:true});const copied=path.join(dir,'reference'+image.extension);
  await fs.writeFile(copied,image.bytes,{flag:'wx',mode:0o400});
  const r={referenceId,sessionId:s.id,name:(displayName||path.basename(file)).slice(0,160),sha256:image.sha256,sourceSha256,originalBytes,mime:image.mime,bytes:image.bytes.length,width:image.width,height:image.height,path:copied,source,createdAt:Date.now()};
  await fs.writeFile(path.join(dir,'reference.json'),JSON.stringify({...r,path:path.basename(copied)}));
  s.referenceStyleImages=[...(s.referenceStyleImages||[]),r];
  try{await saveSessions();}catch(error){s.referenceStyleImages=s.referenceStyleImages.filter(x=>x.referenceId!==referenceId);throw error;}
  return publicReference(r);
 }
 async function getImage(s,referenceId){
  const r=(s.referenceStyleImages||[]).find(x=>x.referenceId===referenceId&&x.sessionId===s.id);if(!r)throw Error('参考图不存在或不属于当前聊天');
  // Reject path tampering, directory symlinks and reference changes after import.
  if(!/^[a-f\d-]{36}$/i.test(r.referenceId)||!['image/png','image/jpeg'].includes(r.mime))throw Error('参考图记录无效');
  const expected=path.join(options.root,'reference-styles',s.id,r.referenceId,'reference'+(r.mime==='image/png'?'.png':'.jpg'));
  if(path.resolve(r.path)!==path.resolve(expected))throw Error('参考图路径无效');
  const rootReal=await fs.realpath(options.root),expectedReal=path.join(rootReal,'reference-styles',s.id,r.referenceId,path.basename(expected));
  if(await fs.realpath(expected)!==expectedReal)throw Error('参考图不允许符号链接或外部路径');
  const image=await reference.readImage(expected);if(image.sha256!==r.sha256||image.mime!==r.mime||image.bytes.length!==r.bytes)throw Error('参考图已改变，请重新导入');
  return {reference:r,image};
 }
 async function analyze(s,{referenceId,model=options.settings.model,source},signal){
  if(!modelInfo(model)?.vision)throw Error('当前模型不支持图像理解，请明确选择已配置的视觉模型');
  if(options.settings.networkMode==='offline')throw Error('离线模式不能分析参考图；已有草稿仍可本地预览或应用');
  const {reference:r,image}=await getImage(s,referenceId),target=reference.target(s);
  const {barSample,...result}=await reference.analyze({model,image,request,signal});
  let gradientSource,measurements;
  if(result.styleDefaults.bar_gradient&&barSample&&options.sampleBarGradient){
   const colors=await options.sampleBarGradient(r.path,barSample,signal).catch(()=>null);
   signal?.throwIfAborted();
   if(colors){result.styleDefaults=reference.style({...result.styleDefaults,bar_gradient:colors});gradientSource='reference_pixels';}
  }
  const provenance={schema:1,kind:'reference-appearance',referenceId:r.referenceId,referenceSha256:r.sha256,referenceName:r.name,referenceMime:r.mime,referenceBytes:r.bytes,referenceDimensions:{width:r.width,height:r.height},source:reference.source(source===undefined?r.source:source),model,provider:providerFor(model),analyzedAt:Date.now(),styleDefaults:structuredClone(result.styleDefaults),styleSha256:reference.hash(JSON.stringify(result.styleDefaults)),caveats:result.caveats,scientificDataTransferred:false};
  if(options.measureReference){
   measurements=await options.measureReference(r.path,result.styleDefaults,s.config?.style?.width_mm,signal).catch(()=>null);
   signal?.throwIfAborted();
   if(measurements){result.styleDefaults=reference.style({...result.styleDefaults,...measurements.style});provenance.geometry=measurements.geometry;provenance.pixelMeasurements=measurements;provenance.styleDefaults=structuredClone(result.styleDefaults);provenance.styleSha256=reference.hash(JSON.stringify(result.styleDefaults));result.caveats.push('已按原图像素比例校准大小；单幅图保留参考画框比例，数值仍来自自己的数据。');}
  }
  if(gradientSource)provenance.gradientSource=gradientSource;
  const d={...result,draftId:randomUUID(),sessionId:s.id,reference:r,target,provenance,expiresAt:Date.now()+TTL};
  signal?.throwIfAborted();prune();drafts.set(d.draftId,d);prune();return publicDraft(d);
 }
 function guardApply(s,d,{preview=false}={}){
  if(!preview)writable(s);if(!s.artifact)throw Error('先用自己的数据绘制一张图，再应用参考风格');
  if(s.nativeAllowedFigures?.length&&!s.nativeAllowedFigures.includes(s.activeFigureId))throw Error('当前图超出 @ 引用范围');
  if(s.config?.plot_type==='custom'&&(Object.values(s.editLocks||{}).some(Boolean)||s.labAnalysis))throw Error('通用代码图存在显式锁或已归档分析，不能通过参考风格绕过');
  wb.guard(s,{style:reference.style(d.styleDefaults)});
 }
 async function preview(s,{draftId},signal){
  const d=checkedDraft(s,draftId,{target:true});guardApply(s,d,{preview:true});if(!previewStyle)throw Error('当前宿主尚未提供参考风格图像预览');
  const result=await previewStyle(structuredClone(s),{style:structuredClone(d.styleDefaults),provenance:structuredClone(d.provenance)},signal);
  signal?.throwIfAborted();checkedDraft(s,draftId,{target:true});if(d.preview&&options.cleanupPreview)await Promise.resolve(options.cleanupPreview(d.preview)).catch(()=>{});d.preview=result;return publicDraft(d);
 }
 async function apply(s,{draftId},signal){
  const d=checkedDraft(s,draftId,{target:true});guardApply(s,d);await getImage(s,d.reference.referenceId);
  if(!applyStyle)throw Error('当前宿主未配置参考风格应用');signal?.throwIfAborted();
  await applyStyle(s,{style:structuredClone(d.styleDefaults),provenance:structuredClone(d.provenance)},signal);
  const chart=styleMemory.chartKind(s.config,s.figures?.find(f=>f.id===s.activeFigureId)?.title,s.artifact);
  if(chart)await saveLibrary(s,{draftId,chartKind:chart});
  // Retain reviewed draft for optional Skill saving, but its target token prevents repeat apply.
  d.appliedAt=Date.now();if(d.preview&&options.cleanupPreview){await Promise.resolve(options.cleanupPreview(d.preview)).catch(()=>{});delete d.preview;}return publicSession(s);
 }
 async function save(s,{draftId,name,appliesTo}){
  writable(s);const d=checkedDraft(s,draftId);if((options.settings.plotSkills||[]).length>=24)throw Error('最多保存 24 个 Skill，请先删除不用的项');
  const item=skills.validate({name:name===undefined?d.name:name,description:d.description,appliesTo:appliesTo||skills.TYPES.filter(t=>t!=='micrograph'),steps:['核对当前数据、单位与标签；只应用白名单外观。','依据实际系列顺序检查配色，并在应用前查看预览。','参考图不作为数据、坐标范围、分析方法或实验结论的来源。'],styleDefaults:d.styleDefaults,preferences:[]});
  const skill={...item,id:randomUUID(),createdAt:Date.now(),updatedAt:Date.now(),referenceStyle:structuredClone(d.provenance)};
  const previous=options.settings.plotSkills;options.settings.plotSkills=[...(previous||[]),skill];try{await saveSettings();}catch(error){options.settings.plotSkills=previous;throw error;}
  return {skill,session:publicSession(s),guidance:'已保存为可复用 Skill。请选择适用图类后激活；此保存操作不会改图或设置全局偏好。'};
 }
 async function saveLibrary(s,{draftId,chartKind},{agent=false}={}){
  writable(s);const d=checkedDraft(s,draftId);await getImage(s,d.reference.referenceId);
  const chart=library.kind(chartKind),result=entry=>agent?{saved:true,kind:entry.kind,name:entry.name,referenceSha256:entry.reference.sha256,updatedAt:entry.updatedAt,automaticReuse:true}:{entry,session:publicSession(s)};
  // A retried tool call must not append another memory message or rewrite settings.
  if(d.savedLibraries?.get(chart)===library.current(options.settings,chart)){
   const entry=d.savedLibraries?.get(chart);if(entry)return result(entry);
  }
  const action=()=>library.store({root:options.root,settings:options.settings,saveSettings,draft:d,chartType:chartKind,figureId:s.activeFigureId});
  const pending=libraryQueue.then(action);libraryQueue=pending.catch(()=>{});const entry=await pending;
  s.messages??=[];s.messages.push({id:randomUUID(),role:'assistant',kind:'local_memory',text:'已记住「'+(library.list(options.settings).find(x=>x.kind===entry.kind)?.label||entry.kind)+'」的参考风格；下次绘制同类图会自动使用。',createdAt:Date.now()});await saveSessions();
  (d.savedLibraries??=new Map()).set(chart,entry);
  return result(entry);
 }
 h.saveStyleReference=async({id,...args})=>{const s=current(id);return use(s,()=>saveLibrary(s,args))};
 h.styleReferenceLibrary=async()=>({items:library.list(options.settings).map(item=>({...item,processingMemories:(options.settings.dataMemory||[]).filter(m=>m.processing?.kind===item.kind||item.kind==='nyquist'&&m.processing?.type==='nyquist_pairs').map(m=>({name:m.name,state:m.state,method:m.processing.type}))})),kinds:styleMemory.KINDS.map(kind=>({kind,label:require('./plot-actions.cjs').PLOT_NAMES[kind]||kind}))});
 h.loadStyleReference=async({id,kind,asDraft=false,sha256,updatedAt})=>{
  const s=current(id);
  return use(s,async signal=>{
   writable(s);
   const item=library.current(options.settings,kind);
   if(!item)throw Error('该图型还没有参考');
   const r=item.reference;
   if((sha256!==undefined&&sha256!==r.sha256)||(updatedAt!==undefined&&item.updatedAt!==updatedAt))throw Error('参考已更新，请重新打开参考库');
   if(!/^[a-f0-9]{64}$/.test(r.sha256)||!['image/png','image/jpeg'].includes(r.mime))throw Error('参考图库记录无效');
   const file=path.join('style-library',r.sha256,r.mime==='image/jpeg'?'reference.jpg':'reference.png');
   const expected=path.join(options.root,file);
   if(path.resolve(r.path)!==path.resolve(expected)||await fs.realpath(expected)!==path.join(await fs.realpath(options.root),file))throw Error('参考图库路径无效');
   const image=await reference.readImage(expected);
   if(image.sha256!==r.sha256||image.mime!==r.mime||image.bytes.length!==r.bytes)throw Error('参考图库文件校验失败');
   // Keep the image-only picker API. A draft reuses the verified, stored
   // appearance without a model call or accepting client-supplied styles.
   const args={path:expected,source:r.source||item.name};
   if(asDraft!==true)return importImage(s,args,{verifiedImage:image});
   const styleDefaults=reference.style(item.styleDefaults),provenance=structuredClone(item.provenance);
   const styleHash=reference.hash(JSON.stringify(styleDefaults));
   if(provenance?.referenceSha256!==r.sha256)throw Error('参考样式与原图不匹配，请重新提取');
   if(provenance.styleSha256!==styleHash){
    // user-memory updates the local defaults as a chart is edited. The
    // extraction digest describes the original appearance, not those edits.
    if(!['draft','confirmed'].includes(item.preferenceState)||!provenance.styleDefaults||
      provenance.styleSha256!==reference.hash(JSON.stringify(provenance.styleDefaults)))throw Error('参考样式校验失败，请重新提取');
    provenance.originalStyleSha256??=provenance.styleSha256;
    Object.assign(provenance,{styleDefaults:structuredClone(styleDefaults),styleSha256:styleHash,preferenceState:item.preferenceState});
   }
   signal.throwIfAborted();
   const copy=await importImage(s,args,{verifiedImage:image}),{reference:local}=await getImage(s,copy.referenceId);
   if(local.sha256!==r.sha256||item!==library.current(options.settings,kind))throw Error('参考已更新，请重新打开参考库');
   signal.throwIfAborted();
   const draft={draftId:randomUUID(),sessionId:s.id,reference:local,target:reference.target(s),
    name:item.name,description:'已保存的图形外观，仅复用配色、线条和排版等样式。',styleDefaults,
    caveats:Array.isArray(provenance.caveats)?provenance.caveats:[],
    provenance:{...provenance,referenceId:local.referenceId,reusedFromLibrary:true},
    expiresAt:Date.now()+TTL,savedLibraries:new Map([[kind,item]])};
   drafts.set(draft.draftId,draft);prune();return publicDraft(draft);
  });
 };
 h.removeStyleReference=async({id,kind,sha256,updatedAt})=>{
  const s=current(id);
  return use(s,async signal=>{
   const action=async()=>{
    signal.throwIfAborted();writable(s);
    const item=library.current(options.settings,kind);
    if(!item||!sha256||item.reference.sha256!==sha256||(updatedAt!==undefined&&updatedAt!==item.updatedAt))throw Error('参考已更新，请重新打开参考库');
    const previous=options.settings.styleReferences;
    // Only unbind automatic reuse. Other chart kinds, sessions and figure
    // versions can still refer to these exact bytes.
    options.settings.styleReferences=previous.filter(entry=>entry!==item);
    try{await saveSettings();}catch(error){options.settings.styleReferences=previous;throw error;}
    return {removed:true,kind};
   };
   const pending=libraryQueue.then(action);libraryQueue=pending.catch(()=>{});return pending;
  });
 };
 h.importChatImage=async({id,base64,name})=>{const s=current(id);return (async()=>{
  writable(s);if(typeof base64!=='string'||base64.length>17*1024**2||!/^[A-Za-z0-9+/]*={0,2}$/.test(base64))throw Error('粘贴图片超过大小限制或格式无效');
  const bytes=Buffer.from(base64,'base64');if(bytes.length>reference.MAX_IMAGE_BYTES)throw Error('请选择 12 MB 以内的图片');
  const format=reference.dimensions(bytes),folder=path.join(options.root,'cache','clipboard-images');await fs.mkdir(folder,{recursive:true,mode:0o700});const file=path.join(folder,randomUUID()+format.extension);
  const displayName=(typeof name==='string'?path.basename(name).replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,120):'')||'粘贴的图片'+format.extension;
  try{await fs.writeFile(file,bytes,{flag:'wx',mode:0o600});return await importImage(s,{path:file,source:'聊天图片：'+displayName},{displayName});}finally{await fs.rm(file,{force:true});}
 })()};
 h.importReferenceStyleImage=async({id,...args})=>{const s=current(id);return importImage(s,args)};
 h.analyzeReferenceStyle=async({id,...args})=>{const s=current(id);return use(s,signal=>analyze(s,args,signal))};
 h.previewReferenceStyle=async({id,...args})=>{const s=current(id);return use(s,signal=>preview(s,args,signal))};
 h.applyReferenceStyle=async({id,...args})=>{const s=current(id);return use(s,signal=>apply(s,args,signal))};
 h.saveReferenceStyle=async({id,...args})=>{const s=current(id);return use(s,()=>save(s,args))};
 h.referenceStyleState=async({id})=>{const s=current(id);prune();return {references:(s.referenceStyleImages||[]).map(publicReference),drafts:[...drafts.values()].filter(d=>d.sessionId===id).map(publicDraft)}};
 // Internal entrypoints let an already-authorized Agent task reuse its existing cancellation/lock.
 return {importImage,getImage,analyze,preview,apply,save,saveLibrary,close:async()=>{const values=[...drafts.values()];drafts.clear();await Promise.allSettled(values.filter(d=>d.preview).map(d=>options.cleanupPreview?.(d.preview)))}};
}
module.exports={install,TTL};
