import {t as uiText} from './locale.js'
import { inspection,compareVersions } from './figure-inspection.js'
import { mountCanvas } from './figure-canvas.js'
import { mountComposition } from './figure-composition.js'
import { mountReference } from './figure-reference.js'

// Only use the host's registered figure and native export dialogs. Never read a path in the web view.
function el(tag, cls = '', text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = String(text)
  return node
}
function button(title, fn, cls = 'btn') {
  const node = el('button', cls, title)
  node.type = 'button'
  node.addEventListener('click', fn)
  return node
}
function select(label, choices, value) {
  const node = el('select','field')
  node.setAttribute('aria-label',label)
  for (const [key, title] of choices) {
    const option = el('option','',title)
    option.value = key
    node.append(option)
  }
  node.value = value
  return node
}
function check(title, value) {
  const node = el('input')
  node.type = 'checkbox'
  node.checked = !!value
  node.setAttribute('aria-label',title)
  const label = el('label','fg-check')
  label.append(node,el('span','',title))
  return {node,label}
}
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
const join = parts => parts.filter(Boolean).join(' · ')
const palettes = {
  accessible:['色觉友好','#0072B2','#D55E00','#009E73','#CC79A7','#E69F00','#56B4E9','#333333','#8C564B'],
  blue_red:['蓝橙对照','#0072B2','#D55E00','#56B4E9','#CC79A7','#009E73','#E69F00','#333333','#8C564B'],
  nature_2025:['Nature 2025','#086a6d','#f44343','#4472c3','#ef908b'],
  nature_2026:['Nature 2026','#277ab9','#bb1f2f','#fcb797','#8ab9e5'],
  am_2025:['AM 2025','#5cb7ee','#c7cd6b','#a1a1a1','#e2ab44'],
  am_2026:['AM 2026','#fb6f6f','#4fbdff','#999999','#416b9b']
}
const presetTitles = {nature_compact:'Nature 紧凑',am_clear:'AM 清晰',nature_2025:'Nature 2025',
  nature_2026:'Nature 2026',am_2025:'AM 2025',am_2026:'AM 2026'}
const groups = {data:'数据与模板',axes:'坐标',curves:'曲线',text:'文字',legend:'图例',annotations:'标注',layout:'布局',code:'绘图代码'}
const axisKeys = new Set(['xlim','ylim','xscale','yscale','xtick_step','ytick_step'])

function evidence(data) {
  const pane = el('div','fg-evidence')
  const section = (title,value) => {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return
    const item = el('details','fg-disclosure')
    const pre = el('pre','',typeof value === 'string' ? value : JSON.stringify(value,null,2))
    item.append(el('summary','',title),pre)
    pane.append(item)
  }
  for (const info of data.inputs || []) {
    const block = el('div','fg-source')
    block.append(el('strong','',info.label || info.data || '输入数据'))
    if (info.input_sha256) block.append(el('small','','SHA-256 '+info.input_sha256))
    const source = data.calculations?.find?.(row => row.dataset_id === info.dataset_id)
    const clean = source?.steps?.find(step => step.method === 'complete_case')
    if (clean) block.append(el('div','',join([clean.input_rows+' 行输入',clean.used_rows+' 行参与计算',
      clean.omitted_rows?.length ? clean.omitted_rows.length+' 行剔除' : ''])))
    const summary = source?.steps?.find(step => step.method === 'descriptive_summary')
    if (summary?.fields?.length) {
      const table = el('table')
      const head = el('tr')
      for (const name of ['字段','样本数','均值','中位数','标准差']) head.append(el('th','',name))
      table.append(head)
      for (const field of summary.fields) {
        const row = el('tr')
        for (const key of ['column','n','mean','median','sd']) {
          const raw = field[key]
          const cell = el('td','',typeof raw === 'number' ? Number(raw.toPrecision(7)) : raw ?? '—')
          cell.title = String(raw ?? '')
          row.append(cell)
        }
        table.append(row)
      }
      const wrap = el('div','fg-table')
      wrap.append(table)
      block.append(wrap)
    }
    pane.append(block)
  }
  section('计算步骤与完整数值',data.calculations)
  section('原始输入信息',data.inputs)
  section('测量记录',data.measurements)
  section('图形参数',data.config)
  section('计算环境',data.environment)
  section('绘图代码',data.code)
  if (data.codeHash) pane.append(el('small','','绘图代码 SHA-256 '+data.codeHash))
  return pane
}

function editor(session, callbacks) {
  const original = session.config.style
  const draft = structuredClone(original)
  const locks = {...session.editLocks}
  const box = el('div','fg-editor')
  const bar = el('div','fg-row fg-locks')
  const fields = el('div','fg-grid')
  const controls = el('div','fg-row fg-actions')
  const inputs = new Map()
  const ranges = new Map()
  const guarded = []
  const apply = button('应用并保存新版本',submit,'btn primary')
  const reset = button('放弃更改',callbacks.reset)
  const status = el('span','fg-hint','')
  const presets = select('期刊预设',[['','选择预设…'],...Object.entries(presetTitles)],'')
  const palette = select('配色',[['custom','自定义'],...Object.entries(palettes).map(([id,[title]])=>[id,title])],
    draft.palette_colors ? 'custom' : draft.palette)
  const colors = el('div','fg-row fg-swatches')
  function protect(node,group='style') { guarded.push([node,group]); return node }
  function update() {
    for (const [node,group] of guarded) node.disabled = group === 'template' ? !!(locks.style || locks.data || session.labAnalysis) : !!locks[group]
    const modified = Object.keys(draft).some(key => !same(original[key],draft[key])) || !!presets.value && presets.value !== session.config.template
    callbacks.dirty(modified)
    apply.disabled = reset.disabled = !modified
    status.textContent = modified ? '更改尚未应用' : '留空使用自动值'
  }
  function bind(key, node, group, parse = () => node.value) {
    inputs.set(key,node)
    protect(node,group)
    node.addEventListener(node.tagName === 'SELECT' || node.type === 'checkbox' ? 'change' : 'input',()=>{
      draft[key]=parse()
      update()
    })
    return node
  }
  function field(parent,title,node,span=false) {
    const label = el('label','fg-field'+(span?' fg-wide':''))
    label.append(el('span','',title),node)
    parent.append(label)
  }
  function textField(key,title,span=false) {
    const node = el('input','field')
    node.type = 'text'
    node.setAttribute('aria-label',title)
    node.maxLength = 300
    node.value = draft[key] ?? ''
    node.placeholder = '自动'
    field(fields,title,bind(key,node,'style',()=>node.value || (key === 'title' ? '' : null)),span)
  }
  function numberInput(title,value,min,max) {
    const node=el('input','field')
    node.type='number'
    node.step='any'
    if (min!==undefined) node.min=String(min)
    if (max!==undefined) node.max=String(max)
    node.value=String(value ?? '')
    node.placeholder='自动'
    node.setAttribute('aria-label',title)
    return node
  }
  function numeric(key,title,minimum,maximum) {
    const node=numberInput(title,draft[key],minimum,maximum)
    field(fields,title,bind(key,node,'style',()=>node.value==='' ? null : Number(node.value)))
  }
  function drawColors() {
    colors.replaceChildren()
    const source = draft.palette_colors || palettes[draft.palette]?.slice(1) || []
    for (const [i,c] of source.entries()) {
      const pick = el('input')
      pick.type = 'color'
      pick.title = '系列 '+(i+1)+' 配色'
      pick.setAttribute('aria-label',pick.title)
      pick.disabled = !!locks.style
      pick.value = c
      pick.addEventListener('input',()=>{
        if (!draft.palette_colors) draft.palette_colors = [...source]
        draft.palette_colors[i]=pick.value
        palette.value='custom'
        update()
      })
      colors.append(pick)
    }
  }
  palette.addEventListener('change',()=>{
    if (palette.value === 'custom') {
      if (!draft.palette_colors) draft.palette_colors = palettes[draft.palette].slice(1)
    } else {
      draft.palette=palette.value
      draft.palette_colors=null
    }
    drawColors()
    update()
  })
  presets.addEventListener('change',()=>{
    const id = presets.value
    const am = id.startsWith('am_')
    const values = am ? [85,70,10,1,3,0.75] : [89,65,7,0.75,2.6,0.6]
    for (const [i,key] of ['width_mm','height_mm','font_pt','line_pt','marker_pt','spine_pt'].entries()) {
      draft[key]=id ? values[i] : original[key]
      if (inputs.has(key)) inputs.get(key).value=String(draft[key] ?? '')
    }
    draft.palette=id ? (palettes[id] ? id : 'accessible') : original.palette
    draft.palette_colors=id ? null : structuredClone(original.palette_colors)
    palette.value=draft.palette_colors ? 'custom' : draft.palette
    drawColors()
    update()
  })
  bar.append(el('span','fg-hint','锁定'))
  for (const [key,title] of [['data','数据'],['axes','坐标范围'],['style','样式']]) {
    const immutable = key === 'data' && !!session.labAnalysis
    const {node,label}=check(title,immutable || locks[key])
    node.disabled=immutable
    if (immutable) label.title='已归档的计算数据由实验工作台管理'
    node.addEventListener('change',async()=>{
      const value=node.checked
      node.checked=!!locks[key]
      if (!apply.disabled) { callbacks.warn('请先应用或放弃当前更改。');return }
      await callbacks.lock(key,value,()=>{
        node.checked=locks[key]=value
        drawColors()
        update()
      })
    })
    bar.append(label)
  }
  field(fields,'期刊预设',protect(presets,'template'))
  field(fields,'配色',protect(palette))
  drawColors()
  colors.classList.add('fg-wide')
  fields.append(colors)
  textField('title','图标题',true)
  textField('xlabel','横轴标题')
  textField('ylabel','纵轴标题')
  numeric('width_mm','宽度 (mm)',25,400)
  numeric('height_mm','高度 (mm)',20,300)
  numeric('font_pt','字号 (pt)',5,36)
  numeric('line_pt','线宽 (pt)',0.1,8)
  numeric('marker_pt','标记 (pt)',0,15)
  const legend=select('图例位置',[['best','自动'],['none','隐藏'],['upper right','右上'],['upper left','左上'],
    ['lower right','右下'],['lower left','左下'],['center','正中'],['center left','左侧'],['center right','右侧'],
    ['upper center','上方'],['lower center','下方']],draft.legend)
  field(fields,'图例位置',bind('legend',legend,'style'))
  const options = el('div','fg-row fg-wide')
  for(const [key,title] of [['grid','网格线'],['show_top','上边框'],['show_right','右边框']]){
    const {node,label}=check(title,draft[key])
    bind(key,node,'style',()=>node.checked)
    options.append(label)
  }
  fields.append(options)
  const axis=el('details','fg-disclosure')
  axis.append(el('summary','','坐标范围与刻度'))
  for (const [id,name] of [['x','横轴'],['y','纵轴']]) {
    const row=el('div','fg-grid fg-axis')
    for (const [index,side] of ['最小值','最大值'].entries()) {
      const title=name+side, key=id+'lim'
      const node=protect(numberInput(title,draft[key]?.[index]),'axes')
      field(row,title,node)
      ranges.set(key+index,node)
      node.addEventListener('input',()=>{
        const pair=[...(draft[key]||[null,null])]
        pair[index]=node.value==='' ? null : Number(node.value)
        draft[key]=pair.every(v=>v===null) ? null : pair
        update()
      })
    }
    const scale=select(name+'类型',[['linear','线性'],['log','对数']],draft[id+'scale'])
    field(row,name+'类型',bind(id+'scale',scale,'axes'))
    const step=numberInput(name+'刻度间距',draft[id+'tick_step'],0)
    field(row,name+'刻度间距',bind(id+'tick_step',step,'axes',()=>step.value==='' ? null : Number(step.value)))
    axis.append(row)
  }
  function submit() {
    const style={}
    for (const [key,value] of Object.entries(draft)) {
      if (!same(value,original[key])) {
        if (locks[axisKeys.has(key)?'axes':'style']) return callbacks.warn('请先解除对应的编辑锁。')
        style[key]=value
      }
    }
    for(const node of [...inputs.values(),...ranges.values()]){
      if(node.type==='number'&&!node.reportValidity())return
    }
    for(const [key,label] of [['x','横轴'],['y','纵轴']]){
      const [a,b]=draft[key+'lim']||[null,null]
      if(a!==null&&b!==null&&a>=b)return callbacks.warn(label+'最大值需大于最小值。')
      if(draft[key+'scale']==='log'&&[a,b].some(v=>v!==null&&v<=0))return callbacks.warn(label+'对数范围必须大于零。')
      if(draft[key+'tick_step']!==null&&draft[key+'tick_step']<=0)return callbacks.warn(label+'刻度间距必须大于零。')
    }
    const patch={style}
    if (presets.value && presets.value !== session.config.template) patch.template=presets.value
    if (Object.keys(style).length || patch.template) callbacks.apply(patch)
  }
  controls.append(status,reset,apply)
  box.append(bar,fields,axis,controls)
  update()
  return box
}

export async function figure({root,call,toast,session,openChat,fillPrompt,focusChart}) {
  const {artifact,activeFigureId,id}=session
  if (!artifact?.png) return ()=>{}
  const available=(session.figures || []).filter(item=>item.hasArtifact)
  const current=available.find(item=>item.id===activeFigureId)
  const name=current?.title || session.config?.style?.title || '当前图形'
  const versions=session.versions || []
  const last=session.lastEdit
  const canUndo=last?.afterId===artifact.id && versions.some(v=>v.id===last.beforeId)
  const editable=!!session.datasetId && !!session.config?.style && !['composition','custom'].includes(session.config.plot_type)
  let alive=true, busy=false, dirty=false, image='', selected='', details=null
  let panelID=0, dialog=null
  const page=el('details','fg-card')
  page.open=true
  const summary=el('summary','',join([name,'版本 '+artifact.versionNumber,artifact.rows && artifact.rows+' 行']))
  const preview=button('',expand,'fg-canvas')
  preview.setAttribute('aria-label','放大查看图形')
  preview.disabled=true
  const placeholder=el('span','fg-hint','正在读取图形…')
  preview.append(placeholder)
  const bar=el('div','fg-row fg-tools')
  const navigation=el('div','fg-row fg-nav')
  const selection=el('div','fg-row fg-selection')
  const status=el('div','fg-status')
  status.setAttribute('role','status')
  const body=el('div','fg-body')
  const tabs=new Map()
  function warn(message){
    if(!alive)return
    if(dialog?.open)dialog.querySelector('.fg-feedback').textContent=message
    else toast(message)
  }
  function failure(e){ warn(e?.message||String(e)) }
  async function work(message, action) {
    if(!alive||busy)return
    busy=true
    const modal=dialog?.open ? dialog : null
    if(modal){
      modal.inert=true
      modal.querySelector('.fg-feedback').textContent=message==='正在识别选区…'?'':message
    }
    page.inert=true
    page.setAttribute('aria-busy','true')
    status.textContent=message
    try {
      await action()
      if(modal?.open)modal.querySelector('.fg-feedback').textContent=''
    } catch(e){failure(e)}
    finally {
      status.textContent=''
      page.removeAttribute('aria-busy')
      page.inert=false
      if(modal)modal.inert=false
      busy=false
    }
  }
  async function fresh() {
    const wb=await call('workbenchState',{id})
    if(wb.artifactId!==artifact.id)throw Error('当前图形已更新，请重新打开工作台。')
    return alive
  }
  function change(method,params) {
    if(dirty&&method!=='editConfig'){warn('请先应用或放弃当前更改。');return}
    const rendering=['editConfig','quickEdit','applySketch','saveComposition'].includes(method)
    return work(rendering?'正在绘制新版本…':'正在切换图形…',async()=>{
      if(!await fresh())return
      const next=await call(method,{id,...params})
      if(alive)await openChat(next.id)
    })
  }
  function lock(key,value,done) {
    return work('正在更新编辑锁…',async()=>{
      if(!await fresh())return
      const result=await call('setEditLocks',{id,locks:{[key]:value}})
      if(alive){
        session.editLocks={...result.editLocks}
        done()
      }
    })
  }
  const ui={el,button,select,check}
  const composite=session.config?.plot_type==='composition'
  let focused=session.focusMode==='chart'
  const focus=button('',()=>work('正在切换视图…',()=>setFocus(!focused)),'fg-tab')
  function displayFocus(){
    focus.textContent=focused?'返回聊天':'专注图表'
    focus.setAttribute('aria-pressed',String(focused))
    if(focusChart)focusChart(focused)
    else root.closest('.chatView')?.classList.toggle('figure-focus',focused)
  }
  async function setFocus(value){
    const saved=await call('focusMode',{id,mode:value?'chart':'chat'})
    if(!alive)return
    focused=saved.focusMode==='chart'
    displayFocus()
    page.open=true
    page.scrollIntoView({block:focused?'start':'nearest'})
  }
  function suggest(text){
    return work('正在准备提问…',async()=>{
      if(!await fresh())return
      if(focused)await setFocus(false)
      if(alive)await fillPrompt(text)
    })
  }
  if (available.length>1) {
    const picker=select('当前图形',available.map(f=>[f.id,f.title]),activeFigureId)
    picker.addEventListener('change',()=>{
      const figureId=picker.value
      picker.value=activeFigureId
      change('selectFigure',{figureId})
    })
    navigation.append(picker)
    navigation.append(button('批量导出',()=>show('export').catch(failure)))
  }
  if (versions.length>1) {
    const picker=select('图形版本',[...versions].reverse().map(v=>[v.id,'版本 '+v.versionNumber]),artifact.id)
    picker.addEventListener('change',()=>{
      const artifactId=picker.value
      picker.value=artifact.id
      change('selectVersion',{artifactId})
    })
    navigation.append(picker)
  }
  navigation.append(focus)
  if (canUndo) navigation.append(button('撤销修改',()=>change('undoEdit',{artifactId:artifact.id}),'fg-tab'))
  const undoGroups=()=>[...new Set((last?.changes||[]).filter(row=>row.path?.startsWith('style.')).map(row=>row.group))]
    .filter(group=>Object.hasOwn(groups,group)&&!['data','code'].includes(group))
  function showEdits() {
    body.replaceChildren()
    dirty=false;page.removeAttribute('data-unsaved')
    if(editable) body.append(editor(session,{
      warn,reset:showEdits,dirty:value=>{dirty=value;page.toggleAttribute('data-unsaved',dirty)},lock,apply:patch=>change('editConfig',{patch})
    }))
    else body.append(el('div','fg-hint',session.config?.plot_type==='composition'
      ? '请先切换到单张图形，分别调整各图样式。' : '此图使用专用绘图流程，请在聊天中说明要调整的部分。'))
    if(canUndo && undoGroups().length>1){
      const menu=el('details','fg-disclosure')
      const row=el('div','fg-row')
      menu.append(el('summary','','按类别撤销上次修改'),row)
      for(const group of undoGroups()){
        row.append(button('撤销'+groups[group],()=>change('undoEdit',{artifactId:artifact.id,groups:[group]})))
      }
      body.append(menu)
    }
  }
  function reflectSelection(value){
    session.selection=value
    selection.replaceChildren()
    if(!value)return
    const caption=el('span','',value.label||'已选定图形对象')
    caption.title='在聊天中描述要对所选内容做的修改'
    selection.append(caption,button(uiText('清除选择'),()=>work('正在清除…',async()=>{
      await call('selectObject',{id,artifactId:artifact.id,selectionOnly:true,objectId:null})
      if(alive)reflectSelection(null)
    }),'fg-tab'))
  }
  reflectSelection(session.selection)
  function expand(){openDialog(false)}
  function openDialog(mode){
    const reference=mode==='reference',composing=mode===true
    if(!alive||busy||dialog?.open||(!image&&!composing))return
    if(dirty)return warn('请先应用或放弃当前更改。')
    const modal=dialog=el('dialog','fg-dialog')
    const title=reference?'风格参考库':composing?'科研组图':name
    modal.setAttribute('aria-label',title)
    const feedback=el('div','fg-feedback fg-hint')
    feedback.setAttribute('role','status')
    const close=button(uiText('关闭'),()=>modal.close())
    const header=el('div','fg-row fg-dialog-head')
    header.append(el('strong','',title),close)
    modal.append(header,feedback)
    page.append(modal)
    modal.addEventListener('cancel',e=>{if(busy)e.preventDefault()})
    modal.addEventListener('close',()=>{
      modal.remove()
      if(selected==='edit'&&alive)showEdits()
    },{once:true})
    modal.showModal()
    const mount=reference?mountReference:composing?mountComposition:mountCanvas
    mount({modal,header,close,feedback,session,name,image,editable,canUndo,call,change,lock,
      work,warn,fresh,openChat,reflectSelection,ui:{el,button,select,check}}).catch(failure)
  }
  function exportPane(){
    const box=el('div','fg-export')
    const options=available.map(f=>{
      const v=f.versions?.find(v=>v.id===f.selectedVersionId)
      const {node,label}=check(join([f.title,v&&'v'+v.versionNumber]),f.id===activeFigureId)
      if(available.length>1)box.append(label)
      return {node,item:{figureId:f.id,artifactId:f.selectedVersionId}}
    })
    const hint=el('div','fg-hint')
    function formats(){
      const group=options.some((x,i)=>x.node.checked&&available[i].plotType==='composition')
      hint.textContent=(group?'包含组图，可导出 PNG、SVG 或可编辑 PPTX。组图暂不支持 PDF。':'可多选 PNG、SVG、PPTX 或 PDF。')+'在保存窗口中选择是否附带数据、参数与绘图代码。'
    }
    for(const x of options)x.node.addEventListener('change',formats)
    formats()
    const save=button('选择文件夹与格式…',()=>{
      const selections=options.filter(x=>x.node.checked).map(x=>x.item)
      if(!selections.length)return warn('请选择要导出的图形。')
      return work('正在导出…',async()=>{
        const result=await call('exportSelected',{id,selections,formats:['svg'],includeProject:false})
        if(result)warn('已导出 '+result.count+' 张图 · '+result.name)
      })
    },'btn primary')
    box.append(hint,save)
    return box
  }
  async function show(key){
    if(busy||!alive)return
    if(dirty){warn('请先应用或放弃当前更改。');return}
    const token=++panelID
    selected=selected===key?'':key
    for(const [id,node] of tabs) node.setAttribute('aria-expanded',String(selected===id))
    body.replaceChildren()
    body.hidden=!selected
    if(!selected)return
    if(selected==='edit')showEdits()
    if(selected==='export')body.append(exportPane())
    if(selected==='compare')compareVersions({body,session,call,change,ui})
    if(selected==='source'||selected==='interpret'){
      const methods=selected==='source'
      body.append(el('div','fg-hint','正在读取本地记录…'))
      const raw=async()=>{
        details ||= await call('figureDetails',{id})
        if(!alive||!details||details.version!==artifact.versionNumber||!await fresh())throw Error('版本已变化，请重新打开图形。')
        return evidence(details)
      }
      try{
        const report=await call('inspectionView',{id,kind:methods?'methods':'interpretation'})
        if(!alive||token!==panelID)return
        if(report.artifactID!==artifact.id)throw Error('版本已变化，请重新打开图形。')
        body.replaceChildren(inspection({report,session,ask:!methods&&fillPrompt?suggest:null,
          raw:methods&&session.config?.plot_type!=='custom'?raw:null,ui}))
      }catch(e){if(alive&&token===panelID)body.replaceChildren(el('div','fg-hint',e.message))}
    }
  }
  const canvas=button('打开画布',expand,'fg-tab')
  canvas.disabled=true
  bar.append(canvas)
  if(composite||available.length>1||session.datasets?.some(d=>d.context?.kind==='micrograph'||d.kind==='micrograph')){
    bar.append(button(composite?'编辑组图':'组图',()=>openDialog(true),'fg-tab'))
  }
  const reference=button('风格参考库',()=>openDialog('reference'),'fg-tab')
  reference.setAttribute('aria-haspopup','dialog')
  reference.disabled=true
  const modes=[...(versions.length>1?[['compare','版本对比']]:[]),...(composite?[]:[['edit','编辑图形']]),
    ['source','计算依据'],...(!composite?[['interpret','数据解读']]:[]),['export','导出…']]
  for(const [key,title] of modes){
    if(!composite&&key==='source')bar.append(reference)
    const tab=button(title,()=>show(key).catch(failure),'fg-tab')
    tab.setAttribute('aria-expanded','false')
    if(key==='export')tab.dataset.export='1'
    tabs.set(key,tab)
    if(key==='compare')navigation.append(tab)
    else bar.append(tab)
  }
  const save=button('导出 PNG',()=>work('正在保存…',async()=>{
    const result=await call('host.save',{name:'Nexo-figure-v'+artifact.versionNumber+'.png',base64:image})
    if(result)warn('图形已保存')
  }))
  save.disabled=true
  const copy=button('复制图片',async()=>{
    if(!image||!alive)return
    try{
      const bytes=Uint8Array.from(atob(image),c=>c.charCodeAt(0))
      await navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([bytes],{type:'image/png'})})])
      warn('已复制图片')
    }catch{warn('无法复制图片，请使用导出 PNG。')}
  })
  copy.disabled=true
  bar.append(copy,save)
  body.hidden=true
  page.append(summary,navigation,preview)
  for(const warning of artifact.warnings || [])page.append(el('p','fg-warning',warning))
  page.append(bar,selection,status,body)
  root.classList.add('fg-mount')
  root.replaceChildren(page)
  displayFocus()
  try{
    const result=await call('windows.figure',{id})
    if(alive){
      image=result.base64
      const chart=el('img')
      chart.alt=name
      chart.src='data:image/png;base64,'+image
      preview.replaceChildren(chart,el('span','fg-zoom','放大'))
      reference.disabled=canvas.disabled=preview.disabled=save.disabled=copy.disabled=false
    }
  }catch(e){if(alive)placeholder.textContent=e.message}
  return ()=>{
    alive=false
    ++panelID
    image=''
    if(dialog?.open)dialog.close()
    page.remove()
  }
}
