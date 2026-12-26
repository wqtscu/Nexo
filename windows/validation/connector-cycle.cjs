'use strict'
// QA only. Exercise the private desktop pipe and actual loopback HTTP
// connection. Never print credentials, change a clipboard or launch Codex.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises'),path=require('node:path')
const {randomBytes}=require('node:crypto')
const {environment,withServer}=require('./desktop-cycle.cjs')
const root=path.resolve(__dirname,'..','..')
async function main(){
 const base=process.env.NEXO_QA_DIRECTORY||(process.platform==='win32'&&process.env.LOCALAPPDATA?
   path.join(process.env.LOCALAPPDATA,'Nexo','qa'):path.join(root,'build','windows-validation'))
 await fs.mkdir(base,{recursive:true,mode:0o700})
 const env=await environment(await fs.mkdtemp(path.join(path.resolve(base),'connector-cycle-')))
 let url,token,seq=0
 async function request(method,params,headers={}){
  return fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...headers},
   signal:AbortSignal.timeout(8000),body:JSON.stringify({jsonrpc:'2.0',method,params,id:++seq})})
 }
 async function rpc(method,params={}){
  const response=await request(method,params)
  assert.equal(response.status,200)
  const body=await response.json()
  assert.ok(!body.error)
  return body.result
 }
 async function tool(name,args={},denied=false){
  const result=await rpc('tools/call',{name,arguments:args})
  assert.equal(!!result.isError,denied,name)
  if(!denied)return JSON.parse(result.content[0].text)
 }
 await withServer(env,async(call,events)=>{
  const status=()=>call('windows.mcpStatus')
  assert.deepEqual(await status(),{active:false})
  const {id}=await call('notebookProjectCreate',{name:'星团光度测量'})
  const other=await call('notebookProjectCreate',{name:'Another QA project'})
  const lib=async name=>(await call('literatureProjectCreate',{name})).project
  const linked=await lib('Photometry'),unrelated=await lib('Unrelated')
  const record=async(project_id,name)=>call('notebookSave',{project_id,payload:{name,status:'running',entryType:'entry',notes:'Offline QA',researchLinks:[]}})
  const own=await record(id,'Review calibration'),hidden=await record(other.id,'Off scope')
  const find=async target=>(await call('nexoMcpScopes')).items.find(i=>i.id===target)
  const approve=({kind,id,name,collectionIds})=>({kind,id,expectedName:name,expectedCollectionIds:collectionIds,confirmed:true})
  const before=approve(await find(id))
  const project=(await call('researchProjects')).projects.find(p=>p.id===id)
  const patch={project_id:id,literatureProjectIds:[linked.id],expected_revision:project.revision,confirmed:true}
  const updated=await call('researchProjectConfigure',patch)
  await assert.rejects(call('nexoMcpStart',before))
  await call('projectVisibility',{projectId:other.id,action:'archive'})
  assert.ok(!await find(other.id))
  const chosen=approve(await find(id))
  await assert.rejects(call('nexoMcpStart',{...chosen,confirmed:false}))
  await assert.rejects(call('nexoMcpStart',{...chosen,expectedName:'Stale'}))
  console.log('PASS connector: starts off, excludes archived projects, stale or unconfirmed selections rejected')
  const copy=(input,host=true)=>call('windows.mcpCopy',input,host?'__host_mcp__:'+randomBytes(16).toString('hex'):undefined)
  async function connect(selection){
   const state=await call('nexoMcpStart',selection)
   assert.deepEqual(state,await status())
   const restored=await call('bootstrap',{summaries:true})
   assert.equal(restored.windowsMcpActive,true)
   assert.deepEqual(Object.keys(state).sort(),['active','collectionIds','scope','url'])
   assert.equal(state.scope.id,selection.id)
   url=state.url
   const target={id:selection.id,kind:selection.kind,url}
   await assert.rejects(copy(target,false))
   await assert.rejects(copy({...target,id:other.id}))
   const config=await copy(target)
   const secret=config.match(/Bearer ([\w-]{43})/)?.[1]
   assert.ok(secret&&config.includes(url)&&!JSON.stringify(state).includes(secret))
   assert.ok(!JSON.stringify(restored).includes(secret))
   token=secret
   return target
  }
  const first=await connect(chosen)
  await assert.rejects(call('nexoMcpStart',chosen))
  await assert.rejects(call('researchProjectConfigure',{...patch,literatureProjectIds:[],expected_revision:updated.revision}))
  await assert.rejects(call('literatureProjectArchive',{projectId:linked.id,archived:true,confirmed:true}))
  await assert.rejects(call('projectVisibility',{projectId:id,action:'archive'}))
  console.log('PASS connector: private configuration, single scope and linked collections locked until disconnect')
  assert.equal((await request('ping',{}, {Authorization:''})).status,401)
  assert.equal((await request('ping',{}, {Origin:'https://example.invalid'})).status,403)
  assert.equal((await rpc('initialize',{protocolVersion:'2025-11-25'})).serverInfo.name,'nexo')
  const tools=async()=>(await rpc('tools/list')).tools.map(t=>t.name)
  assert.ok((await tools()).includes('save_record_draft'))
  const context=await tool('get_context')
  assert.equal(context.scope.id,id)
  assert.deepEqual(context.collections.map(c=>c.id),[linked.id])
  assert.deepEqual((await tool('list_records')).items.map(r=>r.id),[own.id])
  await tool('read_record',{record_id:hidden.id,revision:1},true)
  await tool('list_papers',{collection_id:unrelated.id},true)
  console.log('PASS connector: real HTTP handshake, credential and origin checks, separate project and paper scopes')
  const args={request_id:'qa-plan-A',title:'检查消光校正',notes:'先核查标定和误差，暂不作结论。'}
  const draft=await tool('save_record_draft',args)
  assert.equal(draft.reused,false)
  assert.equal((await tool('save_record_draft',args)).reused,true)
  assert.ok(events.some(e=>e.projectId===id&&e.recordId===draft.id))
  const state=await call('notebookState',{project_id:id})
  assert.equal(state.records.filter(r=>r.state==='draft'&&r.id===draft.id).length,1)
  assert.equal(state.records.find(r=>r.id===own.id).revision,own.revision)
  console.log('PASS connector: one reviewable experiment draft, event delivered, repeat request idempotent, original unchanged')
  await call('nexoMcpStop')
  assert.equal((await call('bootstrap',{summaries:true})).windowsMcpActive,false)
  await assert.rejects(copy(first))
  await assert.rejects(request('ping'))
  const old=token
  await connect(approve(await find(linked.id)))
  assert.ok(old!==token)
  assert.equal((await request('ping',{}, {Authorization:'Bearer '+old})).status,401)
  assert.ok(!(await tools()).includes('save_record_draft'))
  assert.equal((await tool('list_papers')).collectionId,linked.id)
  await tool('save_record_draft',args,true)
  await tool('list_records',{},true)
  console.log('PASS connector: old token revoked and collection-only tools cannot inspect records or write drafts')
 })
 await assert.rejects(request('ping'))
 await withServer(env,async call=>assert.deepEqual(await call('windows.mcpStatus'),{active:false}))
 console.log('PASS connector: exit closes listener, new process starts without any grant')
}
main().catch(error=>{console.error(error.stack||error.message);process.exitCode=1})
