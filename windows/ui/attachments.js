import {t as uiText} from './locale.js'
import {bindRefinement} from './refinement.js'
// Attachment access goes through the current conversation. Never use the
// path-like thumbnail fields returned by older sessions as image sources.
const IMAGE_BYTES=12*1024*1024
const DATA_TYPES=['csv','tsv','xlsx','nda','ndax','xy','xye','dat','txt','png','jpg','jpeg','tif','tiff','bmp','xrdml']
const IMAGE_TYPES=['image/png','image/jpeg']
const nameOf=ref=>String(ref.title||ref.name||ref.filename||'附件').split(/[\\/]/).pop()||'附件'
const isImage=ref=>ref.kind==='image'
const visibleType=ref=>['data','image','figure'].includes(ref.kind)
function describe(ref) {
  const table=ref.kind==='data' && /^(\d+) · table$/.exec(ref.detail||'')
  if (table) return table[1]+' 行 · 数据表'
  return ref.detail||({data:'数据表',figure:'图表',image:'图片',workflow_file:'工具输入',workflow_result:'工具结果'}[ref.kind]||'引用')
}
function node(tagName,style,text) {
  const el=document.createElement(tagName)
  if (style) el.className=style
  if (text!==undefined) el.textContent=String(text)
  return el
}
function button(style,title,click) {
  const el=node('button',style)
  el.type='button'
  el.title=title
  el.setAttribute('aria-label',title)
  el.addEventListener('click',click)
  return el
}
function checkRoom(refs,count,images) {
  if (refs.filter(isImage).length+images>8) throw Error('每条消息最多添加 8 张图片。请先移除部分图片。')
  if (refs.length+count>12) throw Error('每条消息最多引用 12 项。请先移除部分引用。')
}
function remember(draft,ref) {
  if (!ref?.id || draft.refs.some(r=>r.id===ref.id)) return false
  checkRoom(draft.refs,1,isImage(ref)?1:0)
  // Only persist the fields required by chips/preview, never local paths.
  const {id,kind,title,name,filename,detail,artifactId}=ref
  draft.refs.push({id,kind,title,name,filename,detail,artifactId})
  return true
}
function transferFiles(transfer) {
  const files=Array.from(transfer?.files||[])
  if (files.length) return files
  return Array.from(transfer?.items||[]).filter(x=>x.kind==='file').map(x=>x.getAsFile()).filter(Boolean)
}
async function imageBytes(file) {
  if (!file.size || file.size>IMAGE_BYTES) throw Error('图片为空或超过 12 MB。')
  const header=new Uint8Array(await file.slice(0,8).arrayBuffer())
  const png=[137,80,78,71,13,10,26,10].every((v,i)=>header[i]===v)
  const jpeg=header[0]===255 && header[1]===216 && header[2]===255
  if (!png && !jpeg) throw Error('仅支持静态 PNG 或 JPEG 图片。')
  return fileBytes(file)
}
function fileBytes(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=reader.onabort=()=>reject(Error('图片读取失败，请重新选择。'))
    reader.onload=()=>{
      const result=String(reader.result)
      const marker=result.indexOf(';base64,')
      if (marker<0) reject(Error('无法读取图片内容。'))
      else resolve(result.slice(marker+8))
    }
    reader.readAsDataURL(file)
  })
}

// The backend returns one page of original fields at a time. Row positions
// below refer to data rows, not Excel coordinates or independent samples.
function previewTable(box,{id,ref,call,live,refresh}) {
  let page=0,loading=false
  const header=node('div','att-toolbar')
  const info=node('div','att-info')
  info.setAttribute('aria-live','polite')
  const filter=node('input','field att-filter')
  filter.type='search'
  filter.placeholder='查找字段'
  filter.setAttribute('aria-label','查找字段')
  header.append(info,filter)
  const viewport=node('div','att-grid')
  viewport.tabIndex=0
  viewport.setAttribute('role','region')
  viewport.setAttribute('aria-label','数据表预览')
  const nav=node('div','att-pages')
  const caption=node('span','att-count')
  const previous=button('btn att-prev','上一页',()=>load(page-50))
  const next=button('btn att-next','下一页',()=>load(page+50))
  previous.textContent=uiText('上一页')
  next.textContent=uiText('下一页')
  const warning=node('p','att-warning')
  warning.setAttribute('role','alert')
  nav.append(previous,caption,next)
  box.replaceChildren(header,viewport,warning,nav)
  let data
  function paint() {
    const query=filter.value.trim().toLocaleLowerCase()
    const fields=data.fields.filter(name=>name.toLocaleLowerCase().includes(query))
    if (!fields.length) {viewport.replaceChildren(node('p','att-empty','没有匹配的字段'));return}
    const table=node('table')
    const head=node('thead'),body=node('tbody'),top=node('tr')
    const profile=new Map((data.profile?.columns||[]).map(f=>[f.name,f]))
    const index=node('th','',uiText('行'))
    index.scope='col'
    top.append(index)
    for (const field of fields) {
      const cell=node('th','',field)
      cell.scope='col'
      const meta=profile.get(field)
      if (meta && Number.isInteger(meta.missing)) {
        cell.append(node('small','',[(meta.numeric?'数值':'文本'),meta.missing?'缺失 '+meta.missing+' 项':''].filter(Boolean).join(' · ')))
      }
      top.append(cell)
    }
    head.append(top)
    for (const [i,record] of data.preview.entries()) {
      const row=node('tr')
      const number=node('th','',page+i+1)
      number.scope='row'
      row.append(number)
      for (const key of fields) {
        const value=Object.hasOwn(record,key)?record[key]:null
        row.append(node('td','',value==null || value===''?'—':value))
      }
      body.append(row)
    }
    table.append(head,body)
    viewport.replaceChildren(table)
    viewport.scrollTop=viewport.scrollLeft=0
  }
  async function load(offset) {
    if (loading || !live()) return
    loading=true
    previous.disabled=next.disabled=filter.disabled=true
    warning.textContent=''
    viewport.setAttribute('aria-busy','true')
    if (!data) viewport.replaceChildren(node('p','att-empty','正在读取数据…'))
    try {
      const result=await call('dataPreview',{id,datasetId:ref.id,offset})
      if (!live()) return
      if (!Array.isArray(result?.fields) || !Array.isArray(result.preview) || !Number.isInteger(result.rows) ||
          result.offset!==offset || result.preview.length>50 || !result.fields.every(f=>typeof f==='string')) {
        throw Error('此数据没有可用的表格预览。')
      }
      if (result.kind==='xrd' && !box.querySelector('.xr-panel')) {
        bindRefinement({session:{id},datasetId:ref.id,anchor:viewport,current:live,refresh})
      }
      data=result
      page=offset
      info.textContent=data.rows.toLocaleString()+' 行 · '+data.fields.length+' 列'+(data.sheet?' · '+data.sheet:'')
      caption.textContent=data.rows?(page+1)+' – '+(page+data.preview.length)+' / '+data.rows:'暂无数据'
      nav.hidden=data.rows<=50
      paint()
    } catch(error) {
      if (!live()) return
      if (!data) viewport.replaceChildren()
      warning.textContent=error.message
      const retry=button('btn','重新读取',()=>load(offset))
      retry.textContent=uiText('重新读取')
      warning.append(retry)
    } finally {
      loading=false
      viewport.removeAttribute('aria-busy')
      previous.disabled=page===0
      next.disabled=!data || page+50>=data.rows
      filter.disabled=!data
    }
  }
  filter.addEventListener('input',()=>{if(data) paint()})
  load(0)
}

export function createAttachments({call,toast,modal,icon,state,ensure,current,getActive,openChat,isRunning=()=>false}) {
  const queue=new WeakMap()
  const busy=draft=>queue.has(draft)
  const visible=draft=>!!document.getElementById('refs') && state()===draft
  const update=draft=>{if(visible(draft)) draw()}
  const report=err=>toast(err?.message||String(err))
  const pendingImages=new Map()
  const draftThumbnails=new WeakMap()
  let observer

  // Serialize imports per draft, including first-session creation. If a
  // user switches chats, late results can only write to the original draft.
  function enqueue(draft,message,task) {
    const before=queue.get(draft)
    const job={message}
    queue.set(draft,job)
    update(draft)
    job.promise=(before?.promise||Promise.resolve()).then(async()=>{
      if (!visible(draft)) return
      await task()
    }).catch(error=>{if (visible(draft)) report(error)}).finally(()=>{
      if (queue.get(draft)===job) {
        queue.delete(draft)
        update(draft)
      }
    })
    return job.promise
  }
  function add(ref) {
    const draft=state()
    if (busy(draft)) throw Error('请等待附件添加完成。')
    if (isRunning(getActive()?.id) && !isImage(ref)) throw Error('任务进行中只能补充文字和图片。')
    remember(draft,ref)
    update(draft)
  }
  async function sessionFor(draft) {
    if (!visible(draft)) return
    const session=await ensure()
    if (!current(session.id) || !visible(draft)) return
    if (session.agentPermission==='read_only') throw Error('当前为只读分析。可用 @ 引用已有资料。')
    return session
  }
  function importData() {
    const draft=state()
    return enqueue(draft,'正在添加数据…',async()=>{
      if (isRunning(getActive()?.id)) throw Error('任务结束后可添加数据文件。')
      const picked=await call('host.pickFiles',{multiple:true,title:'选择研究数据',extensions:DATA_TYPES})
      if (!picked?.length || !visible(draft)) return
      const paths=picked.filter(path=>!/\.xrdml$/i.test(path))
      const unsupported=paths.length!==picked.length?'暂不支持 XRDML，请先导出 XY 或 XYE。':''
      if (!paths.length) throw Error(unsupported)
      checkRoom(draft.refs,paths.length,0)
      const session=await sessionFor(draft)
      if (!session) return
      const {id}=session
      // The session's datasets omit ordinary chat photos. Diff the full
      // reference index to avoid silently re-attaching removed images.
      const before=new Set((await call('referenceIndex',{id})).map(ref=>ref.id))
      if (!current(id) || !visible(draft)) return
      if (isRunning(id)) throw Error('任务结束后可添加数据文件。')
      const result=await call('importPaths',{id,paths})
      const refs=(await call('referenceIndex',{id})).filter(r=>!before.has(r.id) && ['image','data'].includes(r.kind))
      let skipped=0
      for (const ref of refs) {
        try { remember(draft,ref) } catch {skipped++}
      }
      if (!current(id) || !visible(draft)) return
      if (result.imported) await openChat(id)
      if (!current(id)) return
      const messages=[unsupported,skipped && skipped+' 项未加入本条消息，可通过 @ 重新选择。',...(result.warnings||[])]
      if (!refs.length && !messages.some(Boolean)) messages.push('没有新增引用，可用 @ 查看当前聊天资料。')
      if (messages.some(Boolean)) toast(messages.filter(Boolean).join(' · ').slice(0,280))
    })
  }
  function attachFiles(files,draft,clipboard=false){
    const images=files.filter(f=>IMAGE_TYPES.includes(f.type)||/\.(?:png|jpe?g)$/iu.test(f.name))
    const documents=files.filter(f=>!images.includes(f))
    if(!documents.length)return importImages(images,draft,clipboard)
    enqueue(draft,'正在添加文件…',async()=>{
      checkRoom(draft.refs,files.length,images.length)
      const session=await sessionFor(draft)
      if(!session||!visible(draft)||!current(session.id))return
      if(isRunning(session.id)||session.agentPermission==='read_only')throw Error('请在可编辑的空闲聊天中添加文件。')
      for(const file of documents){
        if(!file.size||file.size>20*1024*1024)throw Error('文件为空或超过 20 MB，请用文件选择器添加。')
        const base64=await fileBytes(file)
        if(!visible(draft)||!current(session.id))return
        const {references}=await call('attachWorkflowChatFiles',{id:session.id,files:[{name:file.name,base64}]})
        for(const ref of references)remember(draft,ref)
        update(draft)
      }
    })
    if(images.length)importImages(images,draft,clipboard)
  }
  function importImages(files,draft,clipboard=false) {
    if (!files.length || !visible(draft)) return
    return enqueue(draft,'正在添加图片…',async()=>{
      checkRoom(draft.refs,files.length,files.length)
      if (files.some(file=>file.size>IMAGE_BYTES)) throw Error('单张图片最多 12 MB，请缩小后重试。')
      let session
      const failures=[]
      let duplicates=0
      for (const file of files) {
        if (!visible(draft)) break
        try {
          const base64=await imageBytes(file)
          session??=await sessionFor(draft)
          if (!session || !current(session.id) || !visible(draft)) break
          const args={id:session.id,base64}
          if (!clipboard) args.name=String(file.name||'').split(/[\\/]/).pop().slice(0,120)
          const result=await call('importChatImage',args)
          if (!result.referenceId || !IMAGE_TYPES.includes(result.mime)) throw Error('未能确认图片已添加。')
          if (!remember(draft,{id:result.referenceId,kind:'image',title:result.name,filename:result.name,
            detail:result.width+' × '+result.height+' px · 视觉参考'})) duplicates++
          update(draft)
        } catch(error) { failures.push(error.message) }
      }
      if (!visible(draft)) return
      if (failures.length) toast(failures.length+' 张图片未添加。'+failures[0])
      else if (duplicates) toast('重复图片已跳过。')
    })
  }
  function pick() {
    const draft=state()
    checkRoom(draft.refs,1,1)
    const input=node('input')
    input.type='file'
    input.accept=IMAGE_TYPES.join(',')
    input.multiple=true
    input.hidden=true
    input.addEventListener('change',()=>{
      const files=Array.from(input.files||[])
      input.remove()
      importImages(files,draft)
    },{once:true})
    input.addEventListener('cancel',()=>input.remove(),{once:true})
    document.querySelector('.composer')?.append(input)
    input.click()
  }

  function source(id,ref) {
    const params=ref.kind==='figure'?{id,figureId:ref.id,...(ref.artifactId?{artifactId:ref.artifactId}:{})}:{id,datasetId:ref.id}
    const key=JSON.stringify(params)
    if (!pendingImages.has(key)) {
      const request=call('windows.figure',params).then(({base64,mime='image/png'})=>{
        if (!IMAGE_TYPES.includes(mime) || typeof base64!=='string' || !base64 || base64.length>24*1024*1024) throw Error('未找到可预览的本地图片。')
        return 'data:'+mime+';base64,'+base64
      }).finally(()=>pendingImages.delete(key))
      pendingImages.set(key,request)
    }
    return pendingImages.get(key)
  }
  async function thumbnail(box,id,ref) {
    if (!current(id) || !box.isConnected) return
    try {
      const img=new Image()
      img.src=await source(id,ref)
      if (!box.isConnected) return
      await img.decode()
      if (!current(id) || !box.isConnected) return
      // Retain a small bitmap on the card. The full image is requested
      // again on opening so the host can recheck ownership and integrity.
      const thumb=node('canvas','att-thumb')
      const scale=Math.min(1,180/img.naturalWidth,144/img.naturalHeight)
      thumb.width=Math.max(1,Math.round(img.naturalWidth*scale))
      thumb.height=Math.max(1,Math.round(img.naturalHeight*scale))
      thumb.setAttribute('aria-hidden','true')
      thumb.getContext('2d').drawImage(img,0,0,thumb.width,thumb.height)
      box.replaceChildren(thumb)
    } catch {box.title='无法生成缩略图，点击查看详情。'}
  }
  async function previewImage(box,id,ref,live) {
    box.replaceChildren(node('p','att-empty','正在读取图片…'))
    try {
      const img=node('img','att-original')
      img.alt=nameOf(ref)
      img.draggable=false
      img.src=await source(id,ref)
      if (!live()) return
      await img.decode()
      if (!live()) return
      const frame=node('div','att-image')
      frame.tabIndex=0
      frame.setAttribute('aria-label','图片预览，可滚动查看原始尺寸')
      const bar=node('div','att-toolbar')
      const size=button('btn','查看原始尺寸',()=>{
        const native=frame.classList.toggle('att-natural')
        size.textContent=native?'适应窗口':'原始尺寸'
        size.setAttribute('aria-label',size.textContent)
        size.title=size.textContent
        frame.scrollTop=frame.scrollLeft=0
      })
      size.textContent='原始尺寸'
      bar.append(node('span','att-info',img.naturalWidth+' × '+img.naturalHeight+' px'),size)
      frame.append(img)
      box.replaceChildren(frame,bar)
    } catch (error) {
      if (live()) box.replaceChildren(node('p','att-warning',error.message||'无法读取当前图片。'))
    }
  }
  function remove(draft,ref) {
    if (!visible(draft)) return
    const index=draft.refs.findIndex(r=>r.id===ref.id)
    if (index<0) return
    draft.refs.splice(index,1)
    draw()
    const nearby=document.querySelectorAll('#refs .att-open')
    const target=nearby[Math.min(index,nearby.length-1)]||document.getElementById('prompt')
    target?.focus()
  }
  function preview(id,ref,draft) {
    if (!current(id) || (draft && !visible(draft))) return
    const p=modal(nameOf(ref),'<section class="att-preview"></section>')
    const root=p.querySelector('.att-preview')
    const content=node('div','att-content')
    const live=()=>p.open && root.isConnected && current(id)
    root.append(content)
    if (ref.kind==='data') previewTable(content,{id,ref,call,live,refresh:openChat})
    else previewImage(content,id,ref,live)
    if (draft) {
      const row=node('div','att-footer')
      const drop=button('btn','移除此引用',()=>{p.close();remove(draft,ref)})
      drop.textContent='移除此引用'
      row.append(node('small','','仅从本条消息移除，仍可用 @ 引用。'),drop)
      root.append(row)
    }
  }
  function chip(id,ref,draft) {
    const wrap=node('div','att-chip')
    const title=nameOf(ref)
    const canOpen=!!ref.id && visibleType(ref)
    const main=canOpen?button('tag att-open','预览 '+title,()=>preview(id,ref,draft)):node('span','tag')
    const art=node('span','att-art')
    art.innerHTML=icon(isImage(ref)||ref.kind==='figure'?'chart':'file')
    const label=node('span','att-label')
    label.append(node('strong','',title),node('small','',describe(ref)))
    main.append(art,label)
    wrap.append(main)
    if (isImage(ref) && canOpen) {
      wrap.classList.add('att-photo')
      const rendered=draft && draftThumbnails.get(ref)
      if (rendered) art.replaceChildren(rendered)
      else if (!draft || !busy(draft)) {
        const load=async()=>{
          await thumbnail(art,id,ref)
          const canvas=art.querySelector('canvas')
          if (draft && canvas) draftThumbnails.set(ref,canvas)
        }
        if (observer) {
          art.loadAttachment=load
          observer.observe(art)
        } else queueMicrotask(load)
      }
    }
    if (draft) {
      const close=button('att-remove','移除引用 '+title,()=>remove(draft,ref))
      close.innerHTML=icon('close')
      wrap.append(close)
      if (canOpen) main.addEventListener('keydown',event=>{
        if (event.key==='Delete' || event.key==='Backspace') {event.preventDefault();remove(draft,ref)}
      })
    }
    return wrap
  }
  function draw() {
    const root=document.getElementById('refs')
    if (!root) return
    const draft=state(),id=getActive()?.id
    for (const art of root.querySelectorAll('.att-art')) observer?.unobserve(art)
    root.replaceChildren(...draft.refs.map(ref=>chip(id,ref,draft)))
    const job=queue.get(draft)
    if (job) {
      const status=node('span','att-pending',job.message)
      status.setAttribute('role','status')
      root.append(status)
    }
    root.dispatchEvent(new Event('referenceschanged'))
  }
  function history(bubble,attachments,id) {
    if (!Array.isArray(attachments) || !attachments.length) return
    const group=node('div','att-history')
    for (const item of attachments) {
      if (!item) continue
      if (!item.id) group.append(node('span','att-info',nameOf(item)))
      else group.append(chip(id,{...item,kind:item.kind||'image'}))
    }
    bubble.prepend(group)
  }
  function bind(input) {
    observer?.disconnect()
    if (typeof IntersectionObserver==='function') {
      observer=new IntersectionObserver((entries,watcher)=>{
        for (const entry of entries) if (entry.isIntersecting) {
          watcher.unobserve(entry.target)
          entry.target.loadAttachment?.()
        }
      },{rootMargin:'100px'})
    }
    const composer=input.closest('.composer')||input
    input.addEventListener('paste',event=>{
      const files=transferFiles(event.clipboardData)
      if (!files.length) return
      event.preventDefault()
      attachFiles(files,state(),true)
    })
    const accepts=e=>Array.from(e.dataTransfer?.types||[]).includes('Files')
    composer.addEventListener('dragover',e=>{
      if (!accepts(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect='copy'
      composer.classList.add('att-target')
    })
    composer.addEventListener('dragleave',e=>{
      if (!composer.contains(e.relatedTarget)) composer.classList.remove('att-target')
    })
    composer.addEventListener('drop',e=>{
      composer.classList.remove('att-target')
      if (!accepts(e)) return
      e.preventDefault()
      const files=transferFiles(e.dataTransfer)
      if(files.length)attachFiles(files,state())
      else toast('未收到文件内容，请用文件选择器添加。')
    })
  }
  return {bind,add,busy,draw,pick,history,importData}
}
