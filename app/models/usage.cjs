function count(v){return Number.isInteger(v)&&v>=0?v:null;}
function normalize(response,model) {
 const u=response?.usage;
 const prompt=count(u?.prompt_tokens),completion=count(u?.completion_tokens);
 const cacheHit=count(u?.prompt_cache_hit_tokens??u?.prompt_tokens_details?.cached_tokens);
 const cacheMiss=count(u?.prompt_cache_miss_tokens) ?? (prompt!==null && cacheHit!==null && prompt>=cacheHit ? prompt-cacheHit : null);
 return {model,at:Date.now(),prompt,completion,total:count(u?.total_tokens),cacheHit,cacheMiss};
}
function add(previous={},entry){const result={...previous,requests:(previous.requests||0)+1,reported:(previous.reported||0)+(entry.total!==null?1:0),last:entry};for(const k of ['prompt','completion','total','cacheHit','cacheMiss'])if(entry[k]!==null)result[k]=(previous[k]||0)+entry[k];
 if(['byok','managed','chatgpt'].includes(entry.billing?.channel)){
  const channel=entry.billing.channel,old=previous.byChannel?.[channel]||{},next={...old,requests:(old.requests||0)+1,reported:(old.reported||0)+(entry.total!==null?1:0)};
  for(const k of ['prompt','completion','total','cacheHit','cacheMiss'])if(entry[k]!==null)next[k]=(old[k]||0)+entry[k];
  if(channel==='managed'){next.pendingSettlements=(old.pendingSettlements||0)+(entry.billing.settlement==='pending'?1:0);if(entry.billing.chargedCredits!==null)next.reportedCredits=(old.reportedCredits||0)+entry.billing.chargedCredits;}
  result.byChannel={...previous.byChannel,[channel]:next};
 }return result;}
module.exports={normalize,add};
