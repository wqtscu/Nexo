'use strict'
// Offline Windows bridge acceptance. Every input and its expected values are
// generated here, independent of the production worker and any user library.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {isolatedStudio}=require('./isolated-studio.cjs')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const series=(n,fn)=>Array.from({length:n},(_,i)=>fn(i))
const lines=rows=>rows.join('\n')+'\n'
function near(actual,expected,tolerance=1e-9){
 assert(Number.isFinite(actual)&&Math.abs(actual-expected)<=tolerance,
   'Expected '+expected+' ± '+tolerance+', received '+actual)
}

// Single little-endian, uncompressed grayscale TIFF. An eight-pixel grating
// makes the center line and its calibrated distances independently checkable.
function grating(){
 const w=48,h=32,entries=10,start=8+2+entries*12+4
 const bytes=Buffer.alloc(start+w*h)
 bytes.write('II')
 bytes.writeUInt16LE(42,2)
 bytes.writeUInt32LE(8,4)
 bytes.writeUInt16LE(entries,8)
 const tags=[[256,w],[257,h],[258,8],[259,1],[262,1],[273,start],[277,1],[278,h],[279,w*h],[284,1]]
 tags.forEach(([tag,value],i)=>{
  const offset=10+i*12
  bytes.writeUInt16LE(tag,offset)
  bytes.writeUInt16LE([273,279].includes(tag)?4:3,offset+2)
  bytes.writeUInt32LE(1,offset+4)
  bytes.writeUInt32LE(value,offset+8)
 })
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  bytes[start+y*w+x]=128+Math.round(80*Math.cos(Math.PI*x/4)+20*Math.cos(Math.PI*y/8))
 }
 return bytes
}

function samples(){
 // Ground-truth R0 + (R1 || C1) impedance, decreasing frequency, exported -Z''.
 const impedance=series(41,i=>{
  const f=10**(5-i*.15),k=2*Math.PI*f*41*.00015
  return [f,3.6+41/(1+k*k),41*k/(1+k*k)].join('\t')
 })
 const diffraction=series(601,i=>{
  const angle=16+i*.05
  const peak=(center,width)=>Math.exp(-.5*((angle-center)/width)**2)
  return angle.toFixed(2)+' '+(80+.8*angle+650*peak(24,.2)+400*peak(38,.3))
 })
 return [
  {tool:'cv',name:'往返扫描.csv',rows:5,fields:['E_mV','I_uA'],
   bytes:lines(['E_mV,I_uA','0,0','100,20','200,0','100,-10','0,0']),
   options:{x:'E_mV',y:'I_uA',voltage_unit:'mV',current_unit:'uA',scan_rate:'20'},
   check(m,csv){
    near(m.maximum_current_A,20e-6);near(m.minimum_current_A,-10e-6)
    near(m.potential_at_maximum_V,.1);near(m.potential_at_minimum_V,.1)
    const curve=csv('curve.csv',5)
    assert.deepEqual(curve.map(r=>Number(r[0])),[0,.1,.2,.1,0])
    const branches=csv('branch-integrals.csv',2)
    near(+branches[0][3],.0001);near(+branches[1][3],-.00005)
   }},
  {tool:'eis',name:'RC reference.tsv',rows:41,fields:['Hz','Re','minusIm'],
   bytes:lines(['Hz\tRe\tminusIm',...impedance]),
   options:{x:'Hz',y:'Re',z:'minusIm',imaginary:'−Z″',circuit:'R0-p(R1,C1)'},
   check(m,csv){
    near(m.parameters.R0,3.6,.001);near(m.parameters.R1,41,.001);near(m.parameters.C1,.00015,1e-7)
    near(m.relative_rmse,0,1e-5)
    const data=csv('impedance.csv',41)
    near(+data[0][0],.1);near(+data.at(-1)[0],1e5)
    assert(data.every(r=>+r[2]<0))
    csv('parameters.csv',3);csv('residuals.csv',41)
   }},
  {tool:'xrd',name:'双峰.xy',rows:601,fields:['列 1','列 2'],
   bytes:lines(diffraction),options:{x:'列 1',y:'列 2',baseline:'AsLS',prominence:'0.08',wavelength:'1.5406'},
   check(m,csv){
    assert.equal(m.candidate_peaks,2)
    const peaks=csv('peaks.csv',2)
    for(const [i,angle] of [24,38].entries()){
     near(+peaks[i][0],angle,.051)
     near(+peaks[i][3],1.5406/(2*Math.sin(angle*Math.PI/360)),.01)
     near(+peaks[i][2],2.35482*[.2,.3][i],.05)
    }
    const curve=csv('profile.csv',601)
    assert(+curve[0][2]>0)
   }},
  {tool:'stem',name:'条纹.tif',bytes:grating(),options:{pixel_size:'0.04'},
   check(m,csv){
    assert.deepEqual(m,{width:48,height:32,pixel_size_nm:.04})
    const rows=csv('profile.csv',48)
    near(+rows[0][1],228);near(+rows[4][1],68);near(+rows[47][0],1.88)
   }},
  {tool:'ebsd',name:'两相.ctf',options:{},
   bytes:lines(['Channel Text File','Phase\tX\tY\tBC',
    ...series(24,i=>[i%6===0?0:i%2+1,i%6,Math.floor(i/6),80+i].join('\t'))]),
   check(m,csv){
    assert.equal(m.points,24);near(m.indexed_fraction,20/24)
    const rows=csv('scan-points.csv',24)
    assert.equal(rows.filter(r=>r[4]==='0').length,4)
   }},
  {tool:'ebsd',name:'零相号.ang',options:{},
   bytes:lines(['# Euler1 Euler2 Euler3 X Y IQ CI Phase',
    ...series(24,i=>[0,0,0,i%6,Math.floor(i/6),180+i,i%8===0?-1:.7,i%2].join(' '))]),
   check(m,csv){
    assert.equal(m.points,24);near(m.indexed_fraction,21/24)
    const rows=csv('scan-points.csv',24)
    // ANG uses confidence rather than the phase number for indexing status.
    assert(rows.some(r=>+r[2]===0&&r[4]==='1'))
    assert.equal(rows.filter(r=>r[4]==='0').length,3)
   }},
  {tool:'gcd',name:'工步.dat',rows:6,fields:['Ah','V','step'],
   bytes:lines(['Ah;V;step','0;3.2;C','0.0004;3.6;C','0.0008;4.1;C','0;4.1;D','0.0004;3.5;D','0.0007;3.1;D']),
   options:{x:'Ah',y:'V',group:'step',capacity_unit:'Ah',mass:'5'},
   check(m,csv){
    const rows=csv('curve.csv',6)
    near(+rows[2][0],160);near(+rows[5][0],140)
    assert.deepEqual(rows.map(r=>r[2]),['C','C','C','D','D','D'])
   }}
 ]
}

async function verifyFiles(call,item){
 const {sample,result:{record,assets,report}}=item
 const files=new Map()
 const prefix=path.parse(sample.name).name+' · '
 for(const asset of assets){
  const copy=await call('labOpenRecordAsset',{project_id:record.project_id,record_id:record.id,id:asset.id})
  const data=Buffer.from(copy.base64,'base64')
  assert(!Object.hasOwn(copy,'path')&&data.length>0)
  assert.equal(copy.bytes,data.length)
  assert.equal(asset.bytes,data.length)
  assert.equal(copy.sha256,hash(data))
  assert.equal(asset.sha256,copy.sha256)
  assert.equal(copy.name,asset.name)
  assert(asset.mime&&copy.mime===asset.mime)
  if(asset.name===sample.name){
   assert.deepEqual(data,sample.bytes)
   files.set('original',data)
  }else{
   assert(asset.name.startsWith(prefix))
   files.set(asset.name.slice(prefix.length),data)
  }
 }
 assert.equal(files.size,assets.length)
 assert(files.has('original'))
 const png=files.get('figure.png')
 assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
 assert(png.readUInt32BE(16)>300&&png.readUInt32BE(20)>300)
 assert.match(files.get('figure.svg').toString(),/<svg\b[\s\S]+<\/svg>/)
 assert.deepEqual(JSON.parse(files.get('report.json').toString()),report)
 const checked=new Set()
 // Fixtures use simple numeric fields and one-letter groups, without quoting.
 const csv=(name,count)=>{
  const rows=files.get(name).toString().trim().split(/\r?\n/).slice(1).map(row=>row.split(','))
  assert.equal(rows.length,count,name)
  checked.add(name)
  return rows
 }
 sample.check(report.metrics,csv)
 assert.equal(files.size,4+checked.size)
 console.log('PASS',sample.tool,sample.name,'numerical reference and',assets.length,'verified files')
}

async function main(){
 const {run,qa}=await isolatedStudio('battery')
 const cases=samples()
 for(const s of cases){
  s.path=path.join(qa,s.name)
  s.bytes=Buffer.from(s.bytes)
  await fs.writeFile(s.path,s.bytes,{flag:'wx'})
 }
 const profile={enabled:true,direction:'cathode',role:'researcher'}
 const {project_id,source,items}=await run(async call=>{
  const catalog=await call('notebookBatteryCatalog')
  assert.equal(catalog.id,'battery')
  assert(catalog.cards.length>=14)
  assert.deepEqual(catalog.tools.map(t=>t.id).sort(),[...new Set(cases.map(s=>s.tool))].sort())
  const project=await call('notebookProjectCreate',{name:'合成标样 · 电池工具检查'})
  const project_id=project.id
  const update={project_id,expected_revision:project.revision,profile:{...profile,enabled:false}}
  await assert.rejects(call('notebookBatteryProfile',update),/确认/)
  const disabled=await call('notebookBatteryProfile',{...update,confirmed:true})
  const args=s=>({project_id,tool:s.tool,path:s.path,options:s.options,confirmed:true})
  await assert.rejects(call('notebookBatteryRun',args(cases[0])),/启用/)
  await assert.rejects(call('notebookBatteryProfile',{...update,profile,confirmed:true}),/版本/)
  const enabled=await call('notebookBatteryProfile',{...update,profile,confirmed:true,expected_revision:disabled.revision})
  assert.deepEqual(enabled.payload.batteryProfile,profile)
  assert.equal(enabled.revision,project.revision+2)
  console.log('PASS catalog, profile consent, enable/disable and revision conflict')
  const first=await call('notebookSave',{project_id,payload:{name:'样品 S-07',entryType:'entry',
    status:'complete',notes:'合成标样',researchLinks:[],experimentDate:'2026-12-01'}})
  const revised=await call('notebookSave',{project_id,id:first.id,expected_revision:first.revision,payload:{notes:'合成标样 · 已复核'}})
  const source={id:revised.id,revision:revised.revision,name:revised.payload.name}
  const request=s=>({...args(s),record_id:source.id,record_revision:source.revision})
  const cv=request(cases[0])
  await assert.rejects(call('notebookBatteryPreview',{tool:'stem',path:cv.path}),/格式/)
  await assert.rejects(call('notebookBatteryRun',{...cv,confirmed:false}),/确认/)
  await assert.rejects(call('notebookBatteryRun',{...cv,record_revision:first.revision}),/版本|改变/)
  await assert.rejects(call('notebookBatteryRun',{...cv,options:{...cv.options,extra:'unexpected'}}),/参数/)
  const gcd=request(cases.find(s=>s.tool==='gcd'))
  await assert.rejects(call('notebookBatteryRun',{...gcd,options:{...gcd.options,capacity_unit:'mAh/g'}}),/重复/)
  const before=await call('notebookState',{project_id})
  assert(!before.records.some(r=>r.kind==='asset'||r.payload.batteryAnalysis))
  console.log('PASS rejected invalid file, missing consent, stale source, unknown options and double mass normalization')
  const items=[]
  for(const sample of cases){
   const {tool,path:file,name,options}=sample
   const spec=catalog.tools.find(t=>t.id===tool)
   assert(spec.formats.includes(path.extname(name).slice(1)))
   const preview=await call('notebookBatteryPreview',{tool,path:file})
   assert.equal(preview.filename,name)
   assert.equal(preview.rows,sample.rows??null)
   assert.deepEqual(preview.columns,sample.fields||[])
   if(sample.rows)assert.equal(preview.sample.length,4)
   const result=await call('notebookBatteryRun',request(sample))
   const {record,report,assets}=result
   assert(!Object.hasOwn(result,'previewPath')&&!JSON.stringify(result).includes(path.basename(qa)))
   assert.equal(record.origin,'computed')
   assert.equal(record.project_id,project_id)
   assert.equal(record.kind,'experiment')
   assert.equal(record.state,'confirmed')
   assert.deepEqual(record.payload.attachment_ids,assets.map(a=>a.id))
   assert.deepEqual(record.payload.batteryAnalysis,report)
   assert.deepEqual(record.payload.batterySourceRecord,source)
   assert.deepEqual(report.sourceRecord,source)
   assert.deepEqual(report.input,{name,sha256:hash(sample.bytes)})
   assert.deepEqual(report.options,{...Object.fromEntries(spec.fields.map(f=>[f.id,f.default])),...options})
   assert.equal(report.pack,catalog.id)
   assert.equal(report.packVersion,catalog.version)
   assert.equal(report.tool,tool)
   assert.equal(report.networkUsed,false)
   assert(report.method&&report.cautions.length&&report.summary.length)
   assert(record.payload.notes.includes(report.summary[0]))
   assert.equal(assets.filter(a=>a.name.endsWith(' · figure.png')&&a.mime==='image/png').length,1)
   assert.equal(hash(await fs.readFile(file)),report.input.sha256)
   await fs.rename(file,file+'.moved')
   items.push({sample,result})
   console.log('PASS',tool,name,'input preview, analysis and source record v'+source.revision)
  }
  await assert.rejects(call('labOpenRecordAsset',{project_id,record_id:source.id,id:items[0].result.assets[0].id}),/附件/)
  await call('notebookSave',{project_id,id:source.id,expected_revision:source.revision,payload:{notes:'分析后另存修订'}})
  return {project_id,source,items}
 })
 await run(async call=>{
  const state=await call('notebookState',{project_id})
  assert.deepEqual(state.projects.find(p=>p.id===project_id).payload.batteryProfile,profile)
  assert.equal(state.records.find(r=>r.id===source.id).revision,source.revision+1)
  assert.equal(state.records.filter(r=>r.payload.batteryAnalysis).length,items.length)
  const history=await call('notebookHistory',{project_id,id:source.id})
  assert(history.revisions.some(r=>r.revision===source.revision&&r.payload.notes==='合成标样 · 已复核'))
  for(const item of items){
   const {record,report}=item.result
   const saved=state.records.find(r=>r.id===record.id)
   assert.deepEqual(saved.payload.batterySourceRecord,source)
   assert.deepEqual(saved.payload.batteryAnalysis,report)
   await verifyFiles(call,item)
  }
  console.log('PASS restart after moving originals and revising source, saved profile and evidence for',
    new Set(items.map(i=>i.sample.tool)).size,'tools,',items.length,'analyses,',
    items.reduce((sum,i)=>sum+i.result.assets.length,0),'files')
 })
}
main().then(()=>require('./battery-public.cjs').verifyPublic())
 .then(()=>require('./battery-selection.cjs').verifySelection())
 .catch(e=>{console.error(e.stack||e.message);process.exitCode=1})
