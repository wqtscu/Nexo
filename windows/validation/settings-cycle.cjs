'use strict'
// Only synthetic credentials, counters and trash in a newly allocated profile.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const fs=require('node:fs/promises'),path=require('node:path')
const {spawn}=require('node:child_process')
const {environment,withServer}=require('./desktop-cycle.cjs')
const root=path.resolve(__dirname,'../..')
const pass=label=>console.log('PASS',label)
const privateId=()=>'__host_key__:'+randomUUID().replaceAll('-','')
async function verifyClient(toml,env){
 const fields=Object.fromEntries(toml.split('\n').slice(1).map(row=>{
  const i=row.indexOf(' = ')
  return [row.slice(0,i),JSON.parse(row.slice(i+3))]
 }))
 assert.equal(fields.command,process.execPath)
 assert.deepEqual(fields.args,[path.join(root,'app/workflows/cli.cjs'),'mcp'])
 assert.equal(fields['env.NEXO_WORKFLOW_DATA'],env.NEXO_WORKFLOW_DATA)
 assert.equal(fields['env.NEXO_WORKFLOW_PYTHON'],env.VOLTF_PYTHON)
 const child=spawn(fields.command,fields.args,{env,windowsHide:true,stdio:['pipe','pipe','pipe'],cwd:root})
 const lines=require('node:readline').createInterface({input:child.stdout})[Symbol.asyncIterator]()
 const done=new Promise((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject)})
 child.stderr.resume()
 const timer=setTimeout(()=>child.kill(),45000)
 let id=0
 async function rpc(method,params={}){
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')
  const row=JSON.parse((await lines.next()).value)
  assert.equal(row.id,id)
  assert(!row.error&&!row.result.isError)
  return row.result
 }
 try{
  assert((await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'qa',version:'1'}})).capabilities.tools)
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
  const {tools}=await rpc('tools/list')
  assert(tools.some(x=>x.name==='workflow_list'))
  assert((await rpc('tools/call',{name:'workflow_list',arguments:{}})).content.length)
 }finally{child.stdin.end();await done;clearTimeout(timer)}
}
async function main(){
 const base=process.env.NEXO_QA_DIRECTORY||(process.platform==='win32'&&process.env.LOCALAPPDATA?
  path.join(process.env.LOCALAPPDATA,'Nexo','qa'):path.join(root,'build','windows-validation'))
 await fs.mkdir(base,{recursive:true,mode:0o700})
 const env=await environment(await fs.mkdtemp(path.join(path.resolve(base),'settings-cycle-')))
 const file=path.join(env.VOLTF_NATIVE_DATA,'settings.json')
 const usage={requests:2,reported:1,prompt:41,completion:9,total:50,cacheHit:20,cacheMiss:21,last:{at:123456,total:50,model:'offline-fixture'}}
 await fs.writeFile(file,JSON.stringify({networkMode:'offline',usage,qwenRegion:'intl'}),{flag:'wx'})
 await fs.writeFile(path.join(env.VOLTF_NATIVE_DATA,'model-keys.json'),JSON.stringify({schema:1,providers:{qwen:{apiKey:'',region:'cn'}}}),{flag:'wx'})
 let saved,retained,config
 const key='qa-'+randomUUID(),params={provider:'deepseek',apiKey:key}
 await withServer(env,async call=>{
  const s=await call('settingsGet')
  assert.equal(s.chatStoragePath,env.VOLTF_NATIVE_DATA)
  assert.deepEqual(s.usage,usage)
  assert.equal(s.keyFile.qwenRegion,'cn')
  assert.equal(s.qwenRegion,'intl')
  pass('empty compatibility key does not override active Qwen region')
  await assert.rejects(call('usageReset',{requests:2,at:usage.last.at}))
  await assert.rejects(call('usageReset',{requests:1,at:usage.last.at,confirmed:true}))
  await assert.rejects(call('usageReset',{requests:2,at:1,confirmed:true}))
  assert.deepEqual((await call('settingsGet')).usage,usage)
  assert.equal((await call('usageReset',{requests:2,at:usage.last.at,confirmed:true})).usage.requests,0)
  pass('usage display source, stale snapshot rejection and scoped reset')
  await assert.rejects(call('credentialsSave',params))
  await assert.rejects(call('credentialsKeychainLoad',params))
  assert.equal(await call('credentialsKeychainLoad',params,privateId()),true)
  const source=async()=>(await call('settingsGet')).credentialSources.deepseek
  assert.equal(await source(),'keychain')
  assert.equal(await call('credentialsSave',{...params,apiKey:key+'-temp'},privateId()),true)
  assert.equal(await source(),'temporary')
  assert.equal(await call('credentialsKeychainLoad',{...params,supersedesTemporary:true},privateId()),true)
  assert.equal(await source(),'keychain')
  await call('credentialsSave',params,privateId())
  assert(!JSON.stringify(await call('bootstrap')).includes(key))
  assert(!(await fs.readFile(file,'utf8')).includes(key))
  pass('private key route, temporary override and restore without returning secrets')
  await assert.rejects(call('marketMCPConfig'))
  config=await call('marketMCPConfig',{confirmed:true})
  assert.deepEqual(Object.keys(config),['toml'])
  assert(!config.toml.includes(key))
  for(const title of ['A','B','C','D']){
   const {id}=await call('createSession')
   await call('renameSession',{id,title})
   await call('deleteSession',{id})
  }
  const {trash}=await call('bootstrap')
  assert.equal(trash.length,4)
  const [restore,keep,a,b]=trash.map(x=>x.id)
  const purge=(ids,confirmed=true)=>call('purgeTrash',{ids,confirmed})
  for(const ids of [[],[a,a],[a,'stale'],[1]])await assert.rejects(purge(ids))
  await assert.rejects(purge([a],false))
  assert.equal((await call('bootstrap')).trash.length,4)
  pass('invalid, duplicate, stale and unconfirmed selections preserve every entry')
  await call('restoreSession',{id:restore})
  await assert.rejects(purge([restore,a]))
  const result=await purge([a,b])
  assert.equal(result.deleted,2);assert.deepEqual(result.failures,[])
  retained=keep;saved=trash[0].title
  pass('selective restore and multi-item purge with stale ID protection')
 })
 await withServer(env,async call=>{
  const b=await call('bootstrap')
  assert.equal(b.settings.credentialSources.deepseek,undefined)
  assert.equal(b.settings.usage.requests,0)
  assert.deepEqual(b.trash.map(t=>t.id),[retained])
  assert(b.sessions.some(s=>s.title===saved))
  assert.equal((await call('purgeTrash',{confirmed:true,ids:[retained]})).deleted,1)
  assert.equal((await call('bootstrap')).trash.length,0)
  pass('restart, temporary key expiry, retained records and empty trash')
 })
 await verifyClient(config.toml,env)
 pass('real workflow MCP stdio initialization, tool discovery and list')
}
main().catch(err=>{console.error(err);process.exitCode=1})
