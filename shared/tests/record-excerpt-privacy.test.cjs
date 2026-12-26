'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');

const root = path.resolve(__dirname, '../..');
const implementation = process.env.NEXO_TEST_PACKAGED_CORE || root;
const {createChatEvidence,memoryScope} = require(path.join(implementation,'app/agent/chat-evidence.cjs'));
const {conversation, prepareHistory} = require(path.join(implementation,'app/agent/agent-context.cjs'));

test('compaction can reuse only verified replies and summaries, and leaves the local transcript intact', async () => {
    const page={projectId:'library',documentId:'paper',indexRevision:'revision',sha256:'c'.repeat(64),page:4};
    let permitted=true;
    const guard=()=>createChatEvidence(async refs=>permitted?refs.map(p=>p.key):[]);
    const session={researchProjectId:'research',messages:[
        {id:'m1',role:'user',runId:'old',text:'Evaluate the selected record.'},
        {id:'m2',role:'assistant',runId:'old',kind:'agent_update',text:'First source-derived observation.'},
        {id:'m3',role:'assistant',runId:'old',kind:'agent',text:'The source-dependent answer.',cloudPages:[page]}
    ],contextMemory:{throughId:'m3',summary:'The source-dependent summary.',cloudPages:[page]}};
    const original=structuredClone(session);
    const prior=guard();
    assert.match(conversation(await prior.history(session,'next'))[0].text,/source-dependent summary/);
    assert.deepEqual(prior.pages(),[page]);
    permitted=false;
    await assert.rejects(prior.assertAllowed(),{code:'LITERATURE_ACCESS_CHANGED'});
    const fresh=guard(), view=await fresh.history(session,'next');
    assert.deepEqual(conversation(view),[{role:'user',text:'Evaluate the selected record.'}]);
    assert.deepEqual(session,original);
    for (let i=0;i<20;i++) view.messages.push({id:'long'+i,role:'user',text:'x'.repeat(15000)});
    let summarized=false;
    await prepareHistory({session:view,runId:'next',model:'kimi-k2.6',request:async body=>{
        await fresh.assertAllowed();
        assert(!JSON.stringify(body).includes('source-dependent'));
        assert(!JSON.stringify(body).includes('source-derived'));
        summarized=true;
        return {choices:[{finish_reason:'stop',message:{content:'The remaining user notes.'}}]};
    }});
    assert(summarized);
    assert.deepEqual(session,original);
});

test('legacy ordinary history survives while old research summaries and unfinished evidence runs stay local', async () => {
    const guard=createChatEvidence(()=>{throw Error('Ordinary text should not read the library');});
    const messages=[{id:'u',role:'user',text:'Please use millimetres.'},{id:'a',role:'assistant',text:'Agreed.'}];
    const memory={throughId:'a',summary:'The user wants millimetres.'};
    assert.deepEqual(conversation(await guard.history({messages,contextMemory:memory},'next')),
        conversation({messages,contextMemory:memory}));
    const trail=[...messages,{id:'r',role:'assistant',kind:'agent_tool',tool:'inspect_research_workspace'}];
    assert.deepEqual(conversation(await guard.history({messages:trail,contextMemory:memory},'next')),
        [{role:'user',text:messages[0].text}]);
    const interrupted=[{id:'x',runId:'old',role:'user',text:'Continue.',cloudPagesPending:true},
        {id:'y',runId:'old',role:'assistant',text:'Untracked response.'}];
    assert.deepEqual(conversation(await guard.history({messages:interrupted},'next')),[{role:'user',text:'Continue.'}]);
});

test('previous unscoped workspace inspection summaries stay local when continuing a frozen database chat',async()=>{
    const guard=createChatEvidence(async()=>[]);
    const messages=[{id:'u',runId:'old',role:'user',text:'Check the selected experiment.'},
        {id:'old-tool',runId:'old',role:'assistant',kind:'agent_tool',tool:'inspect_research_workspace',status:'completed'},
        {id:'old-ans',runId:'old',role:'assistant',text:'PRIVATE OUTSIDE SELECTION',cloudPages:[]},
        {id:'new-tool',runId:'new',role:'assistant',kind:'agent_tool',tool:'inspect_research_workspace',status:'completed'},
        {id:'new-ans',runId:'new',role:'assistant',text:'Current frozen record.',cloudPages:[],researchWorkspaceScope:'frozen'}];
    const session={messages,databaseContext:{status:'ready'},contextMemory:{throughId:'new-ans',summary:'PRIVATE OUTSIDE SELECTION',cloudPages:[]}};
    const history=await guard.history(session,'next');
    assert.deepEqual(history.messages.map(message=>message.id),['u','new-ans']);
    assert.equal(history.contextMemory,undefined);
});

test('rebinding a chat keeps old project evidence locally and builds reusable memory for the current project',async()=>{
    const old={researchProjectId:'first',literatureProjectId:'old-library'};
    const current={researchProjectId:'second',literatureProjectId:'new-library'};
    const page={projectId:'old-library',documentId:'paper',indexRevision:'revision',sha256:'d'.repeat(64),page:2};
    const local=[{id:'user',runId:'old',role:'user',text:'Always include units.'},
        {id:'result',runId:'old',role:'assistant',kind:'agent',text:'Private measurement A.',
            cloudPages:[page],memoryScope:memoryScope(old)},
        {id:'new',runId:'new',role:'assistant',kind:'agent',text:'Measurement B.',
            cloudPages:[],memoryScope:memoryScope(current)}];
    const guard=createChatEvidence(async()=>{throw Error('The old library must not enter the model scope check');});
    const session={...current,messages:local,contextMemory:{throughId:'result',summary:'A',cloudPages:[page],memoryScope:memoryScope(old)}};
    const next=await guard.history(session,'next');
    assert.deepEqual(next.messages.map(m=>m.id),['user','new']);
    assert.equal(next.contextMemory,undefined);
    assert.equal(session.messages[1].text,'Private measurement A.');
    session.contextMemory={throughId:'new',summary:'Measurement B with units.',cloudPages:[],memoryScope:memoryScope(current)};
    const compacted=conversation(await guard.history(session,'next'));
    assert.match(compacted[0].text,/Measurement B with units/);
});

// Observe the final model payload locally, including successive tool responses.
let requests, steps, onRequest, reply='Local capture complete.';
require(path.join(implementation,'app/models/services.cjs')).callDeepSeek = async (_key, _model, body) => {
    requests.push(structuredClone(body));
    await onRequest?.(requests.length);
    const next = steps.shift();
    if (!next) return {choices:[{finish_reason:'stop', message:{content:reply}}]};
    return {choices:[{finish_reason:'tool_calls', message:{tool_calls:[{id:randomUUID(), type:'function',
        function:{name:next[0], arguments:JSON.stringify(next[1])}}]}}]};
};

test('record and chat use verified subscription evidence and reject a missing PDF mid-turn', async t => {
    const output = path.join(root,'build','reader-tests');
    await fs.mkdir(output,{recursive:true});
    const dataRoot = await fs.mkdtemp(path.join(output,'excerpt-'));
    t.after(() => fs.rm(dataRoot,{recursive:true,force:true}));
    const originalFetch = global.fetch;
    global.fetch = async () => { throw Error('Unexpected outbound request in offline capture'); };
    t.after(() => { global.fetch = originalFetch; });
    const studio = require(path.join(implementation,'shared/studio-core.cjs')).createStudio({
        projectRoot:implementation, dataRoot, storeBuild:true, emit(){}, dialog:async()=>({canceled:true}),
        openPath:async()=>{}, openExternal:async()=>{}
    });
    try {
        await studio.initialize();
        const h = studio.handlers;
        const collection = (await h.literatureProjectCreate({name:'Literature permissions'})).project.id;
        const fixtures = path.join(dataRoot,'fixtures');
        execFileSync(path.join(root,'work/.venv/bin/python'),['-B',path.join(__dirname,'literature-fixtures.py'),fixtures,'--citation-pair']);
        const real = process.env.NEXO_TEST_QIAN_PDF;
        const restrictedText = real ? 'irreversible side reactions' : 'Synthetic impedance calibration at 20 degrees Celsius.';
        const openText = 'Synthetic impedance calibration at 35 degrees Celsius.';
        async function importPaper(file) {
            const stage = path.join(dataRoot,'literature/staged-inputs',randomUUID());
            await fs.mkdir(stage,{recursive:true});
            const pdf = path.join(stage,'source.pdf');
            await fs.copyFile(file,pdf);
            const {jobId} = await h.literatureImport({projectId:collection,selectedInputs:[{path:pdf,sourceKey:randomUUID(),sourceLabel:path.basename(file)}]});
            for(let i=0;i<300;i++) {
                const job = await h.literatureJob({jobId});
                if(job.status==='completed') { assert.equal(job.items[0].status,'indexed'); return job.items[0].documentId; }
                await delay(40);
            }
            throw Error('Test PDF was never indexed');
        }
        const restrictedId = await importPaper(real || path.join(fixtures,'protocol.pdf'));
        const openId = await importPaper(path.join(fixtures,'validation.pdf'));
        const project_id = (await h.notebookProjectCreate({name:'Evidence QA'})).id;
        const doc = await h.notebookSave({project_id,payload:{name:'Two sources',notes:'Researcher observation',entryType:'entry',status:'planned',
            researchLinks:[[restrictedId,real?6:1,restrictedText],[openId,1,openText]].map(([documentId,page,excerpt])=>({
                kind:'literature',projectId:collection,documentId,page,excerpt,purpose:'method'
            }))}});
        const study = await h.notebookOpenChat({project_id,id:doc.id});
        const dataset_id = (await h.notebookDatabaseDemo({project_id})).dataset.id;
        const before = (await h.notebookDatabaseState({project_id})).datasets.find(d=>d.id===dataset_id);
        await h.notebookDatabaseSetLinks({project_id,dataset_id,record_ids:[doc.id],expected_links_fingerprint:before.linksFingerprint});
        const preview = await h.notebookDatabaseContextPreview({project_id,dataset_id,record_ids:[doc.id]});
        const database = (await h.notebookDatabasePrepareChat({contextToken:preview.contextToken})).session;
        await h.settingsSave({networkMode:'cloud',cloudConsentVersion:1,apiKey:'fixture-key-never-sent'});
        requests=[]; steps=[]; reply='Previous result: '+restrictedText;
        const prior=await h.chat({id:study.id,text:'Report the experimental conditions.'});
        assert.equal(prior.agentRun.status,'completed');
        assert(JSON.stringify(requests[0].messages).includes(restrictedText));
        const priorMessage=prior.messages.find(m=>m.role==='assistant' && m.text.includes(restrictedText));
        assert(priorMessage);
        assert(priorMessage.cloudPages.some(p=>p.documentId===restrictedId));

        const db=new DatabaseSync(path.join(dataRoot,'literature/library.sqlite3'));
        try {
            db.prepare("UPDATE documents SET metadata_json=json_set(metadata_json,'$.pdfAttachment.acquisition.cloudAllowed',json('false')) WHERE id=?")
                .run(restrictedId);
        } finally { db.close(); }
        reply='Local capture complete.';
        const localLinks = (await h.researchReadDatabaseContext({id:database.id})).snapshot.records[0].literatureLinks;
        assert.deepEqual(localLinks.map(l=>l.excerpt),[restrictedText,openText]);
        const source=await h.literatureSource({projectId:collection,documentId:restrictedId,page:real?6:1});
        assert(source.pageText.includes(restrictedText));
        const observations=[];
        for(const session of [study,database]){
            steps=[['query_records',{}],['read_record',{record_id:doc.id}],['inspect_research_workspace',{projectId:project_id,recordId:doc.id}]];
            if(session.id===database.id)steps.push(['read_database_context',{}]);
            requests=[];
            const result=await h.chat({id:session.id,text:'Review the selected experimental conditions.'});
            assert.equal(result.agentRun.status,'completed');
            if(session.id===study.id)assert(result.messages.some(m=>m.id===priorMessage.id && m.text.includes(restrictedText)),
                'The original reply remains readable.');
            assert.equal(steps.length,0);
            assert.equal(requests.length,session.id===database.id ? 5 : 4);
            observations.push(requests.map(body=>JSON.stringify(body.messages)));
        }
        for(const messages of observations) {
            assert(messages.every(text=>text.includes(openText) && text.includes(restrictedText)), 'Verified excerpts reach the simulated model');
        }
        steps=[['read_database_context',{}]]; requests=[];
        const displaced=source.path+'.displaced';
        let moved=false;
        onRequest=async number=>{
            if(number!==1)return;
            await fs.rename(source.path,displaced);
            moved=true;
        };
        try {
            const interrupted=await h.chat({id:database.id,text:'Review my selected experimental conditions again.'});
            assert.equal(requests.length,1,'Unverifiable evidence must stay out of subsequent requests.');
            assert(JSON.stringify(requests[0].messages).includes(restrictedText));
            assert.equal(interrupted.agentRun.status,'failed');
            assert.match(interrupted.messages.at(-1).text,/文献页已无法核对/);
        } finally {
            onRequest=null;
            if(moved)await fs.rename(displaced,source.path);
        }
        assert((await h.researchReadRecord({id:study.id,record_id:doc.id})).evidence.some(l=>l.excerpt===restrictedText));
    } finally { await studio.close(); }
});
