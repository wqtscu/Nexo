'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build,output}=require('./test-paths.cjs');let step=0,events=[],titleCalls=0;
const firstDeltas=[];
function sendFirstDelta(stream,text){
 const before=events.length;
 stream.onText(text);
 firstDeltas.push(...events.slice(before).filter(event=>event.event==='studio:stream').map(event=>event.data.text));
}
require('../../app/models/services.cjs').callDeepSeek=async(_key,_model,body,_signal,stream)=>{
 if(!stream){titleCalls++;throw Error('No extra model request is allowed after the answer')}
 if(step++===0){sendFirstDelta(stream,'我先查看可用文件。');await new Promise(r=>setTimeout(r,25));return {choices:[{finish_reason:'tool_calls',message:{content:'我先查看可用文件。',tool_calls:[{id:'local-tool',type:'function',function:{name:'search_files',arguments:'{"query":"synthetic"}'}}]}}]}}
 sendFirstDelta(stream,'已检查');await new Promise(r=>setTimeout(r,25));stream.onText('可用文件。');return {choices:[{finish_reason:'stop',message:{content:'已检查可用文件，没有修改原始数据。'}}]};
};
test('core publishes early public text, validated commentary, tool snapshot and final answer without a second naming request',{timeout:10000},async t=>{
 const now=Date.now();t.mock.method(Date,'now',()=>now);
 const dir=await fs.mkdtemp(path.join(build,'stream-core-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,emit:(event,data)=>events.push({event,data:structuredClone(data)}),dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 try{
 await studio.initialize();const h=studio.handlers;await h.settingsSave({model:'deepseek-flash',apiKey:'synthetic-local-test-key'});let s=await h.createSession();let done=false;
 const task=h.chat({id:s.id,text:'查看可以检索的文件，不要修改任何数据'}).then(x=>{done=true;return x});
 s=await task;assert(done);assert.equal(titleCalls,0);assert.equal(s.titleStatus,'local');
 assert.deepEqual(firstDeltas,['我先查看可用文件。','已检查'],'first text must be published even within the throttle window');
 const streams=events.filter(e=>e.event==='studio:stream');assert(streams.some(e=>e.data.text==='我先查看可用文件。'));assert(streams.some(e=>e.data.text==='已检查可用文件。'));
 const comments=events.filter(e=>e.event==='studio:message'&&e.data.message.kind==='agent_update');assert.equal(comments.length,1);assert.equal(comments[0].data.message.text,'我先查看可用文件。');
 const sessions=events.filter(e=>e.event==='studio:session');assert(sessions.some(e=>e.data.session.messages.some(m=>m.kind==='agent_tool')));assert.equal(sessions.at(-1).data.session.messages.at(-1).text,'已检查可用文件，没有修改原始数据。');
 assert.equal((await h.sessionGet({id:s.id})).id,s.id);assert.equal(s.messages.filter(m=>m.text==='已检查可用文件，没有修改原始数据。').length,1);
 assert.equal(streams.at(-1).data.text,'');
 const originalIndex=h.referenceIndex,requestsBefore=step;h.referenceIndex=async args=>{await new Promise(r=>setTimeout(r,30));return originalIndex(args)};
 const other=await h.createSession(),stopped=h.chat({id:other.id,text:'立即停止的本地模拟任务'});await h.cancelChat({id:other.id});const cancelled=await stopped;
 assert.equal(cancelled.agentRun.status,'cancelled');assert.equal(step,requestsBefore,'early cancel must prevent any model request');h.referenceIndex=originalIndex;
 await fs.writeFile(path.join(output,'streaming-core.json'),JSON.stringify({passed:true,network:'fully mocked',publicTextBeforeCompletion:true,validatedCommentBeforeTools:true,noExtraNamingRequest:true,partialToolsExecuted:false},null,2));
 }finally{await studio.close()}
});
