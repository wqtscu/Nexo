'use strict';

const {createHash} = require('node:crypto');

const limits = Object.freeze({document: 8 * 1024 ** 2, code: 96 * 1024, file: 20 * 1024 ** 2, nodes: 32, packages: 64});
const own = (value, key) => Object.hasOwn(value, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = /^[a-z][a-z0-9-]{0,47}\/[a-z][a-z0-9-]{0,63}$/;
const portName = /^[a-z][a-z0-9_]{0,39}$/;
const versionPattern = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const hashPattern = /^[0-9a-f]{64}$/;
const protectedKeys = new Set(['constructor', 'prototype', '__proto__']);
const types = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'file']);
const scalarTypes = new Set(['string', 'number', 'integer', 'boolean']);
const isModelPort = spec => (spec?.type === 'file' && spec.semantic === 'model/weights') ||
    (spec?.type === 'string' && spec.semantic === 'model/choice');

function requireThat(condition, message) {
    if (!condition) throw Error(message);
}

function validationAt(path, validate) {
    try {
        return validate();
    } catch (error) {
        error.workflowLocation = [...path, ...(error.workflowLocation || [])];
        throw error;
    }
}

function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

function sha256(value) {
    return createHash('sha256').update(value).digest('hex');
}

function digest(value) {
    return sha256(canonical(value));
}

function text(value, max, label) {
    requireThat(typeof value === 'string' && !!value.trim() && Buffer.byteLength(value) <= max, `${label}需要填写且不能超过 ${max} 字节`);
}

function keys(value, allowed, label) {
    const unknown = object(value) ? Object.keys(value).filter(key => !allowed.includes(key)) : [];
    if (object(value) && !unknown.length) return;
    const error = Error(`${label}包含未知字段或格式错误`);
    error.workflowDetails = {expected: 'object', allowedKeys: allowed,
        ...(unknown.length ? {unknownKeys: unknown.slice(0, 8).map(key => /^[a-zA-Z0-9_-]{1,64}$/u.test(key) ? key : '[invalid field name]')}
            : {actualType: Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value})};
    throw error;
}

function json(value, label = '值', depth = 0) {
    requireThat(depth <= 24, `${label}的结构过深`);
    if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) return;
    requireThat(value !== undefined && typeof value === 'object', `${label}必须是有限的 JSON 值`);
    const entries = Object.entries(value);
    requireThat(entries.length <= 100000 && entries.every(([key]) => !protectedKeys.has(key)), `${label}的字段过多或名称无效`);
    for (const [key, item] of entries) json(item, `${label}.${key}`, depth + 1);
}

function ref(value) {
    keys(value, ['id', 'version', 'digest'], '工作流引用');
    requireThat(identifier.test(value.id ?? '') && versionPattern.test(value.version ?? '') && hashPattern.test(value.digest ?? ''), '工作流引用需要作者/名称、版本和 SHA-256');
    return value;
}

function refOf(workflow) {
    return {id: workflow.id, version: workflow.version, digest: digest(workflow)};
}

function fields(value, label, check, pattern = portName) {
    requireThat(object(value) && Object.keys(value).length <= 32, `${label}必须是最多 32 个字段的对象`);
    for (const [key, item] of Object.entries(value)) {
        requireThat(pattern.test(key) && !protectedKeys.has(key), `${label}中的名称无效 ${key}`);
        check(item, key);
    }
}

function schema(value, depth = 0) {
    keys(value, ['type', 'nullable', 'semantic', 'unit', 'description', 'items', 'prefixItems', 'properties', 'required', 'extensions', 'choices'], '端口类型');
    requireThat(depth <= 8 && types.has(value.type), '端口类型无效');
    if (value.nullable !== undefined) requireThat(scalarTypes.has(value.type) && typeof value.nullable === 'boolean', '只有标量可以明确声明是否允许 null');
    if (value.semantic !== undefined) requireThat(typeof value.semantic === 'string' && /^[a-z][a-z0-9_.\/-]{0,95}$/.test(value.semantic), '端口语义标识无效');
    if (value.unit !== undefined) text(value.unit, 40, '端口单位');
    if (value.description !== undefined) text(value.description, 512, '端口说明');
    if (value.choices !== undefined) {
        requireThat(value.type === 'string' && Array.isArray(value.choices) && value.choices.length > 0 &&
            value.choices.length <= 32 && new Set(value.choices).size === value.choices.length, '选项需要 1–32 个不同的字符串');
        for (const choice of value.choices) text(choice, 160, '选项');
    }
    if (value.semantic === 'model/choice') requireThat(value.type === 'string' && value.choices?.length, '模型选择需要声明可用选项');
    if (value.semantic === 'model/weights') requireThat(value.type === 'file' && value.extensions?.length, '模型权重需要声明支持的文件格式');
    if (value.prefixItems !== undefined) {
        requireThat(value.type === 'array' && value.items === undefined && Array.isArray(value.prefixItems) &&
            value.prefixItems.length > 0 && value.prefixItems.length <= 32, '定长数组需要 1–32 个逐列类型，不能同时声明 items');
        for (const [index, item] of value.prefixItems.entries()) validationAt(['prefixItems', index], () => schema(item, depth + 1));
    } else if (value.type === 'array') validationAt(['items'], () => schema(value.items, depth + 1));
    else requireThat(value.items === undefined, '只有数组能声明元素类型');
    if (value.properties !== undefined) {
        requireThat(value.type === 'object', '只有对象能声明属性');
        fields(value.properties, '对象属性', (nested, name) => validationAt(['properties', name], () => schema(nested, depth + 1)), /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/);
    }
    if (value.required !== undefined) {
        requireThat(Array.isArray(value.required) && value.properties && new Set(value.required).size === value.required.length && value.required.every(name => typeof name === 'string' && own(value.properties, name)), '必填属性必须对应已声明属性');
    }
    if (value.extensions !== undefined) {
        requireThat(value.type === 'file' && Array.isArray(value.extensions) && value.extensions.length > 0 && value.extensions.length <= 16 && value.extensions.every(ext => typeof ext === 'string' && /^[a-z0-9]{1,12}$/.test(ext)), '文件工具名无效');
    }
}

function required(schema) {
    return schema.required || Object.keys(schema.properties || {});
}

function base64(value) {
    return typeof value === 'string' && value.length <= Math.ceil(limits.file / 3) * 4 && value.length % 4 === 0
        && /^[A-Za-z0-9+/]*={0,2}$/.test(value) && !/[\r\n]/.test(value);
}

function assertValue(value, spec, label) {
    if (value === null && spec.nullable === true && scalarTypes.has(spec.type)) return;
    if (spec.type === 'file') {
        keys(value, ['name', 'base64'], label);
        text(value.name, 255, '文件名');
        requireThat(!/[\/\\\0\r\n]/.test(value.name) && !['.', '..'].includes(value.name), `${label}的文件名无效`);
        const ext = value.name.split('.').at(-1).toLowerCase();
        requireThat(!spec.extensions || (value.name.includes('.') && spec.extensions.includes(ext)), `${label}文件格式需要 ${spec.extensions?.join('、')}`);
        requireThat(base64(value.base64) && Buffer.byteLength(value.base64, 'base64') <= limits.file, `${label}需要有效的 Base64 文件，单个最多 ${limits.file / 1024 ** 2} MiB`);
        return;
    }
    if (spec.type === 'object') {
        requireThat(object(value), `${label}必须是对象`);
        for (const name of required(spec)) requireThat(own(value, name), `${label}缺少 ${name}`);
        for (const [name, nested] of Object.entries(spec.properties || {})) {
            if (own(value, name)) assertValue(value[name], nested, `${label}.${name}`);
        }
        return;
    }
    if (spec.type === 'array') {
        requireThat(Array.isArray(value), `${label}必须是数组`);
        if (spec.prefixItems) requireThat(value.length === spec.prefixItems.length, `${label}需要 ${spec.prefixItems.length} 列`);
        for (const [index, item] of value.entries()) assertValue(item, spec.prefixItems?.[index] || spec.items, `${label}[${index}]`);
        return;
    }
    const valid = spec.type === 'integer' ? Number.isSafeInteger(value)
        : spec.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : typeof value === spec.type;
    requireThat(valid, `${label}需要 ${spec.type} 类型`);
    if (spec.choices) requireThat(spec.choices.includes(value), `${label}需要选择已声明的选项`);
}

function values(value, ports, label) {
    json(value, label);
    keys(value, Object.keys(ports), label);
    for (const [name, spec] of Object.entries(ports)) {
        requireThat(own(value, name), `${label}缺少端口 ${name}`);
        assertValue(value[name], spec, `${label}.${name}`);
    }
    return value;
}

function compatible(source, target) {
    if (!source || (source.type !== target.type && !(source.type === 'integer' && target.type === 'number'))) return false;
    if (source.nullable === true && target.nullable !== true) return false;
    if (target.semantic !== undefined && source.semantic !== target.semantic) return false;
    if (target.unit !== undefined && source.unit !== target.unit) return false;
    if (target.extensions && (!source.extensions || source.extensions.some(ext => !target.extensions.includes(ext)))) return false;
    if (target.choices && (!source.choices || source.choices.some(choice => !target.choices.includes(choice)))) return false;
    if (target.prefixItems && (!source.prefixItems || source.prefixItems.length !== target.prefixItems.length ||
        !target.prefixItems.every((spec, index) => compatible(source.prefixItems[index], spec)))) return false;
    if (target.items && !(source.prefixItems ? source.prefixItems.every(spec => compatible(spec, target.items))
        : compatible(source.items, target.items))) return false;
    if (target.properties) {
        const known = new Set(required(source));
        if (!required(target).every(name => known.has(name))) return false;
        return Object.entries(target.properties).every(([name, spec]) => compatible(source.properties?.[name], spec));
    }
    return true;
}

function binding(value) {
    if (object(value) && own(value, 'from')) {
        keys(value, ['from'], '端口连接');
        const parts = typeof value.from === 'string' ? value.from.split('.') : [];
        requireThat(parts.length === 2 && parts.every(part => portName.test(part) && !protectedKeys.has(part)), '连接需要 inputs.端口 或 节点.端口');
    } else {
        keys(value, ['value'], '固定参数');
        requireThat(own(value, 'value'), '固定参数缺少值');
        json(value.value);
    }
}

function outputSchemas(workflow) {
    return Object.fromEntries(Object.entries(workflow.outputs).map(([key, value]) => [key, value.schema]));
}

function requirements(value) {
    requireThat(Array.isArray(value) && value.length <= 24, 'Python 依赖需要版本锁定，最多 24 项');
    const names = new Set();
    for (const item of value) {
        requireThat(typeof item === 'string' && /^[a-z0-9][a-z0-9_.-]{0,63}==[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/.test(item), '依赖格式需要 package==version');
        const name = item.split('==')[0].replace(/[._-]+/g, '-');
        requireThat(!names.has(name), `重复的 Python 依赖 ${name}`);
        names.add(name);
    }
}

function checkCases(cases, inputPorts, outputPorts, root = 'examples') {
    requireThat(Array.isArray(cases) && cases.length <= 24, '验证样例应为最多 24 条的列表');
    const ids = new Set();
    for (const [sampleIndex, item] of cases.entries()) {
        const location = [root, sampleIndex];
        validationAt(location, () => keys(item, ['id', 'inputs', 'checks'], '验证样例'));
        requireThat(typeof item.id === 'string' && portName.test(item.id) && !ids.has(item.id), '验证样例 ID 无效或重复');
        ids.add(item.id);
        validationAt([...location, 'inputs'], () => values(item.inputs, inputPorts, '样例输入'));
        requireThat(Array.isArray(item.checks) && item.checks.length > 0 && item.checks.length <= 64, '样例需要 1–64 条验收条件');
        const tested = new Set();
        item.checks.forEach((check, checkIndex) => validationAt([...location, 'checks', checkIndex], () => {
            keys(check, ['port', 'path', 'equals', 'tolerance'], '验收条件');
            requireThat(typeof check.port === 'string' && own(outputPorts, check.port) && own(check, 'equals'), '验收条件需要有效的输出端口和预期值');
            tested.add(check.port);
            validationAt(['path'], () => requireThat(check.path === undefined ||
                (Array.isArray(check.path) && check.path.length <= 12 && check.path.every(key => typeof key === 'string' && !protectedKeys.has(key) || Number.isSafeInteger(key) && key >= 0)), '验收字段路径无效'));
            validationAt(['tolerance'], () => requireThat(check.tolerance === undefined ||
                (Number.isFinite(check.tolerance) && check.tolerance >= 0 && Number.isFinite(check.equals)), '数值容差无效'));
            validationAt(['equals'], () => json(check.equals));
        }));
        requireThat(Object.keys(outputPorts).every(port => tested.has(port)), '每个样例需要覆盖全部声明的输出端口');
    }
}

function checkSize(value, label) {
    json(value, label);
    requireThat(Buffer.byteLength(JSON.stringify(value)) <= limits.document, `${label}超过 8 MiB`);
}

function gradioPresentation(value, workflow) {
    keys(value, ['layout', 'accent', 'runLabel', 'inputOrder', 'outputOrder', 'hiddenOutputs', 'sliders'], 'Gradio 界面');
    requireThat(workflow.interface === 'gradio', '请先启用 Gradio 界面');
    if (value.layout !== undefined) requireThat(['stacked', 'columns'].includes(value.layout), 'Gradio 布局无效');
    if (value.accent !== undefined) requireThat(['teal', 'blue', 'violet', 'slate'].includes(value.accent), 'Gradio 配色无效');
    if (value.runLabel !== undefined) text(value.runLabel, 90, '运行按钮');
    for (const [order, ports] of [[value.inputOrder, workflow.inputs], [value.outputOrder, workflow.outputs]]) {
        if (order !== undefined) requireThat(Array.isArray(order) && order.length === Object.keys(ports).length &&
            new Set(order).size === order.length && order.every(key => typeof key === 'string' && own(ports, key)), 'Gradio 字段顺序需包含各端口一次');
    }
    const hidden = value.hiddenOutputs;
    if (hidden !== undefined) requireThat(Array.isArray(hidden) && new Set(hidden).size === hidden.length &&
        hidden.every(key => typeof key === 'string' && own(workflow.outputs, key)), 'Gradio 隐藏字段需对应有效的输出端口');
    if (value.sliders !== undefined) fields(value.sliders, 'Gradio 滑块', (slider, port) => {
        keys(slider, ['min', 'max', 'step'], 'Gradio 滑块');
        const type = workflow.inputs[port]?.type;
        requireThat(['number', 'integer'].includes(type) && [slider.min, slider.max, slider.step].every(Number.isFinite) &&
            slider.min < slider.max && slider.step > 0 && slider.step <= slider.max - slider.min &&
            (type !== 'integer' || [slider.min, slider.max, slider.step].every(Number.isSafeInteger)), '滑块需要有效的数值范围和步长');
    });
}

function definition(value) {
    checkSize(value, '工作流');
    requireThat(object(value), '工作流必须是对象');
    const allowed = ['format', 'id', 'version', 'title', 'description', 'license', 'task', 'inputs', 'outputs', 'nodes', 'examples', 'parent', 'interface', 'presentation', 'resultCard'];
    const unknown = Object.keys(value).filter(key => !allowed.includes(key));
    requireThat(!unknown.length, `工作流包含未知字段 · ${unknown.slice(0, 5).map(key => /^[a-zA-Z_][a-zA-Z_0-9]{0,49}$/.test(key) ? key : '字段名无效').join('、')}`);
    requireThat(value.format === 'nexo.workflow/1' && identifier.test(value.id ?? '') && versionPattern.test(value.version ?? ''), '需要 nexo.workflow/1、作者/名称和三段版本');
    requireThat(typeof value.task === 'string' && identifier.test(value.task), '任务 ID 需要类别/名称');
    text(value.title, 180, '标题');
    text(value.description, 2400, '说明');
    if (value.license !== undefined) text(value.license, 100, '许可证');
    if (value.parent !== undefined) ref(value.parent);
    if (value.interface !== undefined) requireThat(['form', 'gradio'].includes(value.interface), '工作流界面应为 form 或 gradio');
    fields(value.inputs, '工作流输入', (spec, name) => validationAt(['inputs', name], () => schema(spec)));
    fields(value.outputs, '工作流输出', (item, name) => validationAt(['outputs', name], () => {
        keys(item, ['schema', 'bind'], '输出端口');
        validationAt(['schema'], () => schema(item.schema));
        validationAt(['bind'], () => binding(item.bind));
    }));
    requireThat(Object.keys(value.outputs).length && Array.isArray(value.nodes) && value.nodes.length > 0 && value.nodes.length <= limits.nodes, '工作流需要 1–32 个节点和至少一个输出');
    const names = new Set(['inputs', 'outputs']);
    for (const [nodeIndex, node] of value.nodes.entries()) {
        keys(node, ['id', 'title', 'inputs', 'outputs', 'bind', 'python', 'use', 'draftRole'], '步骤');
        requireThat(typeof node.id === 'string' && portName.test(node.id) && !names.has(node.id) && !protectedKeys.has(node.id), '步骤 ID 无效或重复');
        names.add(node.id);
        text(node.title, 180, '步骤标题');
        if (node.draftRole !== undefined) requireThat(['input','transform','decision','display','output','control'].includes(node.draftRole) && own(node,'python'), '无效的草稿组件');
        fields(node.bind, '步骤连接', (bind, name) => validationAt(['nodes', nodeIndex, 'bind', name], () => binding(bind)));
        requireThat(own(node, 'python') !== own(node, 'use'), '一个步骤需使用 Python 实现或工作流引用');
        if (own(node, 'use')) {
            requireThat(!own(node, 'inputs') && !own(node, 'outputs'), '引用步骤从原工作流读取端口');
            ref(node.use);
        } else {
            keys(node.python, ['source', 'requires'], 'Python 实现');
            text(node.python.source, limits.code, 'Python 源码');
            requirements(node.python.requires || []);
            fields(node.inputs, '步骤输入', (spec, name) => validationAt(['nodes', nodeIndex, 'inputs', name], () => schema(spec)));
            fields(node.outputs, '步骤输出', (spec, name) => validationAt(['nodes', nodeIndex, 'outputs', name], () => schema(spec)));
        }
    }
    if (value.presentation !== undefined) gradioPresentation(value.presentation, value);
    if (value.resultCard !== undefined) require('./result-card.cjs').validate(value.resultCard, value);
    if (value.examples !== undefined) checkCases(value.examples, value.inputs, outputSchemas(value));
    return value;
}

function suite(value) {
    checkSize(value, '任务标准');
    keys(value, ['format', 'id', 'version', 'title', 'description', 'inputs', 'outputs', 'cases'], '任务标准');
    requireThat(value.format === 'nexo.task/1' && identifier.test(value.id ?? '') && versionPattern.test(value.version ?? ''), '任务标准需要 nexo.task/1、类别/名称和三段版本');
    text(value.title, 180, '任务标题');
    text(value.description, 2400, '任务说明');
    fields(value.inputs, '任务输入', spec => schema(spec));
    fields(value.outputs, '任务输出', spec => schema(spec));
    checkCases(value.cases, value.inputs, value.outputs, 'cases');
    requireThat(value.cases.length && Object.keys(value.outputs).length, '任务标准需要输出与共同验收样例');
    return value;
}

function graph(workflow, resolve) {
    const connections = new Map();
    const ports = new Map([['inputs', workflow.inputs]]);
    for (const node of workflow.nodes) {
        const child = node.use ? resolve(node.use) : null;
        const inputPorts = child ? child.inputs : node.inputs;
        connections.set(node.id, {node, child, inputPorts});
        ports.set(node.id, child ? outputSchemas(child) : node.outputs);
    }
    function validateBind(spec, bind, label) {
        if (own(bind, 'value')) return assertValue(bind.value, spec, label);
        const [node, port] = bind.from.split('.');
        const from = ports.get(node);
        requireThat(from && own(from, port), `${label}的来源不存在 (${bind.from})`);
        requireThat(compatible(from[port], spec), `${label}与来源 ${bind.from} 的类型、语义或单位不兼容`);
    }
    const visited = new Set(), visiting = new Set(), order = [];
    function visit(id) {
        if (visited.has(id)) return;
        requireThat(!visiting.has(id), `工作流存在循环连接 ${id}`);
        visiting.add(id);
        const {node, inputPorts} = connections.get(id);
        keys(node.bind, Object.keys(inputPorts), `节点 ${id} 的连接`);
        for (const [name, spec] of Object.entries(inputPorts)) {
            requireThat(own(node.bind, name), `节点 ${id} 缺少输入 ${name}`);
            const bind = node.bind[name];
            validateBind(spec, bind, `${id}.${name}`);
            const upstream = bind.from?.split('.')[0];
            if (upstream && upstream !== 'inputs') visit(upstream);
        }
        visiting.delete(id);
        visited.add(id);
        order.push(connections.get(id));
    }
    for (const id of connections.keys()) visit(id);
    for (const [name, item] of Object.entries(workflow.outputs)) validateBind(item.schema, item.bind, `输出 ${name}`);
    return {order, ports};
}

module.exports = {limits, own, object, keys, json, requireThat, canonical, sha256, digest, identifier, portName, versionPattern, hashPattern, isModelPort,
    ref, refOf, fields, schema, values, assertValue, compatible, outputSchemas, definition, suite, graph, checkCases};
