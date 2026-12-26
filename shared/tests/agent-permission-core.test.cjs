'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises');
const root=path.resolve(__dirname,'../..');
const version='v'+require('../../package.json').version;
const service=require('../../app/models/services.cjs');let calls=[],counter=0;
service.callDeepSeek=async(_key,_model,body)=>{
 if(body.messages[0].content.startsWith('Name a scientific'))return {choices:[{finish_reason:'stop',message:{content:'{"title":"权限验收"}'}}]};
 const c=calls.shift();assert(c,'unexpected request');return {choices:[{finish_reason:c.tool?'tool_calls':'stop',message:c.tool?{tool_calls:[{id:'c'+(++counter),type:'function',function:{name:c.tool,arguments:JSON.stringify(c.args)}}]}:{content:c.message}}],usage:{prompt_tokens:12000,completion_tokens:200,total_tokens:12200}};
};
const {createStudio}=require('../studio-core.cjs');
test('core enforces read-only, confirmation, cancellation and Agent-only after reload',async t=>{
 const base=path.join(root,'build',version);
 await fs.mkdir(base,{recursive:true});
 const dataRoot=await fs.mkdtemp(path.join(base,'permission-core-'));
 t.after(()=>fs.rm(dataRoot,{recursive:true,force:true}));
 let onApproval;const studio=createStudio({projectRoot:root,dataRoot,dialog:async()=>({canceled:false,filePaths:[path.join(root,'resources/research')]}),emit:(event,data)=>{if(event==='studio:approval'&&data.approval)onApproval?.(data.approval)},openPath:async()=>true,openExternal:async()=>true});
 const h=studio.handlers;await studio.initialize();await h.settingsSave({apiKey:'test-only-credential',model:'deepseek-flash',reasoningEffort:'none'});
 let s=await h.createSession();s=await h.agentGrantFolder({id:s.id});const folder=s.agentFolders[0].id;
 assert.equal((await h.agentMode({id:s.id,enabled:false})).agentMode,true);
 s=await h.agentPermission({id:s.id,mode:'read_only'});calls=[{tool:'import_file',args:{rootId:folder,path:'iris.csv'}}];s=await h.chat({id:s.id,text:'导入数据'});assert.equal(s.datasets.length,0);assert.equal(s.agentRun.status,'denied');assert.equal(s.contextUsage.basis,'reported');assert.equal(s.contextUsage.usedTokens,12200);
 s=await h.agentPermission({id:s.id,mode:'confirm'});
 async function pending(){let wake;const waiting=new Promise(r=>wake=r);onApproval=wake;calls=[{tool:'import_file',args:{rootId:folder,path:'iris.csv'}}];const turn=h.chat({id:s.id,text:'导入数据'});const request=await waiting;return {request,turn}}
 let p=await pending();assert.equal((await h.sessionGet({id:s.id})).datasets.length,0);await assert.rejects(h.agentPermission({id:s.id,mode:'workspace'}),/停止/);await h.agentApproval({id:s.id,requestId:p.request.id,runId:p.request.runId,decision:'deny'});s=await p.turn;assert.equal(s.datasets.length,0);assert.equal(s.agentRun.status,'denied');
 p=await pending();calls.push({message:'已导入'});await h.agentApproval({id:s.id,requestId:p.request.id,runId:p.request.runId,decision:'allow_once'});s=await p.turn;assert.equal(s.datasets.length,1);assert.equal(s.agentRun.status,'completed');
 p=await pending();await h.cancelChat({id:s.id});s=await p.turn;assert.equal(s.agentRun.status,'cancelled');assert(!s.pendingApproval);assert.equal(s.datasets.length,1);studio.close();
 const again=createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>true,openExternal:async()=>true});await again.initialize();const restored=await again.handlers.sessionGet({id:s.id});assert.equal(restored.agentMode,true);assert.equal(restored.agentPermission,'confirm');assert(!restored.pendingApproval);again.close();
 const output=path.join(root,'outputs',version);
 await fs.mkdir(output,{recursive:true});
 await fs.writeFile(path.join(output,'agent-permission-core.json'),JSON.stringify({passed:true,originalInputsReadOnly:true,readOnlyEnforced:true,denyNoMutation:true,approveOnceImported:true,cancelCleared:true,persisted:true,contextMeasured:true,network:'mocked; public Iris imported locally'},null,2));
});
