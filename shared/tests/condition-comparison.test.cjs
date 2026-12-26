'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {createStudio} = require('../studio-core.cjs');

const root = path.resolve(__dirname,'../..');
const build = path.join(root,'build','condition-qa');
const cycle = {sample:'电池对照 A',retention:'96',cell:'半电池',lower:'0.01',upper:'2.5',reference:'Li/Li⁺',
    current:'0.00016',currentUnit:'A/g',basis:'活性材料质量',temperature:'25',referenceCycle:'1',targetCycle:'100',protocol:'恒流循环'};

async function imported(h, projectId, target) {
    const {jobId} = await h.literatureImport({projectId,paths:[target]});
    for (let tries=0; tries<300; tries++) {
        const job=await h.literatureJob({jobId});
        if (job.status==='completed') return job.items[0].documentId;
        assert(['running','queued'].includes(job.status),JSON.stringify(job));
        await new Promise(resolve=>setTimeout(resolve,30));
    }
    throw Error('Synthetic PDF did not finish indexing');
}

test('conditions match only verified values, with frozen paper pages and original measurements after reopening', async()=>{
    await fs.mkdir(build,{recursive:true});
    const dataRoot=await fs.mkdtemp(path.join(build,'condition-core-'));
    const make=()=>createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),
        openPath:async()=>{},openExternal:async()=>{throw Error('Unexpected external operation');}});
    let studio=make();
    try {
        await studio.initialize();
        let h=studio.handlers;
        await h.settingsSave({networkMode:'offline'});
        const project_id=(await h.notebookProjectCreate({name:'合成循环对照'})).id;
        const foreign=(await h.notebookProjectCreate({name:'另一研究项目'})).id;
        const {project:{id:projectId}}=await h.literatureProjectCreate({name:'合成电池文献'});
        const pdfs=path.join(dataRoot,'fixtures');
        execFileSync(path.join(root,'work/.venv/bin/python'),['-B',path.join(__dirname,'literature-fixtures.py'),pdfs],{cwd:root});
        const file=path.join(pdfs,'paper.pdf');
        await fs.copyFile(path.join(pdfs,'battery.pdf'),file);
        const documentId=await imported(h,projectId,file);
        const paper=await h.literatureSource({projectId,documentId,page:1});
        assert.equal(paper.document.id,documentId);
        const source={kind:'literature',projectId,documentId,page:1,sha256:paper.document.sha256,indexRevision:paper.indexRevision,
            excerpt:'Lithium battery electrolyte transport.'};
        let board=await h.researchComparisonList({project_id});
        const save=(values,more={})=>h.researchComparisonSave({project_id,expected_revision:board.revision,
            values,source,page_overrides:{retention:2},confirmed:true,...more});
        await assert.rejects(save({...cycle,retention:'-5'}),/容量保持率不能小于 0%/);
        await assert.rejects(save(cycle,{source:{...source,excerpt:'Imaginary text that never appeared'}}),/原文不一致/);
        await assert.rejects(save(cycle,{page_overrides:{retention:3}}),/页码|页面/);
        board=await save(cycle);
        const first=board.rows[0];
        assert.equal(first.status,'checked');
        assert(first.conditionKey);
        const evidence=(id,field)=>h.researchComparisonEvidence({project_id,id,field});
        assert.equal((await evidence(first.id,'retention')).page,2);
        assert.equal((await evidence(first.id,'sample')).excerpt,source.excerpt);
        board=await save({...cycle,sample:'同条件 B',retention:'101',current:'0.16',currentUnit:'mA/g'});
        assert.equal(board.rows[1].conditionKey,first.conditionKey);
        board=await save({...cycle,sample:'电流不同 C',current:'0.18',currentUnit:'mA/g'});
        assert.notEqual(board.rows[2].conditionKey,first.conditionKey);
        board=await save({...cycle,sample:'数据不全 D',basis:'未记录'});
        assert.equal(board.rows[3].status,'incomplete');
        assert.equal(board.rows[3].cells.basis,'missing');
        assert.equal(board.rows[3].conditionKey,'');
        board=await save({...cycle,sample:'待核对 E'},{confirmed:false});
        assert.equal(board.rows[4].conditionKey,'');
        await assert.rejects(save(cycle,{expected_revision:0}),/重新载入/);
        assert.deepEqual((await h.researchComparisonList({project_id:foreign})).rows,[]);

        const record=await h.notebookSave({project_id,payload:{name:'扣式半电池循环',status:'complete',
            experimentDate:'2026-11-19',notes:'Original synthetic lab observation',researchLinks:[]}});
        const csv=path.join(pdfs,'cycle.csv');
        await fs.writeFile(csv,'Cycle,Retention (%)\n1,100\n100,96\n');
        const dataset=(await h.notebookDatabaseImport({project_id,path:csv,record_ids:[record.id]})).dataset;
        const state=(await h.notebookDatabaseState({project_id})).datasets.find(item=>item.id===dataset.id);
        const locator={kind:'dataset',datasetId:dataset.id,datasetRevision:state.revision,recordId:record.id,recordRevision:record.revision};
        await assert.rejects(save(cycle,{source:{...locator,dataCell:{field:state.fields[1],row:3}},page_overrides:{}}),/数据行或列不存在/);
        const unrelated=await h.notebookSave({project_id,payload:{name:'未关联记录',status:'complete',notes:'',researchLinks:[]}});
        await assert.rejects(save(cycle,{source:{...locator,recordId:unrelated.id,recordRevision:unrelated.revision,
            dataCell:{field:state.fields[1],row:2}},page_overrides:{}}),/未与这份数据或其文件夹明确关联/);
        board=await save({...cycle,sample:'本地观测 F'},{source:{...locator,dataCell:{field:state.fields[1],row:2}},page_overrides:{}});
        const measured=board.rows.at(-1);
        assert.equal(measured.conditionKey,first.conditionKey);
        assert.equal(measured.source.record,undefined);
        const computed=await h.notebookDatasetAnalyze({project_id,dataset_id:dataset.id,mode:'summary'});
        board=await save({...cycle,sample:'计算报告 G'},{source:{...locator,analysisId:computed.analysisId},page_overrides:{},confirmed:false});
        const report=await evidence(board.rows.at(-1).id,'retention');
        assert.equal(report.source.analysis.id,computed.analysisId);
        assert.match(report.source.analysis.resultHash,/^[a-f0-9]{64}$/);
        await h.notebookSave({project_id,id:record.id,expected_revision:record.revision,payload:{notes:'Changed after comparison'}});
        await fs.copyFile(path.join(pdfs,'revision-new.pdf'),file);
        assert.notEqual(await imported(h,projectId,file),documentId);

        await studio.close();
        studio=make();
        await studio.initialize(); h=studio.handlers;
        const reopened=await h.researchComparisonList({project_id});
        assert.deepEqual(reopened,board);
        const original=await evidence(first.id,'retention');
        assert.equal(original.page,2);
        assert.equal(createHash('sha256').update(await fs.readFile(original.path)).digest('hex'),source.sha256);
        const pinned=(await evidence(measured.id,'retention')).source;
        assert.equal(pinned.record.notes,'Original synthetic lab observation');
        assert.equal(pinned.record.revision,record.revision);
        assert.equal(pinned.dataCell.value,'96');
        assert.equal(pinned.dataCell.field,state.fields[1]);
        assert.equal(pinned.dataset.sha256,state.sha256);
        const remaining=await h.researchComparisonRemove({project_id,id:first.id,expected_revision:reopened.revision});
        assert(!remaining.rows.some(row=>row.id===first.id));
        assert.equal((await h.notebookState({project_id})).records.find(row=>row.id===record.id).payload.notes,'Changed after comparison');
    } finally {
        await studio.close();
        await fs.rm(dataRoot,{recursive:true,force:true});
    }
});
