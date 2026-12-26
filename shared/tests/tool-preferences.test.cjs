'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {root, build} = require('./test-paths.cjs');
const {createLibrary} = require('../../app/workflows/library.cjs');
const c = require('../../app/workflows/contract.cjs');
const chat = require('../../app/workflows/chat-capabilities.cjs');
const conversation = require('../../app/workflows/tool-conversation.cjs');
const {comparison} = require('../../scripts/build-official-workflows.cjs');

test('saved tool defaults affect real packaged calculation, explicit overrides win, and the published example stays unchanged',async t=>{
    const dir=await fs.mkdtemp(path.join(build,'tool-memory-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const catalog=path.join(dir,'catalog');
    require('../../scripts/build-official-agents.cjs').build(catalog,{store:true});
    const options={directory:path.join(dir,'library'),projectRoot:root,
        executePython:require('../../app/workflows/bundled-executor.cjs').bundledExecutor(root,catalog,dir)};
    let library=createLibrary(options);
    t.after(()=>library.close());
    const file=JSON.parse(await fs.readFile(path.join(catalog,'cycling-comparison.nexoagent'),'utf8'));
    const {agent,ref}=library.installAgent(file);
    const s={id:randomUUID(),messages:[],marketAgent:{ref}};
    const h={};
    conversation.install({handlers:h,store:()=>library,publicSession:v=>v,saveSessions:async()=>{},canRecommend:()=>false});
    const instruction=txt=>h._marketChatInstruction(s,txt,new AbortController().signal);
    await instruction('以后使用这个工具时默认 target_cycle=1');
    assert.equal(library.toolPreferences.read(ref).parameters.target_cycle,1);
    library.close(); library=createLibrary(options);
    const example=comparison.examples[0].inputs;
    const inputDir=path.join(dir,'input'); await fs.mkdir(inputDir);
    const paths=await Promise.all(['file','paper'].map(async port=>{
        const value=example[port], file=path.join(inputDir,value.name);
        await fs.writeFile(file,Buffer.from(value.base64,'base64')); return file;
    }));
    const attached=await chat.attach(s,dir,paths);
    const available=await chat.context(library,s,attached,'对比这两组循环条件');
    assert.equal(available.capabilities[0].userPreferences.parameters.target_cycle,1);
    const parameters={experiment:example.experiment,cell_id:example.cell_id,paper_page:example.paper_page};
    const args={agentDigest:ref.digest,files:['file','paper'].map((port,i)=>({port,id:attached[i].id})),parameters};
    const run=async params=>chat.runSelected(library,s,available,{...args,parameters:params},undefined,undefined,'zh-Hans');
    const external=require('../../app/workflows/service.cjs').createService(options);
    try {
        const matches=external.common.agent_find({instruction:'循环'});
        assert.equal(matches.agents[0].userPreferences.parameters.target_cycle,1);
        const inputs={...example};
        delete inputs.target_cycle;
        const fromMCP=await external.common.agent_run({ref,inputs});
        assert.equal(fromMCP.outputs.comparison.lab_retention,100);
    } finally { external.close(); }
    const saved=await run(parameters);
    assert.equal(library.runOutputs(saved.result.receipt).comparison.lab_retention,100);
    const oneTime=await run({...parameters,target_cycle:2});
    assert.equal(library.runOutputs(oneTime.result.receipt).comparison.lab_retention,80);
    assert.deepEqual(library.toolPreferences.read(ref).parameters,{target_cycle:1});
    assert.equal(c.digest(library.resolve(agent.workflow)),agent.workflow.digest);
    const next=await instruction('以后这个工具默认 target_cycle=2，然后分析这批数据');
    assert.equal(next.continueWith,'分析这批数据');
    const list=await instruction('查看工具偏好');
    assert.match(list.messages.at(-1).text,/target_cycle = 2/);
    await instruction('忘记第1条工具偏好');
    assert.deepEqual(h.marketToolPreferences({ref}).items,[]);
});

test('tool habits learn repeated formatting controls, exclude measurements and keep explicit corrections',async t=>{
    const dir=await fs.mkdtemp(path.join(build,'preference-learning-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const library=createLibrary({directory:dir,projectRoot:root,executePython:async({inputs})=>({result:inputs.digits})});
    t.after(()=>library.close());
    const inputs={digits:{type:'integer'},temperature:{type:'number',unit:'°C'}};
    const workflow={format:'nexo.workflow/1',id:'lab/precision',version:'1.0.0',task:'lab/precision',title:'精度测试',description:'读取精度',
        inputs,outputs:{result:{schema:inputs.digits,bind:{from:'calculate.result'}}},nodes:[{id:'calculate',title:'测量',inputs,outputs:{result:inputs.digits},
            bind:{digits:{from:'inputs.digits'},temperature:{from:'inputs.temperature'}},python:{source:'def run(inputs):\n    return {"result": inputs["digits"]}'}}]};
    const entry=c.refOf(workflow);
    const ref=library.installAgent({format:'nexo.agent-bundle/1',workflow:{format:'nexo.bundle/1',entry,workflows:[workflow]},
        agent:{format:'nexo.agent/1',id:'lab/method',version:'1.0.0',title:'测量格式',description:'测量工具',category:'测量',workflow:entry}}).ref;
    const prefs=library.toolPreferences, h={}, s={id:randomUUID(),messages:[],marketAgent:{ref}};
    conversation.install({handlers:h,store:()=>library,publicSession:v=>v,saveSessions:async()=>{},canRecommend:()=>false});
    for (let i=0;i<3;i++) prefs.observe(ref,{digits:2,temperature:30});
    assert.deepEqual(prefs.read(ref).parameters,{digits:2});
    assert.equal(prefs.read(ref).entries[0].origin,'repeated');
    await h._marketChatInstruction(s,'以后这个工具保留三位小数');
    for(let i=0;i<4;i++) prefs.observe(ref,{digits:2,temperature:27});
    assert.deepEqual(prefs.read(ref).parameters,{digits:3});
    assert.equal(prefs.read(ref).entries[0].origin,'explicit');
    assert.equal(await h._marketChatInstruction(s,'请用默认参数运行工具'),null);
    assert.throws(()=>prefs.remember(ref,{parameters:{digits:'three'}}));
    assert.deepEqual(prefs.read(ref).parameters,{digits:3});
    s.agentPermission='read_only';
    await h._marketChatInstruction(s,'忘记这个工具所有偏好');
    assert.deepEqual(prefs.read(ref).parameters,{digits:3});
});

test('project instructions and versioned tool defaults survive restart, obey scope and can be forgotten independently',async t=>{
    const dir=await fs.mkdtemp(path.join(build,'project-memory-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const catalog=path.join(dir,'catalog');
    require('../../scripts/build-official-agents.cjs').build(catalog,{store:true});
    const options={directory:path.join(dir,'library'),projectRoot:root};
    let library=createLibrary(options);
    t.after(()=>library.close());
    const pkg=JSON.parse(await fs.readFile(path.join(catalog,'cycling-comparison.nexoagent'),'utf8'));
    const {ref}=library.installAgent(pkg);
    const workspace={id:randomUUID(),messages:[]}, a={id:randomUUID(),researchProjectId:'project-a',messages:[]};
    const b={id:randomUUID(),researchProjectId:'project-b',messages:[]};
    const h={};
    conversation.install({handlers:h,store:()=>library,publicSession:v=>v,saveSessions:async()=>{},canRecommend:()=>false});
    const say=(s,text)=>h._marketChatInstruction(s,text,new AbortController().signal);
    await say(workspace,'以后用中文回答');
    await say(a,'本项目以后用英文回答');
    await say(a,'记住本项目计算时保留电流符号');
    a.marketAgent={ref};
    await say(a,'本项目以后这个工具默认 target_cycle=3');
    await say(b,'本项目以后用日语回答');
    library.close();library=createLibrary(options);
    const same={id:randomUUID(),researchProjectId:'project-a',messages:[]};
    assert.deepEqual(h._userGuidance(same).user_guidance,['本项目以后用英文回答','记住本项目计算时保留电流符号']);
    assert.deepEqual(h._userGuidance(b).user_guidance,['本项目以后用日语回答']);
    assert.deepEqual(h._userGuidance().user_guidance,['以后用中文回答']);
    assert.equal(library.toolPreferences.effective(ref,'project-a').parameters.target_cycle,3);
    assert.deepEqual(library.toolPreferences.effective(ref,'project-b').parameters,{});
    await say(a,'忘记本项目的颜色偏好');
    assert.equal(h._userGuidance(a).user_guidance.length,2);
    await say(a,'列出本项目的偏好');
    await say(a,'忘记第1条');
    assert.deepEqual(h._userGuidance(a).user_guidance,['以后用中文回答','记住本项目计算时保留电流符号']);
    assert.deepEqual(require('../../app/agent/agent-context.cjs').conversation(a),[]);
    assert.equal(await say(b,'仅限本次用英文回答，不要记住'),null);
    assert.deepEqual(h._userGuidance(b).user_guidance,['本项目以后用日语回答']);
    await say(workspace,'本项目以后用英文回答');
    assert.deepEqual(h._userGuidance().user_guidance,['以后用中文回答']);
});

test('editing and adopting through chat revalidates the draft and changes real results only in the chosen session',async t=>{
    const dir=await fs.mkdtemp(path.join(build,'preference-revision-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const catalog=path.join(dir,'catalog');
    require('../../scripts/build-official-agents.cjs').build(catalog,{store:true});
    const sessions=new Map(), h={}, routed=[], readiness=[];
    const commander='test-provider/commander';
    const patch={title:'固定首圈条件对照',nodes:{compare:{bind:{target_cycle:{value:1}}}},
        examples:{different_upper_voltage:{checks:[{port:'comparison',path:['lab_retention'],equals:100},
            {port:'comparison',path:['source_rows'],equals:'2, 3'}]}}};
    const close=require('../../app/workflows/workbench-market.cjs').install({
        handlers:h,options:{dataRoot:dir,projectRoot:root,agentCatalog:catalog},
        openLibrary:options=>createLibrary({...options,executePython:require('../../app/workflows/bundled-executor.cjs').bundledExecutor(root,catalog,dir)}),
        current:id=>sessions.get(id),createSession:()=>{const s={id:randomUUID(),messages:[]};sessions.set(s.id,s);return s;},
        publicSession:s=>s,saveSessions:async()=>{},activeCalls:new Map(),progress:()=>{},
        getRoot:()=>dir,canRecommend:model=>{readiness.push(model);return model===commander;},
        completeJSON:async(messages,signal,maxTokens,model)=>{
            routed.push(model);
            assert.equal(model,commander);
            return messages[0].content.includes('enduring tool defaults') ? {parameters:{target_cycle:1},note:''} : {patch,message:'已将对照圈数固定为第一圈'};
        }
    });
    t.after(close);
    const source=(await h.marketList()).items.find(row=>row.ref.id==='nexo/cycling-comparison');
    await h.marketInstall({ref:source.ref});
    const target=await h.marketStart({ref:source.ref}), other=await h.marketStart({ref:source.ref});
    const ask=message=>h._marketChatInstruction(target,message,new AbortController().signal);
    target.teamConfig={enabled:false,commanderModel:commander};
    assert.match((await ask('修改这个工具的处理步骤')).messages.at(-1).text,/连接模型/);
    // A public editor request cannot impersonate the selected chat's commander.
    assert.equal((await h.marketAuthor({instruction:'新建测量工具',model:commander})).status,'needs_input');
    target.teamConfig.enabled=true;
    target.teamConfig.nodes=[{id:'analysis',name:'分析',toolId:source.ref.digest}];
    other.teamConfig=structuredClone(target.teamConfig);
    await ask('以后这个工具只看首圈');
    assert.equal(h.marketToolPreferences({ref:source.ref}).parameters.target_cycle,1);
    const change=await ask('修改这个工具的处理步骤，把对照圈数固定为第一圈');
    const receipt=change.messages.at(-1);
    assert.match(receipt.text,/样例通过 1 \/ 1/);
    assert.deepEqual(routed,[commander,commander]);
    assert.deepEqual(readiness.slice(0,2),[undefined,undefined]);
    assert.ok(receipt.toolDraft.id);
    assert.deepEqual(target.marketAgent.ref,source.ref);
    const original=h.marketReadDraft(receipt.toolDraft);
    const broken=structuredClone(original.workflow);
    broken.examples[0].checks.find(check=>check.path?.[0]==='lab_retention').equals=97;
    const stale=h.marketSaveDraft({...receipt.toolDraft,workflow:broken});
    assert.match((await ask('采用这个工具版本')).messages.at(-1).text,/已更新/);
    assert.equal((await ask('查看工具修改稿')).uiRequest.id,original.id);
    assert.match((await ask('采用这个工具版本')).messages.at(-1).text,/采用失败/);
    assert.deepEqual(target.marketAgent.ref,source.ref);
    h.marketSaveDraft({id:stale.id,revision:stale.revision,workflow:original.workflow});
    await ask('查看工具修改稿');
    const adopted=await ask('采用这个工具版本');
    assert.match(adopted.messages.at(-1).text,/验证通过/);
    assert.notEqual(target.marketAgent.ref.digest,source.ref.digest);
    assert.equal(target.teamConfig.nodes[0].toolId,target.marketAgent.ref.digest);
    assert.equal(other.teamConfig.nodes[0].toolId,source.ref.digest);
    assert.equal(target.marketAgent.title,'固定首圈条件对照');
    const measured=async s=>{
        const result=await h.marketRun({id:s.id,exampleId:s.marketAgent.exampleId});
        const message=result.messages.at(-1);
        assert.ok(message.marketResult,message.text);
        return message.marketResult.resultCard.fields.find(field=>field.label==='实验保持率').value;
    };
    assert.equal(await measured(target),100);
    assert.deepEqual(other.marketAgent.ref,source.ref);
    assert.equal(await measured(other),80);
    const askOther=text=>h._marketChatInstruction(other,text,new AbortController().signal);
    await askOther('忘记这个工具所有偏好');
    await askOther('以后这个工具的结果写得简洁');
    assert.equal(h.marketToolPreferences({ref:source.ref}).parameters.target_cycle,undefined);
});

test('ordinary offline chats save, correct and forget workspace preferences across a restart; per-tool edits stay scoped',async t=>{
    const dir=await fs.mkdtemp(path.join(build,'preference-chat-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const catalog=path.join(dir,'catalog');
    require('../../scripts/build-official-agents.cjs').build(catalog,{store:true});
    const make=()=>require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:dir,agentCatalog:catalog,storeBuild:true,
        emit(){},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{throw Error('unexpected external call')}});
    let studio=make(); t.after(()=>studio.close()); await studio.initialize();
    let h=studio.handlers;
    const a=await h.createSession({});
    await h.chat({id:a.id,text:'以后回答先给结论再列依据'});
    assert.deepEqual(h._userGuidance().user_guidance,['以后回答先给结论再列依据']);
    await h.chat({id:a.id,text:'今后回答先说依据再给结论'});
    assert.deepEqual(h._userGuidance().user_guidance,['今后回答先说依据再给结论']);
    await studio.close(); studio=make(); await studio.initialize(); h=studio.handlers;
    const b=await h.createSession({});
    const list=await h.chat({id:b.id,text:'查看我的对话偏好'});
    assert.match(list.messages.at(-1).text,/今后回答先说依据再给结论/);
    const installed=await h.marketInstall({ref:(await h.marketList()).items.find(i=>i.ref.id==='nexo/cycling-comparison').ref});
    const toolChat=await h.marketStart({ref:installed.ref});
    await h.chat({id:toolChat.id,text:'以后这个工具默认 target_cycle=2'});
    assert.equal(h.marketToolPreferences({ref:installed.ref}).parameters.target_cycle,2);
    assert.deepEqual(h._userGuidance().user_guidance,['今后回答先说依据再给结论']);
    await h.chat({id:b.id,text:'忘记第1条'});
    assert.deepEqual(h._userGuidance(),{});
    assert.equal(h.marketToolPreferences({ref:installed.ref}).parameters.target_cycle,2);
});
