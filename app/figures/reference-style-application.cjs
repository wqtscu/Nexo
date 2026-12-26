'use strict';
// Rendering adapter: stage immutable outputs, verify scientific invariants, then commit once.
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const reference=require('./reference-style.cjs'),wb=require('./workbench.cjs'),codePlot=require('./code-plot.cjs');
const clone=structuredClone,equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function alternateShade(color){
 const channels=color.slice(1).match(/../g).map(hex=>parseInt(hex,16));
 const luminance=channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;
 const endpoint=luminance>127?0:255;
 return '#'+channels.map(value=>Math.round(.6*value+.4*endpoint).toString(16).padStart(2,'0')).join('').toUpperCase();
}
function appearancePatch(config,raw,series=[]){
 const style=reference.style(raw),prior=config.style||{},patch={...style};
 // Keep manually positioned legends and the charge/discharge line convention.
 if(prior.legend_bbox||prior.legend==='none')delete patch.legend;
 if(config.plot_type==='gcd')delete patch.line_style;
 if(style.axes_background!==undefined)patch.axes_gradient=null;
 if(style.font_pt!==undefined){for(const key of ['label_font_pt','title_font_pt'])patch[key]=style.font_pt;patch.tick_font_pt=Math.min(30,style.font_pt);if(style.legend_font_pt===undefined)patch.legend_font_pt=style.font_pt;}
 if(style.palette_colors){patch.colors={};patch.series_colors=null;}
 const conflicts=new Set(Object.keys(patch));
 if(style.palette_colors)conflicts.add('color');
 if(style.font_pt!==undefined)conflicts.add('font_pt');
 const remapEntry=(entry,kind)=>{const out={...entry};for(const key of conflicts)if(Object.hasOwn(entry,key)&&(key!=='color'||kind==='series_styles'))out[key]=null;if(style.palette_colors&&kind==='series_styles')for(const key of ['marker_face','marker_edge'])if(entry[key]&&entry[key]===entry.color)out[key]=null;return out;};
 for(const key of ['series_styles','component_styles'])if(prior[key]&&Object.keys(prior[key]).length){
  patch[key]=Object.fromEntries(Object.entries(prior[key]).map(([id,value])=>[id,remapEntry(value,key)]));
 }
 if(config.plot_type==='cycling_ce'&&style.palette_colors&&series.length){
  const palette=[...new Set(style.palette_colors.map(color=>color.toUpperCase()))];
  if(palette.length===1)palette.push(alternateShade(palette[0]));
  const cellKey=item=>JSON.stringify([item.source_dataset_id,item.cell_id]);
  const cells=[...new Set(series.map(cellKey))];
  const styles=new Map(Object.entries(patch.series_styles||{}));
  for(const item of series){
   if(item.derived_id)continue;
   const label=item.cell_id+' CE';
   const efficiency=item.key===label||item.key.endsWith(' · '+label);
   const index=cells.indexOf(cellKey(item))+Number(efficiency);
   styles.set(item.key,{...styles.get(item.key),color:palette[index%palette.length],...(efficiency?{line_style:'--'}:{})});
  }
  patch.series_styles=Object.fromEntries(styles);
 }
 // Existing explicit point/segment styling can carry scientific meaning. Preserve it.
 return {style:patch};
}
async function readWithin(dir,name){
 if(typeof name!=='string'||path.isAbsolute(name)||name.split(/[\\/]/).some(x=>x==='..'||x===''))throw Error('图表快照路径无效');
 const base=await fs.realpath(dir),file=path.join(base,name);if(await fs.realpath(file)!==file||!file.startsWith(base+path.sep))throw Error('图表快照路径越界或包含符号链接');
 const stat=await fs.stat(file);if(!stat.isFile()||stat.size>256*1024**2)throw Error('图表快照文件无效或过大');return fs.readFile(file);
}
async function verified(out){
 const project=JSON.parse(await readWithin(out,'project.json')),proof=project.reproducibility;if(!proof)throw Error('此图缺少可核验的可复现快照，请先重新绘制');
 const checked={...proof.files};
 if(!proof.files){Object.assign(checked,{'config.json':project.config_sha256,'plot_data.csv':project.plot_data_sha256,'metadata.json':project.metadata_sha256,[project.data||'input.csv']:project.input_sha256,'plot_spec.json':proof.plot_spec_sha256,'code/visualizer.py':proof.visualizer_sha256,'code/reproduce.py':proof.reproducer_sha256,...proof.extra_files});if(proof.native_pptx_sha256)checked['code/native_pptx.py']=proof.native_pptx_sha256;for(const [ext,digest] of Object.entries(proof.expected_figures||{}))checked['figure.'+ext]=digest;for(const [name,digest] of Object.entries(proof.font_sha256||{}))checked['code/fonts/'+name]=digest;}
 for(const input of project.inputs||[])Object.assign(checked,{[input.data]:input.input_sha256,[input.metadata]:input.metadata_sha256});
 if(!Object.keys(checked).length)throw Error('图表快照没有校验记录');
 for(const [name,digest] of Object.entries(checked))if(typeof digest!=='string'||reference.hash(await readWithin(out,name))!==digest)throw Error('图版本快照校验失败：'+name);
 const config=JSON.parse(await readWithin(out,'config.json'));return {project,config};
}
function create(options){
 const {paths,engine,figures,saveSessions}=options,previews=new Map();
 const root=()=>typeof options.root==='function'?options.root():options.root;
 const source=p=>p?.referenceSha256?{name:p.referenceName,sha256:p.referenceSha256}:undefined;
 const tempBase=()=>path.join(root(),'cache','reference-style-previews');
 const replace=(target,value)=>{for(const key of Object.keys(target))delete target[key];Object.assign(target,value);};
 async function cleanupPreview(value){
  const id=typeof value==='string'?value:value?.previewId||value?.preview?.previewId;if(!id||!previews.has(id))return false;
  const folder=previews.get(id);previews.delete(id);await fs.rm(folder,{recursive:true,force:true});return true;
 }
 function scope(s,ids){for(const id of ids)if(s.nativeAllowedDatasets?.length&&!s.nativeAllowedDatasets.includes(id))throw Error('参考风格目标包含 @ 数据范围之外的来源');}
 async function managedArtifact(s,out){const base=path.resolve(root(),'projects',s.id),absolute=path.resolve(out);if(!absolute.startsWith(base+path.sep))throw Error('参考风格目标不属于当前聊天');const realRoot=await fs.realpath(root());if(await fs.realpath(absolute)!==path.join(realRoot,path.relative(path.resolve(root()),absolute)))throw Error('目标图表路径包含外部路径或符号链接');}
 async function inputsFor(s,out,project,fallbackId){
  const entries=project.inputs||[];const ids=entries.map(e=>e.dataset_id);if(ids.some(id=>typeof id!=='string'||!id))throw Error('图表输入缺少数据来源标识');scope(s,ids);
  const list=[];for(const item of entries){await readWithin(out,item.data);await readWithin(out,item.metadata);list.push({id:item.dataset_id,title:item.label||item.dataset_id,origin:item.origin,path:path.join(out,item.data),metadata:path.join(out,item.metadata)});}
  if(!entries.length&&fallbackId&&project.input_sha256){scope(s,[fallbackId]);list.push({id:fallbackId,title:fallbackId,path:path.join(out,project.data||'input.csv'),metadata:path.join(out,project.metadata||'metadata.json')});}
  return list;
 }
 async function native(s,a,record,out,style,provenance,signal){
  const patch=appearancePatch(record.config,style,record.project.series),guardState={...s,config:record.config};wb.guard(guardState,patch);
  const config=await engine({action:'validate',config:record.config,patch},signal);wb.guardResolved(guardState,config);
  if(!equal(Object.fromEntries(Object.entries(record.config).filter(([k])=>k!=='style')),Object.fromEntries(Object.entries(config).filter(([k])=>k!=='style'))))throw Error('外观变更触及科学配置，未应用');
  const inputs=await inputsFor(s,a.out,record.project,a.datasetId||s.datasetId);if(!inputs.length)throw Error('原图缺少冻结数据快照，不能安全复刻风格');
  const first=inputs[0];const result=await engine({action:'render',media:'files',path:first.path,metadata:first.metadata,inputs:inputs.map(d=>({dataset_id:d.id,label:d.title,path:d.path,metadata:d.metadata,origin:d.origin,style_reference:source(provenance)})),config:record.config,patch,out,instruction:'仅应用参考图外观，保留冻结的科学数据、标签、范围与分析参数',parent:path.join(a.out,'project.json')},signal);
  if(record.project.plot_data_sha256!==result.project.plot_data_sha256)throw Error('外观渲染改变了计算数据，原版本已保留');
  const before=JSON.parse(await readWithin(a.out,'plot_spec.json')),after=JSON.parse(await readWithin(out,'plot_spec.json'));
  for(const key of ['xlabel','ylabel','capacity_unit','plot_type','point_field_types'])if(!equal(before[key],after[key]))throw Error('外观渲染改变了标签或科学语义，未应用');
  for(const key of ['lab_analysis','lab_records','template_recipe'])if(record.project[key])result.project[key]=clone(record.project[key]);
  result.project.referenceStyle=clone(provenance);await fs.writeFile(path.join(out,'project.json'),JSON.stringify(result.project));
  return {...result,datasetId:a.datasetId||first.id,datasetIds:inputs.map(d=>d.id)};
 }
 async function custom(s,a,record,out,style,provenance,signal){
  if(Object.values(s.editLocks||{}).some(Boolean)||s.labAnalysis||record.project.lab_analysis)throw Error('通用代码图存在显式锁或已归档分析，不能绕过');
  const inputs=await inputsFor(s,a.out,record.project,a.datasetId),original=await readWithin(a.out,'plot.py');let baseArtifact;
  try{const st=await fs.lstat(path.join(a.out,'base'));if(st.isSymbolicLink())throw Error('冻结底图不能为符号链接');if(st.isDirectory())baseArtifact=path.join(a.out,'base');}catch(error){if(error.code!=='ENOENT')throw error;}
  if(baseArtifact){const base=await verified(baseArtifact);scope(s,(base.project.inputs||[]).map(d=>d.dataset_id));}
  const code=original.toString('utf8')+reference.codeAppearanceEdit(style,{geometry:provenance.geometry,chartKind:record.project.chartKind}),job=path.join(root(),'cache','code-jobs',randomUUID());
  const originalRequest=JSON.parse(await readWithin(a.out,'request.json'));
  const result=await codePlot.execute({paths,job,out,inputs,code,sourceReference:source(provenance),style:originalRequest.style||{},referenceStyle:style,chartKind:record.project.chartKind,baseArtifact,signal});
  result.config.style={...record.config.style,...style,...(style.axes_background!==undefined?{axes_gradient:null}:{})};await fs.writeFile(path.join(out,'config.json'),JSON.stringify(result.config));result.project.reproducibility.files['config.json']=reference.hash(await fs.readFile(path.join(out,'config.json')));await fs.writeFile(path.join(out,'project.json'),JSON.stringify(result.project));
  const targetInputs=result.project.inputs||[];if(!equal(targetInputs.map(i=>[i.dataset_id,i.input_sha256,i.metadata_sha256]),(record.project.inputs||[]).map(i=>[i.dataset_id,i.input_sha256,i.metadata_sha256])))throw Error('代码图输入数据发生改变，未应用');
  const oldPresentation=record.project.presentation||a.presentation||[],newPresentation=result.presentation||[];
  if(!equal(oldPresentation.map(p=>[p.title,p.xlabel,p.ylabel,p.projection]),newPresentation.map(p=>[p.title,p.xlabel,p.ylabel,p.projection])))throw Error('代码图重放改变了标题、标签或图类，未应用');
  result.project=await reference.attachProvenance(out,{...provenance,...(result.referenceAppearance?{adaptation:result.referenceAppearance}:{})});return {...result,datasetId:a.datasetId||inputs[0]?.id||null,datasetIds:inputs.map(d=>d.id)};
 }
 async function renderArtifact(s,a,out,style,provenance,signal,depth=0){
  signal?.throwIfAborted();if(depth>2)throw Error('嵌套组图过深，未应用');const record=await verified(a.out);
  if(record.config.plot_type==='composition')return compose(s,a,record,out,style,provenance,signal,depth);
  if(record.config.plot_type==='custom')return custom(s,a,record,out,style,provenance,signal);
  return native(s,a,record,out,style,provenance,signal);
 }
 async function compose(s,a,record,out,style,provenance,signal,depth){
  const recipe=JSON.parse(await readWithin(a.out,'composition.json')),sources=[],panelProvenance=[];let changed=0;
  if(!Array.isArray(recipe.panels)||!recipe.panels.length||recipe.panels.length>12)throw Error('组图冻结面板记录无效');
  const staging=path.join(path.dirname(out),'.reference-panels-'+randomUUID());await fs.mkdir(staging,{recursive:true});
  try{
   for(let index=0;index<recipe.panels.length;index++){
    signal?.throwIfAborted();const panel=recipe.panels[index],frozen=path.join(a.out,'panels',String(index+1)),common=Object.fromEntries(Object.entries(panel).filter(([k])=>['figure_id','artifact_id','version','dataset_id','title','label'].includes(k)));
    if(panel.raster){
     scope(s,[panel.dataset_id].filter(Boolean));const entries=await fs.readdir(frozen),raw=entries.find(n=>/^source\.[^./\\]+$/.test(n));if(!raw)throw Error('组图原始图片缺失');await readWithin(frozen,raw);await readWithin(frozen,'metadata.json');await readWithin(frozen,'figure.png');sources.push({...common,image:path.join(frozen,'figure.png'),raw:path.join(frozen,raw),metadata:path.join(frozen,'metadata.json')});panelProvenance.push({index,kind:'raster',changed:false});continue;
    }
    const childOut=path.join(staging,String(index+1)),f=s.figures?.find(f=>f.id===panel.figure_id),childState={...s,labAnalysis:f?.labAnalysis||null,editLocks:{...s.editLocks,...f?.editLocks}};
    const result=await renderArtifact(childState,{out:frozen,id:panel.artifact_id,datasetId:panel.dataset_id},childOut,style,provenance,signal,depth+1);changed++;
    const artifactId=randomUUID();sources.push({...common,artifact:childOut,artifact_id:artifactId});panelProvenance.push({index,kind:result.config.plot_type,sourceArtifactId:panel.artifact_id,artifactId,changed:true});
   }
   if(!changed)throw Error('组图只有原始图片，未找到可迁移外观的图表；照片保持原样');
   const config=clone(record.config);config.style={...config.style,...style};
   config.composition.panels=config.composition.panels.map((p,index)=>({...p,...(sources[index].artifact_id?{artifact_id:sources[index].artifact_id}:{})}));
   const result=await engine({action:'compose',sources,layout:recipe.layout,config,out,instruction:'保留冻结面板和原布局，仅迁移图表外观'},signal);
   result.project.referenceStyle={...clone(provenance),compositionMode:'frozen-panels-only',panels:panelProvenance,sourceFigureVersionsUnchanged:true};
   result.warnings=[...(result.warnings||[]),'参考风格只应用到本组图的冻结图表副本，独立源图和原始图片保持不变。'];result.project.warnings=result.warnings;
   await fs.writeFile(path.join(out,'project.json'),JSON.stringify(result.project));return result;
  }finally{await fs.rm(staging,{recursive:true,force:true});}
 }
 async function stage(s,{style,provenance},signal,preview){
  if(!s.artifact)throw Error('请先生成自己的图表');if(s.nativeAllowedFigures?.length&&!s.nativeAllowedFigures.includes(s.activeFigureId))throw Error('当前图超出 @ 引用范围');
  await managedArtifact(s,s.artifact.out);style=reference.style(style);wb.guard(s,{style});
  const before=reference.target(s),id=randomUUID(),container=preview?path.join(tempBase(),id):null,out=preview?path.join(container,'artifact'):path.join(root(),'projects',s.id,id);
  if(preview)await fs.mkdir(container,{recursive:true});
  try{const result=await renderArtifact(s,s.artifact,out,style,provenance,signal);signal?.throwIfAborted();if(!equal(reference.target(s),before))throw Error('目标图在渲染期间改变，请重试');return {id,out,container,result,before};}
  catch(error){await fs.rm(container||out,{recursive:true,force:true});throw error;}
 }
 async function preview(s,args,signal){
  const value=await stage(clone(s),args,signal,true);previews.set(value.id,value.container);
  while(previews.size>8)await cleanupPreview(previews.keys().next().value);
  return {previewId:value.id,png:path.join(value.out,'figure.png'),beforePng:path.join(s.artifact.out,'figure.png'),artifactId:s.artifact.id,temporary:true,warnings:value.result.warnings||[],scope:s.config.plot_type==='composition'?'仅当前组图的冻结图表副本；独立源图、原始图片与布局保留':'当前图的新版本；科学数据与标签保留'};
 }
 async function apply(s,args,signal){
  if(s.agentPermission==='read_only')throw Error('当前为只读分析，未应用参考风格');
  const previous=clone(s),working=clone(s),staged=await stage(working,args,signal,false);
  try{
   signal?.throwIfAborted();if(!equal(reference.target(s),staged.before))throw Error('目标图在渲染期间改变，请重试');
   const result=staged.result;working.config=result.config;working.template=result.config.template||working.template;working.selection=null;
   working.artifact={...result,recipe:working.recipe?clone(working.recipe):null,templateSample:!!working.templateSample,id:randomUUID(),out:staged.out,createdAt:Date.now(),datasetId:result.datasetId??working.datasetId,datasetIds:result.datasetIds||working.artifact.datasetIds};
   working.lastEdit={beforeId:previous.artifact.id,afterId:working.artifact.id,changes:wb.changes(previous.config,working.config)};
   const removed=figures.commit(working,working.artifact);replace(s,working);
   try{await saveSessions();}catch(error){replace(s,previous);throw error;}
   try{options.onPruned?.(removed)}catch{}return s;
  }catch(error){await fs.rm(staged.out,{recursive:true,force:true});throw error;}
 }
 return {apply,preview,cleanupPreview};
}
module.exports={create,appearancePatch,verified};
