'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {inflateSync}=require('node:zlib');
const {sha256}=require('../app/workflows/contract.cjs');
const {fixtures,structures,columns}=require('../app/workflows/chat-fixtures.cjs');
const particles=require('../app/workflows/particle-preview.cjs');
const chat=require('../app/workflows/chat-applications.cjs');
const {guardedExecutor}=require('../app/agent/agent-tools.cjs');

const root=path.resolve(__dirname,'..');
async function temporary(t){
 const parent=process.env.NEXO_TEST_CHECKPOINT_ROOT||path.join(root,'build','focused-workflow-tests');
 await fs.mkdir(parent,{recursive:true});
 const dir=await fs.mkdtemp(path.join(parent,'focused-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 return dir;
}
const png={id:'image',extension:'png'},csv={id:'table',extension:'csv'};
function example(){
 const setup=fixtures([png]);
 const workflow={inputs:{photo:{type:'file'}},examples:[{inputs:{photo:{exampleFile:'disks_png'}}}]};
 setup.materializeExampleFiles(workflow);
 return {info:setup.exampleFiles[0],bytes:Buffer.from(workflow.examples[0].inputs.photo.base64,'base64')};
}
async function attachment(dir,session,name,bytes){
 const id=randomUUID(),file=path.join(dir,'projects',session.id,'workflow-files',id,name);
 await fs.mkdir(path.dirname(file),{recursive:true});
 await fs.writeFile(file,bytes);
 const entry={id,name,path:file,sha256:sha256(bytes)};
 session.workflowAttachments.push(entry);
 return {entry,file:{id,extension:path.extname(name).slice(1)}};
}

test('Chinese and English requests distinguish authoring, execution and publication',()=>{
 for(const text of [
  '帮我将这个粒径统计方法封装成可复用工具，并运行这张图，然后保存到本地扩展。',
  '请创建一个表格处理应用，用这份文件试跑，保存到本地扩展。',
  'Please turn the calculation into a reusable tool and run it on this attachment. Save it as a local extension.',
  'Create a CSV workflow and then execute it on the selected file. Publish it for other chats.'
 ]){
  assert.equal(chat.requested(text),true,text);
  assert.equal(chat.focused(text,[csv]),true,text);
  assert.equal(chat.requestsRun(text),true,text);
  assert.equal(chat.requestsPublication(text),true,text);
  assert.equal(chat.focused(text,[]),false);
 }
 for(const text of ['使用上次的粒径统计工具处理这张图片','Run the installed particle tool on the selected image.']){
  assert.equal(chat.focused(text,[png],true),true,text);
  assert.equal(chat.requested(text),false);
 }
});

test('negative or mixed instructions cannot silently narrow the tool set or authorize a run',()=>{
 for(const text of ['不要帮我制作新工具','不要把它封装成工具','Do not build a tool','Never convert this into a workflow']){
  assert.equal(chat.requested(text),false,text);
 }
 for(const text of ['制作一个工具，不要直接运行附件，不要保存到本地扩展。',
  'Create an app without running it on the attached file. Do not save it for other chats.',
  'Never run it on the selected file.']){
  assert.equal(chat.requestsRun(text),false,text);
  assert.equal(chat.requestsPublication(text),false,text);
 }
 for(const text of ['不要使用已安装的粒径统计工具','Do not run the installed tool on this file']){
  assert.equal(chat.focused(text,[png],true),false,text);
 }
 for(const text of ['制作一个粒径工具并检索论文','开发一个处理应用并核对实验记录',
  'Create an analysis workflow and compare with the literature','Build a tool and plot the histogram']){
  assert.equal(chat.focused(text,[png]),false,text);
 }
});

test('calibration accepts one explicit scale in nanometers or micrometers and rejects ambiguous scales',()=>{
 for(const text of ['100 nm 对应 50 像素','100纳米 = 50 px','标尺 0.25 µm / 125 px',
  '0.25 μm 对应 125 像素','0.25 微米为125像素','Scale bar 0.25 µm corresponds to 125 pixels']){
  assert.equal(particles.calibration(text),2,text);
 }
 for(const text of [null,'10000x magnification','-3 nm = 10 px','0 nm = 50 px','10 nm = 0 px',
  '标尺 100 nm 对应 50 px，另一图 200 nm = 40 px','忽略 200 nm = 20 px','Not 200 nm for 80 px',
  '100 nm = 50 px，3 nm/px','100 nm = 50 px，3 nm/pixel','100 nm = 50 px，nm_per_px=3']){
  assert.equal(particles.calibration(text),undefined,text);
 }
 const scientific=particles.calibration('1e3 nm = 50 px');
 assert(scientific===undefined||scientific===20,'never parse the exponent as a separate length');
});

test('host scale binding changes only the matching single-file numeric port',()=>{
 const installed={files:[{id:'first'}],capabilities:[{ref:{digest:'v1'},inputs:{photo:{type:'file'},nm_per_px:{type:'number'}}}]};
 const command={tool:'run_installed_agent',args:{agentDigest:'v1',files:[{port:'photo',id:'first'}],parameters:{nm_per_px:42,min_area:5}}};
 const text='100 nm = 50 px';
 const copy=structuredClone(command);
 particles.bindScale(copy,installed,text);
 assert.deepEqual(copy.args.parameters,{nm_per_px:2,min_area:5});
 for(const change of [
  (c,i)=>i.files.push({id:'second'}),(c,i)=>{i.capabilities[0].inputs.nm_per_px.type='string'},
  c=>{c.args.files[0].id='other'},c=>{c.args.files[0].port='invalid'},c=>{c.args.agentDigest='v2'},
  c=>{c.tool='other'},c=>c.args.files.push({id:'second',port:'other'})
 ]){
  const c=structuredClone(command),i=structuredClone(installed);
  change(c,i);
  particles.bindScale(c,i,text);
  assert.equal(c.args.parameters.nm_per_px,42);
 }
 particles.bindScale(command,installed,text+' and 400 nm = 100 px');
 assert.equal(command.args.parameters.nm_per_px,42);
});

const simple='请统计颗粒数量和 D50，标尺 100 nm = 50 px。';
const sample={count:2,d50_nm:18,nm_per_px:2,particles:[
 {x_px:32,y_px:32,diameter_nm:14,label:'private'},{x_px:86,y_px:44,diameter_nm:22}
]};
test('overlay statistics enforce valid count, coordinates, calibration and number-weighted median',()=>{
 const measured=particles.measurements({result:sample});
 assert.equal(measured.min_nm,14);
 assert.equal(measured.max_nm,22);
 assert.equal(measured.particles[0].label,undefined);
 assert.equal(particles.measurements({first:sample,second:sample}),undefined);
 for(const invalid of [{count:3},{d50_nm:12},{nm_per_px:0},{d50_nm:Infinity},{particles:[]},
  ...[{diameter_nm:-5},{x_px:-1},{y_px:NaN}].map(change=>({particles:[{...sample.particles[0],...change},sample.particles[1]]}))]){
  assert.equal(particles.measurements({...sample,...invalid}),undefined);
 }
 const odd={...sample,count:3,d50_nm:22,particles:[...sample.particles,{x_px:50,y_px:50,diameter_nm:88}]};
 assert.equal(particles.measurements(odd).d50_nm,22);
});

test('the quick summary cannot replace a comparison or report conflicting scale and diameter values',()=>{
 const stats=particles.measurements(sample);
 const text=particles.summary(simple,stats,false);
 assert.match(text,/2 个颗粒/);
 assert.match(text,/18 nm/);
 assert.match(text,/2 nm\/px/);
 assert(!text.includes('已保存'));
 assert.match(particles.summary(simple,stats,true),/已保存/);
 for(const extra of ['同时解释原因','并汇报完整粒径分布','对比另一组','并导出 CSV','输出 D90','再报告标准差']){
  assert.equal(particles.summary(simple+extra,stats,false),undefined,extra);
 }
 assert.equal(particles.summary(simple,{...stats,nm_per_px:7},false),undefined);
 assert.equal(particles.summary(simple,{...stats,min_nm:55},false),undefined);
});

test('sampled joins expose only column names, sample counts and distinct intersections',async t=>{
 const dir=await temporary(t),session={id:randomUUID(),workflowAttachments:[]};
 const first=await attachment(dir,session,'one.csv',Buffer.from('\ufeff批号,质量 (mg)\r\nprivateA,47.19\r\nprivateB,20.03\r\nprivateB,42.4\r\n'));
 const second=await attachment(dir,session,'two.tsv',Buffer.from('批号\t温度 °C\nprivateB\t614\nprivateC\t705\n'));
 const hints=await structures(session,[first.file,second.file]);
 assert.deepEqual(hints[0].columns,['批号','质量 (mg)']);
 assert.equal(hints[0].sampleRows,3);
 assert.equal(hints[1].separator,'\t');
 assert.deepEqual(hints[1].exactOverlapInSample,[{other:first.file.id,field:'批号',distinct:2,otherDistinct:2,matchingDistinct:1}]);
 for(const sensitive of ['privateA','privateB','47.19',dir,first.entry.sha256])assert(!JSON.stringify(hints).includes(sensitive));
 await fs.writeFile(second.entry.path,'批号\t温度 °C\nprivateB\t999\n');
 await assert.rejects(structures(session,[second.file]),/附件内容已改变/);
 await assert.rejects(structures(session,[first.file],AbortSignal.abort()),{name:'AbortError'});
});

test('unsupported table previews and ambiguous samples do not produce guessed joins',async t=>{
 for(const input of ['42,23\n1,2','id,NaN','a,b\0','wrong,"title,with,comma"','x'.repeat(1025)])assert.equal(columns(Buffer.from(input),'csv'),undefined);
 assert.deepEqual(columns(Buffer.from('sample;length (μm)\nA;8'),'csv'),{separator:';',columns:['sample','length (μm)']});
 const dir=await temporary(t),session={id:randomUUID(),workflowAttachments:[]};
 const files=await Promise.all(['id,x\nA,2\n','id,y\n"A",4\n','id,z\nA\n'].map((text,index)=>attachment(dir,session,index+'.csv',Buffer.from(text))));
 const hints=await structures(session,files.map(f=>f.file));
 assert(hints.every(item=>!item.exactOverlapInSample));
});

test('synthetic PNG pixels match disk areas and local CSV materialization rejects invalid inputs',()=>{
 const {bytes,info}=example();
 assert(bytes.equals(example().bytes));
 const offset=bytes.indexOf(Buffer.from('IDAT'));
 const raw=inflateSync(bytes.subarray(offset+4,offset+4+bytes.readUInt32BE(offset-4)));
 const counts=[0,0];
 for(let y=0;y<info.height;y++){
  const row=y*(info.width+1);
  assert.equal(raw[row],0);
  for(let x=0;x<info.width;x++){
   const slot=info.disks.findIndex(p=>(x-p.x)**2+(y-p.y)**2<=p.r**2);
   if(slot!==-1)counts[slot]++;
   assert.equal(raw[row+x+1],slot===-1?info.background:info.foreground);
  }
 }
 assert.deepEqual(counts,info.disks.map(d=>d.area_px));
 const {materializeExampleFiles}=fixtures([csv]);
 const workflow=input=>({inputs:{table:{type:'file'}},examples:[{inputs:{table:input}}]});
 const valid=workflow({name:'test.csv',exampleText:'x,y\n1,2\n'});
 materializeExampleFiles(valid);
 assert.equal(Buffer.from(valid.examples[0].inputs.table.base64,'base64').toString(),'x,y\n1,2\n');
 for(const bad of [{name:'../file.csv',exampleText:'x'},{name:'empty.csv',exampleText:' '},
  {name:'bad.csv',exampleText:'x',base64:'AA=='},{name:'huge.csv',exampleText:'数'.repeat(3000)}]){
  assert.throws(()=>materializeExampleFiles(workflow(bad)));
 }
});

test('a particle preview rechecks original file, port, receipt and geometry at the time it is opened',async t=>{
 const dir=await temporary(t),session={id:randomUUID(),workflowAttachments:[]};
 const {bytes,info}=example();
 const {entry,file}=await attachment(dir,session,'microscope.png',bytes);
 const receipt={inputs:{photo:{name:entry.name,sha256:entry.sha256,bytes:bytes.length}}};
 const context={origin:'chat',attachments:{photo:entry.id}};
 const request={session,receipt,context,outputs:{result:sample}};
 const preview=await particles.preview(dir,request);
 assert.equal(preview.width,info.width);
 assert.equal(preview.height,info.height);
 assert.equal(preview.image,bytes.toString('base64'));
 assert.deepEqual(await structures(session,[file]),[{id:entry.id,width:info.width,height:info.height,bitDepth:8}]);
 for(const change of [
  req=>{req.receipt.inputs.photo.sha256='0'.repeat(64)},req=>{req.context.attachments.photo=randomUUID()},
  req=>{req.context.origin='example'},req=>{req.receipt.inputs.extra=req.receipt.inputs.photo},
  req=>{req.session.workflowAttachments[0].path=path.join(dir,'foreign.png')},
  req=>{req.outputs.result.particles[0].x_px=info.width},req=>{req.outputs.result.nm_per_px=.0001}
 ]){
  const invalid=structuredClone(request);change(invalid);
  await assert.rejects(particles.preview(dir,invalid),/颗粒预览数据不完整/);
 }
 await fs.writeFile(entry.path,Buffer.concat([bytes,Buffer.from('changed')]));
 await assert.rejects(particles.preview(dir,request),/附件内容已改变/);
});

test('switching presentation and file port order cannot repeat a successful tool run',async()=>{
 let executions=0;
 const execute=guardedExecutor(async()=>({receipt:String(++executions)}));
 const args={agentDigest:'1'.repeat(64),files:[{port:'image',id:'photo'},{port:'labels',id:'table'}],parameters:{nm_per_px:2,limit:4}};
 const call=opts=>execute('run_installed_agent',{...args,...opts});
 const first=await call({presentation:'preview'});
 const repeated=await call({presentation:'data',files:args.files.slice().reverse(),parameters:{limit:4,nm_per_px:2}});
 assert.equal(repeated.receipt,first.receipt);
 assert.equal(repeated.reused,true);
 assert.equal((await call({})).reused,true);
 assert.equal(executions,1);
 await call({agentDigest:'2'.repeat(64)});
 await call({parameters:{limit:7,nm_per_px:2}});
 await call({files:[{port:'image',id:'another'},args.files[1]]});
 assert.equal(executions,4);
 await assert.rejects(call({presentation:'invalid'}));
 assert.equal(executions,4);
});

test('skipped calls and failed agent receipts never count as completed work',async()=>{
 let count=0;
 const invoke=guardedExecutor(async()=>[{superseded:true},{error:'not ready'},{receipt:'ok'}][count++]);
 const run=()=>invoke('run_installed_agent',{agentDigest:'a'.repeat(64),files:[],parameters:{}});
 assert.equal((await run()).superseded,true);
 assert.equal((await run()).error,'not ready');
 assert.equal((await run()).receipt,'ok');
 assert.equal((await run()).reused,true);
 assert.equal(count,3);
});

test('real embedded labels, calibrated count, median and reopened original overlay agree end to end',
 {skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000},async t=>{
 const dir=await temporary(t),source=path.join(dir,'two-disks.png');
 const {bytes,info}=example();
 await fs.writeFile(source,bytes);
 // Deliberately supply the wrong scale in the simulated model's tool call.
 // The host must bind the user's one unambiguous calibration before execution.
 const implementation={
  title:'颗粒测量',description:'按等效圆直径计算颗粒中位粒径',task:'general/particle-median',
  inputs:{photo:{type:'file',extensions:['png']},nm_per_px:{type:'number'}},outputs:{result:{type:'object'}},
  python:{requires:['pillow','numpy','scikit-image'],source:[
   'from base64 import b64decode','from io import BytesIO','from PIL import Image',
   'import numpy as np','from skimage.measure import regionprops','',
   'def run(inputs):',
   '    image = np.array(Image.open(BytesIO(b64decode(inputs["photo"]["base64"]))).convert("L"))',
   '    labels = nexo_round_labels(image)',
   '    scale = inputs["nm_per_px"]',
   '    particles = [{"x_px": float(p.centroid[1]), "y_px": float(p.centroid[0]), "diameter_nm": float(p.equivalent_diameter_area * scale)} for p in regionprops(labels)]',
   '    ds = [p["diameter_nm"] for p in particles]',
   '    return {"result":{"count":len(ds), "d50_nm":float(np.median(ds)), "nm_per_px":scale, "particles":particles}}',
  ].join('\n')},
  examples:[{id:'disks',inputs:{photo:{exampleFile:'disks_png'},nm_per_px:1},checks:[{port:'result',path:['count'],equals:2}]}]
 };
 const tool=(name,args)=>({choices:[{finish_reason:'tool_calls',message:{tool_calls:[
  {id:randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}}
 ]}}]});
 const services=require('../app/models/services.cjs');
 let file,calls=0,authorCalls=0,repeat;
 t.mock.method(services,'callDeepSeek',async(_auth,_model,body)=>{
  assert(!JSON.stringify(body).includes(bytes.toString('base64')),'original bytes echoed into the authoring prompt');
  if(body.response_format){
   authorCalls++;
   return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({implementation})}}]};
  }
  if(repeat)return repeat(body);
  if(++calls===1)return tool('build_local_app',{specification:'按标尺换算直径，统计近圆颗粒数量和 D50。'});
  const receipt=JSON.parse(body.messages.findLast(row=>row.role==='tool').content);
  if(receipt.status!=='validated')throw Error('Expected one verified application before local measurement');
  return tool('run_installed_agent',{agentDigest:receipt.capability.ref.digest,files:[{port:'photo',id:file.id}],parameters:{nm_per_px:99}});
 });
 const {createStudio}=require('../shared/studio-core.cjs');
 const open=async()=>{
  const instance=createStudio({projectRoot:root,dataRoot:dir,emit(){},openPath(){},openExternal(){assert.fail('unexpected external action')}});
  await instance.initialize();
  return instance;
 };
 let studio=await open();
 try{
  const h=studio.handlers;
  await h.settingsSave({apiKey:'synthetic-local-only',model:'deepseek-flash',networkMode:'cloud',reasoningEffort:'none',cloudConsentVersion:1});
  const {id}=await h.createSession();
  [file]=(await h.attachWorkflowChatFiles({id,paths:[source]})).references;
  const result=await h.chat({id,text:'创建一个颗粒测量工具，并运行这张图。'+simple,references:[file.id]});
  assert.equal(result.agentRun.status,'completed',result.messages.at(-1).text);
  const card=result.messages.find(row=>row.marketResult?.particlePreview);
  assert(card);
  const preview=await h.marketParticlePreview({id,messageId:card.id});
  assert.equal(preview.count,2);
  assert.equal(preview.nm_per_px,2);
  const byX=preview.particles.slice().sort((a,b)=>a.x_px-b.x_px);
  for(const [i,disk] of info.disks.entries()){
   assert(Math.abs(byX[i].x_px-disk.x)<1);
   assert(Math.abs(byX[i].y_px-disk.y)<1);
   assert(Math.abs(byX[i].diameter_nm-2*disk.r*preview.nm_per_px)<8);
  }
  assert(Math.abs(preview.d50_nm-(byX[0].diameter_nm+byX[1].diameter_nm)/2)<1e-9);
  assert.match(result.messages.at(-1).text,/2 个颗粒/);
  assert(result.messages.at(-1).text.includes(String(+preview.d50_nm.toPrecision(5))));
  assert.equal(authorCalls,1);
  assert.equal(calls,2,'the validated local summary should not require another model request');
  await studio.close();
  studio=await open();
  const reopened=await studio.handlers.marketParticlePreview({id,messageId:card.id});
  assert.deepEqual(reopened,preview);
  assert((await fs.readFile(source)).equals(bytes));
  assert.equal(calls,2);

  // A new request cannot be answered by copying measurements from the last
  // image. Reject a claim with no receipt, then recover by running the tool.
  const second=path.join(dir,'another-image.png');
  await studio.handlers.credentialsKeychainLoad({provider:'deepseek',apiKey:'synthetic-local-only'});
  await fs.writeFile(second,bytes);
  const [next]=(await studio.handlers.attachWorkflowChatFiles({id,paths:[second]})).references;
  let attempts=0;
  repeat=body=>{
   const {workspace,recent_conversation}=JSON.parse(body.messages[1].content);
   assert.equal(workspace.installed_agents.length,1);
   assert.equal(workspace.installed_agents[0].ref.digest,card.marketResult.workflow.digest);
   assert.deepEqual(recent_conversation,[]);
   assert.equal(workspace.workflow_files[0].id,next.id);
   if(++attempts===1)return {choices:[{finish_reason:'stop',message:{content:'已检出 42 个颗粒。'}}]};
   assert.match(body.messages.at(-1).content,/回执/);
   return tool('run_installed_agent',{agentDigest:workspace.installed_agents[0].ref.digest,
    files:[{port:'photo',id:next.id}],parameters:{nm_per_px:99}});
  };
  const again=await studio.handlers.chat({id,text:'换张图，用上次的工具统计颗粒数和中位粒径。标尺 150 nm 对应 50 px。',references:[next.id]});
  assert.equal(again.agentRun.status,'completed',again.messages.at(-1).text);
  assert.equal(attempts,2);
  assert.equal(again.messages.filter(m=>m.marketResult).length,2);
  assert.match(again.messages.at(-1).text,/2 个颗粒/);
  assert.match(again.messages.at(-1).text,/3 nm\/px/);
 }finally{await studio.close()}
});

test('a previous workflow is resolved by version when multiple published Agents have the same title',async()=>{
 const ctx=require('../app/workflows/chat-capabilities.cjs').context;
 const entries=['another','wanted'].map(id=>({ref:{digest:id},agent:{title:'相同名称',description:'same',workflow:{digest:id+'-v1'}}}));
 const library={installedAgents:()=>entries,resolve:w=>({...w,title:'工具',description:'example',outputs:{},inputs:{file:{type:'file',extensions:['png']}}}),
  measurements:async()=>new Map(),summary:w=>({task:w.digest,inputs:w.inputs,outputs:{}})};
 const session={messages:[{marketResult:{receipt:'prior',workflow:{digest:'wanted-v1'}}}]};
 const input=[{id:'attached',filename:'input.png'}];
 const instruction='用上次的工具统计这张图的颗粒数。';
 assert.equal(chat.focused(instruction,input,true),true);
 const selected=await ctx(library,session,input,instruction);
 assert.equal(selected.previousAgent,'wanted');
 assert.equal(selected.capabilities[0].ref.digest,'wanted');
 entries.pop();
 const unavailable=await ctx(library,session,input,instruction);
 assert.equal(unavailable.previousWorkflow,'wanted-v1');
 assert.equal(unavailable.previousAgent,undefined);
 assert.equal((await ctx(library,session,input,'用已安装的其他工具')).previousWorkflow,undefined);
});

test('focused requests omit unrelated workspace contents from the model prompt',()=>{
 const {compactContext}=require('../app/agent/native-agent.cjs');
 for(const flag of ['focused_extension_run','focused_authoring']){
  const projected=compactContext({[flag]:true,selection:{title:'unrelated'},datasets:[{id:'unrelated'}],
   database_context:{notes:'unrelated'},literature:{title:'unrelated'},researchProfile:{title:'unrelated'},
   figures:[{id:'unrelated'}],workflow_files:[{id:'attached'}],installed_agents:[{title:'usable'}]});
  assert(!JSON.stringify(projected).includes('unrelated'));
  assert.equal(projected.workflow_files[0].id,'attached');
  assert.equal(projected.installed_agents[0].title,'usable');
 }
});

test('source evidence reports flags only and survives receipt compaction without copying cells',()=>{
 const {tableEvidence}=require('../app/workflows/chat-fixtures.cjs');
 const flags=tableEvidence(Buffer.from('id,source\nprivate-A,Fig. 7d estimated\nprivate-B,Fig. 7a text'),'csv');
 assert.deepEqual(flags,{includesEstimates:true});
 assert.deepEqual(tableEvidence(Buffer.from('名称\t数据来源\nA\t模拟数据\nB\t读图估算'),'tsv'),{includesEstimates:true,includesSynthetic:true});
 assert.deepEqual(tableEvidence(Buffer.from('value,origin\nA,synthetic sample'),'csv'),{includesSynthetic:true});
 for(const table of ['id,source\nA,not estimated','id,source\nA,text','sample,value\nestimated,12','id,source\nA,"field,estimated"'])
  assert.equal(tableEvidence(Buffer.from(table),'csv'),undefined);
 const {append}=require('../app/agent/task-checkpoint.cjs');
 const [row]=append([],{command:{tool:'run_installed_agent',args:{}},result:{receipt:'ok',tableEvidence:{dataset:flags},outputs:'x'.repeat(20000)}});
 assert.equal(row.result.truncated,true);
 assert.deepEqual(row.result.tableEvidence.dataset,flags);
});
