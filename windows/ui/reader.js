// Only local, hash-matched catalog copies. Never open embedded URLs, actions or forms.
import {t} from './locale.js'
import {createEdition} from './translated-reader.js'
import {citationButtons} from './pdf-citations.js'
import {editPaper,referenceTrail,evidenceRecord} from './library-tools.js'
const assets=new URL('./pdfjs/',import.meta.url)
let library
async function engine(){
 if([Promise.withResolvers,Promise.try,URL.parse,Uint8Array.prototype.toHex].some(f=>typeof f!=='function')){
  throw Error('当前系统缺少 PDF 阅读功能，请更新 WebView2 Evergreen。已切换到索引文字。')
 }
 if(!library)library=import('./pdfjs/pdf.js').then(pdf=>{
  pdf.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.js',assets).href
  return pdf
 })
 return library
}
const text=(tag,cls,value)=>{
 const node=document.createElement(tag)
 if(cls)node.className=cls
 if(value!=null)node.textContent=value
 return node
}
const line=(...items)=>{const bar=text('div','lit-row');bar.append(...items);return bar}
const join=parts=>parts.filter(Boolean).join(' · ')
const key=scope=>JSON.stringify([scope.projectId,scope.documentId,scope.indexRevision,scope.sha256])
const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('')
async function loadPDF(call,scope,slot){
 const pdf=await engine()
 const reply=await call('windows.pdfOpen',scope)
 const transfer=reply.transfer
 let bytes
 try {
  if(reply.length<5||reply.length>128*1024*1024||!Number.isSafeInteger(reply.length))throw Error('原件大小无效')
  bytes=new Uint8Array(reply.length)
  for(let offset=0;offset<bytes.length;){
   if(slot.closed)throw Error('已退出阅读器')
   const chunk=await call('windows.pdfChunk',{transfer,offset})
   const part=atob(chunk.base64)
   if(offset!==chunk.offset||!part.length||part.length+offset>bytes.length)throw Error('读取原件失败')
   for(let j=0;j<part.length;j++)bytes[offset+j]=part.charCodeAt(j)
   offset+=part.length
  }
 }finally{await call('windows.pdfClose',{transfer}).catch(()=>{})}
 if(await digest(bytes)!==scope.sha256)throw Error('原件与文献索引的校验值不一致')
 if(slot.closed)throw Error('已退出阅读器')
 return documentTask(pdf,bytes,slot)
}
function documentTask(pdf,bytes,slot){
 const sub=name=>new URL(name+'/',assets).href
 slot.task=pdf.getDocument({data:bytes,cMapUrl:sub('cmaps'),standardFontDataUrl:sub('standard_fonts'),
  wasmUrl:sub('wasm'),iccUrl:sub('iccs'),cMapPacked:true,enableXfa:false,isEvalSupported:false,
  useWorkerFetch:true,useWasm:false,maxImageSize:50*1024*1024,stopAtErrors:false})
 slot.task.onPassword=()=>{slot.task.destroy().catch(()=>{})}
 return slot.task.promise
}

// Reuse the restricted PDF.js runtime for an input pinned to a workflow result.
export async function paperEvidence(container,bytes,page,sha256){
 const valid=()=>container.isConnected&&container.closest('dialog')?.open
 if(await digest(bytes)!==sha256)throw Error('原件与运行指纹不符')
 const pdf=await engine(),slot={}
 if(!valid())return
 try{
  const doc=await documentTask(pdf,bytes,slot)
  if(!valid())return
  const source=await doc.getPage(page)
  const size=source.getViewport({scale:1})
  const scale=Math.min(2,1400/size.width,2100/size.height)
  const viewport=source.getViewport({scale})
  const canvas=document.createElement('canvas')
  canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height)
  canvas.setAttribute('aria-label','PDF · '+page)
  await source.render({canvasContext:canvas.getContext('2d'),viewport}).promise
  if(valid())container.replaceChildren(text('small','meta','PDF · '+page),canvas)
 }finally{await slot.task?.destroy().catch(()=>{})}
}

export function createReader({root,call,toast,go,back,openPublisher,attach,track,metric,openNotebook}){
 let slot=null,release,zoom=1,mode='pdf'
 const dispose=()=>{
  release?.();release=null
  if(slot){slot.closed=true;slot.task?.destroy().catch(()=>{});slot=null}
 }
 function open(source,query=''){
  release?.()
  const doc=source.document
  const scope={projectId:doc.projectId,documentId:doc.id,indexRevision:source.indexRevision,page:source.page||1,sha256:doc.sha256}
  if(key(scope)!==slot?.key){dispose();zoom=1;mode='pdf'}
  const hasPDF=!!(source.hasPDF&&doc.sha256)
  let live=true,busy=false,draw=0,task,layer,resize,debounce,pageObj,hit=0,matches=[],quote='',savedQuery=query
  const valid=()=>live&&root.isConnected
  const fail=e=>{if(valid())toast(e?.message||String(e))}
  const button=(label,fn,cls='btn')=>{
   const b=text('button',cls,t(label));b.type='button'
   b.addEventListener('click',async()=>{try{if(valid())await fn()}catch(e){fail(e)}})
   return b
  }
  function cancel(){task?.cancel();layer?.cancel();task=layer=null}
  let stopFetch,edition
  release=()=>{live=false;draw++;edition?.dispose();resize?.disconnect();clearTimeout(debounce);cancel();root.removeEventListener('keydown',keys);stopFetch?.().catch(()=>{})}
  const title=text('strong','reader-title',doc.title||doc.doi||'未命名文献')
  title.title=title.textContent
  const head=line(button('返回列表',back),title)
  const paperInfo={call,toast,valid,doc:{...doc,impactFactor:metric?.(doc.id)},go,openPublisher,track}
  head.append(button('编辑题录',()=>editPaper({...paperInfo,
   refresh:()=>go(doc.id,scope.page,scope.indexRevision),
   reindex:hasPDF?async jobId=>{track(jobId);await back()}:null})))
  if(!doc.parentDocumentId)head.append(button('参考文献',()=>referenceTrail(paperInfo)))
  const enrich=button('补全题录',async()=>{
   const settings=await call('settingsGet')
   if(!valid())return
   if(!settings.literatureOnline&&settings.networkMode!=='cloud')return toast('请先在设置中允许文献联网。')
   if(!confirm('向 Crossref 查询本文 DOI 并更新匹配的题录？不会发送 PDF 原件。'))return
   enrich.disabled=true
   try{
    await call('literatureEnrichMetadata',{projectId:scope.projectId,documentId:scope.documentId})
    if(valid())await go(doc.id,scope.page,scope.indexRevision)
   }finally{enrich.disabled=false}
  })
  if(doc.doi||hasPDF)head.append(enrich)
  const hasDOI=/^10\.\d{4,9}\/[^\s<>]{1,240}$/i.test(doc.doi||'')
  if(hasDOI)head.append(button('出版页',()=>openPublisher(doc.doi)))
  const stage=text('div','reader-stage')
  const paper=text('div','reader-paper')
  const pane=text('article','reader-pane')
  const hint=text('div','lit-hint','正在核验原件…')
  const footer=text('div','reader-status')
  footer.setAttribute('role','status')
  paper.append(hint);stage.append(paper,pane)
  const controls=text('div','lit-row reader-controls')
  const physical=scope.page,number=text('input','field reader-number')
  const total=text('span','reader-total','/ '+(doc.pageCount||1))
  number.type='number';number.min=1;number.max=doc.pageCount||1;number.value=physical
  number.setAttribute('aria-label','跳到物理页')
  const jump=n=>{
   if(Number.isInteger(n)&&n>=1&&n<=Number(number.max))return go(doc.id,n,scope.indexRevision)
   number.value=physical
  }
  const previous=button('上一页',()=>jump(physical-1)),next=button('下一页',()=>jump(physical+1))
  const returnLink=button('返回引用处',async()=>{
   if(!slot?.trail?.length)return
   const saved=slot.trail.pop()
   slot.destination=saved
   try{await jump(saved.page)}
   catch(error){
    if(valid()){slot.trail.push(saved);slot.destination=null}
    throw error
   }
  })
  returnLink.hidden=!slot?.trail?.length
  previous.disabled=physical<=1;next.disabled=physical>=Number(number.max)
  number.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();Promise.resolve(jump(number.valueAsNumber)).catch(fail)}}
  const type=text('select','field reader-view')
  type.setAttribute('aria-label',t('阅读模式'))
  for(const [id,label] of [['pdf','PDF 原页'],['parallel','对照阅读'],['chinese','纯中文'],['split','原页对照'],['text','索引文字'],['dual','双语精读']]){
   if(hasPDF||id==='text')type.add(new Option(t(label),id))
  }
  if(!hasPDF)mode='text'
  type.value=mode
  if(hasPDF)head.append(button('向本文提问',()=>{
   if(!['split','text'].includes(mode)){
    type.value=mode='split';view()
   }
   const field=pane.querySelector('.reader-ask textarea')
   field?.scrollIntoView({block:'nearest'});field?.focus()
  }))
  const zoomLevel=button('适宽',()=>scale(1));zoomLevel.title='恢复适宽'
  const shrink=button('−',()=>scale(zoom-.25)),grow=button('+',()=>scale(zoom+.25))
  grow.setAttribute('aria-label','放大原文');shrink.setAttribute('aria-label','缩小原文')
  const zoomBar=line(shrink,zoomLevel,grow)
  const find=text('input','field reader-find')
  find.type='search';find.placeholder='页内查找';find.value=query.slice(0,240);find.setAttribute('aria-label','页内查找')
  const found=button('查找',()=>mark(true))
  find.oninput=()=>{savedQuery=find.value.slice(0,240);hit=0;mark(false)}
  find.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)mark(true)}
  function keys(e){
   if(e.target.matches('input,select,textarea')||e.isComposing)return
   if(e.key==='PageUp'||e.key==='PageDown'){
    e.preventDefault();Promise.resolve(jump(physical+(e.key==='PageDown'?1:-1))).catch(fail)
   }
  }
  root.addEventListener('keydown',keys)
  let alignment=null,match='',generation=0
  const align=button('对齐选文',async()=>{
   if(!alignment)return
   const state=alignment,token=++generation
   const validSelection=()=>valid()&&['dual','parallel','chinese'].includes(mode)&&state===alignment&&token===generation
   async function lookup(online){
    if(!validSelection())return
    align.disabled=true
    const {unit,language,selection,offset,target}=state
    try{
     const value=await call('literatureAlignSelection',{...scope,unit,language,selection,offset,allowModel:online,confirmed:online})
     if(!validSelection())return
     const reply=value.text,original=target.textContent
     if(!reply||!original.includes(reply)){
      footer.textContent='未找到可靠的对应选文。'
      if(!online)consent(()=>lookup(true),'本地未找到匹配。可将所选文字和对应的中英文段落发送给模型进行对齐。')
      return
     }
     const at=original.indexOf(reply)
     target.replaceChildren(document.createTextNode(original.slice(0,at)),text('mark','reader-aligned',reply),document.createTextNode(original.slice(at+reply.length)))
     if(target.isConnected)target.scrollIntoView({block:'nearest'})
     if(language==='zh')quote=reply
     match=language==='zh'?selection:reply
     excerpt.disabled=!quote||quote.length>6000
     footer.textContent=target.isConnected?'已对齐中英文。保存时将核验原文。':'已对齐原文 · '+reply
    }finally{if(validSelection())align.disabled=false}
   }
   await lookup(false)
  })
  align.hidden=true
  const resetSelection=()=>{
   generation++
   quote=match=''
   alignment=null
   align.hidden=true
   excerpt.disabled=true
   for(const mark of pane.querySelectorAll('mark.reader-aligned'))mark.replaceWith(document.createTextNode(mark.textContent))
  }
  const grab=()=>{
   const sel=getSelection()
   if(!sel||sel.isCollapsed||!stage.contains(sel.anchorNode)||!stage.contains(sel.focusNode))return
   const range=sel.getRangeAt(0)
   const start=range.startContainer
   const from=(start.nodeType===1?start:start.parentElement)?.closest('[data-language]')
   const chosen=sel.toString(),selection=chosen.trim()
   if(!selection)return
   const side=from?.dataset.language
   const target=from?.matches('.translated-line')?text('span','',from.title):
    from?.parentElement.querySelector(side==='zh'?'[data-language="en"]':'[data-language="zh"]')
   const prefix=range.cloneRange()
   if(from){prefix.selectNodeContents(from);prefix.setEnd(range.startContainer,range.startOffset)}
   const offset=from?Number(from.dataset.offset||0)+prefix.toString().length+chosen.indexOf(selection):0
   const single=from?.contains(range.endContainer)
   resetSelection()
   if(from?.dataset.unit&&target&&single&&selection.length<=700){
    alignment={unit:from.dataset.unit,language:side,selection,offset,target}
    align.hidden=align.disabled=false
   }
   const translated=mode==='parallel'&&range.intersectsNode(pane)||
    mode==='chinese'&&!from&&[...paper.querySelectorAll('.translated-line')].some(n=>range.intersectsNode(n))
   if(side==='zh'||translated){
    footer.textContent=alignment?'先对齐英文原文，再将中英文一并存入素材库。':'请选取同一段内不超过 700 字的译文。'
    return
   }
   quote=selection
   excerpt.disabled=!quote||quote.length>6000
   footer.textContent=quote.length>6000?'请选择单页中最多 6,000 个字符。':'已选 '+quote.length+' 个字符。保存时将核对页码和原文。'
  }
  stage.addEventListener('mouseup',grab)
  stage.addEventListener('keyup',grab)
  const excerpt=button('存入素材库',async()=>{
   if(!quote||excerpt.disabled)return
   excerpt.disabled=true
   try {
    const saved=await call('literatureSaveWritingExcerpt',{...scope,excerpt:quote,translation:match})
    if(valid()){footer.textContent='已核实原文并保存 · 第 '+saved.page+' 页';resetSelection();getSelection()?.removeAllRanges()}
   }catch(e){excerpt.disabled=false;throw e}
  })
  excerpt.disabled=true
  excerpt.title='从原页或索引文字选中一段连续原文'
  if(hasPDF){
   controls.append(returnLink,previous,number,total,next,type,zoomBar,find,found,align,excerpt)
   if(scope.indexRevision)controls.append(button('关联实验记录',()=>evidenceRecord({...paperInfo,scope,quote,openNotebook})))
  }else{
   const local=button('补挂 PDF',()=>attach(doc.id))
   controls.append(local)
   if(hasDOI&&!doc.parentDocumentId){
    const target={projectId:scope.projectId,documentId:scope.documentId}
    const fetchPDF=button('获取开放全文',async()=>{
     if(stopFetch)return stopFetch()
     fetchPDF.disabled=true
     try{
      const settings=await call('settingsGet',{})
      if(!valid())return
      if(!settings.literatureOnline&&settings.networkMode!=='cloud'){
       footer.textContent='请先在设置中允许文献联网，或手动补挂 PDF。'
       return
      }
      if(!confirm('向公开文献服务发送 DOI '+doc.doi+' 并尝试下载可开放获取的 PDF？核对后将自动挂接到当前题录。'))return
      local.disabled=true
      fetchPDF.disabled=false
      fetchPDF.textContent='取消获取'
      footer.textContent='正在获取开放全文。离开本篇将停止尚未完成的下载。'
      stopFetch=async()=>{
       if(fetchPDF.disabled)return
       fetchPDF.disabled=true
       try{
        const result=await call('literatureFetchCancel',target)
        if(valid()&&stopFetch)footer.textContent=result.cancelled?'正在停止下载…':'正在核对下载结果…'
       }finally{if(stopFetch)fetchPDF.disabled=false}
      }
      const result=await call('literatureFetchFullText',{...target,confirmed:true})
      stopFetch=null
      if(!valid())return
      if(result.jobId){track(result.jobId);await back()}
      else if(result.status==='already_attached')await go(doc.id,1)
      else footer.textContent=result.status==='manual_pdf_needed'?'未找到可用的开放全文，可手动补挂 PDF。':'已取消获取开放全文。'
     }catch(e){if(valid())footer.textContent=e.message}
     finally{
      stopFetch=null
      local.disabled=fetchPDF.disabled=false
      fetchPDF.textContent='获取开放全文'
     }
    })
    controls.append(fetchPDF)
   }
  }
  const meta=text('div','reader-meta',join([doc.authors?.slice(0,3).join('、'),doc.journal,doc.year,doc.doi]))
  const body=text('div','lit-page-text')
  if(source.pageText)body.textContent=source.pageText
  else if(!hasPDF&&doc.abstract)body.textContent='题录摘要\n\n'+doc.abstract
  else body.textContent=hasPDF?'本页暂无索引文字，可切回原版 PDF 核对。':'仅有题录。可手动补挂原件'+(hasDOI&&!doc.parentDocumentId?'，或按 DOI 查找开放全文。':'。')
  const details=()=>{pane.replaceChildren(text('h2','',title.textContent),meta)
   if(source.chunk?.text)pane.append(text('blockquote','',source.chunk.text))
   pane.append(body)
   if(doc.attachments?.length){
    pane.append(text('h3','','相关附件'))
    for(const a of doc.attachments)pane.append(button(a.title||'补充材料',()=>go(a.id,1,a.indexRevision)))
   }
   if(hasPDF)pane.append(questionBox())
  }
  function status(){
   footer.textContent=join([source.pageLabel&&'物理页 '+physical,doc.status==='partial'&&'该论文仅部分页面可检索',hasPDF&&('SHA-256 '+doc.sha256.slice(0,12)+'…')])
  }
  function consent(action,label){
   const box=text('section','reader-confirm')
   box.append(text('p','',label+' 将使用已配置的云端模型，可能产生费用。'),
    button('确认发送',async()=>{box.remove();if(valid())await action()},'btn primary'),button('取消',()=>box.remove()))
   root.querySelector('.reader-confirm')?.remove()
   if(mode==='chinese'||mode==='parallel')footer.before(box)
   else{pane.prepend(box);pane.scrollTop=0}
  }
  let inquiry=null
  function questionBox(){
   if(inquiry)return inquiry
   const section=text('div','reader-ask'),question=text('textarea','field')
   question.placeholder='提问并核对原文依据';question.maxLength=1200;question.rows=2
   const response=text('div','reader-answer')
   const log=text('select','field'),history=text('div','lit-row'),status=text('small','reader-meta')
   log.setAttribute('aria-label','问答历史')
   let version=0,turns=[]
   function show(reply){
    response.replaceChildren()
    if(reply.question)response.append(text('strong','',reply.question))
    response.append(text('p','',reply.answer||'证据不足，未找到可核实的答案。'))
    for(const c of reply.citations||[])response.append(button('第 '+c.page+' 页 · '+(c.quote||c.text||'查看出处'),()=>jump(c.page),'lit-result'))
   }
   function restore(list){
    turns=list||[];log.replaceChildren()
    turns.forEach((turn,i)=>log.add(new Option('第 '+turn.page+' 页 · '+turn.question.slice(0,48),String(i))))
    log.selectedIndex=turns.length-1;history.hidden=!turns.length
   }
   log.onchange=()=>{const turn=turns[log.selectedIndex];if(turn)show(turn)}
   const clear=button('清除历史',async()=>{
    if(ask.disabled||!confirm('清除当前论文版本的本机问答历史？'))return
    ++version;ask.disabled=clear.disabled=true
    try{
     await call('literatureClearQuestionHistory',{...scope,confirmed:true})
     if(valid()){restore([]);response.replaceChildren();status.textContent=''}
    }finally{ask.disabled=clear.disabled=false}
   })
   history.hidden=true;history.append(log,clear)
   const snapshot=version
   call('literatureQuestionHistory',scope).then(result=>{
    if(!valid()||snapshot!==version)return
    restore(result.turns);if(turns.length)show(turns.at(-1))
   }).catch(()=>{if(valid()&&snapshot===version)status.textContent='未读取到本版本问答历史，请稍后重试。'})
   const ask=button('向本文提问',()=>{
    const prompt=question.value.trim(),selected=quote.slice(0,1000)
    if(!prompt){question.focus();return}
    consent(async()=>{
     if(!valid()||ask.disabled||prompt!==question.value.trim()||selected!==quote.slice(0,1000))return
     ++version;ask.disabled=clear.disabled=true;status.textContent=''
     try{
      const reply=await call('literatureAskReader',{...scope,question:prompt,selected,confirmed:true})
      if(!valid())return
      if(reply.turns)restore(reply.turns)
      show({...reply,question:prompt})
     }finally{ask.disabled=clear.disabled=false}
    },'将发送问题、所选文字和本文检索到的相关片段。')
   })
   const extract=button('提取研究方法',async()=>{
    if(ask.disabled||extract.disabled)return
    const focus=question.value.trim()
    if(focus.length>240){response.textContent='方法提取的关注点请控制在 240 字以内，也可留空。';return}
    extract.disabled=true
    let settings
    try{settings=await call('settingsGet',{})}
    finally{extract.disabled=false}
    if(!valid()||!section.isConnected)return
    if(settings.networkMode!=='cloud'){
     response.textContent='模型离线。提取方法需要先在设置中启用云端模型。'
     return
    }
    response.replaceChildren()
    consent(async()=>{
     if(!section.isConnected||extract.disabled||focus!==question.value.trim()){
      response.textContent='关注点已变更，请重新确认。'
      return
     }
     extract.disabled=ask.disabled=true
     section.setAttribute('aria-busy','true')
     response.textContent='正在核对方法与原文依据…'
     try{
      const result=await call('literatureExtractMethods',{...scope,focus,confirmed:true})
      if(!valid()||!section.isConnected)return
      const items=result.items||[]
      response.replaceChildren(text('p','',items.length?'已存入素材库 · '+items.length+' 条方法，请对照原文核实。':'未找到可核对的方法段落。'))
      for(const item of items){
       const row=button('',()=>jump(item.page),'lit-result')
       row.append(text('strong','',item.title),text('span','',item.summary),text('small','lit-quote','第 '+item.page+' 页 · '+item.quote))
       response.append(row)
      }
     }catch(e){response.textContent=e.message}
     finally{
      section.removeAttribute('aria-busy')
      extract.disabled=ask.disabled=false
     }
    },'将发送输入框中的关注点（可留空）和本文检索到的最多 12 段原文，每段最多 1,150 个字符。提取结果和原文依据会自动存入本机素材库。')
   })
   section.append(history,question,line(ask,extract),status,response);inquiry=section;return section
  }
  async function dual(translate=false){
   if(busy)return
   busy=true
   pane.replaceChildren(text('p','lit-hint',translate?'正在翻译所选页面…':'正在读取已保存的译文…'))
   try{
    const result=await call('literatureReadingPage',{...scope,translate,confirmed:translate})
    if(!valid()||mode!=='dual')return
    edition?.remember(result)
    pane.replaceChildren(meta)
    if(!result.complete&&result.remainingUnits){
     const run=button('翻译下一批',()=>consent(()=>dual(true),'将本页下一批缺少译文的片段发送给模型。'))
     pane.append(line(run,text('small','',result.completed+' / '+result.batches+' 批已译')))
    }
    for(const row of result.rows||[]){
     const unit=text('section','reader-unit')
     for(const [language,phrase] of [['en',row.original],['zh',row.translation]])if(phrase){
      const node=text('p',language==='zh'?'reader-zh':'',phrase)
      if(row.id)node.dataset.unit=row.id
      node.dataset.language=language
      unit.append(node)
     }
     pane.append(unit)
    }
    if(!result.rows?.length)pane.append(body)
    pane.append(questionBox())
   }catch(e){
    if(valid()&&mode==='dual'){details();pane.prepend(text('p','error',e.message))}
   }finally{busy=false}
  }
  function mark(advance){
   const q=savedQuery.trim().toLocaleLowerCase()
   const selector=mode==='chinese'?'.translated-line':'.pdf-text span:not(.markedContent)'
   matches=Array.from(paper.querySelectorAll(selector))
   if(mode==='parallel')matches.push(...pane.querySelectorAll('.translated-line'))
   matches=matches
    .filter(node=>{const match=Boolean(q)&&node.textContent.toLocaleLowerCase().includes(q)
     node.classList.toggle('reader-match',match);node.classList.remove('reader-current');return match})
   if(!q){found.textContent='查找';return}
   if(!matches.length){found.textContent='0 处';return}
   if(advance)hit++
   hit%=matches.length
   matches[hit].classList.add('reader-current')
   found.textContent=(hit+1)+' / '+matches.length
   matches[hit].scrollIntoView({block:'center',inline:'nearest'})
  }
  async function paint(){
   if(!valid()||!pageObj||paper.hidden||paper.clientWidth<60)return
   const version=++draw;cancel()
   const width=Math.max(110,paper.clientWidth-28)*zoom
   const base=pageObj.getViewport({scale:1})
   const vp=pageObj.getViewport({scale:Math.min(width/base.width,6,Math.sqrt(16000000/(base.width*base.height)))})
   const ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(16000000/(vp.width*vp.height)))
   const box=text('div','pdf-view'),canvas=text('canvas'),overlay=text('div','pdf-text')
   box.style.width=vp.width+'px';box.style.height=vp.height+'px'
   box.style.setProperty('--total-scale-factor',String(vp.scale*pageObj.userUnit))
   canvas.width=Math.ceil(vp.width*ratio);canvas.height=Math.ceil(vp.height*ratio)
   box.append(canvas,overlay)
   try {
    const pdf=await engine()
    if(!valid()||version!==draw)return
    task=pageObj.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport:vp,transform:[ratio,0,0,ratio,0,0],annotationMode:pdf.AnnotationMode.DISABLE})
    await task.promise
    if(!valid()||version!==draw)return
    paper.replaceChildren(box)
    layer=new pdf.TextLayer({textContentSource:pageObj.streamTextContent(),container:overlay,viewport:vp})
    await layer.render()
    if(valid()&&version===draw)await edition?.paint(pageObj,box,canvas,vp.scale,()=>version===draw)
    if(!valid()||version!==draw)return
    mark(false)
    const current=slot
    const destination=current.destination
    if(destination?.page===physical){
     current.destination=null
     const [x,y]=vp.convertToViewportPoint(destination.x??pageObj.view[0],destination.y??pageObj.view[3])
     paper.scrollTop=destination.scrollTop??Math.max(0,y-40)
     paper.scrollLeft=destination.scrollLeft??Math.max(0,x-40)
    }
    if(mode!=='chinese')citationButtons({
     page:pageObj,vp,box,doc:await current.pdf,label:t('跳转到本文引用'),
     live:()=>valid()&&current===slot&&version===draw&&box.isConnected,
     failed:()=>toast(t('无法定位本文引用。')),
     navigate:async target=>{
      const from={page:physical,scrollTop:paper.scrollTop,scrollLeft:paper.scrollLeft}
      current.trail.push(from)
      if(current.trail.length>50)current.trail.shift()
      current.destination=target
      try{await jump(target.page)}
      catch(error){current.trail.pop();current.destination=null;throw error}
     }
    }).catch(()=>{}) // A malformed annotation must not prevent reading the page.
   }catch(e){
    if(valid()&&version===draw&&e.name!=='RenderingCancelledException'){
     if(!box.isConnected)paper.replaceChildren(text('p','lit-hint','原版渲染失败，请切换至索引文字。'))
     fail(e)
    }
   }
  }
  function scale(value){
   zoom=Math.max(.5,Math.min(3,value))
   zoomLevel.textContent=zoom===1?'适宽':Math.round(zoom*100)+'%'
   grow.disabled=zoom>=3;shrink.disabled=zoom<=.5;paint().catch(fail)
  }
  if(hasPDF)edition=createEdition({call,scope,valid,button,paper,pane,stage,openPDF:()=>slot?.pdf,
   session:()=>slot,
   redraw:()=>{resetSelection();paint().catch(fail)},fail})
  function view(){
   root.querySelector('.reader-confirm')?.remove()
   edition?.update(mode)
   paper.hidden=mode==='text';pane.hidden=mode==='pdf'||mode==='chinese'
   stage.classList.toggle('split',!pane.hidden&&!paper.hidden)
   find.hidden=found.hidden=zoomBar.hidden=paper.hidden
   if(mode==='dual')dual().catch(fail)
   else if(!pane.hidden&&mode!=='parallel')details()
   if(!paper.hidden)scale(zoom)
  }
  type.onchange=()=>{resetSelection();mode=type.value;view()}
  root.tabIndex=-1
  root.replaceChildren(head,controls,...(edition?[edition.tools]:[]),stage,footer)
  if(!document.querySelector('dialog[open]'))root.focus({preventScroll:true})
  status();view()
  if(!hasPDF)return
  if(!slot){slot={key:key(scope),trail:[]};slot.pdf=loadPDF(call,scope,slot)}
  const opened=slot
  opened.pdf.then(async pdf=>{
   if(!valid())return
   if(doc.pageCount&&pdf.numPages!==doc.pageCount)throw Error('页数与索引不一致，请重新索引')
   total.textContent='/ '+pdf.numPages;number.max=pdf.numPages;next.disabled=physical>=pdf.numPages
   const loaded=await pdf.getPage(physical)
   if(!valid())return
   pageObj=loaded
   resize=new ResizeObserver(()=>{clearTimeout(debounce);debounce=setTimeout(()=>paint().catch(fail),95)})
   resize.observe(paper)
   paper.scrollTop=0
  }).catch(e=>{
   if(!valid())return
   if(slot===opened){slot.closed=true;slot.task?.destroy().catch(()=>{});slot=null}
   paper.replaceChildren(text('p','lit-hint','无法打开原版 PDF。可继续查看已索引文字。'))
   mode='text';type.value=mode;view();fail(e)
  })
 }
 return {open,dispose}
}

// Fixed, locally generated one-page document for the native --ui-smoke path.
// A black rectangle gives the raster check a stable target without font dependencies.
export async function testLocalReader(){
 const pdf=await engine()
 const stream='0 g 8 176 16 16 re f\nBT /F1 12 Tf 20 120 Td (Stable material sample.) Tj ET\n'
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /MediaBox [0 0 320 200] /Contents 4 0 R '+
  '/Annots [<< /Type /Annot /Subtype /Link /Rect [34 110 55 125] /Dest [3 0 R /Fit] /Border [0 0 0] >> '+
  '<< /Type /Annot /Subtype /Link /Rect [88 100 132 120] /A << /S /URI /URI (https://example.org) >> >>] >>',
  '<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
 let content='%PDF-1.4\n',index='xref\n0 6\n0000000000 65535 f \n'
 for(const [i,obj] of objects.entries()){
  index+=String(content.length).padStart(10,'0')+' 00000 n \n'
  content+=(i+1)+' 0 obj\n'+obj+'\nendobj\n'
 }
 content+=index+'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n'+content.length+'\n%%EOF\n'
 const worker=new pdf.PDFWorker()
 let task
 try{
  await worker.promise
  if(!(worker.port instanceof Worker))throw Error('Local PDF worker unavailable')
  task=pdf.getDocument({worker,data:new TextEncoder().encode(content),standardFontDataUrl:new URL('standard_fonts/',assets).href,isEvalSupported:false,enableXfa:false,useWasm:false})
  const doc=await task.promise,page=await doc.getPage(1)
  const canvas=document.createElement('canvas')
  canvas.width=320;canvas.height=200
  const ctx=canvas.getContext('2d',{alpha:false})
  await page.render({canvasContext:ctx,viewport:page.getViewport({scale:1})}).promise
  if(doc.numPages!==1||ctx.getImageData(16,16,1,1).data[0]>10||ctx.getImageData(2,2,1,1).data[0]<245)throw Error('Invalid PDF raster')
 }finally{try{await task?.destroy()}finally{worker.destroy()}}
 await testTranslationViews(content)
}

async function testTranslationViews(content){
 const host=text('div','lit-page'),root=text('section','lit-reader')
 host.style.cssText='position:fixed;top:0;left:0;width:960px;height:560px;visibility:hidden;display:flex'
 root.style.cssText='display:flex;flex-direction:column;width:100%;height:100%'
 host.append(root);document.body.append(host)
 const rows=[{id:'sentence',original:'Stable material sample.',translation:'稳定材料 H2O。',role:'body'}]
 const source={document:{id:'test',projectId:'qa',pageCount:1,sha256:await digest(new TextEncoder().encode(content))},
  page:1,hasPDF:true,indexRevision:'offline'}
 let error,requests=0
 const call=async(method,p)=>{
  if(method==='windows.pdfOpen')return {transfer:'local',length:content.length}
  if(method==='windows.pdfChunk')return {offset:0,base64:btoa(content)}
  if(method==='windows.pdfClose')return {}
  if(method==='literatureReadingPage'&&!p.translate&&!p.prepare){
   requests++
   return {page:1,indexRevision:'offline',rows,complete:true,remainingUnits:0}
  }
  throw Error('Unexpected call in offline PDF test')
 }
 let cited
 const reader=createReader({root,call,toast:value=>{error=Error(value)},go:(id,page)=>{cited=[id,page]}})
 async function waitFor(selector){
  for(let i=0;i<160&&!error;i++){
   const n=root.querySelector(selector)
   if(n)return n
   await new Promise(resolve=>setTimeout(resolve,20))
  }
  throw error||Error('Missing reader control '+selector)
 }
 try{
  reader.open(source)
  const mode=await waitFor('.reader-view')
  await waitFor('.reader-paper .pdf-text span')
  const link=await waitFor('.reader-paper .pdf-jump')
  if(root.querySelectorAll('.pdf-jump').length!==1)throw Error('Unexpected PDF action')
  await link.onclick()
  if(cited?.[0]!=='test'||cited[1]!==1)throw Error('Local citation did not resolve')
  mode.value='parallel';mode.onchange()
  const paired=await waitFor('.translated-pane .translated-line sub')
  const left=root.querySelector('.reader-paper .pdf-view'),right=root.querySelector('.translated-pane .pdf-view')
  if(paired.textContent!=='2'||left.clientWidth!==right.clientWidth||left.querySelector('.translated-line'))throw Error('Unexpected paired page')
  mode.value='chinese';mode.onchange()
  const chinese=await waitFor('.reader-paper .translated-line')
  if(chinese.textContent!==rows[0].translation||chinese.title!==rows[0].original||!root.querySelector('.reader-pane').hidden||
     root.querySelector('.edition-tools select').options.length!==5||requests!==1)throw Error('Wrong Chinese reading view')
  mode.value='pdf';mode.onchange()
  if(!root.querySelector('.edition-tools').hidden)throw Error('Reading toolbar stayed open')
 }finally{reader.dispose();host.remove()}
}

export {engine,loadPDF}
