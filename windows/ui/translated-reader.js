import {fontScaleKey,fontSizes,planTranslation,pageGeometry,typography} from './translation-layout.js'
import {t} from './locale.js'

// Avoid blanking a coloured panel or dense graphics behind a text label.
export function protectArtwork(geometry,canvas){
 if(!geometry.items.length)return
 const sx=canvas.width/geometry.width,sy=canvas.height/geometry.height
 const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
 for(const r of geometry.items){
  let white=0,total=0
  for(let y=0;y<5;y++)for(let x=0;x<20;x++){
   const px=Math.floor((r.x+(x+.5)*r.w/20)*sx),py=Math.floor((r.y+(y+.5)*r.h/5)*sy)
   const at=(py*canvas.width+px)*4
   if(data[at]>238&&data[at+1]>238&&data[at+2]>238)white++
   total++
  }
  if(white<total*.52)r.protected=true
 }
}

async function checkBackground(page,geometry){
 if(typeof page.render!=='function')return
 const scale=Math.min(1.5,Math.sqrt(4000000/(geometry.width*geometry.height)))
 const canvas=document.createElement('canvas'),viewport=page.getViewport({scale})
 canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height)
 try{
  await page.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport,annotationMode:0}).promise
  protectArtwork(geometry,canvas)
 }finally{canvas.width=canvas.height=0}
}

export async function readTranslation(call,scope,page,consent,active){
 let previous
 while(active()){
  const translate=!!previous
  const data=await call('literatureReadingPage',{...scope,page,translate,confirmed:translate,
   ...(translate?{expectedModel:consent.model,expectedAccount:consent.account}:{})})
  if(!active())return
  if(data.page!==page||data.indexRevision!==scope.indexRevision)throw Error(t('本页索引已更改。'))
  if(!consent||data.complete||!data.remainingUnits||previous&&data.remainingUnits>=previous.remainingUnits)return data
  previous=data
 }
}

// No model calls occur until an explicit whole-document confirmation and a
// native destination choice. Offline export asks only after finding a fit.
export async function exportEdition({call,pdf,scope,percent,consent,active,progress,signal}){
 let exportId,committed=false
 const cancel=()=>{if(exportId&&!committed)call('windows.pdfEditionCancel',{exportId}).catch(()=>{})}
 signal?.addEventListener('abort',cancel,{once:true})
 const start=async()=>{
  const r=await call('windows.pdfEditionStart',{...scope,percent,confirmed:true})
  if(r.canceled)return false
  exportId=r.exportId
  if(!exportId||r.count!==pdf.numPages)throw Error(t('页数与索引不一致，请重新索引'))
  return active()
 }
 try{
  if(!active()||consent&&!await start())return
  for(let page=1;page<=pdf.numPages;page++){
   if(!active())return
   progress(page,pdf.numPages)
   const data=await readTranslation(call,scope,page,consent,active)
   if(!active())return
   if(!data?.rows?.length)continue
   const original=await pdf.getPage(page)
   const geometry=await pageGeometry(original)
   if(!active()||!planTranslation(geometry,data.rows,percent).blocks.length)continue
   await checkBackground(original,geometry)
   if(!active())return
   if(!planTranslation(geometry,data.rows,percent).blocks.length)continue
   if(!exportId&&!await start())return
   if(!active())return
   await call('windows.pdfEditionPage',{exportId,page,geometry})
  }
  if(!active())return
  if(!exportId)throw Error(t('此文献没有可导出的已缓存译文。请连接模型后翻译。'))
  const result=await call('windows.pdfEditionFinish',{exportId})
  committed=true
  return result
 }finally{
  signal?.removeEventListener('abort',cancel)
  if(exportId&&!committed)await call('windows.pdfEditionCancel',{exportId}).catch(()=>{})
 }
}

function el(tag,cls,label){
 const n=document.createElement(tag)
 if(cls)n.className=cls
 if(label)n.textContent=label
 return n
}
function typeset(node,value){
 for(const run of typography(value)){
  if(run.script)node.append(el(run.script,'',run.text))
  else node.append(document.createTextNode(run.text))
 }
}
const position=(node,rect,scale)=>{
 for(const [name,key] of [['left','x'],['top','y'],['width','w'],['height','h']])node.style[name]=rect[key]*scale+'px'
}

export function paintTranslation(box,plan,scale){
 box.querySelector('.translated-layer')?.remove()
 const layer=el('div','translated-layer')
 layer.lang='zh-Hans'
 const ctx=document.createElement('canvas').getContext('2d')
 for(const block of plan.blocks){
  for(const rect of block.rects){
   const patch=el('div','translated-mask')
   position(patch,rect,scale)
   layer.append(patch)
  }
  let offset=0
  for(const line of block.lines){
   const node=el('div','translated-line')
   node.dataset.language='zh'
   if(block.rows.length===1&&block.rows[0].id){
    node.dataset.unit=block.rows[0].id
    node.dataset.offset=String(offset)
   }
   offset+=line.text.length
   typeset(node,line.text)
   position(node,line,scale)
   const size=line.size*scale
   const weight=line.strong?'600':'400'
   node.style.fontSize=size+'px';node.style.fontWeight=weight
   node.style.lineHeight=line.h*scale+'px'
   ctx.font=weight+' '+size+'px "Microsoft YaHei",sans-serif'
   node.style.transform='scaleX('+Math.min(1,line.w*scale/Math.max(1,ctx.measureText(line.text).width))+')'
   node.title=block.rows.map(row=>row.original).join(' ')
   layer.append(node)
  }
 }
 box.append(layer)
}

export function createEdition({call,scope,valid,button,paper,pane,stage,openPDF,session,redraw,fail}){
 let percent=Number(localStorage.getItem(fontScaleKey))
 if(!fontSizes.includes(percent))percent=100
 let mode='',generation=0,action=0,autoChecked=false,working=false,cache,layout,dialog,controller
 const tools=el('div','lit-row edition-tools')
 tools.hidden=true
 const font=el('select','field')
 font.setAttribute('aria-label',t('译文字号'));font.title=t('译文字号')
 for(const n of fontSizes)font.add(new Option(n+'%',n))
 font.value=String(percent)
 const state=el('span','reader-meta')
 state.setAttribute('role','status')
 const extra=el('details','edition-extra'),summary=el('summary',''),missing=el('div','edition-missing')
 extra.hidden=true;extra.append(summary,missing)
 const translate=button('翻译本页',()=>ask(false))
 const save=button('导出中文 PDF…',()=>ask(true))
 const pause=button('停止自动翻译',()=>{
  if(session())session().readingConsent=null
  pause.hidden=true
  if(working)stop()
 })
 pause.hidden=true
 const cancel=button('取消',()=>{
  if(session())session().readingConsent=null
  pause.hidden=true
  stop();state.textContent=t('已取消')
 })
 function stop(){
  action++;generation++;controller?.abort();setWorking(false);dialog?.close()
 }
 const enabled=()=>mode==='parallel'||mode==='chinese'
 function setWorking(value){
  working=value;cancel.hidden=!value
  font.disabled=translate.disabled=save.disabled=value
 }
 setWorking(false)
 tools.append(font,translate,save,pause,cancel,extra,state)
 function move(from,to){
  if(mode!=='parallel'||!valid())return
  for(const [pos,full,client] of [['scrollTop','scrollHeight','clientHeight'],['scrollLeft','scrollWidth','clientWidth']]){
   const limit=from[full]-from[client]
   if(limit<=0)continue
   const dest=(to[full]-to[client])*from[pos]/limit
   if(Math.abs(to[pos]-dest)>1)to[pos]=dest
  }
 }
 paper.addEventListener('scroll',()=>move(paper,pane),{passive:true})
 pane.addEventListener('scroll',()=>move(pane,paper),{passive:true})
 font.onchange=()=>{
  if(working||!fontSizes.includes(Number(font.value)))return
  percent=Number(font.value);localStorage.setItem(fontScaleKey,String(percent))
  pane.style.setProperty('--translation-size',percent+'%')
  if(enabled())redraw()
 }
 function update(next){
  if(next!==mode){stop();extra.open=false;state.textContent=''}
  mode=next
  if(!enabled()&&session())session().readingConsent=null
  pause.hidden=!enabled()||!session()?.readingConsent
  tools.hidden=!enabled()&&mode!=='dual'
  pane.classList.toggle('translated-pane',mode==='parallel')
  stage.classList.toggle('paired-reader',mode==='parallel')
  stage.classList.toggle('chinese-reader',mode==='chinese')
  pane.style.setProperty('--translation-size',percent+'%')
  save.hidden=mode!=='chinese'
  translate.hidden=extra.hidden=true
  if(mode==='parallel')pane.replaceChildren()
 }
 async function ask(exporting){
  if(working||!enabled()||dialog?.open)return
  const serial=++action,settings=await call('settingsGet')
  if(!valid()||serial!==action)return
  const online=settings.networkMode==='cloud'&&settings.model&&settings.hasApiKey
  if(!online){
   if(exporting)return run(true,null)
   throw Error(t('模型处于本地模式，请先在设置中启用云端模型。'))
  }
  const consent={model:settings.model,account:settings.chatGPT?.activeID||''}
  const box=dialog=el('dialog','lib-dialog edition-confirm')
  const close=()=>box.close()
  const send=button('确认发送',()=>{close();return run(exporting,consent)},'btn primary')
  box.append(el('h2','',t(exporting?'导出中文 PDF…':'翻译本页')),
   el('p','',t(exporting?'另存后将按页发送本文缺失的待译正文。也可以只导出本机已有译文。':'将发送当前物理页尚未翻译的正文。')),
   el('p','reader-meta',consent.model+' · '+t('将使用已配置的云端模型，可能产生费用。')))
  const choices=el('div','lit-row')
  choices.append(button('取消',close))
  if(exporting)choices.append(button('仅导出已缓存译文',()=>{close();return run(true,null)}))
  else choices.append(button('翻译本页及后续阅读页',()=>{
   if(!session()||!valid()||serial!==action)return
   session().readingConsent=consent;pause.hidden=false;autoChecked=true
   close();return run(false,consent)
  }))
  choices.append(send);box.append(choices);document.body.append(box)
  box.addEventListener('close',()=>{box.remove();if(dialog===box)dialog=null},{once:true})
  box.showModal()
 }
 async function run(exporting,consent){
  const serial=++action,active=()=>serial===action&&valid()&&enabled()
  if(!active()||working)return
  setWorking(true);state.textContent=t('正在处理…')
  try{
   if(exporting){
    const pdf=await openPDF()
    if(!active())return
    controller=new AbortController()
    const result=await exportEdition({call,pdf,scope,percent,consent,active,signal:controller.signal,
     progress:(i,n)=>{state.textContent=i+' / '+n}})
    if(active()){
     if(consent){cache=null;redraw()}
     state.textContent=result?t('已导出 · %ld / %ld 页含译文').replace('%ld',result.changed).replace('%ld',result.count):''
    }
   }else{
    const response=await readTranslation(call,scope,scope.page,consent,active)
    if(active()){cache=Promise.resolve(response);state.textContent='';redraw()}
   }
  }catch(e){if(active()){
   if(!exporting&&session()){session().readingConsent=null;pause.hidden=true}
   state.textContent='';fail(e)
  }}
  finally{if(active())setWorking(false)}
 }
 async function paint(page,box,canvas,scale,current){
  if(!enabled())return
  const version=++generation
  const live=()=>valid()&&current()&&version===generation&&enabled()
  try{
   if(!cache)cache=readTranslation(call,scope,scope.page,null,valid)
   layout??=pageGeometry(page)
   const [data,geometry]=await Promise.all([cache,layout])
   if(!live())return
   const currentGeometry={...geometry,items:geometry.items.map(i=>({...i}))}
   if(data.rows.length)protectArtwork(currentGeometry,canvas)
   const plan=planTranslation(currentGeometry,data.rows,percent)
   let target=box
   if(mode==='parallel'){
    target=el('div','pdf-view')
    target.style.width=box.style.width;target.style.height=box.style.height
    const clone=canvas.cloneNode()
    clone.getContext('2d',{alpha:false}).drawImage(canvas,0,0)
    target.append(clone);pane.replaceChildren(target);move(paper,pane)
   }
   paintTranslation(target,plan,scale)
   missing.replaceChildren()
   extra.hidden=!plan.unplaced.length
   summary.textContent=t('未排入原页的译文')+' · '+plan.unplaced.length
   for(const row of plan.unplaced){
    const group=el('section','reader-unit')
    group.append(el('p','',row.original))
    const translation=el('p','reader-zh')
    typeset(translation,row.translation);group.append(translation);missing.append(group)
   }
   translate.hidden=data.complete||!data.remainingUnits
   if(!translate.hidden&&!working&&!autoChecked&&session()?.readingConsent){
    autoChecked=true
    void run(false,session().readingConsent)
   }
   if(!working&&(!state.textContent||state.textContent===t('此页未排入译文，保留原页。'))){
    state.textContent=plan.blocks.length?'':t(data.pageStatus==='needs_ocr'?'此页需要文字识别。':'此页未排入译文，保留原页。')
   }
  }catch(e){
   if(live()){cache=layout=null;state.textContent=t('此页未排入译文，保留原页。');fail(e)}
  }
 }
 function remember(data){cache=Promise.resolve(data)}
 return {tools,update,paint,remember,dispose:stop}
}
