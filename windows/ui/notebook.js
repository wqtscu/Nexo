import {t} from './locale.js'
import {write} from './reply.js'
import {openTask} from './connector.js'
import {codexTask} from './workspace.js'
// Local research workspace. Data cells, names and notes are always text.
import {notebookFolders} from './notebook-folders.js'
import {batteryPanel} from './battery.js'
import {captureRecord} from './notebook-capture.js'
import {recordsLibrary} from './records-library.js'
import {researchProjects,syntheticTable} from './research-projects.js'
import {noteEditor,noteHistory} from './note-format.js'

const drafts = new Map()
let pendingWrites=0
export function notebookExitState(){
  return pendingWrites?'saving':drafts.size?'notebook':null
}
const states = {planned: '计划中', running: '进行中', complete: '已完成', failed: '未成功', archived: '已归档'}
const join = parts => parts.filter(Boolean).join(' · ')
const nameOf = item => item.payload?.name || '未命名记录'
const related = data => [...(data.linkedRecords || []), ...(data.folderRecords || [])]
const matchStatus = {
  ambiguous:'同一编号对应多条记录，请核对', conflicting_observation:'记录中的编号不一致，请核对',
  awaiting_record:'等待同编号的实验记录', linked:'样品编号完全匹配', no_identifier:'没有唯一的样品编号'
}
const sample = item => item?.payload.structuredExperiment?.sampleId
const canLink = item => item.state === 'confirmed' && item.payload.entryType !== 'protocol'
const recordLabel = item => join([nameOf(item),sample(item),item.payload.experimentDate])
const withUnit = (name,unit) => unit ? name+' ('+unit+')' : name
const numberText = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

function element(tag, style = '', value) {
  const node = document.createElement(tag)
  if (style) node.className = style
  if (value !== undefined) node.textContent = String(value)
  return node
}
function field(label, type = 'text') {
  const input = element('input', 'field')
  input.type = type
  input.placeholder = label
  input.setAttribute('aria-label', label)
  return input
}
function choice(label, entries) {
  const select = element('select', 'field')
  select.setAttribute('aria-label', label)
  for (const [value, title] of entries) {
    const option = element('option', '', title)
    option.value = value
    select.append(option)
  }
  return select
}
function labeled(title,node) {
  const label=element('label','nb-field')
  label.append(element('span','',title),node)
  return label
}
// Only show a scatter plot when every pair used by the server can be
// checked against the complete, fingerprint-verified preview. A first page
// or a different interpretation of a numeric cell could mislead the reader.
function scatter(corr,rows) {
  if (!Number.isFinite(corr.r) || rows?.length!==corr.n+corr.excluded) return null
  const numeric=value=>{
    const s=String(value??'').trim()
    return numberText.test(s)?Number(s):NaN
  }
  const points=rows.map(row=>[numeric(row[corr.x]),numeric(row[corr.y])]).filter(p=>p.every(Number.isFinite))
  if (points.length!==corr.n) return null
  const [xs,ys]=[0,1].map(i=>points.map(p=>p[i]))
  const minX=Math.min(...xs), minY=Math.min(...ys), maxX=Math.max(...xs), maxY=Math.max(...ys)
  if (![maxX-minX,maxY-minY].every(n=>n>0 && Number.isFinite(n))) return null
  const plot=element('canvas','nb-plot')
  plot.width=620
  plot.height=308
  plot.setAttribute('role','img')
  plot.setAttribute('aria-label',join(['全部 '+corr.n+' 对观测','横轴 '+corr.x,'纵轴 '+corr.y,'Pearson r = '+corr.r.toPrecision(5)]))
  const ctx=plot.getContext?.('2d')
  if (!ctx) return null
  ctx.scale(2,2)
  ctx.font='11px system-ui'
  // Resolve colors from the notebook, including the current dark theme.
  const css=getComputedStyle(document.documentElement)
  ctx.strokeStyle=css.getPropertyValue('--line').trim()
  ctx.fillStyle=css.getPropertyValue('--muted').trim()
  ctx.lineWidth=1
  const label=v=>String(Number(v.toPrecision(5)))
  for (let i=0;i<=2;i++) {
    const x=59+i*110, y=15+i*54
    ctx.beginPath()
    ctx.moveTo(x,15);ctx.lineTo(x,123)
    ctx.moveTo(59,y);ctx.lineTo(279,y)
    ctx.stroke()
    ctx.textAlign='center'
    ctx.fillText(label(minX+(maxX-minX)*(i/2)),x,143,58)
    ctx.textAlign='right'
    ctx.fillText(label(maxY-(maxY-minY)*(i/2)),50,y+4,48)
  }
  ctx.fillStyle=css.getPropertyValue('--blue').trim()
  for (const [x,y] of points) {
    ctx.beginPath()
    ctx.arc(59+220*((x-minX)/(maxX-minX)),123-108*((y-minY)/(maxY-minY)),3.3,0,Math.PI*2)
    ctx.fill()
  }
  return plot
}
function table(columns, items, round = false) {
  const wrap = element('div', 'nb-scroll')
  const data = element('table')
  const header = element('tr')
  for (const [, name] of columns) {
    const th = element('th', '', name)
    th.scope = 'col'
    header.append(th)
  }
  const head = element('thead'), body = element('tbody')
  head.append(header)
  for (const item of items) {
    const tr = element('tr')
    for (const [field] of columns) {
      const value = Object.hasOwn(item,field)?item[field]:undefined
      tr.append(element('td', '', round && typeof value === 'number' ? Number(value.toPrecision(7)) : value ?? '—'))
    }
    body.append(tr)
  }
  data.append(head, body)
  wrap.append(data)
  return wrap
}

function renderReport(stats,report,verifiedRows) {
  const corr=report.correlation, pca=report.pca
  if (corr) {
    const result=element('div','nb-correlation'), info=element('div','nb-summary')
    info.append(element('h3','',corr.x+' × '+corr.y),element('p','nb-result',
      corr.r==null?corr.reason:'Pearson r = '+Number(corr.r.toPrecision(7))),
      element('p','nb-hint',join(['有效 '+corr.n+' 对','排除 '+corr.excluded+' 行'])))
    for (const line of report.limitations||[]) info.append(element('p','nb-hint',line))
    result.append(info)
    const plot=scatter(corr,verifiedRows)
    if (plot) result.append(plot)
    stats.append(result)
  } else if (pca) {
    const ratios=pca.explainedVarianceRatio.map((v,i)=>'PC'+(i+1)+' '+(100*v).toFixed(2)+'%')
    const loadings=pca.features.map((name,i)=>({name,one:pca.loadings[i][0],two:pca.loadings[i][1]}))
    stats.append(element('h3','','解释方差 · '+join(ratios)),
      element('small','nb-hint',join(['标准化后计算','完整 '+pca.completeRows+' 行','排除 '+pca.excludedRows+' 行'])),
      table([['name','原始字段'],['one','PC1 载荷'],['two','PC2 载荷']],loadings,true))
  } else {
    stats.append(element('h3','',t('描述统计')),table([
      ['field','字段'],['unit','单位'],['n','有效值'],['missing','缺失'],['nonNumeric','非数值'],['mean','平均值'],
      ['median','中位数'],['sd','标准差'],['min','最小值'],['max','最大值']
    ],report.summary,true))
  }
  if (!corr) for (const line of pca?.limitations||report.limitations||[]) stats.append(element('p','nb-hint',line))
}

export async function notebook({root, call, toast, openChat, initialFilter, projectActions, openLiterature, refreshWorkspace}) {
  let active = true, version = 0, busy = false, project = '', mode = 'entry', current = ''
  let projects = [], records = [], datasets = [], position = 0, catalog, library
  let folders=[], categories=[], assets=[], category='*',captureView
  const key = id => project + '/' + id
  const alive = token => active && version === token
  const notify = error => { if (active) toast(error?.message || String(error)) }
  const on = (node, event, action) => node.addEventListener(event, e => {
    if (!active) return
    try { Promise.resolve(action(e)).catch(notify) } catch (error) { notify(error) }
  })
  function button(title, fn, style = 'btn') {
    const node = element('button', style, title)
    node.type = 'button'
    on(node, 'click', fn)
    return node
  }
  function checkbox(title,checked,fn) {
    const box=field(title,'checkbox'), label=element('label','nb-check')
    box.className=''
    box.checked=checked
    on(box,'change',()=>fn(box.checked))
    label.append(box,element('span','',title))
    return label
  }
  const page = element('section', 'nb-page')
  page.setAttribute('aria-label', t('科研工作区'))
  const top = element('div', 'nb-top nb-row')
  const form = element('form', 'nb-new nb-row')
  const projectName = field('研究项目名称')
  projectName.maxLength = 100
  const create = element('button', 'btn primary', t('建立项目'))
  create.type = 'submit'
  const newProject = () => { form.hidden = false; projectName.focus() }
  form.append(projectName, create, button(t('取消'), () => { form.hidden = true }))
  form.hidden = true
  on(form, 'submit', e => {
    e.preventDefault()
    const name = projectName.value.trim()
    if (!name) return
    return work(async () => {
      const result = await call('notebookProjectCreate', {name})
      form.hidden = true
      projectName.value = ''
      await refresh(result.id, 'entry', '')
    })
  })
  const body = element('div', 'nb-body')
  const side = element('aside', 'nb-side')
  const search = field(t('搜索记录、文件或字段'), 'search')
  const tabs = element('div', 'nb-row nb-tabs')
  const items = element('div', 'nb-list')
  const detail = element('div', 'nb-detail')
  const panel = element('div', 'nb-panel')
  const blank = element('div', 'nb-empty')
  blank.append(element('h2', '', t('建立研究项目')), element('p', '', t('集中管理实验记录和原始数据。')), button(t('新建项目'), newProject, 'btn primary'))
  const trash=button(t('回收站'),openTrash,'nb-tab nb-trash-link')
  const folderButton=button('文件夹与关联',()=>{
    const token=version
    notebookFolders({project,projectName:nameOf(projects.find(p=>p.id===project)),categories,folders,records,datasets,
      page,call,button,field,choice,checkbox,on,element,work,alive:()=>alive(token),dirty:id=>drafts.has(key(id)),
      join,recordLabel,trigger:folderButton,refresh:()=>refresh(),toast,filter:showCategory})
  },'nb-tab nb-trash-link')
  const sideActions=element('div','nb-folder-actions')
  const categoryPanel=element('div','nb-category')
  let closeBattery
  const tools=button(t('电池工具'),()=>{
    if(!active||busy||closeBattery)return
    const recordId=mode==='entry'&&current!=='new'?current:''
    if(recordId&&drafts.has(key(recordId)))throw Error('请先保存当前记录，再打开电池工具。')
    const selected=project
    const scoped=async(method,params)=>{
      if(!active||selected!==project)throw Error('研究项目已切换。')
      const write=['notebookBatteryProfile','notebookBatteryRun','notebookSave'].includes(method)
      if(write)pendingWrites++
      try{return await call(method,params)}finally{if(write)pendingWrites--}
    }
    const finish=batteryPanel({page,call:scoped,toast,project,records,recordId,assets,onClose:async target=>{
      if(closeBattery)void call('host.releaseBattery').catch(()=>{})
      closeBattery=undefined
      if(!active||selected!==project)return
      if(target){search.value='';category='*'}
      await work(()=>target?refresh(selected,'entry',target):refresh())
      if(!target&&active)tools.focus()
    }})
    closeBattery=()=>{
      closeBattery=undefined
      void call('host.releaseBattery').catch(()=>{})
      finish?.()
    }
  },'nb-tab nb-trash-link')
  sideActions.append(folderButton,tools,trash)
  side.append(tabs,search,categoryPanel,items,sideActions)
  function showCategory(value) {
    category=value
    const match=records.find(r=>value==='*'||(drafts.get(key(r.id))?.folder??r.payload.folder??'')===value)
    search.value=''
    display('entry',match?.id||'')
  }
  detail.append(panel)
  body.append(side, detail)
  body.hidden = blank.hidden = true
  page.append(top, form, body, blank)
  root.replaceChildren(page)
  on(search, 'input', showItems)

  async function work(task) {
    if (busy || !active) return
    busy = true
    pendingWrites++
    page.setAttribute('aria-busy', 'true')
    page.inert = true
    try { await task() } finally {
      page.inert = false
      page.removeAttribute('aria-busy')
      busy = false
      pendingWrites--
    }
  }

  // Opening the bin does not tear down the editor or discard local changes.
  async function openTrash() {
    const scope=project, token=version
    const sheet=element('section','nb-trash')
    const title=element('div','nb-row'), list=element('div','nb-trash-list')
    const close=()=>{sheet.remove(); trash.focus()}
    const back=button(t('返回数据库'),close)
    await work(async()=>{
      const result=await call('notebookTrash',{project_id:scope})
      if (!alive(token) || scope!==project) return
      const removed=result.items.filter(r=>r.project_id===scope && ['experiment','operation','test','dataset'].includes(r.kind))
      sheet.setAttribute('aria-label',t('回收站'))
      title.append(element('h2','',join([t('回收站'),nameOf(projects.find(p=>p.id===scope))])),element('div','nb-space'),back)
      sheet.append(title,element('p','nb-hint','原始文件保留。恢复时一并取回同批移入的关联，样品自动匹配将重新核对。'),list)
      if (!removed.length) list.append(element('div','nb-empty','此项目的回收站为空。'))
      for (const item of removed) {
        const data=item.kind==='dataset', p=item.payload, row=element('div','nb-trash-item')
        const details=element('details','nb-fold')
        const name=p.name||p.title||(data?'数据文件':'实验记录')
        details.append(element('summary','',name),element('small','',join([
          data?'数据文件':p.entryType==='protocol'?'实验方案':'实验记录','v'+item.revision,p.experimentDate,
          item.state==='draft'&&'待审核',states[p.status],sample(item)])))
        if (data) details.append(element('p','nb-hint',join([p.rows+' 行',...(p.fields||[])])))
        else details.append(element('div','nb-evidence-text',p.notes||'无正文'))
        const restore=button(t('恢复'),()=>work(async()=>{
          if (!alive(token) || project!==scope) return
          const outcome=await call('notebookRestoreDeleted',{project_id:scope,id:item.id})
          if (!alive(token)) return
          if (outcome.restored!==item.id) throw Error('恢复结果无法核对，请重新打开回收站。')
          sheet.remove()
          search.value=''
          const editing=mode==='entry' && drafts.has(key(current))
          await refresh(scope,editing?'entry':data?'data':'entry',editing?current:item.id)
          if (active) toast('已恢复「'+name+'」'+(editing?'，当前未保存内容已保留。':''))
        }))
        restore.setAttribute('aria-label','恢复「'+name+'」')
        row.append(details,restore)
        list.append(row)
      }
      on(sheet,'keydown',e=>{if (e.key==='Escape' && !busy) {e.preventDefault();close()}})
      page.append(sheet)
    })
    if (alive(token)) back.focus()
  }

  let closeProjects
  function projectPanel(plot=false){
    if(!active||busy||!project||page.querySelector('.nb-research'))return
    const token=version
    // Keep the editor mounted under a modal. Do not use an older saved version
    // when its unsaved draft is the visible selection.
    const record=mode==='entry'?records.find(r=>r.id===current):undefined
    if(mode==='entry'&&drafts.has(key(current)))throw Error('请先保存或放弃当前记录的更改。')
    closeProjects=researchProjects({page,project,record,datasetId:mode==='data'?current:'',datasets,records,plot,
      call,work,toast,openChat,openLiterature,refreshWorkspace,refresh,element,field,labeled,alive:()=>alive(token)})
  }
  function showHeader() {
    top.replaceChildren()
    top.hidden = !project
    if (!project) return
    const menu = choice(t('研究项目'), projects.map(p => [p.id, nameOf(p)]))
    menu.value = project
    menu.disabled = !projects.length
    on(menu, 'change', () => work(async()=>{
      try { await refresh(menu.value,'entry','') }
      catch(error) { menu.value=project; throw error }
    }))
    top.append(menu,button('项目资料',()=>projectPanel()),button(t('新建项目'),newProject))
    if (projectActions) {
      const anchor=button('对照与导出',()=>projectActions({projectId:project,
        projectTitle:nameOf(projects.find(p=>p.id===project)),anchor,
        recordId:mode==='entry'&&current!=='new'?current:'',
        datasetId:mode==='data'?current:''}))
      top.append(anchor)
    }
    top.append(element('div', 'nb-space'), button(t('导入数据'), () => attach()),
      button(t('新建记录'), () => display('entry', 'new'), 'btn primary'))
  }
  async function refresh(target = project, nextMode = mode, nextID = current, focus) {
    const token = version
    const state = await call('notebookState', target ? {project_id: target} : {})
    if (!alive(token)) return
    const chosen = state.projects.find(p => p.id === target) || state.projects[0]
    if (focus && chosen?.id !== target) throw Error('找不到成果所属的研究项目。')
    if (chosen && chosen.id !== target) return refresh(chosen.id, 'entry', '')
    // Commit a project switch only after both views loaded successfully.
    const data = chosen && await call('notebookDatabaseState', {project_id: chosen.id})
    if (chosen && !catalog) {
      try { catalog=await call('notebookDomainCatalog') } catch (error) { notify(error) }
    }
    // A damaged research index must not block access to existing notebooks.
    let resources = [], issue
    if (chosen) {
      try { resources = (await call('researchResources', {project_id:chosen.id})).resources }
      catch (error) { issue = error.message }
    }
    if (!alive(token)) return
    projects = state.projects
    if (target !== project) {search.value='';category='*'}
    project = chosen?.id || ''
    showHeader()
    body.hidden = !project
    blank.hidden = !!project
    if (!project) return
    records = state.records.filter(item => ['experiment','operation','test'].includes(item.kind))
      .sort((a,b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    datasets = data.datasets
    assets = state.records.filter(r=>r.kind==='asset')
    categories=[...new Set([...(chosen.payload.notebookFolders||[]),...records.map(r=>r.payload.folder)].filter(Boolean))].sort()
    if (category && !categories.includes(category)) category='*'
    folders=(data.folders||[]).map(f=>{
      const saved=state.records.find(r=>r.id===f.id && r.kind==='data_folder')
      // Hidden, trashed or stale rows must not be dropped by a partial replacement.
      const incomplete=!saved || saved.revision!==f.revision ||
        Object.keys(saved.payload.members||{}).length!==f.members.length ||
        (saved.payload.record_ids||[]).length!==f.linkedRecords.length
      return {...f,incomplete}
    })
    library = recordsLibrary({project,records,datasets,resources,issue,element,button,join,call,openChat,work,toast,alive,display,renderReport,
      async openAdopted(id) { search.value=''; await refresh(project,'entry',id) }})
    library.setReports(state.records)
    if (focus?.receipt) {
      const match = library.findReceipt(focus)
      if (match) return display('result',match.id)
      toast(issue || '找不到这次运行的归档，请核对项目和实验记录。')
      if (focus.recordId && records.some(r=>r.id===focus.recordId)) return display('entry',focus.recordId)
      return display('result','')
    }
    const options = optionsFor(nextMode)
    const id = nextID === 'new' || options.some(item => item.id === nextID) ? nextID
      : nextMode === 'entry' && drafts.has(key('new')) ? 'new' : options[0]?.id || ''
    display(nextMode, id)
  }
  function optionsFor(type) {
    return type==='result' ? library.entries : type==='entry' ? records : datasets
  }
  function showItems() {
    tabs.replaceChildren()
    for (const [id, title] of [['entry', t('实验记录')], ['data', t('数据文件')], ['result', t('成果')]]) {
      const tab = button(title, () => {
        search.value = ''
        display(id, id === 'entry' && drafts.has(key('new')) ? 'new' : optionsFor(id)[0]?.id || '')
      }, 'nb-tab')
      tab.setAttribute('aria-pressed', String(mode === id))
      tabs.append(tab)
    }
    items.replaceChildren()
    search.placeholder = mode==='result' ? t('搜索成果、记录或样品') : t('搜索记录、文件或字段')
    search.setAttribute('aria-label',search.placeholder)
    const query = search.value.trim().toLocaleLowerCase()
    categoryPanel.replaceChildren()
    if(mode==='entry'&&categories.length) {
      const menu=choice('筛选记录文件夹',[['*','所有记录文件夹'],['','未分类'],...categories.map(n=>[n,n])])
      menu.value=category
      on(menu,'change',()=>showCategory(menu.value))
      categoryPanel.append(menu)
    }
    const entries = optionsFor(mode)
    if (mode === 'entry' && (drafts.has(key('new')) || current === 'new')) {
      const draft = button(drafts.get(key('new'))?.name || '未保存记录', () => display('entry', 'new'), 'nb-row-item')
      draft.setAttribute('aria-current', String(current === 'new'))
      items.append(draft)
    }
    for (const item of entries) {
      if (mode==='result') {
        if (library.matches(item,query)) items.append(library.row(item,current))
        continue
      }
      const isData = mode === 'data'
      const draft = isData ? null : drafts.get(key(item.id))
      const payload = draft ? {...item.payload,...draft} : item.payload
      if (!isData && category!=='*' && (payload.folder||'')!==category) continue
      const title = isData ? item.title : payload.name || nameOf(item)
      const subtitle = isData ? join([syntheticTable(item)&&'合成演示',item.rows + ' 行', item.fields.length + ' 列', related(item).length + ' 条记录',matchStatus[item.fieldMatchStatus]])
        : join([draft && '未保存', item.state === 'draft' && '待审核', payload.entryType === 'protocol' && '方案',
          states[payload.status],payload.folder, payload.structuredExperiment?.sampleId, payload.experimentDate])
      const text = isData ? [...item.fields, ...related(item).map(r => r.name),...related(item).map(r=>sample(records.find(x=>x.id===r.id)))]
        : [payload.notes, payload.folder, JSON.stringify(payload.structuredExperiment),library.keywords(item)]
      if (query && !join([title, subtitle, ...text]).toLocaleLowerCase().includes(query)) continue
      const row = button('', () => display(mode, item.id), 'nb-row-item')
      row.setAttribute('aria-current', String(current === item.id))
      row.append(element('strong','',title), element('small','',subtitle))
      items.append(row)
    }
    if (!items.children.length) items.append(element('div', 'nb-hint', query ? '没有匹配的结果' : '暂无内容'))
  }

  function display(targetMode, id) {
    captureView?.dispose();captureView=undefined
    const token = ++version
    if (mode !== targetMode) search.value = ''
    if (targetMode!=='entry'||(id && id!=='new' && category!=='*' &&
      (drafts.get(key(id))?.folder??records.find(r=>r.id===id)?.payload.folder??'')!==category)) category='*'
    current = id
    mode = targetMode
    showItems()
    panel.replaceChildren()
    detail.scrollTop = 0
    if (mode==='result') {
      library.show(panel,id,token).catch(notify)
      return
    }
    if (!id) {
      const data = mode === 'data'
      const offer = element('div', 'nb-empty')
      offer.append(element('p','', data ? '选择本地表格进行预览和分析。' : '记录实验步骤、发现和待验证的问题。'),
        data ? button(t('导入数据'), () => attach()) : button(t('新建记录'), () => display('entry','new')))
      if(data)offer.append(button('试用合成数据',()=>projectPanel(true),'rp-link'))
      panel.append(offer)
      return
    }
    if (mode === 'entry') editor(records.find(r => r.id === id), token)
    else showData(datasets.find(d => d.id === id), token).catch(notify)
  }

  function conversation(recordId, datasetId) {
    return work(async () => {
      const record=recordId&&records.find(r=>r.id===recordId)
      if(recordId&&(!record||drafts.has(key(record.id))||!canLink(record)||record.payload.status==='archived'))
        throw Error('请先保存并确认可用的实验记录。')
      const session=record
        ?await call('notebookOpenChat',{project_id:project,id:record.id,expected_revision:record.revision})
        :await call('moduleConversation',{scope:'database',projectId:project,datasetId})
      if (active) await openChat(session.id)
    })
  }
  function editor(record, token) {
    const draftKey=key(current), saved=drafts.get(draftKey)
    const old=record?.payload || {}, data={...old,...saved}
    const protectedEntry=!!record && (record.state!=='confirmed' || (!!saved && saved.revision!==record.revision))
    const capturePatch={}
    for (const part of ['captureText','captureImageIds']) if (saved && Object.hasOwn(saved,part)) capturePatch[part]=saved[part]
    const folder=choice('记录文件夹',[['','未分类'],...categories.map(n=>[n,n])])
    folder.value=data.folder??(!record&&category!=='*'?category:'')
    let structured=structuredClone(data.structuredExperiment)
    const name=field('记录标题'), date=field('实验日期','date')
    const status=choice('状态',Object.entries(states))
    name.maxLength=200
    name.value=data.name || ''
    name.classList.add('nb-title')
    date.value=data.experimentDate || ''
    status.value=data.status || 'running'
    const note=element('textarea','field nb-note')
    note.placeholder='记录实验目的、过程、观察及下一步…'
    note.setAttribute('aria-label','实验记录正文')
    note.maxLength=100000
    note.value=data.notes || ''
    const kind=choice(t('记录类型'),[['entry',t('实验记录')],['protocol',t('实验方案')]])
    kind.value=data.entryType||'entry'
    const protocols=records.filter(r=>r.id!==record?.id&&r.state==='confirmed'&&
      r.payload.entryType==='protocol'&&r.payload.status!=='archived')
    const format=noteEditor({note,data,protectedEntry,change,toast,protocols})
    const tools=element('div','nb-row nb-editor-tools')
    const exportMenu=choice(t('导出记录'),[['',t('导出')],['rtf',t('导出富文本文档…')],['print',t('打印 / 导出 PDF…')]])
    on(exportMenu,'change',async()=>{
      const action=exportMenu.value
      exportMenu.value=''
      if(!action||!alive(token)||format.invalid())return
      if(format.plainOnly&&!window.confirm(t('此记录含不支持的格式。仅导出可见文字？')))return
      const title=name.value.trim()||t('未命名记录')
      if(action==='print')return format.print(title)
      const file=title.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu,'-').slice(0,150)
      await call('host.save',{name:file+'.rtf',base64:format.export(title,date.value)})
    })
    const save=button(t('保存'),saveChanges,'btn primary')
    const discard=button('放弃更改',()=> {
      drafts.delete(draftKey)
      display('entry',record?.id || records[0]?.id || '')
    })
    const handoff=button(t('交给 Codex…'),()=>{if(record&&!drafts.has(draftKey)&&alive(token))openTask(codexTask(project,{record}))})
    const chat=button(t('在聊天中分析'),()=>conversation(record.id))
    chat.title='使用当前已保存的版本和关联信息打开新对话'
    const plot=button('关联数据绘图',()=>projectPanel(true))
    const validation=element('p','nb-hint')
    validation.setAttribute('role','status')
    // The confirmation targets this exact saved record revision, never a
    // dataset, an unsaved editor buffer or whichever row happens to be active.
    const removal=element('div','nb-row nb-remove')
    const remove=button(t('移入回收站'),()=>{
      if (!record || !alive(token) || drafts.has(draftKey)) return
      const scope=project
      const cancel=button(t('取消'),()=>{removal.replaceChildren(remove);remove.focus()})
      const confirm=button('确认移入回收站',()=>work(async()=>{
        if (!alive(token) || project!==scope || record.project_id!==scope || current!==record.id ||
            mode!=='entry' || !['experiment','operation','test'].includes(record.kind) ||
            drafts.has(draftKey) || !removal.children.length || !Array.from(removal.children).includes(confirm))
          throw Error('当前记录有变化，请先核对并保存。')
        const out=await call('notebookDelete',{project_id:scope,id:record.id,expected_revision:record.revision,confirmed:true})
        if (!alive(token)) return
        if (out.deleted!==record.id || !out.recoverable) throw Error('移入结果无法核对，请重新打开回收站。')
        confirm.disabled=true
        search.value=''
        await refresh(scope,'entry','')
        if (active) toast('已移入回收站，可在数据库中恢复。')
      }),'btn nb-caution')
      const associated=datasets.filter(d=>related(d).some(r=>r.id===record.id)).length
      removal.replaceChildren(element('p','','将「'+nameOf(record)+'」v'+record.revision+' 移入回收站？'),
        element('p','nb-hint',(associated?'当前关联 '+associated+' 份数据。':'')+'记录及其直接关联将暂时隐藏，原始文件和历史版本保留。'),cancel,confirm)
      cancel.focus()
    },'nb-inline nb-remove-link')
    removal.append(remove)
    const historyPanel=element('div','nb-history')
    const versions=button('历史版本',async()=>{
      if (historyPanel.children.length) {historyPanel.replaceChildren();return}
      const history=await call('notebookHistory',{project_id:project,id:record.id})
      if (!alive(token)) return
      historyPanel.replaceChildren()
      for (const revision of history.revisions.slice().reverse()) {
        const part=element('details'), p=revision.payload, s=p.structuredExperiment
        part.append(element('summary','',join(['版本 '+revision.revision,nameOf(revision),revision.revision===record.revision && '当前'])),
          element('p','nb-hint',join([p.experimentDate,states[p.status],s?.sampleId,s?.experimentalUnitId,
            revision.state==='draft' && '待审核',p.notesRTF && '含富文本'])),
          noteHistory(p))
        if (s) {
          const domain=catalog?.domains.find(d=>d.id===s.domain)
          const rows=(domain?.fields||[]).filter(f=>s.fields?.[f.key]!=null).map(f=>({name:f.label,value:s.fields[f.key],unit:f.unit}))
          if (rows.length) part.append(table([['name','实验条件'],['value','记录值'],['unit','单位']],rows))
          for (const [i,step] of (s.steps||[]).entries()) {
            const op=domain?.operations.find(o=>o.id===step.type)
            const values=op?.fields.filter(f=>step.values?.[f.key]!=null).map(f=>f.label+' '+step.values[f.key]+' '+f.unit)
            part.append(element('p','nb-pre',join([(i+1)+'. '+(op?.title||step.type),...(values||[]),step.observation])))
          }
        }
        if(Array.isArray(p.transcripts))for(const t of p.transcripts){
          const file=assets.find(a=>a.id===t.asset_id)?.payload.filename
          part.append(element('p','nb-hint',join([file||'录音附件','机器转写 · 待核对',t.engine])),element('p','nb-pre',t.text))
        }
        // A historical AI proposal must never become a confirmed human note via Duplicate.
        if (!protectedEntry && revision.state==='confirmed' && !p.proposalSource && !p.draftSource && !p.captureAnalysis && !p.agentResultIds?.length) {
          part.append(button('以此版本新建副本',()=>work(async()=>{
            if (!alive(token) || drafts.has(draftKey)) throw Error('请先保存或放弃当前更改')
            const copy=await call('notebookDuplicate',{project_id:project,id:record.id,revision:revision.revision,entryType:p.entryType||'entry'})
            if (alive(token)) { search.value=''; await refresh(project,'entry',copy.id) }
          })),element('small','nb-hint',' 新建为计划，原版本和数据文件关联保持不变。'))
        }
        if (!protectedEntry && revision.state==='confirmed' && revision.revision<record.revision) {
          const choices=element('div','nb-row')
          const restore=button('恢复此版本',()=>{
            if (drafts.has(draftKey)) throw Error('请先保存或放弃当前更改。')
            choices.replaceChildren(element('p','nb-hint','将 v'+revision.revision+' 的内容保存为新版本。已有数据关联不会回退，历史仅保留最近三个版本。'),
              button(t('取消'),()=>choices.replaceChildren(restore)),
              button('确认恢复为新版本',()=>work(async()=>{
                if (!alive(token) || drafts.has(draftKey)) throw Error('请先保存或放弃当前更改。')
                const next=await call('notebookRestore',{project_id:project,id:record.id,
                  expected_revision:record.revision,revision:revision.revision})
                if (!alive(token)) return
                await refresh(project,'entry',record.id)
                if (active) toast('已恢复为版本 '+next.revision)
              }),'btn primary'))
          })
          choices.append(restore)
          part.append(choices)
        }
        historyPanel.append(part)
      }
    })
    const block=element('section','nb-structured')
    const review=element('div','nb-review')
    const extract=button('核对正文与转写中的数值',()=>work(async()=>{
      if (!alive(token) || protectedEntry || drafts.has(draftKey)) return
      const result=await call('notebookStructuredCandidates',{project_id:project,id:record.id})
      if (!alive(token)) return
      if (result.recordRevision!==record.revision || drafts.has(draftKey)) throw Error('记录版本已变化，请刷新再核对')
      review.replaceChildren(element('h3','',result.candidates.length?'选择要填入草稿的数值':'未找到可信的数值和单位'))
      const picks=new Map()
      const apply=button('填入草稿',()=>{
        if (!alive(token) || drafts.has(draftKey) || !picks.size) return
        for (const c of picks.values()) structured.fields[c.key]=c.value
        change()
        renderStructured()
      })
      apply.disabled=true
      const sources=new Set()
      for (const c of result.candidates) {
        const existing=c.existingValue!=null?'原值 '+c.existingValue+' → ':''
        review.append(checkbox(c.label+'  '+existing+c.value+' '+c.unit,false,checked=>{
          if (checked) picks.set(c.key,c)
          else picks.delete(c.key)
          apply.disabled=!picks.size
        }),element('small','nb-hint',join([c.source==='notes'?'正文':'转写，需核对原录音','“'+c.quote+'”',c.unitAliasNotice])))
        for(const item of c.supportingQuotes||[c])if(item.source?.startsWith('transcript:'))sources.add(item.source.slice(11))
      }
      for(const key of sources){
        const file=assets.find(a=>a.id===key)?.payload.filename
        if(file&&/\.(wav|m4a)$/i.test(file))review.append(button('核对录音 · '+file,()=>capture.revealAudio(key),'nb-inline'))
      }
      for (const limit of result.limitations) review.append(element('small','nb-hint',limit))
      const row=element('div','nb-row')
      if (result.candidates.length) row.append(apply)
      row.append(button(t('关闭'),()=>review.replaceChildren()))
      review.append(row)
    }))
    function change() {
      if (protectedEntry || !alive(token)) return
      const previous=drafts.get(draftKey)
      const next={revision:saved?.revision ?? record?.revision,name:name.value,notes:note.value,
        experimentDate:date.value,status:status.value,...(categories.length?{folder:folder.value}:{}),...capturePatch}
      if(!record)next.entryType=kind.value
      if (structured) next.structuredExperiment=structured
      Object.assign(next,format.patch())
      drafts.set(draftKey,next)
      review.replaceChildren()
      controls()
      if (!previous || previous.name!==name.value || previous.folder!==folder.value) showItems()
    }
    function controls() {
      const dirty=drafts.has(draftKey)
      const invalid=format.invalid()
      exportMenu.disabled=!!invalid
      validation.textContent=invalid?'本次修改无法完整保留富文本或超出容量，请撤销修改。原件未变。':''
      validation.hidden=!invalid
      save.disabled=protectedEntry || !name.value.trim() || !dirty || !!invalid
      discard.hidden=!dirty
      if (dirty) removal.replaceChildren(remove)
      remove.disabled=dirty
      remove.title=dirty?'有未保存的更改，请先保存或放弃更改。':'移入回收站'
      chat.disabled=dirty||protectedEntry||!record||!canLink(record)||record.payload.status==='archived'
      handoff.disabled=dirty||!record||!record.revision
      plot.disabled=chat.disabled
      extract.disabled=dirty
      extract.title=dirty?'先保存记录，再核对原文。':''
    }
    function saveChanges() {
      return work(async()=>{
        const draft=drafts.get(draftKey)
        if (!alive(token) || !draft || save.disabled) return
        const {revision,richText,...payload}=draft
        if (payload.structuredExperiment) {
          const domain=catalog?.domains.find(d=>d.id===structured.domain)
          if (domain) {
            const value=structuredClone(structured)
            function normalize(fields,values) {
              for (const f of fields || []) {
                const raw=values?.[f.key]
                if (f.type!=='number' || typeof raw!=='string') continue
                const v=raw.trim()
                if (!v) {delete values[f.key]; continue}
                const n=Number(v)
                if (!numberText.test(v) || !Number.isFinite(n) || (Number.isInteger(n)&&!Number.isSafeInteger(n)) ||
                    (n===0 && /[1-9]/.test(v.split(/[eE]/)[0]))) throw Error(f.label+' 请填写可表示的有限数字，未测量可留空')
                values[f.key]=n
              }
            }
            normalize(domain.fields,value.fields)
            for (const step of value.steps || []) normalize(domain.operations.find(o=>o.id===step.type)?.fields,step.values)
            payload.structuredExperiment=value
          }
        }
        payload.name=payload.name.trim()
        if (!record) payload.researchLinks=[]
        if (old.notesRTF && payload.notesRTF===old.notesRTF) {
          // Metadata-only changes leave the exact original bytes and line endings on the server.
          delete payload.notesRTF
          delete payload.notes
        }
        const result=await call('notebookSave',{project_id:project,id:record?.id,expected_revision:revision,payload})
        if (drafts.get(draftKey)===draft) drafts.delete(draftKey)
        if (alive(token)) {
          toast('已保存版本 '+result.revision)
          search.value=''
          await refresh(project,'entry',result.id)
        }
      })
    }
    function bind(input,fn) {
      input.disabled=protectedEntry
      on(input,'input',fn)
      on(input,'keydown',e=>{
        if ((e.ctrlKey || e.metaKey) && e.key==='s') {
          e.preventDefault()
          if (!save.disabled) return saveChanges()
        }
      })
    }
    function renderStructured() {
      block.replaceChildren()
      if (kind.value==='protocol' || (!structured && protectedEntry)) return
      if (!catalog?.domains?.length) {
        block.append(element('small','nb-hint','实验字段目录不可用，已有条件会原样保留。'))
        return
      }
      const domain=catalog.domains.find(d=>d.id===structured?.domain)
      if (!structured) {
        const add=element('div','nb-row')
        const menu=choice('实验领域',[['','选择实验领域…'],...catalog.domains.map(d=>[d.id,d.title])])
        const begin=button('添加实验条件',()=>{
          if (!menu.value || structured) return
          structured={schemaVersion:catalog.schemaVersion,domain:menu.value,role:'researcher',replicateKind:'unknown',fields:{},steps:[]}
          change()
          renderStructured()
        })
        begin.disabled=true
        on(menu,'change',()=>{begin.disabled=!menu.value})
        add.append(menu,begin)
        block.append(add)
        return
      }
      if (!domain || structured.schemaVersion!==catalog.schemaVersion) {
        block.append(element('p','nb-hint','此版本的实验字段不可编辑，保存时保留原数据。'))
        return
      }
      const s=structured
      s.fields??={}
      s.steps??=[]
      const group=element('details','nb-conditions')
      group.open=!old.structuredExperiment || !!saved
      const summary=element('summary','','样品与条件 · '+domain.title)
      const grid=element('div','nb-grid')
      group.append(summary,grid)
      function prop(target,key,label,options,def='') {
        const node=options?choice(label,options):field(label)
        node.value=target[key]??def
        if (!options) node.maxLength=300
        bind(node,()=>{target[key]=node.value; change()})
        grid.append(labeled(label,node))
      }
      prop(s,'sampleId','样品编号')
      prop(s,'experimentalUnitId','独立实验单元编号')
      prop(s,'replicateKind','重复类型',[['unknown','尚未确认'],['independent','独立重复'],['repeated','同一单元重复测量']],'unknown')
      prop(s,'role','记录身份',[['researcher','研究人员'],['student','学生'],['technician','技术人员']])
      group.append(element('p','nb-hint','同一样品的重复测量不能计为多个独立样本。未测量的条件请留空。'))
      function fields(defs,target) {
        const grid=element('div','nb-grid')
        for (const f of defs) {
          const title=withUnit(f.label,f.unit)
          const input=f.type==='select' ? choice(title,[['','尚未记录'],...f.options.map(v=>[v,v])]) : field(title)
          input.value=target[f.key]??''
          if (f.type==='number') input.inputMode='decimal'
          if (f.type!=='select') input.maxLength=5000
          bind(input,()=>{
            if (input.value==='') delete target[f.key]
            else target[f.key]=input.value
            change()
          })
          grid.append(labeled(title,input))
        }
        return grid
      }
      group.append(fields(domain.fields,s.fields))
      if (!protectedEntry && record && old.structuredExperiment) group.append(extract,review)
      const steps=element('div','nb-steps')
      group.append(steps)
      function drawSteps() {
        steps.replaceChildren(element('h3','','操作步骤 · '+s.steps.length))
        for (const [i,step] of s.steps.entries()) {
          const op=domain.operations.find(o=>o.id===step.type)
          if (!op) continue
          const row=element('div','nb-row')
          row.append(element('strong','',(i+1)+'. '+op.title),element('div','nb-space'))
          if (!protectedEntry) {
            const remove=button('移除',()=>{
              row.replaceChildren(element('span','nb-hint','移除本步参数和观察？'),button(t('取消'),drawSteps),button('确认移除',()=>{
                s.steps.splice(i,1);change();drawSteps()
              }))
            })
            function move(delta) {
              const target=i+delta
              if(target<0||target>=s.steps.length||s.steps[i]!==step)return
              s.steps.splice(i,1);s.steps.splice(target,0,step);change();drawSteps()
              steps.querySelectorAll('.nb-observation')[target]?.focus()
            }
            const up=button('上移步骤',()=>move(-1)),down=button('下移步骤',()=>move(1))
            up.disabled=i===0;down.disabled=i===s.steps.length-1
            row.append(up,down,remove)
          }
          const note=element('textarea','field nb-observation')
          note.setAttribute('aria-label','步骤 '+(i+1)+' 观察')
          note.placeholder='本步观察或异常'
          note.maxLength=10000
          note.value=step.observation||''
          bind(note,()=>{step.observation=note.value;change()})
          steps.append(row,fields(op.fields,step.values??={}),note)
        }
        if (!protectedEntry && s.steps.length<200) {
          const row=element('div','nb-row')
          const menu=choice('操作类型',domain.operations.map(o=>[o.id,o.title]))
          menu.value=domain.operations[0].id
          row.append(menu,button('添加步骤',()=>{
            s.steps.push({type:menu.value,id:crypto.randomUUID(),values:{},observation:''})
            change()
            drawSteps()
          }))
          steps.append(row)
        }
      }
      drawSteps()
      block.append(group)
    }
    for (const input of [name,date,status]) bind(input,change)
    note.disabled=protectedEntry
    on(note,'keydown',e=>{
      if(!e.isComposing&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){
        e.preventDefault()
        if(!save.disabled)return saveChanges()
      }
    })
    controls()
    if(!record){
      tools.append(kind)
      on(kind,'change',()=>{
        if(structured&&kind.value==='protocol'){
          kind.value='entry'
          toast(t('请先保存含实验条件的记录，再新建方案。'))
          return
        }
        capture.hidden=kind.value==='protocol'
        renderStructured()
        change()
      })
    }
    tools.append(date,status,exportMenu)
    if (categories.length) {
      folder.disabled=protectedEntry
      on(folder,'change',change)
      tools.append(folder)
    }
    tools.append(element('div','nb-space'))
    if (record) {
      tools.append(versions,chat,handoff)
      if(datasets.some(d=>related(d).some(r=>r.id===record.id)))tools.append(plot)
    }
    tools.append(discard)
    if (!protectedEntry) tools.append(save)
    panel.append(name,tools,historyPanel)
    if (protectedEntry) panel.append(element('p','nb-hint',record.state!=='confirmed'
      ? '此记录尚未确认，当前只读。' : '已保存的版本发生变化。请复制未保存内容后放弃更改，重新核对。'))
    const capture=captureRecord({call,toast,projectId:project,record:record||null,data,assets,
      alive:()=>alive(token),refresh:async asset=>{
        const target=project
        await refresh(project,'entry',record?.id||'new')
        if(asset&&active&&target===project&&current===record?.id)captureView?.revealAudio(asset)
      },work,
      dirty:()=>drafts.has(draftKey),readonly:protectedEntry,change:patch=>{Object.assign(capturePatch,patch);change()},save:saveChanges})
    captureView=capture
    capture.hidden=kind.value==='protocol'
    panel.append(format.view,validation,capture,block)
    renderStructured()
    if (!record) { name.focus(); return }
    if (old.proposalSource || old.draftSource==='codex') {
      const proposal=old.proposalSource
      const plan=element('section','nb-proof')
      const source=library.entries.find(item=>item.id===proposal?.resourceId && item.kind==='result')
      if (source) plan.append(button('查看建议来源',()=>display('result',source.id),'nb-inline'))
      if (Array.isArray(old.draftEvidence) && old.draftEvidence.length) {
        const evidence=element('details','nb-fold')
        evidence.append(element('summary','','查看草稿依据'),element('div','nb-evidence-text',JSON.stringify(old.draftEvidence,null,2)))
        plan.append(evidence)
      }
      if (record.state==='draft' && !saved) {
        plan.append(element('p','nb-hint','AI 草稿尚未执行。核对内容及来源后可将它确认为计划。'))
        const approve=button(t('确认为计划'),()=>work(async()=>{
          if (!alive(token) || drafts.has(draftKey)) return
          const approved=await call('notebookConfirmDraft',{project_id:project,id:record.id,expected_revision:record.revision})
          if (!alive(token)) return
          if (approved.id!==record.id || approved.state!=='confirmed' || approved.payload.status!=='planned')
            throw Error('计划状态有变化，请重新打开记录核对。')
          await refresh(project,'entry',record.id)
          if (active) toast('已确认为计划，尚未执行。')
        }),'btn primary')
        approve.disabled=true
        const row=element('div','nb-row')
        row.append(checkbox('我已核对草稿',false,checked=>{approve.disabled=!checked}),element('div','nb-space'),approve)
        plan.append(row)
      }
      if (plan.children.length) panel.append(plan)
    }
    const links = element('section','nb-links')
    links.append(element('h3','','关联数据'))
    const linked=datasets.filter(d=>related(d).some(link=>link.id===record.id))
    for (const data of linked) links.append(button(data.title,()=>display('data',data.id)))
    if (!protectedEntry && canLink(record)) {
      const other=datasets.filter(d=>!linked.includes(d))
      if (other.length) {
        const select=choice('关联已有数据',[['','选择已有数据…'],...other.map(d=>[d.id,d.title])])
        const link=button('关联',()=>work(async()=>{
          if (!select.value || !alive(token)) return
          const target=other.find(d=>d.id===select.value)
          if (target.linkedRecords?.some(r=>r.matchEvidence)) {
            display('data',target.id)
            toast('已有样品自动匹配，请在数据文件中复核关联。')
            return
          }
          if (!target.linksFingerprint || target.linkedRecords?.some(link=>!records.some(r=>r.id===link.id && canLink(r)))) {
            throw Error('存在不可更改的关联，请在文件中核对。')
          }
          await call('notebookDatabaseSetLinks',{project_id:project,dataset_id:target.id,
            record_ids:[...(target.linkedRecords||[]).map(link=>link.id),record.id],
            expected_links_fingerprint:target.linksFingerprint})
          if (alive(token)) await refresh()
        }))
        link.disabled=true
        on(select,'change',()=>{ link.disabled=!select.value })
        links.append(select,link)
      }
      links.append(button('导入并关联',()=>attach(record.id)))
    }
    panel.append(links)
    library.attach(panel,record,token).catch(notify)
    panel.append(removal)
  }
  function attach(recordId) {
    return work(async()=>{
      const picks=await call('host.pickFiles',{extensions:['csv','tsv','xlsx','txt','dat'],multiple:true})
      if (!active || !picks?.length) return
      const paths=[...new Set(picks)]
      if (paths.length>200) throw Error('每批最多导入 200 个文件')
      const fromMode=mode, fromID=current
      let token=version
      const importRows=paths.map(path=>({path,excel:/\.xlsx$/i.test(path),file:path.split(/[\\/]/).at(-1),
        link:recordId || 'automatic',include:true,ready:!(/\.xlsx$/i.test(path)),serial:0}))
      const group=field('新数据目录名称')
      group.placeholder='新数据目录名称（选填）'
      group.maxLength=100
      const groupInfo=element('small','nb-hint','仅在本项目中分组，不移动原始文件。填写名称后默认暂不关联。')
      on(group,'input',()=>{
        if (group.value.trim()) for(const r of importRows) if(r.link==='automatic' && r.menu) {
          r.link='manual'
          r.menu.value='manual'
        }
        update()
      })
      const commit=button('确认导入',()=>work(submit),'btn primary')
      const actions=element('div','nb-row')
      const count=element('small','nb-hint')
      const list=element('div','nb-imports')
      const cancel=button(t('取消'),()=>display(fromMode,fromID))
      actions.append(count,element('div','nb-space'),cancel,commit)
      function update() {
        const waiting=importRows.filter(r=>r.include)
        count.textContent=join([waiting.length+' 个文件',waiting.some(r=>!r.ready)&&'请检查工作表或区域'])
        commit.disabled=!waiting.length || waiting.some(r=>!r.ready)
      }
      async function submit() {
        if (!alive(token) || commit.disabled) return
        const selected=importRows.filter(r=>r.include)
        const directory=group.value.trim()
        if (directory && (/[\\/]/u.test(directory) || ['.','..'].includes(directory) ||
            folders.some(f=>f.title.toLowerCase()===directory.toLowerCase())))
          throw Error('请使用未占用的数据目录名称，不能填写路径。')
        if (directory && new Set(selected.map(r=>r.file.toLowerCase())).size!==selected.length)
          throw Error('同一目录内存在重名文件，请分批导入。')
        const uid=directory&&Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('')
        const files=selected.map(r=>({
          ...(directory?{folder:{key:uid,name:directory,relative:r.file}}:{}),
          path:r.path,record_ids:['automatic','manual'].includes(r.link)?[]:[r.link],
          link_mode:r.link==='automatic'?'automatic':'manual',
          ...(r.excel?{options:r.options}:{})
        }))
        const batch=await call('notebookDatabaseImportBatch',{project_id:project,files})
        if (!alive(token)) return
        toast(join([batch.imported+' 个新文件',batch.reused && '已存在 '+batch.reused+' 个',batch.failed && batch.failed+' 个未完成']))
        const first=batch.results.find(r=>r.dataset_id)
        const errors=batch.results.filter(item=>item.status==='error')
        const notices=batch.results.filter(item=>matchStatus[item.fieldMatch?.status] && item.fieldMatch.status!=='linked')
        if (recordId || !first) await refresh(project,fromMode,fromID)
        else {search.value='';await refresh(project,'data',first.dataset_id)}
        if (!active) return
        for (const item of [...errors,...notices]) panel.prepend(element('p','nb-hint',join([
          selected[item.index].file,item.error||matchStatus[item.fieldMatch.status]])))
      }
      async function previewWorkbook(row,box,sheet='') {
        const request=++row.serial
        row.ready=false
        update()
        box.replaceChildren(element('small','nb-hint','正在读取工作表…'))
        let result
        try { result=await call('notebookWorkbookPreview',{path:row.path,sheet}) }
        catch(error) {
          if (alive(token) && request===row.serial) box.replaceChildren(element('p','nb-hint',error.message),
            button('重试预览',()=>previewWorkbook(row,box)))
          return
        }
        if (!alive(token) || request!==row.serial) return
        const picker=choice(t('工作表'),result.sheets.map(s=>[s.name,s.name]))
        picker.value=result.sheet
        on(picker,'change',()=>previewWorkbook(row,box,picker.value))
        const range=field(t('Excel 数据范围'))
        range.placeholder='如 B3:E120'
        range.maxLength=24
        const headers=choice('列名来源',[['labels','首行作为列名'],['column_letters','按列字母命名']])
        headers.value='labels'
        const sheetInfo=result.sheets.find(s=>s.name===result.sheet)
        const info=element('small','nb-hint')
        function validate() {
          const area=range.value.trim().toUpperCase()
          const letters=headers.value==='column_letters'
          const error=letters&&!area ? '请指定只含数据的区域，第一行将计入数据。'
            : area && !/^[A-Z]{1,3}[1-9]\d{0,6}:[A-Z]{1,3}[1-9]\d{0,6}$/.test(area) ? '区域格式应为 B3:E120' : ''
          row.options={sheet:result.sheet,...(area?{cell_range:area}:{}),...(letters?{header_mode:'column_letters'}:{})}
          row.ready=!error
          info.textContent=error || join([sheetInfo?.rows&&sheetInfo?.columns&&sheetInfo.rows+' 行 × '+sheetInfo.columns+' 列',
            '预览左上角，最多 20 行 × 30 列',letters?'选区首行计为数据':'选区首行为列名，整表导入可留空'])
          update()
        }
        on(range,'input',validate)
        on(headers,'change',validate)
        const grid=element('div','nb-grid')
        grid.append(labeled(t('工作表'),picker),labeled(t('数据范围'),range),labeled('列名来源',headers))
        const columns=(result.cells[0]||[]).map((_,i)=>[i,(i>=26?'A':'')+String.fromCharCode(65+i%26)])
        box.replaceChildren(grid,info,table([['row','行'],...columns],result.cells.map((r,i)=>({...r,row:i+1}))))
        validate()
      }
      // The record-specific picker already supplies an explicit association.
      // Non-workbook files need no sheet/range confirmation on this path.
      if (recordId && !importRows.some(r=>r.excel)) {
        await submit()
        return
      }
      captureView?.dispose();captureView=undefined
      token=++version
      panel.replaceChildren(element('h2','','核对导入内容'),group,groupInfo,
        element('p','nb-hint','只归档所选文件。自动匹配要求数据中只有一个样品编号，且仅一条有效实验记录与它完全一致。手动选择将以明确关联为准。'),list,actions)
      detail.scrollTop=0
      const options=[['automatic','按样品编号自动匹配'],['manual','暂不关联'],...records.filter(canLink).map(r=>[r.id,recordLabel(r)])]
      for (const row of importRows) {
        const item=element('section','nb-import')
        const label=importRows.filter(r=>r.file===row.file).length===1?row.file:row.path
        const bar=element('div','nb-row')
        const link=choice('导入关联记录',options)
        row.menu=link
        link.value=row.link
        on(link,'change',()=>{row.link=link.value})
        const box=element('div','nb-sheet')
        const applyAll=button(t('应用到全部未完成文件'),()=>{
          for(const target of importRows){
            if(!target.include||!target.menu||target.done)continue
            target.link=link.value;target.menu.value=link.value
          }
          update()
        })
        applyAll.hidden=importRows.length<2
        bar.append(checkbox(label,true,v=>{row.include=v;link.disabled=applyAll.disabled=!v;box.hidden=!v;update()}),
          element('div','nb-space'),link,applyAll)
        item.append(bar,box)
        list.append(item)
        if (row.excel) {
          box.append(button('预览并选择工作表',()=>previewWorkbook(row,box)))
          row.start=()=>previewWorkbook(row,box)
        }
      }
      update()
      await importRows.find(r=>r.excel)?.start()
    })
  }

  function linkReview(data,token) {
    const block=element('section','nb-links')
    const direct=data.linkedRecords || [], selected=new Set(direct.map(r=>r.id))
    const editable=records.filter(canLink)
    const notice=matchStatus[data.fieldMatchStatus]
    const row=element('div','nb-row')
    const editor=element('div','nb-assignment')
    editor.hidden=true
    row.append(element('h3','',t('关联实验')))
    if (notice) row.append(element('small','nb-hint',notice))
    block.append(row)
    for (const link of related(data)) {
      const record=records.find(r=>r.id===link.id)
      if (!record) continue
      const e=link.matchEvidence
      const why=e?join(['原始列 '+e.sourceField,e.value,'原文 “'+e.quote+'”'])
        :link.folderName?'来自文件夹 '+link.folderName:'手动关联'
      const item=element('div','nb-row')
      item.append(button(link.name,()=>display('entry',link.id)),element('small','nb-hint',why))
      block.append(item)
    }
    // Replacing all direct links must never silently discard hidden or
    // protected links, or override a concurrent review in another client.
    if (!data.linksFingerprint || direct.some(r=>!editable.some(x=>x.id===r.id))) {
      block.append(element('small','nb-hint','含不可编辑的关联，已保留原样。'))
      return block
    }
    if (!editable.length) {
      block.append(element('small','nb-hint','新建实验记录后可手动关联。'))
      return block
    }
    const edit=button('复核关联',()=>{editor.hidden=false;edit.hidden=true})
    const changes=element('p','nb-hint')
    const choices=element('div','nb-checks')
    const apply=button('确认更改关联',()=>work(async()=>{
      if (!alive(token) || apply.disabled) return
      await call('notebookDatabaseSetLinks',{project_id:project,dataset_id:data.id,
        record_ids:[...selected],expected_links_fingerprint:data.linksFingerprint})
      if (alive(token)) await refresh()
    }),'btn primary')
    function status() {
      const removed=direct.filter(r=>!selected.has(r.id))
      const added=[...selected].filter(id=>!direct.some(r=>r.id===id))
      const adopting=direct.some(r=>r.matchEvidence) && !removed.length
      apply.disabled=(!adopting && !removed.length && !added.length) || selected.size>100
      changes.textContent=join([selected.size+' / 100 条',added.length && '新增 '+added.length+' 条',
        removed.length && '解除 '+removed.map(r=>r.name).join('、'),adopting && '自动匹配将改为手动确认'])
    }
    function reset() {
      choices.replaceChildren()
      selected.clear()
      for (const link of direct) selected.add(link.id)
      for (const record of editable) choices.append(checkbox(recordLabel(record),selected.has(record.id),checked=>{
        if (checked) selected.add(record.id)
        else selected.delete(record.id)
        status()
      }))
      status()
    }
    reset()
    const actions=element('div','nb-row')
    actions.append(button(t('取消'),()=>{
      reset()
      editor.hidden=true
      edit.hidden=false
    }),apply)
    editor.append(element('p','nb-hint','确认后将按勾选结果替换直接关联，停止自动匹配。原始文件、实验记录和文件夹关联不变。'),choices,changes,actions)
    row.append(element('div','nb-space'),edit)
    block.append(editor)
    return block
  }
  // A prepared context is a new, explicit selection. The dataset's existing
  // conversation stays available independently through moduleConversation.
  function contextPicker(host,data,token,trigger) {
    const selected=new Set(), reports=new Set()
    const linked=new Map(related(data).map(ref=>[ref.id,ref]))
    const available=library.entries.filter(item=>item.report?.dataset_id===data.id &&
      item.report.dataset_revision===data.revision && item.report.source_sha256===data.sha256)
    const describe=(row)=>join([row.title,new Date(row.createdAt).toLocaleString('zh-CN')])
    const hint=value=>element('p','nb-hint',value)
    const title=element('div','nb-row'), body=element('div','nb-joint-body')
    const status=hint(''), controls=element('div','nb-row')
    const close=()=>{
      host.replaceChildren()
      trigger.focus()
    }
    const summary=element('h3')
    title.append(summary,element('div','nb-space'),button(t('取消'),close))
    status.setAttribute('role','status')
    host.replaceChildren(title,body,status,controls)
    const fold=(label,node)=>{
      const details=element('details','nb-fold')
      details.append(element('summary','',label),node)
      return details
    }
    const preview=button('预览分析背景',()=>work(async()=>{
      if (!alive(token)) return
      status.textContent='正在核对数据、关联和计算报告…'
      try {
        const response=await call('notebookDatabaseContextPreview',{project_id:project,dataset_id:data.id,
          record_ids:[...selected].sort(),analysis_ids:[...reports].sort()})
        if (!alive(token)) return
        const s=response.snapshot
        const same=(items,picks)=>Array.isArray(items) && items.length===picks.size &&
          new Set(items.map(x=>x.id)).size===picks.size && items.every(x=>picks.has(x.id))
        if (!response.contextToken || !s?.fingerprint || s.project?.id!==project || s.dataset?.id!==data.id ||
            s.dataset.sha256!==data.sha256 || s.dataset.revision!==data.revision ||
            !same(s.records,selected) || !same(s.analyses,reports) ||
            s.records.some(r=>linked.get(r.id).recordRevision!==r.revision || drafts.has(key(r.id))) ||
            s.analyses.some(a=>a.datasetId!==data.id || a.datasetRevision!==data.revision || a.sourceSHA256!==data.sha256 ||
              !available.some(x=>x.id===a.id && x.report.result_hash===a.resultHash)))
          throw Error('所选内容或版本已变化，请重新打开数据文件后核对。')
        present(response)
      } catch(error) {
        if (alive(token)) status.textContent=error.message
      }
    }),'btn primary')
    function select() {
      summary.textContent='联合分析 · 选择本次背景'
      const count=element('small')
      const options=(items,picks,caption,empty)=>{
        const box=element('div','nb-joint-list')
        if (!items.length) box.append(hint(empty))
        for (const item of items) {
          const blocked=picks===selected && drafts.has(key(item.id))
          const row=checkbox(join([caption(item),blocked&&'请先保存本地更改']),picks.has(item.id),checked=>{
            if (checked) picks.add(item.id)
            else picks.delete(item.id)
            update()
          })
          if (blocked) row.children[0].disabled=true
          box.append(row)
        }
        return box
      }
      function update() {
        count.textContent=selected.size+' 条实验记录 · '+reports.size+' 份计算报告'
        preview.disabled=selected.size>12 || reports.size>12
        status.textContent=preview.disabled?'实验记录和报告各最多选择 12 项。':'仅在本机预览。确认后新建聊天，发送消息时才向模型提供所选资料。'
      }
      body.replaceChildren(hint(join([data.title,'v'+data.revision,data.rows+' 行',data.fields.length+' 列'])),
        element('h3','','已关联的实验记录'),options([...linked.values()],selected,
          r=>join([r.name,'v'+r.recordRevision,states[r.status],r.entryType==='protocol'&&'方案',
            r.reviewState==='draft'&&'待审核',r.folderName]),'暂无关联。可先在数据文件下方复核关联。'),
        element('h3','','当前版本的计算报告'),options(available,reports,describe,'暂无报告，可先计算描述统计、相关性或 PCA。'))
      controls.replaceChildren(count,element('div','nb-space'),preview)
      update()
    }
    function present({snapshot:s,contextToken}) {
      summary.textContent='核对分析背景'
      const d=s.dataset
      const grid=table(d.fields.map(f=>[f,withUnit(f,d.units?.[f])]),d.preview)
      body.replaceChildren(element('strong','',join([d.title,'v'+d.revision,d.rows+' 行',d.fields.length+' 列'])),
        fold('预览数据 · 前 '+d.preview.length+' 行',grid))
      for (const r of s.records) {
        const details=element('div','nb-context-record')
        details.append(element('p','nb-evidence-text',r.notes||'无正文'))
        const supplemental=[
          ['结构化条件',r.structuredExperiment],['记录参数',r.parameters],['语音转写',r.transcripts],
          ['方案引用',r.protocolLinks],['文献依据',r.literatureLinks],['AI 摘要',r.captureAnalysis]
        ]
        for (const [label,value] of supplemental) if (value && Object.keys(value).length)
          details.append(fold(label,element('div','nb-evidence-text',JSON.stringify(value,null,2))))
        const block=fold(join([r.title,'v'+r.revision,r.experimentDate,states[r.status],
          r.entryType==='protocol'&&'方案',r.reviewState==='draft'&&'待审核']),details)
        block.open=s.records.length<=2
        body.append(block)
      }
      for (const a of s.analyses) {
        const details=element('div','nb-context-report')
        renderReport(details,a.result)
        const block=fold(available.find(item=>item.id===a.id).title+' · v'+a.revision,details)
        block.open=s.analyses.length===1
        body.append(block)
      }
      const basis=element('div','nb-context-record')
      basis.append(hint('原件 SHA-256 '+d.sha256),hint('背景指纹 '+s.fingerprint))
      for (const f of s.folderLinks||[]) basis.append(hint(join([f.name,f.relative,'目录 v'+f.revision])))
      for (const message of s.limitations||[]) basis.append(hint(message))
      basis.append(fold('完整背景快照',element('div','nb-evidence-text',JSON.stringify(s,null,2))))
      body.append(fold('来源、指纹与限制',basis))
      status.textContent='共 '+s.records.length+' 条实验记录、'+s.analyses.length+' 份计算报告。确认仅准备聊天，不会自动发送。'
      const prepare=button('确认并准备聊天',()=>work(async()=>{
        if (!alive(token)) return
        try {
          const result=await call('notebookDatabasePrepareChat',{contextToken})
          if (!alive(token)) return
          if (!result.session?.id || result.snapshotFingerprint!==s.fingerprint)
            throw Error('分析聊天与所选背景不一致，请重新预览。')
          await openChat(result.session.id)
        } catch(error) {
          if (alive(token)) {
            status.textContent=error.message
            prepare.disabled=true
          }
        }
      }),'btn primary')
      controls.replaceChildren(button('返回选择',select),element('div','nb-space'),prepare)
      detail.scrollTop=0
    }
    select()
    detail.scrollTop=0
  }

  async function showData(data, token) {
    let verifiedRows
    const actions=element('div','nb-row')
    const preview=element('div','nb-preview')
    const stats=element('div','nb-preview')
    const settings=element('div','nb-analysis')
    const methods=choice('分析方法',[['summary','描述统计'],['pearson','Pearson 相关'],['pca','主成分分析 PCA']])
    methods.value='summary'
    const options=data.fields.map(f=>[f,withUnit(f,data.units?.[f])])
    const x=choice('X 字段',options), y=choice('Y 字段',options), features=new Set()
    x.value=data.fields[0]
    y.value=data.fields[1]||data.fields[0]
    const featureList=element('div','nb-checks')
    const featureCount=element('small','nb-hint')
    const analyze=button(t('计算描述统计'),()=>work(async()=>{
      const mode=methods.value
      const params=mode==='pearson'?{x:x.value,y:y.value}:mode==='pca'?{features:[...features]}:{}
      stats.replaceChildren()
      const report=await call('notebookDatasetAnalyze',{project_id:project,dataset_id:data.id,mode,...params})
      if (!alive(token)) return
      if (report.sha256!==data.sha256 || report.dataset_revision!==data.revision) throw Error('数据版本已变化，请刷新后重新核对')
      renderReport(stats,report,verifiedRows)
      // Read the persisted summary rather than manufacturing an archive from
      // the visible table. The new report retains its own input revision.
      if (report.analysisId) {
        const state = await call('notebookState',{project_id:project})
        if (!alive(token)) return
        library.setReports(state.records)
        library.forDataset(history,data)
        if (library.entries.some(item=>item.id===report.analysisId))
          stats.append(button(t('查看归档'),()=>display('result',report.analysisId)))
      }
    }))
    function update() {
      stats.replaceChildren()
      const mode=methods.value
      analyze.disabled=mode==='pearson'?x.value===y.value:mode==='pca'&&(features.size<2 || features.size>20)
      featureCount.textContent=features.size+' / 20 列 · 选择至少两个数值字段，缺失行会排除。'
    }
    for (const [field,title] of options) featureList.append(checkbox(title,false,checked=>{
      if (checked) features.add(field)
      else features.delete(field)
      update()
    }))
    on(x,'change',update)
    on(y,'change',update)
    on(methods,'change',()=>{
      settings.replaceChildren()
      if (methods.value==='pearson') {
        const grid=element('div','nb-grid')
        grid.append(labeled('X 字段',x),labeled('Y 字段',y))
        settings.append(grid,element('small','nb-hint','选择两个不同的数值列，将按完整配对计算。'))
        analyze.textContent='计算相关'
      } else if (methods.value==='pca') {
        settings.append(featureCount,featureList)
        analyze.textContent='计算 PCA'
      } else analyze.textContent=t('计算描述统计')
      update()
    })
    const joint=element('section','nb-joint')
    const choose=button('联合分析',()=>contextPicker(joint,data,token,choose),'btn primary')
    actions.append(element('span','nb-hint',join([data.rows+' 行',data.fields.length+' 列'])),element('div','nb-space'),
      methods,analyze,button(t('在聊天中分析'),()=>conversation(undefined,data.id)),button('多表绘图',()=>projectPanel(true)),choose)
    const history = element('section','nb-reports')
    library.forDataset(history,data)
    if(syntheticTable(data))panel.append(element('p','rp-demo','合成演示 · 程序生成的虚构数据，仅用于体验，不支持研究结论。'))
    panel.append(joint,element('h2','',data.title),actions,settings,stats,preview,history,linkReview(data,token))
    async function load(offset) {
      const request = ++position
      const result = await call('notebookDatasetPreview', {project_id:project,dataset_id:data.id,
        revision:data.revision,sha256:data.sha256,offset,limit:20})
      if (!alive(token) || request !== position) return
      verifiedRows=offset===0 && result.preview.length===data.rows && result.sha256===data.sha256 &&
        result.revision===data.revision ? result.preview : undefined
      const nav = element('div','nb-row nb-pages')
      const prev = button(t('上一页'),()=>load(Math.max(0,offset-20)))
      const next = button(t('下一页'),()=>load(result.nextOffset))
      prev.disabled = !offset
      next.disabled = !Number.isInteger(result.nextOffset)
      nav.append(prev, element('span','nb-hint',result.rows ? (offset + 1) + ' – ' + (offset + result.preview.length) + ' / ' + result.rows : '暂无数据'),next)
      const columns = result.fields.map(field=>[field,field+(result.units?.[field] ? ' ('+result.units[field]+')' : '')])
      preview.replaceChildren()
      if(['legacy','none','labels'].includes(result.headerMode)){
        const mode=result.headerMode
        const first=element('div','nb-row nb-pages')
        first.append(element('span','nb-hint',mode==='none'?'首行计入数据':mode==='labels'?'首行作为列名':'旧解析 · 首行用作列名，请核对'))
        const reparse=header_mode=>work(async()=>{
          if(!alive(token)||request!==position)return
          const saved=await call('notebookDatabaseReparse',{project_id:project,dataset_id:data.id,
            revision:result.revision,sha256:result.sha256,header_mode})
          if(!alive(token)||request!==position)return
          if(!saved.dataset?.id)throw Error('未读取到新的解析版本，请刷新数据文件。')
          search.value=''
          await refresh(project,'data',saved.dataset.id)
        })
        if(mode!=='none')first.append(button('另按无表头解析',()=>reparse('none')))
        if(mode!=='labels')first.append(button(mode==='legacy'?'确认首行为列名':'另按有表头解析',()=>reparse('labels')))
        preview.append(first)
      }
      preview.append(table(columns,result.preview))
      if (offset || !next.disabled) preview.append(nav)
      const copy=button(t('复制此页'),async()=>{
        const cells=row=>row.map(v=>String(v??'').replace(/[\t\n\r]/g,' ')).join('\t')
        const tsv=[cells(columns.map(c=>c[1])),...result.preview.map(row=>cells(result.fields.map(k=>row[k])))].join('\n')
        if(!await write(tsv))throw Error('无法复制表格，请重试。')
        copy.textContent=t('已复制')
      })
      const task=codexTask(project,{dataset:data,offset,count:result.preview.length})
      const toolbar=element('div','nb-row')
      toolbar.append(copy)
      if(task)toolbar.append(button(t('交给 Codex…'),()=>{if(alive(token)&&request===position)openTask(task)}))
      preview.append(toolbar)
      for (const warning of result.warnings || []) preview.append(element('p','nb-hint',warning))
    }
    await load(0)
  }

  try {
    const pending=initialFilter==='pending'&&drafts.keys().next().value
    if(pending){
      const sep=pending.indexOf('/')
      await refresh(pending.slice(0,sep),'entry',pending.slice(sep+1))
      if(active)toast('请保存或放弃未提交的记录。')
    }else if(initialFilter?.projectId){
      await refresh(initialFilter.projectId,initialFilter.datasetId?'data':'entry',initialFilter.datasetId||initialFilter.recordId||'',initialFilter)
    }else await refresh()
  } catch (error) { notify(error); if (active) blank.hidden=false }
  return () => { active = false; ++version; captureView?.dispose(); closeBattery?.(); closeProjects?.(); page.remove() }
}
