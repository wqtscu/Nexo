import {t as uiText} from './locale.js'
// The backend's contract.cjs remains authoritative when saving. Mirror its compatibility
// checks here to avoid offering impossible links or introducing cycles in the canvas.
const entries=Object.entries, keys=Object.keys
const required=s=>s.required||keys(s.properties||{})
const outputs=wf=>Object.fromEntries(entries(wf.outputs).map(([name,s])=>[name,s.schema]))
const labels={integer:'整数',number:'数值',boolean:'布尔',array:'列表',object:'对象',file:'文件',string:'文本'}
export function typeLabel(s){
 if(!s)return uiText('未解析')
 return (s.items?uiText('列表')+' · '+typeLabel(s.items):s.extensions?.join(' / ')||(Object.hasOwn(labels,s.type)?uiText(labels[s.type]):s.type))+(s.unit?' · '+s.unit:'')
}
export function compatible(s,t){
 if(!s||!t||(s.type!==t.type&&!(s.type==='integer'&&t.type==='number'))||s.nullable&&!t.nullable)return false
 for(const k of ['semantic','unit'])if(t[k]!==undefined&&s[k]!==t[k])return false
 for(const k of ['extensions','choices'])if(t[k]&&(!s[k]||s[k].some(x=>!t[k].includes(x))))return false
 if(t.prefixItems&&(!s.prefixItems||s.prefixItems.length!==t.prefixItems.length||!t.prefixItems.every((a,i)=>compatible(s.prefixItems[i],a))))return false
 if(t.items&&!(s.prefixItems?s.prefixItems.every(x=>compatible(x,t.items)):compatible(s.items,t.items)))return false
 if(t.properties&&(!required(t).every(k=>required(s).includes(k))||entries(t.properties).some(([k,v])=>!compatible(s.properties?.[k],v))))return false
 return true
}
export function graph(wf,references=new Map()){
 const items=new Map()
 const edges=[]
 function add(id,title,ins,outs,bind,node){
  items.set(id,{id,title,ins,outs,bind,node,sinks:keys(ins),sources:keys(outs),after:new Set()})
  for(const [key,value] of entries(bind))if(value.from){
   const [parent,port]=value.from.split('.')
   edges.push({parent,port,id,key})
  }
 }
 add('inputs',uiText('流程输入'),{},wf.inputs,{})
 for(const n of wf.nodes){
  const ref=n.use&&references.get(n.use.digest)
  if(n.use&&!ref)throw Error(uiText('无法解析引用')+' '+n.use.id)
  add(n.id,n.title,ref?ref.inputs:n.inputs,ref?outputs(ref):n.outputs,n.bind,n)
 }
 add('outputs',uiText('流程输出'),outputs(wf),{},Object.fromEntries(entries(wf.outputs).map(([k,v])=>[k,v.bind])))
 const rows=[...items.values()]
 for(const edge of edges)items.get(edge.parent).after.add(edge.id)
 const levels=[]
 // Compute breadth by actual dependencies, not insertion order. All sinks are rightmost.
 const pending=new Set(rows.filter(it=>it.node))
 const inputs=items.get('inputs')
 inputs.depth=0;levels.push([inputs])
 while(pending.size){
  const ready=[...pending].filter(it=>Object.values(it.bind).every(b=>!b.from||items.get(b.from.split('.')[0]).depth!=null))
  if(!ready.length)throw Error(uiText('流程包含循环或找不到来源，无法排列。'))
  for(const it of ready){it.depth=levels.length;pending.delete(it)}
  levels.push(ready)
 }
 items.get('outputs').depth=levels.length;levels.push([items.get('outputs')])
 function reachable(id,seen=new Set()){
  if(!seen.has(id)){seen.add(id);for(const next of items.get(id).after)reachable(next,seen)}
  return seen
 }
 for(const it of rows)it.blocked=reachable(it.id)
 function canConnect(from,id,key){
  const [parent,port]=from.split('.'), target=items.get(id)
  return !!target&&!target.blocked.has(parent)&&compatible(items.get(parent)?.outs[port],target.ins[key])
 }
 function sources(id,key){
  return rows.flatMap(it=>it.sources.map(port=>({from:it.id+'.'+port,label:it.title+' · '+port}))).filter(x=>canConnect(x.from,id,key))
 }
 return {rows,items,levels,edges,canConnect,sources}
}
export function rewire(workflow,g,id,key,binding){
 if(binding.from&&!g.canConnect(binding.from,id,key))throw Error(uiText('无法建立此连接，请检查类型、单位和上下游关系。'))
 if(!g.items.get(id)?.ins[key])throw Error(uiText('输入端口不存在，请重新载入草稿。'))
 const next=structuredClone(workflow)
 if(id==='outputs')next.outputs[key].bind=binding
 else next.nodes.find(n=>n.id===id).bind[key]=binding
 return next
}
export function removeStep(workflow,g,id){
 const it=g.items.get(id)
 if(!it?.node||workflow.nodes.length<=1)throw Error(uiText('至少需要保留一个步骤。'))
 if([...it.after].some(k=>k!=='outputs'))throw Error(uiText('其他步骤仍使用此输出，请先更换它们的输入来源。'))
 const next=structuredClone(workflow)
 next.nodes=next.nodes.filter(n=>n.id!==id)
 for(const [name,v] of entries(next.outputs)){
  if(v.bind.from?.split('.')[0]!==id)continue
  delete next.outputs[name]
  for(const sample of next.examples||[])sample.checks=sample.checks.filter(c=>c.port!==name)
 }
 if(!keys(next.outputs).length)throw Error(uiText('请先把至少一个流程输出连接到其他步骤。'))
 return next
}

export function canvas(g,active,group,zoom,esc){
 const W=176, DX=248, pad=26, line=28, gap=25
 const spans=g.edges.filter(e=>g.items.get(e.id).depth-g.items.get(e.parent).depth>1)
 const top=24+Math.min(spans.length,7)*9
 for(const it of g.rows)it.h=56+line*Math.max(1,it.sources.length,it.sinks.length)
 const heights=g.levels.map(level=>level.reduce((sum,it)=>sum+it.h+gap,-gap))
 const height=Math.max(174,Math.max(...heights)+top+30)
 const width=pad*2+DX*(g.levels.length-1)+W
 g.levels.forEach((level,i)=>{
  let y=Math.round(top+(height-top-26-heights[i])/2)
  for(const it of level){it.x=pad+i*DX;it.y=y;y+=it.h+gap}
 })
 const path=e=>{
  const a=g.items.get(e.parent),b=g.items.get(e.id)
  const x=a.x+W,y=a.y+62+line*a.sources.indexOf(e.port)
  const X=b.x,Y=b.y+62+line*b.sinks.indexOf(e.key)
  const hot=[e.id,e.parent].some(id=>group.has(id)||id===active)
  const lane=top-16-(spans.indexOf(e)%7)*9
  const mid=24+(a.sources.indexOf(e.port)%3)*6
  const d=b.depth===a.depth+1?`M${x} ${y} C${x+40} ${y},${X-40} ${Y},${X} ${Y}`:
   `M${x} ${y} Q${x+mid} ${y} ${x+mid} ${y-14} V${lane+12} Q${x+mid} ${lane} ${x+mid+12} ${lane} H${X-mid-12} Q${X-mid} ${lane} ${X-mid} ${lane+12} V${Y-14} Q${X-mid} ${Y} ${X} ${Y}`
  return `<path class="${hot?'active':''}" d="${d}"><title>${esc(e.parent+'.'+e.port+' → '+e.id+'.'+e.key)}</title></path>`
 }
 const body=g.rows.map(it=>{
  const node=it.node
  const role=!node?(it.id==='inputs'?uiText('输入'):uiText('输出')):node.draftRole?uiText('待定义'):node.use?uiText('引用'):'Python'
  function ports(names,side){
   return `<div class="wf-ports ${side}">`+names.map(name=>{
    const key=it.id+'.'+name
    const isIn=side==='in', spec=(isIn?it.ins:it.outs)[name]
    const hint=(isIn?uiText('输入'):uiText('输出'))+' '+key+' · '+typeLabel(spec)
    return `<button data-${side}="${esc(key)}" ${isIn?'':'draggable="true"'} aria-label="${esc(hint)}" title="${esc(hint)}"><span>${esc(name)}</span></button>`
   }).join('')+'</div>'
  }
  return `<article data-block="${esc(it.id)}" style="left:${it.x}px;top:${it.y}px;height:${it.h}px" class="wf-node ${node?'':'terminal'} ${node?.draftRole?'unfinished':''} ${group.has(it.id)||it.id===active?'picked':''}">
    <button class="wf-cap" data-node="${esc(it.id)}" title="${esc(it.title)}"><strong>${esc(it.title)}</strong><small>${esc(role+(node?' · '+node.id:''))}</small></button>
    <div class="wf-plugs">${ports(it.sinks,'in')}${ports(it.sources,'out')}</div></article>`
 }).join('')
 return `<div class="wf-space" style="width:${Math.ceil(width*zoom)}px;height:${Math.ceil(height*zoom)}px"><div class="wf-grid" style="width:${width}px;height:${height}px;transform:scale(${zoom})">
  <svg class="wf-wires" width="${width}" height="${height}" aria-hidden="true">${g.edges.map(path).join('')}</svg>${body}</div></div>`
}
