'use strict';
// User-requested local demonstration: real files, explicitly simulated record grouping.
// No model is invoked; all writes use the application's public record/import APIs.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),version=require('../package.json').version;
const out=path.join(root,'outputs','v'+version,'neware-records'),dataRoot=path.join(root,'native-data');
const {runWorker}=require('../app/runtime/worker-client.cjs');
let modelCalls=0;require('../app/models/services.cjs').callDeepSeek=async()=>{modelCalls++;throw Error('本地模拟不调用云端模型')};
const studio=require('../shared/studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
async function main(){
 await fs.mkdir(out,{recursive:true});await studio.initialize();const h=studio.handlers,settings=await h.settingsGet();
 const labRoot=path.join(settings.chatStoragePath,'research-workbench');
 const lab=(method,params)=>runWorker({command:path.join(root,'work/.venv/bin/python'),args:[path.join(root,'backend/worker.py')],options:{cwd:root}}, {action:'lab',root:labRoot,method,params});
 const batch='neware-nine-two-records-20261103';const state=await h.labState({});
 let project=state.projects.find(p=>p.payload.simulation_batch===batch);
 if(!project)project=await lab('record',{kind:'project',origin:'simulation',payload:{name:'新威 · 两次实验演示（模拟关联）',simulation_batch:batch,template_id:'measurement',notes:'用户请求的流程演示：9 个真实新威文件分为两条模拟实验记录。仅记录归属为模拟；没有实测工艺、质量、样品独立性或 1C 定义。'}});
 const groups=[{tag:'A',name:'实验记录 1 · 循环与静置（模拟）',filter:n=>!n.startsWith('HE-20241125-rate-1_'),notes:'模拟归档：5 个循环测试文件与 1 个静置文件。不是确认这些文件来自同一次真实实验，也不把它们视为独立重复。'},
 {tag:'B',name:'实验记录 2 · 多电流测试（模拟）',filter:n=>n.startsWith('HE-20241125-rate-1_'),notes:'模拟归档：3 个文件。通道 6 文件名含 rate，但其样品标识为 Duo-cycle，需与真实实验日志确认；本演示不按文件名认定实验类型。'}];
 const measurements=path.resolve(process.env.NEXO_TEST_DATA||path.join(root,'test-data'),'电化学数据');
 const names=(await fs.readdir(measurements)).filter(n=>/\.ndax$/i.test(n)).sort();assert.equal(names.length,9);
 const result={simulation:true,real_raw_data:true,network_used:false,project_id:project.id,project_name:project.payload.name,lab_root:labRoot,records:[],figures:[]};
 for(const g of groups){
  const current=await h.labState({project_id:project.id});let record=current.records.find(r=>r.kind==='operation'&&r.payload.simulation_group===g.tag);
  if(!record)record=await lab('record',{project_id:project.id,kind:'operation',origin:'simulation',payload:{name:g.name,simulation_group:g.tag,notes:g.notes,outcome:'unknown',replicate_kind:'unknown'}});
  let linked=await h.labRecordFiles({project_id:project.id,record_ids:[record.id]});
  for(const name of names.filter(g.filter)){
   if(linked.files.some(f=>f.asset.payload.filename===name))continue;
   const channel=name.match(/_25-(\d)-/)?.[1]||'?';const description=name.endsWith('[3-4.5].ndax')&&name.includes('_25-8-')?'通道 8 · 仅静置 12 行；无循环或倍率数据':`通道 ${channel} · ${g.tag==='A'?'循环文件':'多电流文件'}；保留源文件身份，质量和 1C 未核实`;
   const pending=await h.labStageFile({project_id:project.id,record_id:record.id,path:path.join(measurements,name)});
   await h.labImportCommit({project_id:project.id,token:pending.token,description});console.log('Linked',g.tag,name);
  }
  linked=await h.labRecordFiles({project_id:project.id,record_ids:[record.id]});
  result.records.push({id:record.id,name:g.name,group:g.tag,files:linked.files});
 }
 assert.deepEqual(result.records.map(r=>r.files.length),[6,3]);assert.equal(new Set(result.records.flatMap(r=>r.files.map(f=>f.dataset.id))).size,9);
 let session=await h.labOpenCanvas({project_id:project.id,record_ids:result.records.map(r=>r.id)});assert.equal(session.datasets.length,9);
 const dataset=(name)=>session.datasets.find(d=>d.title===name);
 const groupA=result.records[0].files,groupB=result.records[1].files;
 const activeA=groupA.filter(f=>f.dataset.payload.row_count!==12&&!f.asset.payload.filename.endsWith('_25-8-Duo-20241125-cycle-1[3-4.5].ndax'));
 const rest=groupA.find(f=>!activeA.includes(f));assert.equal(activeA.length,5);assert(rest);
 const layer=f=>({dataset_id:dataset(f.asset.payload.filename).id,label:'Ch '+f.asset.payload.filename.match(/_25-(\d)-/)[1]});
 const base={capacity_unit:'mAh',rate_axis:'A',phases:['charge','discharge'],cycles:[],style:{width_mm:165,height_mm:108,font_pt:9,legend_font_pt:7,legend:'lower center',legend_bbox:[.5,1.02],legend_columns:3,marker_pt:2.4}};
 const jobs=[{title:'记录 1 · 五组循环容量',files:activeA,patch:{plot_type:'cycling'}},{title:'记录 1 · 库伦效率',files:activeA,patch:{plot_type:'coulombic_efficiency'}},{title:'记录 1 · 首圈充放电',files:activeA,patch:{plot_type:'gcd',cycles:[1],style:{marker:'none'}}},{title:'记录 1 · 静置文件',files:[rest],patch:{plot_type:'voltage_time',phases:['rest']}}];
 for(const f of groupB)jobs.push({title:'记录 2 · 通道 '+f.asset.payload.filename.match(/_25-(\d)-/)[1]+' 电流档容量',files:[f],patch:{plot_type:'rate',rate_presentation:'by_cycle'}});
 jobs.push({title:'记录 2 · 首圈充放电',files:groupB,patch:{plot_type:'gcd',cycles:[1],style:{marker:'none'}}});
 // Idempotent: reuse figures by title when re-running the same demonstration.
 for(const job of jobs){
  const existing=session.figures.find(f=>f.title===job.title);
  if(existing?.hasArtifact){session=await h.selectFigure({id:session.id,figureId:existing.id});result.figures.push({id:existing.id,title:job.title,artifact:session.artifact.out,rows:session.artifact.rows,reused:true});continue;}
  if(existing)session=await h.selectFigure({id:session.id,figureId:existing.id});else if(session.figures.some(f=>f.hasArtifact))session=await h.createFigure({id:session.id});
  const patch={...base,...job.patch,layers:job.files.map(layer),style:{...base.style,...job.patch.style}};
  session=await h.editConfig({id:session.id,patch});session=await h.renameFigure({id:session.id,figureId:session.activeFigureId,title:job.title});
  const artifact=session.artifact;result.figures.push({id:session.activeFigureId,title:job.title,artifact:artifact.out,rows:artifact.rows});console.log('Rendered',job.title);
 }
 result.session_id=session.id;
 session=await h.selectFigure({id:session.id,figureId:result.figures[0].id});
 assert.equal(modelCalls,0);await fs.writeFile(path.join(out,'links.json'),JSON.stringify(result,null,2));console.log('Project ready:',project.id,'figures',result.figures.length);
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>studio.close());
