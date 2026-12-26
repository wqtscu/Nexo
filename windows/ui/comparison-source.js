// Read-only evidence over the still-mounted comparison or observation editor.
// No publisher navigation, PDF actions, external links, OCR or model requests.
import {call,esc,button} from './shell.js'
import {loadPDF,engine} from './reader.js'

const normal=s=>String(s||'').normalize('NFKC').replace(/\u00ad/g,'').replace(/-\s*\r?\n\s*/g,'').replace(/\s+/g,'')
const stale='文献或对照表版本已变化，请返回后重新核对'
export function verifySource(v,s,page){
 if(!v.hasPDF||!s.indexRevision||!/^[a-f0-9]{64}$/.test(s.sha256)||v.page!==page||
   v.document?.projectId!==s.projectId||v.document.id!==s.documentId||v.indexRevision!==s.indexRevision||v.document.sha256!==s.sha256)throw Error(stale)
}

// Build ranges across PDF runs and lines, keeping punctuation, case and numbers.
// A visual hit is a locator only, never an automatic scientific verification.
function textIndex(root){
 const runs=[]
 const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
 let str='',node
 while((node=walk.nextNode())&&str.length<500000){
  const raw=node.data
  let token=normal(raw)
  if(!token)continue
  if(token.endsWith('-')&&node.parentElement?.nextElementSibling?.tagName==='BR')token=token.slice(0,-1)
  if(!token)continue
  runs.push({node,start:str.length,end:str.length+token.length})
  str+=token
 }
 function endpoint(pos,end){
  let lo=0,hi=runs.length-1
  while(lo<hi){
   const mid=(lo+hi)>>1
   if(pos<runs[mid].end)hi=mid;else lo=mid+1
  }
  const run=runs[lo]
  let i=0,j=run.start
  for(const c of run.node.data){
   j+=normal(c).length
   if(j>pos)return [run.node,i+(end?c.length:0)]
   i+=c.length
  }
  return [run.node,i]
 }
 return query=>{
  const q=normal(query),matches=[]
  if(!q)return matches
  const numeric=/^[+-]?\d+(?:\.\d+)?$/.test(q)
  for(let i=str.indexOf(q);i>=0&&matches.length<100;i=str.indexOf(q,i+q.length)){
   if(numeric&&(/[\d.]$/.test(str[i-1]||'')||/^\d|^\.\d/.test(str.slice(i+q.length,i+q.length+2))))continue
   const range=new Range()
   range.setStart(...endpoint(i,false));range.setEnd(...endpoint(i+q.length-1,true))
   matches.push(range)
  }
  return matches
 }
}

export async function openComparisonSource({anchor,source:s,comparison,page,caption,query,quote,draft,accept}){
 const parent=anchor.closest('dialog')
 if(!parent?.open||!anchor.isConnected||document.querySelector('.cmp-source[open]'))return
 if(!Number.isSafeInteger(page)||page<1)throw Error('请填写有效的取证页码')
 const dialog=document.createElement('dialog')
 dialog.className='cmp-source'
 dialog.setAttribute('aria-label','核对论文原页')
 dialog.innerHTML='<header>'+button('cmpReturn',draft?'返回编辑':'返回对照','back')+
  '<strong>'+esc(caption)+'</strong><span>物理页 '+page+'</span></header>'+
  '<div class="cmp-source-status" role="status">正在核对论文、页码和来源版本…</div>'
 const get=sel=>dialog.querySelector(sel),status=get('[role=status]')
 const slot={closed:false}
 let task,layer,resize,delay,draw=0
 const valid=()=>!slot.closed&&dialog.open&&parent.open&&parent.contains(anchor)&&parent.isConnected
 const watcher=new MutationObserver(()=>{if(!valid())close()})
 function cancel(){task?.cancel();layer?.cancel();task=layer=null}
 function clear(){CSS.highlights?.delete('cmp-source-hit')}
 function close(){
  if(slot.closed)return
  slot.closed=true
  watcher.disconnect();resize?.disconnect();clearTimeout(delay);cancel();clear()
  slot.task?.destroy().catch(()=>{})
  if(dialog.open)dialog.close()
  dialog.remove()
  if(parent.open&&anchor.isConnected)anchor.focus({preventScroll:true})
 }
 dialog.addEventListener('cancel',e=>{e.preventDefault();close()})
 dialog.addEventListener('close',close)
 get('#cmpReturn').onclick=close
 document.body.append(dialog);dialog.showModal()
 watcher.observe(parent,{childList:true,subtree:true,attributes:true,attributeFilter:['open']})
 const error=e=>{if(valid()){status.textContent=e.message||'未能核验原页';status.classList.add('error')}}
 try{
  const pinned=!!comparison&&page===comparison.savedPage
  const {projectId,documentId,indexRevision,sha256}=s
  const scope={projectId,documentId,indexRevision,sha256,page}
  if(comparison){
   const {savedPage,...request}=comparison
   const ev=await call('researchComparisonEvidence',request)
   if(!valid())return
   if(ev.source.kind!=='literature'||ev.page!==savedPage||
    !['projectId','documentId','sha256','indexRevision','page','excerpt'].every(k=>ev.source[k]===s[k]))throw Error(stale)
   if(pinned)Object.assign(scope,{includeArchived:true,comparison:request})
  }
  const v=await call('literatureSource',{projectId,documentId,indexRevision,page,expectedSha256:sha256,includeArchived:pinned})
  if(!valid())return
  verifySource(v,s,page)
  const indexed=v.pageText||v.rawPageText||''
  const title=s.title||v.document.title||v.document.doi||'未命名文献'
  const details=document.createElement('details')
  details.innerHTML='<summary>'+esc(title)+'</summary><div>'+
   (quote?'<blockquote>'+esc(quote)+'</blockquote>':'')+
   '<small>索引版本 '+esc(indexRevision)+' · SHA-256 '+esc(sha256)+'</small></div>'
  dialog.insertBefore(details,status)
  const controls=document.createElement('div')
  controls.className='cmp-source-tools'
  controls.innerHTML='<input aria-label="页内查找" type="search" placeholder="页内查找" class="field" maxlength="12000">'+
    button('cmpHit','查找')+button('cmpSmall','−')+button('cmpZoom','适宽')+button('cmpLarge','+')+
    button('cmpText','索引文字')+(accept?button('cmpCapture','填入摘录'):'')
  dialog.insertBefore(controls,status)
  const stage=document.createElement('div')
  stage.className='reader-stage'
  stage.innerHTML='<div class="reader-paper" tabindex="0" aria-label="论文原页"></div><article class="reader-pane" tabindex="0" hidden></article>'
  dialog.insertBefore(stage,status)
  const paper=get('.reader-paper'),pane=get('.reader-pane')
  pane.textContent=indexed||'这页没有可检索的文字，请核对原页。'
  const find=get('input'),hit=get('#cmpHit'),toggle=get('#cmpText'),smaller=get('#cmpSmall'),fit=get('#cmpZoom'),larger=get('#cmpLarge')
  const numeric=query&&/^[+-]?\d+(?:\.\d+)?$/.test(query)
  find.value=((numeric?query:quote)||query||'').slice(0,12000).replace(/\s+/g,' ')
  smaller.setAttribute('aria-label','缩小原页');larger.setAttribute('aria-label','放大原页')
  let pdfIndex,indexedIndex,position=0,zoom=1,pg,pdf,selected='',failure=''
  function locate(next=false){
   clear()
   const search=paper.hidden?indexedIndex:pdfIndex
   const result=search?.(find.value)||[]
   position=next&&result.length?(position+1)%result.length:0
   const current=result[position]
   hit.textContent=!find.value?'查找':!current?'无匹配':(position+1)+' / '+result.length+(result.length>=100?'+':'')
   hit.disabled=result.length<2
   if(current){
    if(CSS.highlights)CSS.highlights.set('cmp-source-hit',new Highlight(current))
    const host=paper.hidden?pane:paper,r=current.getBoundingClientRect(),h=host.getBoundingClientRect()
    if(r.top<h.top+10||r.bottom>h.bottom-10)host.scrollTop+=r.top-h.top-host.clientHeight*.4
    if(r.left<h.left||r.right>h.right)host.scrollLeft+=r.left-h.left-25
   }
   if(failure)status.textContent=failure
   else if(search)status.textContent=(paper.hidden?'索引文字':'PDF 原页')+' · '+
    (!find.value?'仅固定页码，请核对原文。':!current?'该页未定位到这段文字，请人工复核。':
     (quote&&normal(find.value)===normal(quote)?'已定位摘录':'已定位查找词，数值与含义仍需核对。'))
  }
  find.oninput=()=>locate()
  find.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();locate(true)}}
  hit.onclick=()=>locate(true)
  const capture=get('#cmpCapture')
  function resetCapture(){if(capture){selected='';capture.disabled=true}}
  if(capture){
   resetCapture()
   capture.title='选取本页一段连续原文，至少 8 个字符，填入后仍需保存观测'
   const grab=()=>{
    resetCapture()
    const sel=getSelection(),host=paper.hidden?pane:paper
    if(!sel||sel.isCollapsed||!host.contains(sel.anchorNode)||!host.contains(sel.focusNode))return
    const text=sel.toString().trim(),q=normal(text)
    if(text.length>12000||q.length<8||![indexed,v.rawPageText].some(x=>normal(x).includes(q))){
     status.textContent='请选择与本页索引一致的连续原文，至少 8 个字符。';return
    }
    selected=text;capture.disabled=false;status.textContent='已选 '+text.length+' 个字符，可填入当前观测的摘录。'
   }
   stage.addEventListener('mouseup',grab);stage.addEventListener('keyup',grab)
   capture.onclick=()=>{if(valid()&&selected){accept(selected);close()}}
  }
  function viewText(){
   clear();resetCapture();paper.hidden=true;pane.hidden=false
   indexedIndex??=textIndex(pane);toggle.textContent='PDF 原页'
   for(const b of [smaller,fit,larger])b.disabled=true
   locate()
  }
  function fallback(e){
   if(!valid())return
   failure='原页不可用 · '+(e.message||'请检查文献版本')
   status.classList.add('error')
   viewText();toggle.disabled=true
  }
  async function paint(){
   if(!valid()||!pg||paper.hidden||paper.clientWidth<60)return
   const run=++draw;cancel();resetCapture()
   const base=pg.getViewport({scale:1}),width=Math.max(80,paper.clientWidth-26)*zoom
   const vp=pg.getViewport({scale:Math.min(width/base.width,6,Math.sqrt(16000000/(base.width*base.height)))})
   const ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(16000000/(vp.width*vp.height)))
   const box=document.createElement('div'),canvas=document.createElement('canvas'),overlay=document.createElement('div')
   box.className='pdf-view';overlay.className='pdf-text'
   box.style.width=vp.width+'px';box.style.height=vp.height+'px'
   box.style.setProperty('--total-scale-factor',String(vp.scale*pg.userUnit))
   canvas.width=Math.ceil(vp.width*ratio);canvas.height=Math.ceil(vp.height*ratio)
   box.append(canvas,overlay)
   try{
    task=pg.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport:vp,transform:[ratio,0,0,ratio,0,0],annotationMode:pdf.AnnotationMode.DISABLE})
    await task.promise
    if(!valid()||run!==draw||paper.hidden)return
    clear();pdfIndex=null;paper.replaceChildren(box)
    layer=new pdf.TextLayer({textContentSource:pg.streamTextContent(),container:overlay,viewport:vp})
    await layer.render()
    if(valid()&&run===draw&&!paper.hidden){pdfIndex=textIndex(overlay);locate()}
   }catch(e){
    if(valid()&&run===draw&&!paper.hidden){
     if(box.isConnected)status.textContent='无法定位文字，请在本页人工核对。'
     else fallback(e)
    }
   }
  }
  function scale(n){
   zoom=Math.max(.5,Math.min(3,n));fit.textContent=zoom===1?'适宽':Math.round(100*zoom)+'%'
   smaller.disabled=zoom<=.5;larger.disabled=zoom>=3;fit.disabled=false
   paint().catch(fallback)
  }
  smaller.onclick=()=>scale(zoom-.25);larger.onclick=()=>scale(zoom+.25);fit.onclick=()=>scale(1)
  toggle.onclick=()=>{
   if(!paper.hidden){draw++;cancel();viewText();return}
   pane.hidden=true;paper.hidden=false;toggle.textContent='索引文字';scale(zoom)
  }
  status.textContent='正在读取本地 PDF 原件…'
  let denied=false
  async function read(method,params){
   if(!valid()&&method!=='windows.pdfClose')throw Error('已退出阅读器')
   try{return await call(method,params)}
   catch(e){denied=true;throw e}
  }
  // Keep controls inert until the byte bridge checks both the table pin and PDF hash.
  controls.inert=true
  try{
   const loaded=await loadPDF(read,scope,slot)
   if(!valid())return
   pdf=await engine();pg=await loaded.getPage(page)
   if(!valid())return
   resize=new ResizeObserver(()=>{clearTimeout(delay);delay=setTimeout(()=>paint().catch(fallback),75)})
   resize.observe(paper)
  }catch(e){
   if(denied||e.message?.includes('校验值')){
    stage.remove();controls.remove();details.remove();error(e)
   }else fallback(e)
  }finally{controls.inert=false}
 }catch(e){error(e)}
}
