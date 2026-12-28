'use strict';

const fs = require('node:fs/promises');
const {spawn} = require('node:child_process');
const {randomBytes, createHmac} = require('node:crypto');
const {createInterface} = require('node:readline');
const path = require('node:path');
const {limits, requireThat, refOf, outputSchemas} = require('./contract.cjs');
const windows = process.platform === 'win32';

function companionEnvironment(python, job) {
    const ui = {GRADIO_TEMP_DIR:job, GRADIO_ANALYTICS_ENABLED:'False', NO_PROXY:'127.0.0.1,localhost'};
    if (!windows) return {PATH:'/usr/bin:/bin', LANG:'en_US.UTF-8', TMPDIR:job, ...ui};
    const {windowsEnvironment} = require('../runtime/platform.cjs');
    // The adapter still uses the release's scientific worker and AppContainer.
    // Never give the UI the host's model settings or workflow interpreter overrides.
    return {...windowsEnvironment(python, process.env, job), ...ui, APPDATA:job,
        HF_HUB_OFFLINE:'1', OPENBLAS_NUM_THREADS:'1', OMP_NUM_THREADS:'1'};
}

const defaultLabels = new Map([
    // Bare names such as "image" can resolve to Gradio translation namespaces.
    ['image', '图像'], ['regions', '区域'], ['areas', '面积'], ['file', '文件'],
    ['summary', '分析结果'], ['overlay', '原图与候选点'], ['coordinates', '坐标 CSV'], ['orientations', '取向 CSV'],
]);

function fieldLabel(key, schema) {
    return schema.description || defaultLabels.get(key) || key;
}

function labelledFields(schemas) {
    return Object.fromEntries(Object.entries(schemas).map(([key, schema]) => [key, {...schema, label: fieldLabel(key, schema)}]));
}

function applications({projectRoot, directory}) {
    let active;
    function stop(digest) {
        if (active && (!digest || active.digest === digest)) {
            const {child} = active;
            child.stdin.end();
            if (windows) {
                // Allow a clean shutdown first. A running adapter can otherwise keep
                // the server and its AppContainer alive after the preview is closed.
                const {terminateTree} = require('../runtime/windows-worker.cjs');
                const deadline = setTimeout(() => terminateTree(child), 5000);
                child.once('close', () => clearTimeout(deadline));
                deadline.unref();
            }
            active = undefined;
        }
        return {stopped:true};
    }
    async function start(workflow, draft, models) {
        requireThat(workflow.interface === 'gradio', '此工具没有配套 Gradio 应用');
        const ref = refOf(workflow);
        const key = draft ? `${draft.id}:${draft.revision}:${ref.digest}` : ref.digest;
        if (active?.key === key) return active.ready;
        stop();
        const python = process.env.NEXO_GRADIO_PYTHON || (windows
            ? path.join(process.env.LOCALAPPDATA || '', 'Nexo/runtimes/gradio-6.8.0/python.exe')
            : path.join(projectRoot,'work/gradio/bin/python'));
        const executable = await fs.stat(python).catch(()=>null);
        requireThat(path.isAbsolute(python) && executable?.isFile(), '请先准备配套应用运行环境（Python 3.11.8 和 Gradio 6.8.0）');
        const cache = path.join(directory,'application-cache');
        await fs.mkdir(cache,{recursive:true,mode:0o700});
        const job = await fs.mkdtemp(path.join(cache,'app-'));
        const password = randomBytes(32).toString('hex');
        const child = spawn(python,['-I','-B','-X','utf8',path.join(__dirname,'application.py')],{
            cwd:job,stdio:['pipe','pipe','pipe'],windowsHide:true,env:companionEnvironment(python,job),
        });
        const ready = new Promise((resolve,reject)=>{
            let detail='';
            const timer=setTimeout(()=>{
                child.stdin.end();child.kill();
                reject(Error('Gradio 应用启动超时'));
            },windows ? 60000 : 18000);
            child.stderr.on('data',chunk=>{detail=(detail+chunk).slice(-1500);});
            child.stdin.on('error',()=>{});
            child.on('error',error=>{clearTimeout(timer);reject(error);});
            child.once('close',()=>{
                clearTimeout(timer);
                if (active?.child===child) active=undefined;
                fs.rm(job,{recursive:true,force:true,maxRetries:5,retryDelay:200}).catch(()=>{});
                reject(Error(windows ? 'Gradio 应用未启动，请检查独立运行环境。' : 'Gradio 应用未启动。'+detail));
            });
            createInterface({input:child.stdout}).on('line',line=>{
                const port=Number(/^NEXO_APP ([0-9]+)$/u.exec(line)?.[1]);
                if (Number.isInteger(port) && port>0 && port<=65535) {
                    clearTimeout(timer);
                    resolve({url:'http://127.0.0.1:'+port,password,digest:ref.digest});
                }
            });
        });
        active={child,key,digest:ref.digest,ready};
        const initial = Object.fromEntries(Object.entries(workflow.examples?.[0]?.inputs || {}).filter(([port]) =>
            workflow.inputs[port]?.type !== 'file'));
        const inputs=labelledFields(workflow.inputs);
        for (const [port,file] of Object.entries(models?.files || {})) inputs[port].label+=' · '+file.name;
        child.stdin.write(JSON.stringify({ref,draft,directory,root:projectRoot,node:process.execPath,
            windowsProfile:windows ? {USERPROFILE:process.env.USERPROFILE, LOCALAPPDATA:process.env.LOCALAPPDATA} : undefined,
            title:workflow.title,description:workflow.description,inputs,configuredFiles:Object.keys(models?.files || {}),
            outputs:labelledFields(outputSchemas(workflow)),
            presentation:workflow.presentation, initial:{...initial,...models?.parameters}, maxFile:limits.file,password})+'\n');
        return ready;
    }
    async function launch(workflow, {browser = false, draft, models} = {}) {
        const {url,password,digest} = await start(workflow,draft,models);
        if (!browser) return {url,password,digest};
        const expires = Math.floor(Date.now()/1000) + 90;
        const ticket = expires+'.'+randomBytes(24).toString('hex');
        const signature = createHmac('sha256',password).update(ticket).digest('hex');
        return {url:url+'/nexo-open#'+ticket+'.'+signature};
    }
    return {launch,stop};
}

module.exports = {applications, fieldLabel};
