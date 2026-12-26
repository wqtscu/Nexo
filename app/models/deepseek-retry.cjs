'use strict';

const {setTimeout: sleep}=require('node:timers/promises');

// Only retry refusals, or a failure that preceded sending the request.
// A socket reset or gateway timeout could represent an already billed response.
const refusals=new Set([429,500,503]);
const notConnected=new Set(['EAI_AGAIN','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','UND_ERR_CONNECT_TIMEOUT']);
const MAX_ATTEMPTS=3, MAX_TOTAL_WAIT_MS=10000;

function connectFailed(error){
 if(!error||error.name==='AbortError'||error.name==='TimeoutError')return false;
 const cause=error.cause||error;
 if(cause instanceof AggregateError)return cause.errors.length>0&&cause.errors.every(connectFailed);
 return notConnected.has(cause.code)||(cause.code==='ETIMEDOUT'&&cause.syscall==='connect');
}

function retryAfterMs(header,now=Date.now()){
 const value=header?.trim();
 if(!value)return 0;
 if(/^\d+$/.test(value))return Number(value)*1000;
 // Date.parse alone also accepts malformed seconds as calendar dates.
 if(!/GMT$/i.test(value))return 0;
 const when=Date.parse(value);
 return Number.isFinite(when)?Math.max(0,when-now):0;
}

// This loop ends *before* the response reader, usage accounting and tool execution.
// All attempts and sleeps share the original request's timeout and cancellation.
async function fetchAgent(send,{signal,onRetry,beforeRetry,transportError}){
 let waited=0;
 for(let attempt=1;;attempt++){
  if(signal.aborted)throw transportError(signal.reason,signal);
  let response,error;
  try{response=await send()}catch(e){error=e}
  const retryable=response?!response.ok&&refusals.has(response.status):connectFailed(error);
  const delayMs=retryable?Math.max(Math.floor((500+Math.random()*250)*attempt),
   retryAfterMs(response?.headers?.get?.('retry-after'))):0;
  if(!retryable||signal.aborted||attempt>=MAX_ATTEMPTS||waited+delayMs>MAX_TOTAL_WAIT_MS){
   if(!response||signal.aborted)throw transportError(error,signal);
   return response;
  }
  // Release the rejected response without exposing provider text or request metadata.
  try{response?.body?.cancel?.()?.catch?.(()=>{})}catch{}
  waited+=delayMs;
  try{Promise.resolve(onRetry?.({attempt:attempt+1,delayMs,status:response?.status??null})).catch(()=>{})}catch{}
  try{await sleep(delayMs,undefined,{signal})}catch(e){throw transportError(e,signal)}
  // The user might have withdrawn access to research material while waiting.
  await beforeRetry?.();
 }
}

module.exports={fetchAgent,retryAfterMs};
