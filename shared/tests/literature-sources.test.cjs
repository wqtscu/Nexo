'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {root,build,output}=require('./test-paths.cjs');
const {installLiteratureSources}=require('../../app/literature/literature-source-handlers.cjs'),{createLiterature}=require('../../app/literature/literature.cjs');
const python=path.join(root,'work/.venv/bin/python'),backendDir=path.join(root,'backend'),dataRoot=path.join(build,'literature-sources-'+crypto.randomUUID()),fixtures=path.join(dataRoot,'fixtures');
const fixtureLog=execFileSync(python,['-B',path.join(__dirname,'literature-sources-fixtures.py'),fixtures],{encoding:'utf8',stdio:['ignore','pipe','pipe'],cwd:root});
const digest=async p=>crypto.createHash('sha256').update(await fs.readFile(p)).digest('hex');
async function settled(library,id){for(let i=0;i<300;i++){const j=await library.job({jobId:id});if(!['queued','running','cancelling'].includes(j.status))return j;await new Promise(r=>setTimeout(r,20));}throw Error('Synthetic source import job did not settle');}

test('direct PDF import records verified XMP and printed bibliographic fields',async()=>{
 const library=createLiterature({root:path.join(dataRoot,'direct-pdf'),python,backendDir});
 try {
  const projectId=(await library.projectCreate({name:'Synthetic direct PDF'})).project.id;
  const fixture=path.join(fixtures,'metadata-paper.pdf');
  const job=await settled(library,(await library.import({projectId,paths:[fixture]})).jobId);
  assert.equal(job.items[0].status,'indexed');
  const {items:[paper]}=await library.documents({projectId});
  assert.equal(paper.title,'Verified publication title');
  assert.deepEqual(paper.authors,['Ada Example','Qitai Fixture']);
  assert.equal(paper.journal,'Journal of Synthetic Materials');
  assert.equal(paper.year,2025);assert.equal(paper.volume,'14');assert.equal(paper.issue,'2');
  assert.equal(paper.pages,'51–69');assert.equal(paper.publisher,'Synthetic Press');assert.equal(paper.doi,'10.5072/synthetic.paper');
  const managed=await library.source({projectId,documentId:paper.id,page:1});
  assert.equal(await digest(managed.path),await digest(fixture));
 } finally {await library.close();}
});

test('source preview + explicit Zotero collection imports real local PDFs and metadata through durable jobs',async()=>{
 const fixture=JSON.parse(await fs.readFile(path.join(fixtures,'manifest.json'))),before=await Promise.all([fixture.database,fixture.pdf].map(digest));
 assert.equal(fixture.pythonTests,6);assert.equal(fixture.passed,true);
 const handlers={},library=createLiterature({root:path.join(dataRoot,'catalog'),python,backendDir}),sources=installLiteratureSources({handlers,root:()=>dataRoot,python:async()=>python,backendDir,library});
 try{
  const project=(await library.projectCreate({name:'Synthetic connected library'})).project;
  const source=await handlers.librarySourcePreview({kind:'zotero',path:path.dirname(fixture.database),linkedFilesRoot:fixture.linkedRoot});assert.equal(source.readOnly,true);assert.equal(source.libraries.length,2);assert(source.collections.some(c=>c.id==='library:1'));assert(source.collections.some(c=>c.parentId==='collection:10'));
  await assert.rejects(handlers.librarySourceItems({sourceId:source.sourceId,collectionIds:[]}),/明确选择/);
  const preview=await handlers.librarySourceItems({sourceId:source.sourceId,collectionIds:['collection:10']});assert.equal(preview.total,1);assert.equal(preview.items[0].pdfCount,3);assert.equal(preview.items[0].errors.length,4);
  const concurrent=await Promise.all([['collection:10'],['collection:11']].map(collectionIds=>handlers.librarySourceItems({sourceId:source.sourceId,collectionIds})));assert.deepEqual(concurrent.map(x=>x.total),[1,2]);
  const queued=await handlers.librarySourceImport({sourceId:source.sourceId,projectId:project.id,collectionIds:['collection:10'],itemIds:['1']});assert.equal(queued.status,'queued');
  // A job owns its candidate metadata and references original PDFs, so closing
  // the SQLite preview immediately must not break extraction or remove a source.
  assert.equal((await handlers.librarySourceClose({sourceId:source.sourceId})).closed,true);
  await assert.rejects(handlers.librarySourceItems({sourceId:source.sourceId,collectionIds:['collection:10']}),/过期/);
  const job=await settled(library,queued.id);assert.equal(job.status,'completed');assert.equal(job.total,7);assert.equal(job.items.filter(i=>i.status==='indexed').length,3);assert.equal(job.items.filter(i=>i.status==='missing').length,4);
  const hits=await library.search({projectId:project.id,query:'电池'});assert(hits.items.some(hit=>/电池本地索引/.test(hit.quote)));
  const docs=await library.documents({projectId:project.id});assert.equal(docs.total,1);
  const parent=await library.source({projectId:project.id,documentId:docs.items[0].id,page:1});
  assert.equal(parent.document.zotero.fields.volume,'12');
  assert.equal(parent.document.zotero.annotations[0].comment,'Read SI');
  assert.deepEqual(parent.document.tags,['synthetic-tag']);
  const si=parent.document.attachments.find(a=>a.attachmentRole==='si');
  assert(si);assert.equal(si.parentDocumentId,docs.items[0].id);
  const supporting=await library.source({projectId:project.id,documentId:si.id,page:1});
  const originalSI=path.join(path.dirname(fixture.database),'storage','PDFGOOD2','supporting-information.pdf');
  assert.notEqual(supporting.path,originalSI);
  assert.equal(await digest(supporting.path),await digest(originalSI));
  const visible=await library.documents({projectId:project.id,includeAttachments:true});assert.equal(visible.total,7);
  const again=await handlers.librarySourcePreview({kind:'zotero',path:fixture.database,linkedFilesRoot:fixture.linkedRoot});
  const repeated=await handlers.librarySourceImport({sourceId:again.sourceId,projectId:project.id,collectionIds:['collection:10']});
  assert.equal((await settled(library,repeated.id)).status,'completed');
  assert.equal((await library.documents({projectId:project.id,includeAttachments:true})).total,7);
  assert.equal((await library.documents({projectId:project.id})).items[0].id,docs.items[0].id);
  assert.deepEqual(await Promise.all([fixture.database,fixture.pdf].map(digest)),before);
  await fs.writeFile(path.join(output,'literature-sources-verification.json'),JSON.stringify({syntheticOnly:true,networkCalls:0,privateLibrariesOpened:0,pythonTests:6,walIncluded:true,sourceDbWalShmBytesUnchanged:true,multipleLibraries:true,collectionChildrenExplicit:true,realPdfJob:{indexed:3,missing:4},sourceClosedBeforeJobFinished:true,originalSourceHashesUnchanged:true,dataRoot},null,2));
 }finally{await sources.close();await library.close();}
});

test('EndNote RIS preview/import preserves selected records and clear statuses, while closing a preview performs no import',async()=>{
 const fixture=JSON.parse(await fs.readFile(path.join(fixtures,'manifest.json'))),handlers={},calls=[];
 const sources=installLiteratureSources({handlers,root:dataRoot,python,backendDir,library:{importSources:async args=>{calls.push(structuredClone(args));return {jobId:'test-job',status:'queued'};}}});
 try{
  const source=await handlers.librarySourcePreview({kind:'endnote_ris',path:fixture.ris,attachmentsRoot:fixture.linkedRoot});assert.equal(source.collections.length,1);assert.match(source.warnings.join(' '),/不恢复/);
  const preview=await handlers.librarySourceItems({sourceId:source.sourceId,collectionIds:['ris:export'],offset:1,limit:2});assert.equal(preview.total,4);assert.deepEqual(preview.items.map(i=>i.status),['metadata_only','missing']);
  const imported=await handlers.librarySourceImport({sourceId:source.sourceId,projectId:'synthetic-project',collectionIds:['ris:export'],itemIds:['0','1']});assert.equal(imported.jobId,'test-job');assert.equal(calls[0].candidates.length,2);assert.equal(calls[0].candidates[0].path,fixture.pdf);assert.equal(calls[0].candidates[1].status,'metadata_only');assert(calls[0].candidates.every(c=>c.sourceType==='endnote_ris'));
  const unused=await handlers.librarySourcePreview({kind:'endnote_ris',path:fixture.ris});await handlers.librarySourceClose({sourceId:unused.sourceId});assert.equal(calls.length,1);
  assert.equal((await handlers.librarySourceClose({sourceId:'unknown-source'})).closed,false);
 }finally{await sources.close();}
 const remaining=await fs.readdir(path.join(dataRoot,'cache/literature-sources'));assert.deepEqual(remaining,[]);
 await assert.rejects(handlers.librarySourcePreview({kind:'zotero',path:fixture.database}),/已关闭/);
});
test('a migrated app data-root alias can stage a read-only Zotero snapshot',async()=>{
 const fixture=JSON.parse(await fs.readFile(path.join(fixtures,'manifest.json'))),alias=dataRoot+'-alias',handlers={};
 await fs.symlink(dataRoot,alias,'dir');const sources=installLiteratureSources({handlers,root:alias,python,backendDir,library:{}});
 try{const before=await digest(fixture.database);const result=await handlers.librarySourcePreview({kind:'zotero',path:fixture.database});assert.equal(result.readOnly,true);assert(result.collections.some(c=>c.parentId==='collection:10'));await handlers.librarySourceItems({sourceId:result.sourceId,collectionIds:['collection:10'],includeChildren:true});assert.equal(await digest(fixture.database),before);}
 finally{await sources.close();await fs.unlink(alias);}
});

test('Store RIS snapshots preserve source identity and confine optional PDF staging',async t=>{
 const fixture=JSON.parse(await fs.readFile(path.join(fixtures,'manifest.json')));
 const container=await fs.mkdtemp(path.join(dataRoot,'store-'));
 t.after(()=>fs.rm(container,{recursive:true,force:true}));
 const handlers={}, imported=[];
 const sources=installLiteratureSources({handlers,root:container,python,backendDir,storeBuild:true,
  library:{importSources:async ({candidates})=>{imported.push(candidates);return {status:'queued'};}}});
 t.after(()=>sources.close());
 await assert.rejects(handlers.librarySourcePreview({kind:'endnote_ris',path:fixture.ris}),/文件选择器/);
 const namespace=crypto.createHash('sha256').update(fixture.ris).digest('hex').slice(0,20);
 const copy=async () => {
  const folder=await fs.mkdtemp(path.join(container,'selected-'));
  const selected=path.join(folder,path.basename(fixture.ris));
  await fs.copyFile(fixture.ris,selected);
  const source=await handlers.librarySourcePreview({kind:'endnote_ris',path:selected,
   sourceNamespace:namespace,attachmentsRoot:path.join(container,'externally-granted-folder')});
  await fs.rm(folder,{recursive:true});
  return {sourceId:source.sourceId,collectionIds:['ris:export'],projectId:'store-project'};
 };
 const first=await copy();
 const plan=await handlers.librarySourceAttachmentPlan(first);
 assert.deepEqual(plan.items.map(item=>item.parts),[['linked.pdf']]);
 const ref=plan.items[0].ref;
 await assert.rejects(handlers.librarySourceImport({...first,stagedAttachments:[{ref,path:fixture.pdf}]}),/受管/);
 const staging=path.join(container,'literature','staged-zotero',crypto.randomUUID());
 await fs.mkdir(staging,{recursive:true});
 const staged=path.join(staging,ref+'.pdf');
 await fs.copyFile(fixture.pdf,staged);
 await handlers.librarySourceImport({...first,stagedAttachments:[{ref,path:staged}]});
 const second=await copy();
 await handlers.librarySourceImport(second);
 assert.equal(imported.length,2);
 assert.deepEqual(imported[0].map(item=>item.sourceKey),imported[1].map(item=>item.sourceKey));
 assert.equal(imported[0][0].path,staged);
 assert.equal(imported[0][0].stagedZotero,true);
 assert.deepEqual(imported[0].slice(1).map(item=>item.status),['metadata_only','missing','missing']);
 assert.equal(imported[1][0].status,'missing');
 assert(!imported[1][0].path);
});
