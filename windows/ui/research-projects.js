import {t as uiText} from './locale.js'
// Project links describe ownership. Only the native directory picker grants read access.
export const syntheticTable=d=>d.source?.source==='synthetic_demonstration'
const links=d=>[...(d.linkedRecords||[]),...(d.folderRecords||[])]
const changed=(items,ids)=>items.size!==ids.length||ids.some(id=>!items.has(id))
const textOf=row=>row.name||row.title||'未命名'
const sourceSignature=d=>JSON.stringify([d.revision,d.sha256,d.linksFingerprint,
  links(d).map(r=>[r.id,r.recordRevision,r.linkRevision,r.reviewState]).sort()])

export function researchProjects({page,project,record,datasetId,datasets,records,plot,call,work,toast,
    openChat,openLiterature,refreshWorkspace,refresh,element:el,field,labeled,alive}){
  const dialog=el('dialog','nb-research')
  dialog.setAttribute('aria-label',uiText('研究项目'))
  const header=el('div','nb-row'),body=el('section','rp-body'),notice=el('div','rp-notice'),footer=el('div','nb-row rp-bottom')
  notice.setAttribute('role','alert')
  let pending=false,dirty=false,closed=false,owner,scope,mode=plot?'canvas':'scope'
  const valid=()=>!closed&&alive()&&dialog.isConnected
  const space=()=>el('span','nb-space')
  const hint=t=>el('p','nb-hint',t)
  const row=(...nodes)=>{const node=el('div','nb-row');node.append(...nodes);return node}
  const fail=e=>{if(valid())notice.textContent=e.message||String(e)}
  function action(title,fn,cls='btn'){
    const node=el('button',cls,title)
    node.type='button'
    node.onclick=async()=>{
      if(!valid()||pending||node.disabled)return
      notice.replaceChildren()
      try{await fn()}catch(e){fail(e)}
    }
    return node
  }
  function dispose(){
    closed=true
    if(dialog.open)dialog.close()
    dialog.remove()
  }
  function close(){
    if(pending)return
    if(!dirty)return dispose()
    const back=action(uiText('继续编辑'),()=>notice.replaceChildren())
    notice.replaceChildren(row('项目资料尚未保存。',space(),back,action(uiText('放弃修改'),dispose)))
    back.focus()
  }
  dialog.oncancel=e=>{e.preventDefault();close()}
  const exit=action(uiText('关闭'),close)
  dialog.append(header,body,notice,footer)
  page.append(dialog)
  dialog.showModal()
  const currentId=record?.id
  const matches=d=>!!currentId&&links(d).some(r=>r.id===currentId)
  const chosen=new Set(datasets.filter(d=>d.id===datasetId||matches(d)).map(d=>d.id))
  const guarded=[]
  const protect=node=>{guarded.push(node);return node}
  const tabs=[['scope','项目资料'],['canvas','多表绘图']].map(([key,title])=>{
    const tab=action(title,()=>{if(mode!==key){mode=key;draw()}},'nb-tab')
    tab.dataset.mode=key
    return tab
  })
  header.append(el('h2','',uiText('研究项目')),...tabs,space(),exit)
  body.append(hint('正在核对项目资料…'))
  exit.focus()
  async function task(fn){
    if(!valid()||pending)return
    pending=true
    body.inert=footer.inert=header.inert=true
    body.setAttribute('aria-busy','true')
    try{await work(fn)}
    finally{
      pending=false
      body.inert=footer.inert=header.inert=false
      body.removeAttribute('aria-busy')
    }
  }
  async function back(dataset){
    if(!valid())return
    dispose()
    try{
      if(dataset)await refresh(project,'data',dataset)
      else await refresh()
      await refreshWorkspace?.()
    }catch(e){toast(e.message||String(e))}
  }
  function confirm(title,description,run){
    const ok=action(title,()=>task(run),'btn primary')
    const cancel=action(uiText('取消'),()=>notice.replaceChildren())
    notice.replaceChildren(hint(description),row(space(),cancel,ok))
    cancel.focus()
  }
  function draw(){
    if(!valid()||!owner)return
    for(const tab of tabs){
      tab.setAttribute('aria-pressed',String(tab.dataset.mode===mode))
      tab.disabled=false
    }
    body.replaceChildren()
    footer.replaceChildren()
    guarded.length=0
    if(mode==='canvas')canvas()
    else configure()
    body.scrollTop=0
  }
  function configure(){
    const title=field(uiText('项目名称'))
    title.value=owner.name
    title.maxLength=100
    const picked=new Set(owner.literatureProjectIds)
    const folderIds=new Set(owner.folderProjectIds)
    const collections=el('section','rp-block'),folders=el('section','rp-block')
    const edit=action('保存资料',()=>task(async()=>{
      const changes={project_id:project,expected_revision:owner.revision,confirmed:true}
      if(title.value.trim()!==owner.name)changes.name=title.value.trim()
      if(changed(picked,owner.literatureProjectIds))changes.literatureProjectIds=Array.from(picked).sort()
      if(changed(folderIds,owner.folderProjectIds))changes.folderProjectIds=Array.from(folderIds).sort()
      await call('researchProjectConfigure',changes)
      dirty=false
      await back()
      toast('已保存项目资料')
    }),'btn primary')
    const count=hint('')
    const update=()=>{
      dirty=title.value.trim()!==owner.name||changed(picked,owner.literatureProjectIds)||changed(folderIds,owner.folderProjectIds)
      title.toggleAttribute('data-unsaved',dirty)
      edit.disabled=!dirty||!title.value.trim()||picked.size>100||folderIds.size>100
      for(const node of guarded)node.disabled=dirty
      tabs[1].disabled=dirty
      count.textContent=dirty?'请先保存项目资料再继续。':records.length+' 条记录 · '+datasets.length+' 份数据 · '+picked.size+' 个文献集合'
    }
    title.oninput=update
    const addItem=(list,label,ids,id,fixed=false,detail='',extra)=>{
      const input=el('input')
      input.type='checkbox'
      input.checked=ids.has(id)
      input.disabled=fixed
      input.setAttribute('aria-label',label)
      input.onchange=()=>{if(input.checked)ids.add(id);else ids.delete(id);update()}
      const name=el('label','rp-check')
      name.append(input,el('span','',label))
      const item=row(name)
      if(detail)item.append(hint(detail))
      if(extra)item.append(extra)
      list.append(item)
    }
    const projectChat=protect(action(uiText('项目对话'),()=>task(async()=>{
      const session=await call('researchCreateChat',{project_id:project})
      if(valid())await openChat(session.id)
    })))
    const start=row(labeled(uiText('项目名称'),title),projectChat)
    body.append(start)
    if(record){
      const linked=datasets.filter(matches)
      const context=row(el('strong','',record.payload.name),hint('v'+record.revision+' · '+linked.length+' 份关联数据'),space())
      if(linked.length)context.append(protect(action('关联数据绘图',()=>{mode='canvas';draw()},'rp-link')))
      context.classList.add('rp-current')
      body.append(context)
    }
    const granted=scope.workspaceProjects?.find(w=>w.id===project)?.folders||[]
    const available=new Map(scope.folders.map(f=>[f.id,f]))
    const canGrant=!available.has(project)&&!owner.archived
    const folderTop=row(el('h3','',uiText('项目文件夹')),space())
    if(canGrant)folderTop.append(protect(action(uiText('选择文件夹…'),()=>confirm('授权并关联',
      '原文件保留在本机。新授权将立即生效，允许此项目的 Agent 读取所选目录。请仅选择需要的研究目录。',async()=>{
        const selected=await call('projectOpen',{projectId:project,activate:false})
        if(!valid()||selected.canceled)return
        await back()
      }),'rp-link')))
    const folderList=el('div','rp-list')
    folders.append(folderTop,folderList)
    for(const item of scope.folders){
      const other=scope.projects.find(p=>p.id!==project&&p.folderProjectIds.includes(item.id))
      if(other)continue
      const own=granted.find(g=>g.id===item.id)
      const direct=item.id===project&&folderIds.has(item.id)
      addItem(folderList,textOf(own||item),folderIds,item.id,direct,direct?'当前授权':'')
    }
    for(const id of owner.folderProjectIds)if(!available.has(id))addItem(folderList,'已失效的文件夹关联',folderIds,id,false,'取消勾选可清理')
    if(!folderList.children.length)folderList.append(hint('尚未关联本机目录。'))
    folders.append(hint('授权目录与已导入的数据分开管理。请从侧栏项目中撤销目录权限。'))
    const litList=el('div','rp-list')
    collections.append(el('h3','',uiText('文献集合')),litList)
    for(const item of scope.literatureProjects){
      const open=openLiterature&&protect(action(uiText('查看'),()=>openLiterature(item.id),'rp-link'))
      if(open)open.setAttribute('aria-label','查看文献集合 '+textOf(item))
      addItem(litList,textOf(item),picked,item.id,false,'',open)
    }
    for(const id of owner.literatureProjectIds)if(!scope.literatureProjects.some(c=>c.id===id)){
      addItem(litList,'不可用的集合 · '+id.slice(0,8),picked,id,false,'取消勾选可清理')
    }
    if(!litList.children.length)litList.append(hint('请先在文献库新建集合。'))
    collections.append(hint('新对话自动选用唯一关联的可用集合。多选时请在聊天中核对范围，已有对话可能保留原选择。'))
    const grid=el('div','rp-grid')
    grid.append(folders,collections)
    body.append(grid,hint('项目对话会沿用当前项目，打开时不会发送消息或新增目录权限。'))
    footer.append(count,space(),edit)
    update()
  }
  function canvas(){
    const search=field('搜索数据、字段或关联记录','search')
    const list=el('section','rp-list rp-tables')
    const count=hint('')
    const plot=action('加入项目画布',()=>task(async()=>{
      const now=await call('notebookDatabaseState',{project_id:project})
      if(!valid())return
      const rows=new Map(now.datasets.map(d=>[d.id,d]))
      for(const d of datasets.filter(d=>chosen.has(d.id))){
        const next=rows.get(d.id)
        if(!next||sourceSignature(d)!==sourceSignature(next))throw Error('选中的数据或关联已变化，请关闭并刷新数据库后重选。')
      }
      const result=await call('labOpenCanvas',{project_id:project,dataset_ids:[...chosen],confirmed:true})
      if(valid())await openChat(result.id)
    }),'btn primary')
    const clear=action(uiText('清除选择'),()=>{chosen.clear();show()},'rp-link')
    const update=()=>{
      const demo=datasets.some(d=>chosen.has(d.id)&&syntheticTable(d))
      count.textContent='已选 '+chosen.size+' / '+datasets.length+' 份'+(demo?' · 包含合成演示':'')+(chosen.size>100?' · 每次最多 100 份':'')
      plot.disabled=!chosen.size||chosen.size>100
      clear.disabled=!chosen.size
    }
    function show(){
      list.replaceChildren()
      const query=search.value.trim().toLocaleLowerCase()
      for(const d of datasets){
        const names=links(d).map(r=>r.name)
        if(query&&![d.title,...d.fields,...names].join(' ').toLocaleLowerCase().includes(query))continue
        const box=el('input')
        box.type='checkbox'
        box.checked=chosen.has(d.id)
        box.setAttribute('aria-label',d.title)
        box.onchange=()=>{if(box.checked)chosen.add(d.id);else chosen.delete(d.id);update()}
        const label=el('label','rp-check')
        const info=el('div')
        const meta=[syntheticTable(d)?'合成演示':'',d.rows+' 行',d.fields.length+' 列','v'+d.revision,d.sha256?.slice(0,10),...names].filter(Boolean)
        info.append(el('strong','',d.title),hint(meta.join(' · ')),hint(d.fields.slice(0,8).join(' / ')+(d.fields.length>8?' …':'')))
        label.append(box,info)
        list.append(label)
      }
      if(!list.children.length)list.append(hint(query?'没有匹配的数据。':'此项目暂无可绘制的数据，请先导入表格。'))
      update()
    }
    search.oninput=show
    const demo=action('添加合成演示',()=>confirm('确认添加','在「'+owner.name+'」中保存 6 行虚构的温度与容量数据，包含一处缺失值。仅用于试用，不支持研究结论。',async()=>{
      const result=await call('notebookDatabaseDemo',{project_id:project,confirmed:true})
      await back(result.dataset.id)
    }),'rp-link')
    body.append(row(el('h3','',owner.name),space(),demo),hint('各表独立载入同一项目的绘图对话，保留已有数据和直接关联。打开后再选择曲线或发送绘图指令。'),
      row(search,clear),list)
    if(record&&datasets.some(matches))body.append(hint('已预选「'+record.payload.name+'」直接或通过文件夹关联的表格。可逐份调整，目录关联不代表逐行样品归属。'))
    footer.append(count,space(),plot)
    show()
  }
  call('researchProjects',{}).then(result=>{
    if(!valid())return
    scope=result
    owner=scope.projects.find(p=>p.id===project)
    if(!owner)throw Error('研究项目不可用，请刷新后重试。')
    if(owner.archived){owner=null;throw Error('请先在侧栏恢复此项目，再管理资料或打开画布。')}
    draw()
  }).catch(e=>{if(valid()){body.replaceChildren();fail(e)}})
  return dispose
}
