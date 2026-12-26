'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),build=path.join(root,'build','database-context-tests');
let requests=[],steps=[],hook;
require('../../app/models/services.cjs').callDeepSeek=async(_key,_model,body)=>{
 requests.push(structuredClone(body));
 if(hook){const fn=hook;hook=null;await fn();}
 const next=steps.shift(),step=typeof next==='function'?next(body):next;
 if(typeof step==='string'||!step)return {choices:[{finish_reason:'stop',message:{content:step||'Synthetic local test response, not a real model.'}}]};
 return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:'context-'+requests.length,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}}]};
};
const structure=(domain='battery')=>({schemaVersion:1,domain,role:'researcher',sampleId:'SIM',experimentalUnitId:'',replicateKind:'unknown',fields:domain==='battery'?{activeMass:3}: {exposedArea:2},steps:domain==='battery'?[{id:'s',type:'heat',values:{temperature:80,duration:30},observation:''}]:[]});
const payload=(name,domain='battery')=>({name,notes:'Explicit synthetic measured context only',status:'planned',entryType:'entry',experimentDate:'2026-11-10',researchLinks:[],structuredExperiment:structure(domain)});
test('database preview and prepared chat preserve selected context, units, reports and task snapshot without cross-project mixing',async()=>{
 await fs.mkdir(build,{recursive:true});const dir=await fs.mkdtemp(path.join(build,'database-context-')),oldFetch=global.fetch;let network=0;global.fetch=async()=>{network++;throw Error('No network')};
 const make=()=>require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit:()=>{},openPath:async()=>{},openExternal:async()=>{}});let studio=make();
 try{
  await studio.initialize();let h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  const project_id=(await h.notebookProjectCreate({name:'Context fixture'})).id,other=(await h.notebookProjectCreate({name:'Other project'})).id;
  let first=await h.notebookSave({project_id,payload:payload('Battery A')}),second=await h.notebookSave({project_id,payload:{...payload('Corrosion protocol','corrosion'),entryType:'protocol'}});
  const fixtureDir=path.join(dir,'pdf-fixtures');require('node:child_process').execFileSync(path.join(root,'work/.venv/bin/python'),['-B',path.join(__dirname,'literature-fixtures.py'),fixtureDir]);
  const literature=(await h.literatureProjectCreate({name:'Synthetic external reference'})).project;
  const job=await h.literatureImport({projectId:literature.id,paths:[path.join(fixtureDir,'battery.pdf')]});let completed;
  for(let i=0;i<200;i++){completed=await h.literatureJob({jobId:job.jobId});if(!['queued','running'].includes(completed.status))break;await new Promise(r=>setTimeout(r,20));}assert.equal(completed.status,'completed');
  const doc=(await h.literatureDocuments({projectId:literature.id})).items[0];
  first=await h.notebookSave({project_id,id:first.id,expected_revision:first.revision,payload:{researchLinks:[{kind:'literature',projectId:literature.id,documentId:doc.id,purpose:'method',note:'Synthetic external method reference, not measured data'}]}});
  second=await h.notebookSave({project_id,id:second.id,expected_revision:second.revision,payload:{researchLinks:[{kind:'literature',projectId:literature.id,documentId:doc.id,purpose:'comparison',note:'Same external paper, separate comparison relation'}]}});
  const unrelated=await h.notebookSave({project_id,payload:payload('Not selected')}),foreign=await h.notebookSave({project_id:other,payload:payload('Foreign')});
  const d=(await h.notebookDatabaseDemo({project_id})).dataset,dataset_id=d.id;
  let state=(await h.notebookDatabaseState({project_id})).datasets[0];
  await assert.rejects(h.notebookDatabaseSetLinks({project_id,dataset_id,record_ids:[foreign.id],expected_links_fingerprint:state.linksFingerprint}),/不属于|不存在/);
  const racing=await Promise.allSettled([h.notebookDatabaseSetLinks({project_id,dataset_id,record_ids:[first.id],expected_links_fingerprint:state.linksFingerprint}),h.notebookDatabaseSetLinks({project_id,dataset_id,record_ids:[second.id],expected_links_fingerprint:state.linksFingerprint})]);assert.equal(racing.filter(x=>x.status==='fulfilled').length,1,'Exactly one compare-and-set writer may use a fingerprint');
  state=(await h.notebookDatabaseState({project_id})).datasets[0];
  state=await h.notebookDatabaseSetLinks({project_id,dataset_id,record_ids:[first.id,second.id,unrelated.id],expected_links_fingerprint:state.linksFingerprint});assert.equal(state.linkedRecords.length,3);
  await assert.rejects(h.notebookDatabaseSetLinks({project_id,dataset_id,record_ids:[],expected_links_fingerprint:'stale'}),/改变/);
  const report=await h.notebookDatasetAnalyze({project_id,dataset_id,mode:'summary'}),params={project_id,dataset_id,record_ids:[first.id,second.id],analysis_ids:[report.analysisId]};
  const before=await h.notebookState({project_id}),preview=await h.notebookDatabaseContextPreview(params);assert.deepEqual(await h.notebookState({project_id}),before);assert.equal(requests.length,0);
  assert.equal(preview.snapshot.records.length,2);assert.equal(preview.snapshot.records.find(r=>r.id===first.id).literatureLinks[0].sourceType,'external_literature');assert.equal(preview.snapshot.records.find(r=>r.id===first.id).literatureLinks[0].purpose,'method');assert.equal(preview.snapshot.records.find(r=>r.id===second.id).literatureLinks[0].purpose,'comparison');assert.equal(preview.snapshot.project.id,project_id);assert.equal(preview.snapshot.analyses[0].origin,'computed');assert.equal(preview.snapshot.records.find(r=>r.id===first.id).structuredSchema.fields.find(f=>f.key==='activeMass').unit,'mg');assert.equal(preview.snapshot.records.find(r=>r.id===first.id).structuredSchema.operations[0].fields.find(f=>f.key==='temperature').unit,'°C');
  const prepared=await h.notebookDatabasePrepareChat({contextToken:preview.contextToken}),chat=prepared.session;assert(prepared.draft);assert.equal(chat.messages.length,0);assert.equal(chat.projectRootId,undefined);assert.equal(chat.literatureProjectId,undefined);assert.equal(chat.researchProjectId,project_id);assert.equal(chat.datasets.length,1);assert.equal(chat.databaseContextState,undefined);assert.deepEqual(chat.databaseContext.snapshot,preview.snapshot);assert.equal(chat.labRecords.records.length,2);assert.equal(requests.length,0);assert.equal((await h.notebookDatabasePrepareChat({contextToken:preview.contextToken})).session.id,chat.id);
  await assert.rejects(h.researchReadComputedReport({id:chat.id,analysis_id:'not-selected'}),/选择/);
  const context=await h.researchReadDatabaseContext({id:chat.id});assert.deepEqual(context.snapshot,preview.snapshot);
  await assert.rejects(h.researchReadRecord({id:chat.id,record_id:unrelated.id}),/不属于|不存在/);await assert.rejects(h.researchLoadRecordData({id:chat.id,record_ids:[unrelated.id]}),/选择/);
  const query=await h.researchQueryRecords({id:chat.id,includeProtocols:true});assert.deepEqual(new Set(query.records.map(r=>r.id)),new Set([first.id,second.id]));
  // A token cannot silently follow a concurrently changed record.
  const stale=await h.notebookDatabaseContextPreview(params);first=await h.notebookSave({project_id,id:first.id,expected_revision:first.revision,payload:{notes:'Changed before prepare'}});
  await assert.rejects(h.notebookDatabasePrepareChat({contextToken:stale.contextToken}),/改变/);
  // Prepare the new explicit state, reopen, then inspect the actual assembled
  // model request with a local service stub, never a network/model invocation.
  const current=await h.notebookDatabaseContextPreview(params),fresh=(await h.notebookDatabasePrepareChat({contextToken:current.contextToken})).session;
  await studio.close();studio=make();await studio.initialize();h=studio.handlers;assert.deepEqual((await h.sessionGet({id:fresh.id})).databaseContext.snapshot,current.snapshot);
  await h.settingsSave({networkMode:'cloud',apiKey:'offline-stub-not-a-real-key',model:'deepseek-flash'});
  requests=[];steps=[['read_database_context',{}],['read_computed_report',{analysis_id:report.analysisId}],['read_record',{record_id:first.id}]];
  hook=async()=>{first=await h.notebookSave({project_id,id:first.id,expected_revision:first.revision,payload:{notes:'Changed DURING run; must not enter frozen context'}})};
  const answer=await h.chat({id:fresh.id,text:'Use only the selected synthetic context.'});assert.equal(answer.agentRun.status,'completed');
  const encoded=JSON.stringify(requests);assert(encoded.includes(current.snapshot.fingerprint));assert(encoded.includes('mg'));assert(encoded.includes('°C'));assert(encoded.includes(report.analysisId));assert(encoded.includes('external_literature'));assert(encoded.includes(doc.id));assert(encoded.includes(second.id));assert(!encoded.includes('Changed DURING run'));assert(!encoded.includes(unrelated.id));assert(!encoded.includes(foreign.id));
  const count=requests.length;const rejected=await h.chat({id:fresh.id,text:'Try stale background'});assert.notEqual(rejected.agentRun.status,'completed');assert.equal(requests.length,count,'Stale reviewed context must fail before model request');
  // A mixed turn must retain acquisition outcomes and still verify the analysis.
  const fallback=global.fetch,doi='10.1000/synthetic';
  global.fetch=async url=>{
   const host=new URL(url).hostname;
   if(host==='api.crossref.org')return new URL(url).pathname==='/works'?Response.json({status:'ok',message:{items:[{DOI:doi,title:['Public test paper']}] }}):new Response(null,{status:404});
   if(host==='api.openalex.org')return new Response(null,{status:404});
   if(host==='pmc.ncbi.nlm.nih.gov')return Response.json({records:[]});
   return fallback(url);
  };
  const review=await h.notebookDatabaseContextPreview(params);
  const mixed=(await h.notebookDatabasePrepareChat({contextToken:review.contextToken})).session;
  await h.literatureBind({id:mixed.id,projectId:literature.id});
  const last=body=>JSON.parse(body.messages.findLast(m=>m.role==='tool').content);
  steps=[
   ['discover_papers',{query:'Public test paper',provider:'crossref'}],
   body=>['save_discovered_papers',{projectId:literature.id,candidateIds:[last(body).items[0].candidateId]}],
   body=>['fetch_open_full_text',{projectId:literature.id,documentIds:[last(body).items[0].documentId]}],
   body=>{assert.equal(last(body).items[0].status,'manual_pdf_needed');return ['search_literature',{queries:['电池','electrolyte'],limit:2}];},
   ['prepare_experiment',{title:'Independent synthetic replicate',objective:'Compare the recorded outcome with a control using separate specimens.',steps:['Inspect the same synthetic endpoint'],questions:[],conditions:[]}],
   body=>{assert.equal(last(body).status,'suggested');const prior=body.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content)).findLast(r=>r.items?.[0]?.citation);return 'Draft observation '+prior.items[0].citation;},
   body=>{
    assert.equal(body.response_format.type,'json_object');
    const evidence=JSON.parse(body.messages.at(-1).content);
    assert.equal(evidence.dataset.rows,review.snapshot.dataset.rows);
    const {marker,excerpt}=evidence.excerpts[0];
    return JSON.stringify({assessment:['Synthetic reviewed assessment.','Incorrect numeric claim: 999 observations.','See columnStats.'],
     columnStats:[{field:evidence.reports[0].fields[0].field,metric:'n'}],findings:[
     {marker,quote:excerpt.slice(0,100),claim:'Supported synthetic claim.'},
     {marker,quote:'Fabricated quote that never occurred in the local PDF.',claim:'Unsupported synthetic claim.'}
    ]});
   }
  ];
  const reviewed=await h.chat({id:mixed.id,text:'Save the public test paper, try its full text, and compare the local record with the existing indexed paper.'});
  assert.equal(reviewed.agentRun.jointEvidenceReview,'completed');
  const reviewedMessage=reviewed.messages.at(-1);
  assert.match(reviewedMessage.text,/Public test paper · 待补挂 PDF/);
  assert.match(reviewedMessage.text,/Supported synthetic claim/);
  assert.match(reviewedMessage.text,/有效数值格/);
  assert.doesNotMatch(reviewedMessage.text,/999 observations/);
  assert.doesNotMatch(reviewedMessage.text,/columnStats/);
  assert.doesNotMatch(reviewedMessage.text,/Unsupported synthetic claim/);
  assert.equal(reviewedMessage.citations.length,1);
  const located=await h.literatureCitation({id:mixed.id,citationId:reviewedMessage.citations[0].id});
  assert.equal(located.page,reviewedMessage.citations[0].page);
  assert(located.pageText.replace(/\s+/g,' ').includes(reviewedMessage.citations[0].highlightQuote));
  assert.match(reviewedMessage.text,/待审阅的下一步实验建议[\s\S]*Independent synthetic replicate/);
  const stored=await h.researchReadResult({project_id,resourceId:reviewedMessage.researchResultId});
  assert.equal(stored.analysis.proposals[0].title,'Independent synthetic replicate');
  assert.equal(stored.analysis.literatureSearches[0].projectId,literature.id);
  assert(stored.analysis.literatureSearches[0].hits.length);
  steps=[
   ['search_literature',{queries:['electrolyte'],limit:2}],
   ['search_literature',{documentId:doc.id,queries:['电解液','transport'],limit:2}],
   ['prepare_experiment',{title:'Unverified coating series',objective:'Use the coating inferred from the filename.',steps:['Use an invented sample']}],
   body=>'Compare with '+JSON.parse(body.messages.filter(m=>m.role==='tool').at(-2).content).items[0].citation,
   body=>{
    const evidence=JSON.parse(body.messages.at(-1).content);
    assert.equal(evidence.appAnswers.length,2);
    const {marker,excerpt}=evidence.excerpts[0];
    const field=evidence.reports[0].fields[0].field;
    return JSON.stringify({assessment:['Incorrect numeric claim: 999 observations.','能否逐行配对：不能。','数据未能按行一一对应。','能否判断谁更耐蚀：不能。','本回答没有核实行数和列数。'],
      columnStats:[{field,metric:'n'},{field,metric:'max'}],
      findings:[{marker,quote:excerpt.slice(0,100),claim:'Source comparison.'},{marker,quote:excerpt.slice(0,100),claim:'Another finding.'}]});
   }
  ];
  const comparison=await h.chat({id:mixed.id,text:'有几行几列，每列有几个数？两组数据能逐行配对吗？能排耐蚀性吗？用一条原文对照并给下一步实验建议。'});
  const compared=comparison.messages.at(-1);
  assert.equal(comparison.agentRun.jointEvidenceReview,'completed',compared.text);
  assert.match(compared.text,/能否逐行配对[\s\S]*无法把两组数据逐行配对/);
  assert.match(compared.text,/能否判断谁更耐蚀[\s\S]*不足以给出耐蚀性排序/);
  assert.equal(compared.text.match(/能否逐行配对/g).length,1);
  assert.equal(compared.text.match(/能否判断谁更耐蚀/g).length,1);
  assert.match(compared.text,/有效数值格/);
  assert.doesNotMatch(compared.text,/999|Unverified coating|invented sample|最大值|核实行数|Another finding|数据未能按行一一对应/);
  const comparisonRecord=await h.researchReadResult({project_id,resourceId:compared.researchResultId});
  assert.equal(comparisonRecord.analysis.proposals[0].title,'核对样品与对照后复测');
  assert.deepEqual(comparisonRecord.analysis.proposals[0].conditions,[]);
  assert.deepEqual(compared.literatureSearches.map(search=>[search.queries,search.documentId]),[[['electrolyte'],null],[['电解液','transport'],doc.id]]);
  assert(compared.literatureSearches[1].hits.every(hit=>hit.documentId===doc.id));
  steps=[
   ['search_literature',{queries:['electrolyte'],limit:2}],
   body=>'Candidate page '+last(body).items[0].citation,
   body=>{
    const evidence=JSON.parse(body.messages.at(-1).content);
    return JSON.stringify({assessment:[],columnStats:[{field:evidence.reports[0].fields[0].field,metric:'n'}],findings:[]});
   }
  ];
  const uncovered=await h.chat({id:mixed.id,text:'Tell me the local column count and whether the selected paper establishes this exact experimental outcome.'});
  assert.equal(uncovered.agentRun.jointEvidenceReview,'source_unconfirmed');
  assert.equal(uncovered.agentRun.failure.code,'LITERATURE_COVERAGE_UNCONFIRMED');
  assert(uncovered.agentRun.failure.candidatePages>0);
  assert.match(uncovered.messages.at(-1).text,/有效数值格/);
  assert.match(uncovered.messages.at(-1).text,/找到了候选文献页.*未确认/);
  assert.equal(uncovered.messages.at(-1).citations,undefined);
  const priorRequests=requests.length;
  steps=[
   body=>{
    assert(body.tools.some(t=>t.function.name==='analyze_data'));
    assert(!body.tools.some(t=>['prepare_experiment','run_plot_code'].includes(t.function.name)));
    return ['prepare_experiment',{title:'Unsupported fit',objective:'Premature interpretation',steps:['Repeat the test']}];
   },
   'The fitted coefficient is 999.'
  ];
  const missing=await h.chat({id:mixed.id,text:'Fit the selected dataset and report holdout error before preparing an experiment.'});
  assert.equal(missing.agentRun.status,'incomplete');
  assert.equal(missing.agentRun.failure.code,'LOCAL_FIT_MISSING');
  assert.match(missing.messages.at(-1).text,/没有生成所请求的本机拟合及留出验证报告/);
  assert.doesNotMatch(missing.messages.at(-1).text,/999/);
  assert.equal(missing.agentRun.researchProposals,undefined);
  assert.equal(requests.length,priorRequests+2);
  hook=()=>{throw Object.assign(Error('Synthetic connection reset'),{code:'NETWORK_ERROR'});};
  const failed=await h.chat({id:mixed.id,text:'Continue the comparison.'});
  assert.equal(failed.agentRun.failure.code,'NETWORK_ERROR');
  assert.match(failed.messages.at(-1).text,/未自动重试/);
  assert.equal(requests.length,priorRequests+3);
  await studio.close();studio=make();await studio.initialize();h=studio.handlers;
  const recovered=await h.sessionGet({id:mixed.id});
  assert.equal(recovered.agentRun.failure.code,'NETWORK_ERROR');
  assert.equal(recovered.messages.at(-2).text,'Continue the comparison.');
  assert(recovered.messages.some(m=>m.researchResultId===reviewedMessage.researchResultId));
  assert.deepEqual(recovered.messages.find(m=>m.id===compared.id).literatureSearches,compared.literatureSearches);
  await h.settingsSave({networkMode:'offline'});
  const offline=await h.chat({id:mixed.id,text:'Keep this request for later.'});
  assert.equal(offline.agentRun.failure.code,'OFFLINE_BLOCKED');
  assert.equal(offline.messages.at(-2).text,'Keep this request for later.');
  assert.equal(requests.length,priorRequests+3);
  assert.equal((await h.notebookDatasetPreview({project_id,dataset_id})).sha256,current.snapshot.dataset.sha256);
  const smallPath=path.join(dir,'small.csv');await fs.writeFile(smallPath,'time,value\n1,2\n2,5\n3,7\n4,10\n5,12\n');
  const small=(await h.notebookDatabaseImport({project_id,path:smallPath,record_ids:[second.id]})).dataset;
  const smallContext=await h.notebookDatabaseContextPreview({project_id,dataset_id:small.id,record_ids:[second.id],analysis_ids:[]});
  const smallChat=(await h.notebookDatabasePrepareChat({contextToken:smallContext.contextToken})).session;
  await h.settingsSave({networkMode:'cloud',model:'deepseek-flash',apiKey:'offline-stub-not-a-real-key'});
  steps=[
   ['analyze_data',{datasetId:smallChat.datasets[0].id,query:{method:'linear_fit',columns:['time','value']}}],
   body=>{assert(!body.tools.some(t=>t.function.name==='prepare_experiment'));return 'Not enough rows for requested validation.';}
  ];
  const insufficient=await h.chat({id:smallChat.id,text:'拟合 time 和 value，再算留出误差。'});
  assert.equal(insufficient.agentRun.status,'incomplete',insufficient.messages.at(-1).text);
  assert.match(insufficient.messages.at(-1).text,/已有描述性拟合.*无法验证留出误差/);
  const pdfPage=await h.literatureSource({projectId:literature.id,documentId:doc.id,page:1});
  const evidence={projectId:literature.id,documentId:doc.id,page:1,excerpt:pdfPage.pageText.trim().slice(0,105)};
  await assert.rejects(h.notebookAttachEvidence({project_id,id:second.id,expected_revision:second.revision,link:evidence}),/不可关联/);
  first=await h.notebookAttachEvidence({project_id,id:first.id,expected_revision:first.revision,link:evidence});
  const pinnedContext=await h.notebookDatabaseContextPreview(params);
  const pinned=(await h.notebookDatabasePrepareChat({contextToken:pinnedContext.contextToken})).session;
  assert.equal(pinned.literatureProjectId,undefined);
  steps=[
   body=>{
    const {verified_record_excerpts:excerpts,literature:boundLiterature}=JSON.parse(body.messages[1].content).workspace;
    assert.equal(excerpts.length,1);assert.equal(excerpts[0].page,1);
    assert.equal(boundLiterature,undefined);
    return 'Use the rechecked page '+excerpts[0].citation;
   },
   ()=>'{invalid JSON'
  ];
  const fallbackPage=await h.chat({id:pinned.id,text:'Cite the attached paper.'});
  assert.equal(fallbackPage.agentRun.failure.code,'LITERATURE_REVIEW_FAILED');
  assert.equal(fallbackPage.messages.at(-1).citations.length,1);
  assert.match(fallbackPage.messages.at(-1).text,/本机核验的原文页/);
  assert.equal((await h.literatureCitation({id:pinned.id,citationId:fallbackPage.messages.at(-1).citations[0].id})).page,1);
  // Unlink does not remove source/data/record; legacy readers must exclude it.
  state=(await h.notebookDatabaseState({project_id})).datasets[0];state=await h.notebookDatabaseSetLinks({project_id,dataset_id,record_ids:[second.id],expected_links_fingerprint:state.linksFingerprint});assert.equal(state.linkedRecords.length,1);assert.equal((await h.labRecordFiles({project_id,record_ids:[first.id]})).files.length,0);
  assert.equal((await h.notebookDatasetPreview({project_id,dataset_id})).sha256,current.snapshot.dataset.sha256);assert((await h.notebookState({project_id})).records.some(r=>r.id===first.id));
  await assert.rejects(h.notebookDatabaseContextPreview({...params,record_ids:[first.id]}),/关联/);assert.equal(network,0);
 }finally{await studio.close();global.fetch=oldFetch;await fs.rm(dir,{recursive:true,force:true});}
});

test('record chat names its linked folder and prepared chat exposes only the explicitly chosen member',async()=>{
 await fs.mkdir(build,{recursive:true});
 const dir=await fs.mkdtemp(path.join(build,'folder-context-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit(){},openPath(){},openExternal(){}});
 try{
  await studio.initialize();const h=studio.handlers;
  const project_id=(await h.notebookProjectCreate({name:'Folder scope fixture'})).id;
  const record=await h.notebookSave({project_id,payload:payload('Linked experiment')});
  const files=[];
  for(const [name,value] of [['chosen.csv',1],['sibling.csv',2]]){
   const filename=path.join(dir,name);await fs.writeFile(filename,'x,y\n0,'+value+'\n');
   files.push({path:filename,record_ids:[],folder:{name:'Measurements',key:'f'.repeat(64),relative:name}});
  }
  const batch=await h.notebookDatabaseImportBatch({project_id,files});assert.equal(batch.imported,2);
  const folder=(await h.notebookDatabaseState({project_id})).folders[0];
  const updated=await h.notebookDatabaseFolderLinks({project_id,folder_id:folder.id,expected_revision:folder.revision,record_ids:[record.id]});
  const recordChat=await h.notebookOpenChat({project_id,id:record.id});
  const entry=await h.researchReadRecord({id:recordChat.id,record_id:record.id});
  assert.deepEqual(entry.folderLinks,[{id:folder.id,revision:updated.revision,name:'Measurements',memberCount:2}]);
  await assert.rejects(h.researchLoadRecordData({id:recordChat.id,record_ids:[record.id]}),/选择要分析的文件/);
  const preview=await h.notebookDatabaseContextPreview({project_id,dataset_id:batch.results[0].dataset_id,record_ids:[record.id]});
  const {session}=await h.notebookDatabasePrepareChat({contextToken:preview.contextToken});
  const chosen=await h.researchReadRecord({id:session.id,record_id:record.id});
  assert.deepEqual(chosen.databaseLinks,[]);assert.deepEqual(chosen.folderLinks,preview.snapshot.folderLinks);
  assert.equal(chosen.folderLinks[0].relative,'chosen.csv');assert.equal(session.datasets.length,1);
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true});}
});

test('partial preparation failure is explicit, cannot send, and repeated token does not create more chats',async()=>{
 const snapshot={fingerprint:'fixture',project:{id:'p',revision:1,name:'Synthetic'},dataset:{id:'d',revision:1,title:'Synthetic data'},records:[],analyses:[],links:[]};
 const state={projects:[{id:'p',payload:{name:'Synthetic'}}],records:[{id:'d',revision:1,kind:'dataset',payload:{asset_id:'a'}}]};let created=0,saved=0;const sessions=[],handlers={};
 const api=require('../../app/research/research-workspace.cjs').install({handlers,lab:async(method)=>structuredClone(method==='structured_context'?snapshot:state),current:id=>sessions.find(s=>s.id===id),sessions:()=>sessions,activeCalls:new Map(),createSession:async()=>{const s={id:'s'+(++created),messages:[],agentRun:{}};sessions.push(s);return s},saveSessions:async()=>{saved++},publicSession:s=>structuredClone(s),loadLegacy:async()=>{throw Error('Synthetic load failure')}});
 const preview=await handlers.notebookDatabaseContextPreview({project_id:'p',dataset_id:'d',record_ids:[]});
 await assert.rejects(handlers.notebookDatabasePrepareChat({contextToken:preview.contextToken}),/已创建聊天 s1.*未完成/);
 await assert.rejects(handlers.notebookDatabasePrepareChat({contextToken:preview.contextToken}),/不会重复创建/);assert.equal(created,1);assert.equal(sessions[0].databaseContext.status,'failed');assert(saved>0);
 await assert.rejects(api.beginRun(sessions[0],'run'),/未发送模型/);assert.throws(()=>api.readDatabaseContext(sessions[0]),/未完成/);
});

test('a freeform notebook observation reaches a prepared dataset chat through its explicit experiment link',async()=>{
 await fs.mkdir(build,{recursive:true});
 const dir=await fs.mkdtemp(path.join(build,'freeform-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,dialog:async()=>({canceled:true}),emit(){},openPath(){},openExternal(){}});
 try {
  await studio.initialize();
  const h=studio.handlers;
  await h.settingsSave({networkMode:'offline'});
  const project_id=(await h.notebookProjectCreate({name:'Freeform notebook'})).id;
  const observation='After cooling the sample reached 0 °C. Duration was not recorded.';
  const record=await h.notebookSave({project_id,payload:{name:'Cooling',entryType:'entry',status:'planned',researchLinks:[],captureText:observation,notes:'Earlier note'}});
  const file=path.join(dir,'temperatures.csv');
  await fs.writeFile(file,'time_s,temperature_C\n0,5\n1,0\n');
  const imported=await h.notebookDatabaseImport({project_id,path:file,record_ids:[record.id]});
  assert.deepEqual(imported.linked_record_ids,[record.id]);
  const dataset_id=imported.dataset.id;
  const preview=await h.notebookDatabaseContextPreview({project_id,dataset_id,record_ids:[record.id],analysis_ids:[]});
  const {session}=await h.notebookDatabasePrepareChat({contextToken:preview.contextToken});
  const {snapshot}=await h.researchReadDatabaseContext({id:session.id});
  assert.equal(snapshot.dataset.id,dataset_id);
  assert.deepEqual(snapshot.records.map(item=>item.id),[record.id]);
  assert.equal(snapshot.records[0].notes,'Earlier note\n\n'+observation);
  assert.equal(snapshot.records[0].revision,record.revision);
  assert.equal(snapshot.fingerprint,preview.snapshot.fingerprint);
 } finally {
  await studio.close();
  await fs.rm(dir,{recursive:true,force:true});
 }
});
