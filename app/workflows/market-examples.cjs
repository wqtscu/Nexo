'use strict';

const path = require('node:path');
const bundled = require('./market-examples.json');

const scalar = v => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const cell = value => scalar(value) ? String(value).slice(0, 100) : '';
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function label(key, spec) {
    const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
    const title = (spec?.description || words).trim().slice(0, 64);
    return spec?.unit ? title + ' (' + spec.unit + ')' : title;
}

function grids(ports, specs = {}) {
    return Object.entries(ports).slice(0, 3).flatMap(([key, value]) => {
        const spec = specs[key]?.schema || specs[key];
        const title = label(key, spec);
        if (isRecord(value) && typeof value.base64 === 'string') {
            return [{title, columns: [], rows: [[path.basename(String(value.name || '')).slice(0, 96)]]}];
        }
        const items = Array.isArray(value) ? value.slice(0, 6) : [value];
        if (!items.length) return [];
        if (items.every(scalar)) return [{title, columns: [], rows: items.map(v => [cell(v)])}];
        if (!items.every(isRecord)) return [];
        const fields = Object.keys(items[0]).filter(k => k !== 'base64' && scalar(items[0][k])).slice(0, 4);
        if (!fields.length) return [];
        const properties = spec?.type === 'array' ? spec.items?.properties : spec?.properties;
        return [{title, columns: fields.map(k => label(k, properties?.[k])),
            rows: items.map(item => fields.map(key => cell(item[key])))}];
    });
}

function marketExample(workflow, digest, saved) {
    if (bundled[digest]) return bundled[digest];
    const sample = workflow.examples?.[0];
    if (!sample) return null;
    return {kind: 'custom', id: sample.id, inputs: grids(sample.inputs, workflow.inputs), results: saved ?? null};
}

function resultTables(workflow, outputs) {
    const card = require('./result-card.cjs').present(workflow,outputs);
    if (!card) return grids(outputs,workflow.outputs);
    return card.fields.map(field => ({title:field.label, ...(field.kind && {kind:field.kind}), columns:[],
        rows:[[field.value == null ? '—' : [String(field.value),field.unit].filter(Boolean).join(' ')]]}));
}
module.exports = {marketExample, grids, resultTables, bundled};
