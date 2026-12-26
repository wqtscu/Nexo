import {t} from './locale.js'
import {$,button,esc,call,on,safe,toast} from './shell.js'

export function accounts(panel,settings,redraw){
 const section=$('#accountArea',panel),state=settings.chatGPT
 if(!state||settings.networkMode==='offline'){section.hidden=true;return}
 const profiles=(state.accounts||[])
 section.innerHTML='<details '+(state.waiting?'open':'')+'><summary>ChatGPT 账户'+(profiles.length?' · '+profiles.length:'')+'</summary>'+
  '<p class="meta">经浏览器授权后，所选账户的可用模型会出现在列表中。Windows 使用当前用户的 DPAPI 保护登录记录。可随时取消或退出。</p>'+
  '<p id="loginStatus" class="subtle"></p><div id="loginActions" class="actions"></div></details>'
 const status=$('#loginStatus',section),actions=$('#loginActions',section)
 status.textContent=state.notice||''
 const refresh=async result=>{if(section.isConnected&&panel.open){panel.close();await redraw(result)}}
 if(state.waiting){
  actions.innerHTML=button('cancelLogin','取消登录')
  on('#cancelLogin',async()=>refresh(await call('chatGPTCancel')),section)
  const poll=async()=>{
   if(!panel.open||!section.isConnected)return
   const snapshot=await call('settingsGet')
   if(!snapshot.chatGPT.waiting){await refresh(snapshot);return}
   if(panel.open&&section.isConnected)setTimeout(safe(poll),1400)
  }
  setTimeout(safe(poll),1400)
  return
 }
 for(const profile of profiles){
  const row=document.createElement('div');row.className='actions';row.style.width='100%'
  row.innerHTML='<span class="cut">'+esc(profile.label||profile.email||'ChatGPT')+'</span><span class="spacer"></span>'
  if(profile.connected){
   const choose=document.createElement('button');choose.className='btn'
   choose.textContent=profile.id===state.activeID?'刷新模型':'切换'
   on(choose,async()=>refresh(await call(profile.id===state.activeID?'chatGPTModels':'chatGPTSelect',{id:profile.id})))
   const end=document.createElement('button');end.className='btn';end.textContent='退出'
   on(end,async()=>{if(end.dataset.sure!=='yes'){end.dataset.sure='yes';end.textContent='确认退出';return}await refresh(await call('chatGPTLogout',{id:profile.id}))})
   row.append(choose,end)
  }else{
   const reconnect=document.createElement('button');reconnect.className='btn';reconnect.textContent='重新授权'
   on(reconnect,async()=>refresh(await call('chatGPTLogin',{id:profile.id,consent:true})));row.append(reconnect)
  }
  actions.append(row)
 }
 if(state.available){
  const login=document.createElement('button');login.className='btn';login.textContent='在浏览器中连接 ChatGPT'
  on(login,async()=>{login.disabled=true;try{await refresh(await call('chatGPTLogin',{consent:true}))}finally{login.disabled=false}})
  actions.append(login)
 }
}
