'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const {dispatch} = require('../../windows/protocol.cjs')
const {refOf} = require('../../app/workflows/contract.cjs')
const workflow = {id:'local/sample', version:'1.0.0', interface:'gradio'}
const ref = refOf(workflow)
const draft = {id:randomUUID(), revision:2}
const app = {url:'http://127.0.0.1:8190', password:'c'.repeat(64), digest:ref.digest}
function fixture() {
 const started=[],stopped=[]
 const h={
  marketReadDraft:()=>({...draft,workflow}),
  marketLaunchApp:p=>{started.push(p);return app},
  marketStopApp:p=>{stopped.push(p);return {stopped:true}}
 }
 const call=(params,host=async()=>({closed:true}),method='windows.workflowApp')=>
  dispatch(h,{id:randomUUID(),method,params},host)
 return {call,started,stopped,h}
}

test('only the native workflow view receives the loopback login for a pinned release or revision',async()=>{
 for(const target of [draft,{workflow:ref}]){
  const {call,started,stopped}=fixture()
  const result=await call(target,async(method,args)=>{
   assert.equal(method,'workflowApp')
   assert.equal(args.url,app.url)
   assert.equal(args.password,app.password)
   await assert.rejects(call(target),/已打开/)
   return {closed:true,password:app.password}
  })
  assert.deepEqual(result,{closed:true})
  assert.deepEqual(started,[target])
  assert.deepEqual(stopped,[{digest:ref.digest}])
 }
})
test('the renderer cannot choose a process, browser, address, secret or source code',async()=>{
 const {call,started}=fixture()
 for(const p of [{},{id:draft.id,revision:0},{...draft,revision:1},{...draft,workflow:ref},
  {workflow:{...ref,source:'none'}},{workflow:{...ref,digest:''}},{...draft,browser:true},
  {...draft,python:'other'},{...draft,url:app.url},{...draft,password:'x'}])
  await assert.rejects(call(p))
 for(const method of ['marketLaunchApp','marketStopApp','host.reply'])
  await assert.rejects(call(draft,undefined,method))
 assert.equal(started.length,0)
})
test('failed, replaced and dismissed previews release the companion and do not expose its login',async()=>{
 for(const bad of [{url:'http://localhost:8190'},{url:app.url+'/next'},{url:'http://127.0.0.1:65536'},
  {url:[app.url]},{url:'http://127.0.0.1:80'},{password:[app.password]},{password:'not-hex'},{digest:'d'.repeat(64)}]){
  const {call,h,stopped}=fixture()
  h.marketLaunchApp=()=>({...app,...bad})
  let opened=false
  await assert.rejects(call(draft,async()=>{opened=true}))
  assert.equal(opened,false)
  assert.equal(stopped.length,1)
 }
 const {call,stopped}=fixture()
 await assert.rejects(call(draft,async()=>{throw Error('renderer closed')}))
 await assert.rejects(call(draft,async()=>({error:'failed'})))
 await call(draft)
 assert.equal(stopped.length,3)
})
test('Windows companion dependency pins track the Mac requirements and shared labels',()=>{
 const {fieldLabel}=require('../../app/workflows/application.cjs')
 assert.equal(fieldLabel('image',{}),'图像')
 assert.equal(fieldLabel('image',{description:'TEM data'}),'TEM data')
 const read=p=>fs.readFileSync(path.resolve(__dirname,'../..',p),'utf8')
 const manifest=JSON.parse(read('windows/gradio-runtime.json'))
 const wheels=Object.entries(manifest.wheels).map(([file,sha])=>{
  assert.match(sha,/^[a-f0-9]{64}$/)
  const [name,v]=file.split('-')
  return name.toLowerCase().replaceAll('_','-')+'=='+v
 })
 const mac=read('requirements-gradio.txt').split(/\r?\n/).filter(s=>s&&!s.startsWith('#'))
 assert.deepEqual(wheels.sort(),[...mac,'colorama==0.4.6'].sort())
 const languages=Object.values(JSON.parse(read('shared/locales/ui.json')))
 for(const label of ['预览 Gradio 应用','在应用内运行','正在启动本机应用…','关闭配套应用'])
  for(const language of languages)assert.ok(language[label])
})
test('workflow controls follow each UI language while author content stays verbatim',async t=>{
 const locales=require('../../shared/locales/ui.json')
 const {setLanguage,t:label}=await import('../../windows/ui/locale.js')
 const {graph,typeLabel}=await import('../../windows/ui/workflow-graph.js')
 const {workflow:w}=require('../../app/workflows/components.cjs').addComponent({component:'parameter'})
 w.nodes[0].title='读取单列 CSV'
 const original=structuredClone(w)
 const before=globalThis.document
 t.after(()=>{if(before===undefined)delete globalThis.document;else globalThis.document=before})
 globalThis.document={documentElement:{}}
 const keys=new Set()
 for(const part of ['editor','graph','preview']){
  const source=fs.readFileSync(path.resolve(__dirname,'../../windows/ui/workflow-'+part+'.js'),'utf8')
  for(const match of source.matchAll(/uiText\('([^']+)'\)/g))keys.add(match[1])
 }
 assert.ok(keys.size>100)
 for(const [language,strings] of Object.entries(locales)){
  setLanguage(language,strings)
  for(const key of keys){
   const text=label(key)
   assert.ok(typeof text==='string'&&text.trim(),key)
   if(strings[key])assert.equal(text,strings[key])
   if(language==='en')assert.doesNotMatch(text,/\p{Script=Han}/u,key)
  }
  const g=graph(w)
  assert.equal(g.items.get('inputs').title,label('流程输入'))
  assert.equal(g.items.get(w.nodes[0].id).title,'读取单列 CSV')
  assert.equal(typeLabel({type:'number',unit:'µm'}),label('数值')+' · µm')
  assert.deepEqual(w,original)
 }
})
