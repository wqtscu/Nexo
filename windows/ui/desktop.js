// Host and keyboard both route through the same action table. Never interpret action names as code.
import { $, call, safe, closeMenu, toast } from './shell.js'
import { notebookExitState } from './notebook.js'

import { desktopShortcut } from './workspace.js'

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
    if(!ready()||document.querySelector('dialog[open]'))return
    const action=desktopShortcut(event)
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
      Promise.all([import('./reader.js').then(m=>m.testLocalReader()),
        import('./preferences.js').then(m=>m.testManagedPanel()),
        import('./note-format.js').then(m=>m.testNoteEditor())]).then(()=>smoke='ready',()=>smoke='failed')
    }
  })})
  return run
}
