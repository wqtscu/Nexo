'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const c = require('./contract.cjs');
const {execute, createPythonExecutor} = require('./execute.cjs');
const agents = require('./agent-package.cjs');
const {summarize} = require('./run-summary.cjs');
const previews = require('./market-examples.cjs');

const runtimePackages = fs.readFileSync(path.resolve(__dirname, '../../requirements-verified.txt'), 'utf8')
    .split(/\r?\n/u).filter(line => /^[\w.-]+==[\w.+-]+$/u.test(line));
const keyOf = value => `${value.id}@${value.version}`;
const payload = row => row && JSON.parse(row.document);
function retainedParameter(value, schema) {
    if (schema?.type === 'file') {
        const bytes = Buffer.from(value.base64, 'base64');
        return {name: value.name, sha256: c.sha256(bytes), bytes: bytes.length};
    }
    if (Array.isArray(value)) return value.map(item => retainedParameter(item, schema?.items));
    if (c.object(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) =>
        [key, retainedParameter(item, schema?.properties?.[key])]));
    return value;
}

const compareVersion = (a, b) => {
    const earlier = a.split('.').map(Number), later = b.split('.').map(Number);
    return earlier[0] - later[0] || earlier[1] - later[1] || earlier[2] - later[2];
};

function references(workflow) {
    return [...workflow.nodes.flatMap(node => node.use ? [node.use] : []), ...(workflow.parent ? [workflow.parent] : [])];
}

function fitsTask(workflow, task) {
    const entriesFit = (provided, needed) => Object.keys(provided).length === Object.keys(needed).length
        && Object.entries(needed).every(([key, spec]) => c.own(provided, key) && c.compatible(provided[key], spec));
    return workflow.task === task.id && entriesFit(task.inputs, workflow.inputs) && entriesFit(c.outputSchemas(workflow), task.outputs);
}

function checkedGraphs(workflows, resolve) {
    const done = new Set(), visiting = new Set();
    function visit(workflow, depth) {
        const key = keyOf(workflow);
        c.requireThat(depth <= 12 && !visiting.has(key), '工作流依赖存在循环或引用层级过深');
        if (done.has(key)) return;
        visiting.add(key);
        for (const ref of references(workflow)) visit(resolve(ref), depth + 1);
        c.graph(workflow, resolve);
        visiting.delete(key);
        done.add(key);
        c.requireThat(done.size <= c.limits.packages, '工作流依赖数量超过限制');
    }
    for (const workflow of workflows) visit(workflow, 0);
}

function locate(value, path = []) {
    for (const key of path) {
        if (!value || typeof value !== 'object' || !c.own(value, key)) return undefined;
        value = value[key];
    }
    return value;
}

function matches(actual, {equals, tolerance}) {
    if (actual === undefined) return false;
    if (tolerance !== undefined) return typeof actual === 'number' && Math.abs(actual - equals) <= tolerance;
    return c.canonical(actual) === c.canonical(equals);
}

function observedText(value, length) {
    return value.replace(/(?:\/Users\/|\/private\/|\/var\/folders\/)[^\s"'<>]+/gu, '[路径]')
        .replace(/[A-Za-z0-9+/=_-]{96,}/gu, '[数据片段]').slice(0, length);
}

function observedValue(value, depth = 0) {
    if (value === undefined) return {missing: true};
    if (typeof value === 'string') return observedText(value, 160);
    if (value === null || typeof value !== 'object') return value;
    if (depth >= 3) return {type: Array.isArray(value) ? 'array' : 'object'};
    if (Array.isArray(value)) {
        const first = value.slice(0, 8).map(item => observedValue(item, depth + 1));
        return value.length <= 8 ? first : {count: value.length, first};
    }
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'base64').slice(0, 8)
        .map(([key, item]) => [key, observedValue(item, depth + 1)]));
}

function median(values) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle] + sorted[middle - 1]) / 2;
}

function createLibrary({directory, projectRoot, pythonCommand, executePython}) {
    c.requireThat(path.isAbsolute(directory), '工作流库需要绝对目录');
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    const database = new DatabaseSync(path.join(directory, 'workflows.sqlite'));
    database.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS workflows (key TEXT PRIMARY KEY, id TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS unlisted_workflows (digest TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS suites (key TEXT PRIMARY KEY, id TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS draft_trials (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, started INTEGER NOT NULL, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS benchmarks (workflow TEXT NOT NULL, suite TEXT NOT NULL, environment TEXT NOT NULL,
            document TEXT NOT NULL, PRIMARY KEY (workflow, suite, environment));
        CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, created INTEGER NOT NULL, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS run_contexts (id TEXT PRIMARY KEY, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS example_previews (workflow TEXT PRIMARY KEY, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS agents (key TEXT PRIMARY KEY, digest TEXT NOT NULL, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS run_outputs (id TEXT PRIMARY KEY, document TEXT NOT NULL);`);
    const replay = require('./replay-storage.cjs').replayStorage(database);
    const saveWorkflow = database.prepare('INSERT OR IGNORE INTO workflows VALUES (?, ?, ?, ?)');
    const lookupWorkflow = database.prepare('SELECT digest, document FROM workflows WHERE key = ?');
    const lookupDraft = database.prepare('SELECT revision, document FROM drafts WHERE id = ?');
    const getSetting = key => database.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    const configuredPython = () => getSetting('packagePython') || '';
    executePython ??= createPythonExecutor({directory, projectRoot, pythonCommand, configuredPython});

    function modelInputs(ref) {
        return JSON.parse(getSetting('models:'+ref.digest) || '{}');
    }

    function modelConfiguration(ref) {
        const ports=Object.fromEntries(Object.entries(resolve(ref).inputs).filter(([,spec])=>c.isModelPort(spec)));
        const configured=modelInputs(ref);
        const parameters={},files={};
        for (const [key,value] of Object.entries(configured)) {
            if (ports[key].type==='file') files[key]={name:value.name,sha256:c.sha256(Buffer.from(value.base64,'base64'))};
            else parameters[key]=value;
        }
        return {ports,parameters,files};
    }

    function configureModel(ref, inputs, clear=false) {
        const ports=Object.fromEntries(Object.entries(resolve(ref).inputs).filter(([,spec])=>c.isModelPort(spec)));
        c.keys(inputs,Object.keys(ports),'模型配置');
        for (const [key,value] of Object.entries(inputs)) c.assertValue(value,ports[key],key);
        atomic(()=>{
            const key='models:'+ref.digest;
            if (clear) database.prepare('DELETE FROM settings WHERE key=?').run(key);
            else database.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value')
                .run(key,JSON.stringify({...modelInputs(ref),...inputs}));
        });
        return modelConfiguration(ref);
    }

    function selectPython(file) {
        if (file) {
            c.requireThat(typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0'), '请选择独立 Python 环境中的解释器');
            c.requireThat(/^python(?:3(?:\.\d+)?)?$/.test(path.basename(file)) && fs.statSync(file).isFile(), '请选择 Python 可执行文件，例如 python3');
            fs.accessSync(file, fs.constants.X_OK);
        }
        database.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value').run('packagePython', file || '');
        return {path: configuredPython()};
    }

    function atomic(update) {
        database.exec('BEGIN IMMEDIATE');
        try {
            const result = update();
            database.exec('COMMIT');
            return result;
        } catch (error) {
            database.exec('ROLLBACK');
            throw error;
        }
    }

    function resolve(ref) {
        c.ref(ref);
        const stored = lookupWorkflow.get(keyOf(ref));
        c.requireThat(stored && ref.digest === stored.digest, `缺少工作流的确切版本 ${keyOf(ref)}`);
        return payload(stored);
    }

    function all() {
        return database.prepare(`SELECT document FROM workflows WHERE digest NOT IN (SELECT digest FROM unlisted_workflows)
            ORDER BY id, key`).all().map(payload);
    }

    function save(workflow) {
        const ref = c.refOf(workflow);
        const existing = lookupWorkflow.get(keyOf(ref));
        c.requireThat(!existing || existing.digest === ref.digest, `已安装的 ${keyOf(ref)} 内容不同。请发布新版本`);
        saveWorkflow.run(keyOf(ref), ref.id, ref.digest, JSON.stringify(workflow));
        return ref;
    }

    function checkBundle(bundle) {
        c.json(bundle, '工作流包');
        c.keys(bundle, ['format', 'entry', 'workflows'], '工作流包');
        c.requireThat(bundle.format === 'nexo.bundle/1' && Array.isArray(bundle.workflows) && bundle.workflows.length > 0
            && bundle.workflows.length <= c.limits.packages && Buffer.byteLength(JSON.stringify(bundle)) <= c.limits.document, '工作流包格式或大小无效');
        const entry = c.ref(bundle.entry);
        const pending = new Map();
        for (const workflow of bundle.workflows) {
            c.definition(workflow);
            const ref = c.refOf(workflow);
            c.requireThat(!pending.has(keyOf(ref)), `包内有重复版本 ${keyOf(ref)}`);
            pending.set(keyOf(ref), {workflow, ref});
        }
        c.requireThat(pending.get(keyOf(entry))?.ref.digest === entry.digest, '工作流包的入口指纹不符');
        function fromBundle(ref) {
            const item = pending.get(keyOf(ref));
            c.requireThat(item?.ref.digest === ref.digest, `工作流包缺少已锁定的依赖 ${keyOf(ref)}`);
            return item.workflow;
        }
        checkedGraphs([...pending.values()].map(item => item.workflow), fromBundle);
        const included = new Set();
        function collect(ref) {
            if (included.has(keyOf(ref))) return;
            included.add(keyOf(ref));
            for (const dep of references(fromBundle(ref))) collect(dep);
        }
        collect(entry);
        c.requireThat(included.size === pending.size, '工作流包包含入口无法访问的其他版本');
        return {entry, pending, workflow: fromBundle(entry)};
    }

    function importBundle(bundle) {
        const {entry, pending} = checkBundle(bundle);
        return atomic(() => {
            for (const {workflow} of pending.values()) save(workflow);
            return {entry, installed: [...pending.values()].map(item => item.ref)};
        });
    }

    const exampleOutput = database.prepare('SELECT document FROM example_previews WHERE workflow = ?');
    function saveExample(workflow, sample, outputs) {
        const first = workflow.examples?.[0];
        if (!first || sample.id !== first.id || c.digest(first.inputs) !== c.digest(sample.inputs)) return;
        const key = c.digest(workflow);
        if (previews.bundled[key]) return;
        database.prepare('INSERT OR REPLACE INTO example_previews VALUES (?, ?)').run(key, JSON.stringify(previews.resultTables(workflow, outputs)));
    }

    function inspectAgent(document) {
        const {agent, workflow: bundle} = agents.bundle(document);
        const {workflow, pending} = checkBundle(bundle);
        const requirements = [...new Set([...pending.values()].flatMap(item =>
            item.workflow.nodes.flatMap(node => node.python?.requires || [])))].sort();
        const diagram = {inputs: workflow.inputs, outputs: workflow.outputs,
            nodes: workflow.nodes.map(({id, title, bind, use}) => ({id, title, bind, ...(use ? {use} : {})}))};
        return {agent, ref: c.refOf(agent), workflow: summary(workflow), requirements, diagram, example: previews.marketExample(workflow, bundle.entry.digest, payload(exampleOutput.get(bundle.entry.digest)))};
    }

    function saveAgent(agent) {
        const ref = c.refOf(agent), key = keyOf(ref);
        const stored = database.prepare('SELECT digest FROM agents WHERE key = ?').get(key);
        c.requireThat(!stored || stored.digest === ref.digest, `已安装的 Agent ${key} 内容不同，请发布新版本`);
        database.prepare('INSERT OR IGNORE INTO agents VALUES (?, ?, ?)').run(key, ref.digest, JSON.stringify(agent));
        database.prepare('DELETE FROM unlisted_workflows WHERE digest = ?').run(agent.workflow.digest);
        return {agent, ref};
    }

    function installAgent(document) {
        const {agent, workflow} = agents.bundle(document);
        const {pending} = checkBundle(workflow);
        return atomic(() => {
            for (const item of pending.values()) save(item.workflow);
            return saveAgent(agent);
        });
    }

    function installedAgents() {
        return database.prepare('SELECT document FROM agents ORDER BY key').all().map(row => {
            const agent = payload(row);
            return {agent, ref: c.refOf(agent)};
        });
    }

    function resolveAgent(ref) {
        c.ref(ref);
        const stored = database.prepare('SELECT digest, document FROM agents WHERE key = ?').get(keyOf(ref));
        c.requireThat(stored?.digest === ref.digest, '请先安装此 Agent 的确切版本');
        return payload(stored);
    }

    function packAgent(agent) {
        agents.definition(agent);
        return agents.bundle({format: 'nexo.agent-bundle/1', agent, workflow: exportBundle(agent.workflow)});
    }

    function createAgent(agent) {
        // Validate that the immutable reference can also be distributed.
        packAgent(agent);
        return atomic(() => saveAgent(agent));
    }

    function exportBundle(entry) {
        const packages = new Map();
        function collect(ref) {
            if (packages.has(keyOf(ref))) return;
            const workflow = resolve(ref);
            packages.set(keyOf(ref), workflow);
            for (const dependency of references(workflow)) collect(dependency);
        }
        collect(entry);
        const bundle = {format: 'nexo.bundle/1', entry, workflows: [...packages.values()]};
        c.requireThat(packages.size <= c.limits.packages && Buffer.byteLength(JSON.stringify(bundle)) <= c.limits.document, '工作流包超过导出限额');
        return bundle;
    }

    function saveDraft({workflow, id, revision}, creationKey) {
        c.definition(workflow);
        checkedGraphs([workflow], resolve);
        if (id === undefined) {
            id = creationKey || randomUUID();
            if (creationKey && lookupDraft.get(id)) {
                const previous = draft(id);
                c.requireThat(c.digest(previous.workflow) === c.digest(workflow), '同一次建立请求已保存其他修订');
                return previous;
            }
            database.prepare('INSERT INTO drafts VALUES (?, 1, ?)').run(id, JSON.stringify(workflow));
            return {id, revision: 1, workflow};
        }
        c.requireThat(typeof id === 'string' && Number.isSafeInteger(revision) && revision > 0, '保存草稿需要当前工作流修订号');
        const result = database.prepare('UPDATE drafts SET revision = revision + 1, document = ? WHERE id = ? AND revision = ?')
            .run(JSON.stringify(workflow), id, revision);
        c.requireThat(result.changes === 1, '草稿有更新。请重新读取当前修订后再保存');
        return {id, revision: revision + 1, workflow};
    }

    function draft(id) {
        c.requireThat(typeof id === 'string', '需要草稿 ID');
        const row = lookupDraft.get(id);
        c.requireThat(row, '找不到工作流草稿');
        return {id, revision: row.revision, workflow: payload(row)};
    }

    function saveTrial({id, revision}, started, trial) {
        database.prepare(`INSERT INTO draft_trials
            SELECT id, revision, ?, ? FROM drafts WHERE id = ? AND revision = ?
            ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, started=excluded.started, document=excluded.document
            WHERE excluded.revision > draft_trials.revision OR excluded.started >= draft_trials.started`)
            .run(started, JSON.stringify(trial), id, revision);
    }

    function lastTrial(id) {
        return payload(database.prepare(`SELECT trial.document FROM draft_trials trial
            JOIN drafts draft ON draft.id = trial.id AND draft.revision = trial.revision WHERE trial.id = ?`).get(id));
    }

    function replaceDraftNode({id, revision, nodeId, node}) {
        const current = draft(id);
        c.requireThat(current.revision === revision, '草稿已在另一窗口更新，请重新读取');
        c.requireThat(c.object(node) && node.id === nodeId && current.workflow.nodes.some(item => item.id === nodeId), '只可替换所选节点，节点标识须保持一致');
        const workflow = {...current.workflow, nodes: current.workflow.nodes.map(item => item.id === nodeId ? node : item)};
        return saveDraft({workflow, id, revision});
    }

    function installSuite(suite) {
        c.suite(suite);
        const ref = c.refOf(suite);
        return atomic(() => {
            const stored = database.prepare('SELECT digest FROM suites WHERE key = ?').get(keyOf(ref));
            c.requireThat(!stored || stored.digest === ref.digest, '同版本的任务验收标准内容不同');
            database.prepare('INSERT OR IGNORE INTO suites VALUES (?, ?, ?, ?)').run(keyOf(ref), ref.id, ref.digest, JSON.stringify(suite));
            return {suite: ref};
        });
    }

    function suites() {
        return database.prepare('SELECT document FROM suites ORDER BY key').all().map(payload);
    }

    function task(id) {
        return database.prepare('SELECT document FROM suites WHERE id = ?').all(id).map(payload)
            .sort((a, b) => compareVersion(b.version, a.version))[0];
    }

    async function evaluate(workflow, cases, signal, {observations = false} = {}) {
        const results = [];
        for (const sample of cases) {
            signal?.throwIfAborted();
            try {
                const run = await execute(workflow, sample.inputs, {resolve, executePython, signal});
                const differences = [];
                const checks = sample.checks.map(check => {
                    const actual = locate(run.outputs[check.port], check.path);
                    const passed = matches(actual, check);
                    if (observations && !passed && differences.length < 8 && !check.path?.includes('base64')) differences.push({port: check.port,
                        path: check.path || [], expected: observedValue(check.equals), actual: observedValue(actual),
                        ...(check.tolerance !== undefined ? {tolerance: check.tolerance} : {})});
                    return {port: check.port, path: check.path || [], passed};
                });
                const passed = checks.every(check => check.passed);
                if (passed) saveExample(workflow, sample, run.outputs);
                results.push({id: sample.id, passed, checks, milliseconds: run.milliseconds,
                    ...(differences.length ? {differences, inputs: observedValue(sample.inputs)} : {})});
            } catch (error) {
                signal?.throwIfAborted();
                const message = String(error.message || error);
                results.push({id: sample.id, passed: false, error: observations ? observedText(message, 1200) : message.slice(0, 1200), milliseconds: null,
                    ...(observations ? {inputs: observedValue(sample.inputs), ...(error.workflowStep ? {step: error.workflowStep} : {})} : {}),
                    checks: sample.checks.map(check => ({port: check.port, path: check.path || [], passed: false}))});
            }
        }
        const passed = results.filter(result => result.passed);
        const checks = results.flatMap(result => result.checks);
        return {cases: results, quality: checks.length ? checks.filter(check => check.passed).length / checks.length : null,
            successRate: results.length ? passed.length / results.length : null, medianMs: median(passed.map(result => result.milliseconds))};
    }

    const environment = () => executePython.environmentKey?.() || 'test-executor';

    async function benchmark(id, signal, {missingOnly = false} = {}) {
        const shared = task(id);
        c.requireThat(shared, '请先安装此任务的共同验收标准');
        const candidates = all().filter(workflow => fitsTask(workflow, shared));
        const env = await environment();
        const sharedRef = c.refOf(shared);
        const lookup = database.prepare('SELECT document FROM benchmarks WHERE workflow = ? AND suite = ? AND environment = ?');
        const reports = [];
        for (const workflow of candidates) {
            const ref = c.refOf(workflow);
            if (missingOnly && lookup.get(ref.digest, sharedRef.digest, env)) continue;
            const result = {workflow: ref, suite: sharedRef, environment: env, ...await evaluate(workflow, shared.cases, signal)};
            reports.push(result);
        }
        atomic(() => {
            const upsert = database.prepare(`INSERT INTO benchmarks VALUES (?, ?, ?, ?)
                ON CONFLICT (workflow, suite, environment) DO UPDATE SET document=excluded.document`);
            for (const result of reports) upsert.run(result.workflow.digest, sharedRef.digest, env, JSON.stringify(result));
        });
        return {suite: sharedRef, reports};
    }

    async function measurements(workflows) {
        if (!workflows.length) return new Map();
        let env;
        try { env = await environment(); } catch { return new Map(); }
        const report = database.prepare('SELECT document FROM benchmarks WHERE workflow = ? AND suite = ? AND environment = ?');
        const tasks = new Map();
        const results = new Map();
        for (const workflow of workflows) {
            if (!tasks.has(workflow.task)) tasks.set(workflow.task, task(workflow.task));
            const standard = tasks.get(workflow.task);
            if (!standard) continue;
            const ref = c.refOf(workflow);
            const measured = payload(report.get(ref.digest, c.digest(standard), env));
            if (measured) results.set(ref.digest, measured);
        }
        return results;
    }

    async function testWorkflow(workflow, signal, {allowMissing = false, observations = false} = {}) {
        c.definition(workflow);
        checkedGraphs([workflow], resolve);
        const pending = workflow.nodes.filter(node=>node.draftRole);
        c.requireThat(!pending.length, '请先定义节点功能：'+pending.map(node=>node.title).join('、'));
        const shared = task(workflow.task);
        const useShared = shared && fitsTask(workflow, shared);
        const sharedCases = useShared ? shared.cases : [];
        const sharedDigests = new Set(sharedCases.map(c.digest));
        const ownCases = (workflow.examples || []).filter(item => !sharedDigests.has(c.digest(item)));
        const cases = [...sharedCases, ...ownCases];
        if (allowMissing && !cases.length) return {workflow: c.refOf(workflow), cases: [], status: 'untested'};
        c.requireThat(cases.length, '请提供验证样例及预期输出，或使用已安装的任务标准');
        const standard = useShared ? await evaluate(workflow, sharedCases, signal, {observations}) : null;
        const authored = ownCases.length ? await evaluate(workflow, ownCases, signal, {observations}) : null;
        const rows = [...(standard?.cases || []), ...(authored?.cases || [])];
        const checks = rows.flatMap(row => row.checks);
        return {workflow: c.refOf(workflow), suite: useShared ? c.refOf(shared) : null, standard, cases: rows,
            quality: checks.filter(check => check.passed).length / checks.length, successRate: rows.filter(row => row.passed).length / rows.length};
    }

    async function testDraft(id, signal, options) {
        const {workflow, revision} = draft(id);
        return {id, revision, ...await testWorkflow(workflow, signal, options)};
    }

    async function publish({id, revision}, signal, {beforeCommit, unlisted = false} = {}) {
        const tested = await testDraft(id, signal);
        c.requireThat(tested.revision === revision, '草稿修订已改变，请重新检查');
        c.requireThat(tested.successRate === 1, `有样例未通过：${tested.cases.filter(item => !item.passed).map(item => item.id).join('、')}`);
        const benchmarkEnvironment = tested.suite ? await environment() : null;
        signal?.throwIfAborted();
        beforeCommit?.();
        return atomic(() => {
            const saved = draft(id);
            c.requireThat(saved.revision === revision && c.digest(saved.workflow) === tested.workflow.digest, '验证期间草稿已被修改，请重新检查');
            const ref = save(saved.workflow);
            if (unlisted) database.prepare('INSERT OR IGNORE INTO unlisted_workflows VALUES (?)').run(ref.digest);
            else database.prepare('DELETE FROM unlisted_workflows WHERE digest = ?').run(ref.digest);
            if (tested.suite) {
                const result = {workflow: ref, suite: tested.suite, environment: benchmarkEnvironment,
                    ...tested.standard};
                database.prepare(`INSERT INTO benchmarks VALUES (?, ?, ?, ?) ON CONFLICT (workflow, suite, environment) DO UPDATE SET document=excluded.document`)
                    .run(ref.digest, tested.suite.digest, benchmarkEnvironment, JSON.stringify(result));
            }
            return {ref, verification: tested};
        });
    }

    const runWorkflow = (workflow, inputs, signal, completed) => execute(workflow, inputs, {resolve, executePython, signal, completed});

    async function run({ref, id, revision, inputs, record = true, expected, keepOutputs = false, chatContext, replayComparison}, signal, completed) {
        c.requireThat((id === undefined) !== (ref === undefined), '请选择草稿或某个工作流版本');
        const saved = id === undefined ? null : draft(id);
        if (revision !== undefined) c.requireThat(saved?.revision === revision, '草稿已更新，请重新打开');
        const workflow = saved?.workflow ?? resolve(ref);
        if (ref && Object.values(workflow.inputs).some(c.isModelPort)) {
            c.requireThat(c.object(inputs),'运行输入需要对象');
            inputs={...modelInputs(ref),...inputs};
        }
        if (expected !== undefined) c.values(expected, c.outputSchemas(workflow), '预期输出样例');
        const result = await runWorkflow(workflow, inputs, signal, completed);
        c.requireThat(expected === undefined || matches(result.outputs, {equals: expected}), '预期输出样例不匹配');
        if (!record) return result;
        const provenance = Object.fromEntries(Object.entries(inputs).map(([name, value]) => [name, {
            sha256: workflow.inputs[name].type === 'file' ? c.sha256(Buffer.from(value.base64, 'base64')) : c.digest(value),
            ...(workflow.inputs[name].type === 'file' ? {name: value.name, bytes: Buffer.byteLength(value.base64, 'base64')} : {}),
        }]));
        const receipt = {id: randomUUID(), createdAt: Date.now(), workflow: result.workflow, inputs: provenance,
            resultDigest: c.digest(result.outputs), trace: result.trace, milliseconds: result.milliseconds};
        const parameters = chatContext && Object.fromEntries(Object.entries(inputs)
            .filter(([port]) => workflow.inputs[port].type !== 'file')
            .map(([port, value]) => [port, retainedParameter(value, workflow.inputs[port])]));
        const presentation = chatContext && keepOutputs ? summarize(workflow, result.outputs) : null;
        if (presentation) receipt.previewDigest = c.digest(presentation.summary);
        if (presentation?.resultCard) receipt.cardDigest = c.digest(presentation.resultCard);
        if (parameters) {
            receipt.parametersDigest = c.digest(parameters);
            receipt.contextDigest = c.digest(JSON.parse(JSON.stringify(chatContext)));
        }
        const saveReceipt = () => database.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(receipt.id, receipt.createdAt, JSON.stringify(receipt));
        let report;
        if (keepOutputs) atomic(() => {
            saveReceipt();
            if (chatContext?.origin === 'example') saveExample(workflow, {id: chatContext.exampleId, inputs}, result.outputs);
            database.prepare('INSERT INTO run_outputs VALUES (?, ?)').run(receipt.id, JSON.stringify(result.outputs));
            if (chatContext) {
                const example = chatContext.origin === 'example' && workflow.examples?.find(e=>e.id===chatContext.exampleId);
                replay.capture(receipt,workflow,inputs,parameters,example?.inputs);
                database.prepare('INSERT INTO run_contexts VALUES (?, ?)').run(receipt.id, JSON.stringify({...chatContext, parameters}));
            }
            if (replayComparison) {
                report = replayComparison.compare(receipt,result.outputs);
                replay.save(replayComparison.requestId,replayComparison.intent,report);
            }
        });
        else saveReceipt();
        return {...result, ...presentation, receipt, ...(report ? {report} : {})};
    }

    function runOutputs(id) {
        const outputs = {};
        let cursor = id;
        const seen = new Set();
        while (cursor) {
            if (seen.has(cursor)) return undefined;
            seen.add(cursor);
            const stored = payload(database.prepare('SELECT document FROM run_outputs WHERE id = ?').get(cursor));
            if (!stored) return undefined;
            for (const [port,value] of Object.entries(stored)) {
                if (!c.own(outputs,port)) Object.defineProperty(outputs,port,{value,enumerable:true});
            }
            cursor = database.prepare("SELECT json_extract(document,'$.edit.parent') AS parent FROM runs WHERE id = ?").get(cursor)?.parent;
        }
        return outputs;
    }

    function latestVisual(ref) {
        resolve(ref);
        const rows = database.prepare(`SELECT r.document FROM runs r JOIN run_outputs o ON o.id=r.id
            WHERE json_extract(r.document,'$.workflow.digest')=? AND json_type(r.document,'$.edit') IS NULL
            ORDER BY r.created DESC LIMIT 8`).all(ref.digest);
        for (const row of rows) {
            const receipt = payload(row), outputs = runOutputs(receipt.id);
            if (!outputs || c.digest(outputs) !== receipt.resultDigest) continue;
            const visual = require('./run-summary.cjs').previewImage(outputs);
            if (visual.image) {
                const context = database.prepare("SELECT json_extract(document,'$.origin') AS origin FROM run_contexts WHERE id=?").get(receipt.id);
                return {...visual, example:context?.origin === 'example'};
            }
        }
        return {};
    }

    function reviseOutput(parent, outputs, port, value, edit) {
        const workflow = resolve(parent.workflow);
        const schemas = c.outputSchemas(workflow);
        c.requireThat(c.own(schemas,port),'请选择本次运行的输出端口');
        const next = c.values({...outputs,[port]:value},schemas,'编辑后的结果');
        const presentation = summarize(workflow,next);
        const receipt = {...parent,id:randomUUID(),createdAt:Date.now(),
            previewDigest:c.digest(presentation.summary),resultDigest:c.digest(next),
            edit:{parent:parent.id,parentDigest:parent.resultDigest,port,operation:edit.operation,
                ...(edit.operation==='stem_style' ? {style:edit.style} : {})}};
        const context=database.prepare('SELECT document FROM run_contexts WHERE id = ?').get(parent.id);
        if (presentation.resultCard) receipt.cardDigest = c.digest(presentation.resultCard);
        atomic(() => {
            database.prepare('INSERT INTO runs VALUES (?, ?, ?)').run(receipt.id,receipt.createdAt,JSON.stringify(receipt));
            database.prepare('INSERT INTO run_outputs VALUES (?, ?)').run(receipt.id,JSON.stringify({[port]:value}));
            if (context) database.prepare('INSERT INTO run_contexts VALUES (?, ?)').run(receipt.id,context.document);
        });
        return {receipt,...presentation};
    }

    function summary(workflow, report) {
        const {title, description, task, inputs, parent} = workflow;
        const verification = report ? {suite: report.suite, quality: report.quality, successRate: report.successRate, medianMs: report.medianMs, cases: report.cases.length} : null;
        return {...c.refOf(workflow), title, description, task, inputs, ...(workflow.interface ? {interface: workflow.interface} : {}), outputs: c.outputSchemas(workflow), ...(parent ? {parent} : {}), verification};
    }

    async function list() {
        const workflows = all();
        const verification = await measurements(workflows);
        return {runtime: {python: '3.12.14', packages: runtimePackages},
            workflows: workflows.map(workflow => summary(workflow, verification.get(c.digest(workflow)))),
            drafts: database.prepare('SELECT id, revision, document FROM drafts ORDER BY rowid DESC LIMIT 100').all().map(row => ({id: row.id, revision: row.revision, title: payload(row).title})),
            tasks: suites().map(({cases, ...task}) => ({...task, caseCount: cases.length}))};
    }

    return {list, all, suites, task, installSuite, resolve, saveDraft, draft, run, runWorkflow, saveTrial, lastTrial, testDraft, testWorkflow, publish, importBundle, exportBundle, benchmark, measurements, summary,
        selectPython, configuredPython, modelConfiguration, configureModel, inspectAgent, installAgent, installedAgents, resolveAgent, createAgent, packAgent, replaceDraftNode,
        runOutputs, reviseOutput, latestVisual, replay,
        lessons:require('../agent/taught-methods.cjs').store(database,atomic),
        habits:require('./tool-habits.cjs').store(database,atomic),
        toolPreferences:require('./tool-preferences.cjs').preferenceStore(database,atomic,resolveAgent,resolve),
        runReceipt: id => payload(database.prepare('SELECT document FROM runs WHERE id = ?').get(id)),
        runContext: (id, includeParameters) => payload(database.prepare(includeParameters
            ? 'SELECT document FROM run_contexts WHERE id = ?'
            : "SELECT json_remove(document, '$.parameters') AS document FROM run_contexts WHERE id = ?").get(id)),
        receipts: () => database.prepare('SELECT document FROM runs ORDER BY created DESC LIMIT 40').all().map(payload),
        close: () => database.close()};
}

module.exports = {createLibrary, fitsTask, runtimePackages};
