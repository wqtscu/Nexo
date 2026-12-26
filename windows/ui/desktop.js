// Host and keyboard both route through the same action table. Never interpret action names as code.
import { $, call, safe, closeMenu, toast } from './shell.js'
import { notebookExitState } from './notebook.js'

const keys = new Map(Object.entries({
  n:'new', b:'sidebar', j:'sidebar', k:'reference', o:'open', ',':'preferences',
  1:'chat', 2:'literature', 3:'notebook', 4:'market'
}))
const shifted = new Map(Object.entries({
  f:'search', t:'plot', e:'export', Digit1:'compact', Digit2:'standard', Digit3:'wide'
}))
const sizes=new Set(['compact','standard','wide'])

export function desktop({ready,commands,running,drafts,filesUI}) {
  // Do not allow a dropped file or URL to navigate away from this workspace.
  for (const kind of ['dragover','drop'])window.addEventListener(kind,event=>{
    if(event.defaultPrevented||event.target.closest?.('.composer'))return
    if(event.dataTransfer?.types?.some(t=>['Files','text/uri-list'].includes(t))){
      event.preventDefault()
      if(kind==='dragover')event.dataTransfer.dropEffect='none'
    }
  })
  const run = safe(async action=>{
    if(!ready() || typeof action!=='string') return
    if(document.querySelector('dialog[open]')){
      toast('请先完成当前对话框中的操作。')
      return
    }
    closeMenu()
    if(sizes.has(action)) return call('host.size',{preset:action})
    if(Object.hasOwn(commands,action))return commands[action]()
  })
  document.addEventListener('keydown',event=>{
    if(!ready() || event.defaultPrevented || event.isComposing || event.keyCode===229 ||
       !event.ctrlKey || event.altKey || event.metaKey || document.querySelector('dialog[open]')) return
    const key=event.key.toLowerCase()
    const action=event.shiftKey ? shifted.get(event.code)||shifted.get(key) : keys.get(key)
    if(!action)return
    event.preventDefault()
    if(!event.repeat)run(action)
  })
  function exitState(){
    const notes=notebookExitState()
    if(notes==='saving')return notes
    if($('dialog[open][data-unsaved],dialog.nc-sound-modal[open],dialog[open] [data-unsaved],.fg-card[data-unsaved]'))return 'editing'
    if(notes)return notes
    if(running.size || $('dialog[open] [aria-busy="true"],#surface [aria-busy="true"]'))return 'busy'
    const openDrafts=Array.from(drafts.values())
    if(openDrafts.some(d=>filesUI.busy(d)))return 'busy'
    return openDrafts.some(d=>d.text.trim()||d.refs.length)?'draft':'clear'
  }
  let smoke='idle'
  Object.defineProperty(window,'nexoDesktop',{value:Object.freeze({
    exitState,
    testStatus:()=>smoke,
    testLocalReader(){
      if(smoke!=='idle')return
      smoke='running'
      import('./reader.js').then(m=>m.testLocalReader()).then(()=>smoke='ready',()=>smoke='failed')
    }
  })})
  return run
}
