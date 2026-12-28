import {t as uiText} from './locale.js'
// Input geometry always refers to the rendered image, with its origin at the top left.
// Only persisted annotations have a bottom-left origin. Selection never alters render data.
const clamp=(v,lo=0,hi=1)=>Math.min(hi,Math.max(lo,v))
const inside=([x,y],[a,b,w,h])=>x>=a&&x<=a+w&&y>=b&&y<=b+h
const box=([x,y],[a,b])=>[Math.min(x,a),Math.min(y,b),Math.abs(x-a),Math.abs(y-b)]
const titles={select:'选择',lasso:'套索',brush:'画笔',sketch:'随手画',label:'标注',pan:'平移'}
const tips={
  select:'点击对象或拖动框选 · Shift 多选 · Alt 点选整组',
  lasso:'拖动围住要选中的对象或数据点。',
  brush:'划过要选择的局部点或线段。',
  sketch:'从起点画向终点。手绘提示仅供对话使用，转换后才会导出。',
  label:'在图中单击放置文字，或拖动已有箭头的端点。',
  pan:'放大后拖动画布，按 0 适应窗口。'
}
function hit(objects,p,width,height,series){
  const distance=(a,b)=>Math.hypot((a[0]-b[0])*width,(a[1]-b[1])*height)
  const contained=objects.filter(o=>o.bounds&&inside(p,o.bounds))
    .sort((a,b)=>a.bounds[2]*a.bounds[3]-b.bounds[2]*b.bounds[3])
  const component=contained.find(o=>['annotation','component','xlabel','ylabel','y2label','title'].includes(o.kind))
  if(component)return component.id
  let near=null,min=9
  const previous=new Map()
  const curves=new Map(objects.filter(o=>o.kind==='curve').map(o=>[o.series,o]))
  let line=null,edge=6
  for(const o of objects){
    if(o.kind!=='point'||!o.position)continue
    const d=distance(o.position,p)
    if(d<min){min=d;near=o}
    const curve=curves.get(o.series)
    const last=previous.get(o.series)
    if(curve?.connected&&last?.index===o.index-1){
      const [x,y]=last.position,dx=o.position[0]-x,dy=o.position[1]-y
      const t=clamp(((p[0]-x)*dx*width**2+(p[1]-y)*dy*height**2)/((dx*width)**2+(dy*height)**2||1))
      const dist=distance(p,[x+dx*t,y+dy*t])
      if(dist<edge){line=curve.id;edge=dist}
    }
    previous.set(o.series,o)
  }
  if(near)return series?curves.get(near.series)?.id||near.id:near.id
  if(line)return line
  return contained.find(o=>o.kind==='legend'||(o.kind==='axes'&&
    Math.min((p[0]-o.bounds[0])*width,(o.bounds[0]+o.bounds[2]-p[0])*width,
      (p[1]-o.bounds[1])*height,(o.bounds[1]+o.bounds[3]-p[1])*height)<7))?.id||null
}
function micrographROI(image,a,b){
  const {xlim:x,ylim:y,bounds:[l,t,w,h]}=image
  const px=([u,v])=>[x[0]+clamp((u-l)/w)*(x[1]-x[0]),y[1]+clamp((v-t)/h)*(y[0]-y[1])]
  const [u,v]=px(a),[r,s]=px(b)
  return [Math.max(0,Math.ceil(Math.min(...x)),Math.floor(Math.min(u,r))),
    Math.max(0,Math.ceil(Math.min(...y)),Math.floor(Math.min(v,s))),
    Math.ceil(Math.max(u,r)),Math.ceil(Math.max(v,s))]
}
function quickOptions(selection){
  if(!selection)return []
  const targets=selection.targets?.filter(o=>selection.kind!=='region'||!['axes','curve'].includes(o.kind))||[selection]
  if(!targets.length)return []
  const allows=(o,key)=>o.editable?.includes(key)||
    (key==='marker_pt'&&['point','points','curve'].includes(o.kind))||
    (key==='line_pt'&&['curve','segments'].includes(o.kind)&&o.connected!==false)||
    (key==='font_pt'&&['annotation','legend'].includes(o.kind))
  return [['marker_pt','点径'],['line_pt','线宽'],['font_pt','字号']].filter(([key])=>targets.every(o=>allows(o,key)))
}

export async function mountCanvas(context){
  const {modal,header,close,feedback,session,name,image,editable,canUndo,call,change,lock,
    work,warn,reflectSelection,ui:{el,button,select,check}}=context
  const {id,artifact,config}=session, artifactId=artifact.id, style=config?.style||{}
  const selectionOnly={id,artifactId,selectionOnly:true}
  const tools=el('div','fg-row fg-modes'),scroll=el('div','fg-scroll')
  const stage=el('div','fg-stage'),graph=el('img'),overlay=document.createElementNS('http://www.w3.org/2000/svg','svg')
  const footer=el('div','fg-inspector'),actions=el('div','fg-row fg-commands'),info=el('div','fg-hint')
  let zoom=1,drag=null,mode='pan',selection=null,objects=[],scene={},annotation=null
  let pointList=[],width=0,height=0,axis=null,hasLegend=false
  const modes=new Map(),annotations=style.annotations||[],shapes=style.shapes||[]
  const less=button('−',()=>resize(zoom-.25)),more=button('＋',()=>resize(zoom+.25))
  const scale=el('span','fg-hint'),fit=button('适应窗口',()=>resize(1))
  less.setAttribute('aria-label','缩小图形')
  more.setAttribute('aria-label','放大图形')
  header.insertBefore(less,close)
  header.insertBefore(scale,close)
  header.insertBefore(more,close)
  header.insertBefore(fit,close)
  const changeMode=next=>{
    mode=next
    if(next!=='label')annotation=null
    for(const [key,node] of modes)node.setAttribute('aria-pressed',String(next===key))
    stage.dataset.tool=mode
    inspector()
    paint()
  }
  const makeMode=key=>{
    const node=button(titles[key],()=>{annotation=null;changeMode(key)},'fg-tab')
    node.title=tips[key]
    modes.set(key,node)
    tools.append(node)
  }
  graph.alt=name
  graph.draggable=false
  graph.src='data:image/png;base64,'+image
  overlay.setAttribute('aria-hidden','true')
  stage.append(graph,overlay)
  scroll.append(stage)
  footer.append(info,actions)
  modal.insertBefore(tools,feedback)
  modal.insertBefore(scroll,feedback)
  modal.insertBefore(footer,feedback)
  info.textContent='正在读取图形对象…'
  function resize(value=zoom){
    zoom=clamp(value,.5,4)
    scale.textContent=Math.round(zoom*100)+'%'
    less.disabled=zoom<=.5
    more.disabled=zoom>=4
    if(!graph.naturalWidth||!scroll.clientWidth||!scroll.clientHeight)return
    const aspect=graph.naturalWidth/graph.naturalHeight
    const centerX=(scroll.scrollLeft+scroll.clientWidth/2)/(width||scroll.clientWidth)
    const centerY=(scroll.scrollTop+scroll.clientHeight/2)/(height||scroll.clientHeight)
    width=Math.floor(Math.min(scroll.clientWidth,scroll.clientHeight*aspect)*zoom)
    height=Math.floor(width/aspect)
    stage.style.width=width+'px'
    stage.style.height=height+'px'
    overlay.setAttribute('viewBox','0 0 '+width+' '+height)
    scroll.scrollLeft=clamp(centerX,0,1)*width-scroll.clientWidth/2
    scroll.scrollTop=clamp(centerY,0,1)*height-scroll.clientHeight/2
    paint()
  }
  const observer=new ResizeObserver(()=>resize())
  observer.observe(scroll)
  graph.addEventListener('load',()=>resize())
  modal.addEventListener('close',()=>observer.disconnect(),{once:true})
  resize()
  function paint(){
    overlay.replaceChildren()
    if(!width||!height)return
    const svg=(tag,attrs,role='')=>{
      const node=document.createElementNS(overlay.namespaceURI,tag)
      for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v))
      if(role)node.setAttribute('class',role)
      overlay.append(node)
      return node
    }
    const ring=([x,y],role)=>svg('circle',{cx:x*width,cy:y*height,r:5},role)
    const rect=([x,y,w,h])=>svg('rect',{x:x*width,y:y*height,width:w*width,height:h*height})
    const path=(pts,closed=false,role='')=>svg(closed?'polygon':'polyline',
      {points:pts.map(([x,y])=>[x*width,y*height].join(',')).join(' ')},role)
    if(annotation){
      if(annotation.start){
        if(annotation.end){path([annotation.start,annotation.end],false,'fg-stroke');ring(annotation.end,'fg-handle')}
        ring(annotation.start,'fg-handle')
        const value=annotation.value
        if(value.text){
          const tx=clamp(annotation.start[0]*width,5,width-5),ty=Math.max(16,annotation.start[1]*height-9)
          const px=(value.font_pt||style.font_pt||9)*25.4/72*width/(style.width_mm||90)
          const text=svg('text',{x:tx,y:ty,'font-size':clamp(px,11,72),'text-anchor':tx>width*.7?'end':'start',
            fill:/^#[0-9a-f]{6}$/i.test(value.color)?value.color:'#333333',stroke:'#fff','stroke-width':3,'paint-order':'stroke'})
          text.textContent=value.text
        }
      }
    }else if(selection){
      if(selection.kind==='sketch')for(const stroke of selection.strokes)path(stroke,false,'fg-stroke')
      else if(selection.stroke)path(selection.stroke.points,selection.stroke.closed)
      else if(selection.bounds)rect(selection.bounds)
      const chosen=selection.targets||[selection]
      for(const target of chosen){
        if(target.position)ring(target.position)
        else if(target.bounds&&selection.kind==='multi')rect(target.bounds)
      }
      const series=new Map()
      for(const o of chosen){
        if(o.kind==='points')series.set(o.series,o.all?true:new Set(o.point_indices))
        else if(o.kind==='curve'&&selection.kind!=='region')series.set(o.series,true)
      }
      // Render sampled highlights as one path, avoiding thousands of SVG nodes.
      const marked=pointList.filter(o=>series.get(o.series)===true||series.get(o.series)?.has(o.index))
      if(marked.length)svg('path',{d:marked.map(({position:[x,y]})=>'M'+x*width+','+y*height+'m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0').join('')})
    }
    if(drag?.points&&!drag.handle){
      if(mode==='select')rect(box(drag.points[0],drag.points.at(-1)))
      else if(['sketch','brush','lasso'].includes(mode))path(drag.points,mode==='lasso',mode==='sketch'?'fg-stroke':'')
    }
  }
  function choose(params){
    return work('正在识别选区…',async()=>{
      const result=await call('selectObject',{...selectionOnly,...params})
      if(result.artifactId!==artifactId)throw Error('图形已变化，请重新打开画布。')
      selection=result.selection
      reflectSelection(selection)
      if(!modal.open)return
      inspector()
      paint()
    })
  }
  function editAnnotation(kind,index,point){
    const value=point?{coordinate:'figure',text:'',color:'#333333',font_pt:9}:structuredClone(style[kind][index])
    const movable=kind==='annotations'&&value.coordinate==='figure'&&Number.isFinite(value.x)&&Number.isFinite(value.y)
    annotation={kind,index,value,start:point||(movable?[value.x,1-value.y]:null),
      end:movable&&value.arrow_to?[value.arrow_to[0],1-value.arrow_to[1]]:null}
    changeMode('label')
  }
  function annotationEditor(){
    const draft=annotation,{kind,index,value}=draft
    const isText=kind==='annotations',isNew=index===null
    function field(type,title,key,initial,min,max){
      const node=el('input','field')
      node.type=type
      node.setAttribute('aria-label',title)
      node.title=title
      node.value=initial
      if(type==='number'){
        node.min=min;node.max=max;node.step='any'
        actions.append(el('span','fg-hint',title))
      }
      if(type==='text'){node.placeholder=title;node.maxLength=200}
      node.addEventListener('input',()=>{value[key]=type==='number'?node.valueAsNumber:node.value;paint()})
      actions.append(node)
      return node
    }
    const apply=remove=>{
      const entries=structuredClone(style[kind]||[])
      if(remove)entries.splice(index,1)
      else{
        for(const input of actions.querySelectorAll('input[type="number"]')){
          if(!input.value||!input.reportValidity())return warn(input.title+'超出允许范围。')
        }
        if(isText&&!value.arrow_to&&!value.text.trim())return warn('请输入标注文字。')
        if(draft.start){value.x=draft.start[0];value.y=1-draft.start[1]}
        if(draft.end)value.arrow_to=[draft.end[0],1-draft.end[1]]
        if(isNew)entries.push(value)
        else entries[index]=value
      }
      const patch={[kind]:entries}
      if(!style.margins&&axis){
        const [l,t,w,h]=axis.bounds
        patch.margins=[l,l+w,1-t-h,1-t].map(v=>clamp(v))
      }
      change('editConfig',{patch:{style:patch}})
    }
    info.textContent=draft.end?'拖动蓝色端点调整箭头。文字可留空。':draft.start?'拖动蓝点调整文字位置。':'保留原标注所绑定的坐标与数据。'
    if(isText){
      const text=field('text','标注文字','text',value.text||'')
      if(isNew)text.focus()
      field('number','字号 (pt)','font_pt',value.font_pt||style.font_pt||9,5,36)
    }
    field('color','标注颜色','color',/^#[0-9a-f]{6}$/i.test(value.color)?value.color:'#333333')
    if(!isText||value.arrow_to)field('number','线宽 (pt)','line_pt',value.line_pt??1.3,.1,8)
    actions.append(button(uiText('取消'),()=>changeMode('select')))
    if(!isNew)actions.append(button('删除标注',()=>apply(true)))
    actions.append(button('保存标注',()=>apply(false),'btn primary'))
  }
  function inspector(){
    actions.replaceChildren()
    info.textContent=scene.note||tips[mode]
    if(annotation)return annotationEditor()
    const locked=session.editLocks?.style
    if(!selection)return
    if(mode==='label')return
    actions.append(el('strong','',selection.label||'已选择对象'))
    if(selection.scope_options?.length>1){
      const node=select('修改范围',selection.scope_options.map(o=>[o.id,o.label]),selection.scope_mode||'local')
      node.addEventListener('change',()=>{const scope=node.value;node.value=selection.scope_mode;choose({scope})})
      actions.append(node)
    }
    if(locked)info.textContent='样式已锁定，仍可选择对象和保留手绘提示。'
    else if(selection.kind==='sketch'&&axis&&editable){
      const choices=[['arrow','箭头'],['line','直线'],['ellipse','椭圆'],['freehand','保留笔迹']]
      if(hasLegend)choices.push(['move_legend','移动图例到此处'])
      const action=select('转换方式',choices,'arrow')
      actions.append(action,button('应用到图形',()=>change('applySketch',{artifactId,action:action.value}),'btn primary'))
    }else if(editable||config.plot_type==='custom'){
      const options=quickOptions(selection)
      if(options.length){
        const key=select('快捷调整',options,options[0][0]),value=el('input','field')
        value.type='number';value.step='any'
        value.setAttribute('aria-label','数值 (pt)')
        const sync=()=>{
          const line=key.value==='line_pt'
          value.min=line ? .1 : 5
          value.max=line?8:36
          value.value=selection.current_style?.[key.value]??style[key.value]??(line?1:9)
        }
        sync()
        key.addEventListener('change',sync)
        actions.append(key,value,el('span','fg-hint','pt'),button('应用',()=>{
          if(!value.value||!value.reportValidity())return warn('请输入 '+value.min+' 至 '+value.max+' 之间的数值。')
          change('quickEdit',{artifactId,key:key.value,value:value.valueAsNumber})
        },'btn primary'))
      }
    }
    actions.append(button(uiText('清除选择'),()=>choose({objectId:null}),'fg-tab'))
  }
  function toolsForScene(){
    tools.replaceChildren()
    modes.clear()
    if(objects.length){
      for(const key of ['select','lasso','brush','sketch'])makeMode(key)
      if(editable&&axis&&!session.editLocks?.style){
        makeMode('label')
        if(annotations.length||shapes.length){
          const choices=[['','管理标注']]
          annotations.forEach((o,i)=>choices.push(['annotations:'+i,(o.arrow_to?'箭头 ':'文字 ')+(i+1)+' '+(o.text||'').slice(0,25)]))
          shapes.forEach((o,i)=>choices.push(['shapes:'+i,(({ellipse:'椭圆',line:'直线',path:'笔迹'})[o.type]||'形状')+' '+(i+1)]))
          const picker=select('管理标注',choices,'')
          picker.addEventListener('change',()=>{
            if(!picker.value)return
            const [kind,index]=picker.value.split(':')
            picker.value=''
            editAnnotation(kind,Number(index))
          })
          tools.append(picker)
        }
      }
    }
    makeMode('pan')
    if(canUndo)tools.append(button('撤销修改',()=>change('undoEdit',{artifactId}),'fg-tab'))
    if(objects.length){
      const {node,label}=check('锁定样式',session.editLocks?.style)
      node.addEventListener('change',()=>{
        const next=node.checked
        node.checked=!next
        lock('style',next,()=>{toolsForScene();changeMode(mode==='label'?'select':mode)})
      })
      tools.append(label)
    }
  }
  function position(e){
    const r=stage.getBoundingClientRect()
    return [clamp((e.clientX-r.left)/r.width),clamp((e.clientY-r.top)/r.height)]
  }
  const distance=(a,b)=>Math.hypot((a[0]-b[0])*width,(a[1]-b[1])*height)
  stage.addEventListener('pointerdown',e=>{
    if(drag||e.button!==0||modal.inert)return
    const p=position(e)
    stage.setPointerCapture(e.pointerId)
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:scroll.scrollLeft,top:scroll.scrollTop}
    if(mode==='pan')return
    drag.points=[p]
    if(mode==='label'&&annotation){
      drag.handle=['start','end'].find(key=>annotation[key]&&distance(p,annotation[key])<14)
      if(drag.handle)drag.origin=annotation[drag.handle]
    }
    if(mode==='select')drag.region=objects.find(o=>o.kind==='image'&&o.xlim&&o.ylim&&o.bounds&&inside(p,o.bounds))
  })
  function move(e){
    if(!drag||drag.id!==e.pointerId)return
    if(mode==='pan'){
      scroll.scrollLeft=drag.left+drag.x-e.clientX
      scroll.scrollTop=drag.top+drag.y-e.clientY
      return
    }
    const p=position(e),pts=drag.points
    if(!pts)return
    if(drag.handle){annotation[drag.handle]=p;paint();return}
    if(distance(p,pts.at(-1))<1.5)return
    pts.push(p)
    if(pts.length>512)drag.points=pts.filter((_,i)=>i%2===0)
    paint()
  }
  stage.addEventListener('pointermove',move)
  stage.addEventListener('lostpointercapture',e=>{
    if(drag?.id!==e.pointerId)return
    if(drag.handle&&annotation)annotation[drag.handle]=drag.origin
    drag=null
    paint()
  })
  stage.addEventListener('pointerup',e=>{
    if(drag?.id!==e.pointerId)return
    move(e)
    const {points,region,handle}=drag
    drag=null
    paint()
    if(!points||handle)return
    const a=points[0],b=points.at(-1)
    if(mode==='label'){
      if(!annotation)editAnnotation('annotations',null,a)
      return
    }
    if(mode==='sketch')return choose({sketch:{points}})
    if(mode==='lasso'||mode==='brush'){
      return choose({stroke:{points,closed:mode==='lasso',tolerance:[Math.min(.05,7/width),Math.min(.05,7/height)]}})
    }
    if(distance(a,b)<4){
      const objectId=hit(objects,a,width,height,e.altKey)
      return choose({objectId,additive:e.shiftKey||e.ctrlKey||e.metaKey})
    }
    if(region)return choose({objectId:region.id,roi:micrographROI(region,a,b)})
    return choose({region:box(a,b)})
  })
  modal.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||drag||modal.inert||e.target.matches('input,select,textarea'))return
    const key=e.key.toLowerCase(),tool=({v:'select',l:'lasso',b:'brush',p:'sketch',h:'pan'})[key]
    if(modes.has(tool))changeMode(tool)
    else if(['=','+','-','0'].includes(key))resize(key==='0'?1:zoom+(key==='-'?-.25:.25))
    else return
    e.preventDefault()
  })
  scene=await call('workbenchState',{id})
  if(!modal.open)return
  if(scene.artifactId!==artifactId)throw Error('图形已变化，请重新打开画布。')
  session.editLocks={...scene.locks}
  objects=scene.objects||[]
  pointList=objects.filter(o=>o.kind==='point'&&o.position)
  axis=objects.find(o=>o.id==='axes:0')
  hasLegend=objects.some(o=>o.kind==='legend')
  selection=scene.selection
  reflectSelection(selection)
  toolsForScene()
  changeMode(objects.length?'select':'pan')
}
