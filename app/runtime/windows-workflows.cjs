'use strict';

// Reviewed release contents only. Never add entries on import, installation,
// model output or local edits. A release review must update BOTH digest pins.
const path = require('node:path');
const fs = require('node:fs/promises');
const {digest, requireThat} = require('../workflows/contract.cjs');
const {resolvePython, resolveRuntimePaths, windowsEnvironment} = require('./platform.cjs');
const {runWorker} = require('./worker-client.cjs');
const {isolationSHA256, checkWindowsIsolation, runIsolatedOperator} = require('./windows-isolate.cjs');

const release = 'f1609e50997b4e544642ef14c01705fb4104d91261f84b5b7ce07d1242127ac7';
const manifest = path.join(__dirname, 'windows-operators.json');
const runner = path.join(__dirname, 'windows-operator.py');
const maxBytes = 28 * 1024 ** 2;

async function reviewedOperators() {
    const info = await fs.lstat(manifest);
    requireThat(info.isFile() && !info.isSymbolicLink() && info.size <= 512 * 1024, 'Windows 内置计算清单无效');
    const entries = JSON.parse(await fs.readFile(manifest, 'utf8'));
    requireThat(digest(entries) === release, 'Windows 内置计算清单与发布版本不一致');
    return entries;
}

function createWindowsExecutor({projectRoot, directory, bundledOnly = false}) {
    const paths = resolveRuntimePaths({projectRoot});
    // Runtime selection belongs to the desktop launcher. Ignore workflow-side
    // interpreter settings and never silently fall back to an editable venv.
    const interpreter = () => resolvePython({paths, env:{VOLTF_PYTHON:process.env.VOLTF_PYTHON || paths.pythonDefault}});
    async function execute({source, requires = [], inputs, signal}, beforeIsolatedStep) {
        signal?.throwIfAborted();
        const entries = await reviewedOperators();
        const operator = digest({source, requires});
        const approved = entries[operator];
        if (!approved || approved.source !== source || JSON.stringify(approved.requires) !== JSON.stringify(requires)) {
            requireThat(!bundledOnly, '此版本只支持内置工具，未执行计算。');
            if (beforeIsolatedStep) signal = await beforeIsolatedStep(checkWindowsIsolation);
            return runIsolatedOperator({source, inputs, requires, signal});
        }
        // Only the approved digest and input data cross the Python boundary.
        const request = {operator, inputs};
        requireThat(Buffer.byteLength(JSON.stringify(request)) <= maxBytes, '单次工作流输入超过 28 MiB');
        const python = await interpreter();
        const parent = path.join(directory, 'jobs');
        await fs.mkdir(parent, {recursive:true, mode:0o700});
        const job = await fs.mkdtemp(path.join(parent, 'operator-'));
        try {
            const env = {
                ...(process.platform === 'win32' ? windowsEnvironment(python, process.env, job) : {TMPDIR:job}),
                OPENBLAS_NUM_THREADS:'1', OMP_NUM_THREADS:'1', MKL_NUM_THREADS:'1',
                MPLBACKEND:'Agg', MPLCONFIGDIR:job
            };
            const packages = approved.requires.length > 0;
            return await runWorker({command:python, args:['-I','-X','utf8','-B','-u',...(!packages ? ['-S'] : []),runner],
                options:{cwd:job, env, shell:false, stdio:['pipe','pipe','pipe']}},
                request, signal, {timeoutMs:packages ? 60000 : 25000, maxOutputBytes:maxBytes, waitForExitOnStop:true});
        } finally {
            await fs.rm(job, {recursive:true, force:true, maxRetries:5, retryDelay:100});
        }
    }
    execute.environmentKey = async () => {
        await reviewedOperators();
        const file = await interpreter();
        const info = await fs.stat(file);
        return JSON.stringify([process.platform, process.arch, release, isolationSHA256, await fs.realpath(file), info.size, info.mtimeMs]);
    };
    return execute;
}

module.exports = {createWindowsExecutor};
