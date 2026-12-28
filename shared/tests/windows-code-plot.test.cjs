'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs/promises'),path=require('node:path')
const {root,build}=require('./test-paths.cjs')
const {receive,render}=require('../../app/figures/windows-code-plot.cjs')
const encode=value=>Buffer.from(value).toString('base64')
const interaction={'interaction.json':encode('{"objects":[]}')}
const environment={python:'3.12.5',numpy:'2.5.4',matplotlib:'3.10.7',pandas:'3.1.0'}
const report={axes:[],pdfPages:1,environment}
function fixture(){
 const files={...interaction}
 for(const name of ['figure.png','preview.png','figure.pdf','figure.svg'])files[name]=encode('example')
 return files
}
async function folder(t){
 const dir=await fs.mkdtemp(path.join(build,'plot-reply-'))
 t.after(()=>fs.rm(dir,{recursive:true,force:true}))
 return dir
}
test('Windows plot replies cannot pick output paths, replace staged files or inject a package directive',async t=>{
 const dir=await folder(t)
 for(const name of ['../extra','C:\\other','figure.png:extra','plot.py']){
  await assert.rejects(receive(dir,{report,files:{...fixture(),[name]:encode('x')}},false),/未知文件/)
 }
 assert.deepEqual(await fs.readdir(dir),[])
 await assert.rejects(receive(dir,{report:{...report,environment:{...environment,pandas:'1\n--index-url'}},files:fixture()},false),/报告无效/)
 await fs.writeFile(path.join(dir,'interaction.json'),'original')
 await assert.rejects(receive(dir,{files:interaction},true),{code:'EEXIST'})
 assert.equal(await fs.readFile(path.join(dir,'interaction.json'),'utf8'),'original')
})
test('Windows recovery returns just the validated object map and rejects invalid or extra output',async t=>{
 const dir=await folder(t)
 await assert.rejects(receive(dir,{files:fixture()},true),/未知文件/)
 await assert.rejects(receive(dir,{files:{'interaction.json':'not base64'}},true),/无效/)
 await assert.rejects(receive(dir,{files:{'interaction.json':encode('not json')}},true),SyntaxError)
 await receive(dir,{files:interaction},true)
 assert.deepEqual(await fs.readdir(dir),['interaction.json'])
})
test('Windows figure publication keeps the required formats and permits an optional PPTX',async t=>{
 for(const pptx of [false,true]){
  const dir=await folder(t),files=fixture()
  if(pptx)files['figure.pptx']=encode('editable')
  assert.equal(await receive(dir,{files,report},false),report)
  assert.deepEqual((await fs.readdir(dir)).sort(),Object.keys(files).sort())
 }
})
test('Windows plotting stops at an unavailable isolation gate without invoking a local interpreter',async t=>{
 const job=await folder(t),gate=require('../../app/runtime/windows-isolate.cjs')
 for(const d of ['inputs','code/fonts','output'])await fs.mkdir(path.join(job,d),{recursive:true})
 await fs.writeFile(path.join(job,'request.json'),'{}')
 await fs.writeFile(path.join(job,'plot.py'),'pass')
 const execute=t.mock.method(gate,'runIsolatedOperator',()=>{throw Error('unexpected dispatch')})
 t.mock.method(gate,'checkWindowsIsolation',async()=>{throw Error('gate closed')})
 await assert.rejects(render({job,paths:{backendDir:path.resolve(__dirname,'../../backend')},signal:new AbortController().signal}),/gate closed/)
 assert.equal(execute.mock.callCount(),0)
 assert.deepEqual(await fs.readdir(path.join(job,'output')),[])
})

// Run the end-to-end case in the Windows handoff with a manifest-bound helper.
// The source tree deliberately contains no executable or local interpreter.
test('native conversion preserves read-only inputs and a portable four-format project',{
 skip:process.platform!=='win32'||!require('node:fs').existsSync(path.join(root,'Nexo.Isolate.exe'))
},async t=>{
 const dataRoot=await folder(t),sampleFolder=path.join(root,'resources/research')
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit(){},dialog:async()=>({canceled:false,filePaths:[sampleFolder]}),openPath:async()=>{},openExternal:async()=>{throw Error('No external action')}})
 try{
  await studio.initialize()
  const h=studio.handlers
  await h.settingsSave({networkMode:'offline'})
  let s=await h.createSession()
  s=await h.agentGrantFolder({id:s.id})
  const loaded=await h.importFiles({id:s.id,rootId:s.agentFolders[0].id,files:[{path:'iris.csv'}]})
  assert(loaded.complete)
  const d=loaded.results[0].dataset
  const native=await h.plotBatch({id:s.id,plots:[{dataset_id:d.id,plot_type:'scatter',mapping:{x:'sepal_length_cm',y:['petal_length_cm']},figure_title:'Native source'}]})
  const raw=await fs.readFile(path.join(native.session.artifact.out,'plot_data.csv'))
  const code='df=data['+JSON.stringify(d.id)+']\nsource=inputs['+JSON.stringify(d.id)+']["path"]\ntry:\n    open(source,"wb").close()\nexcept PermissionError:\n    pass\nelse:\n    raise AssertionError("modifiable snapshot")\nfig=base_figure()\nsmall=fig.axes[0].inset_axes([.12,.6,.28,.28])\nsmall.hist(df["sepal_width_cm"],bins=8)\n'
  const result=await h.runPlotCode({id:s.id,figureId:native.session.activeFigureId,datasetIds:[d.id],title:'Native with custom inset',code})
  assert.equal(result.version,2)
  const out=result.session.artifact.out
  assert.deepEqual(await fs.readFile(path.join(out,'base/plot_data.csv')),raw)
  const project=JSON.parse(await fs.readFile(path.join(out,'project.json')))
  assert(project.reproducibility.files['base/plot_data.csv'])
  for(const [entry,digest] of Object.entries(project.reproducibility.files)){
   assert(!entry.includes('\\'),entry)
   const data=await fs.readFile(path.join(out,...entry.split('/')))
   assert.equal(require('node:crypto').createHash('sha256').update(data).digest('hex'),digest)
  }
  const plan=await require('../../app/runtime/platform.cjs').workerLaunch({paths:require('../../app/runtime/platform.cjs').resolveRuntimePaths({projectRoot:root}),dataRoot})
  const formats=['png','svg','pdf','pptx']
  const exported=await require('../../app/runtime/worker-client.cjs').runWorker(plan,{action:'bundle',artifact:out,target:path.join(dataRoot,'export'),formats})
  assert(exported.path)
  for(const ext of formats)assert((await fs.stat(path.join(out,'figure.'+ext))).size>0)
 }finally{await studio.close()}
})
