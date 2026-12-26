'use strict';
const labels={local:'局部对象',points:'选中的点',segments:'选中的线段',series_points:'同系列全部点',dataset_points:'同数据集全部点',series_lines:'整条曲线',dataset_lines:'同数据集全部曲线'};
const leaves=s=>['region','multi'].includes(s?.kind)?s.targets||[]:s?[s]:[];
function apply(scene,selection,scope='local'){
 if(!selection||!labels[scope])throw Error('请先选择数据点或曲线');
 const seed=structuredClone(selection.origin||selection);delete seed.origin;delete seed.scope_options;
 const local=leaves(seed),keys=new Set(local.map(t=>t.series).filter(Boolean));
 const curves=(scene.objects||[]).filter(t=>t.kind==='curve');const linked=curves.filter(t=>keys.has(t.series));
 if(scope==='local')return decorate(scene,seed);
 let targets;
 if(scope==='points')targets=local.filter(t=>['point','points'].includes(t.kind));
 else if(scope==='segments')targets=local.filter(t=>t.kind==='segments');
 else {
  const sources=new Set(linked.map(t=>t.source_dataset_id).filter(Boolean));
  const members=scope.startsWith('dataset_')?curves.filter(t=>sources.has(t.source_dataset_id)&&!t.derived):linked;
  if(scope.endsWith('_points'))targets=members.filter(t=>!t.derived).map(t=>({id:'allpoints:'+t.series,kind:'points',series:t.series,all:true,count:t.point_count,label:t.label,scope:'entire_series'}));
  else targets=members.filter(t=>t.connected).map(t=>({...t,scope:'entire_series'}));
 }
 if(!targets?.length)throw Error('所选对象没有这个范围；请选数据点或实际曲线');
 if(targets.length>80)throw Error('一次最多选 80 个系列，请缩小数据范围');
 const count=targets.reduce((n,t)=>n+(t.count||t.segment_indices?.length||1),0);
 return {id:'scope',kind:'multi',artifactId:selection.artifactId,targets,scope_mode:scope,origin:seed,label:labels[scope]+' · '+count+(scope.endsWith('points')?' 点':scope==='segments'?' 段':' 项'),scope_options:options(scene,seed),note:'已明确选择此范围。只修改 targets 中对象，禁止修改图例、坐标或其他数据。线段按相邻数据点之间的连接段选择；原始数值不变。'};
}
function options(scene,s){const list=leaves(s.origin||s),has=k=>list.some(t=>t.kind===k),series=new Set(list.map(t=>t.series).filter(Boolean)),curves=(scene.objects||[]).filter(t=>t.kind==='curve'&&series.has(t.series));
 const out=['local'];if(has('point')||has('points'))out.push('points');if(has('segments'))out.push('segments');if(curves.some(t=>!t.derived))out.push('series_points');if(curves.some(t=>t.source_dataset_id&&!t.derived))out.push('dataset_points');if(curves.some(t=>t.connected))out.push('series_lines');if(curves.some(t=>t.connected&&t.source_dataset_id&&!t.derived))out.push('dataset_lines');return out.map(id=>({id,label:labels[id]}));}
function decorate(scene,s){return {...s,scope_mode:'local',scope_options:options(scene,s)};}
// Widening must be expressed as an action on a group, not a preservation clause.
function permitsExpansion(text,scope){
 if(!/^(series|dataset)_/.test(scope))return true;
 const clauses=String(text).split(/[，。；;\n]/).filter(x=>!/(?:保持|保留|不要|不改|不变|unchanged|preserve|do not|don't)/i.test(x));
 const request=clauses.join(' ');
 if(scope.startsWith('dataset_')&&!/数据[源集]|dataset|data source/i.test(request))return false;
 return /整[个条组根]|全部.{0,12}(?:点|线|数据)|所有.{0,12}(?:点|线|数据)|whole|entire|all\b/i.test(request);
}
module.exports={apply,decorate,labels,permitsExpansion};
