'use strict';
// One turn only. Never create a grant, attach a directory, or persist a project selection.
const papers=require('../literature/requested-papers.cjs');
const normalize=value=>String(value||'').normalize('NFC').trim().toLowerCase();
const named=(text,name)=>!!name&&normalize(text).includes(normalize(name));
const active=p=>!p.archived&&!p.archivedAt&&!p.trashed;
const label=p=>p.name||p.title;
const pick=(list,name)=>'匹配到多项，请在原指令中注明'+name+'。\n\n'+list.slice(0,8).join('\n\n');
// An archived snapshot is immutable. A legacy import never recorded the
// first-row choice, so numeric "names" may be the missing first measurement.
function legacyHeaderIssue(data){
 if(!data||!/\.(csv|tsv)$/i.test(data.title||'')||data.options?.header_mode||
    (data.headerMode&&data.headerMode!=='legacy')||!data.fields?.length)return;
 const numeric=data.fields.filter(f=>/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(String(f).trim()));
 if(numeric.length*2<data.fields.length)return;
 return data.title+' 的旧解析将首行作为列名，当前有 '+data.rows+' 行。列名多数为数值，首条测量可能未计入。'+
  '请在数据库里打开这份数据，选择「核对并另存解析」，确认首行后从对应版本开始分析。原记录与旧图会保留，本次未补算或作图。';
}
function needsHeaderReview(s,text){
 const issue=legacyHeaderIssue(s.databaseContext?.snapshot?.dataset);
 if(issue&&/数据|样本|行数|最[大小]|全量|均[值数]|平均|分析|核对|计[入算]|统计|拟合|分组|四分位|中位|标准差|[画绘作]图|图表|可视化|箱线|趋势|差异|[比对]较|分布|[重再]算|\b(?:mean|plot|rows?|median|sample|stats?|data|analy[sz]e|quartiles?|compare|fit)\b/i.test(text))return issue;
}
async function database(s,text,handlers,signal){
 const selected=require('../research/research-workspace.cjs').projectOf(s)||s.databaseContext?.snapshot?.project?.id;
 if(!/数据库/.test(text)||/不(?:要)?(?:查|用|访问|读).{0,4}数据库|删除|导入|写入|关联到|保存/.test(text))return;
 const projects=(await handlers.folderProjects()).projects.filter(p=>active(p)&&(!selected||p.id===selected)&&(!s.projectRootId||selected||p.folders?.some(f=>f.id===s.projectRootId)));
 const scoped=projects.filter(p=>named(text,label(p)));
 const pool=scoped.length?scoped:projects;
 const matches=[];
 let missed=0;
 for(const project of pool.slice(0,12)){
  signal.throwIfAborted();
  try{
   const {datasets}=await handlers.notebookDatabaseState({project_id:project.id});
   const exact=datasets.filter(d=>named(text,d.title));
   for(const d of exact.length?exact:pool.length===1&&!/\.(?:csv|tsv|xlsx|dm4|nda[x]?)\b/i.test(text)?datasets:[])matches.push({project,d});
  }catch{missed++;}
 }
 if(!matches.length)return {reason:!pool.length?'未选择或没有可读项目，未访问数据集':missed||pool.length>12?'有项目未能核查，不能判断是否存在':'在本次已查项目中未匹配数据集'};
 const options=matches.map(({project,d})=>[label(project),d.title,'v'+d.revision,
  {none:'首行计入数据',labels:'首行作为列名',legacy:'旧解析'}[d.headerMode],d.rows==null?'':d.rows+' 行',d.id.slice(0,8)].filter(Boolean).join(' · '));
 const i=matches.findIndex(({d})=>text.includes(d.id.slice(0,8)));
 if(i<0&&(matches.length>1||missed||pool.length>12))return {question:pick(options,'项目和数据集编号')};
 const {project,d}=matches[Math.max(i,0)];
 const page=await handlers.notebookDatasetPreview({project_id:project.id,dataset_id:d.id,sha256:d.sha256,revision:d.revision,limit:1});
 if(page.sha256!==d.sha256||page.revision!==d.revision)throw Error('数据版本已变化，请刷新后重试');
 const headerIssue=legacyHeaderIssue(page);
 if(headerIssue)return {reply:headerIssue};
 const columns=page.fields.slice(0,64).map((field,i)=>{
  const column=page.columns?.find(c=>c.name===field);
  return {position:i+1,field,unit:page.units?.[field]||'未标明',missing:column?.missing??'未核实'};
 });
 const links=(d.linkedRecords||[]).slice(0,12).map(r=>({name:r.name,revision:r.recordRevision,id:r.id}));
 const source=options[Math.max(i,0)];
 const info={source,rows:page.rows,sha256:page.sha256,columns,links,warnings:page.warnings?.slice(0,3),totalColumns:page.fields.length};
 if(/列名|列信息|缺失|单位|数据概况|关联记录|数据结构|有哪些列/.test(text)&&!/作图|绘|拟合|趋势|统计分析|比较|计算|文献|论文|最[大小]/.test(text)){
  const out=[source+' · '+page.rows+' 行，'+page.fields.length+' 列','按原始列顺序，单位仅取自源表。',...columns.map(c=>'第 '+c.position+' 列 · '+c.field+' · '+c.unit+' · 缺失 '+c.missing),
   columns.length<page.fields.length?'仅列出前 64 列。':'','直接关联记录 '+(d.linkedRecords?.length||0)+' 条'+(links.length?' · '+links.map(x=>x.name+' v'+x.revision).join('、'):''),
   ...info.warnings||[],'SHA-256 · '+page.sha256];
  return {reply:out.filter(Boolean).join('\n\n')};
 }
 return {info};
}
async function library(s,text,handlers,signal){
 if(require('./research-support.cjs').skipsLiterature(text))return;
 const request=papers.requested(s,text);
 if((!request&&(s.literatureProjectId||!/(?:文献库|文献集合|本地论文|本地文献)/.test(text)))||
   /(?:不|无需|禁止)(?:要)?(?:查|用|访问|读)(?:取)?(?:本地|文献库|文献集合)|创建|导入|上传|归档|删除|新建|保存|整理/.test(text))return;
 const projects=(await handlers.literatureProjects({})).projects.filter(active);
 const previous=s.messages?.findLast(m=>m.role==='user')?.paperLock;
 const reuse=previous&&request&&previous.task===request;
 const scope=papers.projectScope(projects,reuse?{literatureProjectId:previous.projectId}:s,text);
 if(reuse&&s.literatureProjectId&&s.literatureProjectId!==previous.projectId)return {question:'当前聊天绑定已变化，请确认目标集合后重试。'};
 if(scope.question)return scope;
 if(request){
  const result=await papers.resolve(scope,request,handlers,signal);
  if(reuse&&result.lockedPapers&&previous.documents.some(d=>!result.lockedPapers.some(x=>x.id===d.id&&x.sha256===d.sha256&&x.indexRevision===d.indexRevision)))
   return {question:'上次引用的文献或版本发生变化，请重新指定完整题名并核对。'};
  return result;
 }
 let matches=scope.explicit?scope.projects:[];
 const key=text.match(/10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/i)?.[0]||text.match(/(?:《|「|“)([^》」”]+)[》」”]/)?.[1]||text.match(/[A-Za-z][A-Za-z-]{3,}/)?.[0];
 if(!matches.length&&projects.length===1)matches=projects;
 if(!matches.length&&key){
  for(const p of projects.slice(0,12)){
   signal.throwIfAborted();
   const hits=await handlers.literatureSearch({projectId:p.id,retrieval:'lexical',query:key,limit:2});
   if(hits.items.length)matches.push(p);
  }
  if(projects.length>12)return {question:'本轮只检查了前 12 个本地文献集合，请注明要读取的集合名称。'};
 }
 if(matches.length===1)return {id:matches[0].id,source:label(matches[0])};
 if(matches.length>1)return {question:pick(matches.map(label),'文献集合名称')};
 return {reason:projects.length?'没有唯一匹配的文献集合，未读取全文':'没有可访问的文献集合，未读取全文'};
}
async function discover({s,text,handlers,files,signal,index,retryFolderId}){
 const out={sources:[]};
 if(/(?:只用|仅限|只查)(?:本|当前)(?:会话|聊天)|不(?:要)?(?:读取|访问|使用|搜索)(?:本地|其他|本机)/.test(text))return out;
 if(!retryFolderId&&!papers.requested(s,text)&&!/数据库|文献库|文献集合|本地论文|本地文献/.test(text)&&!/\.(csv|tsv|xlsx|nda[x]?|dm4|xy|dat|txt)\b/i.test(text))return out;
 if(!retryFolderId){
  for(const [key,read] of [['database',database],['library',library]]){
   try{
    const result=await read(s,text,handlers,signal);
    if(result?.question||result?.reply)return {reply:result.question||result.reply};
    if(result?.info){out.database=result.info;out.sources.push('数据库 · '+result.info.source);}
    if(result?.lockedPapers){out.lockedPapers=result.lockedPapers;out.paperRequest=result.request;}
    if(result?.id){out.libraryId=result.id;out.sources.push('本轮只读文献集合 · '+result.source);}
    if(result?.reason)out.sources.push(result.reason);
   }catch{signal.throwIfAborted();if(key==='library'&&papers.requested(s,text))return {reply:'未能核对指定集合和题名，已停止。请重试，未使用其他文献。'};out.sources.push((key==='database'?'数据库':'文献集合')+'读取未完成，不能判定为空');}
  }
 }
 if(out.database||/不要(?:读取|访问|使用)|禁止读取|不要搜索|无需搜索/.test(text))return out;
 if(!retryFolderId){
  const refs=index.filter(x=>x.kind==='workflow_file'&&named(text,x.filename));
  if(refs.length===1){out.reference=refs[0].id;out.sources.push('本聊天附件 · '+refs[0].filename);return out;}
  if(refs.length>1){
   if(new Set(refs.map(x=>normalize(x.filename))).size===1)return {reply:'当前聊天有多个同名附件，请用 @ 选择要读取的版本。未自动取数。'};
   return out;
  }
 }
 const roots=(s.agentFolders||[]).filter(r=>!retryFolderId||r.id===retryFolderId);
 if(!roots.length)return out;
 const tokens=[...new Set(text.match(/[a-zA-Z0-9_][\w.\-()\u4e00-\u9fff]*\.(?:csv|tsv|xlsx|nda[x]?|xy|dat|txt)\b/ig)||[])];
 if(tokens.length!==1)return out;
 let result;
 try{result=await files.searchFiles(roots,{query:tokens[0]},signal);}
 catch{signal.throwIfAborted();out.sources.push('授权文件夹暂时无法读取，未确认文件是否存在');return out;}
 const hits=result.files.filter(x=>normalize(x.name)===normalize(tokens[0]));
 const qualified=hits.filter(h=>named(text,roots.find(r=>r.id===h.rootId)?.name+'/'+h.path));
 const matches=qualified.length?qualified:hits;
 const source=h=>roots.find(r=>r.id===h.rootId).name+'/'+h.path;
 if(matches.length>1)return {reply:pick(matches.map(source),'含文件夹名的相对路径')};
 if(matches.length===1&&!result.truncated&&!result.warnings.length){
  out.file=matches[0];out.sources.push('只读文件夹 · '+source(matches[0]));
 }else if(result.warnings.length||result.truncated)out.sources.push('部分文件夹受限或检查未完成');
 else out.sources.push('已检查授权目录 '+result.visited+' 项，未匹配指定文件名');
 return out;
}
module.exports={needsHeaderReview,discover,database,library};

