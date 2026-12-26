'use strict';

const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const {build} = require('./build-official-workflows.cjs');
const root = path.resolve(__dirname, '..');

async function rpcSmoke(command, args) {
    const child = spawn(command, args, {stdio: ['pipe', 'pipe', 'pipe']});
    const lines = readline.createInterface({input: child.stdout});
    let number = 0;
    const inflight = new Map();
    const closed = new Promise(resolve => child.once('close', resolve));
    lines.on('line', line => {
        const message = JSON.parse(line);
        inflight.get(message.id)?.(message);
    });
    async function request(message) {
        const id = `verify-${++number}`;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error(`Timed out: ${message.method}`)), 35000);
            inflight.set(id, data => { clearTimeout(timer); inflight.delete(id); resolve(data); });
            child.stdin.write(JSON.stringify({id, ...message}) + '\n');
        });
    }
    return {request, finish: async () => { child.stdin.end(); assert.equal(await closed, 0); }, stop: () => child.kill()};
}

async function main() {
    const app = path.resolve(process.argv[2] || path.join(root, 'build/macos/Nexo.app'));
    const proofRoot = path.join(root, 'build/workflow-release-qa');
    await fs.mkdir(proofRoot, {recursive: true});
    const candidate = await fs.mkdtemp(path.join(proofRoot, '.relocated-'));
    try {
        await verifyAtLocation(app, candidate, proofRoot);
    } finally {
        await fs.rm(candidate, {recursive: true, force: true});
    }
}

async function verifyAtLocation(app, candidate, proofRoot) {
    // The desktop sync service sometimes attaches FinderInfo to .app paths.
    // Relocating a metadata-free copy also tests the actual standalone runtime.
    const relocated = path.join(candidate, 'Nexo');
    execFileSync('/usr/bin/ditto', ['--noextattr', '--norsrc', '--noacl', app, relocated]);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', relocated]);
    const core = path.join(relocated, 'Contents/Resources/core');
    const runtime = path.join(core, 'runtime/darwin-' + process.arch);
    const command = path.join(runtime, 'node/bin/node');
    const python = path.join(runtime, 'python/bin/python3');
    const cli = path.join(core, 'app/workflows/cli.cjs');
    assert.deepEqual((await fs.readdir(path.join(core, 'app'))).sort(), ['models', 'runtime', 'workflows']);
    assert.equal((await fs.readdir(path.join(core, 'app/workflows'))).some(name => name.endsWith('.nexoworkflow')), false);
    const stdlib = execFileSync(python, ['-I', '-B', '-c', 'import json,sys,importlib.util;print(json.dumps({"version":sys.version.split()[0], "numpy": bool(importlib.util.find_spec("numpy")), "pandas": bool(importlib.util.find_spec("pandas"))}))'], {encoding: 'utf8'});
    const interpreter = JSON.parse(stdlib);
    assert.equal(interpreter.numpy, false);
    assert.equal(interpreter.pandas, false);
    const folder = await fs.mkdtemp(path.join(proofRoot, 'proof-'));
    const artifacts = path.join(folder, 'packages');
    const {base, extended, region} = build(artifacts);
    const cliCall = (directory, ...args) => JSON.parse(execFileSync(command, [cli, '--library', directory, ...args], {encoding: 'utf8', timeout: 30000}));
    const author = path.join(folder, 'author');
    const recipient = path.join(folder, 'recipient');
    const authoring = await rpcSmoke(command, [cli, '--library', author, 'mcp']);
    let published, sampleResult;
    try {
        const initial = await authoring.request({jsonrpc: '2.0', method: 'initialize', params: {protocolVersion: '2025-11-25'}});
        assert.equal(initial.result.serverInfo.name, 'nexo-workflows');
        const mcp = async (name, args) => {
            const reply = await authoring.request({jsonrpc: '2.0', method: 'tools/call', params: {name, arguments: args}});
            assert.equal(reply.result?.isError, undefined, JSON.stringify(reply));
            return reply.result.structuredContent;
        };
        cliCall(author, 'import', path.join(artifacts, 'battery-cycling.nexoworkflow'));
        const discovered = await mcp('workflow_find', {task: base.task, inputs: base.examples[0].inputs});
        assert.equal(discovered.matches[0].id, base.id);
        const draft = await mcp('workflow_save_draft', {workflow: {...extended, id: 'audience/report'}});
        assert.equal((await mcp('workflow_test', {id: draft.id})).successRate, 1);
        published = await mcp('workflow_publish', {id: draft.id, revision: draft.revision});
        sampleResult = await mcp('workflow_run', {ref: published.ref, inputs: base.examples[0].inputs});
        assert.equal(sampleResult.outputs.retention[1].retention_percent, 80);
        const transferred = await mcp('workflow_export', {ref: published.ref});
        await fs.writeFile(path.join(folder, 'shared.nexoworkflow'), JSON.stringify(transferred));
        await authoring.finish();
    } finally { authoring.stop(); }
    cliCall(recipient, 'import', path.join(folder, 'shared.nexoworkflow'));
    cliCall(recipient, 'task', path.join(artifacts, 'battery-cycle-retention.nexotask'));
    cliCall(recipient, 'import', path.join(artifacts, 'image-region-areas.nexoworkflow'));
    cliCall(recipient, 'task', path.join(artifacts, 'image-region-area.nexotask'));
    const desktop = await rpcSmoke(command, [cli, '--library', recipient, 'desktop']);
    try {
        const startup = await desktop.request({method: 'bootstrap'});
        assert.equal(startup.result.workflows.length, 3);
        const index = path.join(artifacts, 'index.nexocatalog');
        const catalog = await desktop.request({method: 'workflow_catalog_file', params: {path: index}});
        const entry = catalog.result.catalog.entries.find(item => item.ref.id === extended.id);
        const imported = await desktop.request({method: 'workflow_catalog_install', params: {path: index, ref: entry.ref}});
        assert.equal(imported.result.entry.digest, entry.ref.digest);
        const sample = path.join(folder, 'recipient-data.csv');
        await fs.writeFile(sample, Buffer.from(base.examples[1].inputs.file.base64, 'base64'));
        const reply = await desktop.request({method: 'workflow_agent', params: {instruction: '电池循环质控与保持率', files: {file: sample}}});
        assert.equal(reply.result?.status, 'executed', JSON.stringify(reply));
        assert.equal(reply.result.selected.verification.successRate, 1);
        assert.ok(Math.abs(reply.result.result.outputs.retention[1].retention_percent - (200 / 3)) < 1e-10);
        const report = await desktop.request({method: 'workflow_run_local', params: {ref: published.ref, files: {file: sample}}});
        assert.equal(report.result.outputs.report.name, 'retention.csv');
        assert.ok(Buffer.from(report.result.outputs.report.base64, 'base64').toString().includes('66.66666666666667'));
        const image = await desktop.request({method: 'workflow_agent', params: {instruction: '图像标定与区域面积', inputs: region.examples[0].inputs}});
        assert.equal(image.result.result.outputs.areas[0].area_um2, 40);
        let neware;
        if (process.argv[3] === '--neware') {
            const fixture = path.join(root, 'test-data/电化学数据/HE-20241125-rate-1_25-4-HE-20241125-rate-1.ndax');
            const {entry: ref} = cliCall(recipient, 'import', path.join(artifacts, 'neware-cycling.nexoworkflow'));
            cliCall(recipient, 'runtime', path.join(root, 'runtime/darwin-' + process.arch, 'python/bin/python3'));
            const check = await desktop.request({method: 'workflow_run_local', params: {ref, files: {file: fixture}}});
            const result = check.result?.outputs;
            assert.equal(result?.retention.length, 22, JSON.stringify(check.error));
            assert.equal(result.excluded.length, 1);
            assert.ok(Math.abs(result.retention[1].retention_percent - 99.81480567343016) < 1e-9);
            neware = {confirmedCycles: result.retention.length, excluded: result.excluded.length, sourceRecords: result.retention[1].source_rows.length,
                retentionPercent: result.retention[1].retention_percent};
        }
        await desktop.finish();
        const evidence = {app, checkedAfterRelocation: true, signVerified: true, interpreter, mcp: 'initialize, find, write, test, publish, run and export', catalogInstall: true,
            method: published.ref, authorSampleRetentionPercent: sampleResult.outputs.retention[1].retention_percent,
            recipientSampleRetentionPercent: reply.result.result.outputs.retention[1].retention_percent,
            measuredSuiteSuccessRate: reply.result.selected.verification.successRate, independentImageArea: image.result.result.outputs.areas[0].area_um2,
            ...(neware ? {neware} : {})};
        await fs.writeFile(path.join(folder, 'verification.json'), JSON.stringify(evidence, null, 2) + '\n');
        process.stdout.write(JSON.stringify({directory: folder, ...evidence}) + '\n');
    } finally { desktop.stop(); }
}

main().catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
