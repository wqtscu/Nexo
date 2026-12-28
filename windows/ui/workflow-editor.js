import {t as uiText} from './locale.js'
import {$,esc,icon,button,call,on,safe,modal} from './shell.js'
import {graph,canvas,rewire,removeStep,typeLabel} from './workflow-graph.js'
import {previewWorkflow,raster} from './workflow-preview.js'

const starters=[['read','读取单列 CSV'],['process','数值排序'],['plot','折线图'],['export','导出 CSV'],['parameter','数值参数'],['custom','Python']]
const json=v=>JSON.stringify(v,null,2)
const entries=Object.entries
const opt=(id,title,current)=>`<option value="${esc(id)}" ${current===id?'selected':''}>${esc(title)}</option>`
const field=(id,name,text,extra='')=>`<label>${esc(name)}<input class="field" id="${id}" value="${esc(text??'')}" ${extra}></label>`
const parse=(v,name)=>{try{return JSON.parse(v)}catch(e){throw Error(name+' 不是有效的 JSON。'+e.message)}}
function trace(test){
 if(!test)return ''
 const list=test.cases||[], good=list.filter(x=>x.passed).length
 return `<section class="wf-check trial ${test.successRate===1?'passed':'failed'}"><strong>样例验证 · ${good} / ${list.length}</strong>${list.map(c=>`
  <details ${c.passed?'':'open'}><summary>${esc(c.id)} · ${c.passed?'通过':'待修正'} ${Number.isFinite(c.milliseconds)?' · '+Math.round(c.milliseconds)+' ms':''}</summary>
  ${c.error?'<div>'+esc(c.error.message||c.error)+'</div>':''}
  ${(c.checks||[]).map(row=>'<div>'+esc((row.passed?'✓ ':'× ')+[row.port,...(row.path||[])].join('.'))+'</div>').join('')}</details>`).join('')}</section>`
}
function trialInput(name,s,value,path){
 const line=`<span>${esc(name)} <small>${esc(typeLabel(s))}</small></span>`
 const attrs=`class="field" data-param="${esc(name)}"`
 if(s.type==='file')return `<div>${line}<button class="field wf-file" data-file="${esc(name)}">${esc(path?.split(/[\\/]/).pop()||'选择文件…')}</button></div>`
 if(s.type==='boolean')return `<label>${line}<select ${attrs}>${(s.nullable?opt('null','无',value):'')+opt('true','是',value)+opt('false','否',value)}</select></label>`
 if(s.choices)return `<label>${line}<select ${attrs}>${s.choices.map(v=>opt(v,v,value)).join('')}</select></label>`
 if(s.type==='object'||s.type==='array')return `<label>${line}<textarea rows="3" ${attrs}>${esc(value)}</textarea></label>`
 return `<label>${line}<input ${attrs} type="${s.type==='string'?'text':'number'}" value="${esc(value)}"></label>`
}
function summary(name,value,ports){
 const spec=ports?.find(s=>s.port===name)
 if(spec?.name)return spec.name
 if(spec?.type==='array'&&Array.isArray(value?.rows)){
  const extract=value.rows.map(v=>JSON.stringify(v))
  if(value.count>3)extract.push('…')
  if(value.count>2)extract.push(JSON.stringify(value.last))
  return value.count+' 条'+(extract.length?'  ·  '+extract.join('，'):'')
 }
 return typeof value==='string'?value:json(value)
}
function trialOutput(t,presentation={}){
 if(!t?.status)return ''
 if(t.failure)return `<section class="wf-check failed"><strong>试跑失败 · ${esc(t.failure.step?.title||t.failure.stage)}</strong><p>${esc(t.failure.error)}</p></section>`
 const out=t.output||{},hidden=new Set(presentation.hiddenOutputs||[])
 const images=(out.images||[]).filter(x=>!hidden.has(x.imagePort)&&raster(x.image))
 const ports=(presentation.outputOrder||Object.keys(out.summary||{})).filter(k=>!hidden.has(k))
 return `<section class="wf-check passed"><strong>上次试跑 · ${new Date(t.at).toLocaleString()}</strong>
 ${images.map(x=>`<img src="data:image/${raster(x.image)};base64,${x.image}" alt="${esc(x.imagePort)}">`).join('')}
 ${ports.map(name=>`<div class="wf-output"><b>${esc(name)}</b><pre>${esc(summary(name,out.summary?.[name],out.ports))}</pre></div>`).join('')}</section>`
}

export async function author({edit,openChat,draftId,ensure}){
 const p=modal(uiText('创建分析工具'),'<div id="studio">正在加载草稿…</div>')
 const root=$('#studio',p), error=$('.error',p)
 const valid=()=>p.open&&root.isConnected
 const find=sel=>$(sel,root)
 let draft=null, links=null, active='inputs', group=new Set(), mode='node', format='python'
 let dirty=false,busy=false,test=null,trial=null,instruction='',history=[],multi=false,zoom=1,armed='',notice='',reference=null
 const files=new Map(),values=new Map(),refs=new Map()
 const identity=()=>draft?{id:draft.id,revision:draft.revision}:{}
 const verified=()=>draft&&!dirty&&test?.revision===draft.revision&&test?.successRate===1&&test.cases?.length>0
 const work=(fn,label='正在保存…')=>safe(async e=>{
  if(busy||!valid())return
  busy=true;root.inert=true;root.setAttribute('aria-busy','true')
  error.textContent=''
  const status=find('#wf-status')
  if(status)status.textContent=label
  try{await fn(e)}
  catch(err){if(valid())error.textContent=err.message||String(err)}
  finally{
   root.inert=false;root.removeAttribute('aria-busy');busy=false
   if(valid())updateStatus()
  }
 })
 const allowClose=()=>!dirty||window.confirm('还有未保存的修改，确定要放弃吗？')
 $('#dismiss',p).onclick=()=>{if(!valid()||allowClose())p.close()}
 const closing=e=>{if(valid()&&!allowClose())e.preventDefault()}
 p.addEventListener('cancel',closing)
 p.addEventListener('close',()=>p.removeEventListener('cancel',closing),{once:true})
 const [listing,palette]=await Promise.all([call('marketDrafts'),call('marketComponents')])
 const drafts=listing.drafts
 const meta=()=>links?.items.get(active)
 function updateStatus(){
  root.toggleAttribute('data-unsaved',dirty)
  const s=find('#wf-status')
  if(s)s.textContent=dirty?'待保存':draft?'修订 '+draft.revision+' · 已保存':'本地草稿'
  if(find('#publish'))find('#publish').disabled=!verified()
  if(find('#wf-revert'))find('#wf-revert').hidden=!dirty
 }
 function reset(){
  active='inputs';group.clear();files.clear();values.clear();history=[];instruction='';multi=false
  test=trial=null;notice='';zoom=1;mode='node';dirty=false;reference=null;format='python'
 }
 async function adopt(next){
  let model=null
  if(next){
   for(const n of next.workflow.nodes)if(n.use&&!refs.has(n.use.digest)){
    const v=await call('marketReadWorkflow',{ref:n.use})
    refs.set(n.use.digest,v.workflow)
   }
   model=graph(next.workflow,refs)
   const entry={id:next.id,title:next.workflow.title,revision:next.revision}
   const index=drafts.findIndex(d=>d.id===next.id)
   if(index>=0)drafts[index]=entry
   else drafts.unshift(entry)
  }
  draft=next;links=model;dirty=false;test=null;trial=null;reference=null;armed=''
  if(!links?.items.has(active))active='inputs'
  group=new Set([...group].filter(id=>links?.items.get(id)?.node))
  for(const name of [...files.keys(),...values.keys()])if(!Object.hasOwn(next?.workflow.inputs||{},name)){
   files.delete(name);values.delete(name)
  }
 }
 async function load(id){
  const saved=id?await call('marketReadDraft',{id}):null
  await adopt(saved);reset()
  if(id)trial=await call('marketLastTrial',{id})
  draw(true)
 }
 function select(id,extend=false){
  reference=null
  if(id==='inputs'||id==='outputs')group.clear()
  else if(extend)group.has(id)?group.delete(id):group.add(id)
  else group=new Set([id])
  active=group.has(id)?id:[...group][0]||(id==='outputs'?'outputs':'inputs')
  format='python'
  if(mode!=='assistant')mode='node'
 }
 function mark(){
  dirty=true;test=trial=null;notice=''
  find('.wf-hint').textContent='切换步骤和运行前会自动保存。修改后需重新验证样例。'
  for(const t of root.querySelectorAll('.wf-check'))t.remove()
  updateStatus()
 }
 async function save(wf){
  const saved=await call('marketSaveDraft',{...identity(),workflow:wf})
  await adopt(saved)
 }
 async function persist(){
  if(!draft||!dirty)return
  let wf=structuredClone(draft.workflow)
  const title=find('#draftTitle').value.trim()
  if(!title)throw Error('请填写工具名称。')
  wf.title=title
  const item=wf.nodes.find(n=>n.id===active)
  const editBox=find('#wf-editor')
  if(editBox){
   if(mode==='tests')wf.examples=parse(editBox.value,'验收样例')
   else if(editBox.dataset.kind==='document'){
    wf=parse(editBox.value,'工作流')
    if(title!==draft.workflow.title)wf.title=title
   }else if(editBox.dataset.kind==='python'){
    if(!editBox.value.trim())throw Error('请填写步骤的 Python 实现。')
    if(item.python.source!==editBox.value){item.python.source=editBox.value;delete item.draftRole}
    item.python.requires=find('#wf-requires').value.split(',').map(x=>x.trim()).filter(Boolean)
   }else if(item){
    wf.nodes[wf.nodes.indexOf(item)]=parse(editBox.value,'步骤定义')
   }else wf[active]=parse(editBox.value,'端口定义')
  }
  if(item&&find('#wf-name'))item.title=find('#wf-name').value.trim()
  if(find('#wf-description'))wf.description=find('#wf-description').value.trim()
  for(const el of root.querySelectorAll('[data-constant]')){
   const key=el.dataset.constant
   const value=parse(el.value,key+' 固定值')
   if(item)item.bind[key]={value}
   else wf.outputs[key].bind={value}
  }
  await save(wf)
 }
 async function commit(fn){
  const changed=dirty
  await persist()
  if(changed)draw()
  if(valid())await fn()
 }
 function mapping(it){
  return it.sinks.map(name=>{
   const b=it.bind[name]
   const list=links.sources(it.id,name)
   return `<label class="wf-map"><span><b>${esc(name)}</b><small>${esc(typeLabel(it.ins[name]))}</small></span>
   <select class="field" data-target="${esc(name)}">${list.map(o=>opt(o.from,o.label,b.from)).join('')}${opt('','固定值 · JSON',b.from||'')}</select>
   ${b.from?'':`<input class="field" data-constant="${esc(name)}" aria-label="${esc(name)} 固定值" value="${esc(JSON.stringify(b.value))}">`}</label>`
  }).join('')
 }
 function inspector(wf){
  const it=meta(),n=it.node
  const sources=it.sources.map(k=>`<div class="wf-port-row"><b>${esc(k)}</b><small>${esc(typeLabel(it.outs[k]))}</small>
   <button data-pick-source="${esc(active+'.'+k)}" class="wf-link">连线</button></div>`).join('')
  if(mode==='code'){
   const kind=format==='document'?'document':n?.python&&format==='python'?'python':'part'
   const body=kind==='document'?json(wf):kind==='python'?n.python.source:json(n||wf[active])
   return `<div class="wf-actions"><select id="wf-format" class="field" aria-label="编辑范围">
   ${n?.python?opt('python','Python 代码',kind):''}${opt('part',n?'节点定义 · JSON':'端口定义 · JSON',kind)}${opt('document','完整工作流 · JSON',kind)}</select></div>
   ${kind==='python'?field('wf-requires','锁定依赖 · 用逗号分隔',(n.python.requires||[]).join(', '),'placeholder="例如 pandas==3.1.0"'):''}
   <textarea rows="13" spellcheck="false" aria-label="定义编辑器" data-kind="${kind}" id="wf-editor" class="field">${esc(body)}</textarea>
   <p>切换步骤或运行前会保存并校验定义。仅运行你信任的代码。</p>`
  }
  if(mode==='tests')return `${trace(test)}<h3>验收样例</h3>
    <p>每条样例由输入 inputs 和预期 checks 组成。修改后需要重新验证所有输出。导出工具会包含样例，请勿放入敏感数据。</p>
    <textarea id="wf-editor" rows="12" class="field" spellcheck="false" aria-label="编辑验收样例">${esc(json(wf.examples||[]))}</textarea>`
  if(mode==='trial'){
   const fields=entries(wf.inputs).map(([name,s])=>{
    const initial=wf.examples?.[0]?.inputs?.[name]
    const fallback=initial===undefined?'':s.type==='string'?initial:JSON.stringify(initial)
    return trialInput(name,s,values.get(name)??fallback,files.get(name))
   }).join('')
   return `<h3>使用本机数据</h3><p>按端口提供输入。此处试跑不会改写验收样例，也不会调用模型。</p>
    ${fields}${button('wf-run','开始试跑','arrow','primary')}${trialOutput(trial,wf.presentation)}`
  }
  return `${n?field('wf-name','步骤名称',n.title,'maxlength="100"'):`<h3>${esc(it.title)}</h3>`}
   ${n?.draftRole?'<p class="wf-warn">该步骤待定义。可手动编写代码，也可选中后交给 Agent 补全。</p>':''}
   ${active==='inputs'?`<label>工具说明<textarea class="field" rows="3" id="wf-description">${esc(wf.description)}</textarea></label>`:''}
   ${it.sinks.length?'<h4>输入来源</h4>'+mapping(it):''}
   ${sources?'<h4>可连接的输出</h4>'+sources:''}
   <div class="wf-actions">${button('wf-code',n?.python?'编辑代码与端口':'编辑端口定义')}
   ${n?.use?button('wf-reference','查看引用'):''}
   ${n&&wf.nodes.length>1?button('wf-remove','移除步骤',null,'danger'):''}</div>
   ${reference?'<pre>'+esc(json(reference))+'</pre>':''}`
 }
 function assistant(){
  const selected=[...group]
  return `<h3>与 Agent 协作</h3>${history.slice(-6).map(turn=>`<div class="wf-turn"><small>${turn.role==='user'?'你':'Agent'}</small><p>${esc(turn.text)}</p></div>`).join('')}
   ${selected.length?`<label>修改范围<select class="field" id="wf-scope">${opt('selection','仅选中步骤（'+selected.length+'）','selection')}${opt('all','整个工作流')}</select></label>
   <p>${esc(selected.map(id=>links.items.get(id).title).join(' · '))}</p>`:''}
   <textarea id="instruction" class="field" rows="5" aria-label="向 Agent 描述流程" placeholder="描述输入数据、处理方法和你期望的输出…">${esc(instruction)}</textarea>
   <p>点击发送后，模型会收到需求、草稿和必要样例。修改整个工作流时，还可能包含最近一次试跑的文件摘要、预览和运行结果。请先确认可以分享。</p>
   ${button('design',draft?'发送修改要求':'让 Agent 生成','new','primary')}`
 }

 const help='拖动输出端口连线，或依次点选输出和输入。选中步骤可查看来源和代码。'
 function draw(resetView=false){
  if(!valid())return
  const wf=draft?.workflow
  const viewport=find('#wf-viewport'),x=viewport?.scrollLeft||0,y=viewport?.scrollTop||0
  const tabs=wf?[['node','设置'],['tests','样例'],['trial','试跑'],['assistant','Agent']]:[]
  const tools=starters.map(([id,title])=>`<button data-add="${id}" id="add-${id}">${icon('plus')}${title}</button>`).join('')
  const roles=palette.items.map(c=>opt(c.id,c.title)).join('')
  root.innerHTML=`<div class="wf-header">
    <select aria-label="已有草稿" id="draft" class="field">${opt('','新建草稿')+drafts.map(d=>opt(d.id,d.title+' · v'+d.revision,draft?.id)).join('')}</select>
    ${wf?`<input aria-label="工具名称" id="draftTitle" class="field" maxlength="90" value="${esc(wf.title)}">`:''}
    <small id="wf-status" role="status"></small>
    ${wf?`<div class="wf-actions">${button('wf-revert','撤销编辑')+button('saveDraft','保存','save')+button('verify','运行样例','check')+button('publish','保存到我的工具','layers','primary')}</div>`:''}
   </div>
   <div class="wf-workspace"><div class="wf-stage">
    <div class="wf-tools">${tools}<select aria-label="添加空白步骤" id="wf-role"><option value="">空白步骤…</option>${roles}</select></div>
    ${wf?`<div class="wf-bar">
     <span>${wf.nodes.length} 个步骤 · ${links.edges.length} 条连线</span>
     <button id="wf-preview">预览应用</button>
     <button id="wf-multi" aria-pressed="${multi}" class="${multi?'chosen':''}">多选${multi?' · '+group.size:''}</button>
     <button id="wf-minus" aria-label="缩小">−</button><button id="wf-fit" aria-label="适应画布" title="适应画布">${Math.round(zoom*100)}%</button>
     <button id="wf-plus" aria-label="放大">+</button>
    </div>`:''}
    <div id="wf-viewport" tabindex="0" aria-label="工作流画布">
     ${wf?canvas(links,active,group,zoom,esc):`<div class="wf-empty">
       ${icon('layers')}<h3>从一个步骤开始</h3>
       <p>从上方选择组件，或用一份带验收样例的流程了解如何连线。</p>
       ${button('wf-example','载入 CSV 排序与绘图示例','chart')}
       </div>`}
    </div>
    <div class="wf-hint">${esc(notice||(wf?help:'可离线搭建并验证流程。也可以在右侧描述需求。'))}</div>
   </div><aside class="wf-side">
    ${tabs.length?`<div class="wf-tabs">${tabs.map(([id,text])=>`<button data-mode="${id}" aria-pressed="${(mode==='code'?'node':mode)===id}">${text}</button>`).join('')}</div>`:''}
    <div class="wf-inspector">${!wf||mode==='assistant'?assistant():inspector(wf)}</div>
   </aside></div>`
  const view=find('#wf-viewport')
  if(wf&&resetView)fit()
  else{view.scrollLeft=x;view.scrollTop=y}
  updateStatus()
  wire()
 }
 function scale(value){
  const view=find('#wf-viewport'),grid=find('.wf-grid'),space=find('.wf-space')
  const ratio=value/zoom
  const cx=(view.scrollLeft+view.clientWidth/2)*ratio, cy=(view.scrollTop+view.clientHeight/2)*ratio
  zoom=value; grid.style.transform='scale('+zoom+')'
  space.style.width=Math.ceil(grid.offsetWidth*zoom)+'px'
  space.style.height=Math.ceil(grid.offsetHeight*zoom)+'px'
  find('#wf-fit').textContent=Math.round(zoom*100)+'%'
  view.scrollLeft=cx-view.clientWidth/2;view.scrollTop=cy-view.clientHeight/2
 }
 function fit(){
  const view=find('#wf-viewport'),grid=find('.wf-grid')
  scale(Math.max(.65,Math.min(1,view.clientWidth/grid.offsetWidth,view.clientHeight/grid.offsetHeight)))
  view.scrollLeft=view.scrollTop=0
 }
 async function add(components){
  for(const component of components){
   const {draft:next,selected}=await call('marketAddComponent',{...identity(),component,selected:meta()?.node?.id})
   if(!valid())return
   await adopt(next);select(selected);mode='node'
   notice=meta().node.draftRole?'步骤已就位，请定义其实现和样例。':''
   draw(true)
   find('.wf-node.picked')?.scrollIntoView({block:'nearest',inline:'nearest'})
  }
 }
 function arm(from){
  armed=from
  for(const b of root.querySelectorAll('[data-out]'))b.classList.toggle('armed',b.dataset.out===from)
  for(const b of root.querySelectorAll('[data-in]')){
   const [id,key]=b.dataset.in.split('.')
   b.classList.toggle('compatible',!!from&&links.canConnect(from,id,key))
  }
  find('.wf-hint').textContent=from?'从 '+from+' 连到高亮的输入。再次点选该输出可取消。':notice||help
 }
 async function connect(from,target){
  const [id,key]=target.split('.')
  arm('')
  await commit(async()=>{
   const it=links.items.get(id)
   if(it?.bind[key]?.from!==from)await save(rewire(draft.workflow,links,id,key,{from}))
   select(id);mode='node';notice='已连接 '+from+' → '+target
   draw()
  })
 }
 function wirePorts(){
  for(const b of root.querySelectorAll('[data-out],[data-pick-source]')){
   const from=b.dataset.out||b.dataset.pickSource
   b.onclick=()=>arm(armed===from?'':from)
   b.ondragstart=e=>{e.dataTransfer.setData('text/plain',from);e.dataTransfer.effectAllowed='link';arm(from)}
   b.ondragend=()=>{if(b.isConnected)arm('')}
  }
  for(const b of root.querySelectorAll('[data-in]')){
   const name=b.dataset.in,[id,key]=name.split('.')
   b.onclick=work(()=>armed?connect(armed,name):commit(()=>{select(id);mode='node';draw()}))
   b.ondragover=e=>{if(armed&&links.canConnect(armed,id,key)){e.preventDefault();e.dataTransfer.dropEffect='link'}}
   b.ondrop=e=>{
    e.preventDefault()
    if(armed&&links.canConnect(armed,id,key)){
     const from=armed
     work(()=>connect(from,name))()
    }
   }
  }
  for(const el of root.querySelectorAll('[data-target]')){
   const name=el.dataset.target
   el.onchange=work(async()=>{
    const holder=el.parentElement
    const current=$('[data-constant]',holder)
    if(!el.value){
     if(!current){
      const box=document.createElement('input')
      box.className='field';box.dataset.constant=name;box.setAttribute('aria-label',name+' 固定值')
      box.placeholder='输入 JSON 值';box.oninput=mark
      holder.append(box);mark()
     }
     return
    }
    current?.remove()
    const target=active+'.'+name
    try{await connect(el.value,target)}
    catch(e){
     if(el.isConnected){
      el.value=meta().bind[name].from||''
      if(current){holder.append(current);el.value=''}
     }
     throw e
    }
   })
  }
 }
 async function run(){
  const inputs={},sourceFiles={}
  for(const el of root.querySelectorAll('[data-param]')){
   const key=el.dataset.param,value=el.value,s=draft.workflow.inputs[key]
   if(s.type==='string')inputs[key]=value
   else if(!value.trim()&&s.nullable)inputs[key]=null
   else if(s.type==='integer'||s.type==='number'){
    if(!value.trim()||!Number.isFinite(Number(value)))throw Error('请输入 '+key+' 的数值。')
    inputs[key]=Number(value)
   }else inputs[key]=parse(value,key)
  }
  for(const [key,s]of entries(draft.workflow.inputs))if(s.type==='file'){
   if(files.has(key))sourceFiles[key]=files.get(key)
   else if(s.nullable)inputs[key]=null
   else throw Error('请先为 '+key+' 选择本地文件。')
  }
  try{
   const output=await call('marketPreviewDraft',{...identity(),inputs,files:sourceFiles})
   trial={status:'passed',at:Date.now(),output}
  }catch(err){
   trial=await call('marketLastTrial',{id:draft.id})
   draw();throw err
  }
  draw()
  find('.wf-check')?.scrollIntoView({block:'nearest'})
 }
 async function design(){
  const message=instruction.trim(),selection=find('#wf-scope')?.value==='selection'
  if(!message||message.length>3000)throw Error('请用 1 到 3000 个字描述需求。')
  const nodeIds=[...group]
  await commit(async()=>{
   const answer=selection?
    await call('marketRefineNode',{...identity(),instruction:message,nodeIds}):
    await call('marketAuthor',{...identity(),instruction:message,history:history.slice(-8)})
   if(answer.draft)await adopt(answer.draft)
   history.push({role:'user',text:message.slice(0,1800)})
   if(answer.message||answer.draft)history.push({role:'assistant',text:(answer.message||'已更新草稿。').slice(0,1800)})
   test=answer.verification||null
   instruction='';mode='assistant';notice=test?'样例验证'+(test.successRate===1?'通过':'未通过')+'。请在「样例」查看详情。':''
   if(test?.successRate===1&&!verified())notice='Agent 已完成检查。请手动运行样例，验证当前修订。'
   draw(true)
  })
 }

 function wire(){
  const click=(selector,fn,title)=>on(selector,work(fn,title),root)
  const each=(selector,fn)=>root.querySelectorAll(selector).forEach(fn)
  each('#draftTitle,#wf-name,#wf-description,#wf-editor,#wf-requires,[data-constant]',e=>e.oninput=mark)
  if(find('#instruction'))find('#instruction').oninput=e=>instruction=e.target.value
  click('#design',design,'Agent 正在修改和验证…')
  const draftsEl=find('#draft')
  draftsEl.onchange=work(async()=>{
   const id=draftsEl.value
   draftsEl.value=draft?.id||''
   await commit(()=>load(id))
  },'正在载入…')
  each('[data-add]',b=>click(b,()=>commit(()=>add([b.dataset.add]))))
  find('#wf-role').onchange=work(e=>{
   const kind=e.target.value
   e.target.value=''
   if(kind)return commit(()=>add([kind]))
  })
  click('#wf-example',()=>add(['read','process','plot']),'正在创建示例…')
  if(!draft)return
  click('#wf-preview',()=>commit(()=>{
   armed=''
   previewWorkflow({root,wf:draft.workflow,draft:identity(),files,values,trial,back:state=>{
    trial=state.trial
    if(state.failedNode&&links.items.has(state.failedNode)){
     select(state.failedNode);mode=meta().node?.python?'code':'node'
     notice=trial.failure.error.slice(0,200)
    }
    draw()
    if(state.failedNode)find('.wf-node.picked')?.scrollIntoView({block:'nearest',inline:'nearest'})
   }})
  }))
  click('#wf-minus',()=>scale(Math.max(.45,zoom/1.16)))
  click('#wf-plus',()=>scale(Math.min(2,zoom*1.16)))
  click('#wf-fit',fit)
  click('#wf-multi',()=>commit(()=>{
   multi=!multi
   if(!multi)group=new Set(meta()?.node?[active]:[])
   draw()
  }))
  each('[data-node]',b=>click(b,e=>commit(()=>{
   armed='';notice=''
   select(b.dataset.node,multi||e.ctrlKey||e.metaKey)
   draw()
  })))
  each('[data-mode]',b=>click(b,()=>commit(()=>{mode=b.dataset.mode;armed='';draw()})))
  click('#wf-code',()=>commit(()=>{mode='code';format='python';draw()}))
  if(find('#wf-format'))find('#wf-format').onchange=work(async e=>{
   const choice=e.target.value
   e.target.value=find('#wf-editor').dataset.kind
   await commit(()=>{format=choice;draw()})
  })
  click('#wf-reference',()=>commit(()=>{reference=refs.get(meta().node.use.digest);draw()}))
  click('#wf-remove',async()=>{
   if(!window.confirm('确认移除该步骤及其直接对应的流程输出与样例检查？'))return
   await commit(async()=>{
    await save(removeStep(draft.workflow,links,active))
    select('inputs');notice='步骤已移除。';draw(true)
   })
  })
  wirePorts()
  each('[data-file]',b=>click(b,async()=>{
   const key=b.dataset.file,spec=draft.workflow.inputs[key]
   const paths=await call('host.pickFiles',{title:'为 '+key+' 选择文件',extensions:spec.extensions||[],multiple:false})
   if(paths.length){
    files.set(key,paths[0]);trial=null
    b.textContent=paths[0].split(/[\\/]/).pop()
    find('.wf-check')?.remove()
   }
  },'正在选择文件…'))
  each('[data-param]',el=>el.oninput=()=>{
   values.set(el.dataset.param,el.value);trial=null;find('.wf-check')?.remove()
  })
  click('#wf-run',()=>commit(run),'正在本机试跑…')
  click('#wf-revert',()=>{dirty=false;notice='';draw()})
  click('#saveDraft',async()=>{await persist();notice='已保存到本机草稿。';draw()})
  click('#verify',()=>commit(async()=>{
   test=await call('marketTestDraft',{id:draft.id})
   mode='tests';notice=test.successRate===1?'样例已通过，可以保存到Tools。':'有样例未通过，请检查预期输出与代码。';draw()
  }),'正在运行样例…')
  click('#publish',async()=>{
   if(!verified())throw Error('请先验证当前修订的样例。')
   const {installedAgent}=await call('marketPublishDraft',{...identity(),agentCategory:'我的工具'})
   const session=await call('marketStart',{ref:installedAgent.ref,id:(await ensure()).id})
   if(valid()){p.close();await openChat(session.id)}
  },'正在复核并保存…')
 }
 if(draftId)return load(draftId)
 if(edit)await adopt(await call('marketEditAgent',{ref:edit.ref}))
 draw(true)
}

