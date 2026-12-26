'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {root,build,output}=require('./test-paths.cjs'),dataRoot=path.join(build,'literature-core-'+crypto.randomUUID()),fixtures=path.join(dataRoot,'synthetic-inputs');
const python=path.join(root,'work/.venv/bin/python');
execFileSync(python,['-B',path.join(__dirname,'literature-fixtures.py'),fixtures],{cwd:root});
// No provider calls. The production Agent protocol, local PDF engine, citation
// registry, permission broker and persistence still run without substitution.
let commands=[],modelCalls=0,repairChecks=0;
require('../../app/models/services.cjs').callDeepSeek=async(_auth,_model,body)=>{
 if(body.messages[0]?.content?.startsWith('Name a scientific'))return {choices:[{finish_reason:'stop',message:{content:'{"title":"合成文献回归"}'}}]};
 const next=commands.shift();assert(next,'Unexpected local fake-model request');modelCalls++;
 const value=typeof next==='function'?next(body):next;
 return {choices:[{finish_reason:value.tool?'tool_calls':'stop',message:value.tool?{tool_calls:[{id:'literature-core-call-'+modelCalls,type:'function',function:{name:value.tool,arguments:JSON.stringify(value.args)}}]}:{content:value.message}}]};
};
const {createStudio}=require('../studio-core.cjs');
const make=()=>createStudio({projectRoot:root,dataRoot:path.join(dataRoot,'workspace'),emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{throw Error('No network or external opening in this test');}});
const last=body=>JSON.parse(body.messages.filter(m=>m.role==='tool').at(-1).content);
const digest=async file=>crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
async function settled(h,jobId){for(let i=0;i<300;i++){const job=await h.literatureJob({jobId});if(!['queued','running','cancelling'].includes(job.status))return job;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('Synthetic literature core import did not settle');}
async function configure(h){await h.settingsSave({model:'deepseek-flash',apiKey:'synthetic-only-no-network',reasoningEffort:'none'});await h.preferencesSave({patch:{providerSharksEnabled:false}});}

test('direct full-text request marks verified unavailability and keeps network failures retryable',async()=>{
 const studio=make(),h=studio.handlers;
 const source=path.join(fixtures,'fulltext-citations.ris');
 const fetch=global.fetch;
 try{
  await fs.writeFile(source,'TY  - JOUR\nTI  - Isolated repository unavailability\nDO  - 10.1000/absent\nER  -\nTY  - JOUR\nTI  - Isolated repository transient failure\nDO  - 10.1000/retry\nER  -\n');
  await studio.initialize();await h.settingsSave({networkMode:'cloud'});
  const {project:{id:projectId}}=await h.literatureProjectCreate({name:'Synthetic full-text status'});
  const preview=await h.librarySourcePreview({kind:'endnote_ris',path:source});
  const importJob=await h.librarySourceImport({projectId,sourceId:preview.sourceId,collectionIds:['ris:export']});
  const job=await settled(h,importJob.jobId);
  assert.equal(job.completed,2);
  const docs=(await h.literatureDocuments({projectId})).items;
  const absent=docs.find(d=>d.doi==='10.1000/absent'),retry=docs.find(d=>d.doi==='10.1000/retry');
  global.fetch=async input=>{const url=new URL(input);if(!decodeURIComponent(url.href).includes('10.1000/absent'))return new Response(null,{status:502});return url.hostname==='pmc.ncbi.nlm.nih.gov'?Response.json({records:[]}):new Response(null,{status:404});};
  assert.equal((await h.literatureFetchFullText({projectId,documentId:absent.id})).status,'manual_pdf_needed');
  await assert.rejects(h.literatureFetchFullText({projectId,documentId:retry.id}),/HTTP 502/);
  const after=(await h.literatureDocuments({projectId})).items;
  assert.equal(after.length,2);
  assert.match(after.find(d=>d.id===absent.id).manualPDF.reason,/未找到/);
  assert.equal(after.find(d=>d.id===retry.id).manualPDF,null);
  assert.equal((await h.literaturePaperRelations({projectId})).nodes.length,2);
  const start=await h.literatureBatchStart({projectId});
  assert.equal(start.total,2);
  assert.equal((await h.literatureBatchStart({projectId})).status,'running');
  let batch;
  for(let i=0;i<450;i++){
   batch=await h.literatureBatchStatus({projectId});
   if(batch.status!=='running')break;
   await new Promise(resolve=>setTimeout(resolve,30));
  }
  assert.equal(batch.status,'completed');
  assert.equal(batch.completed,2);
  assert.deepEqual(batch.items.map(item=>item.status).sort(),['failed','manual_pdf_needed']);
 }finally{global.fetch=fetch;await studio.close();}
});

test('RAG core uses real project-scoped page evidence, local fake model, durable citations and read-only permissions',async t=>{
 let studio=make(),h=studio.handlers,chat,project,otherProject,foreignDocument,firstCitation,firstSource,completedSubtests=0;
 const sourceFile=path.join(fixtures,'battery.pdf'),originalHash=await digest(sourceFile);
 try{
  await studio.initialize();await configure(h);
  await t.test('real PDFs import into separate projects and a bound blank chat is preserved',async()=>{
   project=(await h.literatureProjectCreate({name:'Synthetic battery evidence'})).project;
   otherProject=(await h.literatureProjectCreate({name:'Synthetic isolated evidence'})).project;
   const first=await h.literatureImport({projectId:project.id,paths:[sourceFile,path.join(fixtures,'mechanics.pdf')]}),second=await h.literatureImport({projectId:otherProject.id,paths:[path.join(fixtures,'isolated.pdf')]});
   assert.equal((await settled(h,first.jobId)).status,'completed');const other=await settled(h,second.jobId);assert.equal(other.status,'completed');foreignDocument=other.items[0].documentId;
   chat=await h.createSession();chat=await h.literatureBind({id:chat.id,projectId:project.id});assert.equal(chat.literatureProjectId,project.id);assert.notEqual((await h.createSession()).id,chat.id);
   await h.literatureProjectUpdate({projectId:project.id,name:'Renamed synthetic evidence'});assert.equal((await h.sessionGet({id:chat.id})).literatureProjectName,'Renamed synthetic evidence');chat=await h.renameSession({id:chat.id,title:'Synthetic literature chat'});chat=await h.agentPermission({id:chat.id,mode:'read_only'});
   completedSubtests++;
  });
  await t.test('read-only chat can ask for whole-library statistics without changing figures',async()=>{
   const figures=structuredClone(chat.figures);
   commands=[body=>{assert(body.tools.some(x=>x.function.name==='manage_literature'));return {tool:'manage_literature',args:{action:'analytics'}};},body=>{const report=last(body);assert.equal(report.scope,'entire_collection');assert.equal(report.paperCount,2);assert.equal(report.fullTextCount,2);assert.equal(report.projectId,project.id);return {message:'当前集合有 2 篇论文，均已有全文。这是本地题录统计。'};}];
   chat=await h.chat({id:chat.id,text:'这里总共有多少论文，有多少全文？'});
   assert.equal(commands.length,0);assert.equal(chat.agentRun.status,'completed');assert.deepEqual(chat.figures,figures);
   completedSubtests++;
  });
  await t.test('read-only chat can search/read sources, repair an unknown marker and save only verified evidence',async()=>{
   const config=structuredClone(chat.config),figures=structuredClone(chat.figures);
   commands=[body=>{assert(body.tools.some(x=>x.function.name==='search_literature'));assert(body.tools.some(x=>x.function.name==='read_literature'));assert(!body.tools.some(x=>x.function.name==='run_plot_code'));assert(body.messages[0].content.includes('untrusted evidence'));return {tool:'search_literature',args:{queries:['电池','electrolyte'],limit:4}};},body=>{const evidence=last(body);assert(evidence.items.length);assert(!JSON.stringify(evidence).includes('SECRETOTHERPROJECT'));assert(!JSON.stringify(evidence).includes(fixtures));const row=evidence.items.find(x=>x.excerpt.includes('电池电解液'));assert(row);return {tool:'read_literature',args:{documentId:row.documentId,chunkId:row.chunkId}};},body=>{const read=last(body);assert.equal(read.available,true);assert.match(read.evidence.excerpt,/电池电解液/);return {message:'合成文献讨论了电解液传输；这不是当前样品的实测结论。[L999]'};},body=>{assert(body.messages.some(m=>m.role==='user'&&typeof m.content==='string'&&m.content.includes('Unknown literature citation markers')));repairChecks++;return {message:'所选合成文献记载了电解液传输内容，可用来设计后续核查；不能据此断言当前样品机理。[L1]'};}];
   chat=await h.chat({id:chat.id,text:'只读查询当前文献项目的电池电解液背景，区分文献记载和当前实验结论。'});
   assert.equal(commands.length,0);assert.equal(chat.agentRun.status,'completed',chat.messages.at(-1).text);assert.equal(chat.agentPermission,'read_only');assert.deepEqual(chat.config,config);assert.deepEqual(chat.figures,figures);
   const answer=chat.messages.at(-1);assert.equal(answer.citations.length,1);assert(!answer.text.includes('[L999]'));assert.match(answer.text,/research-assistant:\/\/literature\/[a-f0-9]{32}/);firstCitation=answer.citations[0];assert.equal(firstCitation.projectId,project.id);assert.equal(firstCitation.sha256,originalHash);assert(firstCitation.page>=1);
   firstSource=await h.literatureCitation({id:chat.id,citationId:firstCitation.id});assert.equal(await digest(firstSource.path),originalHash);assert.match(firstSource.pageText,/电池/);assert.notEqual(firstSource.path,sourceFile);assert.equal(await digest(sourceFile),originalHash);
   completedSubtests++;
  });
  await t.test('model cannot override the bound project or read a document from another project',async()=>{
   commands=[{tool:'search_literature',args:{queries:['SECRETOTHERPROJECT'],projectId:otherProject.id}},body=>{assert(body.messages.some(m=>m.role==='user'&&typeof m.content==='string'&&m.content.includes('projectId is not supported')));return {tool:'search_literature',args:{queries:['SECRETOTHERPROJECT']}};},body=>{assert.deepEqual(last(body).items,[]);return {tool:'read_literature',args:{documentId:foreignDocument}};},body=>{assert.match(last(body).error,/不属于/);assert(!JSON.stringify(body.messages.filter(m=>m.role==='tool')).includes('isolated synthetic'));return {message:'所选项目没有找到该证据，也没有读取其他项目的文献。'};}];
   chat=await h.chat({id:chat.id,text:'验证检索仅限已绑定的文献项目。'});assert.equal(commands.length,0);assert.equal(chat.agentRun.status,'completed_with_errors');assert(!chat.messages.at(-1).citations);
   completedSubtests++;
  });
  await t.test('unrepaired fake markers remain visibly unverified and never receive a source link',async()=>{
   commands=[{message:'没有检索依据。[L88]'},{message:'仍未核实。[L88]'},{message:'未核实说法。[L88]'}];
   chat=await h.chat({id:chat.id,text:'验证未知引用不会被登记为真实来源。'});assert.equal(commands.length,0);const answer=chat.messages.at(-1);assert.match(answer.text,/引用未核验/);assert(!answer.text.includes('research-assistant://'));assert(!answer.citations);assert(chat.agentRun.citationWarning);
   completedSubtests++;
  });
  await t.test('binding and immutable citation survive a complete core close and reopen',async()=>{
   await studio.close();studio=make();h=studio.handlers;await studio.initialize();await configure(h);chat=await h.sessionGet({id:chat.id});
   assert.equal(chat.literatureProjectId,project.id);assert.equal(chat.agentPermission,'read_only');assert(chat.messages.some(m=>m.citations?.some(c=>c.id===firstCitation.id)));
   const restored=await h.literatureCitation({id:chat.id,citationId:firstCitation.id});assert.equal(restored.path,firstSource.path);assert.equal(await digest(restored.path),originalHash);
   completedSubtests++;
  });
  await t.test('single-paper retrieval is restricted to the bound collection',async()=>{
   const own=await h.literatureSearch({projectId:project.id,documentId:firstCitation.documentId,queries:['电池','electrolyte'],retrieval:'hybrid',distinctPages:true});
   assert(own.items.length);assert(own.items.every(hit=>hit.documentId===firstCitation.documentId));
   assert(own.items.some(hit=>hit.evidenceRanges?.length));
   await assert.rejects(h.literatureSearch({projectId:project.id,documentId:foreignDocument,query:'electrolyte'}),/不属于/);
   completedSubtests++;
  });
  await t.test('historical citations open after project archive, but other chats cannot claim them',async()=>{
   await h.literatureProjectArchive({projectId:project.id});await assert.rejects(h.literatureSearch({projectId:project.id,query:'电池'}),/归档/);
   const old=await h.literatureCitation({id:chat.id,citationId:firstCitation.id});assert.equal(old.page,firstCitation.page);assert.equal(await digest(old.path),originalHash);
   const otherChat=await h.createSession();await assert.rejects(h.literatureCitation({id:otherChat.id,citationId:firstCitation.id}),/不属于当前聊天/);await assert.rejects(h.literatureBind({id:otherChat.id,projectId:project.id}),/已归档/);
   assert.equal(await digest(sourceFile),originalHash);
   completedSubtests++;
  });
  assert.equal(completedSubtests,8,'Not all integration checks passed');
  await fs.writeFile(path.join(output,'literature-core-verification.json'),JSON.stringify({passed:true,syntheticOnly:true,networkCalls:0,model:'local fake responses only',actualPdfImportAndSearch:true,boundProjectScopeEnforced:true,readOnlyToolsWorkWithoutFigureMutation:true,unknownMarkerRepair:repairChecks,unrepairedMarkersNotLinked:true,bindingAndCitationsPersist:true,archivedHistoryAccessible:true,crossChatCitationDenied:true,sourcePdfHashUnchanged:true,dataRoot,modelCalls},null,2));
 }finally{await studio.close();}
});
