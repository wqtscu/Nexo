'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const {spawnSync} = require('node:child_process');
const {resolveRuntimePaths, resolvePython, windowsEnvironment} = require('../app/runtime/platform.cjs');
const {createWindowsExecutor} = require('../app/runtime/windows-workflows.cjs');
const {runWorker} = require('../app/runtime/worker-client.cjs');
const {terminateTree} = require('../app/runtime/windows-worker.cjs');
const {digest} = require('../app/workflows/contract.cjs');

const projectRoot = path.resolve(__dirname, '..');
const catalog = require('../app/runtime/windows-operators.json');
const region = Object.values(catalog).find(op => op.source.includes('Summarize bounding regions'));
const inputs = {image:{id:'样品',width:20,height:30,pixel_um:0.5},regions:[{id:'A',left:0,right:10,top:3,bottom:19}]};
const work = path.join(projectRoot, 'build', 'windows-runtime-tests');
async function isolated(t) {
    await fs.mkdir(work, {recursive:true});
    const directory = await fs.mkdtemp(path.join(work, '隔离 路径-'));
    t.after(() => fs.rm(directory, {force:true, recursive:true, maxRetries:5}));
    return directory;
}

test('Windows paths preserve spaced Unicode roots and do not inherit arbitrary environment values', () => {
    const paths = resolveRuntimePaths({projectRoot:'C:/Nexo 科研',platform:'win32'});
    assert.equal(paths.pythonDefault,'C:\\Nexo 科研\\runtime\\python\\python.exe');
    assert.equal(paths.pythonDevelopment,'C:\\Nexo 科研\\work\\.venv\\Scripts\\python.exe');
    assert.equal(paths.worker,'C:\\Nexo 科研\\backend\\worker.py');
    assert.throws(()=>resolveRuntimePaths({projectRoot:'/current-drive',platform:'win32'}),/绝对/);
    assert.throws(()=>resolveRuntimePaths({projectRoot:'C:relative',platform:'win32'}),/绝对/);
    const environment=windowsEnvironment(paths.pythonDefault,{SystemRoot:'C:\\Windows',TEMP:'D:\\Temp',PATH:'UNTRUSTED',API_KEY:'hidden'},'D:\\独立文件');
    assert.equal(environment.TMP, 'D:\\独立文件');
    assert.equal(environment.TEMP, environment.TMP);
    assert.equal(environment.API_KEY, undefined);
    assert.equal(environment.PATH, 'C:\\Nexo 科研\\runtime\\python;C:\\Windows\\System32;C:\\Windows');
});

test('release approves exact code and dependency pins, independently of display identity', async t => {
    assert.equal(Object.keys(catalog).length, 18);
    for (const [id, node] of Object.entries(catalog)) assert.equal(digest(node), id);
    const directory = await isolated(t);
    const execute = createWindowsExecutor({projectRoot, directory, bundledOnly:true});
    const mimic = {id:'nexo/image-region-areas', title:'图像区域测量', ...region, inputs};
    await assert.rejects(execute({...mimic,source:region.source+'\n# changed'}), /未执行/);
    await assert.rejects(execute({...mimic,requires:['numpy==2.5.4']}), /未执行/);
    await assert.rejects(execute({...mimic,signal:AbortSignal.abort()}), {name:'AbortError'});
    assert.deepEqual(await fs.readdir(directory), []);
});

test('release worker runs packaged code and refuses modified manifests or input source', async t => {
    const directory = await isolated(t);
    const execute = createWindowsExecutor({projectRoot, directory});
    const python = await resolvePython({paths:resolveRuntimePaths({projectRoot})});
    assert.deepEqual(await execute({...region,inputs}),{areas:[{id:'A',image_id:'样品',area_um2:40}]});
    assert.deepEqual(await fs.readdir(path.join(directory,'jobs')),[]);
    const runner=path.join(directory,'windows-operator.py');
    const manifest=path.join(directory,'windows-operators.json');
    await fs.copyFile(path.join(projectRoot,'app/runtime/windows-operator.py'),runner);
    const call=request=>spawnSync(python,['-I','-X','utf8','-B','-S',runner],{
        cwd:directory, input:JSON.stringify(request), encoding:'utf8', windowsHide:true, timeout:15000
    });
    const request={operator:digest(region),inputs};
    await fs.writeFile(manifest,JSON.stringify(catalog));
    assert.equal(call(request).status,0);
    assert.match(JSON.parse(call({...request,source:'not accepted'}).stdout).error,/无效/);
    assert.match(JSON.parse(call({...request,operator:'0'.repeat(64)}).stdout).error,/未通过审核/);
    await fs.writeFile(manifest,JSON.stringify({...catalog, [digest(region)]:{...region,source:'# changed'}}));
    assert.match(JSON.parse(call(request).stdout).error,/发布版本不一致/);
});

test('worker cancellation and deadline wait for close', async () => {
    const plan={command:process.execPath,args:['-e','setInterval(()=>{}, 1000)'],options:{stdio:['pipe','pipe','pipe'],shell:false}};
    const controller=new AbortController();
    const running=runWorker(plan,{},controller.signal,{timeoutMs:5000,waitForExitOnStop:true});
    setTimeout(()=>controller.abort(),100);
    await assert.rejects(running,/取消/);
    await assert.rejects(runWorker(plan,{},undefined,{timeoutMs:150,waitForExitOnStop:true}),/超时/);
});

test('Windows process cleanup without a system directory terminates only the active child', () => {
    const calls=[];
    const child={pid:1,exitCode:null,signalCode:null,kill:signal=>calls.push(signal)};
    terminateTree(child,false,{});
    terminateTree({...child,exitCode:0},false,{});
    terminateTree({...child,pid:undefined},false,{});
    assert.deepEqual(calls,['SIGKILL']);
});
