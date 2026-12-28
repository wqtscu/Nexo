import {t as uiText} from './locale.js'
import {alignPanel,grid,inside,labelHeight,resizePage,transform} from './figure-geometry.js'

// The shared compositor expects a millimetre page with immutable panel versions.
const keyOf=p=>[p.figure_id||'',p.artifact_id||'',p.dataset_id||''].join(':')
const dimensions=['columns','gap_mm','width_mm','height_mm','margin_mm','label_pt']
export async function mountComposition({modal,header,close,feedback,session,call,change,lock,warn,ui:{el,button,select,check}}){
  const {id}=session
  feedback.textContent='正在读取工作区面板…'
  const {items,draft,baseArtifactId}=await call('compositionEditor',{id})
  if(!modal.open)return
  if(baseArtifactId&&baseArtifactId!==session.artifact.id)throw Error('组图已变化，请重新打开。')
  if(items.length<2&&!baseArtifactId)return warn('请先在本次对话中生成另一张图，或加入显微图片。')
  const {panels,layout}=draft.composition
  const sources=new Map(items.map(o=>[o.key,o])),cache=new Map()
  function caption(item){
    const {figure_id,artifact_id}=item.panel
    if(!figure_id)return item.title+' · 显微图'
    const source=session.figures.find(f=>f.id===figure_id)
    const version=source?.versions?.find(v=>v.id===artifact_id)?.versionNumber
    return item.title+(version?' · v'+version:' · 固定快照')
  }
  const area=el('div','fg-arrange'),workspace=el('div','fg-sheet-wrap'),sheet=el('div','fg-sheet')
  const sidebar=el('div','fg-stack'),settings=el('div','fg-settings'),controls=el('div','fg-row')
  const title=el('input','field'),toolbar=el('div','fg-row fg-arrange-tools'),rows=el('div','fg-panel-list')
  const undo=[],redo=[],initial=JSON.stringify(draft)
  let locked=!!(baseArtifactId&&session.editLocks?.style),active=-1,dragKey='',drag=null,panning=false
  let origin={x:0,y:0}
  const save=button(baseArtifactId?'保存新版本':'生成组图',()=>{
    if(locked||drag)return
    if(!draft.figure_title)return warn('请输入组图标题。')
    if(panels.length<2)return warn('请选择至少两个面板。')
    for(const input of settings.querySelectorAll('input[type=number]')){
      if(!input.value||!input.reportValidity())return warn('请检查页面尺寸与间距。')
    }
    change('saveComposition',{draft,baseArtifactId})
  },'btn primary')
  const discard=el('div','fg-row fg-discard')
  discard.hidden=true
  const stay=button(uiText('继续编辑'),()=>{discard.hidden=true;close.focus()})
  discard.append(el('span','','排版尚未保存。'),stay,button(uiText('放弃修改'),()=>modal.close()))
  function tryClose(e){
    if(initial===JSON.stringify(draft)&&!modal.inert&&!drag)return
    e.stopImmediatePropagation()
    e.preventDefault()
    if(modal.inert||drag)return
    discard.hidden=false
    stay.focus()
  }
  close.addEventListener('click',tryClose,true)
  modal.addEventListener('cancel',tryClose)
  const focus=button(uiText('专注画布'),()=>{
    const focused=modal.classList.toggle('fg-arrange-focus')
    focus.setAttribute('aria-pressed',String(focused))
    focus.textContent=focused?'退出专注':'专注画布'
    sidebar.hidden=focused
    panTo(0,0)
  })
  modal.classList.add('fg-assembly')
  header.insertBefore(focus,close)
  header.insertBefore(save,close)
  workspace.append(sheet)
  area.append(workspace,sidebar)
  const fontNote=el('div','fg-warning','组图标签使用 Arial，中文标签在 PNG 中可能缺字。建议用字母编号，并在图注中说明。')
  function checkFont(){
    fontNote.hidden=!layout.labels||!panels.some(p=>/[\u2e80-\u9fff\uff00-\uffef]/u.test(p.label||''))
  }
  const help=el('div','fg-hint fg-arrange-help','拖动右下角缩放，按 Alt 临时关闭吸附。单击空白处可同时调整全部面板。')
  for(const node of [discard,toolbar,area,fontNote,help])modal.insertBefore(node,feedback)
  feedback.textContent=''
  const labels=check('面板标签',layout.labels),snap=check(uiText('智能吸附'),true)
  const reset=()=>mutate(()=>layout.frames=grid(layout,panels.length))
  const un=button(uiText('撤销'),()=>travel(undo,redo)),re=button(uiText('重做'),()=>travel(redo,undo))
  un.title='撤销排版 · Ctrl+Z'
  re.title='重做排版 · Ctrl+Shift+Z'
  const pan=button('平移',()=>{
    panning=!panning
    pan.setAttribute('aria-pressed',String(panning))
    workspace.classList.toggle('fg-panning',panning)
  },'fg-tab')
  const less=button('−',()=>rescale(1/1.1)),more=button('＋',()=>rescale(1.1))
  less.setAttribute('aria-label',uiText('缩小图片'))
  more.setAttribute('aria-label',uiText('放大图片'))
  const target=el('span','fg-hint')
  const centre=button(uiText('居中'),()=>{
    panTo(0,0)
    if(!locked)rescale()
  },'fg-tab')
  toolbar.append(un,re,snap.label,pan,less,target,more,centre)
  function panTo(x,y){
    origin.x=x;origin.y=y
    sheet.style.transform='translate('+x+'px,'+y+'px)'
  }
  function snapshot(){return {composition:structuredClone(draft.composition),title:draft.figure_title,active}}
  function refresh(){
    un.disabled=locked||!undo.length
    re.disabled=locked||!redo.length
    save.disabled=panels.length<2||locked
    less.disabled=more.disabled=locked||!panels.length
    modal.toggleAttribute('data-unsaved',JSON.stringify(draft)!==initial)
    checkFont()
    discard.hidden=true
  }
  function record(previous){
    if(previous.title===draft.figure_title&&JSON.stringify(previous.composition)===JSON.stringify(draft.composition))return
    undo.push(previous)
    if(undo.length>50)undo.shift()
    redo.length=0
    feedback.textContent=''
    refresh()
  }
  function replace(value){
    for(const key of Object.keys(layout))delete layout[key]
    Object.assign(layout,value.layout)
    panels.splice(0,panels.length,...value.panels)
    if(!layout.frames)layout.frames=grid(layout,panels.length)
  }
  function restore(saved){
    replace(saved.composition)
    draft.figure_title=saved.title
    active=saved.active
    feedback.textContent=''
    redraw()
  }
  function travel(from,to){
    if(locked||drag||!from.length)return
    to.push(snapshot())
    restore(from.pop())
  }
  function mutate(update){
    if(locked||drag)return
    const before=snapshot()
    try{update();record(before);redraw()}
    catch(e){restore(before);warn(e.message)}
  }
  function rescale(factor){mutate(()=>transform(layout,active,factor))}
  function bindText(input,update){
    let before
    input.addEventListener('input',()=>{
      before??=snapshot()
      update(input.value)
      refresh()
    })
    input.addEventListener('change',()=>{
      if(before)record(before)
      before=null
    })
  }
  title.maxLength=80
  title.setAttribute('aria-label','组图标题')
  bindText(title,value=>draft.figure_title=value.trim())
  const presets=select('页面尺寸',[['','自定义纸张'],...[180,240,320].map(w=>[w,w+' × '+(w*.75)+' mm'])],'')
  presets.addEventListener('change',()=>{
    const width=Number(presets.value)
    if(width)mutate(()=>resizePage(layout,width,width*.75))
  })
  sidebar.append(title,presets,settings)
  const inputs={}
  for(const [key,label,min,max] of [['columns','列数',1,4],['gap_mm','间距 (mm)',0,20],
    ['width_mm','页宽 (mm)',60,400],['height_mm','页高 (mm)',50,500],['margin_mm','页边距 (mm)',0,20],['label_pt','字号 (pt)',4,24]]){
    const field=el('label','fg-field'),node=el('input','field')
    inputs[key]=node
    node.type='number';node.step=key==='columns'?1:'any'
    node.min=min;node.max=max
    node.setAttribute('aria-label',label)
    node.addEventListener('change',()=>{
      if(!node.value||!node.reportValidity())return
      mutate(()=>{
        if(key==='width_mm')resizePage(layout,node.valueAsNumber,layout.height_mm)
        else if(key==='height_mm')resizePage(layout,layout.width_mm,node.valueAsNumber)
        else{
          layout[key]=node.valueAsNumber
          if(key==='label_pt')layout.frames=layout.frames.map(f=>inside(f,layout))
          else if(panels.length)layout.frames=grid(layout,panels.length)
        }
      })
    })
    field.append(el('span','',label),node)
    settings.append(field)
  }
  labels.node.addEventListener('change',()=>mutate(()=>{
    layout.labels=labels.node.checked
    layout.frames=layout.frames.map(f=>inside(f,layout))
  }))
  controls.append(labels.label,button('网格排列',reset))
  const gallery=el('details','fg-gallery'),cards=el('div')
  gallery.append(el('summary','',uiText('添加面板')),cards)
  sidebar.append(controls,gallery,rows)
  function preview(item){
    const image=el('img')
    image.alt=caption(item)
    image.draggable=false
    if(!cache.has(item.key))cache.set(item.key,call('windows.figure',{id,panelKey:item.key}))
    cache.get(item.key).then(({base64})=>{if(modal.open&&image.isConnected)image.src='data:image/png;base64,'+base64})
      .catch(()=>{cache.delete(item.key);if(modal.open)warn('无法读取面板预览，请检查源图。')})
    return image
  }
  function add(key,point){
    const item=sources.get(key)
    if(!item||locked)return
    if(panels.length>=12)return warn('每张组图最多包含 12 个面板。')
    mutate(()=>{
      const offset=4+panels.length%3*6
      const frame=inside({x_mm:point?.x??offset,y_mm:point?.y??offset,width_mm:Math.min(78,layout.width_mm-8),height_mm:Math.min(62,layout.height_mm-8)},layout)
      const {figure_id,artifact_id,dataset_id}=item.panel
      panels.push(figure_id?{figure_id,artifact_id}:{dataset_id})
      layout.frames.push(frame)
      active=panels.length-1
    })
  }
  gallery.addEventListener('toggle',()=>{
    if(!gallery.open||cards.childElementCount)return
    for(const item of items){
      const card=button('',()=>add(item.key),'fg-pick')
      card.append(preview(item),el('span','',caption(item)))
      card.title=caption(item)
      card.draggable=true
      card.addEventListener('dragstart',e=>{dragKey=item.key;e.dataTransfer.setData('text/plain','Nexo panel');e.dataTransfer.effectAllowed='copy'})
      card.addEventListener('dragend',()=>dragKey='')
      cards.append(card)
    }
  })
  sheet.addEventListener('dragover',e=>{if(dragKey&&!locked)e.preventDefault()})
  sheet.addEventListener('drop',e=>{
    if(!dragKey||locked)return
    e.preventDefault();e.stopPropagation()
    const rect=sheet.getBoundingClientRect()
    add(dragKey,{x:(e.clientX-rect.left)*layout.width_mm/rect.width,y:(e.clientY-rect.top)*layout.height_mm/rect.height})
    dragKey=''
  })
  const polish=el('details','fg-stack')
  const task=el('textarea','field')
  task.setAttribute('aria-label','AI 排版指令')
  task.maxLength=2000
  task.value='对齐面板和间距，保持相对位置与大小。'
  const confirm=check('同意发送指令、面板标题、标签及布局给当前云端模型',false)
  const arrange=button('生成排版预览',async()=>{
    if(!confirm.node.checked||locked||panels.length<2)return warn('请核对发送范围、选择至少两个面板并解除样式锁。')
    modal.inert=true;feedback.textContent='正在整理布局…'
    try{
      const response=await call('polishComposition',{id,draft,baseArtifactId,confirmed:true,text:task.value.trim()})
      if(!modal.open)return
      mutate(()=>replace(response.draft.composition))
      feedback.textContent=response.message+' 预览尚未保存，可撤销。'
    }catch(e){warn(e.message)}finally{modal.inert=false;confirm.node.checked=false}
  })
  polish.append(el('summary','','AI 整理布局'),task,confirm.label,arrange)
  sidebar.append(polish)
  if(baseArtifactId){
    const styleLock=check('锁定样式',locked)
    styleLock.node.addEventListener('change',()=>{
      const desired=styleLock.node.checked
      styleLock.node.checked=locked
      lock('style',desired,()=>{
        styleLock.node.checked=locked=desired
        redraw()
      })
    })
    header.insertBefore(styleLock.label,save)
  }
  function pick(i){
    active=i
    for(const group of [rows,sheet]){
      Array.from(group.children).forEach((n,j)=>n.setAttribute('aria-current',String(j===active)))
    }
    target.textContent=i<0?'全部面板':'面板 '+(i+1)
  }
  function remove(i){
    if(i<0)return
    mutate(()=>{
      panels.splice(i,1)
      layout.frames.splice(i,1)
      active=Math.min(i,panels.length-1)
    })
  }
  modal.addEventListener('keydown',e=>{
    if(e.isComposing||e.target.closest('input,select,textarea')||modal.inert||drag)return
    const key=e.key.toLowerCase()
    if((e.ctrlKey||e.metaKey)&&(key==='z'||key==='y')){
      e.preventDefault()
      if(e.shiftKey||key==='y')travel(redo,undo)
      else travel(undo,redo)
    }else if(e.key==='Delete'&&active>=0){e.preventDefault();remove(active)}
  })
  function position(node,frame){
    const x=v=>100*v/layout.width_mm+'%',y=v=>100*v/layout.height_mm+'%'
    Object.assign(node.style,{left:x(frame.x_mm),top:y(frame.y_mm),width:x(frame.width_mm),height:y(frame.height_mm)})
  }
  const guides=el('div','fg-guides')
  function clearGuides(){guides.replaceChildren();guides.remove()}
  function showGuides(lines){
    clearGuides()
    for(const {axis,value} of lines){
      const x=axis==='x_mm'
      const guide=el('span',x?'vertical':'horizontal')
      guide.style[x?'left':'top']=100*value/(x?layout.width_mm:layout.height_mm)+'%'
      guides.append(guide)
    }
    if(lines.length)sheet.append(guides)
  }
  workspace.addEventListener('pointerdown',e=>{
    if(e.button!==0||drag)return
    const panel=e.target.closest('.fg-panel')
    if(!panel||panning){
      if(!panning){pick(-1);return}
      drag={id:e.pointerId,pan:true,x:e.clientX,y:e.clientY,origin}
    }else{
      if(locked)return
      const index=Number(panel.dataset.index)
      pick(index)
      const rect=sheet.getBoundingClientRect()
      drag={id:e.pointerId,index,node:panel,before:snapshot(),x:e.clientX,y:e.clientY,w:rect.width,h:rect.height,
        resizing:e.target.classList.contains('fg-resizer')}
    }
    workspace.setPointerCapture(e.pointerId)
  })
  workspace.addEventListener('pointermove',e=>{
    if(drag?.id!==e.pointerId)return
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y
    if(drag.pan)return panTo(drag.origin.x+dx,drag.origin.y+dy)
    const {index,node,resizing}=drag
    const f={...drag.before.composition.layout.frames[index]}
    const x=resizing?'width_mm':'x_mm',y=resizing?'height_mm':'y_mm'
    f[x]+=dx*layout.width_mm/drag.w
    f[y]+=dy*layout.height_mm/drag.h
    const result=alignPanel(layout,index,f,drag.w/layout.width_mm,resizing,snap.node.checked&&!e.altKey)
    layout.frames[index]=result.frame
    position(node,result.frame)
    showGuides(result.guides)
  })
  workspace.addEventListener('pointercancel',()=>{
    if(!drag)return
    if(drag.pan)panTo(drag.origin.x,drag.origin.y)
    else restore(drag.before)
    drag=null
    clearGuides()
  })
  workspace.addEventListener('lostpointercapture',e=>{
    if(drag?.id!==e.pointerId)return
    clearGuides()
    if(!drag.pan)record(drag.before)
    drag=null
  })
  function redraw(){
    clearGuides()
    sheet.replaceChildren()
    rows.replaceChildren()
    sidebar.inert=locked
    sheet.classList.toggle('fg-locked',locked)
    title.value=draft.figure_title
    labels.node.checked=layout.labels
    presets.value=layout.height_mm===layout.width_mm*.75&&[180,240,320].includes(layout.width_mm)?String(layout.width_mm):''
    for(const key of dimensions)inputs[key].value=Number(layout[key].toPrecision(12))
    sheet.style.aspectRatio=layout.width_mm+' / '+layout.height_mm
    sheet.style.maxWidth=(100*layout.width_mm/layout.height_mm)+'cqh'
    sheet.style.setProperty('--fg-font',100*layout.label_pt*25.4/72/layout.width_mm+'cqw')
    sheet.style.setProperty('--fg-label',100*labelHeight(layout)/layout.width_mm+'cqw')
    for(const [i,p] of panels.entries()){
      const item=sources.get(keyOf(p))
      if(!item)throw Error('面板已失效，请重新打开组图。')
      const label=p.label??String.fromCharCode(97+i)
      const node=button('',()=>pick(i),'fg-panel')
      node.dataset.index=i
      node.setAttribute('aria-label','面板 '+(i+1)+' '+caption(item))
      const tag=el('span','fg-tag',label),resize=el('span','fg-resizer')
      tag.hidden=!layout.labels
      node.append(tag,preview(item),resize)
      position(node,layout.frames[i])
      node.addEventListener('keydown',e=>{
        if(locked||drag||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return
        e.preventDefault()
        pick(i)
        const before=snapshot(),step=e.shiftKey?1:.25
        const frame={...layout.frames[i]}
        frame.x_mm+=step*((e.key==='ArrowRight')-(e.key==='ArrowLeft'))
        frame.y_mm+=step*((e.key==='ArrowDown')-(e.key==='ArrowUp'))
        layout.frames[i]=inside(frame,layout)
        position(node,layout.frames[i])
        record(before)
      })
      sheet.append(node)
      const row=el('div','fg-panel-row'),text=el('input','field')
      const move=offset=>mutate(()=>{
        const next=i+offset
        panels.splice(next,0,panels.splice(i,1)[0])
        active=next
      })
      text.maxLength=12
      text.value=label
      text.disabled=!layout.labels
      text.setAttribute('aria-label','标签 '+(i+1))
      bindText(text,value=>tag.textContent=p.label=value)
      text.addEventListener('focus',()=>pick(i))
      const up=button('↑',()=>move(-1),'fg-tab'),down=button('↓',()=>move(1),'fg-tab')
      up.disabled=i===0
      down.disabled=i===panels.length-1
      up.setAttribute('aria-label','前移 '+(i+1));down.setAttribute('aria-label','后移 '+(i+1))
      const drop=button('×',()=>remove(i),'fg-tab')
      drop.setAttribute('aria-label','移除 '+(i+1))
      const name=button(caption(item),()=>pick(i),'fg-panel-name')
      name.title=caption(item)
      row.append(text,name,up,down,drop)
      rows.append(row)
    }
    pick(active)
    refresh()
  }
  redraw()
  if(locked)warn('当前组图的样式已锁定，请先解锁。')
}
