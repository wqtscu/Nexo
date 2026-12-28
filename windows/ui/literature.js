import {t} from './locale.js'
import {createReader} from './reader.js'
import {materials,relationshipMap,selectLibrarySource,organize,archivedCollections} from './library-tools.js'
// Library contents are untrusted. Render metadata, filenames, and excerpts as text.
function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = String(text)
  return node
}
const statusName = status => ({
  indexed: '可检索', partial: '部分页面可检索', metadata_only: '仅题录', missing: '缺少全文',
  needs_ocr: '需要 OCR', failed: '失败', waiting: '等待重试', needs_verification: '需手动处理',
  manual_pdf_needed: '需手动补挂', already_attached: '已有全文', pending: '正在索引'
})[status] || '待处理'
const isActive = job => ['queued', 'running', 'cancelling'].includes(job?.status)
const join = parts => parts.filter(Boolean).join(' · ')
const info = doc => join([doc.authors?.[0], doc.journal, doc.year, doc.pageCount ? doc.pageCount + ' 页' : ''])

export async function literature({root, call, toast, openChat, openNotebook, initialFilter}) {
  let alive = true, epoch = 0, searchID = 0, readerID = 0, catalogID = 0, refreshID = 0
  let projectId = '', collections = [], searchTimer, pollTimer, busy = false, polling = false
  let queue = {}, policy = {}, autoPending, selected = null, expanded = false
  const jobs = new Map()
  const unfinished = new Map()
  let shown=[],archived=[]
  const valid = id => alive && id === epoch
  const report = error => { if (alive) toast(error?.message || String(error)) }
  const on = (node, event, fn) => node.addEventListener(event, e => {
    if (alive) Promise.resolve(fn(e)).catch(report)
  })
  function button(label, fn, cls = 'btn') {
    const node = el('button', cls, label)
    node.type = 'button'
    on(node, 'click', fn)
    return node
  }
  function input(label, type = 'text') {
    const node = el('input', 'field')
    node.type = type
    node.placeholder = label
    node.setAttribute('aria-label', label)
    return node
  }
  const page = el('section', 'lit-page')
  page.setAttribute('aria-label', t('文献库'))
  const side = el('aside', 'lit-side')
  const list = el('nav', 'lit-collections')
  list.setAttribute('aria-label', t('文献集合'))
  const picker = el('select', 'field lit-picker')
  picker.setAttribute('aria-label', t('文献集合'))
  on(picker, 'change', () => choose(picker.value))
  const newForm = el('form', 'lit-new')
  const newName = input('集合名称')
  newName.maxLength = 120
  const save = el('button', 'btn primary', '建立')
  save.type = 'submit'
  const dismiss = button(t('取消'), () => { newForm.hidden = true; newName.value = '' })
  newForm.append(newName, save, dismiss)
  newForm.hidden = true
  on(newForm, 'submit', async e => {
    e.preventDefault()
    const name = newName.value.trim()
    if (!name || save.disabled) return
    save.disabled = true
    try {
      const {project} = await call('literatureProjectCreate', {name})
      if (!alive) return
      newName.value = ''
      newForm.hidden = true
      await loadCollections(project.id)
    } finally { save.disabled = false }
  })
  const add = () => { newForm.hidden = false; newName.focus() }
  on(newName, 'keydown', e => { if (e.key === 'Escape') newForm.hidden = true })
  const sideHead = el('div', 'lit-row')
  const restore=button(t('已归档'),()=>archivedCollections({
    call,toast,archived,valid:()=>alive,refresh:target=>loadCollections(target)
  }),'btn lit-archived')
  restore.hidden=true
  sideHead.append(el('h2', '', t('文献集合')), picker, button(t('新建'), add),restore)
  side.append(sideHead, newForm, list)

  const main = el('div', 'lit-main')
  const header = el('div', 'lit-row lit-heading')
  const title = el('h2')
  const chat = button(t('关联聊天'), async () => {
    const ticket = epoch
    chat.disabled = true
    try {
      const session = await call('moduleConversation', {scope: 'literature', libraryId: projectId})
      if (valid(ticket)) await openChat(session.id)
    } finally { chat.disabled = false }
  })
  function libOptions(){
    const ticket=epoch
    return {call,toast,projectId,readPage,valid:()=>valid(ticket)}
  }
  const excerpts=button(t('素材库'),()=>materials(libOptions()))
  const map=button(t('文献关系'),()=>relationshipMap(libOptions()))
  const organizePapers=button('整理',()=>organize({...libOptions(),documents:shown,projectName:title.textContent,
    refresh:()=>loadCollections(projectId,true),archive:archiveCurrent}))
  header.append(title, organizePapers, map, excerpts, chat)
  const tools = el('div', 'lit-row lit-tools')
  const search = input(t('检索论文正文或筛选题录'), 'search')
  const pdf = button('导入 PDF', importFiles, 'btn primary')
  const ris = button('导入 RIS', () => importSource('endnote_ris'))
  const zotero=button('Zotero',()=>importSource('zotero'))
  async function importSource(kind){
    if(busy)return
    const ticket=epoch,target=projectId
    busy=true;renderQueue()
    try{
      const result=await selectLibrarySource({...libOptions(),kind,owner:root,projectName:title.textContent})
      if(result?.jobId)jobs.set(target,{id:result.jobId,status:'queued'})
    }finally{if(valid(ticket)){busy=false;renderQueue();if(jobs.has(target))schedule(250)}}
  }
  const folders=el('select','field lit-folders')
  folders.hidden=true
  folders.setAttribute('aria-label','按文件夹筛选')
  on(folders,'change',()=>showList())
  tools.append(search,folders,pdf,ris,zotero)
  const downloads = el('div', 'lit-oa')
  const controls = el('div', 'lit-row lit-controls')
  const autoLabel = el('label', 'lit-checkbox')
  const automatic = el('input')
  automatic.type = 'checkbox'
  automatic.disabled = true
  autoLabel.title = '只对本集合新导入且缺少全文的题录查询 DOI。离线时暂停，保留已有附件。'
  autoLabel.append(automatic, el('span', '', t('导入后自动获取开放全文')))
  const manual = button(t('补缺失全文'), () => action(queue.status === 'running'
    ? 'literatureBatchCancel' : queue.canResume ? 'literatureBatchResume' : 'literatureBatchStart'))
  const refresh = button('刷新', () => loadCollections(projectId, true))
  controls.append(autoLabel, manual, refresh)
  const progress = el('div', 'lit-progress')
  progress.setAttribute('role', 'status')
  const details = el('div', 'lit-details')
  downloads.append(controls, progress, details)
  const rows = el('div', 'lit-results')
  rows.setAttribute('aria-label', t('文献列表'))
  const reader = el('section', 'lit-reader')
  reader.setAttribute('aria-label', '文献正文')
  reader.hidden = true
  const empty = el('div', 'lit-empty')
  empty.append(el('h2', '', t('建立一个文献集合')), el('p', '', t('导入 PDF 或 RIS 题录，按页检索文献。')),
    button(t('新建集合'), add, 'btn primary'))
  const browser = el('div', 'lit-browser')
  browser.append(header, tools, downloads, rows)
  main.append(empty, browser, reader)
  page.append(side, main)
  root.replaceChildren(page)
  empty.hidden = browser.hidden = true

  function renderCollections() {
    restore.hidden=!archived.length
    restore.textContent='已归档 · '+archived.length
    list.replaceChildren()
    picker.replaceChildren()
    for (const project of collections) {
      const row = button('', () => choose(project.id), 'lit-collection')
      row.append(el('strong', '', project.name),
        el('small', '', (project.indexedCount || 0) + ' 篇可检索 · ' + (project.documentCount || 0) + ' 条'))
      row.setAttribute('aria-current', String(project.id === projectId))
      list.append(row)
      const option = el('option', '', project.name)
      option.value = project.id
      picker.append(option)
    }
    picker.disabled = !collections.length
    picker.value = projectId
    title.textContent = collections.find(item => item.id === projectId)?.name || '文献库'
  }

  function updateCollections(projects) {
    collections=projects.filter(p=>!p.archivedAt)
    archived=projects.filter(p=>p.archivedAt)
  }
  async function archiveCurrent(){
    const ticket=epoch,target=projectId
    const [list,status]=await Promise.all([
      call('literatureProjects',{}),call('literatureBatchStatus',{projectId:target})
    ])
    if(!valid(ticket))return
    const project=list.projects.find(p=>p.id===target)
    if(!project)throw Error('该集合已变更，请刷新列表。')
    if(busy||jobs.has(target)||project.activeJobId||status.status==='running'||status.indexingCount)
      throw Error('请先暂停全文下载，或等导入和索引完成后再归档。')
    if(!confirm('归档集合「'+project.name+'」？\n\n题录、PDF 和素材会保留，可从「已归档」恢复。'))return
    await call('literatureProjectArchive',{projectId:target,archived:true,confirmed:true})
    if(valid(ticket))await loadCollections()
    return true
  }
  async function loadCollections(prefer, keep = false, exact = false) {
    const id = ++catalogID
    const {projects} = await call('literatureProjects', {includeArchived:true})
    if (!alive || id !== catalogID) return
    updateCollections(projects)
    if (exact && !collections.some(item => item.id === prefer)) {
      renderCollections()
      throw Error('指定文献集合已不可用，请重新选择。')
    }
    const target = collections.some(item => item.id === prefer) ? prefer : collections[0]?.id || ''
    if (keep && target && target === projectId) {
      renderCollections()
      await Promise.all([readState(), showList()])
    } else await choose(target)
  }

  async function choose(target) {
    fullReader.dispose()
    page.classList.remove('reading')
    ++catalogID
    ++epoch
    ++readerID
    clearTimeout(searchTimer)
    clearTimeout(pollTimer)
    projectId = target
    queue = {}
    policy = {}
    autoPending = undefined
    search.value = ''
    folders.replaceChildren()
    folders.hidden=true
    selected = null
    expanded = busy = polling = false
    reader.hidden = true
    empty.hidden = !!target
    browser.hidden = !target
    renderCollections()
    if (!target) return
    const project=collections.find(item=>item.id===target)
    const pending=project?.activeJobId||project?.latestJobId
    if(pending&&!jobs.has(target)){
      const ticket=epoch
      const previous=await call('literatureJob',{jobId:pending})
      if(!valid(ticket)||target!==projectId)return
      if(isActive(previous))jobs.set(target,previous)
      else if(previous.canResume)unfinished.set(target,previous)
      else unfinished.delete(target)
    }
    renderQueue()
    await Promise.all([readState(), showList()])
  }

  function renderQueue() {
    const job = jobs.get(projectId)
    const active = queue.status === 'running'
    automatic.checked = autoPending ?? (policy.enabled === true)
    automatic.setAttribute('aria-busy', String(autoPending !== undefined))
    automatic.disabled = busy || policy.enabled === undefined
    pdf.disabled = ris.disabled = zotero.disabled = busy || !!job
    manual.textContent = active ? '暂停' : queue.canResume
      ? (queue.status === 'paused' ? '继续' : '重试未完成') : t('补缺失全文')
    manual.disabled = busy || (!active && (!policy.online || !!job || queue.indexingCount > 0 ||
      (queue.ready === 0 && queue.nextRetryAt > Date.now())))
    manual.title = policy.online === false ? '请在设置中启用文献联网' : ''
    progress.replaceChildren()
    details.replaceChildren()
    if (job) {
      const line = el('div', 'lit-row')
      const cancel = button('停止导入', () => action('literatureJobCancel', {jobId: job.id}))
      cancel.disabled = busy || job.status === 'cancelling'
      line.append(el('span', '', '正在导入 ' + (job.completed || 0) + ' / ' + (job.total || '…')), cancel)
      progress.append(line)
    } else if(unfinished.has(projectId)){
      const task=unfinished.get(projectId)
      const line=el('div','lit-row')
      const resume=button('继续未完成导入',()=>action('literatureJobResume',{jobId:task.id}))
      resume.disabled=busy
      line.append(el('span','','导入未完成 · '+task.completed+' / '+task.total),resume)
      progress.append(line)
    }
    if (policy.online === false) progress.append(el('span', '', '文献联网已关闭，可在设置中启用。'))
    if (!queue.status) return
    const line = el('div', 'lit-row')
    if (active) {
      const bar = el('progress')
      bar.max = Math.max(1, queue.attemptTotal || queue.total)
      bar.value = queue.attemptCompleted || 0
      bar.setAttribute('aria-label', '下载进度')
      line.append(bar)
    }
    const summary = active ? '获取开放全文 ' + (queue.attemptCompleted || 0) + ' / ' + queue.attemptTotal
      : queue.status === 'paused' ? '已暂停 · 待处理 ' + queue.remaining + ' 篇'
      : queue.total ? '全文已保存 ' + queue.saved + ' / ' + queue.total + ' 篇' : '没有缺少全文且包含 DOI 的题录'
    line.append(el('span', '', join([summary, queue.indexingCount && '正在索引 ' + queue.indexingCount + ' 篇',
      queue.queuedImports && '另有 ' + queue.queuedImports + ' 篇等待处理'])))
    if (queue.items?.length) line.append(button(expanded ? '收起' : '查看结果', () => { expanded = !expanded; renderQueue() }))
    progress.append(line)
    if (queue.issue) progress.append(el('span', '', queue.issue))
    if (queue.nextRetryAt > Date.now()) progress.append(el('span', '', '可重试时间 ' + new Date(queue.nextRetryAt).toLocaleString()))
    if (expanded) for (const item of queue.items || []) {
      const row = button('', () => readPage(item.documentId), 'lit-result')
      row.append(el('strong', '', item.title || item.doi || '文献'),
        el('small', '', join([statusName(item.status), item.license, item.reason])))
      details.append(row)
    }
  }

  function schedule(ms = 1600) {
    clearTimeout(pollTimer)
    const ticket = epoch
    pollTimer = setTimeout(() => {
      if (valid(ticket)) readState().catch(report)
    }, ms)
  }

  async function readState() {
    const ticket = epoch, id = ++refreshID
    const existing = jobs.get(projectId)
    const before = queue
    const [policyNext, queueNext, job] = await Promise.all([
      call('literatureAutoFullText', {projectId}),
      call('literatureBatchStatus', {projectId}),
      existing ? call('literatureJob', {jobId: existing.id}) : null
    ])
    if (!valid(ticket) || id !== refreshID) return
    policy = policyNext
    queue = queueNext
    const settled = job && !isActive(job)
    if (settled) {
      jobs.delete(projectId)
      if(job.canResume)unfinished.set(projectId,job)
      else unfinished.delete(projectId)
      const attachmentError=existing.manual&&job.items?.find(item=>item.status==='failed')?.error
      toast(attachmentError?'补挂未完成 · '+attachmentError.slice(0,200):
        job.status === 'cancelled' ? '已停止导入' : join(['已导入 ' + job.completed + ' 条', job.failed && job.failed + ' 条未完成']))
    } else if (job) jobs.set(projectId, {...job,manual:existing.manual})
    renderQueue()
    const running = queue.status === 'running' || queue.indexingCount > 0 || jobs.has(projectId)
    if (running || settled) schedule()
    else if (queue.nextRetryAt > Date.now()) schedule(Math.min(60000, queue.nextRetryAt - Date.now() + 250))
    if (settled || (before.status && before.saved !== queue.saved) || (before.status === 'running' && !running)) {
      const req = ++catalogID
      const result = await call('literatureProjects', {includeArchived:true})
      if (!valid(ticket) || req !== catalogID) return
      updateCollections(result.projects)
      renderCollections()
      if (!selected) await showList()
    }
  }

  async function action(method, args = {projectId}) {
    if (busy) return
    const ticket = epoch
    busy = true
    ++refreshID
    clearTimeout(pollTimer)
    if(method==='literatureAutoFullText')autoPending=args.enabled
    renderQueue()
    try {
      const result=await call(method, args)
      if(method==='literatureAutoFullText'&&valid(ticket)&&result.projectId===projectId)policy=result
      if(method==='literatureJobResume'&&valid(ticket)){
        jobs.set(projectId,result)
        unfinished.delete(projectId)
      }
    } finally {
      if (valid(ticket)) {
        autoPending=undefined
        busy = false
        renderQueue()
        await readState()
      }
    }
  }
  on(automatic, 'change', () => action('literatureAutoFullText', {projectId, enabled: automatic.checked}))

  async function importFiles() {
    if (busy) return
    const ticket = epoch, target = projectId
    busy = true
    renderQueue()
    try {
      const paths = await call('host.pickFiles', {extensions:['pdf'], multiple:true})
      if (!valid(ticket) || !paths?.length) return
      const result = await call('literatureImport', {projectId: target, paths})
      jobs.set(target, {id: result.jobId, status: 'queued'})
    } finally {
      if (valid(ticket)) {
        busy = false
        renderQueue()
        if (jobs.has(target)) schedule(250)
      }
    }
  }

  function rowFor(item, evidence = false) {
    const id = evidence ? item.documentId : item.id
    const row = button('', () => readPage(id, item.page || 1, item.indexRevision, item.chunkId), 'lit-result')
    row.append(el('strong', '', item.title || item.doi || '未命名文献'))
    row.append(el('small', '', join([info(item), evidence ? '第 ' + item.page + ' 页' : statusName(item.status)])))
    if(!evidence&&item.folders?.length)row.append(el('small','',item.folders.join(' · ')))
    if (evidence) row.append(el('span', 'lit-quote', item.quote || item.excerpt))
    return row
  }
  async function showList() {
    const ticket = epoch, id = ++searchID, query = search.value.trim()
    const current = () => valid(ticket) && id === searchID
    shown=[]
    const metadata = el('div'), evidence = el('div')
    const loading = () => el('div', 'lit-hint', '正在读取文献…')
    metadata.append(loading())
    rows.replaceChildren(metadata, evidence)
    async function next(offset = 0) {
      const data = await call('literatureDocuments', {projectId, query, folder:folders.value, offset, limit: 100})
      if (!current()) return
      shown.push(...data.items)
      if (!offset) {
        metadata.replaceChildren()
        if (query && data.items.length) metadata.append(el('h3', '', '匹配题录'))
        if (!query && !data.items.length) metadata.append(el('div', 'lit-hint', folders.value?'当前文件夹下没有文献。':'导入本地 PDF，或用 RIS 题录查找开放全文。'))
      }
      metadata.append(...data.items.map(item => rowFor(item)))
      if (Number.isInteger(data.nextOffset) && data.nextOffset > offset) {
        const more = button('更多文献', async () => {
          more.disabled = true
          try { await next(data.nextOffset); more.remove() } finally { more.disabled = false }
        })
        metadata.append(more)
      }
    }
    const values=await call('literatureFolders',{projectId})
    if(!current())return
    const active=folders.value
    folders.replaceChildren(new Option('全部文件夹',''))
    for(const name of values.folders)folders.add(new Option(name,name))
    folders.hidden=!values.folders.length
    if(values.folders.includes(active))folders.value=active
    await next()
    if (!query || !current()) return
    evidence.append(loading())
    const result = await call('literatureSearch', {projectId, query, limit: 32, distinctPages: true})
    if (!current()) return
    evidence.replaceChildren()
    if (result.items.length) evidence.append(el('h3', '', folders.value?'全文证据 · 整个集合':'全文证据'), ...result.items.map(item => rowFor(item, true)))
    else evidence.append(el('div', 'lit-hint', '未找到相符的正文片段。'))
  }
  on(search, 'input', () => {
    ++searchID
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { if (alive) showList().catch(report) }, 300)
  })

  function back(){
    ++readerID
    selected=null
    fullReader.dispose()
    reader.replaceChildren()
    reader.hidden=true;browser.hidden=false;page.classList.remove('reading')
    return showList()
  }
  const fullReader=createReader({
   root:reader,call,toast,go:readPage,back,openNotebook,
   metric:id=>shown.find(x=>x.id===id)?.impactFactor,
   track:jobId=>{jobs.set(projectId,{id:jobId,status:'queued'});schedule(260)},
   openPublisher:doi=>call('host.openExternal',{url:'https://doi.org/'+doi.split('/').map(encodeURIComponent).join('/')}),
   attach:async documentId=>{
    const ticket=epoch,target=projectId
    if(!valid(ticket)||documentId!==selected)return
    const result=await call('literatureAttachPDF',{projectId:target,documentId,role:'main',confirmed:true})
    if(result.canceled||documentId!==selected||!valid(ticket))return
    if(result.jobId)jobs.set(target,{id:result.jobId,status:'queued',manual:true})
    if(valid(ticket)){await back();schedule(250)}
   }
  })
  async function readPage(documentId, pageNumber = 1, indexRevision, chunkId) {
    const ticket = epoch, id = ++readerID
    const source = await call('literatureSource', {projectId, documentId, page: pageNumber, indexRevision, chunkId})
    if (!valid(ticket) || id !== readerID) return
    selected = documentId
    browser.hidden = true
    reader.hidden = false
    page.classList.add('reading')
    fullReader.open(source,search.value.trim())
  }

  const settingsChanged = () => readState().catch(report)
  window.addEventListener('nexo:paper-settings',settingsChanged)
  try {
    await loadCollections(initialFilter?.projectId, false, !!initialFilter?.projectId)
    if(alive&&projectId&&initialFilter?.citation){
      const source=await call('literatureCitation',initialFilter.citation)
      if(alive&&source.document.projectId===projectId){
        selected=source.document.id
        browser.hidden=true;reader.hidden=false;page.classList.add('reading')
        fullReader.open(source,source.citation?.excerpt||'')
      }
    }
    if(alive&&projectId&&initialFilter?.openMaterials)await materials(libOptions())
  } catch (error) { report(error); empty.hidden = false }
  return () => {
    alive = false
    window.removeEventListener('nexo:paper-settings',settingsChanged)
    fullReader.dispose()
    ++epoch
    clearTimeout(searchTimer)
    clearTimeout(pollTimer)
    page.remove()
  }
}
