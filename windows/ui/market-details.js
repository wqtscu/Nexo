import {t as uiText} from './locale.js'
import {raster} from './workflow-preview.js'
import {typeLabel} from './workflow-graph.js'

// Package metadata, examples and model responses are always plain text.
export function el(tag, style = '', value) {
  const node = document.createElement(tag)
  if (style) node.className = style
  if (value !== undefined) node.textContent = String(value)
  return node
}
export function button(title, handler, style = 'btn') {
  const node = el('button', style, title)
  node.type = 'button'
  node.addEventListener('click', handler)
  return node
}

function review(page, title, submit, fields, action, singleUse=false) {
  if (!page.isConnected || page.querySelector('dialog[open]')) return
  const modal = el('dialog','mk-review')
  modal.setAttribute('aria-label', title)
  const status = el('p','mk-warning')
  status.setAttribute('role','alert')
  const body = el('section')
  body.append(...fields)
  const footer = el('footer','mk-row')
  const cancel = button(uiText('取消'),()=>modal.close())
  cancel.autofocus = true
  const ok = button(submit,async()=>{
    if (ok.disabled) return
    cancel.disabled = ok.disabled = true
    try {
      await action()
      modal.close('accepted')
    } catch(e) {
      status.textContent = e.message
      cancel.disabled = false
      if (singleUse) {
        status.textContent += ' 请关闭后重新选择工具文件。'
        cancel.textContent = uiText('关闭')
      } else ok.disabled = false
    }
  },'btn primary')
  modal.addEventListener('cancel',e=>{if(cancel.disabled)e.preventDefault()})
  footer.append(cancel,ok)
  modal.append(el('h3','',title),body,status,footer)
  page.append(modal)
  return new Promise(resolve=>{
    modal.addEventListener('close',()=>{
      modal.remove()
      resolve(modal.returnValue==='accepted')
    },{once:true})
    modal.showModal()
  })
}

const ports = (label,specs) => el('p','mk-ports',label+'  ·  '+Object.entries(specs).map(([key,s])=>
  (s.description||key)+' ('+typeLabel(s)+')').join('、'))
function contract(wf) {
  const block = el('div','mk-contract')
  block.append(ports('输入',wf.inputs),ports('输出',wf.outputs))
  return block
}
function fingerprint(label,ref) {
  const block = el('div','mk-key')
  block.append(el('div','',label+'  ·  '+ref.id+'  ·  v'+ref.version),el('code','','SHA-256  '+ref.digest))
  return block
}
export async function importExtension(page,call) {
  const paths = await call('host.pickFiles',{purpose:'marketInspectFile',extensions:['nexoagent'],multiple:false,title:'选择 Nexo 工具'})
  const path = paths?.[0]
  if (!path || !page.isConnected) return
  const {item} = await call('marketInspectFile',{path})
  const nodes = el('ol','mk-chain')
  for (const node of item.diagram.nodes) {
    const line = el('li','',node.title || node.id)
    const sources = Object.entries(node.bind).map(([input,bind])=>(bind.from||'固定值')+' → '+input)
    if (node.use) line.append(el('small','',node.use.id+' · v'+node.use.version))
    if (sources.length) line.append(el('small','',sources.join('、')))
    nodes.append(line)
  }
  const origin = item.matchesBundledAgent?'与 Nexo 内置工具一致':'包内署名 '+item.id.split('/')[0]+'，作者身份未经验证'
  const fields = [
    el('small','',path.split(/[\\/]/).pop()),el('strong','',item.title+'  ·  '+item.category),
    el('p','',item.description),el('div','mk-notice',origin+'。此工具可执行本地代码，请仅安装可信来源。检查和安装不会运行工具。'),
    contract(item.capability),nodes,
    el('p','','Python 依赖  ·  '+(item.requirements.join('、')||'未声明额外依赖')),
    fingerprint('工具',item.ref),fingerprint('工作流',item.workflow)
  ]
  if (item.example) {
    const examples = el('details','mk-sample-review')
    const contents = el('div','mk-example')
    sample(contents,item.example)
    if(contents.childElementCount){
      examples.append(el('summary','','查看工具示例'),contents)
      fields.push(examples)
    }
  }
  const installed = await review(page,'检查工具','确认安装',fields,
    ()=>call('windows.importAgent',{path,ref:item.ref,confirmed:true}),true)
  if (installed) return item.ref
}

export async function convertWorkflow(page,call,toast) {
  const {items} = await call('marketWorkflows')
  if (!page.isConnected) return
  if (!items.length) return toast('尚无已发布的工作流。先安装工具，或在「方法与草稿」中发布工作流。')
  const select = el('select','field')
  for (const wf of items) select.append(el('option','',wf.title+' · v'+wf.version+' · '+wf.id))
  const preview = el('div')
  const fields = []
  const field = (title,input) => {
    const label = el('label','',title)
    label.append(input)
    fields.push(label)
    return input
  }
  field('已发布的工作流',select)
  fields.push(preview)
  const id = field('新工具标识',el('input','field'))
  id.placeholder = 'lab/region-analysis'
  const version = field(uiText('版本'),el('input','field'))
  version.value = '1.0.0'
  const title = field('工具名称',el('input','field'))
  const category = field(uiText('分类'),el('input','field'))
  category.value = '我的工具'
  const description = field(uiText('用途'),el('textarea','field'))
  function choose() {
    const wf = items[select.selectedIndex]
    title.value = wf.title
    description.value = wf.description
    preview.replaceChildren(fingerprint('固定版本',wf),contract(wf))
  }
  select.addEventListener('change',choose)
  choose()
  let created
  await review(page,'从工作流创建本地工具','创建工具',fields,async()=>{
    const wf = items[select.selectedIndex]
    const agent = {format:'nexo.agent/1',id:id.value.trim(),version:version.value.trim(),title:title.value.trim(),
      category:category.value.trim(),description:description.value.trim(),workflow:{id:wf.id,version:wf.version,digest:wf.digest}}
    if (!/^[a-z][a-z0-9-]{0,47}\/[a-z][a-z0-9-]{0,63}$/.test(agent.id)) throw Error('请输入「作者/名称」，使用小写字母、数字和短横线，均以字母开头。')
    if (!agent.title || !agent.category || !agent.description) throw Error('请填写工具名称、分类和用途。')
    created = await call('marketCreate',{agent,confirmed:true})
  })
  return created?.ref
}

export function consent(page,model,instruction,previous) {
  const fields = [
    el('p','','将向当前模型 '+model+' 发送以下内容，本次请求可能产生费用。'),
    el('strong','','本轮问题'),el('div','mk-notice',instruction)
  ]
  if (previous) fields.push(el('strong','','追问上下文 · 最近两轮，最多 1500 字'),el('div','mk-notice',previous))
  fields.push(el('p','','还会发送最多 48 个候选工具的名称、描述、输入输出定义、摘要指纹、安装状态和相关性。可能包含本地自建工具的元数据，请确认没有敏感信息。'),
    el('small','','不会附加研究文件或工具代码。推荐不会自动安装或运行工具。'))
  return review(page,'确认联网推荐','发送本次请求',fields,()=>{})
}

function grid(tiles) {
  const wrap = el('div','mk-tiles')
  for (const tile of tiles) {
    const section = el('section')
    section.append(el('small','',tile.title))
    if (!tile.columns?.length) {
      section.append(el('span','',tile.rows.map(row=>row.join(' · ')).join('、')))
    } else {
      const pane = el('div','mk-table')
      const table = el('table')
      for (const [index,row] of [tile.columns,...tile.rows].entries()) {
        const tr = el('tr')
        for (const value of row) tr.append(el(index?'td':'th','',value))
        table.append(tr)
      }
      pane.append(table)
      section.append(pane)
    }
    wrap.append(section)
  }
  return wrap
}
function sample(block,example) {
  if (!example) return
  if (example.kind==='custom') {
    if (example.inputs?.length) block.append(el('strong','','示例输入'),grid(example.inputs))
    if (example.results?.length) block.append(el('strong','','示例结果'),grid(example.results))
    return
  }
  if (example.kind==='region') {
    const box = el('div','mk-row mk-region')
    const canvas = el('canvas')
    canvas.width = canvas.height = 176
    const ctx = canvas.getContext('2d')
    ctx.fillStyle='#e8edf3'
    ctx.fillRect(0,0,176,176)
    ctx.strokeStyle='#1664cc'
    ctx.lineWidth=3
    ctx.scale(176/example.width,176/example.height)
    for(const r of example.regions)ctx.strokeRect(r.left,r.top,r.right-r.left,r.bottom-r.top)
    const text = el('section')
    text.append(el('small','',example.width+' × '+example.height+' px · '+example.pixelSize+' µm/px'))
    for(const r of example.regions) text.append(el('p','',r.id+'  ·  '+(r.right-r.left)+' × '+(r.bottom-r.top)+' px  →  '+r.area+' µm²'))
    box.append(canvas,text)
    block.append(el('strong','','标定示例'),box)
    return
  }
  if (['quality','report'].includes(example.kind)) {
    block.append(el('strong','','示例  ·  '+example.filename+'  ·  '+example.records.length+' 行'),
      grid([{title:example.report||'完整循环',columns:['循环','放电容量','保持率'],
        rows:example.retention.map(r=>[r.cycle,r.discharge,r.value+'%'])}]))
    for (const r of example.excluded) block.append(el('small','','排除第 '+r.cycle+' 圈（行 '+r.rows.join('、')+'） · '+r.reason))
  }
}
async function picture(box,result) {
  const ext = raster(result.image)
  if (!ext) return
  const img = el('img')
  const title = (result.example?'样例运行图':'最近一次运行图')+'  ·  '+result.imagePort
  img.alt = title
  img.src = 'data:image/'+ext+';base64,'+result.image
  await img.decode()
  const w = (img.naturalWidth-27)/2, h = img.naturalHeight-51
  box.append(el('strong','',title))
  if (!result.split || !Number.isInteger(w) || w<=0 || h<=0 || w*h>12000000) return box.append(img)
  const pair = el('div','mk-pair')
  for (const [x,label] of [[9,'原图'],[w+18,'处理后']]) {
    const canvas = el('canvas')
    canvas.width = w
    canvas.height = h
    canvas.getContext('2d').drawImage(img,x,30,w,h,0,0,w,h)
    const column = el('div')
    column.append(canvas,el('small','',label))
    pair.append(column)
  }
  box.append(pair)
}
export function attachPreview(info,item,call) {
  const block = el('div','mk-example')
  info.append(block)
  let loaded = false
  info.addEventListener('toggle',async()=>{
    if (!info.open || loaded || !info.isConnected) return
    loaded = true
    const image = el('div','mk-picture')
    block.append(image)
    sample(block,item.example)
    if (!item.installed) return
    try {
      const result = await call('marketVisual',{ref:item.ref})
      if (info.isConnected) await picture(image,result)
    } catch {
      image.append(el('small','','图片暂时无法预览。'))
    }
  })
}
