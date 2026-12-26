'use strict';
// Project receipts into a gallery without rewriting chat history or switching the active canvas.
function references(message){
 const refs=Array.isArray(message.figureResults)?message.figureResults.slice():[];
 if(message.figureId&&message.artifactId)refs.push(message);
 return refs;
}
// Project one action bar per turn and coalesce repeated receipts for display.
// Keep every original message, ID and tool receipt for history, branching and replay.
function presentation(messages){
 const meta=new Map(),attempts=require('../agent/turn-evidence.cjs').attempts;
 let last,start,step;
 function update(m,patch){meta.set(m.id,{...meta.get(m.id),...patch});}
 function finish(){
  if(!last)return;
  const elapsed=last.durationMs??(last.createdAt-start);
  update(last,{turnEnd:true,...(Number.isFinite(elapsed)&&elapsed>=0?{durationMs:elapsed}:{})});
 }
 for(const m of messages){
  if(m.role==='user'&&m.kind!=='agent_supplement'){
   finish();start=m.createdAt;last=m;step=null;continue;
  }
  if(m.role!=='assistant')continue;
  if(m.kind==='agent_tool'&&m.tool&&!m.toolDraft){
   const same=step&&m.runId===step.runId&&m.tool===step.tool&&m.status===step.status&&
     (m.status==='completed'||m.text===step.text);
   const attempt=attempts(m,m.status==='failed'?messages.slice(messages.indexOf(m)+1):[]);
   if(same){
    meta.get(step.id).attempts.push(attempt);
    update(step,{repeatCount:(meta.get(step.id)?.repeatCount||1)+1});
    update(m,{foldedActivity:true});
   }else {step=m;update(step,{attempts:[attempt]});}
  }else if(!['agent_update','agent_progress','agent_step'].includes(m.kind)){
   last=m;step=null;
  }
 }
 finish();
 return messages.map(m=>meta.has(m.id)?{...m,...meta.get(m.id)}:m);
}
function project(messages,figures){
 const byId=new Map(figures.map(f=>[f.id,f]));
 const turns=new Map(),groups=new Map(),hidden=new Set();
 // Old replies copied the active canvas even when the only tool read a different script.
 const readRuns=new Set(messages.filter(m=>m.kind==='agent_tool'&&m.tool==='read_plot_code').map(m=>m.runId));
 if(readRuns.size)messages=messages.map(m=>{
  if(!readRuns.has(m.runId)||!m.figureId||!['agent','agent_tool'].includes(m.kind))return m;
  const version=byId.get(m.figureId)?.versions.find(v=>v.id===m.artifactId);
  const start=messages.find(n=>n.runId===m.runId&&n.role==='user')?.createdAt;
  if(m.tool!=='read_plot_code'&&!(m.kind==='agent'&&version?.createdAt<start))return m;
  const {figureId,artifactId,...rest}=m;return rest;
 });
 for(const m of messages){
  if(m.role!=='assistant'||!m.id)continue;
  const id=m.runId||m.id;
  if(!turns.has(id))turns.set(id,{items:new Map(),cards:[]});
  const turn=turns.get(id);
  if(!['agent_tool','agent_update'].includes(m.kind)&&!m.marketResult)turn.last=m;
  if(m.status==='failed'&&!m.figureResults?.length)continue;
  for(const ref of references(m)){
   const f=byId.get(ref.figureId),v=f?.versions.find(v=>v.id===ref.artifactId);
   if(!v)continue;
   const sources=v.project?.provenance?.sources;
   const label=sources?.map(x=>[x.panel&&'子图 '+x.panel,x.name,x.sheet&&x.sheet+(x.range?'!'+x.range:'')].filter(Boolean).join(' · ')).join('、');
   const old=m.workbookSource;
   turn.items.set(f.id,{pdfPages:v.pdfPages,id:v.id,messageId:m.id,figureId:f.id,artifactId:v.id,
    ...(sources?.length?{sourceTrace:[...sources.map(x=>[x.name,x.sheet,x.range,'SHA-256 '+x.sha256].filter(Boolean).join(' · ')),
     v.project.provenance.reference&&'风格参考 · '+v.project.provenance.reference.name+' · '+v.project.provenance.reference.sha256,
     '版本来源 · '+v.project.provenance.id].filter(Boolean).join('\n')+(old&&m.text?'\n'+m.text.replace(/\nX<=0 omitted: 0$/u,''):'')}:old?{sourceTrace:m.text}:{}),
    sourceLabel:label||(old?[old.path,old.sheet,old.cellRange].filter(Boolean).join(' · '):'')});
   if(m.kind!=='agent_tool')turn.cards.push(m);
  }
 }
 for(const {items,cards,last} of turns.values()){
  if(!last||!items.size)continue;
  groups.set(last.id,[...items.values()]);
  for(const m of cards)if(m.id!==last.id)hidden.add(m.id);
 }
 return presentation(messages.map(m=>groups.has(m.id)?{...m,figureGroup:groups.get(m.id)}:hidden.has(m.id)?{...m,groupedFigure:true}:m));
}
function results(result){
 return result?.figures?.filter(x=>x.figureId&&x.artifactId).map(({figureId,artifactId})=>({figureId,artifactId}));
}
module.exports={references,project,results};
