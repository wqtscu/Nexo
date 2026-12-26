'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {readState, writeState} = require('../workspace/atomic-state.cjs');
const {validate:checkLiteraturePage} = require('../notebook/notebook-evidence.cjs');

const fields = [
    {id:'sample', title:'样品 / 材料'},
    {id:'retention', title:'容量保持率', unit:'%', numeric:true},
    {id:'cell', title:'电池体系', options:['半电池','全电池','三电极']},
    {id:'lower', title:'下限电压', unit:'V', numeric:true},
    {id:'upper', title:'上限电压', unit:'V', numeric:true},
    {id:'reference', title:'电压参照', hint:'如相对于 Li/Li⁺ 或全电池端电压'},
    {id:'current', title:'电流 / 倍率', numeric:true},
    {id:'currentUnit', title:'电流单位', options:['mA/g','A/g','mA/cm²','mA','C']},
    {id:'basis', title:'电流基准', hint:'质量或面积基准，倍率需注明 1 C 的定义'},
    {id:'temperature', title:'测试温度', unit:'°C', numeric:true},
    {id:'referenceCycle', title:'容量基准圈', unit:'圈', numeric:true},
    {id:'targetCycle', title:'对照圈数', unit:'圈', numeric:true},
    {id:'protocol', title:'循环条件', hint:'例如循环制度、形成步骤或保持电压'},
];
const byId = new Map(fields.map(field=>[field.id,field]));
const conditions = fields.filter(({id})=>!['sample','retention'].includes(id));
const clean = value=>value.normalize('NFKC').replace(/\s+/g,' ').trim();
const digest = value=>createHash('sha256').update(value).digest('hex');
const unspecified = /^(?:[-—–]+|n\/?a|n\/?r|unknown|not (?:reported|available|specified|applicable|measured)|未记录|未报告|未测(?:量|定)?|未披露|未说明|未知|不详|不适用)$/i;

function parseValues(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('观测字段无效');
    const values = {};
    for (const [key, inputValue] of Object.entries(input)) {
        const field = byId.get(key);
        if (!field || typeof inputValue !== 'string' || inputValue.length>500) throw Error('观测字段无效或超过长度限制');
        const value = inputValue.trim();
        if (!value) continue;
        if (field.options && !field.options.includes(value)) throw Error(field.title+'请选择列表中的值');
        if (field.numeric) {
            const normalized = clean(value).replace(/−/g,'-');
            if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized) || !Number.isFinite(Number(normalized))) {
                throw Error(field.title+'请输入数字');
            }
            values[key] = String(Number(normalized));
        } else if (!unspecified.test(clean(value))) values[key] = value;
    }
    const number = key=>Number(values[key]);
    if (values.lower && values.upper && number('lower')>=number('upper')) throw Error('上限电压需高于下限');
    if (number('retention')<0) throw Error('容量保持率不能小于 0%');
    if (number('current')<=0) throw Error('电流或倍率需大于 0');
    if (number('temperature') < -273.15) throw Error('测试温度不能低于 −273.15 °C');
    for (const key of ['referenceCycle','targetCycle']) {
        if (values[key] && (!Number.isSafeInteger(number(key)) || number(key)<1)) throw Error(byId.get(key).title+'须为正整数');
    }
    if (values.referenceCycle && values.targetCycle && number('referenceCycle')>number('targetCycle')) throw Error('对照圈数不能小于基准圈');
    return values;
}

function evaluate(row) {
    const {values, source, confirmed} = row;
    const missing = fields.filter(field=>!values[field.id]).map(field=>field.id);
    const normalized = Object.fromEntries(conditions.map(({id})=>[id,clean(values[id]||'')]));
    if (normalized.current && normalized.currentUnit==='A/g') {
        const [significand, exponent] = Number(normalized.current).toExponential().split('e');
        const scaled = Number(significand+'e'+(Number(exponent)+3));
        if (Number.isFinite(scaled)) {
            normalized.current = String(scaled);
            normalized.currentUnit = 'mA/g';
        }
    }
    const eligible = source.kind==='literature' || (
        source.record?.reviewState==='confirmed' && ['complete','running','failed'].includes(source.record.status) &&
        (source.kind==='record' || !!(source.dataCell || source.analysis))
    );
    const conditionKey = confirmed && eligible && !source.synthetic && !missing.length ? digest(JSON.stringify(normalized)) : '';
    return {missing, conditionKey, normalized,
        cells:Object.fromEntries(fields.map(({id})=>[id,values[id]?(confirmed&&eligible?'checked':'draft'):'missing'])),
        status:!eligible?'source_review':!confirmed?'draft':missing.length?'incomplete':'checked'};
}

function install({handlers, root, lab}) {
    let queue=Promise.resolve();
    function serialized(action) {
        const task=queue.then(action);
        queue=task.catch(()=>{});
        return task;
    }

    function file(project) {
        if (typeof project !== 'string' || !project || project.length>150) throw Error('请选择研究项目');
        return path.join(root(), 'research-workbench', 'condition-comparisons', digest(project)+'.json');
    }
    async function read(project) {
        try {
            const {value} = await readState(file(project));
            if (value.projectId!==project || value.schema!==1 || !Number.isSafeInteger(value.revision) || !Array.isArray(value.rows)) {
                throw Error('条件对照记录格式无效');
            }
            return value;
        } catch (error) {
            if (error.code!=='ENOENT') throw error;
            return {projectId:project,schema:1,revision:0,rows:[]};
        }
    }

    async function project(id) {
        file(id);
        const {projects} = await lab('state',{});
        if (!projects.some(item=>item.id===id)) throw Error('研究项目不存在');
    }
    function view(state) {
        return {revision:state.revision,fields,rows:state.rows.map(row=>{
            const {kind,title,projectId,documentId,sha256,indexRevision,page,excerpt,synthetic} = row.source;
            return {...row, ...evaluate(row),source:{kind,title,projectId,documentId,sha256,indexRevision,page,excerpt,synthetic}};
        })};
    }
    async function commit(state, rows) {
        const next={...state,revision:state.revision+1,rows};
        const target=file(state.projectId);
        await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
        await writeState(target,JSON.stringify(next));
        return view(next);
    }

    async function pinSource(projectId, input) {
        if (input?.kind==='literature') {
            if (!input.sha256 || !input.indexRevision) throw Error('请从已索引的 PDF 打开条件对照');
            const pinned=await checkLiteraturePage(handlers,{...input,purpose:'comparison',note:''});
            return pinned;
        }
        if (!['record','dataset'].includes(input?.kind) || !input.recordId) throw Error('请选定一条实验记录或 PDF 原页');
        let record, dataset, dataCell, analysis, synthetic = false;
        if (input.kind==='dataset') {
            const snapshot=await lab('structured_context',{project_id:projectId,dataset_id:input.datasetId,
                record_ids:[input.recordId],analysis_ids:input.analysisId?[input.analysisId]:[],
                ...(input.dataCell?{data_cell:input.dataCell}:{})});
            record=snapshot.records[0];
            const {id,revision,title,sha256,options,source}=snapshot.dataset;
            if (input.datasetRevision!==revision) throw Error('数据版本已改变，请从数据库重新选择');
            dataset={id,revision,title,sha256,options};
            synthetic = source?.source === 'synthetic_demonstration';
            dataCell=snapshot.dataCell;
            if (snapshot.analyses.length) {
                const {id,revision,name,parameters,resultHash,result}=snapshot.analyses[0];
                analysis={id,revision,name,parameters,resultHash,summary:{rows:result.rows,fields:result.summary?.slice(0,12)}};
            }
            if ((!dataCell && !analysis) || (dataCell && analysis)) throw Error('请选择一个原始数据单元格或一份计算报告');
        } else record=await lab('structured_comparison_record',{project_id:projectId,record_id:input.recordId});
        if (record.entryType==='protocol') throw Error('请选择实验记录');
        if (input.recordRevision!==record.revision) throw Error('实验记录版本已改变，请重新选择');
        const {id,revision,title,status,reviewState,experimentDate,recordHash,structuredExperiment}=record;
        return {kind:input.kind,title,synthetic,record:{id,revision,title,status,reviewState,experimentDate,recordHash,
            notes:record.notes?.slice(0,20000),structuredExperiment},dataset,dataCell,analysis};
    }

    async function pageOverrides(source, input, values) {
        if (input===undefined) return {};
        if (!input || typeof input!=='object' || Array.isArray(input)) throw Error('证据页码无效');
        const result={};
        if (source.kind!=='literature' && Object.keys(input).length) throw Error('数据来源无需填写 PDF 页码');
        const pages=new Set();
        for (const [key,page] of Object.entries(input)) {
            if (!byId.has(key) || !values[key] || !Number.isSafeInteger(page) || page<1) throw Error('证据页码无效');
            result[key]=page;
            if(page!==source.page)pages.add(page);
        }
        for (const page of pages) await openPDF(source,page);
        return result;
    }
    function openPDF(source,page) {
        return handlers.literatureSource({projectId:source.projectId,documentId:source.documentId,page,
            expectedSha256:source.sha256,indexRevision:source.indexRevision,includeArchived:true});
    }

    function expect(state, revision) {
        if (revision!==state.revision) throw Error('对照表已更新，请重新载入后保存');
    }
    handlers.researchComparisonList=({project_id}={})=>serialized(async()=>{
        await project(project_id);
        return view(await read(project_id));
    });
    handlers.researchComparisonSave=({project_id,expected_revision,id,values,source,confirmed,page_overrides}={})=>serialized(async()=>{
        await project(project_id);
        const state=await read(project_id);
        expect(state,expected_revision);
        const old=id?state.rows.find(row=>row.id===id):null;
        if (id&&!old) throw Error('观测已移出对照表');
        const checked=parseValues(values);
        if (!checked.sample) throw Error('请填写样品或材料名称');
        const pinned=old?.source || await pinSource(project_id,source);
        const overrides=await pageOverrides(pinned,page_overrides,checked);
        const row={id:old?.id||randomUUID(), values:checked, source:pinned, pageOverrides:overrides, confirmed:confirmed===true};
        return commit(state,old?state.rows.map(item=>item.id===row.id?row:item):[...state.rows,row]);
    });
    handlers.researchComparisonRemove=({project_id,expected_revision,id}={})=>serialized(async()=>{
        const state=await read(project_id);
        expect(state,expected_revision);
        if (!state.rows.some(row=>row.id===id)) throw Error('观测已移出对照表');
        return commit(state,state.rows.filter(row=>row.id!==id));
    });
    handlers.researchComparisonEvidence=async({project_id,id,field}={})=>{
        const row=(await serialized(()=>read(project_id))).rows.find(item=>item.id===id);
        if (!row) throw Error('观测已移出对照表');
        const source=row.source;
        if (source.kind!=='literature') return {source};
        const page=row.pageOverrides?.[field]||source.page;
        const result=await openPDF(source,page);
        if (!result.path) throw Error('固定版本的 PDF 无法打开');
        return {source, path:result.path, page:result.page, pageLabel:result.pageLabel,
            excerpt:page===source.page?source.excerpt:''};
    };
}

module.exports = {install, parseValues, evaluate};
