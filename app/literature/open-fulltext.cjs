'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');

const PMC_ID = 'https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/';
const PMC_BUCKET = 'https://pmc-oa-opendata.s3.amazonaws.com';
const MAX_PDF = 50 * 1024 * 1024;
const MAX_JSON = 256 * 1024;
const CC_LICENSE = /^(?:CC0|CC BY(?:-(?:NC(?:-SA|-ND)?|SA|ND))?)(?: [1-4]\.0)?$/i;

function doiKey(value) {
    return String(value || '').trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase();
}

function unavailable(message) {
    return Object.assign(Error(message), {code:'OPEN_PDF_UNAVAILABLE'});
}

async function bytes(response, limit) {
    if (!response.ok) throw Object.assign(Error(`开放仓库请求失败 (HTTP ${response.status})，题录保持不变`),{httpStatus:response.status});
    if (Number(response.headers.get('content-length') || 0) > limit) throw Error('开放仓库响应超过大小限制');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw Error('开放仓库响应超过大小限制');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

async function readJSON(response) {
    const body = await bytes(response, MAX_JSON);
    try { return JSON.parse(body.toString('utf8')); }
    catch { throw Error('开放仓库返回了无法核验的题录'); }
}

function pdfFromRecord(record, doi, pmcid, version) {
    if (record?.pmcid !== pmcid || Number(record.version) !== Number(version.split('.')[1]) || doiKey(record.doi) !== doi ||
        record.is_pmc_openaccess !== true || !CC_LICENSE.test(record.license_code || '') || !record.pdf_url) return null;
    let url;
    try { url = new URL(record.pdf_url); } catch { return null; }
    const md5 = url.searchParams.get('md5');
    // The manifest must name the article PDF in its own public version prefix.
    if (url.protocol !== 's3:' || url.hostname !== 'pmc-oa-opendata' || url.port || url.username || url.password ||
        url.pathname !== `/${version}/${version}.pdf` || !/^[a-f0-9]{32}$/i.test(md5 || '')) return null;
    return {url: PMC_BUCKET + url.pathname, md5:md5.toLowerCase(), license:record.license_code, version, pmcid};
}

async function resolveMirror(doi, request) {
    const mirror=new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
    mirror.search=new URLSearchParams({query:'DOI:"'+doi+'"',format:'json',resultType:'core',pageSize:'5'}).toString();
    const result=await readJSON(await request(mirror,'application/json'));
    const hit=result.resultList?.result?.find(item=>doiKey(item.doi)===doi&&/^PMC\d{1,12}$/.test(item.pmcid||''));
    if (!hit) return null;
    const list=new URL(PMC_BUCKET);
    list.search=new URLSearchParams({'list-type':'2',prefix:'metadata/'+hit.pmcid+'.','max-keys':'100'}).toString();
    const listing=(await bytes(await request(list,'application/xml'),MAX_JSON)).toString('utf8');
    const versions=[...listing.matchAll(/<Key>metadata\/(PMC[0-9]+\.[0-9]+)\.json<\/Key>/g)].map(m=>m[1])
        .filter(v=>v.startsWith(hit.pmcid+'.')).sort((a,b)=>Number(b.split('.')[1])-Number(a.split('.')[1]));
    return {doi,pmcid:hit.pmcid,versions:versions.map(pmcid=>({pmcid})),resolver:'Europe PMC'};
}

async function retrieve({doi, folder, signal, fetchImpl = global.fetch, checkNetwork = () => {}, cooldowns}) {
    doi = doiKey(doi);
    if (!/^10\.\d{4,9}\/[\x21-\x7e]+$/.test(doi) || doi.length > 250) throw unavailable('该题录缺少可核实的 DOI，可以手动补挂 PDF');
    const deadline = AbortSignal.timeout(60000);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const request = (url, accept) => {
        combined.throwIfAborted();
        checkNetwork();
        return require('./public-request.cjs').request(fetchImpl,url, {signal:AbortSignal.any([combined,AbortSignal.timeout(15000)]), redirect:'error', credentials:'omit', headers:{Accept:accept}}, {cooldowns,checkNetwork});
    };
    const lookup = new URL(PMC_ID);
    lookup.search = new URLSearchParams({ids:doi, idtype:'doi', format:'json', versions:'yes', tool:'Nexo'}).toString();
    let article,primaryError;
    try {
        const result = await readJSON(await request(lookup, 'application/json'));
        if (!Array.isArray(result?.records)) throw Error('开放仓库返回了无法核验的题录');
        article = result.records.find(item => doiKey(item?.doi) === doi && /^PMC\d{1,12}$/.test(item.pmcid || ''));
    } catch(error) {if(!(error instanceof TypeError||['TimeoutError','AbortError'].includes(error.name)||error.httpStatus>=500||error.code==='OPEN_PDF_COOLDOWN'))throw error;primaryError=error;}
    // NCBI can be unreachable while the public Europe PMC mirror is available.
    // Verify the exact DOI again, then enumerate that article's public versions.
    if(!article && primaryError){
        combined.throwIfAborted();
        try { article=await resolveMirror(doi,request); }
        catch(error){
            combined.throwIfAborted();
            if(primaryError.code==='OPEN_PDF_COOLDOWN' &&
                (error.code!=='OPEN_PDF_COOLDOWN' || primaryError.retryAt<=error.retryAt)) throw primaryError;
            throw error;
        }
        if(!article){
            if(primaryError.code==='OPEN_PDF_COOLDOWN')throw primaryError;
            throw Error('PubMed Central 连接失败；Europe PMC 未找到此 DOI 的 PMC 全文记录。尚不能确认是否存在其他开放版本。');
        }
    }
    if (!article) throw unavailable('PubMed Central 未找到此 DOI 的可核验记录，可以手动补挂 PDF');
    const {pmcid} = article;
    const versions = (Array.isArray(article.versions) ? article.versions : []).filter(item =>
        typeof item?.pmcid === 'string' && item.pmcid.startsWith(pmcid + '.') && /^PMC\d{1,12}\.\d{1,5}$/.test(item.pmcid));
    versions.sort((a,b) => Number(!!b.current) - Number(!!a.current));
    let candidate;
    for (const version of [...new Set(versions.map(item => item.pmcid))].slice(0,8)) {
        const reply = await request(`${PMC_BUCKET}/metadata/${version}.json`, 'application/json');
        if ([403,404].includes(reply.status)) { await reply.body?.cancel(); continue; }
        candidate = pdfFromRecord(await readJSON(reply), doi, pmcid, version);
        if (candidate) break;
    }
    if (!candidate) throw unavailable('开放仓库没有可下载且许可明确的 PDF，可以手动补挂');

    const response = await request(candidate.url, 'application/pdf');
    const pdf = await bytes(response, MAX_PDF);
    if (!pdf.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw Error('开放仓库未返回 PDF');
    if (createHash('md5').update(pdf).digest('hex') !== candidate.md5) throw Error('PDF 与开放仓库的校验值不一致');
    combined.throwIfAborted();
    const sha256 = createHash('sha256').update(pdf).digest('hex');
    await fs.mkdir(folder, {recursive:true, mode:0o700});
    const target = path.join(folder, sha256 + '.pdf');
    const temporary = path.join(folder, randomUUID() + '.part');
    try {
        await fs.writeFile(temporary, pdf, {flag:'wx', mode:0o600, signal:combined});
        combined.throwIfAborted();
        await fs.rename(temporary, target);
    } finally { await fs.rm(temporary, {force:true}); }
    return {path:target, provenance:{provider:'NLM PubMed Central', doi, pmcid, version:candidate.version,
        url:candidate.url, license:candidate.license, retrievedAt:new Date().toISOString(), sha256}};
}

module.exports = {retrieve, doiKey, MAX_PDF};
