'use strict'
// Usage: node scripts/build-windows-review.cjs <extracted package> <handoff documents>
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
if(process.argv.length!==4)throw Error('Expected program and documentation directories')
const [app,doc]=process.argv.slice(2).map(dir=>path.resolve(dir))
const read=file=>fs.readFileSync(file,'utf8')
const {stages}=require(path.join(app,'windows/validation/status.cjs'))
const csv=read(path.join(doc,'端侧功能对照.md')).split(/\r?\n/).filter(row=>/^\| \d\d \|/.test(row))
const rows=csv.map((line,index)=>{
 const [,id,task,swift,win,check]=line.split('|').map(x=>x.trim().replace(/[*\x60]/g,''))
 if(Number(id)!==index+1||!win||!task||!check)throw Error('Incomplete comparison row '+id)
 return {id,task,swift,win,check}
})
// The previous comparison guide ended at 32. Keep those IDs stable for the new report.
if(rows.length===32&&stages['dots-cycle'])rows.push({
 id:'33',task:'Dots 跟进研究问题与组会交接',swift:'Chat/ChatSidebar.swift、Research/KnowledgeWorkspace.swift',
 win:'侧栏 Dots → 跟进 → 研究进展。离线使用项目、假设、证据和待验证事项。自动检查见 dots-cycle.log。',
 check:'在两个相似项目中分别记录研究问题，核对组会范围与原聊天入口。检查反例、来源修订、窄窗草稿、未读状态、暂停和重启。撤销跟进后核对原记录。'
})
const manifest=fs.readFileSync(path.join(app,'SHA256SUMS'))
const data={rows,stages,version:JSON.parse(read(path.join(app,'package.json'))).version,
  digest:crypto.createHash('sha256').update(manifest).digest('hex'),
  files:manifest.toString().trim().split(/\r?\n/).length}
if(rows.length!==33||!rows.some(r=>r.task.includes('Dots'))||Object.keys(stages).length!==27||!stages['dots-cycle']||data.files<1)throw Error('Update interface counts before rebuilding')
const page=read(path.join(__dirname,'windows-review.html.in'))
fs.writeFileSync(path.join(doc,'Windows实机验收.html'),page.replace('/*@data*/',()=>JSON.stringify(data).replaceAll('<','\\u003c')))
console.log('Built Windows checklist',data.version,data.files,data.digest)
