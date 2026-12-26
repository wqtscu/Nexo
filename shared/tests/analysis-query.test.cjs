'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {root,build}=require('./test-paths.cjs'),state=path.join(build,'wide-analysis-'+crypto.randomUUID()),folder=path.join(state,'source');
let commands=[],calls=0;global.fetch=async()=>{throw Error('Network forbidden')};
require('../../app/models/services.cjs').callDeepSeek=async(_auth,_model,body)=>{const item=commands.shift();assert(item);const c=typeof item==='function'?item(body):item;calls++;return {choices:[{finish_reason:c.tool?'tool_calls':'stop',message:c.tool?{tool_calls:[{id:'query-'+calls,type:'function',function:{name:c.tool,arguments:JSON.stringify(c.args)}}]}:{content:c.message}}]};};
const last=b=>JSON.parse(b.messages.filter(m=>m.role==='tool').at(-1).content);
test('wide unrelated sensor data can query later columns without confusing host and metadata IDs',async()=>{
 await fs.mkdir(folder,{recursive:true});const fields=Array.from({length:12},(_,i)=>String.fromCharCode(65+i));await fs.writeFile(path.join(folder,'sensors.csv'),fields.join(',')+'\n'+[1,2,3,4].map(n=>fields.map((_,i)=>n===3&&i===8?'':n*(i+1)).join(',')).join('\n'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:path.join(state,'workspace'),emit:()=>{},dialog:async()=>({canceled:false,filePaths:[folder]}),openPath:async()=>{},openExternal:async()=>{}});
 try{await studio.initialize();const h=studio.handlers;await h.settingsSave({model:'deepseek-flash',apiKey:'synthetic-no-network'});let s=await h.createSession();s=await h.renameSession({id:s.id,title:'Synthetic wide sensor analysis'});s=await h.agentGrantFolder({id:s.id});const imported=await h.importFiles({id:s.id,rootId:s.agentFolders[0].id,files:[{path:'sensors.csv'}]});const datasetId=imported.results[0].dataset.id;const before=await h.sessionGet({id:s.id});let sourceId;
 commands=[{tool:'analyze_data',args:{datasetId}},body=>{const r=last(body);sourceId=r.sources[0].dataset_id;assert.notEqual(sourceId,datasetId);assert.equal(r.sources[0].steps[0].fields_truncated,true);return {tool:'analyze_data',args:{datasetId,query:{method:'summary',columns:['I','J']}}};},body=>{const r=last(body);assert(!r.error,JSON.stringify(r));const q=r.sources[0].steps[0];assert.equal(q.used_rows,3);assert.equal(q.groups[0].fields[0].column,'I');assert.equal(q.groups[0].fields[0].max,36);return {tool:'analyze_data',args:{datasetId,query:{source_id:datasetId,method:'summary',columns:['J']}}};},body=>{assert.equal(last(body).sources[0].steps[0].used_rows,4);return {tool:'analyze_data',args:{datasetId,query:{source_id:sourceId,method:'summary',columns:['K','L']}}};},body=>{assert.equal(last(body).sources[0].steps[0].groups[0].fields[1].max,48);return {tool:'analyze_data',args:{datasetId,query:{source_id:'foreign-source',method:'summary',columns:['J']}}};},body=>{assert.match(last(body).error,/does not belong/);return {message:'Later-column aggregates are verified; independent-series missingness and dataset scope were preserved.'};}];
 s=await h.chat({id:s.id,text:'Read only: summarize all synthetic sensor columns, including those omitted from the compact first summary. Preserve independent series.'});assert.equal(commands.length,0);assert.equal(s.agentRun.status,'completed_with_errors');assert.deepEqual(s.figures,before.figures);
 }finally{await studio.close()}
});
test('query envelope defaults only redundant locators and empty optional filters',()=>{
 const q=require('../../app/analysis/analysis-query.cjs');assert.deepEqual(q.normalize({method:'summary',columns:['x']},{datasetId:'host',sourceId:'file'}),{source_id:'file',method:'summary',columns:['x'],group_by:null,filters:[]});assert.throws(()=>q.normalize({method:'summary',columns:['x'],source_id:'other'},{datasetId:'host',sourceId:'file'}),/does not belong/);assert.throws(()=>q.normalize({method:'summary',columns:['x'],code:'bad'},{datasetId:'host',sourceId:'file'}),/Unsupported/);
});

test('temperature bounds and sample deviation preserve the requested population',()=>{
 const {requestedScope,matchesRequestedScope}=require('../../app/analysis/analysis-query.cjs');
 const isTemperature=column=>column==='T';
 for(const question of ['只要 80 度或以上的行','只看温度至少 ８０℃ 的行','只看不低于 80 摄氏度的行']){
  const scope=requestedScope(question);
  assert.deepEqual(scope.bounds,[{op:'gte',value:80}]);
  assert(!matchesRequestedScope({method:'summary',filters:[]},scope,isTemperature));
  assert(!matchesRequestedScope({method:'summary',filters:[{column:'T',op:'gt',value:80}]},scope,isTemperature));
 }
 const aggregate=requestedScope('给我样本标准差和分母，别做显著性检验。');
 assert(!matchesRequestedScope({method:'summary',group_by:'batch'},aggregate,isTemperature));
 assert(matchesRequestedScope({method:'summary'},aggregate,isTemperature));
 const byBatch=requestedScope('按批次算样本标准差。');
 assert(matchesRequestedScope({method:'summary',group_by:'batch'},byBatch,isTemperature));
 assert(!requestedScope('只分析批次 B，且排除终点那次。').grouping);
 assert(requestedScope('分别给各列有效值').independentValidity);
 assert(!requestedScope('给两列同时都非空的完整行').independentValidity);
});

test('a fit with several candidates needs an actual measurement pair',()=>{
 const {unresolvedFitAxes}=require('../../app/analysis/analysis-query.cjs');
 const fields=['Signal','Input','Quadratic'];
 assert(unresolvedFitAxes('用二次拟合看曲率，给出标准化变量定义和系数，不要画图。',fields));
 assert(unresolvedFitAxes('用完整原始点做线性拟合，给拟合系数和残差自由度，不要画图。',fields));
 assert(!unresolvedFitAxes('横轴用 Input，纵轴用 Signal，帮我做二次拟合。',fields));
 assert(!unresolvedFitAxes('用 Quadratic 对 Input 做二次拟合。',fields));
});
