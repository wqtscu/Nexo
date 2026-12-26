'use strict';
// Suggestions remain separate from performed experiments. Only a user action
// can adopt one, and adoption creates an unreviewed, planned record.
const crypto=require('node:crypto');
const text=(value,label,max)=>{if(typeof value!=='string'||!value.trim()||value.length>max)throw Error(label+'无效');return value.trim();};
function normalize(value){
 const list=(key,max)=>{const v=value[key]||[];if(!Array.isArray(v)||v.length>max)throw Error('实验建议条目过多');return v.map(x=>text(x,key,2000));};
 return {title:text(value.title,'实验名称',120),objective:text(value.objective,'实验目的',4000),steps:list('steps',40),conditions:list('conditions',30),questions:list('questions',30)};
}
function notes(p){return ['实验目的\n'+p.objective,p.conditions.length?'拟定条件（执行前核实）\n'+p.conditions.map(x=>'• '+x).join('\n'):'',p.steps.length?'拟定步骤\n'+p.steps.map((x,i)=>(i+1)+'. '+x).join('\n'):'',p.questions.length?'执行前待核实\n'+p.questions.map(x=>'☐ '+x).join('\n'):''].filter(Boolean).join('\n\n');}
function unverifiedWorkbookProposal(comparison, chinese){
 const pairing=comparison.some(item=>/逐行配对|Row pairing/.test(item));
 return chinese?{
  title:'核对样品与对照后复测',
  objective:'用独立样品和明确的对照，检验统一指标下的差异是否可重复。',
  steps:['核对原始记录，给每个独立样品编号，确认分组、对照和比较指标。',
   '按相同条件分别测量各组及对照，保留每个样品的原始数据和测试条件。',
   ...(pairing?['如果要比较实测和拟合数据，先核对共同坐标或点位标识，再计算配对差异。']:[]),
   '以样品为统计单位，报告指标、离散程度及与对照的差异。'],
  conditions:[],
  questions:['样品身份、分组、对照、重复数、比较指标、单位和测试条件分别是什么？']
 }:{
  title:'Confirm specimens and controls before repeating the test',
  objective:'Check whether the difference on a common metric repeats across independent specimens and a defined control.',
  steps:['Verify specimen identities, assign unique IDs, and record groups, controls and the comparison metric.',
   'Measure each specimen and control under matched conditions, retaining raw data and conditions.',
   ...(pairing?['Verify a common coordinate or point identifier before comparing measured and fitted points.']:[]),
   'Use specimens as the unit of analysis and report the metric, spread and differences from control.'],
  conditions:[],
  questions:['What are the specimen identities, groups, control, replicate count, metric, units and test conditions?']
 };
}
function prepare(s,args,{comparison=[],instruction='',snapshot}={}){
 if(!s.agentRun?.researchEvidence?.records?.length)throw Error('请先读取当前项目的实验记录，再提出有依据的实验建议');
 const records=snapshot?.records||[];
 const identified=records.length>0&&records.every(r=>r.reviewState==='confirmed'&&
     r.structuredExperiment?.sampleId?.trim()&&r.structuredExperiment?.experimentalUnitId?.trim());
 // Worksheet labels and filenames do not identify experimental units or controls.
 const needsIdentityCheck=comparison.length>0||snapshot?.dataset?.options?.header_mode==='column_letters';
 const p=needsIdentityCheck&&!identified
     ?unverifiedWorkbookProposal(comparison,/[\u3400-\u9fff]/.test(instruction))
     :normalize(args);
 const id=crypto.createHash('sha256').update(JSON.stringify([s.agentRun.id||s.agentRun.researchEvidence.runId,p])).digest('hex');
 s.agentRun.researchProposals??=[];
 if(!s.agentRun.researchProposals.some(x=>x.id===id)){
  if(s.agentRun.researchProposals.length>=6)throw Error('本次最多准备 6 个实验建议');
  s.agentRun.researchProposals.push({id,...p,notes:notes(p),researchEvidence:structuredClone(s.agentRun.researchEvidence),origin:'ai',status:'suggested'});
 }
 return {proposalId:id,title:p.title,status:'suggested',notice:'Prepared for user review. No experiment was created or performed; the user can adopt the suggestion from the saved analysis.'};
}
function install({handlers,lab,research}){
 const adopting=new Map();
 async function adopt({project_id,resourceId,proposalId,name,notes:body}){
  const resource=await research.resource(project_id,resourceId);
  if(resource.payload.resourceType!=='result')throw Error('来源不是分析记录');
  const proposal=resource.snapshot.analysis?.proposals?.find(p=>p.id===proposalId);
  if(!proposal)throw Error('实验建议不存在');
  const title=text(name??proposal.title,'实验名称',120),content=text(body??proposal.notes,'实验计划',100000);
  const state=await lab('state',{project_id});
  const existing=state.records.find(r=>r.payload.proposalSource?.resourceId===resourceId&&r.payload.proposalSource?.proposalId===proposalId);
  if(existing)return {...existing,reused:true};
  const evidence=proposal.researchEvidence||resource.snapshot.analysis.researchEvidence;
  return lab('record',{kind:'experiment',project_id,origin:'ai',state:'draft',payload:{name:title,notes:content,entryType:'entry',status:'planned',experimentDate:'',researchLinks:[],proposalSource:{resourceId,proposalId,recordEvidence:structuredClone(evidence),adoptedAt:new Date().toISOString(),adoptedBy:'local-user',notice:'User-selected AI proposal; planned, not performed. Source data remain associated with their original experiments.'}}});
 }
 handlers.notebookAdoptProposal=async args=>{
  const key=JSON.stringify([args.project_id,args.resourceId,args.proposalId]);
  if(adopting.has(key))return {...await adopting.get(key),reused:true};
  const pending=adopt(args);adopting.set(key,pending);
  try{return await pending;}finally{adopting.delete(key);}
 };
 handlers.notebookConfirmDraft=async({project_id,id,expected_revision})=>{
  const state=await lab('state',{project_id}),r=state.records.find(r=>r.id===id&&['experiment','operation','test'].includes(r.kind));
  if(!r||r.state!=='draft'||!r.payload.proposalSource&&r.payload.draftSource!=='codex')throw Error('这不是待审核的实验草稿');
  if(r.revision!==expected_revision)throw Error('实验记录版本冲突，请重新读取');
  const payload={...r.payload,status:'planned'};
  if(payload.proposalSource)payload.proposalSource={...payload.proposalSource,reviewedAt:new Date().toISOString(),reviewedBy:'local-user'};
  return lab('record',{kind:r.kind,project_id,id,expected_revision,origin:'human',state:'confirmed',payload});
 };
}
module.exports={prepare,normalize,notes,install};
