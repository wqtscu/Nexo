// Shared library and paper relations from the local citation index.
import {write} from './reply.js'
import {openTask} from './connector.js'
import {codexTask} from './workspace.js'
import {t} from './locale.js'
function el(tag,cls,body){
 const node=document.createElement(tag)
 if(cls)node.className=cls
 if(body!=null)node.textContent=body
 return node
}
function check(label){
 const field=el('label','lit-checkbox'),input=el('input')
 input.type='checkbox';field.append(input,document.createTextNode(label));return {field,input}
}
function modal(title,report){
 const root=el('dialog','lib-dialog')
 const controls=el('div','lit-row'),body=el('div','lib-dialog-body'),error=el('div','error'),foot=el('div','lit-row')
 root.append(controls,body,error,foot)
 const close=()=>{if(!body.hasAttribute('aria-busy'))root.close()}
 root.addEventListener('cancel',e=>{if(body.hasAttribute('aria-busy'))e.preventDefault()})
 const act=(label,fn,cls='btn')=>{
  const button=el('button',cls,label)
  button.type='button'
  button.onclick=async()=>{
   error.textContent=''
   try{await fn()}catch(e){if(root.open)error.textContent=e.message;else report(e.message)}
  }
  return button
 }
 controls.append(el('h2','',title),el('span','spacer'),act(t('关闭'),close))
 document.body.append(root)
 root.onclose=()=>root.remove()
 root.showModal()
 return {root,body,act,foot,error,close}
}
export async function selectLibrarySource({call,toast,owner,projectId,projectName,kind,valid}){
 const zotero=kind==='zotero'
 let preview=await call('librarySourcePreview',{kind})
 if(preview.canceled)return
 try{
  if(!valid())return
  const {root,act,body,foot,error,close}=modal(zotero?'从 Zotero 导入':'导入 RIS 题录',toast)
  const outside=new MutationObserver(()=>{if(!owner.isConnected&&!body.inert)close()})
  outside.observe(document.body,{subtree:true,childList:true})
  const live=()=>root.open&&owner.isConnected&&valid()
  const source=el('select','field')
  source.setAttribute('aria-label',zotero?'Zotero 集合':'RIS 来源')
  const children=check('包括子集合'),list=el('div','lib-choice'),summary=el('small')
  children.field.hidden=!zotero
  const next=el('div','lit-row'),selection=new Set(),permissions=el('div')
  const permissionButtons=el('div','lit-row')
  let ticket=0,imported
  const clean=text=>String(text).replace(/[\u202a-\u202e\u2066-\u2069]/gi,'')
  function scope(data){
   const box=el('div','lib-reference')
   box.append(el('small','','只读来源 · '+clean(data.sourceFile)))
   if(data.storageRoot)box.append(el('small','','Zotero 存储 · '+clean(data.storageRoot)))
   box.append(el('small','','关联 PDF · '+(data.linkedRoot?clean(data.linkedRoot):'尚未授权文件夹')))
   return box
  }
  async function busy(task){
   if(body.inert||!live())return
   body.inert=foot.inert=true
   body.setAttribute('aria-busy','true')
   try{await task()}finally{
    body.inert=foot.inert=false
    body.removeAttribute('aria-busy')
    if(!live())close()
   }
  }
  const pick=act('选择 PDF 基准文件夹…',()=>folder('pick'))
  const clear=act('清除文件夹授权',()=>folder('clear'))
  permissionButtons.append(pick,clear)
  async function folder(mode){
   return busy(async()=>{
    const updated=await call('librarySourcePreview',{kind,sourceId:preview.sourceId,folder:mode})
    if(updated.canceled)return
    preview=updated
    if(live())await fill(source.value)
   })
  }
  const confirm=act('查看附件计划',review,'btn primary')
  function controls(){
   body.replaceChildren(el('p','lit-hint','导入到「'+projectName+'」。'+(zotero?'自动识别库内存储的 PDF。':'')+
    '关联文件仅在所选文件夹内按题录路径匹配。更换文件夹会刷新快照，请重新勾选文献。'),
    permissions,permissionButtons,source,children.field,summary,list,next)
   foot.replaceChildren(el('span','spacer'),act(t('取消'),close),confirm)
   update()
  }
  function update(){
   confirm.textContent='查看附件计划 · '+selection.size
   confirm.disabled=!selection.size
  }
  function title(item){return clean(item.title||item.doi||'未命名文献')}
  function status(item){
   const missing=item.errors.length
   return (item.pdfCount?item.pdfCount+' 个本地 PDF':'仅题录')+(missing?' · '+missing+' 个附件缺失或未授权':'')
  }
  async function review(){
   if(!selection.size||!live())return
   const selected={sourceId:preview.sourceId,projectId,collectionIds:[source.value],includeChildren:children.input.checked,itemIds:[...selection]}
   const tag=++ticket
   const restore=()=>{
    ++ticket
    controls()
    confirm.focus()
   }
   const progress=el('strong','','核对所选文件与导入权限…')
   progress.setAttribute('role','status')
   body.replaceChildren(progress)
   foot.replaceChildren(act('返回选择',restore))
   const plan=await call('windows.libraryReview',selected)
   if(!live()||tag!==ticket)return
   const rows=el('div','lib-choice')
   let count=0,missing=0
   for(const item of plan.items){
    count+=item.pdfCount
    missing+=item.errors.length
    const row=el('div','lib-reference')
    row.append(el('strong','',title(item)),el('small','',status(item)))
    for(const file of item.attachments||[]){
     row.append(el('small','',(file.available?'复制':'跳过')+' · '+(file.scope==='storage'?'库内存储':'关联文件')+' · '+clean(file.name||'未命名附件')))
    }
    rows.append(row)
   }
   const {target}=plan
   progress.textContent='附件计划 · '+plan.items.length+' 篇文献 · '+count+' 个本地 PDF'
   body.append(el('p','lit-hint','导入到「'+target.name+'」。保留题录和可读取的 PDF，不修改原件。'+
    (target.online?'已允许联网补全题录。'+(target.automatic?'已启用开放全文自动获取。':''):'当前为离线模式。')),scope(plan),rows)
   if(missing)body.append(el('small','',missing+' 个附件缺失或未授权。可返回选择文件夹，或导入后打开题录补挂 PDF。'))
   const submit=act('确认导入',()=>busy(async()=>{
    if(tag!==ticket)return
    submit.disabled=true
    try{
     imported=await call('librarySourceImport',{...selected,reviewId:plan.reviewId,confirmed:true})
     root.close()
    }catch(e){restore();throw e}
   }),'btn primary')
   foot.append(el('span','spacer'),submit)
  }
  async function show(offset=0,reset=false){
   const tag=++ticket
   list.replaceChildren();next.replaceChildren();error.textContent=''
   if(reset)selection.clear()
   update();confirm.disabled=true
   summary.textContent=''
   if(!source.value)return
   summary.textContent='正在核对题录…'
   try{
    const result=await call('librarySourceItems',{sourceId:preview.sourceId,collectionIds:[source.value],includeChildren:children.input.checked,limit:50,offset})
    if(!live()||tag!==ticket)return
    summary.textContent='共 '+result.total+' 条'
    const checks=[]
    for(const item of result.items){
     const {field,input}=check('')
     const label=el('span')
     label.append(el('strong','',title(item)),el('small','',status(item)))
     field.append(label);list.append(field);checks.push(input)
     input.checked=selection.has(item.id)
     input.onchange=()=>{if(input.checked)selection.add(item.id);else selection.delete(item.id);update()}
    }
    if(checks.length)next.append(act('全选本页',()=>{for(const c of checks){c.checked=true;c.onchange()}}),act('清空选择',()=>{selection.clear();checks.forEach(c=>c.checked=false);update()}))
    if(offset)next.append(act(t('上一页'),()=>show(offset-50)))
    if(offset+50<result.total)next.append(act(t('下一页'),()=>show(offset+50)))
    update()
   }catch(e){if(live()&&tag===ticket){summary.textContent='';error.textContent=e.message}}
  }
  async function fill(preferred){
   permissions.replaceChildren(scope(preview))
   clear.hidden=!preview.linkedRoot
   pick.textContent=preview.linkedRoot?'更换 PDF 基准文件夹…':'选择 PDF 基准文件夹…'
   source.replaceChildren()
   if(zotero)source.add(new Option('请选择一个集合',''))
   const byId=new Map(preview.collections.map(x=>[x.id,x]))
   for(const row of preview.collections){
    const names=[row.name]
    let parent=byId.get(row.parentId)
    while(parent&&names.length<25){names.unshift(parent.name);parent=byId.get(parent.parentId)}
    source.add(new Option(clean(names.join(' / '))+' · '+row.itemCount,row.id))
   }
   if(byId.has(preferred))source.value=preferred
   return show(0,true)
  }
  source.onchange=children.input.onchange=()=>show(0,true)
  controls()
  const done=new Promise(resolve=>root.addEventListener('close',resolve,{once:true}))
  await fill()
  await done
  outside.disconnect()
  return imported
 }finally{await call('librarySourceClose',{sourceId:preview.sourceId}).catch(()=>{})}
}
export async function materials({call,toast,projectId,readPage,valid}){
 const {root,body,act,error}=modal('写作素材库',toast)
 const search=el('input','field')
 search.placeholder='搜索原文、文章标题或 DOI';search.type='search'
 const list=el('div','lib-choice');body.append(search,list)
 let stamp=0,timer
 async function load(offset=0){
  const tag=++stamp
  const {items,nextOffset}=await call('literatureWritingExcerpts',{projectId,query:search.value.trim(),offset})
  if(!root.open||!valid()||stamp!==tag)return
  if(!offset)list.replaceChildren()
  if(!items.length&&!offset)list.append(el('p','lit-hint','未找到素材。在 PDF 原页或索引文字中选取一段原文，点击「存入素材库」。'))
  for(const row of items){
   const block=el('details','lib-excerpt')
   const title=el('summary','',row.materialTitle+' · 第 '+row.page+' 页')
   const copy=el('p','',row.preview)
   const open=act('定位原页',async()=>{root.close();await readPage(row.documentId,row.page,row.indexRevision)})
   const remove=act('移除摘录',async()=>{
    if(!valid()||!confirm('从写作素材库移除这条摘录？文献和 PDF 原件会保留。'))return
    remove.disabled=true
    try{
     await call('literatureRemoveWritingExcerpt',{id:row.id,projectId})
     if(valid()&&root.open)await load()
    }finally{remove.disabled=false}
   },'btn danger')
   const bar=el('div','lit-row')
   const copySource=act(t('复制素材与引文'),async()=>{
    const item=await call('literatureWritingExcerpt',{id:row.id,projectId})
    if(!root.open||!valid())return
    const reference=[row.materialTitle,'第 '+row.page+' 页',item.doi].filter(Boolean).join(' · ')
    const value=[item.excerpt,item.translation,reference,...(item.references||[]).map(c=>c.entry||c.marker)].filter(Boolean).join('\n\n')
    if(!await write(value))throw Error('无法复制素材。')
    copySource.textContent=t('已复制')
   })
   bar.append(open,copySource,remove)
   block.append(title,copy,bar)
   block.ontoggle=async()=>{
    if(!block.open||block.dataset.loaded)return
    try{
     const item=await call('literatureWritingExcerpt',{id:row.id,projectId})
     copy.textContent=item.excerpt
     if(item.method?.summary){
      block.append(el('p','',item.method.summary))
      for(const parameter of item.method.parameters||[])block.append(el('small','',parameter.name+' · '+parameter.value))
     }
     if(item.translation)block.append(el('p','',item.translation))
     for(const cite of item.references||[])block.append(el('small','',cite.entry||cite.marker+' · 未解析'))
     block.dataset.loaded='1'
    }catch(e){error.textContent=e.message}
   }
   list.append(block)
  }
  if(Number.isInteger(nextOffset)&&nextOffset>offset){
   const more=act('查看更多',async()=>{await load(nextOffset);more.remove()})
   list.append(more)
  }
 }
 search.oninput=()=>{stamp++;clearTimeout(timer);timer=setTimeout(()=>{if(root.open)load().catch(e=>error.textContent=e.message)},240)}
 try{await load()}catch(e){error.textContent=e.message}
}
export async function relationshipMap({call,toast,projectId,readPage,valid}){
 const {root,body,act,error}=modal('文献关系',toast)
 root.classList.add('lib-wide')
 body.append(el('p','lit-hint','正在从本地题录和参考文献建立关系…'))
 try{
  const [info,map]=await Promise.all([call('literatureAnalytics',{projectId}),call('literatureCollectionMap',{projectId})])
  if(!valid()||!root.open)return
  const scope=el('p','lit-hint',info.paperCount+' 篇论文 · '+info.fullTextCount+' 篇有全文 · '+map.referenceCoverage+' 篇可识别参考文献。相同 DOI 合并统计。')
  body.replaceChildren(scope)
  if(!map.nodes.length)return
  const colors={direct:'#3479cd',shared:'#27806b',content:'#a76cd5'}
  const kind={direct:'直接引用',shared:'共同参考文献',content:'内容相似'}
  const nodes=new Map(map.nodes.map(n=>[n.id,n]))
  const all=Object.keys(kind).flatMap(k=>map[k].map(item=>({...item,kind:k})))
  const canvas=el('canvas','lib-map')
  const chooser=el('select','field'),filters=el('div','lit-row'),context=el('div','lib-relations')
  chooser.setAttribute('aria-label','选中文献')
  for(const node of map.nodes)chooser.add(new Option(node.title,node.id))
  const enabled=new Set(Object.keys(kind))
  for(const [k,title] of Object.entries(kind)){
   const {input,field}=check(title+' '+map[k].length);input.checked=true;field.style.color=colors[k]
   input.onchange=()=>{if(input.checked)enabled.add(k);else enabled.delete(k);render()}
   filters.append(field)
  }
  const viewport=el('div','mapViewport')
  viewport.style.overflow='auto';viewport.style.maxHeight='48vh'
  viewport.append(canvas)
  let zoom=1
  const resizeMap=value=>{
   zoom=Math.min(3,Math.max(1,value))
   canvas.style.width=zoom*100+'%';canvas.style.height=zoom*290+'px'
   if(zoom===1){viewport.scrollTop=0;viewport.scrollLeft=0}
  }
  filters.append(act('放大关系图',()=>resizeMap(zoom+.25)),act('缩小关系图',()=>resizeMap(zoom-.25)),act('显示整个集合',()=>resizeMap(1)))
  body.append(filters,viewport,chooser,context)
  const xy=n=>[18+n.x*(canvas.clientWidth-36),18+n.y*(canvas.clientHeight-36)]
  function paint(){
   const width=canvas.clientWidth,height=canvas.clientHeight,scale=Math.min(devicePixelRatio||1,2)
   if(!width||!height)return
   canvas.width=width*scale;canvas.height=height*scale
   const ctx=canvas.getContext('2d');ctx.scale(scale,scale)
   for(const e of all){
    if(!enabled.has(e.kind))continue
    const a=nodes.get(e.from),b=nodes.get(e.to)
    if(!a||!b)continue
    ctx.globalAlpha=[a.id,b.id].includes(chooser.value)?.87:.2
    ctx.lineWidth=ctx.globalAlpha>.5?2:1;ctx.strokeStyle=colors[e.kind]
    ctx.beginPath();ctx.moveTo(...xy(a));ctx.lineTo(...xy(b));ctx.stroke()
   }
   ctx.globalAlpha=1
   for(const n of map.nodes){
    const [x,y]=xy(n),active=chooser.value===n.id
    ctx.beginPath();ctx.arc(x,y,active?8:map.nodes.length>100?3:5,0,Math.PI*2)
    ctx.fillStyle=active?'#317cdf':n.hasFullText?'#6287a9':'#a4a9b2';ctx.fill()
    if(map.nodes.length<=10){
     ctx.fillStyle=getComputedStyle(body).color;ctx.font='12px system-ui';ctx.textAlign='center'
     ctx.fillText(n.title.length>25?n.title.slice(0,23)+'…':n.title,Math.min(width-84,Math.max(84,x)),y+22,148)
    }
   }
  }
  const jump=(id,page=1,rev)=>{root.close();return readPage(id,page,rev||nodes.get(id)?.indexRevision||undefined)}
  function render(){
   const id=chooser.value
   const edges=all.filter(e=>enabled.has(e.kind)&&(e.from===id||e.to===id))
   context.replaceChildren(act('阅读所选论文',()=>jump(id)))
   if(!edges.length)context.append(el('p','lit-hint','当前范围内没有可确认的关联。'))
   for(const e of edges){
    const direct=e.from===id,other=direct?e.to:e.from,proof=e.references?.[0]
    const label=e.kind==='content'?'内容相似 · '+e.terms.join('、'):e.kind==='shared'?'共同参考文献 '+e.count+' 条':direct?'引用了':'被引用于'
    const b=act('',()=>jump(other),'lit-result')
    b.append(el('small','',label),el('strong','',nodes.get(other)?.title||'未命名文献'))
    context.append(b)
    const task=codexTask(projectId,{from:nodes.get(e.from),to:nodes.get(e.to),relationship:e.kind})
    if(task)context.append(act(t('交给 Codex…'),()=>openTask(task)))
    if(proof?.fromPage)context.append(act('查看引用 · 第 '+proof.fromPage+' 页',()=>jump(e.from,proof.fromPage,proof.fromRevision)))
    if(proof?.toPage)context.append(act('对照引用 · 第 '+proof.toPage+' 页',()=>jump(e.to,proof.toPage,proof.toRevision)))
   }
   context.append(el('p','lit-hint','内容相似来自题名、摘要或首页中的共现词，不代表引用关系。'))
   paint()
  }
  chooser.onchange=render
  canvas.onclick=e=>{
   let dist=20,pick
   for(const n of map.nodes){const [x,y]=xy(n),d=Math.hypot(e.offsetX-x,e.offsetY-y);if(d<dist){pick=n.id;dist=d}}
   if(pick){chooser.value=pick;render()}
  }
  const resize=new ResizeObserver(paint);resize.observe(canvas)
  root.addEventListener('close',()=>resize.disconnect(),{once:true})
  render()
 }catch(e){body.replaceChildren();error.textContent=e.message}
}

// All edits refer to the active local catalogue. PDF bytes and external
// Zotero records remain unchanged.
function inputField(parent,label,value='',span=false){
 const wrap=el('label',span?'lib-full':'')
 const input=el('input','field')
 input.value=value??''
 input.setAttribute('aria-label',label)
 wrap.append(el('small','',label),input)
 parent.append(wrap)
 return input
}
async function commit(dialog,fn){
 if(!dialog.root.open||dialog.body.inert)return
 dialog.body.inert=dialog.foot.inert=true
 dialog.body.setAttribute('aria-busy','true')
 try{await fn()}
 finally{dialog.body.inert=dialog.foot.inert=false;dialog.body.removeAttribute('aria-busy')}
}
export function editPaper({doc,call,toast,valid,refresh,reindex}){
 const dlg=modal('编辑文献信息',toast)
 const {body,foot,act,root}=dlg
 const scope={projectId:doc.projectId,documentId:doc.id}
 const grid=el('div','lib-fields')
 const fields=new Map()
 const values=[['title','论文名称'],['authors','作者（分号分隔）'],['journal','期刊'],['year','年份'],
  ['volume','卷'],['issue','期'],['pages','页码'],['articleNumber','文章编号'],
  ['affiliations','单位（分号分隔）'],['folders','文件夹（分号分隔，可用 / 嵌套）']]
 const lists=new Set(['authors','affiliations','folders'])
 for(const [key,title] of values){
  const input=inputField(grid,title,lists.has(key)?doc[key]?.join('；'):doc[key],lists.has(key)||key==='title')
  fields.set(key,{input,initial:input.value})
 }
 const metrics=el('details','lib-journal'),metric=el('div','lib-fields')
 metrics.append(el('summary','','期刊影响因子'),el('small','','指标按期刊和年份记录，适用于本机库中相同期刊的文献。'),metric)
 const factor=inputField(metric,'JIF',doc.impactFactor?.value)
 const edition=inputField(metric,'指标年份',doc.impactFactor?.edition)
 const attribution=inputField(metric,'来源',doc.impactFactor?.source,true)
 const marker=()=>JSON.stringify([factor.value,edition.value,attribution.value])
 const start=marker()
 body.append(grid,metrics,el('small','',doc.doi?'DOI · '+doc.doi:'仅更新本地题录，保留 PDF 原件。'))
 body.addEventListener('input',()=>body.setAttribute('data-unsaved',''))
 const save=act('保存题录',()=>commit(dlg,async()=>{
  if(!valid())return
  const metadata={}
  for(const [key,{input,initial}] of fields){
   if(input.value===initial)continue
   const value=input.value.trim()
   if(key==='year'&&value&&!/^\d{4}$/.test(value))throw Error('请填写四位年份，或留空。')
   metadata[key]=lists.has(key)?value.split(/[;；]/).map(x=>x.trim()).filter(Boolean):key==='year'?(value?Number(value):null):value
  }
  const metricChanged=marker()!==start
  const m={edition:Number(edition.value),value:Number(factor.value),source:attribution.value.trim()}
  if(metricChanged&&(!fields.get('journal').input.value.trim()||!factor.value.trim()||!Number.isFinite(m.value)||m.value<0||m.value>10000||
    !Number.isInteger(m.edition)||m.edition<1997||m.edition>2100||!m.source||m.source.length>300))throw Error('请核对期刊名、影响因子、指标年份和来源。')
  if(Object.keys(metadata).length)await call('literatureUpdateMetadata',{...scope,metadata})
  if(metricChanged){
   try{await call('literatureJournalImpactFactor',{...scope,...m})}
   catch(e){throw Error('期刊指标未保存。'+e.message)}
  }
  root.close()
  if(valid())await refresh()
 }),'btn primary')
 if(reindex)foot.append(act('重建全文索引',()=>commit(dlg,async()=>{
  if(!valid()||!confirm('重新索引当前 PDF？未保存的题录更改会丢失。'))return
  const result=await call('literatureReindex',scope)
  root.close()
  if(valid())await reindex(result.jobId)
 })))
 foot.append(el('span','spacer'),save)
}
export function referenceTrail({call,toast,doc,valid,go,track,openPublisher}){
 const dlg=modal('参考文献',toast)
 const {root,body,act,foot,error}=dlg
 const scope={projectId:doc.projectId,documentId:doc.id}
 const list=el('div','lib-choice'),summary=el('small','','正在核对本地索引…')
 const saved=new Set()
 const query=act('查询 Crossref',async()=>{
  if(!valid()||!confirm('向 Crossref 发送本篇 DOI 并查询相关参考文献题录？不会发送 PDF。'))return
  await load(true)
 })
 query.disabled=true
 body.append(summary,list)
 foot.append(query)
 async function load(online=false){
  query.disabled=true
  try{
   const [result,settings]=await Promise.all([
    call('literatureReferenceTrail',{...scope,queryPublic:online,confirmed:online}),call('settingsGet',{})])
   if(!valid()||!root.open)return
   const enabled=settings.literatureOnline&&result.doi&&!result.archived
   query.disabled=!enabled
   query.title=!settings.literatureOnline?'请在设置中启用文献联网':!result.doi?'缺少论文 DOI':''
   summary.textContent='本地原文 '+result.localCount+' 条 · 合并后 '+result.references.length+' 条'+(query.title?' · '+query.title:'')
   list.replaceChildren()
   error.textContent=result.issue||''
   if(!result.references.length)list.append(el('p','lit-hint','未找到标有 DOI 的参考文献。'))
   for(const ref of result.references){
    const block=el('div','lib-reference'),actions=el('div','lit-row')
    block.append(el('strong','',ref.title||ref.doi))
    if(ref.title!==ref.doi)block.append(el('small','',ref.doi))
    if(ref.page)actions.append(act('原文第 '+ref.page+' 页',async()=>{root.close();await go(doc.id,ref.page,result.indexRevision)}))
    if(ref.documentId)actions.append(act('打开馆藏',async()=>{root.close();await go(ref.documentId,1)}))
    else if(!result.archived){
     const keep=act(saved.has(ref.doi)?'已加入队列':'收藏题录',async()=>{
      if(!valid())return
      if(settings.literatureOnline&&!confirm('收藏后可能按当前设置联网补全题录或开放全文，继续吗？'))return
      keep.disabled=true
      try{
       const result=await call('literatureSaveReference',{...scope,doi:ref.doi})
       if(!valid())return
       saved.add(ref.doi)
       keep.textContent=result.jobId?'已加入队列':'已收藏'
       if(result.jobId)track(result.jobId)
      }catch(e){keep.disabled=false;throw e}
     })
     keep.disabled=saved.has(ref.doi)
     actions.append(keep)
    }
    actions.append(act('出版页',()=>openPublisher(ref.doi)))
    if(ref.crossref)actions.append(el('small','','Crossref'))
    block.append(actions);list.append(block)
   }
  }catch(e){query.disabled=!online;throw e}
 }
 load().catch(e=>error.textContent=e.message)
}

export function archivedCollections({call,toast,archived,valid,refresh}){
 const dlg=modal('已归档的文献集合',toast)
 const {root,body,act}=dlg
 const list=el('div','lib-choice')
 for(const project of archived){
  const row=el('div','lit-row lib-archive-row')
  const desc=el('div','spacer')
  desc.append(el('strong','',project.name),el('small','',project.documentCount+' 条题录 · '+project.indexedCount+' 篇可检索'))
  const recover=act(t('恢复'),()=>commit(dlg,async()=>{
   if(!valid()||!confirm('恢复集合「'+project.name+'」并打开文献列表？'))return
   await call('literatureProjectArchive',{projectId:project.id,archived:false,confirmed:true})
   root.close()
   if(valid())await refresh(project.id)
  }))
  recover.setAttribute('aria-label','恢复集合 '+project.name)
  row.append(desc,recover)
  list.append(row)
 }
 body.append(list)
}

export function organize({call,toast,projectId,valid,documents,projectName,refresh,archive}){
 const dlg=modal(t('整理文献'),toast)
 const {root,body,foot,act}=dlg
 const nameRow=el('div','lit-row lib-rename')
 const field=inputField(nameRow,'集合名称',projectName)
 field.maxLength=200
 const rename=act(t('重命名'),()=>commit(dlg,async()=>{
  if(!valid()||!field.value.trim())return
  await call('literatureProjectUpdate',{projectId,name:field.value.trim()})
  root.close()
  if(valid())await refresh()
 }))
 nameRow.append(rename,act('归档集合',()=>commit(dlg,async()=>{
  if(valid()&&await archive())root.close()
 })))
 body.append(nameRow)
 if(!documents.length)return
 const group=el('div','lib-choice lib-papers')
 const topics=el('textarea','field')
 topics.rows=3;topics.placeholder='每行一个主题，最多 6 个。可用 / 表示子文件夹。'
 topics.setAttribute('aria-label','文献主题')
 const papers=[],results=el('div','lib-choice')
 let selected=[]
 const clear=()=>{selected=[];results.replaceChildren();apply.disabled=true}
 for(const doc of documents){
  const {field,input}=check(doc.title||doc.doi)
  input.onchange=clear
  papers.push({doc,input})
  group.append(field)
 }
 const all=act('全选列表',()=>{
  const checked=!papers.every(x=>x.input.checked)
  papers.forEach(x=>x.input.checked=checked)
  all.textContent=checked?'取消全选':'全选列表'
  clear()
 })
 const apply=act('应用已勾选分类',()=>commit(dlg,async()=>{
  const changes=new Map()
  for(const {id,topic,input} of selected)if(input.checked){
   if(!changes.has(id))changes.set(id,new Set(papers.find(x=>x.doc.id===id)?.doc.folders||[]))
   changes.get(id).add(topic)
  }
  if(!changes.size||!valid())return
  let done=0
  try{
   for(const [documentId,folders] of changes){
    if(!valid())return
    await call('literatureUpdateMetadata',{projectId,documentId,metadata:{folders:[...folders]}})
    done++
   }
  }catch(e){throw Error('已保存 '+done+' 篇。'+e.message)}
  root.close()
  if(valid())await refresh()
 }),'btn primary')
 apply.disabled=true
 topics.oninput=clear
 const propose=act('检索原文并建议分类',()=>commit(dlg,async()=>{
  clear()
  const names=[...new Set(topics.value.split(/\r?\n/).map(t=>t.trim()).filter(Boolean))]
  const documentIds=papers.filter(x=>x.input.checked).map(x=>x.doc.id)
  if(!documentIds.length||documentIds.length>200||!names.length||names.length>6)throw Error('请选择 1 至 200 篇文献，填写 1 至 6 个主题。')
  const result=await call('literatureClassify',{projectId,documentIds,topics:names.map(name=>({name,queries:[name.split('/').at(-1)]}))})
  if(!valid()||!root.open)return
  const update=()=>apply.disabled=!selected.some(x=>x.input.checked)
  for(const g of result.groups){
   results.append(el('strong','',g.topic))
   if(!g.hits.length)results.append(el('small','','未检索到依据。'))
   for(const hit of g.hits){
    const {field,input}=check('')
    const label=el('span','',hit.title)
    label.append(el('small','','第 '+hit.page+' 页 · '+(hit.excerpt||hit.quote||'')))
    field.append(label)
    input.checked=true
    input.onchange=update
    results.append(field)
    selected.push({input,id:hit.documentId,topic:g.topic})
   }
  }
  update()
 }))
 body.append(el('small','','从已加载的题录中选择文献，检索正文后逐条核对分类。已有文件夹会保留。'),all,group,topics,propose,results)
 foot.append(el('span','spacer'),apply)
}

// Keep the supplied PDF hash, index revision and physical page together.
// The notebook service validates that the selection occurs on this exact page.
export async function evidenceRecord({call,toast,valid,doc,scope,quote,openNotebook}){
 const dlg=modal('关联实验记录',toast)
 const {root,body,foot,act,error}=dlg
 const requestID=crypto.randomUUID()
 const cite=el('div','lib-citation')
 cite.append(el('strong','',doc.title||doc.doi),el('small','','原文第 '+scope.page+' 页 · SHA-256 '+scope.sha256.slice(0,12)+'…'))
 body.append(cite)
 const include=check('同时保存选中的原文')
 const snippet=el('blockquote','',quote)
 if(quote){
  include.input.checked=true
  body.append(include.field,snippet)
 }
 const loading=el('small','','正在读取本地数据库…')
 body.append(loading)
 let projects
 try{({projects}=await call('notebookState',{}))}
 catch(e){loading.textContent=e.message;return}
 if(!root.open||!valid())return
 loading.remove()
 const grid=el('div','lib-fields')
 const select=(label,items)=>{
  const wrap=el('label'),input=el('select','field')
  input.setAttribute('aria-label',label)
  for(const [id,name] of items)input.add(new Option(name,id))
  wrap.append(el('small','',label),input);grid.append(wrap)
  return input
 }
 const project=select('研究数据库',[...projects.map(p=>[p.id,p.payload.name]),['','＋ 新建数据库']])
 const record=select(t('实验记录'),[])
 const projectName=inputField(grid,'新数据库名称','',true)
 const name=inputField(grid,'新记录名称',(doc.title||doc.doi||'文献证据').slice(0,300),true)
 const now=new Date()
 const date=inputField(grid,'计划实验日期',new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10))
 date.type='date'
 name.maxLength=projectName.maxLength=300
 const purpose=select('关联用途',[['related','相关文献'],['method','方法参考'],['comparison','结果对照'],['supports','支持证据'],['contradicts','相反证据'],['hypothesis','待验证假设']])
 const note=inputField(grid,'证据说明（可选）','',true)
 note.maxLength=2000
 const hint=el('small')
 body.append(grid,hint)
 let version=0,records=[],loaded=false,context
 const drafts=new Map()
 const excerpt=()=>include.input.checked?quote:''
 function update(){
  snippet.hidden=!include.input.checked
  projectName.parentElement.hidden=!!project.value
  name.parentElement.hidden=date.parentElement.hidden=!!record.value
  const target=records.find(r=>r.id===record.value)
  const prior=target?.payload.researchLinks?.find(l=>l.kind==='literature'&&l.projectId===scope.projectId&&l.documentId===doc.id&&l.sha256===scope.sha256&&l.indexRevision===scope.indexRevision&&l.page===scope.page&&(l.excerpt||'')===excerpt()&&!l.pdfAnchor)
  const key=JSON.stringify([project.value,record.value,include.input.checked])
  if(key!==context){
   if(context)drafts.set(context,{purpose:purpose.value,note:note.value})
   const values=drafts.get(key)||prior
   purpose.value=values?.purpose||'related'
   note.value=values?.note||''
   context=key
  }
  hint.textContent=prior?'已关联。保存会更新该条证据的用途和说明。':excerpt()?'保存时将核验选文与该页原文是否一致。':'仅关联本页，不保存摘录。'
  save.textContent=target?'确认关联':'创建并关联'
  save.disabled=!loaded
 }
 async function load(){
  const id=++version
  loaded=false;save.disabled=record.disabled=true;error.textContent=''
  record.replaceChildren(new Option('新建计划记录',''))
  records=[]
  update()
  if(project.value){
   try{
    const state=await call('notebookState',{project_id:project.value})
    if(id!==version||!root.open||!valid())return
    records=state.records.filter(r=>['experiment','operation','test'].includes(r.kind)&&r.payload.entryType!=='protocol'&&r.payload.status!=='archived')
      .sort((a,b)=>String(b.updated_at).localeCompare(String(a.updated_at)))
    for(const r of records)record.add(new Option([r.payload.name,r.payload.experimentDate].filter(Boolean).join(' · '),r.id))
    record.disabled=!records.length
   }catch(e){if(id===version)error.textContent=e.message;return}
  }
  loaded=true;update()
 }
 const save=act('创建并关联',()=>commit(dlg,async()=>{
  if(!valid()||!loaded)return
  const target=records.find(r=>r.id===record.value)
  const link={...scope,kind:'literature',excerpt:excerpt(),purpose:purpose.value,note:note.value.trim()}
  if(!target&&(!name.value.trim()||!date.value||(!project.value&&!projectName.value.trim())))throw Error('请填写数据库、记录名称和计划日期。')
  const result=target?await call('notebookAttachEvidence',{confirmed:true,project_id:project.value,id:target.id,expected_revision:target.revision,link})
   :await call('notebookCreateEvidenceRecord',{confirmed:true,requestID,...(project.value?{project_id:project.value}:{newProjectName:projectName.value.trim()}),name:name.value.trim(),experimentDate:date.value,link})
  if(!valid()||!root.open)return
  body.replaceChildren(cite,el('p','','已关联到「'+result.payload.name+'」。'))
  foot.replaceChildren(act('继续阅读',dlg.close))
  if(openNotebook)foot.append(el('span','spacer'),act(t('查看实验记录'),async()=>{
   root.close()
   await openNotebook({projectId:result.project_id||project.value,recordId:result.id})
  },'btn primary'))
 }),'btn primary')
 foot.append(act(t('取消'),dlg.close),el('span','spacer'),save)
 project.onchange=load
 record.onchange=include.input.onchange=update
 await load()
}
