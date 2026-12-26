'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
let steps=[],requests=[],hook;
require('../../app/models/services.cjs').callDeepSeek=async(_key,_model,body)=>{
 requests.push(structuredClone(body));if(hook){const call=hook;hook=null;await call()}
 const next=steps.shift(),step=typeof next==='function'?next(body):next;
 return {choices:[{finish_reason:step?'tool_calls':'stop',message:step?{tool_calls:[{id:'context-'+requests.length,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'已读取当前任务的实验条件；这是一条离线模拟回答。'}}]};
};

test('record browsing recognizes explicit page size and separates protocols from archived records',()=>{
 const {scope,readsTail}=require('../../app/research/record-browse.cjs');
 assert.deepEqual(scope('当前选中的实验，一页放一条。给我第二页那条。'),{offset:1,limit:1,includeArchived:false,includeProtocols:false});
 assert.deepEqual(scope('把归档记录藏起来，列出本次关联中目前可见的实验，不含方案模板。'),{includeArchived:false,includeProtocols:false});
 assert.deepEqual(scope('我要对照历史记录，展示本批关联的旧记录但别把 SOP 混进试验。'),{includeArchived:true,includeProtocols:false});
 assert.deepEqual(scope('把关联的实验与规程都列出来，我要复核方法版本。'),{includeArchived:false,includeProtocols:true});
 assert.equal(scope('按名称搜索目前所选实验中的北侧冷测，并列出结果。'),null);
 assert(readsTail('帮我看长日志的最后几行，那里写的是重新灌注还是复位？'));
 assert(!readsTail('看看最后生成的图，图例再小一点。'));
});

test('a record chat gives the agent the observed sample identifier and archived data hash after a normal batch import',async t=>{
 const dir=await fs.mkdtemp(path.join(build,'field-evidence-chat-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,emit:()=>{},
  dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 t.after(async()=>{await studio.close();await fs.rm(dir,{recursive:true,force:true});});
 await studio.initialize();
 const h=studio.handlers,project_id=(await h.notebookProjectCreate({name:'Synthetic field study'})).id;
 await h.settingsSave({apiKey:'offline-stub-not-a-key',model:'deepseek-flash'});
 const record=await h.notebookSave({project_id,payload:{name:'现场记录',notes:'样品编号：LAB-007，实测出现裂纹。',
  researchLinks:[],status:'running'}});
 const file=path.join(dir,'wrong-LAB-999.csv');
 await fs.writeFile(file,'sample_id,signal\nLAB-007,2\nLAB-007,3\n');
 const batch=await h.notebookDatabaseImportBatch({project_id,files:[{path:file}]});
 assert.equal(batch.imported,1,JSON.stringify(batch.results));
 const chat=await h.notebookOpenChat({project_id,id:record.id});
 const proof=chat.experimentContext.databaseLinks[0].matchEvidence;
 assert.equal(proof.value,'LAB-007');
 assert.equal(proof.sourceSHA256,require('node:crypto').createHash('sha256').update(await fs.readFile(file)).digest('hex'));
 steps=[['read_record',{record_id:record.id}],['load_record_data',{record_ids:[record.id]}],body=>{
  const loaded=JSON.parse(body.messages.findLast(m=>m.role==='tool').content);
  assert.equal(loaded.loaded_dataset_ids?.length,1);
  return ['analyze_data',{datasetId:loaded.loaded_dataset_ids[0],query:{method:'summary',columns:['signal']}}];
 }];requests=[];
 const final=await h.chat({id:chat.id,text:'读取这条现场记录，核对关联的原始文件，计算 signal 列的均值。'});
 assert.equal(final.agentRun.status,'completed');
 const initial=JSON.parse(requests[0].messages[1].content).workspace;
 assert.deepEqual(initial.experiment.databaseLinks[0].matchEvidence,proof);
 const read=JSON.parse(requests.at(-1).messages.find(m=>m.role==='tool').content);
 assert.deepEqual(read.databaseLinks[0].matchEvidence,proof);
 const [computation]=final.agentRun.hypothesisComputations;
 assert.equal(computation.sourceDataset.sha256,proof.sourceSHA256);
 assert.equal(computation.fieldObservation.recordId,record.id);
 assert.deepEqual(computation.fieldObservation.matchEvidence,proof);
 assert.equal(computation.sources[0].steps[0].groups[0].fields[0].mean,2.5);
});

test('workspace inspection cannot bypass a frozen selection or read another project',async()=>{
 const dir=await fs.mkdtemp(path.join(build,'frozen-inspection-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;
  await h.settingsSave({apiKey:'offline-stub-not-a-key',model:'deepseek-flash'});
  const project_id=(await h.notebookProjectCreate({name:'Selected test project'})).id;
  const foreignId=(await h.notebookProjectCreate({name:'Other test project'})).id;
  const fields=(notes)=>({name:'Shared experiment title',notes,status:'running',experimentDate:'2026-11-07',researchLinks:[]});
  const selected=await h.notebookSave({project_id,payload:fields('SELECTED-FROZEN-311')});
  const unselected=await h.notebookSave({project_id,payload:fields('OUTSIDE-SNAPSHOT-219')});
  await h.notebookSave({project_id:foreignId,payload:fields('OUTSIDE-PROJECT-448')});
  const file=path.join(dir,'sample.csv');await fs.writeFile(file,'Temperature,Signal\n20,2\n24,3\n');
  const {dataset}=await h.notebookDatabaseImport({project_id,path:file,record_ids:[selected.id,unselected.id]});
  const preview=await h.notebookDatabaseContextPreview({project_id,dataset_id:dataset.id,record_ids:[selected.id]});
  const {session}=await h.notebookDatabasePrepareChat({contextToken:preview.contextToken});
  steps=[['inspect_research_workspace',{}],['inspect_research_workspace',{projectId:foreignId}],['inspect_research_workspace',{recordId:unselected.id}]];requests=[];
  const chat=await h.chat({id:session.id,text:'检查本次选中的冻结实验。'});
  const tools=requests.at(-1).messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
  assert.equal(tools.length,3);assert.equal(tools[0].records.length,2);
  assert.match(JSON.stringify(tools[0]),/SELECTED-FROZEN-311/);
  assert.match(tools[1].error,/不属于/);assert.match(tools[2].error,/不在本轮/);
  assert.doesNotMatch(JSON.stringify(requests),/OUTSIDE-SNAPSHOT-219|OUTSIDE-PROJECT-448/);
  assert.equal(chat.messages.findLast(m=>m.kind==='agent').researchWorkspaceScope,'frozen');
  const datasetId=session.datasetId||session.datasets[0].id;
  steps=[['propose_data_processing',{title:'探索别的清洗',evidence:'已选表格',benefit:'额外比较',limitations:'仅探索',tool:'analyze_data',arguments:{datasetId}}],
   ['analyze_data',{datasetId,query:{method:'summary',columns:['Signal']}}]];
  requests=[];
  const checked=await h.chat({id:session.id,text:'只读核对 Signal 这个字段的均值。'});
  assert(!requests[0].tools.some(tool=>tool.function.name==='propose_data_processing'));
  const responseTools=requests.at(-1).messages.filter(row=>row.role==='tool').map(row=>JSON.parse(row.content));
  assert(requests.some(body=>body.messages.some(row=>row.role==='user'&&String(row.content).includes('Tool unavailable in the current request: propose_data_processing'))));
  assert.equal(responseTools.length,1);
  assert.equal(responseTools[0].sources[0].steps[0].groups[0].fields[0].mean,2.5);
  assert.equal(checked.pendingApproval,undefined);
  assert.equal(checked.processingSuggestions?.length||0,0);
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true});}
});

test('each run refreshes conditions, freezes reads during concurrent edits, and preserves historical evidence after restart',async()=>{
 requests=[];
 const dir=await fs.mkdtemp(path.join(build,'research-run-')),make=()=>require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});let studio=make();
 try{
  await studio.initialize();let h=studio.handlers;await h.settingsSave({apiKey:'offline-stub-not-a-key',model:'deepseek-flash'});
  const project_id=(await h.notebookProjectCreate({name:'Task context fixture'})).id;
  let r=await h.notebookSave({project_id,payload:{name:'Temperature experiment',notes:'Temperature 20 C',status:'running',experimentDate:'2026-11-07',researchLinks:[]}});
  let chat=await h.notebookOpenChat({project_id,id:r.id});
  r=await h.notebookSave({project_id,id:r.id,expected_revision:1,payload:{notes:'Temperature 30 C\n'+'Long notes '.repeat(900)+'Final observation: A.'}});
  hook=async()=>{r=await h.notebookSave({project_id,id:r.id,expected_revision:2,payload:{notes:'Temperature 40 C; changed during running analysis'}})};
  steps=[['query_records',{query:'Temperature'}],['read_record',{record_id:r.id,offset:9000,limit:12000}]];
  chat=await h.chat({id:chat.id,text:'读取实验条件和最后一段观察'});assert.equal(chat.agentRun.status,'completed');
  assert(JSON.stringify(requests[0]).includes('Temperature 30 C'),'initial prompt must refresh old chat context');
  const toolText=requests.flatMap(b=>b.messages||[]).filter(m=>m.role==='tool').map(m=>m.content).join('\n');assert(toolText.includes('Final observation: A.'));assert(!toolText.includes('changed during running analysis'));
  const first=chat.messages.find(m=>m.kind==='agent'&&m.role==='assistant');assert.equal(first.researchEvidence.records[0].revision,2);assert(first.researchEvidence.records[0].sha256);
  steps=[['read_record',{record_id:r.id}],['prepare_experiment',{title:'Verify the temperature',objective:'Compare controlled temperature conditions',steps:['Check instrument temperature log'],conditions:[],questions:['Actual temperature is unverified']}]];requests=[];
  chat=await h.chat({id:chat.id,text:'条件更新后重新读取'});assert.equal(chat.agentRun.status,'completed');
  assert(JSON.stringify(requests[0]).includes('Temperature 40 C'));const final=chat.messages.filter(m=>m.kind==='agent'&&m.role==='assistant').at(-1);assert.equal(final.researchEvidence.records[0].revision,3);assert.notEqual(first.researchEvidence.records[0].sha256,final.researchEvidence.records[0].sha256);
  await studio.close();studio=make();await studio.initialize();h=studio.handlers;const saved=await h.sessionGet({id:chat.id});assert.deepEqual(saved.messages.find(m=>m.id===first.id).researchEvidence,first.researchEvidence);
  const resultLinks=(await h.researchRecordResults({project_id,record_id:r.id})).resources;assert.equal(resultLinks.length,2);assert.deepEqual(resultLinks.map(x=>x.recordRevision).sort(),[2,3]);
  const history=await h.researchRecordVersion({project_id,record_id:r.id,revision:2,sha256:first.researchEvidence.records[0].sha256});assert(history.notes.includes('Temperature 30 C'));
  await assert.rejects(h.researchRecordVersion({project_id,record_id:r.id,revision:2,sha256:'incorrect'}),/指纹/);
  const plannedResult=resultLinks.find(x=>x.recordRevision===3),planned=await h.researchReadResult({project_id,resourceId:plannedResult.id});
  const proposal=planned.analysis.proposals[0];assert.equal(proposal.researchEvidence.records[0].revision,3);
  const args={project_id,resourceId:plannedResult.id,proposalId:proposal.id};
  let [draft,parallel]=await Promise.all([h.notebookAdoptProposal(args),h.notebookAdoptProposal(args)]);assert.equal(parallel.id,draft.id);assert.equal(parallel.reused,true);assert.equal(draft.state,'draft');assert.equal(draft.origin,'ai');assert.equal(draft.payload.status,'planned');assert.equal(draft.payload.experimentDate,'');assert(draft.payload.proposalSource.adoptedAt);assert.deepEqual(draft.payload.researchLinks,[]);
  assert.equal((await h.notebookAdoptProposal(args)).id,draft.id,'repeated adoption must not duplicate experiments');
  draft=await h.notebookSave({project_id,id:draft.id,expected_revision:1,payload:{notes:'Edited plan; no experiment performed'}});assert.equal(draft.state,'draft','autosave cannot approve a proposal');
  await assert.rejects(h.notebookSave({project_id,id:draft.id,expected_revision:2,payload:{status:'complete'}}),/先审核/);
  await assert.rejects(h.notebookConfirmDraft({project_id,id:draft.id,expected_revision:1}),/版本冲突/);
  draft=await h.notebookConfirmDraft({project_id,id:draft.id,expected_revision:2});assert.equal(draft.state,'confirmed');assert.equal(draft.payload.status,'planned');assert.equal(draft.payload.proposalSource.recordEvidence.records[0].revision,3);
  await assert.rejects(h.notebookAdoptProposal({...args,proposalId:'invented'}),/不存在/);
  await assert.rejects(h.researchOpenResource({project_id,resourceId:plannedResult.id}),/分析记录/);
  const originalResult=resultLinks.find(x=>x.recordRevision===2);assert.equal((await h.researchBacklinks({project_id,kind:'result',id:originalResult.id})).records[0].contextRevision,2);
  await h.deleteSession({id:chat.id});const trash=(await h.bootstrap()).trash;await h.purgeTrash({ids:trash.filter(x=>x.title==='Temperature experiment').map(x=>x.id),confirmed:true});
  await studio.close();studio=make();await studio.initialize();h=studio.handlers;const archived=await h.researchReadResult({project_id,resourceId:originalResult.id});assert.equal(archived.analysis.researchEvidence.records[0].revision,2);assert.equal(archived.analysis.reviewStatus,'unreviewed');assert(archived.analysis.text.includes('离线模拟'));
  const other=(await h.notebookProjectCreate({name:'Other scope'})).id,otherChat=await h.researchCreateChat({project_id:other});await assert.rejects(h.researchReadRecord({id:otherChat.id,record_id:r.id}),/不属于/);
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true})}
});
