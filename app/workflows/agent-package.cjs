'use strict';

const c = require('./contract.cjs');

function definition(agent) {
    c.keys(agent, ['format', 'id', 'version', 'title', 'description', 'category', 'workflow'], 'Agent');
    c.requireThat(agent.format === 'nexo.agent/1' && typeof agent.id === 'string' && c.identifier.test(agent.id)
        && typeof agent.version === 'string' && c.versionPattern.test(agent.version), 'Agent 需要作者/名称和 x.y.z 版本');
    for (const [field, limit, label] of [['title', 150, '名称'], ['description', 2400, '说明'], ['category', 90, '分类']]) {
        const value = agent[field];
        c.requireThat(typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= limit, `Agent ${label}格式无效`);
    }
    c.ref(agent.workflow);
    return agent;
}

function bundle(document) {
    c.keys(document, ['format', 'agent', 'workflow'], 'Agent 分享包');
    c.requireThat(document.format === 'nexo.agent-bundle/1' && Buffer.byteLength(JSON.stringify(document)) <= c.limits.document, 'Agent 分享包格式无效或超过 8 MiB');
    const agent = definition(document.agent);
    c.requireThat(c.canonical(c.ref(document.workflow?.entry)) === c.canonical(agent.workflow), 'Agent 与所声明的工作流版本不符');
    return document;
}

module.exports = {definition, bundle};
