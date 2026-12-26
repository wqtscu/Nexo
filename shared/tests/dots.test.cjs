'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const paste=require('../../app/agent/pasted-input.cjs');
const trace=require('../../app/data/provenance.cjs');
const root=path.resolve(__dirname,'../..');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
async function fixture(t){
 const build=path.join(root,'build');await fs.mkdir(build,{recursive:true});
 const dir=await fs.mkdtemp(path.join(build,'dots-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 return fs.realpath(dir);
}
test('Dots tracks only visible conversations, deduplicates unchanged work, supports pause and resume',async t=>{
 const dir=await fixture(t);
 const chat={id:'a',title:'one',messages:[{role:'user',text:'金属腐蚀的容量保持率',id:'m'}],agentRun:{status:'failed'}};
 const other={id:'b',title:'other',messages:[]},archived={...chat,id:'arc',projectRootId:'child'};
 const handlers={folderProjects:async()=>({projects:[{id:'old',archived:true,folders:[{id:'child'}]}]}),
  pinSession:async({pinned})=>{chat.pinned=pinned},renameSession:async({title})=>{chat.title=title}};
 const service=require('../../app/research/knowledge-service.cjs').install({handlers,sessions:()=>[chat,other,archived],getRoot:()=>dir,authRoot:dir,publicSession:s=>s});
 t.after(()=>service.close());
 const run=handlers.researchSpace,board=()=>run({action:'dots'});
 const ask=async text=>(await service.command(other,text)).messages.at(-1).text;
 assert.deepEqual((await run({action:'dots',query:'容量保持率'})).rows.map(x=>x.id),['a']);
 await assert.rejects(run({action:'dotManage',id:'arc',operation:'pin',pinned:true}),/不可用/);
 await run({action:'dotManage',id:'a',operation:'pin',pinned:true});
 await run({action:'dotManage',id:'a',operation:'rename',title:'test'});
 assert.equal((await board()).rows[0].title,'test');
 assert.match(await ask('哪些对话失败了'),/待处理/);
 assert.match(await ask('每小时跟踪金属腐蚀相关对话'),/已开始/);
 assert.match(await ask('每小时跟踪金属腐蚀相关对话'),/未重复/);
 const {space,tasks,activity}=await board();assert.equal(tasks.length,1);
 assert.deepEqual(activity[0].items.map(x=>x.chatId),['a']);
 const task={id:tasks[0].id,space};
 await run({...task,action:'run'});assert.equal((await board()).activity.length,1);
 const toggle=async()=>run({...task,action:'toggle',version:(await board()).tasks[0].version});
 await toggle();chat.messages.push({role:'assistant',text:'result'});
 await run({...task,action:'run'});assert.equal((await board()).activity.length,1);
 await toggle();await run({...task,action:'run'});assert.equal((await board()).activity.length,2);
 chat.projectRootId='child';assert.equal((await board()).activity[0].items.length,0);
 const group=await run({action:'createSpace',kind:'group',name:'team'});
 await assert.rejects(run({action:'follow',mode:'conversations',query:'*',space:group.id}),/个人/);
});
test('Finder address and single-use discovery: no implicit roots, links or private locations',{skip:process.platform!=='darwin'},async t=>{
 const dir=await fixture(t),sub=path.join(dir,'Nexo test data');
 await fs.mkdir(sub);await fs.writeFile(path.join(sub,'one.xlsx'),'one');
 await fs.writeFile(path.join(sub,'two.xlsx'),'two');
 await fs.symlink(path.join(sub,'two.xlsx'),path.join(sub,'shortcut.xlsx'));
 const prompt='读取这个里面的 Excel 文件 参考给出的图片的风格进行重新绘制';
 const request=paste.address("'"+sub+"' "+prompt);
 assert.deepEqual(request,{file:sub,prompt});
 assert.equal(paste.address(pathToFileURL(sub).href).file,sub);
 assert.equal(paste.address(sub.replace(/ /g,'\\ ')+' 读取表格').file,sub);
 assert.equal(paste.address('不要读取 "'+sub+'"'),undefined);
 assert.equal(paste.address('/回忆 金属腐蚀'),undefined);
 assert.equal(paste.address('这是示例 "'+sub+'" 请读取'),undefined);
 const s={};assert.match((await paste.resolve({s,request,refs:[]})).notice,/多个候选/);assert.deepEqual(s,{});
 assert.match((await paste.resolve({s,request,refs:[],storeBuild:true})).notice,/选择器/);
 assert.equal((await paste.inventory(dir)).files.length,2);
 await assert.rejects(paste.inventory(path.join(sub,'shortcut.xlsx')),/链接/);
 await assert.rejects(paste.inventory(require('node:os').homedir()),/用户主目录/);
});
test('portable recipe integrity and workflow data exports',()=>{
 const sha256=hash('source'),receipt={id:'r',inputs:{file:{name:'/Users/lab/a.ndax',sha256},number:{sha256:hash('1')}},workflow:{digest:hash('workflow')},resultDigest:hash('results')};
 const raw={results:[1,2]},out=trace.workflowResult(receipt,raw);
 assert.deepEqual(raw,{results:[1,2]});
 const marker=trace.extract(Buffer.from(JSON.stringify(out)));
 assert.equal(marker.sources[0].name,'a.ndax');assert.equal(marker.sources[0].sha256,sha256);
 assert.equal(marker.method,'workflow');assert.equal(marker.sources.length,1);
 assert.throws(()=>trace.extract(Buffer.from(out._nexo.token+'0')),/已被改动/);
 assert.equal(trace.extract(Buffer.from('legacy image')),null);
});
test('moved file and same-name replacement are distinguished even if a marker was transplanted',{skip:process.platform!=='darwin'},async t=>{
 const dir=await fixture(t),file=path.join(dir,'a.png'),sha256=hash('original');
 const recipe=trace.create([{data:'snapshot.csv',input_sha256:hash('csv'),origin:{name:'one.xlsx',sha256,sheet:'表',range:'A2:B8'}}],'plot');
 await fs.writeFile(file,'modified'+recipe.token);await fs.writeFile(path.join(dir,'one.xlsx'),'other');
 const moved=path.join(dir,'renamed.xlsx');await fs.writeFile(moved,'original');
 const request=paste.traceRequest('溯源 "'+file+'" 在 "'+dir+'"');
 const text=await trace.lookup({...request,sessions:[],inventory:paste.inventory});
 assert.match(text,/文件自述/);assert.match(text,/同名文件内容已变/);assert.match(text,/renamed.xlsx/);assert.match(text,/表!A2:B8/);
 assert.doesNotMatch(text,/本机记录一致/);
});

test('gallery reconstructs historical successful tools and collapses revisions without modifying messages',()=>{
 const {project}=require('../../app/figures/conversation-gallery.cjs');
 const f=(id,versions)=>({id,versions:versions.map(id=>({id}))});
 const m=(id,figureId,artifactId,runId='r')=>({id,role:'assistant',kind:'agent_tool',status:'completed',figureId,artifactId,runId});
 const history=[m('m0','old','o','prev'),m('m1','a','a1'),m('m2','b','b1'),m('m3','a','a2'),
  {...m('m4','b','b1'),kind:'agent'}];
 const copy=structuredClone(history);
 const result=project(history,[f('old',['o']),f('a',['a1','a2']),f('b',['b1'])]);
 assert.deepEqual(result.at(-1).figureGroup.map(x=>x.artifactId),['a2','b1']);
 assert.deepEqual(history,copy);
 const local=project([{id:'summary',role:'assistant',figureResults:[history[1],history[2]]}],[f('a',['a1']),f('b',['b1'])]);
 assert.equal(local[0].figureGroup.length,2);
});
test('new chat titles derive from first task and retain manual edits and existing conversations',()=>{
 const {assign}=require('../../app/workspace/task-title.cjs');
 const s={messages:[],title:'新聊天',titleSource:'placeholder'};
 assign(s,"'/Users/test/Desktop/Nexo test data' 读取这个里面的 Excel 文件 参考给出的图片的风格进行重新绘制",['Lab-数据-图片.xlsx']);
 assert.match(s.title,/重绘 Excel · Lab/);assert.doesNotMatch(s.title,/Users/);
 const title=s.title;assign(s,'改个颜色');assert.equal(s.title,title);
 for(const value of [{titleSource:'manual'},{messages:[{role:'user'}]}]){
  const old={...value,title:'保留'};assign(old,'请帮我画图');assert.equal(old.title,'保留');
 }
 const pinned={titleSet:true,titleSource:'fixed',messages:[]};
 assign(pinned,'请分析循环容量保持率',['AB.ndax']);assert.match(pinned.title,/保持率.*AB.ndax/);
});
test('run budget renews only for new progress, never for reused receipts',async()=>{
 const {runAgent}=require('../../app/agent/workspace-agent.cjs');
 for(const reused of [true,false]){
  let executed=0,extended=0;
  await runAgent({maxSteps:2,progressLimit:4,context:async()=>({}),onStep:async()=>{},
   execute:async()=>({artifactId:String(++executed),reused}),next:async({remaining})=>remaining?{tool:'plot',args:{}}:{message:'done'},
   onExtend:async()=>extended++});
  assert.equal(executed,reused?2:4);assert.equal(extended,reused?0:1);
 }
});
test('reference batch repairs layout once and keeps an independent sheet after missing values',async()=>{
 const {run}=require('../../app/agent/reference-batch.cjs');
 const names=['白光','PD','MS'];
 const source={sheets:names.map((name,i)=>({name,width:2,start:2,end:10,headers:[['X',['Y','Y:1','Y'][i]]]})),profiles:names.map(id=>({id,colors:[],ratio:1.4}))};
 const tries=[];
 const summary=await run({file:{id:'a',name:'file.xlsx'},images:names.map(id=>({id,title:id+'.png'})),signal:new AbortController().signal,
  source,progress(){},append(){},invoke:async(tool,args)=>{
   if(tool==='import_file')return {dataset_id:args.sheet};
   tries.push(args.title);
   if(args.title==='白光')throw Error('No valid XY');
   if(args.title==='PD'&&args.code.includes('tight_layout'))throw Error('tight_layout failed');
   return {artifactId:'true'};
  }});
 assert.deepEqual(tries,['白光','PD','PD','MS']);assert.deepEqual(summary.completed,['PD','MS']);assert.deepEqual(summary.recovered,['PD']);
});
test('PNG checksum byte is never part of the base64url payload',()=>{
 const recipe=trace.create([{input_sha256:hash('data'),data:'data.csv'}],'script');
 const text=Buffer.from('NexoSource\0'+recipe.token),header=Buffer.alloc(8);
 header.writeUInt32BE(text.length);header.write('tEXt',4);
 const bytes=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),header,text,Buffer.from('h123')]);
 assert.equal(trace.extract(bytes).id,recipe.id);
});
