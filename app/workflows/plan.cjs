'use strict';

const c = require('./contract.cjs');

function terms(value) {
    const words = value.normalize('NFKC').toLowerCase().match(/[a-z0-9_]+|[\p{Script=Han}]+/gu) || [];
    return new Set(words.flatMap(word => {
        if (!/\p{Script=Han}/u.test(word)) return [word];
        return Array.from({length: Math.max(1, word.length - 1)}, (_, index) => word.slice(index, index + 2));
    }));
}

function relevance(query, workflow) {
    const title = terms(`${workflow.title} ${workflow.task || workflow.id}`);
    const description = terms(`${workflow.description} ${Object.keys(workflow.outputs).join(' ')}`);
    return [...query].reduce((sum, term) => sum + (title.has(term) ? 3 : description.has(term) ? 1 : 0), 0);
}

function inputsFit(given, ports) {
    try { c.values(given, ports, '输入'); return true; } catch { return false; }
}

function canSupply(provided, requested) {
    return !requested || Object.entries(requested).every(([name, spec]) => c.own(provided, name) && c.compatible(provided[name], spec));
}

const tier = value => value?.successRate === 1 ? 2 : value ? 0 : 1;

function compare(a, b, preference) {
    const A = a.verification, B = b.verification;
    const rank = tier(B) - tier(A);
    if (rank) return rank;
    if (A && B && A.suite.digest === B.suite.digest) {
        if (preference === 'speed') return (A.medianMs ?? Infinity) - (B.medianMs ?? Infinity)
            || B.quality - A.quality || B.successRate - A.successRate || b.relevance - a.relevance;
        return B.quality - A.quality || B.successRate - A.successRate || (A.medianMs ?? Infinity) - (B.medianMs ?? Infinity)
            || b.relevance - a.relevance;
    }
    return b.relevance - a.relevance;
}

async function find(library, {instruction = '', task, inputs, outputs, preference = 'quality'} = {}) {
    c.requireThat(typeof instruction === 'string' && Buffer.byteLength(instruction) <= 12000, '任务说明长度无效');
    c.requireThat(['quality', 'speed'].includes(preference), '需要选择质量优先或速度优先');
    if (task !== undefined) c.requireThat(typeof task === 'string' && c.identifier.test(task), '任务 ID 无效');
    if (inputs !== undefined) c.json(inputs, '输入');
    if (outputs !== undefined) c.fields(outputs, '所需输出', spec => c.schema(spec));
    const query = terms(instruction);
    const candidates = library.all().filter(workflow => (!task || workflow.task === task)
        && (inputs === undefined || inputsFit(inputs, workflow.inputs)) && canSupply(c.outputSchemas(workflow), outputs))
        .map(workflow => ({workflow, relevance: relevance(query, workflow)}))
        .filter(item => task || outputs || !query.size || item.relevance > 0);
    const measured = await library.measurements(candidates.map(item => item.workflow));
    const groups = new Map();
    for (const {workflow, relevance} of candidates) {
        if (!groups.has(workflow.task)) groups.set(workflow.task, []);
        groups.get(workflow.task).push({...library.summary(workflow, measured.get(c.digest(workflow))), relevance});
    }
    return [...groups.values()].map(items => items.sort((a, b) => compare(a, b, preference))).sort((a, b) =>
        tier(b[0].verification) - tier(a[0].verification) || Math.max(...b.map(item => item.relevance)) - Math.max(...a.map(item => item.relevance)))
        .flat();
}

function bindingFor(ports, name, spec) {
    const candidates = ports.filter(port => c.compatible(port.schema, spec)
        && (port.name === name || (spec.semantic && port.schema.semantic === spec.semantic)));
    const exact = candidates.filter(port => port.name === name);
    const selected = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : null;
    return selected ? {from: selected.from} : null;
}

function bindAll(ports, specs) {
    const bindings = Object.entries(specs).map(([name, spec]) => [name, bindingFor(ports, name, spec)]);
    return bindings.every(([, value]) => value) ? Object.fromEntries(bindings) : null;
}

async function compose(library, {inputs, outputs, task, id, title, preference}) {
    c.fields(inputs, '组合输入', spec => c.schema(spec));
    c.fields(outputs, '组合输出', spec => c.schema(spec));
    c.requireThat(Object.keys(outputs).length > 0, '请提供组合需要的输出');
    const pool = (await find(library, {preference})).filter(item => (!item.verification || item.verification.successRate === 1)
        && Object.keys(item.outputs).length).slice(0, 120);
    const initial = Object.entries(inputs).map(([name, schema]) => ({name, schema, from: `inputs.${name}`}));
    const visited = new Set();
    const states = [{ports: initial, nodes: [], used: new Set()}];
    let bestPrefix = states[0];
    for (let index = 0; index < states.length; index++) {
        const state = states[index];
        const linked = bindAll(state.ports, outputs);
        if (linked && state.nodes.length) {
            return {workflow: {format: 'nexo.workflow/1', id, version: '1.0.0', task, title,
                description: '按输入输出接口组合已发布的工作流。', inputs, nodes: state.nodes,
                outputs: Object.fromEntries(Object.entries(outputs).map(([key, schema]) => [key, {schema, bind: linked[key]}]))}};
        }
        if (state.nodes.length >= 5) continue;
        for (const item of pool) {
            if (state.used.has(item.digest) || states.length >= 180) continue;
            const bind = bindAll(state.ports, item.inputs);
            if (!bind) continue;
            const nodeId = `step_${state.nodes.length + 1}`;
            const additions = Object.entries(item.outputs).map(([name, schema]) => ({name, schema, from: `${nodeId}.${name}`}));
            const newPorts = additions.filter(port => !state.ports.some(old => old.name === port.name && c.compatible(old.schema, port.schema)));
            if (!newPorts.length) continue;
            const ports = [...state.ports, ...newPorts];
            const signature = c.digest(ports.map(({name, schema}) => [name, schema]).sort(([a], [b]) => a.localeCompare(b)));
            if (visited.has(signature)) continue;
            visited.add(signature);
            const ref = {id: item.id, version: item.version, digest: item.digest};
            const next = {ports, nodes: [...state.nodes, {id: nodeId, title: item.title, bind, use: ref}], used: new Set([...state.used, item.digest])};
            states.push(next);
            const score = state => Object.entries(outputs).filter(([name, schema]) => bindingFor(state.ports, name, schema)).length;
            if (score(next) > score(bestPrefix) || (score(next) === score(bestPrefix) && next.nodes.length > bestPrefix.nodes.length)) bestPrefix = next;
        }
    }
    return {prefix: bestPrefix.nodes, available: bestPrefix.ports};
}

module.exports = {find, compose, relevance, terms, inputsFit, compare};
