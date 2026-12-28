'use strict'
// Optional offline end-to-end test in an extracted Windows package.
// Uses the real local UI, its authenticated API and the isolated scientific worker.
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {spawn}=require('node:child_process')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {setTimeout:delay}=require('node:timers/promises')
const {dispatch}=require('../protocol.cjs')
const {createLibrary}=require('../../app/workflows/library.cjs')
const {addComponent}=require('../../app/workflows/components.cjs')
const {install}=require('../../app/workflows/workbench-market.cjs')
const {refOf}=require('../../app/workflows/contract.cjs')
const {windowsEnvironment}=require('../../app/runtime/platform.cjs')
const projectRoot=path.resolve(__dirname,'../..')
const python=process.env.NEXO_GRADIO_PYTHON || path.join(process.env.LOCALAPPDATA,'Nexo/runtimes/gradio-6.8.0/python.exe')

async function predict(args,work,script){
 const client=[
  'from gradio_client import Client, handle_file',
  'from pathlib import Path',
  'import sys, json',
  's=json.load(sys.stdin)',
  'c=Client(s["url"],auth=("nexo",s["password"]),verbose=False,download_files=Path.cwd())',
  ...script,
  'c.close()'
 ].join('\n')
 await new Promise((resolve,reject)=>{
  const p=spawn(python,['-I','-B','-X','utf8','-c',client],{cwd:work,windowsHide:true,
   timeout:960000,stdio:['pipe','ignore','ignore'],
   env:{...windowsEnvironment(python,process.env,work),HF_HUB_OFFLINE:'1',GRADIO_ANALYTICS_ENABLED:'False',NO_PROXY:'127.0.0.1,localhost'}})
  p.once('error',reject)
  p.stdin.on('error',()=>{})
  p.stdin.end(JSON.stringify(args))
  p.once('close',code=>code===0?resolve():reject(Error('Gradio client failed ('+code+')')))
 })
}

async function main(){
 assert.equal(process.platform,'win32')
 assert.ok(path.isAbsolute(python))
 await fs.access(python)
 const work=await fs.mkdtemp(path.join(os.tmpdir(),'nexo-gradio-'))
 const directory=path.join(work,'workflow-data'),cache=path.join(directory,'application-cache')
 const handlers={}
 let close,library
 try{
  library=createLibrary({projectRoot,directory})
  close=install({handlers,options:{projectRoot,dataRoot:work,workflowData:directory}})
  async function run(params,script){
   const reply=await dispatch(handlers,{id:randomUUID(),method:'windows.workflowApp',params},async(method,args)=>{
    assert.equal(method,'workflowApp')
    const response=await fetch(args.url+'/config',{redirect:'manual',signal:AbortSignal.timeout(5000)})
    assert.ok([401,403].includes(response.status))
    await predict(args,work,script)
    return {closed:true}
   })
   assert.deepEqual(reply,{closed:true})
   for(let n=0;n<120&&(await fs.readdir(cache)).length;n++)await delay(125)
   assert.deepEqual(await fs.readdir(cache),[])
  }
  const {workflow}=addComponent({component:'parameter'})
  workflow.interface='gradio'
  workflow.presentation={sliders:{value:{min:1,max:20,step:1}},runLabel:'运行计算',layout:'columns'}
  const {id,revision}=library.saveDraft({workflow})
  await run({id,revision},[
   'assert any(x["type"]=="slider" for x in c.config["components"])',
   'assert c.predict(17,api_name="/run")==17'
  ])
  assert.equal(handlers.marketLastTrial({id}).status,'passed')
  console.log('PASS saved draft, slider, 17, trial history and cleanup')
  const read=addComponent({component:'read'})
  const csv=addComponent({...read,component:'export'}).workflow
  csv.interface='gradio'
  csv.presentation={hiddenOutputs:['values']}
  const doc=JSON.parse(await fs.readFile(path.join(projectRoot,'resources/agent-catalog/region-measurement.nexoagent'),'utf8'))
  doc.agent.id=csv.id
  doc.agent.title=csv.title='单列文件复核'
  doc.agent.description=csv.description
  doc.workflow.workflows=[csv]
  doc.workflow.entry=doc.agent.workflow=refOf(csv)
  library.installAgent(doc)
  await fs.writeFile(path.join(work,'测量.csv'),'3.5\n-2\n11\n')
  await run({workflow:doc.agent.workflow},[
   'out=c.predict(handle_file(str(Path("测量.csv").resolve())),api_name="/run")',
   'assert Path(out).resolve().is_relative_to(Path.cwd())',
   'assert [float(s) for s in Path(out).read_text().splitlines()]==[3.5,-2,11]'
  ])
  console.log('PASS installed release, authenticated upload, hidden port, CSV download and cleanup')
 }finally{
  close?.()
  library?.close()
  await fs.rm(work,{recursive:true,force:true,maxRetries:10,retryDelay:250})
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1})
