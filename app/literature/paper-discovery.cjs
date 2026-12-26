'use strict';
// Public bibliographic discovery, not full-text evidence. Fixed endpoint, bounded
// response, no files/credentials/uploads, and host-owned candidate identities.
const crypto=require('node:crypto');
function clean(v,n=1000){
 let value=String(v||'');const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',minus:'−'};
 for(let i=0;i<2;i++)value=value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all,key)=>{if(key[0]!=='#')return named[key.toLowerCase()]??all;const code=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10);return code>0&&code<=0x10ffff?String.fromCodePoint(code):all;});
 return value.replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim().slice(0,n);
}
function normalize(item,query,retrievedAt){
 if(!item||typeof item!=='object'||!Array.isArray(item.title)||typeof item.title[0]!=='string')return null;
 const doi=clean(item.DOI,300).toLowerCase(),title=clean(item.title?.[0]);
 if(!/^10\.\d{4,9}\/[^\s<>]+$/.test(doi)||!title)return null;
 const year=item.published?.['date-parts']?.[0]?.[0]||item.issued?.['date-parts']?.[0]?.[0];
 const fields={volume:item.volume,issue:item.issue,pages:item.page,articleNumber:item['article-number'],publisher:item.publisher,issn:item.ISSN?.[0]};
 return {candidateId:crypto.createHash('sha256').update('crossref:'+doi).digest('hex'),title,doi,url:'https://doi.org/'+encodeURI(doi).replace(/[?#]/g,encodeURIComponent),authors:(Array.isArray(item.author)?item.author:[]).slice(0,100).map(a=>clean([a.given,a.family].filter(Boolean).join(' ')||a.name,200)).filter(Boolean),year:Number.isInteger(year)&&year>1400&&year<2200?String(year):'',journal:clean(item['container-title']?.[0],500),affiliations:[...new Set((item.author||[]).flatMap(a=>(a.affiliation||[]).map(x=>clean(x.name,500))).filter(Boolean))].slice(0,40),...Object.fromEntries(Object.entries(fields).flatMap(([key,value])=>value?[[key,clean(value,500)]]:[])),type:clean(item.type,80),provenance:{provider:'Crossref',endpoint:'https://api.crossref.org/works',query,retrievedAt,doi},fullTextAvailable:false,notice:'Publisher-deposited bibliographic metadata only. No paper text was read; not evidence for a scientific claim.'};
}
async function crossrefDOI(doi, signal, fetchImpl=global.fetch){
 if(typeof doi!=='string'||doi.length>300||!/^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i.test(doi))throw Error('DOI 无效');
 const url=new URL('https://api.crossref.org/works/'+doi.split('/').map(encodeURIComponent).join('/'));
 const res=await require('./public-request.cjs').request(fetchImpl,url,{method:'GET',redirect:'error',headers:{Accept:'application/json','User-Agent':'ResearchAssistant/0.56.0 (public bibliography lookup)'},signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(12000)])});
 if(!res.ok){await res.body?.cancel();return null;}
 const chunks=[];let size=0;for await(const chunk of res.body){size+=chunk.byteLength;if(size>2*1024*1024)throw Error('公开题录响应超过大小限制');chunks.push(Buffer.from(chunk));}
 const raw=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 const item=raw.status==='ok'&&normalize(raw.message,doi,new Date().toISOString());
 return item&&item.doi===doi.toLowerCase()?item:null;
}
async function crossref({query,limit=5,sinceYear,signal,fetchImpl=global.fetch}){
 if(typeof query!=='string'||!query.trim()||query.length>300||/[\x00-\x1f]/.test(query))throw Error('请提供不超过 300 字的公开研究关键词，不要发送实验原始数据或个人信息');
 if(!Number.isInteger(limit)||limit<1||limit>8)throw Error('每次检索 1–8 篇');
 const url=new URL('https://api.crossref.org/works');url.searchParams.set('query.bibliographic',query.trim());url.searchParams.set('rows',String(limit));url.searchParams.set('select','DOI,title,author,published,issued,container-title,type');if(sinceYear)url.searchParams.set('filter','from-pub-date:'+sinceYear+'-01-01');
 const res=await require('./public-request.cjs').request(fetchImpl,url,{method:'GET',redirect:'error',headers:{Accept:'application/json','User-Agent':'ResearchAssistant/0.56.0 (public bibliography lookup)'},signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(15000)])});
 if(!res.ok){const error=Error('Crossref lookup failed (HTTP '+res.status+'); no records added');error.httpStatus=res.status;throw error;}
 const chunks=[];let size=0;for await(const chunk of res.body){size+=chunk.byteLength;if(size>2*1024*1024)throw Error('公开题录响应超过大小限制');chunks.push(Buffer.from(chunk));}
 let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('Crossref 返回了无效的题录响应');}
 if(body.status!=='ok'||!Array.isArray(body.message?.items))throw Error('Crossref 未返回可核验题录');
 const at=new Date().toISOString(),seen=new Set(),items=[];for(const raw of body.message.items.slice(0,limit)){const item=normalize(raw,query.trim(),at);if(item&&!seen.has(item.doi)){seen.add(item.doi);items.push(item);}}
 return {provider:'Crossref',query:query.trim(),retrievedAt:at,items,notice:'Discovery candidates only. Relevance needs review. Only the supplied search query was transmitted; no files, credentials or full texts were uploaded.'};
}
function normalizeEuropePMC(item,query,retrievedAt){
 if(!item||typeof item!=='object')return null;
 const doi=clean(item.doi,300).toLowerCase(),title=clean(item.title),source=clean(item.source,20),id=clean(item.id,80);
 if(!/^10\.\d{4,9}\/[^\s<>]+$/.test(doi)||!title||!['MED','PMC','PPR','AGR','CBA'].includes(source)||!/^[-A-Za-z0-9_]+$/.test(id))return null;
 const pmcid=/^PMC[0-9]+$/.test(item.pmcid||'')?item.pmcid:null,year=Number(item.pubYear);
 const fullTextLinks=(item.fullTextUrlList?.fullTextUrl||[]).filter(x=>x?.availabilityCode==='OA'&&x?.site==='Europe_PMC'&&pmcid&&x.url===`https://europepmc.org/articles/${pmcid}${x.documentStyle==='pdf'?'?pdf=render':''}`).map(x=>({url:x.url,format:x.documentStyle}));
 return {candidateId:crypto.createHash('sha256').update('europepmc:'+source+':'+id).digest('hex'),title,doi,url:'https://doi.org/'+encodeURI(doi).replace(/[?#]/g,encodeURIComponent),authors:(item.authorList?.author||[]).slice(0,20).map(a=>clean(a.fullName||[a.firstName,a.lastName].filter(Boolean).join(' '),200)).filter(Boolean),year:Number.isInteger(year)&&year>1400&&year<2200?String(year):'',journal:clean(item.journalInfo?.journal?.title,500),affiliations:[...new Set((item.authorList?.author||[]).flatMap(a=>(a.authorAffiliationDetailsList?.authorAffiliation||[]).map(x=>clean(x.affiliation,500))).filter(Boolean))].slice(0,40),type:clean((item.pubTypeList?.pubType||[]).join('; '),200),abstract:clean(item.abstractText,5000),pmcid,openAccess:item.isOpenAccess==='Y',fullTextLinks,provenance:{provider:'Europe PMC',endpoint:'https://www.ebi.ac.uk/europepmc/webservices/rest/search',query,retrievedAt,doi,source,id,pmcid},fullTextAvailable:false,notice:'Verified repository metadata and abstract only. Open-access links are availability hints, not proof that full text was downloaded, indexed or read.'};
}
async function europePMC({query,limit=5,sinceYear,openAccessOnly=false,signal,fetchImpl=global.fetch}){
 const url=new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');url.searchParams.set('query','('+query.trim()+')'+(sinceYear?' AND FIRST_PDATE:['+sinceYear+'-01-01 TO '+new Date().toISOString().slice(0,10)+']':'')+(openAccessOnly?' AND OPEN_ACCESS:Y':'')+' sort_date:y');url.searchParams.set('format','json');url.searchParams.set('pageSize',String(limit));url.searchParams.set('resultType','core');
 const res=await require('./public-request.cjs').request(fetchImpl,url,{method:'GET',redirect:'error',headers:{Accept:'application/json','User-Agent':'ResearchAssistant/0.56.0 (public bibliography lookup)'},signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(20000)])});
 if(!res.ok)throw Error('Europe PMC lookup failed (HTTP '+res.status+'); no records added');
 const chunks=[];let size=0;for await(const chunk of res.body){size+=chunk.byteLength;if(size>2*1024*1024)throw Error('Public metadata response exceeds the size limit');chunks.push(Buffer.from(chunk));}
 let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('Europe PMC returned invalid JSON');}
 if(!Array.isArray(body.resultList?.result))throw Error('Europe PMC did not return verifiable metadata');
 const at=new Date().toISOString(),seen=new Set(),items=[];for(const raw of body.resultList.result.slice(0,limit)){const item=normalizeEuropePMC(raw,query.trim(),at);if(item&&!seen.has(item.doi)){seen.add(item.doi);items.push(item);}}
 return {provider:'Europe PMC',query:query.trim(),retrievedAt:at,items,notice:'Repository metadata/abstracts only, not full-text evidence. Europe PMC coverage is focused on life sciences and related fields; an empty result does not establish that no relevant paper exists. Only public search terms were transmitted.'};
}
async function discover({query,limit=5,provider='auto',sinceYear,openAccessOnly=false,signal,fetchImpl=global.fetch}){
 if(typeof query!=='string'||!query.trim()||query.length>300||/[\x00-\x1f]/.test(query))throw Error('Provide at most 300 characters of public research terms, never raw measurements or personal data');
 if(!Number.isInteger(limit)||limit<1||limit>8)throw Error('Select 1-8 results per lookup');
 if(!['auto','crossref','europepmc'].includes(provider))throw Error('Unsupported metadata provider');
 if(sinceYear!==undefined&&(!Number.isInteger(sinceYear)||sinceYear<1900||sinceYear>new Date().getFullYear()+1))throw Error('检索年份无效');if(typeof openAccessOnly!=='boolean')throw Error('开放全文筛选需布尔值');
 const args={query,limit,sinceYear,openAccessOnly,signal,fetchImpl};if(openAccessOnly)return europePMC(args);if(provider==='europepmc')return europePMC(args);if(provider==='crossref')return crossref(args);
 try{return await crossref(args)}catch(error){if(signal?.aborted||!(error instanceof TypeError||error.name==='TimeoutError'||error.httpStatus>=500))throw error;const result=await europePMC(args);return {...result,fallback:{attemptedProvider:'Crossref',reason:clean(error.message,300)}};}
}
function candidates(ids,known){
 if(!Array.isArray(ids)||!ids.length||ids.length>20||new Set(ids).size!==ids.length)throw Error('请选择 1–20 个唯一的已检索题录');
 return ids.map(id=>{const p=known.find(x=>x.candidateId===id);if(!p||!['Crossref','Europe PMC'].includes(p.provenance?.provider))throw Error('题录不属于本聊天的实际公开检索结果');const provider=p.provenance.provider==='Crossref'?'crossref':'europepmc';return {sourceKey:provider+':'+p.doi,sourceType:provider,sourceLabel:p.url,metadata:{title:p.title,authors:p.authors,year:p.year,doi:p.doi,url:p.url,journal:p.journal,affiliations:p.affiliations||[],type:p.type,...(p.abstract?{abstract:p.abstract}:{}),discovery:structuredClone(p.provenance),evidenceStatus:'metadata_only'}};});
}
module.exports={discover,crossrefDOI,normalize,normalizeEuropePMC,candidates};
