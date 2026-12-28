'use strict'
// Always start from a fresh, local-only profile. No user folders, credentials, or remote model calls.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const root=path.resolve(__dirname,'../..')
const windows=process.platform==='win32'

async function isolatedStudio(label,dialog=async()=>({canceled:true})){
 assert(['method','project','figure','evidence','battery','research','dots','market','particle','richtext','assembly','refinement','settings','library','source','audio','voice'].includes(label))
 const base=process.env.NEXO_QA_DIRECTORY||(windows&&process.env.LOCALAPPDATA?
   path.join(process.env.LOCALAPPDATA,'Nexo','qa'):path.join(root,'build','windows-validation'))
 await fs.mkdir(base,{recursive:true,mode:0o700})
 const qa=await fs.mkdtemp(path.join(path.resolve(base),label+'-cycle-'))
 console.log(label+' cycle',process.platform,process.arch,'QA',qa)
 // Windows resolves native known folders beneath USERPROFILE. Keep the disposable
 // profile short enough for the Framework runtime cache, separate from QA evidence.
 const folders={}
 if(windows){
  // A nested acceptance directory can exceed MAX_PATH once .NET appends the
  // pinned Python package tree. Keep evidence in qa and the profile in TEMP.
  const profile=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'nexo-qa-'))
  folders.USERPROFILE=profile
  folders.LOCALAPPDATA=path.join(profile,'AppData','Local')
  folders.APPDATA=path.join(profile,'AppData','Roaming')
  process.once('exit',()=>require('node:fs').rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100}))
 }
 for(const key of ['HOME','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','TMPDIR','XDG_CACHE_HOME','MPLCONFIGDIR','VOLTF_NATIVE_DATA','NEXO_WORKFLOW_DATA']){
  process.env[key]=folders[key]||path.join(qa,key)
  await fs.mkdir(process.env[key],{recursive:true,mode:0o700})
 }
 const python=windows?path.join(root,'runtime','python','python.exe'):path.join(root,'runtime','darwin-'+process.arch,'python','bin','python3')
 await fs.access(python)
 Object.assign(process.env,{VOLTF_ROOT:root,VOLTF_PYTHON:python,VOLTF_NODE:process.execPath,NEXO_NATIVE_UI:'1',NEXO_STORE_BUILD:'0',
  NEXO_WORKFLOW_PYTHON:python,PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'})
 const {dispatch}=require('../protocol.cjs')
 const {createStudio}=require('../../shared/studio-core.cjs')
 const dataRoot=process.env.VOLTF_NATIVE_DATA
 await fs.writeFile(path.join(dataRoot,'settings.json'),JSON.stringify({networkMode:'offline',preferences:{language:'zh-Hans',providerSharksEnabled:false}}),{flag:'wx'})
 async function run(task){
  const studio=createStudio({projectRoot:root,dataRoot,workflowData:process.env.NEXO_WORKFLOW_DATA,storeBuild:false,initialLanguage:'zh-Hans',
   agentCatalog:path.join(root,'resources','agent-catalog'),emit(){},dialog,openExternal:async()=>{throw Error('Unexpected network request')}})
  try{
   await studio.initialize()
   const call=(method,params={})=>dispatch(studio.handlers,{id:randomUUID(),method,params})
   assert.equal((await call('bootstrap',{summaries:true})).settings.networkMode,'offline')
   return await task(call)
  }finally{await studio.close()}
 }
 return {run,qa}
}
module.exports={isolatedStudio}
