'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
const guard=require('../../app/agent/task-goal.cjs');
const lessons=require('../../app/agent/taught-methods.cjs');
const feedback=require('../../app/agent/feedback-memory.cjs');
const graph=require('../../app/workflows/tool-graph.cjs');
const habits=require('../../app/workflows/tool-habits.cjs');
const history=require('../../app/workspace/chat-history.cjs');
const c=require('../../app/workflows/contract.cjs');
const style=require('../../app/figures/style-references.cjs');
const {createStudio}=require('../studio-core.cjs');

test('the requested figures and panel need independent receipts, including after resume',()=>{
 const goal=guard.create('请画两张折线图，然后把它们合成一张组图',[{tool:'plot',result:{figureId:'a',artifactId:'1'}}]);
 assert.deepEqual(goal.snapshot().pending,['单图 1/2','组图']);
 goal.observe('plot',{figureId:'a',artifactId:'2'});
 goal.observe('plot',{figureId:'b',artifactId:'3',error:'failed'});
 assert(goal.validate('全部完成').requireComplete);
 goal.observe('plot',{figureId:'b',artifactId:'4'});
 assert.deepEqual(goal.snapshot().pending,['组图']);
 goal.revise('不用合成一张组图');assert.equal(goal.validate('完成'),null);
 for(const text of ['如何绘制折线图？','不要画图','解释一下如何计算均值'])assert.equal(guard.create(text).snapshot(),undefined);
});
test('a prohibition is not a request for an execution receipt',()=>{
 for(const text of ['只给建议，不调用工具。','请勿运行工具','不要调用任何工具，解释结果','No tools.','Please do not use any tools.']){
  assert(guard.forbidsTools(text),text);
  assert.equal(guard.create(text).snapshot(),undefined);
  const goal=guard.create('调用工具');
  assert.deepEqual(goal.snapshot().pending,['工具运行']);
  goal.revise(text);
  assert.equal(goal.snapshot(),undefined);
 }
 for(const text of ['使用工具','不要执行这个工具，再绘制折线图','如果不调用工具会怎样？','Do not run this tool.'])assert(!guard.forbidsTools(text),text);
 assert.deepEqual(guard.requirements('不调用这个工具，画图'),{chart:1});
});
test('no repeat loop after a successful operation and no duplicate goal receipts',async()=>{
 let executions=0,finish;
 await require('../../app/agent/workspace-agent.cjs').runAgent({stallLimit:3,progressLimit:120,
  next:async()=>({tool:'list_workspace',args:{}}),context:()=>({}),onStep:async()=>{},
  onFinish:value=>finish=value,execute:async()=>{executions++;return {}}});
 assert.equal(executions,3);assert.equal(finish.status,'incomplete');assert(finish.stalled);
});
test('stepwise coaching, corrections, scope, sensitive exclusions and deletion',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)');
 const memory=lessons.store(db,f=>f());
 const s={id:'1',messages:[],researchProjectId:'one'},prev={role:'assistant',id:'before',text:'ok'};
 for(const text of ['我教你处理阻抗谱，先读表头','第二步选实部和虚部','不对，第二步选实部和负虚部','最后检查频率顺序']){
  s.messages.push({role:'user',text});memory.record(s,text,prev);s.messages.push(prev);
 }
 assert.match(memory.manage(s,'记住这个流程',prev),/记住/);
 const result=memory.relevant({...s,id:'new'},'请处理新的阻抗谱文件');
 assert.equal(result.length,1);assert.match(result[0].steps,/负虚部/);assert.doesNotMatch(result[0].steps,/实部和虚部/);
 assert.equal(memory.relevant(s,'给我画充放电曲线').length,0);
 assert.equal(memory.relevant({...s,researchProjectId:'two'},'处理阻抗谱').length,0);
 assert.equal(memory.relevant(s,'不用上次的方法，处理阻抗谱').length,0);
 for(const text of ['我教你设置密码','我教你提升权限','第一步打开 /Users/a/data','这次不记住这个方法'])memory.record(s,text,prev);
 assert.equal(s.lessonDraft,undefined);
 s.messages.push({role:'user',text:'统计放电容量'});
 memory.record(s,'不对，我要的是放电容量',prev);assert.equal(memory.list(s)[0].kind,'correction');
 assert.match(memory.manage(s,'查看教学记忆'),/负虚部/);
 memory.manage(s,'忘记第 1 条教学记忆');assert.equal(memory.list(s).length,1);
 memory.manage(s,'清空教学记忆');assert.equal(memory.list(s).length,0);
 assert.equal(feedback.feedback(s,'回答不要罗列',prev,{text:'- A\n- B'})[0].origin,'correction');
 assert.deepEqual(feedback.infer('这次用中文回答'),[]);
});
test('methods never cross project boundaries or copy past filenames, parameters, or content',()=>{
 const s={agentPermission:'workspace'},f=[{filename:'one.csv',id:'a'}],text='请分析附件的颗粒尺寸';
 const key=habits.signature(s,text,f);
 assert(key);assert.equal(key,habits.signature(s,'帮我分析这份文件的颗粒尺寸。',[{filename:'two.csv'}]));
 assert.notEqual(key,habits.signature({...s,researchProjectId:'p'},text,f));
 assert.notEqual(key,habits.signature(s,text,[{filename:'one.tsv'}]));
 for(const input of ['这次分析附件的颗粒尺寸','不要分析附件的颗粒尺寸','分析附件里的密钥'])assert(!habits.signature(s,input,f));
 assert(!habits.signature({...s,agentPermission:'confirm'},text,f));
 const item={ref:{digest:'one'},inputs:{file:{type:'file',extensions:['csv']}}};
 const current={capabilities:[item],files:[{id:'new',extension:'csv'}]},rule={ready:true,agentDigest:'one'};
 assert.deepEqual(habits.command(null,s,rule,current),{agentDigest:'one',files:[{id:'new',port:'file'}],parameters:{}});
 assert(!habits.command(null,s,rule,{...current,capabilities:[]}));
 item.inputs.mass={type:'number'};assert(!habits.command(null,s,rule,current));
});
test('merging shares identical computation and splitting prunes unused input branches',()=>{
 const value={type:'number'},source='def run(inputs):\n    return {"value": inputs["x"]}\n';
 const node={id:'read',title:'Read',inputs:{x:value},outputs:{value},bind:{x:{from:'inputs.x'}},python:{source,requires:[]}};
 function workflow(port){
  return {format:'nexo.workflow/1',id:'local/'+port,title:port,version:'1.0.0',description:'test',task:'local/method',inputs:{x:value},outputs:{[port]:{schema:value,bind:{from:'read.value'}}},nodes:[node],
   examples:[{id:'sample',inputs:{x:1},checks:[{port,equals:1}]}]};
 }
 const a=workflow('first'),b=workflow('second'),combined=graph.fuse(a,b);
 c.definition(combined);c.graph(combined);
 assert.equal(combined.nodes.length,1);assert.equal(combined.examples[0].checks.length,2);
 combined.nodes.push({...node,id:'other',bind:{x:{from:'inputs.y'}}});combined.inputs={x:value,y:value};
 combined.examples[0].inputs={x:1,y:1};combined.outputs.second.bind.from='other.value';
 const first=graph.split(combined,'first');c.definition(first);c.graph(first);
 assert.equal(first.nodes.length,1);assert.deepEqual(Object.keys(first.inputs),['x']);
 assert.equal(combined.nodes.length,2);
 assert.equal(graph.specialization(combined,'分析附件，只要 first。').nodes.length,1);
 assert(!graph.specialization(combined,'分析附件，只要 first 和 second'));
 assert(!graph.specialization(combined,'分析附件，只要 unknown'));
 assert(!graph.specialization(combined,'分析附件，包含 first'));
 assert.equal(graph.request('拆分工具「读数」，只保留 first').port,'first');
 assert.deepEqual(graph.request('合并工具「甲」和「乙」').names,['甲','乙']);
});
test('large histories load bounded turn pages without losing any message',()=>{
 const list=Array.from({length:4001},(_,i)=>({id:String(i),runId:String(Math.floor(i/3)),text:'x'.repeat(300)}));
 let previous,ids=[];
 do{
  const p=history.page(list,80,{beforeMessageId:previous});
  assert(p.messages.length<=82);ids=[...p.messages.map(x=>x.id),...ids];previous=p.historyPage.earlier?p.messages[0].id:null;
 }while(previous);
 assert.deepEqual(ids,list.map(x=>x.id));
 assert(history.page(list,80,{aroundMessageId:'900'}).messages.some(x=>x.id==='900'));
});
test('a self-contained table skips history compaction until a fallback needs the conversation',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'deferred-history-'));
 const calls=[],summary='转速固定，温度随机。';
 let fallback=false,recent;
 // Exercise real compaction with a small budget and an offline transport.
 const context=require('../../app/agent/agent-context.cjs'),prepare=context.prepareHistory;
 t.mock.method(context,'prepareHistory',options=>prepare({...options,capacity:2048}));
 t.mock.method(require('../../app/models/services.cjs'),'callDeepSeek',async(_key,_model,body)=>{
  const reply=content=>({choices:[{finish_reason:'stop',message:{content}}]});
  const input=JSON.parse(body.messages[1].content);
  if(input.previousSummary!==undefined){
   calls.push('summary');
   assert(input.messages.some(m=>m.text.includes('转速固定')));
   return reply(summary);
  }
  if(input.columns){
   calls.push('measures');
   assert(!JSON.stringify(body).includes('转速固定'));
   return reply(JSON.stringify({metrics:fallback?[]:[{key:'avg',op:'mean',column:'power'}]}));
  }
  calls.push('conversation');
  recent=input.recent_conversation;
  return reply('已了解。');
 });
 const studio=createStudio({projectRoot:root,dataRoot,dialog:async()=>({canceled:true}),emit(){}});
 t.after(async()=>{await studio.close();await fs.rm(dataRoot,{recursive:true,force:true})});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-local-mock-key'});
 const {id}=await h.createSession();
 const seed=await h.chat({id,text:'请概括以下背景。'+'转速固定，温度随机。'.repeat(48)});
 assert.equal(seed.agentRun.status,'completed',seed.messages.at(-1).text);
 assert.deepEqual(calls,['conversation']);
 calls.length=0;
 const file={name:'power.csv',base64:Buffer.from('power,run\n2,1\n6,2\n').toString('base64')};
 const {references:[ref]}=await h.attachWorkflowChatFiles({id,files:[file]});
 const query={id,references:[ref.id],text:'整表 power 的平均值是多少？只返回 JSON，键为 avg。'};
 const done=await h.chat(query);
 assert.equal(done.agentRun.status,'completed',done.messages.at(-1).text);
 assert.deepEqual(calls,['measures']);
 assert.equal(done.messages.at(-1).tableCalculation.values.avg,4);
 const review=t.mock.method(require('../../app/analysis/scientific-review.cjs'),'calculate',async()=>({clarification:'请提供批次列。'}));
 const question=await h.chat({...query,text:'用整表计算各批次功率均值，判断批次偏差是否可靠。'});
 review.mock.restore();
 assert.equal(question.agentRun.status,'incomplete');
 assert.deepEqual(calls,['measures']);
 fallback=true;
 const result=await h.chat(query);
 assert.equal(result.agentRun.status,'completed',result.messages.at(-1).text);
 assert.deepEqual(calls,['measures','measures','summary','conversation']);
 assert(recent.some(m=>m.kind==='context_summary'&&m.text.includes(summary)));
 assert(recent.some(m=>m.text===done.messages.at(-1).text));
 assert(recent.some(m=>m.text===question.messages.at(-1).text));
});
test('a newly confirmed kind overrides an unrelated reference, defaults remain scoped',()=>{
 const ref={name:'sample',sha256:'a'.repeat(64)},settings={styleReferences:[{kind:'line',reference:ref,updatedAt:1}],plotStyleMemory:[{kind:'line',state:'confirmed',updatedAt:2,style:{font_pt:14}}]};
 assert(!style.current(settings,'line'));assert(!style.current(settings,'bar'));
 settings.styleReferences[0].updatedAt=3;assert.equal(style.source(settings,'line').sha256,ref.sha256);
});
test('branch and edit preserve the original, stop at the selected message and reopen after restart',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'branch-'));
 const open=async()=>{const instance=createStudio({projectRoot:root,dataRoot,dialog:async()=>({canceled:true}),emit:()=>{}});await instance.initialize();return instance};
 let studio=await open();
 t.after(async()=>{await studio.close();await fs.rm(dataRoot,{recursive:true,force:true});});
 const h=studio.handlers;
 await h.bootstrap({summaries:true,historyPageSize:20});
 const {id}=await h.createSession();
 const file={name:'曲线 1.csv',base64:Buffer.from('x,y\n1,2\n').toString('base64')};
 const {references:[attachment]}=await h.attachWorkflowChatFiles({id,files:[file]});
 const session=await h.chat({id,text:'以后回答请用中文。'});
 const selected=session.messages[0];
 await h.chat({id,text:'以后回答先给结论。'});
 const fork=await h.branchChat({id,messageId:selected.id});
 const edit=await h.branchChat({id,messageId:selected.id,before:true,referenceIds:[attachment.id]});
 assert.notEqual(fork.id,id);assert.equal(fork.messages.length,1);assert.equal(edit.messages.length,0);
 assert.equal(edit.agentRun,undefined);assert.equal(edit.pendingApproval,undefined);
 assert.equal((await h.referenceIndex({id:edit.id})).find(x=>x.id===attachment.id).filename,file.name);
 await assert.rejects(h.branchChat({id,messageId:selected.id,before:true,referenceIds:['missing']}),/不可用/);
 assert.equal((await h.sessionGet({id})).messages.length,4);
 await studio.close();studio=await open();
 assert.equal((await studio.handlers.sessionGet({id:fork.id})).branchOf.id,id);
 assert.equal((await studio.handlers.sessionGet({id})).messages.length,4);
});

test('offline attachment tracing preserves source metadata and paged search anchors',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'source-pages-'));
 const studio=createStudio({projectRoot:root,dataRoot,dialog:async()=>({canceled:true}),emit:()=>{}});
 await studio.initialize();
 t.after(async()=>{await studio.close();await fs.rm(dataRoot,{recursive:true,force:true})});
 const h=studio.handlers;
 await h.bootstrap({summaries:true,historyPageSize:20});
 const {id}=await h.createSession();
 const token=require('../../app/data/provenance.cjs').create([{data:'original.csv',input_sha256:'a'.repeat(64)}],'code');
 const file={name:'measurement.json',base64:Buffer.from(JSON.stringify(token)).toString('base64')};
 const {references:[attachment]}=await h.attachWorkflowChatFiles({id,files:[file]});
 const trace=await h.chat({id,text:'溯源',references:[attachment.id]});
 assert.equal(trace.messages[0].workflowFiles[0].id,attachment.id);
 assert.match(trace.messages.at(-1).text,/original\.csv/);
 assert.match(trace.messages.at(-1).text,/尚未证实/);
 const old=trace.messages[0].id;
 for(let i=0;i<12;i++)await h.chat({id,text:'查看教学记忆'});
 const recent=await h.sessionGet({id});
 assert.equal(recent.messages.length,20);
 assert.equal(recent.historyPage.total,26);
 const earlier=await h.sessionGet({id,beforeMessageId:recent.messages[0].id});
 assert.equal(earlier.messages.length,6);
 const restored=await h.sessionGet({id,aroundMessageId:old});
 assert.equal(restored.messages[0].id,old);
 const child=await h.branchChat({id,messageId:old,before:true,referenceIds:[attachment.id]});
 const again=await h.chat({id:child.id,text:'溯源',references:[attachment.id]});
 assert.equal(again.messages.at(-1).text,trace.messages.at(-1).text);
});

test('a structured fallback with no measurements keeps the table task open',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'missing-result-'));
 const review=require('../../app/analysis/scientific-review.cjs');
 const text='报告附件整表两组的均值差和标准误，判断差异是否可信。只返回 JSON，数值键 delta、se，字符串键 note。';
 const answer=JSON.stringify({delta:null,se:null,note:'请补充分组。'});
 assert(review.allMetricsMissing(text,'```json\n'+answer+'\n```'));
 assert(!review.allMetricsMissing(text,'{"delta":0,"se":null}'));
 assert(!review.allMetricsMissing(text,'{"delta":null}'));
 assert(!review.allMetricsMissing('请解释空值',answer));
 t.mock.method(review,'calculate',async()=>undefined);
 t.mock.method(require('../../app/models/services.cjs'),'callDeepSeek',async(_key,_model,body)=>{
  const content=body.messages[0].content.startsWith('Name a scientific')?'{"title":"Means"}':answer;
  return {choices:[{finish_reason:'stop',message:{content}}]};
 });
 const studio=createStudio({projectRoot:root,dataRoot,dialog:async()=>({canceled:true}),emit(){}});
 t.after(async()=>{await studio.close();await fs.rm(dataRoot,{recursive:true,force:true})});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-local-mock-key'});
 const file={name:'size.csv',base64:Buffer.from('size\n2\n6\n').toString('base64')};
 for(const prompt of [text,text.replace('报告附件整表','分析整表，计算')]){
  const {id}=await h.createSession();
  const {references:[ref]}=await h.attachWorkflowChatFiles({id,files:[file]});
  const result=await h.chat({id,text:prompt,references:[ref.id]});
  assert.equal(result.messages.at(-1).text,answer);
  assert.equal(result.agentRun.status,'incomplete');
  assert.equal(result.agentRun.completion.status,'incomplete');
  assert(!result.messages.at(-1).tableCalculation);
 }
});

test('text-only table advice and a second requested action cannot finish as a shortcut mean',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'table-intent-'));
 const seen=[];
 t.mock.method(require('../../app/models/services.cjs'),'callDeepSeek',async(_key,_model,body)=>{
  const reply=content=>({choices:[{finish_reason:'stop',message:{content}}]});
  if(body.messages[0].content.startsWith('Name a scientific'))return reply('{"title":"Explanation"}');
  seen.push(body.tools?.length??0);
  assert(!JSON.stringify(body.messages).includes('hidden_measurement'));
  return reply(body.tools?.length?'无法修改文件。':'仅解释定义，未读表或修改文件。');
 });
 for(const name of ['scientific-review','attachment-measures','isolated-review']){
  t.mock.method(require('../../app/analysis/'+name+'.cjs'),'calculate',assert.fail);
 }
 const studio=createStudio({projectRoot:root,dataRoot,dialog:async()=>({canceled:true}),emit(){}});
 t.after(async()=>{await studio.close();await fs.rm(dataRoot,{recursive:true,force:true})});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-local-mock-key'});
 const file={name:'readings.csv',base64:Buffer.from('hidden_measurement,run\n2,1\n6,2\n').toString('base64')};
 for(const [text,tools] of [
  ['不要使用附件，只讨论均值与中位数。',false],
  ['Do not use the attached file. Explain what a mean is.',false],
  ['How should I calculate the average?',false],
  ['按整表计算均值，判断能否放行，并新增一列。',true],
  ['Compare the mean of all rows and update the figure after the assessment.',true],
 ]){
  const {id}=await h.createSession();
  const {references:[ref]}=await h.attachWorkflowChatFiles({id,files:[file]});
  const before=seen.length;
  const result=await h.chat({id,text,references:[ref.id]});
  assert.equal(seen.length,before+1,text);
  assert.equal(seen.at(-1)>0,tools,text);
  assert(!result.messages.some(m=>m.tableCalculation||m.kind==='agent_tool'),text);
 }
});
