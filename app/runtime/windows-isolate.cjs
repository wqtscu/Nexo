'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {runWorker} = require('./worker-client.cjs');

// windows/package.py binds this to the actual release binary before archiving.
// No editable workflow, command-line switch, environment or catalog selects it.
const isolationSHA256 = 'UNBOUND_NEXO_ISOLATE';
const root = path.resolve(__dirname, '..', '..');
const helper = path.join(root, 'Nexo.Isolate.exe');
const maxBytes = 28 * 1024 ** 2;
const setupTimeoutMs = 8 * 60 * 1000;
const pinError = 'Windows 隔离程序与发布版本不一致，未执行计算。请重新解压完整开发包。';

async function verifyBinary() {
    if (process.platform !== 'win32') throw Error('当前环境无法使用 Windows 隔离程序，未执行计算。');
    let info;
    try {
        info = await fs.lstat(helper);
    } catch (error) {
        if (error.code === 'ENOENT') throw Error('缺少 Nexo.Isolate.exe，未执行计算。已审核的内置工具仍可使用。');
        throw Error('无法读取 Windows 隔离程序，未执行计算。请检查安装目录权限。');
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > 64 * 1024 ** 2 ||
            !/^[a-f0-9]{64}$/.test(isolationSHA256)) throw Error(pinError);
    const bytes = await fs.readFile(helper);
    if (createHash('sha256').update(bytes).digest('hex') !== isolationSHA256) throw Error(pinError);
}

function launch(args, request, signal, timeoutMs) {
    const env = {};
    for (const key of ['SYSTEMROOT','WINDIR','LOCALAPPDATA','USERPROFILE','TEMP','TMP']) {
        if (process.env[key]) env[key] = process.env[key];
    }
    return runWorker({
        command:helper, args,
        options:{cwd:root, shell:false, env, stdio:['pipe','pipe','pipe']}
    }, request, signal, {
        timeoutMs, maxOutputBytes:request === undefined ? 65536 : maxBytes,
        waitForExitOnStop:true, strictReply:true
    });
}

async function probe(signal) {
    // Preparing the pinned files accepts no workload and cannot authorize one.
    if (await launch(['--prepare-runtime'], undefined, signal, setupTimeoutMs) !== true) {
        throw Error('隔离运行库准备失败');
    }
    signal.throwIfAborted();
    await verifyBinary();
    signal.throwIfAborted();
    return launch(['--self-test'], undefined, signal, 180000);
}

let passed = false;
let pending;
function beginProbe() {
    const state = {controller:new AbortController(), clients:0};
    // Attach the first client's abort listener before starting the shared setup.
    state.done = Promise.resolve().then(() => probe(state.controller.signal)).then(proof => {
        if (!proof || ['appContainer','isolated','arithmetic','pandas'].some(k => proof[k] !== true)) {
            throw Error('AppContainer、计算或依赖验证未全部通过');
        }
        if (!state.controller.signal.aborted) passed = true;
    }).catch(error => {
        throw Error('Windows 隔离自检失败，未执行计算。内置工具仍可用。' + error.message.slice(0,300));
    }).finally(() => {
        if (pending === state) pending = undefined;
    });
    return state;
}

async function checkWindowsIsolation(signal) {
    signal?.throwIfAborted();
    await verifyBinary();
    signal?.throwIfAborted();
    if (passed) return;
    // The cold cache is shared. Cancelling one client does not interrupt others.
    const state = pending ??= beginProbe();
    state.clients++;
    let cancel;
    try {
        if (!signal) return await state.done;
        const stopped = new Promise((_, reject) => {
            cancel = () => reject(signal.reason);
            signal.addEventListener('abort', cancel, {once:true});
        });
        await Promise.race([state.done, stopped]);
    } finally {
        if (cancel) signal.removeEventListener('abort', cancel);
        if (--state.clients === 0 && pending === state) {
            pending = undefined;
            state.controller.abort();
        }
    }
}

async function runIsolatedOperator({source, inputs, requires = [], signal}) {
    signal?.throwIfAborted();
    if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > 96 * 1024 ||
            !Array.isArray(requires) || !requires.every(name => typeof name === 'string')) {
        throw Error('无效的计算节点，未执行计算。');
    }
    const request = {source, inputs, requires};
    if (Buffer.byteLength(JSON.stringify(request)) > maxBytes) throw Error('单次工作流输入超过 28 MiB');
    await checkWindowsIsolation(signal);
    // Recheck after the initial potentially long inspection, before handing over source.
    await verifyBinary();
    signal?.throwIfAborted();
    return launch([], request, signal, 65000);
}

module.exports = {isolationSHA256, setupTimeoutMs, checkWindowsIsolation, runIsolatedOperator};
