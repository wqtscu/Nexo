import {t as uiText} from './locale.js'
// Host-only credentials never cross the WebView boundary.
import {call,on,button,esc} from './shell.js'
import {write} from './reply.js'
import {taskMatches} from './workspace.js'
let active=false,notice
export function connectionIndicator(enabled=active){
 active=enabled
 document.documentElement.classList.toggle('nexo-connected',active)
 const area=document.querySelector('#settings .avatar')
 if(area)area.title=active?'Codex 本机接口已开启':''
}
async function refreshConnector(){
 const current=await call('windows.mcpStatus')
 active=current.active
 connectionIndicator()
 return current
}
export function draftNotice({projectId,recordId},open){
 if(!projectId||!recordId)return
 notice?.remove()
 notice=document.createElement('div')
 notice.className='mcp-notice';notice.setAttribute('role','status')
 notice.innerHTML=button('openPlan','查看 Codex 计划草稿','file')+'<button aria-label="稍后查看" type="button">×</button>'
 const current=notice
 current.firstElementChild.onclick=()=>{current.remove();open({projectId,recordId})}
 current.lastElementChild.onclick=()=>current.remove()
 document.body.append(current)
}
export function openTask(task){
 if(!task)return
 const dialog=document.createElement('dialog')
 dialog.className='handoffTask'
 dialog.innerHTML='<div class="row"><h2>交给 Codex</h2><span class="spacer"></span>'+button('endTask','关闭','close')+
  '</div><strong>'+esc(task.title)+'</strong><p class="meta">仅复制当前已保存版本的定位信息和核对要求。请先确认客户端可以访问的资料范围。</p>'+
  '<details class="display-settings"><summary>连接 Codex</summary><section></section></details>'
 document.body.append(dialog)
 dialog.addEventListener('close',()=>dialog.remove(),{once:true})
 on('#endTask',()=>dialog.close(),dialog)
 dialog.showModal()
 connector(dialog.querySelector('details'),task)
}
export function connector(root,task){
 let epoch=0
 const summary=root.querySelector('summary'),box=root.querySelector('section')
 const render=async()=>{
  const run=++epoch
  box.textContent='正在读取本机授权…'
  try{
   const current=await refreshConnector()
   if(run!==epoch||!root.isConnected)return
   summary.textContent=current.active?'Codex · 本机接口已开启':'连接 Codex'
   if(current.active){
    const {scope,url}=current
    box.innerHTML='<div class="mc-grant"><strong></strong><p class="meta"></p><code></code></div>'+
     '<p class="meta">配置含本次连接的临时密钥。仅粘贴到可信的本机 Codex 配置。断开或退出后立即失效。</p>'+
     '<div class="mc-actions">'+button('mc-copy','复制连接配置','copy','primary')+button('mc-stop','断开连接',null,'danger')+'</div>'+
     '<div class="mc-feedback" role="status"></div><details><summary>示例任务</summary><p></p></details>'
    if(task){
     const controls=box.querySelector('.mc-actions')
     if(taskMatches(task,current)){
      const copy=document.createElement('button')
      copy.type='button';copy.className='btn';copy.textContent='复制任务'
      copy.onclick=async()=>{
       copy.disabled=true
       try{
        const now=await refreshConnector()
        if(!box.isConnected||epoch!==run)return
        if(!taskMatches(task,now)||now.url!==url)return await render()
        if(!await write(task.prompt))throw Error('未能复制任务。')
        box.querySelector('.mc-feedback').textContent='已复制任务，可粘贴到 Codex 聊天。'
       }catch(error){box.querySelector('.mc-feedback').textContent=error.message}
       finally{copy.disabled=false}
      }
      controls.prepend(copy)
     }else{
      box.querySelector('#mc-copy').remove()
      box.querySelector('.mc-feedback').textContent='当前授权不包含此任务。请先断开，再核对本次授权范围。'
     }
    }
    box.querySelector('strong').textContent=scope.name
    box.querySelector('.mc-grant p').textContent=scope.kind==='project'?'研究项目 · '+current.collectionIds.length+' 个关联集合 · 可新建计划草稿':'文献集合 · 只读'
    box.querySelector('code').textContent=url
    box.querySelector(':scope > details > p').textContent=scope.kind==='project'?'先用 get_context 核对授权。对照实验记录、数据和原文，列出矛盾点、缺失证据及下一步。仅将有来源的计划保存为待审核草稿。':'先用 get_context 确认集合，检索相关论文，按页核实结论，区分实测结果与作者推断。'
    on('#mc-copy',async()=>{
     const copied=await call('host.copyMcp',{kind:scope.kind,id:scope.id,url})
     box.querySelector('.mc-feedback').textContent=copied?'已复制。请在本机 Codex 的 config.toml 中更新 nexo 配置，重新加载后使用。':'已取消复制'
    },box)
    on('#mc-stop',async e=>{
     e.currentTarget.disabled=true
     try{await call('nexoMcpStop')}finally{await render()}
    },box)
    return
   }
   const {items}=await call('nexoMcpScopes')
   if(run!==epoch||!root.isConnected)return
   const collections=items.filter(x=>x.kind==='collection')
   if(!items.length){
    box.textContent='请先在数据库创建研究项目或在文献库创建集合。'
    return
   }
   box.innerHTML='<label class="group">仅授权以下范围<select id="mc-scope" class="field"><option value="">选择项目或集合</option>'+
    items.map((s,i)=>'<option value="'+i+'">'+(s.kind==='project'?'项目':'集合')+' · '+esc(s.name)+'</option>').join('')+
    '</select></label><div class="mc-review"></div><p class="meta">接口仅监听本机。持有密钥的客户端可以读取授权内容，并可能将数据发送至其模型服务。授权立即生效，关闭设置不影响连接。</p>'+
    '<div class="mc-actions">'+button('mc-start','确认范围并开启',null,'primary')+button('mc-reload','刷新范围')+'</div>'
   const picker=box.querySelector('select'),review=box.querySelector('.mc-review'),start=box.querySelector('#mc-start')
   start.disabled=true
   picker.onchange=()=>{
    const item=items[picker.value]
    start.disabled=!item
    if(!item){review.textContent='';return}
    const names=item.collectionIds.map(id=>collections.find(c=>c.id===id)?.name||id)
    review.textContent=item.kind==='collection'?'只读此集合的论文、可检索原文和写作摘录。':
     '可读取本项目的记录与数据，并新建待审核计划。'+(names.length?'同时可读取关联文献集合「'+names.join('」「')+'」。':'未关联文献集合。')
   }
   if(task){
    const selected=items.findIndex(item=>item.kind===task.kind&&item.id===task.id)
    picker.disabled=true
    if(selected>=0){picker.value=String(selected);picker.onchange()}
    else review.textContent='找不到此任务对应的授权范围，请刷新后再试。'
   }
   on(start,async()=>{
    const item=items[picker.value]
    if(!item||task&&(item.id!==task.id||item.kind!==task.kind))return
    start.disabled=true;picker.disabled=true
    try{
     await call('nexoMcpStart',{kind:item.kind,id:item.id,expectedName:item.name,expectedCollectionIds:item.collectionIds,confirmed:true})
    }finally{await render()}
   })
   on('#mc-reload',render,box)
  }catch(e){
   if(run!==epoch||!box.isConnected)return
   box.textContent=e.message
   const retry=document.createElement('button')
   retry.type='button';retry.className='btn';retry.textContent=uiText('重新读取');retry.onclick=render
   box.append(retry)
  }
 }
 root.ontoggle=()=>{if(root.open)render()}
 if(active||task)root.open=true
}
