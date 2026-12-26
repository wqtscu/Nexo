'use strict';

function scope(text){
 const normalized=String(text||'').normalize('NFKC');
 const page=normalized.match(/第\s*([1-9]\d{0,3}|[一二两三四五六七八九十])\s*页|\bpage\s+([1-9]\d{0,3})\b/iu);
 const onePerPage=/一次(?:只)?看一(?:项|条)|(?:一|每)页(?:只)?(?:看|显示|放|列)?一(?:项|条)|\bone record per page\b/iu.test(normalized);
 if(page&&onePerPage&&/记录|实验|\brecords?\b/iu.test(normalized)){
  const raw=page[1]||page[2];
  const number=raw==='两'?2:Number(raw)||'一二三四五六七八九十'.indexOf(raw)+1;
  return {offset:number-1,limit:1,includeArchived:false,includeProtocols:false};
 }
 const selected=/本次关联|本批关联|当前(?:关联|选中)(?:范围|记录|实验)|已关联的|把关联的|所选(?:的)?(?:记录|实验)|\b(?:linked|selected) (?:records?|experiments?)\b/iu.test(normalized);
 const list=/(?:列(?:一下|出|表)|展示|显示|有哪些|哪些|\b(?:list|show|display)\b)/iu.test(normalized);
 if(!selected||!list||/搜索|搜一下|检索|\b(?:search|filter by)\b/iu.test(normalized)||!/(?:记录|实验|规程|SOP|\b(?:records?|protocols?|experiments?)\b)/iu.test(normalized))return null;
 const withoutArchive=/(?:隐藏?|藏起|排除|不含|不要|去掉|略过|撇开|别.{0,4})(?:掉)?(?:这些|所有)?归档|归档(?:的|记录|条目)?(?:藏起|隐藏?|不要|不列|不显示)|\b(?:exclude|hide|without) (?:the )?archived\b/iu.test(normalized);
 const withoutProtocol=/(?:排除|不含|不带|不要|去掉|略过|撇开|别把).{0,8}(?:规程|模板|SOP)|\b(?:exclude|hide|without) (?:the )?(?:SOP|protocols?)\b/iu.test(normalized);
 const includeArchived=!withoutArchive&&/(?:旧记录|历史记录|归档|\b(?:archives?|archived|historical records?)\b)/iu.test(normalized);
 const includeProtocols=!withoutProtocol&&/(?:实验|记录)(?:与|和|及|连同|[、，])(?:规程|SOP)|(?:包括|包含|带上|加上|连同)(?:规程|SOP)|\b(?:with|include|including) (?:the )?(?:SOP|protocols?)\b/iu.test(normalized);
 return {includeArchived,includeProtocols};
}

function readsTail(text){
 return /(?:实验|日志|记录|备注|\brecord\b|\bnotebook\b|\bnotes?\b)/iu.test(text)&&
  /(?:翻到|看|读|查|跳到|摘).{0,12}(?:末尾|结尾|最后|尾部)|(?:末尾|结尾|尾部).{0,8}(?:备注|记录)|\b(?:from the end|last lines|at the end|tail of)\b/iu.test(text);
}

module.exports={scope,readsTail};
