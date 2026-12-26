'use strict'
// The shared handler obtains CIFs and the instrument exclusively through its
// two native dialogs. This renderer-facing endpoint never accepts a path.
const busy=new WeakSet()
const fingerprint=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
function displayName(value){
 return typeof value==='string'?value.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g,'').slice(0,255):''
}
function file(entry,fallback){
 if(!entry||!fingerprint(entry.sha256))return null
 return {name:displayName(entry.source_name)||displayName(entry.path)||fallback,sha256:entry.sha256}
}
function describe(d){
 const inputs=d.meta?.refinement_inputs
 const structures=Array.isArray(inputs?.cif_files)?inputs.cif_files.slice(0,4).map(x=>file(x,'结构 CIF')).filter(Boolean):[]
 const instrument=file(inputs?.instrument_file,'仪器参数')
 const summary=d.context.refinement_inputs
 const attached=!!(summary?.ready&&instrument&&structures.length&&structures.length===summary.phase_count&&
  structures.length===inputs?.cif_files?.length)
 return {id:d.id,title:displayName(d.title)||displayName(d.sourceFilename)||'XRD',
  rows:d.context.row_count,sigma:d.context.sigma_available===true,
  sha256:fingerprint(d.sha256)?d.sha256:null,
  metadataSHA256:fingerprint(d.metadata_sha256)?d.metadata_sha256:null,attached,structures,instrument}
}
function context(session){
 const items=(session.datasets||[]).filter(d=>d?.context?.kind==='xrd').map(describe)
 const readonly=session.agentPermission==='read_only'||!!session.pendingApproval||session.agentRun?.status==='running'
 // The optional shared GSAS-II runner targets Darwin arm64 only. Presence of
 // copied inputs or a sigma column must never be interpreted as an engine.
 return {items,readonly,engine:{name:'GSAS-II',available:false}}
}
async function handle(h,method,p={}){
 const attach=method==='attachRefinement'
 if(!attach&&method!=='windows.refinementContext')throw Error('未知的精修资料操作')
 const allowed=attach?['id','datasetId','expectedSHA256','expectedMetadataSHA256','confirmed']:['id']
 if(!p||typeof p.id!=='string'||!p.id||p.id.length>160||Object.keys(p).some(k=>!allowed.includes(k)))
  throw Error('请从当前对话的 XRD 数据选择精修资料')
 if(!attach)return context(await h.sessionGet({id:p.id}))
 if(p.confirmed!==true||typeof p.datasetId!=='string'||!p.datasetId||p.datasetId.length>160)throw Error('请确认添加精修资料的目标数据')
 if(busy.has(h))throw Error('正在选择精修资料，请完成后再操作')
 busy.add(h)
 try{
  const initial=context(await h.sessionGet({id:p.id}))
  if(initial.readonly)throw Error('当前对话只读或正在计算，请稍后重试')
  const source=initial.items.find(v=>v.id===p.datasetId)
  if(!source)throw Error('请先选中当前对话内的 XRD 数据')
  if(!fingerprint(p.expectedSHA256)||!fingerprint(p.expectedMetadataSHA256)||
     source.sha256!==p.expectedSHA256||source.metadataSHA256!==p.expectedMetadataSHA256)
   throw Error('XRD 数据或精修资料已变化，请刷新后重新核对')
  const result=context(await h.attachRefinement({id:p.id,datasetId:p.datasetId}))
  const after=result.items.find(v=>v.id===p.datasetId)
  if(!after||after.sha256!==source.sha256)throw Error('原始谱图已变化，请重新选择并核对')
  const changed=after.metadataSHA256!==source.metadataSHA256
  if(changed&&!after.attached)throw Error('精修资料未通过文件核对，请重新选择')
  return {...result,changed}
 }finally{busy.delete(h)}
}
module.exports={handle}
