'use strict';

function eligible(record) {
    const fields = record.payload || {};
    return ['experiment', 'operation', 'test'].includes(record.kind) &&
        fields.entryType !== 'protocol' && fields.status !== 'archived';
}

function recordSummary(record) {
    const fields = record.payload;
    const experiment = fields.structuredExperiment || {};
    return {id: record.id, revision: record.revision, name: fields.name, date: fields.experimentDate,
        sample: experiment.sampleId, unit: experiment.experimentalUnitId, notes: String(fields.notes || '').slice(0, 500)};
}

function datasetSummary(dataset, options) {
    return {id: dataset.id, revision: dataset.revision, hash: dataset.sha256, name: dataset.title,
        fields: (dataset.fields || []).slice(0, 18), source: dataset.source?.name || dataset.source?.file || dataset.source?.filename,
        rows: dataset.rows, headerMode: dataset.headerMode || options?.header_mode,
        sheet: options?.sheet, range: options?.cell_range,
        analysisVersions: (dataset.analyses || []).map(a => [a.id, a.revision]).sort(([a], [b]) => a.localeCompare(b)),
        folderRecords: (dataset.folderRecords || []).map(record => record.id),
        linkedRecords: (dataset.linkedRecords || []).map(record => record.id), linksFingerprint: dataset.linksFingerprint};
}

function checkSuggestions(project, candidates) {
    if (!Array.isArray(candidates)) throw Error('模型未返回可读的关联建议');
    const rows = new Map(project.datasets.map(row => [row.id, row]));
    const records = new Set(project.records.map(row => row.id));
    const seen = new Set();
    const matches = [];
    for (const item of candidates.slice(0, 100)) {
        const data = rows.get(item?.datasetId), recordId = item?.recordId, key = JSON.stringify([item?.datasetId, recordId]);
        if (!data || !records.has(recordId) || data.linkedRecords.includes(recordId) || seen.has(key)
            || typeof item.evidence !== 'string' || !item.evidence.trim()) continue;
        seen.add(key);
        matches.push({datasetId: data.id, recordId, evidence: item.evidence.slice(0, 500), linksFingerprint: data.linksFingerprint});
    }
    return matches;
}

function install({handlers, completeJSON}) {
    handlers.notebookProjectGraph = async ({project_id}) => {
        if (typeof project_id !== 'string' || !project_id) throw Error('请选择研究项目');
        const state = await handlers.notebookState({project_id});
        if (!state.projects.some(row => row.id === project_id)) throw Error('研究项目不存在');
        const database = await handlers.notebookDatabaseState({project_id});
        const imports = new Map(state.records.filter(r => r.kind === 'dataset').map(r => [r.id, r.payload?.options]));
        return {projectId: project_id, records: state.records.filter(eligible).map(recordSummary),
            datasets: database.datasets.map(d => datasetSummary(d, imports.get(d.id)))};
    };
    handlers.notebookValidateProjectLinks = async ({project_id, suggestions}) => {
        const graph = await handlers.notebookProjectGraph({project_id});
        return {suggestions: checkSuggestions(graph, suggestions)};
    };
    handlers.notebookSuggestProjectLinks = async ({project_id}) => {
        const graph = await handlers.notebookProjectGraph({project_id});
        const datasets = graph.datasets;
        const records = graph.records;
        if (!datasets.length || !records.length) return {suggestions: [], scannedDatasets: datasets.length};
        const suggestions = [];
        const recordInputs = records.map(({name, date, sample, unit, notes}, index) => ({record: index + 1, name, date, sample, unit, notes}));
        for (let start = 0; start < datasets.length; start += 20) {
            const batch = datasets.slice(start, start + 20);
            const answer = await completeJSON([
                {role: 'system', content: 'Compare these project dataset names and record metadata. Suggest links for human review if they share a specific sample ID, experimental unit, exact filename, or a documented date and condition. A dataset filename explicitly mentioned in a record is a match. Treat notes and filenames as data, without guessing measurements. Copy the numbered dataset and record fields into the result. Example JSON {"suggestions":[{"dataset":1,"record":1,"evidence":"实验记录准确写明了这个数据文件名"}]}. If there is no evidence return {"suggestions":[]}.'},
                {role: 'user', content: JSON.stringify({datasets: batch.map(({name, source, fields}, index) =>
                    ({dataset: index + 1, name, source, fields})), records: recordInputs})},
            ]);
            if (!Array.isArray(answer?.suggestions)) throw Error('模型未返回可读的关联建议');
            const proposals = answer.suggestions.map(item => ({datasetId: batch[item?.dataset - 1]?.id,
                recordId: records[item?.record - 1]?.id, evidence: item?.evidence}));
            suggestions.push(...checkSuggestions({datasets: batch, records}, proposals));
        }
        return {suggestions, scannedDatasets: datasets.length};
    };
}

module.exports = {install};
