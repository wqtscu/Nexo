'use strict';
// On-demand local projection. No cross-chat text, paths or results go to the model.
const norm=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
const groups=[['新威','neware','ndax'],['容量保持率','容量保持','capacity retention','retention'],['腐蚀','corrosion'],['阻抗','奈奎斯特','nyquist','eis'],['极化','动电位','polarization'],['图表','绘图','画图','出图','可视化','作图','复刻','图像'],['工作簿','excel','xlsx']];
function topic(q){
 return norm(q).replace(/(?:请|帮我|帮忙|给我|找一下|找出|查找|查一下|搜索|定位|检索|看看|看一下|找|关于|之前|此前|以前|上次|刚才|历史|相关|那次|哪个|记录过|聊天记录|聊天|会话|对话|对照一下|我在|我|个人|科研空间|空间里|记忆里|记得|还记得|有哪些|有没有|什么|提出|保存|问题|假设|研究过|研究|中的|里面|当时|的|是|吗|呢|[，。？?！：“”])/gu,' ').replace(/\s+/g,' ').trim();
}
function score(text,q){
 const t=norm(text),query=norm(q);
 if(!query)return 0;
 if(t.includes(query))return 300+query.length;
 if(/[-_\s]/.test(query)&&t.replace(/[-_\s]+/g,' ').includes(query.replace(/[-_\s]+/g,' ')))return 280+query.length;
 let points=0;
 for(const k of query.split(' ')){
  if(k.length<2)continue;
  if(t.includes(k))points+=40;
  if(/[\u3400-\u9fff]/u.test(k))for(let i=0;i<Math.min(k.length-1,60);i++)if(t.includes(k.slice(i,i+2)))points+=2;
 }
 for(const g of groups)if(g.some(w=>query.includes(w))&&g.some(w=>t.includes(w)))points+=8;
 return points>=4?points:0;
}
function snippet(raw,q){
 const text=String(raw||'').replace(/\s+/g,' ');
 const lower=norm(text);
 const offsets=[q,...q.split(' '),...groups.filter(g=>g.some(w=>q.includes(w))).flat()].filter(Boolean).map(k=>lower.indexOf(k)).filter(i=>i>=0);
 const start=Math.max(0,(offsets.length?Math.min(...offsets):0)-26);
 return (start?'…':'')+text.slice(start,start+110)+(text.length>start+110?'…':'');
}
function search(sessions,q,{exclude,hidden=new Set()}={}){
 const query=norm(q).slice(0,220);
 if(!query)return [];
 const hits=[];
 for(const s of sessions){
  if(s.id===exclude||[s.projectRootId,s.researchProjectId].some(id=>hidden.has(id)))continue;
  let best=0,match; const files=new Set(); let abstract='';
  function consider(content,kind,m){
   if(!content)return;
   const weight=score(content,query);
   if(weight&&weight>=best){best=weight;match={kind,messageId:m?.id,at:m?.createdAt||s.updatedAt||s.createdAt,snippet:snippet(content,query)}}
  }
  consider(s.researchProjectName||s.projectName,'项目');
  consider(s.title,'标题');
  for(const m of s.messages||[]){
   if(!['user','assistant'].includes(m.role)||m.knowledgeLocal||['agent_tool','agent_update'].includes(m.kind))continue;
   if(!abstract&&m.role==='user')abstract=String(m.text||'').slice(0,85);
   consider(m.text,'正文',m);
   for(const file of [...m.workflowFiles||[],...m.attachments||[]])if(file.name){files.add(file.name);consider(file.name,'附件',m)}
  }
  for(const f of [...s.workflowAttachments||[],...s.referenceStyleImages||[]])if(f.name&&!files.has(f.name)){files.add(f.name);consider(f.name,'附件')}
  if(match)hits.push({id:s.id,title:s.title||'新聊天',project:s.researchProjectName||s.projectName,updatedAt:s.updatedAt||s.createdAt,
    abstract,files:[...files].slice(0,10),score:best,...match});
 }
 return hits.sort((a,b)=>b.score-a.score||b.at-a.at);
}
const date=t=>t?new Date(t).toLocaleString('zh-CN',{hour12:false}):'';
function formatHits(rows){
 return rows.slice(0,5).map(x=>[x.title+' · '+date(x.at)+' · '+(x.project||'本机')+' · '+x.id.slice(0,8),
  x.kind+'匹配  '+x.snippet,...(x.files.length?['附件  '+x.files.join('、')]:[])].join('\n')).join('\n\n');
}
module.exports={topic,score,search,formatHits};
