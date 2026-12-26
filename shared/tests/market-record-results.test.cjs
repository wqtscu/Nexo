'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {root, build} = require('./test-paths.cjs');
const c = require('../../app/workflows/contract.cjs');

// Only the ordinary chat's model decision is scripted. Operators, receipt DB,
// revisioned lab worker, store path restrictions and persistence are real.
let decision, modelCalls = 0;
require('../../app/models/services.cjs').callDeepSeek = async () => {
    modelCalls++;
    const step = decision;
    decision = undefined;
    if (!step) return {choices: [{finish_reason: 'stop', message: {content: '本地 Agent 已完成计算。'}}]};
    return {choices: [{finish_reason: 'tool_calls', message: {tool_calls: [{id: randomUUID(), type: 'function',
        function: {name: 'run_installed_agent', arguments: JSON.stringify(step)}}]}}]};
};

test('official Agent results attach atomically to the selected experiment with verified inputs and reusable outputs',
    {skip: process.platform !== 'darwin' || process.arch !== 'arm64'}, async t => {
    const directory = await fs.mkdtemp(path.join(build, 'agent-record-'));
    const agentCatalog = path.join(directory, 'catalog');
    require('../../scripts/build-official-agents.cjs').build(agentCatalog, {store: true});
    const make = () => require('../studio-core.cjs').createStudio({projectRoot: root, dataRoot: directory,
        agentCatalog, storeBuild: true, emit() {}, dialog: async () => ({canceled:true}),
        openPath: async () => {}, openExternal: async () => { throw Error('Unexpected external link'); }});
    let studio = make();
    t.after(async () => { await studio.close(); await fs.rm(directory, {recursive: true, force: true}); });
    await studio.initialize();
    let h = studio.handlers;
    const project = (await h.notebookProjectCreate({name: 'QA battery notebook'})).id;
    const foreign = (await h.notebookProjectCreate({name: 'QA control notebook'})).id;
    const record = (id, name, extra = {}) => h.notebookSave({project_id: id, payload:
        {name, notes: 'Original observation', status: 'planned', researchLinks: [], ...extra}});
    let first = await record(project, 'Specimen A');
    const other = await record(project, 'Specimen B'), outside = await record(foreign, 'Foreign');
    const protocol = await record(project, 'Protocol', {entryType: 'protocol'});
    const archivedRecord = await record(project, 'Archived', {status: 'archived'});
    const {items} = await h.marketList();
    const area = items.find(a => a.id === 'nexo/region-measurement'), battery = items.find(a => a.id === 'nexo/neware-review');
    await h.marketInstall({ref: area.ref}); await h.marketInstall({ref: battery.ref});

    const empty = await h.marketStart({ref: area.ref});
    const ran = await h.marketRun({id: empty.id, exampleId: empty.marketAgent.exampleId});
    const message = ran.messages.at(-1);
    const src = {id: empty.id, messageId: message.id};
    const unbound = await h.marketResultDestinations(src);
    assert.equal(unbound.projectId, undefined); assert.deepEqual(unbound.records, []);
    const destinations = await h.marketResultDestinations({...src, project_id: project});
    assert.deepEqual(new Set(destinations.records.map(r => r.id)), new Set([first.id, other.id]));
    const attach = {...src, project_id: project, record_id: first.id, expected_revision: first.revision};
    await assert.rejects(h.marketSaveResultToRecord({...attach, record_id: outside.id}), /不属于当前项目/);
    for (const unavailable of [protocol, archivedRecord]) {
        await assert.rejects(h.marketSaveResultToRecord({...attach, record_id:unavailable.id}), /可写入的实验记录/);
    }
    first = await h.notebookSave({project_id: project, id: first.id, expected_revision: first.revision, payload: {notes: 'Revised by scientist'}});
    await assert.rejects(h.marketSaveResultToRecord(attach), /版本/);
    assert.equal((await h.researchResources({project_id: project})).resources.length, 0);
    attach.expected_revision = first.revision;
    const both = await Promise.all([h.marketSaveResultToRecord(attach), h.marketSaveResultToRecord(attach)]);
    assert.deepEqual(both.map(a => a.reused).sort(), [false,true]);
    assert.equal(both[0].record.revision, first.revision + 1);
    assert.equal(both[0].record.payload.notes, 'Revised by scientist');
    assert.equal(both[0].record.payload.agentResultIds.length, 1);
    const copy = await h.notebookDuplicate({project_id:project, id:first.id, entryType:'entry'});
    assert.equal(copy.payload.agentResultIds, undefined);
    assert.deepEqual((await h.researchRecordResults({project_id:project, record_id:copy.id})).resources, []);
    const refreshed = await h.notebookSave({project_id:project, id:first.id, expected_revision:both[0].record.revision,
        payload:{notes:'Human edit after attaching', agentResultIds:[]}});
    assert.deepEqual(refreshed.payload.agentResultIds, both[0].record.payload.agentResultIds);
    await assert.rejects(h.marketSaveResultToRecord({...attach, record_id: other.id, expected_revision: other.revision}), /另一条/);
    const resources = await h.researchRecordResults({project_id: project, record_id: first.id});
    assert.equal(resources.resources.length, 1);
    const resourceId = resources.resources[0].id;
    const areaRun = (await h.researchReadResult({project_id: project, resourceId})).analysis.workflowRun;
    assert.deepEqual(areaRun.agent, area.ref);
    assert.deepEqual(areaRun.workflow, area.workflow);
    assert.equal(areaRun.origin, 'example'); assert.equal(areaRun.exampleId, empty.marketAgent.exampleId);
    assert.equal(areaRun.parameters.image.pixel_um, 0.5);
    assert.equal(areaRun.outputs.areas.rows[0].area_um2, 40);
    assert.equal(modelCalls, 0);

    const chat = await h.notebookOpenChat({project_id: project, id: other.id});
    const selected = path.join(directory, 'cache/selected-inputs', randomUUID());
    await fs.mkdir(selected, {recursive: true});
    const input = process.env.NEXO_AGENT_RECORD_DATA || path.join(root, 'resources/samples/synthetic-cycling.nda');
    const file = path.join(selected, path.basename(input));
    await fs.copyFile(input, file);
    await assert.rejects(h.attachWorkflowChatFiles({id: chat.id, paths: [input]}), /选择/);
    const {references} = await h.attachWorkflowChatFiles({id: chat.id, paths: [file]});
    decision = {agentDigest: battery.ref.digest, parameters: {}, files: [{port: 'file', id: references[0].id}]};
    await h.settingsSave({apiKey: 'test-model-routing-only', model: 'deepseek-flash', networkMode: 'cloud', cloudConsentVersion: 1});
    const ordinary = await h.chat({id:chat.id, text:'按已安装的新威质控 Agent 计算这个文件的保持率', references:[references[0].id]});
    const computed = ordinary.messages.find(m => m.marketResult);
    assert.ok(computed, ordinary.messages.at(-1)?.text); assert.equal(ordinary.agentRun.protocol,'local-workflow'); assert.equal(modelCalls,0);
    const origin = {id: chat.id, messageId: computed.id};
    const scoped = await h.marketResultDestinations(origin);
    assert.equal(scoped.suggestedRecord, other.id); assert.equal(scoped.fixedProject,true);
    assert.deepEqual(scoped.projects.map(p => p.id), [project]);
    await assert.rejects(h.marketSaveResultToRecord({...origin, project_id: foreign, record_id: outside.id, expected_revision: 1}), /所属的数据库/);
    await assert.rejects(h.marketSaveResultToRecord({...attach, id: chat.id}), /没有这条/);
    const written = await h.marketSaveResultToRecord({...origin, project_id: project, record_id: other.id, expected_revision: other.revision});
    const archived = await h.researchReadResult({project_id: project, resourceId: written.record.payload.agentResultIds[0]});
    const run = archived.analysis.workflowRun;
    assert.equal(archived.sourceAvailable,true);
    const archivedTarget={project_id:project,resourceId:archived.id};
    const backlink=await h.researchOpenRunSource(archivedTarget);
    assert.equal(backlink.session.id,chat.id); assert.equal(backlink.messageId,computed.id);
    assert.equal(backlink.session.messages.find(m=>m.id===backlink.messageId).marketResult.receipt,run.receipt);
    const foreignTarget={...archivedTarget,project_id:foreign};
    await assert.rejects(h.researchOpenRunSource(foreignTarget),/不属于/);
    await assert.rejects(h.marketReadArchivedExport(foreignTarget),/不属于/);
    await assert.rejects(h.marketReadArchivedExport({...archivedTarget,port:'retention'}),/没有可导出的文件/);
    const exported=h.marketReadResultExport(origin);
    const {_nexo,...full}=JSON.parse(Buffer.from(exported.base64,'base64'));
    assert.equal(_nexo.data,run.resultDigest);
    assert.equal(_nexo.receipt,run.receipt);
    assert.equal(_nexo.sources[0].sha256,c.sha256(await fs.readFile(input)));
    assert.deepEqual(run.agent, battery.ref); assert.equal(run.resultDigest, c.digest(full));
    assert.equal(run.origin, 'chat'); assert.equal(run.attachments.file, references[0].id);
    assert.equal(run.inputs.file.name, path.basename(input)); assert.equal(run.inputs.file.sha256, c.sha256(await fs.readFile(input)));
    assert.equal(run.outputs.retention.count, full.retention.length);
    assert.equal((run.outputs.retention.last || run.outputs.retention.rows.at(-1)).retention_percent, full.retention.at(-1).retention_percent);
    assert.ok(!JSON.stringify(run).includes('base64'));
    const readBack = await h.researchReadRecord({id:chat.id, record_id:other.id});
    assert.equal(readBack.attachedAgentRuns.total, 1);
    assert.equal(readBack.attachedAgentRuns.recent[0].receipt, run.receipt);
    assert.equal(readBack.attachedAgentRuns.recent[0].outputs.retention.last.retention_percent, full.retention.at(-1).retention_percent);
    assert.equal((await h.researchReadRecord({id:chat.id, record_id:copy.id})).attachedAgentRuns, undefined);
    if (!process.env.NEXO_AGENT_RECORD_DATA) assert.equal(full.retention.at(-1).retention_percent, 80);
    // Versions shipped before provenance storage still have pinned workflow, input hashes and full output receipts.
    const legacy = await h.marketRun({id: empty.id, exampleId: empty.marketAgent.exampleId});
    const old = legacy.messages.at(-1), oldRequest = {id:empty.id, messageId:old.id};
    const db = new DatabaseSync(path.join(directory, 'workflows', 'workflows.sqlite'));
    db.prepare('DELETE FROM run_contexts WHERE id=?').run(old.marketResult.receipt);
    await assert.rejects(h.marketResultDestinations(oldRequest), /来源凭据缺失/);
    db.prepare("UPDATE runs SET document=json_remove(document, '$.contextDigest', '$.parametersDigest') WHERE id=?").run(old.marketResult.receipt);
    db.close();
    const legacyResult = await h.marketSaveResultToRecord({...oldRequest, project_id:foreign, record_id:outside.id, expected_revision: outside.revision});
    const legacyEvidence = (await h.researchReadResult({project_id:foreign, resourceId:legacyResult.record.payload.agentResultIds[0]})).analysis.workflowRun;
    assert.equal(legacyEvidence.origin, 'legacy'); assert.equal(legacyEvidence.parameters, undefined);
    assert.equal(legacyEvidence.outputs.areas.rows[0].area_um2,40);
    await studio.close();
    studio = make(); await studio.initialize(); h = studio.handlers;
    assert.equal((await h.marketSaveResultToRecord(attach)).reused,true);
    assert.equal((await h.researchReadResult({project_id:project, resourceId})).analysis.workflowRun.receipt, message.marketResult.receipt);
    assert.equal((await h.sessionGet({id:chat.id})).messages.find(m => m.id === computed.id).marketResult.savedRecord.id, other.id);
    await h.clearMessages({id: chat.id});
    const retained = await h.researchReadResult({project_id:project, resourceId:archived.id});
    assert.equal(retained.analysis.workflowRun.resultDigest, run.resultDigest);
    assert.equal(retained.sourceAvailable,false);
    await assert.rejects(h.researchOpenRunSource(archivedTarget),/来源消息已不可用/);
    const persisted=await h.marketReadArchivedExport(archivedTarget);
    assert.equal(persisted.base64,exported.base64);
    const archiveDB=new DatabaseSync(path.join(directory,'workflows','workflows.sqlite'));
    try {
        const stored=archiveDB.prepare('SELECT document FROM run_outputs WHERE id=?').get(run.receipt);
        archiveDB.prepare('UPDATE run_outputs SET document=? WHERE id=?').run('{}',run.receipt);
        await assert.rejects(h.marketReadArchivedExport(archivedTarget),/无法通过凭据校验/);
        archiveDB.prepare('UPDATE run_outputs SET document=? WHERE id=?').run(stored.document,run.receipt);
    } finally {archiveDB.close();}
    assert.equal(c.sha256(await fs.readFile(input)), run.inputs.file.sha256);
    if (process.env.NEXO_AGENT_RECORD_EVIDENCE) {
        const output = path.resolve(process.env.NEXO_AGENT_RECORD_EVIDENCE);
        assert.ok(output.startsWith(path.join(root, 'build') + path.sep));
        await fs.writeFile(output, JSON.stringify({checkedAt:new Date().toISOString(), version:require('../../package.json').version,
            source: run.inputs.file, agent: run.agent, workflow: run.workflow, resultDigest: run.resultDigest,
            receipt:run.receipt, attachmentMatched: true, completeCycles: full.retention.length, excludedCycles: full.excluded.length,
            lastRetentionPercent: full.retention.at(-1).retention_percent, originalNote: written.record.payload.notes,
            beforeRevision: other.revision, afterRevision: written.record.revision, modelDecision: 'offline test double',
            operator: 'store bundled executor, production source tree', researchReadRecord:true, readAfterChatClear:true, exportMatchedAfterChatClear:true, sourceMessageMatched:true, crossProjectSourceAndExportDenied:true,
            duplicateRequests:2, acceptedRevisionIncrements:1, versionConflictRejected:true, wrongProjectRejected:true}, null, 2) + '\n');
    }
});

test('first-run Agent writeback creates its chosen database and experiment exactly once',
    {skip: process.platform !== 'darwin' || process.arch !== 'arm64'}, async t => {
    const directory = await fs.mkdtemp(path.join(build, 'agent-first-record-'));
    const agentCatalog = path.join(directory, 'catalog');
    require('../../scripts/build-official-agents.cjs').build(agentCatalog, {store: true});
    const fields = [{key:'sample', label:'Batch', type:'text', unit:''}];
    const writeProfile = fields => fs.writeFile(path.join(directory,'settings.json'),
        JSON.stringify({networkMode:'offline',researchProfile:{fields}}));
    await writeProfile([{...fields[0],type:'unsupported'}]);
    const make = () => require('../studio-core.cjs').createStudio({projectRoot: root, dataRoot: directory, agentCatalog,
        storeBuild: true, emit() {}, dialog: async () => ({canceled: true}), openPath: async () => {},
        openExternal: async () => { throw Error('Unexpected external link'); }});
    let studio = make();
    t.after(async () => { await studio.close(); await fs.rm(directory, {recursive: true, force: true}); });
    await studio.initialize();
    let h = studio.handlers;
    const {items} = await h.marketList();
    const {ref} = items.find(item => item.id === 'nexo/cycling-report');
    await h.marketInstall({ref});
    const sample = async () => {
        const chat = await h.marketStart({ref});
        const ran = await h.marketRun({id: chat.id, exampleId: chat.marketAgent.exampleId});
        return {id: chat.id, messageId: ran.messages.at(-1).id};
    };
    const first = await sample();
    assert.equal((await h.marketResultDestinations(first)).projects.length, 0);
    await assert.rejects(h.marketSaveResultToRecord({...first, newProjectName:'Case A', newRecordName:'   '}), /记录/);
    assert.equal((await h.marketResultDestinations(first)).projects.length, 0);
    const create = {...first, newProjectName:'Case A', newRecordName:'Sample report'};
    // Reject the invalid card after the database insert, then retry the original run with a repaired profile.
    await assert.rejects(h.marketSaveResultToRecord(create), /卡片字段/);
    assert.equal((await h.marketResultDestinations(first)).projects.length, 0);
    await studio.close();
    await writeProfile(fields);
    studio = make();
    await studio.initialize();
    h = studio.handlers;
    const [a,b] = await Promise.all([h.marketSaveResultToRecord(create), h.marketSaveResultToRecord(create)]);
    assert.equal(a.savedRecord.id, b.savedRecord.id);
    assert.deepEqual([a.reused,b.reused].sort(), [false,true]);
    assert.equal(a.record.payload.status, 'planned');
    assert.deepEqual(a.record.payload.userCard, {fields, values:{}, quotes:{}});
    const project = a.savedRecord.projectId;
    const destinations = await h.marketResultDestinations(first);
    assert.equal(destinations.fixedProject, true);
    assert.deepEqual(destinations.records.map(record => record.id), [a.savedRecord.id]);
    assert.equal((await h.researchRecordResults({project_id:project, record_id:a.savedRecord.id})).resources.length, 1);
    const blank = await h.notebookProjectCreate({name:'Empty separate database'});
    const blankChat = await sample();
    assert.deepEqual((await h.marketResultDestinations({...blankChat, project_id:blank.id})).records, []);
    const inBlank = await h.marketSaveResultToRecord({...blankChat, project_id:blank.id, newRecordName:'First analysis'});
    assert.equal(inBlank.record.project_id, blank.id);
    const second = await sample();
    const newRecord = {...second, project_id:project, newRecordName:'Repeat measurement'};
    const saved = await h.marketSaveResultToRecord(newRecord);
    assert.equal(saved.savedRecord.projectId, project);
    assert.notEqual(saved.savedRecord.id, a.savedRecord.id);
    assert.equal((await h.marketSaveResultToRecord(newRecord)).reused, true);
    await assert.rejects(h.marketSaveResultToRecord({...second,newProjectName:'Elsewhere',newRecordName:'Other'}), /所属的数据库/);
    const all = await h.notebookState({project_id:project});
    assert.equal(all.projects.length,2);
    assert.equal(all.records.filter(r=>r.kind === 'experiment').length,2);
    assert.deepEqual(all.records.find(r => r.id === saved.record.id).payload.agentResultIds, saved.record.payload.agentResultIds);
    await studio.close();
    studio = make();
    await studio.initialize();
    h = studio.handlers;
    const replay = await h.marketSaveResultToRecord(create);
    assert.equal(replay.reused, true);
    assert.deepEqual(replay.savedRecord, a.savedRecord);
    assert.equal((await h.marketResultDestinations(first)).records.length, 2);
    const id=a.record.payload.agentResultIds[0],target={project_id:project,resourceId:id};
    const archived=await h.researchReadResult(target),run=archived.analysis.workflowRun;
    const port=Object.keys(run.outputFiles)[0];
    assert.ok(port);
    await h.clearMessages({id:first.id});
    const output=await h.marketReadArchivedExport({...target,port});
    const data=Buffer.from(output.base64,'base64');
    assert.equal(c.sha256(data),run.outputFiles[port].sha256);
});
