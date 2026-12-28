import {t as uiText} from './locale.js'
import {unitNote} from './speech-review.js'
import {$,esc,call,button,icon} from './shell.js'
const rate=16000,max=rate*600
function pcmWav(parts,n){
 if(n<1600||n>max)throw Error('录音需在 0.1 秒和 10 分钟之间。')
 const bytes=new ArrayBuffer(44+n*2),view=new DataView(bytes)
 const text=(i,v)=>{for(const ch of v)view.setUint8(i++,ch.charCodeAt(0))}
 text(0,'RIFF');view.setUint32(4,36+n*2,true);text(8,'WAVEfmt ')
 view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true)
 view.setUint32(24,rate,true);view.setUint32(28,rate*2,true)
 view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,n*2,true)
 let off=44
 for(const part of parts)for(const x of part){
  if(off>=view.byteLength)break
  view.setInt16(off,Math.round(Math.max(-1,Math.min(1,x))*(x<0?32768:32767)),true);off+=2
 }
 if(off!==view.byteLength)throw Error('录音不完整。')
 return new Blob([bytes],{type:'audio/wav'})
}

export async function convertAudio(blob){
 if(!(blob instanceof Blob)||!blob.size||blob.size>40*1024*1024)throw Error('请选择 40 MB 之内的音频。')
 let buffer
 try{buffer=await new OfflineAudioContext(1,1,rate).decodeAudioData(await blob.arrayBuffer())}
 catch{throw Error('系统无法解码此录音，请用 PCM WAV 文件重试。')}
 if(buffer.sampleRate!==rate||buffer.length>max||buffer.numberOfChannels>2)throw Error('请选择 10 分钟内的单声道或双声道录音。')
 const channel=buffer.getChannelData(0)
 if(buffer.numberOfChannels===2){
  const right=buffer.getChannelData(1)
  for(let i=0;i<channel.length;i++)channel[i]=(channel[i]+right[i])/2
 }
 return pcmWav([channel],channel.length)
}

function dialog(title,body){
 const d=document.createElement('dialog')
 d.className='voice-box';d.setAttribute('aria-label',title)
 d.innerHTML='<h2>'+esc(title)+'</h2>'+body
 document.body.append(d);d.showModal();return d
}
function remove(d){if(d.open)d.close();d.remove()}
function clock(seconds){return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(Math.floor(seconds%60)).padStart(2,'0')}
let microphone=false
export async function recordAudio({title='录音',alternative}={}){
 if(microphone)throw Error('另一段录音正在进行。')
 const d=dialog(title,'<div class="voice-level">'+icon('voice')+'<time>00:00</time><meter min="0" max="1" value="0" aria-label="麦克风电平"></meter></div>'+
  '<p role="status">点击开始后请求麦克风权限。录音保留在本机，最长 10 分钟。</p><div class="actions">'+button('voice-back','取消')+button('voice-start','开始录音','voice','primary')+'</div>')
 if(alternative){
  const alt=document.createElement('button');alt.id='voice-system';alt.textContent='改用 Win + H'
  $('.actions',d).prepend(alt)
 }
 const action=$('#voice-start',d),status=$('p',d),level=$('meter',d)
 let stream,ctx,source,node,timer,timeout,recorder,levelTimer,done=false,finishing=false,n=0,parts=[]
 microphone=true
 return new Promise(resolve=>{
  function releaseEncoder(){
   clearInterval(levelTimer)
   if(!recorder)return
   recorder.ondataavailable=recorder.onstop=recorder.onerror=null
   if(recorder.state!=='inactive')recorder.stop()
   recorder=null
  }
  function finish(blob){
   if(done)return
   done=true;microphone=false;releaseEncoder();clearTimeout(timer);clearTimeout(timeout)
   if(node){node.port.onmessage=null;node.port.close();node.disconnect()}
   source?.disconnect()
   stream?.getTracks().forEach(t=>t.stop())
   ctx?.close().catch(()=>{})
   window.removeEventListener('pagehide',cancel)
   parts=[];remove(d);resolve(blob)
  }
  function cancel(){finish(null)}
  function fail(msg){
   if(done)return
   clearTimeout(timer);clearTimeout(timeout);releaseEncoder()
   if(node)node.port.onmessage=null
   stream?.getTracks().forEach(t=>t.stop())
   status.textContent=msg
   if(alternative)$('#voice-system',d).hidden=false
   d.removeAttribute('data-unsaved')
   action.hidden=true;d.removeAttribute('data-live');level.value=0
   $('#voice-back',d).textContent=uiText('关闭')
  }
  function complete(){
   if(done)return
   try{finish(pcmWav(parts,n))}catch(e){fail(e.message)}
  }
  function stop(){
   if(done||finishing||action.hidden)return
   finishing=true;action.disabled=true
   if(recorder){
    clearInterval(levelTimer)
    recorder.stop()
    stream?.getTracks().forEach(t=>t.stop())
    status.textContent='正在准备录音…'
    timeout=setTimeout(()=>fail('无法读取录音，请重试。'),20000)
    return
   }
   node.port.postMessage('stop')
   stream?.getTracks().forEach(t=>t.stop())
   timeout=setTimeout(complete,600)
  }
  // Some WebView2 virtual-host implementations cannot fetch AudioWorklet
  // modules. Keep the same CSP and decode a local MediaRecorder stream instead.
  function alternate(){
   recorder=new MediaRecorder(stream)
   const chunks=[],type=recorder.mimeType
   recorder.ondataavailable=e=>{if(!done&&e.data.size)chunks.push(e.data)}
   recorder.onerror=()=>fail('录音未能完成，请检查设备。')
   recorder.onstop=async()=>{
    if(done)return
    if(!finishing){fail('录音意外中断，请重试。');return}
    try{finish(await convertAudio(new Blob(chunks,{type})))}
    catch(e){fail(e.message)}
   }
   const meter=ctx.createAnalyser(),samples=new Float32Array(1024),start=performance.now()
   source.connect(meter)
   recorder.start(500)
   levelTimer=setInterval(()=>{
    meter.getFloatTimeDomainData(samples)
    let peak=0
    for(const x of samples)peak=Math.max(peak,Math.abs(x))
    level.value=Math.min(1,peak*3)
    $('time',d).textContent=clock((performance.now()-start)/1000)
   },100)
  }
  function audio(e){
   if(done)return
   if(e.data==='done'){complete();return}
   const part=e.data.subarray(0,max-n)
   if(part.length){parts.push(part);n+=part.length}
   let peak=0
   for(const x of part)peak=Math.max(peak,Math.abs(x))
   level.value=Math.min(1,peak*3)
   $('time',d).textContent=clock(n/rate)
   if(n>=max)stop()
  }
  d.oncancel=e=>{e.preventDefault();cancel()}
  d.onclose=cancel
  $('#voice-back',d).onclick=cancel
  window.addEventListener('pagehide',cancel,{once:true})
  if(alternative)$('#voice-system',d).onclick=()=>{cancel();alternative()}
  action.onclick=async()=>{
   if(alternative)$('#voice-system',d).hidden=true
   d.dataset.unsaved='true'
   action.disabled=true;status.textContent='正在请求麦克风权限…'
   try{
    ctx=new AudioContext({sampleRate:rate})
    const incoming=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false})
    if(done){incoming.getTracks().forEach(t=>t.stop());return}
    stream=incoming
    const track=stream.getAudioTracks()[0]
    track.onended=()=>{if(!finishing)fail('录音设备已断开，请重新录制。')}
    source=ctx.createMediaStreamSource(stream)
    try{
     await ctx.audioWorklet.addModule(new URL('voice-processor.js',import.meta.url))
     if(done)return
     if(ctx.sampleRate!==rate||track.readyState!=='live')throw Error()
     node=new AudioWorkletNode(ctx,'nexo-voice-input',{channelCount:1,channelCountMode:'explicit'})
     node.port.onmessage=audio
     node.onprocessorerror=()=>fail('录音组件未能继续，请重试。')
     source.connect(node);node.connect(ctx.destination)
    }catch{
     if(done)return
     if(track.readyState!=='live'||!window.MediaRecorder)throw Error()
     alternate()
    }
    d.dataset.recorder=recorder?'media':'pcm'
    await ctx.resume()
    if(done)return
    d.dataset.live='true';action.textContent=uiText('停止录音');action.disabled=false;action.onclick=stop
    status.textContent='正在录音。按 Esc 放弃并关闭麦克风。'
    timer=setTimeout(stop,recorder?599000:600000)
   }catch(e){fail(e.name==='NotAllowedError'?'未获得麦克风权限。请检查 Windows 隐私设置。':'无法使用当前录音设备，请检查麦克风和 WebView2。')}
  }
 })
}

function asBase64(blob){
 return new Promise((resolve,reject)=>{
  const reader=new FileReader()
  reader.onerror=()=>reject(Error('无法读取当前录音。'))
  reader.onload=()=>resolve(reader.result.split(',')[1])
  reader.readAsDataURL(blob)
 })
}
export async function chatVoice({input,valid,system}){
 const cursor=input.selectionEnd,before=input.value
 const blob=await recordAudio({title:'本地语音输入',alternative:system})
 if(!blob||!valid())return
 const d=dialog('核对转写结果','<audio controls preload="metadata" aria-label="试听这段录音"></audio><label class="voice-language">识别语言<select id="voice-language" class="field"><option value="auto">自动识别</option><option value="zh">中文 · 科研词汇</option><option value="en">English</option></select></label>'+
  '<p role="status">本地识别，不上传录音。核对样品编号、数值和单位后再填入聊天。</p>'+
  '<progress class="voice-wait" hidden></progress><textarea rows="5" maxlength="20000" class="field" aria-label="转写文本" hidden></textarea>'+
  '<div class="actions">'+button('voice-cancel','放弃')+button('voice-run','本地转写',null,'primary')+button('voice-insert','填入聊天',null,'primary')+'</div>')
 const src=URL.createObjectURL(blob),audio=$('audio',d),field=$('textarea',d),run=$('#voice-run',d),add=$('#voice-insert',d)
 const lang=$('select',d),cancel=$('#voice-cancel',d),hint=$('p',d),bar=$('progress',d)
 audio.src=src;add.hidden=true;d.dataset.unsaved='true'
 try{
  await new Promise(resolve=>{
   let token='',stopped=false
   const stop=()=>{
    if(stopped)return
    stopped=true
    if(token)call('voiceFinish',{token,cancel:true}).catch(()=>{})
    resolve()
   }
   d.oncancel=e=>{e.preventDefault();stop()}
   d.onclose=stop;cancel.onclick=stop
   add.onclick=()=>{
    if(!field.value.trim())return
    if(!valid()||input.value!==before){hint.textContent='聊天或草稿已经变化，请手动复制核对后的文字。';return}
    const insert=field.value.trim()
    // Keep a previously selected portion of the scientific draft intact.
    const gap=cursor&&!/\s$/.test(before.slice(0,cursor))?' ':''
    const tail=cursor<before.length&&!/^\s/.test(before.slice(cursor))?' ':''
    input.setRangeText(gap+insert+tail,cursor,cursor,'end')
    input.dispatchEvent(new Event('input',{bubbles:true}))
    resolve()
   }
   field.oninput=()=>{add.disabled=!field.value.trim()}
   run.onclick=async()=>{
    audio.pause()
    lang.disabled=run.disabled=true;bar.hidden=false;bar.setAttribute('aria-busy','true')
    cancel.textContent=uiText('取消转写');hint.textContent='正在本机识别录音…'
    try{
     const wav=await asBase64(blob)
     if(stopped)return
     const begin=await call('voiceBegin',{confirmed:true})
     token=begin.token
     if(stopped){await call('voiceFinish',{token,cancel:true});return}
     const result=await call('voiceFinish',{token,wav,language:lang.value,confirmed:true})
     if(stopped)return
     if(!result?.local||!result.text)throw Error('未收到可用的本地转写。')
     field.value=result.text;field.hidden=false;run.hidden=true;add.hidden=false
     lang.closest('label').hidden=true
     const warning=unitNote(result.text)
     hint.classList.toggle('voice-warning',!!warning)
     hint.textContent=(warning||'请核对样品编号、数值和单位。')+'填入后仍需手动发送。'
     field.focus()
    }catch(e){if(!stopped)hint.textContent=e.message}
    finally{
     token='';bar.hidden=true;bar.removeAttribute('aria-busy')
     lang.disabled=run.disabled=false;cancel.textContent='放弃'
    }
   }
  })
 }finally{
  audio.pause();audio.removeAttribute('src');audio.load();URL.revokeObjectURL(src);remove(d)
  if(valid())input.focus()
 }
}
