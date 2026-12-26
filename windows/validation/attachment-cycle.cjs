'use strict'
// Offline desktop acceptance through the same JSON-lines bridge used by Nexo.exe.
// Use a fresh QA profile for both launches. No user library, accounts or model calls.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {spawn}=require('node:child_process')
const {createHash}=require('node:crypto')
const {createInterface}=require('node:readline')
const root=path.resolve(__dirname,'..','..')
const windows=process.platform==='win32'
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')

async function environment(qa){
  const env={}
  for(const key of ['SYSTEMROOT','WINDIR','SYSTEMDRIVE','COMSPEC','LANG','LC_ALL']){
    if(process.env[key])env[key]=process.env[key]
  }
  for(const [key,dir] of Object.entries({
    HOME:'home',USERPROFILE:'home',LOCALAPPDATA:'local',APPDATA:'roaming',
    TMPDIR:'tmp',TEMP:'tmp',TMP:'tmp',XDG_CACHE_HOME:'cache',XDG_CONFIG_HOME:'config',
    VOLTF_NATIVE_DATA:'native',NEXO_WORKFLOW_DATA:'workflows',MPLCONFIGDIR:'matplotlib'
  })){
    env[key]=path.join(qa,dir)
    await fs.mkdir(env[key],{recursive:true,mode:0o700})
  }
  const python=windows?path.join(root,'runtime','python','python.exe'):
    path.join(root,'runtime','darwin-'+process.arch,'python','bin','python3')
  await fs.access(python)
  env.PATH=windows?[path.dirname(python),path.join(env.SYSTEMROOT,'System32'),env.SYSTEMROOT].join(';'):'/usr/bin:/bin'
  return Object.assign(env,{VOLTF_PYTHON:python,VOLTF_NODE:process.execPath,NEXO_WORKFLOW_PYTHON:python,
    PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'})
}

async function withServer(env,test){
  const child=spawn(process.execPath,[path.join(root,'windows','server.cjs')],{
    env,cwd:root,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']
  })
  let sequence=0,active,failure,stderr=''
  function fail(error){
    failure??=error
    active?.reject(failure)
    active=null
  }
  child.on('error',fail)
  child.stdin.on('error',fail)
  child.stderr.setEncoding('utf8')
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-1500)})
  const exited=new Promise(resolve=>child.once('close',(code,signal)=>{
    if(active||code!==0)fail(Error('Server exited '+(signal||code)+' '+stderr))
    resolve()
  }))
  createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
    try{
      const packet=JSON.parse(line)
      if(packet.event==='host')throw Error('Unexpected host request '+packet.method)
      if(packet.event)return
      if(!active||packet.id!==active.id)throw Error('Unexpected desktop reply')
      const task=active
      active=null
      if(packet.error)task.reject(Error(task.method+': '+packet.error))
      else task.resolve(packet.result)
    }catch(error){fail(error)}
  })
  async function call(method,params={}){
    if(failure)throw failure
    assert(!active,'Desktop cycle requests are sequential')
    const id='attachments-'+(++sequence)
    const timer=setTimeout(()=>fail(Error(method+' timed out. '+stderr)),120000)
    try{
      return await new Promise((resolve,reject)=>{
        active={id,method,resolve,reject}
        child.stdin.write(JSON.stringify({id,method,params})+'\n')
      })
    }finally{clearTimeout(timer)}
  }
  try{
    const boot=await call('bootstrap')
    assert.equal(boot.settings.networkMode,'offline')
    assert.equal(path.resolve(boot.literatureDirectory),path.join(env.VOLTF_NATIVE_DATA,'literature'))
    return await test(call)
  }finally{
    child.stdin.end()
    const timer=setTimeout(()=>child.kill('SIGKILL'),10000)
    await exited
    clearTimeout(timer)
    if(failure)throw failure
  }
}

// Self-contained, generated 3 × 2 pixel fixtures. No account or external files.
const png="iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR42mN0a9rCwMDAwMDAxAADABqGAYDp+9YcAAAAAElFTkSuQmCC"
const jpeg="/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJQD4F//2Q=="

async function main(){
  const base=process.env.NEXO_QA_DIRECTORY||(windows&&process.env.LOCALAPPDATA?
    path.join(process.env.LOCALAPPDATA,'Nexo','qa'):path.join(root,'build','windows-validation'))
  await fs.mkdir(base,{recursive:true,mode:0o700})
  const qa=await fs.mkdtemp(path.join(path.resolve(base),'attachments-'))
  const env=await environment(qa)
  const csv=path.join(qa,'重复测量.csv')
  const lines=['sample_id,temperature,signal']
  for(let i=0;i<122;i++)lines.push(['S-'+i,20+i/8,i*i].join(','))
  await fs.writeFile(csv,lines.join('\n'),{flag:'wx'})
  const expected=sha(await fs.readFile(csv))
  const saved=await withServer(env,async call=>{
    const {id}=await call('createSession')
    const other=(await call('createSession',{excludeId:id})).id
    assert.notEqual(id,other)
    const photos=[]
    for(const [base64,name] of [[png,'截图.png'],[jpeg,'对照.jpg']]){
      const item=await call('importChatImage',{id,base64,name})
      assert.equal(item.name,name)
      assert.equal(item.width,3)
      assert.equal(item.height,2)
      const again=await call('importChatImage',{id,base64,name})
      assert.equal(again.referenceId,item.referenceId)
      const params={id,datasetId:item.referenceId}
      const reply=await call('windows.figure',params)
      assert.equal(reply.mime,base64===png?'image/png':'image/jpeg')
      assert.equal(sha(Buffer.from(reply.base64,'base64')),item.sha256)
      await assert.rejects(call('windows.figure',{...params,id:other}),/当前聊天/)
      await assert.rejects(call('windows.figure',{...params,path:csv}),/标识/)
      await assert.rejects(call('windows.figure',{...params,panelKey:'other'}),/标识/)
      photos.push({id:item.referenceId,mime:item.mime,sha:item.sha256})
    }
    await assert.rejects(call('importChatImage',{id,base64:'invalid!'}))
    await assert.rejects(call('importChatImage',{id,base64:Buffer.from('no image').toString('base64')}))
    assert.equal((await call('referenceIndex',{id})).filter(x=>x.kind==='image').length,2)
    console.log('PASS PNG, JPEG, deduplication, content checks, single ID and conversation scope')
    const result=await call('importPaths',{id,paths:[csv]})
    assert.equal(result.imported,1)
    const refs=await call('referenceIndex',{id})
    const datasetId=refs.find(r=>r.kind==='data' && r.filename==='重复测量.csv')?.id
    assert(datasetId)
    await assert.rejects(call('dataPreview',{id:other,datasetId}))
    await assert.rejects(call('windows.figure',{id,datasetId}))
    for(const [offset,count] of [[0,50],[50,50],[100,22]]){
      const page=await call('dataPreview',{id,datasetId,offset})
      assert.equal(page.rows,122)
      assert.equal(page.preview.length,count)
      assert.equal(page.preview[0].sample_id,'S-'+offset)
    }
    console.log('PASS table preview, three page boundaries, no cross-conversation access')
    return {id,datasetId,photos}
  })
  await withServer(env,async call=>{
    for (const photo of saved.photos) {
      const reopened=await call('windows.figure',{id:saved.id,datasetId:photo.id})
      assert.equal(reopened.mime,photo.mime)
      assert.equal(sha(Buffer.from(reopened.base64,'base64')),photo.sha)
    }
    const last=await call('dataPreview',{id:saved.id,datasetId:saved.datasetId,offset:100})
    assert.equal(last.preview.at(-1).sample_id,'S-121')
  })
  assert.equal(sha(await fs.readFile(csv)),expected)
  console.log('PASS offline restart retained images and table, original CSV bytes unchanged')
}
main().catch(error=>{console.error(error.stack||error.message);process.exitCode=1})
