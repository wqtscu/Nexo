'use strict'
// Offline checks against five distributed measurements. The source notes and
// QA sidecars retain attribution and the exact input transformation, including
// the author's source_file and source_row columns on the three selected traces.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {isolatedStudio}=require('./isolated-studio.cjs')
const root=path.resolve(__dirname,'../../resources')
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
function near(actual,expected,epsilon=1e-11){
 assert(Number.isFinite(actual)&&Math.abs(actual-expected)<=epsilon,
   'Measured reference '+expected+' differs from '+actual)
}
const references=[
 {tool:'cv',file:'samples/binder_cv.csv',cell:'CPC 0.1 mV/s',rows:8005,
  sha:'b5abe5114a986ca0ccc8c38bfb3a9278c8d10a9dd7d447866a94ecac49a09bcf',
  options:{x:'voltage_V',y:'current_A',voltage_unit:'V',current_unit:'A',scan_rate:'0.1'},
  async check({metrics,table,rows,meta}){
   assert.match(meta.current_origin,/divided by 1000 to A/)
   near(metrics.maximum_current_A,9.708234502113566e-5)
   near(metrics.minimum_current_A,-8.488879951692408e-5)
   near(metrics.potential_at_maximum_V,3.6350679)
   near(metrics.potential_at_minimum_V,3.2551303)
   const curve=await table('curve.csv','potential_V,current_A',rows.length)
   rows.forEach((r,i)=>{near(+curve[i][0],+r[2]);near(+curve[i][1],+r[3])})
  }},
 {tool:'eis',file:'samples/keysight_eis.csv',cell:'ID01',rows:44,
  sha:'b0d0666d0f2671e7c402c1170137f065cc59f720cda39316ab0b7cfb58c1f052',
  options:{x:'frequency_Hz',y:'z_real_Ohm',z:'z_imag_Ohm',imaginary:'Z″',circuit:'仅绘图'},
  async check({metrics,table,rows,meta}){
   assert.equal(meta.imaginary_convention,'signed')
   assert.deepEqual(metrics,{})
   const data=await table('impedance.csv','frequency_Hz,real_Ohm,imag_Ohm',44)
   const ordered=rows.slice().sort((a,b)=>a[2]-b[2])
   ordered.forEach((r,i)=>{for(let j=0;j<3;j++)near(+data[i][j],+r[j+2],1e-8)})
   near(+data[0][2],-.00196329933092443)
   near(+data.at(-1)[2],.00577427260577679)
  }},
 {tool:'gcd',file:'samples/binder_gcd.csv',cell:'CPC',rows:5161,
  sha:'62b6c44bb1e9dd43bcce973a1f37bd6ddd864672ce6d24fd977ec160c73c1ae3',
  options:{x:'capacity_mAh_g',y:'voltage_V',group:'segment_id',capacity_unit:'mAh/g',mass:''},
  async check({table,rows,meta}){
   assert.equal(meta.capacity_basis,'recorded_mAh_g')
   assert.equal(meta.active_mass_g,null)
   const data=await table('curve.csv','capacity_mAh/g,voltage_V,group',5161)
   assert.deepEqual([...new Set(data.map(r=>r[2]))],['1','2','3','4','5','6'])
   rows.forEach((r,i)=>{near(+data[i][0],+r[5]);near(+data[i][1],+r[4]);assert.equal(data[i][2],r[2])})
   near(+data.at(-1)[0],163.00757580778512)
  }},
 {tool:'xrd',file:'materials/opxrd_int_1.csv',rows:4401,
  sha:'dfb533f6ebe601a2e3094bd1f6f65eee4796b2f08f0eb0140b31c0826e6292bc',
  options:{x:'two_theta_deg',y:'intensity',baseline:'无',prominence:'0.05',wavelength:''},
  async check({metrics,table,rows,meta}){
   assert.equal(meta.original_label.is_simulated,false)
   const data=await table('profile.csv','two_theta_deg,raw,baseline,corrected',4401)
   rows.forEach((r,i)=>{near(+data[i][0],+r[0]);near(+data[i][1],+r[1]);near(+data[i][2],0);near(+data[i][3],+r[1])})
   const peaks=await table('peaks.csv','two_theta_deg,corrected_intensity,half_prominence_width_deg,d_Angstrom',metrics.candidate_peaks)
   const max=peaks.reduce((a,b)=>+a[1]>+b[1]?a:b)
   near(+max[0],44.016008);near(+max[1],54041)
   assert(peaks.every(p=>p[3]==='')) // Dual wavelengths; no single-wavelength assumption.
  }},
 {tool:'stem',file:'materials15/microscopy/stem_zro2.tif',rows:null,
  sha:'85a3f7d485ba412f9ba8c374ef6b552dce8f951c6157062c171e56e9f4da945a',
  options:{pixel_size:''},
  async check({metrics,table,original,meta}){
   assert.equal(meta.sha256,digest(original));assert.deepEqual(meta.calibration,{})
   assert.deepEqual(metrics,{width:1024,height:1024,pixel_size_nm:null})
   const data=await table('profile.csv','distance_px,intensity',1024)
   // This exact TIFF has one uncompressed, unsigned little-endian 16-bit
   // strip at byte 336. Compare the central row without the image library.
   data.forEach((r,i)=>{near(+r[0],i);near(+r[1],original.readUInt16LE(336+2*(512*1024+i)))})
   near(data.reduce((sum,r)=>sum+Number(r[1]),0),28167449)
  }}
]

async function prepare(s,qa){
 const original=await fs.readFile(path.join(root,s.file))
 assert.equal(digest(original),s.sha,s.file)
 const sidecar=s.file.replace(/\.[^.]+$/,'.metadata.json')
 const metadata=await fs.readFile(path.join(root,sidecar))
 const meta=JSON.parse(metadata)
 assert(meta.title&&meta.creator&&meta.license&&meta.source_url)
 let input=original,rows=[]
 if(s.rows){
  // These pinned CSVs are unquoted. Refuse changed dialects rather than
  // dropping embedded delimiters or multiline data when selecting a cell.
  const lines=original.toString().trimEnd().split(/\r?\n/)
  const header=lines.shift()
  assert(!original.includes(34))
  if(s.cell)assert(header.startsWith('cell_id,')&&header.endsWith(',source_file,source_row'))
  const selected=s.cell?lines.filter(line=>line.startsWith(s.cell+',')):lines
  rows=selected.map(line=>line.split(','))
  assert.equal(rows.length,s.rows)
  if(s.cell){
   assert(rows.every((r,i)=>r[0]===s.cell&&r.at(-2)===rows[0].at(-2)&&Number(r.at(-1))===i+2))
   input=Buffer.from([header,...selected,''].join('\r\n'))
  }
 }
 const name=(s.cell?'selected-':'')+path.basename(s.file)
 const file=path.join(qa,name)
 const provenance={file:s.file,sha256:s.sha,metadata:meta,metadataSha256:digest(metadata),
   transformation:s.cell?'Exact cell_id filter. All original columns, rows in acquisition order, no rescaling.':'Unmodified bundled file.',
   selectedCell:s.cell||null,sourceFile:s.cell?rows[0].at(-2):null,
   input:{name,sha256:digest(input)},rows:s.rows,options:s.options}
 await fs.writeFile(file,input,{flag:'wx'})
 await fs.writeFile(file+'.provenance.json',JSON.stringify(provenance,null,2)+'\n',{flag:'wx'})
 return {file,meta,rows,original,provenance}
}

async function verifyPublic(){
 const {qa,run}=await isolatedStudio('battery')
 await run(async call=>{
  const {id:project_id}=await call('notebookProjectCreate',{name:'公开实测样本 · 工具复核'})
  for(const s of references){
   const {file,meta,rows,original,provenance}=await prepare(s,qa)
   const source=await call('notebookSave',{project_id,payload:{name:meta.title,entryType:'entry',
    status:'complete',notes:JSON.stringify(provenance,null,2),researchLinks:[]}})
   const preview=await call('notebookBatteryPreview',{tool:s.tool,path:file})
   assert.equal(preview.rows,s.rows)
   const {record,report,assets}=await call('notebookBatteryRun',{project_id,tool:s.tool,path:file,
    options:s.options,record_id:source.id,record_revision:source.revision,confirmed:true})
   assert.equal(report.networkUsed,false)
   assert.deepEqual(report.sourceRecord,{id:source.id,name:meta.title,revision:source.revision})
   assert.deepEqual(report.input,provenance.input)
   assert.deepEqual(report.options,s.options)
   assert.deepEqual(record.payload.batteryAnalysis,report)
   assert.equal(assets.find(a=>a.name===report.input.name).sha256,report.input.sha256)
   async function table(name,header,n){
    const asset=assets.find(a=>a.name.endsWith(' · '+name))
    assert(asset&&record.payload.attachment_ids.includes(asset.id))
    const file=await call('labOpenRecordAsset',{project_id,id:asset.id,record_id:record.id})
    const data=Buffer.from(file.base64,'base64')
    assert.equal(digest(data),asset.sha256)
    const lines=data.toString().trim().split(/\r?\n/)
    assert.equal(lines.shift(),header)
    assert.equal(lines.length,n)
    return lines.map(line=>line.split(','))
   }
   await s.check({metrics:report.metrics,table,rows,original,meta})
   console.log('PASS public',s.tool,s.cell||s.file,s.rows||'1024x1024 px',meta.source_url,'input',report.input.sha256)
  }
 })
}
module.exports={verifyPublic}
if(require.main===module)verifyPublic().catch(e=>{console.error(e.stack||e.message);process.exitCode=1})
