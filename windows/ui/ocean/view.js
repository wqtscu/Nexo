import {World,AsciiRenderer,ProviderOceanAdapter,PROVIDERS,KINDS,SIZES,VALID_STATES} from './engine.js'

const names=['DeepSeek','Qwen','GPT','Claude','Kimi']
const shapes=['锤头鲨','斑点长尾鲨','经典鲨','虎纹鲨','细长尾鲨']
const statusLabels={checking:'检测中',offline:'模型离线',reachable:'网络可达',unreachable:'网络不可达'}
const bubbles={checking:'···',offline:'—',reachable:'',unreachable:'z Z'}
const fixedStep=1/60
const nothing=()=>{}

function element(tag,className,text) {
  const node=document.createElement(tag)
  node.className=className
  if(text!==undefined)node.textContent=text
  return node
}

// Use the native renderer's actual per-glyph occupancy tests. No service
// identifier or response text is ever used as HTML or canvas drawing code.
function scene(surface,legend=false){
  const canvas=element('canvas','oc-canvas')
  canvas.setAttribute('aria-hidden','true')
  surface.prepend(canvas)
  const renderer=new AsciiRenderer(canvas)
  renderer.setFontFamily(getComputedStyle(canvas).fontFamily)
  const world=new World(KINDS.map((kind,i)=>({kind,size:SIZES[i]})))
  const adapter=new ProviderOceanAdapter(world,renderer,{legend})
  if(legend){
    renderer.paintBackground=()=>{
      const ctx=renderer.bg.getContext('2d')
      ctx.setTransform(1,0,0,1,0,0)
      ctx.fillStyle='#000'
      ctx.fillRect(0,0,renderer.bg.width,renderer.bg.height)
    }
    renderer.drawFish=renderer.drawDots=renderer.drawHeat=renderer.depositWake=nothing
  }
  const flags=legend?[]:names.map(()=>{
    const flag=element('span','oc-flag')
    flag.hidden=true
    surface.append(flag)
    return flag
  })
  let active=false,disposed=false,frame=0,last=0,elapsed=0
  function draw(dt){
    if(!adapter.layoutValid||disposed)return
    renderer.render(world,dt)
    if(!legend)adapter.ordered().forEach((shark,i)=>{
      const flag=flags[i],value=bubbles[adapter.states[i]]
      if(flag.textContent!==value)flag.textContent=value
      flag.hidden=!value
      if(value){
        flag.style.left=(shark.nodes[0]+shark.nodes[38])/2+'px'
        flag.style.top=Math.max(18,Math.min(shark.nodes[1],shark.nodes[39])-shark.length*.12)+'px'
      }
    })
  }
  function animate(now){
    if(disposed||!active||!surface.isConnected||document.hidden)return
    const dt=Math.min(.1,(now-last)/1000)
    elapsed+=dt
    last=now
    let steps=0
    while(elapsed>=fixedStep&&steps<4){
      world.step(fixedStep)
      elapsed-=fixedStep
      steps++
    }
    if(steps===4)elapsed=0
    draw(dt)
    frame=requestAnimationFrame(animate)
  }
  function schedule(){
    cancelAnimationFrame(frame)
    if(disposed)return
    if(!adapter.layoutValid){
      flags.forEach(node=>node.hidden=true)
      return
    }
    draw(0)
    if(active){
      last=performance.now()
      frame=requestAnimationFrame(animate)
    }else world.pointer.active=false
  }
  function resize(){
    if(disposed)return
    const {width,height}=canvas.getBoundingClientRect()
    if(width<1||height<1)return
    // The fixed-size legend is drawn at a higher logical resolution so that
    // tails and fins retain the same silhouettes as the full scene.
    const scale=legend?7:1
    renderer.resize(width*scale,height*scale,legend?1:Math.min(devicePixelRatio||1,2))
    world.resize(width*scale,height*scale,renderer.cellWidth,renderer.cellHeight)
    schedule()
  }
  const observer=new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  return {
    update(states,motion){
      adapter.configure(states)
      active=!legend&&motion&&states.includes('reachable')
      schedule()
    },
    pointer(event){
      if(!active||!event||event.pointerType==='touch'){world.pointer.active=false;return}
      const r=canvas.getBoundingClientRect()
      world.pointer.x=event.clientX-r.left
      world.pointer.y=event.clientY-r.top
      world.pointer.active=true
    },
    dispose(){
      disposed=true
      cancelAnimationFrame(frame)
      observer.disconnect()
      canvas.remove()
      for(const flag of flags)flag.remove()
    }
  }
}

export function mountLegend(root){
  if(!root)return nothing
  const legend=element('div','oc-legend'),labels=element('div','oc-labels')
  for(let i=0;i<names.length;i++){
    const label=element('span','',names[i])
    label.append(element('small','',shapes[i]))
    labels.append(label)
  }
  legend.append(labels)
  root.append(legend)
  const illustration=scene(legend,true)
  return ()=>{illustration.dispose();legend.remove()}
}

export function mountOcean({root,settings,call}){
  if(!root?.matches('.chatView.fresh')||settings?.preferences?.providerSharksEnabled!==true)return nothing
  const online=settings.networkMode==='cloud'
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const surface=element('div','oc-view')
  surface.setAttribute('aria-hidden','true')
  const status=element('details','oc-status')
  const summary=element('summary','oc-summary')
  summary.title='服务商网络连接'
  const popover=element('div','oc-popover')
  const rows=names.map((name,i)=>{
    const row=element('div','oc-row')
    const value=element('span','oc-value')
    row.append(element('strong','',name),element('span','',shapes[i]),value)
    popover.append(row)
    return value
  })
  const note=element('small','oc-note')
  popover.append(note)
  status.append(summary,popover)
  root.append(surface,status)
  const water=scene(surface)
  let states=names.map(()=>online?'checking':'offline')
  let disposed=false,visible=false,intersects=false,timer=0,generation=0
  function display(){
    const still=reduced.matches||settings.preferences.reduceMotion===true
    const count=states.filter(s=>s==='reachable').length
    const offline=states.every(s=>s==='offline')
    summary.textContent=offline?'模型离线':states.every(s=>s==='checking')?'检测服务连接…':'服务连接 '+count+' / '+names.length
    rows.forEach((node,i)=>node.textContent=statusLabels[states[i]])
    note.textContent=(offline?(settings.literatureOnline?'仅文献联网，未探测模型服务。':'当前为本地模式，未探测模型服务。'):
      '每分钟检查连接，不调用模型。连接状态仅反映网络可达性。')+(still?' 已减少动态效果。':'')
    water.update(states,visible&&!still)
  }
  async function poll(token){
    if(!visible||disposed||!online||token!==generation)return
    let delay=60000
    try{
      const result=await call('providerReachability',{})
      if(disposed||token!==generation)return
      states=PROVIDERS.map(id=>{
        const state=result.providers?.find(row=>row.id===id)?.state
        return VALID_STATES.has(state)?state:'checking'
      })
      if(result.nextCheckAt>0)delay=Math.min(60000,Math.max(1000,result.nextCheckAt-Date.now()))
    }catch{
      if(disposed||token!==generation)return
      states=names.map(()=>'checking')
    }
    display()
    timer=setTimeout(()=>poll(token),delay)
  }
  function sync(){
    if(disposed)return
    const next=intersects&&!document.hidden&&root.isConnected
    if(next===visible)return
    visible=next
    clearTimeout(timer)
    generation++
    display()
    if(visible&&online)poll(generation)
  }
  // The composer can grow to several lines on short screens. Keep its whole
  // rectangle available even while the connection details are expanded.
  const composer=root.querySelector('.composerWrap')
  function place(){
    if(!composer||!status.open||disposed)return
    const space=summary.getBoundingClientRect().top-composer.getBoundingClientRect().bottom-12
    status.classList.toggle('oc-compact',space<224)
    status.classList.toggle('oc-inline',space<83)
    popover.style.maxHeight=space<83?'48px':Math.floor(space)+'px'
  }
  const bounds=new ResizeObserver(place)
  bounds.observe(root)
  if(composer)bounds.observe(composer)
  status.addEventListener('toggle',place)
  const observer=new IntersectionObserver(([entry])=>{intersects=entry.isIntersecting;sync()})
  observer.observe(surface)
  const move=e=>water.pointer(e),leave=()=>water.pointer(null)
  const dismiss=e=>{if(!status.contains(e.target))status.open=false}
  const key=e=>{if(e.key==='Escape'&&status.open){status.open=false;summary.focus({preventScroll:true})}}
  document.addEventListener('visibilitychange',sync)
  document.addEventListener('pointerdown',dismiss)
  status.addEventListener('keydown',key)
  reduced.addEventListener('change',display)
  root.addEventListener('pointermove',move,{passive:true})
  root.addEventListener('pointerleave',leave)
  display()
  return ()=>{
    if(disposed)return
    disposed=true
    generation++
    clearTimeout(timer)
    water.dispose()
    bounds.disconnect()
    status.removeEventListener('toggle',place)
    observer.disconnect()
    document.removeEventListener('visibilitychange',sync)
    document.removeEventListener('pointerdown',dismiss)
    reduced.removeEventListener('change',display)
    status.removeEventListener('keydown',key)
    root.removeEventListener('pointermove',move)
    root.removeEventListener('pointerleave',leave)
    surface.remove()
    status.remove()
  }
}
