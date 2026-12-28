import {$,button,call,esc,icon,on,safe,toast} from './shell.js'
import {t} from './locale.js'

const sections=[
 ['network','模型与连接','settings'],['appearance','语言与外观','panel'],
 ['permissions','Agent 权限','check'],['tools','工作区工具','layers'],
 ['library','个人素材库','books'],['storage','存储与数据','db'],['about','关于','book']
]
const number=n=>Number.isSafeInteger(n)?n.toLocaleString(document.documentElement.lang):'—'
const time=v=>v?new Date(v).toLocaleString(document.documentElement.lang):''
const note=text=>'<p class="meta">'+esc(text)+'</p>'

function usage(box,data){
 let serial=0
 const refresh=safe(async()=>{
  const token=++serial,{usage}=await call('settingsGet')
  if(box.isConnected&&serial===token)draw(usage)
 })
 const metrics=[['prompt','输入'],['completion','输出'],['total','总计'],['cacheHit','缓存命中'],['cacheMiss','缓存未命中']]
 const draw=u=>{
  const entries=[['累计',u],['最近一次',u.last],...Object.entries(u.byChannel||{}).map(([key,stats])=>[({byok:'API Key',chatgpt:'ChatGPT',managed:'托管'})[key]||key,stats])].filter(x=>x[1])
  box.innerHTML='<div class="pref-line"><strong>'+esc(t('Token 用量'))+'</strong><span class="spacer"></span>'+button('usage-refresh',t('刷新'))+button('usage-reset',t('清零'),null,'danger')+'</div>'+
   note('本机累计 '+number(u.requests)+' 次请求，'+number(u.reported)+' 次返回总量。未报告的项目显示为 —。')+
   '<div class="pref-table"><table><thead><tr><th>Token</th>'+entries.map(([name])=>'<th>'+esc(name)+'</th>').join('')+'</tr></thead><tbody>'+
   metrics.map(([key,label])=>'<tr><th>'+esc(label)+'</th>'+entries.map(([,stats])=>'<td>'+number(stats[key])+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'+
   (u.last?note([u.last.model,time(u.last.at)].filter(Boolean).join(' · ')):'')
  $('#usage-reset',box).disabled=!u.requests
  on('#usage-refresh',refresh,box)
  on('#usage-reset',async()=>{
   ++serial
   const updated=await call('usageReset',{confirmed:true,requests:u.requests,at:u.last?.at??null})
   if(!updated.canceled){++serial;draw(updated.usage);toast('本机用量统计已清零')}
  },box)
 }
 draw(data||{requests:0,reported:0});refresh();return refresh
}

function managedPanel(panel){
 const get=id=>$('#'+id,panel)
 const area=document.createElement('div')
 area.hidden=true
 area.innerHTML='<label class="group">'+esc(t('Nexo 平台凭证'))+
  '<input id="platformToken" type="password" class="field" autocomplete="off" spellcheck="false"></label>'+
  '<p class="meta" id="platformState"></p><div class="actions">'+button('platformConnect',t('连接账户'))+
  button('platformRefresh',t('刷新用量'))+button('platformDisconnect',t('断开'),null,'danger')+'</div>'+
  '<div class="pref-table" id="platformUsage" role="status"></div><details><summary>'+esc(t('每 1,000 模型 Token'))+'</summary><div class="pref-table" id="platformRates"></div></details>'
 const credits=n=>Number.isSafeInteger(n)?(n/1000).toLocaleString(document.documentElement.lang,{maximumFractionDigits:3}):'—'
 const rows=(labels,lines)=>'<table><thead><tr>'+labels.map(s=>'<th>'+esc(t(s))+'</th>').join('')+
  '</tr></thead><tbody>'+lines.map(values=>'<tr>'+values.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
 const title=(state,id)=>state.modelOptions.models.find(m=>m.id===id)?.title||id
 return {area,update(state,show){
  area.hidden=!show
  if(!show){get('platformToken').value='';get('platformUsage').replaceChildren();return}
  const s=state.commercial,online=state.networkMode==='cloud'
  get('platformConnect').disabled=!online||!s.managedAvailable
  get('platformRefresh').disabled=!online||!s.connected
  get('platformDisconnect').hidden=!s.connected
  get('platformState').textContent=t(!s.managedAvailable?'此安装尚未连接平台服务':!online?'请先启用云端模型联网':
    s.connected?'已连接。保存本页后使用所选平台模型。':'连接凭证将由 Windows 加密保存。')
  if(!s.connected)get('platformUsage').replaceChildren()
  get('platformRates').innerHTML=rows(['模型','未命中输入','缓存命中','输出'],s.modelIDs.map(id=>{
   const r=s.rates[id]
   return [title(state,id)+(r.peakMultiplier>1?' (×'+r.peakMultiplier+' '+t('高峰')+')':''),number(r.input),number(r.cached),number(r.output)]
  }))
 },report(state,data){
  get('platformUsage').innerHTML=note(['可用','已用','预留待结算'].map((key,i)=>
   t(key)+' '+credits([data.remainingMilliCredits,data.spentMilliCredits,data.heldMilliCredits][i])).join(' · ')+' Nexo Token')+
   (data.models.length?rows(['模型','总输入','其中命中','输出','Nexo Token'],data.models.map(m=>
    [title(state,m.model),number(m.inputTokens),number(m.cachedTokens),number(m.outputTokens),credits(m.chargedMilliCredits)])):'')
 }}
}

export function testManagedPanel(){
 const p=document.createElement('div'),view=managedPanel(p)
 p.append(view.area)
 const state={networkMode:'offline',commercial:{managedAvailable:true,connected:false,
  modelIDs:['example'],rates:{example:{input:120,cached:10,output:200}}},modelOptions:{models:[{id:'example',title:'A < B'}]}}
 view.update(state,true)
 if(!$('#platformConnect',p).disabled||!$('#platformRefresh',p).disabled)throw Error('Offline connection')
 state.networkMode='cloud';state.commercial.connected=true
 view.update(state,true)
 view.report(state,{remainingMilliCredits:4500,models:[{model:'example',inputTokens:15,outputTokens:3}]})
 if($('#platformRefresh',p).disabled||!$('#platformUsage',p).textContent.includes('A < B'))throw Error('Usage missing')
 $('#platformToken',p).value='example'
 view.update(state,false)
 if($('#platformToken',p).value||$('#platformUsage',p).textContent||!view.area.hidden)throw Error('Stale account')
}

function trash(box,initial,reload){
 const render=(rows=[],status='')=>{
  box.innerHTML='<div class="pref-line"><strong>'+esc(t('回收站'))+' · '+rows.length+'</strong><span class="spacer"></span>'+button('trash-reload',t('刷新'))+'</div>'+
   '<p role="status" class="meta">'+esc(status||(!rows.length?'没有已删除的聊天。':'恢复后可在侧栏打开聊天。永久删除也会清理仅由这些聊天使用的文件。'))+'</p>'
  on('#trash-reload',async()=>render((await reload()).trash),box)
  if(!rows.length)return
  box.insertAdjacentHTML('beforeend','<div class="pref-line"><label><input type="checkbox" id="trash-all">全选</label><span class="spacer"></span>'+button('trash-purge','永久删除所选',null,'danger')+'</div>'+
   rows.map((r,i)=>'<div class="pref-line pref-trash"><label><input type="checkbox" data-index="'+i+'"><span>'+esc(r.title||'未命名聊天')+'<small>'+esc(time(r.deletedAt))+'</small></span></label>'+button('undo'+i,t('恢复'),'back')+'</div>').join(''))
  const checks=[...box.querySelectorAll('[data-index]')],all=$('#trash-all',box),purge=$('#trash-purge',box)
  const picked=()=>checks.filter(c=>c.checked).map(c=>rows[c.dataset.index])
  const update=()=>{
   const n=picked().length
   all.checked=n===checks.length;all.indeterminate=n>0&&!all.checked
   purge.textContent=n===checks.length?'清空回收站 · '+n:'永久删除所选 · '+n
   purge.disabled=!n||n>1000
   if(n>1000)purge.textContent='一次最多删除 1000 条'
  }
  const run=async action=>{
   const controls=[...box.querySelectorAll('button,input')]
   controls.forEach(c=>c.disabled=true)
   try{
    const msg=await action()
    if(msg)render((await reload()).trash,msg)
   }finally{controls.forEach(c=>c.disabled=false);update()}
  }
  all.onchange=()=>{checks.forEach(c=>c.checked=all.checked);update()}
  checks.forEach((c,i)=>{
   c.onchange=update
   on('#undo'+i,()=>run(async()=>{await call('restoreSession',{id:rows[i].id});return '已恢复聊天 · '+rows[i].title}),box)
  })
  on(purge,()=>run(async()=>{
   const list=picked()
   if(!list.length)return
   const r=await call('purgeTrash',{ids:list.map(x=>x.id),confirmed:true})
   if(!r.canceled)return '已永久删除 '+r.deleted+' 个聊天，清理 '+r.cleaned+' 项。'+(r.failures?.length?'清理失败 '+r.failures.length+' 项。':'')
  }))
  update()
 }
 render(initial)
}

export function settingsPanel({p,openAt,boot,settings,session,reload,setMode,tools,openChatTools,library}){
 const layout=document.createElement('div')
 layout.className='pref-layout'
 layout.innerHTML='<nav role="tablist" aria-label="'+esc(t('设置'))+'">'+sections.map(([key,label,glyph])=>
  '<button role="tab" id="pref-'+key+'" aria-controls="prefs-'+key+'">'+icon(glyph)+esc(t(label))+'</button>').join('')+'</nav><div class="pref-content">'+
  sections.map(([key,label])=>'<section role="tabpanel" tabindex="0" id="prefs-'+key+'" aria-labelledby="pref-'+key+'" hidden><h3>'+esc(t(label))+'</h3></section>').join('')+'</div>'
 p.insertBefore(layout,$('.error',p))
 const get=id=>$('#'+id,p),area=key=>get('prefs-'+key)
 const appearance=area('appearance'),network=area('network')
 const fields=(where,...ids)=>ids.forEach(id=>where.append(get(id).closest('label')))
 fields(appearance,'language','theme');appearance.append($('.display-settings',p))
 fields(network,'networkPolicy')
 network.append(get('policyNotice'))
 fields(network,'modelConnection')
 network.append(get('chatGPTEntry'),get('accountArea'))
 const api=document.createElement('div')
 api.id='apiFields'
 network.append(api)
 fields(api,'model','effort','region','key')
 const platform=managedPanel(p)
 api.append(platform.area)
 const options=get('keyOptions')
 options.innerHTML='<label class="pref-line">'+esc(t('密钥存储'))+'<select class="field" id="keyMode"><option value="save">'+esc(t('本机加密保存'))+'</option><option value="temporary">'+esc(t('仅本次运行'))+'</option></select></label><p class="meta"></p>'
 const fileTools=document.createElement('details')
 fileTools.className='display-settings'
 fileTools.innerHTML='<summary>'+esc(t('高级 · 兼容密钥文件'))+'</summary>'+note(t('文件含明文密钥。请勿共享。仅写入本次输入的密钥。'))+
  '<p class="meta" id="fileState"></p><div class="actions">'+button('keyOpen',t('显示文件'))+button('keyReload',t('重新读取'))+
  button('keyWrite',t('写入文件'))+button('keyRemove',t('从文件移除'),null,'danger')+'</div>'
 api.append(options,get('forget'),fileTools)
 const meter=document.createElement('div');meter.className='pref-block';network.append(meter)
 const refreshUsage=usage(meter,settings.usage)
 const save=get('pref-save')
 $('.pref-content',layout).append(save)
 const perms=area('permissions')
 if(session?.permissionProfiles?.length){
  perms.insertAdjacentHTML('beforeend',note('仅更改当前聊天 · '+session.title)+session.permissionProfiles.map((item,i)=>
   '<label class="pref-permission"><input name="agent-mode" type="radio" value="'+i+'" '+(item.id===session.agentPermission?'checked':'')+'><span>'+esc(item.title)+'<small>'+esc(item.detail)+'</small></span></label>').join(''))
  const inputs=[...perms.querySelectorAll('input')]
  let current=session.agentPermission
  inputs.forEach((input,i)=>input.onchange=safe(async()=>{
   const next=session.permissionProfiles[i].id
   inputs.forEach(node=>node.disabled=true)
   try{await setMode(session.id,next);current=next;toast('已更新当前聊天权限')}
   finally{inputs.forEach((node,j)=>{node.disabled=false;node.checked=session.permissionProfiles[j].id===current})}
  }))
 }else perms.insertAdjacentHTML('beforeend',note('从已有聊天打开设置可切换 Agent 的操作范围。文件夹按聊天授权，只有你选择的目录可供读取。'))
 if(!session?.marketAgent)perms.insertAdjacentHTML('beforeend','<div class="actions">'+button('pref-folders',t('文件夹读取权限'),'folder')+button('pref-team',t('协作团队'),'layers')+'</div>')
 const workspace=area('tools')
 workspace.append(get('mc-panel'))
 workspace.insertAdjacentHTML('beforeend','<details id="workflowConfig" class="display-settings"><summary>工作流 MCP</summary>'+note('仅向信任的本机客户端提供此配置。连接后客户端可以读取、编辑、运行及发布本机工作流。此入口独立于上面的项目授权，需在客户端移除配置来停用。')+button('workflowShow','显示本机配置')+'<textarea readonly aria-label="MCP TOML" hidden></textarea></details>'+
  '<div class="actions">'+button('pref-dataPicker',t('添加研究数据'),'file')+button('pref-plotExamples',t('绘图示例'),'chart')+'</div>')
 workspace.append(get('plotMemorySettings').parentElement)
 on(get('workflowShow'),async()=>{
  const target=$('#workflowConfig textarea',workspace)
  if(!target.hidden){target.hidden=true;target.value='';get('workflowShow').textContent='显示本机配置';return}
  const {toml}=await call('marketMCPConfig',{confirmed:true})
  if(!workspace.isConnected)return
  target.value=toml;target.hidden=false;target.select();get('workflowShow').textContent='隐藏配置'
 })
 for(const [key,action] of Object.entries(tools))on(get('pref-'+key),()=>openChatTools(action))
 const shelf=area('library')
 shelf.insertAdjacentHTML('beforeend',note('选择文献集合，查找、编辑或引用曾保存的原文摘录。')+'<div class="pref-shelf"></div>')
 async function collections(){
  const target=$('.pref-shelf',shelf)
  target.textContent='正在读取文献集合…'
  const {projects}=await call('literatureProjects',{})
  const rows=projects.filter(x=>!x.archivedAt)
  target.innerHTML=rows.length?rows.map((x,i)=>button('material'+i,x.name,'book')).join(''):button('library-start',t('文献库'),'books')
  rows.forEach((x,i)=>on($('#material'+i,target),()=>library(x.id)))
  on($('#library-start',target),()=>library(''))
 }
 const storage=area('storage')
 storage.insertAdjacentHTML('beforeend','<h4>聊天与研究数据</h4><code>'+esc(settings.chatStoragePath)+'</code>'+note('退出 Nexo 后备份上方实际目录、默认目录旁的 workflow-data 及关联的外部文件夹。兼容密钥文件可能含明文，请勿分享。')+button('storage-open','打开默认数据目录','folder')+'<div id="restore" class="pref-block"></div>')
 on(get('storage-open'),()=>call('host.openStorage'))
 trash(get('restore'),boot.trash,reload)
 const about=area('about')
 about.insertAdjacentHTML('beforeend','<div class="pref-brand"><img src="mark.png" alt="" width="56" height="56"><div><strong>Nexo</strong>'+note(boot.version+' · Windows x64')+'</div></div>'+note('科研智能体 · 连接文献、实验与分析。')+button('pref-licenses','第三方软件声明','book')+'<pre hidden></pre>')
 on(get('pref-licenses'),async()=>{const pre=$('pre',about);if(!pre.textContent)pre.textContent=await call('host.notices');pre.hidden=!pre.hidden})
 const tabs=[...layout.querySelectorAll('[role=tab]')]
 function footer(){
  const byKey=!network.hidden&&!api.hidden
  save.hidden=appearance.hidden&&!byKey
  get('test').hidden=!byKey
 }
 function select(index,focus){
  const key=sections[index][0]
  if(key!=='network'&&!network.inert)get('cancelCloud')?.click()
  tabs.forEach((tab,i)=>{
   const active=i===index
   tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1
   area(sections[i][0]).hidden=!active
  })
  get('apply').textContent=t('保存本页')
  footer()
  if(focus)tabs[index].focus()
  if(key==='library')safe(collections)()
 }
 const list=$('nav',layout)
 function direction(){list.setAttribute('aria-orientation',getComputedStyle(list).flexDirection==='column'?'vertical':'horizontal')}
 const observer=new ResizeObserver(direction);observer.observe(list)
 p.addEventListener('close',()=>observer.disconnect(),{once:true})
 tabs.forEach((tab,i)=>{
  on(tab,()=>select(i,true))
  tab.onkeydown=e=>{
   const k={ArrowLeft:i-1,ArrowUp:i-1,ArrowRight:i+1,ArrowDown:i+1,Home:0,End:tabs.length-1}[e.key]
   if(k!==undefined){e.preventDefault();select((k+tabs.length)%tabs.length,true)}
  }
 })
 select(Math.max(0,sections.findIndex(([key])=>openAt===key)),true)
 return {refreshUsage,platform,connection(plan,managed,state){
  api.hidden=plan
  platform.update(state,managed)
  fileTools.hidden=managed
  fileTools.open=false
  get('keyArea').hidden=managed
  get('chatGPTEntry').hidden=plan
  get('accountArea').hidden=!plan
  footer()
 },provider(id,state,managed){
  const source=state.credentialSources?.[id]
  options.hidden=managed||id==='chatgpt'
  const file=state.keyFile?.configuredProviders?.includes(id)
  get('keyRemove').hidden=!file
  get('fileState').textContent=state.keyFile?.error||state.keyFile?.path||''
  get('keyMode').disabled=!!file
  get('keyMode').value=file||source==='temporary'?'temporary':'save'
  get('region').disabled=!!(state.keyFile?.configuredProviders?.includes('qwen')&&state.keyFile.qwenRegion)
  get('region').title=get('region').disabled?'当前地域由兼容密钥文件指定。':''
  $('p',options).textContent=({temporary:'当前使用临时密钥。退出后自动失效，本机原有密钥不变。',keychain:'当前密钥由 Windows 用户账户加密保护。',file:'当前优先使用兼容密钥文件。选择临时密钥可在本次运行中覆盖。'})[source]||'新密钥会按所选方式保存。'
  get('forget').textContent=source==='temporary'?t('结束临时密钥'):t('移除密钥')
 }}
}
