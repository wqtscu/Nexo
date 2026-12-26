'use strict'
// PCM goes to a single bounded local process over stdin. No path, program,
// model or transcript is supplied by the renderer, and no chat WAV is stored.
const crypto=require('node:crypto'),fs=require('node:fs/promises'),path=require('node:path')
const {spawn}=require('node:child_process')
const dir=path.resolve(__dirname,'../runtime/speech'),manifest=require('./speech-runtime.json')
const engine='whisper.cpp '+manifest.version+' / base q5_1'
const fileLimit=44+600*32000
const requests=new WeakMap(),children=new Set()
let busy=false
function validateWav(b){
 if(!Buffer.isBuffer(b)||b.length<44+3200||b.length>fileLimit||b.length%2||
    b.toString('latin1',0,4)!=='RIFF'||b.readUInt32LE(4)!==b.length-8||b.toString('latin1',8,16)!=='WAVEfmt '||
    b.readUInt32LE(16)!==16||b.readUInt16LE(20)!==1||b.readUInt16LE(22)!==1||
    b.readUInt32LE(24)!==16000||b.readUInt32LE(28)!==32000||b.readUInt16LE(32)!==2||
    b.readUInt16LE(34)!==16||b.toString('latin1',36,40)!=='data'||b.readUInt32LE(40)!==b.length-44)
  throw Error('请检查录音时长与格式，需 0.1 秒至 10 分钟的单声道 16 kHz PCM16 WAV。')
 let peak=0
 for(let i=44;i<b.length;i+=2)peak=Math.max(peak,Math.abs(b.readInt16LE(i)))
 if(peak<12)throw Error('没有检测到有效声音，请检查麦克风或录音。')
 return b.length-44
}
function program(){
 if(process.platform==='win32'&&process.arch==='x64')return path.join(dir,'whisper-cli.exe')
 // Mac verification may only use the identically versioned test build.
 if(process.platform==='darwin'&&process.env.NEXO_QA_WHISPER&&path.isAbsolute(process.env.NEXO_QA_WHISPER))return process.env.NEXO_QA_WHISPER
 throw Error('本地语音需要 Windows x64 版本的 Nexo。')
}
async function files(verify){
 const root=await fs.lstat(dir)
 if(!root.isDirectory()||root.isSymbolicLink())throw Error('语音目录异常')
 for(const [name,hash] of Object.entries(manifest.files)){
  if(name==='jfk.wav'||name.endsWith('.txt'))continue
  const file=path.join(dir,name),stat=await fs.lstat(file)
  if(!stat.isFile()||stat.size>60000000||!stat.size||(verify&&crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')!==hash))
   throw Error('语音文件校验失败')
 }
 return program()
}
async function status(){
 try{await files(false);return {ready:true,engine,local:true}}
 catch{return {ready:false,engine,local:true}}
}
async function transcribe(bytes,{language='auto',signal}={}){
 if(busy)throw Error('有另一段录音正在转写，请稍后再试。')
 if(!['auto','en','zh'].includes(language))throw Error('请选择识别语言。')
 validateWav(bytes)
 signal?.throwIfAborted()
 busy=true
 try{
  const exe=await files(true).catch(()=>{throw Error('本地语音组件未就绪或校验失败，请核对安装包。')})
  signal?.throwIfAborted()
  const home=path.join(dir,'..','python'),env={OMP_NUM_THREADS:'4',LANG:'en_US.UTF-8'}
  if(process.platform==='win32'){
   env.SystemRoot=process.env.SystemRoot
   env.WINDIR=process.env.WINDIR||env.SystemRoot
   env.PATH=[home,path.join(home,'Lib','site-packages','sklearn','.libs'),path.join(env.SystemRoot,'System32')].join(';')
  }
  const text=await new Promise((resolve,reject)=>{
   // In v1.8.4, input '-' implicitly selects output '-', which suppresses the
   // text callback. Supplying a basename with no output flags keeps stdout on.
   // The CLI uses the Windows ANSI command line. Read the scientific vocabulary as UTF-8.
   const args=language==='zh'?['@zh-speech.rsp']:['-m',manifest.model,'-f','-','-of','nexo','-ng','-l',language,'-t','4','-nt','-np']
   const child=spawn(exe,args,{cwd:dir,env,stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false})
   children.add(child)
   let timedOut=false,failed=false,size=0
   const chunks=[],stop=()=>child.kill('SIGKILL')
   const timer=setTimeout(()=>{timedOut=true;stop()},240000)
   signal?.addEventListener('abort',stop,{once:true})
   child.stdout.on('data',chunk=>{
    size+=chunk.length
    if(size>120000){failed=true;stop()}else chunks.push(chunk)
   })
   child.once('error',()=>{failed=true})
   child.stdin.once('error',()=>{failed=true;stop()})
   child.once('close',code=>{
    children.delete(child);clearTimeout(timer);signal?.removeEventListener('abort',stop)
    if(signal?.aborted)return reject(Error('本地转写已取消'))
    if(timedOut)return reject(Error('本地转写超时，请分段处理。'))
    if(failed||code!==0)return reject(Error('语音引擎运行失败。请检查处理器支持和随包依赖。'))
    const result=Buffer.concat(chunks).toString('utf8').trim()
    if(!result||result.length>20000||/^\[BLANK_AUDIO\]$/i.test(result))return reject(Error('没有识别到有效语音，或文本过长，请分段核对。'))
    resolve(result)
   })
   child.stdin.end(bytes)
  })
  return {text,engine:language==='zh'?engine+' · 中文科研词汇':engine,local:true}
 }finally{busy=false}
}
async function chat(h,method,p){
 const active=requests.get(h)
 if(method==='voiceBegin'){
  if(p.confirmed!==true||Object.keys(p).some(k=>k!=='confirmed'))throw Error('请确认启动本地转写')
  if(active&&(active.started||active.expiry>Date.now()))throw Error('请先结束之前的语音输入。')
  if(!(await status()).ready)throw Error('本地语音不可用，请检查随包组件。')
  if(requests.get(h)!==active)throw Error('语音请求已改变')
  const token=crypto.randomUUID()
  requests.set(h,{token,expiry:Date.now()+60000,controller:new AbortController()})
  return {token,local:true}
 }
 if(!active||active.token!==p.token)throw Error('录音已结束或失效')
 if(p.cancel===true){
  active.controller.abort();requests.delete(h);return {cancelled:true}
 }
 if(active.started)throw Error('录音正在转写')
 active.started=true
 try{
  if(active.expiry<Date.now()||p.confirmed!==true||Object.keys(p).some(k=>!['token','confirmed','language','wav'].includes(k))||
    typeof p.wav!=='string'||p.wav.length>4*Math.ceil(fileLimit/3))throw Error('请重新确认要转写的录音。')
  const bytes=Buffer.from(p.wav,'base64')
  if(bytes.toString('base64')!==p.wav)throw Error('录音数据不完整')
  const result=await transcribe(bytes,{language:p.language,signal:active.controller.signal})
  active.controller.signal.throwIfAborted()
  return result
 }finally{if(requests.get(h)===active)requests.delete(h)}
}
function shutdown(){for(const child of children)child.kill('SIGKILL')}
module.exports={validateWav,status,transcribe,chat,shutdown}
