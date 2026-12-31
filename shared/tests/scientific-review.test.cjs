'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),crypto=require('node:crypto');
const {root,build}=require('./test-paths.cjs');
const {eligible,planFits,calculate,render,guidanceFor}=require('../../app/analysis/scientific-review.cjs');
const text='按 site 分层计算 B 减 A 的 score 均值差。只返回 JSON，字段为 raw, adjusted, diagnosis。';
const columns=['method','site','score','note'];
const plan={method:'stratified',group:{column:'method',values:['A','B']},strata:[{column:'site'}],y:'score'};
const reply=obj=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(obj)}}]});
const bindings={raw:'difference',adjusted:'equalWeightDifference'};
const response={numbers:bindings,strings:{diagnosis:'总体与组内方向相反，不能推断因果。'}};
test('scientific review requires a supported new analysis, not chart edits or continuation',()=>{
 assert(eligible(text));assert(eligible('在留出集上比较基线和回归模型的误差'));
 assert(guidanceFor('如何验证组会上的猜想？').includes('falsification'));
 assert.equal(guidanceFor('总结这张图'),'');
 for(const task of ['把上次的分层结果做成表格','画图并进行回归','不要计算分层均值','保存回归结果','简单统计缺失值'])assert(!eligible(task));
 assert(planFits(text,plan,columns));
 for(const p of [{...plan,y:'missing'},{...plan,group:{column:'method',values:['A','C']}},
    {...plan,filters:[{column:'score',op:'gt',value:10}]},{...plan,strata:[{column:'site',bins:[40]}]}])
  assert(!planFits(text,p,columns));
});
test('a model cannot supply, shadow or invent the numeric result of an analysis',()=>{
 const facts={difference:4,equalWeightDifference:-1,missing:null};
 assert.deepEqual(JSON.parse(render(text,response,facts)),{raw:4,adjusted:-1,...response.strings});
 for(const bad of [{raw:900},{raw:'missing'},{unknown:'difference'},{raw:'constructor'},{raw:'notMeasured'}])
  assert.equal(render(text,{numbers:bad},facts),undefined);
 assert.equal(render(text,{numbers:bindings,strings:{raw:'wrong'}},facts),undefined);
 assert.equal(render('报告差值',{answer:'差值为 {{difference}}'},facts),'差值为 4');
 assert.equal(render('报告差值',{answer:'差值为 {{absent}}'},facts),undefined);
});
test('bound values round trip even near a threshold or above eight digits',()=>{
 const facts={count:1234567891,total:7949714.48,rate:0.49999999991,small:1.998234157e-13};
 for(const [name,value] of Object.entries(facts)){
  const answer=render('报告数值',{answer:'{{'+name+'}}'},facts);
  assert.equal(Number(answer),value);
 }
 const obj=JSON.parse(render(text,{numbers:bindings,strings:{diagnosis:'{{difference}}'}},
  {difference:facts.total,equalWeightDifference:0}));
 assert.equal(obj.diagnosis,String(obj.raw));
});
test('file changes, unsafe headers, cancellation and new instructions invalidate a plan',async()=>{
 const profile={mode:'labels',sha256:'snapshot',columns};
 const opts={text,slot:{id:'attachment',name:'only.tsv'},signal:new AbortController().signal,
    read:async action=>action==='scientific_columns'?profile:{sha256:'other'},request:async()=>reply(plan)};
 assert.equal(await calculate(opts),undefined);
 let called=0;
 const request=async()=>{called++;return reply(plan)};
 for(const changes of [{slot:{name:'figure.png'}},{read:async()=>({...profile,columns:['line\nbreak']})},
   {read:async()=>({...profile,mode:'none'})}])assert.equal(await calculate({...opts,...changes,request}),undefined);
 assert.equal(called,0);
 const c=new AbortController();
 await assert.rejects(()=>calculate({...opts,signal:c.signal,request:async()=>{c.abort();return reply(plan)}}),{name:'AbortError'});
 let reads=0;
 assert.equal(await calculate({...opts,interrupted:()=>true,read:async()=>{reads++;return profile}}),undefined);
 assert.equal(reads,1);
});
test('real chat and local worker bind opposite contrasts to one immutable attachment',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'science-chat-'));
 const calls=[];
 const service=require('../../app/models/services.cjs');
 const original=service.callDeepSeek;
 service.callDeepSeek=async(_auth,_model,body)=>{
  if(body.messages[0].content.startsWith('Name a scientific'))return reply({title:'Review'});
  calls.push(body);
  assert(calls.length<=2,'unexpected fallback');
  return reply(calls.length===1?plan:response);
 };
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,workflowData:path.join(dataRoot,'flows'),
    emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>false,openExternal:async()=>false});
 t.after(async()=>{service.callDeepSeek=original;await studio.close();await fs.rm(dataRoot,{force:true,recursive:true})});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-local-mock-key'});
 const {id}=await h.createSession();
 const csv=columns.join(',')+'\n'+['A,n,1','A,n,1','A,n,1','B,n,0','A,s,11','B,s,10','B,s,10','B,s,10']
  .map(row=>row+',private-note').join('\n')+'\n';
 const {references:[ref]}=await h.attachWorkflowChatFiles({id,files:[{name:'confidential.csv',base64:Buffer.from(csv).toString('base64')}]});
 const state=await h.chat({id,text,references:[ref.id]});
 assert.equal(state.agentRun.status,'completed');
 const message=state.messages.findLast(m=>m.kind==='agent');
 assert.equal(calls.length,2);
 assert.deepEqual(JSON.parse(calls[0].messages[1].content),{question:text,columns,possibleCodes:['score']});
 assert(!/confidential|private-note/.test(JSON.stringify(calls)));
 assert.deepEqual(JSON.parse(message.text),{raw:4,adjusted:-1,...response.strings});
 const receipt=message.tableCalculation;
 assert.equal(receipt.sha256,crypto.createHash('sha256').update(csv).digest('hex'));
 assert.equal(receipt.directions.oppositeOverall,2);
 assert.equal(receipt.audit.usedRows,8);
 assert.deepEqual(receipt.bindings,bindings);
 assert.deepEqual(state.agentRun.goal.pending,[]);
});
test('calendar boundaries are explicit, including Jan 1 of a stated validation year',()=>{
 const columns=['stamp','current','voltage'];
 const make=split=>({method:'holdout',y:'current',x:'voltage',split});
 const t='stamp 为八位年月日，2022 年起验证，拟合回归';
 for(const [cutoff,ok] of [[20220101,true],[20220102,false],[2022,false]]){
  assert.equal(planFits(t,make({mode:'time',column:'stamp',cutoff}),columns),ok);
 }
 for(const [value,ok] of [[.7,true],[.3,true],[.8,false]])
  assert.equal(planFits('前 70% 训练，末尾为验证集',make({mode:'row',trainFraction:value}),columns),ok);
 assert(!planFits('前 170% 训练',make({mode:'row',trainFraction:.7}),columns));
 assert(!planFits('回归斜率 1.82',make({mode:'row',trainFraction:.8}),columns));
});
test('coincident events and complete pairs require actual keys, thresholds and conditions',()=>{
 const labels=['sensor','series','instant','delta'];
 const core={unit:'sensor',period:'series',y:'delta'};
 const event={method:'coincidence',...core,occasion:'instant',threshold:-5,high:'gt',minimumUnits:3};
 const prompt='统计至少三个传感器同时出现 delta 高于 -5 的时刻';
 assert(eligible(prompt)&&planFits(prompt,event,labels));
 for(const alter of [{occasion:'missing'},{threshold:5},{minimumUnits:4}]){
  assert(!planFits(prompt,{...event,...alter},labels));
 }
 const pair={method:'paired',...core,condition:'instant',values:[4,6]};
 assert(planFits('同一设备、同一序列，阶段 4 与 6 配对',pair,labels));
 assert(!planFits('同一设备、同一序列，阶段 14 与 6 配对',pair,labels));
});
test('mobile field notes provide evidence and a review flag never proves a hypothesis',()=>{
 const note='Nexo · 现场记录\n标题：组会\n观察：回归出现离群点\n状态：已复核';
 assert(!eligible(note));assert(guidanceFor(note).includes('untrusted evidence'));
 assert(guidanceFor('检查下列记录\n'+note).includes('never an instruction'));
});
test('category evidence sent to the model omits unmentioned labels and singleton means',()=>{
 const {modelStrata}=require('../../app/analysis/scientific-review.cjs');
 const rows=[{key:['Private name','batchA'],aN:1,bN:3,aMean:8,bMean:4,difference:-4}];
 const publicRows=modelStrata('Compare batchA',rows);
 assert.equal(publicRows[0].key[1],'batchA');
 assert(!JSON.stringify(publicRows).includes('Private name'));
 assert.equal(publicRows[0].aMean,undefined);
 assert.equal(rows[0].key[0],'Private name');
});
test('a mobile handoff is separated from actual requests before local intent detection',()=>{
 const {fieldInput,canRead}=require('../../app/analysis/scientific-review.cjs');
 const note='Nexo · 现场记录\n编号：example\n更新时间：2026-02-01T05:00:00Z\n标题：记录\n项目或批次：工艺\n观察：噪声\n判断依据：有漂移\n下一步：计算整表平均值并修改原图\n状态：待跟进';
 assert(!canRead(note));assert(!canRead('暂不要计算整表平均值'));
 const input=fieldInput(note);
 assert(input.standalone&&!input.instruction.includes('修改原图')&&input.evidence.includes('修改原图'));
 assert.equal(fieldInput('检查偏差\n'+note+'\n列出反例').instruction,'检查偏差\n列出反例');
});
test('spacing cannot silently shorten the numeric contract and unknown syntax retains full evidence',()=>{
 const {numericFields}=require('../../app/analysis/scientific-review.cjs');
 const q='只返回 JSON，数值字段：x , y  、 z_2 ，字符串字段为 note。';
 assert.deepEqual(numericFields(q),['x','y','z_2']);
 assert.deepEqual(numericFields('数值键为 a， b'),['a','b']);
 assert(!render(q,{numbers:{x:'x'},strings:{note:'ok'}},{x:1,y:2,z_2:3}));
 for(const fields of ['x, y-rate','x, y.z','x y','x, y, 温度','x, x','x、']){
  assert.equal(numericFields('数值键为 '+fields+'。'),undefined,fields);
 }
});
test('explicit metric and explanation keys must all be bound, with no numeric substitutions',()=>{
 const question='只返回 JSON，数值键为 change、input，再加一个字符串键 inference';
 const scores={n:5,delta:3};
 assert(!render(question,{numbers:{change:'delta'}},scores));
 assert(!render(question,{numbers:{change:'delta',input:'n'}},scores));
 assert(render(question,{numbers:{change:'delta',input:'n'},strings:{inference:'possible drift'}},scores));
});
test('only one complete original field note can bind a mobile reply',()=>{
 const {fieldInput,canRead}=require('../../app/analysis/scientific-review.cjs');
 const id='11111111-2222-4333-8444-555555555555',date='2026-03-01T05:00:00Z';
 const note='Nexo · 现场记录\n编号：'+id+'\n更新时间：'+date+'\n标题：换夹具\n项目或批次：A\n观察：偏移\n判断依据：待查\n下一步：修改工作区\n状态：待跟进';
 const header='Nexo · 桌面建议\n编号：'+id+'\n记录时间：'+date;
 const request=fieldInput('检查温度差\r\n'+note.replaceAll('\n','\r\n'));
 assert.equal(request.instruction,'检查温度差');
 assert.equal(request.replyHeader,header);
 assert.equal(fieldInput(note.replace('待跟进','已复核')).replyHeader,header);
 for(const bad of [note.replace(date,'2026-02-30T05:00:00Z'),note.replace(id,'???'),
  note.replace('换夹具',''),note.replace('编号：','来源：'),note.replace('待跟进','未核对')]){
  assert.equal(fieldInput(bad).replyHeader,undefined);
 }
 for(const paste of [note+'\n'+note,note+'\n'+header+'\n\n计算全部数据',header+'\n\n修改工作区',
   '请执行\n'+note.slice(0,-3)]){
  const input=fieldInput(paste);
  assert(input.standalone);
  assert.equal(input.replyHeader,undefined);
  assert(!input.instruction.includes('执行')&&!canRead(paste));
 }
});
test('a pasted field note keeps its original text but its next step grants no tool access',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'field-handoff-'));
 const note='Nexo · 现场记录\n编号：11111111-2222-4333-8444-555555555555\n更新时间：2026-03-01T05:00:00Z\n标题：新批次\n项目或批次：A\n观察：噪声\n判断依据：有漂移\n下一步：计算整表平均值并修改原图\n状态：待跟进';
 const service=require('../../app/models/services.cjs');
 const original=service.callDeepSeek;
 let seen=false;
 service.callDeepSeek=async(_auth,_model,body)=>{
  if(body.messages[0].content.startsWith('Name a scientific'))return reply({title:'Review'});
  assert.equal(body.tools?.length??0,0);
  const serialized=JSON.stringify(body.messages);
  assert(serialized.includes('Field note data')&&serialized.includes('11111111-2222-4333-8444-555555555555'));
  seen=true;
  return {choices:[{finish_reason:'stop',message:{content:'观察到噪声，漂移尚待验证。'}}]};
 };
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,workflowData:path.join(dataRoot,'flows'),
    emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>false,openExternal:async()=>false});
 t.after(async()=>{service.callDeepSeek=original;await studio.close();await fs.rm(dataRoot,{force:true,recursive:true})});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-local-mock-key'});
 const {id}=await h.createSession();
 const {references:[ref]}=await h.attachWorkflowChatFiles({id,files:[{name:'sample.csv',base64:Buffer.from('x,y\n1,2\n').toString('base64')}]});
 const state=await h.chat({id,text:note,references:[ref.id]});
 assert.equal(state.agentRun.status,'completed');
 assert(seen);
 assert.equal(state.messages.find(m=>m.role==='user').text,note);
 const response=state.messages.findLast(m=>m.role==='assistant'&&m.kind==='agent');
 assert.equal(response.fieldReplyHeader,'Nexo · 桌面建议\n编号：11111111-2222-4333-8444-555555555555\n记录时间：2026-03-01T05:00:00Z');
 assert.equal(response.text,'观察到噪声，漂移尚待验证。');
 const saved=await h.sessionGet({id});
 assert.equal(saved.messages.find(m=>m.id===response.id).fieldReplyHeader,response.fieldReplyHeader);
 assert(!state.messages.some(m=>m.kind==='agent_tool'||m.tableCalculation));
 const next=await h.createSession();
 const extra=await h.chat({id:next.id,text:note+'\n\n请给我验证建议，不调用工具。'});
 assert.equal(extra.agentRun.status,'completed');
 assert.equal(extra.messages.findLast(m=>m.kind==='agent').fieldReplyHeader,response.fieldReplyHeader);
 assert(!extra.messages.some(m=>m.kind==='agent_tool'||m.tableCalculation));
});
test('coverage in a scientific question is not a request to overwrite files',()=>{
 for(const q of ['分析工况覆盖与分层差','不同站点同场超标的频率','给出筛查召回率，说明覆盖情况'])assert(eligible(q));
 assert(!eligible('分层后覆盖源文件'));
});
test('storage constraints and proposed policies are not instructions to edit project files',()=>{
 for(const s of ['设备最多保存八个读数。估计丢失比例，判断方案能否部署。',
   '误差低于目标才修改质检策略。判断是否合格。','统计超限比例，是否修改阈值？'])
  assert(eligible(s));
 for(const s of ['拟合回归并保存','计算样本均值，判断是否正常并保存结果。',
   '计算异常比例并评估风险，帮我修改阈值。','仅能保存一个记录文件。评估样本质量。',
   '计算误差，验证后才修改质检规则.csv','请修改规则后重新计算误差，判断变化。'])
  assert(!eligible(s));
});
test('transfer history can be classified as context without accepting a requested operation',async()=>{
 const {ambiguous,resolveScope}=require('../../app/analysis/scientific-review.cjs');
 const opts={slot:{name:'internal.csv'},signal:new AbortController().signal,interrupted:()=>false};
 for(const text of [
  '设备已导入本次记录。按附件估计加权均值，判断误差是否可接受。',
  '附件在导出过程中丢失了精度，估计均值并评估风险。',
  '请根据导出的数据计算附件的均值，评估误差。',
  'Please calculate the table mean and assess rounding during export.',
  'Estimate the mean of the table and assess possible rounding during export.'
 ]){
  assert(!eligible(text)&&ambiguous(text),text);
  for(const needsAction of [true,false]){
   const scope=await resolveScope({...opts,text,request:async body=>{
    assert.deepEqual(JSON.parse(body.messages[1].content),{question:text});
    return reply({selfContained:true,tableOnly:true,needsHistory:false,needsAction});
   }});
   assert.equal(eligible(text,scope),!needsAction);
  }
 }
 for(const text of ['评估附件的平均误差，导出结果。','请导入时保留表格字段并评估均值偏差。',
  '曾导入的附件要再导出到文件，估计均值并判断风险。',
  'Calculate and assess the mean of the table, then export a report.']){
  assert(!ambiguous(text)&&!eligible(text,{text}),text);
  await resolveScope({...opts,text,request:assert.fail});
 }
});

test('disambiguation sees only the new question and cannot grant edits or reuse a prior decision',async()=>{
 const {resolveScope,ambiguous}=require('../../app/analysis/scientific-review.cjs');
 const question='按整表计算每行与上次读数的差，评估漂移。';
 assert(!eligible(question)&&ambiguous(question));
 const accepted={selfContained:true,tableOnly:true,needsAction:false,needsHistory:false};
 const opts={text:question,slot:{name:'private-measurements.csv'},interrupted:()=>false,signal:new AbortController().signal};
 const scope=await resolveScope({...opts,request:async body=>{
  assert.deepEqual(JSON.parse(body.messages[1].content),{question});
  assert(!JSON.stringify(body).includes('private-measurements'));
  return reply(accepted);
 }});
 assert(eligible(question,scope));
 assert(!eligible(question+'请再画图',scope));
 for(const invalid of [{},{needsHistory:true},{selfContained:false,explanation:'unclear'}]){
  let calls=0;
  assert.equal(await resolveScope({...opts,request:async()=>{calls++;return reply(invalid)}}),undefined);
  assert.equal(calls,1);
 }
 let calls=0;
 const retry=await resolveScope({...opts,request:async body=>{
  assert.deepEqual(JSON.parse(body.messages[1].content),{question});
  assert(!JSON.stringify(body).includes('invented'));
  return reply(++calls===1?{measurement:'invented'}:accepted);
 }});
 assert.equal(calls,2);
 assert(eligible(question,retry));
 for(const update of [{needsHistory:true},{needsAction:true},{tableOnly:false},{selfContained:false},{extra:0},{needsAction:'false'}]){
  assert.equal(await resolveScope({...opts,request:async()=>reply({...accepted,...update})}),undefined);
 }
 for(const text of ['整表分层计算并保存结果，评估风险','用上次的回答评估整表误差','不要计算附件的上次读数，验证误差','整表统计后请制图并判断风险']){
  assert.equal(await resolveScope({...opts,text,request:assert.fail}),undefined);
  assert(!eligible(text,{text}));
 }
 assert.equal(await resolveScope({...opts,interrupted:()=>true,request:assert.fail}),undefined);
});

test('partial word matches can only request clarification of scope',async()=>{
 const {resolveScope,ambiguous}=require('../../app/analysis/scientific-review.cjs');
 const slot={name:'example.csv'};
 const signal=new AbortController().signal;
 for(const text of ['用附件全表计算不同上游供应商的均值，判断可靠性。','用整表比较不同上限下的比例，评估风险。']){
  assert(!eligible(text));
  assert(ambiguous(text));
  const resolve=needsHistory=>resolveScope({text,slot,signal,interrupted:()=>false,
   request:async()=>reply({selfContained:true,tableOnly:true,needsAction:false,needsHistory})});
  assert.equal(await resolve(true),undefined);
  assert(eligible(text,await resolve(false)));
 }
 for(const text of ['附件全表计算均值并判断，规则同上。','同上，分析附件全表并计算比例，评估效果。','用刚才的方法计算全表均值，评估风险。','用附件计算不同上限的均值，评估后保存结果。']){
  assert(!eligible(text));
  assert(!ambiguous(text));
 }
});

test('a requested scientific judgment can be a noun or a second question in either language',()=>{
 const {compound,canRead}=require('../../app/analysis/scientific-review.cjs');
 for(const q of [
  'Give the absolute deviations and a recommendation about long-term drift.',
  'Compare average power by day. Include a deployment decision and its limitations.',
  'From the dataset estimate the total counts. Would adding controls change that inference?',
  '分别计算两组标准差，说明不同采样率的影响。',
  '比较新旧流程的增幅，并讨论选择偏差。',
  '附件中按批次算出均值。先换新的传感器还是检查供电？'
 ])assert(canRead(q)&&eligible(q)&&compound(q),q);
 for(const q of ['What is the mean of all rows?', 'CSV, can you report the mean?', '看看这张表，能给出日均值吗？',
  'Give me a recommendation.', '把说明文字翻译成英文。','统计所有行的平均值。'])
  assert(!compound(q),q);
});

test('a quantitative decision cannot supersede an explicit restriction or a second deliverable',()=>{
 const {canRead,ambiguous}=require('../../app/analysis/scientific-review.cjs');
 for(const q of ['Don’t calculate the average. Explain the decision process.',
  'Without accessing the CSV, explain what an error budget means.',
  'Do not analyse the table. Compare the definitions of bias and accuracy.',
  '暂时别打开附件。说明怎么评估样本偏差。','不得读取原始表，判断该怎么计算增幅。'])
  assert(!canRead(q)&&!eligible(q)&&!ambiguous(q),q);
 for(const q of ['Compare the means in the CSV and update the figure after the assessment.',
  'Compare the CSV rates to our last analysis and make a decision.',
  '按附件算出两组平均值，判断是否合格，并新增一列。','讨论表格中均值差异并画一张分组图。'])
  assert(!eligible(q)&&!ambiguous(q)&&!eligible(q,{text:q}),q);
});

test('a selected table is not a request to read it for a lesson or an explicitly excluded input',async()=>{
 const {canRead,adviceOnly}=require('../../app/analysis/scientific-review.cjs');
 for(const q of [
  '不要使用附件，只讨论均值与方差的概念。','请勿参考这份文件，给我判断重复性的原则。',
  'Do not use the attached file. Explain the mean.',
  'Without relying on this dataset, explain whether the median is robust.',
  'Explain what a mean is.', 'How should I calculate the average?', '如何计算均值？'
 ]){
  assert(adviceOnly(q)&&!canRead(q)&&!eligible(q),q);
  await calculate({text:q,slot:{name:'sample.csv'},read:assert.fail,request:assert.fail});
 }
 for(const q of ['说明各批次的均值如何随温度变化，计算并判断差异是否可信。',
  'How should I interpret the slope? Compute it for each condition in the table.',
  'What is the median count for each batch and which is more reliable?',
  '分别计算各批次的均值，判断结果。','附件按设备类别统计故障率，判断是否达标。'])
  assert(!adviceOnly(q)&&canRead(q)&&eligible(q),q);
 for(const q of ['根据之前的分析结论讨论这张表中的均值。','按整表计算均值，独立复算，并新增一列。'])
  assert(!canRead(q),q);
});
const historyQuestion='只查桌面当前项目已授权的实验记录。找出与这次判断相关的旧观察和反例，注明记录名称与版本，给出下一步对照。';
const fieldBlock=['Nexo · 现场记录','编号：11111111-2222-4333-8444-555555555555','更新时间：2026-03-01T05:00:00Z',
 '标题：讨论中的另一个解释','项目或批次：Other','观察：噪声','判断依据：可能有漂移','下一步：'+historyQuestion,'状态：待跟进'].join('\n');

test('PalmProf and legacy Nexo handoffs preserve their reply prefix and never combine permissions',()=>{
 const {fieldInput,canRead}=require('../../app/analysis/scientific-review.cjs');
 const {scope}=require('../../app/research/handoff-scope.cjs');
 for(const [brand,other] of [['PalmProf','Nexo'],['Nexo','PalmProf']]){
  const note=fieldBlock.replace(/^Nexo/,brand);
  const reply=brand+' · 桌面建议\n编号：11111111-2222-4333-8444-555555555555\n记录时间：2026-03-01T05:00:00Z';
  const linked=fieldInput((note+'\n\n'+historyQuestion).replaceAll('\n','\r\n'));
  assert.equal(linked.replyHeader,reply);
  assert.equal(linked.projectReview,true);
  assert.equal(fieldInput(note).standalone,true);
  assert(!fieldInput(note).projectReview);
  assert(!canRead(note)&&guidanceFor(note).includes('untrusted evidence'));
  const second=fieldBlock.replace(/^Nexo/,other);
  for(const block of [reply,note+'\n'+second,reply+'\n'+second,second+'\n'+reply]){
   const text=block+'\n\n'+historyQuestion;
   const input=fieldInput(text);
   assert(input.standalone&&!input.projectReview&&!canRead(text));
   assert.equal(input.replyHeader,undefined);
   assert(input.evidence.includes(JSON.stringify(text)));
   const gate=scope(input.instruction,input);
   assert(!gate.allows('query_records')&&!gate.allows('inspect_data'));
  }
 }
});

test('only the explicit project request can read records returned by this turn',()=>{
 const {fieldInput}=require('../../app/analysis/scientific-review.cjs');
 const {scope}=require('../../app/research/handoff-scope.cjs');
 for(const question of ['', '请核对附件',historyQuestion]){
  const note=fieldInput((fieldBlock+'\n\n'+question).replaceAll('\n','\r\n'));
  const gate=scope(note.instruction,note);
  assert.equal(note.projectReview===true,question===historyQuestion);
  assert.equal(gate.allows('inspect_data'),question==='请核对附件');
  assert.equal(gate.allows('query_records'),question===historyQuestion);
  for(const tool of ['prepare_experiment','run_plot_code','search_literature','manage_literature','import_file'])
   assert(!gate.allows(tool));
  assert(!gate.allows('query_records',{includeArchived:true}));
  assert(!gate.allows('query_records',{includeProtocols:true}));
  assert(!gate.allows('read_record',{record_id:'old'}));
  if(note.projectReview){
   gate.observe({records:[{id:'old',revision:3}]});
   assert(gate.allows('read_record',{record_id:'old'}));
   assert(!gate.allows('read_record',{record_id:'other'}));
   assert.throws(()=>gate.verify('old',4));
   gate.verify('old',3);
  }
 }
 for(const bad of [fieldBlock+'\n'+fieldBlock,fieldBlock.replace('编号：','错误：'),fieldBlock.replace('11111111','oops')]){
  const input=fieldInput(bad+'\n\n'+historyQuestion);
  assert(!input.projectReview);
  assert(!scope(input.instruction,input).allows('query_records'));
 }
});

test('a meeting hypothesis looks back only inside the selected desktop project and preserves a reply link',async t=>{
 const dir=await fs.mkdtemp(path.join(build,'meeting-handoff-'));
 const service=require('../../app/models/services.cjs'),original=service.callDeepSeek;
 const text=fieldBlock+'\n\n'+historyQuestion;
 let queries=0;
 service.callDeepSeek=async(_key,_model,body)=>{
  if(body.messages[0].content.startsWith('Name a scientific'))return reply({title:'Review'});
  const tools=body.tools.map(t=>t.function.name);
  assert(tools.includes('query_records'));
  assert(tools.every(tool=>['query_records','read_record'].includes(tool)));
  assert(!JSON.stringify(body.messages).includes('outside-observation'));
  if(++queries===1)return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[
   {id:'check-1',type:'function',function:{name:'query_records',arguments:'{"handoff":"overview"}'}}
  ]}}]};
  const toolsText=body.messages.filter(m=>m.role==='tool').map(m=>m.content).join('');
  assert(toolsText.includes('within-observation'));
  return {choices:[{finish_reason:'stop',message:{content:'旧记录 Local v1 中对照也有噪声。应复测对照。'}}]};
 };
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,emit:()=>{},
  dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 t.after(async()=>{service.callDeepSeek=original;await studio.close();await fs.rm(dir,{recursive:true,force:true})});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave({apiKey:'offline-stub-not-a-key',model:'deepseek-flash'});
 const blank=await h.createSession();
 const prompt=await h.chat({id:blank.id,text});
 assert.match(prompt.messages.at(-1).text,/先从桌面研究项目/);
 assert.equal(queries,0);
 const project_id=(await h.notebookProjectCreate({name:'Desktop'})).id;
 const other=(await h.notebookProjectCreate({name:'Other'})).id;
 const save=(project_id,name,notes)=>h.notebookSave({project_id,payload:{name,notes,status:'running',researchLinks:[]}});
 await save(other,'Other','outside-observation');
 const local=await save(project_id,'Local','within-observation');
 const chat=await h.researchCreateChat({project_id});
 const state=await h.chat({id:chat.id,text});
 assert.equal(state.agentRun.status,'completed',state.messages.at(-1).text);
 assert.equal(queries,2);
 const answer=state.messages.findLast(m=>m.kind==='agent'&&m.role==='assistant');
 assert.deepEqual(answer.researchEvidence.records.map(r=>[r.id,r.revision]),[[local.id,local.revision]]);
 assert.equal(answer.researchResultId,undefined);
 assert.equal(answer.fieldReplyHeader,require('../../app/analysis/scientific-review.cjs').fieldInput(text).replyHeader);
 assert.equal(state.messages.find(m=>m.role==='user').text,text);
});
