import {t} from './locale.js'
import {author,share} from './author.js'
import {methodPanel} from './methods.js'
import {preferencesPanel,configureExtension} from './workflow-chat.js'
export {bindResultFocus,bindWorkflowComposer,addWorkflowFiles} from './workflow-chat.js'
export {bindMethodFromRun} from './methods.js'
import {el,button,importExtension,convertWorkflow,consent,attachPreview} from './market-details.js'
function select(title, options) {
  const node = el('select', 'field')
  node.setAttribute('aria-label', title)
  for (const [value, text] of options) {
    const item = el('option', '', text)
    item.value = value
    node.append(item)
  }
  node.value = options[0][0]
  return node
}
const join = parts => parts.filter(Boolean).join(' · ')
const normalized = s => s.normalize('NFKC').toLocaleLowerCase()
const formats = item => [...new Set(Object.values(item.capability?.inputs || {}).flatMap(port => port.extensions || []))]
const paperName = (item, study) => study?.title || item.description.split('\n')[0]
function publication(study, call, toast) {
  if (!study) return null
  let url = study.paper
  if (!url?.startsWith('https://') && /^10\.\d{4,9}\/[^\s<>]+$/i.test(study.doi || '')) {
    url = 'https://doi.org/' + study.doi.split('/').map(encodeURIComponent).join('/')
  }
  if (!url?.startsWith('https://')) return null
  return button('查看论文', async () => {
    try { await call('host.openExternal', {url}) } catch (e) { toast(e.message) }
  }, 'mk-link')
}
const entries = (obj, order = []) => [...new Set([...order, ...Object.keys(obj)])]
  .filter(key => Object.hasOwn(obj, key)).map(key => [key, obj[key]])

export async function market({root, call, toast, openChat,ensure,composeTool,initialFilter='all'}) {
  let active = true, busy = false, filter = initialFilter, catalogue = []
  const page = el('section','mk-page')
  page.setAttribute('aria-label','Tools')
  const content = el('div','mk-content')
  const top = el('div','mk-row mk-top')
  const search = el('input','field')
  search.type = 'search'
  search.placeholder = t('搜索工具、文件格式或论文问题')
  search.setAttribute('aria-label',search.placeholder)
  const filters = el('div','mk-row mk-filters')
  const list = el('div','mk-list')
  list.setAttribute('aria-label','工具目录')
  const status = el('div','mk-status','正在读取工具…')
  status.setAttribute('role','status')
  const trigger=fn=>async()=>{try{await fn()}catch(e){toast(e.message)}}
  const actions = el('div','mk-row')
  const tools = el('details','mk-tools')
  const menu = el('div')
  const add = (label,handler) => menu.append(button(label,trigger(async()=>{
    tools.open=false
    tools.querySelector('summary').focus()
    const ref=await handler(page,call,toast)
    if (!active || !ref) return
    search.value=''
    reset()
    filter='installed'
    await reload()
    const added=catalogue.find(r=>r.item.ref.digest===ref.digest)
    if (added) {
      const details=[...list.querySelectorAll('.mk-info')].find(node=>node.dataset.digest===ref.digest)
      if(details){details.open=true;details.querySelector('summary').focus()}
      toast('已添加「'+added.item.title+'」')
    }
  }),'mk-link'))
  add('导入工具',importExtension)
  add('从工作流创建',convertWorkflow)
  tools.append(el('summary','btn','更多'),menu)
  tools.addEventListener('keydown',e=>{
    if (e.key==='Escape') {tools.open=false;tools.querySelector('summary').focus()}
  })
  tools.addEventListener('focusout',e=>{if(e.relatedTarget&&!tools.contains(e.relatedTarget))tools.open=false})
  page.addEventListener('pointerdown',e=>{if(!tools.contains(e.target))tools.open=false})
  actions.append(tools,button(t('展开底层结构'),trigger(()=>methodPanel({openChat,ensure}))),button(t('创建工具'),trigger(()=>composeTool()),'btn primary'))
  top.append(el('h2','',t('研究工具与论文复核')),actions)
  const finder=el('div','mk-row mk-finder')
  const discover=button('本地推荐',trigger(()=>recommend(false)),'btn wa-recommend')
  const online=button('联网推荐',trigger(()=>recommend(true)),'btn')
  discover.title='根据任务或文件格式匹配本机目录，不调用模型'
  online.title='查看发送范围并确认后，使用当前模型推荐'
  search.maxLength=2000
  finder.append(search,discover,online)
  const preferences=button(t('工具偏好'),trigger(preferencesPanel),'mk-link wa-preferences')
  const response=el('div','mk-response')
  response.setAttribute('role','status')
  let sequence=0,recommendation=null,history=[]
  function reset(){
    sequence++
    discover.disabled=online.disabled=false
    online.textContent='联网推荐'
    discover.textContent='本地推荐'
    discover.hidden=online.hidden=!search.value.trim()
    recommendation=null
    history=[]
    response.replaceChildren()
  }
  reset()
  function report(result,requested){
    response.replaceChildren()
    const model=result.mode==='model'
    const label=model?'模型推荐':requested?'当前模型不可用，已改为本地匹配':'本地匹配'
    const head=el('div','mk-row')
    head.append(el('small','',label),button('返回搜索',()=>{reset();render();search.focus()},'mk-link'))
    response.append(head)
    if(result.reply)response.append(el('p','',result.reply))
    if(!model)return
    const line=el('div','mk-row mk-finder')
    const follow=el('input','field')
    follow.maxLength=2000
    follow.placeholder='补充文件格式、分析目标或输出要求'
    follow.setAttribute('aria-label','补充问题')
    const ask=button('追问',trigger(()=>recommend(true,{follow,ask})))
    ask.disabled=true
    follow.addEventListener('input',()=>{ask.disabled=!follow.value.trim()})
    follow.addEventListener('keydown',e=>{
      if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();ask.click()}
    })
    line.append(follow,ask)
    response.append(line)
  }
  async function recommend(cloud,more){
    const instruction=(more?.follow||search).value.trim()
    if (!instruction || busy || online.disabled) return
    const turn=++sequence
    discover.disabled=online.disabled=true
    if(more)more.ask.disabled=more.follow.disabled=true
    try{
      const params={instruction,localOnly:!cloud}
      if (cloud){
        const settings=await call('settingsGet')
        if (!active||sequence!==turn) return
        if(settings.networkMode!=='cloud'||!settings.model) return toast('请先在设置中启用云端模型，或使用本地推荐。')
        const previous=more?history.slice(-2).join('\n').slice(-1500):''
        if(!await consent(page,settings.model,instruction,previous)||!active||turn!==sequence)return
        Object.assign(params,{previous,expectedModel:settings.model,confirmed:true})
      }
      const pending=more?.ask||(cloud?online:discover)
      pending.textContent='匹配中…'
      const result=await call('marketDiscover',params)
      if(!active||sequence!==turn)return
      history=result.mode==='model'?[...(more?history:[]),'问：'+instruction+'\n答：'+result.reply].slice(-2):[]
      recommendation=result
      report(result,cloud)
      filter='all'
      render()
    }finally{
      if(turn===sequence){
        discover.disabled=online.disabled=false
        online.textContent='联网推荐'
        discover.textContent='本地推荐'
        if(more){more.ask.textContent='追问';more.ask.disabled=more.follow.disabled=false}
      }
    }
  }
  search.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&!discover.disabled){e.preventDefault();discover.click()}
  })
  search.addEventListener('input',()=>{
    reset()
    render()
  })
  content.append(top,finder,filters,response,status,list)
  page.append(content)
  root.replaceChildren(page)
  const dispose = () => { active=false;page.querySelector('dialog[open]')?.close();page.remove() }
  async function launch(item, action) {
    if (!active || busy) return
    busy = true
    page.setAttribute('aria-busy','true')
    action.disabled = true
    try {
      if (!item.installed) {
        action.textContent = '正在安装…'
        await call('marketInstall',{ref:item.ref})
        item.installed = true
      }
      if (!active) return
      action.textContent = '正在打开…'
      const session = await call('marketStart',{ref:item.ref,id:(await ensure()).id})
      if (active) await openChat(session.id)
    } catch (e) {
      if (active) toast(e.message)
    } finally {
      busy = false
      if (active) {
        page.removeAttribute('aria-busy')
        render()
      }
    }
  }

  function row({item,study,reason}) {
    const article = el('article','mk-item')
    if(study)article.dataset.study=study.key
    const body = el('div','mk-description')
    const header = el('div','mk-row')
    const action = button(item.installed ? '打开' : '安装并打开', () => launch(item, action))
    action.setAttribute('aria-label',action.textContent + ' ' + item.title)
    const info = el('details','mk-info')
    info.dataset.digest=item.ref.digest
    const summary = el('summary','',item.title)
    info.append(summary)
    if (study) {
      const questions = el('ul')
      for (const c of study.cases) questions.append(el('li','',c.question))
      info.append(questions)
      if (study.provenance) info.append(el('p','',study.provenance))
      const paper = publication(study,call,toast)
      if (paper) info.append(paper)
    } else {
      for (const [key, spec] of Object.entries(item.capability.inputs)) {
        info.append(el('p','',join([portTitle(key,spec),spec.extensions?.join(' / ').toUpperCase()])))
      }
    }
    info.append(el('small','',join(['版本 '+item.version,item.id,study?.doi])))
    if(item.installed){
      const more=el('div','mk-source')
      if(item.capability.interface==='gradio'){
        const run=button(t('在应用内运行'),trigger(async()=>{
          if(busy||!active)return
          busy=true
          run.disabled=true
          page.setAttribute('aria-busy','true')
          run.textContent=t('正在启动本机应用…')
          try{await call('windows.workflowApp',{workflow:item.workflow})}
          finally{
            page.removeAttribute('aria-busy')
            busy=run.disabled=false
            run.textContent=t('在应用内运行')
            if(active)run.focus()
          }
        }))
        more.append(run)
      }
      more.append(button(t('在聊天中修改'),trigger(()=>composeTool('修改工具「'+item.title+'」，'))),button(t('展开底层结构'),trigger(()=>author({edit:item,openChat,ensure}))),button('导出工具',trigger(()=>share(item))))
      if(Object.values(item.capability.inputs).some(port=>['model/choice','model/weights'].includes(port.semantic))){
        more.append(button(t('配置模型'),trigger(()=>configureExtension(item))))
      }
      info.append(more)
    }
    attachPreview(info,item,call)
    header.append(info)
    const filetypes = formats(item).join(' / ').toUpperCase()
    const meta = join([study ? study.cases.length+' 个问题' : item.category,filetypes,!item.official && '本地工具 v'+item.version,item.installed && t('已安装')])
    body.append(header,el('p','mk-preview',study ? paperName(item,study) : item.description),el('small','',meta))
    if (reason && reason!==item.description) body.append(el('p','mk-reason',reason))
    article.append(body,action)
    return article
  }
  function render() {
    const words = normalized(search.value).trim().split(/\s+/).filter(Boolean)
    const results = recommendation?recommendation.matches.map(m=>{
      const found=catalogue.find(row=>row.item.ref.digest===m.item.ref.digest)
      return found && {...found,reason:m.reason}
    }).filter(Boolean):
      catalogue.filter(row => words.every(word => row.index.includes(word)))
    const tabs = [
      ['all',t('全部'),row => !row.item.hasCatalogVersion],
      ['installed',t('已安装'),row => row.item.installed],
      ['study',t('论文复核'),row => !!row.study],
      ['tools',t('研究工具'),row => !row.study && !row.item.hasCatalogVersion]
    ]
    filters.replaceChildren()
    list.replaceChildren()
    for (const [id,title,predicate] of tabs) {
      const set = results.filter(predicate)
      const tab = button(title+' '+set.length, () => {
        filter=id
        render()
        filters.querySelector('[aria-pressed="true"]').focus()
      }, 'mk-filter')
      tab.setAttribute('aria-pressed',String(filter === id))
      filters.append(tab)
      if (filter !== id) continue
      status.textContent = set.length || recommendation?.reply && !results.length ? '' : (filter === 'installed' && !words.length ? '尚未安装工具。可从全部工具中选择。' : '没有找到匹配的工具。')
      for (const result of set) list.append(row(result))
    }
    filters.append(preferences)
  }
  async function reload() {
    const [all, studies] = await Promise.all([call('marketList'), call('windows.studies')])
    if (!active) return dispose
    const lookup = new Map(studies.items.map(study => [study.id,study]))
    catalogue = all.items.filter(item => item.official||item.installed).map(item => {
      const study = item.official && lookup.get(item.id)
      const index = normalized(join([item.id,item.title,item.category,item.description,...formats(item),
        study?.doi,study?.domain,...(study?.cases || []).flatMap(c=>[c.metric,c.question,c.unit])]))
      return {item,study,index}
    }).sort((a,b) => Number(b.item.installed) - Number(a.item.installed) || Number(!!a.study) - Number(!!b.study))
    render()
  }
  try { await reload() } catch (e) { if (active) status.textContent = e.message }
  return dispose
}

const portNames = {
  file:'输入文件',image:'图像标定',id:'编号',width:'宽度（像素）',height:'高度（像素）',pixel_um:'像素尺寸',
  regions:'测量区域',left:'左边界',right:'右边界',top:'上边界',bottom:'下边界',analysis:'分析指标'
}
function portTitle(key, spec) {
  const name = spec.description || portNames[key] || key
  return name + (spec.unit ? '（'+spec.unit+'）' : '')
}

// Produce typed values matching the workflow contract. No evaluation of tool code.
function port({key, spec, call, toast, required = true, order, initial,configuredFile}) {
  const title = portTitle(key,spec)
  const label = title + (required ? '' : '（选填）')
  if (spec.type === 'file') {
    let path = ''
    const box = el('div','mk-port mk-file')
    const name = el('span','mk-file-name',configuredFile?.name||'尚未选择')
    const pick = button('选择文件', async () => {
      if (pick.disabled) return
      pick.disabled = true
      try {
        const selected = await call('host.pickFiles',{extensions:spec.extensions || [],multiple:false})
        if (!selected?.[0]) return
        path = selected[0]
        name.textContent = path.split(/[\\/]/).at(-1)
        pick.textContent = '重新选择'
      } catch (e) { toast(e.message) } finally { pick.disabled = false }
    })
    pick.setAttribute('aria-label','选择'+title)
    const row = el('div','mk-row')
    row.append(pick,name)
    box.append(el('span','',join([label,spec.extensions?.join(' / ').toUpperCase()])), row)
    return {box,read() { if (!path&&configuredFile)return undefined; if (!path) { pick.focus(); throw Error('请选择'+title) } return path }}
  }
  if (spec.type === 'object' && spec.properties) {
    const box = el('fieldset','mk-group')
    const grid = el('div','mk-grid')
    box.append(el('legend','',label),grid)
    const fields = entries(spec.properties,order).map(([name,child]) => {
      const inner = port({key:name,spec:child,call,toast,required:!spec.required || spec.required.includes(name),initial:initial?.[name]})
      grid.append(inner.box)
      return [name,inner]
    })
    return {box,read:()=>Object.fromEntries(fields.map(([name,p])=>[name,p.read()]).filter(([,v])=>v!==undefined))}
  }
  if (spec.type === 'array' && spec.items?.type === 'object') {
    const box = el('div','mk-array')
    const rows = el('div','mk-array-items')
    const fields = new Set()
    const add = value => {
      const row = el('div','mk-array-item')
      const group = port({key,spec:{...spec.items,description:title},call,toast,initial:value})
      fields.add(group)
      const remove = button('移除',()=>{fields.delete(group);row.remove()},'mk-link')
      row.append(group.box,remove)
      rows.append(row)
    }
    for (const item of initial?.length ? initial : [undefined]) add(item)
    box.append(rows,button('添加'+title,()=>add()))
    return {box, read() {
      if (!fields.size && required) throw Error('请添加'+title)
      return [...fields].map(field=>field.read())
    }}
  }
  const box = el('label','mk-port')
  const numeric = ['integer','number'].includes(spec.type)
  const json = ['object','array'].includes(spec.type)
  let input
  if (spec.choices || spec.type === 'boolean') {
    const options = spec.choices ? spec.choices.map(name=>[name,name]) : [['true','是'],['false','否']]
    input = select(label,[['','请选择'],...options])
  } else {
    input = el(json ? 'textarea' : 'input','field')
    input.setAttribute('aria-label', label)
    input.placeholder = json ? 'JSON' : spec.type === 'integer' ? '整数' : ''
    if (numeric) { input.type = 'number'; input.step = spec.type === 'integer' ? '1' : 'any' }
  }
  if (initial !== undefined) input.value = json ? JSON.stringify(initial) : String(initial)
  box.append(el('span','',label),input)
  function invalid(message) { input.focus(); throw Error(message) }
  return {box,read() {
    const raw = input.value.trim()
    if (!raw) {
      if (!required) return undefined
      if (spec.nullable) return null
      invalid('请填写'+title)
    }
    if (numeric) {
      const n = Number(raw)
      if (!Number.isFinite(n) || (spec.type === 'integer' && !Number.isSafeInteger(n))) invalid('请检查'+title+'的数值')
      return n
    }
    if (spec.type === 'boolean') return raw === 'true'
    if (json) {
      let value
      try { value = JSON.parse(raw) } catch { invalid(title+'的 JSON 格式有误') }
      if (!value || typeof value !== 'object' || Array.isArray(value) !== (spec.type === 'array')) invalid('请检查'+title+'的类型')
      return value
    }
    return raw
  }}
}

export async function form({root,call,toast,session,openChat}) {
  const agent = session.marketAgent
  if (!agent) return () => {}
  let active = true, busy = false
  const details = el('details','mk-form')
  const summary = el('summary','',agent.title+' · 运行参数')
  const panel = el('div','mk-panel')
  const stage = el('div','mk-stage')
  const actions = el('div','mk-row mk-actions')
  const status = el('span','mk-status')
  status.setAttribute('role','status')
  details.open = !session.messages?.length
  details.append(summary,panel)
  panel.append(stage,actions)
  root.replaceChildren(details)
  const dispose = () => { active = false; details.remove() }
  let study = null
  if (agent.ref.id.startsWith('nexo-replication/')) {
    try {
      const result = await call('windows.studies')
      study = result.items.find(item=>item.id===agent.ref.id)
    } catch (e) { if (active) toast(e.message) }
  }
  if (!active) return dispose
  let collect
  if (study?.cases?.length) {
    const row = el('div','mk-row mk-study')
    const source = select(t('数据来源'),[['paper','论文配套数据'],['manual','我的 CSV']])
    const question = select('分析问题',study.cases.map(c=>[c.metric,c.metric]))
    const hint = el('div','mk-question')
    const csv = port({key:'file',spec:agent.inputs.file,call,toast})
    const paper = publication(study,call,toast)
    const update = () => {
      const selected = study.cases.find(c => c.metric === question.value)
      hint.textContent = join([selected.question,selected.unit && '单位 '+selected.unit])
      csv.box.hidden = source.value !== 'manual'
    }
    source.addEventListener('change',update)
    question.addEventListener('change',update)
    row.append(source,question)
    if (paper) row.append(paper)
    stage.append(row,hint,csv.box)
    update()
    collect = () => source.value === 'paper'
      ? ['windows.runStudy',{studyKey:study.key, analysis:question.value}]
      : ['marketRun',{inputs:{analysis:question.value},files:{file:csv.read()}}]
  } else {
    const grid = el('div','mk-grid')
    const fields = entries(agent.inputs,agent.inputOrder).map(([key,spec])=>{
      const input = port({key,spec,call,toast,order:agent.propertyOrder?.[key],initial:agent.models?.parameters?.[key],configuredFile:agent.models?.files?.[key]})
      grid.append(input.box)
      return {key,file:spec.type==='file',input}
    })
    stage.append(grid)
    collect = () => {
      const inputs = Object.create(null), files = Object.create(null)
      for (const field of fields) {
        const value=field.input.read()
        if(value!==undefined)(field.file ? files : inputs)[field.key]=value
      }
      return ['marketRun',{inputs,files}]
    }
  }
  async function execute(example = false) {
    if (!active || busy) return
    try {
      const [method,params] = example ? ['marketRun',{exampleId:agent.exampleId}] : collect()
      busy = true
      panel.inert = true
      panel.setAttribute('aria-busy','true')
      status.textContent = '正在运行…'
      const result = await call(method,{id:session.id,...params})
      if (active) await openChat(result.id)
    } catch (e) { if (active) toast(e.message) }
    finally {
      busy = false
      panel.inert = false
      panel.removeAttribute('aria-busy')
      status.textContent = ''
    }
  }
  actions.append(status)
  if (!study && agent.exampleId) actions.append(button('运行内置样例',()=>execute(true)))
  actions.append(button(t('运行'),()=>execute(),'btn primary'))
  return dispose
}
