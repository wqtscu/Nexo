'use strict';
// Offline release acceptance. No access to real profiles, API keys or papers.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const status=require('./validation/status.cjs')
const {spawnSync}=require('node:child_process')
const root=path.resolve(__dirname,'..')
function verify(folder=root){
 const lines=fs.readFileSync(path.join(folder,'SHA256SUMS'),'utf8').trimEnd().split('\n')
 const names=new Set()
 for(const line of lines){
  const m=/^([a-f0-9]{64})  (.+)$/.exec(line.trimEnd())
  if(!m||path.isAbsolute(m[2])||m[2].split(/[\\/]/).some(x=>x==='..'||x==='.'))throw Error('Invalid release manifest')
  if(names.has(m[2]))throw Error('Duplicate release entry')
  const file=path.join(folder,m[2])
  if(!fs.lstatSync(file).isFile()||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==m[1])throw Error('Release file changed: '+m[2])
  names.add(m[2])
 }
 for(const name of ['Nexo.exe','zxing.dll','docs/RETRIEVAL-APACHE-LICENSE.txt','Nexo.Isolate.exe','Nexo.Account.exe','runtime/node/node.exe','runtime/python/python.exe','windows/ui/index.html','windows/server.cjs','windows/ui/desktop.js','windows/ui/comparison.js','windows/ui/workflow-chat.js','windows/features.cjs','windows/ui/attachments.js','windows/ui/methods.js','windows/ui/projects.js','windows/ui/katex/distribution.json','windows/ui/locale.js','windows/ui/plot-memory.js','windows/ui/records-library.js','windows/ui/figure-reference.js','windows/ui/workflow-preview.js','windows/ui/plot-gallery.js','windows/validation/figure-cycle.cjs','windows/validation/evidence-cycle.cjs',
  'windows/capture.cjs','windows/ocr/recognize.cjs','windows/ocr/distribution.json','windows/ocr/tesseract-core-lstm.wasm',
  'windows/host/WorkflowView.cs','windows/workflow-app.cjs','windows/validation/workflow-app.cjs',
  'windows/provision-gradio.py','windows/gradio-runtime.json',
  'windows/ui/pdf-citations.js',
  'windows/ocr/tesseract-core-lstm.js','windows/ocr/chi_sim.traineddata.gz','windows/ocr/eng.traineddata.gz',
  'windows/ui/notebook-capture.js','windows/ui/notebook-folders.js','windows/validation/ocr-sample.png',
  'app/agent/compact-request.cjs','windows/validation/prompt-check.cjs','windows/validation/prompt-cost.json',
  'shared/tests/compact-request.test.cjs','shared/tests/table-compute.test.cjs',
    'windows/refinement.cjs',
    'windows/ui/figure-inspection.js',
    'windows/ui/figure-geometry.js',
    'windows/ui/note-format.js',
    'windows/ui/refinement.js',
    'windows/ui/refinement.css',
    'windows/ui/preferences.css',
    'windows/ui/preferences.js',
    'windows/speech.cjs',
    'windows/speech-runtime.json',
    'windows/provision-speech.py',
    'windows/zh-speech.rsp',
    'windows/SPEECH.md',
    'windows/library-source.cjs',
    'windows/audio.cjs',
    'windows/ui/comparison-source.js',
    'windows/ui/comparison-source.css',
    'windows/ui/notebook-audio.js',
    'windows/ui/voice.js',
    'windows/ui/voice.css',
    'windows/ui/voice-processor.js',
    'windows/ui/speech-review.js',
    'windows/validation/voice-cycle.cjs',
    'windows/validation/audio-cycle.cjs',
    'windows/validation/source-cycle.cjs',
    'windows/validation/library-cycle.cjs',
    'runtime/speech/whisper-cli.exe',
    'runtime/speech/ggml-base.dll',
    'runtime/speech/ggml-cpu.dll',
    'runtime/speech/ggml.dll',
    'runtime/speech/whisper.dll',
    'runtime/speech/ggml-base-q5_1.bin',
    'runtime/speech/LICENSE-whisper.cpp.txt',
    'runtime/speech/LICENSE-whisper.txt',
    'runtime/speech/jfk.wav',
    'runtime/speech/zh-speech.rsp',
    'windows/validation/settings-cycle.cjs',
    'windows/validation/assembly-cycle.cjs',
    'windows/validation/richtext-cycle.cjs',
    'windows/validation/refinement-cycle.cjs',
    'resources/materials15/rietveld/pbso4.csv',
    'resources/materials15/rietveld/pbso4.metadata.json',
    'resources/materials15/rietveld/refinement/INST_XRY.PRM',
    'resources/materials15/rietveld/refinement/PbSO4-Wyckoff.cif',
    'resources/materials15/rietveld/LICENSE-GSAS-II-tutorials.txt',
  'windows/connector.cjs','windows/extensions.cjs','windows/ui/connector.js','windows/ui/connector.css','windows/ui/research-projects.js',
  'windows/ui/translated-reader.js','windows/ui/translation-layout.js','windows/translated-pdf.cjs','windows/python/translated_pdf.py',
  'windows/ui/workspace.js','windows/ui/workspace-actions.js','app/figures/windows-code-plot.cjs','backend/windows_code_plot.py',
  'windows/ui/market-details.js','windows/ui/particle.js','windows/ui/particle.css','app/workflows/instance-labels.py',
  'windows/validation/dots-cycle.cjs','windows/ui/research-space.js','app/research/research-progress.cjs','app/research/progress-service.cjs',
  'windows/validation/scientific-evidence.cjs','windows/ui/scientific-evidence.js',
  'windows/validation/connector-cycle.cjs','windows/validation/research-cycle.cjs','windows/validation/particle-cycle.cjs','windows/validation/market-cycle.cjs',
  'windows/battery.cjs','windows/ui/battery.js','windows/ui/battery.css','windows/validation/battery-cycle.cjs',
  'windows/project-preview.cjs','windows/ui/projects-preview.css','resources/toolpacks/battery/manifest.json']){
  if(!names.has(name))throw Error('Incomplete package: '+name)
 }
 return names.size
}
function main(){
 if(process.platform!=='win32'||process.arch!=='x64'||!process.env.LOCALAPPDATA)throw Error('Run on Windows x64 in an interactive desktop session.')
 const parent=path.join(process.env.LOCALAPPDATA,'Nexo','qa');fs.mkdirSync(parent,{recursive:true})
 const qa=fs.mkdtempSync(path.join(parent,'acceptance-'))
 const report={arch:process.arch,version:require('../package.json').version,os:require('node:os').release(),node:process.version,started:new Date().toISOString(),checks:[]}
 const save=()=>{
  fs.writeFileSync(path.join(qa,'report.json'),JSON.stringify(report,null,2))
  fs.writeFileSync(path.join(qa,'HANDOFF-STATUS.md'),status.summary(report))
 }
 console.log('QA directory',qa)
 try{
  report.manifestSHA256=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'SHA256SUMS'))).digest('hex')
  report.files=verify()
  console.log('PASS hashes',report.files)
 }
 catch(e){report.error=e.message;save();throw e}
 const node=path.join(root,'runtime/node/node.exe'),python=path.join(root,'runtime/python/python.exe')
 const env={NEXO_QA_DIRECTORY:qa}
 for(const k of ['SYSTEMROOT','WINDIR','LOCALAPPDATA','USERPROFILE','TEMP','TMP','APPDATA','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMDATA','SYSTEMDRIVE','COMSPEC','PATH','LANG','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS']){
  if(process.env[k])env[k]=process.env[k]
 }
 function check(name,exe,args,timeout){
  const start=Date.now()
  report.running=name;save()
  console.log('RUN',name)
  const result=spawnSync(exe,args,{cwd:root,env,windowsHide:true,encoding:'utf8',maxBuffer:8*1024*1024,timeout})
  const pass=result.status===0&&!result.error
  fs.writeFileSync(path.join(qa,name+'.log'),(result.stdout||'')+'\n'+(result.stderr||'')+'\n'+(result.error?.message||''))
  delete report.running
  report.checks.push({name,pass,exit:result.status,timeout:result.error?.code==='ETIMEDOUT',time_ms:Date.now()-start})
  save();console.log(pass?'PASS':'FAIL',name)
  return pass
 }
 check('runtime',python,['-I','-X','utf8','-B','windows/python/smoke.py','--scratch',qa],300000)
 check('desktop',node,['windows/host/smoke.cjs'],310000)
 check('fixed',node,['windows/smoke.cjs','--scratch',qa],1200000)
 check('desktop-cycle',node,['windows/validation/desktop-cycle.cjs'],420000)
 for(const stage of ['attachment','math','project','figure','evidence','battery','research','dots','connector','settings','assembly','richtext','refinement','voice','source','library'])check(stage+'-cycle',node,['windows/validation/'+stage+'-cycle.cjs'],420000)
 check('audio-cycle',node,['windows/validation/audio-cycle.cjs','--public-sample'],600000)
 const {setupTimeoutMs}=require('../app/runtime/windows-isolate.cjs')
 const isolated=check('appcontainer',node,['windows/isolation/smoke.cjs'],setupTimeoutMs+500000)
 const gate=isolated&&check('isolation-gate',node,['windows/isolation-smoke.cjs'],setupTimeoutMs+420000)
 if(!isolated)report.checks.push({name:'isolation-gate',pass:false,skipped:'appcontainer unavailable'})
 for(const stage of ['method','market','particle']){
  const name=stage+'-cycle'
  if(gate)check(name,node,['windows/validation/'+name+'.cjs'],setupTimeoutMs+600000)
  else report.checks.push({name,pass:false,skipped:'isolation unavailable'})
 }
 if(gate)check('recorded-analysis',node,['windows/validate-analysis.cjs'],1200000)
 else report.checks.push({name:'recorded-analysis',pass:false,skipped:'isolation unavailable'})
 report.pass=status.passed(report)
 report.finished=new Date().toISOString();save()
 console.log(report.pass?'PASS offline acceptance':'Failed or incomplete checks',path.join(qa,'report.json'))
 if(!report.pass)process.exitCode=1
}
if(require.main===module)main()
module.exports={verify}
