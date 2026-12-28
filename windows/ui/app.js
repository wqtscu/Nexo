import './research-space.js'
import {matchShortcuts,groupChats,previewRows,handoffScope,availableModels} from './workspace.js'
import {searchChats,handoff,chooseLiterature} from './workspace-actions.js'
import {settingsPanel} from './preferences.js'
import {connector,draftNotice,connectionIndicator} from './connector.js'
import {t,setLanguage,languages} from './locale.js'
import {plotMemory,localMemoryRequest} from './plot-memory.js'
import {plotGallery,templateAdvice} from './plot-gallery.js'
import {projectTools} from './projects.js'
import {desktop} from './desktop.js'
import {configureTeam,renderTeamRun} from './team.js'
import {$,esc,icon,ib,button,call,on,safe,receive,toast,modal,ask,menu,closeMenu,menuVersion} from './shell.js'
import {renderReply} from './scientific-evidence.js'
import {bindRefinement} from './refinement.js'
import {figure} from './figure.js'
import {accounts} from './accounts.js'
import {write as copyMessage} from './reply.js'
import {author} from './author.js'
import {literature} from './literature.js'
import {notebook} from './notebook.js'
import {createAttachments} from './attachments.js'
import {projectActions,contextPanel,manageFigures} from './comparison.js'
import {market,form,bindMethodFromRun,bindResultFocus,bindWorkflowComposer,addWorkflowFiles} from './market.js'

let unread=0,countPoll,countVersion=0
function showUnread(value){
 countVersion++
 unread=Number(value)||0
 for(const badge of document.querySelectorAll('.dotsUnread')){
  badge.hidden=!unread
  badge.textContent=unread>99?'99+':String(unread)
  badge.setAttribute('aria-label',unread+' 条未读动态')
 }
}
const dotBadge='<small class="dotsUnread" hidden></small>'
async function checkUnread(){
 if(document.hidden||countPoll)return
 const version=countVersion
 countPoll=call('researchSpace',{action:'dotCount'})
 try{
  const {count}=await countPoll
  if(countVersion===version)showUnread(count)
 }catch{/* The open panel reports errors. */}
 finally{countPoll=null}
}
async function dotAction(p){
 if(p.action==='openDot'){
  const id=p.id||(await call('createSession',{excludeId:lastChat})).id
  await openChat(id)
  if(!p.goal||!current(id))return {ok:true}
  const draft=state()
  if(draft.text||draft.refs.length||running.has(id)){toast('请先处理原有草稿或运行中的任务');return {ok:false}}
  draft.text=p.goal;$('#prompt').value=p.goal
  await send();return {ok:true}
 }
 const version=countVersion
 const result=await call('researchSpace',p)
 if(p.action==='dotManage')await refresh()
 if(p.action==='dotCount'&&version===countVersion)showUnread(result.count)
 if(p.action==='dots')showUnread(result.activity.filter(x=>!x.seen).length)
 return result
}
const screens={knowledge:['Dots','dots'],literature:['文献库','books',literature],notebook:['数据库','db',notebook],market:['Tools','layers',market]}
const surface=$('#surface'), panel=$('#panel'), bar=$('#bar'), rail=$('#rail')
const narrow=matchMedia('(max-width:840px)')
let lastChat=null
let boot={sessions:[],folderProjects:[]}, settings, active=null, page='chat', disposed, revision=0, folded=narrow.matches
const drafts=new Map(), running=new Map(), expanded=new Set(), longLists=new Set(), failed=new Map()
let showProjects=false,sampleRunning=false,appliedLanguage
const current=id=>page==='chat'&&active?.id===id
const state=()=>{const id=active?.id||'new';if(!drafts.has(id))drafts.set(id,{text:'',refs:[]});return drafts.get(id)}
const filesUI=createAttachments({call,toast,modal,icon,state,ensure,current,getActive:()=>active,openChat,isRunning:id=>running.has(id)})
const projectsUI=projectTools({getBoot:()=>boot,refresh,openChat,newChat,current,screen,ensure,
 canRemove:sessions=>sessions.every(({id})=>!running.has(id)&&!failed.has(id)&&!drafts.get(id)?.text&&!drafts.get(id)?.refs.length),
 removed:async ids=>{
  const selected=ids.some(current)
  for(const id of ids){drafts.delete(id);failed.delete(id)}
  await refresh();if(selected)await render(null)
 }
})
let stopOcean,oceanRevision=0
function ocean(){
 const rev=++oceanRevision
 stopOcean?.();stopOcean=null
 const root=$('.chatView.fresh')
 if(!root||!settings?.preferences?.providerSharksEnabled)return
 import('./ocean/view.js').then(({mountOcean})=>{
  if(rev===oceanRevision&&root.isConnected)stopOcean=mountOcean({root,settings,call})
 }).catch(()=>{if(rev===oceanRevision)toast('服务商状态图暂时不可用')})
}
const modelInfo=()=>settings.modelOptions.models.find(x=>x.id===settings.model)
const describe=s=>s.title||t('新聊天')
const config=()=>({call,toast,icon,openChat,projectActions,refreshWorkspace:refresh,openLiterature:id=>screen('literature',{projectId:id}),openNotebook:target=>screen('notebook',target)})
function theme(){
 const name=localStorage.getItem('theme')||'system'
 document.documentElement.dataset.theme=name==='system'?(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'):name
}
theme();matchMedia('(prefers-color-scheme:dark)').addEventListener('change',theme)
function fold(v){folded=v;rail.classList.toggle('fold',v);$('#shade').hidden=v||!narrow.matches;topbar()}
narrow.onchange=()=>fold(narrow.matches);on('#shade',()=>fold(true))
// The bounds and double-click reset follow SidebarSizing in the native client.
function initSplitter(){
 const divider=$('#splitter'),key='workspaceSidebarWidth'
 let preferred=Number(localStorage.getItem(key))||260, drag=null
 function size(width,save=false){
  const max=Math.max(220,Math.min(440,innerWidth-560))
  const px=Math.max(220,Math.min(max,Math.round(width)))
  document.documentElement.style.setProperty('--rail-width',px+'px')
  divider.setAttribute('aria-valuenow',px);divider.setAttribute('aria-valuemax',max)
  if(save){preferred=px;localStorage.setItem(key,String(px))}
 }
 divider.onpointerdown=e=>{
  if(e.button!==0||!e.isPrimary||narrow.matches)return
  drag={id:e.pointerId,x:e.clientX,width:rail.offsetWidth}
  divider.setPointerCapture(e.pointerId);divider.classList.add('drag');closeMenu()
 }
 divider.onpointermove=e=>{if(drag?.id===e.pointerId)size(drag.width+e.clientX-drag.x)}
 divider.onpointerup=e=>{if(drag?.id===e.pointerId){size(drag.width+e.clientX-drag.x,true);drag=null;divider.classList.remove('drag')}}
 divider.onlostpointercapture=()=>{drag=null;divider.classList.remove('drag');size(preferred)}
 divider.ondblclick=()=>size(260,true)
 divider.onkeydown=e=>{
  const step=e.shiftKey?32:8
  const width=({ArrowLeft:rail.offsetWidth-step,ArrowRight:rail.offsetWidth+step,Enter:260,Home:220,End:440})[e.key]
  if(typeof width==='number'){e.preventDefault();size(width,true)}
 }
 window.addEventListener('resize',()=>size(preferred));size(preferred)
}
initSplitter()
function topbar(){
 const isDots=page==='chat'&&active?.dotThread
 const follow=isDots?'<button class="btn" id="dotFollow" aria-controls="dotInspector" aria-expanded="'+!!$('#dotInspector')+'">'+icon('layers')+esc(t('跟进'))+dotBadge+'</button>':''
 const title=(isDots?'Nexo Dots':screens[page]?t(screens[page][0]):null)||active?.marketAgent?.title||(active?.messages?.length||active?.artifact?describe(active):'')
 bar.className=title?'':'empty'
 bar.innerHTML=(folded?ib('unfold','panel','显示侧栏 · Ctrl+B')+ib('quickSearch','search',t('搜索聊天')+' · Ctrl+Shift+F')+ib('fresh','new','新聊天 · Ctrl+N'):'')+
  (title?'<span class="title">'+esc(title)+'</span>':'')+'<span class="spacer"></span>'+follow+
  (title&&active&&page==='chat'&&!isDots?ib('chatOptions','dots',t('聊天选项')):'')+
  (folded?'<button class="avatar" id="quickSettings" aria-label="'+esc(t('账户与设置'))+'">'+accountInitials()+'</button>':'')
 on('#unfold',()=>fold(false));on('#fresh',()=>newChat())
 on('#quickSearch',search);on('#quickSettings',accountMenu)
 on('#chatOptions',e=>sessionMenu(active,e.currentTarget))
 on('#dotFollow',toggleFollow)
 showUnread(unread)
}
async function refresh(){
 boot=await call('bootstrap',{summaries:true,historyPageSize:80,currentLanguage:appliedLanguage});settings=boot.settings
 const language=settings.preferences?.language||'zh-Hans'
 setLanguage(language,boot.locale)
 if(language!==appliedLanguage){
  appliedLanguage=language
  if(language!=='zh-Hans'||document.documentElement.dataset.localized)await call('host.language',{language})
  document.documentElement.dataset.localized=language
 }
 document.documentElement.dataset.motion=settings.preferences?.reduceMotion?'reduced':'default'
 document.documentElement.style.setProperty('--reply-size',((settings.preferences?.textSize||13)+2)+'px')
 sidebar()
}
function accountInitials(){
 const state=settings?.chatGPT
 const name=state?.accounts?.find(a=>a.id===state.activeID&&a.connected)?.email||'N'
 return esc(name.split(/[\s.@]+/).filter(Boolean).slice(0,2).map(s=>s[0]).join('').toUpperCase())
}
function accountMenu(e){
 const provider=modelInfo()?.provider==='chatgpt'?t('ChatGPT 套餐'):modelInfo()?.title
 menu(e.currentTarget,[
  [t('设置'),()=>preferences('network'),provider,'settings'],
  [t('语言与外观'),()=>preferences('appearance'),null,'panel'],
  [t('关于 Nexo'),()=>preferences('about'),null,'book']
 ],{above:!folded})
}
function sidebar(){
 const y=$('.railList',rail)?.scrollTop||0
 const nav=(k,n,text)=>{
  const chosen=page===k||k==='knowledge'&&page==='chat'&&active?.dotThread
  return '<button class="nav '+(chosen?'chosen':'')+'" '+(chosen?'aria-current="page" ':'')+'id="go-'+k+'">'+icon(n)+esc(t(text))+(k==='knowledge'?dotBadge:'')+'</button>'
 }
 const group=(id,title,content,actions='')=>{
  const expanded=localStorage.getItem('rail-'+id)!=='closed'
  return '<div class="sectionHead"><button class="railGroup" aria-expanded="'+expanded+'" aria-controls="rail-'+id+'">'+esc(t(title))+icon('down')+'</button><span class="spacer"></span>'+actions+'</div><div id="rail-'+id+'" '+(expanded?'':'hidden')+'>'+content+'</div>'
 }
 const busy=s=>running.has(s.id)?'<span class="busyDot'+(running.get(s.id).approval?' waiting':'')+'" role="status" aria-label="'+(running.get(s.id).approval?'等待确认':'正在运行')+'"></span>':''
 const rows=boot.sessions.filter(x=>!x.dotThread&&(x.id===active?.id||!x.draft||x.pinned||x.datasetCount))
 const chats=list=>list.map(s=>'<div class="trail '+(page==='chat'&&active?.id===s.id?'chosen':'')+'"><button data-chat="'+esc(s.id)+'" title="'+esc(describe(s))+'">'+busy(s)+'<span>'+esc(describe(s))+'</span></button><button class="square" aria-label="聊天选项" data-opt="'+esc(s.id)+'">'+icon('dots')+'</button></div>').join('')
 const projects=(boot.folderProjects||[]).filter(p=>!p.archived)
 const archived=(boot.folderProjects||[]).some(p=>p.archived)
 const grouped=groupChats(rows,projects),selected=grouped.projectID(active),{recent,pinned}=grouped
 const folders=projects.filter(p=>!p.pinned),top=previewRows(folders,4,selected)
 const projectRow=p=>{
  const id=esc(p.id),children=grouped.chats.get(p.id),short=previewRows(children,5,active?.id)
  const open=expanded.has(p.id),all=longLists.has(p.id)
  return '<div class="trail projectRow '+(selected===p.id?'chosen':'')+'"><button data-expand="'+id+'" title="'+esc(p.name)+'" aria-expanded="'+open+'">'+icon(open?'down':'folder')+'<span>'+esc(p.name)+'</span></button>'+
   '<button class="square" aria-label="'+esc(t('项目操作'))+'" data-project="'+id+'">'+icon('dots')+'</button>'+
   '<button class="square" aria-label="'+esc(t('在项目中新建聊天'))+'" data-project-chat="'+id+'">'+icon('new')+'</button></div>'+
   (open?'<div class="nestedChats">'+chats(all?children:short)+(children.length>short.length?'<button class="mini" data-more="'+id+'">'+esc(t(all?'收起':'显示更多聊天'))+'</button>':'')+'</div>':'')
 }
 const pinRows=projects.filter(p=>p.pinned).map(projectRow).join('')+chats(pinned)
 const projectRows=(showProjects?folders:top).map(projectRow).join('')+
  (folders.length>top.length?button('allProjects',showProjects?t('收起'):t('全部')+' ('+folders.length+')',null,'moreProjects'):'')
 rail.innerHTML='<div class="brand"><img src="mark.png" alt="">Nexo<span class="spacer"></span>'+ib('hide','panel','收起侧栏 · Ctrl+B')+ib('go-search','search',t('搜索聊天')+' · Ctrl+Shift+F')+'</div>'+
  nav('new','new','新聊天')+Object.entries(screens).map(([k,[t,n]])=>nav(k,n,t)).join('')+
  '<div class="railList">'+(pinRows?group('pins','置顶聊天',pinRows):'')+
  group('projects','项目文件夹',projectRows,(archived?ib('archivedProjects','archive','已归档的项目'):'')+ib('folderAdd','plus',t('添加项目')))+
  '<div class="sectionHead">'+esc(t('最近聊天'))+'</div>'+(recent.length?chats(recent):'<p class="subtle" style="padding:6px 11px">'+esc(t('开始研究后，对话会保存在这里。'))+'</p>')+
  '</div><button class="foot" id="settings"><span class="avatar" aria-hidden="true">'+accountInitials()+'</span>'+esc(t('账户与设置'))+'<span class="spacer"></span>'+icon('settings')+'</button>'
 connectionIndicator()
 showUnread(unread)
 $('.railList',rail).scrollTop=y
 for(const btn of rail.querySelectorAll('.railGroup'))on(btn,()=>{
  const id=btn.getAttribute('aria-controls'),target=document.getElementById(id)
  target.hidden=!target.hidden;btn.setAttribute('aria-expanded',String(!target.hidden));localStorage.setItem(id,target.hidden?'closed':'open')
 })
 on('#hide',()=>fold(true));on('#go-new',()=>newChat());on('#go-search',search);on('#settings',accountMenu)
 for(const name of Object.keys(screens))on('#go-'+name,()=>screen(name))
 for(const el of rail.querySelectorAll('[data-chat]'))on(el,()=>openChat(el.dataset.chat))
 for(const el of rail.querySelectorAll('[data-opt]'))on(el,()=>sessionMenu(boot.sessions.find(s=>s.id===el.dataset.opt),el))
 on('#allProjects',()=>{showProjects=!showProjects;sidebar()})
 for(const [key,items] of [['expand',expanded],['more',longLists]]){
  for(const el of rail.querySelectorAll('[data-'+key+']'))on(el,()=>{
   const id=el.dataset[key]
   if(!items.delete(id))items.add(id)
   sidebar()
   rail.querySelector('[data-'+key+'="'+CSS.escape(id)+'"]')?.focus({preventScroll:true})
  })
 }
 for(const el of rail.querySelectorAll('[data-project]'))on(el,()=>projectsUI.projectPanel(el.dataset.project))
 for(const el of rail.querySelectorAll('[data-project-chat]'))on(el,()=>newChat(el.dataset.projectChat))
 on('#archivedProjects',projectsUI.showArchived)
 on('#folderAdd',e=>menu(e.currentTarget,[
  [t('新建项目'),()=>ask(t('新建项目'),t('项目名称'),async name=>{
   const result=await call('notebookProjectCreate',{name})
   await refresh();await newChat(result.id)
  }),null,'new'],
  [t('关联项目文件夹'),addFolder,null,'folder'],
  ...(archived?[[t('恢复归档项目'),projectsUI.showArchived,null,'archive']]:[])
 ]))
}
async function addFolder(){
 const r=await call('projectOpen')
 if(!r.canceled){await refresh();if(r.session?.id)await openChat(r.session.id);else if(r.projectId)await newChat(r.projectId)}
}
function sessionMenu(s,el){
 menu(el,[
  [s.pinned?t('取消置顶'):'置顶聊天',async()=>{await call('pinSession',{id:s.id,pinned:!s.pinned});if(current(s.id))active=await call('sessionGet',{id:s.id});await refresh()},null,'pin'],
  [t('重命名'),()=>ask('重命名聊天','标题',async title=>{await call('renameSession',{id:s.id,title});await refresh();if(current(s.id)){active.title=title;topbar()}},describe(s)),null,'new'],
  ['移动到项目…',()=>projectsUI.move(s),null,'folder'],
  ['聊天上下文',()=>contextPanel(s.id),null,'db'],
  ['管理图形与回收站',()=>manageFigures(s.id,openChat),null,'chart'],
  ['清空消息',()=>{
   const p=modal('清空消息','<p>将清除「'+esc(describe(s))+'」的消息、上下文摘要和任务进度。图形与数据仍保留。此操作无法撤销。</p><button class="btn danger" id="clearMessages">确认清空</button>')
   on('#clearMessages',async()=>{await call('clearMessages',{id:s.id,confirmed:true});p.close();if(current(s.id))await openChat(s.id);else await refresh()})
  },null,'trash'],
  ['移到回收站',async()=>{await call('deleteSession',{id:s.id});drafts.delete(s.id);failed.delete(s.id);if(current(s.id))await newChat();await refresh();toast('可在设置中恢复聊天')},null,'trash']
 ])
}
function search(){searchChats(boot.sessions,openChat)}
function begin(name,s){
 ++oceanRevision;stopOcean?.();stopOcean=null
 if(page==='chat'&&name!=='chat')lastChat=active?.id||null
 if(s?.researchProjectId&&s.id!==active?.id)expanded.add(s.researchProjectId)
 // Repainting a running Dots reply must not discard an unfinished research note.
 const keep=name==='chat'&&s?.dotThread&&current(s.id)&&$('#dotInspector')
 if(!keep)closeInspector()
 disposed?.();disposed=null;page=name;active=s;revision++
 for(const child of Array.from(surface.children))if(child!==keep)child.remove()
 closeMenu()
 sidebar();topbar()
 return revision
}
async function mount(fn,args,generation){
 const cleanup=await fn(args)
 if(typeof cleanup!=='function')return
 if(revision===generation){const before=disposed;disposed=()=>{try{cleanup()}finally{before?.()}}}else cleanup()
}
async function composeTool(prompt='帮我创建一个工具，'){
 if(page!=='chat')await returnChat()
 if(running.has(active?.id))return toast('请先完成当前任务。')
 closeInspector()
 const input=$('#prompt')
 if(!input)return
 if(!input.value.startsWith(prompt))input.value=prompt+input.value
 state().text=input.value;size();progress(active?.id);input.focus()
}
let closeInspector=()=>{}
async function toggleFollow(){
 if(page!=='chat'||!active?.dotThread)return
 if($('#dotInspector')){closeInspector();return}
 const side=document.createElement('aside')
 side.id='dotInspector';side.className='chatInspector';side.setAttribute('aria-label','研究跟进')
 side.innerHTML='<header><strong>'+esc(t('跟进'))+'</strong>'+ib('closeFollow','close','收起跟进')+'</header><div class="inspectorBody"></div>'
 surface.append(side)
 $('#dotFollow').setAttribute('aria-expanded','true')
 let cleanup
 const close=()=>{
  if(closeInspector===close)closeInspector=()=>{}
  if(!side.isConnected)return
  side.remove();cleanup?.()
  $('#dotFollow')?.setAttribute('aria-expanded','false')
 }
 closeInspector=close
 const dismiss=()=>{close();$('#dotFollow')?.focus()}
 on('#closeFollow',dismiss)
 side.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.isComposing&&!e.defaultPrevented)dismiss()})
 $('#closeFollow').focus()
 try{
  cleanup=await globalThis.mountNexoSpace($('.inspectorBody',side),dotAction)
  if(!side.isConnected)cleanup?.()
 }catch(error){close();throw error}
}
async function screen(name,initialFilter='all'){
 if(name==='knowledge'){
  if(page==='chat'&&active?.dotThread){$('#prompt')?.focus();return}
  const gen=revision,request=++chatLoad
  const thread=await dotAction({action:'dotThread'})
  if(gen===revision&&request===chatLoad)await openChat(thread.id)
  return
 }
 const gen=begin(name,name==='market'&&page==='chat'?active:null),root=document.createElement('div')
 Object.assign(root.style,{width:'100%',height:'100%',minWidth:'0'});surface.append(root)
 const extras=name==='market'?{composeTool,ensure:async()=>{
  if(active)return active
  if(lastChat&&boot.sessions.some(s=>s.id===lastChat))return call('sessionGet',{id:lastChat})
  return ensure()
 }}:{}
 try{await mount(screens[name][2],{...config(),root,initialFilter,...extras},gen)}
 catch(e){if(gen===revision){root.textContent=e.message;toast(e.message)}}
}
async function newChat(projectId){
 if(projectId){expanded.add(projectId);const s=await call('createSession',{projectId});await refresh();return render(s)}
 drafts.delete('new');return render(null)
}
// A late refresh (e.g. after restoring a figure) must not replace the chat
// the user chose while that request was still loading.
let chatLoad=0
async function openChat(id,messageId){
 const gen=revision,request=++chatLoad
 const s=await call('sessionGet',{id,aroundMessageId:messageId})
 if(gen!==revision||request!==chatLoad)return
 await refresh()
 if(gen!==revision||request!==chatLoad)return
 await render(s)
 if(request!==chatLoad||!current(id)||!messageId||typeof messageId!=='string')return
 const row=$('[data-message="'+CSS.escape(messageId)+'"]',surface)
 if(!row){toast('未找到该条原始消息');return}
 const details=row.closest('details')
 if(details)details.open=true
 row.classList.add('linkedResult');row.tabIndex=-1
 row.focus({preventScroll:true});row.scrollIntoView({block:'center'})
 setTimeout(()=>row.classList.remove('linkedResult'),4200)
}
async function ensure(){
 if(active)return active
 const gen=revision,s=await call('createSession',{})
 if(gen!==revision)throw Error('已切换聊天，请重新操作。')
 if(!drafts.has(s.id))drafts.set(s.id,state())
 drafts.delete('new');active=s;await refresh();topbar();return s
}
async function memories(){
 if(page!=='chat')await returnChat()
 return plotMemory({getSession:()=>active,getSettings:()=>settings,ensure,
  accept:async s=>{if(current(s.id))active=s;await refresh()}})
}
function preferences(openAt){
 const models=settings.modelOptions.models.filter(x=>x.provider!=='chatgpt')
 const providers=settings.modelOptions.providers.filter(x=>x.id==='chatgpt'||models.some(m=>m.provider===x.id))
 const connections=providers.map(x=>({id:x.id,title:x.id==='chatgpt'?t('ChatGPT 套餐'):t('%@ · 自有 Key').replace('%@',x.title)}))
 const service=settings.commercial
 if(service?.managedAvailable||service?.channel==='managed')connections.splice(1,0,{id:'managed',title:t('Nexo 平台 API')})
 const provider=settings.chatGPT?.waiting?'chatgpt':service?.channel==='managed'?'managed':modelInfo()?.provider
 const modes=[{id:'offline',title:t('严格离线')},{id:'literature',title:t('仅文献联网')},{id:'cloud',title:t('云端模型与文献联网')}]
 const select=(list,id)=>list.map(x=>'<option value="'+esc(x.id)+'" '+(x.id===id?'selected':'')+'>'+esc(x.title)+'</option>').join('')
 const p=modal(t('设置'),'<label class="group">'+esc(t('界面语言'))+'<select class="field" id="language">'+select(languages,settings.preferences.language)+'</select></label><label class="group">'+esc(t('外观'))+'<select class="field" id="theme">'+select([{id:'system',title:t('跟随系统')},{id:'light',title:t('浅色')},{id:'dark',title:t('深色')}],localStorage.getItem('theme')||'system')+'</select></label>'+
  '<details class="display-settings"><summary>'+esc(t('聊天与显示选项'))+'</summary>'+
  '<label class="group">'+esc(t('发送方式'))+'<select class="field" id="sendMode">'+select([{id:'enter',title:t('Enter 发送，Shift+Enter 换行')},{id:'ctrlEnter',title:t('Ctrl+Enter 发送，Enter 换行')}],settings.preferences.sendMode)+'</select></label>'+
  '<label class="group">'+esc(t('聊天字号'))+'<select class="field" id="fontSize">'+select([13,14,15,16].map(id=>({id,title:(id+2)+" px"})),settings.preferences.textSize)+'</select></label>'+
  '<label><input type="checkbox" id="sharks">'+esc(t('在空白聊天中显示服务商网络鲨鱼'))+'</label><div id="oceanLegend"></div>'+
  '<p class="meta">'+esc(t('本地模式下不探测。启用模型联网后，每分钟检查五家服务商的网络连接，不携带对话或密钥。连接状态不能说明模型权限或余额。'))+'</p>'+
  '<label><input type="checkbox" id="reduceMotion">'+esc(t('减少动态效果'))+'</label></details>'+
  '<label class="group">'+esc(t('联网策略'))+'<select id="networkPolicy" class="field">'+select(modes)+'</select></label><div id="policyNotice"></div>'+
  '<label class="group">'+esc(t('模型连接方式'))+'<select id="modelConnection" class="field">'+select(connections,provider)+'</select></label>'+
  button('chatGPTEntry',t('使用 ChatGPT 登录'),null,'pref-link')+
  '<label class="group">'+esc(t('对话模型'))+'<select id="model" class="field"></select></label>'+
  '<label class="group">'+esc(t('推理强度'))+'<select id="effort" class="field"></select></label>'+
  '<label class="group" id="keyArea">'+esc('API Key')+'<input type="password" class="field" id="key" autocomplete="off" spellcheck="false"></label>'+
  '<div id="keyOptions"></div><label class="group" id="regionRow">'+esc(t('千问地域'))+'<select class="field" id="region">'+select([{id:'cn',title:t('中国内地')},{id:'intl',title:t('国际')}],settings.qwenRegion||'cn')+'</select></label>'+
  '<div class="actions" id="pref-save">'+button('apply',t('保存设置'),null,'primary')+button('test',t('保存并测试连接'))+button('forget',t('移除密钥'),null,'danger')+'</div>'+
  '<div class="group">'+button('plotMemorySettings',t('绘图记忆与 Skills'),'chart')+'</div>'+
  '<details class="display-settings" id="mc-panel"><summary>连接 Codex</summary><section></section></details>'+
  '<div id="accountArea"></div>')
 const ui=settingsPanel({p,openAt,boot,settings,session:page==='chat'?active:null,
   reload:async()=>{await refresh();return boot},
   setMode:async(id,mode)=>{
    if(!current(id))throw Error('请重新打开该聊天')
    const updated=await call('agentPermission',{id,mode})
    if(current(id)){active=updated;permissionLabel()}
   },
   tools:{folders:projectsUI.grants,team:async()=>{await ensure();return team()},plotExamples,dataPicker},
   openChatTools:async action=>{p.close();await returnChat();await action()},
   library:projectId=>{p.close();return screen('literature',{projectId,openMaterials:true})}
 })
 on('#plotMemorySettings',()=>{p.close();return memories()})
 const pick=$('#model'),selected=()=>models.find(x=>x.id===pick.value)
 const display=$('#oceanLegend',p).closest('details'),legend=$('#oceanLegend',p)
 let releaseLegend,loading=false
 display.ontoggle=async()=>{
  if(!display.open||loading||releaseLegend)return
  loading=true
  try{
   const {mountLegend}=await import('./ocean/view.js')
   if(p.open&&legend.isConnected)releaseLegend=mountLegend(legend)
  }catch(e){if(legend.isConnected)legend.textContent='当前环境无法预览图例。'}
  finally{loading=false}
 }
 p.addEventListener('close',()=>releaseLegend?.(),{once:true})
 $('#sharks').checked=!!settings.preferences.providerSharksEnabled
 $('#reduceMotion').checked=!!settings.preferences.reduceMotion
 $('#theme').onchange=e=>{localStorage.setItem('theme',e.target.value);theme()}
 pick.onchange=()=>{
  const m=selected(),managed=connection.value==='managed'
  if(!m)return
  const exists=settings.configuredProviders.includes(m.provider)
  ui.provider(m.provider,settings,managed)
  $('#key').value='';$('#key').placeholder=exists?t('已保存，留空保留当前密钥'):t('请输入密钥')
  $('#forget').hidden=managed||!exists||settings.credentialSources?.[m.provider]==='file';$('#regionRow').hidden=managed||m.provider!=='qwen'
  $('#effort').innerHTML=select(m.efforts.map(id=>({id,title:({none:'默认',low:'低',medium:'中',high:'高',max:'最高'})[id]||id})),settings.reasoningEffort)
 }
 const connection=$('#modelConnection',p)
 connection.onchange=()=>{
  const plan=connection.value==='chatgpt',managed=connection.value==='managed'
  ui.connection(plan,managed,settings)
  $('#key',p).value=''
  pick.innerHTML=select(models.filter(m=>managed?service.modelIDs.includes(m.id)&&!m.unavailable:m.provider===connection.value),settings.model)
  if(!plan)pick.onchange()
 }
 on('#chatGPTEntry',()=>{connection.value='chatgpt';connection.onchange();connection.focus()},p)
 connection.onchange()
 let saving=false
 const save=async test=>{
  if(saving)return
  const appearance=!$('#prefs-appearance',p).hidden,m=selected()
  if(!appearance&&(!m||connection.value==='chatgpt'))return
  const managed=connection.value==='managed',cloud=settings.networkMode==='cloud'
  const key=managed?'':$('#key').value.trim()
  const effort=$('#effort').value,region=$('#region').disabled?null:$('#region').value
  const keep=[...p.querySelectorAll('input:not(:disabled),select:not(:disabled),button:not(:disabled)')]
  saving=true;keep.forEach(c=>c.disabled=true)
  let savedKey=false
  try{
   if(appearance){
    const patch={language:$('#language').value,theme:$('#theme').value,sendMode:$('#sendMode').value,textSize:Number($('#fontSize').value),providerSharksEnabled:$('#sharks').checked,reduceMotion:$('#reduceMotion').checked}
    await call('preferencesSave',{patch})
   }else{
    if(test&&!cloud)throw Error(t('请先启用云端模型联网'))
    const channel=managed?'managed':'byok'
    if(managed&&!settings.commercial.connected)throw Error(t('请先连接 Nexo 账户'))
    if(channel!==(settings.commercial?.channel||'byok')&&!confirm(t(managed?
      '后续模型请求将通过 Nexo 平台发送。继续？':'后续模型请求将使用自有 API Key。继续？')))return
    if(key){
     await call('host.apiKey',{provider:m.provider,key,mode:$('#keyMode').value})
     savedKey=true
     if(pick.isConnected)$('#key').value=''
    }
    if(channel!==(settings.commercial?.channel||'byok'))
     await call('commercialSetChannel',{channel,model:m.id,confirmed:true})
    await call('settingsSave',{model:m.id,reasoningEffort:effort,
     ...(!managed&&m.provider==='qwen'&&region?{qwenRegion:region}:{})})
   }
   await refresh();topbar();localizeChat();ocean()
   if(page==='literature')window.dispatchEvent(new Event('nexo:paper-settings'))
   if(page==='chat')updateModel()
   if(test){
    if(pick.isConnected)pick.onchange()
    try{await call('settingsTest')}catch(e){toast('设置已保存，连接测试失败。'+e.message);return}
    finally{if(pick.isConnected)ui.refreshUsage()}
   }
   if(pick.isConnected){p.close();toast(test?'模型连接成功':t('设置已保存'))}
  }catch(e){
   if(savedKey){
    await refresh()
    if(pick.isConnected)pick.onchange()
    throw Error('密钥已更新，其他设置保存失败。'+e.message)
   }
   throw e
  }finally{saving=false;keep.forEach(c=>c.disabled=false)}
 }
 on('#apply',()=>save(false));on('#test',()=>save(true))
 on('#forget',async()=>{
  const provider=selected().provider,temporary=settings.credentialSources?.[provider]==='temporary'
  if(!confirm(temporary?'结束临时密钥并恢复本机原有配置？':'要移除当前服务商在这台电脑上保存的密钥吗？'))return
  await call('host.apiKey',temporary?{provider,mode:'restore'}:{provider,key:''})
  await refresh();ocean();if(p.open&&pick.isConnected)pick.onchange()
 })
 connector($('#mc-panel',p))
 const acceptSettings=accounts(p,settings,{
  busy:()=>saving||running.size>0,
  changed:next=>{
   const modeChanged=settings.networkMode!==next.networkMode||settings.literatureOnline!==next.literatureOnline
   settings=boot.settings=next
   if(p.open)ui.platform.update(next,connection.value==='managed')
   sidebar();topbar()
   if(modeChanged)ocean()
   if(page==='literature'&&modeChanged)window.dispatchEvent(new Event('nexo:paper-settings'))
   if(page==='chat')updateModel()
  }
 })
 async function credentialAction(id){
  if(saving||running.size)throw Error(t('任务进行中。可浏览设置，完成或停止任务后再修改。'))
  const managed=connection.value==='managed'
  if(managed!==id.startsWith('platform')||connection.value==='chatgpt')return
  saving=true
  const network=$('#prefs-network',p),footer=$('#pref-save',p)
  network.inert=footer.inert=true
  try{
   if(id==='platformRefresh'){
    const report=await call('commercialStatus',{confirmed:true})
    if(p.open)ui.platform.report(settings,report)
    return
   }
   if(managed){
    const remove=id==='platformDisconnect',key=$('#platformToken',p).value.trim()
    if(remove&&!confirm(t('断开平台账户并移除本机平台凭证？')))return
    if(!remove&&!key)throw Error(t('请填写平台凭证'))
    await call('host.managed',{operation:remove?'disconnect':'connect',key:remove?'':key})
    if(p.open){$('#platformToken',p).value='';$('#platformUsage',p).replaceChildren()}
   }else{
    const operation={keyOpen:'open',keyReload:'reload',keyWrite:'save',keyRemove:'save'}[id]
    const key=id==='keyWrite'?$('#key',p).value.trim():''
    if(id==='keyWrite'&&!key)throw Error(t('请输入密钥'))
    const args=operation==='save'?{provider:selected().provider,key,qwenRegion:$('#region',p).value}:{}
    if(!await call('host.modelKeyFile',{operation,...args}))return
   }
   acceptSettings(await call('settingsGet'))
   if(p.open&&pick.isConnected)pick.onchange()
  }finally{network.inert=footer.inert=false;saving=false}
 }
 for(const id of ['platformConnect','platformRefresh','platformDisconnect','keyOpen','keyReload','keyWrite','keyRemove'])
  on('#'+id,()=>credentialAction(id),p)
 p.addEventListener('close',()=>{for(const field of p.querySelectorAll('input[type=password]'))field.value=''},{once:true})
}
function composerStatus(){
 const input=$('#prompt'),notices=$('#composerStatus')
 if(!input||!notices||page!=='chat'||!settings)return
 const draft=state(),id=active?.id,job=running.get(id)
 const context=draft.refs.length||active?.projectRootId||active?.datasets?.length||active?.figures?.some(f=>f.hasArtifact)
 const heading=$('.chatView.fresh h1')
 if(heading)heading.textContent=active?.dotThread?'Nexo Dots':t(context?'继续你的研究':'想研究什么？')
 input.placeholder=t(job?'补充本轮任务…':active?.workflowArtifactFocus?'描述对结果的修改…':active?.dotThread?'想跟进什么？':
  active?.marketAgent?'描述任务…':draft.refs.some(r=>r.kind==='table'||r.kind==='dataset'||r.kind==='data')?'想用这份数据验证什么？':'描述任务，输入 / 选择操作，@ 引用数据')
 const model=modelInfo(),offline=settings.networkMode!=='cloud'
 const connected=!offline&&model&&!model.unavailable&&(settings.commercial?.channel==='managed'?
  settings.commercial.connected&&settings.commercial.modelIDs.includes(model.id):settings.configuredProviders?.includes(model.provider))
 const canResume=active?.agentRun?.canResume&&!job&&!active.pendingApproval&&!active.marketAgent&&!active.workflowArtifactFocus&&
  !active.teamConfig?.enabled&&active.focusMode!=='chart'
 const resumeOK=connected&&!draft.text&&!draft.refs.length&&!draft.editing&&!filesUI.busy(draft)&&!sampleRunning
 const recovery=!job&&failed.has(id)
 const notice=offline?(settings.literatureOnline?'仅文献联网 · 可编辑草稿':'离线模式 · 可编辑草稿'):
  model?.provider==='chatgpt'?'登录 ChatGPT 后可发送':'连接模型后即可发送'
 const needsVision=(active?.readFigure||draft.refs.some(r=>r.kind==='image'))&&model?.vision===false
 const needSettings=!job&&!connected&&!active?.teamConfig?.enabled&&!active?.marketAgent&&!active?.workflowArtifactFocus
 const info=(label,actions)=>'<div class="composerInfo"><span>'+esc(t(label))+'</span><span class="spacer"></span>'+actions+'</div>'
 const contents=(needSettings?info(notice,button('configureModel',t('模型设置'))):needsVision&&!job?info(t('%@ 不支持读图').replace('%@',model.title),button('visionModel',t('选择读图模型'))):'')+
  (canResume||recovery?info(canResume?'上次任务未完成':'上次发送未完成',
    (recovery?button('recoverPrompt',t('找回指令与附件')):'')+(canResume?button('resumeTask',t('继续执行')):'')):'')+
  (active?.literatureProjectId?'<button class="mini" id="boundPapers">'+icon('books')+esc(active.literatureProjectName||t('文献集合'))+'</button>':'')
 if(notices.dataset.view!==contents){
  notices.innerHTML=contents;notices.dataset.view=contents
  on('#configureModel',()=>preferences('network'))
  on('#visionModel',e=>chooseModel(e.currentTarget))
  on('#boundPapers',bindPapers)
  on('#resumeTask',async()=>{if(!current(id)||state().refs.length||state().text||running.has(id)||filesUI.busy(state()))return
   state().text=input.value='继续';await send()})
  on('#recoverPrompt',async()=>{
   if(!current(id)||!failed.has(id)||state().editing||filesUI.busy(state())||running.has(id))return
   const earlier=failed.get(id),refs=[...new Map([...earlier.refs,...state().refs].map(r=>[r.id,r])).values()]
   if(refs.length>12||refs.filter(r=>r.kind==='image').length>8)throw Error(t('请先处理当前草稿或附件'))
   const text=[earlier.text,state().text].filter(Boolean).join('\n')
   failed.delete(id);drafts.set(id,{text,refs});await render(active)
  })
 }
 if($('#resumeTask'))$('#resumeTask').disabled=!resumeOK
}
async function bindPapers(){
 const session=await ensure()
 const valid=()=>current(session.id)&&!running.has(session.id)
 if(valid())await chooseLiterature(session,valid,next=>render(next),()=>screen('literature'))
}
async function openHandoff(){
 const session=await ensure(),draft=state(),original=draft.text,ids=draft.refs.map(x=>x.id),scope=handoffScope(session,boot.folderProjects)
 const valid=()=>current(session.id)&&active===session&&!session.dotThread&&!session.marketAgent&&!session.workflowArtifactFocus&&
  session.focusMode!=='chart'&&!session.pendingApproval&&!running.has(session.id)&&!draft.editing&&!filesUI.busy(draft)&&
  draft===state()&&draft.text===original&&ids.length===draft.refs.length&&ids.every((id,i)=>id===draft.refs[i].id)&&
  session.researchProjectId===scope.id&&handoffScope(session,boot.folderProjects).name===scope.name
 if(!valid())throw Error(t('聊天或草稿已变更，请重新打开研究交接。'))
 handoff({scope,draft:original,valid,place:text=>{
  const input=$('#prompt');input.value=text;input.dispatchEvent(new Event('input'));input.focus()
 }})
}
function allowExample(){
 return !sampleRunning&&!active?.messages?.length&&!active?.marketAgent&&!active?.projectRootId&&!active?.dotThread&&!active?.datasets?.length&&
  !active?.artifact&&!state().text&&!state().refs.length&&!running.size&&!filesUI.busy(state())
}
async function sampleComparison(){
 if(!allowExample())return
 const gen=revision,draft=state(),input=$('#prompt')
 sampleRunning=true;input.setAttribute('aria-busy','true');toast(t('正在处理…'))
 try{
  const result=await call('marketStartComparisonExample')
  if(gen===revision&&state()===draft&&!draft.text&&!draft.refs.length)await openChat(result.id)
  else await refresh()
 }finally{sampleRunning=false;input.removeAttribute('aria-busy')}
}
function attachWorkflow(){return addWorkflowFiles({state,filesUI,ensure,current,running})}
function localizeChat(){
 if(page!=='chat'||!$('#prompt'))return
 const input=$('#prompt')
 input.setAttribute('aria-label',t('消息'));composerStatus()
 for(const [id,label] of [['meeting','组会简报'],['topic','记录研究问题'],['samples','试用论文数据'],['papers','核对文献'],['createTool','创建分析工具'],['latest','回到最新']]){
  const node=document.getElementById(id)
  if(node?.lastChild?.nodeType===3)node.lastChild.data=t(label)
 }
 $('#attach').title=t('添加数据和引用');$('#attach').setAttribute('aria-label',$('#attach').title)
 if($('#dictate')){$('#dictate').title=t('本地语音输入');$('#dictate').setAttribute('aria-label',$('#dictate').title)}
 if($('#perm'))permissionLabel()
 if($('#send'))progress(active?.id)
}
function updateModel(){
 if(!$('#modelPick'))return
 composerStatus()
 $('#modelPick').hidden=!!active?.teamConfig?.enabled
 $('#modelPick').disabled=!!running.size
 const selected=modelInfo(),effort=settings.modelOptions.efforts?.find(e=>e.id===settings.reasoningEffort)
 $('#modelPick').innerHTML='<span class="cut">'+esc(selected?.title||t('选择模型'))+'</span>'+icon('down')
 $('#modelPick').title=[selected?.title,selected?.efforts?.length>1&&t(effort?.title||settings.reasoningEffort)].filter(Boolean).join(' · ')
}
async function chooseModel(el){
 if(running.size)return
 const selected=modelInfo(),efforts=selected?.efforts||[]
 const vision=active?.readFigure||state().refs.some(r=>r.kind==='image')
 const save=async patch=>{
  if(running.size||!el.isConnected)return
  settings=boot.settings=await call('settingsSave',patch)
  sidebar();updateModel()
 }
 const options=availableModels(settings,vision).map(m=>[m.title,()=>save({model:m.id}),m.detail,m.id===settings.model?'check':null])
 if(efforts.length>1)for(const e of settings.modelOptions.efforts||[]){
  if(efforts.includes(e.id))options.push([t('推理强度')+' · '+t(e.title),()=>save({reasoningEffort:e.id}),null,e.id===settings.reasoningEffort?'check':null])
 }
 if(active)options.push([t('聊天上下文'),()=>contextPanel(active.id),null,'db'])
 options.push([t('模型与连接…'),()=>preferences('network'),null,'settings'])
 menu(el,options,{above:true})
}
function progress(id){
 if(!current(id))return
 composerStatus()
 const job=running.get(id),out=$('.live')
 if(out)out.textContent=job?.approval?'':(job?.status||'').split('\n')[0].slice(0,90)
 const send=$('#send')
 if(send){
  const stop=job&&!$('#prompt').value.trim()
  send.title=stop?'停止运行':job?'补充指令':t('发送');send.setAttribute('aria-label',send.title)
  send.innerHTML=icon(stop?'stop':'up');send.disabled=!job&&!$('#prompt').value.trim()
 }
}
function approval(id,a){
 if(!current(id))return
 const host=$('#approval');if(!host)return
 host.replaceChildren();if(!a)return
 const box=document.createElement('section');box.className='check'
 box.innerHTML='<strong>'+esc(a.title)+'</strong><p>'+esc(a.detail)+'</p><p class="subtle">'+esc(a.scope)+'</p>'+(a.code?'<pre>'+esc(a.code)+'</pre>':'')+'<div class="actions">'+button('yes','仅允许这次',null,'primary')+button('no','拒绝')+'</div>'
 host.append(box)
 for(const [sel,decision] of [['#yes','allow_once'],['#no','deny']])on(sel,async()=>{
  if(!current(id)||!box.isConnected)return
  const buttons=box.querySelectorAll('button')
  for(const b of buttons)b.disabled=true
  try{await call('agentApproval',{id,requestId:a.id,runId:a.runId,decision});box.remove()}
  finally{for(const b of buttons)b.disabled=false}
 },box)
 scrollEnd()
}
function updateLatest(){
 const scroll=$('.chatView .scroll'),button=$('#latest')
 if(scroll&&button)button.hidden=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<70
}
function scrollEnd(){const scroll=$('.chatView .scroll');if(scroll)scroll.scrollTop=scroll.scrollHeight;updateLatest()}
receive((name,event)=>{
 if(name==='studio:notebook-updated')return draftNotice(event,target=>screen('notebook',target))
 if(name==='desktop:command')return desktopCommand(event.action)
 const {id}=event,job=running.get(id)
 if(name==='studio:approval'){
  if(job){job.approval=event.approval;sidebar()}
  if(!current(id)&&event.approval)toast('有一项研究任务在等待确认')
  return approval(id,event.approval)
 }
 if(!job)return
 if(name==='studio:stream'||name==='studio:session')return
 if(name==='studio:progress')job.status=event.text
 if(current(id)){
  const sc=$('.scroll'),bottom=sc&&sc.scrollHeight-sc.scrollTop-sc.clientHeight<70
  if(name==='studio:message'&&event.message)appendMessage(event.message,id)
  progress(id);if(bottom)scrollEnd();else updateLatest()
 }
})
async function archive(params,title,afterSave){
 const dest=await call('marketResultDestinations',params)
 const p=modal('保存到实验记录','<label class="group">数据库<select class="field" id="dest">'+
  (dest.fixedProject?'':'<option value="">新建数据库</option>')+dest.projects.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.title)+'</option>').join('')+
  '</select></label><label class="group" id="dbnew">数据库名称<input class="field" id="dbTitle" maxlength="150" value="研究结果"></label>'+
  '<label class="group" id="targetRow" hidden>记录<select class="field" id="target"></select></label><label class="group" id="newrecord">新记录名称<input id="recordName" maxlength="200" class="field" value="'+esc(title)+'"></label>'+button('store','保存到数据库',null,'primary'))
 const select=$('#dest'),record=$('#target')
 let records=[]
 record.onchange=()=>$('#newrecord').hidden=!!record.value
 select.onchange=safe(async()=>{
  const project_id=select.value
  $('#dbnew').hidden=!!project_id;$('#targetRow').hidden=!project_id;$('#store').disabled=true
  try{
   const targets=project_id?await call('marketResultDestinations',{...params,project_id}):{records:[]}
   if(project_id!==select.value||!p.open)return
   records=targets.records
   record.innerHTML='<option value="">新建实验记录</option>'+records.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.title)+'</option>').join('')
   record.value=targets.suggestedRecord||'';record.onchange()
  }finally{if(p.open&&$('#store'))$('#store').disabled=false}
 })
 select.value=dest.projectId||'';await select.onchange()
 on('#store',async()=>{
  const existing=records.find(x=>x.id===record.value)
  const args={...params,...(select.value?{project_id:select.value}:{newProjectName:$('#dbTitle').value.trim()}),
   ...(existing?{record_id:existing.id,expected_revision:existing.revision}:{newRecordName:$('#recordName').value.trim()})}
  $('#store').disabled=true
  try{const saved=await call('marketSaveResultToRecord',args);if(p.open&&select.isConnected)p.close();afterSave(saved.savedRecord);toast('已保存到实验记录');await refresh()}
  finally{if($('#store'))$('#store').disabled=false}
 })
}
const valueText=v=>typeof v==='number'?String(Number(v.toPrecision(10))):typeof v==='object'?JSON.stringify(v):String(v??'—')
async function plotExamples(){
 const target=page==='chat'&&active?.artifact&&!active.marketAgent&&!running.has(active.id)?active:null
 const items=await call('researchCatalog')
 const p=modal(t('绘图示例'),'<input class="field" id="plotQuery" aria-label="筛选图型" placeholder="搜索图型、领域或数据"><div class="actions">'+button('plotGallery',t('浏览图形模板'),'layers')+button('plotAdvice','AI 推荐图形','chart')+'</div><div class="group" id="plotList"></div>')
 on('#plotAdvice',()=>{
  const s=page==='chat'&&active?.datasets?.length?active:null
  if(s&&(running.has(s.id)||s.pendingApproval||s.marketAgent||s.agentPermission==='read_only'||s.workflowArtifactFocus))throw Error('请先进入空闲、可编辑的普通聊天。')
  templateAdvice(s,async params=>{
   if(s&&(!current(s.id)||running.has(s.id)))throw Error('当前聊天已变化，请重新选择。')
   const next=s||await call('createSession',{excludeId:active?.id})
   running.set(next.id,{status:'正在应用模板…',text:params.text})
   try{await render(next);await call('applyTemplateRecommendation',{id:next.id,...params})}
   finally{running.delete(next.id);if(current(next.id))await openChat(next.id);else await refresh()}
  },plotExamples)
 })
 on('#plotGallery',()=>plotGallery(boot.catalog.items,async item=>{
  const s=await call('createSession',{excludeId:active?.id})
  const text='正在绘制示例 · '+item.journal+' '+item.year
  running.set(s.id,{status:text,text});await render(s)
  try{await call('selectTemplate',{id:s.id,cardId:item.id})}
  finally{running.delete(s.id);if(current(s.id))await openChat(s.id);else await refresh()}
 },plotExamples))
 const input=$('#plotQuery');input.focus()
 let append
 if(target&&current(target.id)){
  const label=document.createElement('label')
  append=document.createElement('input');append.id='plotAppend';append.type='checkbox'
  label.className='actions'
  label.append(append,'将公开示例数据和新图添加到当前聊天，用于组图')
  input.before(label)
 }
 input.oninput=()=>{
  const list=$('#plotList');list.replaceChildren()
  for(const item of items.filter(x=>[x.title,x.category_label,x.description,x.dataset_label].join(' ').toLowerCase().includes(input.value.trim().toLowerCase()))){
   const b=document.createElement('button');b.className='option'
   b.innerHTML=icon('chart')+'<span>'+esc(item.title)+'<small>'+esc(item.description||item.dataset_label)+'</small></span>'
   on(b,async()=>{
    if(append?.checked&&(!current(target.id)||running.has(target.id)))throw Error('聊天状态已变化，请重新打开绘图示例。')
    p.close()
    const s=append?.checked?target:await call('createSession',{excludeId:active?.id})
    const text='正在用公开示例绘制 '+item.title
    running.set(s.id,{status:text,text});await render(s)
    try{await call('researchExample',{id:s.id,preset:item.id})}
    finally{running.delete(s.id);if(current(s.id))await openChat(s.id);else await refresh()}
   })
   list.append(b)
  }
 }
 input.oninput()
}
async function inputEvidence(params,src,origin){
 const v=await call('marketInputEvidence',{...params,port:src.input})
 if(!origin.isConnected)return
 const p=modal(src.label||t('输入依据'),'<div class="sourceProof"><div class="sourceData"></div><p class="meta"></p></div>')
 const body=$('.sourceData',p)
 $('.sourceProof .meta',p).textContent=[v.name,v.sha256&&'SHA-256 '+v.sha256].filter(Boolean).join(' · ')
 if(v.text||v.value!==undefined){
  const raw=document.createElement('pre')
  raw.textContent=v.text||valueText(v.value);body.append(raw)
 }
 if(!v.base64){
  if(v.kind==='select')body.textContent='原件未保存在当前工作区，请按文件名与指纹核对。'
  return
 }
 const save=document.createElement('button');save.className='btn';save.textContent=t('保存原始输入')
 on(save,()=>call('host.save',{name:v.name||'input.csv',base64:v.base64}));p.append(save)
 if(!/\.(pdf|csv|tsv|txt)$/i.test(v.name||''))return
 const bytes=Uint8Array.from(atob(v.base64),c=>c.charCodeAt(0))
 if(/\.pdf$/i.test(v.name)){
  const reader=await import('./reader.js')
  await reader.paperEvidence(body,bytes,v.page||1,v.sha256)
 }else{
  const content=new TextDecoder('utf-8').decode(bytes.subarray(0,1024*1024))
  const lines=content.split(/\r\n|\r|\n/),rows=new Set(v.rows||[])
  const table=document.createElement('pre')
  const show=new Set([...lines.slice(0,100).keys(),...Array.from(rows,x=>x-1)])
  for(const i of [...show].sort((a,b)=>a-b)){
   if(lines[i]===undefined)continue
   const line=document.createElement(rows.has(i+1)?'mark':'span')
   line.textContent=(i+1)+'   '+lines[i]+'\n';table.append(line)
  }
  body.append(table)
  if(lines.length>show.size||bytes.length>1024*1024){
   const note=document.createElement('small');note.textContent='仅预览部分原始行，保存原始输入可查看完整文件。';body.append(note)
  }
 }
}
function comparisonSummary(fields){
 const field=name=>fields.find(f=>f.label===name)
 const verdict=field('对照结论'),lab=field('实验保持率'),paper=field('论文保持率')
 if(!verdict||!lab||!paper)return ''
 const rate=f=>'<div><small>'+esc(t(f.label))+'</small><strong>'+esc(f.value??'—')+esc(f.value==null?'':f.unit)+'</strong></div>'
 const skip=field('排除的循环数')
 return '<strong>'+esc(verdict.value)+'</strong><div class="comparisonRates">'+rate(lab)+rate(paper)+'</div>'+
  fields.filter(f=>f.kind==='warning').map(f=>'<p class="conditionAlert">'+esc(t(f.label))+' · '+esc(f.value)+'</p>').join('')+
  (skip?'<small>'+esc(t(skip.label))+' · '+esc(skip.value)+'</small>':'')
}
async function resultCard(box,params,marketResult){
 const {resultCard:card}=await call('marketResultPreview',params)
 const fields=card?.fields||[],metric=fields.find(f=>f.label==='分析指标'),value=fields.find(f=>f.label==='计算值')
 const title=metric?.value||(fields.some(f=>f.label==='对照结论')?'循环保持率条件对照':'分析结果'),unit=fields.find(f=>f.label==='单位')?.value
 const question=fields.find(f=>f.label==='研究问题')?.value
 const comparison=comparisonSummary(fields)
 if(value||comparison)box.parentNode.replaceChildren(box)
 box.innerHTML=(question?'<p class="researchQ">'+esc(question)+'</p>':'')+(value?'<strong>'+esc(title)+'</strong><div class="value">'+esc(valueText(value.value))+' '+esc(unit)+'</div>':'')+
  comparison+'<div class="resultSources"></div><details '+(value||comparison?'':'open')+'><summary>'+esc(t('运行详情'))+'</summary>'+fields.map(f=>'<div class="line"><span>'+esc(t(f.label))+'</span><span>'+esc(valueText(f.value))+esc(f.unit)+'</span></div>').join('')+'<small>'+esc(card?.note)+'</small></details>'+
  '<div class="actions"><button class="btn archive">'+icon('db')+esc(t('保存到记录'))+'</button><button class="btn export">'+icon('save')+esc(t('导出 JSON'))+'</button></div>'
 for(const src of card?.sources||[]){
  const b=document.createElement('button');b.className='btn';b.dataset.source=src.input;b.textContent=t(src.label||'查看输入')
  on(b,()=>inputEvidence(params,src,b));$('.resultSources',box).append(b)
 }
 bindMethodFromRun(box,params,openChat)
 bindResultFocus(box,params,marketResult,openChat)
 const linked=document.createElement('button')
 linked.className='btn archiveLink';linked.hidden=true
 $('.actions',box).append(linked)
 const saved=record=>{
  if(!record?.projectId||!record.id)return
  linked.hidden=false;linked.textContent=t('查看已存成果')
  linked.title=record.title
  on(linked,()=>screen('notebook',{projectId:record.projectId,recordId:record.id,receipt:marketResult.receipt}))
 }
 saved(marketResult.savedRecord)
 on('.archive',()=>archive(params,title,saved),box)
 on('.export',async()=>{
  const file=await call('marketReadResultExport',params)
  const saved=await call('host.save',{name:'Nexo-result.json',base64:file.base64})
  if(saved)toast('已导出分析结果')
 },box)
}
function appendFigures(box,id,group){
 const row=document.createElement('div')
 Object.assign(row.style,{display:'flex',gap:'12px',overflowX:'auto',alignItems:'start',maxWidth:'100%',paddingBlock:'8px'})
 box.append(row)
 for(const item of group){
  const cell=document.createElement('div'),img=document.createElement('img')
  cell.style.flex='none';cell.style.maxWidth='min(100%, 460px)'
  img.alt=item.sourceLabel||t('图表')
  Object.assign(img.style,{borderRadius:'10px',maxWidth:'100%',maxHeight:'260px',display:'block'})
  cell.append(img);row.append(cell)
  if(item.sourceTrace){
   const more=document.createElement('details'),label=document.createElement('summary')
   label.textContent=item.sourceLabel||t('数据来源')
   more.append(label,document.createTextNode(item.sourceTrace));cell.append(more)
  }
  const load=async()=>{
   const args={id,figureId:item.figureId,artifactId:item.artifactId}
   try{
    const file=await call('windows.figure',args)
    if(cell.isConnected){
     img.src='data:image/png;base64,'+file.base64
     const actions=document.createElement('div')
     actions.className='actions'
     const expand=document.createElement('button');expand.className='mini';expand.textContent=t('打开大图')
     on(expand,()=>{
      const p=modal(img.alt,'<div class="sourceProof"></div>')
      const large=img.cloneNode();large.style.cssText='display:block;width:100%;height:auto'
      $('.sourceProof',p).append(large)
     })
     const save=document.createElement('button');save.className='mini';save.textContent=t('导出 PNG')
     on(save,()=>call('host.save',{name:'Nexo-figure.png',base64:file.base64}))
     actions.append(expand,save);cell.append(actions)
    }
   }catch{img.alt=t('图表版本不可用')}
  }
  const watcher=new IntersectionObserver(entries=>{
   if(entries.some(e=>e.isIntersecting)){watcher.disconnect();load()}
  },{root:row,rootMargin:'200px'})
  watcher.observe(cell)
 }
}
function sourceLinks(bubble,id,message){
 const links=document.createElement('div')
 links.className='researchSources'
 for(const source of message.chatSources){
  const args={id,messageId:message.id,sessionId:source.id}
  const add=(label,action)=>{
   const b=document.createElement('button')
   b.className='btn';b.textContent=label;b.title=label
   on(b,async()=>{
    b.disabled=true
    try{await action()}finally{b.disabled=false}
   })
   links.append(b)
  }
  add('查看原聊天 · '+source.title,async()=>{
   const gen=revision,link=await call('chatSource',args)
   if(gen===revision&&current(id))await openChat(link.id)
  })
  if(source.artifactId)add('在文件资源管理器中显示 PDF · '+source.pages+' 页',async()=>{
   const result=await call('chatSource',{...args,artifactId:source.artifactId})
   if(!result.revealed&&current(id))toast('未打开文件位置')
  })
 }
 bubble.append(links)
}
function appendMessage(m,id){
 const list=$('.thread');if(!list||list.querySelector('[data-message="'+CSS.escape(m.id||'missing')+'"]'))return
 const row=document.createElement('div');row.dataset.message=m.id||'draft'
 const user=m.role==='user',sub=!user&&['agent_step','agent_update','agent_tool','agent_progress','tool'].includes(m.kind)
 if(m.groupedFigure&&m.workbookSource)return
 if(sub){
  if(m.foldedActivity)return
  if(running.has(id)&&m.runId===active?.agentRun?.id||running.has(id)&&!active?.messages?.some(x=>x.id===m.id))return
  let steps=list.lastElementChild
  if(!steps?.classList.contains('steps')){steps=document.createElement('details');steps.className='steps';steps.innerHTML='<summary>'+esc(t('执行详情'))+'</summary>';list.append(steps)}
  row.textContent=(m.text||m.title)+(m.repeatCount>1?' × '+m.repeatCount:'');steps.append(row);return
 }
 row.className='message '+(user?'user':'answer')+(m.error?' error':'')
 row.innerHTML=(user?'':'<img class="owl" src="mark.png" alt="Nexo">')+'<div class="bubble">'+(user?esc(m.text):renderReply(m,esc))+'</div>'
 list.append(row)
 if(!user&&m.id&&m.knowledgeLocal&&m.chatSources?.length)sourceLinks($('.bubble',row),id,m)
 if(m.id){
  const actions=document.createElement('div');actions.className='messageActions'
  function item(name,fn){
   const control=document.createElement('button');control.textContent=t(name)
   control.type='button';on(control,fn);actions.append(control)
  }
  if(!user&&m.turnEnd&&Number.isFinite(m.durationMs)){
   const timer=document.createElement('span');timer.className='meta'
   timer.textContent=t('用时')+' '+(m.durationMs/1000).toFixed(1)+' s';actions.append(timer)
  }
  if(m.text)item('复制消息',async()=>{if(await copyMessage(m.text))toast('已复制')})
  if(!user&&m.text&&m.fieldReplyHeader)item('复制到手机',async()=>{
   if(await copyMessage(m.fieldReplyHeader+'\n\n'+m.text))toast('已复制')
  })
  if(!running.has(id)){
   if(user)item('编辑后重发',async()=>{
    const draft=state(),index=await call('referenceIndex',{id})
    if(!current(id)||state()!==draft)return
    const wanted=new Set([...(m.referenceIds||[]),...[...(m.workflowFiles||[]),...(m.attachments||[])].map(x=>x.id)])
    const refs=index.filter(ref=>wanted.has(ref.id))
    if(refs.length!==wanted.size)throw Error('原附件或引用不可用，请核对后重试。')
    drafts.set(id,{text:(m.folderSource?.url?m.folderSource.url+' ':'')+m.text,refs,editing:m.id,previous:draft.previous||draft})
    await render(active);$('#prompt').focus()
   })
   if(m.turnEnd)item('从这里创建对话分支',async()=>{
    const child=await call('branchChat',{id,messageId:m.id})
    if(current(id))await openChat(child.id)
   })
   if(m.toolDraft?.id){
    if(m.id===active.messages.findLast(x=>x.toolDraft)?.id)item('测试草稿',()=>composeTool(state().refs.length?'用附件试跑草稿':'测试工具草稿'))
    item('展开底层结构',()=>author({openChat,ensure,draftId:m.toolDraft.id}))
   }
  }
  $('.bubble',row).append(actions)
 }
 if(m.folderSource?.files?.length){
  const details=document.createElement('details'),label=document.createElement('summary')
  label.textContent=m.folderSource.name+' · '+m.folderSource.files.length+' 个文件'
  details.append(label)
  for(const file of m.folderSource.files){
   const entry=document.createElement('div')
   entry.textContent=file.name+' · '+file.sha256.slice(0,12)
   entry.title=file.sha256
   details.append(entry)
  }
  $('.bubble',row).prepend(details)
 }
 if(!user&&m.citations?.length){
  const sources=document.createElement('div');sources.className='actions paperCitations'
  for(const citation of m.citations){
   const b=document.createElement('button');b.className='btn'
   b.textContent=(citation.title||t('文献引用'))+' · '+(citation.pageLabel||citation.page||'')
   on(b,async()=>{
    const args={id,citationId:citation.id}
    const source=await call('literatureCitation',args)
    if(!current(id)||!b.isConnected)return
    const p=modal(source.citation.title||t('文献引用'),'<p class="meta">PDF '+esc(source.pageLabel||source.page)+'</p><blockquote>'+
     esc(source.citation.excerpt||source.chunk?.text||source.pageText)+'</blockquote>'+button('openCitation',t('查看论文原页'),'book'))
    on('#openCitation',()=>{p.close();return screen('literature',{projectId:source.document.projectId,citation:args})},p)
   })
   sources.append(b)
  }
  $('.bubble',row).append(sources)
 }
 if(m.figureGroup?.length)appendFigures($('.bubble',row),id,m.figureGroup)
 if(m.attachments?.length)filesUI.history($('.bubble',row),m.attachments,id)
 if(!user&&m.teamRun){
  const block=document.createElement('div')
  $('.bubble',row).prepend(block);renderTeamRun(block,m.teamRun)
 }
 if(m.marketResult){
  const box=document.createElement('div');box.className='result';box.textContent='正在核对结果…';$('.bubble',row).append(box)
  resultCard(box,{id,messageId:m.id},m.marketResult).then(()=>{if(current(id)&&!$('.linkedResult')&&!running.has(id)&&m.id===active.messages?.at(-1)?.id)scrollEnd()}).catch(e=>box.textContent=e.message)
 }
}
function dataPicker(){return filesUI.importData()}
function drawRefs(){filesUI.draw()}
async function choices(){
 const input=$('#prompt'),part=input.value.slice(0,input.selectionStart)
 const token=part.match(/(?:^|\s)([@/])([^\s@/]*)$/u)
 if(!token){closeMenu();return}
 const pos=input.selectionStart,query=token[2].toLowerCase()
 const consume=()=>{input.setRangeText('',pos-token[2].length-1,pos,'end');state().text=input.value;input.focus()}
 if(token[1]==='/'){
  const matches=part===input.value&&!running.has(active?.id)&&!active?.marketAgent&&active?.focusMode!=='chart'&&
   !active?.workflowArtifactFocus&&!state().editing?matchShortcuts(part,false):[]
  const more=[['计算',()=>{input.setRangeText('/计算 ',input.selectionStart,input.selectionEnd,'end');input.dispatchEvent(new Event('input'))},'chart'],
   ['试用论文数据',()=>screen('market','study'),'chart'],['绘图示例',plotExamples,'chart'],['绘图记忆与 Skills',memories,'layers'],
   ['打开数据库',()=>screen('notebook'),'db'],['模型设置',preferences,'settings']]
  const show=rows=>menu(input,[...rows.map(([key,name,template,ico])=>[t(name),()=>{
   if(input.value!==part)return
   consume()
   if(key==='attach')return attachWorkflow()
   if(key==='references')return insertReference()
   input.value=t(template);input.dispatchEvent(new Event('input'))
  },null,ico]),...more.filter(([label])=>part===input.value&&t(label).toLowerCase().includes(query))
   .map(([label,fn,n])=>[t(label),()=>{if(input.value===part){consume();return fn()}},null,n])],{typing:true,above:true})
  show(matches)
  if(active&&!active.marketAgent&&!running.has(active.id)&&!active.workflowArtifactFocus&&active.focusMode!=='chart'&&!state().editing&&
    part===input.value&&matchShortcuts(part,true).some(([key])=>key==='references')){
   const pending=menuVersion()
   const options=await call('referenceIndex',{id:active.id})
   if(pending===menuVersion()&&input===$('#prompt')&&input.value===part&&document.activeElement===input&&input.selectionStart===pos&&
    options.some(x=>!state().refs.some(r=>r.id===x.id)))show(matchShortcuts(part,true))
  }
  return
 }
 closeMenu()
 const pending=menuVersion()
 const refs=active?await call('referenceIndex',{id:active.id}):[]
 if(pending!==menuVersion()||document.activeElement!==input||input!==$('#prompt')||input.selectionStart!==pos||part!==input.value.slice(0,pos))return
 const matches=refs.filter(r=>!state().refs.some(x=>x.id===r.id)&&[r.title,r.filename,r.detail].some(x=>String(x||'').toLowerCase().includes(query)))
 menu(input,[...matches.slice(0,40).map(r=>[r.title||r.filename,()=>{
  if(state().refs.length>=12)throw Error('最多引用 12 个对象')
  consume();return filesUI.add(r)
 },r.detail,'file']),['导入数据',()=>{consume();return dataPicker()},null,'plus']],{typing:true,above:true})
}
async function permission(el){
 const s=await ensure()
 const rows=s.permissionProfiles.map(p=>[p.title,async()=>{
  active=await call('agentPermission',{id:s.id,mode:p.id});permissionLabel()
 },p.detail,p.id===s.agentPermission?'check':null])
 if(!s.marketAgent){
  rows.push([t('协作团队'),team,'按任务添加研究角色','layers'])
  rows.push([t('文件夹读取权限'),projectsUI.grants,(s.agentFolders?.length||0)+' 个授权目录','folder'])
 }
 menu(el,rows,{above:true})
}
function permissionLabel(){
 const mode=active?.agentPermission
 $('#perm').innerHTML=icon('down')+esc(active?.teamConfig?.enabled?t('协作团队'):mode==='read_only'?t('只读分析'):mode==='confirm'?t('修改前确认'):'Agent')
}
function team(){
 const selected=active
 return configureTeam(selected,settings,result=>{if(current(selected.id)){active=result;permissionLabel();updateModel()}})
}
async function send(){
 const draft=state(),text=draft.text.trim(),job=running.get(active?.id)
 if(job&&!text){await call('cancelChat',{id:active.id});return}
 if(!text)return
 if(!job&&modelInfo()?.vision===false&&(active?.readFigure||draft.refs.some(r=>r.kind==='image'))&&!active?.marketAgent&&!active?.workflowArtifactFocus){
  composerStatus();throw Error(t('%@ 不支持读图').replace('%@',modelInfo().title))
 }
 if(filesUI.busy(draft))throw Error('图片仍在添加，请稍候')
 if(!job&&text==='/fork'&&active?.messages?.length){
  const child=await call('branchChat',{id:active.id,messageId:active.messages.at(-1).id})
  draft.text='';return openChat(child.id)
 }
 if(!job&&draft.editing){
  const source=active.id
  const child=await call('branchChat',{id:source,messageId:draft.editing,before:true,referenceIds:draft.refs.map(r=>r.id)})
  drafts.set(source,draft.previous)
  drafts.set(child.id,{text,refs:draft.refs})
  if(!current(source))return
  await refresh();await render(child);return send()
 }
 const control=$('#send')
 if(control.dataset.sending)return
 control.dataset.sending='true';control.disabled=true
 try{
  if(settings.networkMode==='offline'&&!active?.marketAgent&&!active?.workflowArtifactFocus&&!draft.refs.length&&!/工具|草稿|教学记忆|纠错记忆|溯源|风格|满意/u.test(text)&&!localMemoryRequest(text,active)){
   const local=await dotAction({action:'localIntent',text})
   if(!control.isConnected||state()!==draft||text!==draft.text.trim()||draft.refs.length)return
   if(!local){
    preferences();$('.error',panel).textContent='对话推理需要联网。也可在本地模式整理研究进展、查看论文或运行工具。';return
   }
  }
  const s=await ensure(),id=s.id,args={id,text,references:draft.refs.map(x=>x.id)}
  if(job){
   const res=await call('supplementChat',args)
   if(!res.accepted)throw Error('当前步骤无法接收补充，内容已保留。')
   draft.text='';draft.refs=[];$('#prompt').value='';drawRefs();progress(id);return
  }
  running.set(id,{status:'正在分析…',text})
  const previous={text,refs:draft.refs};drafts.set(id,{text:'',refs:[]})
  failed.delete(id)
  try{
   await render(s)
   const result=await call('chat',args)
   if(result?.messages?.at(-1)?.error)failed.set(id,previous)
  }catch(e){
   const next=drafts.get(id)
   if(next?.text||next?.refs.length||filesUI.busy(next))failed.set(id,previous)
   else drafts.set(id,previous)
   throw e
  }
  finally{
   running.delete(id)
   if(current(id)){
    await openChat(id)
    if(current(id)&&active.dotThread&&active.messages.at(-1)?.knowledgeLocal){
     $('#dotInspector .inspectorBody')?.dispatchEvent(new Event('nexo:local-update'))
    }
   }else await refresh()
  }
 }finally{delete control.dataset.sending;if(control.isConnected)progress(active?.id)}
}
async function render(s){
 const gen=begin('chat',s),id=s?.id,job=running.get(id)
 const startTool=s?.marketAgent&&!s.messages?.length&&!job
 const fresh=!job&&!s?.messages?.length&&!s?.marketAgent&&!s?.artifact
 surface.insertAdjacentHTML('afterbegin','<section class="chatView '+(fresh?'fresh':startTool?'toolStart':'')+'">'+(fresh?(s?.dotThread?'<h1>Nexo Dots</h1>':'<h1>想研究什么？</h1>'):
  '<div class="scrollHost"><div class="scroll"><div class="thread" role="log"></div><div class="live" aria-live="polite"></div><div id="approval" class="thread emptyBody"></div></div><button id="latest" class="latest" hidden>'+icon('down')+'回到最新</button></div>')+
  '<div class="formHost"></div><div class="composerWrap"><div id="composerStatus"></div><div class="composer"><div id="refs"></div><textarea rows="1" id="prompt" aria-label="消息" placeholder="描述任务，输入 / 选择操作，@ 引用数据"></textarea>'+
  '<div class="controls">'+ib('attach','plus','添加数据和引用')+'<button class="mini" id="perm"></button><span class="spacer"></span><button class="mini" id="modelPick"></button>'+ib('dictate','voice',t('本地语音输入'))+'<button class="round" id="send" aria-label="发送"></button></div></div>'+
  (fresh&&s?.dotThread?'<div class="hintRow">'+button('meeting',t('组会简报'),'book')+button('topic',t('记录研究问题'),'new')+'</div>':'')+'</div></section>')
 const history=$('.chatView .scroll')
 if(history){on('#latest',scrollEnd);history.onscroll=updateLatest
  const watcher=new ResizeObserver(updateLatest)
  watcher.observe(history);watcher.observe($('.thread'));watcher.observe($('.live'))
  disposed=()=>watcher.disconnect()
 }
 localizeChat()
 const input=$('#prompt');input.value=state().text
 const size=()=>{input.style.height='auto';input.style.height=Math.min(180,input.scrollHeight+2)+'px'}
 input.oninput=safe(async e=>{state().text=input.value;size();progress(active?.id);if(!e?.isComposing)await choices();else closeMenu()})
 input.onkeydown=safe(async e=>{
  if(e.defaultPrevented||e.key!=='Enter'||e.shiftKey||e.isComposing||e.keyCode===229||e.altKey||(settings.preferences.sendMode==='ctrlEnter'&&!e.ctrlKey))return
  e.preventDefault();await send()
 })
 on('#dictate',localVoice);on('#send',send);on('#perm',e=>permission(e.currentTarget));on('#modelPick',e=>chooseModel(e.currentTarget))
 const snap=s?.databaseContext?.snapshot
 if(snap){
  const info=document.createElement('button');info.className='btn dbSnap'
  info.textContent=s.databaseContext.status==='ready'?snap.dataset.title+' · '+snap.records.length+' 条记录 · '+snap.analyses.length+' 份报告':'分析背景准备未完成'
  info.title='查看当前聊天的实验背景';on(info,()=>contextPanel(id));$('.composerWrap').prepend(info)
 }
 filesUI.bind(input)
 if(s?.datasets?.length)bindRefinement({session:s,anchor:$('.composerWrap'),current,refresh:openChat})
 bindWorkflowComposer({input,session:s,job,openChat})
 on('#attach',e=>menu(e.currentTarget,[
  [t('添加文件…'),attachWorkflow,null,'clip'],
  [t('添加图片…'),()=>filesUI.pick(),null,'file'],
  ...(active?.id?[[t('引用工作区对象'),insertReference,'Ctrl+K','clip']]:[]),
  [t('导入数据…'),dataPicker,'Ctrl+O','db'],
  [t('文献集合'),bindPapers,active?.literatureProjectName,'books'],
  [t('项目文件夹'),()=>projectsUI.grants(),t('仅授权当前聊天读取文件夹…'),'folder'],
  [t('添加项目并切换聊天…'),addFolder,null,'folder'],
  ...(active?.projectRootId?[
   [t('引用项目文件'),()=>projectsUI.files(path=>{if(input.isConnected){input.value+='\n'+path;input.dispatchEvent(new Event('input'));input.focus()}}),active.projectName,'file'],
   [t('解除当前文件夹关联'),projectsUI.detach,null,'folder']
  ]:[]),
  ...(!active?.marketAgent&&!active?.dotThread&&!active?.workflowArtifactFocus&&active?.focusMode!=='chart'?
    [[t('研究交接…'),openHandoff,null,'book']]:[]),
  [t('绘图示例'),plotExamples,'Ctrl+Shift+T','chart'],
  [t('绘图记忆与 Skills'),memories,null,'layers'],
  ...(allowExample()?[[t('试用示例数据'),sampleComparison,t('用样例判断两组循环数据能否比较'),'chart']]:[])
 ],{above:true}))
 function researchPrompt(text){
  const draft=state()
  if(draft.text.trim()||draft.refs.length)return toast('请先处理当前草稿或附件')
  draft.text=input.value=text;size();progress(id);input.focus()
 }
 on('#meeting',()=>researchPrompt('/组会 '))
 on('#topic',()=>researchPrompt('/研究问题 '))
 $('#refs').addEventListener('referenceschanged',composerStatus)
 if(state().editing||s?.marketAgent){
  const action=document.createElement('button');action.className='mini'
  action.textContent=t(state().editing?'正在编辑，将在新分支发送 · 取消':'移除当前工具')
  on(action,async()=>{
   if(state().editing){drafts.set(id,state().previous);await render(s)}
   else await render(await call('marketStart',{id,detach:true}))
  })
  $('.composerWrap').prepend(action)
 }
 drawRefs();permissionLabel();updateModel();size();progress(id);ocean()
 if(startTool){
  const block=document.createElement('div');block.className='toolIntro'
  block.innerHTML=icon('layers')+'<h2>'+esc(s.marketAgent.title)+'</h2><p>选择运行参数或直接在下方描述分析需求。</p>'
  $('.thread').append(block)
 }
 if(s?.historyPage?.earlier){
  const older=document.createElement('button');older.className='mini';older.textContent=t('查看更早消息')
  on(older,async()=>{const result=await call('sessionGet',{id,beforeMessageId:s.messages[0].id});if(current(id))await render(result)})
  $('.thread').append(older)
 }
 for(const m of s?.messages||[])appendMessage(m,id)
 if(s?.historyPage?.newer){
  const latest=document.createElement('button');latest.className='mini';latest.textContent=t('回到最新消息')
  on(latest,()=>openChat(id));$('.thread').append(latest)
 }
 if(job&&s.messages.at(-1)?.text!==job.text)appendMessage({text:job.text,role:'user'},id)
 if(s?.pendingApproval||job?.approval)approval(id,job?.approval||s.pendingApproval)
 if(s?.artifact?.png){
  const box=document.createElement('div');$('.thread').append(box)
  await mount(figure,{...config(),root:box,session:s,
   fillPrompt:text=>{
    if(!current(id)||!input.isConnected)return
    input.value=[input.value,text].filter(Boolean).join('\n');state().text=input.value
    size();progress(id);input.focus()
   },
   focusChart:enabled=>{
    if(!current(id)||!input.isConnected)return
    $('.chatView').classList.toggle('figure-focus',!!enabled);active.focusMode=enabled?'chart':'chat'
   }
  },gen)
  if(revision!==gen)return
 }
 if(s?.marketAgent&&!job)await mount(form,{...config(),session:s,root:$('.formHost')},gen)
 if(gen===revision){scrollEnd();if(!s?.marketAgent&&!panel.open)input.focus()}
}
async function returnChat(){
 if(page==='chat'){$('#prompt')?.focus();return}
 if(lastChat&&boot.sessions.some(x=>x.id===lastChat))await openChat(lastChat)
 else await render(null)
}
async function insertReference(){
 await returnChat()
 const input=$('#prompt')
 if(!input)return
 input.focus()
 input.setRangeText((input.selectionStart&&!/\s/.test(input.value[input.selectionStart-1])?' ':'')+'@',input.selectionStart,input.selectionEnd,'end')
 return input.oninput()
}
async function localVoice(){
 await returnChat()
 const input=$('#prompt'),gen=revision
 if(!input||input.disabled)return
 const valid=()=>revision===gen&&input.isConnected&&page==='chat'
 const {chatVoice}=await import('./voice.js')
 if(valid())await chatVoice({input,valid,system:dictate})
}
async function dictate(){
 await returnChat()
 const input=$('#prompt')
 if(!input||input.disabled)return
 input.focus()
 toast(t('按 Win + H 开始系统语音键入。语音由 Windows 处理，可能需要联网。核对文字后再发送。'))
}
const desktopCommand=desktop({
 ready:()=>!!settings, running,drafts,filesUI,
 commands:{
  new:()=>newChat(),sidebar:()=>fold(!folded),reference:insertReference,
  open:async()=>{await returnChat();return dataPicker()},
  preferences,chat:returnChat,literature:()=>screen('literature'),
  notebook:()=>screen('notebook'),market:()=>screen('market'),
  pendingRecord:()=>screen('notebook','pending'),dictate,localVoice,
  search,plot:plotExamples,export:()=>{
   const tab=$('.fg-card .fg-tab[data-export]')
   if(!tab)return toast('请先打开带有图形的聊天。')
   const card=tab.closest('details')
   if(card)card.open=true
   if(tab.getAttribute('aria-expanded')!=='true')tab.click()
   tab.scrollIntoView({block:'center'})
  }
 }
})
async function start(){
 try{
  await refresh();fold(folded);await render(null)
  void checkUnread()
  setInterval(()=>{if(!$('#dotInspector'))void checkUnread()},30000)
  document.addEventListener('visibilitychange',checkUnread)
  connectionIndicator(boot.windowsMcpActive===true)
  if(boot.recoveryNotice)toast(boot.recoveryNotice)
 }catch(e){
  surface.innerHTML='<div class="splash"><img src="mark.png" width="40" alt="">'+esc(e.message)+button('retry','重新连接')+'</div>'
  on('#retry',start)
 }
}
start()
