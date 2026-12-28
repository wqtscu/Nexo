import {t} from './locale.js'

// Project-local index. Never resolve sources by name or display a current
// record as the historical evidence for an analysis.
const list = v => Array.isArray(v) ? v : []
const text = v => v == null ? '—' : typeof v === 'object' ? JSON.stringify(v,null,2) : String(v)
const normalized = value => value.normalize('NFKC').toLocaleLowerCase()
const date = value => {
  const d = new Date(value)
  return Number.isFinite(d.getTime()) ? d.toLocaleString('zh-CN',{month:'numeric',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'}) : ''
}
const methodNames = {summary:'描述统计',pearson:'Pearson 相关',pca:'主成分分析 PCA'}
const digest = value => typeof value==='string' && /^[0-9a-f]{64}$/i.test(value)
const refs = item => list(item.source?.recordRefs)
const receipt = item => item.source?.agentReceipt
const kind = item => item.kind==='local' ? t('本地计算') : item.kind==='data' ? '数据快照' :
  item.kind==='figure' ? '图表快照' : receipt(item) ? 'Agent 运行' : t('AI 分析')
const exactDataset = (data,revision,sha) => !!data && data.revision===revision && digest(sha) && data.sha256===sha

export function recordsLibrary({project,records,datasets,resources,issue,element,button,join,call,openChat,work,toast,alive,display,renderReport,openAdopted}) {
  const byRecord=new Map(records.map(r=>[r.id,r]))
  const byData=new Map(datasets.map(d=>[d.id,d]))
  const ranges=new Map()
  const entries=list(resources).filter(r=>r.projectId===project && ['result','figure','data'].includes(r.kind))
  const index=new Map(entries.map(item=>[item.id,item]))
  const links=new Map()
  const bySource=new Map()
  for (const record of records) {
    for (const link of list(record.payload.researchLinks)) {
      const target=link.resourceId||link.id
      if (!target || index.get(target)?.kind!==link.kind) continue
      if (!links.has(target)) links.set(target,new Set())
      links.get(target).add(record.id)
    }
  }
  for (const item of entries) {
    if (!links.has(item.id)) links.set(item.id,new Set())
    for (const ref of refs(item)) links.get(item.id).add(ref.id)
    for (const id of links.get(item.id)) {
      if (!bySource.has(id)) bySource.set(id,[])
      bySource.get(id).push(item)
    }
  }
  const hint = message => element('p','nb-hint',message)
  const section = title => {
    const block=element('section','nb-proof')
    block.append(element('h3','',title))
    return block
  }
  const disclosure = (title,content) => {
    const block=element('details','nb-fold')
    block.append(element('summary','',title),content)
    return block
  }
  const definition = pairs => {
    const node=element('dl','nb-values')
    for (const [key,value] of pairs) {
      if (value===undefined || value==='') continue
      node.append(element('dt','',key),element('dd','',text(value)))
    }
    return node
  }
  const box = value => element('div','nb-evidence-text',text(value))
  const navigate = item => display('result',item.id)
  const linkButton = (name,action) => button(name,action,'nb-inline')
  const sample = r => r?.payload.structuredExperiment?.sampleId
  const currentRecords = item => [...(links.get(item.id)||[])].map(id=>byRecord.get(id)).filter(Boolean)
  const findReceipt = filter => filter.projectId===project && filter.receipt && entries.find(item=>
    item.kind==='result' && receipt(item)===filter.receipt && (!filter.recordId || refs(item).some(r=>r.id===filter.recordId)))
  const keywords = record => (bySource.get(record.id)||[]).map(item=>item.title).join(' ')

  // Only materialized numerical summaries produced by the notebook backend.
  // Historical metadata refers to the archived file, never to a rerun.
  function setReports(state) {
    for (const r of state) {
      const p=r.payload
      if (r.kind==='dataset' && r.project_id===project && byData.get(r.id)?.revision===r.revision)
        ranges.set(r.id,join([p.options?.sheet,p.options?.cell_range]))
      if (r.project_id!==project || r.kind!=='analysis' || r.origin!=='computed' || r.state!=='confirmed' ||
          p.analysis_type!=='structured_dataset' || !p.immutable || !p.result || !Object.hasOwn(methodNames,p.result.method) ||
          index.has(r.id)) continue
      const data=byData.get(p.dataset_id), corr=p.result.correlation
      const label=corr ? corr.x+' × '+corr.y : data?.title
      const item={id:r.id,kind:'local',title:join([methodNames[p.result.method],label]),createdAt:r.created_at,report:p}
      index.set(item.id,item)
      entries.push(item)
    }
    entries.sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt))
  }
  function matches(item,query) {
    if (!query) return true
    const data=byData.get(item.report?.dataset_id)
    const terms=[kind(item),item.title,date(item.createdAt),receipt(item),data?.title,item.report?.source_sha256,
      ...list(item.report?.result.summary).map(x=>x.field),...refs(item).map(r=>r.title)]
    for (const record of currentRecords(item)) terms.push(record.payload.name,record.payload.experimentDate,sample(record))
    for (const d of list(item.source?.researchEvidence?.datasets)) terms.push(d.title,d.sha256)
    const value=normalized(join(terms))
    return normalized(query).split(/\s+/u).every(q=>value.includes(q))
  }
  function row(item,current) {
    const node=button('',()=>navigate(item),'nb-row-item')
    const first=currentRecords(item)[0]
    const meta=join([kind(item),sample(first)||first?.payload.name,receipt(item)?.slice(0,8)])
    node.setAttribute('aria-current',String(current===item.id))
    node.append(element('strong','',item.title),element('small','',meta),element('small','',date(item.createdAt)))
    return node
  }
  function forDataset(container,data) {
    container.replaceChildren()
    const reports=entries.filter(item=>item.report?.dataset_id===data.id)
    if (!reports.length) return
    const body=element('div','nb-report-list')
    for (const item of reports) {
      const p=item.report, exact=exactDataset(data,p.dataset_revision,p.source_sha256)
      body.append(linkButton(join([item.title,date(item.createdAt),'v'+p.dataset_revision, !exact&&'历史数据']),()=>navigate(item)))
    }
    container.append(disclosure('本地计算记录 · '+reports.length,body))
  }
  async function attach(panel,record,token) {
    const candidates=bySource.get(record.id)||[]
    if (!candidates.length) {
      if (issue) panel.append(hint('成果索引不可用。'+issue))
      return
    }
    const block=section('关联成果 · '+candidates.length)
    panel.append(block)
    let matches=[]
    try {
      const result=await call('researchRecordResults',{project_id:project,record_id:record.id})
      matches=list(result.resources).filter(item=>item.projectId===project)
    } catch(error) {
      if (alive(token)) block.append(hint('记录关联版本暂时无法核对。'+error.message))
    }
    if (!alive(token)) return
    for (const item of candidates) {
      const r=matches.find(r=>r.id===item.id)
      const revision=r?.recordRevision
      const info=revision && (receipt(item)?'写入于 v':'依据 v')+revision
      const node=button('',()=>navigate(item),'nb-backlink')
      node.append(element('strong','',item.title),element('small','',join([kind(item),info,
        revision && revision!==record.revision && '记录已更新',date(item.createdAt),receipt(item)?.slice(0,8)])))
      block.append(node)
    }
  }
  function local(panel,item) {
    const p=item.report, data=byData.get(p.dataset_id)
    const stats=element('div','nb-preview')
    renderReport(stats,p.result)
    panel.append(stats)
    const source=section(t('计算依据'))
    if (exactDataset(data,p.dataset_revision,p.source_sha256)) {
      source.append(linkButton(data.title+' · v'+data.revision,()=>display('data',data.id)))
      source.append(hint('数据版本和原始文件指纹一致。打开数据时会重新核对原件。'))
    } else source.append(hint('原始数据已缺失或版本有变化。此处只展示保存的计算摘要。'))
    source.append(disclosure(t('参数与文件指纹'),definition([
      ['计算参数',p.parameters],['输入行数',p.result.rows],['文件 SHA-256',p.source_sha256],
      ['报告 SHA-256',p.result_hash],['计算引擎',p.engine],['代码 SHA-256',p.code_sha256]
    ])))
    panel.append(source)
  }
  function versionButton(ref,target,token) {
    const toggle=linkButton('查看 v'+ref.revision,async()=>{
      if (target.children.length) {
        target.replaceChildren()
        toggle.setAttribute('aria-expanded','false')
        return
      }
      toggle.disabled=true
      try {
        const past=await call('researchRecordVersion',{project_id:project,record_id:ref.id,revision:ref.revision,...(ref.sha256?{sha256:ref.sha256}:{})})
        if (!alive(token)) return
        if (past.projectId!==project || past.id!==ref.id || past.revision!==ref.revision ||
            (ref.sha256 && past.sha256!==ref.sha256)) throw Error('记录版本或指纹不一致。')
        target.append(element('strong','',past.title),hint(join(['v'+past.revision,past.experimentDate,
          past.state==='draft'&&'待审核',ref.sha256?'已核对历史指纹':'按归档版本读取'])),box(past.notes || '这份记录没有正文。'))
        if (past.structuredExperiment) target.append(disclosure('当时的实验条件',box(past.structuredExperiment)))
        if (Object.keys(past.parameters||{}).length) target.append(disclosure('当时的参数',box(past.parameters)))
        target.append(hint('SHA-256 '+past.sha256))
        toggle.setAttribute('aria-expanded','true')
      } catch(error) {
        if (alive(token)) {
          target.append(hint('无法核验该历史版本。'+error.message))
          toggle.setAttribute('aria-expanded','true')
        }
      } finally { toggle.disabled=false }
    })
    toggle.setAttribute('aria-expanded','false')
    return toggle
  }
  async function backlinks(panel,item,evidence,token) {
    const known=new Map(refs(item).map(r=>[r.id,r]))
    for (const r of list(evidence?.records)) known.set(r.id,r)
    let related=[]
    try {
      const result=await call('researchBacklinks',{project_id:project,kind:item.kind,id:item.id})
      related=list(result.records).filter(r=>r.projectId===project)
    } catch(error) {
      if (alive(token)) panel.append(hint('无法读取当前关联。'+error.message))
    }
    if (!alive(token)) return
    const ids=new Set([...known.keys(),...related.map(r=>r.id)])
    if (!ids.size) return
    const block=section(t('关联实验记录'))
    for (const id of ids) {
      const ref=known.get(id), current=related.find(r=>r.id===id), record=byRecord.get(id)
      const row=element('div','nb-row'), history=element('div','nb-past')
      const written=ref?.revision && (receipt(item)?'写入于 v':'依据 v')+ref.revision
      const changed=current && ref?.revision && current.revision!==ref.revision
      const name=ref?.title || current?.title || record?.payload.name || '实验记录'
      row.append(element('strong','',name),element('small','',join([written,changed&&'已更新至 v'+current.revision])),
        element('div','nb-space'))
      if (ref?.revision) row.append(versionButton(ref,history,token))
      if (current && record) row.append(linkButton(t('打开当前记录'),()=>display('entry',id)))
      else row.append(element('small','','当前记录不可用'))
      block.append(row,history)
    }
    panel.append(block)
  }
  function evidenceDetails(panel,evidence) {
    if (!evidence || (evidence.projectId && evidence.projectId!==project)) return
    const block=section('分析依据')
    for (const source of list(evidence.datasets)) {
      const data=byData.get(source.id)
      if (exactDataset(data,source.revision,source.sha256))
        block.append(linkButton(source.title+' · v'+source.revision,()=>display('data',source.id)))
      else block.append(hint(join([source.title,'v'+source.revision,'当前数据版本不匹配'])))
      if (source.sha256) block.append(hint('文件 SHA-256 '+source.sha256))
    }
    for (const ref of list(evidence.computedReports)) {
      const report=index.get(ref.id)
      if (report?.report && digest(ref.resultHash) && ref.resultHash===report.report.result_hash)
        block.append(linkButton(report.title,()=>navigate(report)))
      else block.append(hint('计算报告未找到或指纹有变化。'))
    }
    for (const folder of list(evidence.folderLinks))
      block.append(hint(join([folder.name,folder.relative,'文件夹 v'+folder.revision])))
    if (block.children.length>1) panel.append(block)
  }
  async function save(name,file,token) {
    if (!alive(token)) return
    if (typeof file?.base64!=='string') throw Error('没有可供保存的文件。')
    const saved=await call('host.save',{name,base64:file.base64})
    if (saved && alive(token)) toast('已导出 '+name)
  }
  function inputEvidence(item,run,source,token) {
    const port=source.input
    const expected=run.inputs?.[port]
    const result=element('div','nb-input-check')
    const view=linkButton(source.label || '核对输入',()=>work(async()=>{
      if (!alive(token)) return
      const original=await call('marketInputEvidence',{id:item.source.chatId,messageId:item.source.messageId,port})
      if (!alive(token)) return
      if (!digest(expected?.sha256) || expected.sha256!==original.sha256) throw Error('输入与归档指纹不一致。')
      const rows=list(original.rows)
      result.replaceChildren(hint(join([original.name,original.page&&'第 '+original.page+' 页',
        rows.length&&'第 '+rows.join('、')+' 行',original.totalRows&&'共 '+original.totalRows+' 行'])))
      if (original.kind==='parameters') result.append(box(original.text))
      if (original.kind==='file' && original.base64)
        result.append(linkButton('保存原始输入',()=>work(()=>save(original.name,original,token))))
      if (original.kind==='select') {
        // A selected local file has no retained bytes. Compare only a file
        // explicitly chosen here, entirely in WebView, with the stored hash.
        const field=element('input')
        field.type='file'
        field.setAttribute('aria-label','选择输入原件核对 SHA-256')
        const status=hint('未保留输入副本。可在本机核对文件指纹，文件不会上传。')
        field.onchange=async()=>{
          const file=field.files?.[0]
          if (!file) return
          field.disabled=true
          try {
            if (Number.isInteger(expected.bytes) && file.size!==expected.bytes) {
              status.textContent='文件大小不一致。'
              return
            }
            if (file.size>64*1024*1024) throw Error('文件超过 64 MiB，请在本机手动核对 SHA-256。')
            const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
            const actual=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
            if (alive(token)) status.textContent=actual===expected.sha256?'文件与本次运行的 SHA-256 一致。':'文件与本次运行的 SHA-256 不一致。'
          } catch(error) { status.textContent='未能核对文件。'+error.message }
          finally { field.disabled=false; field.value='' }
        }
        result.append(status,field)
      }
      view.hidden=true
    }))
    const wrap=element('div','nb-row')
    wrap.append(view,result)
    return wrap
  }
  function runDetails(panel,item,data,run,token) {
    const fields=list(run.resultCard?.fields)
    const get=label=>fields.find(f=>f.label===label)?.value
    const value=get('计算值')
    if (value!=null) {
      const metric=element('div','nb-metric')
      if (get('研究问题')) metric.append(element('p','',get('研究问题')))
      metric.append(element('strong','',get('分析指标')||'计算值'),element('p','nb-result',text(value)+' '+(get('单位')||'')))
      panel.append(metric)
    }
    const rest=fields.filter(f=>value==null || !['计算值','分析指标','研究问题','单位'].includes(f.label))
    if (rest.length) panel.append(definition(rest.map(f=>[(f.kind==='warning'?'注意 · ':'')+f.label,text(f.value)+(f.unit?' '+f.unit:'')])))
    if (!fields.length && run.outputs) panel.append(box(run.outputs))
    if (run.resultCard?.note) panel.append(hint(run.resultCard.note))
    const actions=element('div','nb-row')
    const args={project_id:project,resourceId:item.id}
    if (data.sourceAvailable) actions.append(button(t('查看来源消息'),()=>work(async()=>{
      const source=await call('researchOpenRunSource',args)
      if (alive(token) && source.session?.id===item.source.chatId && source.messageId===item.source.messageId)
        await openChat(source.session.id,source.messageId)
      else if (alive(token)) throw Error('来源消息无法核对。')
    }),'btn primary'))
    else actions.append(hint('来源消息已不可用。'))
    // The backend revalidates the receipt and all output digests on export.
    const exportRun=(name,port)=>button('导出 '+name,()=>work(async()=>{
      const file=await call('marketReadArchivedExport',port===undefined?args:{...args,port})
      await save(port===undefined?'agent-result.json':name,file,token)
    }))
    actions.append(exportRun('JSON'))
    for (const [port,file] of Object.entries(run.outputFiles||{})) actions.append(exportRun(file.name,port))
    panel.append(actions)
    const inputs=section(t('输入与参数'))
    const pairs=[]
    for (const [port,info] of Object.entries(run.inputs||{})) {
      const label=port==='analysis'?'分析项目':port==='file'?'输入文件':port
      if (info.name) pairs.push([label,join([info.name,Number.isInteger(info.bytes)&&info.bytes.toLocaleString()+' 字节'])])
      else if (Object.hasOwn(run.parameters||{},port)) pairs.push([label,run.parameters[port]])
    }
    if (pairs.length) inputs.append(definition(pairs))
    // SHA-256 links identical original bytes. One workbook may legitimately
    // be imported several times with different sheets, ranges and headers.
    const files=Object.values(run.inputs||{}).filter(info=>info.name && digest(info.sha256))
    const same=datasets.filter(data=>files.some(file=>file.sha256===data.sha256))
    if (same.length) {
      const choices=element('div','nb-report-list')
      for (const data of same) {
        const label=join([data.title,ranges.get(data.id),data.rows+' 行',data.fields.length+' 列','v'+data.revision])
        choices.append(linkButton(label,()=>display('data',data.id)))
      }
      choices.append(hint('原始文件的 SHA-256 与输入一致。请单独核对工作表、选区和解析方式。'))
      inputs.append(disclosure('项目中指纹相同的数据 · '+same.length,choices))
    }
    if (data.sourceAvailable) for (const source of list(run.resultCard?.sources))
      inputs.append(inputEvidence(item,run,source,token))
    const details=definition([
      ['运行凭据',run.receipt],['运行时间',date(run.createdAt)],['工具',join([run.workflow?.id,run.workflow?.version])],
      ['工具指纹',run.workflow?.digest],['参数指纹',run.parametersDigest],
      ...Object.entries(run.inputs||{}).map(([name,info])=>['输入 · '+name,info.sha256]),
      ...Object.entries(run.outputFiles||{}).map(([port,file])=>['输出 · '+(file.name||port),file.sha256]),
      ['结果指纹',run.resultDigest]
    ])
    inputs.append(disclosure(t('运行凭据与 SHA-256'),details))
    panel.append(inputs)
  }
  function aiDetails(panel,item,analysis,token) {
    if (analysis.question) panel.append(disclosure('原始提问',box(analysis.question)))
    if (analysis.text) panel.append(box(analysis.text))
    for (const p of list(analysis.proposals)) {
      const form=element('div','nb-draft-plan')
      const previous=records.find(r=>r.payload.proposalSource?.resourceId===item.id && r.payload.proposalSource.proposalId===p.id)
      if (previous) {
        form.append(box(p.notes||p.objective),linkButton('查看已采纳的实验记录',()=>display('entry',previous.id)))
      } else if (p.id && p.title && p.notes) {
        const name=element('input','field'), notes=element('textarea','field')
        name.setAttribute('aria-label','建议实验名称')
        name.maxLength=120
        name.value=p.title
        notes.setAttribute('aria-label','建议实验计划')
        notes.maxLength=100000
        notes.value=p.notes
        const adopt=button(t('采纳为实验草稿'),()=>work(async()=>{
          if (!alive(token)) return
          if (!name.value.trim() || !notes.value.trim()) throw Error('请填写实验名称和计划。')
          const r=await call('notebookAdoptProposal',{project_id:project,resourceId:item.id,proposalId:p.id,
            name:name.value.trim(),notes:notes.value.trim()})
          if (!alive(token)) return
          if (r.project_id!==project || !r.id || r.payload?.proposalSource?.resourceId!==item.id ||
              r.payload.proposalSource.proposalId!==p.id) throw Error('草稿与来源不一致，请刷新后核对。')
          if (r.reused) toast('该建议已采纳，打开已有记录。')
          await openAdopted(r.id)
        }),'btn primary')
        const actions=element('div','nb-row')
        actions.append(adopt)
        form.append(hint('可先修改下方内容。采纳后保存为待审核草稿，保留原分析依据，不会自动执行。'),name,notes,actions)
      } else form.append(box(p.objective||p))
      panel.append(disclosure('下一实验建议 · '+(p.title||'待复核'),form))
    }
    const citations=list(analysis.citations)
    if (citations.length) {
      const block=section('文献依据')
      for (const c of citations) block.append(box(join([c.title||c.doi,c.page&&'第 '+c.page+' 页'])))
      panel.append(block)
    }
  }
  async function show(panel,id,token) {
    const item=index.get(id)
    if (!item) {
      const blank=element('div','nb-empty')
      blank.append(element('h2','',t('研究成果')),hint(issue || (entries.length?'请选择要查看的成果。':'保存到实验记录的 Agent 结果和本地计算报告会显示在这里。')))
      panel.append(blank)
      return
    }
    const header=element('header','nb-archive-heading')
    const pending=item.kind==='result' && !receipt(item)
    header.append(element('small','',join([kind(item),pending&&'尚未人工审核',date(item.createdAt)])),element('h2','',item.title))
    panel.append(header)
    if (item.kind==='local') {
      local(panel,item)
      return
    }
    const args={project_id:project,resourceId:item.id}
    let evidence=item.source?.researchEvidence
    if (item.kind==='result') {
      const loading=hint('正在读取归档…')
      panel.append(loading)
      try {
        const data=await call('researchReadResult',args)
        if (!alive(token)) return
        const analysis=data.analysis, run=analysis?.workflowRun
        if (!analysis || data.id!==item.id || data.projectId!==project || (receipt(item)||run) &&
            (!receipt(item) || run?.receipt!==receipt(item))) throw Error('归档的项目或运行凭据不一致。')
        loading.remove()
        if (run) runDetails(panel,item,data,run,token)
        else aiDetails(panel,item,analysis,token)
        evidence=analysis.researchEvidence||evidence
      } catch(error) {
        if (alive(token)) panel.append(hint('无法读取这份成果。'+error.message))
      } finally { loading.remove() }
    } else {
      panel.append(hint('从保存的版本打开。后续在聊天中做的修改会与此快照分开保存。'))
      const actions=element('div','nb-row')
      actions.append(button(t('在聊天中打开快照'),()=>work(async()=>{
        const session=await call('researchOpenResource',args)
        if (alive(token)) await openChat(session.id)
      }),'btn primary'))
      panel.append(actions)
    }
    if (alive(token)) {
      evidenceDetails(panel,evidence)
      await backlinks(panel,item,evidence,token)
    }
  }
  return {entries,findReceipt,matches,keywords,row,show,attach,setReports,forDataset}
}
