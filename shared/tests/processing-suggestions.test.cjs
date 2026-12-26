'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createBroker}=require('../../app/agent/agent-permissions.cjs');
const {propose}=require('../../app/data/processing-suggestions.cjs');
test('source and numeric checks do not request approval for unsolicited processing',()=>{
 const {blocksProcessingProposal}=require('../../app/agent/research-read-scope.cjs');
 assert(blocksProcessingProposal('线性拟合后给行级交叉验证误差，并说明它不代表独立样品验证。',true));
 assert(blocksProcessingProposal('论文统计的是电阻增量的中位数还是均值？结果和原文都给我。',true));
 assert(blocksProcessingProposal('只读核对一下，别做额外数据处理。',false));
 assert(!blocksProcessingProposal('先算均值，再推荐适合这个数据的平滑方法。',true));
 assert(!blocksProcessingProposal('不要修改原始数据，给我推荐一个归一化流程。',true));
 assert(!blocksProcessingProposal('帮我检查这张图有哪些规律和异常。',false));
});
test('checking a recorded condition before planning does not request a draft',()=>{
 const {checksBeforePlanning}=require('../../app/agent/research-read-scope.cjs');
 assert(checksBeforePlanning('这次陶瓷片的气压有记录吗？写方案前我想确认，缺的就说缺。'));
 assert(!checksBeforePlanning('写方案前先查一下气压，然后帮我写一份复测方案。'));
 assert(!checksBeforePlanning('请先核对气压，然后准备待审阅的实验草案。'));
});
test('proactive processing always waits for individual approval and preserves previous figure',async()=>{
 for(const decision of ['deny','allow_once']){
  const s={id:'chat',agentPermission:'workspace',agentRun:{status:'running'}},events=[];let executions=0;
  const broker=createBroker({save:async()=>{},emit:(_name,data)=>events.push(data)});
  const work=propose({session:s,args:{title:'查看相关性',evidence:'已有配对列',benefit:'检查变化是否一致',limitations:'不能据此推断因果',tool:'plot',arguments:{patch:{figure_id:'original',plot_type:'scatter'}}},runId:'run',authorize:broker.authorize,save:async()=>{},execute:async(name,args,approved)=>{executions++;assert.equal(approved,true);assert.equal(args.patch.figure_id,undefined);assert.equal(args.patch.figure_action,'new');return {figureId:'new'};}});
  await new Promise(r=>setImmediate(r));assert.equal(executions,0);assert.equal(s.processingSuggestions[0].status,'proposed');
  const a=s.pendingApproval;assert.equal(a.singleDecision,true);
  assert.throws(()=>broker.respond({id:s.id,requestId:a.id,runId:'run',decision:'allow_run'}),/逐项/);
  broker.respond({id:s.id,requestId:a.id,runId:'run',decision});const result=await work;
  assert.equal(executions,decision==='deny'?0:1);assert.equal(result.status,decision==='deny'?'declined':'completed');assert.equal(s.pendingApproval,undefined);
  if(decision==='allow_once'){assert.equal(result.userDecision,'approved');assert.ok(result.approvedAt);assert.equal(result.result.figureId,'new');}
 }
});
test('read-only mode cannot apply a proactive suggestion',async()=>{
 const s={id:'chat',agentPermission:'read_only',agentRun:{status:'running'}},broker=createBroker({save:async()=>{},emit:()=>{}});let calls=0;
 const result=await propose({session:s,args:{title:'相关性',evidence:'配对数据',benefit:'探索关系',limitations:'非因果',tool:'analyze_data',arguments:{datasetId:'a'}},runId:'run',authorize:broker.authorize,execute:()=>calls++,save:async()=>{}});
 assert.equal(calls,0);assert.equal(result.status,'declined');
});
test('proposal completion survives transactional replacement of the session',async()=>{
 const s={id:'chat'};let snapshot;
 const result=await propose({session:s,args:{title:'检查趋势',evidence:'现有数据',benefit:'比较趋势',limitations:'探索性',tool:'run_plot_code',arguments:{code:'print(1)',datasetIds:[],title:'趋势'}},runId:'run',authorize:async()=>{},save:async()=>{snapshot=structuredClone(s);},execute:async()=>{Object.assign(s,structuredClone(s));return {figureId:'result'};}});
 assert.equal(result.status,'completed');assert.equal(snapshot.processingSuggestions[0].status,'completed');assert.equal(snapshot.processingSuggestions[0].result.figureId,'result');assert.ok(snapshot.processingSuggestions[0].approvedAt);assert.ok(snapshot.processingSuggestions[0].completedAt);
});
test('independent measured and fitted pairs cannot lose endpoints through joint summary filtering',()=>{
 const {validateSummary}=require('../../app/data/column-context.cjs');const context={columns:[{headers:['XY',null]},{headers:[null,'0% Si']},{headers:[null,null]},{headers:[null,'0% Fit']}]};
 assert.throws(()=>validateSummary({method:'summary',columns:['A','B','C','D']},context),/末端点/);
 assert.doesNotThrow(()=>validateSummary({method:'summary',columns:['A','B']},context));
 assert.doesNotThrow(()=>validateSummary({method:'summary',columns:['mass','time','voltage']},null));
});
