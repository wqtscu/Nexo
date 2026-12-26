'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('../../app/notebook/notebook-processing.cjs');
async function waitFor(predicate){for(let i=0;i<100;i++){if(predicate())return;await new Promise(r=>setTimeout(r,10))}throw Error('Processing timed out')}
function fixture(mode='cloud'){let state='queued',requests=0,extraction=null;const record={kind:'operation',id:'r',payload:{}},settings={networkMode:mode,model:'deepseek-flash'};
 const lab=async(method,p={})=>{if(method==='state')return p.project_id?{records:[record,{kind:'processing',payload:{record_id:'r',status:state}},...(extraction?[extraction]:[])]}:{projects:[{id:'p'}]};if(method==='notebook_context')return {record,source:'炉号为二号炉，湿度没有测量。',assets:[],template:{id:'thermal'},fingerprint:'v1'};if(method==='notebook_status'){state=p.status;return {}}if(method==='notebook_extract'){extraction={kind:'extraction',payload:{fingerprint:p.fingerprint}};return extraction}throw Error(method)};
 const runtime=create({lab,root:()=>'.',projectRoot:'.',getSettings:()=>settings,getKey:()=>({apiKey:'fixture'}),request:async()=>{requests++;return {choices:[{message:{content:'{"fields":[]}'}}]}}});return {runtime,get state(){return state},get requests(){return requests}};}
test('interrupted record processing recovers and repeated extraction is cached',async()=>{const f=fixture();try{await f.runtime.recover();await waitFor(()=>f.state==='complete');assert.equal(f.requests,1);await f.runtime.enqueue('p',[{kind:'operation',id:'r'}]);await waitFor(()=>f.state==='complete');assert.equal(f.requests,1)}finally{f.runtime.close()}});
test('offline record processing never invokes a cloud model',async()=>{const f=fixture('offline');try{await f.runtime.recover();await waitFor(()=>f.state==='offline');assert.equal(f.requests,0)}finally{f.runtime.close()}});

test('invalid extraction gets at most one evidence-guided repair and never silently succeeds',async()=>{
 let requests=0,status='',drafts=0;const activeCalls=new Map();
 const runtime=create({root:()=>'.',projectRoot:'.',getSettings:()=>({networkMode:'cloud',model:'deepseek-flash'}),getKey:()=>({}),activeCalls,
  lab:async(method,p)=>{if(method==='state')return {records:[]};if(method==='notebook_context')return {record:{payload:{}},assets:[],source:'800 摄氏度',template:{},fingerprint:'test'};if(method==='notebook_status'){status=p.status;return {}}if(method==='notebook_extract'){drafts++;throw Error('单位须来自原话')}throw Error(method)},
  request:async(_key,_model,body)=>{requests++;if(requests===2)assert(body.messages.at(-1).content.includes('单位须来自原话'));return {choices:[{message:{content:'{"fields":[]}'}}]}}
 });try{await runtime.enqueue('p',[{kind:'operation',id:'r'}]);await waitFor(()=>status==='failed');assert.equal(requests,2);assert.equal(drafts,2);assert.equal(activeCalls.size,0)}finally{runtime.close()}
});
