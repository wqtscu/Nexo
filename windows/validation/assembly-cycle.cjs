'use strict'
// Offline test of immutable source versions, layout edits and native project export.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {inflateRawSync}=require('node:zlib')
const {isolatedStudio}=require('./isolated-studio.cjs')
const json=async file=>JSON.parse(await fs.readFile(file,'utf8'))
const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex')

// Read one local member from the native renderer's small, single-disk PPTX.
function slide(bytes){
  const end=bytes.lastIndexOf(Buffer.from('504b0506','hex'))
  assert(end>=0)
  let index=bytes.readUInt32LE(end+16)
  while(index<end){
    assert.equal(bytes.readUInt32LE(index),0x02014b50)
    const length=bytes.readUInt16LE(index+28)
    const name=bytes.subarray(index+46,index+46+length).toString()
    if(name==='ppt/slides/slide1.xml'){
      const start=bytes.readUInt32LE(index+42)
      const pos=start+30+bytes.readUInt16LE(start+26)+bytes.readUInt16LE(start+28)
      const content=bytes.subarray(pos,pos+bytes.readUInt32LE(index+20))
      return (bytes.readUInt16LE(index+10)===0?content:inflateRawSync(content,{maxOutputLength:32*1024*1024})).toString()
    }
    index+=46+length+bytes.readUInt16LE(index+30)+bytes.readUInt16LE(index+32)
  }
  throw Error('Missing native slide')
}

async function main(){
  let output,mode='cancel',options
  const {run,qa}=await isolatedStudio('assembly',async dialog=>{
    if(!dialog.exportOptions)return {canceled:true}
    options=dialog
    if(mode==='cancel')return {canceled:true}
    return {canceled:false,filePaths:[output],formats:['png','svg','pptx'],includeProject:true}
  })
  output=path.join(qa,'out')
  await fs.mkdir(output)
  const prior=await run(async call=>{
    const {id}=await call('createSession')
    await assert.rejects(call('inspectionView',{id,kind:'interpretation'}))
    await assert.rejects(call('inspectionView',{id,kind:'other'}))
    await assert.rejects(call('focusMode',{id,mode:'other'}))
    const source=await call('researchExample',{id,preset:'scatter'})
    const chart=await call('focusMode',{id,mode:'chart'})
    assert.equal(chart.focusMode,'chart')
    const report=await call('inspectionView',{id,kind:'interpretation'})
    assert.equal(report.artifactID,source.artifact.id)
    assert(report.sections.some(s=>s.table?.rows?.length))
    assert(report.notes.length&&report.suggestions.length)
    console.log('PASS offline chart focus, local interpretation, numeric table and suggestions')
    const second=await call('researchExample',{id,preset:'bar'})
    const {draft}=await call('compositionEditor',{id})
    assert.equal(draft.composition.panels.length,2)
    draft.figure_title='合成数据组图'
    draft.composition.panels[0].label='A'
    draft.composition.panels[1].label='B'
    const frames=draft.composition.layout.frames
    frames[0].x_mm=3
    const v1=await call('saveComposition',{id,draft})
    assert.equal(v1.config.plot_type,'composition')
    assert.deepEqual(v1.config.composition.panels.map(p=>p.artifact_id),[source.artifact.id,second.artifact.id])
    const {baseArtifactId,draft:revised}=await call('compositionEditor',{id})
    assert.equal(baseArtifactId,v1.artifact.id)
    await call('setEditLocks',{id,locks:{style:true}})
    await assert.rejects(call('saveComposition',{id,draft:revised,baseArtifactId}),/锁定/)
    await call('setEditLocks',{id,locks:{style:false}})
    const bad=structuredClone(revised)
    bad.composition.layout.frames[1].width_mm=1000
    await assert.rejects(call('saveComposition',{id,draft:bad,baseArtifactId}))
    const stale=structuredClone(revised)
    stale.composition.panels[0].artifact_id='missing'
    await assert.rejects(call('saveComposition',{id,draft:stale,baseArtifactId}))
    assert.equal((await call('sessionGet',{id})).artifact.id,baseArtifactId)
    revised.composition.panels.reverse()
    revised.composition.layout.frames[0].x_mm=1
    const v2=await call('saveComposition',{id,draft:revised,baseArtifactId})
    assert(v2.artifact.versionNumber>v1.artifact.versionNumber)
    await assert.rejects(call('saveComposition',{id,draft:revised,baseArtifactId}),/已变化/)
    const figureId=v2.activeFigureId
    const thumb=artifactId=>call('windows.figure',{id,figureId,artifactId})
    const first=await thumb(v1.artifact.id),next=await thumb(v2.artifact.id)
    assert(next.base64!==first.base64)
    await assert.rejects(thumb(source.artifact.id))
    assert.equal((await call('sessionGet',{id})).artifact.id,v2.artifact.id)
    const frozen=await call('selectVersion',{id,artifactId:v1.artifact.id})
    assert.equal(frozen.config.composition.layout.frames[0].x_mm,3)
    assert.equal((await call('selectVersion',{id,artifactId:v2.artifact.id})).config.composition.layout.frames[0].x_mm,1)
    console.log('PASS pinned versions, layout, source ID, stale edit, invalid geometry, locks, preview and reversible selection')
    await call('selectFigure',{id,figureId:source.activeFigureId})
    const changed=await call('editConfig',{id,patch:{style:{title:'Iris revision'}}})
    assert.notEqual(changed.artifact.id,source.artifact.id)
    await call('selectFigure',{id,figureId})
    const restored=await call('compositionEditor',{id})
    const panel=restored.draft.composition.panels[1]
    assert.equal(panel.artifact_id,source.artifact.id)
    const key=restored.items.find(i=>i.panel.artifact_id===source.artifact.id).key
    const image=await call('windows.figure',{id,panelKey:key})
    assert.equal(image.base64,await fs.readFile(path.join(source.artifact.out,'figure.png'),'base64'))
    console.log('PASS changing a source does not repoint assembled panels')
    return {id,figureId,artifactId:v2.artifact.id,old:v1.artifact.id,sourceId:source.artifact.id,version:v2.artifact.versionNumber}
  })
  await run(async call=>{
    const {id,figureId,artifactId,old,sourceId,version}=prior
    const session=await call('sessionGet',{id})
    assert.equal(session.artifact.id,artifactId)
    assert.equal(session.focusMode,'chart')
    const methods=await call('inspectionView',{id,kind:'methods'})
    assert.equal(methods.artifactID,artifactId)
    assert.equal(methods.sections[1].rows.length,2)
    const summary=await call('inspectionView',{id,kind:'interpretation'})
    assert(!summary.suggestions.length&&summary.notes.length)
    const persisted=await call('compositionEditor',{id})
    assert.equal(persisted.draft.composition.panels[1].artifact_id,sourceId)
    assert.equal((await call('focusMode',{id,mode:'chat'})).focusMode,'chat')
    console.log('PASS restart retains focus, geometry and source revisions, composition methods and limits')
    const exportVersion=versionId=>call('exportSelected',{id,selections:[{figureId,artifactId:versionId}],formats:['svg']})
    await assert.rejects(exportVersion(old))
    assert.equal(await exportVersion(artifactId),null)
    assert.deepEqual(options.supportedFormats,['png','svg','pptx'])
    assert.equal((await fs.readdir(output)).length,0)
    mode='save'
    const result=await exportVersion(artifactId)
    assert.equal(result.count,1)
    const collection=await json(path.join(result.path,'collection.json'))
    const entry=collection.figures[0]
    assert.equal(entry.artifact_id,artifactId)
    assert.equal(entry.version,version)
    const dir=path.join(result.path,entry.folder)
    const recipe=await json(path.join(dir,'metadata','composition.json'))
    assert.equal(recipe.panels[1].artifact_id,sourceId)
    assert.equal(recipe.panels[1].label,'A')
    assert.equal(recipe.layout.frames[0].x_mm,1)
    const manifest=await json(path.join(dir,'metadata','manifest.json'))
    assert(Object.keys(manifest.hashes).every(name=>!name.includes(String.fromCharCode(92))))
    for(const format of ['png','svg','pptx']){
      const file='figures/figure.'+format
      assert.equal(await hash(path.join(dir,file)),manifest.hashes[file])
      assert.equal(manifest.hashes[file],await hash(path.join(session.artifact.out,'figure.'+format)))
    }
    const svg=await fs.readFile(path.join(dir,'figures','figure.svg'),'utf8')
    assert(svg.includes('180mm')&&svg.includes('>A<')&&svg.includes('>B<'))
    const xml=slide(await fs.readFile(path.join(dir,'figures','figure.pptx')))
    assert.equal((xml.match(/<p:grpSp>/g)||[]).length,2)
    assert((xml.match(/<p:sp>/g)||[]).length>10)
    assert(xml.includes('>A<')&&xml.includes('>B<'))
    for(const panel of recipe.panels)for(const format of ['svg','png','pptx'])await fs.access(path.join(dir,panel[format]))
    await fs.access(path.join(dir,'code','reproduce.py'))
    console.log('PASS cancelled export, rejected stale export, retained version, SVG, PNG, editable PPTX, sources and manifest hashes')
  })
}
main().catch(error=>{console.error(error);process.exitCode=1})
