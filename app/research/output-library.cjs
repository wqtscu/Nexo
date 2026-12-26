'use strict';
const path = require('node:path');

function short(value, limit = 300) {
    return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}
function filename(value) {
    return path.basename(short(value,1024).replaceAll('\\','/'));
}
function normalized(text) {
    return text.normalize('NFKC').toLowerCase();
}
function timestamp(value) {
    return Number.isFinite(value) ? value : Date.parse(value) || 0;
}

function *outputs(session) {
    const base = {sessionId:session.id, chatTitle:short(session.title),
        project:short(session.researchProjectName || session.projectName)};
    let request = '';
    const messages = session.messages || [];
    const requests = new Map();
    const byArtifact = new Map();
    for (const m of messages) {
        if (m.role === 'user' && m.kind !== 'agent_supplement') {
            request = short(m.text);
            if (m.runId) requests.set(m.runId,request);
        }
        const question = requests.get(m.runId) || request;
        if (m.role !== 'assistant' || m.error) continue;
        if (m.artifactId && m.kind !== 'agent_tool') byArtifact.set(m.artifactId,{messageId:m.id,question});
        const r=m.marketResult;
        if (!m.id || !r?.receipt || !r.workflow || r.edit) continue;
        const fields=(r.resultCard?.fields || []).filter(f=>f.label && ['number','string','boolean'].includes(typeof f.value))
            .map(f=>({label:short(f.label,80),value:typeof f.value==='string'?short(f.value,1000):f.value,
                unit:short(f.unit,50),kind:short(f.kind)}));
        const inputs=Object.entries(r.inputs || {}).map(([port,spec])=>({port,name:filename(spec?.name),
            digest:short(spec?.sha256,64)}));
        yield {...base,id:session.id+'/run/'+m.id,kind:'workflow',messageId:m.id,title:short(r.title || r.workflow.id),
            question, createdAt:timestamp(m.createdAt), method:short(r.workflow.id),digest:short(r.workflow.digest,64),
            version:short(r.workflow.version), receipt:r.receipt, fields, inputs, filenames:inputs.map(v=>v.name).filter(Boolean)};
    }
    const data = new Map((session.datasetEntries || []).map(d=>[d.id,d]));
    for (const f of session.figures || []) {
        const versions=new Map((f.versions || []).map(a=>[a.id,a]));
        if (f.artifact?.id) versions.set(f.artifact.id,f.artifact);
        for (const a of versions.values()) {
            if (!a?.id || !f.id) continue;
            const names = [...new Set([a.datasetId,...(a.datasetIds || [])].map(id=>{
                const d=data.get(id);
                return filename(d?.cached?.filename || d?.cached?.title);
            }).filter(Boolean))];
            yield {...base,id:session.id+'/figure/'+a.id,kind:'figure',figureId:f.id,artifactId:a.id,
                ...byArtifact.get(a.id),title:short(f.title),version:String(a.versionNumber || ''),
                createdAt:timestamp(a.createdAt),filenames:names,artifact:a};
        }
    }
}

function search(sessions, args, thumbnail) {
    const allowed=new Set(args.sessionIds || []);
    const tokens=normalized(short(args.query)).split(/\s+/).filter(Boolean);
    const limit=Math.min(80,Math.max(1,Number(args.limit)||40));
    const offset=Math.max(0,Math.floor(Number(args.offset)||0));
    const matches=[];
    for (const s of sessions) {
        if (!allowed.has(s.id)) continue;
        for (const item of outputs(s)) {
            if (args.kind && item.kind!==args.kind) continue;
            if (tokens.length) {
                const fieldText=(item.fields || []).map(f=>f.label+' '+f.value+f.unit);
                const haystack=normalized([item.title,item.project,item.chatTitle,item.question,item.method,
                    ...item.filenames,...fieldText].filter(Boolean).join(' '));
                if (!tokens.every(t=>haystack.includes(t))) continue;
            }
            matches.push(item);
        }
    }
    matches.sort((a,b)=>b.createdAt-a.createdAt || a.id.localeCompare(b.id));
    const items=matches.slice(offset,offset+limit).map(({artifact,...item})=>
        artifact?{...item,thumbnail:thumbnail(artifact)}:item);
    return {items,total:matches.length};
}
module.exports={search};
