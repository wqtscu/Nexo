'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');const {root,build}=require('./test-paths.cjs');
const {query}=require('../../app/research/project-query.cjs');
test('multiword search prioritizes explicit record links within the project',()=>{
 const make=(id,name,notes,project_id='p',status='confirmed')=>({id,kind:'experiment',project_id,payload:{name,notes,status}});
 const state={project_id:'p',records:[
  make('linked','剂量试跑','同一批次'),
  make('hit','匹配空白','吸附条件；humidity was matched with a blank.'),
  make('other','吸附空白','humidity blank','other'),
  make('archived','吸附空白','humidity blank','p','archived')
 ]};
 for(const term of ['吸附 空白','humidity blank']){
  const result=query(state,{query:term},['linked','other','archived']).records;
  assert.deepEqual(result.map(r=>r.id),['linked','hit']);
  assert.equal(result[0].match,'explicit_link');
 }
 assert.deepEqual(query(state,{query:'totally unmatched',limit:1},['linked']).records.map(r=>r.id),['linked']);
});
let queue=[];require('../../app/models/services.cjs').callDeepSeek=async()=>{const c=queue.shift();return {choices:[{finish_reason:c?'tool_calls':'stop',message:c?{tool_calls:[{id:'record'+Math.random(),type:'function',function:{name:c[0],arguments:JSON.stringify(c[1])}}]}:{content:'已检查真实记录。'}}]}};
test('project conversation queries and loads only explicit links; isolation and idempotency',async()=>{
 const dir=path.join(build,'record-query-qa');await fs.rm(dir,{recursive:true,force:true});const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});
 try{await studio.initialize();const h=studio.handlers;await h.settingsSave({apiKey:'isolated-mock-key',model:'deepseek-flash'});const p=await h.labRecord({kind:'project',payload:{name:'Project query QA'}}),other=await h.labRecord({kind:'project',payload:{name:'Unrelated project'}});const r=await h.labRecord({project_id:p.id,kind:'operation',payload:{name:'循环记录',notes:'模拟记录，温度25℃，未记录湿度'}}),r2=await h.labRecord({project_id:other.id,kind:'operation',payload:{name:'Do not disclose',notes:'Isolation sentinel'}});const pending=await h.labStageFile({project_id:p.id,path:path.join(root,'resources/samples/binder_cycling.csv')});await h.labImportCommit({project_id:p.id,token:pending.token,record_id:r.id,description:'公开数据示例'});
 let s=await h.labOpenCanvas({project_id:p.id});assert.equal(s.datasets.length,0);queue=[['query_records',{query:'循环',limit:5}]];s=await h.chat({id:s.id,text:'查询这个项目的循环记录'});assert(!s.messages.at(-1).error);assert.equal(s.datasets.length,0);
 queue=[['load_record_data',{record_ids:[r.id]}]];s=await h.chat({id:s.id,text:'加载这条循环记录的关联文件'});assert(!s.messages.at(-1).error,s.messages.at(-1).text);assert.equal(s.datasets.length,1);assert.equal(s.labRecords.records[0].record_id,r.id);const sid=s.datasets[0].id;
 queue=[['load_record_data',{record_ids:[r.id]}]];s=await h.chat({id:s.id,text:'再次检查同一条记录的数据'});assert.equal(s.datasets.length,1);assert.equal(s.datasets[0].id,sid);
 queue=[['load_record_data',{record_ids:[r2.id]}]];s=await h.chat({id:s.id,text:'加载另一条记录'});assert.equal(s.datasets.length,1);assert(!s.labRecords.records.some(x=>x.record_id===r2.id));
 const state=await h.labState({project_id:p.id});const q=require('../../app/research/project-query.cjs').query({...state,project_id:p.id},{query:'循环'});assert.equal(q.records.length,1);assert.equal(q.records[0].files.length,1);assert(!JSON.stringify(q).includes(dir));assert(!JSON.stringify(q).includes('Isolation sentinel'));assert.throws(()=>require('../../app/research/project-query.cjs').query(state,{limit:100}),/无效/);
 }finally{studio.close()}
});
