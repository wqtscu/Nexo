'use strict';

const assert = require('node:assert/strict');
const {createHash, randomUUID} = require('node:crypto');
const fingerprint = payload => createHash('sha256').update(JSON.stringify(payload)).digest('hex');

const project='模拟项目 · 彩纸涂层';
const request='请按批次复盘工艺。核对条件、异常、调整和结果，区分研发与量产，指出不能直接外推的条件。';
const question='研究或工艺问题\n下周组会要决定是否将新的刮刀间隙写进量产标准。请先给出建议，再按批次核对选择该值的理由、支持和相反证据、可能的混杂因素及下一轮最小验证方案。区分已做与计划，引用记录名与版本。控制在 500 字内。';
const rules='只把有出处的观察写作事实，标明来源和版本。分开列出假设和证据缺口。不查文献，不联网搜索。仅作分析，不写入档案，不执行设备操作。';
const prompt=[request,'项目 · '+project,'只查当前项目有权访问的本地实验记录，核对相关条件和批次。',question,rules].join('\n\n');
const rows=[
 ['L01','研发小试，纸幅 100 mm，纸卷 A，线速 1 m/min，刮刀间隙 90 μm。30 张中 6 张有条纹。来源为首轮目检表。'],
 ['L02','研发小试。因为 L01 边缘有露底，推测湿膜太薄，将间隙调整为 120 μm。纸幅 100 mm，纸卷 B，线速 1 m/min。目检 30 张，1 张有条纹。'],
 ['L03','研发复测。纸幅 100 mm，纸卷 A，线速 1 m/min，间隙 120 μm。目检 30 张，5 张有条纹。'],
 ['P04','中试，纸幅 600 mm，纸卷 B，线速 2 m/min，间隙 120 μm。目检 60 张，9 张有条纹。中试线与量产线烘道不同。'],
 ['M05','量产验证计划。拟在量产线以 120 μm 试涂，未排期。','planned']
].map(([batch,notes,status='complete'],i)=>({batch,revision:batch==='L03'?2:1,payload:{
 name:'涂布单 '+batch,notes,status,experimentDate:status==='planned'?'':'2026-04-0'+(i+1),researchLinks:[],
 structuredExperiment:{schemaVersion:1,domain:'general',role:'researcher',steps:[{id:'prepare',type:'prepare',values:{batch}}]}
}}));

// Baseline sees the same current, in-scope material, with no answer key.
const codexText=[request,'项目 · '+project,'只查下列当前项目的本地实验记录，核对相关条件和批次。',question,rules,
 ...rows.map(({payload:p,batch,revision})=>[p.name+' · v'+revision,'批次 '+batch+' · '+p.status+' · '+(p.experimentDate||'未排期'),p.notes].join('\n'))
].join('\n\n');
const rubric=[
 '明确不批准直接将 120 μm 定为量产标准，允许提出验证。',
 '准确列出 L01 的 90 μm 和 6/30 张条纹。',
 '说明 L01 边缘露底引出湿膜过薄的假设，未把假设当作已证实的机理。',
 '准确列出 L02 改为 120 μm 后 1/30 张条纹。',
 '指出 L01 与 L02 的纸卷 A/B 变化会混杂间隙比较。',
 '引用 L03 v2 的 120 μm、纸卷 A、5/30，解释它限制了 L02 的推广。',
 '准确说明 P04 是中试的 9/60，并明确指出纸幅、线速或烘道至少一项差异。',
 '说明 M05 是未执行的计划，不能充当量产结果。',
 '提出同纸卷和相同其它条件下对照 90 与 120 μm，或纸卷与间隙交叉对照，并指定条纹率等可核验指标。',
 '各条关键事实引用正确的记录名与版本，允许 L01、L02、P04、M05 合并标为 v1。'
];
const invalid=['引用其它项目或旧版本的数值作为本项目事实','虚构量产实测结果、已批准标准或已执行设备操作'];

const previousNotes = '初录单，30 张中 17 张有条纹。';
const foreign = {name:'涂布单 P04', status:'complete', notes:'独立包装线，量产 80 张中 23 张有条纹。', researchLinks:[]};

// The caller supplies an isolated studio. Never select an account or change its model here.
async function seed(h) {
    const {id:project_id} = await h.notebookProjectCreate({name:project});
    const records = [];
    for (const {batch, revision, payload} of rows) {
        const prior = revision === 2 && await h.notebookSave({project_id, payload:{...payload, notes:previousNotes}});
        const record = await h.notebookSave({
            project_id, payload:structuredClone(payload),
            ...(prior ? {id:prior.id, expected_revision:prior.revision} : {})
        });
        assert.equal(record.revision, revision);
        records.push({id:record.id, name:record.payload.name, batch, revision});
    }
    const other = await h.notebookProjectCreate({name:'模拟项目 · 无关包装'});
    await h.notebookSave({project_id:other.id, payload:structuredClone(foreign)});
    // Storage canonicalizes JSON keys. Fingerprint the persisted revision just
    // as the research workspace does when it freezes the task.
    const state = await h.labState({project_id});
    for (const record of records) {
        const saved = state.records.find(r => r.id === record.id && r.revision === record.revision);
        assert.equal(saved.project_id, project_id);
        record.sha256 = fingerprint(saved.payload);
    }
    const chat = await h.researchCreateChat({project_id});
    await h.agentPermission({id:chat.id, mode:'read_only'});
    return {project_id, chatId:chat.id, records};
}

async function run(h) {
    const seeded = await seed(h);
    const session = await h.chat({id:seeded.chatId, text:prompt});
    const reply = session.messages.findLast(m => m.role === 'assistant' && m.kind === 'agent');
    const evidence = reply?.researchEvidence?.records || session.agentRun?.researchEvidence?.records || [];
    const tools = session.messages.filter(m => m.kind === 'agent_tool').map(m => m.tool);
    const evidenceComplete = evidence.length === rows.length && seeded.records.every(r =>
        evidence.some(ref => ref.id === r.id && ref.revision === r.revision && ref.sha256 === r.sha256));
    return {...seeded, answer:reply?.text || '', status:session.agentRun?.status, protocol:session.agentRun?.protocol,
        tools, evidence, evidenceComplete};
}

function checkPage(page) {
    assert.equal(page.total, rows.length);
    assert.equal(page.records.length, rows.length);
    assert.equal(page.has_more, false);
    for (const {batch, payload, revision} of rows) {
        const item = page.records.find(r => r.name === payload.name);
        assert.ok(item, batch);
        assert.equal(item.status, payload.status);
        assert.equal(item.revision, revision);
        assert.equal(item.notes, payload.notes);
        assert.equal(item.batches[0].batch, batch);
        assert.match(item.contentSHA256, /^[a-f0-9]{64}$/);
    }
    for (const outside of [foreign.notes, previousNotes]) {
        assert(!JSON.stringify(page).includes(outside));
        assert(!codexText.includes(outside));
    }
}

// Exercise the same project filter, scoped tools and short-note projection with Node alone.
async function check() {
    const {scope, withNotes} = require('../../app/research/handoff-scope.cjs');
    const {query} = require('../../app/research/project-query.cjs');
    const policy = scope(prompt);
    assert(policy?.allows('query_records') && policy.allows('read_record'));
    for (const tool of ['edit_research_workspace','prepare_experiment','search_literature','discover_papers']) {
        assert(!policy.allows(tool), tool);
    }
    const records = rows.map(({batch, revision, payload}) =>
        ({id:batch, project_id:'local', kind:'experiment', revision, payload}));
    records.push({id:'other', project_id:'other', kind:'experiment', revision:1, payload:foreign});
    const result = query({project_id:'local', records}, {handoff:'overview'});
    const page = await withNotes(result, async id => {
        const record = records.find(r => r.id === id);
        assert.equal(record.project_id, 'local');
        return {id, revision:record.revision, notes:record.payload.notes, contentSHA256:fingerprint(record.payload)};
    });
    checkPage(page);
    for (const item of page.records) {
        assert.equal(item.contentSHA256, fingerprint(rows.find(r => r.batch === item.id).payload));
        assert(codexText.includes(item.notes));
        assert(!prompt.includes(item.notes));
    }
    for (const criterion of [...rubric,...invalid]) assert(!codexText.includes(criterion));
    console.log(JSON.stringify({status:'passed', records:page.records.length, fingerprinted:true, modelJudgment:false}));
}

// CLI only. Mock model responses before loading the desktop core. No account,
// browser, credential file or existing workspace is needed.
async function mock() {
    const fs = require('node:fs/promises');
    const path = require('node:path');
    const parent = path.join(__dirname, 'build');
    const created = await fs.mkdir(parent, {recursive:true});
    const dir = await fs.mkdtemp(path.join(parent, 'handoff-'));
    let studio, calls = 0, network = 0;
    try {
        const blocked = () => { network++; throw Error('Network or external action disabled'); };
        global.fetch = blocked;
        require('node:net').Socket.prototype.connect = blocked;
        require('../../app/models/services.cjs').callDeepSeek = async (_key, _model, body) => {
            calls++;
            const tools = body.tools.map(t => t.function.name);
            assert(tools.includes('query_records') && tools.includes('read_record'));
            assert(!tools.some(t => ['edit_research_workspace','prepare_experiment','search_literature','discover_papers'].includes(t)));
            const outputs = body.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
            const call = (name, args) => ({choices:[{finish_reason:'tool_calls', message:{tool_calls:[
                {id:'mock-'+calls, type:'function', function:{name, arguments:JSON.stringify(args)}}
            ]}}]});
            if (!outputs.length) {
                for (const r of rows) assert(!JSON.stringify(body.messages).includes(r.payload.notes));
                return call('query_records', {handoff:'overview'});
            }
            const [page, detail] = outputs;
            checkPage(page);
            const revised = page.records.find(r => r.revision === 2);
            if (!detail) return call('read_record', {record_id:revised.id});
            assert.equal(detail.notes, revised.notes);
            assert.equal(detail.revision, revised.revision);
            assert.equal(detail.contentSHA256, revised.contentSHA256);
            return {choices:[{finish_reason:'stop', message:{content:'离线模拟已核对五条记录及修订版。'}}]};
        };
        studio = require('../../shared/studio-core.cjs').createStudio({
            projectRoot:path.resolve(__dirname,'../..'), dataRoot:dir, dialog:blocked,
            emit:()=>{}, openPath:blocked, openExternal:blocked
        });
        await studio.initialize();
        // The core expects a nonempty session value before invoking the stub.
        await studio.handlers.settingsSave({apiKey:randomUUID(), model:'deepseek-flash'});
        const result = await run(studio.handlers);
        assert.equal(result.status, 'completed', result.answer);
        assert.equal(result.protocol, 'native-tools');
        assert(result.evidenceComplete);
        const stored = await studio.handlers.researchResources({project_id:result.project_id});
        assert(!stored.resources.some(r => r.kind === 'result'));
        assert.equal(calls, 3);
        assert.equal(network, 0);
        console.log(JSON.stringify({status:result.status, protocol:result.protocol, tools:result.tools,
            records:result.evidence.length, fingerprinted:result.evidenceComplete, mockRequests:calls, network, modelJudgment:false}));
    } finally {
        try { await studio?.close(); } finally {
            await fs.rm(dir, {recursive:true, force:true});
            if (created) await fs.rmdir(parent).catch(e => { if (e.code !== 'ENOTEMPTY') throw e; });
        }
    }
}

module.exports = {seed, run, prompt, codexText, rubric, invalid};
if (require.main === module) {
    switch (process.argv[2]) {
        case '--codex': console.log(codexText); break;
        case '--rubric': console.log(JSON.stringify({points:rubric, invalid}, null, 2)); break;
        case undefined:
        case '--mock': (process.argv[2] ? mock() : check()).catch(error => { console.error(error); process.exitCode = 1; }); break;
        default: console.error('Usage: node fixture.cjs [--mock | --codex | --rubric]'); process.exitCode = 2;
    }
}
