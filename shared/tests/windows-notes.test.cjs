'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const editor=import('../../windows/ui/note-format.js')
const encode=text=>Buffer.from(text,'ascii').toString('base64')
test('notebook inserts a dated section and editable bounded RTF table, preserving surrounding styles',async()=>{
 const {fromPlain,formatRange,editRich,richMap,insertBlock,dateSection,tableSection,removeTable}=await editor
 const body='H2O\n这里\n观察', original=fromPlain(body)
 const styled=formatRange(original.map,body,1,2,'sub')
 const day=dateSection(new Date(2026,11,28,12),'zh-Hans')
 assert.match(day.text,/2026年12月28日.*星期一/)
 const dated=insertBlock(styled.map,body,4,6,day)
 assert.equal(dated.map.runs[1].mask,32)
 assert.match(dated.text,/观察$/)
 const table=tableSection(4,3)
 const doc=insertBlock(dated.map,dated.text,dated.text.length,dated.text.length,table)
 const map=richMap(doc.encoded,doc.text)
 assert.equal(map.rows.length,4)
 assert.ok(map.rows.every(r=>r.cells.length===3))
 assert.equal(map.runs[1].mask,32)
 const p=map.rows[1].cells[0].start
 const value='0.75 mg · 材料 {甲}\\表'
 const next=doc.text.slice(0,p)+value+doc.text.slice(p)
 const edited=editRich(map,doc.text,next,{start:p,end:p})
 assert.ok(edited)
 const cell=edited.map.rows[1].cells[0]
 assert.equal(next.slice(cell.start,cell.end),value)
 assert.equal(edited.map.rows.length,4)
 const second=insertBlock(edited.map,next,next.length,next.length,tableSection(2,2))
 assert.equal(removeTable(second.map,second.text,1),null)
 const cleared=removeTable(second.map,second.text,p)
 assert.equal(cleared.map.rows.length,2)
 assert.equal(cleared.map.runs[1].mask,32)
 assert.ok(!cleared.text.includes(value))
 assert.equal(editRich(map,doc.text,doc.text.slice(0,p)+doc.text.slice(p+1),{start:p,end:p+1}),null)
 assert.equal(insertBlock(map,doc.text,p,p,table),null)
 assert.equal(styled.map.rows.length,0)
 for(const args of [[1,2],[31,3],[2,1],[4,11],[2,2.5]])assert.throws(()=>tableSection(...args))
 assert.equal(tableSection(30,10).text.split('\n').length,303)
})
test('RTF export and protocol copies use verified text and styles, never opaque data or live fields',async()=>{
 const {fromPlain,richMap,insertBlock,tableSection,protocolSection,exportNote}=await editor
 const title='记录 {1}\\field',detail='2026-12-28'
 const doc=insertBlock(fromPlain('测试').map,'测试',2,2,tableSection(2,2))
 const source={name:'步骤 A',notes:doc.text,notesRTF:doc.encoded}
 const block=protocolSection(source)
 const pasted=insertBlock(fromPlain('前后').map,'前后',1,1,block)
 assert.equal(pasted.text,'前\n步骤 A\n'+source.notes+'后')
 assert.equal(pasted.map.rows.length,2)
 assert.equal(source.notesRTF,doc.encoded)
 const out=exportNote(title,detail,pasted.text,pasted.map)
 const round=richMap(out,title+'\n'+detail+'\n\n'+pasted.text)
 assert.equal(round.rows.length,2)
 assert.equal(round.runs[0].size,36)
 const other={...source,notesRTF:encode('{\\rtf1\\ansi{\\object unsafe}}')}
 assert.equal(protocolSection(other),null)
 assert.equal(richMap(encode('{\\rtf1\\ansi\\trowd\\cellx100\\intbl A\\row}'),'A'),null)
 assert.equal(richMap(encode('{\\rtf1\\ansi\\trowd\\cellx200\\cellx100\\intbl A\\cell B\\cell\\row}'),'A\nB\n'),null)
 const unsupported=encode('{\\rtf1\\ansi\\unknowncontrol text}')
 const clean=exportNote('title','','text',richMap(unsupported,'text'))
 assert.doesNotMatch(atob(clean),/unknowncontrol/)
})
test('PDF citations resolve local pages only and ignore actions, invalid references and out-of-range targets',async()=>{
 const {citationTarget,citationBounds}=await import('../../windows/ui/pdf-citations.js')
 const pdf={numPages:9,getDestination:async key=>key==='ref42'?[{num:7,gen:0},{name:'XYZ'},50,684,null]:null,
   getPageIndex:async ref=>ref.num===7?5:100}
 const link={subtype:'Link',dest:'ref42',rect:[35,481,62,492]}
 assert.deepEqual(await citationTarget(pdf,link),{page:6,x:50,y:684})
 assert.deepEqual(await citationTarget(pdf,{...link,dest:[1,{name:'FitH'},712]}),{page:2,x:null,y:712})
 assert.deepEqual(await citationTarget(pdf,{...link,dest:[0,{name:'Fit'}]}),{page:1,x:null,y:null})
 for(const change of [{dest:'missing'},{dest:[9,{name:'Fit'}]},{dest:[-1,{name:'Fit'}]},
   {dest:[{num:1,gen:0},{name:'Fit'}]},{dest:[0,{name:'JavaScript'}]},
   {url:'https://example.org'},{unsafeUrl:'file:///unknown'},{action:'NextPage'},
   {actions:{Action:['script']}},{attachment:{}},{subtype:'Widget'}])
  assert.equal(await citationTarget(pdf,{...link,...change}),null)
 const vp={width:320,height:700,convertToViewportPoint:(x,y)=>[x,700-y]}
 assert.deepEqual(citationBounds(vp,link.rect),{left:35,top:208,width:27,height:11})
 for(const rect of [null,[0,0,0,0],[1,2,3,NaN],[0,0,300,660],[330,100,400,158]])
  assert.equal(citationBounds(vp,rect),null)
})
