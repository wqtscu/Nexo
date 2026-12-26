'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {root, build} = require('./test-paths.cjs');
const stem = require('../../app/workflows/stem-workflow.cjs');
const {sha256} = require('../../app/workflows/contract.cjs');

test('Tools retains DM4 pixels on an explicit file run, then applies a correction to a verified replay',
    {skip: process.platform !== 'darwin' || process.arch !== 'arm64'}, async t => {
    const dataRoot = await fs.mkdtemp(path.join(build, 'stem-correction-'));
    t.after(() => fs.rm(dataRoot, {recursive:true, force:true}));
    const agentCatalog = path.join(dataRoot, 'catalog');
    require('../../scripts/build-official-agents.cjs').build(agentCatalog);
    const studio = require('../studio-core.cjs').createStudio({
        projectRoot:root, dataRoot, workflowData:path.join(dataRoot,'wf'), agentCatalog,
        dialog:assert.fail, emit:()=>{}, openPath:assert.fail, openExternal:assert.fail
    });
    try {
        await studio.initialize();
        const h = studio.handlers;
        await h.settingsSave({networkMode:'offline'});
        const item = (await h.marketList()).items.find(x => x.id === stem.identity.id);
        await h.marketInstall({ref:item.ref});
        const {id} = await h.marketStart({ref:item.ref});
        const file = path.join(dataRoot, 'user copy.dm4');
        const input = stem.definition(stem.identity).examples[0].inputs.file;
        const bytes = Buffer.from(input.base64, 'base64');
        await fs.writeFile(file, bytes);
        const first = await h.marketRun({id, files:{file}});
        const result = first.messages.at(-1).marketResult;
        assert.equal(result?.inputs.file.sha256,sha256(bytes));
        assert.equal(result.preview.summary.display,'principal');
        await fs.unlink(file);
        for (const [text,display] of [
            ['显示全部反射，并保存到工具','reflections'],
            ['这个数据的原子取向其实只有一个，只保留主取向','principal'],
            ['我的意思是在原始的STEM上染色 不是在识别出来的原子点上染色','gold']
        ]) {
            const next = await h.chat({id, references:[], text});
            const reply = next.messages.at(-1);
            assert.equal(next.agentRun?.status,'completed',reply.text);
            const r = reply.marketResult;
            assert.equal(r.inputs.file.sha256,sha256(bytes));
            assert.equal(r.preview.summary.display,display);
            if (display==='gold') {
                assert.equal(r.preview.summary.display_source,'raw_pixels');
                assert.equal(r.savedPreferences,undefined);
            } else assert.equal(r.savedPreferences?.display,display);
            assert.equal((await h.referenceIndex({id})).filter(x=>x.kind==='workflow_file').length,1);
        }
    } finally { await studio.close(); }
});
