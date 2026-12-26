'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {root,build} = require('./test-paths.cjs');
const {createStudio} = require('../studio-core.cjs');
const {comparison} = require('../../scripts/build-official-workflows.cjs');
const services = require('../../app/models/services.cjs');
const pinnedRun = require('../../app/workflows/pinned-run.cjs');

test('local clarification distinguishes ambiguous files and never guesses the measurement unit',()=>{
    const agent={ref:{digest:'method'},inputs:{file:{type:'file',extensions:['csv']},length:{type:'number',unit:'mm'}}};
    const files=['first','second'].map(id=>({id,name:id+'.csv',extension:'csv'}));
    const available={files,capabilities:[{ref:agent.ref}]};
    const prepare=(text,question,selected=[])=>pinnedRun.prepare(agent,available,text,question,selected,'en');
    const first=prepare('run',null,files);
    assert.equal(first.extensionQuestion.port,'file');
    const selected=prepare('use this',first.extensionQuestion,[files[1]]);
    assert.equal(selected.extensionQuestion.port,'length');
    assert.deepEqual(selected.extensionQuestion.fileIds,['second']);
    available.files=[files[1]];
    const retry=prepare('2 cm',selected.extensionQuestion);
    assert.equal(retry.extensionQuestion.port,'length');
    const done=prepare('2 mm',retry.extensionQuestion);
    assert.deepEqual(done.command,{agentDigest:'method',files:[{port:'file',id:'second'}],parameters:{length:2}});
    assert.equal(pinnedRun.asksToRun('run it and normalize with a different baseline'),false);
});

test('ordinary chat resumes the selected extension with files and preferences locally or through the model',
    {skip:process.platform!=='darwin' || process.arch!=='arm64',timeout:90000},async t=>{
    const directory=await fs.mkdtemp(path.join(build,'pinned-run-'));
    const catalog=path.join(directory,'catalog');
    require('../../scripts/build-official-agents.cjs').build(catalog,{store:true});
    let transport=()=>assert.fail('local workflow tried to call a model');
    const original=services.callDeepSeek;
    services.callDeepSeek=async(_auth,_model,body)=>transport(body);
    const studio=createStudio({projectRoot:root,dataRoot:directory,workflowData:path.join(directory,'workflows'),
        agentCatalog:catalog,storeBuild:true,emit(){},dialog:async()=>({canceled:true}),openPath:async()=>{},
        openExternal:async()=>assert.fail('unexpected external action')});
    t.after(async()=>{services.callDeepSeek=original;await studio.close();await fs.rm(directory,{recursive:true,force:true});});
    await studio.initialize();
    const h=studio.handlers;
    const {items}=await h.marketList();
    const ref=items.find(item=>item.id==='nexo/cycling-comparison').ref;
    await h.marketInstall({ref});
    const {id}=await h.marketStart({ref});
    const chat=async(text,references=[]) => (await h.chat({id,text,references})).messages.at(-1);
    await chat('记住这个工具的默认参数 target_cycle=2');
    assert.equal((await h.marketToolPreferences({ref})).parameters.target_cycle,2);
    let reply=await chat('运行');
    assert.equal(reply.extensionQuestion?.port,'file',reply.text);
    const selected=path.join(directory,'cache','selected-inputs',randomUUID());
    await fs.mkdir(selected,{recursive:true});
    const csv=path.join(selected,'my-cycling.csv'),paper=path.join(selected,'my-paper.pdf');
    await fs.writeFile(csv,Buffer.from(comparison.examples[0].inputs.file.base64,'base64'));
    await fs.copyFile(path.join(root,'resources/samples/cycling-comparison-paper.pdf'),paper);
    const {references}=await h.attachWorkflowChatFiles({id,paths:[paper,csv]});
    reply=await chat('用这些文件运行',references.map(file=>file.id));
    const answers={cell_id:'S1',paper_page:'1'};
    for(let step=0;step<2;step++){
        const port=reply.extensionQuestion?.port;
        assert.ok(Object.hasOwn(answers,port),reply.text);
        const value=answers[port];
        delete answers[port];
        reply=await chat(value);
    }
    assert.ok(reply.marketResult?.receipt,reply.text);
    assert.equal(reply.marketResult.preview.comparison.lab_retention,80);
    assert.equal(reply.marketResult.preview.comparison.paper_retention,90);
    assert.equal(reply.marketResult.inputs.file.name,'my-cycling.csv');
    assert.equal(reply.marketResult.inputs.paper.name,'my-paper.pdf');
    assert.deepEqual((await h.marketResultPreview({id,messageId:reply.id})).origin,'chat');
    assert.equal((await chat('这个方法可以回答什么问题？')).marketResult,undefined);
    await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-pinned-extension',reasoningEffort:'none',networkMode:'cloud',cloudConsentVersion:1});
    const second=(await h.marketStart({ref})).id;
    const attached=(await h.attachWorkflowChatFiles({id:second,paths:[csv,paper]})).references;
    const started=await h.chat({id:second,text:'运行',references:attached.map(file=>file.id)});
    assert.ok(started.messages.at(-1).extensionQuestion);
    let invoked=false;
    transport=body=>{
        if(invoked) return {choices:[{finish_reason:'stop',message:{content:'实测与论文的循环保持率为 80% 和 90%。'}}]};
        assert.ok(body.tools.some(tool=>tool.function.name==='run_installed_agent'));
        const context=JSON.stringify(body.messages);
        for(const value of [ref.digest,...attached.map(file=>file.id),'pending_extension_input']) assert.ok(context.includes(value));
        const args={agentDigest:ref.digest,parameters:{experiment:{},cell_id:'S1',paper_page:1},
            files:[{port:'file',id:attached[0].id},{port:'paper',id:attached[1].id}],presentation:'data'};
        invoked=true;
        return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:randomUUID(),type:'function',
            function:{name:'run_installed_agent',arguments:JSON.stringify(args)}}]}}]};
    };
    const finished=await h.chat({id:second,text:'样品编号是 S1，对照的保持率写在论文第一页，帮我用刚才的文件算一下。'});
    assert.ok(invoked,finished.messages.at(-1).text);
    const observed=finished.messages.find(message=>message.marketResult?.receipt);
    assert.equal(observed?.marketResult.preview.comparison.lab_retention,80,finished.messages.at(-1).text);
});
