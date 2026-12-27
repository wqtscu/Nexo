'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {root,build}=require('./test-paths.cjs');
const {calculate,program,verifiedPayload}=require('../../app/analysis/isolated-review.cjs');
const csv=Buffer.from('time,kwh\n001,3\n1,4\n003,9\n4,2\n');
const opts={text:'滚动预测误差，JSON 字段为 mae, diagnosis',slot:{id:'x',name:'readings.csv'},
 profile:{mode:'labels',columns:['time','kwh'],sha256:crypto.createHash('sha256').update(csv).digest('hex')},
 signal:new AbortController().signal,projectRoot:root,interrupted:()=>false};

test('a disconnected optional proposal can leave an audited calculation, never a fabricated replication',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:180000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'science-proposals-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const {fetchPlan}=require('../../app/models/chatgpt-transport.cjs');
 const disconnect=await fetchPlan(async()=>{throw new TypeError('fetch failed',{cause:{code:'ECONNRESET'}})},
  {signal:opts.signal}).catch(e=>e);
 const text='计算总量，判断部署风险，解释机制并设计验证实验。只返回 JSON，数值键为 total，字符串键为 reason、risk。';
 const one={steps:'列和',code:"return {'total':df['kwh'].sum()}"};
 const two={steps:'逐行合计',code:"return {'total':sum(df['kwh'])}"};
 const audit={verdict:'accept',review:'核对总量'};
 const write={numbers:{total:'total'},strings:{reason:'暂缓部署',risk:'未设对照'}};
 async function run(sequence,extra={}){
  const inputs=[];
  try{
   return await calculate({...opts,text,directory,reviewMode:'adaptive',authorize:async()=>{},readBytes:async()=>csv,
    request:async body=>{
     const next=sequence[inputs.length];
     inputs.push(JSON.parse(body.messages[1].content));
     if(next instanceof Error)throw next;
     const value=typeof next==='function'?next(inputs.at(-1)):next;
     return {choices:[{message:{content:JSON.stringify(value)}}]};
    },...extra});
  }finally{assert.equal(inputs.length,sequence.length)}
 }
 const result=await run([disconnect,two,disconnect,input=>{
  assert.equal(input.alternative,undefined);
  assert.equal(input.evidence.code,two.code);
  assert.equal(input.evidence.scalars.total,18);
  return audit;
 },write]);
 assert.equal(result.proof.attempts,1);
 assert.equal(result.proof.crossCheck,undefined);
 assert.equal(result.proof.priorDesign,undefined);
 assert.equal(result.proof.review,audit.review);
 assert.equal(JSON.parse(result.answer).total,18);

 const explicit={text:text+'请独立复算。'};
 const pair=await run([one,two,disconnect,{...audit,candidate:1},write],explicit);
 assert.equal(pair.proof.crossCheck.programs.length,2);
 assert.equal(pair.proof.priorDesign,undefined);
 await assert.rejects(run([one,disconnect,{}],explicit),e=>e===disconnect);
 const missing=await run([disconnect,{missing:'unit'},{}]);
 assert.match(missing.clarification,/单位/);
 assert.equal(missing.proof,undefined);
 for(const failed of [disconnect,{}, {steps:'无效',code:"return {'total':df['missing'].sum()}"}]){
  await assert.rejects(run([disconnect,failed,{}]),e=>e===disconnect);
 }
 await assert.rejects(run([one,disconnect,{},{}]),e=>e===disconnect);
 const other=Object.assign(Error(disconnect.message),{code:'NETWORK_ERROR'});
 await assert.rejects(run([disconnect,one,other]),e=>e===other);
 const stop=new AbortController();
 await assert.rejects(run([disconnect,one,()=>{stop.abort();return {}}],{signal:stop.signal}),{name:'AbortError'});
});
test('custom table routines retain the existing restricted Python boundary and a numeric-only result',()=>{
 for(const body of ['import os','open("x")','df.to_csv("x")','exec(df.a[1])','print(__name__)'])assert.throws(()=>program(body));
 assert(verifiedPayload({rows:4,scalars:{n:4,mae:0}}, "return {'n': 4, 'mae': 0}"));
 assert(!verifiedPayload({rows:1,scalars:{personName:1}},"return {df.iloc[0,0]: 1}"));
 for(const s of [{},{x:'raw data'},{x:NaN},{x:false},{constructor:2},{x:Infinity},
   Object.fromEntries(Array.from({length:49},(_,i)=>['key'+i,i]))])assert(!verifiedPayload({rows:4,scalars:s},"return {'x': 0}"));
});
test('denial and stale bytes stop execution before the model can propose any code',{skip:process.platform!=='darwin'},async()=>{
 const denied={...opts,authorize:async()=>{throw Error('denied')},readBytes:assert.fail,request:assert.fail};
 await assert.rejects(()=>calculate(denied),/denied/);
 await assert.rejects(()=>calculate({...denied,authorize:async()=>{},readBytes:async()=>Buffer.from('stale')}),/表格已变化/);
 assert.equal(await calculate({...denied,interrupted:()=>true}),undefined);
});
test('a verified padding list skips one CSV parse and preserves the exact standalone frame',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'science-parser-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const execute=require('../../app/workflows/execute.cjs').createPythonExecutor({projectRoot:root,directory});
 const {requires}=require('../../app/analysis/table-solver.cjs');
 const columns=['code','批,次','reading','count'];
 const sample=(rows,zeroPadded)=>({columns,zeroPadded,
  data:Buffer.from('\ufeffcode,"批,次",reading,count\r\n'+rows).toString('base64')});
 const cases=[
  sample('1,9,1.2345678901234567,0\r\nNA,,NA,1\r\n001,"09",-0.01,2',['code','批,次']),
  sample('1,9,1.2345678901234567,0\r\nNA,,NA,1\r\n2,8,-0.01,2',[])
 ];
 // Compare the actual pandas frames inside one sandbox. Only counts leave it.
 const source=program("frames.append(df)\nreturn {'n':len(df)}")+`
from unittest.mock import patch
frames = []
parse_table = run
def run(inputs):
    counts = []
    for case in inputs["cases"]:
        frames.clear()
        for job in ({k:v for k,v in case.items() if k != "zeroPadded"}, case):
            with patch.object(pd, "read_csv", wraps=pd.read_csv) as parser:
                parse_table(job)
                counts.append(parser.call_count)
        pd.testing.assert_frame_equal(*frames, check_exact=True)
    return counts`;
 assert.deepEqual(await execute({source,requires,inputs:{cases},signal:opts.signal}),[2,1,2,1]);
});
test('bounded decimal CSV profiles agree with pandas and defer ambiguous formats to it',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'numeric-profile-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const execute=require('../../app/workflows/execute.cjs').createPythonExecutor({projectRoot:root,directory});
 const {requires}=require('../../app/analysis/table-solver.cjs');
 const sample=(rows,columns=['批次','value'])=>({columns,checkScale:true,
  data:Buffer.from('\ufeff'+columns.join(',')+'\r\n'+rows).toString('base64')});
 const direct=sample(Array.from({length:35},(_,i)=>[i%5,i===1?'-0.0':-i/400].join(',')).join('\r\n'));
 const fallback=['001,3','1,','NA,1','1,1.0e7','"3",1','1,2025-08-20','1,2\n\n2,5',
  '1,1234567890123456','1,'+'x'.repeat(140000)].map(rows=>sample(rows));
 fallback.push(sample('2,0',['day','value']));
 const {describe}=require('../../app/analysis/isolated-review.cjs');
 const source=describe+[
  '', 'profile = run',
  'def run(inputs):',
  '    import sys',
  '    first = profile(inputs["direct"])',
  '    assert "pandas" not in sys.modules',
  '    assert first == pandas_profile(inputs["direct"])',
  '    for job in inputs["fallback"]:',
  '        assert numeric_profile(job) is None',
  '        assert profile(job) == pandas_profile(job)',
  '    return first["rows"]'
 ].join('\n');
 assert.equal(await execute({source,requires,inputs:{direct,fallback},signal:opts.signal}),35);
});
test('the schema distinguishes user-named categories from empty cells without sampling private values',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'category-review-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const data=Buffer.from('stage,unit\nstandby,1\nstandby,2\nstandby,3\n,4\nrare,5\nunmentioned,6\nunmentioned,7\nunmentioned,8\n');
 const profile={mode:'labels',columns:['stage','unit'],sha256:crypto.createHash('sha256').update(data).digest('hex')};
 let checked=false,pending=false;
 const value=await calculate({...opts,directory,profile,text:'比较各组均值，评估 standby 和 rare 的影响。',
  authorize:async()=>{},readBytes:async()=>data,interrupted:()=>pending,request:async body=>{
   const input=JSON.parse(body.messages[1].content);
   if(input.schema){
    assert.deepEqual(input.schema.literalNonMissingCategories,[['stage','standby']]);
    assert.equal(input.schema.fields[0][1],1);
    assert(!JSON.stringify(input).includes('unmentioned'));
    checked=true;
    pending=true;
   }
   return {choices:[]};
  }});
 assert(checked);
 assert.equal(value,undefined);
});
test('after one approval, calculate a full-file lag metric in the isolated workflow runtime',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:135000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'science-sandbox-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 let approvals=0,calls=0;
 const result=await calculate({...opts,directory,authorize:async()=>{approvals++},readBytes:async()=>csv,request:async body=>{
  const input=JSON.parse(body.messages[1].content);calls++;
  assert(!JSON.stringify(input).includes('readings.csv'));
  if(calls===1)assert.deepEqual(input,{question:opts.text,columns:opts.profile.columns});
  else assert.deepEqual(input.evidence.scalars,{mae:13/3});
  const plan=calls===1?{steps:'mean absolute first difference',code:"assert df['time'].nunique()==4\nreturn {'mae': df['kwh'].diff().abs().mean()}"}:
    {numbers:{mae:'mae'},strings:{diagnosis:'小样本'}};
  return {choices:[{message:{content:JSON.stringify(plan)}}]};
 }});
 assert.equal(approvals,1);assert.equal(calls,2);
 assert.deepEqual(JSON.parse(result.answer),{mae:13/3,diagnosis:'小样本'});
 assert.equal(result.proof.rows,4);assert.equal(result.proof.attempts,1);
 assert.equal(result.proof.sha256,opts.profile.sha256);
});
test('scientific decisions require quantitative context and retain the read-only boundary',async()=>{
 const science=require('../../app/analysis/scientific-review.cjs');
 for(const text of ['判断样本变化是否支持更换材料','请评估产能阈值与停机风险','Calculate the mean and assess deployment risk'])
  assert(science.eligible(text)&&science.compound(text));
 for(const text of ['给我一个决策建议','不要分析样本变化是否可靠','计算样本变化并覆盖原件','Draw a chart and assess the estimate'])
  assert(!science.eligible(text));
 let calls=0;
 const run=preferCustom=>science.calculate({...opts,preferCustom,text:'计算均值并判断能否推广',
  read:async()=>opts.profile,request:async()=>{calls++;return {choices:[]}}});
 await run(true);assert.equal(calls,0);
 await run(false);assert.equal(calls,1);
});
test('repair diagnostics expose only the exception class and compute line',()=>{
 const {repairHint}=require('../../app/analysis/isolated-review.cjs');
 const err=Object.assign(Error('KeyError: private-note'),{diagnostics:{stdout:'secret',
  frames:[{function:'compute',line:7},{function:'secret',line:30}]}});
 const hint=repairHint(err);
 assert.match(hint,/KeyError at body line 5/);
 assert.doesNotMatch(hint,/secret|private|30/);
});

test('a lossy source scale cannot pass as an exact conversion on an unrounded analysis',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:120000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'science-scale-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const bytes=Buffer.from('part,mass\n01,0.29\n02,1.025\n03,-0.215\n04,2.75\n');
 const profile={mode:'labels',columns:['part','mass'],sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
 const wrong={steps:'转换',code:"a=df.assign(m=np.rint(df.mass*10).astype('int64'))\nreturn {'total':a.m.sum()/10}"};
 const exact={steps:'精确合计',code:"a=(1000*df['mass'].to_numpy()).round().astype('int64')\nreturn {'total':a.sum()/1000}"};
 const direct={steps:'秤量',code:"return {'total':df.mass.sum()}"};
 const audit={verdict:'accept',review:'已核单位',answer:'合计 {{total}}。'};
 async function sum(instruction,answers,extra={}){
  let calls=0;
  const text=instruction+' 计算总质量，判断是否达标。只给 JSON 数值键 total，字符串键 reason。';
  const result=await calculate({...opts,profile,text,reviewMode:'adaptive',directory,authorize:async()=>{},
   readBytes:async()=>bytes,request:async body=>{
    const input=JSON.parse(body.messages[1].content);
    const next=answers[calls++];
    assert(next,'unexpected request');
    const data=typeof next==='function'?next(input):next;
    return {choices:[{message:{content:JSON.stringify(data)}}]};
   },...extra});
  assert.equal(calls,answers.length);
  return result;
 }
 for(const instruction of ['中途不舍入。','Keep full precision.']){
  const r=await sum(instruction,[wrong,p=>{
   assert.equal(p.previous,wrong.code);
   assert.match(p.repair,/changes observed values/);
   assert(!p.partialMetrics&&!p.evidence);
   assert.doesNotMatch(JSON.stringify(p),/1\.025|2\.75|-0\.215/);
   return exact;
  },p=>{
   assert.equal(p.evidence.code,exact.code);
   assert.deepEqual(p.evidence.scalars,{total:3.85});
   return audit;
  }]);
  assert.equal(r.proof.attempts,2);
  assert.equal(JSON.parse(r.answer).total,3.85);
 }
 const rounded=await sum('先将每行四舍五入至一位小数。',[wrong,audit]);
 assert.equal(rounded.proof.attempts,1);
 assert.equal(JSON.parse(rounded.answer).total,3.9);
 const resumed=await sum('Do not round.',[direct,audit],{resumePlan:wrong});
 assert.equal(resumed.proof.code,direct.code);
 assert.equal(resumed.proof.attempts,2);
 const reassigned={steps:'转换',code:"df=df.assign(m=df.mass.round(decimals=1))\nreturn {'total':df.m.sum()}"};
 const numeric={steps:'取整',code:"m=np.around(df['mass'],2)\nreturn {'total':m.sum()}"};
 await assert.rejects(sum('不提前舍入。',[wrong,reassigned,numeric]),{code:'UNRESOLVED_CALCULATION'});
});

test('worker repair advice is categorical and preserves the calculation scope',()=>{
 const {repairHint}=require('../../app/analysis/isolated-review.cjs');
 assert.match(repairHint(Error('ValueError: expected finite metrics')),/finite scalar numbers/);
 assert.match(repairHint(Error('ValueError: expected a small numeric mapping')),/Keep all stated restrictions/);
 assert.match(repairHint(Error('Invalid output')),/literal quoted keys/);
 for(const message of ['ValueError: expected finite metrics secret','unverified secret']){
  assert.doesNotMatch(repairHint(Error(message)),/secret|finite scalar numbers/);
 }
});
test('review reruns a reversed contrast on the same bytes and binds the actual metrics',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:185000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'science-review-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const text='计算末行减首行与总量，判断能否推广。只返回 JSON，数值键为 change、total，字符串键 reason';
 let approvals=0,reads=0,calls=0;
 const result=await calculate({...opts,text,directory,authorize:async()=>{approvals++},readBytes:async()=>{reads++;return csv},request:async body=>{
  const input=JSON.parse(body.messages[1].content);calls++;
  assert(!/readings\.csv|001|003|zeroPadded/.test(body.messages[1].content));
  const code="assert df['time'].nunique()==4\nx=df['kwh']\nreturn {'total':x.sum(),'change':x.iloc[-1]-x.iloc[0]}";
  let value;
  if(calls===1){
   assert.deepEqual(input.schema.fields,[['zero-padded string',0,4],['int64',0,4]]);
   value={steps:'first minus last',code:code.replace('x.iloc[-1]-x.iloc[0]','x.iloc[0]-x.iloc[-1]')};
  }else if(calls===2){
   assert.equal(input.evidence.scalars.change,1);
   value={verdict:'revise',code,steps:'last minus first'};
  }else if(calls===3){
   assert.equal(input.evidence.scalars.change,-1);
   value={verdict:'accept',review:'仅有一台设备'};
  }else{
   assert.equal(input.evidence.review,'仅有一台设备');
   value={numbers:{change:'total',total:'change'},strings:{reason:'变化 {{change}}，不能推广'}};
  }
  return {choices:[{message:{content:JSON.stringify(value)}}]};
 }});
 assert.equal(approvals,1);assert.equal(reads,1);assert.equal(calls,4);
 assert.deepEqual(JSON.parse(result.answer),{change:-1,total:18,reason:'变化 -1，不能推广'});
 assert.equal(result.proof.attempts,2);
 assert.equal(result.proof.bindings.change,'change');
 assert.equal(result.proof.review,'仅有一台设备');
});
test('a rejected analysis cannot become evidence by exhausting the revision budget',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:185000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'science-revisions-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const plan={steps:'mean',code:"return {'m':df['kwh'].mean()}"};
 let calls=0;
 const result=await calculate({...opts,text:'评估均值的可靠性',directory,authorize:async()=>{},readBytes:async()=>csv,
  request:async body=>{
   calls++;
   const value=calls===1?plan:{...plan,verdict:'revise'};
   assert.doesNotMatch(body.messages[0].content,/Return a JSON envelope/);
   return {choices:[{message:{content:JSON.stringify(value)}}]};
  }});
 assert.equal(calls,4);
 assert.equal(result,undefined);
});
test('calendar hints distinguish ordinals, day of year and encoded dates without sharing samples',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:185000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'science-calendar-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const data=Buffer.from('day,doy,date,reading\n738886,1,20240101,5\n738887,2,20240102,7\n');
 const profile={mode:'labels',columns:['day','doy','date','reading'],sha256:crypto.createHash('sha256').update(data).digest('hex')};
 const text='计算某年度样本均值并判断可靠性。按 JSON 数值键为 count、mean，字符串键 reason';
 let calls=0;
 const result=await calculate({...opts,text,directory,profile,authorize:async()=>{},readBytes:async()=>data,request:async body=>{
  const input=JSON.parse(body.messages[1].content);calls++;
  let value;
  if(calls===1){
   const fields=input.schema.fields;
   assert.match(fields[0][0],/Gregorian ordinal/);
   assert.match(fields[1][0],/day of year or relative/);
   assert.match(fields[2][0],/YYYYMMDD/);
   assert.doesNotMatch(JSON.stringify(input),/738886|20240101/);
   value={steps:'filter',code:"return {'count':df['day'].between(1,366).sum()}"};
  }else if(calls===2){
   assert.deepEqual(input.partialMetrics,{count:0});
   assert.match(input.repair,/encoding/);
   value={steps:'all rows',code:"return {'count':len(df),'mean':df['reading'].mean()}"};
  }else if(calls===3){
   value={verdict:'accept',review:'两次观测不能代表全年'};
  }else if(calls===4){
   value={answer:'错误引用 {{absent}}'};
  }else{
   assert.match(body.messages[0].content,/plain text/);
   value={answer:'只有两次观测',mean:91,numbers:{mean:91}};
  }
  return {choices:[{message:{content:JSON.stringify(value)}}]};
 }});
 assert.equal(calls,5);
 assert.deepEqual(JSON.parse(result.answer),{count:2,mean:6,reason:'只有两次观测'});
 assert.equal(result.proof.attempts,2);
});
test('a standalone table decision still needs approval after disambiguation',{
 skip:process.platform!=='darwin'
},async()=>{
 const {resolveScope}=require('../../app/analysis/scientific-review.cjs');
 const text='根据整表计算相对上次读数的变化，评估稳定性。';
 let pending=false;
 const request=async()=>({choices:[{message:{content:JSON.stringify({
   selfContained:true,tableOnly:true,needsAction:false,needsHistory:false
 })}}]});
 const intent={...opts,text,interrupted:()=>pending};
 const scope=await resolveScope({...intent,request});
 assert(scope);
 const denied={...intent,scope,authorize:async()=>{throw Error('denied')},readBytes:assert.fail,request:assert.fail};
 await assert.rejects(()=>calculate(denied),/denied/);
 assert.equal(await calculate({...denied,authorize:async()=>{pending=true}}),undefined);
 pending=false;
 assert.equal(await resolveScope({...intent,request:async()=>{pending=true;return request()}}),undefined);
});
test('scale review distinguishes stored readings and requested conversions without sending samples',{
 skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:180000
},async t=>{
 const directory=await fs.mkdtemp(path.join(build,'science-units-'));
 t.after(()=>fs.rm(directory,{force:true,recursive:true}));
 const columns=['reading','drift','sparse','constant'];
 const rows=Array.from({length:24},(_,i)=>[3501+i,-(3101+i)/1e6,i<4?71231+i:'',91351].join(','));
 const data=Buffer.from([columns.join(','),...rows].join('\n'));
 const profile={mode:'labels',columns,sha256:crypto.createHash('sha256').update(data).digest('hex')};
 for(const convert of [false,true]){
  const text='表中 reading 是原值×1000。计算均值，评估误差。'+(convert?'要求换算到原值单位。':'沿用表内单位。')+
    '按 JSON 数值键为 mean，字符串键 reason。';
  let calls=0;
  const result=await calculate({...opts,text,directory,profile,authorize:async()=>{},readBytes:async()=>data,request:async body=>{
   const input=JSON.parse(body.messages[1].content);
   let value;
   calls++;
   assert.doesNotMatch(body.messages[1].content,/3501|3101|71231|91351/);
   if(calls<3){
    assert.match(body.messages[0].content,/stored unit, comparison unit and requested output unit/);
    const fields=input.schema.fields;
    assert.match(fields[0][0],/stored decimal order 3/);
    assert.match(fields[1][0],/stored decimal order -3/);
    assert.doesNotMatch(fields[2][0]+fields[3][0],/decimal order/);
   }
   if(calls===1)value={steps:convert?'换回原单位':'保持表内单位',
    code:"return {'mean':df['reading'].mean()"+(convert?'/1000':'')+'}'};
   else if(calls===2)value={verdict:'accept',review:'已核实单位'};
   else value={answer:'结果为 {{mean}}'};
   return {choices:[{message:{content:JSON.stringify(value)}}]};
  }});
  assert.equal(calls,3);
  assert.equal(JSON.parse(result.answer).mean,convert?3.5125:3512.5);
 }
});
