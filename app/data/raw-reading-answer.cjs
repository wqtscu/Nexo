'use strict';

const name=value=>value.normalize('NFKC').toLocaleLowerCase().replace(/[\s_-]+/g,'');
const aliases={
 信号:['signal','readingsignal'],
 温度:['temp','tempc','temperature','temperaturec'],
 时间:['time','timestamp','elapsedtime'],
 电流:['current','currenta','currentma'],
 电压:['voltage','voltagev','voltagemv'],
 压力:['pressure'],
};
const runFields=new Set(['run','runid','runnumber','trial','trialid','trialnumber','测次','测次编号','试验次数']);
const sampleFields=new Set(['sample','sampleid','samplename','specimen','specimenid','样品','样品编号','试片','试片编号']);
const noteFields=new Set(['note','notes','remark','remarks','comment','comments','备注','注释']);
const readingPhrase=phrase=>phrase.trim().replace(/(?:是(?:多少|什么)|有哪些|有多大)$/u,'').trim();
const ordinalPattern=/第\s*(\d+(?:\s*[、,，和及与]\s*\d+)*)\s*(次|行)/gu;
const isCopyRequest=instruction=>/(?:抄(?:一下|出|给|到)|读出来|只要(?:数值|读数))/u.test(instruction);
const tableOrder=/按表(?:上的|格)顺序/u;
const exactValues=values=>JSON.stringify([...new Set(values.map(String))].sort());

function readingRequest(instruction) {
 const mean=instruction.match(/[，,。；;\s]*(?:然后|再|顺便|也|另外)[\s，,]*(?:帮我|给我)?\s*(?:算算|算一下|算一算|算个|算)\s*(?:这(两|二|三|四|\d+|几)?行(?:的)?)?(?:平均(?:值)?(?:是?多少)?)[。\s！!？?]*$/u);
 if(!mean)return {copy:instruction};
 const count={两:2,二:2,三:3,四:4}[mean[1]]||Number(mean[1]);
 return {copy:instruction.slice(0,mean.index),mean:true,count};
}

function meanRowsMatch(request, lookup) {
 const count=new Set(lookup.rowNumbers).size;
 return lookup.columns.length===1&&count>=2&&(!request.count||request.count===count);
}

function matchesField(phrase, field) {
 const label=name(field);
 return name(phrase)===label||Object.hasOwn(aliases,phrase)&&aliases[phrase].includes(label);
}

function splitPosition(instruction) {
 const positions=[];
 const remainder=instruction.replace(ordinalPattern,(_match,digits,kind)=>{
  positions.push({kind,numbers:digits.match(/\d+/gu)});return '';
 });
 return {positions,remainder};
}

function readingColumnConflicts({column,requestedAs}) {
 return Object.hasOwn(aliases,readingPhrase(requestedAs))&&noteFields.has(name(column));
}

function coveredByLookup(request, lookup) {
 if(request.mean&&!meanRowsMatch(request,lookup))return false;
 let {positions,remainder}=splitPosition(request.copy);
 if(positions.length){
  const kind=positions[0].kind;
  if(!positions.every(part=>part.kind===kind))return false;
  const actual=kind==='行'?lookup.rowNumbers:runFields.has(name(lookup.match?.column||''))&&lookup.match.values;
  const expected=positions.flatMap(part=>part.numbers);
  if(!actual||exactValues(kind==='行'?expected.map(Number):expected)!==exactValues(actual))return false;
 }else{
  if(!lookup.match||lookup.match.values.length!==1||!sampleFields.has(name(lookup.match.column)))return false;
  const sample=lookup.match.values[0];
  if(typeof sample!=='string'||!remainder.includes(sample))return false;
  remainder=remainder.replace(sample,'');
 }
 for(const {column,requestedAs} of lookup.columns){
  const wording=requestedAs.trim(), phrase=readingPhrase(wording);
  if(!phrase||!matchesField(phrase,column))return false;
  if(!remainder.includes(wording))return false;
  remainder=remainder.replace(wording,'');
 }
 return !remainder.replace(/帮我|麻烦|请|按表上的顺序|按表格顺序|表格中|表上|表里|抄一下|抄给我|抄出来|读出来|有几条就给几条|只要读数|只要数值|那条|这几行|是多少|多少|原始|给我|把|的|和|与|以及|[\s，,、。！!？?]/gu,'');
}

function readingScope(instruction, fields) {
 if(!isCopyRequest(instruction)||instruction.length>220||!Array.isArray(fields)||fields.some(field=>typeof field!=='string'||!field))return null;
 const request=readingRequest(instruction);
 const {positions,remainder}=splitPosition(request.copy);
 let scope;
 if(positions.length){
  const kind=positions[0].kind;
  if(!positions.every(part=>part.kind===kind))return null;
  const values=[...new Set(positions.flatMap(part=>part.numbers))];
  if(values.length>25||values.some(value=>!Number.isSafeInteger(Number(value))||Number(value)<1))return null;
  const candidates=fields.filter(field=>runFields.has(name(field)));
  if(kind==='次'&&candidates.length!==1)return null;
  const rowNumbers=values.map(Number);
  if(tableOrder.test(request.copy))rowNumbers.sort((a,b)=>a-b);
  scope=kind==='行'?{rowNumbers}:{match:{column:candidates[0],values}};
 }else{
  const sample=instruction.match(/^(?:请|帮我|麻烦)?\s*([\p{Letter}\p{Number}_-]{1,24})那条/u)?.[1];
  const candidates=fields.filter(field=>sampleFields.has(name(field)));
  if(!sample||candidates.length!==1)return null;
  scope={match:{column:candidates[0],values:[sample]}};
 }
 const terms=[...new Set([...Object.keys(aliases),...fields])].filter(term=>term&&remainder.includes(term)).sort((a,b)=>b.length-a.length);
 const columns=[];
 for(const requestedAs of terms){
  if(requestedAs===scope.match?.values[0]||columns.some(entry=>entry.requestedAs.includes(requestedAs)))continue;
  const candidates=fields.filter(field=>matchesField(requestedAs,field));
  if(candidates.length!==1||columns.some(entry=>entry.column===candidates[0]))return null;
  columns.push({column:candidates[0],requestedAs});
 }
 if(!columns.length||columns.length>12)return null;
 const lookup={...scope,columns};
 return coveredByLookup(request,lookup)?lookup:null;
}

function matchesReadingScope(instruction, expected, actual) {
 if(!actual||!coveredByLookup(readingRequest(instruction),actual))return false;
 return exactValues(expected.columns.map(entry=>entry.column))===exactValues(actual.columns.map(entry=>entry.column))&&
  Boolean(expected.rowNumbers)===Boolean(actual.rowNumbers)&&expected.match?.column===actual.match?.column;
}

function requestsReadingMean(instruction,lookup) {
 const request=readingRequest(instruction);
 return request.mean===true&&isCopyRequest(instruction)&&coveredByLookup(request,lookup);
}

function rawReadingAnswer(instruction, command, report) {
 const lookup=command.args?.lookup;
 if(command.tool!=='inspect_data'||!lookup||report?.error||!report?.selection||report.offset!==0||
    report.nextOffset!==null||report.preview.length!==report.matchedRows)return null;
 const request=readingRequest(instruction);
 if(!isCopyRequest(instruction)||!coveredByLookup(request,lookup))return null;

 const chinese=/\p{Script=Han}/u.test(instruction);
 const completeRows=report.preview.map((row,index)=>[report.dataRowNumbers[index],...report.fields.map(field=>row[field]??'')]);
 const headings=[chinese?'数据行':'Data row',...report.fields.map(field=>{
  const wording=lookup.columns.find(entry=>entry.column===field)?.requestedAs;
  const name=wording?readingPhrase(wording)||field:field;
  const unit=report.declaredUnits?.[field];
  return unit?`${name} (${unit})`:name;
 })];
 const missing=report.selection.missing;
 // Allow the ordinary table renderer to handle more complex cell content.
 const literal=value=>typeof value==='number'||!/[|\[\]<>`*_~\\\r\n]/u.test(value);
 if(![...headings,...completeRows.flat(),...missing].every(literal))return null;
 const body=[];
 if(completeRows.length){
  const line=values=>`| ${values.join(' | ')} |`;
  body.push([line(headings),line(headings.map(()=> '---')),...completeRows.map(line)].join('\n'));
 }
 if(missing.length){
  const label=report.selection.mode==='column_value'?report.selection.column:(chinese?'数据行':'Data row');
  if(!literal(label))return null;
  body.push(chinese?`未找到 ${label}：${missing.join('、')}。`:`No matching ${label}: ${missing.join(', ')}.`);
 }
 if(request.mean){
  const summary=report.selectedMean;
  if(!summary)return null;
  if(summary.invalidRows.length)body.push(`数据行 ${summary.invalidRows.join('、')} 没有有效数值。`);
  if(Number.isFinite(summary.value)){
   const unit=report.declaredUnits?.[report.fields[0]];
   body.push(`所选 ${completeRows.length} 行的平均值为 ${summary.value}${unit?' '+unit:''}。`);
  }else body.push('所选行的数值不完整或无法计算，未给出平均值。');
 }
 return body.join('\n\n')||null;
}

module.exports={rawReadingAnswer,readingColumnConflicts,readingScope,matchesReadingScope,requestsReadingMean};
