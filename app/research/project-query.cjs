'use strict';
// Project-filtered scientific context, shared by legacy operations and freeform entries.
function searchTerms(text){
 const terms=text.match(/\p{Script=Han}+|[a-z0-9]+/gu)||[];
 return [...new Set(terms.flatMap(term=>{
  if(!/^\p{Script=Han}{3,}$/u.test(term))return [term];
  const chars=[...term];
  return chars.slice(0,-1).map((c,i)=>c+chars[i+1]);
 }))];
}
function notebookNotes(payload) {
 return [payload.notes,payload.captureText].filter(text=>typeof text==='string' && text.length).join('\n\n');
}
function query(state,{query='',offset=0,limit=20,includeArchived=false,includeProtocols=false,handoff}={},linkedIds=[]){
 if(typeof query!=='string'||query.length>300||!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>30||typeof includeArchived!=='boolean'||typeof includeProtocols!=='boolean')throw Error('项目查询参数无效');
 const records=(state.records||[]).filter(r=>!state.project_id||r.project_id===state.project_id);
 const entries=records.filter(r=>['operation','experiment','test'].includes(r.kind)&&
  (includeArchived||r.payload.status!=='archived')&&(includeProtocols||r.payload.entryType!=='protocol'));
 if(handoff!==undefined)return require('./record-handoff.cjs').query({
  projectId:state.project_id,entries,records,notebookNotes,focus:handoff,query,offset,limit
 });
 const needle=query.trim().normalize('NFKC').toLowerCase(),terms=searchTerms(needle);
 const preferred=new Set(linkedIds),all=[];
 for(const r of entries){
  const linked=preferred.has(r.id);
  const text=[r.payload.name,notebookNotes(r.payload),r.payload.experimentDate,JSON.stringify(r.payload.parameters||{})].join(' ').normalize('NFKC').toLowerCase();
  const score=needle&&text.includes(needle)?terms.length+1:terms.filter(term=>text.includes(term)).length;
  if(linked||!needle||score)all.push({r,linked,score});
 }
 all.sort((a,b)=>Number(b.linked)-Number(a.linked)||b.score-a.score||
  String(b.r.payload.recorded_at||b.r.payload.experimentDate||b.r.created_at).localeCompare(String(a.r.payload.recorded_at||a.r.payload.experimentDate||a.r.created_at))||a.r.id.localeCompare(b.r.id));
 return {project:state.projects?.find(p=>p.id===state.project_id)?.payload?.name,total:all.length,offset,has_more:offset+limit<all.length,records:all.slice(offset,offset+limit).map(({r,linked})=>({
  ...(linked?{match:'explicit_link'}:{}),
  id:r.id,kind:r.kind,revision:r.revision,state:r.state,origin:r.origin,name:r.payload.name,status:r.payload.status,entryType:r.payload.entryType||'entry',recorded_at:r.payload.recorded_at||r.payload.experimentDate||r.created_at,notes:notebookNotes(r.payload).slice(0,6000),parameters:r.payload.parameters,inputs:r.payload.inputs,outputs:r.payload.outputs,
  ai_draft:records.filter(e=>e.kind==='extraction'&&e.payload.record_id===r.id&&e.payload.record_revision===r.revision).slice(-1).map(e=>({status:'AI draft, not confirmed experimental facts',fields:e.payload.fields?.slice(0,30),inherited_defaults:e.payload.inherited?.slice(0,30),missing:e.payload.missing?.slice(0,30)})),
  files:records.filter(l=>l.kind==='record_file'&&l.state==='confirmed'&&l.payload.record_id===r.id).map(l=>{const d=records.find(x=>x.id===l.payload.dataset_id),a=records.find(x=>x.id===d?.payload.asset_id);return {dataset_id:d?.id,filename:a?.payload.filename,description:l.payload.description,rows:d?.payload.rows,columns:d?.payload.columns?.slice(0,30),link_revision:l.revision}}).concat((r.payload.researchLinks||[]).filter(l=>l.kind==='data').map(l=>({dataset_id:l.id,resource_id:l.resourceId,filename:l.title,source:'confirmed_notebook_link'}))),
  evidence:(r.payload.researchLinks||[]).filter(l=>l.kind==='literature').map(l=>({projectId:l.projectId,documentId:l.documentId,title:l.title,page:l.page,chunkId:l.chunkId,indexRevision:l.indexRevision,sha256:l.sha256,purpose:l.purpose,excerpt:l.excerpt})),
  protocol_versions:(r.payload.protocolLinks||[]).map(l=>({id:l.id,revision:l.revision,name:l.name}))
 })),note:'Actual project records and confirmed links. Protocols and archived entries are excluded by default. AI drafts and missing conditions remain distinct from measured facts. Load selected record files and calculate numerical answers locally.'};
}
module.exports={query,notebookNotes};
