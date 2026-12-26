'use strict';
// Complete-case filtering across independent XY pairs can silently drop valid
// end points. Recognize only explicit XY/Fit workbook headers, never magnitudes.
function validateSummary(query,context){
 const labels=(context?.columns||[]).flatMap(c=>c.headers||[]).filter(x=>typeof x==='string');
 if(query?.method==='summary'&&query.columns?.length>2&&labels.some(v=>v.trim()==='XY')&&labels.some(v=>/\bFit\b/i.test(v)))
  throw Error('原表含独立的 XY 实测/拟合系列。请每次只统计一对 XY 列，再分别查询下一对，避免跨系列完整行筛选丢失有效末端点。实测与 Fit 不能混为一组。');
}
module.exports={validateSummary};
