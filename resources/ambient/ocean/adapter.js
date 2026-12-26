// Local host adapter. Upstream World/Renderer/Engine above remain unmodified.
const PROVIDERS=Object.freeze(['deepseek','qwen','openai','anthropic','moonshot']);
const KINDS=Object.freeze(['hammerhead','zebra','classic','tiger','thresher']);
const SIZES=Object.freeze([1,.94,1.03,.98,1.06]);
const VALID_STATES=new Set(['checking','reachable','unreachable','offline']);
function snapshot(sh){return {...sh,nodes:sh.nodes.slice()};}
function restore(sh,old){const nodes=sh.nodes;Object.assign(sh,old);nodes.set(old.nodes);sh.nodes=nodes;}
class ProviderOceanAdapter {
 constructor(world,renderer,{legend=false}={}){
  this.world=world;this.renderer=renderer;this.legend=legend;this.states=Array(5).fill('checking');this.escapeUntil=Array(5).fill(0);this.rejected=Array(5).fill(0);this.escapeAngle=Array(5).fill(0);
  this.originalStepSharks=world.stepSharks.bind(world);this.originalResize=world.resize.bind(world);
  world.stepSharks=dt=>this.stepSharks(dt);
  world.resize=(...args)=>{const changed=args[0]!==world.width||args[1]!==world.height;this.originalResize(...args);if(changed){this.layout();this.onLayout?.();}};
  this.layout();
 }
 ordered(){return KINDS.map(kind=>this.world.sharks.find(sh=>sh.kind===kind));}
 configure(states){if(Array.isArray(states)&&states.length===5&&states.every(x=>VALID_STATES.has(x)))this.states=[...states];}
 mask(sh){
  const r=this.renderer;r.rasterizeSharks([sh],this.world.time);
  const cells=[];let edge=false;
  for(let i=0;i<r.sharkFlag.length;i++)if(r.sharkFlag[i]){
   const x=i%r.cols,y=(i/r.cols)|0;cells.push(i);if(x<1||y<1||x>=r.cols-1||y>=r.rows-1)edge=true;
  }
  return {cells,edge};
 }
 fits(mask,occupied,ownBit=0){return mask.cells.length>0&&mask.cells.every(i=>(occupied[i]&~ownBit)===0);}
 reserve(mask,occupied,bit){
  // Original body blocks and centered mono glyphs fit inside these cell boxes
  // (font size 0.74 cell height). Reserve the actual complete drawn silhouette,
  // not a large enclosing disc that would destroy the original fluid motion.
  for(const i of mask.cells)occupied[i]|=bit;
 }
 layout(){
  const {width:w,height:h}=this.world;if(w<1||h<1)return;
  const sharks=this.ordered();if(sharks.some(x=>!x))throw Error('Provider silhouettes are incomplete');
  const r=this.renderer,n=r.cols*r.rows;this.occupied=new Uint8Array(n);this.masks=Array(5);
  const base=this.legend?Math.min(h*1.55,w/5*.82):Math.min(310,Math.min(w,h)*.5);
  let fit=false;
  for(let attempt=0;attempt<30&&!fit;attempt++){
   this.occupied.fill(0);fit=true;const scale=.91**attempt;
   for(let i=0;i<5;i++){
    const sh=sharks[i];sh.length=base*SIZES[i]*scale;sh.speed=30;sh.turn=0;
    const top=i<3,count=top?3:2,index=top?i:i-3;
    const cx=this.legend?(i+.5)*w/5:(index+.5)*w/count;
    const cy=this.legend?h/2:(top?.25:.75)*h;
    const heading=this.legend?0:(top?Math.PI/2:-Math.PI/2);
    sh.heading=heading;sh.target=null;sh.retargetAt=this.world.time+.2;
    for(let k=0;k<world.SHARK_NODES;k++){const along=sh.length*(.5-k/(world.SHARK_NODES-1));sh.nodes[k*2]=cx+Math.cos(heading)*along;sh.nodes[k*2+1]=cy+Math.sin(heading)*along;}
    const mask=this.mask(sh);if(!this.fits(mask,this.occupied)){fit=false;break;}this.masks[i]=mask;this.reserve(mask,this.occupied,1<<i);
   }
   this.layoutScale=scale;
  }
  if(!fit){this.layoutValid=false;this.masks=sharks.map(sh=>this.mask(sh));}else this.layoutValid=true;
  this.escapeUntil.fill(0);this.rejected.fill(0);
 }
 escape(sh,index,mask){
  const r=this.renderer,bit=1<<index,cw=r.cellWidth,ch=r.cellHeight;
  let best=-Infinity,angle=sh.heading+sh.orbitDir*Math.PI/2;
  for(let k=0;k<16;k++){
   const a=k*Math.PI/8;let clear=0;
   for(let step=1;step<=8;step++){
    const dx=Math.round(Math.cos(a)*step),dy=Math.round(Math.sin(a)*step);
    const good=mask.cells.every(i=>{const x=i%r.cols+dx,y=((i/r.cols)|0)+dy;return x>0&&x<r.cols-1&&y>0&&y<r.rows-1&&(this.occupied[y*r.cols+x]&~bit)===0;});
    if(!good)break;clear=step;
   }
   const score=clear*4+Math.cos(a-sh.heading);if(score>best){best=score;angle=Math.atan2(Math.sin(a)*ch,Math.cos(a)*cw);}
  }
  // Temporary ordinary pursuit target: the original World still computes its
  // own smooth heading, speed and every follow-the-leader spine joint.
  sh.target={x:sh.nodes[0]+Math.cos(angle)*sh.length*2,y:sh.nodes[1]+Math.sin(angle)*sh.length*2,vx:0,vy:0,alive:true};
  sh.hunger=Math.max(.55,sh.hunger);sh.retargetAt=this.world.time+1.0;this.escapeUntil[index]=this.world.time+.7;this.escapeAngle[index]=angle;
 }
 stepSharks(dt){
  if(this.legend||!this.layoutValid)return;
  const sharks=this.ordered(),before=sharks.map(snapshot),all=this.world.sharks;
  this.occupied.fill(0);for(let i=0;i<5;i++)this.reserve(this.masks[i],this.occupied,1<<i);
  // Inactive sharks are never passed to the original updater. Thus they cannot
  // eat, rotate, twitch a fin, advance phase or change any historical joint.
  this.world.sharks=all.filter(sh=>this.states[KINDS.indexOf(sh.kind)]==='reachable');
  try{this.originalStepSharks(dt);}finally{this.world.sharks=all;}
  for(let i=0;i<5;i++){
   if(this.states[i]!=='reachable')continue;
   const sh=sharks[i],candidate=this.mask(sh);
   if(this.fits(candidate,this.occupied,1<<i)){
    this.masks[i]=candidate;this.reserve(candidate,this.occupied,1<<i);this.rejected[i]=0;
   }else{
    // Keep the original steering intent, but do not turn a contact into an
    // outage-looking frozen pose. Translate the historical spine through a
    // free corridor while the original heading turns into it. Every candidate
    // is rasterized before acceptance; unavailable neighbours never move.
    const intent=snapshot(sh);
    restore(sh,before[i]);sh.heading=intent.heading;sh.wander=intent.wander;this.rejected[i]++;
    if(this.world.time>=this.escapeUntil[i]||this.rejected[i]===1)this.escape(sh,i,this.masks[i]);
    const heading=sh.heading,target=sh.target,retargetAt=sh.retargetAt;
    const distance=Math.max(.15,Math.min(1.5,intent.speed*dt));
    const angles=[this.escapeAngle[i],heading,heading+.7,heading-.7,heading+Math.PI/2,heading-Math.PI/2,heading+Math.PI];
    // At a grid corner, the free corridor can be narrower than the ordinary
    // steering samples. Complete the circle before giving up on translation.
    for(let k=0;k<16;k++)angles.push(k*Math.PI/8);
    let accepted=false;
    for(const phase of [intent.phase,before[i].phase]){
     for(const angle of angles){
      restore(sh,before[i]);sh.heading=heading;sh.target=target;sh.retargetAt=retargetAt;sh.wander=intent.wander;sh.phase=phase;
      for(let k=0;k<sh.nodes.length;k+=2){sh.nodes[k]+=Math.cos(angle)*distance;sh.nodes[k+1]+=Math.sin(angle)*distance;}
      const sliding=this.mask(sh);
      if(this.fits(sliding,this.occupied,1<<i)){this.masks[i]=sliding;this.reserve(sliding,this.occupied,1<<i);this.escapeAngle[i]=angle;accepted=true;break;}
     }
     if(accepted)break;
    }
    if(!accepted){restore(sh,before[i]);sh.heading=heading;sh.target=target;sh.retargetAt=retargetAt;sh.wander=intent.wander;}

   }
  }
 }
 validate(){
  const occupied=new Uint8Array(this.occupied.length),masks=this.ordered().map(sh=>this.mask(sh));
  for(let i=0;i<5;i++){if(!this.fits(masks[i],occupied))return false;this.reserve(masks[i],occupied,1<<i);}return true;
 }
}
const Runtime={World:world.World,AsciiRenderer:renderer.AsciiRenderer,OceanEngine:engine.OceanEngine,ProviderOceanAdapter,PROVIDERS,KINDS};
globalThis.VoltOceanRuntime=Runtime;
function bootOcean(){
 const canvas=document.getElementById('ocean');if(!canvas)return;
 const legend=new URLSearchParams(location.search).get('legend')==='1';
 if(legend){
  // Keep the native 58pt legend layout, but give the original rasterizer a
  // seven-times-larger logical canvas. CSS downsamples the completed static
  // illustration: each horizontal shark now spans roughly 30–40+ glyph cells.
  const bounds=canvas.getBoundingClientRect.bind(canvas);
  canvas.getBoundingClientRect=()=>{const r=bounds();return {left:r.left,top:r.top,width:r.width*7,height:r.height*7};};
 }
 const ocean=new engine.OceanEngine(canvas,KINDS.map((kind,i)=>({kind,size:SIZES[i]})));
 cancelAnimationFrame(ocean.raf);ocean.raf=0;
 if(legend){
  // Only the shape specimens belong in the legend. Keep the same upstream
  // shark rasterizer/shading; suppress ecosystem layers and the cell grid.
  const r=ocean.renderer;
  r.paintBackground=()=>{const g=r.bg.getContext('2d');g.setTransform(r.dpr,0,0,r.dpr,0,0);g.fillStyle='#000';g.fillRect(0,0,r.width,r.height);};
  r.paintBackground();
  r.drawFish=()=>{};r.drawDots=()=>{};r.drawHeat=()=>{};r.depositWake=()=>{};
 }
 const adapter=new ProviderOceanAdapter(ocean.world,ocean.renderer,{legend});
 let state={states:Array(5).fill('checking'),dark:false,reduced:false,active:false},disposed=false;
 const nodes=KINDS.map(()=>{const node=document.createElement('span');node.className='bubble';document.getElementById('states').appendChild(node);return node;});
 const draw=ocean.renderer.render.bind(ocean.renderer);
 ocean.renderer.render=(w,dt)=>{
  const all=w.sharks;
  if(!adapter.layoutValid)w.sharks=[];
  try{draw(w,dt);}finally{w.sharks=all;}
  adapter.ordered().forEach((sh,i)=>{const status=state.states[i],node=nodes[i];node.hidden=!adapter.layoutValid||legend||status==='reachable';node.textContent=status==='checking'?'···':status==='offline'?'—':'z Z';node.style.left=(sh.nodes[0]+sh.nodes[38])/2+'px';node.style.top=Math.max(18,Math.min(sh.nodes[1],sh.nodes[39])-sh.length*.12)+'px';});
 };
 const originalSchedule=ocean.schedule.bind(ocean);
 ocean.drawStill=()=>ocean.renderer.render(ocean.world,0);
 ocean.schedule=()=>{cancelAnimationFrame(ocean.raf);ocean.raf=0;if(disposed)return;if(!legend&&adapter.layoutValid&&state.active&&!state.reduced&&state.states.includes('reachable')&&!document.hidden)originalSchedule();else ocean.drawStill();};
 adapter.onLayout=()=>ocean.schedule();
 const visibility=()=>ocean.schedule();document.addEventListener('visibilitychange',visibility);
 window.voltOcean={
  configure(input={}){
   if(disposed)return false;
   const next={...state};
   if(Array.isArray(input.states)&&input.states.length===5&&input.states.every(x=>VALID_STATES.has(x)))next.states=[...input.states];
   for(const key of ['dark','reduced','active'])if(typeof input[key]==='boolean')next[key]=input[key];
   if(typeof input.backgroundColor==='string'&&/^#[0-9a-f]{6}$/i.test(input.backgroundColor))next.backgroundColor=input.backgroundColor;
   state=next;adapter.configure(state.states);
   const background=state.backgroundColor||(state.dark?'#15191f':'#f7f8fa');document.documentElement.classList.toggle('dark',state.dark);document.documentElement.style.backgroundColor=background;document.body.style.backgroundColor=background;document.documentElement.style.setProperty('--ocean-background',background);
   if(!state.active||legend)ocean.world.pointer.active=false;
   ocean.drawStill();ocean.schedule();return true;
  },
  pointer({x=0,y=0,active=false}={}){const p=ocean.world.pointer;p.active=!legend&&state.active&&active===true&&Number.isFinite(x)&&Number.isFinite(y);if(p.active){p.x=x;p.y=y;}},
  dispose(){if(disposed)return;disposed=true;ocean.destroy();document.removeEventListener('visibilitychange',visibility);ocean.world.pointer.active=false;}
 };
 window.voltOcean.configure({active:false,reduced:legend});
 window.addEventListener('pagehide',()=>window.voltOcean.dispose(),{once:true});
}
if(typeof document!=='undefined'&&!globalThis.__VOLT_OCEAN_TEST__)bootOcean();
