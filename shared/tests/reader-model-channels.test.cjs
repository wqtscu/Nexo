'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:wait}=require('node:timers/promises');
const {build,root}=require('./test-paths.cjs');
const {createStudio}=require('../studio-core.cjs');

test('reader translation and cited answers follow the selected billing channel for all indexed papers',async t=>{
    const dir=await fs.mkdtemp(path.join(build,'reader-model-channels-'));
    const subscription='chatgpt:gpt-6.1-terra';
    const calls=[];
    const accountID=randomUUID();
    const identity={schema:1,hostID:'urn:uuid:'+randomUUID(),activeID:accountID,accounts:[{
        id:accountID,signedIn:true,clientID:'oaiapp_reader_test',subject:'fixture',label:'Reader test',
        tokens:{accessToken:'synthetic-reader-access',refreshToken:'synthetic-reader-renewal',expiresAt:Date.now()+3600000},
        models:[{id:subscription,slug:subscription.slice(8),provider:'chatgpt',title:'Test subscription model',efforts:['none']}],
    }]};
    const otherID=randomUUID();
    identity.accounts.push({...identity.accounts[0],id:otherID,clientID:'oaiapp_reader_alternate',subject:'alternate',
        models:[{id:'chatgpt:stale',slug:'stale',provider:'chatgpt',title:'Stale model'}],
        tokens:{...identity.accounts[0].tokens,accessToken:'synthetic-alternate-access'}});
    const credentials=path.join(dir,'credentials-chatgpt.json');
    if(process.platform==='win32')require('./windows-account-fixture.cjs')(t).create(credentials).save(identity);
    else await fs.writeFile(credentials,JSON.stringify(identity),{mode:0o600});
    function reply(messages,channel){
        const message=messages.find(m=>m.role==='user'&&typeof m.content==='string'&&m.content.startsWith('{'));
        const parsed=JSON.parse(message.content);
        const type=Object.hasOwn(parsed,'focus')?'methods':Array.isArray(parsed.passages)?'answer':'translation';
        calls.push([channel,type]);
        if(type==='translation'){
            assert(parsed.segments.some(segment=>segment.text.length>5));
            return {units:parsed.segments.map(({id})=>({id,zh:'离线测试译文。'}))};
        }
        assert(parsed.passages.length>0);
        const hit=parsed.passages.find(p=>p.text.length>12);
        if(type==='methods') {
            const evidence=parsed.passages.find(p=>p.text.includes('first cycle')) ?? hit;
            return {methods:[{id:evidence.id,title:'循环容量测量',summary:'核对论文中的容量测量描述。',
                parameters:[{name:'循环',value:'first cycle'},{name:'未提供的值',value:'987654 Pa'}]},
            {id:10000,title:'虚构方法',summary:'不能保存。'}]};
        }
        return {answer:'离线来源核对。',citations:[{id:hit.id,quote:hit.text.slice(0,80)}]};
    }
    const chatResponse=data=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}],
        usage:{prompt_tokens:15,completion_tokens:5,total_tokens:20}});
    t.mock.method(global,'fetch',async(url,options)=>{
        const payload=JSON.parse(options.body);
        if(url==='https://api.deepseek.com/chat/completions'){
            assert.equal(options.headers.Authorization,'Bearer synthetic-reader-byok');
            return Response.json(chatResponse(reply(payload.messages,'byok')));
        }
        assert.equal(url,'https://api.openai.com/v1/responses');
        assert.equal(options.headers.Authorization,'Bearer synthetic-reader-access');
        assert.equal(payload.store,false);assert.equal(payload.stream,true);
        const response={status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(reply(payload.input,'chatgpt'))}]}],
            usage:{input_tokens:15,output_tokens:5,total_tokens:20}};
        return new Response('data: '+JSON.stringify({type:'response.completed',response})+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
    });
    let catalogs=0;
    const studio=createStudio({projectRoot:root,dataRoot:dir,emit(){},dialog:async()=>({canceled:true}),openPath(){},openExternal(){},
        chatGPTAccount:{transport:async(url,options)=>{
            assert.equal(url,'https://api.openai.com/v1/models');assert.equal(options.headers.Authorization,'Bearer synthetic-alternate-access');
            catalogs++;return Response.json({models:[{slug:'alternate-model',visibility:'list',display_name:'Alternate model'}]});
        }},
        commercialAdapter:{request:async({requestId,model,body})=>{
            assert.equal(model,'qwen3.8-flash');
            return {response:chatResponse(reply(body.messages,'managed')),receipt:{requestId,id:'test-'+requestId,chargedCredits:3}};
        }}});
    try {
        await studio.initialize();
        const h=studio.handlers;
        const localPDF=path.resolve(process.env.NEXO_READER_QA_PDF||path.join(dir,'reading.pdf'));
        if(!process.env.NEXO_READER_QA_PDF){
            const python=process.env.VOLTF_PYTHON||path.join(root,'work/.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
            execFileSync(python,['-B','-c',"import sys,runpy; make=runpy.run_path(sys.argv[1])['make_pdf']; make(sys.argv[2],['Capacity increased during the first cycle.','Voltage was recorded for the second run.','Temperature was measured during the third run.','The fourth page was read offline.'])",path.join(__dirname,'literature-fixtures.py'),localPDF]);
        }
        const {project}=await h.literatureProjectCreate({name:'Reader route test'});
        const {jobId}=await h.literatureImport({projectId:project.id,paths:[localPDF]});
        let imported;
        for(let poll=0;poll<300;poll++){
            imported=await h.literatureJob({jobId});
            if(!['queued','running'].includes(imported.status))break;
            await wait(30);
        }
        assert.equal(imported.status,'completed');
        const plans=path.join(dir,'literature','reading-plans');
        let ready=[];
        for(let poll=0;poll<150;poll++){
            ready=await fs.readdir(plans).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
            if(ready.filter(name=>name.endsWith('.json')).length===imported.items[0].pageCount)break;
            await wait(30);
        }
        assert.equal(ready.filter(name=>name.endsWith('.json')).length,imported.items[0].pageCount);
        assert.equal(calls.length,0,'Preparing a PDF at import must never call a model');
        const base={projectId:project.id,documentId:imported.items[0].documentId};
        for(const [offset,channel] of ['chatgpt','managed','byok'].entries()){
            if(channel==='chatgpt')await h.settingsSave({model:subscription});
            if(channel==='managed')await h.commercialSetChannel({channel,model:'qwen3.8-flash'});
            if(channel==='byok'){
                await h.commercialSetChannel({channel,model:'deepseek-flash'});
                await h.settingsSave({apiKey:'synthetic-reader-byok'});
            }
            const args={...base,page:offset+1};
            const page=await h.literatureReadingPage({...args,translate:true});
            assert(page.rows.length>0);
            const answer=await h.literatureAskReader({...args,question:'What measurements are described in this paper?'});
            assert.equal(answer.citations.length,1);assert.equal(answer.citations[0].documentId,base.documentId);
            assert.deepEqual(calls.slice(-2),[[channel,'translation'],[channel,'answer']]);
        }
        const cached=(await h.literatureReadingPage({...base,page:1})).rows[0];
        const aligned=await h.literatureAlignSelection({...base,page:1,unit:cached.id,selection:cached.original,language:'en'});
        assert.equal(aligned.text,cached.translation);
        const total=calls.length;
        await h.settingsSave({networkMode:'offline',literatureOnline:true});
        await assert.rejects(h.literatureReadingPage({...base,page:4,translate:true}),{code:'OFFLINE_BLOCKED'});
        await assert.rejects(h.literatureAskReader({...base,page:1,question:'请概括这项结果。'}),{code:'OFFLINE_BLOCKED'});
        assert.equal(calls.length,total);
        // An indexed subscription from a previous version keeps its provenance.
        const db=new DatabaseSync(path.join(dir,'literature','library.sqlite3'));
        try{db.prepare("UPDATE documents SET metadata_json=json_set(metadata_json,'$.pdfAttachment.acquisition.cloudAllowed',json('false')) WHERE id=?").run(base.documentId);}finally{db.close();}
        await h.settingsSave({networkMode:'cloud'});
        const translation=await h.literatureReadingPage({...base,page:4,translate:true});
        assert(translation.complete&&translation.rows.length>0);
        const answer=await h.literatureAskReader({...base,page:1,question:'What measurements are described in this paper?'});
        assert.equal(answer.citations[0]?.documentId,base.documentId);
        assert.equal(calls.length,total+2);
        const usage=(await h.settingsGet()).usage;
        for(const [channel,count] of [['chatgpt',2],['managed',2],['byok',4]]) assert.equal(usage.byChannel[channel].requests,count);
        assert.equal(usage.byChannel.managed.reportedCredits,6);
        assert.equal(usage.total,160);
        if (!process.env.NEXO_READER_QA_PDF) {
            const source=await h.literatureSource({...base,page:1});
            const saved=await h.literatureExtractMethods({...base,page:1,indexRevision:source.indexRevision,sha256:source.document.sha256});
            assert.equal(saved.items.length,1);
            assert.deepEqual(calls.at(-1),['byok','methods']);
            const samples=await h.literatureWritingExcerpts({kind:'method'});
            assert.equal(samples.items[0].id,saved.items[0].id);
            assert.deepEqual((await h.literatureWritingExcerpt({id:saved.items[0].id})).method.parameters,[{name:'循环',value:'first cycle'}]);
        }
        const switched=await h.chatGPTSelect({id:otherID});
        assert.equal(catalogs,1);
        assert.deepEqual(switched.modelOptions.models.filter(model=>model.provider==='chatgpt').map(model=>model.id),['chatgpt:alternate-model']);
    } finally {await studio.close();await fs.rm(dir,{recursive:true,force:true});}
});
