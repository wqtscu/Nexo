'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
let calls=0,entered,release,mode='supplement',commands=[];
const gate=()=>new Promise(resolve=>{release=resolve});let hold;
require('../../app/models/services.cjs').callDeepSeek=async(_auth,_model,body)=>{
 if(body.messages[0].content.startsWith('Name a scientific'))return {choices:[{finish_reason:'stop',message:{content:'{"title":"交互回归"}'}}]};
 if(mode==='supplement'){
  calls++;
  if(calls===1){entered();await hold;return {choices:[{finish_reason:'stop',message:{content:'OBSOLETE ANSWER'}}]};}
  assert(JSON.stringify(body).includes('先不要改图，只比较两张参考的图例'));
  return {choices:[{finish_reason:'stop',message:{content:'补充已收到；未执行图形修改。'}}]};
 }
 const next=commands.shift();assert(next,'unexpected model request');const cmd=typeof next==='function'?next(body):next;
 return {choices:[{finish_reason:cmd.tool?'tool_calls':'stop',message:cmd.tool?{tool_calls:[{id:'ci-'+(++calls),type:'function',function:{name:cmd.tool,arguments:JSON.stringify(cmd.args)}}]}:{content:cmd.message}}]};
};
test('supplements interrupt an obsolete answer; imported photos and text survive a rendering snapshot',async()=>{
 const dataRoot=path.join(build,'chat-interaction-'+Date.now());const events=[];
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:(name,data)=>events.push({name,data}),dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-local-mock-key'});let s=await h.createSession();
  hold=gate();let started=new Promise(resolve=>{entered=resolve});const running=h.chat({id:s.id,text:'请看一下参考风格'});await started;
  const pending=await h.supplementChat({id:s.id,text:'先不要改图，只比较两张参考的图例'});assert.equal(pending.accepted,true);
  release();s=await running;assert.equal(calls,2);assert.equal(s.agentRun.status,'completed');assert(s.messages.some(m=>m.delivery==='received'));assert(!s.messages.some(m=>m.text==='OBSOLETE ANSWER'));
  const disk=(await require('../../app/workspace/atomic-state.cjs').readDocument(path.join(dataRoot,'sessions.json'))).value;assert(disk[0].messages.some(m=>m.kind==='agent_supplement'&&m.delivery==='received'));
  assert.equal((await h.supplementChat({id:s.id,text:'后续'})).accepted,false);
  const live={messages:[{id:'a',text:'initial'}],referenceStyleImages:[]},working=structuredClone(live);
  live.messages.push({id:'b',kind:'agent_supplement',text:'new input',delivery:'received'});live.referenceStyleImages.push({referenceId:'image-b'});
  require('../../app/workspace/commit-session.cjs')(live,working);assert.equal(live.messages.length,2);assert.equal(live.referenceStyleImages.length,1);
 }finally{studio.close()}
});
test('attachments preserve reference and research-image pixels and reject a text-only model before sending',async()=>{
 mode='tools';
 const dataRoot=await fs.mkdtemp(path.join(build,'chat-photo-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers,s=await h.createSession();
  const file=path.join(root,'resources/research/previews/regression.png');
  const reference=await h.importReferenceStyleImage({id:s.id,path:file,source:'聊天图片'});
  const imported=await h.importPaths({id:s.id,paths:[file]});assert.equal(imported.imported,1);
  const index=await h.referenceIndex({id:s.id}),image=index.find(r=>r.kind==='image'&&r.id!==reference.referenceId);
  assert(image,'fixture must be a research image');
  const args={id:s.id,text:'Read both synthetic images',references:[reference.referenceId,image.id]};
  await h.settingsSave({model:'deepseek-v4-pro',reasoningEffort:'none',apiKey:'test-only-local-mock-key'});
  const before=await h.sessionGet({id:s.id});
  await assert.rejects(h.chat(args),{code:'MODEL_VISION_REQUIRED'});
  assert.deepEqual((await h.sessionGet({id:s.id})).messages,before.messages);
  await h.settingsSave({model:'deepseek-flash',reasoningEffort:'none'});
  const original=await fs.readFile(file),stored=await fs.readFile(reference.preview);
  commands=[body=>{
   const parts=body.messages.flatMap(m=>Array.isArray(m.content)?m.content:[]);
   const images=parts.filter(x=>x.type==='image_url').map(x=>Buffer.from(x.image_url.url.split(',')[1],'base64'));
   assert.deepEqual(images,[stored,original]);
   return {message:'Both synthetic images received'};
  }];
  const result=await h.chat(args);
  assert.equal(result.agentRun.status,'completed',result.messages.at(-1).text);
  assert.deepEqual(result.messages.find(m=>m.text===args.text).attachments.map(x=>x.id),args.references);
 }finally{await studio.close();await fs.rm(dataRoot,{recursive:true,force:true})}
});
test('code figures expose real legend/point targets; local edits preserve unrelated artists and coordinates, and old plots upgrade',async()=>{
 mode='tools';const dataRoot=path.join(build,'custom-interaction-'+Date.now()),folder=path.join(root,'resources/research');
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:false,filePaths:[folder]}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-local-mock-key'});let s=await h.createSession();s=await h.agentGrantFolder({id:s.id});const imported=await h.importFiles({id:s.id,rootId:s.agentFolders[0].id,files:[{path:'iris.csv'}]});const d=imported.results[0].dataset;
  const code=`fig, ax=plt.subplots()\na,=ax.plot([1,2,3],[2,4,3],marker='o',color='red',label='Measured')\nb,=ax.plot([1,2,3],[3,4,5],color='blue',label='Fit')\nax.set_xlabel('Time');ax.legend()\n`;
  commands=[{tool:'run_plot_code',args:{datasetIds:[d.id],code,title:'圈选测试'}},{message:'已绘制。'}];s=await h.chat({id:s.id,text:'画一张合成测试图'});
  const original=s.artifact,scene=await h.workbenchState({id:s.id});assert.equal(scene.custom_revision,1);const label=scene.objects.find(o=>o.id==='a0:legend_text_0');assert(label?.bounds);assert(scene.objects.some(o=>o.kind==='point'));
  const bounds=label.bounds;const region=[bounds[0]-.001,bounds[1]-.001,bounds[2]+.002,bounds[3]+.002];s=await h.selectObject({id:s.id,artifactId:s.artifact.id,region});assert(s.selection.targets.some(o=>o.id===label.id));
  commands=[{tool:'edit_selection',args:{targetIds:[label.id],changes:{font_pt:18,color:'#008800'}}},{message:'只修改所选图例文字。'}];s=await h.chat({id:s.id,text:'把圈住的图例文字变大一点，改成绿色，其他内容别动。'});assert.equal(s.agentRun.status,'completed',s.messages.at(-1).text);
  assert.notEqual(s.artifact.id,original.id);const beforePlot=JSON.parse(await fs.readFile(path.join(original.out,'project.json'))),afterPlot=JSON.parse(await fs.readFile(path.join(s.artifact.out,'project.json')));assert.deepEqual(afterPlot.presentation[0].series.map(x=>x.coordinates_sha256),beforePlot.presentation[0].series.map(x=>x.coordinates_sha256));
  const editScript=await fs.readFile(path.join(s.artifact.out,'plot.py'),'utf8');assert(editScript.includes('a0:legend_text_0'));assert(editScript.includes('_nexo_apply'));
  // Simulate a saved 0.58.3 figure with no selectable objects. Recover by sandbox replay.
  const legacy={...s.artifact};await fs.writeFile(path.join(legacy.out,'interaction.json'),JSON.stringify({schema:2,scope_revision:2,objects:[],code_editable:true}));
  const recovered=await require('../../app/figures/custom-interaction.cjs').recover({artifact:legacy,paths:require('../../app/runtime/platform.cjs').resolveRuntimePaths({projectRoot:root}),root:dataRoot});assert(recovered.objects.some(o=>o.id==='a0:legend_text_0'));assert.equal(recovered.custom_revision,1);
  await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'curve:a0:line0'});s=await h.quickEdit({id:s.id,artifactId:s.artifact.id,key:'line_pt',value:2});assert(s.artifact);
  const quickPlot=JSON.parse(await fs.readFile(path.join(s.artifact.out,'project.json')));assert.equal(quickPlot.presentation[0].series[0].linewidth,2);assert.equal(quickPlot.presentation[0].series[1].linewidth,afterPlot.presentation[0].series[1].linewidth);
  await h.setEditLocks({id:s.id,locks:{style:true}});await h.selectObject({id:s.id,artifactId:s.artifact.id,objectId:'a0:legend_text_0'});commands=[{tool:'edit_selection',args:{changes:{font_pt:12}}},{message:'已锁定，不修改。'}];const locked=await h.chat({id:s.id,text:'缩小圈住的字'});assert.equal(locked.artifact.id,s.artifact.id);
 }finally{studio.close()}
});
test('legacy object recovery shares in-flight work and remains bound to the captured artifact',async()=>{
 const dir=await fs.mkdtemp(path.join(build,'scene-recovery-')),first={id:'first',out:path.join(dir,'first')},second={id:'second',out:path.join(dir,'second')};
 for(const a of [first,second])await fs.mkdir(a.out);
 const s={artifact:first,config:{plot_type:'custom'},versions:[]},h={};let count=0,start,finish;
 const began=new Promise(r=>{start=r}),held=new Promise(r=>{finish=r});
 require('../../app/figures/workbench-handlers.cjs').install({handlers:h,current:()=>s,activeCalls:new Map(),customScene:async captured=>{count++;start();await held;return {schema:2,scope_revision:2,custom_revision:1,objects:[{id:captured.artifact.id}]}}});
 const a=h.workbenchState({id:'chat'}),b=h.workbenchState({id:'chat'});await began;s.artifact=second;finish();
 const [ra,rb]=await Promise.all([a,b]);assert.equal(count,1);assert.equal(ra.artifactId,'first');assert.deepEqual(ra.objects,[{id:'first'}]);assert.deepEqual(rb.objects,ra.objects);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(first.out,'interaction-v2.json'))).objects,[{id:'first'}]);
 const next=await h.workbenchState({id:'chat'});assert.equal(count,2);assert.equal(next.artifactId,'second');assert.deepEqual(next.objects,[{id:'second'}]);
});
