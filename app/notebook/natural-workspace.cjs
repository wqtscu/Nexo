'use strict';
const {randomUUID}=require('node:crypto');
function schema(input){
 if(!Array.isArray(input)||!input.length||input.length>40)throw Error('卡片需要 1–40 个字段');
 const seen=new Set();return input.map(f=>{
  if(!f||typeof f.key!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(f.key)||seen.has(f.key))throw Error('卡片字段标识无效或重复');seen.add(f.key);
  if(typeof f.label!=='string'||!f.label.trim()||f.label.length>80||!['text','number'].includes(f.type))throw Error('卡片字段名称或类型无效');
  return {key:f.key,label:f.label,type:f.type,unit:String(f.unit||'').slice(0,40)};
 });
}
function install({handlers,lab,getSettings,saveSettings}){
 async function inspect({projectId,recordId}={}){
  const state=await lab('state',projectId?{project_id:projectId}:{});
  return {profile:getSettings().researchProfile||null,projects:(state.projects||[]).map(r=>({id:r.id,name:r.payload.name})),records:(state.records||[]).filter(r=>['operation','experiment','test','dataset'].includes(r.kind)&&(!recordId||r.id===recordId)).slice(-80).map(r=>({id:r.id,kind:r.kind,revision:r.revision,projectId:r.project_id,payload:recordId?r.payload:{name:r.payload.name,notes:String(r.payload.notes||'').slice(0,500),status:r.payload.status,userCard:r.payload.userCard,filename:r.payload.filename,fields:r.payload.fields}})),rule:'Link suggestions are not confirmed associations. Use the human confirmation control to create links.'};
 }
 async function edit(s,{action,...args},{text:instruction}={}){
  if(action==='save_profile'){
   const fields=schema(args.fields),direction=String(args.direction||'').trim();if(!direction||direction.length>1000)throw Error('请先说明研究方向');
   const quotes=[direction,...(args.sourceQuotes||[])];const source=(s.messages||[]).filter(m=>m.role==='user').map(m=>m.text).concat(instruction||'').join('\n');
   if(direction!==getSettings().researchProfile?.direction&&!quotes.some(q=>q&&source.includes(q)))throw Error('研究方向需来自用户的说明');
   const settings=getSettings(),old=settings.researchProfile;settings.researchProfile={direction,fields,updatedAt:Date.now(),sourceChatId:s.id};
   try{await saveSettings();}catch(e){settings.researchProfile=old;throw e;}
   return {saved:true,profile:settings.researchProfile};
  }
  const project=args.projectId||s.experimentContext?.projectId||s.databaseContext?.projectId||s.researchProjectId;
  if(!project)throw Error('请先选择或创建研究项目');
  const state=await lab('state',{project_id:project}),recordId=args.recordId||s.experimentContext?.recordId;
  const old=recordId?(state.records||[]).find(r=>r.id===recordId):null;
  if(recordId&&!old)throw Error('目标记录不属于项目或已删除');
  if(action==='delete_record'){
   if(!old)throw Error('请明确要删除的记录');
   return handlers.notebookDelete({project_id:project,id:old.id,expected_revision:old.revision});
  }
  if(action==='suggest_links'){
   if(!old||!['operation','experiment','test'].includes(old.kind))throw Error('请选择实验记录');
   const ids=[...new Set(args.datasetIds||[])];if(!ids.length||ids.length>20||ids.some(id=>!state.records.some(r=>r.id===id&&r.kind==='dataset')))throw Error('建议只能引用该项目真实存在的数据');
   const suggestions=ids.map(datasetId=>({id:randomUUID(),datasetId,reason:String(args.reason||'待人工核对').slice(0,1000),status:'pending'}));
   const payload={...old.payload,linkSuggestions:suggestions};
   const result=await handlers.notebookSave({project_id:project,id:old.id,expected_revision:old.revision,payload});
   return {recordId:result.id,suggestions,confirmed:false,notice:'建议已保存，尚未建立数据关联，等待用户确认。'};
  }
  if(action!=='save_record')throw Error('不支持的研究工作区操作');
  const definitions=schema(args.fields||old?.payload.userCard?.fields||getSettings().researchProfile?.fields||[]);
  const card={fields:definitions,values:{...old?.payload.userCard?.values},quotes:{...old?.payload.userCard?.quotes}};
  for(const key of Object.keys(card.values))if(!definitions.some(f=>f.key===key)){delete card.values[key];delete card.quotes[key];}
  const source=(s.messages||[]).filter(m=>m.role==='user').map(m=>m.text).concat(instruction||'').join('\n');
  for(const [key,item] of Object.entries(args.values||{})){
   // A module conversation may start after the original facts were entered in
   // another chat. Unchanged values retain their already stored quotation.
   if(item&&Object.hasOwn(old?.payload.userCard?.values||{},key)&&item.value===old.payload.userCard.values[key])continue;
   const field=definitions.find(f=>f.key===key);if(!field||!item||typeof item.quote!=='string'||!item.quote.trim()||!source.includes(item.quote))throw Error('卡片内容必须有用户原话依据');
   if(item.value!==null&&(field.type==='number'?typeof item.value!=='number'||!Number.isFinite(item.value):typeof item.value!=='string'||item.value.length>5000))throw Error('卡片内容类型无效');
   card.values[key]=item.value;card.quotes[key]=item.quote;
  }
  const payload={...old?.payload,name:String(args.name||old?.payload.name||'实验记录').slice(0,300),entryType:old?.payload.entryType||'entry',status:old?.payload.status||'planned',notes:old?.payload.notes||'',researchLinks:old?.payload.researchLinks||[],userCard:card};
  if(args.notes!==undefined)payload.notes=String(args.notes).slice(0,50000);
  const result=await handlers.notebookSave({project_id:project,...(old?{id:old.id,expected_revision:old.revision}:{}),payload});
  return {saved:true,recordId:result.id,revision:result.revision,userCard:card,notice:'已保存用户记录；未把未测量的字段补成事实。'};
 }
 handlers.researchProfile=async()=>({profile:getSettings().researchProfile||null});
 return {inspect,edit};
}
module.exports={install,schema};
