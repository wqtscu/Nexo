'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {performance} = require('node:perf_hooks');
const {runWorker} = require('../runtime/worker-client.cjs');
const {resolvePython, resolveRuntimePaths} = require('../runtime/platform.cjs');
const {values, graph, outputSchemas, refOf, requireThat, own, sha256} = require('./contract.cjs');

const runnerFile = path.join(__dirname, 'runner.py');

function from(bind, valuesByNode) {
    if (own(bind, 'value')) return structuredClone(bind.value);
    const [node, port] = bind.from.split('.');
    return valuesByNode.get(node)[port];
}

function bindValues(bindings, valuesByNode) {
    return Object.fromEntries(Object.entries(bindings).map(([key, binding]) => [key, from(binding, valuesByNode)]));
}

function createPythonExecutor({projectRoot, directory, pythonCommand, configuredPython}) {
    // The Windows executor keeps reviewed operators separate from isolated jobs.
    if (process.platform === 'win32') {
        return require('../runtime/windows-workflows.cjs').createWindowsExecutor({projectRoot, directory});
    }
    const paths = resolveRuntimePaths({projectRoot});
    async function getInterpreter(usePackages) {
        const override = (usePackages && configuredPython?.()) || pythonCommand;
        return resolvePython({paths, env: override ? {VOLTF_PYTHON: override} : process.env});
    }
    async function executePython({source, requires = [], inputs, signal}) {
        requireThat(process.platform === 'darwin', '当前主机需要 macOS 隔离运行环境');
        signal?.throwIfAborted();
        // Resolve a linked runtime directory but keep the venv's Python entry
        // point. Dereferencing the executable as well would lose pyvenv.cfg.
        const configured = await getInterpreter(requires.length > 0);
        await require('../runtime/local-dependencies.cjs').prepare(paths,configured,requires,signal);
        const python = path.join(await fs.realpath(path.dirname(configured)),path.basename(configured));
        const realPython = await fs.realpath(python);
        const prefixes = [...new Set([realPython, python].map(file => path.dirname(path.dirname(file))))];
        const privateRoots = [await fs.realpath(os.homedir()), path.resolve(projectRoot || paths.coreRoot), path.resolve(directory), '/Users/Shared', '/System/Volumes'];
        requireThat(prefixes.every(prefix => prefix.startsWith('/') && prefix.split('/').filter(Boolean).length >= 2
            && privateRoots.every(root => root !== prefix && !root.startsWith(prefix + '/'))), '请选择应用自带的 Python 或独立的环境目录');
        const parent = path.join(directory, 'jobs');
        await fs.mkdir(parent, {recursive: true, mode: 0o700});
        const workspace = await fs.mkdtemp(path.join(await fs.realpath(parent), 'workflow-'));
        const cache = path.join(workspace, 'cache');
        try {
            await fs.mkdir(cache);
            const runner = path.join(workspace, 'runner.py');
            await fs.copyFile(runnerFile, runner);
            await fs.writeFile(path.join(workspace, 'step.py'), source, {mode: 0o400});
            const quote = value => JSON.stringify(value);
            const zoneinfo = await fs.realpath('/usr/share/zoneinfo').catch(() => '/usr/share/zoneinfo');
            const reads = [...prefixes, workspace, '/System/Library', '/usr/lib', '/usr/share', zoneinfo,
                '/dev/null', '/dev/random', '/dev/urandom', '/dev/fd', '/private/etc/localtime'];
            const profile = [
                '(version 1)', '(deny default)', '(import "dyld-support.sb")',
                '(allow sysctl-read)', '(allow file-read-metadata)', '(allow syscall*)',
                `(allow process-exec (literal ${quote(realPython)}) (literal ${quote(python)}))`,
                ...reads.map(location => `(allow file-read* (subpath ${quote(location)}))`),
                ...[...prefixes, '/System/Library', '/usr/lib'].map(location => `(allow file-map-executable (subpath ${quote(location)}))`),
                `(allow file-write* (subpath ${quote(cache)}))`,
                '(allow file-write* (literal "/dev/null"))',
            ].join('\n');
            const profilePath = path.join(workspace, 'sandbox.sb');
            await fs.writeFile(profilePath, profile, {mode: 0o400});
            const env = {PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', TMPDIR: cache, MPLBACKEND: 'Agg',
                MPLCONFIGDIR: cache, MPL_IGNORE_SYSTEM_FONTS: '1', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1'};
            const request = {inputs, requires};
            requireThat(Buffer.byteLength(JSON.stringify(request)) <= 28 * 1024 ** 2, '单次工作流输入超过 28 MiB');
            return await runWorker({command: '/usr/bin/sandbox-exec',
                args: ['-f', profilePath, python, '-I', '-B', '-X','pycache_prefix='+cache, ...(!requires.length ? ['-S'] : []), runner],
                options: {cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false}}, request, signal,
            {timeoutMs: requires.length ? 60000 : 25000, maxOutputBytes: 28 * 1024 ** 2, maxRssBytes: 700 * 1024 ** 2, waitForExitOnStop: true});
        } finally {
            await fs.rm(workspace, {recursive: true, force: true});
        }
    }
    executePython.environmentKey = async () => {
        const executables = await Promise.all([getInterpreter(false), getInterpreter(true)]);
        const runtimes = await Promise.all(executables.map(async file => {
            const info = await fs.stat(file);
            return [await fs.realpath(file), info.size, info.mtimeMs];
        }));
        const lock = await fs.readFile(path.join(paths.coreRoot, 'requirements-verified.txt')).catch(() => Buffer.alloc(0));
        return JSON.stringify([process.platform, process.arch, os.release(), os.cpus()[0]?.model, runtimes, sha256(lock)]);
    };
    return executePython;
}

async function execute(workflow, inputs, {resolve, executePython, signal, completed}) {
    const started = performance.now();
    const trace = [];
    const budgetMs = process.platform === 'win32' ? 300000 : 100000;
    function executionSignal(ms) {
        const deadline = AbortSignal.timeout(ms);
        return signal ? AbortSignal.any([signal, deadline]) : deadline;
    }
    let runSignal = executionSignal(budgetMs);
    let prepared = false;
    async function beforeIsolatedStep(prepare) {
        runSignal.throwIfAborted();
        if (!prepared) {
            // Only the native setup and fixed proof use their own clocks. Preserve
            // time spent on earlier workflow steps and always honor caller cancellation.
            const remaining = Math.ceil(budgetMs - (performance.now() - started));
            if (remaining <= 0) throw new DOMException('工作流执行超时', 'TimeoutError');
            await prepare(signal);
            signal?.throwIfAborted();
            runSignal = executionSignal(remaining);
            prepared = true;
        }
        return runSignal;
    }
    let steps = 0;
    async function run(current, currentInputs, scope = []) {
        runSignal.throwIfAborted();
        requireThat(scope.length < 12, '工作流引用层级超过运行限制');
        values(currentInputs, current.inputs, '工作流输入');
        const resolved = graph(current, resolve);
        const state = new Map([['inputs', currentInputs]]);
        for (const {node, child, inputPorts} of resolved.order) {
            runSignal.throwIfAborted();
            requireThat(++steps <= 96, '展开后的工作流超过 96 个步骤');
            const nodeScope = [...scope, node.id];
            const stepStart = performance.now();
            try {
                const stepInputs = bindValues(node.bind, state);
                values(stepInputs, inputPorts, `${node.id} 输入`);
                const result = child ? await run(child, stepInputs, nodeScope)
                    : await executePython({...node.python, inputs: stepInputs, signal: runSignal}, beforeIsolatedStep);
                values(result, resolved.ports.get(node.id), `${node.id} 输出`);
                state.set(node.id, result);
            } catch (error) {
                error.workflowStep ??= {path: nodeScope, title: node.title};
                error.workflowCompleted ??= trace.map(({path, title}) => ({path, title}));
                throw error;
            }
            const event = {path: nodeScope, title: node.title, milliseconds: performance.now() - stepStart, ...(child ? {workflow: node.use} : {})};
            trace.push(event);
            completed?.(event);
        }
        const outputs = bindValues(Object.fromEntries(Object.entries(current.outputs).map(([name, output]) => [name, output.bind])), state);
        return values(outputs, outputSchemas(current), '工作流输出');
    }
    const outputs = await run(workflow, inputs);
    return {workflow: refOf(workflow), outputs, trace, milliseconds: performance.now() - started};
}

module.exports = {createPythonExecutor, execute};
