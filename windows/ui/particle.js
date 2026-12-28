import {t as uiText} from './locale.js'
import {call} from './shell.js'

function node(tag,cls='',text){
 const n=document.createElement(tag)
 if(cls)n.className=cls
 if(text!==undefined)n.textContent=String(text)
 return n
}
function button(text,fn,cls='pt-link'){
 const b=node('button',cls,text)
 b.type='button'
 b.onclick=fn
 return b
}
const format=n=>String(+n.toPrecision(5))
const diameter=n=>n>=.01&&n<1e5?n.toFixed(2):format(n)
const positive=n=>Number.isFinite(n)&&n>0

// Match the macOS view's six bins, including the right endpoint. Keep the
// source pixel coordinates; display scaling must not alter a measurement.
async function measurement(params){
 const {width:w,height:h,image,nm_per_px:scale,d50_nm:d50,count,particles}=await call('marketParticlePreview',params)
 const fail=()=>{throw Error('颗粒预览数据不完整，请检查原图与测量结果。')}
 if(![w,h].every(n=>Number.isSafeInteger(n)&&n>0)||w*h>24000000||!positive(scale)||!positive(d50)||
    !Array.isArray(particles)||!particles.length||particles.length>10000||particles.length!==count||
    typeof image!=='string'||image.length>11200000)fail()
 let lower=Infinity,upper=0
 const points=particles.map(({x_px:x,y_px:y,diameter_nm:d},i)=>{
  if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>=w||y<0||y>=h||!positive(d)||d/scale>2*Math.hypot(w,h))fail()
  lower=Math.min(lower,d)
  upper=Math.max(upper,d)
  return {x,y,d,i,r:d/(2*scale)}
 })
 const start=upper>lower&&lower>upper/3?Math.floor(lower):0
 const span=upper-start,step=span>12?Math.ceil(span/6):span/6
 if(!positive(step))fail()
 const counts=Array(6).fill(0)
 for(const p of points){
  p.bin=Math.min(5,Math.max(0,Math.floor((p.d-start)/step)))
  counts[p.bin]++
 }
 const img=new Image()
 img.alt='原始显微图'
 img.src='data:image/png;base64,'+image
 await img.decode()
 if(img.naturalWidth!==w||img.naturalHeight!==h)fail()
 return {points,counts,step,start,w,h,scale,d50,img}
}

function render(root,{points,counts,step,start,w,h,scale,d50,img}){
 const top=node('div','pt-top')
 const metric=(label,value)=>{
  const m=node('div','pt-metric')
  m.append(node('span','',label),node('strong','',value))
  return m
 }
 const overlay=node('input')
 overlay.type='checkbox'
 overlay.checked=true
 overlay.setAttribute('role','switch')
 const toggle=node('label','pt-toggle')
 toggle.append(overlay,'等效圆')
 top.append(metric('颗粒数',points.length),metric('D50',diameter(d50)+' nm'),toggle)
 const stage=node('div','pt-stage')
 const frame=node('div','pt-frame')
 frame.style.maxWidth=Math.max(1,Math.round(290*w/h))+'px'
 const canvas=node('canvas')
 const ratio=1600/Math.max(w,h)
 canvas.width=Math.max(1,Math.round(w*ratio))
 canvas.height=Math.max(1,Math.round(h*ratio))
 const ctx=canvas.getContext('2d')
 const readout=node('div','pt-readout')
 readout.hidden=true
 frame.append(img,canvas,readout)
 stage.append(frame)
 const plot=node('div','pt-histogram')
 const range=node('span','pt-range')
 const title=node('div','pt-title')
 title.append(node('strong','',uiText('粒径分布')),range)
 const chart=node('div','pt-bars')
 const axis=node('div','pt-axis')
 for(const n of [0,3,6])axis.append(node('span','',format(start+n*step)))
 const footer=node('div','pt-footer')
 const clear=button(uiText('清除选择'),reset)
 footer.append(node('span','','标定 '+format(scale)+' nm/px'),clear)
 const grid=node('div','pt-grid')
 grid.append(stage,plot)
 plot.append(title,chart,axis,footer)
 let hovered=null,pinned=null,selected=null,browsed=null,page=0
 const size=12
 const label=i=>format(start+i*step)+'–'+format(start+(i+1)*step)+' nm'
 const bars=counts.map((n,i)=>{
  const b=button('',()=>{
   const next=pinned===i?null:i
   overlay.checked=true
   selected=hovered=browsed=null
   pinned=next
   page=0
   updateTable()
   draw()
  },'pt-bin')
  b.title=label(i)+' · '+n+' 颗'
  b.setAttribute('aria-label',b.title)
  const bar=node('span','pt-column')
  bar.style.height=92*n/Math.max(...counts)+'px'
  b.append(node('span','pt-count',n),bar)
  b.onpointerenter=e=>{if(e.pointerType==='mouse'&&overlay.checked){browsed=i;draw()}}
  b.onpointerleave=()=>{browsed=null;draw()}
  chart.append(b)
  return b
 })
 function reset(){
  pinned=selected=hovered=browsed=null
  page=0
  updateTable()
  draw()
 }
 overlay.onchange=reset
 function select(p){
  overlay.checked=true
  pinned=hovered=browsed=null
  selected=p===selected?null:p
  if(selected)page=Math.floor(p.i/size)
  updateTable()
  draw()
 }
 function draw(){
  const current=hovered??(browsed===null?selected:null)
  const bin=current?.bin??browsed??pinned
  range.textContent=bin===null?'nm':label(bin)
  clear.hidden=pinned===null&&selected===null
  for(const [i,b] of bars.entries()){
   b.classList.toggle('pt-faint',bin!==null&&bin!==i)
   b.classList.toggle('pt-active',bin===i)
   b.setAttribute('aria-pressed',String(pinned===i))
  }
  readout.hidden=!current
  readout.textContent=current?'第 '+(current.i+1)+' 颗 · '+diameter(current.d)+' nm':''
  canvas.setAttribute('aria-valuenow',String(current?current.i+1:0))
  canvas.setAttribute('aria-valuetext',current?readout.textContent:'全部颗粒')
  ctx.clearRect(0,0,canvas.width,canvas.height)
  if(!overlay.checked)return
  const unit=canvas.width/360
  function circle(p){
   const x=(p.x+.5)*ratio,y=(p.y+.5)*ratio
   const focus=p===current,match=bin===null||p.bin===bin
   ctx.globalAlpha=match?1:.2
   ctx.beginPath()
   ctx.arc(x,y,p.r*ratio,0,2*Math.PI)
   if(match&&bin!==null){ctx.fillStyle='rgba(40,170,255,.23)';ctx.fill()}
   ctx.strokeStyle=focus?'#fff':'#32b9ff'
   ctx.lineWidth=(focus?2.6:1.4)*unit
   ctx.stroke()
   ctx.beginPath()
   ctx.arc(x,y,1.6*unit,0,2*Math.PI)
   ctx.fillStyle='white'
   ctx.fill()
  }
  for(const p of points)if(p!==current)circle(p)
  if(current)circle(current)
 }
 function hit(e){
  const r=canvas.getBoundingClientRect()
  const x=(e.clientX-r.left)*w/r.width-.5,y=(e.clientY-r.top)*h/r.height-.5
  let best=Infinity,point=null
  for(const p of points){
   const distance=(x-p.x)**2+(y-p.y)**2
   if(distance<best&&distance<=p.r*p.r){best=distance;point=p}
  }
  return point
 }
 canvas.tabIndex=0
 canvas.setAttribute('role','slider')
 canvas.setAttribute('aria-label','按方向键逐颗核对，按 Esc 取消')
 canvas.setAttribute('aria-valuemin','0')
 canvas.setAttribute('aria-valuemax',String(points.length))
 canvas.onpointermove=e=>{
  if(!overlay.checked||e.pointerType!=='mouse')return
  const p=hit(e)
  if(p!==hovered){hovered=p;draw()}
 }
 canvas.onpointerleave=()=>{if(hovered){hovered=null;draw()}}
 canvas.onclick=e=>{if(overlay.checked)select(hit(e))}
 canvas.onkeydown=e=>{
  const p=hovered??selected
  const n={ArrowRight:(p?.i??-1)+1,ArrowUp:(p?.i??-1)+1,ArrowLeft:(p?.i??points.length)-1,
   ArrowDown:(p?.i??points.length)-1,Home:0,End:points.length-1}[e.key]
  if(!Number.isInteger(n))return
  e.preventDefault()
  const target=points[Math.min(points.length-1,Math.max(0,n))]
  if(target!==selected)select(target)
 }
 const details=node('details','pt-details')
 const summary=node('summary')
 const table=node('table')
 const row=node('tr')
 for(const text of ['编号','X (px)','Y (px)','直径 (nm)'])row.append(node('th','',text))
 table.createTHead().append(row)
 const body=table.createTBody()
 const pager=node('div','pt-footer')
 const back=button(uiText('上一页'),()=>{page--;updateTable()})
 const next=button(uiText('下一页'),()=>{page++;updateTable()})
 const number=node('span')
 pager.append(back,number,next)
 details.append(summary,table,pager,node('small','','原图 '+w+' × '+h+' px · 按颗数计算等效圆直径中位数。圆圈表示等效面积。'))
 function updateTable(){
  const subset=pinned===null?points:points.filter(p=>p.bin===pinned)
  summary.textContent='测量明细 · '+subset.length+(pinned===null?' 颗':' 颗 · '+label(pinned))
  body.replaceChildren()
  for(const p of subset.slice(page*size,(page+1)*size)){
   const tr=node('tr')
   if(p===selected)tr.className='pt-current'
   const id=node('td')
   const locate=button('#'+(p.i+1),()=>{select(p);canvas.focus();canvas.scrollIntoView({block:'nearest'})})
   locate.setAttribute('aria-label','定位第 '+(p.i+1)+' 颗')
   id.append(locate)
   tr.append(id,node('td','',format(p.x)),node('td','',format(p.y)),node('td','',format(p.d)))
   body.append(tr)
  }
  const pages=Math.ceil(subset.length/size)
  pager.hidden=pages<=1
  number.textContent=(page+1)+' / '+pages
  back.disabled=page===0
  next.disabled=page+1>=pages
 }
 root.onkeydown=e=>{if(e.key==='Escape'&&(selected||pinned!==null)){e.stopPropagation();reset()}}
 root.replaceChildren(top,grid,details)
 updateTable()
 draw()
}

export function bindParticlePreview(box,params){
 if(box.querySelector('.pt-view'))return
 const previous=box.querySelector('details')
 const root=node('section','pt-view')
 root.setAttribute('aria-label',uiText('颗粒尺寸预览'))
 box.prepend(root)
 async function load(){
  root.setAttribute('aria-busy','true')
  root.replaceChildren(node('small','','正在核对显微图与颗粒测量…'))
  try{
   const data=await measurement(params)
   if(!root.isConnected)return
   render(root,data)
   if(previous){
    previous.open=false
    if(!previous.querySelector('.line')&&!previous.querySelector('small')?.textContent.trim())previous.hidden=true
   }
  }catch(error){
   const info=node('small','','无法载入颗粒预览 · '+error.message)
   root.replaceChildren(info,button(uiText('重试'),load))
  }finally{root.removeAttribute('aria-busy')}
 }
 load()
}
