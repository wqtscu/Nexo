'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {root,build,output,measurementData}=require('./test-paths.cjs');
let queue=[],calls=0;
require('../../app/models/services.cjs').callDeepSeek=async(_key,_model,body)=>{calls++;assert(body.tools,'unexpected extra model mapping/title call');const action=queue.shift();assert(action,'unexpected model call');const value=typeof action==='function'?action(body):action;return {choices:[{finish_reason:value.tool?'tool_calls':'stop',message:value.tool?{tool_calls:[{id:'batch-'+calls,type:'function',function:{name:value.tool,arguments:JSON.stringify(value.args)}}]}:{content:value.message}}]};};
const last=body=>JSON.parse(body.messages.filter(x=>x.role==='tool').at(-1).content);
const sha=async file=>crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
test('whole folder imports nine Neware sources and atomically renders eight compatible inputs into a/b composition',async t=>{
 const folder=measurementData,names=(await fs.readdir(folder).catch(()=>[])).filter(x=>/\.ndax$/i.test(x)).sort();if(!names.length){t.skip('Private measurement fixtures not distributed');return;}
 assert.equal(names.length,9);const before=await Promise.all(names.map(n=>sha(path.join(folder,n))));
 const dataRoot=path.join(build,'folder-batch-qa');await fs.mkdir(output,{recursive:true});
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:false,filePaths:[folder]}),openPath:async()=>{},openExternal:async()=>{}});
 let imported,planned;
 try{
  await studio.initialize();const h=studio.handlers;let s=await h.createSession();await h.agentMode({id:s.id,enabled:true});s=await h.agentGrantFolder({id:s.id});const rootId=s.agentFolders[0].id;
  await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-folder-batch',networkMode:'cloud'});
  queue=[{tool:'search_files',args:{rootId,query:'.ndax'}},body=>{const r=last(body);assert.equal(r.files.length,9);return {tool:'import_files',args:{rootId,files:r.files.map(x=>({path:x.path}))}}},body=>{
   imported=last(body);assert.equal(imported.complete,true,JSON.stringify(imported));assert.equal(imported.imported,9);assert(!JSON.stringify(imported).includes(root));
   return {tool:'get_plot_schema',args:{sections:['battery','composition']}};
  },()=>{
   const valid=imported.results.map(r=>r.dataset).filter(d=>d.capabilities.includes('gcd')&&d.capabilities.includes('cycling'));assert.equal(valid.length,8);
   const layers=valid.map((d,i)=>({dataset_id:d.id,label:'S'+(i+1)}));
   const legendLabels=Object.fromEntries(valid.map((d,i)=>[d.id,'S'+(i+1)]));
   const common={figure_action:'new',dataset_id:valid[0].id,layers,capacity_unit:'mAh',phases:['charge','discharge'],style:{width_mm:125,height_mm:100,font_pt:9,line_pt:1,marker:'none',legend:'best',legend_font_pt:7,legend_columns:2,legend_labels:legendLabels}};
   planned={plots:[{...common,figure_title:'充放电曲线 · 首个循环',plot_type:'gcd',cycles:[1]},{...common,figure_title:'循环性能 · 全部可配对循环',plot_type:'cycling',cycles:[]}],composition:{title:'文件夹充放电总览',layout:{columns:2,width_mm:260,height_mm:110,gap_mm:5,margin_mm:5,labels:true,label_pt:12}}};
   return {tool:'plot_batch',args:planned};
  },body=>{const r=last(body);assert(r.complete&&r.composition,JSON.stringify(r));assert.equal(r.figures.length,2);assert(r.figures.every(f=>f.datasetIds.length===8));return {message:'9个文件均已检查；8个可用于充放电/循环，1个仅静置。a为各文件首个循环的CC曲线，b为全部可配对循环，已组成一页。'};}];
  s=await h.chat({id:s.id,text:'把文件夹里所有充放电数据绘制成一个a、b组图，a首个循环、b全部循环性能；没有充放电记录的文件说明原因。'});
  assert.equal(s.agentRun.status,'completed',s.messages.at(-1).text);assert.equal(s.agentRun.step,4);assert.equal(s.datasets.length,9);assert.equal(s.figures.length,3);assert.equal(s.config.plot_type,'composition');assert.equal(s.config.composition.panels.length,2);
  const sources=[];
  for(const f of s.figures.filter(f=>f.plotType!=='composition')){
   const selected=await h.selectFigure({id:s.id,figureId:f.id});const project=JSON.parse(await fs.readFile(path.join(selected.artifact.out,'project.json'),'utf8'));
   assert.equal(project.inputs.length,8);assert.equal(new Set(project.series.map(r=>r.source_dataset_id)).size,8);
   assert(project.series.every(r=>!r.key.includes('rest')));sources.push({title:f.title,inputs:project.inputs.length,series:project.series.length,out:selected.artifact.out});
  }
  await t.test('repeat import reuses all nine parsed sources',async()=>{const r=await h.importFiles({id:s.id,rootId,files:names.map(path=>({path}))});assert(r.complete&&r.results.every(x=>x.reused));});
  await t.test('unauthorized path rejects the whole import batch before copying',async()=>{await assert.rejects(h.importFiles({id:s.id,rootId,files:[{path:names[0]},{path:'../native-data/model-keys.json'}]}),/授权|范围/);});
  await t.test('bad second panel rolls back first render without changing existing figures',async()=>{
   const prior=(await require('../../app/workspace/atomic-state.cjs').readDocument(path.join(dataRoot,'sessions.json'))).value.find(x=>x.id===s.id);const count=prior.figures.length,artifacts=prior.figures.map(f=>f.selectedArtifactId);
   await assert.rejects(h.plotBatch({id:s.id,plots:[planned.plots[0],{...planned.plots[1],dataset_id:'missing-source',layers:[]}]}));
   const after=(await require('../../app/workspace/atomic-state.cjs').readDocument(path.join(dataRoot,'sessions.json'))).value.find(x=>x.id===s.id);assert.equal(after.figures.length,count);assert.deepEqual(after.figures.map(f=>f.selectedArtifactId),artifacts);
  });
  assert.deepEqual(await Promise.all(names.map(n=>sha(path.join(folder,n)))),before);
  await fs.writeFile(path.join(output,'folder-batch.json'),JSON.stringify({passed:true,model:'mocked native function calls; no cloud request',actualParserAndRenderer:true,toolSteps:4,files:9,compatible:8,restOnly:imported.results.filter(r=>!r.dataset.capabilities.includes('gcd')).map(r=>r.path),originalHashesUnchanged:true,composition:s.artifact,panels:sources,dataRoot,sessionId:s.id,imported,plan:planned},null,2));
 }finally{studio.close();}
});
