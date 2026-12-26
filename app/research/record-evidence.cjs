'use strict';

// Record snapshots are also used for local reading and history verification.
// Project only the references in the outgoing model context, leaving those snapshots intact.
async function modelRecordEvidence(records, field, checkAccess) {
    const pages = new Map(), keys = new Map();
    for (const record of records) {
        for (const link of record[field] || []) {
            if (field === 'links' && link.kind !== 'literature') continue;
            if (!link.projectId || !link.documentId || !link.indexRevision || !link.sha256) {
                keys.set(link, null);
                continue;
            }
            const {projectId, documentId, indexRevision, sha256, page} = link;
            const key = JSON.stringify([projectId, documentId, indexRevision, sha256, page]);
            keys.set(link, key);
            pages.set(key, {key, projectId, documentId, indexRevision, sha256, page});
        }
    }
    if (!keys.size) return records;
    const refs = [...pages.values()], permitted = new Set();
    for (let i = 0; i < refs.length; i += 100) {
        const ids = await checkAccess(refs.slice(i, i + 100));
        for (const key of ids) permitted.add(key);
    }
    return records.map(record => ({
        ...record,
        [field]: (record[field] || []).map(link => {
            if (!keys.has(link) || permitted.has(keys.get(link))) return link;
            const {kind, id, projectId, documentId, page, indexRevision, purpose, sourceType} = link;
            return {kind, id, projectId, documentId, page, indexRevision, purpose, sourceType, excerptWithheld: true};
        })
    }));
}

module.exports = {modelRecordEvidence};
