'use strict';
// Keep the indexed quote immutable. Derived unit interpretations are separate.
const plain=t=>String(t||'').normalize('NFKC').replace(/[−–—]/g,'-');
const unique=values=>[...new Set(values)].slice(0,8);
function selectors(question){
 const q=plain(question);
 const numbers=[], pages=[];
 for(const m of q.matchAll(/(?:\btables?\.?|表)\s*(S?\d{1,3}[a-z]?)(?:\s*(?:-|至|到)\s*(\d{1,3}))?/ig)){
  numbers.push(m[1].toUpperCase());
  for(let n=+m[1]+1;n<=+m[2]&&numbers.length<8;n++)numbers.push(String(n));
 }
 for(const m of q.matchAll(/(?:\bp(?:age)?\.?\s*|第\s*)(\d{1,4})\s*(?:页|\b)|(\d{1,4})\s*页/ig))pages.push(+(m[1]||m[2]));
 const terms=unique(q.match(/\b[A-Z][A-Z0-9-]{1,15}\b/g)||[]).filter(t=>!['PDF','DOI','JSON'].includes(t));
 return {numbers:unique(numbers),pages:unique(pages),terms};
}
const multiplier={p:1e-12,n:1e-9,u:1e-6,μ:1e-6,m:1e-3,'':1,k:1e3};
const density=/(?<![a-zA-Z])([pnuμmk]?)A\s*(?:[·*/]\s*)?([cm]?)m\s*(?:\^?\s*-\s*2|2\b)/gu;
function units(text){
 const all=[];
 for(const m of plain(text).matchAll(density)){
  const length=m[2]==='c'?.01:m[2]==='m'?.001:1;
  all.push({name:m[1]+'A '+m[2]+'m⁻²',prefix:m[1],area:m[2]+'m⁻²',factor:multiplier[m[1]]/(length**2),at:m.index,end:m.index+m[0].length});
 }
 return all;
}
function conversions(text){
 const problems=[];
 for(const line of plain(text).split(/[\n。；]/)){
  const list=units(line);
  for(let i=1;i<list.length;i++){
   const a=list[i-1],b=list[i];
   const x=line.slice(0,a.at).match(/([+-]?\d+(?:\.\d+)?(?:e[-+]?\d+)?)\s*$/i);
   const y=line.slice(a.end,b.at).match(/^\s*(?:=|等于|换算为|即)\s*([+-]?\d+(?:\.\d+)?(?:e[-+]?\d+)?)\s*$/i);
   if(!x||!y)continue;
   const expected=Number(x[1])*a.factor/b.factor;
   if(!Number.isFinite(expected)||Math.abs(expected-Number(y[1]))>Math.abs(expected)*1e-6)
    problems.push('单位换算不一致。1 '+a.name+' = '+Number((a.factor/b.factor).toPrecision(10))+' '+b.name+'。');
  }
 }
 return problems;
}
function warnings(tables){
 return unique((tables||[]).flatMap(t=>{
  const ref='PDF 第 '+t.page+' 页 · 表 '+t.number;
  if(t.glyphCheckUnavailable)return [ref+' 的单位字形未能核实，不能以提取文字确认量级。'];
  return (t.uncertainPrefixes||[]).map(symbol=>ref+' 的文本层显示 m'+symbol+'，但嵌入字体的字形疑似 µ'+symbol+'。两种前缀相差 1,000 倍，请以原页列头为准。');
 }));
}
function describe(t){
 return {page:t.page,table:t.number,header:t.header,unitsFromTextLayer:t.areaUnits,
  warnings:warnings([t]),truncated:t.truncated};
}
function needsCheck(text){
 return units(text).length>0||/电流密度|微安|毫安|安培|i[_\s]?corr|[µμum][AVFWJHKNS]|[µμum](?:mol|g|m)\b/.test(text);
}
function audit(text,tables){
 const problems=conversions(text);
 const msg=plain(text);
 for(const table of tables){
  const prefix=(table.uncertainPrefixes||[]).some(symbol=>
   ['μ','u','m'].some(p=>msg.includes(p+symbol))||symbol==='A'&&needsCheck(text));
  if(prefix||table.glyphCheckUnavailable&&needsCheck(text))problems.push(...warnings([table]));
 }
 return unique(problems);
}
function references(tables,documentId,indexRevision){
 return tables.slice(0,6).map(t=>({documentId,indexRevision,page:t.page,chunkId:'page:'+t.page,
  title:'表 '+t.number+' · 查看原页列头和数据行',quote:t.header.split('\n')[0].trim().slice(0,135),
  context:t.text.slice(0,480)}));
}
function checkUnit(tables){
 const caution=warnings(tables);
 const rules=new Set();
 for(const t of tables){
  if(!t.uncertainPrefixes?.includes('A'))continue;
  for(const unit of units((t.areaUnits||[]).join(' '))){
   if(unit.prefix!=='m')continue;
   const [micro]=units('µA '+unit.area),[base]=units(unit.prefix+'A m⁻²');
   const ratio=n=>Number((unit.factor/n.factor).toPrecision(10));
   rules.add('若原页确认是 µA '+unit.area+'，数值换为 '+unit.name+' 时除以 '+ratio(micro)+'。'+
    (base.area!==unit.area?'面积换算另计，1 '+unit.name+' = '+ratio(base)+' '+base.name+'。':''));
  }
 }
 return [...caution,...rules].join('\n\n');
}
function note(tables,question){
 const requested=selectors(question);
 const missing=requested.numbers.filter(n=>!tables.some(t=>t.number===n));
 return missing.length?'本轮未能定位表 '+missing.join('、')+' 的完整表头及数据行，相关项待核对。':'';
}
module.exports={needsCheck,selectors,describe,checkUnit,audit,warnings,note,references,units,conversions};
