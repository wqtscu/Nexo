'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID:uuid}=require('node:crypto');
const {requestDataset}=require('../models/services.cjs');
const {requestMapping}=require('../data/auto-import.cjs');
const {seriesCatalog,resolveSelectors,describe}=require('./edit-feedback.cjs');
const figures=require('./figures.cjs');
const wb=require('./workbench.cjs');
const materialsSkill=require('./materials-skill.cjs');
const scientificSkill=require('./scientific-skill.cjs');
const RESEARCH_TYPES=['line','scatter','bar','box','violin','histogram','heatmap','correlation','ecdf','strip','raincloud','forest'];
const PLOT_NAMES={xrd:'XRD 衍射谱',micrograph:'显微图分析',line:'序列折线',scatter:'分组散点',bar:'柱状图与误差线',box:'箱线图',violin:'小提琴图',histogram:'频数直方图',heatmap:'热图',correlation:'相关矩阵',ecdf:'经验累积分布',strip:'分组原始点',raincloud:'雨云分布',forest:'横向估计与区间',cycling:'循环性能',cycling_ce:'循环性能 + CE 双轴',rate:'倍率性能',gcd:'恒流充放电曲线',coulombic_efficiency:'库仑效率',voltage_time:'电压–时间',current_time:'电流–时间',dqdv:'增量容量 dQ/dV',dvdq:'差分电压 dV/dQ',energy:'放电能量',energy_efficiency:'能量效率',cv:'循环伏安 CV',nyquist:'Nyquist 阻抗',bode_magnitude:'Bode 幅值',bode_phase:'Bode 相位'};

function createPlotActions({getRoot,getSettings,engine,activeCalls,dataset,datasets,attachDataset,applyComposition,dataMemory,
  progress,json,pendingCleanup}){
async function render(s,patch,instruction,styleReference){
 const root=getRoot();
 const beforeArtifact=s.artifact;const beforeConfig=structuredClone(s.config);if(s.labAnalysis||Object.values(s.editLocks||{}).some(Boolean))wb.guardResolved(s,await engine({action:'validate',config:s.config,patch}));
 if(s.labAnalysis&&s.datasetId!==s.labAnalysis.datasetId)throw Error('此图绑定已归档分析，数据更改须在实验工作台创建新分析版本');
 const d=dataset(s.datasetId);const out=path.join(root,'projects',s.id,uuid());
 const layers=patch.layers??s.config.layers??[];
 const chosen=layers.length?layers:[{dataset_id:d.id}];
 const inputs=chosen.map(layer=>{if(s.nativeAllowedDatasets?.length&&!s.nativeAllowedDatasets.includes(layer.dataset_id))throw Error('叠加图层包含 @ 引用范围之外的数据，请同时引用需要保留的数据');if(!s.datasetEntries.some(e=>e.id===layer.dataset_id))throw Error('叠加的数据不属于此对话');const x=dataset(layer.dataset_id);return {dataset_id:x.id,label:layer.label||x.title,path:x.path,metadata:x.metadata,origin:x.origin}});
 progress(s.id,'render',(patch.materials?.fit||s.config.materials?.fit)==='rietveld'?'正在本地运行 GSAS-II 结构精修并生成图表…':'正在本地计算并生成可编辑图表…');
 const reference=styleReference||beforeArtifact?.project?.provenance?.reference;
 if(reference)inputs[0].style_reference=reference;
 let result;try{result=await engine({action:'render',media:'files',path:d.path,metadata:d.metadata,inputs,config:s.config,patch,out,instruction,parent:s.artifact?path.join(s.artifact.out,'project.json'):null},activeCalls.get(s.id)?.signal)}catch(e){await fs.rm(out,{recursive:true,force:true});throw e}
 s.datasetId=inputs[0].dataset_id;s.datasetPath=inputs[0].path;s.metadataPath=inputs[0].metadata;
 if(s.recipe)result.project.template_recipe=structuredClone(s.recipe);
 if(s.labAnalysis)result.project.lab_analysis=structuredClone(s.labAnalysis);
 if(s.labRecords)result.project.lab_records=structuredClone(s.labRecords);
 if(s.recipe||s.labAnalysis||s.labRecords)await json(path.join(out,'project.json'),result.project);
 s.config=result.config;s.template=result.config.template;s.artifact={...result,recipe:s.recipe?structuredClone(s.recipe):null,templateSample:!!s.templateSample,datasetId:s.datasetId,datasetIds:inputs.map(x=>x.dataset_id),out,id:uuid(),createdAt:Date.now()};s.lastEdit=beforeArtifact?{beforeId:beforeArtifact.id,afterId:s.artifact.id,changes:wb.changes(beforeConfig,s.config)}:null;s.selection=null;const removed=figures.commit(s,s.artifact);for(const old of removed)pendingCleanup.add(old.out);const f=s.figures.find(f=>f.id===s.activeFigureId);if(s.labAnalysis)await engine({action:'lab',root:path.join(root,'research-workbench'),method:'figure_reference',params:{project_id:s.labAnalysis.projectId,analysis_id:s.labAnalysis.id,fingerprint:s.labAnalysis.fingerprint,session_id:s.id,figure_id:f.id,artifact_id:s.artifact.id}});if(f.title==='待绘制'||Object.keys(PLOT_NAMES).includes(f.title))f.title=PLOT_NAMES[result.config.plot_type]||result.config.plot_type;return s.artifact;
}
async function applyPlot(s,raw,text,key,controller,targeted=false){
 const root=getRoot(), settings=getSettings();
 wb.guard(s,raw,{targeted});
 if(raw.composition)return applyComposition(s,raw,text,controller);
 if(s.config.plot_type==='composition'&&raw.figure_action!=='new'&&(!raw.figure_id||raw.figure_id===s.activeFigureId))throw Error('请通过组图布局参数修改；子图的曲线与坐标请先选择子图编辑');
 let patch=structuredClone(raw);
 const useStyle=patch.useRememberedStyle!==false,useMethod=patch.useRememberedMethod!==false;
 delete patch.useRememberedStyle;delete patch.useRememberedMethod;
 materialsSkill.validateCalibration(patch,text);scientificSkill.validateRequest(patch,text);const action=patch.figure_action,figureId=patch.figure_id,title=patch.figure_title;
 if(s.nativeAllowedFigures?.length>1&&action!=='new'&&!figureId)throw Error('引用多张图时，每个编辑必须指定相应 figure_id');
 if(action!==undefined&&!['new','edit'].includes(action))throw Error('未知图表操作');if(action==='new'&&figureId)throw Error('新图不能指定已有图');
 if(title!==undefined&&(typeof title!=='string'||!title.trim()||title.length>80))throw Error('图名需要 1–80 个字符');
 delete patch.figure_action;delete patch.figure_id;delete patch.figure_title;
 if(figureId){if(s.nativeAllowedFigures?.length&&!s.nativeAllowedFigures.includes(figureId))throw Error('AI 选择了 @ 引用范围之外的图');figures.select(s,figureId);}
 if(s.nativeAllowedFigures?.length&&action!=='new'&&!s.nativeAllowedFigures.includes(s.activeFigureId))throw Error('当前图不在 @ 指定范围内');
 if((action==='new'&&s.artifact)||(!action&&!figureId&&s.artifact&&patch.plot_type&&patch.plot_type!==s.config.plot_type)){figures.create(s,title||'待绘制')}
 const f=s.figures.find(f=>f.id===s.activeFigureId);if(title)f.title=title.trim();
 const reference=!s.artifact&&useStyle?require('./style-references.cjs').source(settings,patch.plot_type||s.config.plot_type):undefined;
 if(!s.artifact){
  const defaults=require('../figures/plot-skills.cjs').defaults(settings,s,patch.plot_type||s.config.plot_type,{remembered:useStyle});
  if(patch.style?.palette||patch.style?.palette_colors)delete defaults.series_colors;
  if(patch.style?.marker)delete defaults.series_markers;
  patch.style={...defaults,...patch.style};
 }
 patch=resolveSelectors(patch,seriesCatalog(s));const previousConfig=s.artifact?structuredClone(s.config):null;
 const selectedByModel=patch.dataset_id;delete patch.dataset_id;
 await engine({action:'validate',config:s.config,patch});
 const requested={plot_type:patch.plot_type||s.config.plot_type,capacity_unit:patch.capacity_unit||s.config.capacity_unit,rate_axis:patch.rate_axis||s.config.rate_axis};
 let selectedId=selectedByModel||s.datasetId;if(s.nativeAllowedDatasets?.length&&!s.nativeAllowedDatasets.includes(selectedId))throw Error('AI 选择了 @ 引用范围之外的数据；本次未绘图');let info=dataset(selectedId);if(!s.datasetEntries.some(e=>e.id===selectedId))throw Error('选择的数据不属于此对话');
 if(info.context.kind==='table'&&!RESEARCH_TYPES.includes(requested.plot_type)){
  progress(s.id,'validate','正在核实电化学字段和单位…');const spec=await requestMapping(key,key?.taskModel||settings.model,{columns:info.context.columns},controller.signal);
  const target=path.join(root,'datasets',uuid());let converted;try{converted=await engine({...spec,action:'import',path:info.path,target},controller.signal)}catch(e){await fs.rm(target,{recursive:true,force:true});throw e}
  converted.id=uuid();converted.origin=info.origin;if(s.nativeAllowedDatasets?.includes(selectedId))s.nativeAllowedDatasets.push(converted.id);datasets.set(converted.id,converted);attachDataset(s,converted);info=converted;selectedId=info.id;
 }
 const compatible=x=>materialsSkill.TYPES.includes(requested.plot_type)?x.context.kind===requested.plot_type:RESEARCH_TYPES.includes(requested.plot_type)?x.context.capabilities.includes(requested.plot_type):x.context.capabilities.includes(requested.plot_type)&&(requested.capacity_unit!=='mAh_g'||x.context.has_verified_mass||x.context.has_recorded_specific_capacity)&&(requested.plot_type!=='rate'||requested.rate_axis!=='C'||x.context.has_rate_definition);
 if(!compatible(info)){
  if(selectedByModel)throw Error('指定数据不支持 '+requested.plot_type+' 或缺少所需实验依据；不会悄悄替换成其他文件');
  const candidates=s.datasetEntries.filter(e=>!s.nativeAllowedDatasets?.length||s.nativeAllowedDatasets.includes(e.id)).map(e=>datasets.get(e.id)).filter(x=>x&&compatible(x)).map(x=>({id:x.id,title:x.title,...x.context}));
  if(!candidates.length)throw Error('所有已导入数据都缺少'+(requested.capacity_unit==='mAh_g'?'有来源的活性物质质量':requested.plot_type==='rate'?'已核实倍率循环、电流或 1C 定义':(PLOT_NAMES[requested.plot_type]||requested.plot_type)+'所需字段或实验依据')+'，无法绘制');
  selectedId=candidates.length===1?candidates[0].id:await requestDataset(key,key?.taskModel||settings.model,text,requested,candidates,controller.signal);info=dataset(selectedId);
  if(!candidates.some(x=>x.id===selectedId))throw Error('数据匹配结果无效');
 }
 if(info.id!==s.datasetId){if(patch.layers===undefined)patch.layers=[];s.templateSample=null}s.datasetId=info.id;s.datasetPath=info.path;s.metadataPath=info.metadata;
 if(useMethod&&!s.artifact&&!patch.layers?.length){
  const remembered=dataMemory.ruleFor(info,requested.plot_type)?.processing;
  if(remembered?.type==='native'){
   const defaults=remembered.patch;
   patch={...defaults,...patch};
   if(defaults.mapping)patch.mapping={...defaults.mapping,...patch.mapping};
   if(defaults.analysis)patch.analysis={...defaults.analysis,...patch.analysis};
  }
 }
 if(controller.signal.aborted)throw Error('已取消');await render(s,patch,text,reference);
 if(!useStyle||require('../agent/feedback-memory.cjs').transient.test(text||''))s.artifact.skipStyleLearning=true;
 if(controller.signal.aborted)throw Error('已取消');return {figureId:f.id,title:f.title,artifact:s.artifact,changes:describe(previousConfig,s.config)};
}

 return {render,applyPlot};
}

module.exports={createPlotActions,PLOT_NAMES,RESEARCH_TYPES};
