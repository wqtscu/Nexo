'use strict';
const {randomUUID}=require('node:crypto');
const PROFILES=[
 {id:'workspace',title:'自动执行',detail:'可读取已授权文件、分析、导入和绘图；原始文件保持只读。'},
 {id:'confirm',title:'修改前确认',detail:'读取和分析直接执行；导入、绘图和修改先由你确认。'},
 {id:'read_only',title:'只读分析',detail:'可查看已有数据、图片并计算统计；不导入或修改图表。'}
];
const READ=new Set(['run_installed_agent','inspect_research_workspace','discover_papers','get_battery_tool_schema','search_literature','read_literature','classify_literature','gather_hypothesis_evidence','read_plot_code','extract_reference_style','query_records','read_database_context','read_computed_report','read_record','list_workspace','search_files','read_file','inspect_file','inspect_data','view_image','analyze_data','get_plot_schema']);
const LABELS={
 run_table_code:'隔离计算表格指标',
 build_local_app:'在聊天中创建本地应用',publish_local_app:'保存到本地工具',
 import_workflow_table:'载入工具的表格结果',edit_workflow_result:'修改工具结果',propose_data_processing:"应用主动数据处理建议",manage_literature:'管理本地文献库',edit_research_workspace:'填写或修改研究卡片',organize_literature:'整理文献文件夹',remember_reference_style:'保存图型参考风格',create_research_project:'创建研究项目草稿和文献库',save_discovered_papers:'保存已核验公开题录',fetch_open_full_text:'为已有题录获取开放全文',run_battery_analysis:'运行电池分析并保存记录',prepare_experiment:'准备下一实验建议',apply_reference_style:'应用参考图片风格',run_plot_code:'运行绘图脚本',load_record_data:'载入实验数据',undo_edit:'撤销图表修改',prepare_plot_skill:'整理绘图风格草稿',edit_layout:'调整图表布局',apply_sketch:'应用手绘修改',edit_selection:'修改所选对象',import_workbook_image:'导入工作簿参考图片',import_file:'导入文件',import_files:'批量导入文件',plot_battery_files:'绘制电池组图',plot_batch:'批量绘图',plot:'绘制或修改图表',compose:'组合图表'};
const SCOPES={
 build_local_app:'在本机用样例验收，当前聊天可运行已通过验收的版本',
 publish_local_app:'重新验收当前应用版本并保存到本机，供其他聊天调用',
 edit_workflow_result:'仅编辑当前聊天中的工具结果并生成新版本',
 create_research_project:'仅创建本地待审阅项目和文献库，不确认实验事实、不对外提交',
 save_discovered_papers:'仅将实际检索题录保存到指定本地文献库，不下载全文',
 fetch_open_full_text:'向 PMC、OpenAlex、Crossref 查询公开 DOI，从许可明确的来源获取 PDF 并核验后挂到原题录',
 prepare_experiment:'仅准备建议，须由你采纳后才建立实验草稿'
};
function profile(s){return PROFILES.some(p=>p.id===s.agentPermission)?s.agentPermission:'workspace'}
function validate(value){if(!PROFILES.some(p=>p.id===value))throw Error('未知 Agent 权限');return value}
function denied(message){return Object.assign(Error(message),{code:'AGENT_PERMISSION_DENIED',agentFatal:true})}
function assertModeAllows(mode,name,args){
 if(mode==='read_only'&&!READ.has(name)&&!(name==='manage_literature'&&['list','documents','analytics'].includes(args.action)))
  throw denied('当前为只读分析，未执行'+(LABELS[name]||name)+'。可在输入区的权限菜单切换。');
}
function createBroker({emit,save}){
 const pending=new Map(),runGrants=new Set();
 async function authorize(s,runId,name,args,signal,review){
  signal?.throwIfAborted();
  if(!review&&(READ.has(name)||name==='manage_literature'&&['list','documents','analytics'].includes(args.action)))return;
  if(!Object.hasOwn(LABELS,name))throw denied('此操作没有已登记的执行权限');
  const policy=profile(s);if(policy==='read_only')throw denied('当前为只读分析，未执行'+LABELS[name]+'。可在输入区的权限菜单切换。');
  if(!review&&(policy==='workspace'||runGrants.has(runId)))return;
  const request={id:randomUUID(),runId,tool:name,title:LABELS[name],scope:SCOPES[name]||'仅限当前聊天已授权的数据和图表，原始文件只读',detail:String(args.title||args.figure_title||args.patch?.figure_title||args.path||'').slice(0,160),code:typeof args.code==='string'?args.code:undefined,createdAt:Date.now()};
  if(review)Object.assign(request,review);
  let settle;
  const wait=new Promise((resolve,reject)=>{settle={resolve,reject}});
  const abort=()=>settle.reject(signal.reason||Object.assign(Error('已取消'),{name:'AbortError'}));
  wait.catch(()=>{}); // Abort can arrive while the state write is in progress.
  pending.set(request.id,{...settle,sessionId:s.id,runId,singleDecision:!!review});signal?.addEventListener('abort',abort,{once:true});
  s.pendingApproval=request;s.agentRun.status='awaiting_approval';
  try{await save();emit('studio:approval',{id:s.id,approval:request});signal?.throwIfAborted();const choice=await wait;if(choice==='deny')throw denied('你已拒绝'+request.title+'，该操作未执行。');if(choice==='allow_run')runGrants.add(runId);}
  finally{pending.delete(request.id);signal?.removeEventListener('abort',abort);delete s.pendingApproval;s.agentRun.status='running';await save();emit('studio:approval',{id:s.id,approval:null});}
 }
 function respond({id,requestId,runId,decision}){if(!['allow_once','allow_run','deny'].includes(decision))throw Error('未知权限决定');const p=pending.get(requestId);if(!p||p.sessionId!==id||p.runId!==runId)throw Error('此确认已过期或不属于当前任务');if(p.singleDecision&&decision==='allow_run')throw Error('主动处理建议需要逐项确认');pending.delete(requestId);p.resolve(decision);return {accepted:true}}
 return {authorize,respond,finish:runId=>runGrants.delete(runId)};
}
module.exports={PROFILES,READ,LABELS,profile,validate,createBroker,assertModeAllows};
