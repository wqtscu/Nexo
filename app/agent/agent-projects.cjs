'use strict';
// AI can create reviewable LOCAL containers, never performed experiments or
// confirmed measurements. Durable request IDs make partial creation retryable.
const crypto=require('node:crypto');
async function create({session:s,args:a,lab,library,save,source}){
 const sources=(a.datasetIds||[]).map(source),identity=crypto.createHash('sha256').update(JSON.stringify([a.name,a.objective||'',sources.map(d=>d.id)])).digest('hex');
 s.agentProjectDrafts??=[];let draft=s.agentProjectDrafts.find(x=>x.identity===identity);
 if(!draft){if(s.agentProjectDrafts.length>=8)throw Error('本聊天最多创建 8 个研究项目草稿');draft={identity,projectId:crypto.randomUUID(),requestKey:'agent:'+s.id+':'+identity,name:a.name,objective:a.objective||'',sourceDatasets:sources.map(d=>({chatDatasetId:d.id,title:d.title,notice:'Source remains in the original chat; not an experimentally verified association.'})),status:'preparing',createdAt:new Date().toISOString()};s.agentProjectDrafts.push(draft);await save();}
 if(draft.status==='created')return {...structuredClone(draft),reused:true,notice:notice()};
 try{
  if(!draft.literatureProjectId){const result=await library.projectCreate({name:a.name,requestKey:draft.requestKey});draft.literatureProjectId=result.project.id;await save();}
  const st=await lab('state',{}),existing=st.projects.find(p=>p.id===draft.projectId);
  if(existing&&existing.payload.aiCreation?.requestKey!==draft.requestKey)throw Error('项目标识冲突，未覆盖已有项目');
  if(!existing)await lab('record',{kind:'project',id:draft.projectId,origin:'ai',state:'draft',payload:{name:a.name,template_id:'general',status:'planned',notes:a.objective||'',workspace:{literatureProjectIds:[draft.literatureProjectId],folderProjectIds:[]},aiCreation:{requestKey:draft.requestKey,chatId:s.id,sourceDatasets:draft.sourceDatasets,notice:notice()}}});
  draft.status='created';if(!s.researchProjectId)s.researchProjectId=draft.projectId;if(!s.literatureProjectId){s.literatureProjectId=draft.literatureProjectId;s.literatureProjectName=a.name;}await save();return {...structuredClone(draft),reviewState:'draft',notice:notice()};
 }catch(e){draft.error=String(e.message||e).slice(0,1000);await save();throw Error('项目创建未全部完成；已保留可恢复的本地记录'+(draft.literatureProjectId?'和文献库':'')+'，重试同一请求不会重复创建。'+draft.error);}
}
function notice(){return 'AI-created local project draft and literature container, available for user review. No experiments performed, no measurements confirmed, no external submission. The new library is selected when no library was previously selected; source datasets remain in their original chat.';}
module.exports={create};
