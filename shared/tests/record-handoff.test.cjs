'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {query,notebookNotes}=require('../../app/research/project-query.cjs');
const {validateTool}=require('../../app/agent/agent-tools.cjs');
const {assertModeAllows}=require('../../app/agent/agent-permissions.cjs');
const {install}=require('../../app/research/research-workspace.cjs');

const record=(id,notes,extra={})=>({id,kind:'experiment',revision:3,project_id:'p',origin:'human',state:'confirmed',
 payload:{name:'涂层 '+id,notes,status:'complete',experimentDate:'2026-01-02',...extra}});
const state=records=>({projects:[{id:'p',payload:{name:'Synthetic'}}],project_id:'p',records});
const handoff=(db,handoff='overview',args={})=>query(db,{handoff,...args});

test('handoff uses the existing read-only tool and keeps the project, archive and procedure boundaries',()=>{
 const db=state([record('r','研发假设'),record('old','归档',{status:'archived'}),record('sop','流程',{entryType:'protocol'}),
  {...record('outside','研发假设'),project_id:'other'}, {...record('discard','撤回'),state:'rejected'},
  {kind:'extraction',project_id:'p',payload:{record_id:'r',record_revision:3,fields:['AI only']}}]);
 assertModeAllows('read_only','query_records',{handoff:'overview'});
 validateTool('query_records',{handoff:'overview',query:'研发'});
 assert.throws(()=>validateTool('query_records',{handoff:'overview',projectId:'other'}),/not supported/);
 assert.throws(()=>validateTool('query_records',{handoff:'actuate'}),/not supported/);
 assert.throws(()=>handoff(db,'actuate'),/类别/);
 assert.throws(()=>handoff({...db,project_id:null}),/研究项目/);
 const initial=structuredClone(db);
 assert.deepEqual(handoff(db).records.map(r=>r.id),['r']);
 assert.deepEqual(handoff(db,'overview',{includeArchived:true,includeProtocols:true}).records.map(r=>r.id).sort(),['old','r','sop']);
 assert.equal(handoff(db,'overview',{query:'AI only'}).total,0);
 assert.deepEqual(db,initial);
 assert.equal(query(db,{query:'研发'}).records[0].notes,'研发假设');
});

test('verbatim bilingual cues, late observations and specific batches survive a review without pooling',()=>{
 const raw=record('lab','背景'.repeat(4000)+'。研发阶段，假设涂层过薄。因为之前有异常，调整了间隙。仅适用于小试，禁止推广到量产。',{
  captureText:'来源为原始记录。反例来自复测，下一步复核。',captureAnalysis:{summary:'private machine inference'},
  structuredExperiment:{sampleId:'S1',experimentalUnitId:'U1',steps:[{type:'prepare',values:{batch:'L-03'}}]}});
 const production=record('line','Production batch, change under review.',{structuredExperiment:{sampleId:'S1',experimentalUnitId:'U2',
  steps:[{type:'prepare',values:{batch:'P-08'}},{type:'observe',observation:'The failure was not reproduced. Retest scheduled.'}]}});
 const db=state([raw,production]),all=handoff(db);
 assert.equal(all.total,2);
 const late=handoff(db,'overview',{query:'禁止推广'}).records[0].matches.find(m=>m.cues.includes('topic'));
 assert.ok(late.offset>8000&&late.quote.includes('禁止推广到量产'));
 for(const aspect of ['hypothesis','rationale','anomaly','adjustment','boundary','source','counterexample','verification','scope']){
  validateTool('query_records',{handoff:aspect});
  const result=handoff(db,aspect,{query:'涂层 L-03'});
  assert.deepEqual(result.records.map(r=>r.id),['lab']);
  const hit=result.records[0].matches.find(row=>row.cues.includes(aspect));
  assert.equal(hit.field,'notes');
  assert.ok(hit.offset>=8000);
  assert.equal(notebookNotes(raw.payload).slice(hit.offset,hit.offset+hit.quote.length),hit.quote);
 }
 assert.equal(handoff(db,'boundary').records[0].matches.find(m=>m.cues.includes('boundary')).quote,'仅适用于小试，禁止推广到量产。');
 const line=handoff(db,'counterexample',{query:'p-08'}).records[0];
 assert.deepEqual(line.batches,[{step:0,batch:'P-08'}]);
 assert.equal(line.experimentalUnitId,'U2');
 const location=line.matches.find(m=>m.cues.includes('counterexample'));
 assert.equal(location.field,'structuredExperiment.steps[1].observation');
 assert.match(location.quote,/not reproduced/);
 assert.equal(handoff(db,'verification',{query:'machine inference'}).total,0);
 assert(!JSON.stringify(all).includes('private machine inference'));
});

test('only permitted link metadata and the frozen revision enter the handoff, including draft and failure status',async()=>{
 const row=record('r','因为原始记录注明存在偏差，拟调整。',{researchLinks:[{kind:'literature',purpose:'contradicts',projectId:'papers',
  title:'private paper',page:2,documentId:'d',indexRevision:1,sha256:'1'.repeat(64),excerpt:'private quote'}]});
 const draft={...record('draft','验证计划',{status:'planned'}),origin:'ai',state:'draft'};
 const failed={...record('operation','',{outcome:'failed'}),kind:'operation'};
 const file={kind:'record_file',project_id:'p',payload:{record_id:'r',dataset_id:'d'},state:'confirmed',revision:1,id:'link'};
 const db=state([row,draft,failed,file,{...file,id:'pending',state:'draft'}]);
 const s={id:'chat',researchProjectId:'p',agentRun:{},messages:[]};
 const requests=[];
 const api=install({handlers:{},lab:async(method,args)=>{
  requests.push(method);assert.deepEqual(args,{project_id:'p'});return structuredClone(db);
 },cloudEvidenceAccess:async()=>[],current:()=>s,sessions:()=>[s]});
 await api.beginRun(s,'handoff');
 row.revision++;row.payload.notes='edited after snapshot';
 const reply=await api.query(s,{handoff:'source'},{forModel:true});
 assert.equal(reply.total,1);
 assert.equal(reply.records[0].revision,3);
 assert.equal(reply.records[0].sources.fileLinks,1);
 assert.equal(reply.records[0].sources.paperLinks,1);
 assert(!/private paper|private quote|edited after snapshot/.test(JSON.stringify(reply)));
 const ref=s.agentRun.researchEvidence.records[0];
 assert.equal(ref.id,'r');assert.equal(ref.revision,3);
 assert.equal(ref.sha256.length,64);
 const full=await api.read(s,{record_id:'r'},true);
 assert.equal(full.contentSHA256,ref.sha256);assert.equal(full.evidence[0].excerptWithheld,true);
 assert(!JSON.stringify(full).includes('private quote'));
 const review=await api.query(s,{handoff:'verification'},{forModel:true});
 assert.equal(review.records[0].state,'draft');assert.equal(review.records[0].status,'planned');
 const anomalies=await api.query(s,{handoff:'anomaly'});
 assert.equal(anomalies.records.find(r=>r.id==='operation').outcome,'failed');
 assert.deepEqual(requests,['state']);
 s.researchProjectId='other';
 await assert.rejects(api.query(s,{handoff:'overview'}),/范围已变化/);
});

test('frozen database selection cannot expand to other experiments in the same project',async()=>{
 const picked=record('chosen','假设来自小试'),other=record('hidden','secret batch');
 const snapshot={project:{id:'p'},dataset:{id:'d'},records:[{id:'chosen',revision:3}],analyses:[],fingerprint:'fixed'};
 const s={id:'local',agentRun:{},researchProjectId:'p',databaseContext:{snapshot,status:'ready',datasetBindings:[],selection:{record_ids:['chosen']}},
  databaseContextState:state([picked]),messages:[]};
 const api=install({handlers:{},lab:async method=>method==='structured_context'?structuredClone(snapshot):state([picked,other])});
 await api.beginRun(s,'locked');
 const result=await api.query(s,{handoff:'overview'},{forModel:true});
 assert.deepEqual(result.records.map(r=>r.id),['chosen']);
 assert.equal((await api.query(s,{handoff:'overview',query:'secret'})).total,0);
});

test('handoff pagination stays below the native tool limit with stable, non-overlapping pages',()=>{
 const db=state(Array.from({length:45},(_,i)=>record(String(i),'研发假设。因为异常而调整。仅限小试。反例待验证。来源为日志。',{
  structuredExperiment:{steps:Array.from({length:7},(_,n)=>({type:'prepare',values:{batch:n+'x'.repeat(500)}}))}})));
 const ids=[];let offset=0;
 do{
  const page=handoff(db,'overview',{limit:30,offset});
  assert(JSON.stringify(page).length<18000);
  assert.equal(page.total,45);
  assert(page.records.every(row=>row.moreBatches&&row.batches.every(b=>b.readFullBatch&&!b.batch)));
  ids.push(...page.records.map(row=>row.id));
  if(!page.has_more)break;
  assert.equal(page.next_offset,offset+page.records.length);assert(page.next_offset>offset);
  offset=page.next_offset;
 }while(offset<45);
 assert.equal(ids.length,45);assert.equal(new Set(ids).size,45);
});

test('all five handoff prompts suppress automatic discovery, explicit paper calls and forced literature review',async()=>{
 const {plan,skipsLiterature,allowsLiteratureTool}=require('../../app/agent/research-support.cjs');
 const {library}=require('../../app/agent/local-sources.cjs');
 const {needsPaperEvidence}=require('../../app/literature/joint-evidence-review.cjs');
 const prompts=['不查文献，不联网搜索。','不查文獻，不連網搜尋。','No literature or web searches.',
  '文献検索もウェブ検索も行わず、分析だけにとどめてください。','문헌이나 웹을 검색하지 마세요.'];
 for(const ending of prompts){
  const text='复核腐蚀机理，核对实验室原始数据和此前记录中的文献库名称。'+ending;
  assert.equal(skipsLiterature(text),true);
  assert.equal(plan(text,[{title:'corrosion'}]),undefined);
  assert.equal(needsPaperEvidence(text,true),false);
  assert.equal(await library({},text,{}),undefined);
  for(const name of ['discover_papers','fetch_open_full_text','gather_hypothesis_evidence','search_literature','read_literature','manage_literature'])
   assert.equal(allowsLiteratureTool(text,name),false,name);
  assert.equal(allowsLiteratureTool(text,'query_records'),true);
  assert.equal(allowsLiteratureTool(text,'read_record'),true);
 }
});

test('a ban on web access alone keeps local evidence search available without metadata enrichment',async()=>{
 const support=require('../../app/agent/research-support.cjs');
 for(const text of ['不要联网，查本地文献解释腐蚀机理','Explain the corrosion mechanism. No web searches.']){
  assert.equal(support.skipsLiterature(text),false);
  assert.equal(support.allowsLiteratureTool(text,'search_literature'),true);
  assert.equal(support.allowsLiteratureTool(text,'manage_literature',{action:'documents'}),true);
  assert.equal(support.allowsLiteratureTool(text,'manage_literature',{action:'enrich_metadata'}),false);
  assert.equal(support.allowsLiteratureTool(text,'discover_papers'),false);
  const request=support.plan(text,[{title:'corrosion'}]),calls=[];
  assert.equal(request.localOnly,true);
  const result=await support.collect({request,libraryId:'local',online:true,writable:true,signal:new AbortController().signal,
   invoke:async name=>{calls.push(name);return {items:[]};}});
  assert.deepEqual(calls,['search_literature']);assert.equal(result.search,'local_only');
 }
});
