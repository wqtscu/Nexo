// Research project actions. The shared service owns unit normalization, pinning and revision checks.
import {$,esc,on,safe,call,modal,button} from './shell.js'
import {openComparisonSource,verifySource} from './comparison-source.js'
const opts=(items,pick='',empty='请选择')=>'<option value="">'+esc(empty)+'</option>'+items.map(({id,name,title})=>'<option '+(id===pick?'selected ':'')+'value="'+esc(id)+'">'+esc(title||name||id)+'</option>').join('')
const detail=(title,value)=>'<details><summary>'+esc(title)+'</summary><pre>'+esc(typeof value==='string'?value:JSON.stringify(value,null,2))+'</pre></details>'
const panel=(title,html)=>modal(title,'<div class="comparison">'+html+'</div>')
const group=(label,html)=>'<label class="group">'+esc(label)+html+'</label>'
const option=(label,id,inner)=>group(label,'<select class="field" id="'+id+'">'+inner+'</select>')
const pattern=(label,id,value='',attrs='')=>group(label,'<input class="field" id="'+id+'" value="'+esc(value)+'" '+attrs+'>')
const row=html=>'<div class="cmpRow">'+html+'</div>'
export async function contextPanel(id){
 const s=await call('sessionGet',{id}),u=s.contextUsage||await call('contextStatus',{id})
 const snap=s.databaseContext?.snapshot
 panel('聊天上下文','<h3>'+esc(s.title)+'</h3><p>'+esc(u.model)+' · '+(u.basis==='reported'?'上次请求':'当前估算')+' · '+Math.round(u.usedPercent)+'% 已用</p>'+
 '<progress max="100" value="'+Number(u.usedPercent)+'"></progress><p class="meta">已用 '+u.usedTokens+' / '+u.capacity+' tokens，可输入约 '+u.availableInputTokens+'，已压缩 '+u.compactions+' 次</p>'+
 (snap?'<h3>已选实验背景</h3><p>'+esc(snap.project.name)+' · '+esc(snap.dataset.title)+' · v'+snap.dataset.revision+'</p>'+
 '<p class="meta">固定在准备聊天时的版本。关联不证明行与样品一一对应。</p>'+
 detail('数据与输入指纹',snap.dataset)+snap.records.map(r=>detail('记录 · '+r.title+' · v'+r.revision,r)).join('')+snap.analyses.map(a=>detail('报告 · '+a.name+' · v'+a.revision,a)).join('')+detail('选择指纹与限制',[snap.fingerprint,...snap.limitations]):''))
}
export async function manageFigures(id,openChat){
 const s=await call('sessionGet',{id})
 const active=s.figures.filter(f=>f.hasArtifact)
 const p=panel('管理图形',active.map((f,i)=>row('<input aria-label="图名 '+(i+1)+'" class="field" maxlength="80" value="'+esc(f.title)+'">'+button('rename'+i,'改名')+button('drop'+i,'移至回收站',null,'danger'))).join('')+
 (!active.length?'<p class="meta">聊天中暂无图形</p>':'')+'<h3>回收站</h3>'+
 (s.deletedFigures.map((f,i)=>row('<span>'+esc(f.title)+' · '+f.versions+' 个版本</span>'+button('restore'+i,'恢复'))).join('')||'<p class="meta">没有已移除的图形</p>'))
 const list=$('.comparison',p)
 const change=async(method,figureId,params={})=>{
  if(list.inert)return
  list.inert=true
  try{
   await call(method,{id,figureId,...params})
   if(!list.isConnected||!p.open)return
   await openChat(id)
   if(list.isConnected)p.close()
  }finally{list.inert=false}
 }
 active.forEach((f,i)=>{
  on('#rename'+i,e=>change('renameFigure',f.id,{title:$('input',e.currentTarget.parentElement).value.trim()}),p)
  on('#drop'+i,e=>{
   const b=e.currentTarget
   if(!b.dataset.yes){b.textContent='确认移除';b.dataset.yes='true';return}
   return change('deleteFigure',f.id,{confirmed:true})
  },p)
 })
 s.deletedFigures.forEach((f,i)=>on('#restore'+i,()=>change('restoreFigure',f.id),p))
}
const sources={record:'实验记录',literature:'论文原页',dataset:'关联数据'}
const statuses={source_review:'来源待审核',draft:'草稿',incomplete:'条件不全',checked:'已核对'}
function proofRequest(project_id,data,r,field){
 return {project_id,id:r.id,field,expected_revision:data.revision,savedPage:r.pageOverrides?.[field]||r.source.page}
}
export async function projectActions(args){
 const {projectId:project_id,projectTitle}=args
 const reload=()=>projectActions(args)
 const data=await call('researchComparisonList',{project_id})
 const p=panel('对照与导出',row('<strong>'+esc(projectTitle)+'</strong><span class="spacer"></span>'+button('features','导出项目特征包','save'))+
 '<section id="featureConfirm" hidden><p>包含项目内实验记录、备注、已确认关联的数据版本和计算报告。CSV 和 JSON 仅保存在本机，注意核对分享范围。</p>'+button('confirmFeatures','生成并另存为 ZIP')+'<p class="meta" role="status"></p></section>'+
 row('<h3>循环条件对照</h3><span class="spacer"></span>'+button('newObservation','添加观测','plus','primary'))+
 '<p class="meta">先核对原始证据。仅完整、已核对且测试条件一致的非模拟观测进入同组比较。点击数值查看证据。</p><div id="conditionTable"></div>')
 on('#newObservation',()=>edit(args,data),p)
 on('#features',()=>{$('#featureConfirm',p).hidden=!$('#featureConfirm',p).hidden},p)
 on('#confirmFeatures',async e=>{
  const b=e.currentTarget,status=$('#featureConfirm [role=status]',p)
  b.disabled=true;status.textContent='正在核对来源并生成特征包…'
  try{
   const v=await call('notebookStructuredExport',{project_id,confirmed:true})
   if(!b.isConnected||!p.open)return
   const saved=await call('host.save',{name:'Nexo-project.zip',base64:v.base64})
   status.textContent=saved?'已导出 '+v.recordCount+' 条记录、'+v.datasetCount+' 份数据、'+v.analysisCount+' 份报告。':'已取消另存'
  }catch(error){status.textContent=error.message}finally{b.disabled=false}
 },p)
 if(!data.rows.length){$('#conditionTable',p).innerHTML='<p class="meta">尚未添加观测。可选择实验记录、关联表格或已索引的论文原页。</p>';return}
 const {rows,fields}=data
 const table=$('#conditionTable',p)
 table.innerHTML=option('选择参照样品','cmpBaseline',opts(rows.map(r=>({id:r.id,name:r.values.sample+' · '+r.source.title})),rows[0].id,'不设参照'))+'<div id="cmpResult"></div>'
 function render(){
  const base=rows.find(r=>r.id===$('#cmpBaseline',p).value)
  const match=r=>base&&base.conditionKey&&r.conditionKey===base.conditionKey
  const peers=rows.filter(match)
  const chart=peers.length>1?'<h3>同组保持率</h3>'+peers.map(r=>{
   const n=Number(r.values.retention),delta=Number((n-Number(base.values.retention)).toFixed(6))
   return row('<span>'+esc(r.values.sample)+'</span><progress max="'+Math.max(100,...peers.map(x=>Number(x.values.retention)))+'" value="'+n+'"></progress><strong>'+n+'%</strong><small>'+(r===base?'参照':(delta>0?'+':'')+delta+' 个百分点')+'</small>')
  }).join(''):'<p class="meta">没有可与参照样品同组比较的其他观测。</p>'
  const cell=(r,f,j)=>{
   const v=r.values[f.id],diff=base&&r!==base&&f.id in base.normalized&&base.normalized[f.id]!==r.normalized[f.id]
   return '<td'+(diff?' class="different"':'')+'><button data-index="'+j+'" data-key="'+f.id+'" title="'+esc(r.source.title)+'">'+esc(v||'缺失')+'</button></td>'
  }
  const area=$('#cmpResult',p)
  const differences=base?rows.filter(r=>r!==base).map(r=>{
   const delta=fields.filter(f=>Object.hasOwn(base.normalized,f.id)&&base.normalized[f.id]!==r.normalized[f.id])
   if(!delta.length)return ''
   return '<p class="meta">'+esc(r.values.sample)+' 与参照不同的条件为 '+delta.map(f=>esc(f.title)).join('、')+'</p>'
  }).join(''):''
  area.innerHTML=chart+differences+'<p class="meta">着色表示条件不同。A/g 已换算为 mA/g 后比较。</p><div class="cmpScroll"><table><thead><tr><th>来源与状态</th>'+fields.map(f=>'<th>'+esc(f.title)+(f.unit?' ('+esc(f.unit)+')':'')+'</th>').join('')+'<th>管理</th></tr></thead><tbody>'+
   rows.map((r,i)=>'<tr><td>'+sources[r.source.kind]+' · '+(r.source.synthetic?'模拟数据':statuses[r.status])+'</td>'+fields.map(f=>cell(r,f,i)).join('')+'<td>'+button('change'+i,'编辑')+button('remove'+i,'移除')+'</td></tr>').join('')+'</tbody></table></div><div id="cmpProof"></div>'
  rows.forEach((r,i)=>{
   on('#change'+i,()=>edit(args,data,r),area)
   on('#remove'+i,async e=>{
    const b=e.currentTarget
    if(!b.dataset.yes){b.dataset.yes='true';b.textContent='确认移除此行';return}
    await call('researchComparisonRemove',{project_id,id:r.id,expected_revision:data.revision,confirmed:true})
    await reload()
   },area)
  })
  let selection
  for(const b of area.querySelectorAll('[data-key]'))on(b,async()=>{
   selection=b
   const r=rows[b.dataset.index],field=b.dataset.key
   const proof=$('#cmpProof',area),f=fields.find(x=>x.id===field)
   proof.replaceChildren()
   const caption=f.title+' · '+(r.values[field]||'缺失')+(r.values[field]&&f.unit?' '+f.unit:'')
   if(r.source.kind==='literature'){
    const comparison=proofRequest(project_id,data,r,field),page=comparison.savedPage
    return openComparisonSource({anchor:b,source:r.source,comparison,page,caption,query:r.values[field],
     quote:page===r.source.page?r.source.excerpt:''})
   }
   const ev=await call('researchComparisonEvidence',{project_id,id:r.id,field,expected_revision:data.revision})
   if(selection!==b||!b.isConnected)return
   const s=ev.source
   let html='<h3>'+esc(s.title)+'</h3><p>'+esc(caption)+'</p>'
   if(s.dataCell)html+='<strong>第 '+s.dataCell.row+' 行 · '+esc(s.dataCell.field)+' · '+esc(s.dataCell.value)+' '+esc(s.dataCell.unit)+'</strong>'
   if(s.analysis)html+=detail('计算报告 · '+s.analysis.name,s.analysis)
   html+='<p>'+esc(s.record.notes)+'</p>'
   if(selection!==b||!b.isConnected)return
   proof.innerHTML=html+detail('来源版本与指纹',s);proof.scrollIntoView({block:'nearest'})
  })
 }
 $('#cmpBaseline',p).onchange=render;render()
}
async function edit(args,data,old){
 const {projectId:project_id}=args
 const [state,db]=old?[null,null]:await Promise.all([call('notebookState',{project_id}),call('notebookDatabaseState',{project_id})])
 const p=panel(old?'编辑观测':'添加观测',(!old?option('证据来源','sourceKind',opts(Object.entries(sources).map(([id,name])=>({id,name})),args.datasetId?'dataset':'record'))+'<div id="cmpSource"></div>':row('<strong>证据已固定 · '+esc(old.source.title)+'</strong>'+
  (old.source.kind==='literature'?button('cmpOriginal','查看原页 · 第 '+old.source.page+' 页','book'):'')))+
 '<div id="cmpInputs" class="cmpGrid">'+data.fields.map(f=>{
  const title=f.title+(f.unit?' ('+f.unit+')':'')
  const value=old?.values[f.id],key='value-'+f.id
  return '<div>'+(f.options?option(title,key,opts(f.options.map(id=>({id})),value)):pattern(title,key,value,'maxlength="500" placeholder="'+esc(f.hint||'')+'"'))+
   '<div class="cmp-proof-page" hidden><input type="number" min="1" step="1" placeholder="取证页码" class="field proofPage" aria-label="'+esc(f.title)+'取证页码" id="page-'+f.id+'" value="'+esc(old?.pageOverrides?.[f.id])+'">'+
   '<button type="button" class="btn" aria-label="核对'+esc(f.title)+'原页" id="proof-'+f.id+'">原页</button></div></div>'
 }).join('')+'</div><p class="meta">未知条件请留空。该行固定在当前来源版本，仅将已逐项复查的数值标记为已核对。</p>'+
 row('<label><input type="checkbox" id="cmpVerified"> 已逐项核对证据</label><span class="spacer"></span>'+button('cmpBack','返回')+button('cmpSave','保存观测',null,'primary')))
 const value=id=>$('#'+id,p)?.value
 const records=state?.records.filter(r=>['experiment','operation','test'].includes(r.kind)&&r.payload.entryType!=='protocol').map(r=>({id:r.id,name:r.payload.name,notes:r.payload.notes,revision:r.revision}))||[]
 let source,epoch=0
 const update=()=>{$('#cmpVerified',p).checked=false}
 $('#cmpInputs',p).oninput=update
 function sourceButtons(what){
  for(const f of data.fields){
   const input=$('#page-'+f.id,p)
   input.parentElement.hidden=(old?.source.kind||value('sourceKind'))!=='literature'
   input.placeholder=what?.kind==='literature'?'默认第 '+what.page+' 页':'取证页码'
   $('#proof-'+f.id,p).disabled=what?.kind!=='literature'
  }
 }
 function inspect(anchor,f){
  const pin=old?.source||source
  if(pin?.kind!=='literature')throw Error('请先核对论文原页')
  const field=f?.id,input=field&&$('#page-'+field,p),query=field&&value('value-'+field).trim()
  if(input&&!input.validity.valid)throw Error('请填写有效的取证页码')
  const page=input?.value?input.valueAsNumber:pin.page
  const quote=page===pin.page?(old?pin.excerpt:value('cmpQuote').trim()):''
  const caption=f?f.title+(query?' · '+query+(f.unit?' '+f.unit:''):''):'观测依据'
  const accept=old||page!==pin.page?null:text=>{
   if(source!==pin)return
   const box=$('#cmpQuote',p)
   box.value=text;update()
  }
  return openComparisonSource({anchor,source:pin,comparison:old&&proofRequest(project_id,data,old,field),page,caption,query,quote,draft:true,accept})
 }
 on('#cmpOriginal',e=>inspect(e.currentTarget),p)
 for(const f of data.fields)on('#proof-'+f.id,e=>inspect(e.currentTarget,f),p)
 function preview(what){
  update()
  source=what;sourceButtons(what)
  const box=$('#cmpSourcePreview',p)
  if(!box)return
  box.textContent=what?.kind==='dataset'?('版本 '+what.datasetRevision+' · '+(what.dataCell?'已定位单元格':'已选择计算报告')):''
 }
 async function choose(){
  const seq=++epoch,kind=old?.source.kind||value('sourceKind')
  sourceButtons(old?.source)
  if(old)return
  const area=$('#cmpSource',p)
  area.replaceChildren();update();source=null
  const recordSelect=list=>option('实验记录','cmpRecord',opts(list,args.recordId))
  const readRecord=()=>{
   const r=records.find(r=>r.id===value('cmpRecord'))
   return r&&{recordId:r.id,recordRevision:r.revision}
  }
  if(kind==='record'){
   area.innerHTML=recordSelect(records)+'<p class="meta"></p>'
   const show=()=>{
    const r=records.find(r=>r.id===value('cmpRecord'))
    $('p',area).textContent=r?.notes||(records.length?'请按记录原文填写观测。':'请先在项目中建立实验记录。')
    preview(r?{kind,...readRecord()}:null)
   }
   $('#cmpRecord',p).onchange=show;show()
  }
  if(kind==='dataset'){
   area.innerHTML=option('数据表','cmpData',opts(db.datasets,args.datasetId))+'<div id="cmpColumns"></div>'
   let datasetView=0
   const show=()=>{
    const view=++datasetView
    const d=db.datasets.find(d=>d.id===value('cmpData')),box=$('#cmpColumns',p)
    box.replaceChildren();preview(null)
    if(!d)return
    const linked=[...d.linkedRecords,...(d.folderRecords||[])]
    if(!linked.length){box.textContent='请先将数据与实验记录关联。';return}
    box.innerHTML=recordSelect(linked)+option('取证位置','cmpAnalysis',opts(d.analyses,'','原始数据单元格'))+
     '<div id="cmpCell" class="cmpGrid">'+pattern('数据行号（从 1 开始）','cmpRow',1,'type="number" min="1" max="'+d.rows+'" step="1"')+
     option('列名','cmpField',opts(d.fields.map(id=>({id}))))+'</div><div id="cmpSourcePreview" class="meta"></div>'
    if(!value('cmpRecord')&&linked.length===1)$('#cmpRecord',p).value=linked[0].id
    let check=0
    const locate=safe(async()=>{
     const rid=readRecord(),analysisId=value('cmpAnalysis'),row=Number(value('cmpRow')),field=value('cmpField')
     const ticket=++check
     preview(null);$('#cmpCell',p).hidden=!!analysisId
     if(!rid)return
     const base={kind,...rid,datasetId:d.id,datasetRevision:d.revision}
     if(analysisId){preview({...base,analysisId});return}
     if(!field||!Number.isInteger(row)||row<1||row>d.rows)return
     const v=await call('notebookDatasetPreview',{project_id,dataset_id:d.id,revision:d.revision,sha256:d.sha256,offset:row-1,limit:1})
     if(view!==datasetView||ticket!==check||!box.isConnected||value('cmpData')!==d.id||seq!==epoch)return
     const raw=v.preview[0]?.[field]
     if(raw===undefined||raw===null||raw==='')return
     preview({...base,dataCell:{row,field}})
     $('#cmpSourcePreview',p).textContent='第 '+row+' 行 · '+field+' = '+raw+' '+(v.units[field]||'')
    })
    box.oninput=locate
   }
   $('#cmpData',p).onchange=show;show()
  }
  if(kind==='literature'){
   const {projects}=await call('literatureProjects')
   if(!area.isConnected||seq!==epoch)return
   area.innerHTML=option('文献集合','cmpCollection',opts(projects,projects[0]?.id))+row('<input aria-label="检索题录" id="cmpSearch" class="field" placeholder="输入标题或 DOI">'+button('cmpFind','检索'))+
    option('论文','cmpPaper','')+row('<input aria-label="证据页" type="number" min="1" step="1" value="1" id="cmpPage" class="field">'+button('cmpRead','核对原页'))+
    '<div id="cmpPageText"></div>'+group('原文摘录（可选）','<textarea class="field" id="cmpQuote" rows="2" maxlength="12000" placeholder="连续原文，至少 8 个字符"></textarea>')
   let req=0
   const reset=()=>{++req;preview(null);$('#cmpPageText',p).replaceChildren();$('#cmpQuote',p).value=''}
   const find=async()=>{
    reset()
    const projectId=value('cmpCollection'),tag=req
    $('#cmpPaper',p).replaceChildren()
    if(!projectId)return
    const result=await call('literatureDocuments',{projectId,query:value('cmpSearch'),limit:100,offset:0})
    if(!area.isConnected||seq!==epoch||tag!==req)return
    $('#cmpPaper',p).innerHTML=opts(result.items,result.items[0]?.id,'请选择已索引的 PDF，最多显示 100 篇')
   }
   on('#cmpFind',find,p);$('#cmpCollection',p).onchange=safe(find)
   $('#cmpPaper',p).onchange=reset;$('#cmpPage',p).oninput=reset;$('#cmpQuote',p).oninput=update
   on('#cmpRead',async e=>{
    const anchor=e.currentTarget
    if(source?.kind==='literature')return inspect(anchor)
    const projectId=value('cmpCollection'),documentId=value('cmpPaper'),page=Number(value('cmpPage')),tag=++req
    if(!documentId||!Number.isSafeInteger(page)||page<1)throw Error('请选择已索引的 PDF 并输入页码')
    const v=await call('literatureSource',{projectId,documentId,page})
    if(!area.isConnected||!anchor.isConnected||!p.open||seq!==epoch||tag!==req)return
    const pin={kind,projectId,documentId,page,indexRevision:v.indexRevision,sha256:v.document.sha256}
    verifySource(v,pin,page)
    preview(pin)
    $('#cmpPageText',p).innerHTML=detail('本页索引文字',v.pageText||v.rawPageText||'该页暂无可检索的文字')
    return inspect(anchor)
   },p)
   await find()
  }
 }
 if(!old)$('#sourceKind',p).onchange=safe(choose)
 on('#cmpBack',()=>projectActions(args),p)
 on('#cmpSave',async e=>{
  if(!old&&!source)throw Error('请先选择并核对证据来源')
  const b=e.currentTarget,values={},page_overrides={}
  for(const f of data.fields){
   values[f.id]=value('value-'+f.id).trim()
   const page=$('#page-'+f.id,p)
   if(!page.parentElement.hidden){
    if(!page.validity.valid)throw Error('请核对'+f.title+'取证页码')
    if(page.value)page_overrides[f.id]=Number(page.value)
   }
  }
  if(source?.kind==='literature')source.excerpt=value('cmpQuote').trim()
  b.disabled=true
  try{
   await call('researchComparisonSave',{project_id,expected_revision:data.revision,id:old?.id,source,values,page_overrides,confirmed:$('#cmpVerified',p).checked})
   if(b.isConnected&&p.open)await projectActions(args)
  }finally{b.disabled=false}
 },p)
 await choose()
}
