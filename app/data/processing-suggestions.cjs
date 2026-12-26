'use strict';
const {randomUUID}=require('node:crypto');
const allowed=new Set(['analyze_data','plot','run_plot_code','run_battery_analysis']);
// Extra analysis is an experiment: freeze a concrete proposal and require its own
// human decision, even when the chat normally runs automatically.
async function propose({session:s,args,runId,authorize,execute,save,signal}){
 const prior=(s.processingSuggestions||[]).find(p=>p.runId===runId);
 if(prior)return {proposalId:prior.id,title:prior.title,status:prior.status,notice:'本轮建议已记录；不要反复请求或改换工具绕过用户决定。'};
 const {validateTool}=require('../agent/agent-tools.cjs');
 if(!allowed.has(args.tool))throw Error('该建议不属于数据分析或绘图');
 const operation=structuredClone(args.arguments);
 if(args.tool==='plot'){operation.patch.figure_action='new';delete operation.patch.figure_id;}
 if(args.tool==='run_plot_code')delete operation.figureId;
 validateTool(args.tool,operation);
 const p={id:randomUUID(),title:args.title,evidence:args.evidence,benefit:args.benefit,limitations:args.limitations,tool:args.tool,arguments:operation,status:'proposed',createdAt:Date.now(),runId};
 // Plot handlers may replace session arrays with an atomic working copy. Resolve
 // by ID at every transition so completion never updates a detached object.
 const persist=async()=>{s.processingSuggestions||=[];const i=s.processingSuggestions.findIndex(row=>row.id===p.id);if(i<0)s.processingSuggestions.push(p);else s.processingSuggestions[i]=p;await save();};
 await persist();
 try{
  await authorize(s,runId,'propose_data_processing',operation,signal,{title:'尝试建议：'+p.title,detail:'依据：'+p.evidence+'\n可能收益：'+p.benefit+'\n局限：'+p.limitations,scope:'仅应用这项建议。保留原始数据和已有图；结果是探索性分析，不代表已证实的新发现。',singleDecision:true});
  p.status='approved';p.approvedAt=Date.now();await persist();
  const result=await execute(p.tool,p.arguments,true);
  p.status=result?.complete===false||result?.error?'failed':'completed';p.result=result;p.completedAt=Date.now();await persist();
  return {proposalId:p.id,title:p.title,status:p.status,userDecision:'approved',approvedAt:p.approvedAt,result,limitations:p.limitations,notice:'用户已在确认卡片点击同意并应用，随后执行了此冻结方案。请报告实际结果和局限，不要声称未获得同意或重复要求确认。'};
 }catch(error){p.status=error.code==='AGENT_PERMISSION_DENIED'?'declined':error.name==='AbortError'?'cancelled':'failed';p.error=error.message;await persist();if(p.status==='declined')return {proposalId:p.id,title:p.title,status:p.status,applied:false};throw error;}
}
module.exports={propose};
