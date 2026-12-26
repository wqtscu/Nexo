'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),{randomUUID}=require('node:crypto');
const {sha256File}=require('../../app/data/storage.cjs');
const paste=require('../../app/agent/pasted-input.cjs'),charts=require('../../app/agent/neware-overview.cjs');
const root=path.resolve(__dirname,'../..');
const prompt='可视化一下这个里面的数据 绘制电压容量曲线 并绘制循环容量保持率曲线';
const both={voltage:true,retention:true};
const mac={skip:process.platform!=='darwin'};
async function temporary(t){
 const build=path.join(root,'build');
 await fs.mkdir(build,{recursive:true});
 const dir=await fs.mkdtemp(path.join(build,'neware-chat-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 return fs.realpath(dir);
}

test('Finder paths accept spaces, smart quotes and a separate instruction line',()=>{
 const folder='/Users/test/Desktop/Nexo test data/电化学数据';
 for(const text of ["'"+folder+"' "+prompt,"'"+folder+"’"+prompt,'“'+folder+'”\n'+prompt]){
  const parsed=paste.address(text);
  assert.deepEqual(parsed,{file:folder,prompt});
  assert.deepEqual(charts.request(parsed.prompt),both);
 }
 assert.deepEqual(charts.request('绘制电压 容量曲线'),{voltage:true,retention:false});
 assert.deepEqual(charts.request('绘制循环容量保持率曲线'),{voltage:false,retention:true});
 for(const text of ['不要画电压容量曲线','怎么绘制容量保持率','画第3圈充放电曲线','画电压比容量曲线','画以第二圈为基准的容量保持率','绘制库仑效率和容量保持率'])assert.equal(charts.request(text),undefined);
 const noAttachments=paste.address('"'+folder+'" 不要添加附件，只读取数据并'+prompt);
 assert.deepEqual(charts.request(noAttachments.prompt),both);
 assert.equal(paste.address('"'+folder+'" 不要添加附件，不要读取数据并'+prompt),undefined);
 assert.equal(paste.address('不要读取 "'+folder+'" '+prompt),undefined);
 assert.equal(paste.address("'"+folder+"' '"+folder+"' "+prompt),undefined);
});

test('First paired cycle is specific to the source, duplicates and rest-only data are accounted for',()=>{
 const entry=(id,index)=>({name:id,data:{id,context:{capabilities:index?['gcd','cycling']:[],phases:index?['charge','discharge']:['rest'],cycles:[1,2,3]},meta:{neware:{paired_cycle_indices:index?[index]:[],excluded_cycles:[1]}}}});
 const {plots,unpaired,excluded}=charts.plan([entry('a',2),entry('b',3),entry('a',2),entry('c')],both);
 assert.equal(plots.length,4);
 assert.deepEqual(plots.filter(x=>x.plot_type==='cycling').map(x=>[x.reference_cycle,x.y_mode,x.cycles]),[[2,'retention',[]],[3,'retention',[]]]);
 assert.deepEqual(plots.filter(x=>x.plot_type==='gcd').map(x=>x.cycles),[[2],[3]]);
 assert.equal(unpaired,2);assert.equal(excluded.length,2);assert.match(excluded[1],/静置/);
});

test('Superseded import stops immediately without processing remaining files',async()=>{
 let calls=0;
 await assert.rejects(charts.run({files:[{name:'a'},{name:'b'}],requested:both,signal:new AbortController().signal,
  progress:()=>{},invoke:async()=>{calls++;return {superseded:true}}}),{superseded:true});
 assert.equal(calls,1);
});

test('Folder overview does not follow links or persist grants, or mix in other attachments',mac,async t=>{
 const dir=await temporary(t),folder=path.join(dir,'Nexo test data');
 await fs.mkdir(folder);
 await fs.writeFile(path.join(folder,'cell.ndax'),'x');
 await fs.symlink(path.join(folder,'cell.ndax'),path.join(folder,'shortcut.ndax'));
 await fs.writeFile(path.join(folder,'.hidden.ndax'),'x');
 const request={file:folder,prompt},s={id:randomUUID(),agentPermission:'workspace',agentFolders:[]};
 const opts={s,request,refs:[],root:dir};
 assert.match((await paste.resolve({...opts,storeBuild:true})).notice,/选择器/);
 assert.match((await paste.resolve({...opts,s:{...s,agentPermission:'read_only'}})).notice,/只读模式/);
 assert.match((await paste.resolve({...opts,refs:['other']})).notice,/其他附件/);
 assert.match((await paste.resolve({...opts,s:{...s,teamConfig:{enabled:true}}})).notice,/普通聊天/);
 assert.equal(s.workflowAttachments,undefined);
 const result=await paste.resolve(opts);
 assert.deepEqual(result.refs,[]);assert.equal(result.inputs.length,1);
 assert.equal(s.workflowAttachments,undefined);
 assert.deepEqual(result.folder.files.map(x=>x.name),['cell.ndax']);
 const access=require('../../app/agent/agent-files.cjs');
 const [slot]=access.selectedRoots(s,result.inputs,dir);
 assert.equal(await access.resolveFile([slot],slot.id,'cell.ndax'),path.join(folder,'cell.ndax'));
 assert.deepEqual(access.selectedRoots(s,structuredClone(result.inputs),dir),[]);
 await fs.writeFile(path.join(folder,'cell.ndax'),'replacement');
 await assert.rejects(access.resolveFile([slot],slot.id,'cell.ndax'),/更改/);
 assert.deepEqual(s.agentFolders,[]);
 for(let i=0;i<12;i++)await fs.writeFile(path.join(folder,i+'.ndax'),'x');
 assert.match((await paste.resolve(opts)).notice,/12 个文件/);
 assert.equal(s.workflowAttachments,undefined);
});

test('Edit and resend in offline native chat renders both figures with traceable Neware sources',mac,async t=>{
 const original=path.resolve(process.env.NEXO_TEST_DATA||path.join(root,'test-data'),'电化学数据');
 const files=(await fs.readdir(original).catch(()=>[])).filter(f=>/\.ndax$/i.test(f)).sort();
 if(files.length!==9||!files.some(f=>f.includes('HE-20241125-rate-1_25-4')))return t.skip('Private nine-file Neware fixture unavailable');
 const dir=await temporary(t),folder=path.join(dir,'Nexo test data','电化学数据');
 await fs.mkdir(folder,{recursive:true});
 const hashes=new Map();
 for(const name of files){
  const source=path.join(original,name);
  hashes.set(name,await sha256File(source));
  await fs.copyFile(source,path.join(folder,name));
 }
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:path.join(dir,'data'),workflowData:path.join(dir,'workflow'),
  emit:()=>{},dialog:async()=>assert.fail('unexpected picker'),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();
  const h=studio.handlers;
  await h.settingsSave({networkMode:'offline'});
  const originalChat=await h.createSession();
  const message=await h.chat({id:originalChat.id,text:"'"+folder+"' 列出文件",references:[],userPathIntent:true});
  const branch=await h.branchChat({id:message.id,messageId:message.messages.find(m=>m.role==='user').id,before:true,referenceIds:[]});
  const text="'"+folder+"’"+prompt.replace('电压容量','电压 容量');
  const s=await h.chat({id:branch.id,figureId:branch.activeFigureId,text,references:[],userPathIntent:true});
  assert.equal(s.agentRun?.protocol,'local-neware');assert.equal(s.agentRun.status,'completed');
  assert.equal(s.agentFolders.length,0);assert.equal(s.datasets.length,9);
  const sent=s.messages.findLast(m=>m.role==='user');
  assert.equal(sent.workflowFiles,undefined);assert.deepEqual(sent.attachments,[]);
  assert.equal(sent.folderSource.files.length,9);
  assert.ok(!(await h.referenceIndex({id:s.id})).some(r=>r.kind==='workflow_file'));
  assert.equal(s.messages.at(-1).figureGroup.length,2);assert.match(s.messages.at(-1).text,/只有静置记录/);
  const charts=s.figures.filter(f=>f.hasArtifact);
  assert.deepEqual(charts.map(f=>f.plotType).sort(),['cycling','gcd']);
  for(const f of charts){
   const view=await h.selectFigure({id:s.id,figureId:f.id});
   const project=JSON.parse(await fs.readFile(path.join(view.artifact.out,'project.json')));
   assert.equal(new Set(project.series.map(r=>r.source_dataset_id)).size,8);
   assert.equal(project.provenance.sources.length,8);
   for(const row of project.provenance.sources)assert.equal(row.sha256,hashes.get(row.name));
   if(f.plotType==='cycling'){
    assert.equal(view.config.y_mode,'retention');
    assert.equal(view.artifact.rows,541);
    const lines=(await fs.readFile(path.join(view.artifact.out,'plot_data.csv'),'utf8')).trim().split(/\r?\n/);
    assert.equal(lines.filter(r=>/,1,100(?:\.0+)?,discharge,1,/.test(r)).length,8);
   }
  }
  for(const [name,sha] of hashes)assert.equal(await sha256File(path.join(folder,name)),sha);
  assert.equal((await h.sessionGet({id:message.id})).datasets.length,0);
 }finally{await studio.close()}
});
