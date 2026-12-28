'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {execFileSync, fork} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
const {root,build} = require('./test-paths.cjs');
const services = require('../../app/models/services.cjs');
const {createStudio} = require('../studio-core.cjs');
const checkpoint = require('../../app/agent/team-checkpoint.cjs');
const {readDocument} = require('../../app/workspace/atomic-state.cjs');

const commander='deepseek-v4-pro', analyst='qwen3.8-flash', reviewer='gpt-6.1-terra';
const nodes=[
    {id:'reading',model:analyst,name:'读取',instructions:'打开合成 PDF 的第二页，核对温度',dependsOn:[]},
    {id:'review',model:reviewer,name:'复核',instructions:'核对上游证据和结论',dependsOn:['reading']}
];
const instruction='核对合成资料里的设定，汇报组内复核结果。';
const answer=content=>({choices:[{finish_reason:'stop',message:{content}}]});
const read=(documentId,page)=>({choices:[{finish_reason:'tool_calls',message:{tool_calls:[
    {id:'source',type:'function',function:{name:'read_literature',arguments:JSON.stringify({documentId,page})}}
]}}]});
const open=directory=>createStudio({projectRoot:root,dataRoot:directory,emit(){},openPath(){},openExternal(){assert.fail('unexpected external action');}});

async function configureKeys(h) {
    for(const model of [commander,analyst,reviewer])await h.settingsSave({model,apiKey:'synthetic-checkpoint-only',
        networkMode:'cloud',cloudConsentVersion:1,reasoningEffort:'none'});
}

async function interruptedInWorker(directory) {
    let documentId, id;
    services.callDeepSeek=async (_auth,model,body)=>{
        if(model===commander) {
            assert.equal(body.response_format?.type,'json_object');
            return answer(JSON.stringify({nodes:nodes.map(({id,instructions,dependsOn})=>({id,assignment:instructions,dependsOn}))}));
        }
        if(model===analyst) {
            const result=body.messages.findLast(m=>m.role==='tool');
            if(!result)return read(documentId,2);
            const {evidence}=JSON.parse(result.content);
            assert.match(evidence.excerpt,/825 degrees Celsius/);
            return answer('原页记载 825 °C '+evidence.citation);
        }
        assert.equal(model,reviewer);
        process.channel.ref();
        process.send({id});
        await new Promise(()=>{});
    };
    const studio=open(directory);
    await studio.initialize();
    const h=studio.handlers;
    await configureKeys(h);
    const project=(await h.literatureProjectCreate({name:'合成续接文献'})).project;
    const original=path.join(directory,'reference.pdf');
    const {resolvePython,resolveRuntimePaths}=require('../../app/runtime/platform.cjs');
    const python=await resolvePython({paths:resolveRuntimePaths({projectRoot:root})});
    execFileSync(python,['-B','-c',
        "from pathlib import Path; import runpy,sys; runpy.run_path(sys.argv[1])['make_pdf'](Path(sys.argv[2]),['Methods overview','The synthetic powder was heated to 825 degrees Celsius.'],page_markers=False)",
        path.join(__dirname,'literature-fixtures.py'),original],
        {env:{...process.env,PYTHONPYCACHEPREFIX:path.join(directory,'python-cache')}});
    const job=await h.literatureImport({projectId:project.id,paths:[original]});
    const deadline=Date.now()+15000;
    while(!documentId) {
        const state=await h.literatureJob({jobId:job.id});
        if(state.completed===1)documentId=state.items[0].documentId;
        else if(Date.now()>deadline || ['failed','completed_with_errors'].includes(state.status))throw Error('Synthetic import did not finish');
        else await delay(80);
    }
    id=(await h.createSession()).id;
    await h.literatureBind({id,projectId:project.id});
    await h.agentPermission({id,mode:'read_only'});
    await h.teamConfigure({id,config:{enabled:true,commanderModel:commander,nodes}});
    const result=await h.chat({id,text:instruction});
    throw Error(result.messages.at(-1)?.text || 'Worker stopped unexpectedly');
}

if(process.argv[2]==='--checkpoint-worker') {
    interruptedInWorker(process.argv[3]).catch(error=>{console.error(error);process.exitCode=1;process.disconnect?.();});
} else {
    test('ordinary chat reopens an interrupted team, skips a completed node and reattaches the verified PDF page', {timeout:90000}, async t=>{
        const directory=await fs.mkdtemp(path.join(build,'team-recovery-'));
        const originalRequest=services.callDeepSeek;
        let studio, childError='';
        const child=fork(__filename,['--checkpoint-worker',directory],{stdio:['ignore','ignore','pipe','ipc']});
        child.stderr.on('data',data=>{childError=(childError+data).slice(-4000);});
        const exited=once(child,'exit');
        t.after(async()=>{
            if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL');
            await exited;
            services.callDeepSeek=originalRequest;
            await studio?.close();
        });
        const [{id}]=await Promise.race([once(child,'message'),exited.then(()=>{throw Error(childError || 'Checkpoint worker exited');})]);
        const {value:raw}=await readDocument(path.join(directory,'sessions.json'));
        const saved=raw.find(s=>s.id===id);
        assert.equal(saved.teamRun.nodes[0].status,'completed');
        assert.equal(saved.teamRun.nodes[1].status,'running');
        assert.equal(saved.teamCheckpoint.citations[0].page,2);
        child.kill('SIGKILL');
        const [_,signal]=await exited;
        assert.equal(signal,'SIGKILL');

        const used=[];
        services.callDeepSeek=async (_auth,model,body)=>{
            used.push(model);
            const prompt=JSON.stringify(body.messages);
            if(model===reviewer) {
                assert.match(prompt,/原页记载 825 °C/);
                assert.match(prompt,/825 degrees Celsius/);
                return answer('复核到原页的 825 °C [L1]');
            }
            assert.equal(model,commander,'the finished reader must not run again');
            assert.equal(body.response_format,undefined,'the saved plan must not be requested again');
            return answer('原页记载粉末加热至 825 °C。[L1]');
        };
        studio=open(directory);
        await studio.initialize();
        const h=studio.handlers, restored=await h.sessionGet({id});
        assert.equal(restored.agentRun.status,'interrupted');
        assert.equal(restored.teamCheckpoint,undefined);
        await assert.rejects(h.chat({id,text:'继续'}),/API Key/);
        assert.equal((await h.sessionGet({id})).agentRun.id,saved.agentRun.id);
        await configureKeys(h);
        const resumed=await h.chat({id,text:'继续'});
        assert.equal(resumed.agentRun.status,'completed',resumed.messages.at(-1)?.text);
        assert.deepEqual(used,[reviewer,commander]);
        assert.equal(resumed.teamRun.resumedFrom,saved.teamRun.id);
        assert.equal(resumed.teamRun.nodes[0].reusedFrom,saved.teamRun.id);
        assert.equal(resumed.messages.findLast(m=>m.role==='user').text,'继续');
        const [citation]=resumed.messages.at(-1).citations;
        const source=await h.literatureCitation({id,citationId:citation.id});
        assert.equal(source.page,2);
        assert.match(source.pageText,/825 degrees Celsius/);
    });

    test('explicit continuation refuses a node that could have written before its receipt',()=>{
        const session={agentRun:{id:'prior',status:'interrupted'},teamConfig:{enabled:true},messages:[],
            teamCheckpoint:{runId:'prior',referenceIds:[]},
            teamRun:{id:'prior',nodes:[{steps:[{tool:'edit_research_workspace',status:'running'}]}]}};
        assert.throws(()=>checkpoint.continuation(session,'继续',[]),/包含修改/);
        assert.equal(checkpoint.continuation(session,'请解释上次的结果',[]),null);
    });
}
