const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'../..'),{createStudio}=require('../studio-core.cjs');
test('duplicate legacy project IDs keep the existing folder and preserve chat identity',async()=>{
 const base=await fs.mkdtemp(path.join(root,'build','folder-duplicate-')),folder=path.join(base,'valid');await fs.mkdir(folder);await fs.writeFile(path.join(folder,'raw.csv'),'x,y\n1,2\n');
 const rows=[{id:'same',name:'Batterydata',path:path.join(base,'gone'),createdAt:1},{id:'same',name:'Batterydata',path:folder,createdAt:2}];await fs.writeFile(path.join(base,'folder-projects.json'),JSON.stringify(rows));
 const sessions=[{id:'chat',projectRootId:'same',agentFolders:[{id:'same',name:'Batterydata',path:folder}],messages:[{text:'preserve'}]}],handlers={};
 const module=require('../../app/workspace/folder-projects.cjs').install({handlers,root:()=>base,sessions:()=>sessions,saveSessions:async()=>{}});await module.initialize();
 assert.deepEqual(module.list().map(p=>[p.id,p.path]),[['same',folder]]);assert.equal(sessions[0].projectRootId,'same');assert.equal(sessions[0].messages[0].text,'preserve');assert.equal(await fs.readFile(path.join(folder,'raw.csv'),'utf8'),'x,y\n1,2\n');assert.deepEqual(JSON.parse(await fs.readFile(path.join(base,'folder-projects.json.bak'),'utf8')),rows);
 await fs.rm(base,{recursive:true,force:true});
});
test('folder projects contain independent chats, pins and stable local grants',async t=>{
 const base=path.join(root,'build/v'+require('../../package.json').version,'folder-chats-'+Date.now()),folder=path.join(base,'Research'),dataRoot=path.join(base,'state');
 await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,'raw.csv'),'x,y\n1,2\n');
 const options={projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({filePaths:[folder]}),openPath:()=>{},openExternal:()=>{}};
 let studio=createStudio(options);await studio.initialize();let h=studio.handlers;const standalone=await h.createSession();
 const opened=await h.projectOpen(),first=opened.session,projectId=first.projectRootId;
 assert.equal(opened.projects[0].chatCount,1,'projectOpen includes the draft it just created');
 assert.notEqual(first.id,standalone.id);assert.equal(first.title,'新聊天');assert.equal(first.titleSource,'placeholder');
 assert.equal(first.focusMode,'chat');assert.equal((await h.folderProjects()).projects.length,1);
 await t.test('parallel new project chats reuse one untouched draft in this project only',async()=>{
  const items=await Promise.all(Array.from({length:12},()=>h.createSession({projectId})));
  assert(items.every(x=>x.id===first.id));assert.equal((await h.createSession()).id,standalone.id);
 });
 await h.renameSession({id:first.id,title:'容量分析'});const second=await h.createSession({projectId});assert.notEqual(first.id,second.id);
 await h.renameSession({id:second.id,title:'循环寿命'});await h.pinSession({id:first.id,pinned:true});
 await t.test('project rename and pin change navigation only, never rename the disk folder',async()=>{
  await h.projectUpdate({projectId,name:'电池数据',pinned:true});const project=(await h.folderProjects()).projects[0];
  assert.equal(project.name,'电池数据');assert(project.pinned);assert.equal(project.path,folder);assert((await fs.stat(folder)).isDirectory());
  assert.equal((await h.sessionGet({id:first.id})).projectName,'电池数据');
  await assert.rejects(h.projectUpdate({projectId,name:'\n'}));await assert.rejects(h.projectUpdate({projectId,pinned:'yes'}));
 });
 await t.test('pins and named chats survive reopening without duplicate project rows',async()=>{
  studio.close();studio=createStudio(options);await studio.initialize();h=studio.handlers;
  const b=await h.bootstrap({summaries:true});assert(b.sessions.find(s=>s.id===first.id).pinned);assert.equal(b.folderProjects[0].chatCount,2);assert(b.folderProjects[0].pinned);assert.equal(b.folderProjects[0].name,'电池数据');
  await h.projectOpen();assert.equal((await h.folderProjects()).projects.length,1);assert.equal((await h.bootstrap()).sessions.length,3);
 });
 await t.test('moving a chat changes only its folder grant, not its content or original files',async()=>{
  const before=await h.sessionGet({id:first.id});await h.moveSession({id:first.id,projectId:''});const after=await h.sessionGet({id:first.id});
  assert.equal(after.projectRootId,undefined);assert.deepEqual(after.messages,before.messages);assert.deepEqual(after.config,before.config);assert(after.pinned);
  await h.moveSession({id:first.id,projectId});assert.equal((await h.sessionGet({id:first.id})).projectRootId,projectId);
 });
 await t.test('revoking a local folder preserves the shared project, chats and raw data',async()=>{
  await h.projectRemove({projectId});
  const [project]=(await h.folderProjects()).projects;
  assert.equal(project.id,projectId);assert.deepEqual(project.folders,[]);
  const b=await h.bootstrap();assert.equal(b.sessions.length,3);assert(b.sessions.every(s=>!s.projectRootId));
  assert.equal(await fs.readFile(path.join(folder,'raw.csv'),'utf8'),'x,y\n1,2\n');
  await h.projectOpen({projectId,activate:false});
  const [restored]=(await h.folderProjects()).projects;
  assert.equal(restored.id,projectId);assert.equal(restored.path,folder);
 });
 studio.close();
});
test('Chat and Database share project IDs and data immediately, including after restarting',async t=>{
 const base=await fs.mkdtemp(path.join(root,'build','shared-project-'));
 const folder=path.join(base,'Scoped research'),dataRoot=path.join(base,'state');
 await fs.mkdir(folder);await fs.writeFile(path.join(folder,'sample.csv'),'voltage,current\n1,2\n3,4\n');
 const options={projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({filePaths:[folder]}),openPath:()=>{},openExternal:()=>{}};
 let studio=createStudio(options);
 t.after(async()=>{await studio.close();await fs.rm(base,{recursive:true,force:true});});
 await studio.initialize();
 let h=studio.handlers;
 const database=await h.notebookProjectCreate({name:'Project without a disk path'});
 const namedChat=await h.createSession({projectId:database.id});
 assert.equal(namedChat.researchProjectId,database.id);
 assert(!namedChat.projectRootId);
 assert.deepEqual((await h.folderProjects()).projects.map(p=>[p.id,p.chatCount,p.folders.length]),[[database.id,1,0]]);
 const {session,projectId}=await h.projectOpen();
 assert.equal(session.researchProjectId,projectId);
 const lab=await h.notebookState({project_id:projectId});
 assert(lab.projects.some(p=>p.id===projectId&&p.payload.name==='Scoped research'));
 const rootGrant=(await h.researchProjects()).workspaceProjects.find(p=>p.id===projectId).folders[0];
 assert.equal((await h.projectFolderFiles({projectId,folderId:rootGrant.id})).files[0].path,'sample.csv');
 await assert.rejects(h.projectFolderFiles({projectId:database.id,folderId:rootGrant.id}),/不属于/);
 const preview=await h.projectFolderFilePreview({projectId,folderId:rootGrant.id,relative:'sample.csv'});
 assert.equal(preview.staged,false);
 assert.equal(await fs.readFile(preview.path,'utf8'),'voltage,current\n1,2\n3,4\n');
 assert.equal((await h.notebookDatabaseState({project_id:projectId})).datasets.length,0);
 await assert.rejects(h.projectFolderFilePreview({projectId,folderId:rootGrant.id,relative:'../sample.csv'}),/超出授权/);
 await assert.rejects(h.projectFolderFilePreview({projectId:database.id,folderId:rootGrant.id,relative:'sample.csv'}),/不属于/);
 const entry=await h.labRecord({project_id:projectId,kind:'experiment',payload:{name:'Cycle measurement',status:'complete'}});
 const args={projectId,folderId:rootGrant.id,relative:'sample.csv',recordIds:[entry.id]};
 const data=await h.projectFolderFileImport(args);
 await assert.rejects(h.projectFolderFileImport({...args,relative:'../other.csv'}),/超出授权/);
 await h.projectUpdate({projectId,name:'Shared cycling'});
 assert.equal((await h.notebookState({project_id:projectId})).projects.find(p=>p.id===projectId).payload.name,'Shared cycling');
 assert.equal((await h.projectOpen({activate:false})).projectId,projectId);
 await studio.close();
 studio=createStudio(options);await studio.initialize();h=studio.handlers;
 const boot=await h.bootstrap({summaries:true});
 assert.deepEqual(boot.folderProjects.map(p=>p.id).sort(),[database.id,projectId].sort());
 assert.equal(boot.sessions.find(s=>s.id===session.id).projectName,'Shared cycling');
 const contents=await h.notebookDatabaseState({project_id:projectId});
 assert(contents.folders.some(f=>f.id===rootGrant.dataFolderId&&f.members.some(m=>m.id===data.dataset.id)));
 assert(contents.datasets.find(d=>d.id===data.dataset.id).linkedRecords.some(r=>r.id===entry.id));
 assert.equal(await fs.readFile(path.join(folder,'sample.csv'),'utf8'),'voltage,current\n1,2\n3,4\n');
 const archived=await h.projectVisibility({projectId,action:'archive'});
 assert.equal(archived.projects.find(p=>p.id===projectId).archived,true);
 assert.equal((await h.researchProjects()).projects.find(p=>p.id===projectId).archived,true);
 assert.equal((await h.notebookState({project_id:projectId})).projects.find(p=>p.id===projectId).payload.workspace.sidebarArchived,true);
 assert.equal((await h.sessionGet({id:session.id})).id,session.id);
 await assert.rejects(h.createSession({projectId}),/可用/);
 await h.projectVisibility({projectId,action:'restore'});
 assert.equal((await h.folderProjects()).projects.find(p=>p.id===projectId).archived,false);
 const removed=await h.projectVisibility({projectId,action:'delete'});
 assert.deepEqual(removed.deletedChatIds,[session.id]);
 const after=await h.bootstrap({summaries:true});
 assert(after.sessions.some(item=>item.id===namedChat.id));
 assert(!after.sessions.some(item=>item.id===session.id));
 assert.equal(after.trash.length,1);
 assert.deepEqual(await h.notebookDatabaseState({project_id:projectId}),contents);
 const dataset=contents.datasets.find(item=>item.id===data.dataset.id);
 for(const [id,revision] of [[entry.id,entry.revision],[dataset.id,dataset.revision]]){
  const result=await h.notebookDelete({project_id:projectId,id,expected_revision:revision});
  assert.equal(result.recoverable,true);
 }
 assert.equal((await h.notebookDatabaseState({project_id:projectId})).datasets.length,0);
 assert(!(await h.notebookState({project_id:projectId})).records.some(item=>item.id===entry.id));
 assert.deepEqual(new Set((await h.notebookTrash({project_id:projectId})).items.map(item=>item.id)),new Set([entry.id,dataset.id]));
 for(const id of [dataset.id,entry.id])await h.notebookRestoreDeleted({project_id:projectId,id});
 assert.deepEqual(await h.notebookDatabaseState({project_id:projectId}),contents);
 assert.equal(await fs.readFile(path.join(folder,'sample.csv'),'utf8'),'voltage,current\n1,2\n3,4\n');
});

test('a legacy folder with an explicit database association keeps that project and its record ID',async t=>{
 const base=await fs.mkdtemp(path.join(root,'build','shared-project-legacy-'));
 const folder=path.join(base,'raw'),dataRoot=path.join(base,'state');
 await fs.mkdir(folder);
 const options={projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({filePaths:[folder]}),openPath:()=>{},openExternal:()=>{}};
 let studio=createStudio(options);
 t.after(async()=>{await studio.close();await fs.rm(base,{recursive:true,force:true});});
 await studio.initialize();
 const database=await studio.handlers.notebookProjectCreate({name:'Original project'});
 await studio.handlers.labRecord({kind:'project',id:database.id,project_id:database.id,expected_revision:database.revision,
  payload:{...database.payload,workspace:{folderProjectIds:['former-chat-folder']}}});
 const record=await studio.handlers.labRecord({kind:'experiment',project_id:database.id,payload:{name:'Original record',status:'complete'}});
 await studio.close();
 await fs.writeFile(path.join(dataRoot,'folder-projects.json'),JSON.stringify([{id:'former-chat-folder',name:'Raw folder',path:folder}]));
 studio=createStudio(options);await studio.initialize();
 const h=studio.handlers,opened=await h.projectOpen();
 assert.equal(opened.projects.length,1);
 assert.equal(opened.projectId,database.id);
 assert.equal(opened.session.projectRootId,'former-chat-folder');
 assert.equal(opened.session.researchProjectId,database.id);
 assert((await h.notebookState({project_id:database.id})).records.some(r=>r.id===record.id&&r.revision===record.revision));
});
test('legacy folder chats migrate without converting experimental projects or touching raw records',async()=>{
 const base=path.join(root,'build/v'+require('../../package.json').version,'folder-legacy-'+Date.now());await fs.mkdir(base,{recursive:true});
 const config=require('../../app/workspace/session-lifecycle.cjs').initialConfig(),s=(id,extra)=>({id,title:id,titleSet:true,createdAt:1,config,versions:[],messages:[],...extra});
 await fs.writeFile(path.join(base,'sessions.json'),JSON.stringify([s('a',{projectRootId:'one',projectName:'Old',agentFolders:[{id:'one',name:'Old',path:base}]}),s('b',{projectRootId:'two',projectName:'Old',agentFolders:[{id:'two',name:'Old',path:base}]}),s('lab',{labRecords:{project_id:'record-project'},datasetEntries:[]})]));
 const options={projectRoot:root,dataRoot:base,emit:()=>{},dialog:async()=>({canceled:true}),openPath:()=>{},openExternal:()=>{}};
 const studio=createStudio(options);await studio.initialize();const b=await studio.handlers.bootstrap();assert.equal(b.folderProjects.length,1);assert.equal(b.sessions.find(s=>s.id==='b').projectRootId,'one');assert.equal(b.sessions.find(s=>s.id==='lab').labRecords.project_id,'record-project');assert(!b.sessions.find(s=>s.id==='lab').projectRootId);studio.close();
 assert.equal((await fs.readdir(base)).some(n=>n.includes('sqlite')),false,'Chat startup must not initialize the retired record database');
});
test('Store project restores a persisted host grant and replaces an expired grant in place',async()=>{
 const base=await fs.mkdtemp(path.join(root,'build','store-folder-'));
 const dataRoot=path.join(base,'state'),first=path.join(base,'first'),moved=path.join(base,'moved');
 const revoked=new Set(),used=[];
 let pick={filePaths:[first],projectBookmark:'first-bookmark'};
 const options={projectRoot:root,dataRoot,storeBuild:true,emit:()=>{},openPath:()=>{},openExternal:()=>{},
  dialog:async spec=>{assert.equal(spec.storeProject,true);return pick;},
  projectFileAccess:async args=>{
   used.push(args);
   if(args.action==='forget'){revoked.add(args.bookmarkId);return {};}
   if(revoked.has(args.bookmarkId))return {error:'项目目录权限已失效，请重新授权。'};
   return {files:[{path:'sample.csv',name:'sample.csv'}],total:1,visited:1};
  }};
 let studio=createStudio(options);
 try{
  await studio.initialize();
  let h=studio.handlers;
  const {session,projects}=await h.projectOpen(),{id,projectRootId}=session;
  assert.equal(projects[0].bookmarkId,undefined);
  await h.renameSession({id,title:'恢复后保留'});
  await studio.close();
  studio=createStudio(options);await studio.initialize();h=studio.handlers;
  assert.equal((await h.projectFiles({id})).files[0].rootId,projectRootId);
  assert.equal(used.at(-1).bookmarkId,'first-bookmark');
  revoked.add('first-bookmark');
  assert.match((await h.projectFiles({id})).warnings[0],/重新授权/);
  pick={canceled:true};
  assert.equal((await h.projectOpen({projectId:projectRootId})).canceled,true);
  assert.match((await h.projectFiles({id})).warnings[0],/重新授权/);
  pick={filePaths:[moved],projectBookmark:'second-bookmark'};
  const restored=await h.projectOpen({projectId:projectRootId});
  assert.equal(restored.session.id,id);
  assert.equal(restored.session.title,'恢复后保留');
  assert.equal(restored.projects[0].path,moved);
  assert.equal(restored.projects.length,1);
  await studio.close();
  studio=createStudio(options);await studio.initialize();h=studio.handlers;
  assert.equal((await h.projectFiles({id})).total,1);
  assert.equal(used.at(-1).bookmarkId,'second-bookmark');
  await h.projectRemove({projectId:projectRootId});
  assert(revoked.has('second-bookmark'));
 }finally{await studio.close();await fs.rm(base,{recursive:true,force:true});}
});
test('scoped source reads clean up native staging on success and failure',async t=>{
 const base=await fs.mkdtemp(path.join(root,'build','store-folder-stage-'));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const stageRoot=path.join(base,'cache','store-project-files');
 const {createAccess}=require('../../app/agent/agent-files.cjs');
 const roots=[{id:'project',name:'Synthetic',path:path.join(base,'unavailable')}];
 const actions=[];
 const files=createAccess({
  dataRoot:()=>base,bookmarkFor:()=>({bookmarkId:'bookmark'}),
  async host({action,bookmarkId,path:relative}){
   assert.equal(bookmarkId,'bookmark');actions.push(action);
   if(action==='check')return {};
   if(relative==='missing.csv')return {error:'Missing source',code:'ENOENT'};
   const folder=path.join(stageRoot,randomUUID());
   await fs.mkdir(folder,{recursive:true});
   const file=path.join(folder,relative);
   await fs.writeFile(file,'x,y\n1,2\n');
   return {path:file};
  },
 });
 await files.check(roots,'project','sample.csv');
 assert.deepEqual(actions,['check']);
 assert.equal((await files.readText(roots,{rootId:'project',path:'sample.csv'})).text,'x,y\n1,2\n');
 assert.deepEqual(await fs.readdir(stageRoot),[]);
 await assert.rejects(files.use(roots,async resolve=>{
  const staged=await resolve('project','sample.csv');
  assert.equal(await fs.readFile(staged,'utf8'),'x,y\n1,2\n');
  await resolve('project','missing.csv');
 }),{code:'ENOENT'});
 assert.deepEqual(await fs.readdir(stageRoot),[]);
 await assert.rejects(files.check(roots,'project','../sample.csv'),/授权范围/);
});
