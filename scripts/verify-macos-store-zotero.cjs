'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),build=path.join(root,'build','store');
const probe=path.join(build,'zotero-probe'),python=path.join(root,'runtime','darwin-arm64','python','bin','python3');
const {createStudio}=require('../shared/studio-core.cjs');
async function digest(file){return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');}
async function settled(h,jobId){
 for(let attempt=0;attempt<180;attempt++){
  const job=await h.literatureJob({jobId});
  if(!['queued','running','cancelling'].includes(job.status))return job;
  await new Promise(resolve=>setTimeout(resolve,80));
 }
 throw Error('Zotero job did not settle');
}
async function main(){
 const dir=await fs.mkdtemp(path.join(build,'zotero-validation-'));
 execFileSync(python,['-B',path.join(root,'shared/tests/literature-sources-fixtures.py'),dir],{
  stdio:'inherit',env:{...process.env,NEXO_ZOTERO_PROBE:probe}
 });
 const fixture=require(path.join(dir,'manifest.json')),capture=require(path.join(dir,'native-capture.json'));
 const original=path.dirname(fixture.database),paper=path.join(original,'storage','PDFGOOD1','paper.pdf');
 const sha=await digest(paper),dbBefore=await digest(fixture.database);
 const studio=createStudio({projectRoot:root,dataRoot:capture.root,storeBuild:true,
  emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();
  const h=studio.handlers,bootstrap=await h.bootstrap({});
  assert.equal(bootstrap.settings.networkMode,'offline');
  await assert.rejects(h.settingsSave({networkMode:'cloud'}),/确认第三方/);
  assert.equal((await h.settingsSave({networkMode:'cloud',cloudConsentVersion:1})).networkMode,'cloud');
  await h.settingsSave({networkMode:'offline'});
  const sourceNamespace='0123456789abcdef1234';
  await assert.rejects(h.librarySourcePreview({kind:'zotero',path:fixture.database,sourceNamespace}),/授权 Zotero/);
  const preview=await h.librarySourcePreview({kind:'zotero',path:capture.path,sourceNamespace});
  const projectId=(await h.literatureProjectCreate({name:'Synthetic store test'})).project.id;
  const one={sourceId:preview.sourceId,collectionIds:['collection:10'],projectId};
  const several={...one,collectionIds:['collection:10','collection:11','collection:20']};
  const single=await h.librarySourceItems(one),multi=await h.librarySourceItems(several);
  assert.equal(single.total,1);assert.equal(multi.total,4);
  assert(multi.items.some(item=>item.title==='Committed only in WAL'));
  const plan=await h.librarySourceAttachmentPlan(several);
  assert(plan.items.every(item=>item.parts[0]==='storage'&&!item.parts.includes('..')));
  const file=path.join(dir,'attachment-plan.json');await fs.writeFile(file,JSON.stringify(plan.items));
  const stagedAttachments=JSON.parse(execFileSync(probe,['stage',original,capture.root,file],{encoding:'utf8'}));
  assert.equal(stagedAttachments.length,2);
  const request={...several,stagedAttachments};
  const queued=await h.librarySourceImport(request);
  await h.librarySourceClose({sourceId:preview.sourceId});
  await fs.rm(path.dirname(capture.path),{recursive:true,force:true});
  const job=await settled(h,queued.jobId);
  assert.equal(job.status,'completed');
  assert.equal(job.items.filter(item=>item.status==='indexed').length,2);
  const source=await h.literatureSource({projectId,documentId:job.items.find(item=>item.status==='indexed').documentId});
  assert.equal(await digest(source.path),sha);
  for(const item of stagedAttachments)await assert.rejects(fs.access(item.path),{code:'ENOENT'});
  assert.equal(await digest(fixture.database),dbBefore);
  assert.equal(await digest(paper),sha);
  const report={...capture,selectedCollections:{single:single.total,multiple:multi.total},indexedPDFs:2,
   sourcePDFHashPreserved:true,unsafeOrMissingPDFsNotCopied:true,temporaryPDFsReleased:true,defaultOffline:true,
   bookmarkAfterRelaunch:'Requires signed App Sandbox GUI verification'};
  await fs.writeFile(path.join(dir,'result.json'),JSON.stringify(report,null,2)+'\n');
  console.log(path.join(dir,'result.json'));
 }finally{await studio.close();}
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
