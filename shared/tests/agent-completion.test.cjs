'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {runAgent}=require('../../app/agent/workspace-agent.cjs');
const {createNativeNext}=require('../../app/agent/native-agent.cjs');
const {guardedExecutor,validateTool}=require('../../app/agent/agent-tools.cjs');
const {accountBatch}=require('../../app/agent/agent-batch.cjs');
const call=(id,name,args)=>({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id,type:'function',function:{name,arguments:typeof args==='string'?args:JSON.stringify(args)}}]}}]});
const answer=content=>({choices:[{finish_reason:'stop',message:{content}}]});
const imported=(path,id)=>({path,status:'imported',dataset:{id}});
const batchArgs={rootId:'synthetic',files:[{path:'good.csv'},{path:'repair.csv'}]};
async function nativeRun(responses,execute,{maxSteps=24}={}){
 const bodies=[],events=[],finishes=[];const next=createNativeNext({model:'deepseek-flash',instruction:'Import all selected files and account for each result',initialContext:{},reasoning:b=>b,request:async body=>{bodies.push(body);const response=responses.shift();assert(response,'unexpected model request');return typeof response==='function'?response(body):response;}});
 const text=await runAgent({next,execute:guardedExecutor(execute),context:async()=>({}),onStep:async e=>events.push(e),onFinish:async e=>finishes.push(e),maxSteps});return {text,bodies,events,finish:finishes.at(-1)};
}
test('batch coverage is derived from every requested input, including missing results and explicit exclusions',()=>{
 const r=accountBatch('import_files',batchArgs,{complete:true,results:[imported('good.csv','d1')]});assert.equal(r.complete,false);assert.equal(r.coverage.requested,2);assert.equal(r.coverage.failed,1);assert.equal(r.coverage.items[1].source,'repair.csv');
 const b=accountBatch('plot_battery_files',{datasetIds:['good','rest'],firstCycles:10},{complete:true,files:[{datasetId:'good',status:'plotted',title:'GCD'},{datasetId:'rest',status:'excluded',title:'Rest only',reason:'only rest records'}]});assert.equal(b.complete,true);assert.equal(b.coverage.succeeded,1);assert.equal(b.coverage.inapplicable,1);
 const all=accountBatch('plot_battery_files',{datasetIds:['rest'],firstCycles:10},{complete:true,files:[{datasetId:'rest',status:'excluded',reason:'only rest records'}]});assert.equal(all.complete,true);assert.equal(all.coverage.failed,0);
 const missing=accountBatch('plot_batch',{plots:[{},{}],composition:{title:'a/b'}},{complete:true,figures:[{figureId:'a'},{figureId:'b'}]});assert.equal(missing.complete,false);assert.equal(missing.coverage.items.at(-1).source,'a/b');
});
test('premature completion automatically repairs only the failed file and preserves successful outputs',async()=>{
 const executed=[];const r=await nativeRun([call('batch','import_files',batchArgs),answer('All imported'),body=>{assert(body.messages.at(-1).content.includes('repair.csv'));return call('repair','import_file',{rootId:'synthetic',path:'repair.csv',headerRow:3});},answer('Both files imported')],async(name,args)=>{executed.push([name,args]);return name==='import_files'?{complete:false,results:[imported('good.csv','d1'),{path:'repair.csv',status:'failed',error:'header required'}]}:{dataset:{id:'d2'}};});
 assert.equal(executed.length,2);assert.equal(executed[1][1].path,'repair.csv');assert.equal(r.text,'Both files imported');assert.equal(r.finish.status,'completed_with_errors');assert.equal(r.finish.completion.pending.length,0);assert.equal(r.finish.completion.succeeded,2);assert(r.events.some(e=>e.status==='failed'));
});
test('unresolved batch failure cannot be reported as fully complete even after repeated final claims',async()=>{
 const r=await nativeRun([call('batch','import_files',batchArgs),answer('All done'),answer('All done'),answer('All done')],async()=>({complete:false,results:[imported('good.csv','d1'),{path:'repair.csv',status:'failed',error:'not a table'}]}));
 assert.equal(r.finish.status,'incomplete');assert.match(r.text,/尚未全部完成/);assert.match(r.text,/repair.csv/);assert(!r.text.includes('All done'));assert.equal(r.bodies.length,4);
});
test('all inapplicable files are terminal results, not repeated mutation requests',async()=>{
 const r=await nativeRun([call('rest','plot_battery_files',{datasetIds:['rest'],firstCycles:10}),answer('Only rest records; no curves created')],async()=>({complete:true,files:[{datasetId:'rest',status:'excluded',reason:'only rest records'}],figures:[]}));
 assert.equal(r.finish.status,'completed');assert.equal(r.finish.completion.inapplicable,1);assert.equal(r.bodies.length,2);
});
test('last allowed tool observation reaches a final summary without an extra mutation',async()=>{
 const r=await nativeRun([call('last','plot',{patch:{}}),body=>{assert.equal(body.tool_choice,'none');assert.equal(body.messages.find(m=>m.role==='tool').tool_call_id,'last');return answer('Figure generated');}],async()=>({figureId:'f',artifactId:'v1'}),{maxSteps:1});assert.equal(r.finish.status,'completed');assert.equal(r.finish.steps,1);assert.equal(r.text,'Figure generated');
 let executions=0;const exhausted=await nativeRun([call('first','list_workspace',{}),call('extra','plot',{patch:{}})],async()=>{executions++;return{};},{maxSteps:1});assert.equal(executions,1);assert.equal(exhausted.finish.status,'limit');assert.match(exhausted.text,/1 步上限/);
});
test('separated protocol mistakes reset consecutive repair budget but retain a bounded total',async()=>{
 const responses=[];for(let i=0;i<3;i++)responses.push(call('bad'+i,'list_workspace','{malformed'),call('ok'+i,'list_workspace',{}));responses.push(answer('Recovered'));
 const r=await nativeRun(responses,async()=>({datasets:[]}));assert.equal(r.text,'Recovered');assert.equal(r.finish.steps,3);
 const tooMany=[];for(let i=0;i<7;i++)tooMany.push(call('bad'+i,'list_workspace','{malformed'),call('ok'+i,'list_workspace',{}));await assert.rejects(nativeRun(tooMany,async()=>({})),/自动修复上限/);
});
test('invalid envelope in second queued call rejects all mutations before any execute',async()=>{
 const bad=call('first','plot',{patch:{}});bad.choices[0].message.tool_calls.push(call('second','inspect_data',{datasetId:'d',offset:-1}).choices[0].message.tool_calls[0]);let executed=0;
 const r=await nativeRun([bad,answer('Invalid call avoided')],async()=>{executed++;return{};});assert.equal(executed,0);assert.equal(r.text,'Invalid call avoided');
 assert.throws(()=>validateTool('edit_selection',{changes:{visible:'false'}}),/boolean/);
});
test('partial batch results are not cached as successes and identical failures remain bounded',async()=>{
 let executions=0;const exec=guardedExecutor(async()=>{executions++;return {complete:false,results:[imported('good.csv','d1'),{path:'repair.csv',status:'failed',error:'bad header'}]};});
 await exec('import_files',batchArgs);await exec('import_files',batchArgs);await assert.rejects(exec('import_files',batchArgs),/参数未修正/);assert.equal(executions,2);
});
test('a thrown batch failure accounts for every output and a corrected batch clears those failures',async()=>{
 let attempts=0;const initial={plots:[{figure_title:'A'},{figure_title:'B'}],composition:{title:'A/B'}},fixed={plots:[{figure_title:'A',style:{font_pt:10}},{figure_title:'B'}],composition:{title:'A/B'}};
 const r=await nativeRun([call('bad','plot_batch',initial),answer('All done'),call('fixed','plot_batch',fixed),answer('Both panels and composition created')],async()=>{if(++attempts===1)throw Error('invalid font');return {complete:true,figures:[{figureId:'a'},{figureId:'b'}],composition:{figureId:'ab'}};});
 assert.equal(r.finish.status,'completed_with_errors');assert.equal(r.finish.completion.succeeded,3);assert.equal(r.finish.completion.pending.length,0);assert.equal(attempts,2);
});
