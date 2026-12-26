'use strict';
// Read only explicitly requested local evidence. No history, paths or excerpts enter model context.
const path=require('node:path'),fs=require('node:fs/promises');
const {sha256File}=require('../data/storage.cjs');
const discovery=require('./local-discovery.cjs');
const {pageTarget}=require('../agent/turn-evidence.cjs');
const norm=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/[-_\s]+/gu,' ');
const report=/报告|pdf|产物|中位数|核实.{0,6}页|列号/i;
function intent(text){
 if(/(?:本|当前|这个|这次|该)(?:个)?(?:聊天|对话|会话)/.test(text)&&!/(其他|别的|跨|另一个)(?:聊天|对话|会话)/.test(text))return 'current';
 if(/(?:禁止|不要|无需|不允许)(?:访问|查找|搜索|读取|使用|检索)(?:其他|以往|历史)?(?:聊天|对话|会话)/.test(text))return 'current';
 if(!/(聊天|对话|会话|聊过)/.test(text)||!/(找|查|搜|定位|回忆|记得|之前|以前|历史|上次|哪次|读取|回顾|总结|刚才)/.test(text))return '';
 return report.test(text)&&/(读取|找到|找出|查找|核实|核对|打开|完整|最后|最新|列出|确认)/.test(text)?'report':/(回顾|总结|读取|原文|读一下|怎么说|结论|说过什么)/.test(text)?'read':'search';
}
function ranked(sessions,text,exclude){
 const terms=[...new Set((norm(text).match(/[a-z][a-z0-9]{2,}/g)||[]).filter(t=>!['nexo','pdf','csv','xlsx','docx','tsv','the','and','file','report','chat'].includes(t)))];
 const query=terms.length?terms.join(' '):discovery.topic(text);
 const weight=h=>terms.reduce((v,t)=>v+Number(h.files.some(x=>norm(x).includes(t)))*4+Number(norm(h.title).includes(t))*3,0);
 return discovery.search(sessions,query,{exclude}).filter(hit=>{
  if(!terms.length)return true;
  const body=norm([hit.title,...hit.files,hit.abstract,hit.snippet].join(' '));
  return terms.every(t=>body.includes(t));
 }).sort((a,b)=>weight(b)-weight(a)||b.score-a.score||b.at-a.at);
}
async function checked(root,s,file,sha){
 if(!s||!file||!sha||!s.id||path.basename(s.id)!==s.id||['.','..'].includes(s.id))throw Error('缺少来源凭据');
 const base=await fs.realpath(path.join(root,'projects')),target=await fs.realpath(file);
 const dir=path.join(base,s.id);
 const supplied=path.resolve(file),prefix=path.sep+'projects'+path.sep+s.id+path.sep;
 const start=supplied.lastIndexOf(prefix);
 if(path.dirname(dir)!==base||!target.startsWith(dir+path.sep)||start<0||
    await fs.realpath(supplied.slice(0,start+1))!==path.dirname(base)||
    target!==path.join(dir,supplied.slice(start+prefix.length)))throw Error('来源超出授权范围');
 const stat=await fs.stat(target);
 if(!stat.isFile()||stat.size>100*1024**2||await sha256File(target)!==sha)throw Error('文件过大、已变化或无法验证');
 return target;
}
function versionFile(root,s,v){
 return checked(root,s,path.join(v.out,'figure.pdf'),v.project?.reproducibility?.expected_figures?.pdf);
}
function install({handlers,visible,getRoot,engine}){
 handlers.chatSource=async({id,messageId,sessionId,artifactId,fileId})=>{
  const list=await visible(),current=list.find(s=>s.id===id);
  const msg=current?.messages.find(m=>m.id===messageId);
  if(!msg)throw Error('原消息不可用');
  if(fileId&&msg.role==='user'&&msg.workflowFiles?.some(f=>f.id===fileId)){
   const f=current.workflowAttachments?.find(x=>x.id===fileId);
   return {path:await checked(getRoot(),current,f?.path,f?.sha256)};
  }
  const link=msg.knowledgeLocal&&msg.chatSources?.find(x=>x.id===sessionId&&(artifactId===undefined||x.artifactId===artifactId));
  const s=link&&list.find(x=>x.id===sessionId);
  if(!s)throw Error('原聊天已不可用或不在当前范围');
  if(!artifactId)return {id:s.id};
  const v=s.figures?.find(f=>f.id===link.figureId)?.versions.find(v=>v.id===artifactId);
  if(!v)throw Error('原版本不可用');
  return {path:await versionFile(getRoot(),s,v)};
 };
 return async function find(s,text){
  const list=await visible();
  const previous=s.messages.findLast(m=>m.role==='assistant'&&m.kind!=='agent_tool');
  const follow=/第一条匹配|上一条匹配/.test(text)||/^请?继续读取(?:上一|第一|刚才|上次)/.test(text);
  let hits=ranked(list,text,s.id);
  if(follow&&previous?.knowledgeLocal&&previous.chatSources?.length){
   const first=previous.chatSources[0]?.id;
   hits=hits.filter(x=>x.id===first);
   if(!hits.length&&list.some(x=>x.id===first))hits=[{id:first,title:list.find(x=>x.id===first).title}];
  }
  const links=hits.slice(0,6).map(({id,title})=>({id,title}));
  if(!hits.length)return {reply:'已查本机未归档聊天，没有匹配的来源。未查附件正文、回收站或其他账号。请从侧栏打开原聊天或选择具体文件。',links};
  if(intent(text)==='read'){
   const strong=hits.filter(h=>h.files?.length&&h.files.some(n=>norm(text).includes(norm(n).replace(/\.\w+$/,''))));
   const chosen=strong.length?strong:hits;
   if(chosen.length!==1)return {reply:'有多个匹配的本机聊天，请注明标题或回复“读取第一条匹配聊天”。尚未读取附件。',links};
   const original=list.find(c=>c.id===chosen[0].id);
   const answers=original.messages.filter(m=>m.role==='assistant'&&m.text&&!m.error&&!m.knowledgeLocal&&!['agent_tool','agent_update'].includes(m.kind));
   const latest=answers.at(-1);
   return {links:[{id:original.id,title:original.title}],reply:latest?'本机聊天 · '+original.title+' · 最近回复原文节选（未重新核验附件或数值）\n\n'+latest.text.slice(0,1800):'已定位原聊天，没有可读的回复。未检查附件正文。'};
  }
  if(intent(text)!=='report')return {reply:'本机未归档聊天 · 标题、正文和附件名\n'+discovery.formatHits(hits),links};
  const candidates=[];
  for(const hit of hits.slice(0,6)){
   const chat=list.find(c=>c.id===hit.id);
   for(const f of chat.figures||[])for(const v of f.versions||[]){
    if(!v.out||!v.project?.reproducibility?.expected_figures?.pdf)continue;
    candidates.push({chat,f,v});
   }
  }
  const wanted=pageTarget(text)||(follow?pageTarget(s.messages.findLast(m=>m.role==='user')?.text||''):null);
  candidates.sort((a,b)=>b.v.createdAt-a.v.createdAt);
  let read=0,denied=0;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
  try{
   for(const {chat,f,v} of candidates.slice(0,10)){
    if(controller.signal.aborted)break;
    try{
     const file=await versionFile(getRoot(),chat,v);
     const doc=await engine({action:'registered_pdf',path:file,text:true},controller.signal);
     read++;
     if(wanted&&doc.pages!==wanted)continue;
     const lines=doc.text.flatMap((t,i)=>t.split('\n').map(x=>({page:i+1,text:x.trim()}))).filter(x=>x.text);
     const subject=(norm(text).match(/[a-z][a-z0-9]{2,}/g)||[]).filter(t=>!['pdf','csv','nexo','tsv','xlsx','uci'].includes(t));
     if(subject.length&&!subject.some(t=>norm(f.title+' '+doc.text.join(' ')).includes(t)))continue;
     if(!/报告|report/i.test(f.title+' '+doc.text[0])&&/报告/.test(text))continue;
     const selected=new Set();
     lines.forEach(({text:t},i)=>{
      if(/中位数|median/i.test(t)){
       selected.add(i);
       for(let j=i+1;j<Math.min(i+10,lines.length)&&lines[j].page===lines[i].page&&/\d/.test(lines[j].text);j++)selected.add(j);
      }
      if(/第\s*\d+\s*列|column\s*\d+/i.test(t))selected.add(i);
     });
     const evidence=[...selected].sort((a,b)=>a-b).slice(0,14).map(i=>'第 '+lines[i].page+' 页 · '+lines[i].text.slice(0,240)).join('\n\n');
     const caveat=(/中位数|median|列号|第几列/i.test(text)&&(!/中位数|median/i.test(evidence)||!/第\s*\d+\s*列|column\s*\d+/i.test(evidence)))?'\n\n未同时核实中位数和原始列号，缺失项请打开原文查看。':'';
     const source={id:chat.id,title:chat.title,figureId:f.id,artifactId:v.id,pages:doc.pages};
     return {reply:'已按保存时间读取并核验原聊天的 PDF · '+f.title+' · v'+v.versionNumber+' · 共 '+doc.pages+' 页。\n\n'+evidence+caveat+(denied?'\n有更新的候选未能验证，以上为可核实版本。':''),links:[source]};
    }catch{denied++;}
   }
  }finally{clearTimeout(timer);}
  return {links,reply:'已定位聊天。'+(read?'实际核验 '+read+' 份 PDF，未确认符合要求的版本。':'未取得可核验的已注册 PDF。')+(denied?'部分来源已变化、受限或读取超时。':'')+'未根据旧回复推断页数或数值。请打开来源查看原始图卡。'};
 };
}
module.exports={intent,ranked,install};
