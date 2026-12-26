'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {root,build}=require('./test-paths.cjs');
const {calculate,program,verifiedPayload}=require('../../app/analysis/isolated-review.cjs');
const csv=Buffer.from('time,kwh\n001,3\n1,4\n003,9\n4,2\n');
const opts={text:'滚动预测误差，JSON 字段为 mae, diagnosis',slot:{id:'x',name:'readings.csv'},
 profile:{mode:'labels',columns:['time','kwh'],sha256:crypto.createHash('sha256').update(csv).digest('hex')},
 signal:new AbortController().signal,projectRoot:root,interrupted:()=>false};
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
