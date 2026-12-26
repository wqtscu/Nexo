'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createDispatcher}=require('../../app/runtime/native-dispatch.cjs');
const gallery=require('../../app/figures/conversation-gallery.cjs');
const {guardedExecutor}=require('../../app/agent/agent-tools.cjs');
const support=require('../../app/agent/research-support.cjs');
const stem=require('../../app/workflows/stem-chat.cjs');

test('Dots and Tools are browseable during chat without granting other writes',async()=>{
 const queue=createDispatcher(),waiting=Promise.withResolvers();
 const task=queue.submit({method:'chat',params:{id:'a'}},()=>waiting.promise);
 try{
  for(const action of ['dotThread','dotCount','dots','progress','review']){
   assert.equal(await queue.submit({method:'researchSpace',params:{action}},()=>action),action);
  }
  assert.equal(await queue.submit({method:'marketList'},()=>42),42);
  await assert.rejects(queue.submit({method:'settingsSave'},()=>{}),/全局/);
  for(const action of ['delete','save','follow','recheck']){
   await assert.rejects(queue.submit({method:'researchSpace',params:{action}},()=>{}),/全局/);
  }
 }finally{waiting.resolve();await task;}
});

test('one action row and elapsed time per user request, folding only matching steps',()=>{
 const tool={role:'assistant',runId:'r',kind:'agent_tool',tool:'inspect_data',status:'completed'};
 const messages=[{role:'user',id:'u',createdAt:5},{...tool,id:'1'},{...tool,id:'2'},{...tool,id:'3',status:'failed',text:'bad'},
  {...tool,id:'4',status:'failed',text:'other'},{role:'assistant',runId:'r',id:'sheet',createdAt:30},
  {role:'user',id:'sup',kind:'agent_supplement',createdAt:70},{role:'assistant',runId:'r',id:'end',createdAt:1234},
  {role:'user',id:'next',createdAt:1500},{role:'assistant',id:'done',createdAt:2400,durationMs:777}];
 const projected=gallery.project(messages,[]);
 assert.deepEqual(projected.filter(m=>m.turnEnd).map(m=>[m.id,m.durationMs]),[['end',1229],['done',777]]);
 assert.equal(projected[1].repeatCount,2);
 assert.deepEqual(projected.filter(m=>m.foldedActivity).map(m=>m.id),['2']);
 assert.ok(!messages.some(m=>m.turnEnd||m.foldedActivity));
});

test('repeated reads use bounded same-turn results and invalidate after changes',async()=>{
 let calls=0,revision=1;
 const request=guardedExecutor(async()=>({n:++calls}),()=>revision);
 assert.equal((await request('inspect_data',{datasetId:'q',offset:0})).n,1);
 assert.equal((await request('inspect_data',{offset:0,datasetId:'q'})).reused,true);
 assert.equal((await request('inspect_data',{offset:50,datasetId:'q'})).n,2);
 revision++;
 assert.equal((await request('inspect_data',{datasetId:'q',offset:0})).n,3);
 await request('list_workspace',{});
 assert.equal((await request('inspect_data',{offset:0,datasetId:'q'})).n,5);
});

test('interpretation traces the same archived bytes and explicit dataset revision, never just a basename',()=>{
 const sha256='1'.repeat(64);
 const records=[
  {id:'a',kind:'asset',payload:{sha256,filename:'sheet.xlsx'}},
  {id:'d',kind:'dataset',revision:2,payload:{asset_id:'a',options:{sheet:'Bode'}}},
  {id:'e',kind:'experiment',state:'confirmed',revision:3,payload:{name:'A'}},
  {id:'f',kind:'data_folder',state:'confirmed',payload:{record_ids:['e'],members:{file:{id:'d',revision:1}}}},
  {id:'l',kind:'record_file',state:'confirmed',payload:{record_id:'e',dataset_id:'d'}}];
 const source={id:'q',origin:{sha256,sheet:'Bode',name:'sheet.xlsx'}};
 const match=()=>support.matchRecords({records},[source]);
 assert.deepEqual(match()[0].links.map(x=>x.via),['record_file']);
 records[3].payload.members.file.revision=2;
 assert.equal(match()[0].links.length,2);
 records[2].payload.status='archived';assert.deepEqual(match(),[]);
 records[2].payload.status='active';records[2].payload.entryType='protocol';assert.deepEqual(match(),[]);
 records[2].payload.entryType='entry';
 source.origin.sheet='unrelated';assert.deepEqual(match(),[]);
 source.origin.sheet='Bode';source.origin.sha256='2'.repeat(64);assert.deepEqual(match(),[]);
});

test('interpretation reads matched frozen experiment notes locally, without widening database scope',async()=>{
 const association={scope:'bound_project',records:[{record_id:'a',revision:3}]};
 const args={association,online:false,request:{terms:[]},signal:new AbortController().signal,
  invoke:async(name,params)=>{
   assert.equal(name,'read_record');assert.deepEqual(params,{record_id:'a',offset:0,limit:600});
   return {revision:3,notes:'Local experiment details',has_more:true};
  }};
 const local=await support.collect(args);
 assert.equal(local.association.records[0].notes,'Local experiment details');
 assert.ok(local.association.records[0].notesTruncated);
 const restricted=await support.collect({...args,association:{scope:'selected_database_only',records:[{record_id:'a',revision:3}]}});
 assert.equal(restricted.association.records[0].notes,undefined);
});

test('research support uses public terms, OA only for matches and verified pages for evidence',async()=>{
 const data=[{title:'secret-123 腐蚀速率',origin:{sheet:'Nyquist图'}}],query='从这些数据来看 能发现什么规律';
 for(const text of ['仅画趋势线','不要查文献，能看出什么规律','按原图调整配色'])assert.equal(support.plan(text,data),undefined);
 const request=support.plan(query,data),signal=new AbortController().signal,calls=[];
 const invoke=async(name,args)=>{
  calls.push(name);
  if(name==='discover_papers'){
   assert.equal(args.query,'corrosion electrochemical impedance spectroscopy');assert.ok(args.openAccessOnly);
   return {items:[{candidateId:'x',title:'Impacts on plants',doi:'10.1234/x'},{candidateId:'y',title:'Corrosion and impedance',doi:'10.1234/y'}]};
  }
  if(name==='save_discovered_papers'){
   assert.deepEqual(args.candidateIds,['y']);assert.equal(args.projectId,'new');return {items:[{documentId:'paper'}]};
  }
  if(name==='fetch_open_full_text')return {items:[{documentId:'paper',status:'indexed',pageCount:2}]};
  assert.equal(args.documentId,'paper');return {items:[{page:2,citation:'[L1]',excerpt:'Synthetic result'}]};
 };
 const args={request,signal,invoke,create:async()=>'new',online:true,writable:true,progress:()=>{}};
 const result=await support.collect(args);
 assert.deepEqual(calls,['discover_papers','save_discovered_papers','fetch_open_full_text','search_literature']);
 assert.equal(result.pages[0].page,2);
 calls.length=0;
 assert.equal((await support.collect({...args,online:false})).pages.length,0);
 assert.deepEqual(calls,[]);
 await support.collect({...args,writable:false});assert.deepEqual(calls,['discover_papers']);
 const failure=await support.collect({...args,invoke:async()=>{throw Error('not reachable')}});
 assert.deepEqual(failure.unavailable,['europepmc','crossref']);assert.deepEqual(failure.pages,[]);
});

test('STEM corrections distinguish projected direction, individual reflections and raw-pixel coloring',()=>{
 assert.deepEqual(stem.intent('这个数据的原子取向其实只有一个'),{display:'principal'});
 assert.deepEqual(stem.intent('识别暗原子列并列出全部反射'),{display:'reflections',polarity:'dark'});
 assert.deepEqual(stem.intent('我的意思是在原始的STEM上染色 不是在识别出来的原子点上染色'),{display:'gold'});
 assert.equal(stem.intent('如何做原子的取向识别'),undefined);
 assert.equal(stem.plan({messages:[]},[],'把原图染色'),undefined);
});

test('cycling style evolves across sessions after confirmation without new uploaded references',async()=>{
 const settings={},handlers={},s={id:'initial',figures:[]};
 const memory=require('../../app/workspace/user-memory.cjs').install({handlers,activeCalls:new Map(),current:()=>s,
  getSettings:()=>settings,saveSettings:async()=>{}});
 const version=(id,line,color)=>({id,config:{plot_type:'cycling',style:{line_pt:line,palette_colors:[color],
  legend_labels:['sample 3'],xlim:[1,50]}}});
 const revision=async(session,figure,v)=>{
  figure.config=v.config;figure.artifact=v;figure.versions.push(v);
  await memory.observe([s,session]);
 };
 const first={id:'f1',versions:[]};s.figures.push(first);
 memory.start([s]);
 await revision(s,first,version('a',1,'#884400'));
 await handlers.rememberFigureStyle({id:s.id,figureId:first.id});
 const other={id:'f2',versions:[]},next={id:'second',figures:[other]};
 await revision(next,other,version('b',2,'#123456'));
 await revision(next,other,version('c',3,'#123456'));
 const defaults=()=>require('../../app/figures/plot-skills.cjs').defaults(settings,next,'cycling');
 assert.equal(defaults().line_pt,3);
 assert.deepEqual(defaults().palette_colors,['#884400']);
 assert.equal(settings.plotStyleMemory[0].style.legend_labels,undefined);
 assert.equal(settings.plotStyleMemory[0].style.xlim,undefined);
 await revision(next,other,version('d',3,'#003388'));
 assert.deepEqual(defaults().palette_colors,['#003388']);
 assert.equal(settings.plotStyleMemory.length,1);
 await revision(next,other,{...version('e',5,'#333333'),skipStyleLearning:true});
 assert.equal(defaults().line_pt,3);
});
