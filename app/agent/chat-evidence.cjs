'use strict';

// Persist page identities and recheck their sources when replaying or summarizing
// a local transcript.
const pageKey = row => JSON.stringify([row.projectId, row.documentId, row.indexRevision, row.sha256, row.page]);
const evidenceTools = new Set(['search_literature','read_literature','classify_literature','gather_hypothesis_evidence',
    'query_records','read_record','read_database_context','inspect_research_workspace']);

function memoryScope(session) {
    const project = session.researchProjectId || session.experimentContext?.projectId || session.labRecords?.project_id;
    const parts = [project,session.databaseContext?.snapshot?.fingerprint,
        session.experimentContext?.recordId,session.literatureProjectId];
    return parts.some(Boolean) ? JSON.stringify(parts) : null;
}

function pageIdentity(row) {
    if (!row || !row.projectId || !row.documentId || !row.indexRevision ||
        !/^[a-f0-9]{64}$/i.test(row.sha256 || '') || !Number.isInteger(row.page) || row.page < 1) return null;
    const {projectId, documentId, indexRevision, sha256, page} = row;
    return {projectId, documentId, indexRevision, sha256, page};
}

function createChatEvidence(checkAccess) {
    const active = new Map();
    function observe(rows) {
        for (const row of rows || []) {
            if (row.excerptWithheld) continue;
            const page = pageIdentity(row);
            if (!page) throw Error('文献页的来源无法核对，请重新选择原文。');
            active.set(pageKey(page), page);
        }
    }
    async function allowedKeys(pages) {
        const entries = [...pages], allowed = new Set();
        for (let start = 0; start < entries.length; start += 100) {
            const batch = entries.slice(start, start + 100).map(([key, page]) => ({key, ...page}));
            for (const key of await checkAccess(batch)) allowed.add(key);
        }
        return allowed;
    }
    async function assertAllowed() {
        const allowed = await allowedKeys(active);
        if ([...active.keys()].some(key => !allowed.has(key))) {
            const error = Error('本轮所用的文献页已无法核对。请重新选择文献后发送问题。');
            error.code = 'LITERATURE_ACCESS_CHANGED';
            throw error;
        }
    }
    async function history(session, runId) {
        const messages = (session.messages || []).filter(m => !m.knowledgeLocal && m.runId !== runId);
        const runs = new Map(), candidates = new Map();
        const scope=memoryScope(session);
        const foreignRuns=new Set(messages.filter(m=>m.runId && m.memoryScope && m.memoryScope!==scope).map(m=>m.runId));
        const requiredScope=session.databaseContext?'frozen':(session.researchProjectId||session.experimentContext||session.labRecords?.project_id)?'project':null;
        const verifiedInspections=new Set(messages.filter(m=>m.researchWorkspaceScope===requiredScope).map(m=>m.runId));
        const unboundInspections=new Set(requiredScope?messages.filter(m=>m.runId&&m.kind==='agent_tool'&&m.tool==='inspect_research_workspace'&&m.status==='completed'&&!verifiedInspections.has(m.runId)).map(m=>m.runId):[]);
        const legacyResearch = !!(session.researchProjectId || session.databaseContext || session.experimentContext ||
            session.literatureProjectId || session.labRecords?.project_id ||
            messages.some(m => m.citations?.length || m.researchEvidence || m.literatureSearches?.length ||
                (m.kind === 'agent_tool' && evidenceTools.has(m.tool))));
        function collect(pages) {
            for (const row of Array.isArray(pages) ? pages : []) {
                const page = pageIdentity(row);
                if (page) candidates.set(pageKey(page), page);
            }
        }
        for (const message of messages) {
            if (!message.runId||unboundInspections.has(message.runId)||foreignRuns.has(message.runId)) continue;
            if (message.cloudPagesPending) runs.set(message.runId, null);
            if (Array.isArray(message.cloudPages)) {
                runs.set(message.runId, message.cloudPages);
                collect(message.cloudPages);
            }
        }
        const memory=session.contextMemory;
        const compatibleMemory=memory && (memory.memoryScope ? memory.memoryScope===scope :
            !foreignRuns.size && !unboundInspections.size);
        if(compatibleMemory)collect(memory.cloudPages);
        const allowed = await allowedKeys(candidates);
        function keep(pages) {
            if (pages === undefined) return !legacyResearch;
            if (!Array.isArray(pages) || !pages.every(row => pageIdentity(row) && allowed.has(pageKey(row)))) return false;
            observe(pages);
            return true;
        }
        const retained = messages.filter(m => m.role === 'user' ||
            (m.role === 'assistant' && m.kind !== 'agent_tool' && !unboundInspections.has(m.runId) && !foreignRuns.has(m.runId) && keep(runs.get(m.runId))));
        return {messages:retained, contextMemory:compatibleMemory && retained.some(m => m.id === memory.throughId) &&
            keep(memory.cloudPages) ? memory : undefined};
    }
    return {observe, assertAllowed, history, pages:() => [...active.values()]};
}

module.exports = {createChatEvidence,memoryScope};
