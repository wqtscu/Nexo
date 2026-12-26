'use strict';
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),clone=x=>structuredClone(x);
const group=k=>/^legend/.test(k)?'legend':/^(annotations|shapes|point_labels)/.test(k)?'annotations':/^(series_axes|extra_y_axes|secondary_x|xlim|ylim|y2lim|.*ticks|.*tick_|.*scale|invert_|zero_y_min)/.test(k)?'axes':/^(segment_styles|series_styles|colors|palette|marker|line_|point_styles|point_highlights)/.test(k)?'curves':/^(title|xlabel|ylabel|y2label|font_|label_)/.test(k)?'text':'layout';
function changes(before,after){const rows=[];for(const k of new Set([...Object.keys(before||{}),...Object.keys(after||{})])){if(k==='style'){for(const name of new Set([...Object.keys(before?.style||{}),...Object.keys(after?.style||{})]))if(!equal(before?.style?.[name],after?.style?.[name]))rows.push({path:'style.'+name,group:group(name),before:before?.style?.[name]??null,after:after?.style?.[name]??null});}else if(!equal(before?.[k],after?.[k]))rows.push({path:k,group:'data',before:before?.[k]??null,after:after?.[k]??null});}return rows;}
function checkVersion(s,id){if(!s.artifact||id!==s.artifact.id)throw Error('图表版本已改变，请重新选择对象后再操作');}
function normalizedEdit(edit){if(!edit||typeof edit!=='object'||Array.isArray(edit))return edit;const out={...edit};if(out.line_style)out.line_style=({solid:'-',dashed:'--',dashdot:'-.',dotted:':',None:'none',实线:'-',虚线:'--',点划线:'-.',点线:':'})[out.line_style]||out.line_style;return out;}
function selectionPatch(s,selection,edit,targetIds,pointIndices){
 edit=normalizedEdit(edit);
 if(['region','multi'].includes(selection?.kind)){
  checkVersion(s,selection.artifactId);const available=selection.targets||[];
  let targets;if(targetIds!==undefined){if(!Array.isArray(targetIds)||!targetIds.length||targetIds.length>80||new Set(targetIds).size!==targetIds.length)throw Error('选区目标无效');targets=targetIds.map(id=>{const o=available.find(x=>x.id===id);if(!o)throw Error('目标不在用户框选范围内');return o});}
  else {targets=selection.kind==='multi'?available:available.filter(o=>o.kind!=='curve'&&o.kind!=='axes');if(!targets.length||selection.kind==='region'&&new Set(targets.map(o=>o.kind)).size>1)throw Error('选区有多个可能目标或暂无可编辑对象，请依据用户要求从 selection.targets 选择 targetIds；不明确时询问用户');}
  const types=new Set(targets.map(o=>o.kind));if(selection.kind==='region'&&types.has('curve')&&types.has('points'))throw Error('请在局部数据点和整条曲线之间选择，不能同时修改');
  if(pointIndices!==undefined){if(targets.length!==1||targets[0].kind!=='points')throw Error('pointIndices 只能用于一个选中的 points 目标');const original=targets[0];if(!Array.isArray(pointIndices)||!pointIndices.length||pointIndices.length>5000||new Set(pointIndices).size!==pointIndices.length||pointIndices.some(i=>!Number.isInteger(i)||!(original.point_indices||[]).includes(i)))throw Error('pointIndices 必须是圈选内点序号的非空子集，不能修改圈外点');targets=[{...original,point_indices:[...pointIndices].sort((a,b)=>a-b),count:pointIndices.length}];}
  const working=clone(s),result={};for(const target of targets){const edits=[target];for(const o of edits){const patch=selectionPatch(working,{...o,artifactId:selection.artifactId},edit);if(patch.style){for(const key of ['component_styles','series_styles'])if(patch.style[key])patch.style[key]={...working.config.style[key],...patch.style[key]};working.config.style={...working.config.style,...patch.style};result.style={...result.style,...patch.style};}if(patch.edit_operations)result.edit_operations=[...(result.edit_operations||[]),...patch.edit_operations];}}
  return result;
 }
 if (targetIds !== undefined &&
     (!Array.isArray(targetIds) || targetIds.length !== 1 || !selection?.id || targetIds[0] !== selection.id)) {
  throw Error('单选时只能指定当前选中的对象');
 }
 if(pointIndices!==undefined)throw Error('pointIndices 需搭配圈选内的 points 目标');
 checkVersion(s,selection?.artifactId);if(!edit||typeof edit!=='object'||Array.isArray(edit)||!Object.keys(edit).length)throw Error('修改内容为空');const p={},st={},allowed=new Set();const type=selection.kind;
 if(type==='point'||type==='points'){const indices=selection.all?undefined:selection.point_indices||[selection.index];if(selection.all&&(edit.highlight||edit.label!==undefined))throw Error('整组标注请先选择局部点，避免为全部数据生成密集文字');for(const k of ['color','marker','marker_pt','marker_face','marker_edge','marker_edge_pt','alpha','visible','highlight','label'])allowed.add(k);const {highlight,label,...pointEdit}=edit;const prior=(s.config.style.point_styles||[]).find(x=>x.series===selection.series&&equal(x.point_indices,indices)&&!!x.all===!!selection.all);const value={...prior,...pointEdit,series:selection.series,...(selection.all?{all:true}:{point_indices:indices})};st.point_styles=[...(s.config.style.point_styles||[]).filter(x=>!(x.series===selection.series&&equal(x.point_indices,indices)&&!!x.all===!!selection.all)) ,value];if(selection.all){const previous=s.config.style.point_styles||[],last=previous.at(-1);st.point_styles=last?.all&&last.series===selection.series?[...previous.slice(0,-1),{...last,...pointEdit}]:[...previous,{...pointEdit,series:selection.series,all:true}]}if(highlight){if(typeof highlight!=='object'||Array.isArray(highlight)||Object.keys(highlight).some(k=>!['color','label','size_pt'].includes(k)))throw Error('圈点参数无效');st.point_highlights=[...(s.config.style.point_highlights||[]),{series:selection.series,point_indices:indices,marker:'o',fill:'none',color:'#ff0000',...highlight}];}if(label!==undefined){if(typeof label!=='string')throw Error('标注必须是文字');p.edit_operations=indices.map(index=>({target:'annotations',action:'add',values:{point_ref:{series:selection.series,index},text:label,offset:[12,12]}}));}}
 else if(type==='segments'){for(const k of ['color','line_pt','line_style','visible','alpha'])allowed.add(k);const indices=selection.segment_indices;const previous=s.config.style.segment_styles||[];const same=x=>x.series===selection.series&&equal(x.segment_indices,indices);st.segment_styles=[...previous.filter(x=>!same(x)),{...previous.find(same),...edit,series:selection.series,segment_indices:indices}];}
 else if(type==='curve'){for(const k of ['color','marker','marker_pt','line_pt','line_style','visible','alpha'])allowed.add(k);st.series_styles={[selection.series]:{...s.config.style.series_styles?.[selection.series],...edit}};if(s.config.style.segment_styles?.some(o=>o.series===selection.series)){st.segment_styles=s.config.style.segment_styles.map(o=>o.series!==selection.series?o:Object.fromEntries(Object.entries(o).filter(([k])=>!['color','line_pt','line_style','visible','alpha'].includes(k)||!(k in edit)))).filter(o=>Object.keys(o).some(k=>!['series','segment_indices'].includes(k)))}}
 else if(type==='component'||selection.component){for(const k of selection.editable||[])allowed.add(k);st.component_styles={[selection.component]:{...s.config.style.component_styles?.[selection.component],...edit}};}
 else if(type==='legend'){for(const k of ['font_pt','position','columns','title'])allowed.add(k);let target=st;if(selection.inset_id){st.insets=clone(s.config.style.insets||[]);target=st.insets.find(x=>x.id===selection.inset_id);if(!target)throw Error('小图已改变，请重新选择');}for(const [k,v] of Object.entries(edit))target[{font_pt:'legend_font_pt',position:'legend',columns:'legend_columns',title:'legend_title'}[k]]=v;}
 else if(type==='roi'){for(const k of ['operation','denoise','strength','colormap','atom_color_by'])allowed.add(k);p.materials={...edit,roi:selection.roi};}
 else if(type==='annotation'){for(const k of ['text','font_pt','color','rotation'])allowed.add(k);p.edit_operations=[{target:'annotations',action:'update',index:selection.index,values:edit}];}
 else if(type==='axes'){
  for(const k of ['xlim','ylim','xscale','yscale','xtick_step','ytick_step'])allowed.add(k);
  const role=selection.axis_role||(selection.id==='axes:1'?'right':'left');
  if(selection.inset_id){const items=clone(s.config.style.insets||[]),item=items.find(x=>x.id===selection.inset_id);if(!item)throw Error('小图已改变，请重新选择');Object.assign(item,edit);st.insets=items;}
  else if(role==='right'){for(const [k,v] of Object.entries(edit))st[k.startsWith('y')?'y2'+k.slice(1):k]=v;}
  else if(['right2','right3'].includes(role)){const items=clone(s.config.style.extra_y_axes||[]),item=items.find(x=>x.id===role);if(!item)throw Error('坐标轴已改变');for(const [k,v] of Object.entries(edit)){if(k.startsWith('y'))item[{ylim:'lim',yscale:'scale',ytick_step:'tick_step'}[k]]=v;else st[k]=v;}st.extra_y_axes=items;}
  else if(role==='top'){if(Object.keys(edit).some(k=>k!=='xlim'))throw Error('顶部轴由主横轴按明确关系换算；当前可修改显示范围');const t=s.config.style.secondary_x;st.xlim=edit.xlim.map(x=>(x-(t.offset||0))/t.scale).sort((a,b)=>a-b);}
  else Object.assign(st,edit);
 }
 else throw Error('此对象暂不支持快捷修改，请清除选择后通过聊天编辑整图');
 if(!edit||Array.isArray(edit)||!Object.keys(edit).length||Object.keys(edit).some(k=>!allowed.has(k)))throw Error('修改字段不适用于 '+type+'。changes 允许字段：'+[...allowed].join(', ')+'；不要嵌套 style 或传入 series/index，目标由用户选择确定');
 if(Object.keys(st).length)p.style=st;return p;
}
function selectedEdits(s,args){
 if(!s.selection)throw Error('选区已失效，请重新选择');
 if(args.edits===undefined)return selectionPatch(s,s.selection,args.changes,args.targetIds,args.pointIndices);
 if(args.changes!==undefined||args.pointIndices!==undefined||!Array.isArray(args.edits)||!args.edits.length||args.edits.length>16)throw Error('请选择 changes 或 edits 其中一种格式');
 const working=clone(s),result={},seen=new Map();
 for(const entry of args.edits){
  const item={...entry,targetIds:entry.targetIds??args.targetIds};
  const patch=selectionPatch(working,working.selection,item.changes,item.targetIds,item.pointIndices);
  const available=['region','multi'].includes(s.selection.kind)?s.selection.targets:[s.selection];const targets=item.targetIds?available.filter(t=>item.targetIds.includes(t.id)):available.filter(t=>s.selection.kind!=='region'||!['curve','axes'].includes(t.kind));
  for(const t of targets){const ids=t.kind==='points'&&!t.all?(item.pointIndices||t.point_indices).map(i=>'point:'+t.series+':'+i):t.kind==='segments'?t.segment_indices.map(i=>'segment:'+t.series+':'+i):[t.id];for(const id of ids)for(const [k,v] of Object.entries(normalizedEdit(item.changes))){const key=id+'|'+k;if(seen.has(key)&&!equal(seen.get(key),v))throw Error('同一批次对同一对象有冲突修改；如需分别修改圈内不同点，请使用 pointIndices 指定各点子集。未执行任何修改');seen.set(key,v);}}
  if(patch.style){for(const key of ['component_styles','series_styles'])if(patch.style[key])patch.style[key]={...working.config.style[key],...patch.style[key]};working.config.style={...working.config.style,...patch.style};result.style={...result.style,...patch.style};}if(patch.edit_operations)result.edit_operations=[...(result.edit_operations||[]),...patch.edit_operations];if(patch.materials){working.config.materials={...working.config.materials,...patch.materials};result.materials=working.config.materials;}}
 return result;
}

// Freeze coupled artists before a local curve edit. Rendering may otherwise
// recolor the legend or markers merely because they inherit the line style.
function isolateCurveEdits(s,patch,scene){
 if(!patch.style?.series_styles)return patch;
 const out=clone(patch),before=s.config.style;
 const finiteStyle=o=>normalizedEdit(Object.fromEntries(Object.entries(o.current_style||{}).filter(([k,v])=>(o.editable||[]).includes(k)&&v!==null)));
 for(const [series,options] of Object.entries(out.style.series_styles)){
  if(equal(options,before.series_styles?.[series]))continue;
  const curve=scene.objects.find(o=>o.kind==='curve'&&o.series===series);if(!curve?.connected)continue;
  const st=curve.current_style||{},changed=k=>!equal(options[k],before.series_styles?.[series]?.[k]);
  if(changed('color')||changed('alpha')){
   for(const key of ['marker_face','marker_edge'])if(!changed(key)&&typeof st[key]==='string')options[key]=st[key];
   // Separate marker opacity from line opacity without materializing N overrides.
   if(changed('alpha')&&st.marker&&!['None','none','',' '].includes(st.marker))options.marker_alpha=st.marker_alpha??st.alpha??1;
  }
 }
 const original=out.style.component_styles||{};
 for(const o of scene.objects.filter(o=>o.component?.startsWith('legend_'))){const frozen=finiteStyle(o);if(!Object.keys(frozen).length)continue;out.style.component_styles??={};out.style.component_styles[o.component]={...frozen,...before.component_styles?.[o.component],...original[o.component]};}
 return out;
}

function guard(s,raw,{targeted=false}={}){
 const locks={...s.editLocks,...(s.labAnalysis&&raw.figure_action!=='new'?{data:true}:{})};
 // Selection is context. Explicit locks belong to this figure, not new independent work.
 if(raw.figure_action==='new')return;
 if(Object.values(locks).some(Boolean)&&(raw.plot_type&&raw.plot_type!==s.config.plot_type||raw.figure_id&&raw.figure_id!==s.activeFigureId))throw Error('当前图存在显式编辑锁，不能通过切换类型绕过');
 const keys=Object.keys(raw).filter(k=>!['style','figure_id','figure_action','figure_title'].includes(k)&&!(k==='edit_operations'&&Array.isArray(raw[k])&&raw[k].every(o=>o.target!=='derived_series')));
 if(locks.data&&keys.some(k=>!equal(raw[k],k==='dataset_id'?s.datasetId:s.config[k])))throw Error('已锁定数据与计算方法，本次不允许修改');
 for(const [k,v] of Object.entries(raw.style||{}))if(!equal(v,s.config.style?.[k])&&(locks.axes&&group(k)==='axes'||locks.style&&group(k)!=='axes'))throw Error('已锁定'+(group(k)==='axes'?'坐标范围与刻度':'图形样式')+'，本次不允许修改');
 if(locks.style&&(raw.edit_operations||raw.figure_title))throw Error('已锁定图形样式与标注');
}
function quickPatch(s,key,value){if(!['font_pt','line_pt','marker_pt','legend_font_pt'].includes(key)||!Number.isFinite(value))throw Error('快捷参数无效');const range=key==='line_pt'?[.1,8]:[5,36];if(value<range[0]||value>range[1])throw Error('快捷参数超出允许范围');if(s.selection){const names={line_pt:'line_pt',marker_pt:'marker_pt',legend_font_pt:'font_pt',font_pt:'font_pt'};return selectionPatch(s,s.selection,{[names[key]]:value});}return {style:{[key]:value}};}
function recipe(s,name){if(!s.artifact||s.config.plot_type==='composition'||s.config.layers?.length||s.config.derived_series?.length)throw Error('此版流程支持单数据源图表；组图、多源叠加及派生曲线请分别处理');if(typeof name!=='string'||!name.trim()||name.length>80)throw Error('流程名称需要 1–80 字');const config=clone(s.config);return {name:name.trim(),config,sourceKind:s.config.plot_type,createdAt:Date.now(),description:'保存当前图的数据选择、固定分析参数和样式；不包含聊天文字或模型推理。'};}
function guardResolved(s,next){for(const row of changes(s.config,next)){const l={...s.editLocks,...(s.labAnalysis?{data:true}:{})};if(l.data&&row.group==='data'||l.axes&&row.group==='axes'||l.style&&!['data','axes'].includes(row.group))throw Error('本次操作会改变已锁定的参数：'+row.path+(s.labAnalysis?'；请在实验工作台创建新分析版本':''));}}
function modelSelection(s){if(!s.selection)return null;if(s.selection.kind==='sketch')return {id:'sketch',kind:'sketch',label:s.selection.label,artifactId:s.selection.artifactId,...require('./sketch-intent.cjs').context(s.selection)};return Object.fromEntries(Object.entries(s.selection).filter(([k])=>["id","kind","label","series","index","roi","artifactId","bounds","targets","note","component","editable","current_style","scope_mode","scope_options","axis_role","inset_id"].includes(k)));}
module.exports={selectedEdits,isolateCurveEdits,modelSelection,guardResolved,changes,checkVersion,selectionPatch,guard,quickPatch,recipe,group};
