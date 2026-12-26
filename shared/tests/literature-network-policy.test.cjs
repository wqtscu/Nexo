'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {createStudio}=require('../studio-core.cjs');
const {root,build}=require('./test-paths.cjs');

test('Store literature mode needs no cloud consent and keeps model traffic blocked through restart',async()=>{
    const directory=await fs.mkdtemp(path.join(build,'store-literature-policy-'));
    const make=()=>createStudio({projectRoot:root,dataRoot:directory,storeBuild:true,emit:()=>{},
        dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
    const original=global.fetch;
    const requests=[];
    global.fetch=async (input,options)=>{
        const url=new URL(input);
        requests.push(url.href);
        assert.equal(url.href,'https://api.crossref.org/works/10.1234%2Fseed');
        assert.equal(options.credentials,'omit');
        return Response.json({status:'ok',message:{DOI:'10.1234/seed',
            reference:[{DOI:'10.1234/child','article-title':'Synthetic public metadata'}]}});
    };
    let studio=make(), h=studio.handlers;
    try {
        await studio.initialize();
        const options=await h.settingsGet();
        assert.equal(options.networkMode,'offline');
        assert.equal(options.literatureOnline,false);
        const {project:{id:projectId}}=await h.literatureProjectCreate({name:'Local synthetic library'});
        const input=path.join(directory,'papers.ris');
        await fs.writeFile(input,['TY  - JOUR','TI  - Seed','DO  - 10.1234/seed','ER  -',''].join('\n'));
        const source=await h.librarySourcePreview({kind:'endnote_ris',path:input});
        const {jobId}=await h.librarySourceImport({projectId,sourceId:source.sourceId,collectionIds:['ris:export']});
        let job={};
        for(let attempt=0;attempt<120;attempt++){
            job=await h.literatureJob({jobId});
            if(job.status==='completed')break;
            await delay(25);
        }
        assert.equal(job.status,'completed');
        const scope={projectId,documentId:job.items[0].documentId,queryPublic:true};
        assert.match((await h.literatureReferenceTrail(scope)).issue,/离线/);
        assert.equal(requests.length,0);
        await assert.rejects(h.settingsSave({networkMode:'cloud'}),/确认第三方模型/);
        const literature=await h.settingsSave({networkMode:'offline',literatureOnline:true,apiKey:'synthetic-credential-never-sent'});
        assert.equal(literature.networkMode,'offline');
        assert.equal(literature.literatureOnline,true);
        assert.equal(literature.hasApiKey,true);
        const trail=await h.literatureReferenceTrail(scope);
        assert.equal(trail.references[0].doi,'10.1234/child');
        await assert.rejects(h.credentialsTest({provider:'deepseek'}),/离线/);
        await assert.rejects(h.settingsTest(),error=>error.code==='OFFLINE_BLOCKED');
        assert((await h.providerReachability({force:true})).providers.every(p=>p.reason==='offline'));
        assert.equal(requests.length,1);
        const persisted=JSON.parse(await fs.readFile(path.join(directory,'settings.json'),'utf8'));
        assert.equal(persisted.cloudConsentVersion,undefined);
        await studio.close();
        studio=make();h=studio.handlers;await studio.initialize();
        assert.equal((await h.settingsGet()).literatureOnline,true);
        assert.equal((await h.settingsGet()).networkMode,'offline');
        await h.settingsSave({networkMode:'offline'});
        assert.equal((await h.settingsGet()).literatureOnline,false);
        const strict=await h.literatureReferenceTrail(scope);
        assert.match(strict.issue,/离线/);
        assert.equal(strict.references[0].doi,'10.1234/child');
        assert.equal(requests.length,1);
        await assert.rejects(h.settingsSave({networkMode:'cloud'}),/确认第三方模型/);
        assert.equal((await h.settingsSave({networkMode:'cloud',cloudConsentVersion:1})).literatureOnline,true);
    } finally {
        global.fetch=original;
        await studio.close();
        await fs.rm(directory,{recursive:true,force:true});
    }
});

test('switching to strict offline aborts active open PDF requests and preserves the batch for explicit resume',{timeout:18000},async()=>{
    const directory=await fs.mkdtemp(path.join(build,'offline-open-pdf-'));
    const studio=createStudio({projectRoot:root,dataRoot:directory,storeBuild:true,emit:()=>{},
        dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
    const h=studio.handlers;
    const original=global.fetch;
    let notifyFetch;
    const firstFetch=new Promise(resolve=>{notifyFetch=resolve;});
    const requests=[];
    const interrupted=[];
    let stalled=true;
    global.fetch=async(input,options)=>{
        const url=new URL(input);
        assert.equal(options.credentials,'omit');
        requests.push(url.href);
        if (!stalled) {
            if (url.hostname==='www.ebi.ac.uk') return Response.json({resultList:{result:[]}});
            if (url.pathname==='/tools/idconv/api/v1/articles/') return Response.json({records:[]});
            return new Response(null,{status:404});
        }
        notifyFetch(url.searchParams.get('ids'));
        return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>{
            interrupted.push(url.href);
            reject(options.signal.reason);
        },{once:true}));
    };
    async function poll(call, expected){
        for(let attempt=0;attempt<150;attempt++){
            const state=await call();
            if (state.status===expected) return state;
            await delay(25);
        }
        assert.fail(`Expected ${expected}, got ${(await call()).status}`);
    }
    try {
        await studio.initialize();
        const {project:{id:projectId}}=await h.literatureProjectCreate({name:'Synthetic offline batch'});
        const input=path.join(directory,'queue.ris');
        const entries=['first','second'].flatMap(name=>['TY  - JOUR',`TI  - Synthetic ${name}`,`DO  - 10.1234/${name}`,'ER  -','']);
        await fs.writeFile(input,entries.join('\n'));
        const source=await h.librarySourcePreview({kind:'endnote_ris',path:input});
        const {jobId}=await h.librarySourceImport({projectId,sourceId:source.sourceId,collectionIds:['ris:export']});
        const imported=await poll(()=>h.literatureJob({jobId}),'completed');
        const {items}=await h.literatureDocuments({projectId});
        assert.equal(imported.items.length,2);
        await h.settingsSave({networkMode:'offline',literatureOnline:true});
        assert.equal((await h.literatureBatchStart({projectId})).status,'running');
        const activeDOI=await firstFetch;
        assert.match(activeDOI,/^10\.1234\//);
        const other=items.find(item=>item.doi!==activeDOI);
        let singleFailure;
        const single=h.literatureFetchFullText({projectId,documentId:other.id}).catch(error=>{singleFailure=error;});
        for(let attempt=0;requests.length<2 && attempt<150;attempt++) await delay(25);
        assert.equal(requests.length,2);

        await h.settingsSave({networkMode:'offline'});
        assert.equal(interrupted.length,2,'existing connections must be aborted at the offline switch');
        await single;
        assert.match(singleFailure.message,/取消/);
        const paused=await poll(()=>h.literatureBatchStatus({projectId}),'paused');
        assert.equal(paused.pauseReason,'offline');
        assert.equal(paused.remaining,2);
        assert.equal(paused.items.length,0,'interruption is not an item failure');
        await assert.rejects(h.literatureBatchResume({projectId}),/离线/);
        assert.equal(requests.length,2);

        stalled=false;
        await h.settingsSave({networkMode:'offline',literatureOnline:true});
        assert.equal((await h.literatureBatchStatus({projectId})).status,'paused');
        assert.equal(requests.length,2,'enabling literature access does not implicitly resume');
        await h.literatureBatchResume({projectId});
        const completed=await poll(()=>h.literatureBatchStatus({projectId}),'completed');
        assert.equal(completed.remaining,0);
        assert.equal(completed.pauseReason,undefined);
        assert(completed.items.every(item=>item.status==='manual_pdf_needed'));
    } finally {
        await studio.close();
        global.fetch=original;
        await fs.rm(directory,{recursive:true,force:true});
    }
});
