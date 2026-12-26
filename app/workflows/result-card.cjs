'use strict';

const c = require('./contract.cjs');
const scalar = new Set(['integer', 'number', 'string', 'boolean']);
const bounded = (value, max) => typeof value === 'string' && value.trim() && [...value].length <= max;

function fieldSchema(workflow, field) {
    c.requireThat(typeof field.port === 'string' && (field.path === undefined ||
        Array.isArray(field.path) && field.path.length <= 8), '结果字段路径无效');
    let spec = workflow.outputs[field.port]?.schema;
    c.requireThat(c.own(workflow.outputs, field.port) && spec, '结果字段需要已声明的输出端口');
    for (const part of field.path || []) {
        if (spec.type === 'array' && Number.isSafeInteger(part) && part >= 0) spec = spec.prefixItems?.[part] || spec.items;
        else if (spec.type === 'object' && typeof part === 'string' && c.own(spec.properties || {}, part)) spec = spec.properties[part];
        else spec = null;
        c.requireThat(spec, '结果字段路径与输出类型不匹配');
    }
    return spec;
}

function validate(card, workflow) {
    c.keys(card, ['fields','note','sources'], '结果说明');
    c.requireThat(Array.isArray(card.fields) && card.fields.length > 0 && card.fields.length <= 16, '请指定 1–16 个结果字段');
    if (card.note !== undefined) c.requireThat(bounded(card.note, 512), '请简要说明方法的适用条件');
    for (const field of card.fields) {
        c.keys(field, ['label','port','path','kind','count'], '结果字段');
        c.requireThat(bounded(field.label, 80) && typeof field.port === 'string' &&
            (field.path === undefined || (Array.isArray(field.path) && field.path.length <= 8)) &&
            (field.kind === undefined || field.kind === 'warning' || field.kind === 'metric') &&
            (field.count === undefined || field.count === true), '结果字段格式无效');
        const spec = fieldSchema(workflow, field);
        c.requireThat(field.count ? spec.type === 'array' : scalar.has(spec.type), '结果字段应指向单个值，或统计数组条数');
        if (field.kind === 'warning') c.requireThat(!field.count && ['string','boolean'].includes(spec.type), '提示需要文字或布尔值');
    }
    if (card.sources === undefined) return;
    c.requireThat(Array.isArray(card.sources) && card.sources.length <= 8, '最多展示 8 项输入依据');
    const selected = new Set();
    for (const item of card.sources) {
        c.keys(item, ['input','label','pageInput','page','rowsFrom'], '输入依据');
        c.requireThat(bounded(item.label,80) && typeof item.input === 'string' && c.own(workflow.inputs, item.input) &&
            !selected.has(item.input), '请选择有效且唯一的依据输入');
        selected.add(item.input);
        if (item.rowsFrom !== undefined) {
            c.keys(item.rowsFrom,['port','path'],'原始行号');
            const schema = fieldSchema(workflow,item.rowsFrom);
            c.requireThat(workflow.inputs[item.input].type === 'file' && schema.type === 'array' &&
                schema.items?.type === 'integer' && item.page === undefined && item.pageInput === undefined, '原始行号需要整数数组输出');
        }
        if (item.page !== undefined || item.pageInput !== undefined) {
            c.requireThat(workflow.inputs[item.input].type === 'file' && (item.pageInput === undefined
                ? Number.isSafeInteger(item.page) && item.page >= 1
                : item.page === undefined && c.own(workflow.inputs,item.pageInput) && workflow.inputs[item.pageInput].type === 'integer'),
                '页码需要正整数或对应的整数输入');
        }
    }
}

function fieldValue(outputs, field) {
    let value = outputs[field.port];
    for (const key of field.path || []) value = value != null && Object.hasOwn(value,key) ? value[key] : null;
    return value;
}

function present(workflow, outputs) {
    const card = workflow.resultCard;
    if (!card) return undefined;
    const fields = [];
    for (const field of card.fields) {
        let value = fieldValue(outputs,field);
        if (field.count) value = Array.isArray(value) ? value.length : null;
        const warning = field.kind === 'warning';
        if (warning && !value) continue;
        const unit = !field.count && fieldSchema(workflow,field).unit;
        fields.push({label:field.label, value:typeof value === 'string' ? value.slice(0,1000) : value ?? null,
            ...(unit ? {unit} : {}), ...(warning ? {kind:'warning'} : {})});
    }
    const sources = card.sources?.map(({rowsFrom,...source}) => {
        if (!rowsFrom) return source;
        const values = fieldValue(outputs, rowsFrom);
        const rows = Array.isArray(values) ? [...new Set(values.filter(n=>Number.isSafeInteger(n) && n>0))].sort((a,b)=>a-b) : [];
        return {...source, rows:rows.slice(0,100), ...(rows.length>100 ? {totalRows:rows.length} : {})};
    });
    return {fields, ...(card.note ? {note:card.note} : {}), ...(sources ? {sources} : {})};
}

module.exports = {validate, present};
