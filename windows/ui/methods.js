import {$,esc,button,call,on,modal,safe} from './shell.js'

const line=(id,title,text='',placeholder='',extra='')=>`<label>${esc(title)}<input class="field" id="${id}" value="${esc(text)}" placeholder="${esc(placeholder)}" ${extra}></label>`
const option=(id,label,current)=>`<option value="${esc(id)}" ${id===current?'selected':''}>${esc(label)}</option>`
const parts=text=>text.trim()?text.trim().split('.').map(v=>/^\d+$/.test(v)?Number(v):v):[]
const show=v=>typeof v==='string'?v:JSON.stringify(v)
const references=steps=>steps.map(({title,ref,trace})=>`<details class="mt-ref">
 <summary>${esc(title)} · v${esc(ref.version)}</summary><code>${esc(ref.id)}<br>SHA-256 ${esc(ref.digest)}</code>
 ${trace?.length?'<p>'+trace.map(esc).join(' → ')+'</p>':''}</details>`).join('')

export function bindMethodFromRun(box,params,openChat){
 const actions=$('.actions',box)
 if(!actions||$('.mt-from',box))return
 const b=document.createElement('button')
 b.type='button';b.className='btn mt-from';b.textContent='建立可复用方法'
 on(b,async()=>{
  if(b.disabled)return
  b.disabled=true
  try{
   const {title}=await call('marketMethodPreview',params)
   const requestId=crypto.randomUUID()
   await call('marketCreateMethod',{...params,title,identifier:'local/method-'+requestId.slice(0,8),fixedInputs:[],requestId,inChat:true})
   if(box.isConnected)await openChat(params.id)
  }finally{b.disabled=false}
 });actions.append(b)
}

export async function methodPanel({openChat,ensure}){
 const p=modal('方法与草稿','<div class="mt-root">正在读取…</div>')
 const root=$('.mt-root',p),error=$('.error',p),get=sel=>$(sel,root),all=sel=>root.querySelectorAll(sel)
 const valid=()=>p.open&&root.isConnected
 let busy=false,dirty=false,draft=null,test=null,tab='fields',examplesLoaded=false
 const canClose=()=>!busy&&(!dirty||window.confirm('放弃尚未保存的编辑？'))
 const cancel=e=>{if(valid()&&!canClose())e.preventDefault()}
 p.addEventListener('cancel',cancel)
 p.addEventListener('close',()=>p.removeEventListener('cancel',cancel),{once:true})
 const close=$('#dismiss',p)
 close.onclick=()=>{if(valid()&&canClose())p.close()}
 const action=(fn,message='正在保存…')=>safe(async e=>{
  if(busy||!valid())return
  busy=true;root.inert=true;root.setAttribute('aria-busy','true');close.disabled=true;error.textContent=''
  const label=get('.mt-status')
  if(label)label.textContent=message
  try{await fn(e)}
  catch(err){if(valid())error.textContent=err.message||String(err)}
  finally{busy=false;root.inert=false;root.removeAttribute('aria-busy');close.disabled=false;if(valid())status()}
 })
 function status(){
  root.toggleAttribute('data-unsaved',dirty)
  if(!draft||!get('#mt-publish')){
   if(get('.mt-status'))get('.mt-status').textContent=''
   return
  }
  const passed=!dirty&&test?.revision===draft.revision&&test.successRate===1&&test.cases?.length>0
  get('#mt-publish').disabled=!passed
  get('.mt-status').textContent=dirty?'待保存':'修订 '+draft.revision+(test?' · 样例 '+test.cases.filter(c=>c.passed).length+' / '+test.cases.length:' · 待验证')
 }
 function mark(){
  dirty=true;test=null;error.textContent=''
  get('.mt-report').replaceChildren()
  status()
 }
 function choose(id){
  tab=id
  for(const b of all('[data-tab]'))b.setAttribute('aria-pressed',String(b.dataset.tab===id))
  for(const scope of all('[data-section]'))scope.hidden=scope.dataset.section!==id
  if(id==='examples'&&!examplesLoaded){
   get('#mt-examples').value=JSON.stringify(draft.workflow.examples||[],null,2)
   examplesLoaded=true
  }
 }
 function field(f,expand=false){
  const row=document.createElement('details'),outputs=draft.workflow.outputs
  row.className='mt-field';row.open=expand
  row.innerHTML=`<summary></summary>
   <div class="mt-pair"><label>显示名称<input class="field mt-label" maxlength="80" value="${esc(f.label)}"></label>
   <label>输出端口<select class="field mt-port">${Object.keys(outputs).map(k=>option(k,k,f.port)).join('')}</select></label>
   <label>字段路径<input class="field mt-path" value="${esc(f.path?.join('.'))}" placeholder="例如 peaks.0.width"></label>
   <label>显示方式<select class="field mt-mode">${[['metric','指标'],['warning','条件提示'],['count','条数']].map(([k,v])=>option(k,v,f.count?'count':f.kind)).join('')}</select></label></div>
   <div class="mk-row"><small></small><button class="mk-link mt-remove">移除字段</button></div>`
  const value=sel=>$(sel,row).value.trim()
  const update=()=>{
   const name=value('.mt-label')||'新字段',mode=value('.mt-mode')
   let s=outputs[value('.mt-port')].schema
   for(const key of parts(value('.mt-path')))s=typeof key==='number'?s?.prefixItems?.[key]||s?.items:s?.properties?.[key]
   $('summary',row).textContent=[name,mode==='count'?'条数':s?.unit,mode==='warning'?'条件提示':''].filter(Boolean).join(' · ')
   $('small',row).textContent=!s?'找不到该字段路径':s.type==='object'?'可选字段 '+Object.keys(s.properties||{}).join('、'):s.type==='array'?'可统计条数或输入元素下标':s.type
  }
  row.oninput=update
  $('.mt-remove',row).onclick=()=>{row.remove();mark();get('#mt-add').disabled=false}
  get('.mt-fields').append(row)
  update()
  get('#mt-add').disabled=all('.mt-field').length>=16
  if(expand){row.scrollIntoView({block:'nearest'});$('.mt-label',row).focus()}
 }
 function source(k,s,old){
  const page=old?.page??old?.pageInput??'',loc=old?.rowsFrom
  const rows=loc?[loc.port,...(loc.path||[])].join('.'):''
  return `<section class="mt-source"><label class="mt-toggle"><input type="checkbox" data-source="${esc(k)}" ${old?'checked':''}>
   <span>${esc(s.description||k)} <small>${esc(k)}</small></span></label>
   <div>${line('mt-label-'+k,'依据名称',old?.label||s.description||k)}
   ${s.type==='file'?`<div class="mt-pair">${line('mt-page-'+k,'PDF 页码或页码输入名',page,'可选')+line('mt-rows-'+k,'原始行号的输出路径',rows,'例如 result.rows')}</div><small>页码与行号只能选填一项。</small>`:''}</div></section>`
 }
 function read(){
  const wf=structuredClone(draft.workflow)
  wf.title=get('#mt-title').value.trim()
  if(!wf.title)throw Error('请输入方法名称。')
  wf.version=get('#mt-version').value.trim()
  if(!/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(wf.version)){
   get('#mt-origin').open=true;throw Error('版本号需要三段数字，例如 1.0.1。')
  }
  const fields=[...all('.mt-field')].map(row=>{
   const value=sel=>$(sel,row).value.trim()
   const f={label:value('.mt-label'),port:value('.mt-port')}
   const path=parts(value('.mt-path')),mode=value('.mt-mode')
   if(path.length)f.path=path
   if(mode==='count')f.count=true
   if(mode==='warning')f.kind='warning'
   return f
  })
  const sources=[...all('[data-source]:checked')].map(el=>{
   const k=el.dataset.source
   const s={input:k,label:get('#mt-label-'+k).value.trim()}
   const page=get('#mt-page-'+k)?.value.trim(),rows=get('#mt-rows-'+k)?.value.trim()
   if(page){if(/^\d+$/.test(page))s.page=Number(page);else s.pageInput=page}
   if(rows){const [port,...path]=parts(rows);s.rowsFrom={port,path}}
   return s
  })
  const note=get('#mt-note').value.trim()
  if(fields.length)wf.resultCard={fields,...(sources.length?{sources}:{}),...(note?{note}:{})}
  else if(sources.length||note)throw Error('请至少添加一个结果字段。')
  else delete wf.resultCard
  if(examplesLoaded){
   try{wf.examples=JSON.parse(get('#mt-examples').value)}
   catch(e){choose('examples');throw Error('验收样例 JSON 格式错误。'+e.message)}
   if(!Array.isArray(wf.examples)){choose('examples');throw Error('验收样例需要使用 JSON 数组。')}
  }
  return wf
 }

 async function save(){
  if(!dirty)return
  const workflow=read()
  draft=await call('marketSaveDraft',{id:draft.id,revision:draft.revision,workflow})
  dirty=false;test=null
  get('#mt-origin summary').textContent='标识与来源版本 · '+draft.workflow.id+' · v'+draft.workflow.version
  const current=get('#mt-drafts')?.selectedOptions[0]
  if(current)current.textContent=draft.workflow.title+' · v'+draft.revision
 }
 async function edit(next){
  const {drafts}=await call('marketDrafts')
  if(!valid())return
  if(!next&&!drafts.length){
   root.innerHTML='<p>还没有草稿。运行工具后，可在聊天结果下点击「建立可复用方法」。也可从 Tools创建工具。</p>'
   return
  }
  draft=next||await call('marketReadDraft',{id:drafts[0].id})
  if(!valid())return
  dirty=false;test=null;examplesLoaded=false
  const wf=draft.workflow,card=wf.resultCard||{},sources=card.sources||[]
  const refs=wf.nodes.filter(n=>n.use).map(n=>({title:n.title,ref:n.use}))
  const fixed=wf.nodes.flatMap(n=>Object.entries(n.bind).flatMap(([port,b])=>
   ['string','number','boolean'].includes(typeof b.value)?[n.title+' · '+port+' = '+show(b.value)]:[]))
  const keys=new Set([...sources.map(s=>s.input),...Object.keys(wf.inputs)])
  root.innerHTML=`<div class="mt-pair"><label>本机草稿<select id="mt-drafts" class="field">${drafts.map(d=>option(d.id,d.title+' · v'+d.revision,draft.id)).join('')}</select></label>
   ${line('mt-title','名称',wf.title)}</div>
   <details id="mt-origin"><summary>标识与来源版本 · ${esc(wf.id)} · v${esc(wf.version)}</summary>
    <p>${esc(wf.description)}</p>
    <div class="mt-version-row">${line('mt-version','发布版本',wf.version)}${button('mt-bump','递增修订号')}</div>
    <small>已发布的版本不能覆盖。修改后再次发布，请使用新版本号。</small>
    ${fixed.length?'<h3>固定参数</h3>'+fixed.map(t=>'<p>'+esc(t)+'</p>').join(''):''}
    ${references(refs)}</details>
   <nav class="mk-row">${[['fields','结果字段'],['sources','输入依据'],['examples','验收样例']].map(([id,t])=>`<button class="mk-filter" data-tab="${id}">${t}</button>`).join('')}</nav>
   <div class="mt-body">
    <section data-section="fields"><div class="mt-fields"></div>${button('mt-add','添加结果字段','plus')}
     <label>方法适用条件<textarea class="field" rows="2" id="mt-note" maxlength="512">${esc(card.note)}</textarea></label>
    </section>
    <section data-section="sources">${[...keys].map(k=>source(k,wf.inputs[k],sources.find(x=>x.input===k))).join('')||'<p>没有可选择的外部输入。</p>'}</section>
    <section data-section="examples"><p>分享包会包含样例。请提供可公开的输入和独立核对的预期输出。运行前请确认信任来源。</p>
     <textarea id="mt-examples" class="field" rows="13" aria-label="验收样例 JSON" spellcheck="false"></textarea></section>
   </div>
   <div class="mt-report" role="status"></div>
   <footer><small class="mt-status" role="status"></small>
   ${button('mt-save','保存草稿')+button('mt-test','运行样例','check')+button('mt-publish','保存到我的工具','layers','primary')}</footer>`
  if(!wf.examples?.length)get('.mt-report').textContent='暂无匹配的验收样例。请在「验收样例」补充后验证。'
  for(const f of card.fields||[])field(f)
  for(const b of all('[data-tab]'))b.onclick=()=>choose(b.dataset.tab)
  choose(tab);status()
  root.oninput=e=>{if(e.target.id!=='mt-drafts')mark()}
  get('#mt-bump').onclick=()=>{
   const box=get('#mt-version')
   const ver=box.value.trim().split('.').map(Number)
   if(ver.length!==3||!ver.every(v=>Number.isSafeInteger(v)&&v>=0&&v<=99999)||ver[2]===99999){
    error.textContent='请手动填写新的三段版本号。';return
   }
   ver[2]++;box.value=ver.join('.');mark()
  }
  get('#mt-add').onclick=()=>{field({},true);mark()}
  get('#mt-drafts').onchange=action(async e=>{
   const id=e.target.value
   e.target.value=draft.id
   if(dirty&&!window.confirm('放弃尚未保存的编辑并切换草稿？'))return
   await edit(await call('marketReadDraft',{id}))
  },'正在读取…')
  get('#mt-save').onclick=action(save)
  get('#mt-test').onclick=action(async()=>{
   await save();test=null;get('.mt-report').replaceChildren()
   const result=await call('marketTestDraft',{id:draft.id})
   if(result.revision!==draft.revision)throw Error('草稿版本已变化，请重新打开后验证。')
   test=result
   get('.mt-report').innerHTML=test.cases.map(c=>{
    const failures=(c.checks||[]).filter(x=>!x.passed).map(x=>[x.port,...(x.path||[])].join('.'))
    return `<p class="${c.passed?'mt-ok':'mt-fail'}">${esc([c.passed?'通过':'未通过',c.id,c.error?.message||c.error,...failures].filter(Boolean).join(' · '))}</p>`
   }).join('')
  },'正在运行样例…')
  get('#mt-publish').onclick=action(async()=>{
   if(dirty||test?.revision!==draft.revision||test?.successRate!==1||!test.cases.length)throw Error('请验证当前修订的样例。')
   let result
   try{result=await call('marketPublishDraft',{id:draft.id,revision:draft.revision,agentCategory:'研究方法'})}
   catch(err){get('#mt-origin').open=true;throw err}
   const session=await call('marketStart',{ref:result.installedAgent.ref,id:(await ensure()).id})
   if(valid()){p.close();await openChat(session.id)}
  },'正在复核并发布…')
 }
 const load=action(()=>edit(),'正在核对…')
 root.innerHTML=button('mt-retry','重试')
 get('#mt-retry').onclick=load
 await load()
}

