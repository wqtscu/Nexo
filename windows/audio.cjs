'use strict'
// A recording is archived like any other immutable attachment. Only the exact
// checked bytes of a WAV belonging to this record may reach the local recognizer.
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const capture=require('./capture.cjs')
const maxSeconds=600,rate=16000,maxBytes=44+maxSeconds*rate*2
const jobs=new WeakMap()
const invalid=()=>Error('录音文件不完整或编码不支持。请选择单声道或双声道 PCM WAV。')

function wave(b){
 if(!Buffer.isBuffer(b)||b.length<44||b.toString('latin1',0,4)!=='RIFF'||b.readUInt32LE(4)!==b.length-8||
     b.toString('latin1',8,12)!=='WAVE')throw invalid()
 let fmt,pcm,i=12,chunks=0
 while(i<b.length){
  if(++chunks>4096||i+8>b.length)throw invalid()
  const tag=b.toString('latin1',i,i+4),n=b.readUInt32LE(i+4)
  i+=8
  if(i+n>b.length)throw invalid()
  if(tag==='fmt '){
   if(fmt||n<16)throw invalid()
   const code=b.readUInt16LE(i),channels=b.readUInt16LE(i+2),hz=b.readUInt32LE(i+4),stride=b.readUInt16LE(i+12),bits=b.readUInt16LE(i+14)
   const extended=code===65534&&n>=40&&b.readUInt16LE(i+16)===22&&b.readUInt16LE(i+18)===bits&&
     b.toString('hex',i+24,i+40)==='0100000000001000800000aa00389b71'
   if((code!==1&&!extended)||![1,2].includes(channels)||hz<8000||hz>96000||![8,16,24,32].includes(bits)||
       channels*bits!==stride*8||hz*stride!==b.readUInt32LE(i+8))throw invalid()
   fmt={channels,hz,stride,bits}
  }else if(tag==='data'){
   if(!fmt||pcm||!n||n%fmt.stride)throw invalid()
   pcm=b.subarray(i,i+n)
  }
  i+=n+(n&1)
 }
 if(!pcm||i!==b.length)throw invalid()
 return {...fmt,pcm,frames:pcm.length/fmt.stride}
}
function standardWav(bytes){
 const {channels,hz,stride,bits,frames,pcm}=wave(bytes)
 if(frames>hz*maxSeconds)throw Error('单次本地转写上限为 10 分钟，请将录音分段后重试。')
 const samples=Math.floor(frames*rate/hz)
 if(!samples)throw invalid()
 const out=Buffer.alloc(44+2*samples)
 out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8)
 out.writeUInt32LE(16,16);out.writeUInt16LE(1,20);out.writeUInt16LE(1,22)
 out.writeUInt32LE(rate,24);out.writeUInt32LE(rate*2,28);out.writeUInt16LE(2,32)
 out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(out.length-44,40)
 if(channels===1&&hz===rate&&bits===16){pcm.copy(out,44);return out}
 const width=bits/8,scale=2**(16-bits)
 const value=i=>bits===8?(pcm[i]-128)*256:pcm.readIntLE(i,width)*scale
 function mono(n){
  const i=Math.max(0,Math.min(frames-1,n))*stride
  return channels===1?value(i):(value(i)+value(i+width))/2
 }
 // Integrate over each destination sample for downsampling, including
 // fractional input frames (e.g. 44.1 kHz). Preserve the archived source.
 const step=hz/rate
 for(let k=0;k<samples;k++){
  const first=k*step,i=Math.floor(first)
  let y
  if(step<1)y=mono(i)*(1-first+i)+mono(i+1)*(first-i)
  else{
   const end=(k+1)*step
   y=0
   for(let j=i;j<end;j++)y+=mono(j)*(Math.min(j+1,end)-Math.max(first,j))
   y/=step
  }
  out.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(y))),44+2*k)
 }
 return out
}
function validate(p,fields){
 if(!p||p.confirmed!==true||!Number.isSafeInteger(p.expected_revision)||p.expected_revision<1||
   ![p.project_id,p.id].every(v=>typeof v==='string'&&v&&v.length<=160)||
   Object.keys(p).some(k=>!['project_id','id','confirmed','expected_revision',...fields].includes(k)))
  throw Error('请在已保存的实验记录中确认本次操作。')
}
async function addRecording(h,p){
 validate(p,['wav'])
 const {project_id,id,expected_revision,wav}=p
 if(typeof wav!=='string'||!wav.length||wav.length>4*Math.ceil(maxBytes/3)||wav.length%4)throw invalid()
 const bytes=Buffer.from(wav,'base64')
 if(bytes.length>maxBytes||bytes.toString('base64')!==wav)throw invalid()
 const info=wave(bytes)
 if(info.hz!==rate||info.channels!==1||info.bits!==16||info.pcm.length+44!==bytes.length)throw invalid()
 require('./speech.cjs').validateWav(bytes)
 const record=await capture.writable(h,p)
 if(record.payload.attachment_ids?.length>=100)throw Error('每条实验记录最多保留 100 个附件。')
 const root=await fs.realpath(process.env.VOLTF_NATIVE_DATA)
 // No paths or filenames supplied by the renderer. Scratch files are never
 // watched by the capture/import pipeline and are removed even on conflicts.
 const dir=await fs.mkdtemp(path.join(root,'audio-'))
 const file=path.join(dir,'录音-'+new Date().toISOString().slice(0,10)+'-'+randomUUID().slice(0,8)+'.wav')
 try{
  await fs.writeFile(file,bytes,{flag:'wx',mode:0o600})
  return await h.notebookAttach({project_id,id,expected_revision,path:file})
 }finally{
  await fs.rm(file,{force:true})
  await fs.rmdir(dir)
 }
}
function cancel(h,p){
 const job=jobs.get(h)
 if(!job||job.committing||!['project_id','id','asset_id','request_id'].every(k=>p[k]===job[k]))return {canceled:false}
 job.controller.abort()
 return {canceled:true}
}
async function transcribe(h,p){
 validate(p,['asset_id','language','request_id'])
 const {project_id,id,expected_revision,asset_id,language='auto',request_id}=p
 if(!['auto','zh','en'].includes(language)||typeof asset_id!=='string'||!asset_id||asset_id.length>160||
   typeof request_id!=='string'||!/^[a-zA-Z0-9-]{8,80}$/.test(request_id))throw Error('请重新选择录音和转写语言。')
 if(jobs.has(h))throw Error('另一段录音正在转写，请稍候。')
 const job={project_id,id,asset_id,request_id,controller:new AbortController()}
 jobs.set(h,job)
 const signal=job.controller.signal
 try{
  const record=await capture.writable(h,p)
  if(record.payload.transcripts?.some(t=>t.asset_id===asset_id))throw Error('这段录音已有转写，请核对原件。')
  const source=await capture.asset(h,{project_id,record_id:id,id:asset_id},false,true)
  if(source.record.revision!==expected_revision)throw Error('记录已变化，请重新核对。')
  signal.throwIfAborted()
  const wav=standardWav(source.bytes)
  const speech=require('./speech.cjs')
  speech.validateWav(wav)
  const result=await speech.transcribe(wav,{language,signal})
  signal.throwIfAborted()
  const text=typeof result?.text==='string'?result.text.trim():''
  if(result?.local!==true||!text||text.length>20000||!result.engine||typeof result.engine!=='string'||result.engine.length>100)
   throw Error('本地转写未返回有效文本，请核对原录音或手动补录。')
  await capture.writable(h,p)
  signal.throwIfAborted()
  job.committing=true
  const saved=await h._windowsSaveTranscript({project_id,id,expected_revision,asset_id,text,engine:result.engine})
  return {record:saved,transcripts:saved.payload.transcripts,transcribedCount:1,local:true,cloudExtraction:false}
 }catch(error){
  if(signal.aborted)throw Error('已停止本地转写，录音附件仍保留。')
  throw error
 }finally{jobs.delete(h)}
}
module.exports={wave,standardWav,addRecording,transcribe,cancel}
