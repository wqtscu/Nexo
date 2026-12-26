'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const pmc=require('./open-fulltext.cjs');
const {download,readPublic,safeURL}=require('./public-download.cjs');
const {metadata}=require('./public-request.cjs');
const unavailable=message=>Object.assign(Error(message),{code:'OPEN_PDF_UNAVAILABLE'});
const license=value=>/^(cc0|cc-by(?:-nc)?(?:-sa|-nd)?)(?:-[1-4]\.0)?$/i.test(String(value||''));

async function locations(doi,options){
 const tasks=[
  metadata('https://api.openalex.org/works/'+encodeURIComponent('https://doi.org/'+doi)+'?select=doi,best_oa_location,locations',options).then(record=>{
   if(!record)return [];
   if(pmc.doiKey(record.doi)!==doi)throw Error('OpenAlex 返回的 DOI 与题录不同');
   return [...(record.locations||[]),record.best_oa_location].filter(item=>item?.is_oa===true&&(item.pdf_url||item.landing_page_url)&&license(item.license)).map(item=>({url:item.pdf_url||item.landing_page_url,landing:!item.pdf_url,repository:item.source?.type==='repository',license:item.license,version:item.version||'unknown',provider:'OpenAlex',doi}));
  }),
  metadata('https://api.crossref.org/works/'+encodeURIComponent(doi),options).then(response=>{
   if(!response)return [];
   const record=response.message;
   if(pmc.doiKey(record?.DOI)!==doi)throw Error('Crossref 返回的 DOI 与题录不同');
   const grants=(record.license||[]).filter(item=>/^https?:\/\/creativecommons\.org\/(?:licenses\/(?:by(?:-nc)?(?:-sa|-nd)?)\/[1-4]\.0|publicdomain\/zero\/1\.0)\/?$/i.test(item.URL||'')&&(!item.start?.timestamp||item.start.timestamp<=Date.now()));
   if(!grants.length)return [];
   return (record.link||[]).filter(item=>item['content-type']==='application/pdf'||item['content-type']==='unspecified'&&/(?:\.pdf|\/pdf)(?:\?|$)/i.test(item.URL||'')).flatMap(item=>{
    const grant=grants.find(g=>!g['content-version']||g['content-version']===item['content-version']||g['content-version']==='unspecified');
    return grant?[{url:item.URL,license:grant.URL,version:item['content-version']||'unknown',provider:'Crossref',doi}]:[];
   });
  })
 ];
 const results=await Promise.allSettled(tasks),items=[],seen=new Set(),errors=[];
 for(const result of results){if(result.status==='rejected'){errors.push(result.reason);continue}for(const item of result.value){try{const url=safeURL(item.url).href;if(!seen.has(url)){seen.add(url);items.push({...item,url})}}catch{/* Untrusted locations are never requested. */}}}
 const priority=item=>item.repository ? Number(!!item.landing) : 2+Number(!!item.landing);
 return {items:items.sort((a,b)=>priority(a)-priority(b)).slice(0,5),errors};
}
function pdfFromLanding(html,base,doi){
 const values=new Map(),decode=value=>value.replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Math.min(Number(n),0x10ffff)));
 for(const tag of html.slice(0,512*1024).match(/<meta\b[^>]{0,4096}>/gi)||[]){
  const attrs={};for(const match of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))attrs[match[1].toLowerCase()]=decode(match[2]??match[3]??match[4]);
  if(attrs.name||attrs.property)values.set((attrs.name||attrs.property).toLowerCase(),attrs.content||'');
 }
 if(!['citation_doi','dc.identifier','dc.identifier.doi','prism.doi'].some(key=>pmc.doiKey((values.get(key)||'').replace(/^doi:\s*/i,''))===doi))throw Error('开放网页的 DOI 与题录未匹配，未采用其中的下载链接');
 const link=values.get('citation_pdf_url');if(!link)throw Error('开放网页没有直接 PDF 链接，可在原文页面查看');
 return safeURL(new URL(link,base)).href;
}
function actionable(errors){
 const waits=errors.filter(error=>error.code==='OPEN_PDF_COOLDOWN').sort((a,b)=>a.retryAt-b.retryAt);
 return waits[0]||errors.find(error=>error.code==='OPEN_PDF_ACCESS');
}
async function retrieveOther({doi,folder,signal,fetchImpl,checkNetwork,downloadImpl=download,blockedHosts,cooldowns}){
 const found=await locations(doi,{signal,fetchImpl,checkNetwork,cooldowns});
 const failures=[...found.errors];
 for(const item of found.items){
  signal.throwIfAborted();checkNetwork();
  const host=new URL(item.url).hostname;
  if(blockedHosts.has(host)){failures.push(Object.assign(Error('开放来源站点等待手动处理'),{code:'OPEN_PDF_ACCESS',host}));continue}
  try{
   let targetURL=item.url;
   if(item.landing){const page=await readPublic(item.url,{signal,checkNetwork,blockedHosts,cooldowns,limit:1024*1024,accept:'text/html'});targetURL=pdfFromLanding(page.bytes.toString('utf8'),page.url,doi)}
   const result=await downloadImpl(targetURL,{signal,checkNetwork,blockedHosts,cooldowns});signal.throwIfAborted();
   const sha256=createHash('sha256').update(result.bytes).digest('hex');
   await fs.mkdir(folder,{recursive:true,mode:0o700});
   const target=path.join(folder,sha256+'.pdf'),temporary=path.join(folder,randomUUID()+'.part');
   try{await fs.writeFile(temporary,result.bytes,{flag:'wx',mode:0o600,signal});signal.throwIfAborted();await fs.rename(temporary,target)}finally{await fs.rm(temporary,{force:true})}
   return {path:target,provenance:{...item,url:result.url,sha256,retrievedAt:new Date().toISOString(),identity:'DOI metadata matched; PDF identity must be checked before attachment'}};
  }catch(error){
   signal.throwIfAborted();failures.push(error);
   if(error.code==='OPEN_PDF_ACCESS'){blockedHosts.add(host);if(error.host)blockedHosts.add(error.host)}
  }
 }
 if(failures.length)throw actionable(failures)||Error('已尝试开放来源，但部分查询或 PDF 下载失败；可重试或手动补挂。'+String(failures[0].message).slice(0,160));
 throw unavailable('所查询的 OpenAlex、Crossref 来源没有许可明确的开放 PDF；可手动补挂。这不代表论文没有其他开放版本。');
}
async function retrieve({doi,folder,signal,fetchImpl=global.fetch,checkNetwork=()=>{},downloadImpl=download,pmcRetrieve=pmc.retrieve,blockedHosts=new Set(),cooldowns}){
 doi=pmc.doiKey(doi);
 if(!/^10\.\d{4,9}\/[\x21-\x7e]+$/.test(doi)||doi.length>250)throw unavailable('题录缺少可核实的 DOI，可以手动补挂 PDF');
 const controller=new AbortController(),combined=AbortSignal.any([controller.signal,AbortSignal.timeout(60000),...(signal?[signal]:[])]);
 const options={doi,folder,signal:combined,fetchImpl,checkNetwork,downloadImpl,blockedHosts,cooldowns};
 try{
  let primary;
  try{return await pmcRetrieve({...options,signal:AbortSignal.any([combined,AbortSignal.timeout(18000)])})}
  catch(error){combined.throwIfAborted();primary=error}
  try{return await retrieveOther(options)}
  catch(error){
   combined.throwIfAborted();
   const next=actionable([primary,error]);
   if(next)throw next;
   if(primary.code==='OPEN_PDF_UNAVAILABLE'&&error.code==='OPEN_PDF_UNAVAILABLE')throw unavailable('已查询 PMC、OpenAlex 和 Crossref，未找到可核验且许可明确的开放 PDF，可手动补挂。');
   const detail=error.code==='OPEN_PDF_UNAVAILABLE'?primary:error;
   throw Error('开放全文尚未获取成功，保留题录以便重试。'+String(detail.message).slice(0,220));
  }
 }finally{controller.abort()}
}
module.exports={retrieve,locations,pdfFromLanding};
