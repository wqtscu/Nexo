import {t} from './locale.js'
import {$,button,call,esc,ib,on,safe,toast} from './shell.js'

// Keep the network policy independent of the selected provider and any unsaved API key.
export function accounts(panel,initial,{busy,changed}){
 const get=id=>$('#'+id,panel)
 const section=get('accountArea'),policy=get('networkPolicy'),notice=get('policyNotice')
 const network=get('prefs-network'),save=get('pref-save')
 let settings=initial,working=false,timer
 const open=()=>panel.open&&section.isConnected
 const mode=()=>settings.networkMode==='cloud'?'cloud':settings.literatureOnline?'literature':'offline'
 const note=(text,value)=>'<p class="meta">'+esc(value?t(text).replace('%@',()=>value):t(text))+'</p>'
 const apply=next=>{
  settings=next
  changed(next)
  if(open())render()
 }
 async function perform(method,params){
  if(working||!open())return
  if(busy()&&method!=='chatGPTCancel')throw Error(t('任务进行中。可浏览设置，完成或停止任务后再修改。'))
  working=true
  clearTimeout(timer)
  network.inert=save.inert=true
  $('.error',panel).textContent=''
  try{
   if(method==='settingsTest'){
    try{await call(method)}
    finally{apply(await call('settingsGet'))}
    if(open())get('loginStatus').textContent=t('套餐连接已验证')
   }else apply(await call(method,params))
  }catch(error){
   if(open()){render();toast(error.message)}
  }finally{
   working=false
   network.inert=save.inert=false
  }
 }
 function savePolicy(value){
  return perform('settingsSave',{networkMode:value==='cloud'?'cloud':'offline',literatureOnline:value!=='offline',
   ...(value==='cloud'?{cloudConsentVersion:1}:{})})
 }
 function policyView(){
  policy.value=mode()
  notice.innerHTML=mode()==='literature'?note('仅文献联网会向文献来源发送 DOI 或检索词，用于查询题录和获取开放全文。'):''
  get('modelConnection').disabled=false
  get('apiFields').inert=section.inert=save.inert=false
  get('chatGPTEntry').disabled=false
  get('test').disabled=mode()!=='cloud'
 }
 policy.onchange=safe(()=>{
  const value=policy.value
  policyView()
  if(value===mode())return
  if(value!=='cloud')return savePolicy(value)
  policy.value=value
  const provider=settings.modelOptions.models.find(m=>m.id===settings.model)?.provider
  const recipient=provider==='chatgpt'?'OpenAI':settings.modelOptions.providers.find(p=>p.id===provider)?.title||settings.model
  get('modelConnection').disabled=get('chatGPTEntry').disabled=true
  get('apiFields').inert=section.inert=save.inert=true
  notice.innerHTML='<strong>'+esc(t('允许向第三方模型发送内容？'))+'</strong>'+
   note('云端任务可发送指令、聊天上下文和相关的实验记录、数据片段、图片或论文原文。选择连续翻译后，阅读同一篇论文时会自动发送当前页待译正文。')+
   note('当前接收方：%@。切换模型后，请求会发送给新选择的服务商。',settings.commercial?.channel==='managed'?'Nexo → '+recipient:recipient)+
   note('在这里切回严格离线或仅文献联网，即可停止后续模型请求。')+
   '<div class="actions">'+button('allowCloud',t('同意并启用'),null,'primary')+button('cancelCloud',t('取消'))+'</div>'
  on(get('allowCloud'),()=>savePolicy('cloud'))
  on(get('cancelCloud'),()=>{policyView();policy.focus()})
 })
 function render(){
  clearTimeout(timer)
  policyView()
  const state=settings.chatGPT
  if(!state){section.textContent=t('暂时无法读取 ChatGPT 的登录配置。');return}
  const profiles=state.accounts||[],active=profiles.find(x=>x.id===state.activeID)
  const offline=mode()!=='cloud',waiting=state.waiting
  const models=settings.modelOptions.models.filter(m=>m.provider==='chatgpt'&&!m.unavailable)
  const name=a=>a.email?(profiles.length>1?a.email+' · '+a.label:a.email):a.label
  const action=(id,label,handler,disabled=false,style='')=>{
   const el=document.createElement('button')
   el.type='button';el.id=id;el.className='btn '+style;el.textContent=t(label)
   el.disabled=disabled
   on(el,handler)
   return el
  }
  const login=(id,label,account)=>action(id,label,()=>perform('chatGPTLogin',{...(account?{id:account.id}:{}),consent:true}),
   offline||!state.available||waiting,account||!profiles.length?'primary':'')
  section.innerHTML=active?.connected?'':note('在浏览器登录并授权后，Nexo 的模型请求计入你的 ChatGPT 套餐。')
  if(profiles.length){
   const row=document.createElement('div')
   row.className='pref-line'
   if(profiles.length===1&&active)row.innerHTML='<span class="cut account-name">'+esc(name(active))+'</span>'
   else{
    const select=document.createElement('select')
    select.className='field';select.setAttribute('aria-label',t('ChatGPT 账户'))
    if(!active)select.add(new Option(t('ChatGPT 账户'),''))
    for(const profile of profiles)select.add(new Option(name(profile),profile.id))
    select.value=active?.id||'';select.disabled=waiting
    select.onchange=safe(()=>perform('chatGPTSelect',{id:select.value}))
    row.append(select)
   }
   row.insertAdjacentHTML('beforeend',ib('accountOptions','dots',t('更多操作')))
   section.append(row)
   const more=document.createElement('div')
   more.className='actions';more.hidden=true
   section.append(more)
   const toggle=get('accountOptions')
   toggle.disabled=waiting;toggle.setAttribute('aria-expanded','false')
   on(toggle,()=>{more.hidden=!more.hidden;toggle.setAttribute('aria-expanded',String(!more.hidden))})
   if(active?.connected)more.append(action('refreshModels','刷新模型',()=>perform('chatGPTModels'),offline))
   more.append(login('addAccount','连接另一个账户'))
   if(active?.signedIn||active?.connected){
    const end=action('chatGPTLogout','退出此账户',()=>{
     if(end.dataset.sure!=='yes'){end.dataset.sure='yes';end.textContent=t('确认退出');return}
     return perform('chatGPTLogout',{id:active.id})
    },false,'danger')
    more.append(end)
   }
  }
  const actions=document.createElement('div')
  actions.className='actions'
  if(waiting){
   actions.append(action('cancelLogin','取消',()=>perform('chatGPTCancel')))
   const poll=safe(async()=>{
    if(!open()||working)return
    const next=await call('settingsGet')
    if(!open()||working||settings.chatGPT!==state)return
    if(!next.chatGPT.waiting)apply(next)
    else timer=setTimeout(poll,650)
   })
   timer=setTimeout(poll,650)
  }else if(active?.connected){
   const selected=models.some(m=>m.id===settings.model)
   if(models.length){
    const label=document.createElement('label')
    label.className='group';label.textContent=t('模型')
    const picker=document.createElement('select')
    picker.id='chatGPTModel';picker.className='field';picker.disabled=offline
    if(!selected)picker.add(new Option(t('选择 ChatGPT 模型'),''))
    for(const m of models)picker.add(new Option(m.title,m.id))
    picker.value=selected?settings.model:''
    picker.onchange=safe(()=>picker.value&&perform('settingsSave',{model:picker.value}))
    label.append(picker);section.append(label)
    if(!selected&&!offline)section.insertAdjacentHTML('beforeend',note('请选择模型以使用 ChatGPT 额度。选择后自动保存。'))
   }
   if(!models.length||state.limited){
    actions.append(action('readModels',models.length?'重新检查连接':'读取可用模型',()=>perform('chatGPTModels'),offline))
   }else{
    const test=action('chatGPTTest','测试连接',()=>perform('settingsTest'),offline||!selected)
    test.title=t('测试连接会产生一次少量模型用量。')
    actions.append(test)
   }
   actions.append(action('chatGPTUsage','查看用量',()=>call('host.openExternal',{url:'https://chatgpt.com/settings/usage'}),false,'pref-link'))
  }else{
   actions.append(login('chatGPTLogin',active?'重新登录并授权额度':'使用 ChatGPT 登录',active))
  }
  section.append(actions)
  if(offline)section.insertAdjacentHTML('beforeend','<p class="meta" id="chatGPTOffline">'+esc(t('启用云端模型联网后可登录和使用额度。'))+'</p>')
  const status=document.createElement('p')
  status.className='meta';status.id='loginStatus';status.setAttribute('role','status')
  status.textContent=waiting?t('请在浏览器完成登录授权'):state.notice||''
  section.append(status)
 }
 panel.addEventListener('close',()=>clearTimeout(timer),{once:true})
 render()
 return apply
}
