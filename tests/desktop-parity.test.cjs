'use strict'
// Compare source contracts in the same Git snapshot. Native interaction and
// rendering checks remain separate on each platform.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8')
const mac=name=>read('macOS/Sources/'+name+'.swift')
const app=mac('App/NexoApp')
const host=read('windows/host/DesktopCommands.cs')

test('the Windows menus carry every Mac command shortcut, using Ctrl for Command',()=>{
 const windows=new Map()
 for(const m of host.matchAll(/\bItem\(\w+,\s*"([^"]+?)\(&.\)",\s*"([^"]+)"/g))windows.set(m[1],m[2])
 const commands=[...app.matchAll(/Button\(\s*(?:L\()?"([^"]+)"\)?\s*\)\s*\{[^}]*\}\.keyboardShortcut\("([^"]+)"([^)]*)\)/g)]
 assert.ok(commands.length>=14)
 for(const [,title,key,modifiers] of commands){
  const expected='Ctrl+'+(modifiers.includes('.shift')?'Shift+':'')+key.toUpperCase()
  assert.equal(windows.get(title),expected,title)
 }
})

test('Windows shortcut fallback handles missing physical keys without consuming IME or modified input',async()=>{
 const {desktopShortcut}=await import('../windows/ui/workspace.js')
 for(const [index,action] of ['compact','standard','wide'].entries()){
  const event={key:'!@#'[index],ctrlKey:true,shiftKey:true,keyCode:49+index}
  for(const code of ['Digit'+(index+1),'','Unidentified'])assert.equal(desktopShortcut({...event,code}),action)
  for(const override of [{ctrlKey:false},{isComposing:true},{keyCode:229},{defaultPrevented:true},
   {altKey:true},{metaKey:true},{code:'Numpad'+(index+1)}])assert.equal(desktopShortcut({...event,...override}),undefined)
 }
 assert.equal(desktopShortcut({ctrlKey:true,key:'1',code:'Digit1'}),'chat')
 assert.equal(desktopShortcut({ctrlKey:true,shiftKey:true,key:'F',code:''}),'search')
})

test('compact, standard and wide presets use the Mac client dimensions',()=>{
 const policy=read('windows/host/Policy.cs')
 const dimensions=[...app.matchAll(/setContentSize\(NSSize\(width:\s*(\d+),\s*height:\s*(\d+)\)\)/g)]
 const sizes=['compact','standard','wide']
 assert.equal(dimensions.length,sizes.length)
 for(const [i,[,width,height]] of dimensions.entries()){
  assert.ok(policy.replace(/\s/g,'').includes('preset=="'+sizes[i]+'"?'+width+':'))
  const clause=i<2?'width=='+width+'?'+height+':':':'+height+';'
  assert.ok(host.replace(/\s/g,'').includes(clause),sizes[i])
 }
})

test('slash actions use the same order, labels and draft text as Swift',async()=>{
 const {shortcuts,matchShortcuts}=await import('../windows/ui/workspace.js')
 const swift=mac('Chat/EmptyConversationView').split('enum ResearchShortcut:')[1]
 const order=/\bcase\s+([\w, ]+)\n/.exec(swift)[1].split(',').map(s=>s.trim())
 const cases=section=>Object.fromEntries([...section.matchAll(/case\s+\.(\w+):\s*return\s*"([^"]+)"/gu)].map(m=>[m[1],m[2]]))
 const title=cases(swift.split('var icon:')[0]),templates=cases(swift.split('var template:')[1])
 assert.deepEqual(shortcuts.map(([id,name,text])=>[id,name,text]),order.map(id=>[id,title[id],templates[id]??null]))
 assert.deepEqual(matchShortcuts('/',true),shortcuts)
 assert.equal(matchShortcuts('/references',false).length,0)
})

test('reading font preferences, scientific typography and localized mode names match Mac',async()=>{
 const {fontSizes,fontScaleKey}=await import('../windows/ui/translation-layout.js')
 const {languages}=await import('../windows/ui/locale.js')
 const swift=mac('Literature/LiteratureChinesePDF')
 assert.deepEqual(fontSizes,JSON.parse(/\bfontSizes\s*=\s*(\[[\d, ]+\])/.exec(swift)[1]))
 assert.equal(fontScaleKey,/\bfontScaleKey\s*=\s*"([^"]+)"/.exec(swift)[1])
 const elements=mac('Literature/PDFInlineFormulaTypography').match(/\belements\s*=\s*Set\("([^"]+)"/)[1]
 assert.ok(read('windows/ui/translation-layout.js').includes(elements))
 const dictionary=JSON.parse(read('shared/locales/ui.json'))
 const library=mac('Literature/LiteratureLibraryView')
 const windows=read('windows/ui/reader.js')+read('windows/ui/translated-reader.js')
 for(const key of ['对照阅读','纯中文','译文字号','导出中文 PDF…']){
  assert.ok((library+swift).includes(key)&&windows.includes(key),key)
  for(const {id} of languages)assert.ok(dictionary[id]?.[key],id+' '+key)
 }
})
