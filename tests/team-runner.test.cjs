'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {setImmediate:tick, setTimeout:sleep} = require('node:timers/promises');
const {normalizeTeamConfig, runTeam} = require('../app/agent/team-runner.cjs');

const commanderModel = 'gpt-6.1-terra';
const makeNode = (id, dependsOn = [], extra = {}) => ({id, name:id, instructions:'研究职责 ' + id,
    model:'deepseek-flash', dependsOn, ...extra});
const config = (...nodes) => ({enabled:true, commanderModel, nodes});
const plan = nodes => JSON.stringify({nodes:nodes.map(({id,dependsOn}) => ({id, assignment:'分工 ' + id, dependsOn}))});
const callbacks = nodes => ({
    callCommander:async ({phase}) => phase === 'plan' ? plan(nodes) : '已完成',
    runWorker:async ({node}) => '结果 ' + node.id,
});

test('team reads overlap, a queued write drains them, and a later read waits for that write', {timeout:7000}, async()=>{
    const {executeTeam}=require('../app/agent/team-chat.cjs');
    const nodes=['left','right','writer','late'].map(id=>makeNode(id));
    const began=Promise.withResolvers(),writeCall=Promise.withResolvers(),writeStarted=Promise.withResolvers();
    const lateCall=Promise.withResolvers(),finishReads=Promise.withResolvers(),finishWrite=Promise.withResolvers();
    const starts=[],ends=[];
    const answer=content=>({choices:[{finish_reason:'stop',message:{content}}]});
    const run=executeTeam({
        config:config(...nodes),runId:'barrier',task:'核对两份资料，保存后回读。',signal:AbortSignal.timeout(5000),
        checkModel:()=>{},reasoningEffort:'none',recent:[],instructionContext:'',initialImages:[],
        getContext:()=>({datasets:[],figures:[]}),marketContext:async()=>({capabilities:[],files:[]}),
        availableTools:tools=>tools,onToolStep:async()=>{},onUpdate:async()=>{},
        receiveSupplements:async()=>[],validateFinal:()=>null,
        request:async(model,body)=>{
            if(model===commanderModel)return answer(body.response_format?plan(nodes):'已核对。');
            if(body.messages.some(row=>row.role==='tool'))return answer('已完成本节点。');
            const id=body.messages.find(row=>row.role==='user').content.match(/You are the worker (\w+)\./)[1];
            if(id==='writer'){await began.promise;writeCall.resolve();}
            if(id==='late'){await writeStarted.promise;lateCall.resolve();}
            const name=id==='writer'?'import_file':'read_file';
            return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id,type:'function',function:{name,
                arguments:JSON.stringify({rootId:'fixture',path:id+'.csv'})}}]}}]};
        },
        execute:async(tool,args)=>{
            const id=args.path.split('.')[0];starts.push(id);
            if(id==='left'||id==='right'){
                if(starts.includes('left')&&starts.includes('right'))began.resolve();
                await finishReads.promise;
            }else if(id==='writer'){assert.equal(ends.length,2);writeStarted.resolve();await finishWrite.promise;}
            else assert(ends.includes('writer'));
            ends.push(id);return {completed:true};
        }
    });
    try{
        await writeCall.promise;await tick();
        assert.deepEqual(new Set(starts),new Set(['left','right']));
        finishReads.resolve();await lateCall.promise;await tick();
        assert.equal(starts.includes('late'),false);
    }finally{finishReads.resolve();finishWrite.resolve();}
    assert.equal((await run).state.status,'completed');
    assert.deepEqual(ends.slice(-2),['writer','late']);
});

test('only supported team graphs can run and explicit disabled configurations survive round trips', () => {
    assert.deepEqual(normalizeTeamConfig(), {enabled:false,commanderModel:'',nodes:[]});
    const disabled = {...config(makeNode('first')), enabled:false};
    assert.deepEqual(normalizeTeamConfig(disabled), disabled);
    const chatGPT = 'chatgpt:account-model';
    assert.equal(normalizeTeamConfig({...config(makeNode('one',[],{model:chatGPT})),commanderModel:chatGPT}).commanderModel,chatGPT);
    assert.throws(() => normalizeTeamConfig(config()), /节点/);
    assert.throws(() => normalizeTeamConfig(config(makeNode('one'),makeNode('one'))), /重复/);
    assert.throws(() => normalizeTeamConfig(config(makeNode('one',['two']))), /找不到/);
    assert.throws(() => normalizeTeamConfig(config(makeNode('one',['two']),makeNode('two',['one']))), /循环/);
    assert.throws(() => normalizeTeamConfig(config(makeNode('one',[],{model:'arbitrary-provider'}))), /模型/);
});

test('commander dispatches parallel workers on pinned models and synthesizes the recorded handoffs', async () => {
    const nodes = [makeNode('verify',['read'],{model:'qwen3.8-max'}),makeNode('read'),
        makeNode('measure',[],{model:'kimi-k2.6',toolId:'nexo/neware-review'})];
    const events = [], stages = [], snapshots = [];
    let started;
    const bothStarted = new Promise(resolve => {started = resolve;});
    let active = 0, writing = false;
    const result = await runTeam({
        runId:'team-test', config:config(...nodes), instruction:'复核循环数据和原始论文',
        onUpdate:async state => {
            assert.equal(writing,false);
            writing = true;
            await tick();
            snapshots.push(structuredClone(state));
            state.nodes.length = 0;
            writing = false;
        },
        callCommander:async ({phase,model,messages}) => {
            assert.equal(model,commanderModel);
            stages.push(phase);
            if (phase === 'plan') return JSON.stringify({nodes:[
                {id:'verify',assignment:'核对来源',dependsOn:['measure']},
                {id:'read',assignment:'查论文页码'}, {id:'measure',assignment:'计算保持率'},
            ]});
            const {results} = JSON.parse(messages[1].content);
            assert.equal(results.find(r => r.id === 'verify').output,'复核完毕 [L1]');
            return '实验结果与文献条件有差异 [L1]';
        },
        runWorker:async ({node,model,inputs,assignment,onStep,signal}) => {
            assert.equal(model,nodes.find(n=>n.id===node.id).model);
            signal.throwIfAborted();
            events.push(node.id);
            if (node.id === 'verify') {
                assert.deepEqual(inputs.map(i=>i.output),['第 2 页 [L1]','实测 80%']);
                assert.equal(assignment,'核对来源');
                return '复核完毕 [L1]';
            }
            if (++active === 2) started();
            await bothStarted;
            if (node.id === 'read') return '第 2 页 [L1]';
            assert.equal(node.toolId,'nexo/neware-review');
            await onStep({tool:'run_installed_agent',step:1,status:'completed',summary:'解析循环文件'});
            return '实测 80%';
        },
    });
    assert.deepEqual(stages,['plan','synthesis']);
    assert.deepEqual(events,['read','measure','verify']);
    assert.equal(result.state.status,'completed');
    assert.equal(result.state.id,'team-test');
    assert.equal(result.state.nodes[0].model,'qwen3.8-max');
    assert.deepEqual(result.state.nodes[0].configuredDependsOn,['read']);
    assert.deepEqual(result.state.nodes[0].dependsOn,['read','measure']);
    assert.equal(result.state.nodes[2].steps[0].summary,'解析循环文件');
    assert.equal(snapshots[0].phase,'planning');
    assert.deepEqual(snapshots.at(-1),result.state);
    assert.match(result.text,/\[L1\]/);
});

test('malformed or cyclic commander plans get one correction before any work runs', async () => {
    const nodes = [makeNode('read'),makeNode('verify',['read'])];
    let attempts = 0, workerCalls = 0;
    await assert.rejects(runTeam({config:config(...nodes),instruction:'compare',
        callCommander:async ({messages}) => {
            if (++attempts === 1) return 'not JSON';
            assert.match(messages.at(-1).content,/Validation/);
            return plan([makeNode('read',['verify']),makeNode('verify')]);
        },
        runWorker:async () => {workerCalls++;return 'should not run';},
    }), error => error.teamRun.status === 'failed' && /循环/.test(error.message));
    assert.equal(attempts,2);
    assert.equal(workerCalls,0);
});

test('failed upstream workers block only dependent nodes and preserve independent evidence', async () => {
    const nodes = [makeNode('end',['middle']),makeNode('middle',['missing']),makeNode('missing'),makeNode('ok')];
    const stages = [];
    await assert.rejects(runTeam({config:config(...nodes),instruction:'compare',
        callCommander:async ({phase}) => {stages.push(phase);return plan(nodes);},
        runWorker:async ({node}) => {
            if (node.id === 'missing') throw Error('未找到样品号');
            assert.equal(node.id,'ok');
            await tick();
            return '独立核验完成';
        },
    }), error => {
        const state = error.teamRun;
        assert.equal(state.status,'failed');
        assert.deepEqual(state.nodes.map(n=>n.status),['blocked','blocked','failed','completed']);
        assert.equal(state.nodes[3].output,'独立核验完成');
        assert.match(state.error,/未找到样品号/);
        return true;
    });
    assert.deepEqual(stages,['plan']);
});

test('cancellation stops waiting for an unresponsive worker, leaves evidence, and rejects late updates', async () => {
    const nodes = [makeNode('ok'),makeNode('hung',['ok']),makeNode('after',['hung'])];
    const control = new AbortController(), snapshots = [];
    let lateStep;
    const task = runTeam({config:config(...nodes),instruction:'test',signal:control.signal,
        ...callbacks(nodes),onUpdate:state=>snapshots.push(state),
        runWorker:async ({node,onStep}) => {
            if (node.id === 'ok') return '已保存的核验';
            assert.equal(node.id,'hung');
            lateStep = onStep;
            setImmediate(()=>control.abort(Error('用户停止')));
            return new Promise(()=>{});
        },
    });
    await assert.rejects(task, error => {
        assert.equal(error.teamRun.status,'cancelled');
        assert.deepEqual(error.teamRun.nodes.map(n=>n.status),['completed','cancelled','cancelled']);
        return true;
    });
    await assert.rejects(lateStep({tool:'late',status:'completed'}),/用户停止/);
    assert.equal(snapshots.at(-1).status,'cancelled');
    assert.deepEqual(snapshots.at(-1).nodes[1].steps,[]);
});

test('a deadline in planning finalizes the run without dispatching workers',async () => {
    const nodes = [makeNode('one')];
    await assert.rejects(runTeam({config:config(...nodes),instruction:'test',timeoutMs:10,
        callCommander:async()=>{await sleep(40);return plan(nodes);},
        runWorker:async()=>assert.fail('dispatched after deadline'),
    }),error => error.teamRun.status==='failed' && /时限/.test(error.message));
});

test('a failed save aborts dispatch and attempts to persist the terminal state',async () => {
    const nodes = [makeNode('one')];
    const seen = [];
    let writes = 0;
    await assert.rejects(runTeam({config:config(...nodes),instruction:'test',...callbacks(nodes),
        runWorker:async()=>assert.fail('executed after failed save'),
        onUpdate:state=>{seen.push(state.status);if(++writes===3)throw Error('存储失败');},
    }),error=>error.teamRun.status==='failed' && /存储失败/.test(error.message));
    assert.equal(seen.at(-1),'failed');
});
