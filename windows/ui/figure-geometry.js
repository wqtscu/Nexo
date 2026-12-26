// Frames are in millimetres, not screen coordinates. Never alter source aspect
// ratios or pixels. The renderer centres each picture inside its allotted box.
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(v,lo))
export const labelHeight=l=>l.labels?1+l.label_pt*25.4/72:0
export function inside(f,l){
  const w=clamp(f.width_mm,10,l.width_mm),h=clamp(f.height_mm,10+labelHeight(l),l.height_mm)
  return {x_mm:clamp(f.x_mm,0,l.width_mm-w),y_mm:clamp(f.y_mm,0,l.height_mm-h),width_mm:w,height_mm:h}
}
export function grid(l,n){
  const rows=Math.max(1,Math.ceil(n/l.columns))
  const w=(l.width_mm-2*l.margin_mm-(l.columns-1)*l.gap_mm)/l.columns
  const h=(l.height_mm-2*l.margin_mm-(rows-1)*l.gap_mm)/rows
  if(w<10||h<10+labelHeight(l))throw Error('面板空间不足。请增大页面、减少间距或更换列数。')
  return Array.from({length:n},(_,i)=>({
    x_mm:l.margin_mm+(i%l.columns)*(w+l.gap_mm),y_mm:l.margin_mm+Math.floor(i/l.columns)*(h+l.gap_mm),
    width_mm:w,height_mm:h
  }))
}
export function resizePage(l,w,h){
  const sx=w/l.width_mm,sy=h/l.height_mm
  l.width_mm=w
  l.height_mm=h
  l.frames=l.frames.map(f=>inside({x_mm:f.x_mm*sx,y_mm:f.y_mm*sy,width_mm:f.width_mm*sx,height_mm:f.height_mm*sy},l))
}
export function transform(l,active,factor){
  const frames=l.frames.filter((_,i)=>active===-1||i===active)
  if(!frames.length)return
  const x=Math.min(...frames.map(f=>f.x_mm)),y=Math.min(...frames.map(f=>f.y_mm))
  const width=Math.max(...frames.map(f=>f.x_mm+f.width_mm))-x,height=Math.max(...frames.map(f=>f.y_mm+f.height_mm))-y
  const min=Math.max(...frames.flatMap(f=>[10/f.width_mm,(10+labelHeight(l))/f.height_mm]))
  const scale=clamp(factor??1,min,Math.min(400/width,500/height))
  const left=clamp(factor?x+width*(1-scale)/2:(l.width_mm-width)/2,0,400-width*scale)
  const top=clamp(factor?y+height*(1-scale)/2:(l.height_mm-height)/2,0,500-height*scale)
  l.width_mm=Math.min(400,Math.max(l.width_mm,left+width*scale))
  l.height_mm=Math.min(500,Math.max(l.height_mm,top+height*scale))
  for(const f of frames){
    f.x_mm=left+(f.x_mm-x)*scale
    f.y_mm=top+(f.y_mm-y)*scale
    f.width_mm=Math.max(10,f.width_mm*scale)
    f.height_mm=Math.max(10+labelHeight(l),f.height_mm*scale)
  }
}
export function alignPanel(l,index,proposed,scale,resizing,magnet){
  // A resize keeps its top-left anchor, even when dragged past the page.
  const frame=resizing?{...proposed,
    width_mm:Math.min(proposed.width_mm,l.width_mm-proposed.x_mm),
    height_mm:Math.min(proposed.height_mm,l.height_mm-proposed.y_mm)}:proposed
  const f=inside(frame,l),guides=[]
  if(!magnet)return {frame:f,guides}
  const others=l.frames.filter((_,i)=>i!==index)
  const tolerance=Math.min(3,6/Math.max(.05,scale))
  const delta=(pos,size,cross,extent)=>{
    const lo=f[pos],width=f[size],hi=lo+width,max=l[size]
    const anchors=resizing?[hi]:[lo,lo+width/2,hi]
    const targets=[0,l.margin_mm,max/2,max-l.margin_mm,max]
    let best=Infinity,target
    function consider(step,mark){
      if(Math.abs(step)<=tolerance&&Math.abs(step)<Math.abs(best)){best=step;target=mark}
    }
    let left=-Infinity,right=Infinity
    for(const other of others){
      const a=other[pos],b=a+other[size]
      targets.push(a,(a+b)/2,b)
      if(resizing||other[cross]>=f[cross]+f[extent]||other[cross]+other[extent]<=f[cross])continue
      consider(b+l.gap_mm-lo,b+l.gap_mm)
      consider(a-l.gap_mm-hi,a-l.gap_mm)
      if(b<=lo+tolerance)left=Math.max(left,b)
      if(a>=hi-tolerance)right=Math.min(right,a)
    }
    for(const a of anchors)for(const t of targets)consider(t-a,t)
    if(!resizing&&Number.isFinite(left+right)&&right-left>=width){
      const mid=(left+right-width)/2
      consider(mid-lo,mid)
    }
    if(target!==undefined){guides.push({axis:pos,value:target});return best}
    const v=resizing?hi:lo
    return Math.round(v)-v
  }
  const dx=delta('x_mm','width_mm','y_mm','height_mm'),dy=delta('y_mm','height_mm','x_mm','width_mm')
  if(resizing){
    f.width_mm=clamp(f.width_mm+dx,10,l.width_mm-f.x_mm)
    f.height_mm=clamp(f.height_mm+dy,10+labelHeight(l),l.height_mm-f.y_mm)
  }else{
    f.x_mm=Number((f.x_mm+dx).toFixed(9))
    f.y_mm=Number((f.y_mm+dy).toFixed(9))
  }
  return {frame:inside(f,l),guides}
}
