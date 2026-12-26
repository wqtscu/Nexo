'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build,output,measurementData}=require('./test-paths.cjs');
let queue=[],calls=0;
require('../../app/models/services.cjs').callDeepSeek=async()=>{calls++;const c=queue.shift();return {choices:[{finish_reason:c?'tool_calls':'stop',message:c?{tool_calls:[{id:'neware'+calls,type:'function',function:{name:c[0],arguments:JSON.stringify(c[1])}}]}:{content:'已读取新威原始文件并绘图。'}}]}};
test('Neware offline import, folder discovery, Agent plot/edit, project record and rest-only guard',async t=>{
 const files=await fs.readdir(measurementData).catch(()=>[]);if(!files.length){t.skip('Private measurement fixtures are not distributed');return}
 const file=path.join(measurementData,files.find(f=>f.startsWith('HE-20241125-rate-1_25-4'))),rest=path.join(measurementData,files.find(f=>f.includes('_25-8-')&&f.endsWith('[3-4.5].ndax')));
 const dataRoot=path.join(build,'neware-core-qa');await fs.rm(dataRoot,{recursive:true,force:true});const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:false,filePaths:[measurementData]}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({networkMode:'offline'});const staged=await h.chooseFolder();assert.equal(staged.items.length,9);assert.equal(staged.ignored.length,0);assert.equal(calls,0);
  let s=await h.createSession();const selected=staged.items.find(i=>i.name===path.basename(file));s=(await h.autoImport({id:s.id,token:selected.token})).session;
  assert.equal(calls,0);assert(s.datasets[0].context.capabilities.includes('cycling_ce'));assert(!s.datasets[0].context.has_verified_mass);
  s=await h.editConfig({id:s.id,patch:{plot_type:'cycling_ce',capacity_unit:'mAh',cycles:[],style:{width_mm:150,height_mm:100}}});assert(s.artifact);
  const before=await fs.readFile(path.join(s.artifact.out,'plot_data.csv'));
  await h.settingsSave({apiKey:'mock-only-neware-qa',model:'deepseek-flash',networkMode:'cloud'});await h.agentMode({id:s.id,enabled:true});
  queue=[['plot',{patch:{plot_type:'gcd',cycles:[1,2,3],capacity_unit:'mAh',style:{marker:'none'}}}]];
  s=await h.chat({id:s.id,text:'读取已导入的新威数据，画前三个循环的恒流充放电曲线，容量用mAh。'});assert.equal(s.config.plot_type,'gcd',s.messages.at(-1).text);assert(s.artifact);
  const unchanged=await fs.readFile(path.join(s.artifact.out,'plot_data.csv'));queue=[['plot',{patch:{style:{colors:{'*':'#2244aa'},ylabel:'Voltage (V)'}}}]];
  s=await h.chat({id:s.id,text:'只把所有曲线改蓝色，纵轴标题Voltage (V)，保留数值。'});assert.equal(s.config.style.ylabel,'Voltage (V)');assert.deepEqual(await fs.readFile(path.join(s.artifact.out,'plot_data.csv')),unchanged);assert.notDeepEqual(before,unchanged);
  await h.settingsSave({networkMode:'offline'}); // Record pairing does not need a model.
  const pr=await h.labRecord({kind:'project',payload:{name:'新威 · 本地数据验收'}}),record=await h.labRecord({project_id:pr.id,kind:'operation',payload:{name:'倍率测试 · 真实仪器文件',notes:'用户提供的新威文件；不补填质量与倍率定义。'}});
  const pending=await h.labStageFile({project_id:pr.id,record_id:record.id,path:file});await h.labImportCommit({project_id:pr.id,token:pending.token,description:'新威原始文件，逐点解析'});
  let projectSession=await h.labOpenCanvas({project_id:pr.id,record_ids:[record.id]});assert(projectSession.datasets[0].context.capabilities.includes('cycling_ce'));assert.equal(projectSession.datasets.length,1);
  projectSession=await h.editConfig({id:projectSession.id,patch:{plot_type:'cycling_ce',capacity_unit:'mAh',style:{width_mm:150,height_mm:100,legend:'lower center',legend_bbox:[.5,1.03],legend_font_pt:7,legend_columns:2,colors:{'axis:right':'#aa6622'},legend_labels:{'HE-20241125-rate-1 capacity':'Capacity','HE-20241125-rate-1 CE':'Coulombic efficiency'}}}});assert(projectSession.artifact);
  const again=await h.labOpenCanvas({project_id:pr.id,record_ids:[record.id]});assert.equal(again.datasets.length,1);
  let blank=await h.createSession();const small=await h.droppedFiles([rest]);blank=(await h.autoImport({id:blank.id,token:small.items[0].token})).session;assert.deepEqual(blank.config.phases,['rest']);
  blank=await h.editConfig({id:blank.id,patch:{plot_type:'voltage_time',capacity_unit:'mAh'}});assert(blank.artifact);await assert.rejects(h.editConfig({id:blank.id,patch:{plot_type:'gcd'}}),/capability|没有|数据/);
  const found=await require('../../app/agent/agent-files.cjs').searchFiles([{id:'folder',path:measurementData}],{query:'.ndax'});assert.equal(found.files.length,9);
  await fs.writeFile(path.join(output,'neware-core.json'),JSON.stringify({passed:true,model:'mocked tool calls; no external network',realParserAndRenderer:true,folderFiles:9,projectDatasetCount:again.datasets.length,checks:['offline binary import','folder detection','GCD tool call','style-only data invariance','record linkage','reimport deduplication','rest-only guard','Agent folder discovery']},null,2));
 }finally{studio.close()}
});
