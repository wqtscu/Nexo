'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {canonical, sha256, requireThat} = require('./contract.cjs');
const {resolveRuntimePaths} = require('../runtime/platform.cjs');
const {runWorker} = require('../runtime/worker-client.cjs');

function operatorID({source, requires = []}) {
    return sha256(canonical({source, requires}));
}

// A store installation only invokes operator files shipped inside its signed bundle.
// SQLite, imported documents, model output and environment variables cannot set this path.
function bundledExecutor(projectRoot, catalog, dataRoot) {
    if (process.platform === 'win32') {
        return require('../runtime/windows-workflows.cjs').createWindowsExecutor({projectRoot, directory:dataRoot, bundledOnly:true});
    }
    const {pythonDefault} = resolveRuntimePaths({projectRoot});
    const directory = path.join(catalog, 'operators');
    const temp = path.join(dataRoot, 'cache', 'operator-jobs');
    return async ({source, requires, inputs, signal}) => {
        signal?.throwIfAborted();
        const file = path.join(directory, operatorID({source, requires}) + '.py');
        const info = await fs.lstat(file).catch(() => null);
        requireThat(info?.isFile() && !info.isSymbolicLink(), '此节点需要桌面开发版。请选择应用内置的组件。');
        requireThat(Buffer.byteLength(JSON.stringify(inputs)) <= 28 * 1024 ** 2, '节点输入超过 28 MiB');
        await fs.mkdir(temp, {recursive:true, mode:0o700});
        const job = await fs.mkdtemp(path.join(temp, 'run-'));
        try {
            return await runWorker({command:pythonDefault, args:['-I', '-B', file],
                options:{cwd:job, env:{PATH:'/usr/bin:/bin', LANG:'en_US.UTF-8', TMPDIR:job,
                    OPENBLAS_NUM_THREADS:'1', OMP_NUM_THREADS:'1'}, stdio:['pipe','pipe','pipe'], shell:false}},
                inputs, signal, {timeoutMs:requires?.length?60000:25000, maxOutputBytes:28 * 1024 ** 2, waitForExitOnStop:true});
        } finally {
            await fs.rm(job, {recursive:true, force:true});
        }
    };
}

module.exports = {operatorID, bundledExecutor};
