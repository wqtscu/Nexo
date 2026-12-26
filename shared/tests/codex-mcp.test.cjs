'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const {setTimeout: delay} = require('node:timers/promises');
const {root, build} = require('./test-paths.cjs');

test('disconnect waits for an admitted draft and cancels later writes from the old scope', {timeout: 45000}, async t => {
    const directory = await fs.mkdtemp(path.join(build, 'codex-disconnect-'));
    const scheduler = require('../../app/runtime/native-dispatch.cjs').createDispatcher();
    const studio = require('../studio-core.cjs').createStudio({projectRoot:root, dataRoot:directory,
        storeBuild:true, emit:() => {}, dialog:async () => ({canceled:true}), openPath:async () => {}, openExternal:async () => {}});
    const timeline = [];
    let gate;
    const mcp = require('../../app/automation/mcp.cjs').createMcp({
        submit:scheduler.submit,
        async call(method, params) {
            if (gate?.method === method) {
                const held = gate;
                held.started.resolve();
                await held.release.promise;
            }
            return studio.handlers[method](params);
        },
        changed:(project, id) => timeline.push({event:'saved', project, id}),
    });
    t.after(async () => {
        gate?.release.resolve();
        await mcp.stop();
        await scheduler.drain();
        await studio.close();
        await fs.rm(directory, {recursive:true, force:true});
    });
    await studio.initialize();
    const native = (method, params = {}) => scheduler.submit({method, params}, () => studio.handlers[method](params));
    assert.equal((await native('settingsGet')).networkMode, 'offline');
    const first = await native('notebookProjectCreate', {name:'Disconnect write fixture'});
    const next = await native('notebookProjectCreate', {name:'Another authorization'});
    const reference = await native('notebookSave', {project_id:first.id,
        payload:{name:'Synthetic observation', notes:'Fixture evidence', status:'planned', researchLinks:[]}});
    const pin = await native('researchRecordVersion', {project_id:first.id, record_id:reference.id, revision:reference.revision});
    const connect = project => scheduler.submit({method:'nexoMcpStart'}, () => mcp.start({kind:'project',id:project.id}));
    const disconnect = () => scheduler.submit({method:'nexoMcpStop'}, mcp.stop);
    const tool = (connection, name, args) => fetch(connection.url, {
        method:'POST', credentials:'omit', signal:AbortSignal.timeout(7000),
        headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',
            Authorization:'Bearer ' + connection.token},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}),
    });
    const send = (connection, title, sources) => tool(connection, 'save_record_draft',
        {request_id:title, title, notes:'Synthetic plan for review.', ...(sources ? {sources} : {})});
    const drafts = async project => (await native('notebookState',{project_id:project.id})).records
        .filter(record => record.payload.draftSource === 'codex');
    const hold = method => { gate = {method, started:Promise.withResolvers(), release:Promise.withResolvers()}; return gate; };

    const original = await connect(first);
    const writing = hold('labRecord');
    const lostReply = assert.rejects(send(original, 'Already writing at disconnect'));
    await writing.started.promise;
    const stopped = disconnect().then(value => { timeline.push({event:'stopped'}); return value; });
    const stopWhileWriting = disconnect();
    await lostReply;
    assert.equal(await Promise.race([stopped.then(() => true), delay(0,false)]), false);
    assert.deepEqual(await drafts(first), []);
    await assert.rejects(connect(next), /先断开/);
    writing.release.resolve();
    assert.deepEqual(await stopped, {stopped:true});
    assert.deepEqual(await stopWhileWriting, {stopped:true});
    assert.deepEqual((await drafts(first)).map(record => record.payload.name), ['Already writing at disconnect']);
    assert.deepEqual(timeline.map(item => item.event), ['saved','stopped']);
    assert.equal(timeline[0].project, first.id);

    const reopened = await connect(first);
    const retry = await (await send(reopened, 'Already writing at disconnect')).json();
    const recovered = JSON.parse(retry.result.content[0].text);
    assert.equal(recovered.id, timeline[0].id);
    assert.equal(recovered.reused, true);
    const checking = hold('researchRecordVersion');
    const interrupted = assert.rejects(send(reopened, 'Still checking sources', {
        records:[{record_id:pin.id,revision:pin.revision,sha256:pin.sha256}],
    }));
    await checking.started.promise;
    assert.deepEqual(await disconnect(), {stopped:true});
    await interrupted;
    const replacement = await connect(next);
    checking.release.resolve();
    await scheduler.drain();
    const context = await (await tool(replacement, 'get_context', {})).json();
    assert.equal(JSON.parse(context.result.content[0].text).scope.id, next.id);
    assert.deepEqual((await drafts(first)).map(record => record.payload.name), ['Already writing at disconnect']);
    assert.deepEqual(await drafts(next), []);
    assert.equal(timeline.filter(item => item.event === 'saved').length, 1);
});

// The full scenario indexes three PDFs and makes over 100 local calls, each with its own deadline.
test('Codex MCP sees only the selected scope and writes retry-safe drafts to the running native workspace', {timeout: 120000}, async t => {
    const directory = await fs.mkdtemp(path.join(build, 'codex-mcp-'));
    const child = spawn(process.execPath, [path.join(root, 'shared/server.cjs')], {
        cwd: root, env: {...process.env, VOLTF_NATIVE_DATA: directory, NEXO_STORE_BUILD: '1'}, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    const lines = readline.createInterface({input: child.stdout});
    const messages = [];
    const waiting = new Map();
    child.stderr.resume();
    lines.on('line', line => {
        const message = JSON.parse(line);
        if (waiting.has(message.id)) waiting.get(message.id)(message);
        else if (message.event) messages.push(message);
    });
    t.after(async () => {
        child.stdin.end();
        await exited;
        await fs.rm(directory, {recursive: true, force: true});
    });
    let sequence = 0;
    async function native(method, params = {}) {
        const id = String(++sequence);
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {waiting.delete(id); reject(Error('Native timeout for ' + method));}, 12000);
            waiting.set(id, message => {
                clearTimeout(timeout);
                waiting.delete(id);
                message.error ? reject(Error(message.error)) : resolve(message.result);
            });
            child.stdin.write(JSON.stringify({id, method, params}) + '\n');
        });
    }
    let connection;
    const post = (method, params = {}, headers = {}, id = 1) => fetch(connection.url, {
        method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(12000),
        headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
            Authorization: 'Bearer ' + connection.token, ...headers},
        body: JSON.stringify({jsonrpc: '2.0', id, method, params}),
    });
    async function tool(name, args = {}, wantError = false) {
        const response = await post('tools/call', {name, arguments: args});
        assert.equal(response.status, 200);
        const {result} = await response.json();
        assert.equal(result.isError === true, wantError, JSON.stringify(result.content));
        return wantError ? result.content[0].text : JSON.parse(result.content[0].text);
    }
    async function waitForIndex(jobId) {
        let job;
        for (let i = 0; i < 160; i++) {
            job = await native('literatureJob', {jobId});
            if (job.status === 'completed') return job;
            await delay(25);
        }
        assert.equal(job.status, 'completed');
    }

    assert.equal((await native('bootstrap', {summaries: true})).settings.networkMode, 'offline');
    assert.deepEqual((await native('nexoMcpScopes')).items, []);
    const project = await native('notebookProjectCreate', {name: 'Synthetic impedance'});
    const other = await native('notebookProjectCreate', {name: 'Other synthetic project'});
    const currentLibrary = (await native('literatureProjectCreate', {name: 'Connected test library'})).project;
    const otherLibrary = (await native('literatureProjectCreate', {name: 'Other library'})).project;
    const project_id = project.id;
    await native('researchProjectConfigure', {project_id, expected_revision: project.revision, literatureProjectIds: [currentLibrary.id]});
    const reference = await native('notebookSave', {project_id: other.id,
        payload: {name: 'Out of scope', notes: 'Other project only', status: 'planned', researchLinks: []}});
    const sourceRecord = await native('notebookSave', {project_id,
        payload: {name: 'Instrument log', notes: 'Synthetic original instrument range: low.', status: 'planned', researchLinks: []}});
    const csv = path.join(directory, 'synthetic.csv');
    await fs.writeFile(csv, 'time,resistance\n1,20\n2,40\n');
    const original = await native('notebookDatabaseImport', {project_id, path: csv});
    const foreign = await native('notebookDatabaseImport', {project_id: other.id, path: csv});
    const input = path.join(directory, 'synthetic-inputs');
    execFileSync(path.join(root, 'work/.venv/bin/python'), ['-B', path.join(__dirname, 'literature-fixtures.py'), input]);
    execFileSync(path.join(root, 'work/.venv/bin/python'), ['-B', path.join(__dirname, 'literature-fixtures.py'), input, '--citation-pair']);
    const importResult = await native('literatureImport', {projectId: currentLibrary.id,
        paths: ['battery.pdf', 'protocol.pdf', 'validation.pdf'].map(name => path.join(input, name))});
    const job = await waitForIndex(importResult.jobId);
    assert.equal(job.completed, 3);
    const papers = (await native('literatureDocuments', {projectId: currentLibrary.id})).items;
    for (const [label, suffix] of [['Protocol', 'protocol'], ['Validation', 'validation']]) {
        const doc = papers.find(item => item.title === 'Synthetic Impedance ' + label);
        assert.ok(doc);
        await native('literatureUpdateMetadata', {projectId: currentLibrary.id, documentId: doc.id,
            metadata: {doi: '10.5072/nexo.qa.' + suffix}});
    }

    connection = await native('nexoMcpStart', {kind: 'project', id: project_id});
    assert.match(connection.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.equal((await post('initialize', {protocolVersion: '2025-11-25'}, {Authorization: 'Bearer wrong'})).status, 401);
    assert.equal((await post('tools/list', {}, {Origin: 'https://example.invalid'})).status, 403);
    assert.equal((await post('tools/list', {}, {'MCP-Protocol-Version': 'not-supported'})).status, 400);
    assert.equal((await post('initialize', {protocolVersion: '2025-11-25'})).status, 200);
    const toolNames = (await (await post('tools/list')).json()).result.tools.map(tool => tool.name);
    assert.equal(toolNames.length, 16);
    for (const name of ['read_project_graph', 'validate_project_links', 'read_collection_map']) assert.ok(toolNames.includes(name));
    assert.equal((await tool('get_context')).collections[0].id, currentLibrary.id);
    assert.match(await tool('read_record', {record_id: reference.id, revision: 1}, true), /不存在/);
    assert.match(await tool('list_papers', {collection_id: otherLibrary.id}, true), /授权范围/);
    assert.match(await tool('settingsGet', {}, true), /不提供/);
    assert.match(await tool('list_datasets', {path: '/not-supported'}, true), /参数/);
    const dataset = (await tool('list_datasets')).items[0];
    assert.equal(dataset.id, original.dataset.id);
    const preview = await tool('preview_dataset', {dataset_id: dataset.id, fields: ['resistance']});
    assert.deepEqual(preview.rows.map(row => Object.keys(row)), [['resistance'], ['resistance']]);
    assert.deepEqual(preview.rows.map(row => Number(row.resistance)), [20, 40]);
    assert.equal(preview.sha256, dataset.sha256);
    const projectGraph = await tool('read_project_graph');
    assert.ok(projectGraph.records.some(row => row.id === sourceRecord.id));
    assert.ok(projectGraph.datasets.some(row => row.id === dataset.id));
    assert.ok(!projectGraph.datasets.some(row => row.id === foreign.dataset.id));
    assert.deepEqual((await tool('validate_project_links', {suggestions: []})).suggestions, []);
    const firstPage = await tool('preview_dataset', {dataset_id: dataset.id, fields: ['resistance'], limit: 1});
    assert.equal(firstPage.offset, 0);
    assert.equal(firstPage.nextOffset, 1);
    const continuation = {dataset_id: dataset.id, fields: ['resistance'], offset: firstPage.nextOffset,
        revision: firstPage.revision, sha256: firstPage.sha256};
    const secondPage = await tool('preview_dataset', continuation);
    assert.equal(secondPage.totalRows, 2);
    assert.equal(secondPage.nextOffset, null);
    assert.deepEqual(secondPage.rows.map(row => Number(row.resistance)), [40]);
    assert.match(await tool('preview_dataset', {...continuation, revision: 99}, true), /版本或原件指纹/);
    assert.match(await tool('preview_dataset', {...continuation, sha256: '0'.repeat(64)}, true), /版本或原件指纹/);
    assert.match(await tool('preview_dataset', {dataset_id: dataset.id, offset: 1}, true), /第一页/);
    assert.match(await tool('preview_dataset', {dataset_id: foreign.dataset.id}, true), /不存在或不属于/);
    const stats = await tool('summarize_dataset', {dataset_id: dataset.id, fields: ['resistance']});
    assert.equal(stats.rows, 2);
    assert.equal(stats.dataset_revision, firstPage.revision);
    assert.equal(stats.sha256, firstPage.sha256);
    assert.deepEqual(stats.summary.map(({field, mean, missing, nonNumeric}) => ({field, mean, missing, nonNumeric})),
        [{field: 'resistance', mean: 30, missing: 0, nonNumeric: 0}]);
    const pinned = {dataset_id: dataset.id, fields: ['resistance'], revision: firstPage.revision, sha256: firstPage.sha256};
    assert.deepEqual(await tool('summarize_dataset', pinned), stats);
    assert.match(await tool('summarize_dataset', {...pinned, revision: 99}, true), /重新复制任务/);
    assert.match(await tool('summarize_dataset', {...pinned, sha256: '0'.repeat(64)}, true), /重新复制任务/);
    assert.match(await tool('summarize_dataset', {dataset_id: dataset.id, fields: ['resistance'], revision: 1}, true), /同时提供/);
    assert.match(await tool('summarize_dataset', {...pinned, dataset_id: foreign.dataset.id}, true), /不存在或不属于/);
    assert.deepEqual((await native('notebookDatabaseState', {project_id})).datasets[0].analyses, []);

    const {items: [hit]} = await tool('search_papers', {query: 'retention'});
    assert.equal(hit.page, 2);
    const pageArguments = {document_id: hit.documentId, index_revision: hit.indexRevision, page: hit.page};
    const sourcePage = await tool('read_paper_page', pageArguments);
    assert.match(sourcePage.text, /Capacity retention 96 percent is synthetic/);
    assert.match(await tool('read_paper_page', {...pageArguments, index_revision: 'stale'}, true), /索引版本已变化/);
    const graph = await native('literaturePaperRelations', {projectId: currentLibrary.id});
    const protocol = graph.nodes.find(node => node.doi === '10.5072/nexo.qa.protocol');
    const validation = graph.nodes.find(node => node.doi === '10.5072/nexo.qa.validation');
    assert.ok(protocol && validation);
    const map = await tool('read_collection_map', {collection_id: currentLibrary.id});
    assert.equal(map.total, 3);
    assert.match(await tool('read_collection_map', {collection_id: otherLibrary.id}, true), /授权范围/);
    const locator = node => ({document_id: node.id, index_revision: node.indexRevision});
    const pair = {collection_id: currentLibrary.id, first: locator(protocol), second: locator(validation), mode: 'direct'};
    const relation = await tool('read_paper_relation', pair);
    assert.deepEqual(relation.relations, [{from: validation.id, to: protocol.id,
        references: [{doi: protocol.doi, fromPage: 2, fromRevision: validation.indexRevision}]}]);
    const shared = await tool('read_paper_relation', {...pair, mode: 'shared'});
    assert.equal(shared.relations[0].count, 1);
    assert.equal(shared.relations[0].references[0].doi, '10.5072/nexo.qa.common');
    assert.equal(shared.relations[0].references[0].toPage, 2);
    assert.match(await tool('read_paper_relation', {...pair, second: {...pair.second, index_revision: 'stale'}}, true), /索引版本已变化/);
    assert.match(await tool('read_paper_relation', {...pair, collection_id: otherLibrary.id}, true), /授权范围/);
    assert.match(await tool('read_paper_relation', {...pair, second: pair.first}, true), /不同的论文/);
    const filtered = await tool('search_papers', {collection_id: currentLibrary.id, document_id: validation.id, query: 'impedance calibration'});
    assert.ok(filtered.items.length && filtered.items.every(item => item.documentId === validation.id));
    assert.match(filtered.items[0].excerpt, /35 degrees Celsius/);
    const exact = await native('literatureSource',{projectId:currentLibrary.id,documentId:validation.id,page:1});
    const selection = {projectId:currentLibrary.id, documentId:validation.id, page:1,
        indexRevision:validation.indexRevision,sha256:exact.document.sha256,excerpt:'The reference methods were checked [1-2, 7].'};
    await assert.rejects(native('literatureSaveWritingExcerpt',{...selection,excerpt:'False fabricated sentence.'}),/原文不一致/);
    const written = await native('literatureSaveWritingExcerpt',selection);
    assert.deepEqual(await native('literatureSaveWritingExcerpt',selection),written);
    assert.equal(written.paper.doi,'10.5072/nexo.qa.validation');
    assert.deepEqual(written.references.map(({marker,status,page,doi})=>({marker,status,page,doi})),[
        {marker:'[1]',status:'matched',page:2,doi:'10.5072/nexo.qa.protocol'},
        {marker:'[2]',status:'matched',page:2,doi:'10.5072/nexo.qa.common'},
        {marker:'[7]',status:'unresolved',page:undefined,doi:undefined},
    ]);
    assert.equal((await tool('list_writing_excerpts',{query:'methods were checked'})).items[0].id,written.id);
    const material = await tool('read_writing_excerpt',{excerpt_id:written.id});
    assert.equal(material.excerpt,selection.excerpt);
    assert.equal(material.indexRevision,selection.indexRevision);
    assert.deepEqual(material.references,written.references);
    assert.match(await tool('list_writing_excerpts',{collection_id:otherLibrary.id},true),/授权范围/);
    assert.match(await tool('read_writing_excerpt',{collection_id:otherLibrary.id,excerpt_id:written.id},true),/授权范围/);

    const sourceVersion = await tool('read_record', {record_id: sourceRecord.id, revision: 1});
    const pins = {
        records: [{record_id: sourceVersion.id, revision: sourceVersion.revision, sha256: sourceVersion.sha256}],
        datasets: [{dataset_id: dataset.id, revision: dataset.revision, sha256: dataset.sha256}],
        papers: [{...pageArguments, collection_id: sourcePage.collectionId, sha256: sourcePage.sha256}],
    };
    const plan = {request_id: 'retry-1', title: 'Verify instrument calibration',
        notes: 'Plan only. Verify the recorded resistance and instrument range.', sources: pins};
    const assertRejected = async (source, reason) => assert.match(await tool('save_record_draft',
        {...plan, request_id: 'rejected', sources: source}, true), reason);
    await assertRejected({records: [{...pins.records[0], record_id: reference.id}]}, /不存在/);
    await assertRejected({records: [{...pins.records[0], sha256: '0'.repeat(64)}]}, /指纹/);
    await assertRejected({datasets: [{...pins.datasets[0], dataset_id: foreign.dataset.id}]}, /不存在或不属于/);
    await assertRejected({datasets: [{...pins.datasets[0], sha256: '0'.repeat(64)}]}, /指纹/);
    await assertRejected({papers: [{...pins.papers[0], collection_id: otherLibrary.id}]}, /授权范围/);
    await assertRejected({papers: [{...pins.papers[0], index_revision: 'stale'}]}, /索引版本已变化/);
    await assertRejected({papers: [{...pins.papers[0], page: 999}]}, /超出 PDF/);
    await assertRejected({datasets: [pins.datasets[0], {...pins.datasets[0]}]}, /不同的原始依据/);
    const [first, second] = await Promise.all([tool('save_record_draft', plan), tool('save_record_draft', plan)]);
    assert.equal(first.id, second.id);
    assert.equal([first, second].filter(result => result.reused).length, 1);
    assert.equal(first.reviewState, 'draft');
    assert.equal(first.evidenceCount, 3);
    assert.deepEqual(messages.filter(message => message.event === 'studio:notebook-updated').map(message => message.data),
        [{projectId: project_id, recordId: first.id}]);
    const readPlan = await tool('read_record', {record_id: first.id, revision: 1});
    assert.equal(readPlan.notes, plan.notes);
    assert.deepEqual(readPlan.draftSources, pins);
    const saved = (await native('notebookState', {project_id})).records.find(item => item.id === first.id);
    const evidence = saved.payload.draftEvidence;
    assert.deepEqual(evidence.map(item => [item.kind, item.title]),
        [['record', 'Instrument log'], ['dataset', 'synthetic.csv'], ['literature', sourcePage.paper.title]]);
    assert.deepEqual(evidence.map(item => item.sha256), [sourceVersion.sha256, preview.sha256, sourcePage.sha256]);
    assert.equal(evidence[2].page, 2);
    assert.equal(evidence[2].indexRevision, hit.indexRevision);
    for (let version = 1; version <= 4; version++) {
        await native('notebookSave', {project_id, id: sourceRecord.id, expected_revision: version,
            payload: {notes: 'Changed instrument annotation version ' + (version + 1)}});
    }
    assert.match(await tool('read_record', {record_id: sourceRecord.id, revision: 1}, true), /版本不存在/);
    const recovered = await tool('read_record', {record_id: sourceRecord.id, revision: 1, draft_id: first.id});
    assert.equal(recovered.notes, sourceVersion.notes);
    assert.equal(recovered.sha256, sourceVersion.sha256);
    assert.match(await tool('read_record', {record_id: sourceRecord.id, revision: 2, draft_id: first.id}, true), /不属于/);
    assert.equal((await tool('save_record_draft', plan)).reused, true);
    assert.match(await tool('save_record_draft', {...plan, sources: {datasets: pins.datasets}}, true), /已有草稿/);
    const pinnedRecord = await native('researchRecordVersion', {project_id, draft_id: first.id, record_id: sourceRecord.id,
        revision: 1, sha256: sourceVersion.sha256});
    assert.equal(pinnedRecord.notes, sourceVersion.notes);
    await assert.rejects(native('researchRecordVersion', {project_id, draft_id: first.id, record_id: sourceRecord.id,
        revision: 2}), /不属于当前草稿/);
    const pinnedData = await native('notebookDatasetPreview', {project_id, ...pins.datasets[0], offset: 1});
    assert.deepEqual(pinnedData.preview.map(row => Number(row.resistance)), [40]);
    const pinnedPaper = await native('literatureSource', {projectId: currentLibrary.id, documentId: hit.documentId,
        page: 2, indexRevision: hit.indexRevision, expectedSha256: sourcePage.sha256});
    assert.match(pinnedPaper.pageText, /96 percent is synthetic/);
    // Seed a later dataset version through the validated store in this test directory.
    execFileSync(path.join(root, 'work/.venv/bin/python'), ['-B', '-c', `
import sys
sys.path.insert(0, sys.argv[1])
from lab_store import Store
store = Store(sys.argv[2])
project, dataset = sys.argv[3:5]
try:
    with store.db:
        old = store.get(dataset, project, 'dataset')
        store.put('dataset', {**old['payload'], 'name': 'Updated dataset annotation'},
                  project, dataset, old['revision'], old['origin'], old['state'])
finally:
    store.close()
`, path.join(root, 'backend'), path.join(directory, 'research-workbench'), project_id, dataset.id]);
    assert.match(await tool('preview_dataset', {...continuation}, true), /版本或原件指纹/);
    const historicalRows = await tool('preview_dataset', {...continuation, draft_id: first.id});
    assert.equal(historicalRows.revision, dataset.revision);
    assert.deepEqual(historicalRows.rows.map(row => Number(row.resistance)), [40]);
    assert.match(await tool('preview_dataset', {...continuation, draft_id: reference.id}, true), /不属于/);
    assert.match(await tool('preview_dataset', {...continuation, sha256: '0'.repeat(64), draft_id: first.id}, true), /不属于/);
    const reindex = await native('literatureReindex', {projectId: currentLibrary.id, documentId: hit.documentId});
    await waitForIndex(reindex.jobId);
    assert.match(await tool('read_paper_page', pageArguments, true), /索引版本已变化/);
    const historicalPage = await tool('read_paper_page', {...pageArguments, draft_id: first.id});
    assert.equal(historicalPage.text, sourcePage.text);
    assert.equal(historicalPage.sha256, sourcePage.sha256);
    assert.match(await tool('read_paper_page', {...pageArguments, page: 1, draft_id: first.id}, true), /不属于/);
    assert.deepEqual((await native('notebookDatabaseState', {project_id})).datasets[0].linkedRecords, []);
    await assert.rejects(native('notebookSave', {project_id, id: first.id, expected_revision: 1,
        payload: {status: 'complete'}}), /先审核/);
    const edited = await native('notebookSave', {project_id, id: first.id, expected_revision: 1,
        payload: {notes: 'Reviewed the range. Verify calibration before testing.', draftEvidence: []}});
    assert.deepEqual(edited.payload.draftEvidence, evidence);
    const confirmed = await native('notebookConfirmDraft', {project_id, id: first.id, expected_revision: edited.revision});
    assert.equal(confirmed.state, 'confirmed');
    assert.equal(confirmed.payload.status, 'planned');
    assert.match(await tool('save_record_draft', plan, true), /已被审核/);
    assert.deepEqual(confirmed.payload.draftEvidence, evidence);
    assert.equal((await native('notebookState', {project_id})).records.filter(r => r.kind === 'experiment').length, 2);
    const exported = await native('notebookStructuredExport', {project_id, record_ids: [first.id]});
    const linkRows = await fs.readFile(path.join(exported.directory, 'links.csv'), 'utf8');
    assert.equal(linkRows.split('\n').filter(line => line.includes(',draft_evidence,')).length, 3);
    assert.deepEqual((await tool('read_record', {record_id: first.id, revision: confirmed.revision})).draftSources, pins);
    const activeProject = (await native('notebookState', {project_id})).projects.find(item => item.id === project_id);
    await native('researchProjectConfigure', {project_id, expected_revision: activeProject.revision, literatureProjectIds: []});
    const afterDetach = await tool('read_record', {record_id: first.id, revision: confirmed.revision});
    assert.deepEqual(afterDetach.draftSources, {records: pins.records, datasets: pins.datasets});
    assert.match(await tool('read_paper_page', {...pageArguments, collection_id: currentLibrary.id, draft_id: first.id}, true), /授权范围/);
    assert.match(await tool('read_paper_relation', pair, true), /授权范围/);

    const old = connection;
    await native('nexoMcpStop');
    await assert.rejects(post('tools/list'));
    connection = await native('nexoMcpStart', {kind: 'collection', id: currentLibrary.id});
    assert.notEqual(connection.token, old.token);
    assert.equal((await post('tools/list', {}, {Authorization: 'Bearer ' + old.token})).status, 401);
    const names = (await (await post('tools/list')).json()).result.tools.map(tool => tool.name);
    assert.deepEqual(names, ['get_context', 'list_papers', 'read_collection_map', 'read_paper_relation', 'search_papers', 'read_paper_page',
        'list_writing_excerpts', 'read_writing_excerpt']);
    assert.deepEqual(await tool('read_paper_relation', pair), relation);
    execFileSync(path.join(root, 'work/.venv/bin/python'), ['-B', '-c', `
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    update = db.execute("""UPDATE documents SET metadata_json=json_set(metadata_json,
        '$.pdfAttachment.acquisition.cloudAllowed',json('false')) WHERE id=? AND project_id=?""", sys.argv[2:4])
    assert update.rowcount == 1
`, path.join(directory, 'literature/library.sqlite3'), validation.id, currentLibrary.id]);
    assert.deepEqual(await tool('read_paper_relation', pair), relation);
    assert.deepEqual(await tool('read_collection_map'), map);
    const localRelation = await native('literaturePaperRelations', {projectId: currentLibrary.id});
    assert.deepEqual(localRelation.direct, graph.direct);
    assert.match(await tool('read_paper_page', {...pageArguments, draft_id: first.id}, true), /需要连接到研究项目/);
    assert.equal((await native('settingsGet')).networkMode, 'offline');
});
