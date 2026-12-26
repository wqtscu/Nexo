'use strict';
// Dataset selection is already checked by the host. Resolve the optional query
// locator to that exact selected file; never trust a second arbitrary source ID.
function normalize(query,{datasetId,sourceId}){
 if(!query||typeof query!=='object'||Array.isArray(query))throw Error('Analysis query must be an object');
 const allowed=new Set(['source_id','method','columns','group_by','filters']);if(Object.keys(query).some(k=>!allowed.has(k)))throw Error('Unsupported analysis query field');
 const selected=String(sourceId??'selected');
 if(query.source_id!==undefined&&query.source_id!==datasetId&&query.source_id!==selected)throw Error('Query source does not belong to the selected dataset');
 return {...query,source_id:selected,group_by:query.group_by??null,filters:query.filters??[]};
}

function requestedScope(text) {
 const normalized=text.normalize('NFKC').replace(/−/g,'-');
 const bounds = [...normalized.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:°\s*C|摄氏度?|度)\s*(?:及|或|和)?\s*(起|以上|以下)/giu)]
  .map(([, number, direction]) => ({value:Number(number),op:direction==='以下'?'lte':'gte'}));
 const strict = {超过:'gt',高于:'gt',大于:'gt',低于:'lt',小于:'lt',不足:'lt'};
 for (const [, direction, number] of normalized.matchAll(/(超过|高于|大于|低于|小于|不足|不低于|不高于|至少|最多)\s*(-?\d+(?:\.\d+)?)\s*(?:°\s*C|摄氏度?|度)/giu)) {
  bounds.push({op:strict[direction]||({不低于:'gte',不高于:'lte',至少:'gte',最多:'lte'})[direction],value:Number(number)});
 }
 const unknownBand = !bounds.length && text.match(/(?:只|仅)[^。！？\n]{0,16}(热区|冷区|高温端|低温端)/u)?.[1];
 const filtering = bounds.length > 0 || Boolean(unknownBand) ||
  /(?:剔除|排除|去掉|不纳入)[^。！？\n]{0,18}对照|对照(?:行|组)[^。！？\n]{0,18}(?:剔除|排除|去掉|不纳入)/u.test(text);
 const grouping = /(?:分组|各组|每组).{0,20}(?:统计|最[大小]|有效|均值|标准差)|(?:对照组.{0,22}样品组|样品组.{0,22}对照组).{0,18}(?:各|分别)|(?:按|分开|逐).{0,6}(?:批次|班次|组别)|\b(?:by|per|each) (?:batch|mode|group)\b/iu.test(text);
 const sampleDeviation=/样本标准差|\bsample standard deviation\b/iu.test(text);
 const independentValidity=/(?:每列|各列|有效值|非空值个数|per.column|valid values)/iu.test(text)&&
  !/完整行|同时|共同|配对|\b(?:paired|complete cases?)\b/iu.test(text);
 return {bounds,filtering,grouping,unknownBand,sampleDeviation,independentValidity};
}

function matchesRequestedScope(query, scope, isTemperature) {
 return (!scope.grouping || Boolean(query?.group_by)) &&
  (!scope.sampleDeviation||query?.method==='summary'&&(scope.grouping||!query.group_by)) &&
  (!scope.filtering || Boolean(query?.filters?.length)) &&
  (!scope.unknownBand || query?.filters?.some(filter => filter.op==='eq'&&filter.value===scope.unknownBand)) &&
  scope.bounds.every(bound => query?.filters?.some(filter =>
   filter.op===bound.op && Number(filter.value)===bound.value && isTemperature(filter.column)));
}

function unresolvedFitAxes(text,fields){
 const normalized=String(text||'').normalize('NFKC');
 if(fields.length<3||!/(?:二次|线性)拟合|\b(?:linear|quadratic) (?:fit|regression)\b/iu.test(normalized))return false;
 if(/横轴|纵轴|自变量|因变量|输入|输出|响应|信号|温度|浓度|电压|电流|(?:图|数据)上|这(?:张|个)图|\b(?:predictor|response|independent variable|dependent variable|x.axis|y.axis|input|output|voltage|temperature)\b/iu.test(normalized))return false;
 const lower=normalized.toLocaleLowerCase();
 return fields.filter(field=>typeof field==='string'&&field.length>1&&lower.includes(field.toLocaleLowerCase())).length<2;
}

module.exports={normalize,requestedScope,matchesRequestedScope,unresolvedFitAxes};
