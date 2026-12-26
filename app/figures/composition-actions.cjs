'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID:uuid}=require('node:crypto');
const {withReasoning}=require('../models/model-options.cjs');
const preferences=require('../workspace/preferences.cjs');
const {initialConfig}=require('../workspace/session-lifecycle.cjs');
const figures=require('./figures.cjs');
const compositionLayout=require('./composition-layout.cjs');

function install({handlers,getRoot,getSettings,getKey,dataset,datasets,current,media,activeCalls,engine,
  progress,saveSessions,publicSession,pendingCleanup,callDeepSeek}){
async function applyComposition(s,raw,text,controller){
 const root=getRoot();
 const allowed=['composition','figure_action','figure_id','figure_title'];if(Object.keys(raw).some(k=>!allowed.includes(k)))throw Error('组图不能混入曲线编辑参数，请单独修改子图');
 const spec=raw.composition;if(!spec||typeof spec!=='object'||Array.isArray(spec)||Object.keys(spec).some(k=>!['panels','layout'].includes(k)))throw Error('组图参数无效');
 if(raw.figure_action&&!['new','edit'].includes(raw.figure_action))throw Error('组图操作无效');if(raw.figure_action==='new'&&raw.figure_id)throw Error('新组图不能指定已有图');
 if(raw.figure_id){if(s.nativeAllowedFigures?.length&&!s.nativeAllowedFigures.includes(raw.figure_id))throw Error('组图编辑超出 @ 范围');figures.select(s,raw.figure_id);}
 const previous=s.config.plot_type==='composition'?s.config.composition:null,previousArtifact=previous?s.artifact:null;
 const panels=spec.panels??previous?.panels;let layout={...previous?.layout,...spec.layout};
 if(!Array.isArray(panels)||panels.length<2||panels.length>12)throw Error('组图需要 2–12 张已绘制图表或导入图片');
 if(spec.layout?.columns!==undefined && spec.layout.frames===undefined)delete layout.frames;
 layout=compositionLayout.normalizeLayout(layout,panels.length);
 const sources=[],frozen=[];
 for(let i=0;i<panels.length;i++){
  const p=panels[i];if(!p||typeof p!=='object'||Object.keys(p).some(k=>!['figure_id','dataset_id','artifact_id','label'].includes(k))||!!p.figure_id===!!p.dataset_id)throw Error('每个面板必须明确指定一张图表或图片');
  if(p.label!==undefined&&(typeof p.label!=='string'||[...p.label].length>12||/[\r\n]/.test(p.label)))throw Error('面板标签最多 12 个字符');
  if(p.figure_id){if(s.nativeAllowedFigures?.length&&!s.nativeAllowedFigures.includes(p.figure_id)&&p.figure_id!==raw.figure_id&& !previous?.panels.some(x=>x.figure_id===p.figure_id))throw Error('组图包含 @ 范围之外的图');
   const f=s.figures.find(f=>f.id===p.figure_id),a=p.artifact_id?f?.versions.find(a=>a.id===p.artifact_id):f?.artifact;
   const old=previous?.panels.findIndex(x=>x.figure_id===p.figure_id&&x.artifact_id===p.artifact_id)??-1;
   if(!a&&!(old>=0&&previousArtifact))throw Error('组图源图或版本不存在，请重新选择');
   if(a?.config?.plot_type==='composition')throw Error('请选原始子图，暂不嵌套已有组图');
   const artifact=a?.out||path.join(previousArtifact.out,'panels',String(old+1));const artifactId=a?.id||p.artifact_id;
   sources.push({artifact,figure_id:p.figure_id,artifact_id:artifactId,version:a?.versionNumber,title:f?.title||'Frozen panel',...(p.label!==undefined?{label:p.label}:{})});frozen.push({...p,artifact_id:artifactId});
  }else{if(s.nativeAllowedDatasets?.length&&!s.nativeAllowedDatasets.includes(p.dataset_id))throw Error('组图图片超出 @ 范围');if(!s.datasetEntries?.some(e=>e.id===p.dataset_id))throw Error('图片不属于此工作区');const d=dataset(p.dataset_id);if(d.context.kind!=='micrograph')throw Error('原始表格需要先绘制成图；组图不能凭空绘制数据');sources.push({dataset_id:d.id,title:d.title,image:path.join(path.dirname(d.path),'preview.png'),raw:d.path,metadata:d.metadata,origin:d.origin,...(p.label!==undefined?{label:p.label}:{})});frozen.push(p);}
 }
 if(raw.figure_title!==undefined&&(typeof raw.figure_title!=='string'||!raw.figure_title.trim()||raw.figure_title.length>80))throw Error('图名需要 1–80 个字符');
 if(!previous||raw.figure_action==='new')figures.create(s,raw.figure_title||'科研组图');
 const f=s.figures.find(f=>f.id===s.activeFigureId);if(raw.figure_title)f.title=raw.figure_title;
 const config={...initialConfig(),plot_type:'composition',composition:{panels:frozen,layout}},out=path.join(root,'projects',s.id,uuid());
 let result;try{result=await engine({action:'compose',sources,layout,config,out,instruction:text},controller.signal);controller.signal.throwIfAborted();}catch(e){await fs.rm(out,{recursive:true,force:true});throw e;}
 s.config=config;s.template=config.template;s.recipe=null;s.templateSample=null;s.artifact={...result,out,id:uuid(),createdAt:Date.now()};for(const old of figures.commit(s,s.artifact))pendingCleanup.add(old.out);
 return {figureId:f.id,title:f.title,artifact:s.artifact,changes:['组合 '+panels.length+' 个独立面板，保留各源图版本']};
}
const panelKey=p=>[p.figure_id||'',p.artifact_id||'',p.dataset_id||''].join(':');
function compositionItems(s,figureId){
 const items=s.figures.filter(f=>f.artifact&&f.config.plot_type!=='composition').map(f=>({key:panelKey({figure_id:f.id,artifact_id:f.artifact.id}),title:f.title,preview:media.thumbnail(f.artifact),panel:{figure_id:f.id,artifact_id:f.artifact.id}}));
 for(const entry of s.datasetEntries||[]){const d=datasets.get(entry.id);if(d?.context.kind==='micrograph')items.push({key:panelKey({dataset_id:d.id}),title:d.title,preview:path.join(path.dirname(d.path),'preview.png'),panel:{dataset_id:d.id}})}
 const base=s.figures.find(f=>f.id===figureId&&f.config.plot_type==='composition');
 for(const [i,p] of (base?.config.composition?.panels||[]).entries())if(!items.some(x=>x.key===panelKey(p)))items.push({key:panelKey(p),title:base.artifact.project.panel_sources?.[i]?.title||'Panel '+(i+1),preview:path.join(base.artifact.out,'panels',String(i+1),'figure.png'),panel:{...p}});
 return items;
}
function checkedCompositionDraft(s,draft,baseArtifactId){
 if(!draft||typeof draft!=='object'||Array.isArray(draft)||Object.keys(draft).some(k=>!['composition','figure_id','figure_action','figure_title'].includes(k)))throw Error('组图草稿格式无效');
 const spec=draft.composition;
 if(!spec||Object.keys(spec).some(k=>!['panels','layout'].includes(k))||!Array.isArray(spec.panels)||spec.panels.length<2||spec.panels.length>12)throw Error('请加入 2–12 张图表或图片');
 const base=draft.figure_id?s.figures.find(f=>f.id===draft.figure_id):null;
 if(draft.figure_id&&(!base||base.config.plot_type!=='composition'||base.artifact?.id!==baseArtifactId))throw Error('组图版本已变化，请重新打开组图编辑');
 if(draft.figure_id&&draft.figure_action==='new')throw Error('新组图不能指定已有图');
 const items=compositionItems(s,draft.figure_id);
 for(const p of spec.panels){if(!p||typeof p!=='object'||Object.keys(p).some(k=>!['figure_id','artifact_id','dataset_id','label'].includes(k))||!!p.figure_id===!!p.dataset_id||!items.some(x=>x.key===panelKey(p)))throw Error('组图来源已失效，请重新选择');if(p.label!==undefined&&(typeof p.label!=='string'||[...p.label].length>12||/[\r\n]/.test(p.label)))throw Error('面板标签最多 12 个字符');}
 return {...draft,composition:{panels:structuredClone(spec.panels),layout:compositionLayout.normalizeLayout(spec.layout,spec.panels.length)}};
}
handlers.compositionEditor=async({id})=>{
 const s=current(id),existing=s.config.plot_type==='composition'&&s.artifact,items=compositionItems(s,existing?s.activeFigureId:null);
 const panels=existing?structuredClone(s.config.composition.panels):items.slice(0,Math.min(4,items.length)).map(i=>i.panel);
 const layout=compositionLayout.normalizeLayout(existing?s.config.composition.layout:{},Math.max(1,panels.length));layout.frames=compositionLayout.framesFor(layout,Math.max(1,panels.length));if(!panels.length)layout.frames=[];
 return {items,draft:{composition:{panels,layout},...(existing?{figure_id:s.activeFigureId}:{figure_action:'new'}),figure_title:existing?s.figures.find(f=>f.id===s.activeFigureId).title:'科研组图'},baseArtifactId:existing?s.artifact.id:null};
};
handlers.saveComposition=async({id,draft,baseArtifactId})=>{
 const s=current(id);if(activeCalls.has(id))throw Error('请等待上一项操作完成');const checked=checkedCompositionDraft(s,draft,baseArtifactId),controller=new AbortController(),working=structuredClone(s);activeCalls.set(id,controller);
 try{progress(id,'render','正在生成组图…');const result=await applyComposition(working,checked,'用户拖动排版，保留源数据与图形元素',controller);require('../workspace/commit-session.cjs')(s,working);s.messages.push({id:uuid(),role:'assistant',text:'已保存「'+result.title+'」 · v'+result.artifact.versionNumber+'。各子图保持独立可编辑，源数据与图形内容未改变。',kind:'composition',figureId:result.figureId,artifactId:result.artifact.id,createdAt:Date.now()});await saveSessions();return publicSession(s)}finally{activeCalls.delete(id);progress(id,'done','已完成')}
};
handlers.polishComposition=async({id,draft,baseArtifactId,text='按当前布局整理对齐、间距与面板标签，保留相对位置和大小。'})=>{
 const settings=getSettings();
 const s=current(id);if(activeCalls.has(id))throw Error('请等待上一项操作完成');if(typeof text!=='string'||!text.trim()||text.length>2000)throw Error('排版指令需要 1–2000 个字符');
 const checked=checkedCompositionDraft(s,draft,baseArtifactId),items=compositionItems(s,draft.figure_id),key=getKey(),controller=new AbortController();activeCalls.set(id,controller);
 try{progress(id,'plan','AI 正在整理当前排版…');const panels=checked.composition.panels.map(p=>({...p,title:items.find(x=>x.key===panelKey(p))?.title}));
 const answer=await callDeepSeek(key,settings.model,withReasoning(compositionLayout.polishBody(settings.model,text,checked.composition.layout,panels,preferences.read(settings.preferences).language),settings.reasoningEffort),AbortSignal.any([controller.signal,AbortSignal.timeout(60000)]));controller.signal.throwIfAborted();
 const result=compositionLayout.parsePolish(answer,checked.composition.layout,panels.length);checked.composition.layout=result.layout;if(result.labels)checked.composition.panels.forEach((p,i)=>p.label=result.labels[i]);
 const message=(result.message||'已按当前布局整理对齐和间距。')+'\n排版预览已更新，点击“应用组图”保存。';
 s.messages.push({id:uuid(),role:'user',text,kind:'composition',createdAt:Date.now()},{id:uuid(),role:'assistant',text:message,kind:'composition',createdAt:Date.now()});await saveSessions();
 return {draft:checked,session:publicSession(s),message};
 }finally{activeCalls.delete(id);progress(id,'done','已完成')}
};

 return {applyComposition};
}

module.exports={install};
