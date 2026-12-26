'use strict';
// Each module owns a persistent chat. Merely opening it never starts an AI task.
function install({handlers,sessions,current,activeCalls,research,saveSessions,publicSession}){
 const pending=new Map();
 handlers.moduleConversation=async({scope,projectId='',recordId='',datasetId='',libraryId=''})=>{
  if(!['notebook','database','literature'].includes(scope))throw Error('未知对话区域');
  const key=JSON.stringify([scope,projectId,recordId,datasetId,libraryId]);
  const old=sessions().find(s=>s.moduleConversationKey===key);
  if(old)return publicSession(old);
  if(pending.has(key))return pending.get(key);
  const opening=(async()=>{
  let value;
  if(scope==='notebook'&&recordId)value=await handlers.notebookOpenChat({project_id:projectId,id:recordId});
  else if(scope==='database'&&datasetId){const p=await handlers.notebookDatabaseContextPreview({project_id:projectId,dataset_id:datasetId,record_ids:[],analysis_ids:[]});value=(await handlers.notebookDatabasePrepareChat({contextToken:p.contextToken})).session;}
  else{value=await handlers.createSession();const s=current(value.id);if(projectId)await research.bind(s,projectId);if(libraryId)await handlers.literatureBind({id:s.id,projectId:libraryId});s.title={notebook:'实验记录对话',database:'数据对话',literature:'文献对话'}[scope];s.titleSet=true;}
  const s=current(value.id);s.moduleConversationKey=key;await saveSessions();return publicSession(s);
  })();pending.set(key,opening);
  try{return await opening;}finally{pending.delete(key);}
 };
}
module.exports={install};
