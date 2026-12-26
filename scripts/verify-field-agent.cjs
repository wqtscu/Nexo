'use strict';

// Replay a photo-only case from verify-field-links.py using the ordinary chat
// tools. The model boundary is local; the lab archive, decoder and computation are real.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const root = path.resolve(__dirname, '..');
const hash = value => createHash('sha256').update(value).digest('hex');

async function verify(receipt) {
    const pack = path.dirname(path.resolve(receipt));
    const report = JSON.parse(await fs.readFile(receipt, 'utf8'));
    const sample = report.cases.find(item => item.status === 'linked' && item.evidence?.field === 'photoLabel');
    assert(sample && path.basename(sample.file) === sample.file);
    const original = path.join(root, 'test-data', '电化学数据', sample.file);
    assert.equal(hash(await fs.readFile(original)), sample.sha256);
    const reference = JSON.parse(execFileSync(path.join(root, 'work/.venv/bin/python'), ['-B','-c',
        "import NewareNDA,json,statistics,sys; v=NewareNDA.read(sys.argv[1],software_cycle_number=False,log_level='ERROR')['Voltage']; print(json.dumps({'rows':len(v),'mean':statistics.fmean(v)}))",
        original], {encoding:'utf8'}));
    const project = JSON.parse(await fs.readFile(path.join(pack, 'simulated-captures.vflab'), 'utf8')).project_id;
    const isolated = await fs.mkdtemp(path.join(pack, 'agent-'));
    await fs.cp(path.join(pack, 'library'), path.join(isolated, 'research-workbench'), {recursive:true});
    globalThis.fetch = async () => { throw Error('Network access is disabled during field-data replay'); };
    const calls = [];
    require('../app/models/services.cjs').callDeepSeek = async (_key, _model, body) => {
        const prior = body.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
        let name, args;
        switch (prior.length) {
        case 0: name = 'read_record'; args = {record_id:sample.recordId}; break;
        case 1: name = 'load_record_data'; args = {record_ids:[sample.recordId]}; break;
        case 2: {
            const ids = prior[1].loaded_dataset_ids;
            assert.equal(ids?.length, 1);
            name = 'analyze_data'; args = {datasetId:ids[0],query:{method:'summary',columns:['voltage_V']}}; break;
        }
        default: return {choices:[{finish_reason:'stop',message:{content:'已从现场记录关联的文件完成电压统计。'}}]};
        }
        assert(body.tools?.some(t => t.function.name === name));
        calls.push(name);
        return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:'local-'+calls.length,type:'function',
            function:{name,arguments:JSON.stringify(args)}}]}}]};
    };
    const studio = require('../shared/studio-core.cjs').createStudio({projectRoot:root,dataRoot:isolated,
        keyFilePath:path.join(isolated,'synthetic-keys.json'),emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
    try {
        await studio.initialize();
        const h = studio.handlers;
        await h.preferencesSave({patch:{providerSharksEnabled:false}});
        await h.settingsSave({networkMode:'cloud',model:'deepseek-flash',apiKey:'local-test-no-network'});
        const session = await h.notebookOpenChat({project_id:project,id:sample.recordId});
        const final = await h.chat({id:session.id,text:'请读取这条现场记录，计算关联原始文件里全部采样点的电压均值。'});
        assert.equal(final.agentRun.status,'completed');
        const [result] = final.agentRun.hypothesisComputations;
        assert.equal(result.sourceDataset.sha256,sample.sha256);
        assert.deepEqual(result.fieldObservation.matchEvidence,sample.evidence);
        assert.equal(result.fieldObservation.sha256,sample.verifiedObservation.sha256);
        const step = result.sources[0].steps[0];
        const mean = step.groups[0].fields[0].mean;
        assert.equal(step.used_rows,reference.rows);
        assert(Math.abs(mean-reference.mean) < 1e-7);
        const reply = final.messages.findLast(m => m.kind==='agent'&&m.runId===final.agentRun.id);
        const db = new DatabaseSync(path.join(isolated,'research-workbench','lab.sqlite'),{readOnly:true});
        try {
            const saved = db.prepare('SELECT body,sha256 FROM workspace_snapshots WHERE resource_id=?').get(reply.researchResultId);
            assert(saved && hash(saved.body) === saved.sha256);
            assert.deepEqual(JSON.parse(saved.body).analysis.hypothesisEvidence.computations,[result]);
        } finally { db.close(); }
        assert.equal(hash(await fs.readFile(original)), sample.sha256);
        const output = path.join(isolated,'validation.json');
        await fs.writeFile(output,JSON.stringify({model:'local tool-call fixture',networkUsed:false,toolCalls:calls,
            file:sample.file,source:result.sourceDataset,observation:result.fieldObservation,rows:step.used_rows,
            meanVoltageV:mean,independentMeanVoltageV:reference.mean,projectResult:reply.researchResultId},null,2)+'\n');
        console.log(output);
    } finally { await studio.close(); }
}

verify(process.argv[2]).catch(error => { console.error(error.stack); process.exitCode=1; });
