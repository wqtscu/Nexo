'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {setTimeout:delay} = require('node:timers/promises');
const {readDocument, writeDocument} = require('../workspace/atomic-state.cjs');
const {doiKey} = require('./open-fulltext.cjs');
const {normalize} = require('./paper-discovery.cjs');
const {metadata} = require('./public-request.cjs');

const LIMIT = 120;
function checkedDOI(value) {
    const doi = typeof value === 'string' ? doiKey(value) : '';
    return doi.length <= 300 && /^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/.test(doi) ? doi : '';
}
const endpoint = doi => 'https://api.crossref.org/works/' + encodeURIComponent(doi);
const doiURL = doi => 'https://doi.org/' + encodeURI(doi);

function publicationReferences(response, doi, retrievedAt) {
    if (!response) return {doi, retrievedAt, status:'not_indexed', count:0, items:[]};
    const record = response.message;
    if (response.status !== 'ok' || checkedDOI(record?.DOI) !== doi ||
        (record.reference !== undefined && !Array.isArray(record.reference))) {
        throw Error('Crossref 返回的题录与中心论文不一致');
    }
    const references = new Map();
    for (const row of record.reference || []) {
        const target = checkedDOI(row?.DOI);
        if (!target || target === doi) continue;
        const title = typeof row['article-title'] === 'string'
            ? normalize({DOI:target, title:[row['article-title']]}, doi, retrievedAt)?.title || '' : '';
        if (!references.get(target)) references.set(target, title);
    }
    return {doi, retrievedAt, status:'fetched', count:references.size,
        items:[...references].slice(0,LIMIT).map(([doi,title])=>({doi,title}))};
}

async function resolveTitles(snapshot, options) {
    const missing = snapshot.items.filter(item=>!item.title);
    // Group exact DOI filters into one request when possible and pace subsequent requests.
    while (missing.length) {
        const group=[];
        let queryLength=0;
        while (missing.length) {
            const length=encodeURIComponent('doi:'+missing[0].doi).length+3;
            if (queryLength+length>5500) break;
            group.push(missing.shift());
            queryLength+=length;
        }
        await delay(1150,undefined,{signal:options.signal});
        const url=new URL('https://api.crossref.org/works');
        url.searchParams.set('filter',group.map(item=>'doi:'+item.doi).join(','));
        url.searchParams.set('select','DOI,title');
        url.searchParams.set('rows',String(group.length));
        const response=await metadata(url.href,options);
        if (response?.status!=='ok' || !Array.isArray(response.message?.items)) throw Error('Crossref 题名响应无法核对');
        const titles=new Map();
        for (const row of response.message.items) {
            const verified=normalize(row,snapshot.doi,snapshot.retrievedAt);
            if (verified) titles.set(verified.doi,verified.title);
        }
        for (const item of group) item.title=titles.get(item.doi) || '';
    }
}

function installCitationTrails({handlers, root, library, online, cooldowns, fetchImpl=global.fetch}) {
    const directory = path.join(root, 'reference-cache');
    const requests = new Map();
    let closed = false;
    const cacheFile = doi => path.join(directory, createHash('sha256').update(doi).digest('hex')+'.json');

    async function cached(doi) {
        try {
            const {value} = await readDocument(cacheFile(doi));
            if (value?.doi !== doi || !['fetched','not_indexed'].includes(value.status) ||
                !Number.isFinite(Date.parse(value.retrievedAt)) || !Array.isArray(value.items) ||
                value.items.length > LIMIT || !Number.isSafeInteger(value.count) || value.count < value.items.length ||
                value.items.some(item=>!item?.doi || checkedDOI(item.doi) !== item.doi || typeof item.title !== 'string')) return null;
            return value;
        } catch (error) {
            if (error.code==='ENOENT' || error instanceof SyntaxError) return null;
            throw error;
        }
    }

    function fetchReferences(doi, previous) {
        if (requests.has(doi)) return requests.get(doi).promise;
        const checkNetwork = () => {
            if (closed || !online()) throw Error('当前为离线模式，可查看本地 PDF 和已保存的公开参考');
        };
        const controller = new AbortController();
        const promise = (async()=>{
            const options={signal:AbortSignal.any([controller.signal,AbortSignal.timeout(19000)]),
                fetchImpl,checkNetwork,cooldowns,maxBytes:2*1024*1024};
            const response = await metadata(endpoint(doi),options);
            const result = publicationReferences(response, doi, new Date().toISOString());
            const cachedTitles = new Map((previous?.items || []).map(item=>[item.doi,item.title]));
            for (const item of result.items) {
                if (!item.title) item.title=cachedTitles.get(item.doi) || '';
            }
            let issue='';
            try {await resolveTitles(result,options);}
            catch (error) {issue='部分题名待补齐，可通过 DOI 核对。'+String(error.message || error).slice(0,300);}
            controller.signal.throwIfAborted();
            checkNetwork();
            await fs.mkdir(directory, {recursive:true, mode:0o700});
            await writeDocument(cacheFile(doi), JSON.stringify(result));
            return {result,issue};
        })().finally(()=>requests.delete(doi));
        requests.set(doi, {controller,promise});
        return promise;
    }

    async function trail({projectId, documentId, queryPublic=false}={}) {
        const service = await library();
        // Resolve the DOI from this collection. The UI never chooses an arbitrary request URL.
        const paper = await service.paperReferences({projectId,documentId});
        const seed = checkedDOI(paper.doi);
        let snapshot = seed ? await cached(seed) : null;
        let issue = '';
        if (queryPublic===true) {
            if (!seed) throw Error('中心论文需要 DOI 才能查询 Crossref');
            if (paper.archived) throw Error('恢复集合后可查询新的公开参考');
            try {
                const response = await fetchReferences(seed,snapshot);
                snapshot = response.result;
                issue = response.issue;
            }
            catch (error) { issue = String(error.message || error).slice(0,500); }
        }
        const refs = new Map(paper.references.map(({doi,page})=>[doi,{doi,page}]));
        for (const item of snapshot?.items || []) {
            const current = refs.get(item.doi);
            refs.set(item.doi, {...current,...item,crossref:true});
        }
        const matches = refs.size ? await service.referenceMatches({projectId,dois:[...refs.keys()]}) : {items:[]};
        const known = new Map(matches.items.map(item=>[item.doi,item]));
        const items = [...refs.values()].map(item=>({
            ...item, ...known.get(item.doi), title:known.get(item.doi)?.title || item.title || item.doi,
            url:doiURL(item.doi)
        }));
        return {...paper,references:items,crossrefStatus:snapshot?.status || '',crossrefCount:snapshot?.count || 0,
            crossrefShown:snapshot?.items.length || 0,retrievedAt:snapshot?.retrievedAt || '',
            crossrefURL:snapshot ? endpoint(seed) : '',issue};
    }

    handlers.literatureReferenceTrail = trail;
    handlers.literatureSaveReference = async ({projectId,documentId,doi}={})=>{
        const report = await trail({projectId,documentId});
        if (report.archived) throw Error('恢复集合后可收藏参考文献');
        const target = report.references.find(item=>item.doi===checkedDOI(doi));
        if (!target) throw Error('这条参考文献已变更，请刷新后选择');
        if (target.documentId) return {documentId:target.documentId,existing:true};
        const referenceTrail = {
            seedDocumentId:documentId, seedDOI:report.doi,
            ...(target.page ? {page:target.page,indexRevision:report.indexRevision} : {}),
            ...(target.crossref ? {provider:'Crossref',endpoint:report.crossrefURL,retrievedAt:report.retrievedAt} : {})
        };
        return (await library()).importSources({projectId,candidates:[{
            sourceType:'reference_trail',sourceKey:'reference-trail:'+target.doi,sourceLabel:target.url,
            metadata:{doi:target.doi,title:target.title,url:target.url,referenceTrail,evidenceStatus:'metadata_only'}
        }]});
    };
    return {close: async()=>{
        closed = true;
        for (const request of requests.values()) request.controller.abort();
        await Promise.allSettled([...requests.values()].map(request=>request.promise));
    }};
}

module.exports = {installCitationTrails};
