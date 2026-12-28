import {t as uiText} from './locale.js'
// Local catalogue and preview are independent of vision. Only an explicit,
// confirmed extraction may send the selected reference image to a provider.
const join = (...items) => items.filter(Boolean).join(' · ')
const extraLabels = {polarization:'极化曲线',mott_schottky:'Mott–Schottky 图',interferometry:'干涉曲线',composition:'组图'}
const kindName = item => extraLabels[item.kind] || item.label || item.kind
const stamp = item => ({kind:item.kind,sha256:item.reference.sha256,updatedAt:item.updatedAt})
function picture(reply) {
  if (!['image/png','image/jpeg'].includes(reply?.mime) || !reply.base64) throw Error('图片无法显示，请重新选择。')
  return 'data:'+reply.mime+';base64,'+reply.base64
}
async function imageData(file) {
  if (!file.size || file.size>12*1024**2) throw Error('请选择不超过 12 MB 的静态 PNG 或 JPEG。')
  const bytes=new Uint8Array(await file.slice(0,8).arrayBuffer())
  if (![137,80,78,71,13,10,26,10].every((v,i)=>v===bytes[i]) && !(bytes[0]===255&&bytes[1]===216&&bytes[2]===255))
    throw Error('仅支持 PNG 和 JPEG 图片。')
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=reader.onabort=()=>reject(Error('读取参考图失败，请重新选择。'))
    reader.onload=()=>resolve(String(reader.result).split(';base64,')[1])
    reader.readAsDataURL(file)
  })
}

export async function mountReference({modal,header,close,feedback,session,image,call,fresh,openChat,ui}) {
  const {el,button,select}=ui
  const {id,artifact}=session
  const readOnly=session.agentPermission==='read_only'
  const locked=session.editLocks?.style || (session.config?.plot_type==='custom' &&
    (session.labAnalysis || Object.values(session.editLocks||{}).some(Boolean)))
  const currentKind=artifact.project?.chartKind || session.config?.plot_type
  const original='data:image/png;base64,'+image
  const rpc=(method,params={})=>call(method,{id,...params})
  const host=modal.closest('.fg-card')
  const live=()=>modal.open&&modal.isConnected
  let library=[],kinds=[],refs=[],drafts=[],models=[],network=false
  let item=null,reference=null,draft=null,targetKind=currentKind,preview='',selected='',busy=false,cancellable=false
  let savedSkill='',savedKind='',refreshOnClose=false
  const body=el('div','fr-body'),footer=el('div','fr-footer')
  const stop=button(uiText('停止'),async()=>{
    if(!cancellable)return
    stop.disabled=true
    try {await rpc('cancelChat')} catch(e) {message(e.message,true)}
  })
  stop.hidden=true
  header.insertBefore(stop,close)
  modal.classList.add('fg-reference')
  modal.append(body,footer)
  modal.addEventListener('cancel',e=>{if(busy)e.preventDefault()})
  modal.addEventListener('close',()=>{
    if(refreshOnClose&&host?.isConnected)openChat(id)
  },{once:true})
  const pick=el('input')
  pick.type='file'
  pick.accept='image/png,image/jpeg'
  pick.hidden=true
  pick.addEventListener('change',()=>{ingest([...pick.files]);pick.value=''})
  const choose=button('导入图片…',()=>pick.click())
  choose.disabled=readOnly
  const picker=select('选择参考图',[],'')
  picker.addEventListener('change',()=>run('正在打开参考图…',()=>show(picker.value)))
  const source=el('input','field')
  source.maxLength=500
  source.setAttribute('aria-label','参考图来源')
  source.placeholder='来源（可选），如论文标题、DOI 或图号'
  source.disabled=readOnly
  const model=select('分析模型',[],'')
  const compare=el('div','fr-compare')
  const referenceBox=el('section','fr-side'),targetBox=el('section','fr-side')
  const referenceView=el('div','fr-image'),targetView=el('div','fr-image')
  const referenceLabel=el('div','fg-hint'),targetLabel=el('div','fg-hint')
  const switchView=button('查看原图',()=>renderResult(switchView.getAttribute('aria-pressed')!=='true'),'fg-tab')
  const targetHeader=el('div','fg-row')
  targetHeader.append(targetLabel,switchView)
  referenceBox.append(referenceLabel,referenceView)
  targetBox.append(targetHeader,targetView)
  compare.append(referenceBox,targetBox)
  const sources=el('div','fg-row fr-source')
  sources.append(picker,choose,pick)
  const info=el('div','fr-info'),actions=el('div','fr-actions')
  const helper=el('div','fg-hint fr-help')
  body.append(sources,compare,info)
  footer.append(helper,actions)
  function message(text,error=false){
    feedback.classList.toggle('fr-error',error)
    feedback.textContent=text
  }
  function stage(text,canStop=false) {
    message(text)
    cancellable=canStop
    stop.hidden=!canStop
    stop.disabled=false
  }
  async function run(label,action) {
    if(!live()||busy)return
    busy=true
    body.inert=footer.inert=close.disabled=true
    body.setAttribute('aria-busy','true')
    stage(label)
    try{
      await action()
      if(live()&&!feedback.classList.contains('fr-notice'))message('')
    }catch(e){
      if(live())message(e.message||String(e),true)
    }finally{
      feedback.classList.remove('fr-notice')
      body.inert=footer.inert=close.disabled=cancellable=busy=false
      body.removeAttribute('aria-busy')
      stop.hidden=true
    }
  }
  function notice(text){
    message(text)
    feedback.classList.add('fr-notice')
  }
  function setImage(node,url,alt) {
    const img=el('img')
    img.alt=alt
    img.src=url
    node.replaceChildren(img)
  }
  function renderResult(after) {
    targetLabel.textContent=after?'应用后预览':'当前图表'
    switchView.hidden=!preview
    switchView.setAttribute('aria-pressed',String(after))
    switchView.textContent=after?'查看原图':'查看预览'
    setImage(targetView,after?preview:original,targetLabel.textContent)
  }
  function updatePicker(){
    picker.replaceChildren()
    const add=(parent,value,title)=>{
      const o=el('option','',title)
      o.value=value
      parent.append(o)
    }
    add(picker,'','选择参考图…')
    for (const [label,list] of [
      ['按图型保存',library.map(x=>['lib:'+x.kind,join(kindName(x),x.name)])],
      ['已导入此聊天',refs.map(x=>['img:'+x.referenceId,x.name])],
      ['当前版本的草稿',drafts.map(x=>['draft:'+x.draftId,join(x.name,'剩余 '+Math.max(1,Math.ceil((x.expiresAt-Date.now())/60000))+' 分钟')])]
    ]) {
      if(!list.length)continue
      const group=el('optgroup')
      group.label=label
      for(const [value,title] of list)add(group,value,title)
      picker.append(group)
    }
    picker.disabled=!refs.length&&!library.length&&!drafts.length
    picker.value=selected
  }
  async function catalogue(){
    const [state,index]=await Promise.all([rpc('referenceStyleState'),call('styleReferenceLibrary',{})])
    refs=state.references
    drafts=state.drafts.filter(d=>d.targetArtifactId===artifact.id&&d.targetFigureId===session.activeFigureId&&d.expiresAt>Date.now()).reverse()
    library=index.items
    kinds=[...index.kinds,...library.filter(x=>!index.kinds.some(y=>y.kind===x.kind))]
    updatePicker()
  }
  const active=()=>library.find(x=>x.kind===currentKind)
  async function show(value){
    selected=picker.value=value
    item=library.find(x=>'lib:'+x.kind===value)
    draft=drafts.find(x=>'draft:'+x.draftId===value)
    reference=item?.reference||draft?.reference||refs.find(x=>'img:'+x.referenceId===value)
    targetKind=item?.kind||currentKind
    source.value=draft?.provenance?.source||item?.provenance?.source||reference?.source||''
    if(source.value.startsWith('聊天图片：'))source.value=''
    savedSkill=savedKind=preview=''
    referenceView.replaceChildren()
    referenceLabel.textContent=join('参考图片',reference&&reference.width+' × '+reference.height)
    if(!reference){
      referenceView.append(el('span','fg-hint',readOnly?'没有可用的参考图':'拖入或按 Ctrl + V 粘贴图片'))
    }
    render()
    if(!reference)return
    const key=item?{referenceKind:item.kind}:{datasetId:reference.referenceId}
    const data=await rpc('windows.figure',key)
    if(!live())return
    setImage(referenceView,picture(data),'参考图 · '+reference.name)
    if(draft?.preview?.png)await previewImage()
  }
  function ingest(files){
    if(readOnly||busy||!files.length)return
    run('正在导入图片…',async()=>{
      if(files.length!==1)throw Error('请一次选择一张参考图。')
      const [file]=files
      const base64=await imageData(file)
      if(!live())return
      const value=await rpc('importChatImage',{base64,name:file.name})
      await catalogue()
      await show('img:'+value.referenceId)
    })
  }
  modal.addEventListener('paste',event=>{
    const files=[...(event.clipboardData?.files||[])]
    if(!files.length)return
    event.preventDefault()
    event.stopPropagation()
    ingest(files)
  })
  for(const type of ['dragover','drop'])modal.addEventListener(type,event=>{
    if(!event.dataTransfer?.types.includes('Files'))return
    event.preventDefault()
    if(type==='drop')ingest([...event.dataTransfer.files])
    else event.dataTransfer.dropEffect=readOnly||busy?'none':'copy'
  })
  async function previewImage(){
    const value=await rpc('windows.figure',{draftId:draft.draftId})
    if(!live())return
    preview=picture(value)
    render()
  }
  async function localPreview(){
    if(!live()||!await fresh())return
    if(!draft&&item) {
      draft=await rpc('loadStyleReference',{...stamp(item),asDraft:true})
      reference=draft.reference
      await catalogue()
      render()
    }
    if(!live()||!draft)return
    stage('正在用当前数据生成预览…',true)
    preview=''
    render()
    draft=await rpc('previewReferenceStyle',{draftId:draft.draftId})
    stage('正在读取预览…')
    await previewImage()
  }
  function analyze(){
    const picked=models.find(x=>x.id===model.value)
    if(!reference||!picked||!network||readOnly)return
    if(!confirm('将参考图「'+reference.name+'」发送给 '+picked.title+'，提取配色、字体与线条？\n\n图片上的全部文字和数据也会随图片发送。当前图的计算数据与来源备注留在本机。'))return
    run('正在检查当前图…',async()=>{
      if(!await fresh())return
      const ref=item&&!draft?await rpc('loadStyleReference',stamp(item)):reference
      if(!live())return
      stage('正在提取参考图外观…',true)
      const result=await rpc('analyzeReferenceStyle',{referenceId:ref.referenceId,model:picked.id,source:source.value.trim(),confirmed:true})
      if(!live())return
      stage('正在整理草稿…')
      await catalogue()
      await show('draft:'+result.draftId)
      if(!locked)await localPreview()
    })
  }
  function remove(){
    if(!confirm('移除「'+kindName(item)+'」的参考图？\n\n之后同类图不再自动使用此参考。已绘制的图、聊天图片和其他图型不受影响。'))return
    run('正在移除参考…',async()=>{
      await rpc('removeStyleReference',stamp(item))
      await catalogue()
      await show('')
      notice('已取消此图型的参考。')
    })
  }
  function save(kind){
    const existing=library.find(x=>x.kind===kind)
    if(!kind||!draft)return
    if(existing&&!confirm('替换「'+kindName(existing)+'」的参考「'+existing.name+'」？之后新绘制的同类图会自动复用新参考。'))return
    run('正在保存参考…',async()=>{
      const result=await rpc('saveStyleReference',{draftId:draft.draftId,chartKind:kind})
      refreshOnClose=true
      targetKind=savedKind=result.entry.kind
      await catalogue()
      render()
      notice('已设为「'+kindName(library.find(x=>x.kind===savedKind)||result.entry)+'」的参考。')
    })
  }
  function apply(){
    if(!preview||!draft||locked||readOnly)return
    const prior=active()
    const note=prior&&item?.kind!==prior.kind?'同时替换「'+kindName(prior)+'」的自动参考。':
      currentKind==='custom'?'如能识别图型，新样式会设为同类图的自动参考。':'后续绘制同类图会自动复用该参考。'
    if(!confirm('按预览生成新版本？原图可在版本列表中查看。\n\n'+note))return
    run('正在绘制新版本…',async()=>{
      if(!await fresh())return
      const result=await rpc('applyReferenceStyle',{draftId:draft.draftId})
      if(!live())return
      refreshOnClose=false
      modal.close()
      await openChat(result.id)
    })
  }
  function disclosure(title){
    const box=el('details','fg-disclosure')
    box.append(el('summary','',title))
    info.append(box)
    return box
  }
  function extraction(target){
    const row=el('div','fg-row fr-extract')
    const extract=button(draft||item?'重新提取':'提取并预览',analyze,draft||item?'btn':'btn primary')
    extract.disabled=readOnly||!models.length||!network
    if(models.length)row.append(model)
    row.append(extract)
    const help=!network?'模型离线。可直接使用已保存的参考。提取新样式需在设置中启用云端模型。':
      !models.length?'请在设置中配置支持图片的模型。':'确认后只发送所选参考图，保留当前图的数据、标签和单位。'
    target.append(source,row,el('div','fg-hint',help))
  }
  function saveControls(){
    const box=disclosure('保存为图型参考或绘图 Skill')
    const row=el('div','fg-row fr-save')
    const choices=kinds.map(x=>[x.kind,kindName(x)])
    const custom=el('input','field')
    custom.maxLength=60
    custom.placeholder='新图型名称'
    custom.setAttribute('aria-label','新图型名称')
    const chooser=select('保存到图型',[...choices,['','新图型…']],choices.some(([id])=>id===targetKind)?targetKind:'')
    const value=()=>chooser.value||custom.value.trim()
    const commit=button('设为此图型参考',()=>save(value()))
    const update=()=>{
      custom.hidden=!!chooser.value
      const done=value()&&(value()===savedKind||item?.kind===value())
      commit.disabled=readOnly||!value()||!!done
      commit.textContent=done?'已保存':'设为此图型参考'
    }
    chooser.addEventListener('change',update)
    custom.addEventListener('input',update)
    update()
    row.append(chooser,custom,commit)
    const skillRow=el('div','fg-row fr-save')
    const name=el('input','field')
    name.maxLength=80
    name.value=savedSkill||draft.name
    name.setAttribute('aria-label','绘图 Skill 名称')
    name.placeholder='绘图 Skill 名称'
    const skill=button(savedSkill?'已存为 Skill':'另存为 Skill',()=>{
      if(!name.value.trim())return message('请填写绘图 Skill 名称。',true)
      run('正在保存绘图 Skill…',async()=>{
        const value=await rpc('saveReferenceStyle',{draftId:draft.draftId,name:name.value.trim()})
        savedSkill=value.skill.name
        name.disabled=skill.disabled=true
        skill.textContent='已存为 Skill'
        notice('已保存「'+savedSkill+'」，可在绘图 Skill 中启用。')
      })
    })
    name.disabled=skill.disabled=!!savedSkill||readOnly
    skillRow.append(name,skill)
    box.append(row,el('div','fg-hint','每种图保留一个参考。以后新绘制的同类图会自动复用，不更改现有图。'),
      skillRow,el('div','fg-hint','Skill 仅保存外观规则，可按需启用。'))
  }
  function render(){
    renderResult(!!preview)
    info.replaceChildren()
    actions.replaceChildren()
    const style=draft||item
    if(style){
      const row=el('div','fg-row fr-style')
      row.append(el('strong','',style.name))
      const defaults=style.styleDefaults
      const swatches=el('div','fr-colors')
      for(const hex of defaults.palette_colors||[]){
        if(!/^#[a-f0-9]{6}$/i.test(hex))continue
        const color=el('span')
        color.style.backgroundColor=hex
        color.title=hex
        swatches.append(color)
      }
      row.append(swatches)
      if(item&&!readOnly)row.append(button('移除参考',remove,'fg-tab fr-remove'))
      info.append(row)
      const detail=join(defaults.font_family,defaults.font_pt&&defaults.font_pt+' pt',
        defaults.line_pt&&'线宽 '+defaults.line_pt+' pt',style.provenance?.source||style.reference.source)
      if(detail)info.append(el('div','fg-hint fr-description',detail))
      const notes=[...new Set([...(draft?.caveats||item?.provenance?.caveats||[]),...(draft?.preview?.warnings||[])])]
      if(notes.length||draft?.description){
        const panel=disclosure('样式说明与限制')
        for(const note of [draft?.description,...notes].filter(Boolean))panel.append(el('div','fg-hint',note))
      }
      if(draft&&!readOnly)saveControls()
      if(!readOnly)extraction(disclosure('从参考图片重新提取'))
      if(!preview)actions.append(button('本地预览',()=>run('正在读取样式…',localPreview),'btn primary'))
      else actions.append(button('应用到当前图',apply,'btn primary'))
      actions.firstChild.disabled=!!locked||readOnly
    }else if(reference&&!readOnly)extraction(info)
    const description=readOnly?'当前对话为只读模式。':locked?'样式已锁定，解除锁定后可预览并应用。':
      preview?(session.config?.plot_type==='composition'?'只更新组图中的图表副本，保留独立源图、图片与布局。':'保留当前图的数据、标签和单位，应用后生成新版本。'):style?'在本机预览，无需重新发送图片。':
      reference?'图片已保存在当前聊天中。':'支持 PNG 和 JPEG，单张不超过 12 MB。'
    helper.textContent=description
  }
  await run('正在读取参考库…',async()=>{
    const settings=await call('settingsGet',{})
    const providers=new Set(settings.configuredProviders)
    network=settings.networkMode==='cloud'
    models=(settings.modelOptions?.models||[]).filter(m=>m.vision&&!m.unavailable&&
      (settings.commercial?.channel==='managed'?settings.commercial.connected&&settings.commercial.modelIDs.includes(m.id):providers.has(m.provider)))
    for(const entry of models){
      const option=el('option','',entry.title)
      option.value=entry.id
      model.append(option)
    }
    if(models.some(x=>x.id===settings.model))model.value=settings.model
    await catalogue()
    const preferred=active()||library[0]
    if(live())await show(preferred?'lib:'+preferred.kind:refs.length?'img:'+refs.at(-1).referenceId:'')
  })
}
