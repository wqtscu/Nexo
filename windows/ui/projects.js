import {t} from './locale.js'
import {$,call,esc,button,on,modal,ask,toast,icon} from './shell.js'

// Folder operations use IDs from the studio and relative names from the selected folder.
// Only the host's folder picker may grant access to a directory.
export function projectTools({getBoot,refresh,openChat,newChat,current,screen,ensure,canRemove,removed}){
 const projectByID=id=>(getBoot().folderProjects||[]).find(p=>p.id===id)
 const chatsFor=p=>getBoot().sessions.filter(s=>s.researchProjectId===p.id||(!s.researchProjectId&&p.folders?.some(f=>f.id===s.projectRootId)))
 const chatRow=s=>'<button class="option" data-session="'+esc(s.id)+'">'+icon('new')+'<span>'+esc(s.title||'新聊天')+'</span></button>'
 async function edit(project,patch){
  await call('projectUpdate',{projectId:project.id,...patch})
  await refresh()
 }
 function showArchived(){
  const list=(getBoot().folderProjects||[]).filter(p=>p.archived)
  const p=modal('已归档的项目','<p class="meta">归档只隐藏侧栏中的项目入口。记录、数据和聊天会保留。</p><div class="group">'+
   list.map(item=>'<div class="row"><span class="cut">'+esc(item.name)+'</span><span class="spacer"></span><button class="btn" data-restore-project="'+esc(item.id)+'">恢复</button></div>').join('')+'</div>')
  for(const b of p.querySelectorAll('[data-restore-project]'))on(b,async()=>{
   await call('projectVisibility',{projectId:b.dataset.restoreProject,action:'restore'})
   await refresh();if(p.open)p.close();toast('项目已恢复')
  })
 }
 function projectPanel(id){
  const project=projectByID(id)
  if(!project||project.archived)return
  const folders=project.folders||[]
  const p=modal(project.name,'<div id="projectOverview"><div class="actions">'+
   button('projChat','新聊天','new','primary')+button('projDB','打开数据库','db')+
   button('projPin',project.pinned?'取消置顶':'置顶','pin')+button('projName','重命名')+
   '</div><div class="group"><strong>关联文件夹</strong>'+
   (folders.length?'<div class="row"><select id="projRoot" aria-label="项目文件夹" class="field">'+folders.map(f=>'<option value="'+esc(f.id)+'">'+esc(f.name)+'</option>').join('')+'</select>'+button('projRemove','取消关联')+'</div><input class="field" type="search" maxlength="120" aria-label="搜索项目文件" id="projQuery" placeholder="按文件名或相对路径查找"><div id="projFiles" class="project-list"></div><div class="row" id="projPages"></div>':
    button('projGrant','选择项目文件夹…','folder')+'<p class="meta">授权后，该项目的 Agent 可以读取所选目录中的研究数据。请选择需要分析的目录。</p>')+
   '</div><div class="group"><strong>项目聊天</strong><div class="project-list">'+(chatsFor(project).map(chatRow).join('')||'<p class="meta">还没有项目聊天。</p>')+'</div></div>'+
   '<div class="actions">'+button('projArchive','从侧栏归档')+button('projDelete',t('删除项目'),'trash','danger')+'</div></div>')
  const root=$('#projectOverview',p),active=()=>root.isConnected&&p.open
  const goDB=datasetId=>{p.close();return screen('notebook',{projectId:id,datasetId})}
  const update=async()=>{await refresh();if(active())projectPanel(id)}
  on('#projChat',()=>{p.close();return newChat(id)})
  on('#projDB',()=>goDB())
  on('#projName',()=>ask(t('重命名项目'),'项目名称',name=>edit(project,{name}),project.name,'保存'))
  on('#projPin',async()=>{await edit(project,{pinned:!project.pinned});if(active())projectPanel(id)})
  on('#projDelete',()=>{
   const sessions=chatsFor(project)
   if(!canRemove(sessions))throw Error('项目中有未发送的内容或运行中的任务，请先处理。')
   const confirm=modal(t('删除项目？'),'<p>'+esc(project.name)+'</p><p class="meta">'+
    esc(t('项目聊天将移入回收站。文件夹原件和数据库资料保留。'))+'</p><div class="actions">'+
    button('cancelDelete',t('取消'))+button('confirmDelete',t('删除项目'),'trash','danger')+'</div>')
   on('#cancelDelete',()=>confirm.close(),confirm)
   on('#confirmDelete',async e=>{
    if(!canRemove(chatsFor(project)))throw Error('请先处理未发送的内容或运行中的任务。')
    const btn=e.currentTarget;btn.disabled=true
    try{
     const result=await call('projectVisibility',{projectId:id,action:'delete',confirmed:true})
     if(btn.isConnected&&confirm.open)confirm.close()
     await removed(result.deletedChatIds||[])
    }finally{btn.disabled=false}
   },confirm)
   confirm.querySelector('#cancelDelete').focus()
  })
  on('#projArchive',async()=>{
   await call('projectVisibility',{projectId:id,action:'archive'})
   await refresh();if(active())p.close();toast('已归档，点击项目旁的归档按钮可以恢复')
  })
  on('#projGrant',async()=>{const result=await call('projectOpen',{projectId:id,activate:false});if(!result.canceled)await update()})
  for(const b of root.querySelectorAll('[data-session]'))on(b,()=>{p.close();return openChat(b.dataset.session)})
  if(!folders.length)return
  const select=$('#projRoot'),query=$('#projQuery'),files=$('#projFiles'),pages=$('#projPages')
  let ticket=0,timer,importing=false
  p.addEventListener('close',()=>{if(!active()){clearTimeout(timer);ticket++}},{once:true})
  on('#projRemove',async()=>{
   if(importing||!window.confirm('撤销该文件夹的项目读取权限？已有记录和导入的数据将保留，原件不会更改。'))return
   clearTimeout(timer);ticket++;files.replaceChildren();pages.replaceChildren()
   root.inert=true
   try{
    await call('projectRemove',{projectId:select.value})
    await update()
   }finally{root.inert=false;if(active())list()}
  })
  async function list(offset=0){
   const currentTicket=++ticket,folderId=select.value
   const folder=folders.find(f=>f.id===folderId)
   const valid=()=>active()&&currentTicket===ticket&&select.value===folderId
   files.textContent='正在查找本地数据…';pages.replaceChildren()
   try{
    const r=await call('projectFolderFiles',{projectId:id,folderId,query:query.value.trim(),offset})
    if(!valid()||!folder)return
    files.replaceChildren()
    const items=r.files.filter(f=>f.rootId===folderId),paths=items.map(f=>f.path)
    for(const item of items){
     const row=document.createElement('div')
     row.className='row'
     const preview=action('',()=>previewProjectFile({projectId:id,folderId,relative:item.path,valid,paths,dataFolderId:folder.dataFolderId}))
     preview.className='project-file-open';preview.title=item.path
     preview.setAttribute('aria-label','预览 '+item.path)
     preview.append(element('span','cut',item.path),element('small','',t('预览')))
     row.append(preview)
     if(/\.(csv|tsv|xlsx|txt)$/i.test(item.name)){
      const b=document.createElement('button')
      b.className='btn';b.textContent='导入数据库'
      on(b,async()=>{
       if(importing||!valid())return
       importing=true;root.setAttribute('aria-busy','true');root.inert=true
       try{
        const fresh=(await call('folderProjects')).projects.find(p=>p.id===id&&!p.archived)
        if(!valid())return
        if(!fresh?.folders.some(f=>f.id===folderId&&f.dataFolderId===folder.dataFolderId))throw Error('目录授权已改变，请重新打开项目。')
        const out=await call('projectFolderFileImport',{projectId:id,folderId,relative:item.path})
        await refresh()
        if(active()){await goDB(out.dataset?.id||out.dataset_id||out.id);toast('已导入 '+item.name)}
       }finally{importing=false;root.inert=false;root.removeAttribute('aria-busy')}
      })
      row.append(b)
     }
     files.append(row)
    }
    if(!items.length)files.textContent='没有匹配的数据文件'
    const status=(r.total?'第 '+(offset+1)+'–'+(offset+r.files.length)+' 项，共 '+r.total+' 项':'')+(r.scanLimited?' · 仅显示部分结果':'')
    pages.innerHTML='<span class="meta">'+esc(status)+'</span><span class="spacer"></span>'+
     (offset?button('projPrev','上一页'):'')+(Number.isInteger(r.nextOffset)?button('projNext','下一页'):'')
    on('#projPrev',()=>list(Math.max(0,offset-120)));on('#projNext',()=>list(r.nextOffset))
    if(r.warnings?.length)toast(r.warnings.join(' · '))
   }catch{if(valid())files.textContent='授权目录不可用。请检查文件夹位置和权限。'}
  }
  query.oninput=()=>{ticket++;clearTimeout(timer);timer=setTimeout(()=>list(),260)}
  select.onchange=()=>{clearTimeout(timer);query.value='';list()}
  list()
 }
 function move(s){
  const items=(getBoot().folderProjects||[]).filter(p=>!p.archived)
  const p=modal('移动聊天','<p class="meta">移动后会切换该聊天的项目文件夹和关联上下文。已有实验来源的聊天可能需要留在原项目。</p><div class="group"><select class="field" aria-label="目标项目" id="projDestination"><option value="">不属于任何项目</option>'+
   items.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>').join('')+'</select>'+button('projMove','移动聊天',null,'primary')+'</div>')
  const dest=$('#projDestination')
  dest.value=items.find(x=>chatsFor(x).some(a=>a.id===s.id))?.id||''
  on('#projMove',async()=>{
   await call('moveSession',{id:s.id,projectId:dest.value||null});p.close()
   if(current(s.id))await openChat(s.id);else await refresh()
   toast('已移动聊天')
  })
 }
 async function grants(){
  const s=await ensure()
  if(!current(s.id))return
  const p=modal('当前聊天可读的文件夹','<p class="meta">Agent 可查找并读取授权目录内支持的数据文件。云端模型可能收到所引用的片段。只选择本次研究需要的文件夹。</p><div class="group" id="agentRoots"></div>'+button('grantRoot','选择数据文件夹…','folder','primary'))
  const roots=$('#agentRoots')
  const draw=data=>{
   roots.replaceChildren()
   for(const g of data.agentFolders||[]){
    const row=document.createElement('div')
    row.className='row'
    row.innerHTML='<span class="cut">'+esc(g.name)+'</span><span class="spacer"></span><button class="btn">撤销</button>'
    on($('button',row),()=>change('agentRevokeFolder',{rootId:g.id}))
    roots.append(row)
   }
   if(!roots.children.length)roots.textContent='此聊天尚未获得文件夹授权。'
  }
  async function change(method,args={}){
   roots.inert=true;$('#grantRoot',p).disabled=true
   try{
    const next=await call(method,{id:s.id,...args})
    if(current(s.id))await openChat(s.id)
    if(p.open&&roots.isConnected)draw(next)
   }finally{roots.inert=false;const b=$('#grantRoot',p);if(b)b.disabled=false}
  }
  draw(s);on('#grantRoot',()=>change('agentGrantFolder'))
 }
 async function files(insert){
  const s=await ensure()
  if(!current(s.id)||!s.projectRootId)return
  const p=modal(t('引用项目文件'),'<input type="search" class="field" id="fileQuery" maxlength="120" placeholder="'+esc(t('搜索项目文件'))+'"><div class="group" id="projectPaths"></div><div class="actions" id="filePages"></div>')
  const input=$('#fileQuery',p),list=$('#projectPaths',p),pages=$('#filePages',p)
  let version=0
  async function load(offset=0){
   const request=++version
   const result=await call('projectFiles',{id:s.id,query:input.value.trim(),offset})
   if(request!==version||!p.open||!list.isConnected||!current(s.id))return
   list.replaceChildren();pages.replaceChildren()
   if(!result.files.length)list.textContent=t('没有匹配的文件')
   for(const {path} of result.files){
    const b=document.createElement('button');b.className='option';b.textContent=path
    on(b,()=>{if(current(s.id)){p.close();insert(path)}})
    list.append(b)
   }
   const page=(title,offset)=>{
    const b=document.createElement('button');b.className='btn';b.textContent=t(title);on(b,()=>load(offset));pages.append(b)
   }
   if(Number.isInteger(result.nextOffset)&&result.nextOffset>offset)page('下一页',result.nextOffset)
   if(offset)page('刷新并返回首页',0)
  }
  input.oninput=()=>load().catch(e=>{if(p.open&&list.isConnected)toast(e.message)})
  input.focus();await load()
 }
 async function detach(){
  const s=await ensure()
  if(!s.projectRootId||!current(s.id))return
  const p=modal(t('解除当前文件夹关联'),'<p>'+esc(s.projectName)+'</p><p class="meta">只移除当前聊天的文件夹读取权限，保留项目资料和原件。</p><div class="actions">'+button('stopDetach',t('取消'))+button('detachRoot',t('取消关联'))+'</div>')
  on('#stopDetach',()=>p.close(),p)
  on('#detachRoot',async()=>{
   if(!current(s.id))return
   await call('projectDetach',{id:s.id,confirmed:true})
   if(current(s.id)){p.close();await openChat(s.id)}
  },p)
 }
 return {showArchived,projectPanel,move,grants,files,detach}
}

function element(tag,css='',label){
 const n=document.createElement(tag)
 if(css)n.className=css
 if(label!=null)n.textContent=label
 return n
}
function action(label,fn){
 const b=element('button','btn',label)
 b.type='button';on(b,fn)
 return b
}

// Preview a small rectangle, with no type coercion and no assumption that
// the first record contains headers. Quoted fields can span physical lines.
function delimited(text,separator,truncated){
 const rows=[]
 let row=[],field='',inside=false,closed=false
 const endField=()=>{row.push(field);field='';closed=false}
 for(let i=0;i<text.length;i++){
  const c=text[i]
  if(inside){
   if(c!=='"')field+=c
   else if(text[i+1]==='"'){field+='"';i++}
   else{inside=false;closed=true}
   continue
  }
  if(c===separator)endField()
  else if(c==='\n'||c==='\r'){
   if(c==='\r'&&text[i+1]==='\n')i++
   endField();rows.push(row);row=[]
   if(rows.length===50)break
  }else if(closed)return null
  else if(c==='"'&&!field)inside=true
  else field+=c
 }
 if(!truncated&&rows.length<50){
  if(inside)return null
  if(row.length||field||closed){endField();rows.push(row)}
 }
 if(!rows.some(r=>r.length>1))return null
 return rows.map(r=>r.slice(0,30))
}
function grid(rows){
 const table=element('table'),head=table.createTHead().insertRow()
 const columns=Math.max(0,...rows.map(r=>r.length))
 head.append(element('th','',t('行')))
 for(let i=0;i<columns;i++){
  const label=(i>=26?'A':'')+String.fromCharCode(65+i%26)
  const th=element('th','',label);th.scope='col'
  head.append(th)
 }
 const body=table.createTBody()
 rows.forEach((values,i)=>{
  const row=body.insertRow()
  const th=element('th','',i+1);th.scope='row';row.append(th)
  for(let j=0;j<columns;j++)row.append(element('td','',values[j]??''))
 })
 return table
}

function renderPreview(result,body,tools,caption,info){
 const {kind,bytes,name}=result
 const parts=[name.split('.').at(-1).toUpperCase(),bytes>=1048576?(bytes/1048576).toFixed(1)+' MiB':
  bytes>=1024?(bytes/1024).toFixed(1)+' KiB':bytes+' B']
 const note=message=>{info.textContent=message}
 body.replaceChildren()
 if(kind==='image'&&['image/png','image/jpeg'].includes(result.mime)){
  const img=element('img')
  img.alt=name;img.decoding='async'
  img.onerror=()=>{if(img.isConnected)note('图片无法显示，请核对本地原件。')}
  img.src='data:'+result.mime+';base64,'+result.base64
  parts.push(result.width+' × '+result.height)
  body.append(img)
  const zoom=action('原始尺寸',()=>{
   const full=img.classList.toggle('original')
   zoom.textContent=full?'适合窗口':'原始尺寸'
  })
  tools.append(zoom)
 }else if(kind==='text'){
  const raw=element('pre','',result.text||'文件为空。')
  const delimiter=/\.csv$/i.test(name)?',':/\.tsv$/i.test(name)?'\t':null
  const rows=delimiter&&delimited(result.text,delimiter,result.truncated)
  const partial=result.truncated?'仅预览开头 64 KiB。':''
  if(rows){
   const table=grid(rows)
   const toggle=action('查看文本',()=>show(!table.isConnected))
   function show(tableMode){
    body.replaceChildren(tableMode?table:raw)
    toggle.textContent=tableMode?'查看文本':'表格视图'
    note(partial+(tableMode?'表格最多显示前 50 行、30 列。':''))
    body.scrollTo(0,0)
   }
   tools.append(toggle);show(true)
  }else{body.append(raw);note(partial)}
 }else if(kind==='workbook'){
  const first=result.sheets[0]
  parts.push(result.sheetCount+' 张工作表')
  if(first?.rows&&first.columns)parts.push(first.rows+' 行 × '+first.columns+' 列')
  body.append(grid(result.cells))
  note('首张工作表「'+result.sheet+'」左上角，最多 20 行、30 列。公式仅显示已有的计算结果。')
 }else{
  body.append(element('p','project-file-empty','此格式或文件大小暂不支持内容预览。'))
 }
 caption.textContent=parts.join(' · ')
}

// A separate dialog leaves search, scroll position and pending selections in
// the originating view intact. Nothing is read until a file is requested.
export function previewProjectFile({projectId,folderId,relative,dataFolderId,valid,paths=[relative],request=call}){
 if(!valid()||!paths.includes(relative))return
 const dlg=element('dialog','project-file-preview')
 const top=element('div','project-file-bar'),heading=element('div','project-file-heading')
 const title=element('h2'),caption=element('p','meta'),info=element('p','meta')
 const tools=element('div','project-file-tools'),body=element('div','project-file-content')
 const bottom=element('div','project-file-bar'),position=element('span','meta')
 let index=paths.indexOf(relative),ticket=0,verifying=false
 const live=()=>dlg.open&&valid()
 const close=()=>dlg.close()
 const previous=action('上一个',()=>load(index-1)),next=action('下一个',()=>load(index+1))
 const dismiss=action(t('关闭'),close)
 dismiss.title='关闭预览 (Esc)'
 previous.title='上一个文件 (Alt + ←)';next.title='下一个文件 (Alt + →)'
 heading.append(title,caption);top.append(heading,dismiss)
 body.tabIndex=0;body.setAttribute('role','region');body.setAttribute('aria-label','文件内容')
 dlg.setAttribute('aria-label','项目文件预览')
 info.setAttribute('role','status')
 bottom.append(tools)
 if(paths.length>1)bottom.append(previous,position,next)
 dlg.append(top,body,info,bottom)
 document.body.append(dlg)
 const owner=new MutationObserver(()=>{if(dlg.open&&!valid())close()})
 owner.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open']})
 async function checkGrant(){
  if(!live()||verifying)return
  verifying=true
  try{
   const result=await request('folderProjects')
   const current=result.projects.find(p=>!p.archived&&p.id===projectId)
   if(!current?.folders.some(f=>f.id===folderId&&f.dataFolderId===dataFolderId))close()
  }catch{close()}
  finally{verifying=false}
 }
 const timer=setInterval(checkGrant,5000)
 window.addEventListener('focus',checkGrant)
 dlg.addEventListener('close',()=>{
  ticket++;owner.disconnect();clearInterval(timer);window.removeEventListener('focus',checkGrant)
  dlg.replaceChildren();dlg.remove()
 },{once:true})
 dlg.addEventListener('keydown',event=>{
  if(!event.altKey||!['ArrowLeft','ArrowRight'].includes(event.key))return
  event.preventDefault();event.stopPropagation()
  load(index+(event.key==='ArrowLeft'?-1:1))
 })
 async function load(i){
  if(!live()||i<0||i>=paths.length)return
  const turn=++ticket
  index=i
  const relative=paths[i],name=relative.split(/[\\/]/).at(-1)
  title.textContent=name;caption.textContent='';info.textContent=''
  heading.title=relative
  position.textContent=(index+1)+' / '+paths.length
  if(tools.contains(document.activeElement)||index===0&&document.activeElement===previous||
     index===paths.length-1&&document.activeElement===next)body.focus({preventScroll:true})
  previous.disabled=index===0;next.disabled=index===paths.length-1
  tools.replaceChildren()
  body.replaceChildren(element('p','project-file-empty','正在读取本地文件…'))
  body.setAttribute('aria-busy','true')
  body.scrollTo(0,0)
  try{
   const result=await request('projectFolderFilePreview',{projectId,folderId,relative})
   if(!live()||ticket!==turn)return
   if(result.name!==name||result.dataFolderId!==dataFolderId)throw Error('文件或目录授权已更改，请刷新列表。')
   renderPreview(result,body,tools,caption,info)
   if(name!==relative)caption.textContent+=' · '+relative.slice(0,-name.length-1)
  }catch(e){
   if(!live()||ticket!==turn)return
   body.replaceChildren(element('p','project-file-empty',e.message||'当前文件不可用。'))
   tools.replaceChildren(action(t('重试'),()=>load(i)))
  }finally{if(ticket===turn)body.removeAttribute('aria-busy')}
 }
 dlg.showModal()
 load(index)
}
