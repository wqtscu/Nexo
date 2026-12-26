'use strict';
// A title or DOI constrains document identity. Full-text hits never substitute
// for an identity match. Normalization does not strip numbers or chemical symbols.
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\u2010-\u2015−]/g,'-').replace(/\s+/g,' ').trim();
const key=s=>norm(s).replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/<\/?su[bp]>/g,'')
 .replace(/&amp;/g,'&').replace(/[^\p{L}\p{N}]+/gu,'');
const dois=s=>[...new Set(norm(s).match(/10\.\d{4,9}\/[-._;()/:a-z0-9]+/g)?.map(x=>x.replace(/[.,;]+$/,''))||[])];
const titles=s=>[...s.matchAll(/《([^》]{6,})》/gu)].map(m=>key(m[1]));
const multiple=s=>/(?:两|二|2|多|三|3)\s*篇|跨文献|both papers|compare (?:these|the) (?:studies|papers)/i.test(s);
const longNames=s=>(s.match(/[a-z][a-z0-9 ,:‐‑–—/.()\-₂₃₄₅₆₇₈₉]{27,}/ig)||[]).length;
const namedTask=s=>dois(s).length>1||titles(s).length>1||
 (multiple(s)&&(/对比|比[较对]|异同|compare|文献库|文献集合|题名/i.test(s))&&(longNames(s)>0||/题名|指定|仅用|只用/.test(s)));
function requested(s,text){
 if(namedTask(text)&&!/(最初指令|上一条|前面指定)/.test(text))return text;
 const prior=s.messages?.filter(m=>m.role==='user'&&m.kind!=='agent_supplement').slice(-4)||[];
 const last=prior.at(-1),pending=s.messages?.at(-1)?.kind==='local_memory'&&/请.*(?:集合|题名)/.test(s.messages.at(-1).text||'');
 if(last&&(pending||/(?:继续|刚才|上一条|最初指令|两篇|这几篇|上述论文|重新核对)/.test(text))){
  if(last?.paperLock?.task&&!/改用|换一|切换|换成/.test(text))return last.paperLock.task;
  const match=prior.findLast(m=>namedTask(m.text||'')&&
    (longNames(m.text||'')>0||dois(m.text).length>=2||titles(m.text||'').length>=2));
  if(match&&(pending||/论文|文献|集合|题名|两篇|上述|这几篇/.test(text)||last.paperLock))return match.text;
 }
 return namedTask(text)?text:null;
}
function projectScope(projects,s,text){
 const normalized=norm(text);
 const exact=projects.filter(p=>norm(p.name||p.title)&&normalized.includes(norm(p.name||p.title)))
  .filter(p=>!projects.some(q=>q.id!==p.id&&norm(q.name).length>norm(p.name).length&&norm(q.name).includes(norm(p.name))&&normalized.includes(norm(q.name))));
 const quoted=/(?:文献集合|文献库|集合名称)(?:为|是|叫|:)?\s*[“「"]([^”」"]+)[”」"]|[“「"]([^”」"]+)[”」"]\s*(?:文献)?集合/u.exec(normalized);
 if(quoted){
  const byName=projects.filter(p=>norm(p.name)===norm(quoted[1]||quoted[2]));
  if(!byName.length)return {question:'指定的文献集合不在本次可访问列表，未读取其他集合。请核对名称或选择集合。'};
  exact.splice(0,exact.length,...byName);
 }
 if(s.literatureProjectId){
  if(exact.length&&!exact.every(p=>p.id===s.literatureProjectId))return {question:'指令中的集合与当前绑定不同。请先切换到目标集合，本轮未从其他集合取证。'};
  const current=projects.filter(p=>p.id===s.literatureProjectId);
  return current.length?{projects:current,explicit:true}:{question:'当前绑定集合不可访问，未切换来源。'};
 }
 if(exact.length>1)return {question:'有多个同名或相关集合，请从目标集合打开聊天以限定范围。'};
 return {projects:exact.length?exact:projects,explicit:!!exact.length};
}
function targets(docs,request){
 const query=key(request),refs=dois(request),names=titles(request);
 const matches=docs.filter(d=>{
  if(refs.length>1)return d.doi&&refs.includes(norm(d.doi));
  const title=key(d.title);
  if(names.length>1)return names.some(t=>title===t||t.length>=15&&title.startsWith(t));
  // A complete main title preceding a subtitle is also an explicit reference.
  const main=key(String(d.title).split(/[:：]/)[0]);
  return title.length>=10&&query.includes(title)||main.length>=24&&query.includes(main);
 });
 const required=Math.max(2,refs.length,names.length,/三篇|3\s*篇/.test(request)?3:0);
 if(matches.length!==required||new Set(matches.map(d=>d.sha256||d.id)).size!==required)return;
 if(refs.length>1&&!refs.every(t=>matches.some(d=>norm(d.doi)===t)))return;
 if(names.length>1&&!names.every(t=>matches.some(d=>key(d.title).startsWith(t))))return;
 return matches.map(({id,title,doi,indexRevision,sha256,pageCount})=>({id,title,doi,indexRevision,sha256,pageCount}));
}
async function resolve(scope,request,handlers,signal){
 if(scope.question)return scope;
 if(scope.projects.length>12)return {question:'可见集合较多，请指定一个文献集合。未跨集合替换论文。'};
 const sets=[];
 for(const project of scope.projects){
  let offset=0,items=[];
  do{
   signal.throwIfAborted();
   const result=await handlers.literatureDocuments({projectId:project.id,offset,limit:200});
   items.push(...result.items.filter(d=>d.projectId===project.id));
   if(result.nextOffset!=null&&(result.nextOffset<=offset||items.length>=1000))return {question:'题录未全部核对，请限定集合并提供 DOI。未替换文献。'};
   offset=result.nextOffset;
  }while(offset!=null);
  const selected=targets(items,request);
  if(selected)sets.push({project,selected});
 }
 if(sets.length!==1)return {question:sets.length?'多处包含指定论文，请选择集合。\n'+sets.map(x=>x.project.name).join('\n'):
  '未在同一个可访问集合中唯一核实全部指定题名。请补充集合、完整题名或 DOI。未用其他论文替代。'};
 const {project,selected}=sets[0];
 if(selected.some(d=>!d.sha256||!d.indexRevision||!d.pageCount))return {question:'已匹配题录，但部分论文没有可核验的 PDF。请补充全文，未改变集合。'};
 return {id:project.id,source:project.name,lockedPapers:selected,request};
}
function verify(papers,hit,projectId){
 const d=papers.find(p=>p.id===hit.documentId);
 if(!d||hit.projectId!==projectId||hit.indexRevision!==d.indexRevision||hit.sha256!==d.sha256)
  throw Error('文献归属或索引版本与本轮目标不符，已停止引用。请重新核对来源。');
}
// Search fixed documents separately. A table passage uses offsets in the
// immutable indexed page, never a concatenation of a heading and unrelated hits.
async function tableMatches(lib,d,params,signal,question){
 const proof=require('./table-evidence.cjs');
 const spec=proof.selectors([...params.queries,question].join('\n'));
 if(!spec.numbers.length&&!spec.terms.length&&!spec.pages.length)return [];
 const result=await lib.source({projectId:params.projectId,documentId:d.id,page:1,
  indexRevision:d.indexRevision,expectedSha256:d.sha256,currentRevisionOnly:true,
  evidenceOnly:true,tableEvidence:spec},signal);
 const doc={documentId:result.document.id,projectId:result.document.projectId,
  title:result.document.title,authors:result.document.authors,year:result.document.year,
  doi:result.document.doi,sha256:result.document.sha256,indexRevision:result.indexRevision};
 verify([d],doc,params.projectId);
 // Prefer a method named in the caption to a generic summary that merely
 // contains many method abbreviations in its columns.
 const rank=t=>(spec.pages.includes(t.page)?100:0)+spec.terms.reduce((score,term)=>{
  const match=new RegExp('\\b'+term+'\\b','i');
  return score+(match.test(t.header.split('\n')[0])?10:match.test(t.header)?1:0);
 },0);
 return (result.tableEvidence||[]).sort((a,b)=>rank(b)-rank(a)).map(t=>({...doc,
  page:t.page,chunkId:'page:'+t.page,sectionTitle:t.header.split('\n')[0],
  qualityWarnings:proof.warnings([t]),text:t.text,
  evidenceRanges:[[t.offset,t.offset+Array.from(t.text).length]]}));
}
async function search(lib,params,papers,signal,question=''){
 if(!papers)return lib.search(params,signal);
 const chosen=papers.filter(p=>!params.documentId||params.documentId===p.id);
 if(!chosen.length)throw Error('检索目标不属于已指定的论文。');
 const items=[];
 let result;
 for(const d of chosen){
  const limit=Math.max(1,Math.ceil(params.limit/chosen.length));
  result=await lib.search({...params,documentId:d.id,limit},signal);
  for(const hit of result.items)verify([d],hit,params.projectId);
  const tables=await tableMatches(lib,d,params,signal,question);
  // Preserve ordinary hits for experimental conditions and limitations.
  const best=tables.slice(0,limit>2?limit-1:limit);
  const pages=new Set(best.map(t=>t.page));
  const rest=result.items.filter(h=>!pages.has(h.page));
  items.push(...[...best,...rest,...tables.slice(best.length),...result.items.filter(h=>pages.has(h.page))].slice(0,limit));
 }
 return {...result,items};
}
module.exports={norm,requested,projectScope,resolve,verify,search};
