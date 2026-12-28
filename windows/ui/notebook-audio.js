import {t as uiText} from './locale.js'
import {unitNote} from './speech-review.js'
// The recorder and decoder are local. Imported files remain immutable, and a
// decoded copy is a separate attachment, never silently substituted as evidence.
export const audioName=name=>/\.(wav|m4a)$/i.test(name)
function rawBlob(source){
 const s=atob(source.base64),bytes=new Uint8Array(s.length)
 for(let i=0;i<s.length;i++)bytes[i]=s.charCodeAt(i)
 return new Blob([bytes],{type:source.mime})
}
async function encoded(blob){
 if(!(blob instanceof Blob)||blob.size<46||blob.size>19200044)throw Error('请提供 10 分钟以内的有效录音。')
 const bytes=new Uint8Array(await blob.arrayBuffer())
 let s=''
 for(let i=0;i<bytes.length;i+=16384)s+=String.fromCharCode(...bytes.subarray(i,i+16384))
 return btoa(s)
}
function player(blob,title){
 const value=document.createElement('audio')
 value.controls=true
 value.preload='metadata'
 value.setAttribute('aria-label',title)
 value.src=URL.createObjectURL(blob)
 function dispose(){
  value.pause()
  URL.revokeObjectURL(value.src)
  value.removeAttribute('src')
  value.load()
  value.remove()
 }
 return {value,dispose}
}

export function recordAudioTools({node,row,hint,button,gap,call,work,ready,valid,locked,readAsset,
   record,project_id,refresh,toast,invalidate,details,makeReview,showReview}){
 let preview,closeModal
 const base={project_id,id:record?.id,expected_revision:record?.revision,confirmed:true}
 function dispose(){
  closeModal?.()
  preview?.dispose()
  preview=undefined
 }
 details.addEventListener('toggle',()=>{if(!details.open)preview?.value.pause()})

 async function confirmRecording(blob,copy){
  const dialog=node('dialog','nc-sound-modal')
  const title=node('h3','',copy?'保留原件并添加 WAV 副本？':'将录音添加到当前记录？')
  const view=player(blob,'试听待保存的录音')
  const back=node('button','btn',uiText('取消')),save=node('button','btn primary','保存录音')
  dialog.setAttribute('aria-label',title.textContent)
  dialog.append(title,hint(record.payload.name),view.value,hint('仅保存为本机附件。转写需要在附件中另行启动。'),row(gap(),back,save))
  document.body.append(dialog)
  try{
   dialog.showModal()
   return await new Promise(resolve=>{
    closeModal=()=>resolve(false)
    back.onclick=closeModal
    save.onclick=()=>resolve(true)
    dialog.oncancel=closeModal
   })
  }finally{
   closeModal=undefined
   view.dispose()
   dialog.close();dialog.remove()
  }
 }

 async function addSound(key){
  ready()
  invalidate()
  preview?.value.pause()
  if(record.payload.attachment_ids?.length>=100)throw Error('每条记录最多保留 100 个附件。')
  const voice=await import('./voice.js')
  ready()
  const blob=key?await voice.convertAudio(rawBlob(await readAsset(key))):await voice.recordAudio({title:'实验录音'})
  if(!blob||!valid())return
  ready()
  if(!await confirmRecording(blob,!!key))return
  await work(async()=>{
   ready()
   const wav=await encoded(blob)
   ready()
   const next=await call('windows.addRecording',{...base,wav})
   if(!valid())return
   if(next.id!==base.id||next.project_id!==project_id)throw Error('请重新核对录音所属记录。')
   const added=next.payload.attachment_ids.find(k=>!record.payload.attachment_ids?.includes(k))
   await refresh(added)
   toast(added?'已保存录音。可在附件中启动本地转写。':'本记录已有相同录音。')
  })
 }

 async function transcribe(key,title,language){
  ready()
  invalidate()
  preview?.value.pause()
  const status=await call('labSpeechState')
  if(!valid())return
  if(!status?.ready||status.local!==true)throw Error('本地语音组件不可用。请检查安装包，或手动补录。录音仍保留在本机。')
  await work(async()=>{
   ready()
   const args={...base,asset_id:key,request_id:crypto.randomUUID(),language}
   const dialog=node('dialog','nc-sound-modal')
   const stop=node('button','btn','停止转写'),caption=hint('仅在本机处理，请等待转写完成。')
   caption.setAttribute('role','status')
   dialog.setAttribute('aria-label','正在本地转写')
   dialog.append(node('h3','','正在本地转写'),node('p','',title),caption,row(gap(),stop))
   document.body.append(dialog)
   let result
   const cancel=async()=>{
    if(stop.disabled)return
    stop.disabled=true
    try{
     const r=await call('windows.cancelTranscription',{project_id,id:base.id,asset_id:key,request_id:args.request_id})
     caption.textContent=r.canceled?'正在停止…':'正在完成写入…'
    }catch(e){caption.textContent=e.message;stop.disabled=false}
   }
   try{
    dialog.showModal()
    stop.onclick=cancel
    dialog.oncancel=e=>{e.preventDefault();void cancel()}
    closeModal=()=>{void cancel();dialog.remove()}
    result=await call('notebookTranscribeLocal',args)
   }finally{
    closeModal=undefined;dialog.close();dialog.remove()
   }
   if(!valid())return
   if(result?.record?.id!==base.id||result.record.project_id!==project_id||result.local!==true||
      result.cloudExtraction!==false||!result.record.payload.transcripts?.some(x=>x.asset_id===key))
    throw Error('转写结果需要重新核对。')
   await refresh(key)
   toast('本地转写已保存。请核对录音中的数值和单位。')
  })
 }

 function attachment(key,title,card,display){
  const wav=/\.wav$/i.test(title)
  let request=0
  card.classList.add('nc-audio')
  card.ontoggle=async()=>{
   const token=++request
   if(!card.open){
    if(preview?.card===card){preview.dispose();preview=undefined}
    return
   }
   if(!valid())return
   if(preview){preview.card.open=false;preview.dispose();preview=undefined}
   display.textContent='正在核对原件…'
   try{
    const source=await readAsset(key)
    if(!valid()||token!==request||!card.open)return
    if(!['audio/wav','audio/mp4'].includes(source.mime))throw Error('请核对附件格式。')
    if(preview){preview.card.open=false;preview.dispose()}
    preview={card,...player(rawBlob(source),title)}
    const audio=preview.value
    audio.onerror=()=>{if(audio.isConnected)display.replaceChildren(hint('系统无法播放此编码，可另存附件后查看。'))}
    display.replaceChildren(audio)
   }catch(e){if(token===request)display.textContent=e.message}
  }
  const transcript=record.payload.transcripts?.find(t=>t.asset_id===key)
  if(transcript){
   const label=node('strong','nc-audio-label','机器转写 · 待核对')
   const warning=unitNote(transcript.text)
   if(warning)card.append(node('p','voice-warning',warning))
   card.append(row(label,gap(),hint(transcript.engine)),node('pre','nc-audio-text',transcript.text))
  }
  if(locked)return
  const review=makeReview(key,true)
  const edit=button(transcript?'校对并补充':'手动补录',()=>{
   invalidate()
   if(!review.box.isConnected&&transcript)review.input.value=transcript.text
   showReview(key,review)
   review.input.focus()
  },'nb-inline')
  if(transcript){
   card.append(row(hint('请核实数值、单位和样品编号。'),gap(),edit))
   return
  }
  if(!wav){
   card.append(hint('如系统支持解码，可在本机添加 WAV 副本后转写。原件保留。'),
    row(button('添加 WAV 副本',()=>addSound(key)),gap(),edit))
   return
  }
  const language=node('select','field')
  language.setAttribute('aria-label','录音语言')
  for(const [id,label] of [['auto','自动识别'],['zh','中文 · 科研词汇'],['en','英语']])language.add(new Option(label,id))
  card.append(row(language,button('本地转写',()=>transcribe(key,title,language.value)),gap(),edit),
    hint('只在本机处理这段录音，最长 10 分钟。结果存入当前记录，实验条件需另行核对。'))
 }
 return {dispose,attachment,add:()=>addSound()}
}
