'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {installOpenBatches} = require('../../app/literature/open-batch.cjs');
const {createCooldowns} = require('../../app/literature/public-cooldown.cjs');
const {request} = require('../../app/literature/public-request.cjs');

const build=path.resolve(__dirname,'../../build/condition-qa');

async function withFolder(run) {
    await fs.mkdir(build,{recursive:true});
    const root=await fs.mkdtemp(path.join(build,'open-batch-'));
    try { await run(root); }
    finally { await fs.rm(root,{recursive:true,force:true}); }
}

test('public requests honor Retry-After across retries and process restart, with independent hosts',()=>withFolder(async root=>{
    let clock=Date.parse('2026-11-19T00:00:00Z');
    const now=()=>clock;
    const index='https://paper-index.example/papers';
    const alternate='https://other-repository.example/papers';
    const history=[];
    const fetchImpl=async url=>{
        history.push(url);
        if (url===index && history.length===1) return new Response('Rate limited',{status:429,headers:{'Retry-After':'120'}});
        return new Response(null,{status:200});
    };
    const options={signal:new AbortController().signal};
    let cooldowns=createCooldowns(root,now);
    const call=url=>request(fetchImpl,url,options,{cooldowns});
    await assert.rejects(call(index),{code:'OPEN_PDF_COOLDOWN',retryAt:clock+120000,httpStatus:429});
    await assert.rejects(call(index),{code:'OPEN_PDF_COOLDOWN'});
    assert.equal((await call(alternate)).status,200);
    assert.deepEqual(history,[index,alternate]);
    cooldowns=createCooldowns(root,now);
    clock+=119999;
    await assert.rejects(call(index),{code:'OPEN_PDF_COOLDOWN'});
    clock++;
    assert.equal((await call(index)).status,200);
    const recheckAt=clock+300000;
    const failure=async()=>new Response(null,{status:503,headers:{'Retry-After':new Date(recheckAt).toUTCString()}});
    await assert.rejects(request(failure,index,options,{cooldowns}),{code:'OPEN_PDF_COOLDOWN',retryAt:recheckAt,httpStatus:503});
    await assert.rejects(call(index),{code:'OPEN_PDF_COOLDOWN',retryAt:recheckAt});
    assert.equal(history.length,3);
}));

test('alternate metadata failures keep the original provider cooldown actionable',()=>withFolder(async root=>{
    const time=Date.parse('2026-11-19T00:00:00Z');
    const cooldowns=createCooldowns(root,()=>time);
    const hosts=[];
    const fetchImpl=async input=>{
        const host=new URL(input).hostname;
        hosts.push(host);
        if (host==='pmc.ncbi.nlm.nih.gov') return new Response(null,{status:429,headers:{'Retry-After':'20'}});
        return new Response(null,{status:404});
    };
    const {retrieve}=require('../../app/literature/open-access.cjs');
    await assert.rejects(retrieve({doi:'10.1000/mock',folder:root,fetchImpl,cooldowns}),
        {code:'OPEN_PDF_COOLDOWN',host:'pmc.ncbi.nlm.nih.gov',retryAt:time+20000});
    assert(hosts.includes('www.ebi.ac.uk'));
    assert(hosts.includes('api.crossref.org'));
    assert.equal(hosts.filter(host=>host==='pmc.ncbi.nlm.nih.gov').length,1);
}));

test('pause and resume keep completed rows and an in-flight index job across worker replacement',{timeout:10000},()=>withFolder(async root=>{
    const calls=[];
    let indexing;
    const untilIndex=new Promise(resolve=>{indexing=resolve;});
    const params={projectId:'research-library'};
    const make=fetchMany=>{
        const handlers={};
        const service=installOpenBatches({handlers,root,online:()=>true,
            library:async()=>({
                missingFullText:async()=>({documentIds:['a','b','c']}),
                batchAttachments:async()=>({documents:[],jobs:[{id:'index-original',documentId:'b',status:'interrupted'}]}),
            }),fetchMany,notify:()=>{}});
        return {handlers,close:service.close};
    };
    const first=make(async({documentIds},signal,progress,recovery)=>{
        calls.push(documentIds);
        await progress({}, {documentId:'a',status:'indexed'});
        await recovery.indexStarted({documentId:'b',status:'pending',jobId:'index-original'});
        indexing();
        await new Promise((resolve,reject)=>{
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
        });
    });
    assert.equal((await first.handlers.literatureBatchStart({...params,folder:'incoming'})).status,'running');
    await untilIndex;
    await first.close();

    let finished;
    const done=new Promise(resolve=>{finished=resolve;});
    const next=make(async({documentIds},_signal,progress,recovery)=>{
        calls.push(documentIds);
        assert.equal(recovery.resume('b').jobId,'index-original');
        assert.equal(recovery.resume('b').status,'pending');
        await progress({}, {documentId:'b',status:'indexed'});
        await progress({}, {documentId:'c',status:'manual_pdf_needed'});
        finished();
    });
    try {
        const paused=await next.handlers.literatureBatchStatus(params);
        assert.equal(paused.status,'paused');
        assert.equal(paused.remaining,2);
        assert.equal(paused.saved,1);
        assert(paused.canResume);
        const differentScope=await next.handlers.literatureBatchStart({...params,folder:'different folder'});
        assert.equal(differentScope.folder,'incoming');
        assert.equal(differentScope.status,'paused','starting elsewhere must not silently resume the saved scope');
        assert.deepEqual(calls,[['a','b','c']]);
        const resumed=await next.handlers.literatureBatchResume(params);
        assert.equal(resumed.status,'running');
        assert.equal(resumed.projectId,params.projectId);
        assert.equal(resumed.attemptTotal,2);
        assert.equal(resumed.attemptCompleted,0,'the saved row is outside the resumed attempt');
        await done;
        let result;
        for (let tries=0; tries<100; tries++) {
            result=await next.handlers.literatureBatchStatus(params);
            if (result.status!=='running') break;
            await new Promise(resolve=>setTimeout(resolve,10));
        }
        assert.deepEqual(calls,[['a','b','c'],['b','c']]);
        assert.equal(result.status,'completed');
        assert.equal(result.saved,2);
        assert.equal(result.remaining,0);
        assert.equal(result.canResume,false);
    } finally { await next.close(); }
}));

test('a cooling item remains waiting and becomes available when its own time elapses',()=>withFolder(async root=>{
    let clock=Date.parse('2026-11-19T00:00:00Z');
    const retryAt=clock+4000;
    const params={projectId:'library-with-wait'};
    const handlers={};
    const requests=[];
    const batch=installOpenBatches({handlers,root,now:()=>clock,online:()=>true,
        library:async()=>({missingFullText:async()=>({documentIds:['limiting']}),
            batchAttachments:async()=>({documents:[],jobs:[]})}),notify:()=>{},
        fetchMany:async({documentIds},_signal,progress)=>{
            requests.push(documentIds);
            await progress({},clock<retryAt?{documentId:'limiting',status:'waiting',retryAt}:{documentId:'limiting',status:'indexed'});
        }});
    async function settled() {
        for (let tries=0; tries<100; tries++) {
            const result=await handlers.literatureBatchStatus(params);
            if (result.status!=='running') return result;
            await new Promise(resolve=>setTimeout(resolve,10));
        }
        throw Error('Unexpected running state');
    }
    try {
        await handlers.literatureBatchStart(params);
        const waiting=await settled();
        assert.equal(waiting.status,'waiting');
        assert.equal(waiting.nextRetryAt,retryAt);
        assert.equal(waiting.ready,0);
        assert.equal((await handlers.literatureBatchResume(params)).status,'waiting');
        assert.deepEqual(requests,[['limiting']]);
        clock=retryAt;
        assert.equal((await handlers.literatureBatchStatus(params)).ready,1);
        await handlers.literatureBatchResume(params);
        assert.equal((await settled()).saved,1);
        assert.deepEqual(requests,[['limiting'],['limiting']]);
    } finally { await batch.close(); }
}));

test('a still-running index stays visible after an attempt and completes without another download',()=>withFolder(async root=>{
    const projectId='library-delayed-pdf';
    const handlers={};
    const changes=[];
    let online=true, downloads=0;
    let snapshot={documents:[],jobs:[{id:'real-index-job',documentId:'slow',status:'running'}]};
    const batch=installOpenBatches({handlers,root,online:()=>online,notify:id=>changes.push(id),
        library:async()=>({missingFullText:async()=>({documentIds:['slow']}),
            batchAttachments:async()=>snapshot}),
        fetchMany:async({documentIds},_signal,progress)=>{
            downloads++;
            assert.deepEqual(documentIds,['slow']);
            await progress({}, {documentId:'slow',title:'Synthetic delayed index',status:'pending',jobId:'real-index-job'});
        }});
    try {
        await handlers.literatureBatchStart({projectId});
        let view;
        for (let tries=0;tries<100;tries++) {
            view=await handlers.literatureBatchStatus({projectId});
            if (view.status!=='running') break;
            await delay(10);
        }
        assert.equal(view.indexingCount,1);
        assert.equal(view.saved,0);
        assert.equal(view.canResume,false);
        assert.equal((await handlers.literatureBatchResume({projectId})).indexingCount,1);
        assert.equal(downloads,1);
        online=false;
        const before=changes.length;
        snapshot={documents:[{documentId:'slow',title:'Synthetic delayed index',status:'partial',pageCount:12,license:'CC BY'}],
            jobs:[{id:'real-index-job',documentId:'slow',status:'completed'}]};
        await batch.refreshAttachments(projectId);
        assert(changes.length>before);
        const complete=await handlers.literatureBatchStatus({projectId});
        assert.equal(complete.status,'completed');
        assert.equal(complete.indexingCount,0);
        assert.equal(complete.remaining,0);
        assert.equal(complete.saved,1);
        assert.equal(complete.items[0].status,'partial');
        assert.equal(complete.items[0].license,'CC BY');
        assert.equal(downloads,1);
    } finally { await batch.close(); }
}));

test('local PDFs reconcile late and manual batch entries after restart without using the network',
    {timeout:15000},()=>withFolder(async directory=>{
    const projectRoot=path.resolve(__dirname,'../..');
    const {createStudio}=require('../studio-core.cjs');
    const originalFetch=global.fetch;
    let networkCalls=0;
    global.fetch=async()=>{networkCalls++;throw Error('Offline QA did not allow network');};
    const events=[];
    const make=()=>createStudio({projectRoot,dataRoot:directory,storeBuild:true,emit:(event,data)=>events.push([event,data]),
        dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
    let studio=make();
    async function job(h,id) {
        for (let attempt=0;attempt<120;attempt++) {
            const state=await h.literatureJob({jobId:id});
            if (state.status==='completed') return state;
            if (!['queued','running','cancelling'].includes(state.status)) {
                assert.fail('PDF job did not complete: '+JSON.stringify(state.items.map(item=>item.error)));
            }
            await delay(25);
        }
        throw Error('PDF indexing did not complete');
    }
    try {
        await studio.initialize();
        let h=studio.handlers;
        assert.equal((await h.settingsGet()).networkMode,'offline');
        const {project:{id:projectId}}=await h.literatureProjectCreate({name:'Local batch attachment fixture'});
        const fixture=path.join(directory,'inputs');
        const makePapers=`
import runpy, sys
from pathlib import Path
folder = Path(sys.argv[2])
folder.mkdir()
make_pdf = runpy.run_path(sys.argv[1])['make_pdf']
for name, title in [('protocol', 'Synthetic Impedance Protocol'), ('validation', 'Synthetic Impedance Validation')]:
    doi = '10.5072/nexo.qa.' + name
    methods = '\\n'.join('Synthetic method line %d documents a separate local test value.' % i for i in range(8))
    results = '\\n'.join('Synthetic result line %d records an invented value for this QA fixture.' % i for i in range(8))
    make_pdf(folder / (name + '.pdf'), [title + '\\nDOI: ' + doi + '\\nMethods\\n' + methods,
                                       'Results\\n' + results], title)
`;
        execFileSync(path.join(projectRoot,'work/.venv/bin/python'),
            ['-B','-c',makePapers,path.join(__dirname,'literature-fixtures.py'),fixture]);
        const ris=path.join(fixture,'metadata.ris');
        await fs.writeFile(ris,[
            'TY  - JOUR','TI  - Synthetic Impedance Protocol','DO  - 10.5072/nexo.qa.protocol','ER  -',
            'TY  - JOUR','TI  - Synthetic Impedance Validation','DO  - 10.5072/nexo.qa.validation','ER  -','',
        ].join('\n'));
        const seed=await h.librarySourcePreview({kind:'endnote_ris',path:ris});
        const imported=await h.librarySourceImport({sourceId:seed.sourceId,projectId,collectionIds:['ris:export']});
        const catalog=await job(h,imported.jobId);
        const [first,second]=catalog.items.map(item=>item.documentId);
        const late=await h.literatureAttachPDF({projectId,documentId:first,path:path.join(fixture,'protocol.pdf')});
        await job(h,late.jobId);
        await studio.close();
        const folder=path.join(directory,'literature/open-batches');
        await fs.mkdir(folder,{recursive:true});
        const batchFile=path.join(folder,createHash('sha256').update(projectId).digest('hex')+'.json');
        await fs.writeFile(batchFile,JSON.stringify({version:1,projectId,folder:'',status:'completed',
            documentIds:[first,second],results:{
                [first]:{documentId:first,title:'Synthetic delayed paper',status:'pending',jobId:late.jobId},
                [second]:{documentId:second,title:'Synthetic manual paper',status:'manual_pdf_needed',reason:'No open PDF'},
            }}));
        studio=make();
        await studio.initialize();
        h=studio.handlers;
        const afterRestart=await h.literatureBatchStatus({projectId});
        assert.equal(afterRestart.saved,1);
        assert.equal(afterRestart.items[1].status,'manual_pdf_needed');
        const announced=events.length;
        const manual=await h.literatureAttachPDF({projectId,documentId:second,path:path.join(fixture,'validation.pdf')});
        await job(h,manual.jobId);
        let persisted;
        for (let attempt=0;attempt<120;attempt++) {
            persisted=JSON.parse(await fs.readFile(batchFile,'utf8'));
            if (persisted.results[second].status==='already_attached') break;
            await delay(25);
        }
        assert.equal(persisted.results[second].status,'already_attached');
        assert(events.slice(announced).some(([event,data])=>event==='studio:literature-batch' && data.projectId===projectId));
        const final=await h.literatureBatchStatus({projectId});
        assert.equal(final.saved,2);
        assert.equal(final.remaining,0);
        assert.equal(final.canResume,false);
        const attachments=await Promise.all([first,second].map(documentId=>h.literatureSource({projectId,documentId})));
        for (const [index,name] of ['protocol.pdf','validation.pdf'].entries()) {
            const expected=createHash('sha256').update(await fs.readFile(path.join(fixture,name))).digest('hex');
            assert.equal(attachments[index].document.sha256,expected);
        }
        assert.equal(networkCalls,0);
    } finally {
        await studio.close();
        global.fetch=originalFetch;
    }
}));
