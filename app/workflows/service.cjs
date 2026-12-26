'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const c = require('./contract.cjs');
const {createLibrary} = require('./library.cjs');
const {find, compose, relevance, terms} = require('./plan.cjs');
const {solve, modelJSON} = require('./agent.cjs');
const {catalog} = require('../models/model-options.cjs');
const {catalogDocument, catalogEntry, readCatalog, withLinks} = require('./catalog.cjs');

async function readBytes(file, limit) {
    c.requireThat(typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0'), '请选择完整的本地文件路径');
    const handle = await fs.open(file, 'r');
    try {
        const stats = await handle.stat();
        c.requireThat(stats.isFile() && stats.size <= limit, '所选项目不是普通文件或超过大小限制');
        const buffer = Buffer.alloc(stats.size);
        let offset = 0;
        while (offset < buffer.length) {
            const {bytesRead} = await handle.read(buffer, offset, buffer.length - offset, offset);
            c.requireThat(bytesRead, '读取期间文件发生变化，请重新选择');
            offset += bytesRead;
        }
        const current = await handle.stat();
        c.requireThat(stats.mtimeMs === current.mtimeMs && stats.size === current.size, '读取期间文件发生变化，请重新选择');
        return buffer;
    } finally {
        await handle.close();
    }
}

function parseDocument(buffer) {
    try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(buffer)); }
    catch { throw Error('文件需要是有效的 UTF-8 JSON'); }
}

async function readDocument(file) {
    return parseDocument(await readBytes(file, c.limits.document));
}

async function saveFile(file, bytes) {
    c.requireThat(typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0'), '请选择完整的保存文件路径');
    const temporary = path.join(path.dirname(file), '.nexo-' + randomUUID());
    try {
        await fs.writeFile(temporary, bytes, {mode: 0o600, flag: 'wx'});
        await fs.rename(temporary, file);
    } finally {
        await fs.rm(temporary, {force: true});
    }
    return {path: file, sha256: c.sha256(bytes)};
}

async function fetchBundle(link, signal) {
    c.requireThat(typeof link === 'string' && link.length <= 3000, '分享链接格式无效');
    const url = new URL(link);
    const expected = new URLSearchParams(url.hash.slice(1)).get('sha256');
    c.requireThat(url.protocol === 'https:' && !url.username && !url.password && c.hashPattern.test(expected || ''), '需要包含 #sha256=指纹 的 HTTPS 分享链接');
    url.hash = '';
    const deadline = AbortSignal.timeout(25000);
    const response = await fetch(url, {redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline});
    c.requireThat(response.ok && response.body, `无法读取分享链接 (HTTP ${response.status})`);
    c.requireThat(Number(response.headers.get('content-length')) <= c.limits.document, '分享包超过 8 MiB');
    let size = 0;
    const reader = response.body.getReader(), chunks = [];
    try {
        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            size += value.length;
            c.requireThat(size <= c.limits.document, '分享包超过 8 MiB');
            chunks.push(value);
        }
    } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
    }
    const bytes = Buffer.concat(chunks);
    c.requireThat(c.sha256(bytes) === expected, '分享包与链接指纹不符');
    return parseDocument(bytes);
}

async function localInputs(inputs = {}, files = {}) {
    c.requireThat(c.object(inputs) && c.object(files), '请指定每个输入端口对应的数据或文件');
    const result = {...inputs};
    for (const [port, file] of Object.entries(files)) {
        c.requireThat(/^[a-z][a-z0-9_]{0,39}$/.test(port) && !c.own(result, port), '文件输入端口无效或有重复输入');
        const contents = await readBytes(file, c.limits.file);
        result[port] = {name: path.basename(file), base64: contents.toString('base64')};
    }
    return result;
}

async function exportCatalog(library, {path: destination, title, refs}) {
    c.requireThat(typeof destination === 'string' && path.isAbsolute(destination) && Array.isArray(refs) && refs.length > 0 && refs.length <= 160, '请选择目录输出位置和要发布的版本');
    const packages = refs.map(ref => {
        const workflow = library.resolve(ref);
        const file = `${ref.id.replace('/', '-')}-${ref.version}-${ref.digest.slice(0, 10)}.nexoworkflow`;
        const bytes = JSON.stringify(library.exportBundle(ref), null, 2) + '\n';
        return {catalog: catalogEntry(workflow, file, bytes), bytes};
    });
    const index = catalogDocument(title, packages.map(item => item.catalog));
    const temporary = await fs.mkdtemp(path.join(path.dirname(destination), '.nexo-catalog-'));
    try {
        for (const item of packages) await fs.writeFile(path.join(temporary, item.catalog.file), item.bytes, {flag: 'wx', mode: 0o600});
        const content = JSON.stringify(index, null, 2) + '\n';
        await fs.writeFile(path.join(temporary, 'index.nexocatalog'), content, {flag: 'wx', mode: 0o600});
        await fs.mkdir(destination);
        try {
            for (const file of await fs.readdir(temporary)) await fs.rename(path.join(temporary, file), path.join(destination, file));
        } catch (error) {
            await fs.rm(destination, {recursive: true, force: true});
            throw error;
        }
        return {path: destination, sha256: c.sha256(content), catalog: index};
    } finally {
        await fs.rm(temporary, {recursive: true, force: true});
    }
}

function createService(options) {
    const library = createLibrary(options);
    let credential;
    const common = {
        workflow_list: () => library.list(),
        workflow_find: args => find(library, args).then(matches => ({matches})),
        workflow_read: ({ref, id}) => {
            if (id !== undefined) return library.draft(id);
            return {ref, workflow: library.resolve(ref)};
        },
        workflow_save_draft: args => library.saveDraft(args),
        workflow_replace_node: args => library.replaceDraftNode(args),
        workflow_compose: async args => {
            const result = await compose(library, args);
            return result.workflow ? {...result, draft: library.saveDraft({workflow: result.workflow})} : result;
        },
        workflow_test: ({id}, signal) => library.testDraft(id, signal),
        workflow_run: (args, signal) => library.run({ref: args.ref, id: args.id, inputs: args.inputs, record: args.record}, signal),
        workflow_publish: (args, signal) => library.publish(args, signal),
        workflow_import: ({bundle}) => library.importBundle(bundle),
        workflow_export: ({ref}) => library.exportBundle(ref),
        workflow_task: ({id, suite}) => suite ? library.installSuite(suite) : {task: library.task(id) || null},
        workflow_benchmark: ({task}, signal) => library.benchmark(task, signal),
        workflow_receipts: () => ({receipts: library.receipts()}),
        agent_list: () => ({agents: library.installedAgents()}),
        agent_find: ({instruction = ''}) => ({agents: library.installedAgents().map(({agent, ref}) => {
            const workflow = library.summary(library.resolve(agent.workflow));
            const preferences=library.toolPreferences.read(ref);
            return {agent, ref, workflow, ...(preferences.entries.length ? {userPreferences:{parameters:preferences.parameters,notes:preferences.notes}} : {}),
                relevance: relevance(terms(instruction), workflow)};
        }).sort((a, b) => b.relevance - a.relevance)}),
        agent_run: async ({ref, inputs}, signal) => {
            c.requireThat(c.object(inputs),'运行输入需要对象');
            const agent=library.resolveAgent(ref);
            return library.run({ref:agent.workflow,inputs:{...library.toolPreferences.read(ref).parameters,...inputs},keepOutputs:true},signal);
        },
        agent_create: ({agent}) => library.createAgent(agent),
        agent_import: ({bundle}) => library.installAgent(bundle),
        agent_export: ({ref}) => library.packAgent(library.resolveAgent(ref)),
    };
    const desktop = {
        ...common,
        bootstrap: async () => ({...await library.list(), models: catalog.models, defaultModel: catalog.defaultModel,
            libraryPath: options.directory, packagePython: library.configuredPython(), ...options.mcpConfig}),
        workflow_runtime: ({path}) => library.selectPython(path),
        workflow_import_file: async ({path: file}) => library.importBundle(await readDocument(file)),
        workflow_import_link: async ({url}, signal) => library.importBundle(await fetchBundle(url, signal)),
        workflow_browse_catalog: async ({url}, signal) => {
            const document = await fetchBundle(url, signal);
            if (document.format !== 'nexo.catalog/1') return {bundle: library.importBundle(document)};
            return {catalog: withLinks(document, url)};
        },
        workflow_catalog_file: async ({path: file}) => ({catalog: readCatalog(await readDocument(file))}),
        workflow_catalog_install: async ({path: file, url, ref}, signal) => {
            c.ref(ref);
            let document;
            if (file) {
                const index = readCatalog(await readDocument(file));
                const entry = index.entries.find(item => c.canonical(item.ref) === c.canonical(ref));
                c.requireThat(entry, '目录中没有指定的工作流版本');
                const bytes = await readBytes(path.join(path.dirname(file), entry.file), c.limits.document);
                c.requireThat(c.sha256(bytes) === entry.sha256, '工作流文件与目录指纹不符');
                document = parseDocument(bytes);
            } else document = await fetchBundle(url, signal);
            c.requireThat(document?.entry && c.canonical(document.entry) === c.canonical(ref), '目录指向的工作流版本与包不符');
            return library.importBundle(document);
        },
        workflow_export_catalog: args => exportCatalog(library, args),
        workflow_task_file: async ({path: file}) => library.installSuite(await readDocument(file)),
        workflow_export_file: ({ref, path: file}) => saveFile(file, JSON.stringify(library.exportBundle(ref), null, 2) + '\n'),
        workflow_save_output: ({file, path: destination}) => {
            c.values({file}, {file: {type: 'file'}}, '要保存的输出');
            return saveFile(destination, Buffer.from(file.base64, 'base64'));
        },
        workflow_run_local: async ({files, inputs, ...args}, signal) => library.run({...args, inputs: await localInputs(inputs, files)}, signal),
        workflow_agent: async ({files, inputs, ...args}, signal) => {
            const provided = inputs !== undefined || Object.keys(files || {}).length ? await localInputs(inputs, files) : undefined;
            const controller = options.completeJSON || (credential ? (messages, signal) => modelJSON(credential, messages, signal) : undefined);
            return solve(library, {...args, inputs: provided}, controller, signal);
        },
        workflow_model: ({model, apiKey, region}) => {
            if (!apiKey) {
                credential = undefined;
                return {configured: false};
            }
            c.requireThat(catalog.models.some(item => item.id === model) && typeof apiKey === 'string' && apiKey.length <= 3000, '请提供已支持模型和有效的密钥');
            credential = {model, apiKey, region};
            return {configured: true, model};
        },
    };
    return {library, common, desktop, close: library.close};
}

module.exports = {createService, localInputs, readBytes, readDocument, saveFile};
