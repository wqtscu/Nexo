import {t as uiText} from './locale.js'
// Project-scoped battery tools. Only the native picker grants input access.
// Stored results are opened by record membership, never via a filesystem path.
const el=(type,cls='',text='')=>{
  const node=document.createElement(type)
  node.className=cls
  if(text!=='')node.textContent=text
  return node
}
function row(...children){const node=el('div','nb-row');node.append(...children);return node}
function label(title,control,help){
  const node=el('label','bk-field',title)
  node.append(control)
  if(help)node.append(el('small','',help))
  return node
}
function choose(title,items,value,change){
  const node=el('select','field')
  node.setAttribute('aria-label',title)
  for(const [id,text] of items)node.add(new Option(text,id))
  if(items.some(([id])=>id===value))node.value=value
  node.onchange=()=>change(node.value)
  return node
}
function more(title,...children){
  const node=el('details','bk-more')
  node.append(el('summary','',title),...children)
  return node
}
const spacer=()=>el('span','nb-space')
const hint=text=>el('p','nb-hint',text)
const errorText=e=>String(e?.message||e)
const shortName=path=>path.split(/[\\/]/).pop()
const pickColumn=f=>f.kind==='column'||f.kind==='optional_column'
const optionsFor=tool=>Object.fromEntries(tool.fields.map(f=>[f.id,f.default]))
const today=()=>{
  const d=new Date()
  return [d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
}
const isResult=r=>r.payload?.batteryAnalysis?.pack==='battery'
const sourceOK=r=>['experiment','operation','test'].includes(r.kind)&&r.state==='confirmed'&&
  r.payload.entryType!=='protocol'&&r.payload.status!=='archived'

export function batteryPanel({page,call,toast,project,records=[],assets=[],recordId,onClose}){
  const panel=el('section','nb-battery')
  panel.setAttribute('aria-label','电池研究包')
  const tabs=el('div','nb-row bk-tabs'), body=el('div','bk-body'),side=el('aside','bk-side')
  const main=el('div','bk-main'),content=el('div','bk-content')
  const status=el('div','nb-row bk-status'),notice=el('div','bk-alert')
  status.setAttribute('role','status')
  notice.setAttribute('role','alert')
  let active=true,busy=false,generation=0,stop=false,tab='tools'
  let catalog,owner,profile,tool,options,card,query='',direction,role
  let batch=[],focusFile=0,history=[],selected,source='',sources=[]
  const drafts=new Map()
  const alive=()=>active&&panel.isConnected
  const dispose=()=>{active=false;generation++;stop=true;panel.remove()}
  const fail=e=>{if(alive())notice.textContent=errorText(e)}
  const button=(text,action,cls='btn')=>{
    const node=el('button',cls,text)
    node.type='button'
    node.onclick=async()=>{
      if(!alive()||node.disabled)return
      notice.replaceChildren()
      try{await action(node)}catch(e){if(node.isConnected)fail(e)}
    }
    return node
  }
  async function leave(id){
    if(busy||!alive())return
    if([...drafts.values()].some(values=>Object.values(values).some(v=>v.trim()))){
      const discard=button('放弃填写',()=>{drafts.clear();return leave(id)})
      const back=button(uiText('继续编辑'),()=>notice.replaceChildren())
      notice.replaceChildren(row('卡片还有未保存的内容。',spacer(),back,discard))
      back.focus()
      return
    }
    dispose()
    try{await onClose(id)}catch(e){toast(errorText(e))}
  }
  const done=button(uiText('完成'),()=>leave())
  const enabled=el('input')
  enabled.type='checkbox'
  enabled.onchange=()=>saveProfile({...profile,enabled:enabled.checked}).catch(fail)
  const toggle=el('label','nb-row bk-enable')
  toggle.append(enabled,'启用本地工具')
  toggle.hidden=true
  const top=row(el('h2','','电池研究包'),tabs,spacer(),toggle,done)
  top.classList.add('bk-top')
  panel.append(top,notice,body,status)
  body.append(side,main)
  main.append(content)
  page.append(panel)
  done.focus()
  panel.onkeydown=e=>{
    if(e.key!=='Escape'||e.isComposing||e.defaultPrevented)return
    e.stopPropagation()
    if(notice.querySelector('button'))notice.replaceChildren()
    else leave()
  }
  function lock(value){
    busy=value
    body.inert=tabs.inert=done.disabled=enabled.disabled=value
    panel.setAttribute('aria-busy',String(value))
    if(!value)status.replaceChildren()
  }
  async function saveProfile(next){
    if(busy)return
    lock(true)
    try{
      const saved=await call('notebookBatteryProfile',{project_id:project,expected_revision:owner.revision,profile:next,confirmed:true})
      if(!alive())return
      owner=saved
      profile=saved.payload.batteryProfile
      toast('已保存此项目的偏好')
    }finally{if(alive()){lock(false);render()}}
  }
  function render(){
    if(!alive())return
    toggle.hidden=false
    enabled.checked=profile.enabled
    tabs.replaceChildren()
    for(const [id,text] of [['tools','分析工具'],['cards','实验卡片'],['history','分析记录']]){
      const btn=button(text,()=>{if(tab!==id){tab=id;render()}},'bk-tab')
      btn.setAttribute('aria-pressed',String(tab===id))
      tabs.append(btn)
    }
    side.replaceChildren()
    content.replaceChildren()
    main.scrollTop=0
    if(tab==='tools')drawTool()
    else if(tab==='cards')drawCards()
    else drawHistory()
  }
  function menu(items,id,name,select){
    const list=el('div','bk-list')
    let group=''
    for(const item of items){
      if(item.group&&item.group!==group)list.append(el('small','bk-group',group=item.group))
      const btn=button(item.title,()=>select(item.id),'bk-nav')
      btn.setAttribute('aria-pressed',String(id===item.id))
      if(item.note)btn.append(el('small','',item.note))
      list.append(btn)
    }
    const compact=choose(name,items.map(i=>[i.id,i.title]),id,select)
    compact.classList.add('bk-compact')
    if(items.length)side.append(list,compact)
    else side.append(hint('没有匹配项'))
  }

  function drawTool(){
    const tools=catalog.tools.flatMap((t,i,a)=>a.findIndex(k=>k.category===t.category)===i?
      a.filter(k=>k.category===t.category).map(k=>({...k,group:k.category})):[])
    menu(tools,tool.id,'选择工具',id=>{
      if(tool.id===id)return
      generation++
      batch=[]
      tool=catalog.tools.find(t=>t.id===id)
      options=optionsFor(tool)
      render()
    })
    const pick=button(batch.length?'重新选择':'选择文件',pickFiles,batch.length?'btn':'btn primary')
    pick.disabled=!profile.enabled
    content.append(row(el('h2','',tool.title),spacer(),pick),hint(tool.summary+' · '+tool.formats.join(' / ').toUpperCase()))
    if(!profile.enabled)content.append(el('p','bk-note','此项目已停用本地分析。请先勾选「启用本地工具」。'))
    if(!batch.length){
      const start=el('div','bk-start')
      start.append(el('h3','','选择本机数据，核对字段与单位'),hint('单个文件不超过 32 MiB。每批最多 12 个文件，共用同一组参数。'))
      content.append(start)
    }else{
      drawFiles()
      drawFields()
    }
    content.append(hint(tool.limits),more('方法与开源组件',hint(tool.engine+' · 本机计算，无需调用模型。版本、参数和输入文件校验值随记录保存。')))
  }
  async function pickFiles(){
    const token=++generation
    lock(true)
    try{
      // The native file dialog revokes the old batch even when cancelled.
      batch=[]
      focusFile=0
      for(const f of tool.fields)if(pickColumn(f))options[f.id]=''
      const paths=await call('host.pickFiles',{purpose:'notebookBattery',title:'选择'+tool.title+'文件',extensions:tool.formats,multiple:true})
      if(!alive()||token!==generation||!paths?.length)return
      if(!Array.isArray(paths)||paths.length>12)throw Error('每批最多选择 12 个文件。')
      for(const path of new Set(paths)){
        status.textContent='正在核对表头 '+(batch.length+1)+' / '+paths.length+' · '+shortName(path)
        const file={path,name:shortName(path)}
        try{file.preview=await call('notebookBatteryPreview',{tool:tool.id,path})}
        catch(e){file.error=errorText(e)}
        if(!alive()||token!==generation)return
        batch.push(file)
      }
    }finally{if(alive()&&token===generation){lock(false);render()}}
  }
  function drawFiles(){
    const box=el('div','bk-files')
    const file=batch[focusFile]
    const title=batch.length===1?el('strong','',file.name):choose('预览文件',batch.map((b,i)=>[String(i),(i+1)+' / '+batch.length+' · '+b.name+(b.error?'（无法读取）':'')]),String(focusFile),i=>{focusFile=Number(i);render()})
    const remove=button('移除',()=>{batch.splice(focusFile,1);focusFile=0;render()},'bk-link')
    const head=row(title,spacer(),remove)
    box.append(head)
    const {columns=[],rows,sample=[]}=file.preview||{}
    if(columns.length){
      head.insertBefore(hint((file.preview.cells?.length?'全表 ':'')+rows+' 行 · '+columns.length+' 列'),remove)
      const wrap=el('div','bk-table'),table=el('table')
      const line=table.createTHead().insertRow()
      for(const name of columns)line.append(el('th','',name))
      for(const sampleRow of sample.slice(0,4)){
        const line=table.insertRow()
        for(const name of columns)line.append(el('td','',String(sampleRow[name]??'')))
      }
      wrap.append(table)
      box.append(wrap)
    }
    for(const b of batch)if(b.error)box.append(el('p','bk-error',b.name+' · '+b.error))
    if(batch.length>1)box.append(hint('共 '+batch.length+' 个文件，仅列出全部文件共有的列。请逐个核对单位。'))
    content.append(box)
  }
  function drawFields(){
    const fields=el('div','bk-fields')
    const common=(batch[0].preview?.columns||[]).filter(c=>batch.every(b=>b.preview?.columns.includes(c)))
    const multi=batch.find(file=>file.preview?.cells?.length)
    if(multi&&batch.length===1){
      const {cells,cellColumn}=multi.preview
      const entries=cells.map(c=>[c.id,c.id+' · '+c.rows+' 行'])
      const cell=choose('样品',[['','请选择样品'],...entries],multi.cellId||'',id=>{multi.cellId=id;validate()})
      fields.append(label('样品',cell,'上方预览为全表。仅分析 '+cellColumn+' 匹配的行。'))
      content.append(hint('保存所选样品数据。导出原始表子集，可在首行核对整表文件名、SHA-256 和筛选条件。'))
    }
    const run=button('运行并保存结果',runBatch,'btn primary')
    const check=hint('')
    function validate(){
      const cols=new Set()
      let reason=''
      for(const f of tool.fields){
        const val=options[f.id]
        if(f.kind==='column'&&!val){reason='请选择'+f.label;break}
        if(pickColumn(f)&&val){
          if(cols.has(val)){reason='不同字段需要选择不同的列';break}
          cols.add(val)
        }
        if(f.kind==='number'&&val){
          const max={prominence:1,wavelength:100}[f.id]||1e12
          if(!/^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(val)||!(Number(val)>0&&Number(val)<=max)){
            reason=f.label+' 需大于 0 且不超过 '+max
            break
          }
        }
      }
      if(batch.some(b=>b.error))reason='请移除无法读取的文件或重新选择'
      else if(multi&&batch.length>1)reason=multi.name+' 包含多个样品，请单独处理'
      else if(multi&&!multi.cellId)reason='请选择样品'
      else if(tool.fields.some(f=>f.kind==='column')&&!common.length)reason='文件没有共有列，请按表头分批处理'
      check.textContent=reason
      run.disabled=!profile.enabled||!!reason
    }
    for(const f of tool.fields){
      let control
      const set=v=>{options[f.id]=v;validate()}
      if(pickColumn(f)||f.kind==='choice'){
        const items=pickColumn(f)?['',...common]:f.options
        if(!items.includes(options[f.id]))options[f.id]=f.default
        control=choose(f.label,items.map(v=>[v,v||(f.kind==='column'?'选择列':'不分组')]),options[f.id],set)
      }else{
        control=el('input','field')
        control.inputMode='decimal'
        control.placeholder=uiText('可选')
        control.maxLength=100
        control.value=options[f.id]
        control.setAttribute('aria-label',f.label)
        control.oninput=()=>set(control.value.trim())
      }
      fields.append(label(f.label,control,f.help))
    }
    const link=choose('关联实验记录',[['','独立分析'],...sources.map(r=>[r.id,r.payload.name+' · v'+r.revision])],source,id=>{source=id})
    fields.append(label('关联实验记录',link))
    content.append(fields,row(hint(multi?'新建一条分析记录，保留样品子集与计算结果。':'每个文件新建一条分析记录，保留原文件与计算结果。'),spacer(),check,run))
    validate()
  }
  async function runBatch(){
    if(busy||!profile.enabled||!batch.length)return
    const multi=batch.find(file=>file.preview?.cells?.length)
    if(multi&&(batch.length!==1||!multi.cellId||!multi.preview.cells.some(c=>c.id===multi.cellId)))throw Error('请单独处理多样品文件并选择样品。')
    const linked=sources.find(r=>r.id===source)
    const params={project_id:project,tool:tool.id,options:{...options},confirmed:true}
    if(multi)params.cellId=multi.cellId
    if(linked)Object.assign(params,{record_id:linked.id,record_revision:linked.revision})
    const queue=[...batch],done=[],failed=[]
    const progress=el('progress'),line=el('span')
    progress.max=queue.length
    stop=false
    lock(true)
    status.append(progress,line,spacer())
    const pause=button('停止后续',b=>{stop=true;b.disabled=true;b.textContent='等待当前文件完成'})
    if(queue.length>1)status.append(pause)
    try{
      for(const file of queue){
        if(stop||!alive())break
        progress.value=done.length+failed.length
        line.textContent='本机计算 '+(progress.value+1)+' / '+queue.length+' · '+file.name
        pause.disabled=progress.value+1===queue.length
        try{
          const expectedSHA256=file.preview?.inputSHA256
          const result=await call('notebookBatteryRun',{...params,path:file.path,...(expectedSHA256?{expectedSHA256}:{})})
          if(!alive())return
          done.push(result)
          batch=batch.filter(b=>b!==file)
        }catch(e){failed.push(file.name+' · '+errorText(e))}
      }
    }finally{
      if(alive()){
        lock(false)
        focusFile=0
        if(done.length){
          history.unshift(...done)
          selected=done[0]
          tab='history'
        }
        render()
        const remaining=queue.length-done.length-failed.length
        const message='已保存 '+done.length+' 条分析记录'+(remaining?'，已停止后续 '+remaining+' 个文件':'')
        if(failed.length||remaining)notice.textContent=[message+'。可返回分析工具继续处理剩余文件。',...failed].join('\n')
        else toast(message)
      }
    }
  }

  function drawCards(){
    const search=el('input','field')
    search.type='search'
    search.placeholder='搜索卡片'
    search.setAttribute('aria-label','搜索卡片')
    search.value=query
    search.oninput=()=>{query=search.value;showList()}
    side.append(search)
    const score=c=>2*Number(c.directions.includes(direction))+Number(c.roles.includes(role))
    const save=button('记住偏好',()=>saveProfile({...profile,direction,role}))
    function showList(){
      side.replaceChildren(search)
      save.disabled=direction===profile.direction&&role===profile.role
      const filtered=catalog.cards.filter(c=>(c.title+c.group+c.hint).toLowerCase().includes(query.trim().toLowerCase())).sort((a,b)=>score(b)-score(a))
      if(!filtered.includes(card))card=filtered[0]
      menu(filtered.map(c=>({id:c.id,title:c.title})),card?.id,'选择实验卡片',id=>{
        card=catalog.cards.find(c=>c.id===id)
        showList()
      })
      form.replaceChildren()
      if(card)drawCard(form,card)
      else form.append(hint('没有匹配的实验卡片，请换一个搜索词。'))
    }
    const pref=(name,items,value,set)=>choose(name,items.map(i=>[i.id,i.title]),value,id=>{set(id);card=null;showList()})
    const form=el('div','bk-form')
    content.append(row(pref('研究方向',catalog.directions,direction,v=>direction=v),
      pref('研究身份',catalog.roles,role,v=>role=v),save),hint('根据研究方向和身份排序，所有卡片均可使用。'),form)
    showList()
  }
  function drawCard(form,item){
    if(!drafts.has(item.id))drafts.set(item.id,{})
    const values=drafts.get(item.id)
    const fields=el('div','bk-fields')
    for(const f of item.fields){
      const input=el('textarea','field')
      input.rows=2
      input.placeholder=f.placeholder
      input.value=values[f.id]||''
      input.oninput=()=>values[f.id]=input.value
      fields.append(label(f.label,input))
    }
    const text=()=>'\n'+item.title+'\n'+item.fields.map(f=>f.label+'：'+(values[f.id]?.trim()||'[待填写]')).join('\n')+'\n\n'
    const copy=button('复制内容',async()=>{
      const value=text()
      try{await navigator.clipboard.writeText(value)}
      catch{
        if(!form.isConnected)return
        const area=el('textarea','field')
        area.value=value
        area.readOnly=true
        form.append(area)
        area.select()
        if(!document.execCommand('copy'))throw Error('请按 Ctrl+C 复制已选内容。')
        area.remove()
      }
      if(alive())toast('已复制卡片内容')
    })
    const save=button('保存为计划',async()=>{
      const researchCards=[{pack:'battery',version:catalog.version,card:item.id,direction,role}]
      const payload={name:item.title,entryType:'entry',folder:'',status:'planned',experimentDate:today(),notes:text(),researchLinks:[],researchCards}
      lock(true)
      let created
      try{created=await call('notebookSave',{project_id:project,payload})}
      finally{if(alive())lock(false)}
      if(!alive())return
      drafts.delete(item.id)
      render()
      toast('已新建实验计划')
      await leave(created.id)
    },'btn primary')
    form.append(el('h2','',item.title),hint(item.hint),fields,row(spacer(),copy,save))
  }

  function drawHistory(){
    if(!history.length){
      side.append(hint('此项目暂无分析记录'))
      content.append(el('h2','',uiText('分析记录')),hint('运行工具后，可在这里查看结果、核对来源和导出文件。'),row(button('选择工具',()=>{tab='tools';render()})))
      return
    }
    selected=selected||history[0]
    const {record,report,assets:files,subset}=selected
    menu(history.map(({record:r})=>({id:r.id,title:r.payload.name,note:r.payload.experimentDate})),record.id,'选择分析记录',id=>{
      selected=history.find(item=>item.record.id===id)
      render()
    })
    const current=selected
    const visible=()=>alive()&&tab==='history'&&current===selected
    const sourceRef=report.sourceRecord
    content.append(row(el('h2','',record.payload.name),spacer(),button('打开记录',()=>leave(record.id))),
      hint([record.payload.experimentDate,sourceRef?'来源记录 · '+sourceRef.name+' · v'+sourceRef.revision:'独立分析',subset?subset.source+' · '+subset.column+' = '+subset.id+' · '+subset.selectedRows+' / '+subset.sourceRows+' 行':report.input?.name].filter(Boolean).join('  /  ')))
    const read=async asset=>{
      const data=await call('labOpenRecordAsset',{project_id:project,record_id:record.id,id:asset.id})
      if(!data?.base64||!asset.sha256||data.sha256!==asset.sha256||data.bytes!==asset.bytes)throw Error('附件校验失败，请重新打开记录。')
      return data
    }
    const figure=files.find(f=>f.name?.endsWith(' · figure.png')&&f.sha256!==report.input?.sha256)
    if(figure){
      const box=el('div','bk-figure','正在读取已存结果图…')
      content.append(box)
      read(figure).then(data=>{
        if(!visible()||!box.isConnected)return
        if(data.mime!=='image/png')throw Error('无法显示此图像格式。')
        const image=el('img')
        image.alt=record.payload.name+' · 分析结果'
        image.onerror=()=>{box.textContent='结果图无法显示，请导出后核对。'}
        image.src='data:image/png;base64,'+data.base64
        const zoom=button('',b=>{
          const large=box.classList.toggle('bk-zoom')
          b.title=large?'还原结果图':'放大结果图'
          b.setAttribute('aria-label',b.title)
        },'bk-zoom-btn')
        zoom.append(image)
        zoom.title='放大结果图'
        zoom.setAttribute('aria-label',zoom.title)
        box.replaceChildren(zoom)
      }).catch(e=>{if(box.isConnected)box.textContent=errorText(e)})
    }
    const summary=el('div','bk-summary')
    for(const s of Array.isArray(report.summary)?report.summary:[])summary.append(el('p','',s))
    for(const s of Array.isArray(report.cautions)?report.cautions:[])summary.append(hint(s))
    const exports=el('div','bk-exports')
    for(const asset of files){
      const save=button(uiText('导出'),async b=>{
        b.disabled=true
        try{
          const data=await read(asset)
          if(!visible()||!b.isConnected)return
          const saved=await call('host.save',{name:data.name,base64:data.base64})
          if(saved&&visible())toast('已导出 '+data.name)
        }finally{b.disabled=false}
      },'bk-link')
      save.setAttribute('aria-label','导出 '+asset.name)
      exports.append(row(el('span','',asset.name),spacer(),hint(Math.ceil(asset.bytes/1024)+' KB'),save))
    }
    const details=el('pre','',JSON.stringify(subset?{subset,...report}:report,null,2))
    content.append(summary,more('方法、参数与校验值',details))
    if(files.length)content.append(exports)
    if(files.length!==(record.payload.attachment_ids||[]).length)content.append(hint('部分附件不可用，请重新打开实验记录核对。'))
  }
  async function load(){
    status.textContent='正在读取电池研究包…'
    toggle.hidden=true
    try{
      const [pack,state]=await Promise.all([call('notebookBatteryCatalog',{}),call('notebookState',{project_id:project})])
      if(!alive())return
      owner=state.projects.find(p=>p.id===project)
      if(!owner||!pack?.tools?.length)throw Error('请检查当前项目与电池研究包。')
      catalog=pack
      profile={direction:'general',role:'general',enabled:true,...owner.payload.batteryProfile}
      direction=profile.direction
      role=profile.role
      tool=catalog.tools[0]
      options=optionsFor(tool)
      const rows=(state.records||[...records,...assets]).filter(r=>r.project_id===project)
      const byId=new Map(rows.filter(r=>r.kind==='asset').map(r=>[r.id,r.payload]))
      sources=rows.filter(sourceOK)
      source=sources.find(r=>r.id===recordId&&!isResult(r))?.id||''
      history=rows.filter(isResult).map(record=>({
        record,report:record.payload.batteryAnalysis,
        assets:(record.payload.attachment_ids||[]).flatMap(id=>{
          const item=byId.get(id)
          return item?[{id,name:item.filename,bytes:item.bytes,sha256:item.sha256}]:[]
        })
      }))
      selected=history.find(item=>item.record.id===recordId)
      if(selected)tab='history'
      render()
    }catch(e){fail(e)}
    finally{status.replaceChildren()}
  }
  load()
  return dispose
}
