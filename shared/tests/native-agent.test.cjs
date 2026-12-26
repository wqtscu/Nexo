'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createNativeNext,parseReply,SYSTEM}=require('../../app/agent/native-agent.cjs');
const {TOOLS,guardedExecutor,schemaSections}=require('../../app/agent/agent-tools.cjs');
const {runAgent}=require('../../app/agent/workspace-agent.cjs');
const calls=(items,reasoning='opaque transport-only reasoning')=>({choices:[{finish_reason:'tool_calls',message:{content:null,reasoning_content:reasoning,tool_calls:items.map(([id,name,args])=>({id,type:'function',function:{name,arguments:typeof args==='string'?args:JSON.stringify(args)}}))}}]});
const answer=text=>({choices:[{finish_reason:'stop',message:{content:text}}]});
async function run(responses,execute=async()=>({ok:true})){const bodies=[],events=[];const next=createNativeNext({model:'deepseek-flash',instruction:'use public data',initialContext:{},reasoning:b=>b,request:async body=>{bodies.push(body);const r=responses.shift();assert(r,'unexpected request');return typeof r==='function'?r(body):r}});const text=await runAgent({next,execute:guardedExecutor(execute),context:async()=>({}),onStep:async e=>events.push(e)});return {text,bodies,events};}
test('native calls execute in order and preserve complete tool IDs and reasoning during this run',async()=>{const executed=[];const r=await run([calls([['a','list_workspace',{}],['b','search_files',{query:'iris'}]]),body=>{assert.equal(body.messages[2].reasoning_content,'opaque transport-only reasoning');assert.deepEqual(body.messages.filter(m=>m.role==='tool').map(m=>m.tool_call_id),['a','b']);assert(!body.response_format);return answer('done')}],async name=>{executed.push(name);return {ok:true}});assert.deepEqual(executed,['list_workspace','search_files']);assert.equal(r.text,'done');assert(!JSON.stringify(r.events).includes('opaque transport'));});
test('malformed batch never partially executes and has bounded repairs',async()=>{let executions=0;const bad=calls([['a','list_workspace',{}],['b','search_files','{broken']]);const r=await run([bad,calls([['c','list_workspace',{}]]),answer('fixed')],async()=>{executions++;return {ok:true}});assert.equal(executions,1);assert.equal(r.bodies.length,3);await assert.rejects(run([bad,bad,bad]),/JSON/);});
test('truncated native output and unknown tool operations are rejected',()=>{assert.throws(()=>parseReply({...calls([['a','list_workspace',{}]]),choices:[{finish_reason:'length',message:{}}]}));assert.throws(()=>parseReply(calls([['a','shell',{command:'anything'}]])));assert.throws(()=>parseReply(answer('{"tool":"plot","args":{}}')));});
test('local tool-envelope checks reject bad offsets and extra args before executing',async()=>{let count=0;const exec=guardedExecutor(async()=>{count++;return {ok:true}});for(const [n,a] of [['search_files',{offset:-1}],['inspect_data',{datasetId:'x',offset:2.5}],['plot',{patch:{},shell:'x'}],['get_plot_schema',{sections:['unknown']}]])await assert.rejects(exec(n,a));assert.equal(count,0);});
test('same successful mutation reuses result only within its own run; failed calls can be corrected',async()=>{let count=0;const impl=async()=>({figureId:'f'+(++count)}),exec=guardedExecutor(impl);assert.equal((await exec('plot',{patch:{style:{marker:'*'}}})).figureId,'f1');const duplicate=await exec('plot',{patch:{style:{marker:'*'}}});assert.equal(duplicate.figureId,'f1');assert.equal(duplicate.reused,true);await guardedExecutor(impl)('plot',{patch:{style:{marker:'*'}}});assert.equal(count,2);let attempts=0;const flaky=guardedExecutor(async()=>{if(++attempts===1)throw Error('failed');return {ok:true}});await assert.rejects(flaky('plot',{patch:{}}));await flaky('plot',{patch:{}});assert.equal(attempts,2);});
test('schemas are loaded explicitly and initial tool prompt excludes the full plotting contract',()=>{const rules=schemaSections(['curves','research']);assert(rules.curves.includes('FIVE-POINT STAR'));assert(rules.research.includes('mapping'));assert(!SYSTEM.includes('point_highlights:['));assert(TOOLS.every(t=>t.function.parameters.additionalProperties===false));});
test('image evidence is sent only after the actual tool observation',async()=>{const r=await run([calls([['a','view_image',{figureId:'f'}]]),body=>{const image=body.messages.at(-1).content;assert.equal(image[0].image_url.url,'data:image/png;base64,AAAA');return answer('inspected')}],async()=>({image:'data:image/png;base64,AAAA',note:'actual preview'}));assert.equal(r.text,'inspected');assert(!r.bodies[0].messages.some(x=>Array.isArray(x.content)));});
test('several queued photo supplements keep every attachment in the next request',async()=>{
 const images=Array.from({length:10},(_,i)=>'data:image/png;base64,'+Buffer.from('synthetic-image-'+i).toString('base64'));
 const pending=[{text:'First supplement',images:images.slice(2,7)},{text:'Second supplement',images:images.slice(7)}];
 const next=createNativeNext({model:'deepseek-flash',instruction:'Read the photos',initialContext:{},initialImages:images.slice(0,2),
  reasoning:body=>body,takeSupplements:async()=>pending.splice(0),request:async body=>{
   assert.deepEqual(body.messages.flatMap(m=>Array.isArray(m.content)?m.content:[]).map(x=>x.image_url.url),images);
   return answer('all ten');
  }});
 assert.equal(await runAgent({next,context:async()=>({}),execute:async()=>{throw Error('No tool expected')}}),'all ten');
});
test('repeated native call IDs never execute a mutation twice',async()=>{let count=0;const repeat=calls([['same','plot',{patch:{}}]]);const r=await run([repeat,repeat,answer('done')],async()=>{count++;return {figureId:'f'}});assert.equal(count,1);assert.equal(r.text,'done');});
test('unchanged failing action stops after two executions and the run can report that block',async()=>{
 let count=0;
 const failure=async()=>{count++;throw Error('bad data')};
 const invoke=guardedExecutor(failure);
 for(let i=0;i<2;i++)await assert.rejects(invoke('plot',{patch:{}}),/bad data/);
 await assert.rejects(invoke('plot',{patch:{}}),e=>e.repeatedOperation&&/参数未修正/.test(e.message));
 assert.equal(count,2);
 count=0;
 const result=await run([...['a','b','c'].map(id=>calls([[id,'plot',{patch:{}}]])),answer('单项失败，数据未变。')],failure);
 assert.equal(count,2);
 assert.match(result.events.at(-1).error,/本项已跳过/);
 assert.equal(result.text,'单项失败，数据未变。');
});
test('large observations no longer stop at the old 160k character ceiling',async()=>{let count=0;const result=await run([calls([['a','get_plot_schema',{sections:['axes']}]]),calls([['b','get_plot_schema',{sections:['axes']}]]),calls([['c','get_plot_schema',{sections:['axes']}]]),answer('done')],async()=>{count++;return {rules:'x'.repeat(59000)}});assert.equal(result.text,'done');assert.equal(count,3);});
test('local selection context omits bulk table/config but preserves exact target identity, scope and evidence',()=>{const {compactContext}=require('../../app/agent/native-agent.cjs');const selection={kind:'region',targets:[{id:'points:a',point_indices:[2,5]}]},raw={selection,edit_locks:{data:true},datasets:[{id:'d',title:'public',kind:'table',preview:Array(50).fill({x:1})}],current_config:{style:{annotations:Array(40).fill({text:'old'})}},figures:[{id:'f'},{id:'other'}],active_figure_id:'f'};const small=compactContext(raw);assert.equal(small.selection,selection);assert.deepEqual(small.edit_locks,{data:true});assert(!small.current_config);assert(!small.datasets[0].preview);assert.equal(small.figures.length,1);assert(JSON.stringify(small).length<JSON.stringify(raw).length*.5);});
test('multiple selected-object mutations in one model response are rejected before any executes',async()=>{let count=0;const replies=[calls([['a','edit_selection',{changes:{color:'#ff0000'}}],['b','edit_selection',{changes:{marker:'*'}}]]),calls([['c','edit_selection',{changes:{color:'#ff0000',marker:'*'}}]]),answer('done')];const next=createNativeNext({model:'deepseek-flash',instruction:'change this point',initialContext:{selection:{kind:'point',id:'point:a:1'}},reasoning:b=>b,request:async()=>replies.shift()});await runAgent({next,execute:guardedExecutor(async()=>{count++;return {ok:true}}),context:async()=>({}),onStep:async()=>{}});assert.equal(count,1);});

test('truncated large batch gets a larger bounded budget and compact single-call repair without partial execution',async()=>{let executions=0;const diagnostics=[],bodies=[];const replies=[{choices:[{finish_reason:'length',message:{tool_calls:[{id:'unfinished',type:'function',function:{name:'plot_batch',arguments:'{"plots":['}}]}}]},calls([['fixed','plot_battery_files',{datasetIds:['one'],firstCycles:10}]]),answer('done')];const next=createNativeNext({model:'deepseek-flash',instruction:'each file first 10 cycles',initialContext:{},reasoning:b=>b,request:async b=>{bodies.push(b);return replies.shift()},onProtocolError:d=>diagnostics.push(d)});await runAgent({next,execute:guardedExecutor(async()=>{executions++;return{complete:true,files:[{datasetId:'one',status:'plotted',cycles:[1]}]}}),context:async()=>({}),onStep:async()=>{}});assert.equal(executions,1);assert.equal(bodies[0].max_tokens,8192);assert.equal(bodies[1].max_tokens,12288);assert.equal(diagnostics[0].finishReason,'length');assert(!JSON.stringify(diagnostics).includes('unfinished'));});

test('ordinary selection retains general plotting and new figures; explicit locks still block edits',async()=>{
 let offered;const next=createNativeNext({model:'deepseek-flash',instruction:'create another plot',initialContext:{selection:{kind:'point',id:'p'}},reasoning:b=>b,request:async body=>{offered=body.tools.map(x=>x.function.name);return answer('done')}});await next({history:[],remaining:24});assert(offered.includes('run_plot_code'));assert(offered.includes('import_file'));assert(offered.includes('plot'));
 const guard=require('../../app/figures/workbench.cjs').guard,s={selection:{kind:'point'},editLocks:{style:true},config:{plot_type:'scatter',style:{font_pt:9}},activeFigureId:'f'};assert.doesNotThrow(()=>guard(s,{figure_action:'new',plot_type:'line'}));assert.throws(()=>guard(s,{style:{font_pt:11}}),/锁定/);assert.doesNotThrow(()=>guard({...s,editLocks:{}},{style:{font_pt:11}}));
});

test('library read tools remain available for a library created during the same task',()=>{
 const names=require('../../app/agent/native-agent.cjs').toolsFor({permissions:{mode:'workspace'}}).map(t=>t.function.name);
 for(const n of ['search_literature','read_literature','classify_literature'])assert(names.includes(n));
});

test('a deferral with safe remaining work does not end the task, while a required grant does',async()=>{
 const result=await run([calls([['a','list_workspace',{}]]),answer('已完成一部分，需要后再继续。'),
  calls([['b','search_files',{query:'data'}]]),answer('已检查可见文件。')]);
 assert.equal(result.text,'已检查可见文件。');
 assert.equal(result.events.filter(x=>x.status==='completed').length,2);
 const blocked=await run([answer('未授权，需要后再继续。')]);
 assert.equal(blocked.bodies.length,1);
});
test('blocked duplicate calls leave other independent work runnable',async()=>{
 const callsMade=[];
 const result=await run([
  ...['a','b','c'].map(id=>calls([[id,'search_files',{query:'old'}]])),
  calls([['d','search_files',{query:'other'}]]),answer('其他文件已核对，原位置不可用。')
 ],async(_name,args)=>{
  callsMade.push(args.query);
  if(args.query==='old')throw Error('unavailable');
  return {files:[]};
 });
 assert.deepEqual(callsMade,['old','old','other']);
 assert.match(result.text,/已核对/);
});
