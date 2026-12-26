'use strict';
// The lab store owns project identity. This registry retains local read grants.
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const state=require('./atomic-state.cjs'),lifecycle=require('./session-lifecycle.cjs');
const {projectOf}=require('../research/research-workspace.cjs');
const hash=text=>createHash('sha256').update(text).digest('hex');
// Imported members belong to the grant, even when its local path changes.
const sourceKey=p=>/^[a-f0-9]{64}$/.test(p.sourceKey)?p.sourceKey:hash(p.path);
function install(ctx){
 let projects=[],tail=Promise.resolve();
 const {handlers}=ctx,baseCreate=handlers.createSession;
 const file=()=>path.join(ctx.root(),'folder-projects.json');
 const save=()=>state.writeState(file(),JSON.stringify(projects));
 const queue=fn=>{const next=tail.catch(()=>{}).then(fn);tail=next;return next;};
 const get=id=>{const p=projects.find(p=>p.id===id);if(!p)throw Error('项目文件夹不存在，请重新选择');return p;};
 const publicProjects=()=>projects.map(({bookmarkId,...p})=>({...p,title:p.name,chatCount:ctx.sessions().filter(s=>s.projectRootId===p.id).length}));
 const records=async()=>(await ctx.lab('state')).projects;
 const owner=(id,rows)=>rows.find(r=>r.payload.workspace?.folderProjectIds?.includes(id))||rows.find(r=>r.id===id);
 const project=(id,rows)=>rows.find(r=>r.id===id)||owner(id,rows);
 const sessionProject=(s,rows)=>projectOf(s)||owner(s.projectRootId,rows)?.id;
 const grants=(id,rows)=>projects.filter(p=>owner(p.id,rows)?.id===id);
 const isArchived=record=>record.payload.workspace?.sidebarArchived===true;
 function workspace(rows){
  return rows.map(r=>{
   const folders=grants(r.id,rows).map(p=>({id:p.id,name:path.basename(p.path),path:p.path,dataFolderId:'folder-'+hash(r.id+':'+sourceKey(p))}));
   const primary=folders[0];
   return {id:r.id,name:r.payload.name,title:r.payload.name,path:primary?.path,folders,
    archived:isArchived(r),
    pinned:r.payload.workspace?.sidebarPinned??Boolean(projects.find(p=>p.id===primary?.id)?.pinned),
    chatCount:ctx.sessions().filter(s=>sessionProject(s,rows)===r.id).length};
  });
 }
 async function ensureProject(p,rows){
  const existing=owner(p.id,rows);
  if(existing)return existing;
  const created=await ctx.lab('record',{kind:'project',id:p.id,expected_revision:0,payload:{name:p.name,template_id:'general',status:'running'},origin:'human'});
  rows.push(created);return created;
 }
 async function setArchived(record,rows,archived){
  if(isArchived(record)===archived)return record;
  const payload={...record.payload,workspace:{...record.payload.workspace,sidebarArchived:archived}};
  const updated=await ctx.lab('record',{kind:'project',id:record.id,project_id:record.id,
   expected_revision:record.revision,payload,origin:'human',state:record.state});
  rows[rows.indexOf(record)]=updated;
  return updated;
 }
 const forget=async bookmarkId=>{if(bookmarkId)await ctx.projectFileAccess?.({action:'forget',bookmarkId}).catch(()=>{});};
 const linked=p=>ctx.sessions().filter(s=>s.projectRootId===p.id);
 function updateGrants(p,name){
  let changed=false;
  for(const s of linked(p)){
   const grant=(s.agentFolders||[]).find(f=>f.id===p.id);
   if(s.projectName===name&&(!grant||(grant.name===name&&grant.path===p.path)))continue;
   s.projectName=name;if(grant)Object.assign(grant,{name,path:p.path});
   changed=true;
  }
  return changed;
 }
 const projectDraft=s=>!s.databaseContext&&!s.labRecords?.records?.length&&(s.agentFolders||[]).every(f=>f.id===s.projectRootId)&&
     lifecycle.isBlank({...s,researchProjectId:null,labRecords:null,agentFolders:[],
        literatureProjectId:s.literatureScopeOrigin==='project'?null:s.literatureProjectId});
 function setGrant(s,p,name){
  s.agentFolders=(s.agentFolders||[]).filter(f=>f.id!==s.projectRootId);
  if(p){
   s.projectRootId=p.id;s.projectName=name;
   if(!s.agentFolders.some(f=>f.id===p.id))s.agentFolders.push({id:p.id,name,path:p.path});
  }else{delete s.projectRootId;delete s.projectName;}
 }
 async function create(record,rows,excludeId){
  const draft=ctx.sessions().find(s=>s.id!==excludeId&&sessionProject(s,rows)===record.id&&projectDraft(s)&&!ctx.activeCalls.has(s.id));
  if(draft){
   if(!projectOf(draft)){await ctx.bind(draft,record.id);await ctx.saveSessions();}
   return ctx.publicSession(draft);
  }
  // Allocate directly: a standalone draft must not be silently moved into a project.
  const s=ctx.makeSession();
  await ctx.bind(s,record.id);
  setGrant(s,grants(record.id,rows)[0],record.payload.name);
  ctx.sessions().unshift(s);await ctx.saveSessions();return ctx.publicSession(s);
 }
 handlers.createSession=(args={})=>queue(async()=>{
  if(!args.projectId)return baseCreate({excludeId:args.excludeId});
  const rows=await records(),record=project(args.projectId,rows);
  if(!record || isArchived(record))throw Error('请选择可用的项目');
  return create(record,rows,args.excludeId);
 });
 handlers.folderProjects=async()=>({projects:workspace(await records())});
 handlers.projectUpdate=({projectId,name,pinned})=>queue(async()=>{
  const rows=await records(),record=project(projectId,rows);
  if(!record)throw Error('项目不存在，请重新选择');
  if(name!==undefined&&(typeof name!=='string'||!name.trim()||name.trim().length>80||/[\r\n\x00-\x1f]/.test(name)))throw Error('项目名称需要 1–80 个字符');
  if(pinned!==undefined&&typeof pinned!=='boolean')throw Error('置顶需要开关值');
  const payload={...record.payload,...(name===undefined?{}:{name:name.trim()})};
  if(pinned!==undefined)payload.workspace={...payload.workspace,sidebarPinned:pinned};
  const updated=await ctx.lab('record',{kind:'project',id:record.id,project_id:record.id,expected_revision:record.revision,payload,origin:'human',state:record.state});
  rows[rows.indexOf(record)]=updated;
  for(const s of ctx.sessions())if(projectOf(s)===record.id)s.researchProjectName=payload.name;
  for(const p of grants(record.id,rows))updateGrants(p,payload.name);
  await ctx.saveSessions();return {projects:workspace(rows)};
 });
 handlers.projectVisibility=({projectId,action})=>queue(async()=>{
  if(!['archive','restore','delete'].includes(action))throw Error('项目操作无效');
  const rows=await records(),record=project(projectId,rows);
  if(!record)throw Error('项目不存在，请重新选择');
  let deleted=[];
  if(action==='delete'){
   const chats=ctx.sessions().filter(s=>sessionProject(s,rows)===record.id);
   if(chats.some(s=>ctx.activeCalls.has(s.id)))throw Error('请先停止该项目中的任务');
   deleted=await ctx.trashChats(chats);
  }
  await setArchived(record,rows,action!=='restore');
  return {projects:workspace(rows),deletedChatIds:deleted.map(s=>s.id)};
 });
 async function register(folderPath,bookmarkId,existing,verifyBookmark=false,destination) {
  if(typeof folderPath!=='string'||!path.isAbsolute(folderPath))throw Error('请选择本机目录');
  if(ctx.projectFileAccess&&!bookmarkId)throw Error('未能保存项目目录权限，请重新选择。');
  let p;
  try{
   const folder=ctx.projectFileAccess?path.resolve(folderPath):await fs.realpath(folderPath);
   if(ctx.projectFileAccess&&verifyBookmark){
    const grant=await ctx.projectFileAccess({action:'folder',bookmarkId});
    if(grant?.path!==folder)throw Error('项目目录与权限不一致，请重新选择。');
   }
   if(!ctx.projectFileAccess&&!(await fs.stat(folder)).isDirectory())throw Error('请选择文件夹');
   const match=projects.find(p=>p.path===folder);
   if(existing&&match&&existing!==match)throw Error('所选目录已归入另一个项目。');
   if(destination&&match)throw Error('所选目录已归入一个项目，请从项目列表打开。');
   p=existing||match;
   if(p&&p.path!==folder&&linked(p).some(s=>ctx.activeCalls.has(s.id)))throw Error('请先停止该项目中的任务');
   if(!p||p.path!==folder||bookmarkId){
    const next={...(p||{id:destination?.id||randomUUID(),name:destination?.payload.name||path.basename(folder)||folder,createdAt:Date.now()}),path:folder,...(bookmarkId?{bookmarkId}:{})};
    if(p)next.sourceKey=sourceKey(p);
    const updated=p?projects.map(item=>item===p?next:item):[...projects,next];
    await state.writeState(file(),JSON.stringify(updated));
    projects=updated;
    if(p?.bookmarkId!==bookmarkId)await forget(p?.bookmarkId);
    p=next;
   }
  }catch(error){if(!projects.some(item=>item.bookmarkId===bookmarkId))await forget(bookmarkId);throw error;}
  return p;
 }
 handlers.projectRegister=({path:folder,bookmarkId})=>queue(async()=>{
  const p=await register(folder,bookmarkId,null,true),rows=await records(),record=await setArchived(await ensureProject(p,rows),rows,false);
  updateGrants(p,record.payload.name);await ctx.saveSessions();
  return {projects:workspace(rows),projectId:record.id};
 });
 async function sourceFolder(projectId,folderId){
  const p=get(folderId||projectId);
  if(folderId && owner(p.id,await records())?.id!==projectId)throw Error('文件夹不属于当前项目');
  return p;
 }
 handlers.projectFolderFiles=async({projectId,folderId,query,offset})=>{
  const p=await sourceFolder(projectId,folderId);
  return ctx.files.searchFiles([p],{rootId:p.id,query,offset});
 };
 handlers.projectFolderFilePreview=async({projectId,folderId,relative})=>{
  if(!folderId)throw Error('请选择项目文件夹');
  const p=await sourceFolder(projectId,folderId);
  return ctx.files.preview([p],p.id,relative);
 };
 handlers.projectFolderFileImport=async({projectId,folderId,relative,recordIds})=>{
  if(!folderId)throw Error('请选择项目文件夹');
  const p=await sourceFolder(projectId,folderId);
  return ctx.files.use([p],async resolve=>handlers.notebookDatabaseImport({
   project_id:projectId,path:await resolve(p.id,relative),...(recordIds===undefined?{}:{record_ids:recordIds}),
   folder:{key:sourceKey(p),name:path.basename(p.path),relative}
  }));
 };
 handlers.projectOpen=({projectId,activate=true}={})=>queue(async()=>{
  const rows=await records(),existing=projectId?projects.find(p=>p.id===projectId):null;
  const destination=projectId&&!existing?rows.find(r=>r.id===projectId):null;
  if(projectId&&!existing&&!destination)throw Error('项目不存在，请重新选择');
  const pick=await ctx.dialog({title:existing?'重新授权项目文件夹':'选择项目文件夹',properties:['openDirectory'],storeProject:!!ctx.projectFileAccess});
  if(pick.canceled)return {canceled:true};
  if(pick.error)throw Error(pick.error);
  if(!pick.filePaths?.[0])return {canceled:true};
  const p=await register(pick.filePaths[0],pick.projectBookmark,existing,false,destination),record=await setArchived(await ensureProject(p,rows),rows,false);
  updateGrants(p,record.payload.name);await ctx.saveSessions();
  if(!activate)return {projects:workspace(rows),projectId:record.id};
  const s=ctx.sessions().filter(s=>sessionProject(s,rows)===record.id).sort((a,b)=>lifecycle.activity(b)-lifecycle.activity(a))[0];
  if(s&&!projectOf(s)&&!ctx.activeCalls.has(s.id)){await ctx.bind(s,record.id);await ctx.saveSessions();}
  const session=s?ctx.publicSession(s):await create(record,rows);
  return {projects:workspace(rows),projectId:record.id,session};
 });
 handlers.projectRemove=({projectId})=>queue(async()=>{
  const p=get(projectId),linked=ctx.sessions().filter(s=>s.projectRootId===p.id);
  if(linked.some(s=>ctx.activeCalls.has(s.id)))throw Error('请先停止该项目中的任务');
  const rows=await records(),record=owner(p.id,rows);
  for(const s of linked){
   if(record&&!projectOf(s)){s.researchProjectId=record.id;s.researchProjectName=record.payload.name;}
   setGrant(s,null);
  }
  // The project and its recorded data survive removal of a local read grant.
  await ctx.saveSessions();projects=projects.filter(x=>x.id!==p.id);await save();await forget(p.bookmarkId);
  return {projects:workspace(rows)};
 });
 handlers.pinSession=({id,pinned})=>queue(async()=>{if(typeof pinned!=='boolean')throw Error('置顶需要开关值');const s=ctx.current(id);s.pinned=pinned;await ctx.saveSessions();return ctx.publicSession(s);});
 handlers.moveSession=({id,projectId})=>queue(async()=>{
  const s=ctx.current(id);if(ctx.activeCalls.has(id))throw Error('请先停止当前任务');
  const rows=await records(),record=projectId?project(projectId,rows):null;
  if(projectId&&(!record||isArchived(record)))throw Error('请选择可用的项目');
  if(projectOf(s)&&projectOf(s)!==record?.id&&(s.experimentContext||s.databaseContext||s.labRecords?.records?.length))throw Error('该聊天已有实验来源，请在目标项目中新建聊天');
  if(record){await ctx.bind(s,record.id);s.agentMode=true;}
  else{
   delete s.researchProjectId;delete s.researchProjectName;delete s.labRecords;delete s.contextUsage;
   if(s.literatureScopeOrigin==='project'){delete s.literatureProjectId;delete s.literatureProjectName;delete s.literatureScopeOrigin;}
  }
  setGrant(s,record?grants(record.id,rows)[0]:null,record?.payload.name);
  await ctx.saveSessions();return ctx.publicSession(s);
 });
 return {
  list:publicProjects,workspace,save,bookmarkFor:id=>projects.find(p=>p.id===id),
  async initialize(){
   try{projects=(await state.readState(file())).value;if(!Array.isArray(projects)||projects.some(p=>!p.id||!p.path||!p.name))throw Error('invalid registry');}
   catch(e){if(e.code!=='ENOENT')throw Error('项目文件夹列表无法读取，原文件已保留');projects=[];}
   let changed=false;
   // Older migrations could write the same stable ID twice with an obsolete
   // path first. Duplicate IDs also break native sidebar view identity.
   const unique=new Map();
   for(const candidate of projects){
    const prior=unique.get(candidate.id);
    if(!prior){unique.set(candidate.id,candidate);continue;}
    const available=async p=>{try{return (await fs.stat(p.path)).isDirectory()}catch{return false}};
    const [oldExists,newExists]=await Promise.all([available(prior),available(candidate)]);
    if((newExists&&!oldExists)||(newExists===oldExists&&(candidate.updatedAt||candidate.createdAt||0)>(prior.updatedAt||prior.createdAt||0)))unique.set(candidate.id,candidate);
    changed=true;
   }
   projects=[...unique.values()];
   for(const s of ctx.sessions()){
    if(!s.projectRootId)continue;const grant=(s.agentFolders||[]).find(f=>f.id===s.projectRootId);if(!grant)continue;
    const canonical=ctx.projectFileAccess?path.resolve(grant.path):await fs.realpath(grant.path).catch(()=>path.resolve(grant.path));let p=projects.find(p=>p.id===s.projectRootId)||projects.find(p=>p.path===canonical);
    if(!p){p={id:grant.id,name:grant.name||path.basename(canonical),path:canonical,createdAt:s.createdAt||Date.now()};projects.push(p);changed=true;}
    if(grant.id!==p.id||grant.path!==p.path){Object.assign(grant,{id:p.id,path:p.path});s.projectRootId=p.id;changed=true;}
   }
   if(changed){await save();await ctx.saveSessions();}
   if(ctx.lab&&projects.length){
    const rows=await records();
    let updated=false;
    for(const p of projects){
     const record=await ensureProject(p,rows);
     if(updateGrants(p,record.payload.name))updated=true;
    }
    if(updated)await ctx.saveSessions();
   }
  }
 };
}
module.exports={install};
