'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {root, build} = require('./test-paths.cjs');
const c = require('../../app/workflows/contract.cjs');
const {createLibrary} = require('../../app/workflows/library.cjs');
const {bundled, marketExample, grids} = require('../../app/workflows/market-examples.cjs');
const {region} = require('../../scripts/build-official-workflows.cjs');
const macRuntime = {skip: process.platform !== 'darwin' || process.arch !== 'arm64'};

test('market sample figures agree with current bundled operators, including source records and exclusions', macRuntime, async () => {
    const previews = await require('../../scripts/build-market-examples.cjs').buildMarketExamples();
    assert.deepEqual(bundled, previews);
    const byKind = Object.fromEntries(Object.values(previews).map(p => [p.kind, p]));
    assert.deepEqual(byKind.report.records.map(r => r.row), [2,3,4,5,6,7]);
    assert.equal(byKind.report.records.at(-1).closed, false);
    assert.deepEqual(byKind.report.retention.map(r => [r.cycle, r.value]), [[1,100], [2,80]]);
    assert.equal(byKind.report.report, 'retention.csv');
    assert.deepEqual(byKind.quality.records.map(r => r.row), [1,2,3,4,5]);
    assert.deepEqual(byKind.quality.excluded[0].rows, [5]);
    assert.equal(byKind.quality.excluded[0].cycle, 3);
    assert.equal(byKind.region.regions[0].area, 40);
    assert.deepEqual(byKind.custom.results.find(f=>f.title==='论文保持率').rows,[['90 %']]);
});

test('a custom preview only retains results of the published sample, never other selected inputs or assertions', macRuntime, async t => {
    const directory = await fs.mkdtemp(path.join(build, 'market-preview-'));
    t.after(() => fs.rm(directory, {force:true, recursive:true}));
    const catalog = path.join(directory, 'catalog');
    require('../../scripts/build-official-agents.cjs').build(catalog, {store:true});
    const executePython = require('../../app/workflows/bundled-executor.cjs').bundledExecutor(root, catalog, directory);
    const db = createLibrary({directory, projectRoot: root, executePython});
    t.after(() => db.close());
    const workflow = c.definition({...structuredClone(region), id: 'test/custom-area'});
    const ref = c.refOf(workflow);
    const agent = {format:'nexo.agent/1', id:'test/measure', version:'1.0.0', title:'Measure', category:'Image',
        description:'Measure the selected regions', workflow:ref};
    const share = {format:'nexo.agent-bundle/1',agent,workflow:{format:'nexo.bundle/1',entry:ref,workflows:[workflow]}};
    db.installAgent(share);
    const read = () => db.inspectAgent(share).example;
    const sample = workflow.examples[0];
    assert.equal(read().kind, 'custom');
    assert.equal(read().results, null);
    const privateInputs = structuredClone(sample.inputs);
    privateInputs.regions[0].id = 'private';
    await db.run({ref,inputs:privateInputs,keepOutputs:true,chatContext:{origin:'selected'}});
    assert.equal(read().results, null);
    const failClosed = {origin:'example', exampleId:sample.id};
    await db.run({ref,inputs:privateInputs,keepOutputs:true,chatContext:failClosed});
    assert.equal(read().results, null);
    await db.run({ref,inputs:sample.inputs,keepOutputs:true,chatContext:failClosed});
    assert.deepEqual(read().results[0].rows, [['particle','sample','40']]);
    assert(!JSON.stringify(read()).includes('private'));
    assert.equal(marketExample({...workflow, examples:[]},'unlisted',null), null);
    assert.deepEqual(grids({file:{name:'draft.pdf',base64:'private-bytes'}}), [{title:'file',columns:[],rows:[['draft.pdf']]}]);
});

test('compact custom examples retain each measured quantity and its declared unit', () => {
    assert.deepEqual(grids({peakWidth: 2.5}, {peakWidth: {schema: {type:'number', description:'峰宽', unit:'°'}}}),
        [{title:'峰宽 (°)', columns:[], rows:[['2.5']]}]);
    const [dataset] = grids({measurements:[{sampleId:'A', signal:32}]}, {
        measurements: {schema:{type:'array', items:{type:'object', properties:{signal:{type:'number', description:'信号', unit:'mV'}}}}}
    });
    assert.deepEqual(dataset.columns, ['sample Id', '信号 (mV)']);
    assert.deepEqual(dataset.rows, [['A','32']]);
});

test('an imported package can only claim a catalog match for the pinned built-in version', async t => {
    const directory = await fs.mkdtemp(path.join(build, 'market-import-identity-'));
    const agentCatalog = path.join(directory, 'catalog');
    require('../../scripts/build-official-agents.cjs').build(agentCatalog);
    const studio = require('../studio-core.cjs').createStudio({projectRoot:root, dataRoot:directory, agentCatalog,
        emit() {}, dialog: async () => ({canceled:true}), openPath:async () => {}, openExternal:async () => {}});
    t.after(async () => { await studio.close(); await fs.rm(directory, {recursive:true, force:true}); });
    await studio.initialize();
    const file = path.join(agentCatalog,'neware-review.nexoagent');
    const inspect = async file => (await studio.handlers.marketInspectFile({path:file})).item;
    assert.equal((await inspect(file)).matchesBundledAgent,true);
    const separate = JSON.parse(await fs.readFile(file,'utf8'));
    separate.agent.description += ' Altered package.';
    const modified = path.join(directory,'copy.nexoagent');
    await fs.writeFile(modified,JSON.stringify(separate));
    const result = await inspect(modified);
    assert.equal(result.matchesBundledAgent,false);
    assert.equal(result.official,false);
});
