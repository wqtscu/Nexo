import {t as uiText} from './locale.js'
// XRD context and the table preview deliberately share the same inspector.
// File selection is owned by the native dialogs, never by the renderer.
import {call,toast} from './shell.js'

function element(tag,cls,text){
 const e=document.createElement(tag)
 if(cls)e.className=cls
 if(text!==undefined)e.textContent=text
 return e
}
function action(text,handler){
 const e=element('button','btn',text)
 e.type='button'
 e.onclick=handler
 return e
}
function source(label,file){
 const disclosure=element('details','xr-source')
 const summary=element('summary')
 summary.append(element('span','',label+' · '+file.name),element('code','',file.sha256.slice(0,12)))
 disclosure.append(summary,element('code','','SHA-256  '+file.sha256))
 return disclosure
}
export function bindRefinement({session,anchor,current,refresh,datasetId}){
 const id=session?.id
 const data=session?.datasets?.filter(d=>d.context?.kind==='xrd')||[]
 if(!anchor||!id||(!datasetId&&!data.length))return
 const root=element('details','xr-panel')
 const heading=element('summary')
 const body=element('div','xr-body')
 const status=element('p','xr-status')
 status.setAttribute('role','status')
 root.append(heading,body)
 if(datasetId)anchor.before(root)
 else anchor.prepend(root)
 const live=()=>root.isConnected&&current(id)
 let selected=datasetId||data[0]?.id
 let busy=false
 function label(items){
  const count=items.filter(x=>x.attached).length
  heading.textContent='XRD 精修资料'+(items.length>1?' · '+count+'/'+items.length+' 已添加':count?' · 已添加':'')
 }
 label(datasetId?[]:data.map(d=>({attached:d.context?.refinement_inputs?.ready})))
 function message(text,failed=false){
  status.classList.toggle('xr-error',failed)
  status.textContent=text
 }
 function draw(result){
  const items=result.items.filter(x=>!datasetId||x.id===datasetId)
  label(items)
  const item=items.find(x=>x.id===selected)||items[0]
  if(!item){body.replaceChildren(element('p','','这份 XRD 数据已不在当前对话。'));return}
  selected=item.id
  body.replaceChildren()
  const line=element('div','xr-line')
  const select=element('select')
  if(items.length>1){
   select.setAttribute('aria-label','选择 XRD 谱图')
   for(const x of items)select.add(new Option(x.title,x.id))
   select.value=selected
   select.onchange=()=>{selected=select.value;message('');draw(result)}
   line.append(select)
  }else line.append(element('strong','',item.title))
  line.append(element('span','',Number(item.rows).toLocaleString()+' 点 · '+(item.sigma?'已含 σ':'缺少 σ')))
  body.append(line)
  if(!item.sigma)body.append(element('p','xr-error','当前谱图没有逐点标准差。加权精修需要有来源的 σ，请补齐后重新导入。'))
  if(!item.sha256||!item.metadataSHA256){
   body.append(element('p','xr-error','当前谱图缺少文件指纹。请重新导入原始数据后再添加资料。'))
   return
  }
  const sources=element('div','xr-sources')
  sources.append(source('原始谱图',{name:item.title,sha256:item.sha256}))
  for(const x of item.structures)sources.append(source('结构',x))
  if(item.instrument)sources.append(source('仪器',item.instrument))
  const existing=item.structures.length||item.instrument
  if(existing&&!item.attached)sources.append(element('p','xr-error','精修资料不完整，请重新选择并核对。'))
  body.append(sources)
  body.append(element('p','xr-limit','Windows 版仅将资料关联到谱图，供对话引用。未运行 GSAS-II，请核对原子坐标、波长与峰形。'))
  if(result.readonly){
   body.append(element('p','','当前对话只读或任务尚未结束，暂时无法添加。'),status)
   return
  }
  const controls=element('div','xr-controls')
  let reviewed=false
  const note=element('span','','先选 1–4 个结构 CIF，再选仪器文件（PRM、INSTPRM、INST、INS）。')
  const choose=action(existing?'重新选择…':'添加资料…',async()=>{
   if(!live()||busy)return
   if(existing&&!reviewed){
    reviewed=true
    note.textContent='确认后将重新选择两组文件，并替换所有引用此谱图的对话中的精修资料。取消任一步会保留原资料。'
    choose.textContent='确认并选择…'
    controls.append(action(uiText('返回'),()=>{message('');draw(result)}))
    return
   }
   busy=true
   for(const node of body.querySelectorAll('button,select'))node.disabled=true
   message('正在等待选择文件…')
   try{
    const next=await call('attachRefinement',{id,datasetId:item.id,expectedSHA256:item.sha256,expectedMetadataSHA256:item.metadataSHA256,confirmed:true})
    if(!live())return
    draw(next)
    message(next.changed?'已添加精修资料。':'没有变更，已保留原资料。')
    if(next.changed){
     toast('已关联精修资料 · '+item.title)
     try{await refresh?.(id)}catch{toast('资料已保存，请重新打开对话查看。')}
    }
   }catch(e){
    if(live()){draw(result);message(e.message||'添加失败，请重新打开资料并核对。',true)}
   }finally{busy=false}
  })
  controls.append(note,choose)
  body.append(controls,status)
 }
 async function load(){
  if(!live()||!root.open||busy)return
  busy=true
  message('正在读取谱图资料…')
  body.replaceChildren(status)
  try{
   const result=await call('windows.refinementContext',{id})
   if(live()){message('');draw(result)}
  }catch(e){
   if(live()){message(e.message||'读取失败',true);body.append(action(uiText('重新读取'),load))}
  }finally{busy=false}
 }
 root.ontoggle=load
 return root
}
