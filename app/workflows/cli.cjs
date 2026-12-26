#!/usr/bin/env node
'use strict';

const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const {createService, localInputs, readDocument, saveFile} = require('./service.cjs');
const {mcp} = require('./mcp.cjs');
const {version} = require('../../package.json');

const root = path.resolve(__dirname, '../..');
const absolute = file => path.resolve(file);

function config(args) {
    let directory = process.env.NEXO_WORKFLOW_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'Nexo', 'workflow-data');
    let pythonCommand = process.env.NEXO_WORKFLOW_PYTHON;
    while (['--library', '--python'].includes(args[0])) {
        const option = args.shift(), value = args.shift();
        if (!value || value.startsWith('--')) throw Error(`${option} 需要路径`);
        if (option === '--library') directory = absolute(value);
        else pythonCommand = absolute(value);
    }
    return {directory: absolute(directory), projectRoot: root, pythonCommand};
}

function mcpConfig({directory, pythonCommand}) {
    const env = {NEXO_WORKFLOW_DATA: directory, ...(pythonCommand ? {NEXO_WORKFLOW_PYTHON: pythonCommand} : {})};
    return {command: process.execPath, args: [__filename, 'mcp'], env,
        toml: ['[mcp_servers.nexo_workflows]', `command = ${JSON.stringify(process.execPath)}`,
            `args = ${JSON.stringify([__filename, 'mcp'])}`, 'tool_timeout_sec = 300', ...Object.keys(env).map(key => `env.${key} = ${JSON.stringify(env[key])}`)].join('\n')};
}

function writes(value) {
    process.stdout.write(JSON.stringify(value) + '\n');
}

function server(service, type) {
    const remote = mcp(service, version);
    const inflight = new Map();
    const lines = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
    let closing = false;
    lines.on('line', line => {
        if (closing) return;
        if (Buffer.byteLength(line) > 32 * 1024 ** 2) {
            writes(type === 'mcp' ? {jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Request exceeds limit'}} : {id: null, error: '请求超过大小限制'});
            return;
        }
        let request;
        try { request = JSON.parse(line); } catch {
            writes(type === 'mcp' ? {jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Invalid JSON'}} : {id: null, error: '请求不是 JSON'});
            return;
        }
        if (!request || typeof request !== 'object' || Array.isArray(request)) {
            writes(type === 'mcp' ? {jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Invalid Request'}} : {id: null, error: '请求格式无效'});
            return;
        }
        if (request.method === 'notifications/cancelled' || request.method === 'cancel') {
            inflight.get(request.params?.requestId)?.controller.abort();
            if (request.id !== undefined && type === 'desktop') writes({id: request.id, result: {cancelled: true}});
            return;
        }
        const {id, method} = request;
        if (inflight.has(id) || inflight.size >= 12) {
            if (id !== undefined) writes(type === 'mcp' ? {jsonrpc: '2.0', id, error: {code: -32000, message: 'Request already active or server busy'}} : {id, error: '请求已运行或服务繁忙'});
            return;
        }
        const controller = new AbortController();
        const result = Promise.resolve().then(async () => {
            if (type === 'mcp') return remote(request, controller.signal);
            if (!Object.hasOwn(service.desktop, method) || typeof id !== 'string') throw Error('未知的 Nexo 操作');
            return {id, result: await service.desktop[method](request.params || {}, controller.signal)};
        }).then(result => { if (result && !closing) writes(result); }, error => {
            if (!closing) writes(type === 'mcp' ? {jsonrpc: '2.0', id: id ?? null, error: {code: -32603, message: String(error.message).slice(0, 1800)}} : {id, error: String(error.message).slice(0, 1800)});
        }).finally(() => inflight.delete(id));
        if (id !== undefined) inflight.set(id, {controller, result});
    });
    async function stop() {
        if (closing) return;
        closing = true;
        lines.close();
        for (const item of inflight.values()) item.controller.abort();
        await Promise.allSettled([...inflight.values()].map(item => item.result));
        service.close();
        process.stdin.unref?.();
    }
    lines.once('close', stop);
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
}

async function main(args) {
    const options = config(args);
    const command = args.shift();
    if (!command || command === '--help') {
        process.stdout.write('Nexo workflows\n\nnode app/workflows/cli.cjs [--library DIR] [--python FILE] COMMAND\n\n  list | mcp | mcp-config | import PACKAGE | import-link URL | task STANDARD | bench TASK\n  draft WORKFLOW.json | test DRAFT_ID | publish DRAFT_ID REVISION | export REF.json FILE\n  find REQUEST.json | run REQUEST.json | solve REQUEST.json | runtime [PYTHON]\n  catalog REQUEST.json DIRECTORY | browse URL\n');
        return;
    }
    const connector = mcpConfig(options);
    if (command === 'mcp-config') {
        process.stdout.write(connector.toml + '\n');
        return;
    }
    const service = createService({...options, mcpConfig: {codex: connector.toml}});
    if (command === 'mcp' || command === 'desktop') return server(service, command);
    const {library, desktop, common} = service;
    try {
        let result;
        switch (command) {
        case 'list': result = await library.list(); break;
        case 'import': result = await desktop.workflow_import_file({path: absolute(args[0])}); break;
        case 'import-link': result = await desktop.workflow_import_link({url: args[0]}); break;
        case 'browse': result = await desktop.workflow_browse_catalog({url: args[0]}); break;
        case 'catalog': result = await desktop.workflow_export_catalog({...await readDocument(absolute(args[0])), path: absolute(args[1])}); break;
        case 'task': result = await desktop.workflow_task_file({path: absolute(args[0])}); break;
        case 'bench': result = await library.benchmark(args[0]); break;
        case 'runtime': result = library.selectPython(args[0] ? absolute(args[0]) : ''); break;
        case 'draft': result = library.saveDraft({workflow: await readDocument(absolute(args[0]))}); break;
        case 'test': result = await library.testDraft(args[0]); break;
        case 'publish': result = await library.publish({id: args[0], revision: Number(args[1])}); break;
        case 'export': result = await saveFile(absolute(args[1]), JSON.stringify(library.exportBundle(await readDocument(absolute(args[0]))), null, 2) + '\n'); break;
        case 'find': result = await common.workflow_find(await readDocument(absolute(args[0]))); break;
        case 'run': {
            const request = await readDocument(absolute(args[0]));
            result = await library.run({...request, inputs: await localInputs(request.inputs, request.files)});
            break;
        }
        case 'solve': {
            const request = await readDocument(absolute(args[0]));
            if (process.env.NEXO_MODEL_API_KEY) desktop.workflow_model({model: process.env.NEXO_MODEL, apiKey: process.env.NEXO_MODEL_API_KEY});
            result = await desktop.workflow_agent(request);
            break;
        }
        default: throw Error(`未知命令 ${command}`);
        }
        writes(result);
    } finally {
        service.close();
    }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {process.stderr.write(String(error.message || error) + '\n');process.exitCode = 1;});
module.exports = {mcpConfig};
