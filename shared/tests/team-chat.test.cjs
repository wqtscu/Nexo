'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {root, build} = require('./test-paths.cjs');
const services = require('../../app/models/services.cjs');
const {providerFor} = require('../../app/models/model-options.cjs');
const {createStudio} = require('../studio-core.cjs');

const answer = content => ({choices:[{finish_reason:'stop',message:{content}}]});
const useTool = (name,args) => ({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{
    id:randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)},
}]}}]});
const commander = 'deepseek-v4-pro', analyst = 'qwen3.8-flash', reviewer = 'gpt-6.1-terra';
const defaultModel = 'deepseek-flash';
const proposed = {
    enabled:true, commanderModel:commander, nodes:[
        {id:'measure',name:'测量',model:analyst,instructions:'用指定方法计算保持率',dependsOn:[],toolId:'nexo/neware-review'},
        {id:'audit',name:'复核',model:reviewer,instructions:'查阅工作区核对依据',dependsOn:['measure']},
    ],
};
const plan = JSON.stringify({nodes:proposed.nodes.map(node=>({id:node.id,assignment:node.instructions,dependsOn:node.dependsOn}))});

test('ordinary chat uses the suggested team, installed operator, separate provider credentials and durable run records',
    {skip:process.platform !== 'darwin' || process.arch !== 'arm64', timeout:90000}, async t => {
    const directory = await fs.mkdtemp(path.join(build,'team-chat-'));
    const agentCatalog = path.join(directory,'catalog');
    const storeBuild = process.env.NEXO_WORKFLOW_VERIFY_SANDBOX !== '1';
    require('../../scripts/build-official-agents.cjs').build(agentCatalog,{store:storeBuild});
    const originalRequest = services.callDeepSeek;
    let transport;
    const calls = [];
    services.callDeepSeek = async (auth,model,body,signal) => {
        signal?.throwIfAborted();
        assert.equal(auth.provider,providerFor(model));
        assert.equal(auth.apiKey,'test-only-team-'+auth.provider);
        assert.equal(body.model,model);
        assert.ok(!JSON.stringify(body).includes('test-only-team-'));
        calls.push(model);
        return transport(model,body,signal);
    };
    const open = ()=>createStudio({projectRoot:root,dataRoot:directory,workflowData:path.join(directory,'workflows'),agentCatalog,storeBuild,
        emit(){},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>assert.fail('unexpected external action')});
    let studio = open();
    t.after(async()=>{
        services.callDeepSeek = originalRequest;
        await studio.close();
        await fs.rm(directory,{recursive:true,force:true});
    });
    await studio.initialize();
    let h = studio.handlers;
    for (const model of [commander,analyst,reviewer,defaultModel]) {
        await h.settingsSave({model,apiKey:'test-only-team-'+providerFor(model),reasoningEffort:'none',
            networkMode:'cloud',cloudConsentVersion:1});
    }
    const originalModel = (await h.settingsGet()).model;
    assert.equal(originalModel,defaultModel);
    const catalog = await h.marketList();
    const neware = catalog.items.find(item=>item.id==='nexo/neware-review');
    await h.marketInstall({ref:neware.ref});

    const session = await h.createSession();
    const id = session.id;
    transport = async ()=>answer(JSON.stringify(proposed));
    const recommendation = await h.teamSuggestConfig({id,text:'总指挥分配给测量和复核两个节点，测量固定新威工具。',config:proposed});
    const pinned = structuredClone(proposed);
    pinned.nodes[0].toolId = neware.ref.digest;
    assert.deepEqual(recommendation.config,pinned);
    assert.ok(!(await h.sessionGet({id})).teamConfig?.enabled);
    const configured = await h.teamConfigure({id,config:recommendation.config});
    assert.deepEqual(configured.teamConfig,pinned);

    const other = await h.createSession();
    const fromChat = await h.chat({id:other.id,text:'配置 Agent 团队，按新威测量、独立复核两个节点分工。'});
    assert.deepEqual(fromChat.teamConfig,pinned);
    const beforeDisable = calls.length;
    const disabled = await h.chat({id:other.id,text:'关闭团队。'});
    assert.equal(disabled.teamConfig.enabled,false);
    await h.settingsSave({model:defaultModel,networkMode:'offline'});
    const offlineEnable = await h.chat({id:other.id,text:'启用团队'});
    assert.deepEqual(offlineEnable.teamConfig,pinned);
    await h.chat({id:other.id,text:'关闭团队'});
    assert.equal(calls.length,beforeDisable);
    assert.equal((await h.sessionGet({id})).teamConfig.enabled,true);
    await h.settingsSave({model:defaultModel,networkMode:'cloud',cloudConsentVersion:1});
    transport = async(model,body)=>{
        assert.equal(model,defaultModel);
        assert.ok(body.tools?.length);
        return answer('这是对论文里的角色分工的说明。');
    };
    const discussion = await h.chat({id:other.id,text:'请解释这篇论文中让模型当总指挥的含义。'});
    assert.equal(discussion.messages.at(-1).text,'这是对论文里的角色分工的说明。');
    assert.equal(discussion.teamConfig.enabled,false);
    assert.equal(discussion.teamRun,undefined);

    const localTeam = {...proposed,nodes:proposed.nodes.map(({toolId,...node})=>node)};
    const roleRequest = '让 DeepSeek 当总指挥，测量节点负责读取数据，复核节点负责核对。';
    transport = async ()=>answer(JSON.stringify({...localTeam,runTask:'立即做一个用户未指定的任务'}));
    const configuredOnly = await h.chat({id:other.id,text:roleRequest});
    assert.deepEqual(configuredOnly.teamConfig,localTeam);
    assert.equal(configuredOnly.teamRun,undefined);
    const boundedTask = '检查当前工作区，只返回已有信息。';
    let planned = false;
    transport = async(model,body)=>{
        if (body.messages[0].content.includes('Configure a user-editable')) {
            const intent = JSON.parse(body.messages[1].content);
            assert.equal(intent.immediateTask,boundedTask);
            return answer(JSON.stringify({...localTeam,runTask:boundedTask}));
        }
        if (model===commander && !planned) {
            planned=true;
            return answer(plan);
        }
        if (model===commander) return answer('现有信息已核对。');
        return answer('该节点已核对上下文。');
    };
    const mixed = await h.chat({id:other.id,text:roleRequest+'现在执行：'+boundedTask});
    assert.equal(mixed.teamRun?.status,'completed',mixed.messages.at(-1).text);
    assert.equal(mixed.teamRun.task,boundedTask);
    assert.equal(mixed.messages.at(-1).text,'现有信息已核对。');

    const selected = path.join(directory,'cache','selected-inputs',randomUUID());
    await fs.mkdir(selected,{recursive:true});
    const fixture = 'synthetic-cycling.nda';
    await fs.copyFile(path.join(root,'resources','samples',fixture),path.join(selected,fixture));
    const {references} = await h.attachWorkflowChatFiles({id,paths:[path.join(selected,fixture)]});
    const selectedId = references[0].id;
    const preference = '以后回答先给结论再列依据';
    await h.chat({id:other.id,text:preference});
    calls.length = 0;
    let receipt, commanderCalls = 0;
    transport = async (model,body) => {
        assert.ok(JSON.stringify(body.messages).includes(preference),'every worker and commander phase must receive the cross-chat preference');
        const observation = body.messages.filter(entry=>entry.role==='tool').at(-1);
        const toolNames = body.tools?.map(item=>item.function.name) ?? [];
        if (model===commander) {
            if (++commanderCalls===1) return answer(plan);
            assert.match(JSON.stringify(body.messages),new RegExp(receipt));
            return answer('测量和复核均完成，保持率为 80%。');
        }
        if (model===analyst) {
            if (!observation) {
                assert.ok(toolNames.includes('run_installed_agent'),'pinned specialist must be available to the actual worker');
                assert.ok(JSON.stringify(body.messages).includes(neware.ref.digest));
                assert.ok(JSON.stringify(body.messages).includes(selectedId));
                return useTool('run_installed_agent',{agentDigest:neware.ref.digest,parameters:{},files:[{port:'file',id:selectedId}],presentation:'data'});
            }
            const result = JSON.parse(observation.content);
            assert.ok(!result.error,result.error);
            const retention = result.outputs.retention;
            assert.equal((retention.last || retention.rows.at(-1)).retention_percent,80);
            assert.ok(result.receipt);
            receipt = result.receipt;
            return answer('实算保持率 80%，运行凭据 '+receipt);
        }
        assert.equal(model,reviewer);
        assert.ok(receipt);
        assert.ok(JSON.stringify(body.messages).includes(receipt),'reviewer must receive actual upstream handoff');
        if (!observation) {
            assert.ok(toolNames.includes('list_workspace'));
            return useTool('list_workspace',{});
        }
        assert.ok(Array.isArray(JSON.parse(observation.content).figures));
        return answer('已核对工作区并收到凭据 '+receipt);
    };
    const complete = await h.chat({id,text:'请按团队分工处理已选的循环文件并核对测量结果。',references:[selectedId]});
    assert.equal(complete.teamRun?.status,'completed',complete.messages.at(-1)?.text);
    assert.deepEqual(calls,[commander,analyst,analyst,reviewer,reviewer,commander]);
    assert.equal(complete.messages.at(-1).teamRun.id,complete.teamRun.id);
    assert.match(complete.messages.at(-1).text,/80%/);
    assert.deepEqual(complete.teamRun.nodes.map(node=>node.model),[analyst,reviewer]);
    assert.ok(complete.teamRun.nodes[0].steps.some(step=>step.tool==='run_installed_agent'));
    assert.ok(complete.teamRun.nodes[1].steps.some(step=>step.tool==='list_workspace'));
    const artifact = complete.messages.find(message=>message.marketResult?.receipt===receipt);
    assert.ok(artifact);
    const outputs = JSON.parse(Buffer.from(h.marketReadResultExport({id,messageId:artifact.id}).base64,'base64'));
    assert.equal(outputs.retention.at(-1).retention_percent,80);
    assert.equal((await h.settingsGet()).model,originalModel);

    // Keep the same chat's successful evidence when a later run fails.
    const unclamped = {...proposed,nodes:proposed.nodes.map(({toolId,...node})=>node)};
    await h.teamConfigure({id,config:unclamped});
    calls.length = 0;
    transport = async model => {
        if (model===commander) return answer(plan);
        if (model===analyst) throw Error('fixture provider unavailable');
        assert.fail('dependent worker was dispatched');
    };
    const failed = await h.chat({id,text:'单独验证节点失败的记录。'});
    assert.equal(failed.teamRun?.status,'failed',failed.messages.at(-1)?.text);
    assert.deepEqual(failed.teamRun.nodes.map(node=>node.status),['failed','blocked']);
    assert.equal(failed.messages.at(-1).teamRun.id,failed.teamRun.id);
    assert.ok(failed.messages.some(message=>message.teamRun?.id===complete.teamRun.id));

    let release;
    const inWorker = new Promise(resolve=>{release=resolve;});
    transport = async (model,_body,signal) => {
        if (model===commander) return answer(plan);
        assert.equal(model,analyst);
        release();
        return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
    };
    const ongoing = h.chat({id,text:'测试停止研究任务。'});
    await Promise.race([inWorker,ongoing.then(value=>assert.fail(value.messages.at(-1)?.text))]);
    const live = await h.sessionGet({id});
    assert.ok(live.teamRun.nodes.some(n=>n.status==='running'));
    await h.cancelChat({id});
    const cancelled = await ongoing;
    assert.equal(cancelled.teamRun?.status,'cancelled',cancelled.messages.at(-1)?.text);
    assert.equal(cancelled.messages.at(-1).teamRun.id,cancelled.teamRun.id);
    assert.equal((await h.settingsGet()).model,originalModel);

    await studio.close();
    studio=open(); await studio.initialize(); h=studio.handlers;
    const restored = await h.sessionGet({id});
    const runs = restored.messages.filter(m=>m.teamRun).map(m=>m.teamRun);
    assert.deepEqual(runs.map(run=>run.status),['completed','failed','cancelled']);
    assert.equal(runs[0].nodes[0].toolId,neware.ref.digest);
    assert.equal(restored.teamRun.id,cancelled.teamRun.id);
    assert.deepEqual(restored.teamConfig,unclamped);
});


test('manual model-only teams can be configured when the optional extension catalog is absent', async t=>{
    const dir = await fs.mkdtemp(path.join(build,'team-without-catalog-'));
    const studio = createStudio({projectRoot:root,dataRoot:dir,agentCatalog:path.join(dir,'missing-catalog'),
        emit(){},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
    t.after(async()=>{await studio.close();await fs.rm(dir,{recursive:true,force:true});});
    await studio.initialize();
    const h = studio.handlers;
    const {id} = await h.createSession();
    const config = {...proposed,nodes:proposed.nodes.map(({toolId,...node})=>node)};
    const s = await h.teamConfigure({id,config});
    assert.deepEqual(s.teamConfig,config);
});
