import {bindParticlePreview} from './particle.js'
import {$,call,modal,on,toast} from './shell.js'

function element(type,cls,text){
 const node=document.createElement(type)
 if(cls)node.className=cls
 if(text!==undefined)node.textContent=String(text)
 return node
}
function action(label,fn,cls='btn'){
 const button=element('button',cls,label)
 button.type='button'
 on(button,async()=>{
  if(button.disabled)return
  button.disabled=true
  try{await fn(button)}finally{button.disabled=false}
 })
 return button
}

export async function addWorkflowFiles({state,filesUI,ensure,current,running}){
 const draft=state()
 if(filesUI.busy(draft))throw Error('请等待附件导入完成。')
 const paths=await call('host.pickFiles',{multiple:true,title:'添加工具原文件',extensions:[]})
 if(!paths?.length||state()!==draft)return
 if(paths.length+draft.refs.length>12)throw Error('每条消息最多引用 12 项。')
 const session=await ensure()
 if(!current(session.id)||state()!==draft)return
 if(running.has(session.id)||filesUI.busy(draft))throw Error('请先等待当前任务结束。')
 if(session.agentPermission==='read_only')throw Error('当前为只读分析。可用 @ 引用已有资料。')
 const {references}=await call('attachWorkflowChatFiles',{id:session.id,paths})
 if(!current(session.id)||state()!==draft)return
 for(const ref of references)filesUI.add(ref)
}

const focusId=(messageId,port)=>'workflow-result:'+messageId+':'+port
async function focus(id,referenceId,openChat,el){
 await call('marketFocusResult',{id,referenceId})
 if(!el.isConnected)return
 await openChat(id)
 $('#prompt')?.focus()
}
export function bindResultFocus(box,params,marketResult,openChat){
 if(marketResult?.particlePreview===true)bindParticlePreview(box,params)
 const host=$('.actions',box)
 const ports=marketResult?.ports||[]
 if(!host||!marketResult?.receipt||!ports.length||$('.wa-edit',host))return
 const name=p=>p.name||p.port
 let select
 if(ports.length>1){
  select=element('select','field wa-select')
  select.setAttribute('aria-label','要继续编辑的结果')
  for(const p of ports)select.add(new Option(name(p),p.port))
  host.append(select)
 }
 host.append(action('继续编辑',el=>focus(params.id,focusId(params.messageId,select?.value||ports[0].port),openChat,el),'btn wa-edit'))
 if(marketResult.edit){
  const badge=element('small','wa-change','手动编辑的副本 · 原始运行结果已保留')
  host.before(badge)
 }
}
export function bindWorkflowComposer({input,session,job,openChat,send,state,filesUI,settings}){
 if(!session||job)return
 const bar=element('div','wa-banner')
 const reference=session.workflowArtifactFocus
 if(reference){
  const [,messageId,port]=reference.split(':')
  const result=session.messages.find(m=>m.id===messageId)?.marketResult
  const entry=result?.ports?.find(v=>v.port===port)
  const caption=entry?.name||port||'工具结果'
  bar.append(element('strong','', '编辑结果 · '+caption),action('退出编辑',el=>focus(session.id,'',openChat,el),'wa-link wa-exit'))
  const hint=/\.(?:png|jpe?g|bmp|tiff?|webp)$/i.test(caption)?'例如，把背景改成透明':/\.(?:csv|tsv)$/i.test(caption)||entry?.type==='array'?'例如，保留前 10 行':'描述要修改的字段和新值'
  input.placeholder=hint+'。编辑会生成新副本。'
 }else{
  if(!session.agentRun?.canResume||session.pendingApproval||session.marketAgent||session.teamConfig?.enabled||(session.focusMode&&session.focusMode!=='chat'))return
  const available=()=>input.isConnected&&!input.value&&!state().text&&!state().refs.length&&!filesUI.busy(state())
  bar.append(element('span','','上次任务未完成'),action('继续执行',async()=>{
   if(!available())throw Error('请先处理当前草稿或附件。')
   if(settings.networkMode==='offline')throw Error('请先连接模型，再继续任务。')
   // Same endpoint as typing “继续”. Never dispatch a continuation on page load.
   input.value='继续';state().text='继续'
   await send()
  },'wa-link wa-resume'))
 }
 input.closest('.composer').before(bar)
}

export async function preferencesPanel(){
 const panel=modal('对话与工具偏好','<div class="wa-prefs">正在读取…</div>')
 const list=$('.wa-prefs',panel)
 async function load(){
  const {items}=await call('marketToolPreferences')
  if(!list.isConnected||!panel.open)return
  list.replaceChildren()
  if(!items.length)list.append(element('p','subtle','暂无已保存偏好。在对话中告诉 Nexo 以后使用工具时的偏好，可在这里查看。'))
  for(const entry of items){
   const block=element('section','wa-pref')
   const title=entry.scope==='workspace'?'对话偏好':entry.title+' · v'+entry.ref.version
   block.append(element('strong','',title),element('p','',entry.text),
    element('small','',entry.origin==='repeated'?'来自多次设置':'用户指定'),
    action('忘记',async()=>{
     if(!window.confirm('忘记这条偏好？\n'+entry.text))return
     const {ref,key,scope,updatedAt}=entry
     await call('marketForgetToolPreference',{ref,key,scope,updatedAt})
     await load()
    },'wa-link wa-forget'))
   list.append(block)
  }
 }
 await load()
}

export async function configureExtension(item){
 const panel=modal('配置工具模型','<div class="wa-model">正在读取…</div>')
 const root=$('.wa-model',panel),ref=item.ref
 const config=await call('marketModelConfiguration',{ref})
 if(!root.isConnected||!panel.open)return
 root.replaceChildren(element('strong','',item.title),element('p','subtle','仅保存在本机，对此版本后续运行生效。只选择来自可信来源的权重文件。'))
 const values={},files={}
 for(const [key,spec] of Object.entries(config.ports)){
  const title=spec.description||key
  const row=element('label','wa-model-row',title)
  if(spec.type==='file'){
   const old=config.files[key]
   row.append(action(old?.name||'选择权重文件',async el=>{
    const paths=await call('host.pickFiles',{title,extensions:spec.extensions||[],multiple:false})
    if(paths?.length){files[key]=paths[0];el.textContent=paths[0].split(/[\\/]/).pop();root.toggleAttribute('data-unsaved',true)}
   }))
   if(old)row.append(element('small','', 'SHA-256 '+old.sha256))
  }else{
   const select=element('select','field')
   select.add(new Option('保留当前设置',''))
   for(const value of spec.choices||[])select.add(new Option(value,value))
   select.value=config.parameters[key]||''
   select.onchange=()=>{values[key]=select.value;root.toggleAttribute('data-unsaved',true)}
   row.append(select)
  }
  root.append(row)
 }
 async function submit(clear){
  const parameters=Object.fromEntries(Object.entries(values).filter(([,v])=>v))
  if(!clear&&!Object.keys(parameters).length&&!Object.keys(files).length)throw Error('请先选择模型或权重文件。')
  if(clear&&!window.confirm('确认清除此版本保存的模型和权重配置？'))return
  root.inert=true;root.setAttribute('aria-busy','true')
  try{
   await call('marketConfigureModel',{ref,clear,parameters:clear?{}:parameters,files:clear?{}:files})
   if(panel.open&&root.isConnected){panel.close();toast(clear?'已清除配置':'已保存配置')}
  }finally{root.inert=false;root.removeAttribute('aria-busy')}
 }
 const controls=element('div','mk-row')
 controls.append(action('清除配置',()=>submit(true),'btn danger'),action('保存配置',()=>submit(false),'btn primary'))
 root.append(controls)
}

