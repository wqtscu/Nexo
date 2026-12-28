'use strict'
// Offline desktop acceptance through the same JSON-lines bridge used by Nexo.exe.
// Use a fresh QA profile for both launches. No user library, accounts or model calls.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {spawn}=require('node:child_process')
const {createHash}=require('node:crypto')
const {createInterface}=require('node:readline')
const {setTimeout:delay}=require('node:timers/promises')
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
  const events=[]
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
      if(packet.event){if(packet.event==='studio:notebook-updated')events.push(packet.data);return}
      if(!active||packet.id!==active.id)throw Error('Unexpected desktop reply')
      const task=active
      active=null
      if(packet.error)task.reject(Error(task.method+': '+packet.error))
      else task.resolve(packet.result)
    }catch(error){fail(error)}
  })
  async function call(method,params={},privateId){
    if(failure)throw failure
    assert(!active,'Desktop cycle requests are sequential')
    const id=privateId||'desktop-cycle-'+(++sequence)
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
    return await test(call,events)
  }finally{
    child.stdin.end()
    const timer=setTimeout(()=>child.kill('SIGKILL'),10000)
    await exited
    clearTimeout(timer)
    if(failure)throw failure
  }
}

async function notebook(call,qa){
  // Stage a read-only package resource as a user-selected file, leaving the package intact.
  const csv=path.join(qa,'Iris measurements.csv')
  await fs.copyFile(path.join(root,'resources','research','iris.csv'),csv)
  const digest=sha(await fs.readFile(csv))
  const {id:project_id}=await call('notebookProjectCreate',{name:'Iris desktop QA'})
  const payload={name:'Iris measurements',status:'running',notes:'Check raw observations',entryType:'entry',
    experimentDate:'2026-10-15',researchLinks:[]}
  const entry=await call('notebookSave',{project_id,payload})
  const record={project_id,id:entry.id}
  const updated=await call('notebookSave',{...record,expected_revision:entry.revision,
    payload:{...payload,status:'complete',notes:'150 observations checked'}})
  assert(updated.revision>entry.revision)
  assert.equal((await call('notebookHistory',record)).revisions.length,2)
  const batch=await call('notebookDatabaseImportBatch',{project_id,
    files:[{path:csv,record_ids:[],link_mode:'manual'}]})
  assert.equal(batch.imported,1,batch.results?.[0]?.error)
  const dataset_id=batch.results[0].dataset_id
  const dataset={project_id,dataset_id}
  await call('notebookDatabaseLink',{...dataset,record_id:entry.id})
  const db=await call('notebookDatabaseState',{project_id})
  assert.deepEqual(db.datasets.find(d=>d.id===dataset_id).linkedRecords.map(r=>r.id),[entry.id])
  const preview=await call('notebookDatasetPreview',dataset)
  assert.equal(preview.rows,150)
  assert.equal(preview.preview[0].species,'setosa')
  const reparse={...dataset,revision:preview.revision,sha256:preview.sha256,header_mode:'none'}
  await assert.rejects(call('notebookDatabaseReparse',{...reparse,revision:preview.revision+1}))
  const parsed=await call('notebookDatabaseReparse',reparse)
  assert.notEqual(parsed.dataset.id,dataset_id)
  const alternative=await call('notebookDatasetPreview',{project_id,dataset_id:parsed.dataset.id})
  assert.equal(alternative.headerMode,'none')
  assert.equal(alternative.rows,151)
  assert.equal((await call('notebookDatasetPreview',dataset)).rows,150)
  assert.equal(sha(await fs.readFile(csv)),digest)
  const summary=await call('notebookDatasetAnalyze',{...dataset,mode:'summary'})
  const lengths=summary.summary.find(x=>x.field==='sepal_length_cm')
  assert.equal(lengths.n,150)
  assert(Math.abs(lengths.mean-5.843333333333333)<1e-9)
  const chat=await call('moduleConversation',{scope:'notebook',projectId:project_id,recordId:entry.id})
  assert(chat.id)
  assert.equal(sha(await fs.readFile(csv)),digest)
  console.log('PASS notebook: revisions, CSV link, 150 rows, sepal mean',lengths.mean,'and record conversation')
  return {project_id,dataset_id,recordId:entry.id,digest}
}

async function png(call,params){
  const bytes=Buffer.from((await call('windows.figure',params)).base64,'base64')
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  assert(bytes.readUInt32BE(16)>32&&bytes.readUInt32BE(20)>32)
  return sha(bytes)
}

async function figures(call,digest){
  const {id}=await call('createSession')
  const first=await call('researchExample',{id,preset:'scatter'})
  assert.equal(first.dataset.sha256,digest)
  const original=await png(call,{id})
  const scene=await call('workbenchState',{id})
  const version={id,artifactId:first.artifact.id}
  assert.equal(scene.artifactId,version.artifactId)
  const points=scene.objects.filter(o=>o.kind==='point')
  assert.equal(points.length,150)
  const selection={...version,selectionOnly:true}
  const point=points[0]
  const hit=await call('selectObject',{...selection,objectId:point.id})
  assert.equal(hit.selection.id,point.id)
  const group=await call('selectObject',{...selection,scope:'series_points'})
  assert.equal(group.selection.scope_mode,'series_points')
  await call('setEditLocks',{id,locks:{style:true}})
  await assert.rejects(call('editConfig',{id,patch:{style:{title:'Cannot edit while locked'}}}),/锁定/)
  assert.equal((await call('sessionGet',{id})).artifact.id,version.artifactId)
  await call('setEditLocks',{id,locks:{style:false}})
  const gesture=[[.33,.18],[.41,.31],[.51,.45]]
  const sketch=await call('selectObject',{...selection,sketch:{points:gesture}})
  assert.equal(sketch.selection.kind,'sketch')
  assert.equal(await png(call,{id}),original)
  const arrow=await call('applySketch',{...version,action:'arrow'})
  const edited={id,artifactId:arrow.artifact.id}
  assert.notEqual(edited.artifactId,version.artifactId)
  const reread=await call('sessionGet',{id})
  const annotation=reread.config.style.annotations.at(-1)
  assert.equal(annotation.coordinate,'figure')
  assert(Math.abs(annotation.arrow_to[0]-.51)<1e-9&&Math.abs(annotation.arrow_to[1]-.55)<1e-9)
  const changed=await png(call,{id})
  assert.notEqual(changed,original)
  await assert.rejects(call('selectObject',{...selection,objectId:point.id}),/版本/)
  await call('undoEdit',edited)
  assert.equal((await call('sessionGet',{id})).artifact.id,version.artifactId)
  assert.equal(await png(call,{id}),original)
  await call('selectVersion',edited)
  assert.equal(await png(call,{id}),changed)
  console.log('PASS canvas: 150 objects, scope, style lock, sketch, arrow, stale version, undo and reselect')
  const bar=await call('researchExample',{id,preset:'bar'})
  assert.notEqual(bar.activeFigureId,arrow.activeFigureId)
  const {items,draft,baseArtifactId}=await call('compositionEditor',{id})
  assert.equal(items.length,2)
  for(const item of items)await png(call,{id,panelKey:item.key})
  const {panels}=draft.composition
  assert.equal(panels.length,2)
  panels[0].label='A'
  panels[1].label='B'
  const composite=await call('saveComposition',{id,draft,baseArtifactId})
  assert.equal(composite.config.plot_type,'composition')
  assert.deepEqual(composite.config.composition.panels.map(p=>p.artifact_id),panels.map(p=>p.artifact_id))
  const rendered=await png(call,{id})
  assert.notEqual(rendered,changed)
  console.log('PASS composition: two versioned previews and a new labeled figure')
  return {id,artifactId:composite.artifact.id,rendered}
}

const excerpt='Iris measurements preserve the original order of the observations.'
// A self-contained one-page text PDF. All content is ASCII so the xref offsets
// and stream byte counts are exact without any font files or external packages.
function paper(){
  const rows=['Nexo Offline Reading Test','A laboratory note about iris records',excerpt,
    'Each plant has a sepal length and a petal length recorded in centimeters.',
    'The laboratory recorded a calibration check before taking measurements.',
    'This synthetic page is used only to verify local document indexing.']
  const stream='BT /F1 12 Tf 60 720 Td 24 TL\n'+rows.map(s=>'('+s+') Tj T*').join('\n')+'\nET\n'
  const objects=['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream']
  let pdf='%PDF-1.4\n'
  const offsets=[]
  for(const obj of objects){
    offsets.push(pdf.length)
    pdf+=offsets.length+' 0 obj\n'+obj+'\nendobj\n'
  }
  const xref=pdf.length,size=objects.length+1
  pdf+='xref\n0 '+size+'\n0000000000 65535 f \n'
  for(const n of offsets)pdf+=String(n).padStart(10,'0')+' 00000 n \n'
  return Buffer.from(pdf+'trailer\n<< /Size '+size+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n','ascii')
}

async function literature(call,qa){
  const file=path.join(qa,'Offline reading.pdf'),bytes=paper()
  await fs.writeFile(file,bytes,{flag:'wx'})
  const {project}=await call('literatureProjectCreate',{name:'Local reading QA'})
  const projectId=project.id
  const policy=await call('literatureAutoFullText',{projectId})
  assert.equal(policy.enabled,false)
  assert.equal(policy.online,false)
  const {jobId}=await call('literatureImport',{projectId,paths:[file]})
  const deadline=Date.now()+90000
  let job
  do{
    await delay(250)
    job=await call('literatureJob',{jobId})
    assert(Date.now()<deadline,'PDF indexing took longer than 90 seconds')
  }while(['running','queued','cancelling'].includes(job.status))
  assert.equal(job.status,'completed',job.items?.[0]?.error)
  assert.equal(job.completed,1)
  const docs=await call('literatureDocuments',{projectId,limit:10,offset:0})
  assert.equal(docs.items.length,1)
  const doc=docs.items[0]
  assert.equal(doc.status,'indexed')
  const results=await call('literatureSearch',{projectId,query:'calibration',limit:4,distinctPages:true})
  const evidence=results.items.find(row=>row.documentId===doc.id&&row.page===1)
  assert(evidence,'Missing calibration evidence on page 1')
  const scope={projectId,documentId:doc.id,indexRevision:evidence.indexRevision,page:1,sha256:sha(bytes)}
  const source=await call('literatureSource',{...scope,chunkId:evidence.chunkId})
  assert.equal(source.hasPDF,true)
  assert(!Object.hasOwn(source,'path'))
  assert.equal(source.document.sha256,scope.sha256)
  assert(source.pageText.includes(excerpt))
  const page=await call('literatureReadingPage',{...scope,translate:false})
  assert.equal(page.page,1)
  assert.equal(page.indexRevision,source.indexRevision)
  // The bilingual view exposes translated pairs. A new offline PDF has only
  // the indexed source text above, with its translation units still pending.
  assert.equal(page.pageStatus,'indexed')
  assert.equal(page.completed,0)
  assert.equal(page.complete,false)
  assert(page.remainingUnits>0)
  assert(!page.rows.some(row=>row.translation))
  console.log('PASS local reading: automatic download disabled by default, offline, original page text available')
  await assert.rejects(call('windows.pdfOpen',{...scope,path:file}),/只接受/)
  await assert.rejects(call('windows.pdfOpen',{...scope,sha256:'0'.repeat(64)}))
  const cancel=await call('windows.pdfOpen',scope)
  assert.equal((await call('windows.pdfClose',{transfer:cancel.transfer})).closed,true)
  await assert.rejects(call('windows.pdfChunk',{transfer:cancel.transfer,offset:0}),/过期/)
  const transfer=await call('windows.pdfOpen',scope)
  assert.equal(transfer.length,bytes.length)
  assert.equal(transfer.sha256,scope.sha256)
  await assert.rejects(call('windows.pdfChunk',{transfer:transfer.transfer,offset:1}),/位置/)
  let offset=0
  const chunks=[]
  while(offset<transfer.length){
    const result=await call('windows.pdfChunk',{transfer:transfer.transfer,offset})
    const chunk=Buffer.from(result.base64,'base64')
    assert.equal(result.offset,offset)
    assert(chunk.length>0)
    chunks.push(chunk)
    offset+=chunk.length
  }
  assert.deepEqual(Buffer.concat(chunks),bytes)
  assert.equal((await call('windows.pdfClose',{transfer:transfer.transfer})).closed,false)
  await assert.rejects(call('literatureSaveWritingExcerpt',{...scope,excerpt:'Unrelated sentence absent from this paper.'}))
  const saved=await call('literatureSaveWritingExcerpt',{...scope,excerpt})
  assert.equal(saved.page,1)
  assert.equal(saved.excerpt,excerpt)
  const list=await call('literatureWritingExcerpts',{projectId,query:'iris'})
  assert.deepEqual(list.items.map(item=>item.id),[saved.id])
  console.log('PASS reader: one indexed PDF, page evidence, exact bytes, close, invalid requests and verified excerpt')
  // No pending documents, and network access remains disabled. Verify the per-collection
  // preference survives restart before resetting it in this QA-only collection.
  const enabled=await call('literatureAutoFullText',{projectId,enabled:true})
  assert.equal(enabled.online,false)
  assert.equal(enabled.enabled,true)
  return {projectId,id:saved.id,sha256:scope.sha256,scope}
}

async function crossSource(call,db,reader,figure,qa){
  const {project_id,recordId,dataset_id}=db
  const base={project_id}
  const d=(await call('notebookDatabaseState',base)).datasets.find(d=>d.id===dataset_id)
  const record=d.linkedRecords.find(r=>r.id===recordId)
  const recordSource={kind:'record',recordId,recordRevision:record.recordRevision}
  const paperSource={kind:'literature',...reader.scope,excerpt}
  const dataSource={...recordSource,kind:'dataset',datasetId:dataset_id,datasetRevision:d.revision,dataCell:{row:1,field:'sepal_length_cm'}}
  // Deliberately artificial conditions check form behavior only. Iris has no cycling measurements.
  const values={sample:'QA fixture',retention:'90',cell:'全电池',lower:'2',upper:'3.5',reference:'端电压',
    current:'100',currentUnit:'mA/g',basis:'试验基准',temperature:'25',referenceCycle:'1',targetCycle:'20',protocol:'测试'}
  const save=(revision,source,override={})=>call('researchComparisonSave',{...base,expected_revision:revision,source,confirmed:true,values:{...values,...override}})
  await assert.rejects(save(0,{...dataSource,datasetRevision:999}))
  await assert.rejects(save(0,{...paperSource,excerpt:'Missing from this paper.'}))
  const v1=await save(0,recordSource)
  await assert.rejects(save(0,dataSource))
  const v2=await save(v1.revision,dataSource,{current:'0.1',currentUnit:'A/g'})
  const v3=await save(v2.revision,paperSource,{temperature:'28'})
  const [a,b,c]=v3.rows
  assert(a.conditionKey&&a.conditionKey===b.conditionKey)
  assert.notEqual(c.conditionKey,a.conditionKey)
  const proof=async r=>call('researchComparisonEvidence',{...base,id:r.id,field:'sample'})
  assert.equal((await proof(b)).source.dataCell.value,'5.1')
  const source=await proof(c)
  assert.equal(source.page,1)
  assert.equal(source.excerpt,excerpt)
  assert(!Object.hasOwn(source,'path'))
  await assert.rejects(call('researchComparisonRemove',{...base,id:c.id,expected_revision:v3.revision}))
  const dropped=await call('researchComparisonRemove',{...base,id:c.id,expected_revision:v3.revision,confirmed:true})
  assert.equal(dropped.rows.length,2)
  const req={...base,dataset_id,record_ids:[recordId],analysis_ids:[d.analyses[0].id]}
  const {snapshot,contextToken}=await call('notebookDatabaseContextPreview',req)
  const first=await call('notebookDatabasePrepareChat',{contextToken})
  assert.equal(first.snapshotFingerprint,snapshot.fingerprint)
  assert.equal(first.session.databaseContext.snapshot.analyses.length,1)
  assert.equal((await call('notebookDatabasePrepareChat',{contextToken})).session.id,first.session.id)
  const usage=await call('contextStatus',{id:first.session.id})
  assert(usage.capacity>0)
  await assert.rejects(call('notebookStructuredExport',base))
  const out=await call('notebookStructuredExport',{...base,confirmed:true})
  assert.equal(out.recordCount,1)
  assert.equal(out.datasetCount,1)
  assert.equal(out.analysisCount,1)
  const zip=Buffer.from(out.base64,'base64')
  assert.equal(zip.readUInt32LE(),0x04034b50)
  assert(zip.includes('experiment.json')&&zip.includes('record_features.csv'))
  await fs.writeFile(path.join(qa,'features.zip'),zip)
  console.log('PASS cross-source: verified record, pinned paper, data cell, normalized units, stale revisions, joint report and project ZIP')
  const {id}=figure
  const sess=await call('sessionGet',{id})
  const target={id,figureId:sess.activeFigureId}
  await assert.rejects(call('deleteFigure',target))
  await assert.rejects(call('clearMessages',{id}))
  await assert.rejects(call('polishComposition',{id}))
  await assert.rejects(call('polishComposition',{id,confirmed:true}))
  await assert.rejects(call('recommendTemplates',{id,text:'QA',confirmed:true}),/本地模式/)
  await assert.rejects(call('applyTemplateRecommendation',{id,choice:'research:scatter',confirmed:true,datasetIds:[]}))
  await assert.rejects(call('notebookDelete',{...base,id:dataset_id,confirmed:true,expected_revision:d.revision}),/仅可/)
  await assert.rejects(call('notebookDelete',{...base,id:recordId,expected_revision:record.recordRevision}))
  await assert.rejects(call('literatureProjectArchive',{projectId:reader.projectId,archived:true}))
  await assert.rejects(call('literatureExtractMethods',{...reader.scope,confirmed:true}),/本地模式/)
  await assert.rejects(call('marketDiscover',{instruction:'test',localOnly:false}))
  await assert.rejects(call('literatureReferenceTrail',{...reader.scope,queryPublic:true}))
  await assert.rejects(call('literatureReferenceTrail',{...reader.scope,queryPublic:true,confirmed:true}))
  const renamed=await call('renameFigure',{...target,title:'QA composition'})
  assert(renamed.figures.some(f=>f.id===target.figureId&&f.title==='QA composition'))
  const trash=await call('deleteFigure',{...target,confirmed:true})
  assert(trash.deletedFigures.some(f=>f.id===target.figureId))
  const restored=await call('restoreFigure',target)
  assert.equal(restored.artifact.id,figure.artifactId)
  const cleared=await call('clearMessages',{id,confirmed:true})
  assert.equal(cleared.messages.length,0)
  assert.equal(cleared.artifact.id,figure.artifactId)
  console.log('PASS figure recovery, clear messages, local mode and confirmation checks')
}

async function capture(call,qa,other){
  const {id:project_id}=await call('notebookProjectCreate',{name:'现场采集 QA'})
  const entry=await call('notebookSave',{project_id,payload:{name:'Measuring current',status:'running',
    notes:'Verify sample number',entryType:'entry',experimentDate:'2026-10-15',researchLinks:[]}})
  const file=path.join(qa,'电流 427.png')
  const bytes=await fs.readFile(path.join(__dirname,'ocr-sample.png'))
  await fs.writeFile(file,bytes)
  const add={project_id,id:entry.id,expected_revision:entry.revision,path:file,captureImage:true}
  await assert.rejects(call('notebookAttach',{...add,captureImage:false}))
  const fake=path.join(qa,'wrong.pdf')
  await fs.writeFile(fake,'not a PDF')
  await assert.rejects(call('notebookAttach',{...add,path:fake,captureImage:false}),/PDF/)
  const saved=await call('notebookAttach',add)
  const selected={project_id,record_id:entry.id,id:saved.payload.captureImageIds[0]}
  assert.ok(selected.id)
  const photo=await call('labOpenRecordAsset',selected)
  assert.equal(photo.sha256,sha(bytes))
  assert.equal(photo.mime,'image/png')
  assert.equal(photo.bytes,bytes.length)
  assert.equal(photo.base64,bytes.toString('base64'))
  assert(!Object.hasOwn(photo,'path'))
  const result=await call('windows.readCaptureText',selected)
  assert.equal(result.sha256,photo.sha256)
  assert.equal(result.language,'chi_sim+eng')
  assert.match(result.text.replace(/\s/g,''),/样品编号427SAMPLE42725\.6mA/)
  assert(result.confidence>=0 && result.confidence<=100)
  await assert.rejects(call('windows.readCaptureText',{...selected,language:'xx'}))
  await assert.rejects(call('labOpenRecordAsset',{...selected,path:file}))
  await assert.rejects(call('labOpenRecordAsset',{...selected,project_id:other.project_id}))
  await assert.rejects(call('windows.readCaptureText',{...selected,record_id:other.recordId}))
  await assert.rejects(call('notebookAttach',{...add,path:path.join(qa,'file.exe')}))
  await assert.rejects(call('notebookAttach',{...add,expected_revision:0}))
  const summarize={project_id,id:entry.id,expected_revision:saved.revision}
  await assert.rejects(call('notebookSummarizeCapture',summarize),/确认/)
  await assert.rejects(call('notebookSummarizeCapture',{...summarize,confirmed:true}),/本地模式/)
  // The archive must survive editing the external original.
  await fs.writeFile(file,'not the archived photo')
  console.log('PASS capture: exact image, inline bilingual OCR including 25.6 mA, ownership, revision, consent and offline checks')
  return {selected,digest:photo.sha256}
}

async function linkEvidence(call,reader,captured,qa){
  const {project_id,record_id}=captured.selected
  const base={project_id}
  const link={...reader.scope,kind:'literature',excerpt,purpose:'method',note:'QA'}
  const make={project_id,link,name:'Planned replicate',experimentDate:'2026-10-16',requestID:require('node:crypto').randomUUID()}
  await assert.rejects(call('notebookCreateEvidenceRecord',make))
  await assert.rejects(call('notebookCreateEvidenceRecord',{...make,confirmed:true,link:{...link,excerpt:'Unrelated text'}}))
  const planned=await call('notebookCreateEvidenceRecord',{...make,confirmed:true})
  assert.equal(planned.payload.researchLinks[0].verification,'exact-normalized-page-text')
  const {records}=await call('notebookState',base)
  const args={project_id,link,confirmed:true,id:record_id,expected_revision:records.find(r=>r.id===record_id).revision}
  await assert.rejects(call('notebookAttachEvidence',{...args,link:{...link,sha256:'0'.repeat(64)}}))
  const revised=await call('notebookAttachEvidence',args)
  assert.equal(revised.payload.researchLinks[0].sha256,reader.scope.sha256)
  await assert.rejects(call('notebookAttachEvidence',args))
  const again=await call('notebookAttachEvidence',{...args,expected_revision:revised.revision})
  assert.equal(again.revision,revised.revision)
  await call('notebookFolderCreate',{...base,name:'电流测量'})
  await assert.rejects(call('notebookFolderCreate',{...base,name:'../escape'}))
  const csv=path.join(qa,'427.csv')
  await fs.writeFile(csv,'time_s,current_mA\n0,0\n1,25.6\n2,25.7\n')
  const folder={name:'仪器导出',key:sha('folder'),relative:path.basename(csv)}
  const imported=await call('notebookDatabaseImportBatch',{project_id,files:[{path:csv,folder,record_ids:[],link_mode:'manual'}]})
  assert.equal(imported.imported,1)
  const [group]=(await call('notebookDatabaseState',base)).folders
  const target={project_id,folder_id:group.id,expected_revision:group.revision,record_ids:[record_id]}
  const suggestion={datasetId:imported.results[0].dataset_id,recordId:record_id,evidence:'427.csv'}
  const validated=await call('notebookValidateProjectLinks',{...base,suggestions:[suggestion,suggestion,{...suggestion,recordId:'missing'}]})
  assert.equal(validated.suggestions.length,1)
  await assert.rejects(call('notebookSuggestProjectLinks',{...base,confirmed:true}),/本地模式/)
  await call('notebookDatabaseFolderLinks',target)
  await assert.rejects(call('notebookDatabaseFolderLinks',target))
  const [data]=(await call('notebookDatabaseState',base)).datasets
  assert.equal(data.folderRecords[0].id,record_id)
  assert.equal(data.linkedRecords.length,0)
  assert.equal(data.sha256,sha(await fs.readFile(csv)))
  console.log('PASS linked evidence: verified quote, page hash, idempotent append, folder inheritance, stale updates and local suggestions')
}

async function main(){
  const base=process.env.NEXO_QA_DIRECTORY||(windows&&process.env.LOCALAPPDATA?
    path.join(process.env.LOCALAPPDATA,'Nexo','qa'):path.join(root,'build','windows-validation'))
  await fs.mkdir(base,{recursive:true,mode:0o700})
  const qa=await fs.mkdtemp(path.join(path.resolve(base),'desktop-cycle-'))
  console.log('Desktop cycle',process.platform,process.arch,'QA',qa)
  const env=await environment(qa)
  const tests=await withServer(env,async call=>{
    const db=await notebook(call,qa)
    const captured=await capture(call,qa,db)
    const figure=await figures(call,db.digest)
    const reader=await literature(call,qa)
    await crossSource(call,db,reader,figure,qa)
    await linkEvidence(call,reader,captured,qa)
    return {db,figure,reader,captured}
  })
  await withServer(env,async call=>{
    const {db,figure,reader,captured}=tests
    const archived=await call('labOpenRecordAsset',captured.selected)
    assert.equal(sha(Buffer.from(archived.base64,'base64')),captured.digest)
    const blob=path.join(env.VOLTF_NATIVE_DATA,'research-workbench','blobs',captured.digest+'.png')
    assert.equal(sha(await fs.readFile(blob)),captured.digest)
    // Only the fresh isolated test copy is made writable to simulate disk damage.
    assert((await fs.lstat(blob)).isFile())
    await fs.chmod(blob,0o600)
    await fs.writeFile(blob,'QA deliberately corrupted image')
    await assert.rejects(call('labOpenRecordAsset',captured.selected))
    await assert.rejects(call('windows.readCaptureText',captured.selected))
    const state=await call('notebookDatabaseState',{project_id:db.project_id})
    assert.equal((await call('researchComparisonList',{project_id:db.project_id})).rows.length,2)
    assert(state.datasets.find(d=>d.id===db.dataset_id).linkedRecords.some(r=>r.id===db.recordId))
    assert.equal((await call('sessionGet',{id:figure.id})).artifact.id,figure.artifactId)
    assert.equal(await png(call,{id:figure.id}),figure.rendered)
    const saved=await call('literatureWritingExcerpt',{projectId:reader.projectId,id:reader.id})
    const policy=await call('literatureAutoFullText',{projectId:reader.projectId})
    assert.equal(policy.enabled,true)
    assert.equal(policy.online,false)
    const disabled=await call('literatureAutoFullText',{projectId:reader.projectId,enabled:false})
    assert.equal(disabled.enabled,false)
    assert.equal(saved.sha256,reader.sha256)
    assert.equal(saved.excerpt,excerpt)
  })
  console.log('PASS desktop cycle: notebook link, figure, PDF excerpt and local collection preference survived restart')
}
module.exports={environment,withServer}
if(require.main===module)main().catch(error=>{console.error(error.stack||error.message);process.exitCode=1})
