'use strict'
const assert=require('node:assert/strict')
const test=require('node:test')
const {dispatch}=require('../../windows/protocol.cjs')
const layout=import('../../windows/ui/translation-layout.js')
const reader=import('../../windows/ui/translated-reader.js')
const line=(text,x=10,y=10,w=118)=>({text,x,y,w,h:12})
const page=(...items)=>({width:320,height:200,rotation:0,items})
const row=(original,translation='测试',role='body')=>({id:original,original,translation,role})
const sample='Stable material.'
const entries=[row(sample)]
const scope={projectId:'p',documentId:'d',indexRevision:'i',page:1,sha256:'a'.repeat(64)}
const consent={model:'example',account:'fixture'}
const pdf={numPages:1,getPage:async()=>({
 getViewport:()=>({...page(),transform:[1,0,0,-1,0,200]}),
 getTextContent:async()=>({items:[{str:sample,dir:'ltr',width:100,transform:[12,0,0,12,10,180]}]})
})}
const data=(n=0,rows=entries)=>({rows,page:1,indexRevision:'i',complete:n===0,remainingUnits:n})
const active=()=>true

test('keep columns distinct and require complete coverage of adjacent sentences',async()=>{
 const {planTranslation}=await layout
 const sheet=page(line('First. Second.'),line('Next.',170))
 const first=row('First.'),second=row('Second.'),next=row('Next.')
 const all=planTranslation(sheet,[first,next,second])
 assert.deepEqual(all.blocks.map(b=>b.rows),[[first,second],[next]])
 assert.equal(all.blocks[0].lines[0].text,'测试测试')
 assert.equal(all.blocks[1].rects[0].x,170)
 assert.deepEqual(planTranslation(sheet,[first,next]).unplaced,[first])
 assert.equal(planTranslation(sheet,[row('First. Second. Next.')]).blocks.length,0)
})

test('preserve recurring text, protected objects, clipped rows and rotated pages',async()=>{
 const {planTranslation}=await layout
 for(const sheet of [
  page(),page(line(sample),line(sample,12,28)),page(line(sample,-1)),
  page(line(sample),line('chart',11,12)),page({...line(sample),protected:true}),
  {...page(line(sample)),rotation:90}
 ]){
  const plan=planTranslation(sheet,entries)
  assert.equal(plan.blocks.length,0)
  assert.deepEqual(plan.unplaced,entries)
 }
 for(const role of ['formula','byline','equation','table','note']){
  assert.equal(planTranslation(page(line(sample)),[row(sample,'公式',role)]).blocks.length,0)
 }
 assert.equal(planTranslation(page(line(sample)),[row(sample,'')]).blocks.length,0)
 assert.equal(planTranslation(page(line(sample)),[row(sample,sample)]).blocks.length,0)
})

test('fit a hyphenated sentence across two printed lines without dropping text',async()=>{
 const {planTranslation,fontSizes}=await layout
 const sheet=page(line('Stable mate-',10,8,80),line('rial.',10,24,60))
 const output='测试化学材料稳定情况'
 const sizes=fontSizes.map(n=>planTranslation(sheet,entries,n).blocks[0].lines[0].size)
 assert.deepEqual(fontSizes,[80,90,100,115,130])
 assert.ok(sizes.every((n,i)=>i===0||n>sizes[i-1]))
 const plan=planTranslation(sheet,[row(sample,output)])
 assert.equal(plan.blocks[0].lines.map(l=>l.text).join(''),output)
 assert.equal(plan.blocks[0].rects.length,2)
 assert.equal(planTranslation(sheet,[row(sample,'很长'.repeat(250))]).blocks.length,0)
 assert.throws(()=>planTranslation(sheet,entries,999))
 assert.throws(()=>planTranslation(page(line(sample,NaN)),entries))
})

test('chemical groups, charges, citations and ordinary IDs keep their original characters',async()=>{
 const {typography}=await layout
 const text='A1 E3 Ca(OH)2、H2O、LiFePO4、Fe3+、NaCl₂ [10–14]。'
 const runs=typography(text)
 assert.equal(runs.map(x=>x.text).join(''),text)
 assert.deepEqual(runs.filter(x=>x.script).map(x=>[x.text,x.script]),
  [['2','sub'],['2','sub'],['4','sub'],['3+','sup'],['₂','sub'],['[10–14]','sup']])
})

test('PDF coordinates and nonwhite graphics protection',async()=>{
 const {pageGeometry}=await layout
 const {protectArtwork}=await reader
 const geometry=await pageGeometry(await pdf.getPage())
 assert.equal(geometry.items[0].x,10)
 assert.ok(Math.abs(geometry.items[0].y-10.16)<.001)
 const background=new Uint8Array(320*200*4)
 const canvas={width:320,height:200,getContext:()=>({getImageData:()=>({data:background})})}
 background.fill(255);protectArtwork(geometry,canvas)
 assert.equal(geometry.items[0].protected,undefined)
 background.fill(0);protectArtwork(geometry,canvas)
 assert.equal(geometry.items[0].protected,true)
})

test('batch translation begins from cache, pins consent and stops without progress',async()=>{
 const {readTranslation}=await reader
 const calls=[],counts=[2,1,1]
 const call=async(name,args)=>{assert.equal(name,'literatureReadingPage');calls.push(args);return data(counts.shift())}
 const result=await readTranslation(call,scope,1,consent,active)
 assert.equal(result.remainingUnits,1)
 assert.deepEqual(calls.map(p=>p.confirmed),[false,true,true])
 for(const p of calls.slice(1)){
  assert.equal(p.expectedModel,consent.model);assert.equal(p.expectedAccount,consent.account)
 }
 await assert.rejects(readTranslation(async()=>({...data(),indexRevision:'other'}),scope,1,null,active),/索引/)
})

test('only an enabled, confirmed model and unchanged account can continue',async()=>{
 let count=0
 const h={settingsGet:async()=>({networkMode:'cloud',model:consent.model,chatGPT:{activeID:consent.account}}),
  literatureReadingPage:async()=>{count++;return data()}}
 const request=(extra={})=>dispatch(h,{id:'test',method:'literatureReadingPage',params:{...scope,translate:true,
  confirmed:true,expectedModel:consent.model,expectedAccount:consent.account,...extra}})
 await assert.rejects(request({confirmed:false}),/确认/)
 await assert.rejects(request({expectedModel:'other'}),/账户/)
 await assert.rejects(request({expectedAccount:'other'}),/账户/)
 await assert.rejects(request({prepare:true}),/当前页/)
 assert.equal(count,0)
 await request()
 h.settingsGet=async()=>({networkMode:'offline'})
 await assert.rejects(request(),/本地模式/)
 assert.equal(count,1)
})

test('offline export requests no destination for an empty or unplaceable page',async()=>{
 const {exportEdition}=await reader
 for(const rows of [[],[row('Missing.')]]){
  const calls=[]
  const call=async(name,p)=>{calls.push(name);assert.equal(p.translate,false);return data(1,rows)}
  await assert.rejects(exportEdition({call,pdf,scope,percent:100,active,progress(){}}),/译文/)
  assert.deepEqual(calls,['literatureReadingPage'])
 }
})

test('online export chooses destination first and cancel sends no paper content',async()=>{
 const {exportEdition}=await reader
 const calls=[]
 const call=async name=>{calls.push(name);return {canceled:true}}
 await exportEdition({call,pdf,scope,percent:100,active,consent,progress(){}})
 assert.deepEqual(calls,['windows.pdfEditionStart'])
})

test('offline export passes geometry only, rechecks page count and cancels failed writes',async()=>{
 const {exportEdition}=await reader
 const calls=[]
 let count=1
 const call=async(name,p)=>{
  calls.push(name)
  if(name==='literatureReadingPage')return data()
  if(name==='windows.pdfEditionStart')return {count,exportId:'job'}
  if(name==='windows.pdfEditionPage'){
   assert.deepEqual(Object.keys(p).sort(),['exportId','geometry','page'])
   assert.equal(p.geometry.items[0].text,sample)
  }
  if(name==='windows.pdfEditionFinish')throw Error('write error')
 }
 await assert.rejects(exportEdition({call,pdf,scope,percent:100,active,progress(){}}),/write error/)
 assert.deepEqual(calls,['literatureReadingPage','windows.pdfEditionStart','windows.pdfEditionPage',
  'windows.pdfEditionFinish','windows.pdfEditionCancel'])
 count=2;calls.length=0
 await assert.rejects(exportEdition({call,pdf,scope,percent:100,active,progress(){}}),/页数/)
 assert.deepEqual(calls,['literatureReadingPage','windows.pdfEditionStart','windows.pdfEditionCancel'])
})
