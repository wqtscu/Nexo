'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..');
const {createStudio}=require('../studio-core.cjs');
const files=require('../../app/agent/agent-files.cjs');
const discovery=require('../../app/research/local-discovery.cjs');
const {attach}=require('../../app/workflows/chat-capabilities.cjs');
const batch=require('../../app/agent/reference-batch.cjs');
async function setup(t){
 const base=await fs.mkdtemp(path.join(root,'build','recovery-'));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));
 return base;
}
test('moved grant: scoped listing stays available, picker cancellation preserves state, reconnect survives restart',async t=>{
 const base=await setup(t),old=path.join(base,'Neox data'),moved=path.join(base,'Nexo data');
 await fs.mkdir(old);await fs.writeFile(path.join(old,'xy.csv'),'x,y\n1,3\n');
 let pick=old;
 const make=()=>createStudio({projectRoot:root,dataRoot:path.join(base,'user'),workflowData:path.join(base,'wf'),emit(){},dialog:async()=>pick?{filePaths:[pick]}:{canceled:true},openPath(){},openExternal(){throw Error('offline')}});
 let studio=make();t.after(()=>studio.close());await studio.initialize();let h=studio.handlers;
 const {session,projectId}=await h.projectOpen();const id=session.id;
 await h.chat({id,text:'/记住 继续原始腐蚀项目'});
 const originalFolder=(await h.folderProjects()).projects[0].folders[0].dataFolderId;
 await fs.rename(old,moved);const args={projectId,folderId:projectId};
 const bad=await h.projectFolderFiles(args);
 assert.match(bad.warnings.join(''),/重新连接/);
 const mixed=await files.searchFiles([{id:'lost',path:old},{id:'ok',path:moved}],{});
 assert.equal(mixed.files[0].name,'xy.csv');assert.equal(mixed.warnings.length,1);
 pick=null;assert.ok((await h.projectOpen({projectId,activate:false})).canceled);
 assert.ok((await h.projectFolderFiles(args)).warnings.length);
 pick=moved;await h.projectOpen({projectId,activate:false});
 await studio.close();studio=make();await studio.initialize();h=studio.handlers;
 assert.equal((await h.folderProjects()).projects[0].folders[0].dataFolderId,originalFolder);
 assert.equal((await h.projectFolderFiles(args)).files[0].name,'xy.csv');
 assert.match((await h.sessionGet({id})).messages[0].text,/原始腐蚀项目/);
 assert.equal(await fs.readFile(path.join(moved,'xy.csv'),'utf8'),'x,y\n1,3\n');
});
test('selected attachment roots are bound to their session and exact bytes even after the source disappears',async t=>{
 const dir=await setup(t),s={id:crypto.randomUUID()};
 const original=path.join(dir,'table.csv');
 await fs.writeFile(original,'A,B\n1,2\n');const refs=await attach(s,dir,[original]);await fs.unlink(original);
 const roots=files.selectedRoots(s,refs,dir),id=refs[0].id;
 assert.equal((await files.searchFiles(roots,{})).files[0].source,'chat_attachment');
 assert.equal((await files.readText(roots,{rootId:id,path:'table.csv'})).text,'A,B\n1,2\n');
 await assert.rejects(files.resolveFile(roots,id,'other.csv'));
 await assert.rejects(files.resolveFile(roots,id,'../table.csv'));
 assert.deepEqual(files.selectedRoots(s,[],dir),[]);
 assert.deepEqual(files.selectedRoots({id:crypto.randomUUID()},refs,dir),[]);
 await fs.writeFile(s.workflowAttachments[0].path,'changed');
 await assert.rejects(files.resolveFile(roots,id,'table.csv'),/校验/);
});
test('search distinguishes identical titles, scopes hidden chats and retrieves body, project, attachment and synonyms',()=>{
 const messages=[{id:'m',role:'user',text:'帮我比较容量保持率，参照电池原表',workflowFiles:[{name:'test.ndax'}]}];
 const chats=[{id:'a',title:'分析',messages},{id:'b',title:'分析',messages:[]},{id:'c',researchProjectId:'hidden',messages}];
 for(const key of ['容量保持率','capacity retention','新威','test.ndax']){
  const results=discovery.search(chats,key,{hidden:new Set(['hidden'])});
  assert.equal(results.length,1);assert.equal(results[0].messageId,'m');assert.equal(results[0].id,'a');
 }
 assert.equal(discovery.search([{id:'local',messages:[{...messages[0],knowledgeLocal:true}]}],'容量保持率').length,0);
});
test('natural memory recall is local, traceable, editable and removable. Library failures are scoped',async t=>{
 const base=await setup(t);let s={id:'case',title:'研究进展',messages:[]};
 const h={folderProjects:async()=>({projects:[]}),literatureProjects:async()=>({projects:[{id:'lib',name:'材料'},{id:'private',name:'受限'}]}),
  literatureSearch:async a=>{assert.equal(a.retrieval,'lexical');if(a.projectId==='private')throw Error('无权限');return {items:[{title:'Cathodes',page:2,chunkId:'p2',text:'lithium'}]};}};
 const service=require('../../app/research/knowledge-service.cjs').install({handlers:h,getRoot:()=>base,authRoot:base,current:()=>s,sessions:()=>[s],publicSession:x=>x});
 t.after(()=>service.close());
 const ask=async text=>(await service.command(s,text)).messages.at(-1).text;
 await ask('/研究问题 金属腐蚀的来源？');
 assert.match(await ask('我之前记录的金属腐蚀研究问题是什么？'),/金属腐蚀的来源/);
 assert.match(await ask('在文献库搜索 lithium'),/Cathodes.*页 2.*p2[\s\S]*无读取权限/);
 assert.match(await ask('我的课题组空间里记得腐蚀吗'),/没有访问/);
 await ask('实验发现：电极曲线分成两个系列');
 assert.match(await ask('实验发现：电极曲线分成两个系列'),/未重复/);
 const board=()=>h.researchSpace({action:'board'});const item=(await board()).objects.find(x=>x.kind==='memory');
 assert.equal(item.origin.sourceId,s.id);
 const update=await h.researchSpace({...item,action:'save',title:'已更正',body:'已排除'});
 await assert.rejects(h.researchSpace({...item,action:'forget',confirm:true}),/版本/);
 await h.researchSpace({...update,action:'forget',confirm:true});assert.equal((await board()).objects.length,1);
 assert.deepEqual((await h.researchSpace({action:'history',id:item.id})).versions,[]);
});
test('reference mapping preserves independent measured and fit columns and never manufactures Bode magnitude',()=>{
 const spec=batch.plan({start:4,end:70,width:4,headers:[['f / Hz','phase / degree','',''],['','0% Si','','0% Fit']]},'bode');
 assert.equal(spec.cellRange,'A4:D70');assert.equal(spec.pairs.length,2);assert.equal(spec.pairs[1][3],1);
 assert.match(spec.note,/未绘制/);
 assert.equal(batch.plan({start:2,end:70,width:4,headers:[['A','B','C','D']]},'bode'),null);
 assert.equal(batch.kind('random.png'),undefined);
});


test('local chat selects Neware and retries a pinned run with its stored copy, never the former source',
 {skip:process.platform!=='darwin'||process.arch!=='arm64',timeout:90000},async t=>{
 const base=await fs.mkdtemp(path.join(root,'build','neware-retry-')),catalog=path.join(base,'catalog');
 require('../../scripts/build-official-agents.cjs').build(catalog);
 const studio=createStudio({projectRoot:root,dataRoot:base,workflowData:path.join(base,'wf'),agentCatalog:catalog,emit(){},
  dialog:async()=>({canceled:true}),openPath(){},openExternal(){throw Error('offline')}});
 t.after(async()=>{await studio.close();await fs.rm(base,{recursive:true,force:true})});
 await studio.initialize();
 const h=studio.handlers,ref=(await h.marketList()).items.find(x=>x.id==='nexo/neware-review').ref;
 await h.marketInstall({ref});
 for(const pinned of [false,true]){
  const {id}=pinned?await h.marketStart({ref}):await h.createSession();
  const source=path.join(base,'input.nda');
  await fs.copyFile(path.join(root,'resources/samples/synthetic-cycling.nda'),source);
  const {references}=await h.attachWorkflowChatFiles({id,paths:[source]});
  await fs.unlink(source);
  const first=await h.chat({id,text:'请分析新威循环容量保持率',references:references.map(f=>f.id)});
  const msg=first.messages.findLast(m=>m.marketResult);
  assert.ok(msg?.marketResult.receipt,JSON.stringify({pinned,answer:first.messages.at(-1)?.text,status:first.agentRun?.status}));
  assert.match(msg.text,/放电容量保持率.*mAh[\s\S]*第 1 圈 80%/);
  if(pinned){
   const again=await h.chat({id,text:'重试'});
   assert.equal(again.messages.filter(m=>m.marketResult).length,2);
   assert.equal(again.messages.findLast(m=>m.role==='user').workflowFiles[0].id,references[0].id);
  }
 }
});
test('history is local to visible chats, handles archived grants and reports unreadable collections',async t=>{
 const base=await setup(t),s={id:'new',messages:[]};
 const prior={id:'previous',title:'分析',messages:[{role:'user',text:'腐蚀图的容量保持率',id:'m'}]};
 const h={folderProjects:async()=>({projects:[{id:'hidden',archived:true,folders:[{id:'grant'}]}]}),
  literatureProjects:async()=>({projects:[{id:'blocked'}]}),literatureSearch:async()=>{throw Error('EACCES')}};
 const service=require('../../app/research/knowledge-service.cjs').install({handlers:h,getRoot:()=>base,authRoot:base,current:()=>s,
  sessions:()=>[s,prior,{...prior,id:'private',projectRootId:'grant'}],publicSession:x=>x});
 t.after(()=>service.close());
 const ask=async text=>(await service.command(s,text)).messages.at(-1).text;
 assert.deepEqual((await h.chatSearch({query:'容量保持率'})).items.map(i=>i.id),['previous']);
 assert.match(await ask('帮我找之前的腐蚀图聊天'),/previous[\s\S]*容量保持率/);
 assert.match(await ask('在文献库搜索 lithium'),/无法判断是否存在[\s\S]*无读取权限/);
});
