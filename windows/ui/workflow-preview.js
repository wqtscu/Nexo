import {t as uiText} from './locale.js'
// Interpret only the workflow's declarative controls. No remote app, HTML,
// separate server, external script or interpreter selection is involved.
import {$,button,call,esc,safe} from './shell.js'
import {typeLabel} from './workflow-graph.js'

const entries=Object.entries
const fmt=v=>v===null?'—':typeof v==='string'?v:JSON.stringify(v,null,2)
const basename=s=>s?.split(/[\\/]/).pop()
const opt=(v,title,selected)=>`<option value="${esc(v)}" ${v===selected?'selected':''}>${esc(title)}</option>`
const labels={file:'输入文件',values:'数值',sorted:'排序结果',chart:'图表',csv:'CSV 文件',parameter:'数值参数',value:'数值',summary:'分析结果',report:'分析报告',overlay:'原图与候选点',coordinates:'坐标 CSV',orientations:'取向 CSV'}
const label=(key,s)=>s.description||(Object.hasOwn(labels,key)?uiText(labels[key]):key)
const accents={teal:'#00776f',blue:'#205db6',violet:'#7053b9',slate:'#495769'}
const numbers=new Set(['integer','number'])
function control(key,spec,current,path,slider){
 const title=label(key,spec), name=esc(key)
 const bound=`class="field" data-pv-input="${name}" aria-label="${esc(title)}"`
 const value=current??''
 const head=`<div class="wp-name"><strong>${esc(title)}</strong><small>${esc(typeLabel(spec))}</small></div>`
 let body
 if(spec.type==='file'){
  body=`<div class="wp-file"><button class="field" data-pv-file="${name}">${esc(basename(path)||uiText('选择本地文件…'))}</button>
    <button class="wp-link" data-pv-clear="${name}" ${path?'':'hidden'}>${esc(uiText('移除'))}</button></div>`
 }else if(spec.type==='boolean'){
  body=`<select ${bound}>${opt('true',uiText('是'),value)+opt('false',uiText('否'),value||'false')}</select>`
 }else if(spec.choices){
  body=`<select ${bound}>${opt('',uiText('请选择…'),value)+spec.choices.map(v=>opt(v,v,value)).join('')}</select>`
 }else if(numbers.has(spec.type)){
  if(slider){
   const {min,max,step}=slider
   const init=value!==''&&Number(value)>=min&&Number(value)<=max?value:min
   const attrs=`min="${min}" max="${max}" step="${step}" value="${esc(init)}"`
   body=`<div class="wp-slider"><input type="range" aria-label="${esc(title)} ${esc(uiText('滑块'))}" data-pv-range="${name}" ${attrs}>
    <input type="number" ${bound} ${attrs}></div>`
  }else body=`<input type="number" ${bound} step="${spec.type==='integer'?'1':'any'}" value="${esc(value||'0')}">`
 }else if(['object','array'].includes(spec.type)){
  body=`<textarea ${bound} rows="5" spellcheck="false" placeholder="${esc(uiText('输入 JSON'))}">${esc(value)}</textarea>`
 }else body=`<textarea ${bound} rows="2">${esc(value)}</textarea>`
 return `<section class="wp-input">${head}${spec.nullable?`<label><input type="checkbox" data-pv-null="${name}" ${current===null?'checked':''}> ${esc(uiText('不提供该值'))}</label>`:''}
   <div class="wp-control">${body}</div></section>`
}
function typed(el,spec){
 const raw=el.value
 if(el.validity.badInput||el.validity.rangeOverflow||el.validity.rangeUnderflow||el.validity.stepMismatch)throw Error(uiText('请核对数值、范围和步长。'))
 if(spec.type==='string'){
  if(spec.choices&&!spec.choices.includes(raw))throw Error(uiText('请从选项中选择。'))
  return raw
 }
 if(numbers.has(spec.type)){
  if(!raw.trim()||!Number.isFinite(Number(raw)))throw Error(uiText('请填写数值。'))
  if(spec.type==='integer'&&!Number.isSafeInteger(Number(raw)))throw Error(uiText('请填写整数。'))
  return Number(raw)
 }
 if(spec.type==='boolean')return raw==='true'
 let value
 try{value=JSON.parse(raw)}catch{throw Error(uiText('请输入有效的 JSON。'))}
 if(!value||typeof value!=='object'||Array.isArray(value)!==(spec.type==='array'))throw Error(spec.type==='array'?uiText('需要 JSON 数组。'):uiText('需要 JSON 对象。'))
 return value
}

// Treat a scriptable file such as SVG as an attachment, never as markup.
// Only raster bytes with a known signature are eligible for an image element.
export function raster(base64){
 if(typeof base64!=='string'||base64.length>4*1024**2||!/^[A-Za-z0-9+/]+=*$/.test(base64))return ''
 let signature
 try{signature=atob(base64.slice(0,16))}catch{return ''}
 if(signature.startsWith('\x89PNG\r\n\x1a\n'))return 'png'
 if(signature.startsWith('\xff\xd8\xff'))return 'jpeg'
 if(signature.startsWith('RIFF')&&signature.slice(8,12)==='WEBP')return 'webp'
 if(signature.startsWith('BM'))return 'bmp'
 return ''
}
function tile(key,s,value,port,picture){
 const save=`<button class="wp-link" data-pv-save="${esc(key)}">${esc(uiText('另存为'))}</button>`
 const kind=raster(picture)
 let data=''
 if(s.type==='file'){
  const name=port?.name||value?.file||key
  data=`<div class="wp-file"><span>${esc(name)}</span>${kind?save:''}</div>`
  if(kind)data+=`<button class="wp-photo" title="${esc(uiText('切换原始尺寸'))}"><img src="data:image/${kind};base64,${picture}" alt="${esc(name)}"></button>`
  else data+=`<small>${esc(uiText('发布后在应用内运行，可逐项保存文件。'))}</small>`
 }else if(s.type==='array'&&Array.isArray(value?.rows)){
  const parts=value.rows.map(v=>fmt(v))
  if(value.count>3)parts.push('…')
  if(value.count>2)parts.push(fmt(value.last))
  data=`<small>${esc(uiText('条目'))} ${esc(value.count)}${value.count>3?' · '+esc(uiText('仅显示首两条及末条')):''}</small><pre>${esc(parts.join('\n'))}</pre>`
 }else if(s.type==='object'&&value){
  data=`<dl>${entries(value).map(([name,v])=>`<dt>${esc(s.properties?.[name]?.description||name)}</dt><dd>${esc(fmt(v))}</dd>`).join('')}</dl>`
 }else data=`<pre>${esc(fmt(value))}</pre>`
 return `<section class="wp-tile"><div class="wp-name"><strong>${esc(label(key,s))}</strong><small>${esc(typeLabel(s))}</small></div>${data}</section>`
}
function failure(f,canEdit){
 const trace=f.completed?.map(step=>step.title).join(' → ')
 return `<section class="wp-error"><strong>${esc(f.step?.title||uiText('运行失败'))}</strong>
   <p>${esc(f.error)}</p>${trace?'<small>'+esc(uiText('已完成'))+' '+esc(trace)+'</small>':''}
   ${canEdit&&f.step?.path?.length?button('wp-locate',uiText('定位失败步骤'),'back'):''}</section>`
}
function result(wf,trial,canEdit){
 const settings=wf.presentation||{}
 const hidden=new Set(settings.hiddenOutputs||[])
 const order=(settings.outputOrder||Object.keys(wf.outputs)).filter(k=>!hidden.has(k))
 if(!trial?.status){
  return `<div class="wp-empty"><strong>${esc(uiText('运行后查看结果'))}</strong>
    ${order.map(key=>`<div class="wp-name"><span>${esc(label(key,wf.outputs[key].schema))}</span><small>${esc(typeLabel(wf.outputs[key].schema))}</small></div>`).join('')}</div>`
 }
 if(trial.failure)return failure(trial.failure,canEdit)
 const out=trial.output||{}
 const heading=[trial.caption||uiText('上次试跑'),new Date(trial.at).toLocaleString(),trial.ms?trial.ms+' ms':''].filter(Boolean).join(' · ')
 const card=out.resultCard
 // The card may derive values from several ports. Do not reveal hidden ports through it.
 const fields=hidden.size?'':(card?.fields||[]).map(f=>`<div class="wp-metric ${f.kind==='warning'?'wp-warning':''} ${String(f.value??'').length>30?'wp-long':''}">
   <small>${esc(f.label)}</small><strong>${esc(fmt(f.value))} ${esc(f.unit)}</strong></div>`).join('')
 const outputs=order.filter(key=>Object.hasOwn(out.summary||{},key)).map(key=>{
   const schema=wf.outputs[key].schema
   const content=tile(key,schema,out.summary[key],out.ports?.find(v=>v.port===key),out.images?.find(v=>v.imagePort===key)?.image)
   if(!fields||schema.type==='file')return content
   return `<details class="wp-raw"><summary>${esc(uiText('摘要'))} · ${esc(label(key,schema))}</summary>${content}</details>`
 }).join('')
 return `<small>${esc(heading)}</small>
  ${fields?'<section class="wp-metrics">'+fields+'</section><p>'+esc(card.note)+'</p>':''}
  ${outputs||esc(order.length?uiText('该次运行没有可显示的摘要。'):uiText('设置为不显示输出。'))}`
}
// Published runs use the chat form. This view only previews a draft opened in the editor.
export function previewWorkflow({root,wf,draft,files=new Map(),values=new Map(),trial=null,back}){
 const panel=root.closest('dialog'),err=$('.error',panel),dismiss=$('#dismiss',panel)
 const settings=wf.presentation||{},order=settings.inputOrder||Object.keys(wf.inputs)
 const samples=wf.examples||[],preset={...samples[0]?.inputs}
 const current=k=>{
  if(values.has(k))return values.get(k)
  const initial=preset[k]
  if(initial===undefined)return undefined
  if(initial===null)return null
  return wf.inputs[k].type==='string'?initial:JSON.stringify(initial,null,2)
 }
 const stages=wf.nodes.map(n=>n.title).join(' → ')
 const columns=settings.layout==='columns'||(!settings.layout&&wf.interface!=='gradio')
 const metadata=uiText('草稿')+' · '+uiText('修订')+' '+draft.revision
 root.innerHTML=`<article class="wp-app" style="--wp-accent:${accents[settings.accent]||accents.teal}">
  <header class="wp-head">
    ${back?button('wp-back',uiText('返回设计'),'back'):''}
    <div><h3>${esc(wf.title)}</h3><small>${esc(metadata)}</small></div>
    <span class="wp-status" role="status"></span>
   </header>
   <details class="wp-about"><summary>${esc(uiText('步骤'))} ${wf.nodes.length} · ${esc(uiText('查看方法与适用条件'))}</summary>
    <p>${esc(wf.description)}</p><p>${esc(stages)}</p></details>
   <div class="wp-layout ${columns?'columns':''}">
    <section class="wp-inputs"><div class="wp-name"><h4>${esc(uiText('运行参数'))}</h4><button id="wp-reset" class="wp-link">${esc(uiText('重置'))}</button></div>
     <div id="wp-fields"></div>
     <div class="wp-commands">${button('wp-go',settings.runLabel||uiText('开始试跑'),'arrow','primary')}
      ${samples.length?`<div class="wp-samples">${samples.length>1?`<select class="field" id="wp-case" aria-label="${esc(uiText('内置样例'))}">${samples.map((s,i)=>opt(i,s.id,0)).join('')}</select>`:''}
       ${button('wp-example',uiText('运行内置样例'))}</div>`:''}
      <small>${esc(uiText('仅本地试跑。保存到工具前仍需验证验收样例。'))}${samples.length?' '+esc(uiText('内置样例独立运行，不读取上方选中的文件。')):''}</small></div>
    </section>
    <section class="wp-results"><h4>${esc(uiText('运行结果'))}</h4><div id="wp-result" aria-live="polite"></div></section>
   </div></article>`
 const app=$('.wp-app',root),get=sel=>$(sel,app),all=sel=>app.querySelectorAll(sel)
 const active=()=>panel.open&&app.isConnected
 let busy=false
 const status=get('.wp-status')
 const prevent=e=>{if(busy&&active())e.preventDefault()}
 panel.addEventListener('cancel',prevent)
 const detach=()=>{
  panel.removeEventListener('cancel',prevent)
  panel.removeEventListener('close',detach)
 }
 panel.addEventListener('close',detach,{once:true})
 const event=(fn,progress)=>safe(async e=>{
  if(!active()||busy)return
  busy=true;err.textContent='';app.inert=true;app.setAttribute('aria-busy','true');dismiss.disabled=true
  status.textContent=progress||''
  try{
   const note=await fn(e)
   if(active())status.textContent=note||''
  }catch(error){
   if(active()){status.textContent='';err.textContent=error.message||String(error)}
  }finally{
   busy=false;app.inert=false;app.removeAttribute('aria-busy');dismiss.disabled=false
  }
 })
 function leave(failedNode){
  if(busy)return
  detach();err.textContent=''
  back({trial,failedNode})
 }
 if(back)get('#wp-back').onclick=()=>leave()
 async function download(port){
  const img=trial.output.images?.find(x=>x.imagePort===port)
  const kind=raster(img?.image)
  if(!kind)throw Error(uiText('该文件需在保存至工具后重新运行并导出。'))
  const path=await call('host.save',{name:port+'.'+kind,base64:img.image})
  return path?uiText('已保存')+' '+basename(path):''
 }
 function redraw(){
  get('#wp-result').innerHTML=result(wf,trial,!!back)
  for(const b of all('[data-pv-save]'))b.onclick=event(()=>download(b.dataset.pvSave),uiText('正在准备文件…'))
  for(const b of all('.wp-photo'))b.onclick=()=>b.classList.toggle('expanded')
  if(get('#wp-locate'))get('#wp-locate').onclick=()=>leave(trial.failure.step.path[0])
 }
 function changed(){
  err.textContent='';status.textContent=''
  if(trial){trial=null;redraw()}
 }
 function drawFields(){
  get('#wp-fields').innerHTML=order.map(k=>control(k,wf.inputs[k],current(k),files.get(k),settings.sliders?.[k])).join('')||`<p>${esc(uiText('无需额外输入。'))}</p>`
  for(const element of all('[data-pv-input]')){
   const key=element.dataset.pvInput,range=$('[data-pv-range]',element.parentElement)
   element.oninput=()=>{
    if(range)range.value=element.value
    values.set(key,element.value);changed()
   }
   if(range)range.oninput=()=>{element.value=range.value;element.oninput()}
  }
  for(const b of all('[data-pv-file]')){
   const key=b.dataset.pvFile
   b.onclick=event(async()=>{
    const paths=await call('host.pickFiles',{title:uiText('选择输入')+' · '+key,extensions:wf.inputs[key].extensions||[],multiple:false})
    if(!active()||!paths?.length)return
    files.set(key,paths[0]);changed();drawFields()
   },uiText('正在选择输入…'))
  }
  for(const b of all('[data-pv-clear]'))b.onclick=()=>{files.delete(b.dataset.pvClear);changed();drawFields()}
  for(const toggle of all('[data-pv-null]')){
   const holder=$('.wp-control',toggle.closest('.wp-input'))
   holder.hidden=toggle.checked
   toggle.onchange=()=>{
    const key=toggle.dataset.pvNull
    holder.hidden=toggle.checked
    if(toggle.checked){values.set(key,null);files.delete(key);drawFields()}
    else values.set(key,$('[data-pv-input]',holder)?.value||'')
    changed()
   }
  }
 }
 function collect(){
  const inputs={},sourceFiles={}
  for(const node of all('.wp-input')){
   const control=$('[data-pv-input],[data-pv-file]',node)
   const key=control.dataset.pvInput||control.dataset.pvFile
   try{
    if($('[data-pv-null]',node)?.checked)inputs[key]=null
    else if(wf.inputs[key].type==='file'){
     if(!files.has(key))throw Error(uiText('请选择本地文件。'))
     sourceFiles[key]=files.get(key)
    }else inputs[key]=typed(control,wf.inputs[key])
   }catch(error){
    node.scrollIntoView({block:'nearest'});throw Error(label(key,wf.inputs[key])+' · '+error.message)
   }
  }
  return {inputs,files:sourceFiles}
 }
 async function run(sample){
  const args=sample?{inputs:sample.inputs}:collect()
  const caption=sample?uiText('内置样例')+' · '+sample.id:uiText('本机试跑')
  const at=Date.now()
  trial=null
  get('#wp-result').innerHTML=`<p>${esc(uiText('正在本机运行，请稍候…'))}</p>`
  try{
   const output=await call('marketPreviewDraft',{...draft,...args})
   trial={status:'passed',caption,at,ms:Date.now()-at,output}
  }catch(error){
   const last=await call('marketLastTrial',{id:draft.id}).catch(()=>null)
   trial=last?.failure&&last.at>=at?last:{status:'failed',at,failure:{error:error.message||String(error)}}
  }
  if(active()){
   redraw()
   if(get('.wp-results').getBoundingClientRect().top>innerHeight*.72)get('.wp-results').scrollIntoView({block:'start'})
   return trial.failure?uiText('运行失败'):uiText('已完成')
  }
 }
 get('#wp-go').onclick=event(()=>run(),uiText('正在运行…'))
 if(get('#wp-example'))get('#wp-example').onclick=event(()=>run(samples[Number(get('#wp-case')?.value||0)]),uiText('正在运行样例…'))
 get('#wp-reset').onclick=()=>{files.clear();values.clear();changed();drawFields()}
 drawFields();redraw()
}

