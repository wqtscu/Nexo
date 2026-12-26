'use strict';

const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const test = require('node:test');
const {runWorker} = require('../app/runtime/worker-client.cjs');
const {resolvePython, resolveRuntimePaths} = require('../app/runtime/platform.cjs');
const c = require('../app/workflows/contract.cjs');
const {createLibrary} = require('../app/workflows/library.cjs');
const {createPythonExecutor} = require('../app/workflows/execute.cjs');
const {find, compose} = require('../app/workflows/plan.cjs');
const {solve} = require('../app/workflows/agent.cjs');
const {createService} = require('../app/workflows/service.cjs');
const {base, extended, reportOnly, region} = require('../scripts/build-official-workflows.cjs');

const projectRoot = path.resolve(__dirname, '..');
const workRoot = path.join(projectRoot, 'build/workflow-tests');
const runner = path.join(projectRoot, 'app/workflows/runner.py');

test('store Agents execute only bundled operators, read selected inputs and export matching receipt data',
    {skip: process.platform !== 'darwin' || process.arch !== 'arm64'}, async t => {
        const dataRoot = await setup(t);
        const agentCatalog = path.join(dataRoot, 'catalog');
        require('../scripts/build-official-agents.cjs').build(agentCatalog, {store:true});
        const handlers = {}, sessions = new Map();
        const close = require('../app/workflows/workbench-market.cjs').installStore({handlers,
            options:{storeBuild:true, dataRoot, projectRoot, agentCatalog}, activeCalls:new Map(), getLanguage:()=> 'en',
            current:id=>sessions.get(id), getRoot:()=>dataRoot, publicSession:session=>session,
            createSession() {
                const session = {id:require('node:crypto').randomUUID(), messages:[]};
                sessions.set(session.id, session);
                return session;
            }, progress() {}, saveSessions:async()=>{}, completeJSON:async()=>assert.fail('Sample made a model call'),
        });
        t.after(close);
        assert.equal(handlers.marketSaveDraft, undefined);
        const {items} = await handlers.marketList();
        assert.equal(items.length, 4);
        for (const item of items) {
            await assert.rejects(handlers.marketInstall({ref:item.ref, path:'/untrusted/package'}), /内置/);
            await handlers.marketInstall({ref:item.ref});
            const session = await handlers.marketStart({ref:item.ref});
            assert.deepEqual(session.messages, []);
            const result = await handlers.marketRun({id:session.id, exampleId:session.marketAgent.exampleId});
            const last = result.messages.at(-1);
            assert.ok(last.marketResult?.receipt, last.text);
            const expectedTitle = require('../shared/locales/ui.json').en[item.title];
            assert.ok(expectedTitle && expectedTitle !== item.title);
            assert.equal(session.title, expectedTitle);
            assert.equal(result.messages.filter(m => m.role === 'user').length, 1);
            assert.equal(result.messages[0].text, 'Run ' + expectedTitle + ' with sample data');
            assert.ok(last.text.startsWith('**' + expectedTitle + ' v'));
            if (item.id === 'nexo/region-measurement') assert.match(last.text, /Region area 40 µm²/);

            const source = {id:session.id, messageId:last.id};
            const shown = handlers.marketResultPreview(source);
            assert.equal(shown.origin,'example');
            const summary = last.marketResult.preview;
            assert.deepEqual(shown.preview,summary);
            delete last.marketResult.preview;
            assert.deepEqual(handlers.marketResultPreview(source).preview,summary);
            last.marketResult.preview = {fabricated:12345};
            assert.deepEqual(handlers.marketResultPreview(source).preview,summary);
            last.marketResult.preview = summary;
            const foreign = {id:'other-session', messages:[last]};
            sessions.set(foreign.id,foreign);
            assert.throws(()=>handlers.marketResultPreview({id:foreign.id,messageId:last.id}),/与聊天不一致/);
            assert.throws(()=>handlers.marketReadResultExport({id:foreign.id,messageId:last.id}),/与聊天不一致/);
            if (process.env.NEXO_RUN_PREVIEW_EVIDENCE) {
                await fs.writeFile(path.join(process.env.NEXO_RUN_PREVIEW_EVIDENCE,item.id.split('/').at(-1)+'.json'),JSON.stringify(shown));
            }
            const exported = handlers.marketReadResultExport(source);
            const outputs = JSON.parse(Buffer.from(exported.base64, 'base64'));
            if (outputs.areas) assert.equal(outputs.areas[0].area_um2, 40);
            else assert.equal(outputs.retention[1].retention_percent, 80);
            if (item.id === 'nexo/region-measurement') {
                const personalRun = await handlers.marketRun({id:session.id, inputs:{
                    image:{id:'calibration-test',width:100,height:100,pixel_um:2},
                    regions:[{id:'foil-A',left:2,top:3,right:11,bottom:10}]}});
                const message = personalRun.messages.at(-1);
                const originalReceipt = message.marketResult.receipt;
                delete message.marketResult.preview;
                delete message.marketResult.title;
                const oldSource = {id:session.id,messageId:message.id};
                const actual = handlers.marketResultPreview(oldSource);
                assert.equal(actual.origin,'selected');
                assert.deepEqual(actual.preview.areas.rows,[{id:'foil-A',image_id:'calibration-test',area_um2:252}]);
                const raw = JSON.parse(Buffer.from(handlers.marketReadResultExport(oldSource).base64,'base64'));
                assert.deepEqual(raw.areas,actual.preview.areas.rows);
                assert.equal(message.marketResult.receipt,originalReceipt);
                assert.equal(message.marketResult.preview,undefined);
                if (process.env.NEXO_RUN_PREVIEW_EVIDENCE) {
                    await fs.writeFile(path.join(process.env.NEXO_RUN_PREVIEW_EVIDENCE,'selected-legacy.json'),JSON.stringify(actual));
                }
            }
            if (item.id === 'nexo/neware-review') {
                const original = path.join(projectRoot, 'resources/samples/synthetic-cycling.nda');
                await assert.rejects(handlers.marketRun({id:session.id, files:{file:original}}));
                const selected = path.join(dataRoot, 'cache/selected-inputs', require('node:crypto').randomUUID());
                await fs.mkdir(selected, {recursive:true});
                const copy = path.join(selected, 'sample.nda');
                await fs.copyFile(original, copy);
                const fileRun = await handlers.marketRun({id:session.id, files:{file:copy}});
                assert.equal(fileRun.messages.at(-1).marketResult.preview.excluded.count, 1);
            }
        }
        const exec = require('../app/workflows/bundled-executor.cjs').bundledExecutor(projectRoot, agentCatalog, dataRoot);
        await assert.rejects(exec({source:'def run(inputs): return {}', requires:[], inputs:{}}), /内置/);
    });

test('Agent discovery searches the catalog without a model and keeps connected recommendations available', async t => {
    const dataRoot = await setup(t), agentCatalog = path.join(dataRoot, 'catalog');
    require('../scripts/build-official-agents.cjs').build(agentCatalog, {store: true});
    const handlers = {}, calls = [];
    let online = false, digest;
    const close = require('../app/workflows/workbench-market.cjs').installStore({
        handlers, options: {dataRoot, agentCatalog, projectRoot, storeBuild: true},
        canRecommend: () => online, completeJSON: async messages => {
            calls.push(messages);
            return {reply: '测试推荐', matches: [{digest, reason: '试验'}]};
        },
    });
    t.after(close);
    const search = instruction => handlers.marketDiscover({instruction});
    const area = await search('测量面积');
    assert.equal(area.mode, 'local');
    assert.deepEqual(area.matches.map(match => match.item.id), ['nexo/region-measurement']);
    digest = area.matches[0].item.ref.digest;
    for (const [query, expected] of [['样本.NDAX', ['nexo/neware-review']],
        ['电池 CSV 保持率', ['nexo/cycling-report','nexo/cycling-comparison']]]) {
        const local = await search(query);
        assert.equal(local.status, 'found');
        assert.deepEqual(new Set(local.matches.map(match => match.item.id)), new Set(expected));
    }
    assert.equal((await search('XRD 精修')).status, 'noMatch');
    assert.equal((await search('测量样品 sample.xyz 的面积')).status, 'undeclaredFormat');
    online = true;
    assert.equal((await handlers.marketDiscover({instruction: '测量面积', localOnly: true})).mode, 'local');
    assert.equal(calls.length, 0);
    const response = await handlers.marketDiscover({instruction: '区域面积', previous: '公开测试上下文'});
    assert.equal(response.mode, 'model');
    assert.equal(response.matches[0].item.ref.digest, digest);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0][1].content).previous, '公开测试上下文');
});

async function setup(t) {
    await fs.mkdir(workRoot, {recursive: true});
    const directory = await fs.mkdtemp(path.join(workRoot, 'case-'));
    t.after(() => fs.rm(directory, {recursive: true, force: true}));
    return directory;
}

function bundle(workflow, dependencies = []) {
    return {format: 'nexo.bundle/1', entry: c.refOf(workflow), workflows: [workflow, ...dependencies]};
}

function suite(workflow) {
    const {id, version, title, description, inputs, examples} = workflow;
    return {format: 'nexo.task/1', id: workflow.task || id, version, title, description, inputs, outputs: c.outputSchemas(workflow), cases: examples};
}

function openLibrary(t, directory) {
    // The tool host already confines this test process. Run only the audited
    // fixtures with a direct interpreter when the host prohibits nested Seatbelt.
    // The production executor and its isolation checks run in the release probe.
    const injectedFixtureRunner = async ({source, requires = [], inputs, signal}) => {
        const interpreter = await resolvePython({paths: resolveRuntimePaths({projectRoot})});
        const job = await fs.mkdtemp(path.join(directory, 'fixture-'));
        try {
            await fs.copyFile(runner, path.join(job, 'runner.py'));
            await fs.writeFile(path.join(job, 'step.py'), source);
            return await runWorker({command: interpreter, args: ['-I', '-B', '-S', 'runner.py'],
                options: {cwd: job, env: {TMPDIR: job}, stdio: ['pipe', 'pipe', 'pipe']}}, {requires, inputs}, signal, {timeoutMs: 8000});
        } finally { await fs.rm(job, {force: true, recursive: true}); }
    };
    const executePython = process.env.NEXO_WORKFLOW_VERIFY_SANDBOX === '1'
        ? createPythonExecutor({projectRoot, directory}) : injectedFixtureRunner;
    const library = createLibrary({projectRoot, directory, executePython});
    t.after(() => library.close());
    return library;
}

test('another installation runs and extends a shared workflow with its pinned source and versions', async t => {
    const origin = openLibrary(t, await setup(t));
    const recipient = openLibrary(t, await setup(t));
    const {entry: upstream} = origin.importBundle(bundle(base));
    const creator = origin.saveDraft({workflow: extended});
    assert.equal((await origin.testDraft(creator.id)).successRate, 1);
    const published = await origin.publish({id: creator.id, revision: creator.revision});
    const share = origin.exportBundle(published.ref);
    assert.equal(share.workflows.length, 2);
    const installed = recipient.importBundle(JSON.parse(JSON.stringify(share)));
    assert.deepEqual(installed.entry, published.ref);
    const result = await recipient.run({ref: installed.entry, inputs: base.examples[0].inputs});
    assert.equal(result.outputs.retention[1].retention_percent, 80);
    assert.deepEqual(result.outputs.excluded[0].source_rows, [6, 7]);
    assert.match(Buffer.from(result.outputs.report.base64, 'base64').toString('utf8'), /S1,2,1,8(?:\.0)?,80(?:\.0)?,4 5,2 3/);
    assert.equal(result.trace.some(step => step.workflow?.digest === upstream.digest), true);
    assert.deepEqual(recipient.receipts()[0].workflow, published.ref);
    assert.equal(result.receipt.inputs.file.sha256, c.sha256(Buffer.from(base.examples[0].inputs.file.base64, 'base64')));
    const changed = structuredClone(share);
    changed.workflows[1].title = 'unexpected mutation';
    const empty = openLibrary(t, await setup(t));
    assert.throws(() => empty.importBundle(changed), /已锁定的依赖/);
    assert.deepEqual(empty.all(), []);
    assert.throws(() => recipient.importBundle(bundle({...base, title: 'replaced release'})), /内容不同/);
});

test('an Agent share includes its pinned dependencies and the same version cannot be replaced', async t => {
    const author = openLibrary(t, await setup(t));
    const recipient = openLibrary(t, await setup(t));
    const workflow = c.refOf(extended);
    author.importBundle({format: 'nexo.bundle/1', entry: workflow, workflows: [extended, base]});
    const agent = {format: 'nexo.agent/1', id: 'lab/report', version: '1.0.0', title: '循环报告', category: '电化学',
        description: '生成可复核的循环保持率表。', workflow};
    const {ref} = author.createAgent(agent);
    const share = author.packAgent(author.resolveAgent(ref));
    assert.equal(recipient.inspectAgent(share).workflow.digest, workflow.digest);
    assert.equal(recipient.all().length, 0);
    assert.deepEqual(recipient.installAgent(share).ref, ref);
    assert.deepEqual(recipient.installAgent(share).ref, ref);
    assert.equal(recipient.installedAgents().length, 1);

    const replacement = bundle(region);
    const conflicting = {...share, agent: {...agent, workflow: replacement.entry}, workflow: replacement};
    assert.throws(() => recipient.installAgent(conflicting), /Agent .*内容不同/);
    assert.throws(() => recipient.resolve(replacement.entry), /缺少工作流/);
    assert.throws(() => recipient.installAgent({...share, workflow: replacement}), /声明的工作流版本不符/);
    const result = await recipient.run({ref: recipient.resolveAgent(ref).workflow, inputs: base.examples[0].inputs, keepOutputs: true});
    assert.equal(result.outputs.retention[1].retention_percent, 80);
    assert.deepEqual(recipient.runOutputs(result.receipt.id), result.outputs);
    assert.deepEqual(recipient.receipts()[0].workflow, workflow);
});

test('common tests gate quality regardless of speed, with timed runs and exact result validation', async t => {
    const local = openLibrary(t, await setup(t));
    const trusted = region;
    const wrong = structuredClone(trusted);
    wrong.id = 'guest/wrong-area';
    wrong.nodes[0].python.source = wrong.nodes[0].python.source.replace("* image['pixel_um'] ** 2", '');
    const slower = structuredClone(trusted);
    slower.id = 'guest/slower-area';
    slower.nodes[0].python.source = slower.nodes[0].python.source.replace('def run(inputs):', 'import time\n\ndef run(inputs):\n    time.sleep(0.1)');
    for (const workflow of [wrong, slower, trusted]) local.importBundle(bundle(workflow));
    local.installSuite(suite(trusted));
    const report = await local.benchmark(trusted.task);
    assert.equal(report.reports.length, 3);
    assert.equal(report.reports.find(row => row.workflow.id === wrong.id).quality, 0);
    const args = {task: trusted.task, inputs: trusted.examples[0].inputs, preference: 'speed'};
    const ranked = await find(local, args);
    assert.deepEqual(new Set(ranked.slice(0, 2).map(item => item.id)), new Set([trusted.id, slower.id]));
    assert.equal(ranked[2].id, wrong.id);
    assert(ranked.slice(0, 2).every(item => Number.isFinite(item.verification.medianMs)));
    assert(ranked[0].verification.medianMs <= ranked[1].verification.medianMs);
    const result = await solve(local, {...args, instruction: '测量区域面积'}, undefined);
    assert.equal(result.status, 'executed');
    assert.equal(result.selected.verification.medianMs, ranked[0].verification.medianMs);
    assert.equal(result.result.outputs.areas[0].area_um2, 40);
    let modelRoutes = 0;
    const routed = await solve(local, {instruction: '把标过的每个框换成物理面积', inputs: args.inputs, preference: 'speed'}, async messages => {
        modelRoutes++;
        assert.equal(JSON.parse(messages[1].content).candidates[0].id, trusted.task);
        return {task: trusted.task};
    });
    assert.equal(modelRoutes, 1);
    assert.equal(routed.selected.verification.medianMs, ranked[0].verification.medianMs);
    assert.equal(routed.result.outputs.areas[0].area_um2, 40);
    await assert.rejects(local.run({ref: c.refOf(trusted), inputs: args.inputs, expected: {areas: []}}), /预期输出样例不匹配/);
    assert.equal(local.receipts().length, 2);
    const altered = structuredClone(trusted);
    altered.version = '1.0.1';
    altered.examples[0].id = 'author_failure';
    altered.examples[0].checks[0].equals = [];
    const draft = local.saveDraft({workflow: altered});
    await assert.rejects(local.publish(draft), /author_failure/);
});

test('typed automatic composition pins existing steps and a model can append a verified new step', async t => {
    const local = openLibrary(t, await setup(t));
    local.importBundle(bundle(base));
    local.importBundle(bundle(reportOnly));
    const target = {inputs: base.inputs, outputs: c.outputSchemas(extended), id: 'guest/composed', task: 'battery/cycle-report', title: '组合报告', preference: 'quality'};
    const composed = await compose(local, target);
    assert.deepEqual(composed.workflow.nodes.map(step => step.use), [c.refOf(base), c.refOf(reportOnly)]);
    const combined = local.saveDraft({workflow: composed.workflow});
    assert.equal((await local.run({id: combined.id, inputs: base.examples[0].inputs})).outputs.report.name, 'retention.csv');
    local.installSuite(suite(extended));
    const automatic = await solve(local, {instruction: '生成电池保持率报告', task: extended.task, inputs: base.examples[0].inputs});
    assert.equal(automatic.status, 'composed');
    assert.deepEqual(automatic.draft.workflow.nodes.map(step => step.use), [c.refOf(base), c.refOf(reportOnly)]);
    assert.equal(automatic.result.outputs.report.name, 'retention.csv');
    const source = c.refOf(base);
    const proposal = structuredClone(extended);
    proposal.id = 'guest/new-cycle-report';
    const privateRows = structuredClone(base.examples[0].inputs);
    privateRows.file.name = 'private-unpublished-samples.csv';
    const response = await solve(local, {instruction: '沿用现有循环质控，追加 CSV 报告', source, inputs: privateRows}, async () => ({workflow: structuredClone(proposal)}));
    assert.equal(response.status, 'draft');
    assert.equal(response.verification.successRate, 1);
    assert.equal(response.result.outputs.report.name, 'retention.csv');
    const published = await local.publish(response.draft);
    const shared = local.exportBundle(published.ref);
    assert.equal(JSON.stringify(shared).includes(privateRows.file.name), false);
    const bad = structuredClone(proposal);
    bad.nodes[1].inputs.retention.semantic = 'other.quantity.v1';
    assert.throws(() => local.saveDraft({workflow: bad}), /不兼容/);
    const changed = local.saveDraft({...response.draft, workflow: {...proposal, title: '修订'}});
    assert.equal(changed.revision, 2);
    assert.throws(() => local.saveDraft(response.draft), /草稿有更新/);
});

test('Codex stdio tools can import, look up, inspect and persist graphs in a shared library', async t => {
    const directory = await setup(t);
    const cli = path.join(projectRoot, 'app/workflows/cli.cjs');
    const child = spawn(process.execPath, [cli, '--library', directory, 'mcp'], {stdio: ['pipe', 'pipe', 'pipe']});
    t.after(() => child.kill());
    const replies = new Map();
    let next = 0;
    readline.createInterface({input: child.stdout}).on('line', line => {
        const message = JSON.parse(line);
        replies.get(message.id)?.(message);
    });
    const rpc = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++next;
        const timer = setTimeout(() => reject(Error('MCP reply timeout')), 5000);
        replies.set(id, value => { clearTimeout(timer); replies.delete(id); resolve(value); });
        child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
    });
    const call = async (name, args) => {
        const {result} = await rpc('tools/call', {name, arguments: args});
        assert.equal(result.isError, undefined, JSON.stringify(result));
        return result.structuredContent;
    };
    const initialized = await rpc('initialize', {protocolVersion: '2025-11-25'});
    assert.equal(initialized.result.serverInfo.name, 'nexo-workflows');
    const methods = await rpc('tools/list');
    assert.equal(methods.result.tools.some(item => item.name === 'workflow_test'), true);
    const {entry} = await call('workflow_import', {bundle: bundle(region)});
    assert.deepEqual((await call('workflow_read', {ref: entry})).workflow, region);
    const authored = {...region, id: 'guest/codex-authored', title: '由 Codex 修改的面积工具', parent: entry};
    const draft = await call('workflow_save_draft', {workflow: authored});
    assert.equal(draft.revision, 1);
    assert.equal((await call('workflow_read', {id: draft.id})).workflow.parent.digest, entry.digest);
    const agent = {format: 'nexo.agent/1', id: 'guest/area-assistant', version: '1.0.0', title: '面积换算', category: '图像',
        description: '使用标定值和坐标计算面积。', workflow: entry};
    const {ref} = await call('agent_create', {agent});
    const share = await call('agent_export', {ref});
    assert.deepEqual(share.workflow.entry, entry);
    assert.deepEqual((await call('agent_import', {bundle: share})).ref, ref);
    assert.deepEqual((await call('agent_list', {})).agents, [{agent, ref}]);
    const forbidden = await rpc('tools/call', {name: 'workflow_run', arguments: {ref: entry, inputs: {}, files: {image: '/etc/passwd'}}});
    assert.equal(forbidden.error.code, -32602);
    child.stdin.end();
    await new Promise((resolve, reject) => child.once('exit', code => code === 0 ? resolve() : reject(Error(`MCP exit ${code}`))));
});

test('catalog sharing validates package identity and HTTPS content fingerprints', async t => {
    const directory = await setup(t);
    const original = createService({projectRoot, directory: path.join(directory, 'origin')});
    const receiver = createService({projectRoot, directory: path.join(directory, 'receiver')});
    t.after(() => { original.close(); receiver.close(); });
    const {entry} = original.library.importBundle(bundle(region));
    const shared = await original.desktop.workflow_export_catalog({title: '外部目录', refs: [entry], path: path.join(directory, 'catalog')});
    const catalogPath = path.join(shared.path, 'index.nexocatalog');
    const file = shared.catalog.entries[0].file;
    const bytes = {[file]: await fs.readFile(path.join(shared.path, file)), 'index.nexocatalog': await fs.readFile(catalogPath)};
    t.mock.method(globalThis, 'fetch', async url => {
        assert.equal(url.origin, 'https://publish.example');
        assert.equal(url.hash, '');
        const response = bytes[path.basename(url.pathname)];
        assert.ok(response);
        return new Response(response);
    });
    const {catalog} = await receiver.desktop.workflow_browse_catalog({url: `https://publish.example/team/index.nexocatalog#sha256=${shared.sha256}`});
    assert.equal(catalog.title, '外部目录');
    assert.match(catalog.entries[0].url, /^https:\/\/publish\.example\/team\/.*#sha256=/);
    assert.deepEqual((await receiver.desktop.workflow_catalog_install({url: catalog.entries[0].url, ref: entry})).entry, entry);
    assert.deepEqual((await receiver.desktop.workflow_catalog_install({path: catalogPath, ref: entry})).entry, entry);
    await fs.appendFile(path.join(shared.path, file), ' ');
    await assert.rejects(receiver.desktop.workflow_catalog_install({path: catalogPath, ref: entry}), /指纹不符/);
    await assert.rejects(receiver.desktop.workflow_browse_catalog({url: `https://publish.example/team/index.nexocatalog#sha256=${'1'.repeat(64)}`}), /指纹不符/);
});

test('a model can select and revise the same workflow through the desktop agent API', async t => {
    const directory = await setup(t);
    const baseLibrary = openLibrary(t, directory);
    const testRunner = async ({source, inputs}) => {
        // Selective deterministic fixture for the model transport assertions.
        assert.match(source, /area_um2/);
        const {image, regions} = inputs;
        return {areas: regions.map(item => ({id: item.id, image_id: image.id,
            area_um2: (item.right - item.left) * (item.bottom - item.top) * image.pixel_um ** 2}))};
    };
    const service = createService({projectRoot, directory, executePython: testRunner});
    t.after(() => service.close());
    const {entry} = baseLibrary.importBundle(bundle(region));
    baseLibrary.installSuite(suite(region));
    const input = structuredClone(region.examples[0].inputs);
    let called = 0;
    const proposal = {...region, id: 'guest/model-edit', title: '改名后的面积工作流'};
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.match(String(url), /^https:\/\//);
        assert.equal(options.headers.Authorization, 'Bearer synthetic-test-only');
        const body = JSON.parse(options.body);
        assert.equal(body.response_format.type, 'json_object');
        called++;
        const result = called === 1 ? {task: region.task} : {workflow: proposal};
        return new Response(JSON.stringify({choices: [{finish_reason: 'stop', message: {content: JSON.stringify(result)}}]}));
    });
    service.desktop.workflow_model({model: 'deepseek-flash', apiKey: 'synthetic-test-only'});
    const invoked = await service.desktop.workflow_agent({instruction: '把区域换成面积', inputs: input});
    assert.equal(invoked.selected.digest, entry.digest);
    const first = service.library.saveDraft({workflow: {...region, id: 'guest/model-edit'}});
    const revised = await service.desktop.workflow_agent({instruction: '修改现有草稿的标题', source: {draft: first.id}});
    assert.equal(revised.draft.id, first.id);
    assert.equal(revised.draft.revision, first.revision + 1);
    assert.equal(revised.verification.successRate, 1);
    assert.equal(service.library.draft(first.id).workflow.title, proposal.title);
    assert.equal(called, 2);
});

test('extension conversation clarifies first, preserves computation on UI edits, and previews a draft without expected output', async t => {
    const directory = await setup(t);
    const handlers = {};
    const replies = [
        {question: '输出应保留哪种单位？'},
        {workflow: {...region, examples: []}, message: '已按平方微米搭建草稿。'},
        {presentation:{layout:'columns', accent:'blue', runLabel:'计算面积'}, message:'已更新预览。'},
    ];
    const close = require('../app/workflows/workbench-market.cjs').install({
        handlers, options:{dataRoot:directory, projectRoot, workflowData:directory},
        canRecommend: () => true, getRoot: () => directory,
        completeJSON: async messages => {
            const context = JSON.parse(messages[1].content);
            if (replies.length > 1) {
                assert.ok(context.runtimePackages.includes('scikit-learn==1.9.1'));
                assert.ok(context.runtimePackages.includes('faiss-cpu==1.14.3'));
            }
            if (replies.length === 2) assert.equal(context.history[1].text, '输出应保留哪种单位？');
            return replies.shift();
        },
    });
    t.after(close);
    const first = await handlers.marketAuthor({instruction:'我需要计算图像分区面积'});
    assert.equal(first.message,'输出应保留哪种单位？');
    assert.equal((await handlers.marketDrafts()).drafts.length,0);
    const built = await handlers.marketAuthor({instruction:'平方微米', history:[
        {role:'user',text:'我需要计算图像分区面积'},{role:'assistant',text:first.message},
    ]});
    assert.equal(built.verification.status,'untested');
    const {id, revision, workflow} = built.draft;
    const updated = await handlers.marketAuthor({id,revision,interface:'gradio',instruction:'两栏布局，蓝色，按钮叫计算面积'});
    assert.deepEqual(updated.draft.workflow.nodes,workflow.nodes);
    assert.equal(updated.draft.workflow.interface,'gradio');
    assert.equal(updated.draft.workflow.presentation.runLabel,'计算面积');
    await assert.rejects(handlers.marketPreviewDraft({id,revision,inputs:region.examples[0].inputs}),/草稿已更新/);
    if (process.env.NEXO_WORKFLOW_VERIFY_SANDBOX === '1') {
        const preview = await handlers.marketPreviewDraft({id,revision:updated.draft.revision,inputs:region.examples[0].inputs});
        assert.ok(preview.summary && Object.keys(preview.summary).length > 0);
    }
});

test('Gradio chat hides the named result card locally and sends only control details for other UI edits', async t => {
    const directory = await setup(t);
    const handlers = {};
    let modelAvailable = false, calls = 0;
    t.after(require('../app/workflows/workbench-market.cjs').install({
        handlers, options: {dataRoot: directory, projectRoot, workflowData: directory},
        canRecommend: () => modelAvailable,
        completeJSON: async (messages, signal, maxTokens) => {
            calls += 1;
            assert.equal(maxTokens, 1200);
            const context = JSON.parse(messages[1].content);
            assert.ok(context.outputs.some(port => port.id === 'summary' && port.label === '分析结果'));
            assert.ok(!messages[1].content.includes('"python"'));
            assert.deepEqual(context.current.hiddenOutputs, ['summary']);
            return context.instruction === '无效编辑'
                ? {presentation: {hiddenOutputs: ['missing_port']}}
                : {presentation: {runLabel: '提取原子列', accent: 'blue'}};
        },
    }));
    const workflow = require('../app/workflows/stem-workflow.cjs').definition({id: 'local/stem-test', version: '1.0.0'}, {gradio: true});
    const {id, revision} = handlers.marketSaveDraft({workflow});
    const hidden = await handlers.marketAuthor({id, revision, instruction: '去掉分析结果那个组件'});
    assert.equal(calls, 0);
    assert.equal(hidden.presentationOnly, true);
    assert.equal(hidden.draft.revision, revision + 1);
    assert.deepEqual(hidden.draft.workflow.presentation.hiddenOutputs, ['summary']);
    assert.deepEqual(hidden.draft.workflow.nodes, workflow.nodes);
    assert.deepEqual(hidden.draft.workflow.outputs, workflow.outputs);
    assert.deepEqual(hidden.draft.workflow.examples, workflow.examples);
    await assert.rejects(handlers.marketAuthor({id, revision, instruction: '恢复分析结果'}), /草稿已更新/);
    modelAvailable = true;
    const recolored = await handlers.marketAuthor({id, revision: hidden.draft.revision, instruction: '按钮叫提取原子列，换成蓝色'});
    assert.deepEqual(recolored.draft.workflow.presentation, {hiddenOutputs: ['summary'], runLabel: '提取原子列', accent: 'blue'});
    await assert.rejects(handlers.marketAuthor({id, revision: recolored.draft.revision, instruction: '无效编辑'}), /有效的输出端口/);
    assert.equal(handlers.marketReadDraft({id}).revision, recolored.draft.revision);
    const restored = await handlers.marketAuthor({id, revision: recolored.draft.revision, instruction: '恢复「分析结果」组件'});
    assert.equal(calls, 2);
    assert.deepEqual(restored.draft.workflow.presentation.hiddenOutputs, []);
    assert.deepEqual(restored.draft.workflow.outputs, workflow.outputs);
});

test('a failed draft step carries its exception and logs into the computational revision', async t => {
    const directory = await setup(t);
    const {runTrial} = require('../app/workflows/draft-trial.cjs');
    const {reviseDraft, reportsRunFailure} = require('../app/workflows/draft-revision.cjs');
    const workflow = structuredClone(region);
    const node = workflow.nodes.find(value => value.python);
    workflow.examples = [];
    const marker = '# raise in legacy parser';
    node.python.source += '\n' + marker;
    const library = createLibrary({directory, projectRoot, executePython: async () => {
        throw Object.assign(Error('ValueError: invalid test input'), {
            diagnostics: {stdout: 'read sample', stderr: 'parser warning', frames: [{function:'run',line:3}]},
        });
    }});
    t.after(() => library.close());
    const draft = library.saveDraft({workflow});
    await assert.rejects(runTrial(library, draft, region.examples[0].inputs), /invalid test input/);
    const last = library.lastTrial(draft.id);
    assert.equal(last.status, 'failed');
    assert.deepEqual(last.failure.step.path, [node.id]);
    assert.equal(last.failure.stdout, 'read sample');
    assert.equal(last.failure.stderr, 'parser warning');
    assert.equal(last.failure.frames[0].line, 3);
    assert.equal(reportsRunFailure('无法运行，修复一下'), true);
    let calls = 0;
    const revised = await reviseDraft(library, draft, {instruction:'无法运行，修复一下'}, async messages => {
        const evidence = JSON.parse(messages[1].content);
        assert.equal(evidence.lastRun.error, 'ValueError: invalid test input');
        calls++;
        if (calls === 1) return {patch:{title:'Only a new label'}};
        assert.match(evidence.correction.error, /实际处理步骤/);
        return {patch:{nodes:{[node.id]:{pythonEdits:[{find:marker,replace:'# parser repaired'}]}}}};
    }, {requireComputation:true, trials:{last, message:data=>JSON.stringify({...data,lastRun:last.failure})}});
    assert.equal(calls, 2);
    assert.equal(revised.draft.revision, draft.revision + 1);
    assert.equal(library.lastTrial(draft.id), undefined);
    library.saveTrial(draft, Date.now(), last);
    assert.equal(library.lastTrial(draft.id), undefined);
});

test('file trials keep the recorded sample roles and require both files for a new comparison', async t => {
    const directory = await setup(t);
    const samples = path.join(directory, 'samples');
    await fs.mkdir(samples);
    const treated = path.join(samples, 'A.csv'), control = path.join(samples, 'B.csv');
    await fs.writeFile(treated, 'x,y\n1,11\n');
    await fs.writeFile(control, 'x,y\n1,3\n');
    const csv = {type: 'file', extensions: ['csv']};
    const workflow = {inputs: {control: csv, treated: csv}, outputs: {difference: {schema: {type:'number'}}}};
    const failed = {status: 'failed', files: {control, treated}};
    const library = {
        lastTrial: () => failed,
        async runWorkflow(expected, inputs) {
            assert.equal(expected, workflow);
            assert.equal(inputs.control.name, 'B.csv');
            assert.equal(inputs.treated.name, 'A.csv');
            return {outputs: {difference: 8}};
        },
    };
    const {prepareTrials} = require('../app/workflows/draft-trial.cjs');
    const active = {id: 'draft-example', workflow};
    const resumed = await prepareTrials({library, active, paths: [samples], instruction: '保持组别原样，修好后再试一次', directory, projectRoot});
    assert.deepEqual(resumed.context.lastRun.fixtures, {control: 'sample_2', treated: 'sample_1'});
    const verified = await resumed.verify(workflow);
    assert.equal(verified.preview.summary.difference, 8);
    assert.deepEqual(verified.files, failed.files);
    const missing = await prepareTrials({library, active, paths: [treated], instruction: '先试跑这个文件', directory, projectRoot});
    await assert.rejects(missing.verify(workflow), /为各输入端口分配匹配的测试文件/);
    await assert.rejects(resumed.verify(workflow, [{file:'sample_1'}]), /试跑端口包含未知字段/);
    const single = {inputs:{measurement:csv},outputs:{difference:{schema:{type:'number'}}}};
    const only = await prepareTrials({library:{async runWorkflow(_workflow, inputs) {
        assert.equal(inputs.measurement.name, 'A.csv');
        return {outputs:{difference:11}};
    }}, paths:[treated], instruction:'试跑测量数据', directory, projectRoot});
    assert.equal((await only.verify(single, [{file:'sample_1'}])).preview.summary.difference, 11);
});

test('instrument text fixtures expose the end of a long header followed by data, and skip binary bytes', async t => {
    const directory = await setup(t);
    const file = path.join(directory, 'measurement.dat'), binary = path.join(directory, 'binary.dat');
    await fs.writeFile(file, 'NIST Calibration\n' + 'metadata\n'.repeat(150) + 'Data:     y      x\n0.1  0.2\n');
    await fs.writeFile(binary, Buffer.from([0x01, 0x00, 0x02]));
    const {prepareTrials} = require('../app/workflows/draft-trial.cjs');
    const trial = await prepareTrials({library: {}, paths: [file, binary], instruction: '读取测量文件', directory, projectRoot});
    const [readable, unreadable] = trial.context.fixtures;
    assert.match(readable.data.sample, /^NIST Calibration/);
    assert.match(readable.data.sampleEnd, /Data:\s+y\s+x\n0.1\s+0.2/);
    assert.ok(!unreadable.data);
});

test('battery workflow chat explains that missing retention has excluded cycles', () => {
    const {description} = require('../app/workflows/chat-capabilities.cjs');
    const result = {summary: {retention: {count:0, rows:[]}, excluded:{count:1, rows:[{reason:'容量回退'}]}}, receipt:{id:'run'}, milliseconds:1};
    const message = description({title:'Cycling',version:1}, result);
    assert.match(message.text, /0 个完整循环 · 1 个排除循环/);
    assert.match(message.text, /容量回退/);
});

test('the bundled workflow interpreter runs scientific and retrieval libraries together',
    {skip: process.env.NEXO_WORKFLOW_VERIFY_SANDBOX !== '1'}, async t => {
    const worker = createPythonExecutor({projectRoot, directory: await setup(t)});
    const {runtimePackages} = require('../app/workflows/library.cjs');
    const direct = ['numpy','scipy','pandas','matplotlib','scikit-learn','scikit-image','h5py','lmfit','sympy','rank-bm25','faiss-cpu'];
    const requires = runtimePackages.filter(item => direct.includes(item.split('==')[0]));
    assert.equal(requires.length,direct.length);
    const result = await worker({requires, inputs:{}, source:`
import io
import numpy as np
import pandas as pd
from scipy.ndimage import uniform_filter
from skimage.filters import gaussian
from sklearn.feature_extraction.text import TfidfVectorizer
import matplotlib.pyplot as plt
import h5py
from lmfit.models import LinearModel
from sympy import Symbol, diff
from rank_bm25 import BM25Plus
import faiss

def run(inputs):
    documents = ['electrochemistry capacity', 'electron microscopy']
    vectors = TfidfVectorizer().fit_transform(documents).toarray().astype('float32')
    index = faiss.IndexFlatIP(vectors.shape[1])
    index.add(vectors)
    _, hit = index.search(vectors[:1], 1)
    lex = BM25Plus([doc.split() for doc in documents]).get_top_n(['microscopy'],documents,n=1)
    image = gaussian(uniform_filter(np.ones((4,4)), 2))
    with h5py.File(io.BytesIO(), 'w') as hdf:
        hdf['image'] = image
        mean = float(hdf['image'][:].mean())
    fig, ax = plt.subplots()
    ax.plot(pd.Series([1, 3, 5]))
    plot = io.BytesIO()
    fig.savefig(plot, format='png')
    x = Symbol('x')
    slope = LinearModel().fit([1,3,5], x=[0,1,2], slope=1, intercept=0).best_values['slope']
    return {'nearest':int(hit[0,0]),'lexical':lex[0],'mean':mean,'slope':round(slope,8),
            'formula':str(diff(x**2,x)), 'png':plot.getvalue().startswith(bytes([137,80,78,71]))}
`});
    assert.deepEqual(result,{nearest:0, lexical:'electron microscopy',mean:1,slope:2,formula:'2*x',png:true});
});

test('macOS workflow subprocess cannot read or write another workspace', {skip: process.env.NEXO_WORKFLOW_VERIFY_SANDBOX !== '1'}, async t => {
    const directory = await setup(t);
    const privateFile = path.join(directory, 'private.txt');
    await fs.writeFile(privateFile, 'synthetic secret');
    const worker = createPythonExecutor({projectRoot, directory});
    const evidence = await worker({inputs: {file: privateFile}, source: `
import os
import socket

def blocked(function):
    try:
        function()
    except PermissionError:
        return True
    return False

def run(inputs):
    return {'readBlocked': blocked(lambda: open(inputs['file']).read()),
            'writeBlocked': blocked(lambda: open(inputs['file'] + '.out', 'w')),
            'socketBlocked': blocked(lambda: socket.socket().connect(('127.0.0.1', 9))),
            'keyAbsent': 'NEXO_MODEL_API_KEY' not in os.environ}
`});
    assert.deepEqual(evidence, {readBlocked: true, writeBlocked: true, socketBlocked: true, keyAbsent: true});
    assert.equal(await fs.readFile(privateFile, 'utf8'), 'synthetic secret');
});

test('canvas components retain real connections, portable controls and separate verification on another machine', async t => {
    const {palette, addComponent} = require('../app/workflows/components.cjs');
    const origin = openLibrary(t, await setup(t));
    const recipient = openLibrary(t, await setup(t));
    assert.equal(palette().length, 6);
    const add = (workflow, component, selected) => addComponent({workflow, component, selected, resolve: origin.resolve}).workflow;
    let document = add(undefined, 'read');
    document = add(document, 'process', 'read');
    document = add(document, 'plot', 'process');
    document = add(document, 'export', 'process');
    document = add(document, 'parameter', 'export');
    document = add(document, 'custom', 'read');
    assert.equal(document.nodes[2].bind.values.from, 'process.sorted');
    assert.equal(document.nodes[3].bind.values.from, 'process.sorted');
    assert.equal(document.interface, 'form');
    const draft = origin.saveDraft({workflow: document});
    const published = await origin.publish({id: draft.id, revision: draft.revision});
    const agent = origin.createAgent({format: 'nexo.agent/1', id: 'local/numeric-agent', version: '1.0.0', title: '数值分析', description: '验证组合',
        category: '数据处理', workflow: published.ref});
    recipient.installAgent(origin.packAgent(origin.resolveAgent(agent.ref)));
    const copy = recipient.resolve(published.ref);
    assert.deepEqual(copy, document);
    const run = await recipient.run({ref: published.ref, inputs: {file: {name: 'measurement.csv', base64: Buffer.from('7\n2\n5').toString('base64')}, value: 2}});
    assert.deepEqual(run.outputs.sorted, [2, 5, 7]);
    assert.equal(run.outputs.parameter, 2);
    assert.equal(Buffer.from(run.outputs.csv.base64, 'base64').toString(), '2\n5\n7\n');
    assert.match(Buffer.from(run.outputs.chart.base64, 'base64').toString(), /<polyline/);
    assert.throws(() => c.definition({...copy, interface: 'foreign'}), /界面/);
});

test('market authoring endpoints restrict a multi-node edit and run an installed Agent form without a provider call',
    {skip: process.env.NEXO_WORKFLOW_VERIFY_SANDBOX !== '1'}, async t => {
        const directory = await setup(t);
        const handlers = {}, sessions = new Map();
        const calls = [];
        let proposal;
        const close = require('../app/workflows/workbench-market.cjs').install({
            handlers, options: {workflowData: directory, projectRoot, dataRoot: directory},
            activeCalls: new Map(), current: id => sessions.get(id), publicSession: s => s,
            createSession() {
                const session = {id: 'demo', messages: []};
                sessions.set(session.id, session);
                return session;
            },
            progress() {}, saveSessions: async () => {}, getRoot: () => directory,
            completeJSON: async messages => { calls.push(messages); return proposal; },
        });
        t.after(close);
        let {draft} = handlers.marketAddComponent({component: 'parameter'});
        const appended = handlers.marketAddComponent({id: draft.id, revision: draft.revision, component: 'process'});
        draft = handlers.marketAddComponent({id: draft.id, revision: appended.draft.revision, component: 'custom', selected: 'process'}).draft;
        proposal = {patches: {custom: {title: '越界修改'}}};
        const args = {id: draft.id, revision: draft.revision, nodeIds: ['parameter', 'process'], instruction: '仅更新选择的名称'};
        await assert.rejects(handlers.marketRefineNode(args), /字段/);
        assert.equal(handlers.marketReadDraft({id: draft.id}).revision, draft.revision);
        proposal = {patches: {parameter: {title: '实验温度'}, process: {title: '数值升序'}}};
        const refined = await handlers.marketRefineNode(args);
        assert.equal(refined.verification.successRate, 1);
        assert.equal(refined.draft.workflow.nodes[2].title, '自定义 Python');
        const context = JSON.parse(calls.at(-1)[1].content);
        assert(!context.workflow.nodes.find(n => n.id === 'custom').python);
        const {installedAgent} = await handlers.marketPublishDraft({id: draft.id, revision: refined.draft.revision, agentCategory: '数据处理'});
        const session = await handlers.marketStart({ref: installedAgent.ref});
        assert.deepEqual(session.messages, []);
        assert.equal(session.marketAgent.interface, 'form');
        assert.equal(session.marketAgent.inputs.value.type, 'number');
        const before = calls.length;
        const result = await handlers.marketRun({id: session.id, inputs: {value: 20, values: [8, 2]}});
        assert.equal(calls.length, before);
        assert.ok(result.messages.at(-1).marketResult.receipt);
        assert.match(result.messages.at(-1).text, /20/);

        const first = handlers.marketAddComponent({component: 'input'}).draft;
        let generic = handlers.marketAddComponent({id: first.id, revision: first.revision, component: 'transform', selected: 'input'}).draft;
        await assert.rejects(handlers.marketTestDraft({id: generic.id}), /定义/);
        const number = {type: 'number'};
        const identity = {title: '温度输入', input: number, output: number, examples: [{id: 'sample', input: 4, output: 4}],
            python: {requires: [], source: 'def run(inputs):\n    return {"result": inputs["value"]}'}};
        proposal = {patch: identity};
        generic = (await handlers.marketRefineNode({id: generic.id, revision: generic.revision,
            nodeIds: ['input'], instruction: '接收数值温度'})).draft;
        assert.deepEqual(generic.workflow.nodes[1].inputs.value, number);
        assert.equal(generic.workflow.nodes[1].bind.value.from, 'input.result');
        proposal = {patches: {transform: {...identity, title: '温度加倍', examples: [{id: 'sample', output: 8}],
            python: {requires: [], source: 'def run(inputs):\n    return {"result": 2 * inputs["value"]}'}}}};
        const ready = await handlers.marketRefineNode({id: generic.id, revision: generic.revision,
            nodeIds: ['transform'], instruction: '将输入乘以二'});
        assert.equal(ready.verification.successRate, 1);
        const packaged = await handlers.marketPublishDraft({id: generic.id, revision: ready.draft.revision, agentCategory: '测试'});
        const active = await handlers.marketStart({ref: packaged.installedAgent.ref});
        const beforeSample = calls.length;
        const replay = await handlers.marketRun({id: active.id, exampleId: active.marketAgent.exampleId});
        assert.equal(calls.length, beforeSample);
        assert.equal(replay.messages.at(-1).marketResult.preview.result_2, 8);
    });
