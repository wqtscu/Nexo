'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const contract = require('../app/workflows/contract.cjs');
const {execute} = require('../app/workflows/execute.cjs');
const {bundledExecutor} = require('../app/workflows/bundled-executor.cjs');
const {build} = require('./build-official-agents.cjs');
const {grids, resultTables} = require('../app/workflows/market-examples.cjs');

const root = path.resolve(__dirname, '..');
const destination = path.join(root, 'app/workflows/market-examples.json');

// Use only the bundled operators and the signed-off example inputs. Browsing a
// package never runs its code. The workflow digest includes the example bytes
// and the digests of all referenced dependencies.
async function buildMarketExamples() {
    const buildRoot = path.join(root, 'build');
    await fs.mkdir(buildRoot, {recursive: true});
    const workspace = await fs.mkdtemp(path.join(buildRoot, 'market-examples-'));
    try {
        const catalog = path.join(workspace, 'catalog');
        build(catalog, {store: true});
        const runOperator = bundledExecutor(root, catalog, workspace);
        const previews = {};
        for (const name of (await fs.readdir(catalog)).filter(file => file.endsWith('.nexoagent')).sort()) {
            const {workflow: bundle, agent} = JSON.parse(await fs.readFile(path.join(catalog, name), 'utf8'));
            const workflows = new Map(bundle.workflows.map(raw => {
                const workflow = contract.definition(raw);
                return [contract.digest(workflow), workflow];
            }));
            const resolve = ref => workflows.get(ref.digest);
            const workflow = resolve(bundle.entry);
            const sample = workflow.examples[0];
            let records;
            const executePython = async request => {
                const result = await runOperator(request);
                if (result.records) records = result.records;
                return result;
            };
            const {outputs} = await execute(workflow, sample.inputs, {resolve, executePython});
            let preview;
            if (workflow.resultCard) {
                const results = resultTables(workflow, outputs);
                if (agent.id === 'nexo/cycling-comparison') {
                    const roles = {verdict:'conclusion', differences:'comparisonCondition', missing:'comparisonCondition',
                        baseline_rows:'evidence', source_rows:'evidence'};
                    for (const field of workflow.resultCard.fields) {
                        const role = field.port === 'comparison' && field.path?.length === 1 && roles[field.path[0]];
                        const result = results.find(row => row.title === field.label);
                        if (role && result) result.kind = role;
                    }
                }
                preview = {kind:'custom',inputs:grids(sample.inputs,workflow.inputs), results};
            } else if (agent.id === 'nexo/region-measurement') {
                const {width, height, pixel_um: pixelSize} = sample.inputs.image;
                const regions = sample.inputs.regions.map(({id, left, top, right, bottom}) =>
                    ({id, left, top, right, bottom, area: outputs.areas.find(row => row.id === id).area_um2}));
                preview = {kind: 'region', width, height, pixelSize, regions};
            } else {
                preview = {
                    kind: outputs.report ? 'report' : 'quality',
                    filename: sample.inputs.file.name,
                    records: records.map(row => ({row: row.source_row, cycle: row.cycle_index,
                        phase: row.phase, capacity: row.capacity_mAh, closed: Boolean(row.step_closed)})),
                    retention: outputs.retention.map(row => ({cycle: row.cycle_index, value: row.retention_percent,
                        discharge: row.discharge_capacity_mAh})),
                    excluded: outputs.excluded.map(row => ({cycle: row.cycle_index, rows: row.source_rows, reason: row.reason})),
                    ...(outputs.report && {report: outputs.report.name}),
                };
            }
            previews[bundle.entry.digest] = {id: sample.id, ...preview};
        }
        return previews;
    } finally {
        await fs.rm(workspace, {recursive:true, force:true});
    }
}

if (require.main === module) {
    buildMarketExamples().then(async previews => {
        if (process.argv.includes('--check')) {
            if (!isDeepStrictEqual(previews, JSON.parse(await fs.readFile(destination, 'utf8'))))
                throw Error('Market examples differ from their current workflow results.');
        } else {
            await fs.writeFile(destination, JSON.stringify(previews, null, 2) + '\n');
        }
    }).catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = {buildMarketExamples};
