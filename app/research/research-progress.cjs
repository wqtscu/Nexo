'use strict';
// A read-only projection over explicit research links. No matching by title, file
// name, time proximity or keyword. Views and scheduled checks use the same projection.
const {createHash}=require('node:crypto');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const labels={question:'研究问题',hypothesis:'假设',decision:'决定',failure:'失败记录',experience:'经验',
 evidence:'证据',idea:'想法',memory:'记忆',sample:'样品',verification:'验证事项',record:'实验记录',dataset:'数据集',chat:'对话'};
const line=(s,n=160)=>String(s||'').replace(/\s+/g,' ').trim().slice(0,n);
const day=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
function linkedRows(rows,hits){
 const ids=new Set(hits.map(x=>x.id));
 const linked=new Set(hits.flatMap(x=>x.links.map(l=>l.target)));
 // A counterexample can sit one level below the question, on a hypothesis.
 const hypotheses=new Set(rows.filter(x=>x.kind==='hypothesis'&&x.status!=='retired'&&
  x.links.some(l=>l.relation==='about'&&ids.has(l.target))).map(x=>x.id));
 const related=rows.filter(x=>!ids.has(x.id)&&x.status!=='retired'&&(linked.has(x.id)||
  x.links.some(l=>ids.has(l.target)||hypotheses.has(l.target))));
 return [...hits,...related];
}
function assess(rows,checks=new Map()){
 const active=rows.filter(x=>x.status!=='retired');
 const evidence=active.filter(x=>x.kind==='evidence');
 const statements=active.filter(x=>x.kind==='hypothesis'||(x.kind==='question'&&evidence.some(e=>e.links.some(l=>l.target===x.id&&['supports','opposes'].includes(l.relation)))));
 return statements.map(h=>{
  let support=0,against=0,stale=0;
  for(const e of evidence){
   const link=e.links.find(l=>l.target===h.id);
   if(!link||!['supports','opposes'].includes(link.relation))continue;
   if(link.version!==h.version||e.status==='disputed'||checks.has(e.id)&&checks.get(e.id)!=='matched')stale++;
   else if(link.relation==='supports')support++;
   else against++;
  }
  return {id:h.id,title:h.title,support,against,stale,
   next:stale?'存在待复核证据，请核对原始来源和当前版本':support&&against?'存在相反证据，请核对样品来源与可比条件':
    against?'有反例，请检查原假设的适用边界':support?'目前只有支持记录，建议查找反例':'缺少直接关联的证据'};
 });
}
function knowledgeItems(rows,checks,today){
 const current=new Map(rows.map(x=>[x.id,x]));
 return rows.filter(x=>x.status!=='retired').map(x=>{
  const verification=x.kind==='verification',done=verification&&x.status==='reviewed';
  const overdue=verification&&!done&&x.due&&x.due<today;
  const relation=[],detail=[],rechecks=[];
  let stale=false;
  for(const l of x.links){
   const target=current.get(l.target);
   if(!target||!['supports','opposes','about'].includes(l.relation))continue;
   relation.push(l.relation);
   // "about" preserves the historical question wording. Only an explicit claim
   // of support or opposition needs to be reaffirmed after a revision.
   if(l.version!==target.version&&l.relation!=='about'){
    stale=true;
    rechecks.push({target:target.id,version:target.version,title:target.title});
   }
   detail.push(({supports:'支持',opposes:'反对',about:'关联'})[l.relation]+'「'+target.title+'」v'+l.version+(l.version!==target.version?'（旧版）':''));
  }
  const check=checks.get(x.id);
  const status=verification?(done?'已记录结果':overdue?'已逾期':'待验证'):stale?'关联待复核':
   ({changed:'来源已更新',missing:'来源不可用',unavailable:'来源未核验'})[check]||
   ({disputed:'有争议',open:'待复核',reviewed:'已复核'})[x.status];
  const source=({matched:'来源版本一致',changed:'来源版本已变',missing:'来源不可用',unavailable:'未能核验来源'})[check];
  return {id:x.id,kind:x.kind,title:x.title,revision:x.version,at:x.updated,status,relation,rechecks:check&&check!=='matched'?[]:rechecks,
   version:digest([x.version,check,stale,status,rechecks.map(r=>r.version)]),overdue:!!overdue,open:verification&&!done,
   ...(verification?{due:x.due,assignee:x.assignee}:{}),
   detail:[verification&&x.assignee&&'负责人 '+x.assignee,verification&&x.due&&'计划 '+x.due,
    done&&'核查结果 '+line(x.outcome,360),x.body!==x.title&&line(x.body,420),...detail,
    (x.origin?.title||x.source)&&'来源 '+line(x.origin?.title||x.source),source].filter(Boolean).join(' · '),
   ...(x.origin?.mode==='chat'&&check==='matched'?{chatId:x.origin.sourceId}:{})};
 });
}
function projectItems(graph,chats){
 const records=new Map(graph.records.map(x=>[x.id,x]));
 const linked=new Map(graph.records.map(x=>[x.id,[]]));
 const datasets=graph.datasets.map(d=>{
  const inherited=new Set(d.folderRecords||[]);
  const ids=[...new Set([...(d.linkedRecords||[]),...inherited])].filter(id=>records.has(id)).sort();
  for(const id of ids)linked.get(id).push(d);
  return {id:'dataset:'+d.id,title:d.name||d.source||'未命名数据集',kind:'dataset',revision:d.revision,
   status:ids.length?'已关联 '+ids.length+' 条实验':'待关联实验',unlinked:!ids.length,
   detail:[d.source,[d.sheet,d.range].filter(Boolean).join('!'),Number.isInteger(d.rows)&&d.rows+' 行',({none:'无表头',labels:'首行为表头',column_letters:'按工作表列号读取',legacy:'首行解释待核对'})[d.headerMode],
    d.analysisVersions?.length>0&&d.analysisVersions.length+' 项分析',d.hash&&'文件指纹 '+d.hash.slice(0,12),
    ...ids.map(id=>(inherited.has(id)?'经文件夹关联 ':'')+records.get(id).name)].filter(Boolean).join(' · '),
   version:digest([d.revision,d.hash,d.linksFingerprint,ids,d.analysisVersions,[...inherited].sort()])};
 });
 const experiments=graph.records.map(r=>{
  const data=linked.get(r.id);
  return {id:'record:'+r.id,kind:'record',title:r.name||'未命名记录',revision:r.revision,
   status:data.length?'关联 '+data.length+' 个数据集':'无已关联数据集',
   detail:[r.date,r.sample,r.unit,line(r.notes,200),...data.map(d=>d.name)].filter(Boolean).join(' · '),
   version:digest([r.revision,data.map(d=>d.id).sort()])};
 });
 return [...experiments,...datasets,...chats];
}
function compose({title,rows,checks=new Map(),graph,chats=[],now=new Date()}){
 const knowledge=knowledgeItems(rows,checks,day(now));
 const brief=assess(rows,checks),items=[...knowledge,...(graph?projectItems(graph,chats):[])];
 const open=knowledge.filter(x=>x.open).sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999'));
 const pending=chats.filter(x=>['待处理','待确认'].includes(x.status));
 const unlinked=items.filter(x=>x.unlinked).length;
 const next=[];
 if(open.length)next.push(...open.slice(0,3).map(x=>[x.status,x.title,x.assignee,x.due].filter(Boolean).join(' · ')));
 if(unlinked)next.push(unlinked+' 个数据集尚未关联实验，请核对样品和原始记录');
 if(pending.length)next.push(pending.length+' 条对话待处理或待确认');
 if(!brief.length&&knowledge.some(x=>x.kind==='question')&&!open.length)next.push('尚无在用假设或直接证据，可记录下一步验证计划');
 const changes=knowledge.filter(x=>['来源已更新','来源不可用','来源未核验','关联待复核'].includes(x.status));
 if(changes.length)next.unshift(changes.length+' 条记录的来源或关联需要复核');
 const counts=graph?[graph.records.length+' 条实验记录',graph.datasets.length+' 个数据集',chats.length+' 条对话',
   knowledge.filter(x=>x.kind==='question').length+' 个问题']:[
    knowledge.filter(x=>x.kind==='hypothesis').length+' 条假设',knowledge.filter(x=>x.kind==='evidence').length+' 条证据',
    knowledge.filter(x=>x.kind==='decision').length+' 项决定',knowledge.filter(x=>x.kind==='failure').length+' 条失败记录'];
 counts.push(open.length+' 项待验证');
 return {title,summary:counts.join(' · '),brief,next,items};
}
function format(view){
 const links=new Map(),lines=['本机研究进展 · '+line(view.title),view.summary,...view.next];
 for(const b of view.brief.slice(0,8))lines.push('「'+line(b.title)+'」支持 '+b.support+' · 反对 '+b.against+' · 待复核 '+b.stale+'\n'+b.next);
 const groups=[['验证与交接',['verification','decision','failure','experience','idea']],['实验与数据',['record','dataset']],['依据与讨论',['question','hypothesis','evidence','chat','memory','sample']]];
 for(const [title,kinds] of groups){
  const entries=view.items.filter(x=>kinds.includes(x.kind)).sort((a,b)=>Number(!!b.open)-Number(!!a.open)||(b.at||0)-(a.at||0));
  if(!entries.length)continue;
  lines.push('\n'+title+(entries.length>8?'（显示 8 / '+entries.length+'）':''));
  for(const x of entries.slice(0,8)){
   if(x.chatId)links.set(x.chatId,{id:x.chatId,title:line(x.title)});
   const updated=x.at&&Number.isFinite(new Date(x.at).getTime())?' · 更新于 '+day(new Date(x.at)):'';
   lines.push('• '+labels[x.kind]+' · '+line(x.title)+(x.revision?' v'+x.revision:'')+' · '+x.status+updated+(x.detail?'\n'+line(x.detail,300):''));
  }
 }
 lines.push('\n仅汇总已关联的本机记录。证据条数不代表结论已验证，未重新分析原始文件。');
 return {reply:lines.join('\n'),links:[...links.values()]};
}
module.exports={linkedRows,assess,compose,format,labels,digest};
