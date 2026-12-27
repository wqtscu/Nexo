'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {runWorker} = require('../app/runtime/worker-client.cjs');

const moduleFile = require.resolve('../app/runtime/windows-isolate.cjs');
const gate = fs.readFileSync(moduleFile,'utf8');
const binary = Buffer.from('non-executable identity used by simulated bridge tests');
const checksum = createHash('sha256').update(binary).digest('hex');
const proof = {appContainer:true, isolated:true, pandas:true, arithmetic:true};
const job = {source:'def run(inputs): return inputs',requires:[],inputs:{title:'中文'}};

// Load the shipped JS with an inert file and worker boundary. No application
// hooks, environment switches or path overrides are added for testing.
function fakeBridge({bound=true,missing=false,symlink=false,prepare=()=>true,handle}={}) {
    const calls=[];
    const state={bytes:binary};
    const mocks = {
        'node:fs/promises': {
            lstat:async()=>{
                if (missing) throw Object.assign(Error('Missing'),{code:'ENOENT'});
                return {isFile:()=>true,isSymbolicLink:()=>symlink,size:state.bytes.length};
            },
            readFile:async()=>state.bytes
        },
        './worker-client.cjs': {
            prepareWorker(request,signal,maxInputBytes,inputError) {
                const payload=request===undefined ? undefined : JSON.parse(JSON.stringify(request));
                return async (plan,options)=>{
                    const call={plan,payload,signal,options,maxInputBytes,inputError};
                    calls.push(call);
                    if (plan.args[0]==='--prepare-runtime') return prepare(call);
                    if (handle) return handle(call);
                    return plan.args.length ? proof : payload.inputs;
                };
            }
        }
    };
    const env={SYSTEMROOT:'C:/Windows',WINDIR:'C:/Windows',LOCALAPPDATA:'C:/local',USERPROFILE:'C:/user',
        TEMP:'C:/temp',TMP:'C:/temp',VOLTF_PYTHON:'other.exe',OPENAI_API_KEY:'example',
        NEXO_MODEL_API_KEY:'example',NODE_OPTIONS:'private',PATH:'user-path'};
    const context={process:{platform:'win32',env},Buffer,AbortController,module:{exports:{}},
        __dirname:path.dirname(moduleFile),require:id=>mocks[id]||require(id)};
    vm.runInNewContext(bound ? gate.replace(/const isolationSHA256 = '[^']+';/,
        "const isolationSHA256 = '"+checksum+"';") : gate.replace(/const isolationSHA256 = '[^']+';/,
        "const isolationSHA256 = 'UNBOUND_NEXO_ISOLATE';"),context);
    return {state,calls,...context.module.exports};
}

test('missing, unbound, linked or changed helpers never get a request', async()=>{
    for (const opts of [{missing:true},{bound:false},{symlink:true},{}]) {
        const runtime=fakeBridge(opts);
        if (!Object.keys(opts).length) runtime.state.bytes=Buffer.from('changed release');
        await assert.rejects(runtime.runIsolatedOperator(job),/未执行/);
        assert.equal(runtime.calls.length,0);
    }
});

test('only strict proof authorizes jobs, with no failed-test cache or interpreter fallback',async()=>{
    for(const key of Object.keys(proof)) {
        const runtime=fakeBridge({handle:()=>({...proof,[key]:1})});
        for(let attempt=0;attempt<2;attempt++)await assert.rejects(runtime.runIsolatedOperator(job),/自检失败/);
        assert.deepEqual(runtime.calls.map(c=>c.plan.args[0]),['--prepare-runtime','--self-test','--prepare-runtime','--self-test']);
        assert(runtime.calls.every(call=>call.payload===undefined));
    }
    const rejected=fakeBridge({handle:()=>{throw Error('AppContainer unavailable');}});
    await assert.rejects(rejected.runIsolatedOperator(job),/自检失败.*AppContainer unavailable/);
    assert.equal(rejected.calls.length,2);
});

test('a successful probe is shared and sends only JSON data to the fixed program',async()=>{
    const runtime=fakeBridge();
    const request={...job,args:['--self-test'],command:'other.exe',env:{INJECTED:'yes'},cwd:'C:/other'};
    await Promise.all([runtime.runIsolatedOperator(request),runtime.runIsolatedOperator(job)]);
    await runtime.runIsolatedOperator(job);
    assert.equal(runtime.calls.length,5);
    const [setup,probe,...jobs]=runtime.calls;
    assert.deepEqual([...setup.plan.args],['--prepare-runtime']);
    assert.equal(setup.options.timeoutMs,8*60*1000);
    assert.equal(setup.options.maxOutputBytes,65536);
    assert.equal(setup.payload,undefined);
    assert.deepEqual([...probe.plan.args],['--self-test']);
    assert.equal(probe.options.timeoutMs,180000);
    assert.equal(probe.options.maxOutputBytes,65536);
    assert.equal(probe.payload,undefined);
    for(const call of runtime.calls){
        assert.equal(call.plan.command,path.resolve(__dirname,'../Nexo.Isolate.exe'));
        assert.equal(call.plan.options.shell,false);
        assert.equal(call.options.waitForExitOnStop,true);
        assert.equal(call.options.strictReply,true);
        assert.deepEqual(Object.keys(call.plan.options.env).sort(),
            ['LOCALAPPDATA','SYSTEMROOT','TEMP','TMP','USERPROFILE','WINDIR']);
    }
    for(const call of jobs) {
        assert.equal(call.plan.args.length,0);
        assert.equal(call.maxInputBytes,28*1024**2);
        assert.match(call.inputError,/28 MiB/);
        assert.equal(call.options.timeoutMs,65000);
        assert.equal(call.options.maxOutputBytes,28*1024**2);
        assert.deepEqual(Object.keys(call.payload).sort(),['inputs','requires','source']);
        assert.deepEqual(call.payload.inputs,job.inputs);
    }
    runtime.state.bytes=Buffer.from('different bytes after prior check');
    await assert.rejects(runtime.runIsolatedOperator(job),/未执行/);
    assert.equal(runtime.calls.length,5);
});

test('an isolated job snapshots its inputs and dependency pins once before cold setup',async()=>{
    let encodings=0;
    const inputs={title:'初始 🧪',toJSON(){encodings++;return {title:this.title};}};
    const requires=['pandas==3.1.0'];
    const runtime=fakeBridge({prepare:()=>{
        inputs.title='changed during setup';
        requires[0]='other==1';
        return true;
    }});
    const result=await runtime.runIsolatedOperator({...job,inputs,requires});
    assert.equal(encodings,1);
    assert.deepEqual(result,{title:'初始 🧪'});
    assert.deepEqual(runtime.calls[2].payload.requires,['pandas==3.1.0']);
});

test('a failed or cancelled preparation never starts a probe or a workload',async()=>{
    for (const prepare of [()=>false,()=>{throw Error('setup deadline');}]) {
        const runtime=fakeBridge({prepare});
        await assert.rejects(runtime.runIsolatedOperator(job),/自检失败/);
        assert.equal(runtime.calls.length,1);
        assert.equal(runtime.calls[0].payload,undefined);
    }
    const controller=new AbortController();
    const runtime=fakeBridge({prepare:()=>{controller.abort();return true;}});
    await assert.rejects(runtime.runIsolatedOperator({...job,signal:controller.signal}),{name:'AbortError'});
    assert.equal(runtime.calls.length,1);
});

test('a helper change during the first check is detected before source transfer',async()=>{
    const runtime=fakeBridge({handle:()=>{runtime.state.bytes=Buffer.from('different');return proof;}});
    await assert.rejects(runtime.runIsolatedOperator(job),/未执行/);
    assert.equal(runtime.calls.length,2);
});

test('cancelling one queued job preserves the shared probe, cancelling all stops it',async()=>{
    let done;
    const runtime=fakeBridge({handle:call=>call.plan.args.length ? new Promise(resolve=>{done=resolve;}) : 42});
    const a=new AbortController(), b=new AbortController();
    const first=runtime.runIsolatedOperator({...job,signal:a.signal});
    const second=runtime.runIsolatedOperator({...job,signal:b.signal});
    await new Promise(resolve=>setImmediate(resolve));
    a.abort();
    await assert.rejects(first,{name:'AbortError'});
    assert(!runtime.calls[1].signal.aborted);
    done(proof);
    assert.equal(await second,42);
    assert.equal(runtime.calls.length,3);

    const stopped=fakeBridge({handle:call=>new Promise((resolve,reject)=>{
        call.signal.addEventListener('abort',()=>reject(call.signal.reason),{once:true});
    })});
    const c=new AbortController();
    const waiting=stopped.runIsolatedOperator({...job,signal:c.signal});
    await new Promise(resolve=>setImmediate(resolve));
    c.abort();
    await assert.rejects(waiting,{name:'AbortError'});
    assert(stopped.calls[1].signal.aborted);
    assert.equal(stopped.calls.length,2);
});

test('active job cancellation reaches the worker. Its failure is never retried in Python',async()=>{
    const runtime=fakeBridge({handle:call=>call.plan.args.length ? proof : new Promise((resolve,reject)=>{
        call.signal.addEventListener('abort',()=>reject(call.signal.reason),{once:true});
    })});
    const controller=new AbortController();
    const started=runtime.runIsolatedOperator({...job,signal:controller.signal});
    await new Promise(resolve=>setImmediate(resolve));
    controller.abort();
    await assert.rejects(started,{name:'AbortError'});
    assert.equal(runtime.calls.length,3);
    assert(runtime.calls[2].signal.aborted);
    await assert.rejects(runtime.runIsolatedOperator({...job,source:'x'.repeat(96*1024+1)}),/无效/);
    assert.equal(runtime.calls.length,3);
});

test('the isolation channel refuses a truthy non-boolean result marker and invalid JSON',async()=>{
    for(const output of ['{"ok":"false","result":42}', '{"ok":true}', 'not-json']){
        const plan={command:process.execPath,args:['-e','process.stdin.resume();process.stdout.write('+JSON.stringify(output)+')'],
            options:{shell:false,stdio:['pipe','pipe','pipe']}};
        await assert.rejects(runWorker(plan,undefined,undefined,{strictReply:true,timeoutMs:5000}),/隔离进程异常/);
    }
});

test('cold isolation preparation preserves the remaining multi-step execution budget',async()=>{
    const file=require.resolve('../app/workflows/execute.cjs');
    const req=require('node:module').createRequire(file);
    const timers=[];
    let now=0,preparations=0;
    const context={__dirname:path.dirname(file),module:{exports:{}},process:{platform:'win32'},
        DOMException,structuredClone,Buffer,AbortSignal:{any:AbortSignal.any.bind(AbortSignal),timeout:ms=>{
            const timer=new AbortController();
            timers.push({ms,timer});
            return timer.signal;
        }},require:id=>id==='node:perf_hooks'?{performance:{now:()=>now}}:req(id)};
    vm.runInNewContext(fs.readFileSync(file,'utf8'),context);
    const ports={n:{type:'number'}};
    const nodes=['fixed','first','second'].map((id,i,ids)=>({id,inputs:ports,outputs:ports,
        bind:{n:{from:(i?ids[i-1]:'inputs')+'.n'}},python:{source:id}}));
    const workflow={id:'qa/clock',version:'1.0.0',inputs:ports,nodes,outputs:{n:{schema:ports.n,bind:{from:'second.n'}}}};
    const caller=new AbortController();
    const executePython=async({source,inputs,signal},beforeIsolatedStep)=>{
        if(source==='fixed') now+=20000;
        else {
            signal=await beforeIsolatedStep(async cancellation=>{
                assert.equal(cancellation,caller.signal);
                preparations++;
                now+=335000;
                timers[0].timer.abort();
            });
            signal.throwIfAborted();
        }
        return inputs;
    };
    const run=await context.module.exports.execute(workflow,{n:42},{executePython,signal:caller.signal});
    assert.equal(run.outputs.n,42);
    assert.equal(preparations,1);
    assert.deepEqual(timers.map(t=>t.ms),[300000,280000]);
});

test('an edited node is routed to the gate and cannot invoke the fixed runner or a workflow-selected interpreter',async()=>{
    const file=require.resolve('../app/runtime/windows-workflows.cjs');
    const req=require('node:module').createRequire(file);
    const calls=[];
    let prepared=0;
    const fixed=require('../app/runtime/windows-operators.json');
    const entry=Object.values(fixed)[0];
    const context={__dirname:path.dirname(file),Buffer,module:{exports:{}},
        process:{platform:'win32',env:{VOLTF_PYTHON:'C:/arbitrary.exe'}},
        require:id=>{
            if(id==='./windows-isolate.cjs') return {
                isolationSHA256:'mock', checkWindowsIsolation:async()=>{prepared++;},
                runIsolatedOperator:async request=>{calls.push(request);throw Error('isolation unavailable');}
            };
            if(id==='./platform.cjs') return {resolveRuntimePaths:()=>({}),resolvePython:()=>assert.fail('Unexpected direct Python')};
            if(id==='./worker-client.cjs') return {prepareWorker:()=>assert.fail('Unexpected fixed runner')};
            return req(id);
        }};
    vm.runInNewContext(fs.readFileSync(file,'utf8'),context);
    const create=context.module.exports.createWindowsExecutor;
    const edited={...entry,source:entry.source+'\n# new version',inputs:{file:'test'},command:'other.exe',extraFlag:true};
    await assert.rejects(create({})(edited),/isolation unavailable/);
    await assert.rejects(create({})({...entry,requires:['changed==1']}),/isolation unavailable/);
    const bounded=new AbortController().signal;
    const beforeIsolatedStep=async prepare=>{await prepare();return bounded;};
    await assert.rejects(create({bundledOnly:true})(edited,beforeIsolatedStep),/未执行/);
    await assert.rejects(create({})(edited,beforeIsolatedStep),/isolation unavailable/);
    assert.equal(prepared,1);
    assert.equal(calls.length,3);
    assert.equal(calls[2].signal,bounded);
    assert.deepEqual(Object.keys(calls[0]).sort(),['inputs','requires','signal','source']);
    assert.equal(calls[0].source,edited.source);
    assert.equal(calls[0].inputs,edited.inputs);
});
