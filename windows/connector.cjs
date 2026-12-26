'use strict';
// One in-memory authorization per studio. Only the native, private response
// channel may receive a bearer token. No grants survive a process restart.
const sessions=new WeakMap(),changing=new WeakSet();
const projectMethods=new Set(['researchProjects','researchProjectConfigure','researchCreateChat','notebookOpenChat','labOpenCanvas','notebookDatabaseDemo']);
const changes=new Set(['projectUpdate','projectVisibility','projectRemove','literatureProjectArchive','literatureProjectUpdate','researchProjectConfigure','nexoMcpStart','nexoMcpStop']);
const handles=method=>projectMethods.has(method)||changes.has(method)||['nexoMcpScopes','windows.mcpStatus'].includes(method);
const label=({id,name})=>({id,name});
const validId=id=>typeof id==='string'&&id.trim()===id&&id.length>0&&id.length<=256;
const ids=list=>Array.isArray(list)&&list.every(validId)&&new Set(list).size===list.length;
async function catalog(h){
 const {projects,folders,workspaceProjects,literatureProjects}=await h.researchProjects();
 return {projects:projects.map(({id,name,revision,archived,folderProjectIds,literatureProjectIds})=>({id,name,revision,archived,folderProjectIds,literatureProjectIds})),
  folders:folders.map(label),workspaceProjects:workspaceProjects.map(({id,name,chatCount,folders})=>({id,name,chatCount,folders:folders.map(label)})),literatureProjects:literatureProjects.map(label)};
}
async function scopes(h){
 const {projects}=await catalog(h);
 const live=new Set(projects.filter(p=>!p.archived).map(p=>p.id));
 const {items}=await h.nexoMcpScopes();
 return {items:items.filter(i=>i.kind==='collection'||i.kind==='project'&&live.has(i.id))
  .map(i=>({...label(i),kind:i.kind,collectionIds:i.kind==='collection'?[i.id]:i.collectionIds||[]}))};
}
function status(s){
 return s?{active:true,scope:{...label(s),kind:s.kind},collectionIds:s.collectionIds.slice(),url:s.url}:{active:false};
}
function configuration(h,p){
 const s=sessions.get(h);
 if(!s||s.id!==p.id||s.kind!==p.kind||s.url!==p.url||changing.has(h))throw Error('连接已变化，请刷新并重新确认。');
 return '[mcp_servers.nexo]\nurl = "'+s.url+'"\nhttp_headers = { Authorization = "Bearer '+s.token+'" }\ndefault_tools_approval_mode = "prompt"';
}
async function handle(h,method,p){
 if(!changes.has(method))return run(h,method,p);
 if(changing.has(h))throw Error('正在更新连接或项目，请稍后重试。');
 changing.add(h);
 try{return await run(h,method,p)}finally{changing.delete(h)}
}
async function run(h,method,p){
 const s=sessions.get(h);
 if(method==='windows.mcpStatus')return status(s);
 if(method==='nexoMcpScopes')return scopes(h);
 if(method==='nexoMcpStop'){
  await h.nexoMcpStop();sessions.delete(h);return {active:false,stopped:true};
 }
 if(method==='nexoMcpStart'){
  if(s)throw Error('请先断开当前连接。');
  if(p.confirmed!==true||!validId(p.id)||!ids(p.expectedCollectionIds))throw Error('请先选择并确认访问范围。');
  const item=(await scopes(h)).items.find(i=>i.kind===p.kind&&i.id===p.id);
  if(!item||item.name!==p.expectedName||item.collectionIds.length!==p.expectedCollectionIds.length||
   !item.collectionIds.every(id=>p.expectedCollectionIds.includes(id)))throw Error('范围已变化，请刷新并重新授权。');
  try{
   const {url,token,scope}=await h.nexoMcpStart(labelScope(item));
   if(scope.id!==item.id||scope.kind!==item.kind||scope.name!==item.name||!/^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/.test(url)||!/^[\w-]{43}$/.test(token))throw Error('本机接口启动校验失败。');
   const session={...item,url,token};sessions.set(h,session);return status(session);
  }catch(error){await h.nexoMcpStop();throw error}
 }
 if(method==='researchProjects')return catalog(h);
 if(!projectMethods.has(method)){
  // Restoring a formerly archived linked collection can also expand a scope.
  if(s){
   const project=s.kind==='project'&&(await catalog(h)).projects.find(i=>i.id===s.id);
   const blocked=method.startsWith('literature')?s.collectionIds.includes(p.projectId)||project?.literatureProjectIds.includes(p.projectId):
    project&&(project.id===p.projectId||project.folderProjectIds.includes(p.projectId));
   if(blocked)throw Error('请先断开 Codex 连接再修改授权范围。');
  }
  return h[method](p);
 }
 const {project_id,expected_revision,name,folderProjectIds,literatureProjectIds,dataset_ids,id}=p;
 const target=validId(project_id)&&(await catalog(h)).projects.find(i=>i.id===project_id&&!i.archived);
 if(!target)throw Error('请从未归档研究项目中选择。');
 if(method==='researchCreateChat')return h.researchCreateChat({project_id});
 if(method==='notebookOpenChat'){
  await require('./capture.cjs').writable(h,{project_id,id,expected_revision});
  return h.notebookOpenChat({project_id,id});
 }
 if(p.confirmed!==true)throw Error('请先核对目标研究项目并确认。');
 if(method==='notebookDatabaseDemo')return h.notebookDatabaseDemo({project_id});
 if(method==='labOpenCanvas'){
  if(!ids(dataset_ids)||!dataset_ids.length||dataset_ids.length>100)throw Error('请选择 1 至 100 份不同的数据。');
  return h.labOpenCanvas({project_id,dataset_ids});
 }
 if(s?.kind==='project'&&s.id===project_id)throw Error('请先断开 Codex 连接再修改授权范围。');
 if(!Number.isSafeInteger(expected_revision)||expected_revision!==target.revision)throw Error('项目版本冲突，请刷新项目。');
 if(name!==undefined&&(typeof name!=='string'||!name.trim()||name.length>200)||[folderProjectIds,literatureProjectIds].some(list=>list!==undefined&&!ids(list)))throw Error('请检查项目名称和关联项。');
 return h.researchProjectConfigure({project_id,expected_revision,name:name?.trim(),folderProjectIds,literatureProjectIds});
}
function labelScope({id,kind}){return {id,kind}}
module.exports={handles,handle,configuration};
