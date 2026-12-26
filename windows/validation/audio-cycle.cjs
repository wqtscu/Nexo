'use strict'
// Runs in a throw-away profile with deterministic waveforms. The only stub is
// the local recognizer response, installed in this test process for this run.
const assert=require('node:assert/strict')
const {randomUUID,createHash}=require('node:crypto')
const path=require('node:path'),fs=require('node:fs/promises')
const {isolatedStudio}=require('./isolated-studio.cjs')
const audio=require('../audio.cjs')
const pass=label=>console.log('PASS',label)
function tone(hz=16000,channels=1,amplitude=14000){
 const stride=2*channels,frames=hz/2,len=stride*frames
 const b=Buffer.alloc(44+len)
 b.write('RIFF');b.writeUInt32LE(36+len,4);b.write('WAVEfmt ',8)
 b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(channels,22)
 b.writeUInt32LE(hz,24);b.writeUInt32LE(stride*hz,28);b.writeUInt16LE(stride,32)
 b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(len,40)
 for(let i=0;i<frames;i++)for(let j=0;j<channels;j++)
   b.writeInt16LE(Math.round(amplitude*Math.sin(2*Math.PI*400*i/hz)),44+i*stride+2*j)
 return b
}
async function main(){
 const {qa,run}=await isolatedStudio('audio')
 const speech=require('../speech.cjs')
 const moduleRef=require.cache[require.resolve('../speech.cjs')]
 const recording=tone(),stereo=tone(44100,2)
 assert.deepEqual(audio.standardWav(recording),recording)
 for(const rate of [8000,11024,16000,22050,44100,48000,96000]){
  const b=audio.standardWav(tone(rate,2))
  speech.validateWav(b)
  assert.equal(b.length,recording.length)
  let error=0
  for(let i=44;i<b.length;i+=2)error+=Math.abs(b.readInt16LE(i)-recording.readInt16LE(i))
  assert(error/8000<800)
 }
 const wrong=Buffer.from(recording);wrong.writeUInt32LE(0xffffffff,40)
 for(const b of [wrong,recording.subarray(0,37),Buffer.alloc(100)])assert.throws(()=>audio.wave(b))
 pass('deterministic 8–96 kHz PCM downmix/resampling, malformed WAV rejection')
 const payload={name:'实验复核 · 合成验证',entryType:'entry',status:'complete',researchLinks:[],notes:'保留原始记录',
  structuredExperiment:{schemaVersion:1,domain:'general',role:'researcher',sampleId:'A01',fields:{},steps:[]}}
 const expected='合成转写。环境温度 23.6 °C，相对湿度 41 %RH。'
 let pending,invoked=0
 const stub=async(wav,options)=>{
  ++invoked
  speech.validateWav(wav)
  if(pending)return pending(options)
  assert.equal(options.language,'zh')
  assert.deepEqual(wav,audio.standardWav(stereo))
  return {text:expected,engine:'synthetic-response',local:true}
 }
 moduleRef.exports={...speech,transcribe:stub}
 try{
  const saved=await run(async call=>{
   const project_id=(await call('notebookProjectCreate',{name:'合成声学实验'})).id
   const first=await call('notebookSave',{project_id,payload})
   const other=await call('notebookSave',{project_id,payload:{...payload,name:'对照组'}})
   const target={project_id,id:first.id}
   const args={...target,expected_revision:first.revision,confirmed:true,wav:recording.toString('base64')}
   const add=p=>call('windows.addRecording',{...args,...p})
   for(const changes of [{confirmed:false},{expected_revision:0},{path:'x.wav'},{wav:'AA=='},{wav:args.wav+'!!!='},{wav:stereo.toString('base64')}])await assert.rejects(add(changes))
   await assert.rejects(call('_windowsSaveTranscript',{...args,text:'untrusted'}))
   await assert.rejects(call('notebookSave',{...target,expected_revision:first.revision,payload:{transcripts:[]}}))
   pass('recording confirmation and scope, forged machine origin, arbitrary path and noncanonical audio denied')
   const second=await add({})
   const recorded=second.payload.attachment_ids[0]
   assert.equal(second.revision,first.revision+1)
   await assert.rejects(add({}))
   const open=(id,record_id=first.id)=>call('labOpenRecordAsset',{project_id,id,record_id})
   const file=await open(recorded)
   assert.match(file.name,/^录音-.*\.wav$/)
   assert.equal(file.mime,'audio/wav');assert.equal(file.base64,args.wav)
   assert(!(await fs.readdir(process.env.VOLTF_NATIVE_DATA)).some(s=>s.startsWith('audio-')))
   await assert.rejects(open(recorded,other.id))
   pass('generated recording filename, exact WAV export, scratch cleanup and cross-record denial')
   const original=path.join(qa,'原始合成片段.WAV')
   await fs.writeFile(original,wrong)
   const attach=()=>call('notebookAttach',{...target,expected_revision:second.revision,path:original})
   await assert.rejects(attach())
   await fs.writeFile(original,stereo)
   const third=await attach()
   const asset_id=third.payload.attachment_ids.find(k=>k!==recorded)
   assert(asset_id)
   assert.equal((await open(asset_id)).base64,stereo.toString('base64'))
   assert(!third.payload.transcripts)
   assert.equal(invoked,0)
   pass('synthetic stereo import preserves original and never auto-transcribes')
   const job={...target,asset_id,language:'zh',expected_revision:third.revision,confirmed:true,request_id:randomUUID()}
   const transcribe=p=>call('notebookTranscribeLocal',{...job,...p})
   for(const changes of [{confirmed:false},{expected_revision:first.revision},{language:'xx'},{text:'untrusted'},{engine:'x'},{id:other.id,expected_revision:other.revision},{asset_id:'unrelated'}])await assert.rejects(transcribe(changes))
   const blob=path.join(process.env.VOLTF_NATIVE_DATA,'research-workbench','blobs',file.sha256+'.wav')
   // Emulate a modified read in this isolated worker without changing a
   // protected archive or file permissions, including Windows read-only files.
   const readFile=fs.readFile
   fs.readFile=async(file,...args)=>path.relative(blob,file)===''?tone(16000,1,9000):readFile(file,...args)
   try{await assert.rejects(transcribe({asset_id:recorded}),/校验/)}finally{fs.readFile=readFile}
   assert.equal(invoked,0)
   pass('revision, membership, language, confirmation, injected result and changed asset rejected before recognition')
   const stop={...target,asset_id,request_id:job.request_id}
   pending=async({signal})=>{
    assert.equal((await call('windows.cancelTranscription',{...stop,request_id:'invalid'})).canceled,false)
    assert(!signal.aborted)
    await assert.rejects(transcribe({}),/正在转写/)
    assert.equal((await call('windows.cancelTranscription',stop)).canceled,true)
    assert(signal.aborted)
    return {text:expected,local:true,engine:'mock'}
   }
   await assert.rejects(transcribe({}),/已停止/)
   assert.equal((await call('windows.cancelTranscription',stop)).canceled,false)
   const get=async()=>(await call('notebookState',{project_id})).records.find(r=>r.id===target.id)
   assert.equal((await get()).revision,third.revision)
   pass('single active request, exact stop token and no writes after canceled response')
   pending=async()=>({text:' ',local:true,engine:'mock'})
   await assert.rejects(transcribe({}),/有效文本/)
   pending=async()=>({text:'test',local:false,engine:'mock'})
   await assert.rejects(transcribe({}),/有效文本/)
   pending=async()=>{
    await call('notebookSave',{...target,expected_revision:third.revision,payload:{name:'识别时更新标题'}})
    return {text:expected,engine:'mock',local:true}
   }
   await assert.rejects(transcribe({}),/版本冲突/)
   const latest=await get()
   assert(!latest.payload.transcripts)
   assert.equal(latest.payload.name,'识别时更新标题')
   pass('empty and nonlocal output refused, concurrent revision retained')
   pending=null
   const r=await transcribe({expected_revision:latest.revision})
   assert(r.local&&!r.cloudExtraction&&r.transcribedCount===1)
   assert.deepEqual(r.transcripts,[{asset_id,text:expected,engine:'synthetic-response',status:'machine_transcript'}])
   assert.deepEqual(r.record.payload.structuredExperiment.fields,{})
   await assert.rejects(transcribe({expected_revision:r.record.revision}),/已有转写/)
   const found=await call('notebookStructuredCandidates',target)
   assert(found.candidates.some(c=>c.source==='transcript:'+asset_id&&c.key==='temperature'&&c.value===23.6))
   assert.equal((await get()).revision,r.record.revision)
   pass('synthetic recognizer response persisted by backend, no duplicate or automatic field writes, candidates tied to source')
   const rev=await call('notebookSave',{...target,expected_revision:r.record.revision,payload:{captureText:'人工校对'}})
   assert.deepEqual(rev.payload.transcripts,r.transcripts)
   const history=await call('notebookHistory',target)
   assert.deepEqual(history.revisions.find(x=>x.revision===r.record.revision).payload.transcripts,r.transcripts)
   assert.deepEqual(await fs.readFile(original),stereo)
   return {target,transcripts:r.transcripts}
  })
  await run(async call=>{
   const state=await call('notebookState',{project_id:saved.target.project_id})
   const record=state.records.find(r=>r.id===saved.target.id)
   assert.deepEqual(record.payload.transcripts,saved.transcripts)
   assert.equal(record.payload.notes,payload.notes)
   assert.equal(record.payload.captureText,'人工校对')
   assert.deepEqual(record.payload.structuredExperiment.fields,{})
   pass('history, correction and restarted session retain machine transcript, source and typed notes')
  })
 }finally{moduleRef.exports=speech}
 // Optional integration probe uses only the shipped, digest-checked sample.
 if(process.argv.includes('--public-sample')){
  const original=path.resolve(__dirname,'../../runtime/speech/jfk.wav')
  const bytes=await fs.readFile(original)
  const hash=createHash('sha256').update(bytes).digest('hex')
  assert.equal(hash,require('../speech-runtime.json').files['jfk.wav'])
  const real=await run(async call=>{
   const status=await call('labSpeechState')
   assert(status.local&&status.ready,'Local speech runtime unavailable')
   const project_id=(await call('notebookProjectCreate',{name:'公开样音 · 离线集成验证'})).id
   const exercise={...payload,name:'Whisper 公开录音校对',notes:'公开样音测试，无用户音频。'}
   const initial=await call('notebookSave',{project_id,payload:exercise})
   const target={project_id,id:initial.id}
   const attached=await call('notebookAttach',{...target,expected_revision:initial.revision,path:original})
   const asset_id=attached.payload.attachment_ids[0]
   const result=await call('notebookTranscribeLocal',{...target,asset_id,confirmed:true,request_id:randomUUID(),expected_revision:attached.revision,language:'en'})
   const transcript=result.transcripts[0]
   assert(result.local&&!result.cloudExtraction)
   assert.equal(transcript.engine,status.engine)
   assert.equal(transcript.status,'machine_transcript')
   assert.equal(transcript.asset_id,asset_id)
   assert.match(transcript.text,/country/i)
   assert.match(transcript.text,/ask/i)
   assert.equal(result.record.payload.notes,exercise.notes)
   console.log('engine',status.engine,'sample',hash,'recognized characters',transcript.text.length)
   pass('public jfk.wav verified, real local transcription committed to linked asset')
   return {target,asset_id,transcript}
  })
  await run(async call=>{
   const {project_id,id}=real.target
   const history=await call('notebookHistory',real.target)
   const state=await call('notebookState',{project_id})
   const record=state.records.find(r=>r.id===id)
   assert.deepEqual(record.payload.transcripts,[real.transcript])
   assert.deepEqual(history.revisions.find(r=>r.revision===record.revision).payload.transcripts,[real.transcript])
   const exported=await call('labOpenRecordAsset',{project_id,record_id:id,id:real.asset_id})
   assert.equal(exported.sha256,hash)
   assert.deepEqual(Buffer.from(exported.base64,'base64'),bytes)
   assert.equal((await call('settingsGet')).usage.requests,0)
   pass('reopened local speech result, history, byte-exact public sample and zero model requests')
  })
 }
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1})
