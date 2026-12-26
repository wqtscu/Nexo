const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const lc=require('../../app/workspace/session-lifecycle.cjs'),figures=require('../../app/figures/figures.cjs');
const root=path.resolve(__dirname,'../..');
function blank(id='draft'){const s={id,title:'未命名研究',config:lc.initialConfig(),template:'nature_compact',messages:[],versions:[],datasetId:null,artifact:null};figures.ensure(s);return s;}
test('only untouched drafts are reusable; names, edits and authorizations are protected',()=>{
 assert(lc.isBlank(blank()));for(const patch of [{titleSet:true,title:'named'},{messages:[{role:'user',text:'x'}]},{agentFolders:[{id:'r',path:'/private'}]},{datasetEntries:[{id:'d'}]},{referenceStyleImages:[{referenceId:'reference-only'}]},{deletedFigures:[{id:'f'}]},{readFigure:true}])assert(!lc.isBlank({...blank(),...patch}));const edited=blank();edited.config.style.xlabel='My x';assert(!lc.isBlank(edited));
});
test('compact persistence reconstructs selected version, full config and recoverable figures',()=>{
 const s=blank();const a={id:'v1',project:{series:['a'],data:'x'.repeat(20000)},config:s.config};s.artifact=a;s.versions=[a];figures.sync(s);s.deletedFigures=[structuredClone(s.figures[0])];s.deletedFigures[0].id='deleted';
 const packed=JSON.stringify(lc.pack(s));assert(packed.length<JSON.stringify(s).length*.7);const loaded=lc.unpack(JSON.parse(packed));assert.deepEqual(JSON.parse(JSON.stringify(loaded)),JSON.parse(JSON.stringify(s)));assert.equal(loaded.artifact,loaded.figures[0].versions[0]);
});
test('title context excludes rows, private paths and images; output is bounded and validated',()=>{
 const s={messages:[{role:'user',text:'比较循环容量衰减'}],datasetEntries:[{id:'d'}]};const ctx=lc.titleInput(s,new Map([['d',{title:'cycle.csv',path:'/private/data',context:{kind:'battery',columns:['cycle','capacity'],rows:[{secret:'RAW DATA'}],image:'base64'}}]]));assert.equal(ctx.datasets[0].name,'cycle.csv');assert(!JSON.stringify(ctx).includes('/private'));assert(!JSON.stringify(ctx).includes('RAW DATA'));assert(lc.titleBody('m',ctx).max_tokens<=128);assert.throws(()=>lc.parseTitle({choices:[{message:{content:'{"title":"/Users/private"}'}}]}));
});
// No paid model calls: both plotting response and tiny title request are simulated.
const services=require('../../app/models/services.cjs');let calls=0,failTitle=false,lastTitleBody;
services.requestPatch=async()=>({message:'可以，请继续提供测量条件。'});
services.callDeepSeek=async(_key,_model,body)=>{if(!body.messages.some(m=>m.role==='system'&&typeof m.content==='string'&&m.content.startsWith('Name a scientific')))return {choices:[{finish_reason:'stop',message:{content:'可以，请继续提供测量条件。'}}]};calls++;lastTitleBody=body;if(failTitle)throw Error('unavailable');return {choices:[{finish_reason:'stop',message:{content:'{"title":"循环容量与寿命分析"}'}}]};};
const {createStudio}=require('../studio-core.cjs');
function make(dataRoot){return createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>true,openExternal:async()=>true});}
test('workspace lifecycle: repeated creation, safe legacy collapse, instant local title and isolated credentials',async t=>{
 const dir=path.join(root,'build/v'+require('../../package.json').version+'/lifecycle-'+Date.now());await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'sessions.json'),JSON.stringify([blank('a'),blank('b'),{...blank('named'),title:'用户名称',titleSet:true}]));
 const studio=make(dir);await studio.initialize();const h=studio.handlers;
 await t.test('legacy empty duplicates are archived and named work is preserved',async()=>{const b=await h.bootstrap({summaries:true});assert.equal(b.sessions.length,2);assert.equal(b.trash.length,1);assert(b.sessions.some(x=>x.title==='用户名称'));assert(!JSON.stringify(b.sessions).includes('config'));});
 await t.test('rapid and sequential new-chat actions reuse one draft',async()=>{const created=await Promise.all(Array.from({length:20},()=>h.createSession()));assert.equal(new Set(created.map(x=>x.id)).size,1);assert.equal((await h.bootstrap()).sessions.length,2);});
 await t.test('credentials do not change composer model or effort',async()=>{await h.settingsSave({model:'deepseek-flash',reasoningEffort:'high'});const s=await h.credentialsSave({provider:'qwen',apiKey:'only-a-fake-test-key'});assert.equal(s.model,'deepseek-flash');assert.equal(s.reasoningEffort,'high');assert(s.configuredProviders.includes('qwen'));await h.credentialsSave({provider:'deepseek',apiKey:'only-a-fake-test-key'});});
 await t.test('first conversation has an instant stable local title and no naming API request',async()=>{let s=await h.chat({id:'a',text:'绘制循环容量曲线'});assert.equal(s.title,'绘制循环容量曲线');assert.equal(s.titleSource,'task');assert.equal(s.titleStatus,'local');assert.equal(calls,0);await h.chat({id:'a',text:'将横轴调整一下'});assert.equal(calls,0);assert.equal((await h.sessionGet({id:'a'})).title,'绘制循环容量曲线');});
 await t.test('manual titles are preserved; local naming has no network dependency',async()=>{await h.renameSession({id:'a',title:'自定义名字'});assert.equal((await h.chat({id:'a',text:'继续'})).title,'自定义名字');const s=await h.createSession();failTitle=true;const answer=await h.chat({id:s.id,text:'新的课题'});assert.equal(answer.titleStatus,'local');assert(!answer.messages.at(-1).error);await h.chat({id:s.id,text:'继续'});assert.equal(calls,0);});
 await t.test('compact save survives reopen, including archived draft restore',async()=>{studio.close();const again=make(dir);await again.initialize();const b=await again.handlers.bootstrap();assert(b.sessions.some(x=>x.title==='自定义名字'));const restored=await again.handlers.restoreSession({id:b.trash[0].id});assert(restored.id);assert(restored.config);again.close();});
});
