'use strict';
// A render works on a snapshot. Input arriving during the render belongs to the
// live conversation and must survive the atomic figure commit.
module.exports=function commitSession(session,working){
 for(const [key,id] of [['messages','id'],['referenceStyleImages','referenceId']]){
  const values=new Map((working[key]||[]).map(item=>[item[id],item]));
  for(const item of session[key]||[])if(!values.has(item[id])||item.kind==='agent_supplement')values.set(item[id],item);
  if(values.size)working[key]=[...values.values()];
 }
 if(session.teamRun)working.teamRun=session.teamRun;
 return Object.assign(session,working);
};
