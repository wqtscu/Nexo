const glyphs={
 copy:'M9 8h11v13H9z M15 5V3H4v13h2',
 archive:'M3 4h18v4H3z M5 8v12h14V8 M10 12h4',
 voice:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M8 22h8',
 new:'M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M17 3l4 4M20 2l2 2-11 11-4 1 1-4Z',
 search:'M17 17l5 5M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
 books:'M3 4v16h4V4H3M10 4v16h4V4h-4M16 5l3-1 4 15-3 1Z',
 db:'M3 6a9 3.5 0 1 0 18 0 9 3.5 0 1 0-18 0M3 6v12c0 5 18 5 18 0V6M3 12c0 5 18 5 18 0',
 layers:'M12 3 2 8l10 5 10-5Z M2 12l10 5 10-5M2 16l10 5 10-5',
 panel:'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M9 4v16',
 folder:'M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2M3 10h18',
 plus:'M12 5v14M5 12h14',close:'M6 6l12 12M6 18 18 6',down:'M5 9l7 7 7-7',up:'M12 20V4m-7 7 7-7 7 7',stop:'M6 6h12v12H6Z',
 dots:'M4 12h.4m7.4 0h.4m7.4 0h.4',chart:'M4 4v16h17M6 14l4-5 5 3 6-6',book:'M5 18V5a2 2 0 0 1 2-2h12v18H7a2 2 0 1 1 0-4h12M9 7h6M9 11h4',
 file:'M5 4a2 2 0 0 1 2-2h7l5 5v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2ZM14 2v6h5M9 12h6m-6 4h6',save:'M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3',
 check:'M4 12l5 5L20 6',arrow:'M4 12h16m-6-6 6 6-6 6',pin:'M8 3h8l-1 6 4 4v1H5v-1l4-4ZM12 14v7',
 trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
 settings:'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 1 4 0 2 2 0 1 1-4 0m6 10a2 2 0 1 1 4 0 2 2 0 1 1-4 0',
 back:'M20 12H4m7 7-7-7 7-7',clip:'M8 12l7-7c5-5 11 1 6 6L11 21C5 26-2 19 3 13L14 2m3 6-8 8c-2 2-4-1-2-3l6-6'
}
export const icon=n=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(glyphs[n]||glyphs.file)+'"'+(n==='dots'?' style="stroke-width:3"':'')+'/></svg>'
export const $=(s,root=document)=>root.querySelector(s)
export const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
export const ib=(id,n,label)=>'<button type="button" id="'+id+'" class="square" aria-label="'+esc(label)+'" title="'+esc(label)+'">'+icon(n)+'</button>'
export const button=(id,label,n,cls='')=>'<button type="button" class="btn '+cls+'" id="'+id+'">'+(n?icon(n):'')+esc(label)+'</button>'
const bridge=globalThis.chrome?.webview, pending=new Map()
let num=0,events=()=>{}
export function call(method,params={}){
 return new Promise((resolve,reject)=>{
  if(!bridge)return reject(Error('请从解压后的 Nexo.exe 启动桌面端。'))
  const id='ui-'+(++num)
  pending.set(id,{resolve,reject})
  try{bridge.postMessage({method,params,id})}catch(e){pending.delete(id);reject(e)}
 })
}
export function receive(handler){events=handler}
bridge?.addEventListener('message',({data})=>{
 if(data.event){events(data.event,data.data||{});return}
 const wait=pending.get(data.id);if(!wait)return
 pending.delete(data.id)
 if(data.error)wait.reject(Error(data.error));else wait.resolve(data.result)
})
let timer
export function toast(message){
 const panel=$('#panel')
 if(panel.open){$('.error',panel).textContent=String(message);return}
 const node=$('#notice');node.textContent=String(message);node.hidden=false
 clearTimeout(timer);timer=setTimeout(()=>node.hidden=true,4500)
}
export const safe=fn=>async e=>{try{await fn(e)}catch(err){toast(err.message||err)}}
export function on(sel,fn,root=document){const el=typeof sel==='string'?$(sel,root):sel;if(el)el.onclick=safe(fn)}
let menuAnchor,menuGeneration=0
export const menuVersion=()=>menuGeneration
export function closeMenu(restore=false){
 menuGeneration++
 const box=$('#pop')
 box.hidden=true
 if(menuAnchor){
  for(const attr of ['aria-controls','aria-activedescendant','aria-autocomplete','aria-expanded','aria-haspopup'])menuAnchor.removeAttribute(attr)
  if(restore===true&&menuAnchor.isConnected)menuAnchor.focus({preventScroll:true})
  menuAnchor=null
 }
}
function highlight(box,next){
 const typing=box.dataset.typing==='yes'
 const previous=$('.chosen',box)
 previous?.classList.remove('chosen')
 if(typing)previous?.setAttribute('aria-selected','false')
 next.classList.add('chosen')
 if(typing){
  next.setAttribute('aria-selected','true')
  menuAnchor.setAttribute('aria-activedescendant',next.id)
 }else next.focus({preventScroll:true})
 next.scrollIntoView({block:'nearest'})
}
export function menu(anchor,choices,{typing=false,above=false}={}){
 closeMenu()
 const box=$('#pop');box.replaceChildren()
 if(!choices.length)return
 menuAnchor=anchor
 box.dataset.typing=typing?'yes':'no'
 box.setAttribute('role',typing?'listbox':'menu')
 anchor.setAttribute('aria-controls',box.id)
 if(typing)anchor.setAttribute('aria-autocomplete','list')
 else{anchor.setAttribute('aria-haspopup','menu');anchor.setAttribute('aria-expanded','true')}
 for(const [title,action,note,ico] of choices){
  const b=document.createElement('button');b.className='option';b.innerHTML=(ico?icon(ico):'')+'<span>'+esc(title)+(note?'<small>'+esc(note)+'</small>':'')+'</span>'
  b.id='pop-option-'+box.childElementCount;b.tabIndex=-1
  b.setAttribute('role',typing?'option':'menuitem')
  if(typing)b.setAttribute('aria-selected','false')
  b.onmousedown=e=>e.preventDefault()
  on(b,()=>{closeMenu(true);return action()});box.append(b)
 }
 box.hidden=false
 const r=anchor.getBoundingClientRect(),h=box.offsetHeight
 box.style.left=Math.max(7,Math.min(innerWidth-box.offsetWidth-8,r.left))+'px'
 box.style.top=Math.max(6,Math.min(innerHeight-h-6,above||innerHeight-r.bottom<h+8?r.top-h-6:r.bottom+6))+'px'
 box.scrollTop=0
 highlight(box,box.firstElementChild)
}
document.addEventListener('keydown',e=>{
 const box=$('#pop')
 if(box.hidden||e.defaultPrevented||e.isComposing||e.keyCode===229)return
 if(e.key==='Escape'){closeMenu(true);e.preventDefault();return}
 if(e.key==='Tab'){closeMenu(true);return}
 if(box.dataset.typing==='yes'&&e.key==='Enter'&&e.shiftKey){closeMenu();return}
 if(!['ArrowUp','ArrowDown','Enter'].includes(e.key))return
 const current=$('.chosen',box)
 e.preventDefault();e.stopPropagation()
 if(e.key==='Enter'){e.stopImmediatePropagation();current?.click();return}
 menuGeneration++
 const next=e.key==='ArrowDown'?current?.nextElementSibling||box.firstElementChild:current?.previousElementSibling||box.lastElementChild
 highlight(box,next)
},true)
document.addEventListener('pointerdown',e=>{if(!$('#pop').contains(e.target))closeMenu()})
window.addEventListener('resize',closeMenu)
export function modal(title,body){
 const p=$('#panel');if(p.open)p.close()
 closeMenu();p.innerHTML='<div class="row"><h2>'+esc(title)+'</h2><span class="spacer"></span>'+ib('dismiss','close','关闭')+'</div>'+body+'<div class="error" role="alert"></div>'
 on('#dismiss',()=>p.close());p.showModal();return p
}
export function ask(title,label,action,defaults='',submit='确定'){
 const p=modal(title,'<form><label class="group">'+esc(label)+'<input maxlength="100" class="field" required></label><button class="btn primary">'+esc(submit)+'</button></form>')
 const input=$('input',p);input.value=defaults;input.select()
 $('form',p).onsubmit=safe(async e=>{e.preventDefault();const value=input.value.trim();if(!value)return;await action(value);if(p.open)p.close()})
}
import {replyHTML,bindReplyCopy} from './reply.js'
bindReplyCopy()
export function markdown(txt){
 return replyHTML(txt,esc)
}
