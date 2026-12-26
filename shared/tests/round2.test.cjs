'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),crypto=require('node:crypto');
const {build}=require('./test-paths.cjs');
const {intent,install,ranked}=require('../../app/research/chat-evidence.cjs');
const {pageTarget}=require('../../app/agent/turn-evidence.cjs');
const {project}=require('../../app/figures/conversation-gallery.cjs');
const {delimitedOptions}=require('../../app/data/file-imports.cjs');

test('current context is not a search command, explicit history and Dots can request evidence',()=>{
 for(const text of ['请用本聊天已有的 Lab.xlsx，查找 Bode图','请沿用本会话的 UCI-wine.csv，核查全文件'])assert.equal(intent(text),'current');
 assert.equal(intent('帮我找之前的腐蚀图聊天'),'search');
 assert.equal(intent('请从我刚才分析公开 UCI Iris 的聊天中，找到最后核实的两页报告。只读，不新建项目。'),'report');
 const hits=ranked([{id:'a',title:'UCI-iris.csv'},{id:'b',title:'UCI Wine 核查最新报告'}],'找之前的 UCI Iris 聊天的最新报告');
 assert.deepEqual(hits.map(x=>x.id),['a']);
 assert.equal(pageTarget('最近的完整两页报告'),2);
 assert.equal(pageTarget('第 3 列'),undefined);
});
test('read-only search bypasses queued writes and does not grant write access',async()=>{
 const d=require('../../app/runtime/native-dispatch.cjs').createDispatcher();
 let release;
 const long=d.submit({method:'update',params:{}},()=>new Promise(resolve=>{release=resolve}));
 await new Promise(resolve=>setImmediate(resolve));
 try{
  assert.equal(await d.submit({method:'chatSearch',params:{query:'UCI-iris'}},()=>42),42);
 }finally{release();await long}
});
test('only digest-checked visible report versions can be opened, old one page excluded',async t=>{
 await fs.mkdir(build,{recursive:true});const root=await fs.mkdtemp(path.join(build,'round2-reports-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const s={id:'new',messages:[]},src={id:'src',title:'UCI-iris.csv',figures:[{id:'f',title:'Iris 报告',versions:[]}]};
 const handlers={};let list=[s,src];
 for(let n of [1,2]){
  const out=path.join(root,'projects','src','art'+n);
  await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,'figure.pdf'),String(n));
  src.figures[0].versions.push({out,createdAt:n,id:'v'+n,versionNumber:n,project:{reproducibility:{expected_figures:{pdf:crypto.createHash('sha256').update(String(n)).digest('hex')}}}});
 }
 const find=install({handlers,getRoot:()=>root,visible:async()=>list,engine:async({path:file})=>({pages:Number(await fs.readFile(file)),text:['第 3 列\n类别 n 中位数 (cm)\n样本 50 1.50']})});
 const answer=await find(s,'找到 UCI Iris 聊天里最新的两页报告');
 assert.match(answer.reply,/第 3 列[\s\S]*1\.50/);assert.equal(answer.links[0].artifactId,'v2');
 s.messages.push({id:'m',knowledgeLocal:true,chatSources:answer.links});
 const req={id:'new',messageId:'m',sessionId:'src',artifactId:'v2'};
 const file=await handlers.chatSource(req);assert.equal(path.basename(file.path),'figure.pdf');
 await assert.rejects(handlers.chatSource({...req,artifactId:'v1'}));
 const {dispatch}=require('../../windows/protocol.cjs');
 const reveal=(changes={},allow=true)=>dispatch(handlers,{id:'ui-1',method:'chatSource',params:{...req,...changes}},async(method,args)=>{
  assert.equal(method,'openPath');assert.equal(args.path,file.path);return allow;
 });
 assert.deepEqual(await reveal({path:'not-a-registered-file.pdf'}),{revealed:true});
 assert.deepEqual(await reveal({},false),{revealed:false});
 await assert.rejects(reveal({artifactId:'v1'}));
 await fs.writeFile(file.path,'changed');await assert.rejects(handlers.chatSource(req));
 await assert.rejects(reveal());
 list=[s];await assert.rejects(handlers.chatSource(req));
});
test('no-header routing is source specific, CSV position and Excel labels stay separate',()=>{
 assert.equal(delimitedOptions({path:'test.csv'},'无表头').headerMode,'none');
 assert.equal(delimitedOptions({path:'other.csv'},'test.csv 无表头').headerMode,undefined);
 assert.equal(delimitedOptions({path:'test.csv',headerMode:'column_letters'},'').headerMode,'none');
 assert.equal(delimitedOptions({path:'test.csv'},'第一行作为表头').headerMode,'labels');
});
test('read-only script inspection never claims an earlier result as new; keep retry evidence',()=>{
 const u={id:'u',role:'user',createdAt:10,runId:'r'};
 const step={kind:'agent_tool',role:'assistant',status:'completed',runId:'r'};
 const old={figureId:'previous',artifactId:'v'};
 const view=project([u,{...step,id:'a',tool:'read_plot_code',figureId:'read'},
  {...step,id:'b',tool:'inspect_data',status:'failed',text:'requestedAs'},
  {...step,id:'c',tool:'inspect_data',receipt:{detail:'U25'}},{...step,id:'d',tool:'inspect_data',receipt:{detail:'V25'}},
  {role:'assistant',id:'e',kind:'agent',runId:'r',...old}],[{id:'previous',versions:[{id:'v',createdAt:1}]}]);
 assert.equal(view.at(-1).figureGroup,undefined);assert.equal(view.at(-1).figureId,undefined);
 assert.match(view[2].attempts[0].summary,/后续已成功/);
 assert.deepEqual(view[3].attempts.map(x=>x.detail),['U25','V25']);
});
test('six workbook results survive a failed plot and a layout retry, without inventing Bode magnitude',async()=>{
 const b=require('../../app/agent/reference-batch.cjs');
 const sheets=Array.from({length:6},(_,i)=>({name:['Bode图','MS','Nyquist','PD','白光干涉图','腐蚀速率柱状图'][i],width:[2,2,2,2,2,4][i],start:2,end:5,
 headers:[[['Hz','-phase degree'],['X','Y'],['X','Y'],['X','Y:a'],['X','Y'],['腐蚀速率','均方差','重复','样品']][i],['','1% Fit'],['','1% Si']]}));
 for(const i of [0,2]){sheets[i].headers[1]=['','1% Si','','1% Fit'];sheets[i].width=4;}
 const images=sheets.map((s,i)=>({title:s.name+'.png',id:i}));
 const outputs=[],source={sheets,profiles:images.map(({id})=>({id,ratio:1,colors:[]}))};
 let attempts=0;
 const args={file:{name:'w.xlsx',id:'w'},images,source,signal:new AbortController().signal,
  progress:()=>{},append:(line,meta)=>outputs.push({line,meta}),invoke:async(method,a)=>{
   if(method==='import_file')return {dataset_id:a.sheet};
   if(!attempts++)throw Error('layout');
   return {artifactId:a.title,figureId:a.title};
  }};
 const result=await b.run(args);assert.deepEqual(result.audit,[]);assert.equal(result.completed.length,6);
 assert.equal(result.recovered.length,1);assert.match(outputs[0].line,/阻抗模值/);
 const partial=await b.run({...args,invoke:async(name,a)=>{if(a.sheet==='MS')throw Error('missing');return args.invoke(name,a)}});
 assert.equal(partial.completed.length,5);assert.equal(partial.audit.length,1);
});
