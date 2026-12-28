import {$,esc,icon,button,modal,on,call,safe} from './shell.js'
import {t} from './locale.js'
import {modes,fields,cite,recordChoices,verifyRecords,composeHandoff} from './workspace.js'

export function searchChats(sessions,openChat){
 const p=modal(t('搜索聊天'),'<input type="search" id="query" class="field" placeholder="'+esc(t('搜索聊天'))+'" aria-label="'+esc(t('搜索聊天'))+'"><div id="matches" class="group" aria-live="polite"></div>')
 const q=$('#query',p),box=$('#matches',p)
 let timer,version=0
 function draw(items,query){
  box.replaceChildren()
  for(const hit of items){
   const b=document.createElement('button')
   b.className='option searchHit'
   const date=hit.at?new Date(hit.at).toLocaleString():''
   b.innerHTML=icon('search')+'<span>'+esc(hit.title||t('新聊天'))+'</span>'
   const label=$('span',b)
   for(const line of [[hit.project,t(hit.kind||''),date].filter(Boolean).join(' · '),hit.snippet,hit.abstract!==hit.snippet&&hit.abstract]){
    if(!line)continue
    const item=document.createElement('small'),index=line.toLowerCase().indexOf(query.toLowerCase())
    if(index===-1||!query)item.textContent=line
    else{
     const mark=document.createElement('strong')
     mark.textContent=line.slice(index,index+query.length)
     item.append(line.slice(0,index),mark,line.slice(index+query.length))
    }
    label.append(item)
   }
   on(b,()=>{p.close();return openChat(hit.id,hit.messageId)})
   box.append(b)
  }
  if(!items.length)box.textContent=t('没有找到匹配的聊天')
 }
 q.oninput=()=>{
  clearTimeout(timer)
  const serial=++version,query=q.value.trim()
  if(!query)return draw(sessions,'')
  box.textContent=t('正在搜索…')
  timer=setTimeout(async()=>{
   try{
    const {items}=await call('chatSearch',{query})
    if(serial===version&&p.open&&q.isConnected)draw(items,query)
   }catch(e){if(serial===version&&q.isConnected)box.textContent=e.message}
  },160)
 }
 p.addEventListener('close',()=>{clearTimeout(timer);version++},{once:true})
 q.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();$('button',box)?.click()}}
 q.oninput();q.focus()
}

export function handoff({scope,draft,valid,place}){
 const panel=modal(t('研究交接'),'<form id="handoff"><div class="modeRow"></div>'+
  fields.map((label,i)=>'<label class="group">'+esc(t(label))+'<textarea class="field" rows="'+(i?1:3)+'" '+(i?'':'required')+'></textarea></label>').join('')+
  '<div id="projectRecords"></div><div class="row"><small class="meta">'+esc(t('可在发送前修改。'))+'</small><span class="spacer"></span>'+
  button('cancelHandoff',t('取消'))+'<button type="submit" class="btn primary">'+esc(t('放入输入框'))+'</button></div></form>')
 const form=$('#handoff',panel),inputs=Array.from(form.querySelectorAll('textarea')),selected=new Map()
 const submit=$('[type=submit]',form),error=$('.error',panel)
 let mode=0,working=false
 const live=()=>panel.open&&form.isConnected&&valid()
 const check=()=>{if(!live())throw Error(t('聊天或草稿已变更，请重新打开研究交接。'))}
 inputs[0].value=draft
 const update=()=>{submit.disabled=working||!inputs[0].value.trim()}
 form.oninput=()=>{form.dataset.unsaved='true';update()}
 on('#cancelHandoff',()=>panel.close(),form)
 const tabs=modes.map(([title],i)=>{
  const b=document.createElement('button')
  b.type='button';b.textContent=t(title)
  b.onclick=()=>{if(!working)select(i)}
  $('.modeRow',form).append(b)
  return b
 })
 function select(i){
  mode=i;inputs[0].placeholder=t(modes[i][1])
  tabs.forEach((tab,k)=>tab.setAttribute('aria-pressed',String(i===k)))
 }
 async function fetchRecords(){
  check()
  const response=await call('researchSpace',{action:'entries',mode:'project',sourceId:scope.id})
  check()
  return recordChoices(response.items)
 }
 if(scope.name){
  const root=$('#projectRecords',form)
  root.innerHTML='<details><summary>'+esc(t('选择记录'))+' · '+esc(scope.name)+'</summary><p class="meta">'+esc(t('仅引用名称、编号和版本。'))+'</p><input class="field" type="search" aria-label="'+esc(t('选择记录'))+'"><div class="recordChoices"></div></details><div class="selectedRecords"></div>'
  const list=$('.recordChoices',root),chosen=$('.selectedRecords',root),query=$('input',root)
  let items=[]
  function draw(){
   chosen.replaceChildren();list.replaceChildren()
   const filter=query.value.trim().toLocaleLowerCase()
   for(const record of selected.values()){
    const chip=document.createElement('button')
    chip.type='button';chip.className='mini';chip.textContent=cite(record)+' ×'
    chip.onclick=()=>{selected.delete(record.id);draw()};chosen.append(chip)
   }
   for(const record of items){
    if(!(cite(record)+' '+(record.summary||'')).toLocaleLowerCase().includes(filter))continue
    const b=document.createElement('button')
    b.type='button';b.className='option';b.title=cite(record)
    b.setAttribute('aria-pressed',String(selected.has(record.id)))
    b.innerHTML=icon(selected.has(record.id)?'check':'file')+'<span>'+esc(record.title)+' · v'+record.version+'<small>'+esc(record.summary)+'</small></span>'
    b.onclick=()=>{if(!selected.delete(record.id))selected.set(record.id,record);form.dataset.unsaved='true';draw()}
    list.append(b)
   }
  }
  query.oninput=draw
  $('details',root).ontoggle=safe(async e=>{
   if(!e.target.open)return
   items=[];list.textContent=t('正在处理…')
   items=await fetchRecords();draw()
  })
 }
 form.onsubmit=safe(async e=>{
  e.preventDefault()
  if(working)return
  check()
  const records=[...selected.values()],values=inputs.map(n=>n.value)
  working=true;form.inert=true;update()
  try{
   if(records.length&&!verifyRecords(records,await fetchRecords())){
    error.textContent=t('记录已变化或不可用，请重新选择或移除引用。');return
   }
   if(!live())return
   const value=composeHandoff(mode,values,scope.name,records)
   panel.close();place(value)
  }finally{working=false;form.inert=false;update()}
 })
 select(0);update();inputs[0].focus()
}

export async function chooseLiterature(session,valid,apply,openLibrary){
 const {projects}=await call('literatureProjects')
 if(!valid())return
 const p=modal(t('文献集合'),'<div id="bindPapers"></div>'+button('openLibrary',t('打开文献库'),'books'))
 const box=$('#bindPapers',p)
 for(const project of [{id:'',name:t('不关联文献')},...projects.filter(x=>!x.archived)]){
  const b=document.createElement('button')
  b.className='option'
  b.innerHTML=icon((session.literatureProjectId||'')===project.id?'check':'books')+'<span>'+esc(project.name)+'</span>'
  on(b,async()=>{
   if(!valid())return
   box.inert=true
   try{
    const updated=await call('literatureBind',{id:session.id,projectId:project.id})
    if(valid()&&box.isConnected){if(p.open)p.close();apply(updated)}
   }finally{box.inert=false}
  })
  box.append(b)
 }
 on('#openLibrary',()=>{p.close();return openLibrary()},p)
}
