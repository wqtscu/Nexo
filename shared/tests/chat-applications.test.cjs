'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {root, build} = require('./test-paths.cjs');
const {sha256} = require('../../app/workflows/contract.cjs');
const {claimsFileRun, requestsRun} = require('../../app/workflows/chat-applications.cjs');
const services = require('../../app/models/services.cjs');

const answer = content => ({choices:[{finish_reason:'stop',message:{content}}]});
const tool = (name, args) => ({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{
    id:randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)},
}]}}]});
const available = (body, name) => body.tools?.some(entry => entry.function.name === name) || false;
const observation = body => JSON.parse(body.messages.findLast(message => message.role === 'tool').content);
const settings = {apiKey:'synthetic-chat-app-test', model:'deepseek-flash', reasoningEffort:'none', networkMode:'cloud', cloudConsentVersion:1};
const instruction = '帮我做一个 CSV 均值工具，按 value 列计算均值，并运行这份附件。';
const request = {specification:'读取 CSV 的 value 列，返回算术均值。'};
const implementation = {title:'CSV 均值', description:'计算 value 列的算术均值', task:'general/csv-mean',
    inputs:{file:{type:'file',extensions:['csv']}}, outputs:{mean:{type:'number'}}, python:{requires:[],source:
        'from base64 import b64decode\nfrom csv import DictReader\nfrom statistics import mean\n\ndef run(inputs):\n    data = b64decode(inputs["file"]["base64"]).decode("utf-8")\n    return {"mean": mean(float(row["value"]) for row in DictReader(data.splitlines()))}\n'},
    examples:[{id:'sample',inputs:{file:{name:'example.csv',base64:Buffer.from('value\n2\n6\n').toString('base64')}},checks:[{port:'mean',equals:4}]}]};

let respond;
services.callDeepSeek = async (auth, _model, body) => {
    assert.equal(auth.apiKey, settings.apiKey);
    return respond(body);
};
const {createStudio} = require('../studio-core.cjs');

async function open(t, storeBuild = false, emit = () => {}) {
    const dataRoot = await fs.mkdtemp(path.join(build, 'chat-app-'));
    const create = async () => {
        const studio = createStudio({projectRoot:root,dataRoot,storeBuild,emit,dialog:async()=>({canceled:true}),
            openPath:async()=>{},openExternal:async()=>assert.fail('unexpected external action')});
        await studio.initialize();
        return studio;
    };
    let studio = await create();
    t.after(async () => {await studio.close();await fs.rm(dataRoot,{recursive:true,force:true});});
    await studio.handlers.settingsSave(settings);
    return {dataRoot, get h(){return studio.handlers;}, async reopen(){
        await studio.close();
        studio=await create();
        await studio.handlers.settingsSave(settings);
    }};
}

function dialogue(...steps) {
    respond = body => steps.length ? steps.shift()(body) : answer('已按本轮实际结果处理。');
}

test('ordinary chat builds a verified app, runs it in the system sandbox and reuses its pinned version after reopening',
    {skip:process.platform !== 'darwin' || process.env.NEXO_WORKFLOW_VERIFY_SANDBOX !== '1',timeout:120000}, async t => {
    const fixture = await open(t);
    let {h} = fixture;
    const chat = await h.createSession();
    const file = path.join(fixture.dataRoot,'measurements.csv');
    const bytes = Buffer.from('sample,value\nA,5\nB,13\nC,18\n');
    await fs.writeFile(file,bytes);
    const {references:[attachment]} = await h.attachWorkflowChatFiles({id:chat.id,paths:[file]});
    let ref;
    const run = () => tool('run_installed_agent',{agentDigest:ref.digest,files:[{port:'file',id:attachment.id}],parameters:{}});
    const incompleteRequest = '帮我做一个 CSV 均值工具，并运行这份附件。';
    dialogue(() => tool('build_local_app',{specification:'计算 CSV 指定列的均值。'}),
        () => answer(JSON.stringify({question:'需要计算哪一列的均值？'})));
    const waiting = await h.chat({id:chat.id,text:incompleteRequest,references:[attachment.id]});
    assert.equal(waiting.agentRun.status,'incomplete');
    assert.equal(waiting.messages.at(-1).text,'需要计算哪一列的均值？');
    assert.deepEqual(waiting.messages.at(-1).pendingApplication.fileIds,[attachment.id]);
    await fixture.reopen();
    h = fixture.h;
    const clarification = '列名是 value。';
    dialogue(body => {
        assert(available(body,'build_local_app'));
        assert(available(body,'run_installed_agent'));
        return tool('build_local_app',request);
    }, body => {
        assert.equal(body.response_format.type,'json_object');
        const author = JSON.parse(body.messages.at(-1).content);
        assert.equal(author.instruction,[incompleteRequest,clarification].join('\n'));
        assert.deepEqual(author.chatApplication.files,[{id:attachment.id,name:'measurements.csv',extension:'csv'}]);
        assert(!JSON.stringify(body).includes(file));
        assert(!JSON.stringify(body).includes(bytes.toString('base64')));
        return answer(JSON.stringify({implementation}));
    }, body => {
        const built = observation(body);
        assert.equal(built.status,'validated');
        assert.equal(built.capability.localApplication.verification.authoredCases,1);
        ref = built.capability.ref;
        return run();
    }, body => {
        const result = observation(body);
        assert.ok(result.receipt);
        assert.equal(result.outputs.mean,12);
        return answer('CSV 均值为 12。');
    });
    const built = await h.chat({id:chat.id,text:clarification});
    assert.equal(built.agentRun.status,'completed',built.messages.at(-1).text);
    const creation = built.messages.find(message => message.localApplication);
    const first = built.messages.find(message => message.marketResult)?.marketResult;
    assert.ok(creation?.toolDraft.id);
    assert.equal(creation.kind,'agent');
    assert.deepEqual(creation.localApplication.ref,ref);
    assert.deepEqual(first.workflow,ref);
    assert.equal(first.preview.mean,12);
    assert.equal(first.inputs.file.sha256,sha256(bytes));
    assert.deepEqual(await fs.readFile(file),bytes);
    assert.equal((await h.marketList()).items.length,0);
    assert.equal((await h.marketWorkflows()).items.length,0);

    await fixture.reopen();
    h = fixture.h;
    dialogue(body => {
        assert(!available(body,'build_local_app'));
        assert(available(body,'run_installed_agent'));
        assert(JSON.stringify(body.messages).includes(ref.digest));
        return run();
    });
    const reopened = await h.chat({id:chat.id,text:'再用 CSV 均值处理选中的附件。',references:[attachment.id]});
    const results = reopened.messages.filter(message => message.marketResult).map(message => message.marketResult);
    assert.equal(results.length,2,reopened.messages.at(-1).text);
    assert.notEqual(results[1].receipt,first.receipt);
    assert.deepEqual(results[1].workflow,ref);

    dialogue(() => run(), body => {
        assert.match(observation(body).error,/本条消息所引用/);
        return answer('请选择要处理的文件。');
    });
    const withoutSelection = await h.chat({id:chat.id,text:'用 CSV 均值工具。'});
    assert.equal(withoutSelection.messages.filter(message => message.marketResult).length,2);
    const other = await h.createSession();
    dialogue(body => {
        assert(!available(body,'run_installed_agent'));
        assert(!JSON.stringify(body.messages).includes(ref.digest));
        return answer('需要一个已授权的工具。');
    });
    assert.equal((await h.chat({id:other.id,text:'运行 CSV 均值工具。'})).agentRun.status,'completed');

    dialogue(body => {
        assert(available(body,'publish_local_app'));
        return tool('publish_local_app',{applicationDigest:ref.digest});
    }, body => {
        const published = observation(body);
        assert.deepEqual(published.workflow,ref);
        return answer('已保存为本地扩展。');
    });
    const saved = await h.chat({id:chat.id,text:'把这个应用保存为本地扩展。'});
    assert.equal(saved.agentRun.status,'completed',saved.messages.at(-1).text);
    const [installed] = (await h.marketList()).items;
    assert.equal(installed.installed,true);
    assert.deepEqual(installed.workflow,ref);
    const {references:[secondFile]} = await h.attachWorkflowChatFiles({id:other.id,paths:[file]});
    dialogue(body => {
        assert(available(body,'run_installed_agent'));
        assert(!available(body,'publish_local_app'));
        assert(!JSON.stringify(body.messages).includes(attachment.id));
        return tool('run_installed_agent',{agentDigest:installed.ref.digest,files:[{port:'file',id:secondFile.id}],parameters:{}});
    });
    const acrossChats = await h.chat({id:other.id,text:'用 CSV 均值计算当前文件。',references:[secondFile.id]});
    assert.equal(acrossChats.agentRun.status,'completed',acrossChats.messages.at(-1).text);
    assert.equal(acrossChats.messages.find(message=>message.marketResult).marketResult.preview.mean,12);
});

test('ordinary chat with an untested candidate leaves a reviewable draft and no runnable app', async t => {
    const {h} = await open(t);
    const chat = await h.createSession();
    const untested = {...implementation,examples:[]};
    dialogue(() => tool('build_local_app',request), () => answer(JSON.stringify({implementation:untested})));
    const result = await h.chat({id:chat.id,text:instruction});
    assert(!result.messages.some(message => message.localApplication || message.marketResult));
    assert.ok(result.messages.some(message => message.toolDraft && /缺少带预期结果/u.test(message.text)));
    assert.equal((await h.marketWorkflows()).items.length,0);
    assert.notEqual(result.agentRun.status,'completed');
});

test('one ordinary chat passes the produced CSV from a verified calibration app to a verified analysis app',
    {skip:process.platform !== 'darwin' || process.env.NEXO_WORKFLOW_VERIFY_SANDBOX !== '1',timeout:120000}, async t => {
    const fixture = await open(t);
    const {h} = fixture;
    const chat = await h.createSession();
    const input = path.join(fixture.dataRoot,'raw.csv');
    const original = Buffer.from('value\n5\n13\n18\n');
    const calibrated = Buffer.from('value\n10\n26\n36\n');
    await fs.writeFile(input,original);
    const {references:[file]} = await h.attachWorkflowChatFiles({id:chat.id,paths:[input]});
    const outputPort = {type:'file',extensions:['csv']};
    const calibration = {title:'CSV 标定',description:'将测量值乘以已知标定系数',task:'general/csv-calibration',
        inputs:{file:outputPort},outputs:{csv:outputPort},python:{requires:[],source:
            'from base64 import b64decode, b64encode\n\ndef run(inputs):\n    rows = b64decode(inputs["file"]["base64"]).decode().splitlines()\n    output = "value\\n" + "\\n".join(str(2 * int(x)) for x in rows[1:]) + "\\n"\n    return {"csv": {"name": "calibrated.csv", "base64": b64encode(output.encode()).decode()}}\n'},
        examples:[{id:'check',inputs:{file:{name:'fixture.csv',base64:Buffer.from('value\n3\n').toString('base64')}},
            checks:[{port:'csv',equals:{name:'calibrated.csv',base64:Buffer.from('value\n6\n').toString('base64')}}]}]};
    const call = (digest,id) => tool('run_installed_agent',{agentDigest:digest,files:[{port:'file',id}],parameters:{}});
    let handoff;
    dialogue(() => tool('build_local_app',{specification:'把 value 列乘以 2 并输出新 CSV。'}),
        () => answer(JSON.stringify({implementation:calibration})),
        body => call(observation(body).capability.ref.digest,file.id),
        body => {
            handoff = observation(body).references.find(ref=>ref.filename==='calibrated.csv');
            assert.ok(handoff);
            return tool('build_local_app',request);
        }, body => {
            const author = JSON.parse(body.messages.at(-1).content);
            assert.ok(author.chatApplication.files.some(item=>item.id===handoff.id));
            return answer(JSON.stringify({implementation}));
        },
        body => call(observation(body).capability.ref.digest,handoff.id),
        body => {
            assert.equal(observation(body).outputs?.mean,24,JSON.stringify(observation(body)));
            return answer('标定后的均值为 24。');
        });
    const completed = await h.chat({id:chat.id,text:'帮我做一个 CSV 标定工具，再做一个均值工具，依次运行这两步。',references:[file.id]});
    assert.equal(completed.agentRun.status,'completed',completed.messages.at(-1).text);
    const results = completed.messages.flatMap(message => message.marketResult ? [message.marketResult] : []);
    assert.deepEqual(results.map(result=>result.inputs.file.sha256),[sha256(original),sha256(calibrated)]);
    assert.equal(results[1].preview.mean,24);
    assert.deepEqual(await fs.readFile(input),original);

    await h.marketFocusResult({id:chat.id,referenceId:handoff.id});
    const replacement = path.join(fixture.dataRoot,'new.csv');
    await fs.writeFile(replacement,'value\n50\n100\n');
    const {references:[selected]} = await h.attachWorkflowChatFiles({id:chat.id,paths:[replacement]});
    const meanApp = completed.messages.filter(message=>message.localApplication).at(-1).localApplication.ref.digest;
    dialogue(body => {
        const {workspace} = JSON.parse(body.messages[1].content);
        assert.deepEqual(workspace.workflow_files.map(file=>file.id),[selected.id]);
        return call(meanApp,selected.id);
    });
    const fresh = await h.chat({id:chat.id,text:'用 CSV 均值处理这份新文件。',references:[selected.id]});
    assert.equal(fresh.agentRun.status,'completed',fresh.messages.at(-1).text);
    assert.equal(fresh.messages.filter(message=>message.marketResult).at(-1).marketResult.preview.mean,75);
});

test('asking to run the selected file keeps the task incomplete when the model stops after the examples',
    {skip:process.platform !== 'darwin' || process.env.NEXO_WORKFLOW_VERIFY_SANDBOX !== '1',timeout:30000}, async t => {
    const {h,dataRoot} = await open(t);
    const chat = await h.createSession();
    const file = path.join(dataRoot,'selected.csv');
    await fs.writeFile(file,'value\n123\n');
    const {references:[selected]} = await h.attachWorkflowChatFiles({id:chat.id,paths:[file]});
    dialogue(() => tool('build_local_app',request), () => answer(JSON.stringify({implementation})),
        () => answer('已运行附件并得到结果。'));
    const result = await h.chat({id:chat.id,text:'帮我做一个 CSV 均值工具，依次运行选中的附件。',references:[selected.id]});
    assert.equal(result.agentRun.status,'incomplete',result.messages.at(-1).text);
    assert.ok(result.messages.some(message=>message.localApplication));
    assert(!result.messages.some(message=>message.marketResult));
});

test('application completion distinguishes real runs, example checks and explicit deferrals', () => {
    assert(requestsRun('做个工具，依次运行选中的附件。'));
    assert(requestsRun('Build a tool and run it on this file.'));
    assert(!requestsRun('做个工具，并提供运行环境说明。'));
    assert(!requestsRun('做个工具，不运行附件。'));
    assert(claimsFileRun('已运行选中的文件。'));
    assert(claimsFileRun('I processed the attached file.'));
    assert(!claimsFileRun('I have not processed the attached file.'));
    assert(!claimsFileRun('样例已运行，附件待处理。'));
    assert(!claimsFileRun('样例已运行且附件待处理。'));
});

test('a new conversation topic or cancellation does not authorize a pending application', {timeout:15000}, async t => {
    const {h} = await open(t);
    for (const reply of ['换个话题，怎么写这段实验记录？','先暂停这个工具。']) {
        const chat = await h.createSession();
        dialogue(() => tool('build_local_app',request), () => answer(JSON.stringify({question:'要分析哪一列？'})));
        const waiting = await h.chat({id:chat.id,text:instruction});
        assert.ok(waiting.messages.at(-1).pendingApplication);
        dialogue(body => {
            assert(!available(body,'build_local_app'));
            return answer('收到。');
        });
        const result = await h.chat({id:chat.id,text:reply});
        assert.equal(result.agentRun.status,'completed',result.messages.at(-1).text);
        assert(!result.messages.some(message => message.localApplication || message.marketResult));
    }
});

test('an instruction received during application authoring prevents the obsolete version from being made available',
    {timeout:15000}, async t => {
    const {h} = await open(t);
    const chat = await h.createSession();
    let enter, release;
    const entered = new Promise(resolve => {enter=resolve;});
    const authored = new Promise(resolve => {release=resolve;});
    dialogue(() => tool('build_local_app',request), () => {enter();return authored;}, body => {
        assert.equal(observation(body).superseded,true);
        assert(!available(body,'build_local_app'));
        return answer('已按补充指令停止创建。');
    });
    const running = h.chat({id:chat.id,text:instruction});
    await entered;
    assert.equal((await h.supplementChat({id:chat.id,text:'先不要创建工具，也不要运行。'})).accepted,true);
    release(answer(JSON.stringify({implementation})));
    const result = await running;
    assert.equal(result.agentRun.status,'completed',result.messages.at(-1).text);
    assert(!result.messages.some(message => message.toolDraft || message.localApplication || message.marketResult));
    assert.equal((await h.marketWorkflows()).items.length,0);
});

test('read-only, Store and regular analysis do not expose authoring, and confirmation gates authoring before code is requested',
    {timeout:15000}, async t => {
    let showApproval;
    const {h} = await open(t,false,(event,data)=>{if(event==='studio:approval'&&data.approval)showApproval?.(data.approval);});
    const chat = await h.createSession();
    const unavailable = body => {
        assert(!available(body,'build_local_app'));
        return answer('当前没有创建应用。');
    };
    dialogue(unavailable);
    assert.equal((await h.chat({id:chat.id,text:'查看当前数据。不要创建应用。'})).agentRun.status,'completed');
    await h.agentPermission({id:chat.id,mode:'read_only'});
    dialogue(unavailable);
    assert.equal((await h.chat({id:chat.id,text:instruction})).agentRun.status,'completed');
    const store = await open(t,true);
    const other = await store.h.createSession();
    dialogue(unavailable);
    assert.equal((await store.h.chat({id:other.id,text:instruction})).agentRun.status,'completed');
    assert.equal(store.h._buildLocalApplication,undefined);

    await h.agentPermission({id:chat.id,mode:'confirm'});
    dialogue(() => tool('build_local_app',request));
    const pending = new Promise(resolve => {showApproval=resolve;});
    const running = h.chat({id:chat.id,text:instruction});
    const approval = await pending;
    assert.equal(approval.tool,'build_local_app');
    await h.agentApproval({id:chat.id,runId:approval.runId,requestId:approval.id,decision:'deny'});
    assert.equal((await running).agentRun.status,'denied');
    assert.equal((await h.marketWorkflows()).items.length,0);
});

test('repeated file analysis learns a scoped verified method and a fresh file runs offline after restart',
    {skip:process.platform!=='darwin'||process.env.NEXO_WORKFLOW_VERIFY_SANDBOX!=='1',timeout:90000},async t=>{
    const fixture=await open(t);
    const task='请分析附件的 value 列并返回算术均值';
    async function send(n,prepare){
        const h=fixture.h,{id}=await h.createSession();
        const name='sample-'+n+'.csv';
        const {references:[file]}=await h.attachWorkflowChatFiles({id,files:[{name,base64:Buffer.from('value\n'+n+'\n'+(n+4)+'\n').toString('base64')}]});
        prepare?.(file);
        const session=await h.chat({id,text:task,references:[file.id]});
        assert.equal(session.agentRun.status,'completed',session.messages.map(m=>m.text).join('\n'));
        return session;
    }
    for(const n of [1,2]){
        const s=await send(n,file=>dialogue(
            ()=>tool('import_file',{rootId:file.id,path:file.filename}),
            body=>tool('inspect_data',{datasetId:observation(body).dataset.id}),
            ()=>answer('已核对附件，均值为 '+(n+2))));
        assert(s.messages.some(m=>m.tool==='inspect_data'&&m.status==='completed'));
    }
    const third=await send(3,file=>dialogue(
        body=>{assert(available(body,'build_local_app'));return tool('build_local_app',request);},
        ()=>answer(JSON.stringify({implementation})),
        body=>tool('run_installed_agent',{agentDigest:observation(body).capability.ref.digest,files:[{port:'file',id:file.id}],parameters:{}}),
        ()=>answer('样例和当前数据均已验证。')));
    assert.equal(third.messages.find(m=>m.marketResult).marketResult.preview.mean,5);
    assert.equal(third.agentRun.toolLearning,undefined);
    respond=()=>assert.fail('draft verification is local');
    const check=await fixture.h.chat({id:third.id,text:'测试工具草稿'});
    assert.equal(check.id,third.id);
    assert.match(check.messages.at(-1).text,/样例通过 1 \/ 1/);
    const info=check.messages.at(-1).toolDraft;
    assert.equal(info.id,third.messages.find(m=>m.toolDraft).toolDraft.id);
    await fixture.reopen();
    await fixture.h.settingsSave({networkMode:'offline'});
    respond=()=>assert.fail('a matching local method must not call the provider');
    const final=await send(18);
    assert.equal(final.agentRun.learnedTool,true);
    assert.equal(final.agentRun.modelRequests,undefined);
    assert.equal(final.messages.at(-1).marketResult.preview.mean,20);
});

test('a corrected lesson reaches a new relevant model request after a restart, never an unrelated one',async t=>{
    const fixture=await open(t);
    const {id}=await fixture.h.createSession();
    respond=()=>answer('已核对本步。');
    for(const text of ['我教你处理阻抗谱，先读表头','第二步选实部和虚部','不对，第二步选实部和负虚部','最后检查频率顺序']){
        const s=await fixture.h.chat({id,text});
        assert(!s.messages.at(-1).error,s.messages.at(-1).text);
    }
    const accepted=await fixture.h.chat({id,text:'记住这个流程'});
    assert.match(accepted.messages.at(-1).text,/已记住/);
    await fixture.reopen();
    for(const [text,shouldRecall] of [['请处理新的阻抗谱文件',true],['检查晶体结构',false]]){
        const next=await fixture.h.createSession();
        let workspace;
        respond=body=>{
            workspace=JSON.parse(body.messages.find(m=>m.role==='user').content).workspace;
            return answer('已收到。');
        };
        const result=await fixture.h.chat({id:next.id,text});
        assert(workspace,result.messages.at(-1).text);
        if(shouldRecall){
            assert.match(workspace.taught_methods[0].steps,/负虚部/);
            assert.doesNotMatch(workspace.taught_methods[0].steps,/选实部和虚部/);
        }else assert.equal(workspace.taught_methods,undefined);
    }
});
