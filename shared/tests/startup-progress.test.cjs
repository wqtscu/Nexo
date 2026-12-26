'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs');
const {createStudio}=require('../studio-core.cjs');

test('startup reports only bounded stage identifiers, and stops at the actual failed stage',async()=>{
 const dir=await fs.mkdtemp(path.join(build,'startup-progress-')),events=[];
 const create=()=>createStudio({projectRoot:root,dataRoot:dir,emit:(event,data)=>{if(event==='studio:startup')events.push(data)},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 let studio=create();
 try{
  await studio.initialize();
  assert.deepEqual(events.map(x=>x.phase),['folders','settings','chats','research_index','restore','folder_index','ready']);
  assert(events.every(x=>Object.keys(x).join(',')==='phase'),'startup events must not expose paths, notes or credentials');
  await studio.close();events.length=0;
  const broken='{invalid synthetic chat metadata';await fs.writeFile(path.join(dir,'sessions.json'),broken);
  studio=create();await assert.rejects(studio.initialize(),/工作区记录无法读取/);
  assert.equal(events.at(-1).phase,'chats');assert(!events.some(x=>x.phase==='ready'));
  assert.equal(await fs.readFile(path.join(dir,'sessions.json'),'utf8'),broken,'failed loading preserves the source for recovery');
 }finally{await studio.close();await fs.rm(dir,{recursive:true,force:true})}
});
