'use strict';
// Run with the candidate's own Node. Only isolated synthetic data is used.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const sourceRoot=path.resolve(__dirname,'..'),version=require('../package.json').version;
const app=path.resolve(process.argv[2]||path.join(sourceRoot,'build','v'+version,'portable','Nexo.app'));
if(require('node:fs').existsSync(path.join(app,'Contents/Resources/core/app/workflows/cli.cjs'))){
 process.argv[2]=app;
 require('./verify-workflow-release.cjs');
 return;
}
const core=path.join(app,'Contents/Resources/voltfigure-core'),dataRoot=path.join(sourceRoot,'build','v'+version,'relocated','data-'+Date.now());
const python=path.join(core,'runtime/darwin-arm64/python/bin/python3'),checks=[];
async function tree(dir,base=dir,result={}){for(const entry of await fs.readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name),name=path.relative(base,file);if(entry.isSymbolicLink())result[name]='link:'+await fs.readlink(file);else if(entry.isDirectory())await tree(file,base,result);else if(entry.isFile())result[name]=crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')}return result;}
async function main(){
 assert.equal(await fs.realpath(process.execPath),await fs.realpath(path.join(core,'runtime/darwin-arm64/node/bin/node')),'Use the portable app own Node to run this script');
 assert.equal(await fs.stat(path.join(app,'Contents/Resources/data-root.txt')).then(()=>true,()=>false),false,'Verify the pristine portable candidate, not the customized installation');
 const before=await tree(core);await fs.mkdir(dataRoot,{recursive:true});
 process.env.PATH=path.join(core,'runtime/darwin-arm64/node/bin')+':'+path.join(core,'runtime/darwin-arm64/python/bin')+':/usr/bin:/bin:/usr/sbin:/sbin';delete process.env.PYTHONPATH;delete process.env.PYTHONHOME;delete process.env.VIRTUAL_ENV;
 process.env.VOLTF_PYTHON=python;process.env.VOLTF_NATIVE_DATA=dataRoot;process.env.VOLTF_ROOT=core;process.env.VOLTF_PORTABLE_SENTINEL='synthetic-test-only';
 const input=path.join(dataRoot,'synthetic-input');await fs.mkdir(input);
 const csv=path.join(input,'synthetic.csv'),metadata=path.join(input,'synthetic.metadata.json');
 await fs.writeFile(csv,'x,y\n1,2\n2,5\n3,4\n4,7\n5,6\n');
 await fs.writeFile(metadata,JSON.stringify({id:'portable_synthetic',kind:'table',title:'Portable synthetic fixture',source:'Generated solely for local runtime verification',license:'Synthetic test fixture',warnings:[]}));
 const platform=require(path.join(core,'app/runtime/platform.cjs')),paths=platform.resolveRuntimePaths({projectRoot:core}),plan=await platform.workerLaunch({paths,dataRoot});
 assert.equal(await fs.realpath(plan.command),await fs.realpath(python));
 const worker=require(path.join(core,'app/runtime/worker-client.cjs'));
 const inspected=await worker.runWorker(plan,{action:'inspect',path:csv,metadata});assert.equal(inspected.rows,5);checks.push('real packaged Python inspect');
 const studio=require(path.join(core,'shared/studio-core.cjs')).createStudio({projectRoot:core,dataRoot,emit:()=>{},dialog:async()=>({canceled:false,filePaths:[input]}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});
  let s=await h.createSession();s=await h.agentGrantFolder({id:s.id});
  const imported=await h.importFiles({id:s.id,rootId:s.agentFolders[0].id,files:[{path:'synthetic.csv'}]});assert.equal(imported.complete,true,JSON.stringify(imported));const dataset=imported.results[0].dataset;
  const native=await h.plotBatch({id:s.id,plots:[{dataset_id:dataset.id,plot_type:'scatter',mapping:{x:'x',y:['y']},figure_title:'Portable native plot'}]});
  assert((await fs.stat(native.session.artifact.png)).size>1000);checks.push('real native plot render');
  const canary=path.join(dataRoot,'outside-canary.txt');await fs.writeFile(canary,'protected synthetic canary');
  const code=`import socket,subprocess,os\nfrom pathlib import Path\nassert 'VOLTF_PORTABLE_SENTINEL' not in os.environ\ntry:\n    Path(${JSON.stringify(canary)}).read_text()\nexcept PermissionError:\n    pass\nelse:\n    raise AssertionError('outside read permitted')\ntry:\n    socket.socket().connect(('127.0.0.1',9))\nexcept PermissionError:\n    pass\nelse:\n    raise AssertionError('network permitted')\ntry:\n    subprocess.run(['/bin/echo','forbidden'],check=True)\nexcept PermissionError:\n    pass\nelse:\n    raise AssertionError('subprocess permitted')\ndf=data[${JSON.stringify(dataset.id)}]\nfig,ax=plt.subplots(figsize=(5,3))\nax.plot(df['x'],df['y'],marker='o')\nax.set(xlabel='Synthetic x',ylabel='Synthetic y',title='Portable isolated Python')\n`;
  const custom=await h.runPlotCode({id:s.id,datasetIds:[dataset.id],title:'Portable isolated code',code});assert.equal(custom.session.config.plot_type,'custom');
  assert.equal(await fs.readFile(canary,'utf8'),'protected synthetic canary');checks.push('real OS sandbox code render; external read/network/process/env denied');
  const exported=await worker.runWorker(plan,{action:'bundle',artifact:custom.session.artifact.out,target:path.join(dataRoot,'export'),formats:['png','svg','pdf','pptx']});assert(exported.path);checks.push('reproducible project export PNG/SVG/PDF/PPTX');
  for(const ext of ['png','svg','pdf','pptx'])assert((await fs.stat(path.join(custom.session.artifact.out,'figure.'+ext))).size>0);
  const pdf=path.join(custom.session.artifact.out,'figure.pdf'),pdfBytes=await fs.readFile(pdf),pdfHash=crypto.createHash('sha256').update(pdfBytes).digest('hex');
  const literatureCapabilities=(await h.literatureProjects({})).capabilities;
  const parserSource=await fs.readFile(path.join(sourceRoot,'backend/literature_pdf.py'),'utf8');
  const expectedParser=[...parserSource.matchAll(/^PARSER\s*=\s*'([^']+)'/gm)].at(-1)?.[1];
  assert(expectedParser,'Current parser identity must be explicit');
  assert.equal(literatureCapabilities.parser,expectedParser,'The portable candidate must contain the current structured parser');
  const project=(await h.literatureProjectCreate({name:'Portable synthetic literature'})).project;
  async function finishJob(created){const jobId=created.jobId||created.id,deadline=Date.now()+45000;let job;do{job=await h.literatureJob({jobId});if(!['queued','running','cancelling'].includes(job.status))break;await new Promise(resolve=>setTimeout(resolve,120));}while(Date.now()<deadline);assert.equal(job.status,'completed',JSON.stringify(job));assert.equal(job.failed,0);return job;}
  await finishJob(await h.literatureImport({projectId:project.id,paths:[pdf]}));
  const search=await h.literatureSearch({projectId:project.id,query:'Portable Synthetic',limit:5});assert(search.items.length>0,'Packaged PDF text must be searchable');
  const hit=search.items[0],source=await h.literatureSource({projectId:project.id,documentId:hit.documentId,chunkId:hit.chunkId});assert.equal(source.page,1);assert.equal(crypto.createHash('sha256').update(await fs.readFile(source.path)).digest('hex'),pdfHash);
  assert.equal(source.document.parser,literatureCapabilities.parser);assert(hit.indexRevision);assert.equal(source.indexRevision,hit.indexRevision);assert.equal(source.chunk.indexRevision,hit.indexRevision);assert(Array.isArray(source.chunk.rawRanges));
  const bound=await h.literatureBind({id:s.id,projectId:project.id});assert.equal(bound.literatureProjectId,project.id);checks.push('real packaged '+expectedParser+' + SQLite import, keyword search, exact revision/PDF source, and per-chat binding');
  const ris=path.join(input,'portable-synthetic.ris');await fs.writeFile(ris,'TY  - JOUR\nTI  - Portable synthetic citation\nAU  - Synthetic, Fixture\nPY  - 2026\nL1  - '+require('node:url').pathToFileURL(pdf).href+'\nER  -\n');const risBefore=await fs.readFile(ris);
  const preview=await h.librarySourcePreview({kind:'endnote_ris',path:ris,attachmentsRoot:path.dirname(pdf)});assert.equal(preview.readOnly,true);const collectionIds=preview.collections.map(c=>c.id);
  const sourceItems=await h.librarySourceItems({sourceId:preview.sourceId,collectionIds,includeChildren:true});assert.equal(sourceItems.total,1);assert.equal(sourceItems.items[0].pdfCount,1);
  const sourceJob=await h.librarySourceImport({sourceId:preview.sourceId,projectId:project.id,collectionIds,includeChildren:true});await h.librarySourceClose({sourceId:preview.sourceId});await finishJob(sourceJob);
  assert.deepEqual(await fs.readFile(ris),risBefore);assert.deepEqual(await fs.readFile(pdf),pdfBytes);checks.push('real packaged RIS connector reads attachments without changing original RIS/PDF');
  await h.literatureProjectArchive({projectId:project.id});const archived=await h.literatureSource({projectId:project.id,documentId:hit.documentId,chunkId:hit.chunkId,indexRevision:hit.indexRevision,includeArchived:true});assert.equal(archived.path,source.path);assert.equal(archived.indexRevision,hit.indexRevision);assert.equal(archived.chunk.text,source.chunk.text);await h.literatureProjectArchive({projectId:project.id,archived:false});checks.push('archived project retains exact cited PDF/index revision and can be restored');
  await studio.close();assert.deepEqual(await tree(core),before,'Core bundle changed while running');checks.push('all bundle source/runtime hashes unchanged');
  const report={version,app,dataRoot,node:process.execPath,python,checks,passed:checks.length,literatureParser:literatureCapabilities.parser,indexRevision:hit.indexRevision,science:'synthetic five-row table only',networkMode:'offline',modelCalls:0,credentialsUsed:false,GUIValidated:false,cleanDeviceValidated:false,officialRuntimes:true,nativeArtifact:native.session.artifact.out,customArtifact:custom.session.artifact.out,export:exported.path};
  const receipt=process.argv.indexOf('--report');
  const reportPath=receipt<0?path.join(sourceRoot,'outputs','v'+version,'portable-relocated-verification.json'):path.resolve(process.argv[receipt+1]);
  await fs.writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({passed:checks.length,report:reportPath,dataRoot},null,2));
 }finally{await studio.close();delete process.env.VOLTF_PORTABLE_SENTINEL}
}
main().catch(error=>{console.error(error.stack||error.message);process.exitCode=1});
