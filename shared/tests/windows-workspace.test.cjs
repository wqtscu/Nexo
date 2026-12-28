'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const read=p=>fs.readFileSync(path.join(__dirname,'../..',p),'utf8')
const load=()=>import('../../windows/ui/workspace.js')
test('the Mac menu, shortcuts, handoff prompts and translations use the same keys',async()=>{
 const {shortcuts,modes,fields}=await load()
 const mac=read('macOS/Sources/Chat/EmptyConversationView.swift')+read('macOS/Sources/Chat/ResearchHandoffEditor.swift')
 const ui=JSON.parse(read('shared/locales/ui.json'))
 assert.equal(shortcuts.length,6);assert.equal(modes.length,3);assert.equal(fields.length,5)
 for(const label of [...shortcuts.flatMap(row=>row.slice(1,3)),...modes.flat(),...fields].filter(Boolean)){
  assert(mac.includes('"'+label+'"'),label)
  for(const dict of Object.values(ui))assert(dict[label],label)
 }
})
test('slash choices never consume a measurement, a path, an IME fragment or an existing instruction',async()=>{
 const {matchShortcuts}=await load()
 assert.deepEqual(matchShortcuts('/',false).map(x=>x[0]),['attach','compare','literature','tool','chart'])
 assert.equal(matchShortcuts('/ref',true)[0][0],'references')
 assert.equal(matchShortcuts('/对比',false)[0][0],'compare')
 for(const text of ['some /tool','1/2','/tmp/file','/chart ','//','abc','/比较1'])assert.deepEqual(matchShortcuts(text,true),[])
})
test('project groups keep pinned items separate and reveal a selected item beyond the preview',async()=>{
 const {groupChats,previewRows}=await load()
 const sessions=Array.from({length:8},(_,i)=>({id:String(i),researchProjectId:'a',pinned:i===1}))
 const groups=groupChats([...sessions,{id:'legacy',projectRootId:'f'},{id:'other'},{id:'orphan',researchProjectId:'gone'}],[{id:'a',folders:[{id:'f'}]}])
 assert.deepEqual(groups.recent.map(x=>x.id),['other','orphan'])
 assert.deepEqual(groups.pinned.map(x=>x.id),['1'])
 assert.equal(groups.chats.get('a').length,8)
 assert.deepEqual(previewRows(groups.chats.get('a'),5,'7').map(x=>x.id),['0','2','3','4','5','7'])
})
test('handoff is restricted to the selected project, version and input scope',async()=>{
 const {handoffScope,recordChoices,verifyRecords,composeHandoff}=await load()
 const initial={id:'s',researchProjectId:'p'},projects=[{id:'p',name:'Cell'}]
 const scope=handoffScope(initial,projects)
 assert.equal(scope.name,'Cell')
 for(const alt of [{teamConfig:{enabled:true}},{databaseContext:{snapshot:{}}},{experimentContext:{recordId:'a'}},{labRecords:{records:[{}]}},{researchProjectId:'missing'}]){
  assert.equal(handoffScope({...initial,...alt},projects).name,undefined)
 }
 const a={kind:'record',id:'r',version:3,fingerprint:'abc',title:'A\nB',summary:'private detail'}
 const selected=recordChoices([a,{...a,kind:'dataset'},{...a,fingerprint:''}])
 assert.equal(selected.length,1)
 assert(verifyRecords(selected,recordChoices([a])))
 for(const edit of [{version:4},{fingerprint:'xxx'},{title:'renamed'},{summary:'changed'}]){
  assert(!verifyRecords(selected,recordChoices([{...a,...edit}])))
 }
 assert(!verifyRecords(selected,[]))
 const result=composeHandoff(1,['Review','','','sample 3'],scope.name,selected)
 assert.match(result,/复核假设/);assert.match(result,/A B · v3 · r/);assert.doesNotMatch(result,/private detail|abc/)
 assert.throws(()=>composeHandoff(1,[' '],scope.name,selected))
 assert.throws(()=>composeHandoff(0,['review'],undefined,selected))
})
test('model switching respects the active billing channel, availability and image support',async()=>{
 const {availableModels}=await load()
 const settings={model:'g',modelOptions:{models:[{id:'g',provider:'chatgpt'},{id:'old',provider:'chatgpt',unavailable:true},
  {id:'k',provider:'other'},{id:'v',provider:'other',vision:false}]}}
 const ids=vision=>availableModels(settings,vision).map(m=>m.id)
 assert.deepEqual(ids(false),['g'])
 settings.model='k'
 assert.deepEqual(ids(true),['k']);assert.deepEqual(ids(false),['k','v'])
 settings.commercial={channel:'managed',modelIDs:['v']}
 assert.deepEqual(ids(false),['v']);assert.deepEqual(ids(true),[])
})
test('Codex handoffs contain versioned locators only and require the matching active grant',async()=>{
 const {codexTask,taskMatches}=await load()
 const record={id:'r',payload:{name:'Title',notes:'not included'},revision:3}
 const task=codexTask('p',{record})
 const active={active:true,scope:{kind:'project',id:'p'},collectionIds:['a']}
 assert(taskMatches(task,active));assert(!taskMatches(task,{...active,active:false}))
 assert(!taskMatches(codexTask('q',{record}),active))
 assert.match(task.prompt,/"revision":3/);assert.doesNotMatch(task.prompt,/not included|Title/)
 const dataset={id:'d',revision:4,title:'private',sha256:'a'.repeat(64)}
 assert.match(codexTask('p',{dataset,offset:60,count:15}).prompt,/offset=60 和 limit=15/)
 assert(!codexTask('p',{dataset:{...dataset,sha256:'changed'}}))
 const pair={from:{id:'1',indexRevision:'x'},to:{id:'2',indexRevision:'y'},relationship:'shared'}
 assert(taskMatches(codexTask('a',pair),active))
 assert(!taskMatches(codexTask('b',pair),active))
 assert(!codexTask('a',{...pair,to:{id:'2'}}))
 assert(!codexTask('a',{...pair,relationship:'content'}))
})
test('only trusted UI keys follow the shared Mac dictionary',async t=>{
 const {setLanguage,t:label}=await import('../../windows/ui/locale.js')
 const dict=JSON.parse(read('shared/locales/ui.json'))
 const original=globalThis.document
 globalThis.document={documentElement:{}}
 t.after(()=>{setLanguage('zh-Hans');if(original===undefined)delete globalThis.document;else globalThis.document=original})
 for(const [code,strings] of Object.entries(dict)){
  setLanguage(code,strings)
  for(const key of ['研究交接','核对文献','项目文件夹','试用示例数据','选择记录','推理强度','复制素材与引文']){
   assert.equal(label(key),strings[key]??key)
  }
  assert.equal(label('test: 4.3 V'),'test: 4.3 V')
 }
})
test('Windows forwards only reviewed reader history, chat and database actions',async()=>{
 const {dispatch}=require('../../windows/protocol.cjs')
 const run=(method,params={})=>dispatch({[method]:async p=>p},{id:'ui-23',method,params})
 const scope={projectId:'p',documentId:'d',page:2,indexRevision:4,sha256:'a'.repeat(64)}
 assert.equal((await run('literatureQuestionHistory',scope)).documentId,'d')
 await assert.rejects(run('literatureClearQuestionHistory',scope))
 await run('literatureClearQuestionHistory',{...scope,confirmed:true})
 await assert.rejects(run('notebookDatabaseReparse',{header_mode:'auto'}))
 await run('notebookDatabaseReparse',{project_id:'p',dataset_id:'d',revision:1,sha256:scope.sha256,header_mode:'none'})
 await assert.rejects(run('credentialsFileSave'))
 await assert.rejects(run('marketLaunchApp'))
 const source=await dispatch({literatureCitation:async()=>({path:'private.pdf',page:1})},{id:'ui-2',method:'literatureCitation',params:{id:'s',citationId:'c'}})
 assert.equal(source.path,undefined);assert(source.hasPDF)
})
