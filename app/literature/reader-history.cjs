'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto');
const {writeDocument}=require('../workspace/atomic-state.cjs');
// Only verified, same-file, same-index turns may be resumed. Quotes remain page-bound.
function open(root,source){
 const {id,projectId,sha256}=source.document,revision=source.indexRevision;
 if(!root||!id||!projectId||!sha256||!revision)return null;
 const digest=createHash('sha256').update(JSON.stringify([projectId,id,revision,sha256])).digest('hex');
 const dir=path.join(root,'reader-history'),file=path.join(dir,digest+'.json');
 async function read(){
  try{
   const saved=JSON.parse(await fs.readFile(file,'utf8'));
   if(saved.scope!==digest||!Array.isArray(saved.turns))throw Error('论文问答历史校验失败');
   return saved.turns.slice(-12);
  }catch(error){if(error.code==='ENOENT')return [];throw error;}
 }
 async function append(question,page,result){
  const previous=await read();
  const citations=result.citations.map(c=>({...c,context:c.context?.slice(0,1600)}));
  const turns=[...previous,{question,page,answer:result.answer,citations,at:Date.now()}].slice(-12);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  await writeDocument(file,JSON.stringify({scope:digest,turns}));
  return turns;
 }
 return {key:digest,read,append,clear:()=>fs.rm(file,{force:true})};
}
function recall(turns,question){
 if(!/(?:刚才|之前|上次|上一个|上一轮|历史|上次我).{0,12}(?:问了什么|问的什么|问过什么|的问题|的提问)|(?:问答历史|历史提问|what did I ask)/i.test(question))return;
 return {answer:turns.length?'当前 PDF 版本在本机的最近提问\n\n'+turns.slice(-5).map(t=>'第 '+t.page+' 页 · '+t.question).join('\n\n'):
  '这个 PDF 版本还没有可恢复的提问。旧版未保存在此处的对话及其他聊天未查询。',citations:[]};
}
module.exports={open,recall};
