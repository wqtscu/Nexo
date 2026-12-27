'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {root,build}=require('./test-paths.cjs');
const check=require('../../app/analysis/decision-check.cjs');
const {calculate}=require('../../app/analysis/isolated-review.cjs');
const science=require('../../app/analysis/scientific-review.cjs');

test('only decisions that need a substantive check request an independent calculation',()=>{
 for(const q of ['比较分层误差，解释机制和可能的混杂','计算每日最大负载并给出验收条件',
  'Estimate the effect and design an independent validation']){
  assert(science.eligible(q)&&science.compound(q)&&check.needsCheck(q),q);
 }
 for(const q of ['计算各批次均值','简单统计表中缺失的记录','Estimate the median'])assert(!check.needsCheck(q));
 for(const q of ['不要读取附件，列出可行的验证方案','绘制均值曲线并保存文件，评价机制'])assert(!science.eligible(q));
});

test('a match on supporting metrics cannot mask a requested discrepancy',()=>{
 const x={rate:0.1+0.2,count:300000000000,unused:36,zero:0,d:1e-20};
 const y={rate:0.3,count:300000000001,unused:36,zero:1e-24,d:-1e-20};
 assert.deepEqual(check.comparison(x,y,['count','rate','zero','d','absent']),
   {same:['rate'],different:['count','zero','d','absent']});
 assert.deepEqual(check.comparison({a:2},{b:2}),{same:[],different:[]});
 const diff=check.comparison(x,y,['count']);
 for(const bad of [undefined,{}, {candidate:0},{candidate:'2'},{candidate:1,resolution:'  '},{candidate:1,resolution:'file:///Users/test'}])
  assert.equal(check.selection({verdict:'accept',...bad},diff),undefined);
 assert.deepEqual(check.selection({verdict:'accept',candidate:2,resolution:'使用完整单位'},diff),
  {index:1,reason:'使用完整单位'});
});

const sample=Buffer.from('lot,power\n001,3\n002,6\n003,9\n');
const base={text:'计算末行减首行和总量，判断部署条件，设计独立复核。只返回 JSON，数值键为 change、total，字符串键 diagnosis',
 slot:{id:'x',name:'private-readings.csv'},profile:{mode:'labels',columns:['lot','power'],
 sha256:crypto.createHash('sha256').update(sample).digest('hex')},interrupted:()=>false,
 projectRoot:root,signal:new AbortController().signal};
const first={steps:'反向差',code:"y=df['power']\nreturn {'change':y.iloc[0]-y.iloc[-1],'total':y.sum()}"};
const second={steps:'顺向差',code:"y=df['power'].to_list()\nreturn {'change':y[-1]-y[0],'total':sum(y)}"};
const replacement={steps:'按行序计算',code:"p = df['power'].to_numpy()\nreturn {'change':int(p[-1])-int(p[0]),'total':int(p.sum())}"};
const reply=o=>({choices:[{message:{content:JSON.stringify(o)}}]});
const sandbox={skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:180000};
async function options(t,respond,design=()=>({}),bytes=sample,blindCount=2){
 const directory=await fs.mkdtemp(path.join(build,'decision-check-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 let permissions=0,reads=0,calls=0;
 const profile={...base.profile,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
 return {...base,profile,directory,authorize:async()=>{assert.equal(++permissions,1)},readBytes:async()=>{assert.equal(++reads,1);return bytes},
  request:async body=>{
   const input=JSON.parse(body.messages[1].content);
   assert.doesNotMatch(body.messages[1].content,/private-readings|001|002|003/);
   assert.equal(reads,1);
   if(body.messages[0].content===check.designPrompt){
    assert.deepEqual(Object.keys(input),['question']);
    return reply(await design(input.question,calls));
   }
   if(++calls<=blindCount)assert.deepEqual(Object.keys(input).sort(),['columns','question','schema']);
   return reply(await respond(calls,input,body.messages[0].content));
  }};
}

test('only an adjudicated program is passed to the writer and bound to the result',sandbox,async t=>{
 const prompts=[];
 const result=await calculate(await options(t,(i,prompt,system)=>{
  if(i<=2){prompts.push(system);return i===1?first:second}
  if(i===3){
   assert.notEqual(prompts[0],prompts[1]);
   assert.deepEqual(prompt.comparison,{same:['total'],different:['change']});
   assert.equal(prompt.evidence.scalars.change,-6);
   assert.equal(prompt.alternative.scalars.change,6);
   return {verdict:'accept',candidate:2,review:'差值为正。',resolution:'第一份计算将方向颠倒。'};
  }
  assert.equal(i,4);
  assert(!prompt.alternative&&!prompt.comparison);
  assert.equal(prompt.evidence.code,second.code);
  return {answer:'暂缓部署，变化 {{change}}'};
 }));
 assert.deepEqual(JSON.parse(result.answer),{total:18,change:6,diagnosis:'暂缓部署，变化 6'});
 assert.equal(result.proof.attempts,2);
 assert.equal(result.proof.crossCheck.outcome,'resolved');
 assert.equal(result.proof.crossCheck.selected,2);
 assert.deepEqual(result.proof.crossCheck.programs,[first,second].map(p=>crypto.createHash('sha256').update(p.code).digest('hex')));
 assert.equal(result.proof.sha256,base.profile.sha256);
 assert.match(result.proof.review,/颠倒/);
});

test('an unexplained conflict cannot be presented as a verified answer',sandbox,async t=>{
 await assert.rejects(calculate(await options(t,i=>{
  if(i<=2)return i===1?first:second;
  assert.equal(i,3);
  return {verdict:'accept',candidate:1,review:'approved'};
 })),{code:'UNRESOLVED_CALCULATION'});
});

test('the third execution replaces both rejected calculations within one authorization',sandbox,async t=>{
 const result=await calculate(await options(t,(i,input)=>{
  if(i<=2)return i===1?first:second;
  if(i===3)return {...replacement,verdict:'revise',resolution:'第一份方向颠倒，按原始行序重算。'};
  if(i===4){
   assert.equal(input.evidence.scalars.change,6);
   assert.equal(input.alternative,undefined);
   return {verdict:'accept',review:'按行序复核'};
  }
  assert.equal(i,5);
  return {answer:'依据有限'};
 }));
 assert.equal(result.proof.crossCheck.outcome,'recomputed');
 assert.equal(result.proof.attempts,3);
 assert.equal(result.proof.code,replacement.code);
});

test('a failed parallel proposal is not evidence, and duplicate code is not corroboration',sandbox,async t=>{
 for(const bad of [{steps:'bad',code:"return {'change':df['missing'].sum()}"},second,{}, {code:73,steps:'invalid'}]){
  const result=await calculate(await options(t,(i,input)=>{
   if(i<=2)return i===1?bad:second;
   if(i===3){
    assert.equal(input.alternative,undefined);
    assert.equal(input.evidence.code,second.code);
    return {verdict:'accept',review:'仅一份有效计算'};
   }
   assert.equal(i,4);
   return {answer:'暂缓'};
  }));
  assert.equal(result.proof.crossCheck,undefined);
  assert.equal(result.proof.attempts,bad.code?.toString().includes('missing')?2:1);
 }
});

test('only complete proposals count, and equivalent wrappers are a single calculation',sandbox,async t=>{
 for(const [left,right] of [
  [{code:second.code},second],
  [second,{...second,code:'```python\n'+second.code+'\n```'}],
  [{...second,code:'import numpy as np\ndef compute(df):\n    '+second.code.replaceAll('\n','\n    ')},second]
 ]){
  const result=await calculate(await options(t,(i,input)=>{
   if(i<=2)return i===1?left:right;
   if(i===3){
    assert.equal(input.alternative,undefined);
    assert.equal(input.evidence.code,second.code);
    return {verdict:'accept',review:notes};
   }
   assert.equal(i,4);
   assert.equal(input.evidence.code,second.code);
   return {answer:'仅一份有效计算'};
  }));
  assert.equal(result.proof.attempts,1);
  assert.equal(result.proof.crossCheck,undefined);
 }
});

test('a supplement during the read preempts even validation of stale bytes',{skip:!['darwin','win32'].includes(process.platform)},async()=>{
 let pending=false;
 const result=await calculate({...base,authorize:async()=>{},request:assert.fail,interrupted:()=>pending,
  readBytes:async()=>{pending=true;return Buffer.from('stale')}});
 assert(pending);
 assert.equal(result,undefined);
});

test('a supplement during schema inspection preempts all proposals',sandbox,async t=>{
 let pending=false;
 const opts=await options(t,assert.fail,assert.fail);
 const result=await calculate({...opts,interrupted:()=>pending,readBytes:async()=>{
  const bytes=await opts.readBytes();
  setImmediate(()=>{pending=true});
  return bytes;
 }});
 assert(pending);
 assert.equal(result,undefined);
});

test('a supplement during the independent planning step preempts both programs',sandbox,async t=>{
 let pending=false;
 const opts=await options(t,i=>{assert(i<=2);pending=true;return second});
 assert.equal(await calculate({...opts,interrupted:()=>pending}),undefined);
});

test('revision cannot silently erase a disagreement',sandbox,async t=>{
 await assert.rejects(calculate(await options(t,i=>{
  if(i<=2)return i===1?first:second;
  assert.equal(i,3);
  return {...replacement,verdict:'revise'};
 })),{code:'UNRESOLVED_CALCULATION'});
});

test('a prose request can compare distinct implementations without an output template',sandbox,async t=>{
 const opts=await options(t,(i,input,system)=>{
  if(i<=2)return i===1?second:replacement;
  if(i===3){
   assert.equal(input.comparison.different.length,0);
   assert.equal(input.comparison.same.length,2);
   return {verdict:'accept',candidate:1,review:'仅限本次观察'};
  }
  assert.match(system,/complete prose answer/);
  assert.doesNotMatch(system,/"numbers"/);
  if(i===4)return {numbers:{change:'change'},strings:{summary:'错误的输出格式'}};
  assert.equal(i,5);
  return {answer:'变化 {{change}}，总量 {{total}}'};
 });
 const result=await calculate({...opts,text:'按原始顺序计算末次与首次的差和总量，判断能否部署并设计验证方案。'});
 assert.equal(result.answer,'变化 6，总量 18');
 assert.equal(result.proof.crossCheck.outcome,'reviewed');
 assert.equal(result.proof.attempts,2);
});

test('both analysts and review distinguish a reporting period from an explicit window',sandbox,async t=>{
 const opts=await options(t,(i,input,system)=>{
  if(i<=3)assert.match(system,/reporting period[\s\S]*enforce it in the specified clock/);
  if(i<=2)return i===1?second:replacement;
  if(i===3)return {verdict:'accept',candidate:1,review:'按输入范围分析'};
  return {answer:'变化 {{change}}，总量 {{total}}'};
 });
 const result=await calculate({...opts,text:'表为跨时区的年度发布记录。按整表计算功率总量与末次减首次的差，判断能否部署。'});
 assert.equal(result.answer,'变化 6，总量 18');
});

const notes={contrast:'绝对变化与总量用途不同。',explanation:'增加可能来自读数漂移。',
 refutation:'若独立基准也同幅增加且示值偏差保持稳定，漂移不足以解释升幅。',
 trial:'等负载对照，留出新批次，若仍超限则不部署。'};
test('review keeps a distinct scientific falsifier and operational stop condition',()=>{
 assert.deepEqual(check.readStudy({...notes,other:'ignore'}),notes);
 for(const refutation of [undefined,{},' ',notes.trial,'file:///sample','x'.repeat(1001)]){
  assert.equal(check.readStudy({...notes,refutation}),undefined);
 }
});

test('scientific notes cannot supply numbers, commands or unselected evidence',sandbox,async t=>{
 const result=await calculate(await options(t,(i,input,system)=>{
  if(i<=2)return i===1?second:replacement;
  if(i===3){
   assert.match(system,/refutation/);
   return {verdict:'accept',candidate:2,review:{...notes,numbers:{change:-99},command:'modify'}};
  }
  assert.equal(i,4);
  assert.equal(input.evidence.review,undefined);
  assert.deepEqual(input.evidence.study,notes);
  assert(!Object.hasOwn(input.evidence,'code'));
  assert.equal(input.evidence.steps,replacement.steps);
  assert.equal(input.evidence.scalars.change,6);
  assert(!input.alternative);
  return {answer:notes.refutation+notes.trial,numbers:{change:-99}};
 }));
 assert.equal(result.proof.review,Object.values(notes).join('\n\n'));
 assert.equal(result.proof.code,replacement.code);
 assert.deepEqual(JSON.parse(result.answer),{change:6,total:18,diagnosis:notes.refutation+notes.trial});
});

const proposal={claim:'固定负载下是否真的增大？',rivals:'负载上升会改变两套仪表示值，单表漂移只影响一套。',
 measurement:'按负载分层，用独立功率计并联测量。',reversal:'若两表相符，则不足以用示值漂移解释增幅。'};

test('study design is scoped to requested tests and cannot pass commands or scalar bindings',()=>{
 for(const task of ['指出竞争解释及实测','design an independent validation','设计反驳实验'])assert(check.needsDesign(task));
 for(const task of ['均值是否超过标准','无需提出验证方案','without an experiment'])assert(!check.needsDesign(task));
 assert.deepEqual(check.readDesign(proposal),proposal);
 for(const invalid of [null,{},[],{...proposal,claim:'  '},{...proposal,claim:'{{total}}'},
  {...proposal,code:second.code},{...proposal,measurement:'x'.repeat(701)},{...proposal,claim:proposal.rivals}]){
  assert.equal(check.readDesign(invalid),undefined);
 }
});

test('the question-only design reaches the writer only after independent calculation and audit',sandbox,async t=>{
 let designed=0;
 const opts=await options(t,(i,input,system)=>{
  if(i<4)assert(!JSON.stringify(input).includes(proposal.measurement));
  if(i<=2)return i===1?first:second;
  if(i===3){
   assert.equal(designed,1);
   return {verdict:'accept',candidate:2,review:notes,resolution:'第一份差值方向相反'};
  }
  assert.equal(i,4);
  assert.match(system,/hypotheses only/);
  assert.deepEqual(input.evidence.priorDesign,proposal);
  assert.equal(input.evidence.code,second.code);
  return {answer:'仅作假设，变化 {{change}}'};
 },(q,calls)=>{
  assert.equal(q,base.text);
  assert.equal(calls,2);
  designed++;
  return proposal;
 });
 const result=await calculate(opts);
 assert.deepEqual(result.proof.priorDesign,proposal);
 assert.equal(result.proof.attempts,2);
 assert.equal(JSON.parse(result.answer).change,6);
});

test('a design cannot execute even when both analysts decline',sandbox,async t=>{
 const opts=await options(t,i=>{assert(i<=2);return {}},()=>second);
 assert.equal(await calculate(opts),undefined);
});

test('a supplement while preparing the test plan stops all execution',sandbox,async t=>{
 let pending=false;
 const opts=await options(t,i=>{assert(i<=2);return second},()=>{pending=true;return proposal});
 assert.equal(await calculate({...opts,interrupted:()=>pending}),undefined);
});

test('loss of information is diagnosed from the selected method, never from a topic or an extra output key',()=>{
 for(const sensitivity of ['合计后相反的局部变化可能抵消。','With the same average, a wider distribution could cross the limit.']){
  const value={...notes,sensitivity};
  assert.deepEqual(check.readStudy({...value,extra:42}),value);
 }
 for(const sensitivity of [{command:'write'},'{{total}}','file:///ignored','x'.repeat(1001)]){
  assert.equal(check.readStudy({...notes,sensitivity}),undefined);
 }
 assert.deepEqual(check.readStudy(notes),notes);
});

test('review remains a full audit but repeating the programs to the writer is unnecessary',sandbox,async t=>{
 const result=await calculate(await options(t,(i,input,system)=>{
  if(i<=2){
   assert.match(system,/population, weight, direction, denominator and operator/);
   assert.match(system,/signed contrast/);
   return i===1?second:replacement;
  }
  if(i===3){
   assert.equal(input.evidence.code,second.code);
   assert.equal(input.alternative.code,replacement.code);
   assert.match(system,/shared assumptions/);
   assert.doesNotMatch(system,/vectorized expressions/);
   assert.match(system,/trace the actual computation/);
   return {verdict:'accept',candidate:1,review:{...notes,sensitivity:'汇总无法区分相反方向的变化。'}};
  }
  assert.equal(i,4);
  assert.equal(input.evidence.code,undefined);
  assert(!input.alternative);
  assert.deepEqual(input.evidence.scalars,{change:6,total:18});
  assert.match(system,/EACH disputed mechanism/);
  assert.equal(input.evidence.study.sensitivity,'汇总无法区分相反方向的变化。');
  return {answer:'复算变化 {{change}}'};
 },()=>proposal));
 assert.equal(result.proof.code,second.code);
 assert.equal(result.proof.crossCheck.selected,1);
 assert.deepEqual(JSON.parse(result.answer),{change:6,total:18,diagnosis:'复算变化 6'});
});

for(const mode of ['parallel','serial'])test(mode+' failures have stable repair precedence and a shared execution cap',sandbox,async t=>{
 // Blank lines keep the same observations while exceeding the parallel size limit.
 const bytes=mode==='parallel'?sample:Buffer.concat([sample,Buffer.alloc(1024*1024,10)]);
 const broken=k=>({steps:'bad',code:"return {'change':df['"+k+"'].sum()}"});
 const result=await calculate(await options(t,(i,input)=>{
  if(i<=2)return broken('absent'+i);
  if(i===3){
   assert.equal(input.previous,broken('absent1').code);
   return second;
  }
  if(i===4){
   assert(!input.alternative);
   return {verdict:'accept',review:notes};
  }
  assert.equal(input.evidence.code,second.code);
  return {answer:'独立复算未成功'};
 },undefined,bytes));
 assert.equal(result.proof.attempts,3);
 assert(!result.proof.crossCheck);
});

test('identical evidence receives the same writing instructions across disciplines and languages',async()=>{
 const systems=[];
 for(const question of ['比较两条生产路线的统计表现。','Assess how measurement drift affects an observation.','这批数据支持新推断吗？']){
  const result=await science.writeEvidence(async body=>{
   systems.push(body.messages[0].content);
   assert.equal(JSON.parse(body.messages[1].content).question,question);
   return reply({answer:'观察结果不足。'});
  },{question,evidence:{review:'review',study:notes,scalars:{mean:4}}},new AbortController().signal);
  assert.equal(result.answer,'观察结果不足。');
 }
 assert.equal(new Set(systems).size,1);
});

test('replication is a computational instruction, not merely a proposed follow-up',()=>{
 for(const q of ['列出可证伪的机制并设计独立实验。','design an independent validation trial','计算均值，说明失效机理'])assert(!check.requiresReplication(q));
 for(const q of ['请独立计算并交叉核对','用两种算法验证','recompute the estimate independently'])assert(check.requiresReplication(q));
 assert.deepEqual(science.numericFields('数值字段 depth、force 和字符串字段 comment。'),['depth','force']);
 assert.deepEqual(science.numericFields('Numeric keys: low, high and string field: note.'),['low','high']);
 assert.equal(science.soleTextField('Numeric keys: low, high and string field: note.'),'note');
 for(const q of ['字符串键 a、b','string field: a and b','字符串字段 note，另含字符串键 other'])assert.equal(science.soleTextField(q),undefined);
 const q='JSON 数值键 x，字符串键 a, b。';
 const data={numbers:{x:'x'},strings:{a:'yes',b:'no'}};
 assert.deepEqual(JSON.parse(science.render(q,data,{x:2})),{x:2,a:'yes',b:'no'});
});

test('contextual transfers and unidentifiable quantities keep a read-only boundary',()=>{
 for(const q of ['导入前已校准。请按表里样本计算平均误差并验证。','导出后已分批，判断附件中的均值能否外推。',
  'The export was rounded. Estimate the mean of each column and assess uncertainty.',
  'Assess the effect of the export filter on the mean of the rows.']){
  assert(!science.eligible(q)&&science.ambiguous(q),q);
  assert(science.eligible(q,{text:q}),q);
 }
 for(const q of ['请导出后计算表格均值并验证。','导入前已校准，计算表中均值并导出报告，判断影响。',
  'The import was rounded. Estimate the mean of each column and then export the result.']){
  assert(!science.ambiguous(q)&&!science.eligible(q,{text:q}),q);
 }
 for(const text of ['解释为何样本偏差无法确定。','Explain why the mean is indeterminate.'])
  assert(science.compound(text)&&science.eligible(text));
 assert.deepEqual(science.numericFields('Check numeric fields for missing data. Numeric keys: u, v.'),['u','v']);
 assert.equal(science.numericFields('Numeric keys: u, v. Numeric fields: w, z.'),undefined);
});

const adaptive={reviewMode:'adaptive',text:'用整表计算末次减首次、总量，判断是否可部署。只返回 JSON，数值键 change、total 和字符串键 reason。'};
async function efficient(t,answers,overrides={}){
 const opts=await options(t,(i,data,prompt)=>{
  assert(i<=answers.length,'unexpected extra model call');
  if(i===1&&overrides.resumePlan)assert(data.evidence,'resumption must begin with executed evidence');
  const answer=answers[i-1];
  return typeof answer==='function'?answer(data,prompt):answer;
 },undefined,sample,overrides.resumePlan?0:1);
 return calculate({...opts,...adaptive,...overrides});
}

test('a proposed validation joins the accepted interpretation only as checked prose',sandbox,async t=>{
 const verdict={verdict:'accept',review:'方向正确',answer:'末次变化 {{change}}。'};
 const test='固定载荷后换独立仪表。若差异消失，撤回漂移解释。';
 const result=await efficient(t,[second,{...verdict,test}]);
 assert.deepEqual(JSON.parse(result.answer),{change:6,total:18,reason:'末次变化 6。\n\n'+test});
 for(const value of [{change:12},['text'],null,17]){
  assert.equal(check.reviewedAnswer({...verdict,test:value}),undefined);
 }
 assert.equal(check.reviewedAnswer({...verdict,answer:' ',test}),undefined);
 assert.equal(check.reviewedAnswer({...verdict,test:''}),verdict.answer);
 for(const request of ['不要设计实验。','Do not propose an experiment.']){
  const text=request+adaptive.text;
  assert.doesNotMatch(check.reviewPrompt(true,text),/independent reference|"test"/);
  assert.equal(check.reviewedAnswer({...verdict,test},'reason',text),verdict.answer);
 }
 const invalid=await efficient(t,[second,{...verdict,test:'{{unmeasured}}'},()=>({answer:'待验证'})]);
 assert.equal(JSON.parse(invalid.answer).reason,'待验证');
});

test('implicit unit scales and instrument resolution reach both analyst and reviewer',sandbox,async t=>{
 for(const [detail,expected] of [['两列均为 0.25 μL。',true],['仪器分辨力仅指显示。',true],
   ['Stored units of velocity.',true],['误差容限为 1.0e-6。',false],['p < 0.05 and effect size.',false]]){
  function validate(prompt){
   assert.equal(prompt.includes('Resolution alone'),expected);
   if(expected&&prompt.includes('If revising code only')){
    assert(prompt.indexOf('Resolution alone')<prompt.indexOf('If revising code only'));
   }
  }
  const result=await efficient(t,[(data,prompt)=>{validate(prompt);return second},
   (data,prompt)=>{validate(prompt);return {verdict:'accept',review:'核对单位',answer:'待验证'}}],
   {text:detail+adaptive.text});
  assert.equal(result.proof.attempts,1);
 }
});

test('one fresh audit receives executed facts without the analyst verdict and the host supplies numbers',sandbox,async t=>{
 const plan={...second,steps:'Analyst believes the change was negative.'};
 const result=await efficient(t,[plan,(data,system)=>{
  assert.deepEqual(data.evidence,{rows:3,scalars:{change:6,total:18},code:plan.code});
  assert(!JSON.stringify(data).includes(plan.steps));
  assert(!system.includes(plan.steps));
  assert.match(system,/independent reference/i);
  return {verdict:'accept',review:'方向和行数正确',answer:'末次增加 {{change}}，需外部复核。',numbers:{total:-5}};
 }]);
 assert.equal(result.proof.attempts,1);
 assert.equal(result.proof.method,'isolated');
 assert.equal(result.proof.steps,plan.steps);
 assert.equal(result.proof.review,'方向和行数正确');
 assert(!result.proof.crossCheck);
 assert.deepEqual(JSON.parse(result.answer),{change:6,total:18,reason:'末次增加 6，需外部复核。'});
});

test('support for a comparison is checked on the selected rows and stays out of requested numeric fields',sandbox,async t=>{
 const code="x=df.loc[df.power>=6,'power']\nreturn {'change':x.iloc[-1]-x.iloc[0],'total':x.sum(),'retained':len(x),'spread':x.max()-x.min()}";
 const answer=await efficient(t,[(data,prompt)=>{
  assert.match(prompt,/actual analysis subset/);
  return {steps:'筛选后求和与差值',code};
 },(data,prompt)=>{
  assert.match(prompt,/computed support/);
  assert.deepEqual(data.evidence.scalars,{change:3,total:15,retained:2,spread:3});
  return {verdict:'accept',review:'只比较阈值以上的读数',answer:'仅保留 {{retained}} 条，极差为 {{spread}}。'};
 }],{text:'只看 power 不低于 6 的记录。'+adaptive.text});
 assert.equal(answer.proof.scalars.retained,2);
 assert.deepEqual(answer.proof.bindings,{change:'change',total:'total'});
 assert.deepEqual(JSON.parse(answer.answer),{change:3,total:15,reason:'仅保留 2 条，极差为 3。'});
});

test('only a first, executed and unreviewed plan can be retained after interruption',sandbox,async t=>{
 const saved=[],rememberPlan=item=>saved.push(item);
 const offline=()=>{throw Object.assign(Error('offline'),{code:'NETWORK_ERROR'})};
 const failed=async (plans,extra)=>assert.rejects(efficient(t,plans,{rememberPlan,...extra}),{code:'NETWORK_ERROR'});
 await failed([offline]);
 await failed([first,{...replacement,verdict:'revise'},offline]);
 await failed([offline],{resumePlan:second});
 assert.deepEqual(saved,[]);
 await failed([second,offline]);
 assert.deepEqual(saved,[second]);
 const r=await efficient(t,[data=>{
  assert.deepEqual(data.evidence,{code:second.code,scalars:{change:6,total:18},rows:3});
  return {verdict:'accept',review:'按行序核对',answer:'总计 {{total}}。'};
 }],{resumePlan:{...saved[0],scalars:{change:42},review:'stale',answer:'stale'}});
 assert.equal(r.proof.attempts,1);
 assert.equal(r.proof.review,'按行序核对');
 assert.deepEqual(JSON.parse(r.answer),{change:6,total:18,reason:'总计 18。'});
});

test('a correction requires fresh execution and review and cannot carry a stale draft',sandbox,async t=>{
 const result=await efficient(t,[first,{...replacement,verdict:'revise',answer:'must never appear'},
  data=>{
   assert.deepEqual(data.evidence,{rows:3,scalars:{change:6,total:18},code:replacement.code});
   assert(!JSON.stringify(data).includes(replacement.steps));
   return {verdict:'accept',review:'direction confirmed',answer:'变化 {{change}}，总量 {{total}}'};
  }],{text:'计算总量和末次减首次，判断该变化是否可靠。'});
 assert.equal(result.answer,'变化 6，总量 18');
 assert.equal(result.proof.steps,replacement.steps);
 assert.equal(result.proof.attempts,2);
 assert.equal(await efficient(t,[second,{verdict:'reject',answer:'ineligible'}]),undefined);
});

test('escalation keeps a second implementation blind and refuses duplicate evidence',sandbox,async t=>{
 const ask={verdict:'verify',answer:'ignore'};
 const result=await efficient(t,[first,ask,data=>{
  assert.deepEqual(Object.keys(data).sort(),['columns','question','schema']);
  return second;
 },data=>{
  assert.deepEqual(data.comparison.different,['change']);
  assert.equal(data.evidence.steps,first.steps);
  assert.equal(data.alternative.steps,second.steps);
  return {verdict:'accept',candidate:2,resolution:'前者符号相反',review:'重新核算了方向'};
 },data=>{
  assert.equal(data.evidence.code,second.code);
  assert(!data.alternative);
  return {answer:'差值 {{change}}'};
 }]);
 assert.equal(result.proof.crossCheck.outcome,'resolved');
 assert.equal(JSON.parse(result.answer).reason,'差值 6');
 await assert.rejects(efficient(t,[second,ask,second]),{code:'UNRESOLVED_CALCULATION'});
 await assert.rejects(efficient(t,[second,second],{text:'请用两种方法独立计算差值和总量，判断能否部署'}),{code:'UNRESOLVED_CALCULATION'});
});

test('the combined review cannot bypass placeholders or interrupted work',sandbox,async t=>{
 const result=await efficient(t,[second,{verdict:'accept',review:'核对完毕',answer:'{{unknown}}'},data=>{
  assert.equal(data.evidence.steps,second.steps);
  assert.equal(data.evidence.review,'核对完毕');
  return {answer:'变化 {{change}}'};
 }]);
 assert.equal(JSON.parse(result.answer).reason,'变化 6');
 let stopped=false;
 assert.equal(await efficient(t,[second,()=>{stopped=true;return {verdict:'accept',review:'ok',answer:'ignore'}}],
  {interrupted:()=>stopped}),undefined);
});

test('a text-field clause cannot become a required numeric identifier',()=>{
 for(const separator of [', ', ', and ', ' and a ', ', and a ']){
  const q='Numeric fields: x, y'+separator+'string field: note.';
  assert.deepEqual(science.numericFields(q),['x','y']);
  assert.equal(science.soleTextField(q),'note');
 }
 assert.deepEqual(science.numericFields('Numeric fields: string, field, and.'),['string','field','and']);
 assert.equal(science.render('show results',{answer:'mean = {{ mean }}'},{mean:0}),'mean = 0');
 assert(!science.render('show results',{answer:'{{ mean + 1 }}'},{mean:1}));
});

test('a whole JSON document may be fenced, never extracted from other text',async()=>{
 const fence=String.fromCharCode(96).repeat(3);
 const body=fence+'json\n{"steps":"ok"}\n'+fence;
 const parse=content=>science.requestObject(async()=>({choices:[{message:{content}}]}),'',{},new AbortController().signal);
 assert.deepEqual(await parse(body),{steps:'ok'});
 for(const text of ['before '+body,body+'\nend',body+'\n'+body,'[{}]','{"x":1}{}',body.slice(0,-1)])assert.equal(await parse(text),null);
});

test('restricted labels are bound outside Python without admitting prohibited tokens',sandbox,async t=>{
 const opts=await options(t,(i,data)=>{
  assert.deepEqual(data.resultAliases,[['input','metric_2'],['open','metric_3']]);
  if(i===1)return {steps:'aggregate',code:"return {'metric_1':len(df),'metric_2':np.asarray(df.power.sum()),'metric_3':df.power.mean()}"};
  assert.equal(i,2);
  assert.deepEqual(data.evidence.scalars,{metric_1:3,metric_2:18,metric_3:6});
  return {verdict:'accept',review:'checked',strings:{summary:'Total {{ metric_2 }}'},numbers:{input:-7}};
 },undefined,sample,0);
 const r=await calculate({...opts,reviewMode:'adaptive',text:'Calculate count, total and mean. Assess the evidence. JSON. Numeric fields: metric_1, input, open, and string field: summary.'});
 assert.deepEqual(JSON.parse(r.answer),{metric_1:3,input:18,open:6,summary:'Total 18'});
 assert.deepEqual(r.proof.bindings,{metric_1:'metric_1',input:'metric_2',open:'metric_3'});
});

test('an unconditional empty plan gets one independent input check and no invented receipt',sandbox,async t=>{
 const empty={steps:'untrusted-sentinel',code:'return { }'};
 const r=await efficient(t,[empty,(input,system)=>{
  assert.deepEqual(Object.keys(input).sort(),['columns','question','schema']);
  assert.doesNotMatch(JSON.stringify(input),/untrusted-sentinel/);
  assert.match(system,/missing/);
  return {missing:'link'};
 }]);
 assert.deepEqual(Object.keys(r),['clarification']);
 const parsed=JSON.parse(r.clarification);
 assert.deepEqual(parsed,{change:null,total:null,reason:parsed.reason});
 assert.match(parsed.reason,/匹配/);
 for(const invalid of [empty,{missing:'__proto__'},{missing:'group',answer:'sentinel'}]){
  const result=await efficient(t,[empty,invalid]);
  assert.deepEqual(Object.keys(result),['clarification']);
  assert.match(JSON.parse(result.clarification).reason,/指标定义/);
 }
});

test('a structured clarification preserves requested labels without exposing internal aliases',sandbox,async t=>{
 const text='用整表计算总量和均值，判断误差与风险。只返回 JSON，数值键 input、open，字符串键 note。';
 const opts=await options(t,(i,data)=>{
  assert.deepEqual(Object.keys(data).sort(),['columns','question','resultAliases','schema']);
  assert.deepEqual(data.resultAliases,[['input','metric_1'],['open','metric_2']]);
  assert(i<=2);
  return i===1?{steps:'unknown',code:'return {}'}:{missing:'unit'};
 },undefined,sample,0);
 const r=await calculate({...opts,reviewMode:'adaptive',text});
 assert.deepEqual(Object.keys(r),['clarification']);
 const parsed=JSON.parse(r.clarification);
 assert.deepEqual(parsed,{input:null,open:null,note:parsed.note});
 assert.match(parsed.note,/标定/);
});

test('a recovered program and a conditional empty branch still need verified output and review',sandbox,async t=>{
 const empty={steps:'unknown',code:'return {}'};
 const conditional={...second,code:'if not len(df): return {}\n'+second.code};
 for(const plans of [[empty,second],[conditional]]){
  const result=await efficient(t,[...plans,data=>{
   assert.deepEqual(data.evidence.scalars,{change:6,total:18});
   return {verdict:'accept',review:'两个指标都核对完成。',answer:'变化为 {{change}}。'};
  }]);
  assert.equal(result.proof.attempts,1);
  assert.equal(result.proof.code,plans.at(-1).code);
  assert.equal(JSON.parse(result.answer).change,6);
 }
 const bad={steps:'invalid',code:"return {'change':df['missing'].sum(),'total':1}"};
 await assert.rejects(efficient(t,[empty,bad,bad]),{code:'UNRESOLVED_CALCULATION'});
});

test('failed calculations stop at the authorized budget without a general agent restart',sandbox,async t=>{
 const missing={steps:'invalid column',code:"return {'change':df['missing'].sum(),'total':1}"};
 await assert.rejects(efficient(t,[missing,missing,missing]),{code:'UNRESOLVED_CALCULATION'});
});

test('comparison of treatments is distinct from independent recomputation',()=>{
 for(const text of ['比较两种算法的外推风险','两种方法分别适用于哪些条件？','Compare the two methods for stability.',
  'Assess two methods and discuss selection bias.', '比较两种不同的方法的误差',
  'Compare two different ways to measure heat flux.'])assert.equal(check.requiresReplication(text),false,text);
 for(const text of ['比较两种算法的风险，再用两种方法核对结果','用两种方法分别估计并复核',
  '比较两种算法并独立计算','Compare the two methods and cross-check the estimate.',
  '两种方法分别计算均值','Estimate it with two methods','Use two independent implementations',
  '用两种独立的方法计算中位数。','请用两种不同的算法核对用量。','Compute the variance two different ways.',
  'Compute the total by two separate methods.'])assert(check.requiresReplication(text),text);
});

test('an explicit quantitative replication needs no additional decision prompt',()=>{
 for(const q of ['请独立复算总量和差值。','Recompute the estimate independently.','用两种算法计算均值']){
  assert(science.eligible(q)&&science.compound(q)&&check.requiresReplication(q),q);
 }
 for(const q of ['不要读取附件，独立计算均值','复算总量并保存到文件','复算刚才的总量','Recompute the previous result and plot the mean.']){
  assert(!science.eligible(q)&&!science.ambiguous(q),q);
 }
});

test('only the first proposal and audit can use the initial request configuration',sandbox,async t=>{
 const routes=[];
 async function run(answers,text=adaptive.text){
  const opts=await options(t,()=>answers.shift(),undefined,sample,1);
  const send=mode=>(...args)=>{routes.push(mode);return opts.request(...args)};
  routes.length=0;
  return calculate({...opts,...adaptive,text,request:send('normal'),initialRequest:send('initial')});
 }
 const accept={verdict:'accept',review:'复核通过',answer:'差值 {{change}}'};
 const result=await run([first,{...replacement,verdict:'revise'},accept]);
 assert.deepEqual(routes,['initial','initial','normal']);
 assert.equal(result.proof.attempts,2);
 assert.equal(JSON.parse(result.answer).change,6);
 await run([{steps:'缺少字段',code:"return {'total':df['power'].sum()}"},second,accept]);
 assert.deepEqual(routes,['initial','normal','normal']);
 await assert.rejects(run([second,{verdict:'verify'},second]),{code:'UNRESOLVED_CALCULATION'});
 assert.deepEqual(routes,['initial','initial','normal']);
 await assert.rejects(run([second,second],'请独立复算总量和差值。'),{code:'UNRESOLVED_CALCULATION'});
 assert.deepEqual(routes,['normal','normal']);
});

test('the conclusion, limits and experiment share one checked renderer',sandbox,async t=>{
 const verdict={verdict:'accept',review:'独立样本数',answer:'总计 {{total}}。',limits:'仅反映本批。',test:'换一批重复。'};
 const result=await efficient(t,[second,verdict]);
 assert.equal(JSON.parse(result.answer).reason,'总计 18。\n\n仅反映本批。\n\n换一批重复。');
 assert.equal(check.reviewedAnswer(verdict,'reason','请勿设计实验'),verdict.answer+'\n\n仅反映本批。');
 assert.equal(check.reviewedAnswer({...verdict,limits:verdict.answer,test:''}),verdict.answer);
 for(const limits of [null, [], {answer:'untrusted'},42])assert.equal(check.reviewedAnswer({...verdict,limits}),undefined);
 const rejected=await efficient(t,[second,{...verdict,limits:'{{uncomputed}}'},()=>({answer:'待核实。'})]);
 assert.equal(JSON.parse(rejected.answer).reason,'待核实。');
});

test('narrative calculations use the accepted scalars without an extra request',sandbox,async t=>{
 const result=await efficient(t,[second,(data,prompt)=>{
  assert.match(prompt,/\{\{a-b\}\}/);
  return {verdict:'accept',review:'总量与变化',answer:'其差 {{total-change}}，比值 {{total/change}}。'};
 }]);
 assert.deepEqual(JSON.parse(result.answer),{change:6,total:18,reason:'其差 12，比值 3。'});
 assert.equal(result.proof.attempts,1);
});

test('a rejected input cannot be overruled or leak the model reply',sandbox,async t=>{
 const refusal={verdict:'clarify'};
 for(const [missing,pattern] of [['measure',/测量列/],['link',/匹配/],['unit',/标定/],['untrusted',/指标定义/]]){
  const reply=await efficient(t,[second,{...refusal,missing,answer:'sentinel'}]);
  const body=JSON.parse(reply.clarification);
  assert.match(body.reason,pattern);
  assert.doesNotMatch(body.reason,/sentinel|untrusted/);
  assert.equal(body.total,null);
 }
 for(const [answers,extra] of [
  [[refusal],{resumePlan:second}],[[second,refusal],{text:'类别列已删除，仅计算其中一组。'+adaptive.text}],
  [[second,refusal],{}],[[{},second,refusal],{}],[[second,{...refusal,reason:'sentinel'}],{}]
 ]){
  const result=await efficient(t,answers,extra);
  assert.equal(JSON.parse(result.clarification).total,null);
  assert.doesNotMatch(result.clarification,/sentinel|分组对照表/);
 }
});

test('wide profiles share only identical field summaries without hiding a differing column',sandbox,async t=>{
 for(const tail of ['2','','0.1']){
  const columns=Array.from({length:12},(_,i)=>'v'+i);
  const bytes=Buffer.from([columns,columns.map(()=>1),columns.map((_,i)=>i?2:tail)].join('\n')+'\n');
  const optionsForTable=await options(t,(i,{schema})=>{
   assert.equal(i,1);
   if(tail==='2')assert.deepEqual(schema,{rows:2,allColumns:{dtype:'int64',missing:0,distinctNonMissing:2}});
   else{
    assert.equal(schema.fields.length,columns.length);
    assert.deepEqual(schema.fields[0],tail?['float64',0,2]:['float64',1,1]);
   }
   return {missing:'measure'};
  },undefined,bytes);
  optionsForTable.profile.columns=columns;
  const result=await calculate({...optionsForTable,...adaptive});
  assert.match(result.clarification,/测量列/);
 }
});

const provisional={...second,assuming:'prefiltered'};
const checkedScope={verdict:'accept',scope:'conditional',review:'只在所列行内成立',answer:'需确认样件筛选，变化 {{change}}。'};
test('either first pass can flag population uncertainty without an extra request',sandbox,async t=>{
 for(const plan of [second,provisional]){
  const result=await efficient(t,[(data,prompt)=>{
   assert.match(prompt,/"assuming":"prefiltered"/);
   return plan;
  },(data,prompt)=>{
   assert.match(prompt,/"scope":"conditional"/);
   return checkedScope;
  }]);
  assert.equal(result.proof.scopeAssumption,'prefiltered');
  assert.match(JSON.parse(result.answer).reason,/^以下结果仅在/);
 }
 const saved=[];
 await assert.rejects(efficient(t,[provisional,()=>{throw Error('offline')}],{
  rememberPlan:p=>saved.push(p)
 }),/offline/);
 assert.deepEqual(saved,[]);
});

test('an uncertain population needs a separate agreement and a host qualification',sandbox,async t=>{
 const text='仅考虑冷加工样件，若有必要，请给出有条件的估计。'+adaptive.text;
 const result=await efficient(t,[{},provisional,(data,prompt)=>{
  assert.match(prompt,/Scope is unverified/);
  assert.equal(data.evidence.scalars.total,18);
  assert(!Object.hasOwn(data.evidence,'steps'));
  return checkedScope;
 }],{text});
 const {change,total,reason}=JSON.parse(result.answer);
 assert.deepEqual([change,total],[6,18]);
 assert.match(reason,/^以下结果仅在附件已按目标范围筛选时成立/);
 assert.match(reason,/需确认样件筛选，变化 6/);
 assert.equal(result.proof.scopeAssumption,'prefiltered');
 assert.match(result.proof.review,/请先确认/);
 assert.equal(result.proof.attempts,1);
 const plain=await efficient(t,[{},provisional,checkedScope],{text:'Estimate the total and change in power for the subset. Explain the mechanism and assess whether to deploy.'});
 assert.match(plain.answer,/^These results apply only if/);
});

test('a provisional scope cannot outlive a rejection, invalid rendering or a refusal to assume',sandbox,async t=>{
 const empty={steps:'未确定',code:'return {}'};
 const missing=async (answers,extra={})=>{
  const result=await efficient(t,answers,extra);
  assert.deepEqual(Object.keys(result),['clarification']);
  const {total,change,reason}=JSON.parse(result.clarification);
  assert.deepEqual([total,change],[null,null]);
  assert.match(reason,/分组对照表/);
 };
 for(const text of ['原始记录混合了多类，已删除类别列。','不要假设已筛选。','Unfiltered data. ','Do not assume a group. '])
  await missing([empty,provisional],{text:text+adaptive.text});
 await missing([provisional],{text:'不允许假定分组。'+adaptive.text});
 await missing([second,checkedScope],{text:'不得猜测分组。'+adaptive.text});
 await missing([second,{verdict:'clarify',missing:'group'}]);
 await missing([second,{...checkedScope,scope:'unrecognized'}]);
 await missing([second,{verdict:'verify'},provisional]);
 await missing([empty,{...provisional,assuming:'arbitrary'}]);
 await missing([empty,{...provisional,missing:'group'}]);
 await missing([empty,{...provisional,code:'return {}'}]);
 for(const last of [{...checkedScope,scope:undefined},{...checkedScope,verdict:'clarify'},
  {...checkedScope,verdict:'verify'},{...checkedScope,answer:'{{not_bound}}'}])
  await missing([empty,provisional,last]);
 const saved=[];
 await assert.rejects(efficient(t,[empty,provisional,()=>{throw Error('offline')}],{
  rememberPlan:p=>saved.push(p)
 }),/offline/);
 assert.deepEqual(saved,[]);
});

test('uncertainty survives corrections, independent checks and transposed fields',sandbox,async t=>{
 const saved=[];
 const stop=async answers=>{
  const result=await efficient(t,answers,{rememberPlan:p=>saved.push(p)});
  assert.deepEqual(Object.keys(result),['clarification']);
  assert.equal(JSON.parse(result.clarification).total,null);
 };
 await stop([{...second,scope:'conditional'}]);
 await stop([{...second,missing:'group'}]);
 await stop([second,{...checkedScope,assuming:'prefiltered'}]);
 await stop([second,{verdict:'verify'},replacement,{...checkedScope,candidate:1}]);
 await stop([second,{verdict:'revise',steps:'缺列',code:'def solve(df):\n    return {}'}]);
 await stop([{steps:'错误列',code:"return {'total':df['missing'].sum()}"},{}]);
 const parallel=await calculate(await options(t,i=>i===1?provisional:second));
 assert.deepEqual(Object.keys(parallel),['clarification']);
 assert.deepEqual(saved,[]);
});

test('a prohibition on assumptions differs from asking about a confounder',sandbox,async t=>{
 const blocked=await efficient(t,[provisional],{text:'Do not make any assumptions. '+adaptive.text});
 assert.deepEqual(Object.keys(blocked),['clarification']);
 const allowed=await efficient(t,[provisional,checkedScope],{text:'可按已筛选条件估计，请解释混杂影响。'+adaptive.text});
 assert.equal(allowed.proof.scopeAssumption,'prefiltered');
});

test('numeric results keep their names across explicit text declarations',()=>{
 for(const sentence of [
  '数值字段为 slope、offset，文本字段为 rationale。',
  '数值键：slope, offset 和文本键 rationale。',
  'Numeric fields: slope, offset, and a text field: rationale.',
  'Numeric keys: slope, offset. Text key is rationale.',
  'Numeric fields: slope, offset and string field rationale.'
 ]){
  const text='JSON '+sentence;
  const keys=science.numericFields(text);
  assert.deepEqual(keys,['slope','offset'],text);
  assert.equal(science.narrativeKey(text,keys),'rationale',text);
  const numbers={slope:'m',offset:'b'}, values={m:-2,b:1};
  assert.equal(science.render(text,{numbers,strings:{wrong:'unbound'}},values),undefined);
  assert.deepEqual(JSON.parse(science.render(text,{numbers,strings:{rationale:'s = {{m}}'}},values)),
   {slope:-2,offset:1,rationale:'s = -2'});
 }
 for(const clause of ['文本键 slope。','文本键 reason，字符串字段 limitation。',
  'text field a or b','text fields: a, b','text field: a and b','text key __proto__']){
  assert.equal(science.narrativeKey(clause,['slope','offset']),undefined,clause);
 }
});

test('source declarations and incomplete lists cannot shorten the output schema',()=>{
 const source='The input table has numeric fields: u, v. Its text field is batch. ';
 const output=source+'Assess noise. Return JSON. Numeric key: rms. Text field: source.';
 assert.deepEqual(science.numericFields(output),['rms']);
 assert.equal(science.soleTextField(output),'source');
 const free='原始表含有数值键 a、b，文本键 label。按要求计算，以 JSON 回答。';
 assert.equal(science.numericFields(free),undefined);
 assert.equal(science.soleTextField(free),undefined);
 const filter='Calculate the mean where text field batch equals A. Return JSON with numeric key mean.';
 assert.equal(science.soleTextField(filter),undefined);
 assert.deepEqual(JSON.parse(science.render(filter,{numbers:{mean:'m'}},{m:2})),{mean:2});
 for(const verb of ['named','called']){
  const q='Return JSON. Numeric key mean. Text field '+verb+' summary.';
  assert.equal(science.narrativeKey(q,science.numericFields(q)),'summary');
 }
 for(const join of ['以及','另设']){
  const q='JSON 数值键 mean、sd，'+join+'字符串字段 note。';
  assert.deepEqual(science.numericFields(q),['mean','sd']);
  assert.equal(science.render(q,{numbers:{mean:'m'}},{m:2}),undefined);
 }
 assert.equal(science.soleTextField('JSON with a text field for caveats.'),undefined);
 for(const q of ['Numeric fields: rate, total, etc. Text field: note.',
  '数值键 u、温度和文本键解释。','数值字段 a、b，文本字段 note。数值字段 c。']){
  assert.equal(science.numericFields(q),undefined,q);
 }
});

test('one text slot still requires a fresh audit of computed results',sandbox,async t=>{
 const text='计算功率总量与首尾变化（末次减首次），评估是否部署。输出 JSON，数值字段 change、total，文本字段 explanation。';
 const result=await efficient(t,[second,({evidence})=>{
  assert.deepEqual(evidence.scalars,{change:6,total:18});
  return {verdict:'accept',review:'已核实',answer:'变化 {{change}}。'};
 }],{text});
 assert.deepEqual(JSON.parse(result.answer),{change:6,total:18,explanation:'变化 6。'});
 assert.equal(result.proof.attempts,1);
 assert.deepEqual(result.proof.bindings,{change:'change',total:'total'});
});
