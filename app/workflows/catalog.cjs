'use strict';

const c = require('./contract.cjs');

function catalogEntry(workflow, filename, bytes) {
    return {ref: c.refOf(workflow), title: workflow.title, description: workflow.description, task: workflow.task,
        file: filename, sha256: c.sha256(bytes)};
}

function catalogDocument(title, entries) {
    const value = {format: 'nexo.catalog/1', title, entries};
    readCatalog(value);
    return value;
}

function readCatalog(value) {
    c.keys(value, ['format', 'title', 'entries'], '工作流目录');
    c.requireThat(value.format === 'nexo.catalog/1' && typeof value.title === 'string' && value.title.trim() && value.title.length <= 140,
        '工作流目录格式无效');
    c.requireThat(Array.isArray(value.entries) && value.entries.length > 0 && value.entries.length <= 160, '工作流目录最多有 160 个版本');
    const checked = new Set();
    for (const item of value.entries) {
        c.keys(item, ['ref', 'title', 'description', 'task', 'file', 'sha256'], '目录条目');
        c.ref(item.ref);
        c.requireThat(typeof item.title === 'string' && item.title.length > 0 && item.title.length <= 180
            && typeof item.description === 'string' && item.description.length <= 2400 && c.identifier.test(item.task ?? ''), '目录条目信息无效');
        c.requireThat(typeof item.file === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,130}\.nexoworkflow$/.test(item.file)
            && c.hashPattern.test(item.sha256 ?? '') && !checked.has(item.ref.digest), '目录条目的文件或版本指纹无效');
        checked.add(item.ref.digest);
    }
    return value;
}

function withLinks(value, link) {
    const catalog = readCatalog(value);
    return {...catalog, entries: catalog.entries.map(item => {
        const url = new URL(item.file, link);
        url.hash = 'sha256=' + item.sha256;
        return {...item, url: url.href};
    })};
}

module.exports = {catalogEntry, catalogDocument, readCatalog, withLinks};
