'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createExports}=require('../../app/figures/export-actions.cjs');
const {root}=require('./test-paths.cjs');

test('Store export releases the panel token and staging on every exit',async t=>{
 const dir=await fs.mkdtemp(path.join(root,'build','export-lifecycle-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const activeCalls=new Map(),events=[];
 const artifact={id:'version',config:{plot_type:'scatter'},out:'internal',versionNumber:1};
 const session={artifact,versions:[artifact],figures:[{id:'figure',title:'Synthetic figure',artifact,versions:[artifact]}]};
 const args={id:'chat',selections:[{figureId:'figure',artifactId:'version'}]};
 const scratch=path.join(dir,'cache','store-exports');
 let choice,failRender,abortRender,failCommit,location=dir;
 const api=createExports({
  current:()=>session,activeCalls,dialog:async()=>choice,storeRoot:()=>location,publicSession:s=>s,
  async engine({target},signal){
   assert(signal);
   await fs.mkdir(target,{recursive:true});
   await fs.writeFile(path.join(target,'figure.png'),'synthetic');
   if(abortRender)activeCalls.get('chat').abort();
   if(failRender)throw Error('synthetic render failure');
  },
  async commitExport({token,path:target}){
   assert.equal(token,'panel-token');
   if(!target){events.push('release');return {};}
   events.push('publish');
   if(failCommit)return {error:'same name already exists'};
   return {path:path.join(dir,'destination',path.basename(target))};
  },
 });
 async function clean(expected){
  assert.deepEqual(events.splice(0),expected);
  assert.equal(activeCalls.size,0);
  const paths=await fs.readdir(scratch).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  assert.deepEqual(paths,[]);
 }
 choice={canceled:true};
 assert.equal(await api.exportSelected(args),null);
 await clean([]);
 choice={exportToken:'panel-token',formats:[]};
 await assert.rejects(api.exportSelected(args),/有效导出格式/);
 await clean(['release']);
 delete choice.formats;
 location=path.join(dir,'blocked');await fs.writeFile(location,'do not alter');
 await assert.rejects(api.exportSelected(args));
 assert.equal(await fs.readFile(location,'utf8'),'do not alter');
 await clean(['release']);
 location=dir;
 failRender=true;
 await assert.rejects(api.exportSelected(args),/render failure/);
 await clean(['release']);
 failRender=false;abortRender=true;
 await assert.rejects(api.exportSelected(args),{name:'AbortError'});
 await clean(['release']);
 await assert.rejects(api.exportBundle(args,false),{name:'AbortError'});
 await clean(['release']);
 abortRender=false;failCommit=true;
 await assert.rejects(api.exportSelected(args),/same name/);
 await clean(['publish','release']);
 failCommit=false;
 assert.equal((await api.exportSelected(args)).count,1);
 await clean(['publish','release']);
});
test('chat export preserves the referenced historical version without changing the active canvas',async t=>{
 const dir=await fs.mkdtemp(path.join(root,'build','chat-export-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const older={id:'v1',out:'old-source',config:{plot_type:'custom'},versionNumber:1},latest={id:'v2',out:'new-source',config:{plot_type:'custom'},versionNumber:2};
 const figure={id:'fig',title:'Nyquist',artifact:latest,versions:[older,latest]},session={activeFigureId:'fig',artifact:latest,versions:[older,latest],figures:[figure],messages:[{id:'reply',role:'assistant',figureId:'fig',artifactId:'v1'}]};
 const used=[];let remembered=0,dialogs=0;
 const api=createExports({current:()=>session,activeCalls:new Map(),publicSession:s=>s,dialog:async()=>{dialogs++;return {filePaths:[dir],formats:['png','pdf']}},engine:async args=>{used.push(args);await fs.mkdir(args.target);},onExport:async()=>{remembered++}});
 const args={id:'chat',selections:[{figureId:'fig',artifactId:'v1'}]};
 await assert.rejects(api.exportSelected(args),/当前显示/);
 await assert.rejects(api.exportSelected({...args,messageId:'missing'}),/不可用/);
 await assert.rejects(api.exportSelected({...args,messageId:'reply',selections:[{figureId:'fig',artifactId:'v2'}]}),/不一致/);
 assert.equal(dialogs,0);
 const result=await api.exportSelected({...args,messageId:'reply'});assert.equal(result.count,1);assert.equal(used[0].artifact,'old-source');assert.deepEqual(used[0].formats,['png','pdf']);assert.equal(session.artifact.id,'v2');assert.equal(figure.artifact.id,'v2');assert.equal(remembered,0);
});
