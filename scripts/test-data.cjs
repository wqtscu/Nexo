'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {collectImportFiles} = require('../app/data/import-selection.cjs');
const {resolveRuntimePaths, workerLaunch} = require('../app/runtime/platform.cjs');
const {readImage} = require('../app/figures/reference-style.cjs');
const {runWorker} = require('../app/runtime/worker-client.cjs');
const {default: defaultConfig} = require('../resources/config-contract.json');

const root = path.resolve(__dirname, '..');
const digest = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');

async function main() {
    const input = await fs.realpath(process.env.NEXO_TEST_DATA || path.join(root, 'test-data'));
    const batteryFolder = path.join(input, '电化学数据');
    const corrosionFolder = path.join(input, '金属腐蚀数据');
    const inputFiles = await Promise.all([batteryFolder, corrosionFolder].map(async folder =>
        (await fs.readdir(folder)).filter(name => !name.startsWith('.')).map(name => path.join(folder, name))
    ));
    const hashes = new Map(await Promise.all(inputFiles.flat().map(async file => [file, await digest(file)])));
    const selected = await collectImportFiles([input]);
    const batteries = selected.paths.filter(file => file.endsWith('.ndax'));
    const images = selected.paths.filter(file => file.endsWith('.png'));
    const workbooks = selected.paths.filter(file => file.endsWith('.xlsx'));
    assert.equal(batteries.length, 9);
    assert.equal(images.length, 6);
    assert.equal(workbooks.length, 1);
    assert.equal(selected.skipped, 1);
    assert.equal(inputFiles.flat().filter(file => file.endsWith('.opju')).length, 1);

    const build = path.join(root, 'build');
    await fs.mkdir(build, {recursive: true});
    const temp = await fs.mkdtemp(path.join(build, 'real-data-test-'));
    try {
        const plan = await workerLaunch({paths: resolveRuntimePaths({projectRoot: root}), dataRoot: temp});
        const worker = request => runWorker(plan, request);
        const render = async (source, name, patch) => {
            const out = path.join(temp, name);
            await worker({action: 'render', path: source.path, metadata: source.metadata,
                config: defaultConfig, patch, out, media: 'files'});
            for (const ext of ['png', 'svg', 'pdf', 'pptx']) {
                assert((await fs.stat(path.join(out, 'figure.' + ext))).size > 0);
            }
        };

        let batteryRows = 0;
        let plotted = false;
        for (const [index, file] of batteries.entries()) {
            const imported = await worker({action: 'table_import', path: file, target: path.join(temp, 'neware-' + index)});
            assert.equal(imported.meta.original_sha256, hashes.get(file));
            batteryRows += imported.rows;
            if (!plotted && imported.context.capabilities.includes('cycling_ce')) {
                await render(imported, 'battery-plot', {plot_type: 'cycling_ce', capacity_unit: 'mAh', cycles: []});
                plotted = true;
            }
        }
        assert(plotted);
        assert.equal(batteryRows, 117663);
        console.log('新威 NDAX：9 个文件、117,663 行，循环图与四种格式导出通过。');

        const workbook = workbooks[0];
        const inventory = await worker({action: 'workbook_preview', path: workbook});
        const ranges = new Map([
            ['PD-动电位计划', 'A2:L20'], ['腐蚀速率柱状图', 'A2:D8'],
            ['Nyquist图', 'A3:X20'], ['Bode图', 'A5:X20'],
            ['MS', 'A2:G20'], ['白光干涉图', 'A2:B20'],
        ]);
        assert.deepEqual(new Set(inventory.sheets.map(sheet => sheet.name)), new Set(ranges.keys()));
        assert.equal(inventory.images.length, 6);
        assert.deepEqual(inventory.image_warnings, []);
        for (const [index, sheet] of inventory.sheets.entries()) {
            const imported = await worker({action: 'table_import', path: workbook, sheet: sheet.name,
                cell_range: ranges.get(sheet.name), header_mode: 'column_letters', target: path.join(temp, 'sheet-' + index)});
            assert.equal(imported.meta.original_sha256, hashes.get(workbook));
            assert(imported.rows > 0);
            if (sheet.name === '腐蚀速率柱状图') {
                await render(imported, 'corrosion-plot', {plot_type: 'line', mapping: {x: 'A', y: ['B']}});
            }
        }
        for (const [index, image] of inventory.images.entries()) {
            const extracted = await worker({action: 'workbook_image', path: workbook, image_id: image.image_id,
                workbook_sha256: inventory.workbook_sha256, target: path.join(temp, 'workbook-image-' + index)});
            assert.equal(await digest(extracted.path), image.sha256);
        }
        for (const file of images) {
            assert.equal((await readImage(file)).sha256, hashes.get(file));
        }
        console.log('金属腐蚀：6 个工作表选区、6 张内嵌图、6 张 PNG 及图表导出通过。');
        console.log('Origin OPJU：当前导入器跳过此格式。');
    } finally {
        await fs.rm(temp, {recursive: true, force: true});
        for (const [file, original] of hashes) assert.equal(await digest(file), original);
    }
    console.log('17 个测试原件的 SHA-256 全部保持一致。');
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
