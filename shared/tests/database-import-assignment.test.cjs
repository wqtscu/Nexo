'use strict';
// No studio initialization, user workspace, GUI, permission prompts or network.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const execute=promisify(execFile),root=path.resolve(__dirname,'../..');
const install=lab=>{const handlers={};require('../../app/notebook/notebook-handlers.cjs').install({handlers,lab});return handlers};
async function fixture(t){
 const parent=path.join(root,'build','database-import-tests');
 await fs.mkdir(parent,{recursive:true});
 const dir=await fs.mkdtemp(path.join(parent,'research-import-node-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const python=path.join(root,'work/.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
 const lab=async(method,params={})=>{
  const {stdout}=await execute(python,['-B','-c','import sys,json;sys.path.insert(0,sys.argv[1]);from lab_store import run;print(json.dumps(run(json.loads(sys.argv[2])),ensure_ascii=False,allow_nan=False))',path.join(root,'backend'),JSON.stringify({root:path.join(dir,'lab'),method,params})],{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},maxBuffer:1024*1024});
  return JSON.parse(stdout);
 };
 return {dir,lab,h:install(lab)};
}

test('batch freezes per-file choices, continues on failure and preserves exact project assignment',async()=>{
 const calls=[],files=[{path:'/chosen/a.csv',record_ids:['a','b']},{path:'/chosen/bad.csv',record_ids:[]},{path:'/chosen/other.csv',project_id:'other',record_ids:['foreign'],options:{sheet:'chosen'}}];
 const h=install(async(method,p)=>{
  calls.push({method,p});
  if(p.path==='/chosen/a.csv'){files[2].project_id='changed';files[2].record_ids=[];await Promise.resolve();}
  if(p.path==='/chosen/bad.csv')throw Error('Synthetic parse failure');
  return {dataset:{id:p.path},reused:p.project_id==='other',linked_record_ids:p.record_ids};
 });
 const result=await h.notebookDatabaseImportBatch({project_id:'default',files});
 assert.deepEqual(calls.map(c=>c.method),['structured_import','structured_import','structured_import']);
 assert.deepEqual(calls[2].p,{project_id:'other',path:'/chosen/other.csv',record_ids:['foreign'],options:{sheet:'chosen'}});
 assert.deepEqual(result,{results:[
  {index:0,path:'/chosen/a.csv',project_id:'default',status:'imported',dataset_id:'/chosen/a.csv',linked_record_ids:['a','b']},
  {index:1,path:'/chosen/bad.csv',project_id:'default',status:'error',error:'Synthetic parse failure',retryable:true},
  {index:2,path:'/chosen/other.csv',project_id:'other',status:'reused',dataset_id:'/chosen/other.csv',linked_record_ids:['foreign']}
 ],imported:1,reused:1,failed:1});
});

test('batch bounds input and distinguishes automatic matching from explicitly deferred records',async()=>{
 const calls=[],h=install(async(method,p)=>{calls.push({method,p});return {dataset:{id:'d'},reused:false,linked_record_ids:[]}});
 for(const files of [undefined,null,{},[],Array.from({length:201},()=>({path:'/a',record_ids:[]}))]){
  await assert.rejects(h.notebookDatabaseImportBatch({project_id:'p',files}),/1–200/);
 }
 const out=await h.notebookDatabaseImportBatch({files:[null,{path:'/a',project_id:'p'},{path:'/b',record_ids:[]},
  {path:'/c',project_id:'p',record_ids:[]},{path:'/d',project_id:'p',record_ids:null}]});
 assert.equal(out.failed,3);assert.equal(out.imported,2);
 assert.deepEqual(calls,[{method:'structured_import',p:{project_id:'p',path:'/a'}},
  {method:'structured_import',p:{project_id:'p',path:'/c',record_ids:[]}}]);
});

test('lost reply is reported honestly and retry uses same atomic import arguments',async()=>{
 let calls=0;const h=install(async(_method,p)=>{calls++;if(calls===1)throw Error('Worker response lost');return {dataset:{id:'committed-before-reply-was-lost'},reused:true,linked_record_ids:p.record_ids}});
 const selected={project_id:'p',files:[{path:'/chosen.csv',record_ids:['r']}]};
 const first=await h.notebookDatabaseImportBatch(selected);assert.equal(first.results[0].status,'error');assert.equal(first.failed,1);
 const retry=await h.notebookDatabaseImportBatch(selected);assert.equal(retry.results[0].status,'reused');assert.equal(retry.results[0].dataset_id,'committed-before-reply-was-lost');
});

test('real Python import is atomic, partial batch is retained and failed-only retry is safe',async t=>{
 const {dir,lab,h}=await fixture(t),p=(await h.notebookProjectCreate({name:'Synthetic batch project'})).id,other=(await h.notebookProjectCreate({name:'Separate synthetic project'})).id;
 const a=(await lab('record',{project_id:p,kind:'experiment',payload:{name:'A'}})).id;
 const b=(await lab('record',{project_id:p,kind:'experiment',payload:{name:'B'}})).id;
 const foreign=(await lab('record',{project_id:other,kind:'experiment',payload:{name:'Foreign'}})).id;
 const good=path.join(dir,'good.csv'),bad=path.join(dir,'bad.csv');
 const raw='sample_id,value\nA,1\nB,\nC,0\n';await fs.writeFile(good,raw);await fs.writeFile(bad,'x,y\n2,3\n');
 const files=[{path:good,record_ids:[a,b]},{path:bad,record_ids:[a,foreign]},{path:good,project_id:other,record_ids:[foreign]}];
 const out=await h.notebookDatabaseImportBatch({project_id:p,files});assert.equal(out.imported,2);assert.equal(out.failed,1);
 assert.equal(out.results[1].status,'error');assert.notEqual(out.results[0].dataset_id,out.results[2].dataset_id);
 const state=await h.notebookDatabaseState({project_id:p});assert.equal(state.datasets.length,1);assert.equal(state.datasets[0].linkedRecords.length,2);
 assert.deepEqual((await h.notebookDatabaseState({project_id:other})).datasets[0].linkedRecords.map(r=>r.id),[foreign]);
 const retry=await h.notebookDatabaseImportBatch({project_id:p,files:[{...files[1],record_ids:[a]}]});assert.equal(retry.imported,1);assert.equal(retry.failed,0);
 assert.equal((await h.notebookDatabaseState({project_id:p})).datasets.length,2);
 const repeated=await h.notebookDatabaseImportBatch({project_id:p,files:[files[0]]});assert.equal(repeated.reused,1);assert.equal(repeated.results[0].dataset_id,out.results[0].dataset_id);
 assert.equal((await h.notebookDatasetPreview({project_id:p,dataset_id:out.results[0].dataset_id})).preview[1].value,'');
 assert.equal(await fs.readFile(good,'utf8'),raw);
 // Directory selection is not authorization to recursively ingest its contents.
 const folder=await h.notebookDatabaseImportBatch({project_id:p,files:[{path:dir,record_ids:[]}]});assert.equal(folder.failed,1);
 assert.equal((await h.notebookDatabaseState({project_id:p})).datasets.length,2);
});

test('unknown experiment dates save and export blank; copies do not invent today or change original dates',async t=>{
 const {h,lab}=await fixture(t),project_id=(await h.notebookProjectCreate({name:'Synthetic unknown dates'})).id;
 const payload={name:'Unknown date',notes:'Original note without a recorded date',status:'planned',researchLinks:[]};
 const saved=[];
 for(const experimentDate of [undefined,null,'',' \t\n ']){
  const record=await h.notebookSave({project_id,payload:{...payload,...(experimentDate===undefined?{}:{experimentDate})}});
  assert.equal(record.payload.experimentDate,'');saved.push(record);
 }
 for(const experimentDate of ['2026-02-29','2026-13-01','2026-11-31','2026-1-1',' 2026-11-10 ',42,{},true]){
  await assert.rejects(h.notebookSave({project_id,payload:{...payload,experimentDate}}),/YYYY-MM-DD/);
 }
 let known=await h.notebookSave({project_id,payload:{...payload,name:'Dated source',experimentDate:'2024-02-29'}});
 known=await h.notebookSave({project_id,id:known.id,expected_revision:known.revision,payload:{notes:'Edit notes without changing date'}});
 assert.equal(known.payload.experimentDate,'2024-02-29');
 const copied=await h.notebookDuplicate({project_id,id:known.id,name:'Undated planned copy'});
 assert.equal(copied.payload.experimentDate,'');assert.equal(copied.payload.status,'planned');
 assert.deepEqual(copied.payload.derivedFrom,{id:known.id,revision:known.revision});
 assert.deepEqual((await lab('history',{project_id,id:known.id})).revisions.at(-1),known);
 const exportResult=await h.notebookStructuredExport({project_id,record_ids:[saved[0].id,copied.id]});
 const manifest=JSON.parse(await fs.readFile(path.join(exportResult.directory,'experiment.json'),'utf8'));
 assert.equal(manifest.records.length,2);assert(manifest.records.every(r=>r.payload.experimentDate===''));
 for(const name of ['records.csv']){
  const lines=(await fs.readFile(path.join(exportResult.directory,name),'utf8')).trim().split(/\r?\n/),headers=lines[0].split(','),dateColumn=headers.indexOf('experiment_date');
  assert(dateColumn>=0);for(const line of lines.slice(1))assert.equal(line.split(',')[dateColumn],'');
 }
 const cleared=await h.notebookSave({project_id,id:known.id,expected_revision:known.revision,payload:{experimentDate:null}});
 assert.equal(cleared.payload.experimentDate,'');
});

test('selected USB-like Unicode paths work; a disconnected source fails individually and later files continue',async t=>{
 const {dir,lab}=await fixture(t),usb=path.join(dir,'模拟 U盘','第 1 批 数据');await fs.mkdir(usb,{recursive:true});
 const good=path.join(usb,'测试 电池.csv'),disconnected=path.join(usb,'随后拔出.csv'),later=path.join(dir,'remaining.csv');
 const raw='样品,测量值\n电池 A,1\n电池 B,\n';await fs.writeFile(good,raw);await fs.writeFile(disconnected,'x,y\n1,2\n');await fs.writeFile(later,'x,y\n3,4\n');
 const h=install(async(method,p)=>{const value=await lab(method,p);if(method==='structured_import'&&p.path===good)await fs.unlink(disconnected);return value});
 const project_id=(await h.notebookProjectCreate({name:'Synthetic disconnected drive'})).id;
 const result=await h.notebookDatabaseImportBatch({project_id,files:[good,disconnected,later].map(path=>({path,record_ids:[]}))});
 assert.deepEqual(result.results.map(r=>r.status),['imported','error','imported']);assert.equal(result.failed,1);
 assert.deepEqual(result.results.map(r=>r.path),[good,disconnected,later]);
 assert.equal((await h.notebookDatabaseState({project_id})).datasets.length,2);
 assert.equal(await fs.readFile(good,'utf8'),raw);
 const preview=await h.notebookDatasetPreview({project_id,dataset_id:result.results[0].dataset_id});
 assert.equal(preview.preview[0]['样品'],'电池 A');assert.equal(preview.preview[1]['测量值'],'');
});

test('folder membership, manual folder links and individual links survive reopen independently',async t=>{
 const {dir,h,lab}=await fixture(t);
 const project_id=(await h.notebookProjectCreate({name:'Paired folder'})).id;
 const record=(await h.notebookSave({project_id,payload:{name:'Test run',status:'planned',notes:'',researchLinks:[]}})).id;
 const first=path.join(dir,'a.csv'),second=path.join(dir,'b.csv');
 await fs.writeFile(first,'x,y\n1,2\n');await fs.writeFile(second,'x,y\n3,4\n');
 const descriptor={name:'Cycle measurements',key:'1'.repeat(64)};
 const files=[{path:first,record_ids:[record],folder:{...descriptor,relative:'a.csv'}},
              {path:second,record_ids:[],folder:{...descriptor,relative:'nested/b.csv'}}];
 const batch=await h.notebookDatabaseImportBatch({project_id,files});
 assert.equal(batch.imported,2);assert.equal(batch.failed,0);
 const state=()=>h.notebookDatabaseState({project_id});
 const original=await state(),folder=original.folders[0];
 assert.deepEqual(folder.members.map(m=>m.relative),['a.csv','nested/b.csv']);
 const edit=(revision,record_ids)=>h.notebookDatabaseFolderLinks({project_id,folder_id:folder.id,expected_revision:revision,record_ids});
 await edit(folder.revision,[record]);
 await assert.rejects(edit(folder.revision,[]),/已改变/);
 const file=original.datasets.find(d=>d.id===batch.results[0].dataset_id);
 await h.notebookDatabaseSetLinks({project_id,dataset_id:file.id,record_ids:[],expected_links_fingerprint:file.linksFingerprint});
 const fresh=await state();assert.equal(fresh.datasets.every(d=>!d.linkedRecords.length),true);
 const chosen=fresh.datasets.find(d=>d.id===file.id);
 assert.deepEqual(chosen.folderRecords.map(r=>[r.id,r.folderName]),[[record,descriptor.name]]);
 const context=await lab('structured_context',{project_id,dataset_id:file.id,record_ids:[record]});
 assert.deepEqual(context.links,[]);
 assert.deepEqual(context.folderLinks,[{id:folder.id,revision:fresh.folders[0].revision,name:descriptor.name,relative:'a.csv',datasetRevision:file.revision,recordIds:[record]}]);
 assert.deepEqual(fresh.folders[0].linkedRecords.map(r=>r.id),[record]);
 const exp=await h.notebookStructuredExport({project_id,record_ids:[record]});
 const manifest=JSON.parse(await fs.readFile(path.join(exp.directory,'experiment.json'),'utf8'));
 assert.equal(manifest.datasets.length,2);assert.equal(manifest.folders[0].id,folder.id);assert.equal(manifest.links.length,0);
 await h.notebookDatabaseLink({project_id,record_id:record,dataset_id:file.id});
 await edit(fresh.folders[0].revision,[]);
 const final=await state();
 assert.deepEqual(final.folders[0].linkedRecords,[]);
 assert.equal(final.datasets.find(d=>d.id===file.id).linkedRecords[0].id,record);
 const direct=await lab('structured_context',{project_id,dataset_id:file.id,record_ids:[record]});
 assert.equal(direct.folderLinks,undefined);assert.equal(direct.links[0].record_id,record);
 await assert.rejects(lab('structured_context',{project_id,dataset_id:batch.results[1].dataset_id,record_ids:[record]}),/关联/);
 assert.equal(final.folders[0].members.length,2);
 assert.equal(await fs.readFile(first,'utf8'),'x,y\n1,2\n');
});
