'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),ambient=path.join(root,'resources/ambient'),ocean=path.join(ambient,'ocean');
function environment({boot=false,width=530,height=490,legend=false}={}){
 let seed=12345,rafID=0;const scheduled=new Map(),observers=[];
 const math=Object.create(Math);math.random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
 const context=new Proxy({},{get:(target,key)=>target[key]??(()=>{}),set:(target,key,value)=>(target[key]=value,true)});
 const element=()=>({style:{setProperty(){}},classList:{toggle(){}},appendChild(){},addEventListener(){},removeEventListener(){}});
 const canvas=()=>({...element(),width:0,height:0,getContext:()=>context,getBoundingClientRect:()=>({width,height,left:0,top:0})});
 const mainCanvas=canvas(),states=element(),document={...element(),hidden:false,documentElement:element(),body:element(),fonts:{load:()=>Promise.resolve([])},getElementById:id=>id==='ocean'?mainCanvas:states,createElement:name=>name==='canvas'?canvas():element()};
 const media={matches:false,addEventListener(){},removeEventListener(){}};
 class Observer{constructor(callback){this.callback=callback;this.disconnected=false;observers.push(this)}observe(){}disconnect(){this.disconnected=true}}
 const sandbox={Math:math,console,document,performance:{now:()=>1000},location:{search:legend?'?legend=1':''},URLSearchParams,ResizeObserver:Observer,IntersectionObserver:Observer,getComputedStyle:()=>({fontFamily:'Menlo, monospace'}),requestAnimationFrame:callback=>{scheduled.set(++rafID,callback);return rafID},cancelAnimationFrame:id=>scheduled.delete(id),__VOLT_OCEAN_TEST__:!boot};
 sandbox.window={...element(),matchMedia:()=>media,devicePixelRatio:1};
 vm.createContext(sandbox);vm.runInContext(fs.readFileSync(path.join(ocean,'ocean.js'),'utf8'),sandbox,{filename:'ocean.js'});
 return {runtime:sandbox.VoltOceanRuntime,sandbox,canvas:mainCanvas,scheduled,observers,media};
}
function simulation(width,height,legend=false){
 const env=environment({width,height}),{World,AsciiRenderer,ProviderOceanAdapter,KINDS}=env.runtime;
 const world=new World(KINDS.map((kind,i)=>({kind,size:[1,.94,1.03,.98,1.06][i]}))),renderer=new AsciiRenderer(env.canvas);
 renderer.resize(width,height,1);world.resize(width,height,renderer.cellWidth,renderer.cellHeight);
 const adapter=new ProviderOceanAdapter(world,renderer,{legend});
 return {...env,world,renderer,adapter};
}
function pose(sh){return {nodes:Array.from(sh.nodes),phase:sh.phase,heading:sh.heading,speed:sh.speed,turn:sh.turn};}

test('grayscale CSS covers both themes and the shared legend while status text stays neutral',()=>{
 const css=fs.readFileSync(path.join(ocean,'ocean.css'),'utf8');
 const light=css.match(/(?:^|\n)canvas\{([^}]+)\}/)?.[1],dark=css.match(/:root\.dark canvas\{([^}]+)\}/)?.[1];
 assert(light&&dark);assert.match(light,/filter:grayscale\(1\) invert\(1\);/);assert.match(dark,/filter:grayscale\(1\);/);
 assert.match(light,/mix-blend-mode:multiply/);assert.match(dark,/mix-blend-mode:screen/);
 assert.equal((css.match(/filter:/g)||[]).length,2,'no legend or alternate-state filter may restore colour');
 for(const selector of [/:root,body\{([^}]+)\}/,/:root\.dark\{([^}]+)\}/]){
  const value=css.match(selector)?.[1].match(/(?:^|;)color:#([\da-f]{6})(?:;|$)/i)?.[1];
  assert(value);assert.equal(value.slice(0,2),value.slice(2,4));assert.equal(value.slice(2,4),value.slice(4,6));
 }
 assert.match(css,/\.bubble\{[^}]*color:inherit/);
});

test('pinned original five modules retain their exact hashes; bundle rebuild is reproducible and local-only',()=>{
 const source=JSON.parse(fs.readFileSync(path.join(ambient,'SOURCE.json'),'utf8'));
 assert.equal(source.commit,'a0074c16a106f0abc665fe9712ca445f8f98ad8e');assert.equal(source.license,'MIT');
 for(const name of ['math','species','world','renderer','engine']){const entry=source.vendoredFiles.find(x=>x.path==='upstream/'+name+'.ts');assert(entry);assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(ambient,entry.path))).digest('hex'),entry.sha256);}
 const before=fs.readFileSync(path.join(ocean,'ocean.js'));const result=spawnSync(process.execPath,['scripts/build-ascii-ocean.mjs'],{cwd:root,encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert.deepEqual(fs.readFileSync(path.join(ocean,'ocean.js')),before);
 const html=fs.readFileSync(path.join(ocean,'index.html'),'utf8');assert(html.includes("connect-src 'none'"));assert(html.includes("frame-src 'none'"));assert(html.includes("default-src 'none'"));assert(!html.includes('type="module"'));assert(!/https?:\/\//.test(html));
 assert(!/\b(fetch|XMLHttpRequest|WebSocket)\s*\(/.test(before.toString()));assert(!/messageHandlers|chrome\.webview|webkit\./.test(before.toString()));assert(before.length<150_000);
 assert(fs.readFileSync(path.join(ambient,'LICENSE.txt'),'utf8').includes('Copyright (c) 2026 drewdi'));
});

test('real upstream world retains live small fish, historical spine, wake field and original renderer',()=>{
 const {world,renderer,adapter}=simulation(800,650);assert(adapter.layoutValid);assert(adapter.validate());assert(world.fish.length>=85);
 const prior=world.fish.map(f=>[f.x,f.y]),frozen=adapter.ordered().map(pose);
 for(let i=0;i<30;i++)world.step(1/60);
 assert.deepEqual(adapter.ordered().map(pose),frozen);assert(world.fish.some((f,i)=>f.x!==prior[i][0]||f.y!==prior[i][1]));
 adapter.configure(Array(5).fill('reachable'));const initial=adapter.ordered().map(pose);
 for(let i=0;i<120;i++){world.step(1/60);assert(adapter.validate(),'rendered glyph envelopes overlapped');if(i%2===0)renderer.render(world,1/30);}
 assert(adapter.ordered().some((sh,i)=>sh.phase!==initial[i].phase));
 assert(adapter.ordered().some(sh=>Math.abs((sh.nodes[0]-sh.nodes[2])*(sh.nodes[36]-sh.nodes[38])-(sh.nodes[1]-sh.nodes[3])*(sh.nodes[37]-sh.nodes[39]))>.1),'historical follow-the-leader spine must bend');
 assert(renderer.energy.some(x=>x>0),'original wake diffusion is active');
});

test('all five initial glyph silhouettes fit independently on narrow, normal and legend layouts',()=>{
 for(const [w,h,legend] of [[530,490,false],[800,650,false],[320,240,false],[560,90,true]]){
  const {adapter}=simulation(w,h,legend);assert(adapter.layoutValid,`layout failed at ${w}x${h}`);assert(adapter.validate(),`initial overlap at ${w}x${h}`);
  assert(adapter.masks.every(mask=>mask.cells.length>0));
 }
});

test('58px legend renders detailed original silhouettes at sevenfold resolution without animation or ecosystem layers',()=>{
 for(const width of [400,560]){
  const {adapter,renderer}=simulation(width*7,58*7,true);assert(adapter.layoutValid);assert(adapter.validate());
  const spans=adapter.masks.map(mask=>{const columns=mask.cells.map(i=>i%renderer.cols);return Math.max(...columns)-Math.min(...columns)+1;});
  assert(spans.every(x=>x>=30),`legend silhouettes too coarse: ${spans}`);
  const env=environment({boot:true,width,height:58,legend:true});
  assert.equal(env.canvas.width,width*7);assert.equal(env.canvas.height,58*7);assert.equal(env.scheduled.size,0);
  const source=fs.readFileSync(path.join(ocean,'adapter.js'),'utf8');
  for(const layer of ['drawFish','drawDots','drawHeat','depositWake'])assert(source.includes(`r.${layer}=()=>{}`));
  env.sandbox.window.voltOcean.dispose();
  console.log(`Legend ${width}x58: five silhouette spans ${spans.join('/')} original glyph columns; static 7x canvas`);
 }
});

test('checking, unreachable and offline sharks freeze exactly; reachable neighbors avoid their complete glyph envelopes and recover',()=>{
 for(const [w,h] of [[530,490],[800,650]]){
  const {world,adapter}=simulation(w,h),states=['reachable','unreachable','reachable','offline','checking'];adapter.configure(states);
  const sharks=adapter.ordered(),frozen=sharks.map(pose),distance=Array(5).fill(0),accepted=Array(5).fill(0);
  for(let frame=0;frame<360;frame++){
   const before=sharks.map(sh=>[sh.nodes[0],sh.nodes[1]]);world.step(1/60);assert(adapter.validate(),`overlap at ${w} frame ${frame}`);
   for(let i=0;i<5;i++){if(states[i]!=='reachable')assert.deepEqual(pose(sharks[i]),frozen[i]);else{const moved=Math.hypot(sharks[i].nodes[0]-before[i][0],sharks[i].nodes[1]-before[i][1]);distance[i]+=moved;if(moved>.001)accepted[i]++;}}
  }
  assert(distance[0]>5&&distance[2]>5,`reachable swimmers failed to travel: ${distance}`);
  adapter.configure(Array(5).fill('reachable'));const resumes=sharks.map(pose);
  for(let frame=0;frame<360;frame++){world.step(1/60);assert(adapter.validate(),`recovery overlap at ${w} frame ${frame}`);}
  for(const i of [1,3,4])assert.notDeepEqual(pose(sharks[i]),resumes[i],`provider ${i} never recovered`);
  adapter.configure(Array(5).fill('offline'));const stopped=sharks.map(pose);for(let i=0;i<60;i++)world.step(1/60);assert.deepEqual(sharks.map(pose),stopped);
  console.log(`Runtime ${w}x${h}: first 6s active travel=${distance.map(x=>x.toFixed(1))}, accepted steps=${accepted}; all glyph envelopes separated`);
 }
});

test('browser API is synchronous, validates states, supports palette/pointer, and releases RAF/observers on pause or disposal',()=>{
 const {sandbox,scheduled,observers}=environment({boot:true}),api=sandbox.window.voltOcean;assert(api);assert.equal(scheduled.size,0);
 assert.equal(api.configure({states:Array(5).fill('reachable'),active:true,dark:true,backgroundColor:'#123456'}),true);assert.equal(scheduled.size,1);assert.equal(sandbox.document.body.style.backgroundColor,'#123456');
 api.configure({states:['invalid'],backgroundColor:'url(https://invalid.test)'});assert.equal(sandbox.document.body.style.backgroundColor,'#123456');assert.equal(scheduled.size,1);
 api.pointer({x:40,y:50,active:true});api.configure({reduced:true});assert.equal(scheduled.size,0);
 api.configure({reduced:false,active:false});assert.equal(scheduled.size,0);api.configure({active:true});assert.equal(scheduled.size,1);
 api.dispose();assert.equal(scheduled.size,0);assert(observers.every(x=>x.disconnected));assert.equal(api.configure({active:true}),false);
 const legend=environment({boot:true,width:560,height:90,legend:true});legend.sandbox.window.voltOcean.configure({states:Array(5).fill('reachable'),active:true,reduced:false});assert.equal(legend.scheduled.size,0);legend.sandbox.window.voltOcean.dispose();
 const tiny=environment({boot:true,width:12,height:12});tiny.sandbox.window.voltOcean.configure({states:Array(5).fill('reachable'),active:true});assert.equal(tiny.scheduled.size,0,'a collapsed viewport cannot animate overlapping glyphs');tiny.sandbox.window.voltOcean.dispose();
});

test('reachable sharks keep swimming through contacts instead of freezing, with fixed unreachable obstacles',()=>{
 for(const [w,h,states] of [[530,490,Array(5).fill('reachable')],[800,650,['reachable','unreachable','reachable','offline','reachable']]]){
  const {world,adapter}=simulation(w,h);adapter.configure(states);
  const sharks=adapter.ordered(),fixed=sharks.map(pose),still=Array(5).fill(0),maxStill=Array(5).fill(0),travel=Array(5).fill(0);
  for(let frame=0;frame<720;frame++){
   const before=sharks.map(sh=>[sh.nodes[0],sh.nodes[1]]);world.step(1/60);
   assert(adapter.validate(),`overlap at ${w} frame ${frame}`);
   for(let i=0;i<5;i++){
    if(states[i]!=='reachable'){assert.deepEqual(pose(sharks[i]),fixed[i]);continue;}
    const d=Math.hypot(sharks[i].nodes[0]-before[i][0],sharks[i].nodes[1]-before[i][1]);travel[i]+=d;
    still[i]=d<.01?still[i]+1:0;maxStill[i]=Math.max(maxStill[i],still[i]);
   }
  }
  console.log(`Continuous ${w}x${h}: travel=${travel.map(x=>x.toFixed(1))}, longest stopped frames=${maxStill}`);
  for(let i=0;i<5;i++)if(states[i]==='reachable'){assert(travel[i]>120,`provider ${i} did not patrol`);assert(maxStill[i]<=15,`provider ${i} froze for ${maxStill[i]/60}s`);}
 }
});

test('one or two reachable providers keep moving among the other frozen silhouettes',()=>{
 for(const active of [[0],[2],[0,2]]){
  const {world,adapter}=simulation(530,490),states=Array.from({length:5},(_,i)=>active.includes(i)?'reachable':'unreachable');adapter.configure(states);
  const sharks=adapter.ordered(),fixed=sharks.map(pose),still=Array(5).fill(0),maxStill=Array(5).fill(0),travel=Array(5).fill(0);
  for(let frame=0;frame<480;frame++){
   const before=sharks.map(sh=>[sh.nodes[0],sh.nodes[1]]);world.step(1/60);
   if(frame%12===0)assert(adapter.validate());
   for(let i=0;i<5;i++)if(active.includes(i)){
    const d=Math.hypot(sharks[i].nodes[0]-before[i][0],sharks[i].nodes[1]-before[i][1]);travel[i]+=d;still[i]=d<.01?still[i]+1:0;maxStill[i]=Math.max(maxStill[i],still[i]);
   }else assert.deepEqual(pose(sharks[i]),fixed[i]);
  }
  console.log(`Isolated active ${active}: travel=${travel.map(x=>x.toFixed(1))}, longest stopped frames=${maxStill}`);
  for(const i of active){assert(travel[i]>80);assert(maxStill[i]<=15,`provider ${i} froze for ${maxStill[i]/60}s`);}
 }
});
