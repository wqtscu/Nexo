'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {installOpenBatches}=require('../../app/literature/open-batch.cjs');
const {build}=require('./test-paths.cjs');

const projectId='science', scope={projectId};
const imported=(ids,project=projectId)=>({projectId:project,status:'completed',items:ids.map(documentId=>({documentId,status:'metadata_only'}))});
async function fixture(fn) {
    const root=await fs.mkdtemp(path.join(build,'auto-pdf-'));
    const calls=[], events=[];
    const db={
        projects:async()=>({projects:[{id:projectId},{id:'other'}]}),
        missingFullText:async({folder})=>({documentIds:folder ? ['history'] : ['history','alpha','beta','gamma']}),
        batchAttachments:async()=>({documents:[],jobs:[]}),
    };
    const state={calls,events,online:true,block:false};
    function load() {
        const handlers={};
        const batches=installOpenBatches({handlers,root,library:async()=>db,online:()=>state.online,
            notify:id=>events.push(id),fetchMany:async({documentIds},signal,progress)=>{
                calls.push(documentIds);
                if (state.block) await new Promise((resolve,reject)=>{
                    const onAbort=()=>reject(signal.reason);
                    if (signal.aborted) onAbort();
                    else signal.addEventListener('abort',onAbort,{once:true});
                    state.release=resolve;
                });
                signal.throwIfAborted();
                for(const documentId of documentIds) await progress({},{documentId,status:'indexed'});
            }});
        Object.assign(state,{handlers,batches});
    }
    load();
    state.restart=async()=>{await state.batches.close();load();};
    state.wait=async check=>{
        for(let i=0;i<150;i++){
            const status=await state.handlers.literatureBatchStatus(scope);
            if(check(status))return status;
            await delay(10);
        }
        assert.fail('Queue did not reach the expected state');
    };
    try {await fn(state);}
    finally {await state.batches.close();await fs.rm(root,{recursive:true,force:true});}
}

test('automatic OA requires a per-collection opt-in, survives restart and selects only the new missing DOIs',()=>fixture(async s=>{
    const h=s.handlers;
    assert.deepEqual(await h.literatureAutoFullText(scope),{projectId,enabled:false,online:true});
    await s.batches.imported(imported(['alpha']));
    assert.deepEqual(s.calls,[]);
    await assert.rejects(h.literatureAutoFullText({...scope,enabled:'true'}));
    await assert.rejects(h.literatureAutoFullText({projectId:'archived',enabled:true}));
    await h.literatureAutoFullText({...scope,enabled:true});
    assert.deepEqual(await h.literatureBatchStatus(scope),{});
    await s.restart();
    assert.equal((await s.handlers.literatureAutoFullText(scope)).enabled,true);
    assert.equal((await s.handlers.literatureAutoFullText({projectId:'other'})).enabled,false);
    await s.batches.imported(imported(['beta'],'other'));
    await s.batches.imported({...imported(['beta']),status:'cancelled'});
    await s.batches.imported({...scope,status:'completed',items:[{documentId:'gamma',status:'indexed',attachmentStatus:'indexed'}]});
    assert.deepEqual(s.calls,[]);
    const job=imported(['alpha','alpha','already-attached','without-doi']);
    await s.batches.imported(job);
    const done=await s.wait(batch=>batch.status==='completed');
    assert(done.automatic && done.saved===1);
    await s.batches.imported(job);
    assert.deepEqual(s.calls,[['alpha']]);
    assert(s.events.every(id=>id===projectId));
}));

test('an offline import queues locally until explicit resume',()=>fixture(async s=>{
    s.online=false;
    await s.handlers.literatureAutoFullText({...scope,enabled:true});
    await s.batches.imported(imported(['alpha','beta']));
    const paused=await s.handlers.literatureBatchStatus(scope);
    assert.equal(paused.pauseReason,'offline');
    assert.equal(paused.remaining,2);
    await assert.rejects(s.handlers.literatureBatchResume(scope),/离线/);
    s.online=true;
    await s.restart();
    assert.equal((await s.handlers.literatureBatchStatus(scope)).status,'paused');
    assert.equal(s.calls.length,0);
    await s.handlers.literatureBatchResume(scope);
    const done=await s.wait(batch=>batch.status==='completed');
    assert.equal(done.saved,2);
    assert.deepEqual(s.calls,[['alpha','beta']]);
}));

test('imports during an active job drain once, without broadening a pending manual folder operation',()=>fixture(async s=>{
    const h=s.handlers;
    await h.literatureAutoFullText({...scope,enabled:true});
    s.block=true;
    await h.literatureBatchStart({...scope,folder:'selected'});
    await s.wait(()=>s.release);
    await s.batches.imported(imported(['alpha','beta','alpha']));
    await s.batches.imported(imported(['beta']));
    const running=await h.literatureBatchStatus(scope);
    assert.equal(running.folder,'selected');
    assert.equal(running.queuedImports,2);
    assert.deepEqual(s.calls,[['history']]);
    s.block=false;
    s.release();
    await s.wait(batch=>batch.status==='completed'&&batch.automatic);
    assert.deepEqual(s.calls,[['history'],['alpha','beta']]);
}));

test('disabling cancels only automatic downloads, keeps resumable rows and stops later imports',()=>fixture(async s=>{
    const h=s.handlers;
    await h.literatureAutoFullText({...scope,enabled:true});
    s.block=true;
    await s.batches.imported(imported(['alpha']));
    await s.wait(()=>s.release);
    await s.batches.imported(imported(['beta']));
    await h.literatureAutoFullText({...scope,enabled:false});
    const status=await h.literatureBatchStatus(scope);
    assert.equal(status.status,'paused');
    assert.equal(status.queuedImports,0);
    assert.equal(status.remaining,1);
    await s.batches.imported(imported(['gamma']));
    assert.deepEqual(s.calls,[['alpha']]);
    s.block=false;
    await h.literatureBatchResume(scope);
    await s.wait(batch=>batch.status==='completed');
    assert.deepEqual(s.calls,[['alpha'],['alpha']]);
    await s.restart();
    assert.equal((await s.handlers.literatureAutoFullText(scope)).enabled,false);
}));
