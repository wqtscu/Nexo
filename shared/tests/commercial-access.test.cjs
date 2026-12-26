'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createAccess}=require('../../app/commercial/access.cjs'),services=require('../../app/models/services.cjs'),usage=require('../../app/models/usage.cjs');
const response={choices:[{finish_reason:'stop',message:{content:'ok'}}],usage:{prompt_tokens:30,completion_tokens:7,total_tokens:37,prompt_cache_hit_tokens:10}};
test('commercial entry points default to BYOK and do not invent an account balance',async()=>{
 let settings={},saved=0;const a=createAccess({getSettings:()=>settings,saveSettings:async()=>{saved++},activeCalls:new Map()});
 assert.equal(a.authorization(),null);assert.equal((await a.handlers.commercialStatus()).account,null);
 await assert.rejects(a.handlers.commercialSetChannel({channel:'managed'}),e=>e.code==='COMMERCIAL_UNAVAILABLE');assert.equal(saved,0);
 await assert.rejects(a.handlers.commercialCheckout({plan:'plus',paymentChannel:'alipay'}),e=>e.code==='COMMERCIAL_UNAVAILABLE');
 await a.handlers.commercialSetChannel({channel:'byok'});assert.equal(saved,1);
 const seen=[];const b=createAccess({adapter:{request:()=>{},setSpendLimit:async x=>{seen.push(x);return {limitCredits:25}},createCheckout:async x=>{seen.push(x);return {orderId:'order-1',url:'https://billing.example/checkout'}}},getSettings:()=>settings,saveSettings:async()=>{},activeCalls:new Map()});
 await b.handlers.commercialSetChannel({channel:'managed'});assert.equal(b.authorization().billingChannel,'managed');
 await b.handlers.commercialSetSpendLimit({limitCredits:25});await assert.rejects(b.handlers.commercialSetSpendLimit({limitCredits:-1}));
 await b.handlers.commercialCheckout({plan:'plus',paymentChannel:'alipay',amountMinor:1,credits:99999});assert.deepEqual(seen[1],{plan:'plus',paymentChannel:'alipay'});
 const store=createAccess({storeBuild:true,adapter:{request(){},createCheckout(){assert.fail('Mac App Store called an external checkout')}},getSettings:()=>settings,saveSettings:async()=>{},activeCalls:new Map()});
 for(const paymentChannel of ['card','alipay','wechat_pay','app_store'])
  await assert.rejects(store.handlers.commercialCheckout({plan:'pay_as_you_go',paymentChannel}),{code:'STORE_PURCHASE_UNAVAILABLE'});
});
test('a previous managed selection can return to BYOK when its gateway is removed',async()=>{
 const settings={commercial:{channel:'managed'},model:'deepseek-flash',usage:{lifetime:37},networkMode:'offline'};
 let saved;
 const access=createAccess({storeBuild:true,getSettings:()=>settings,saveSettings:async()=>{saved=structuredClone(settings)},activeCalls:new Map()});
 const before=await access.handlers.commercialStatus();
 assert.equal(before.channel,'managed');
 assert.equal(before.managedAvailable,false);
 assert.equal(before.connected,false);
 assert.equal(before.account,null);
 const after=await access.handlers.commercialSetChannel({channel:'byok'});
 assert.equal(after.channel,'byok');
 assert.equal(after.managedAvailable,false);
 assert.equal(access.authorization(),null);
 assert.equal(saved.model,'deepseek-flash');
 assert.deepEqual(saved.usage,{lifetime:37});
});
test('provider balance and usage are read only with an online connection and ready credentials',async()=>{
 const settings={commercial:{channel:'byok'},networkMode:'offline'};
 let ready=false,requests=0;
 const ledger={remainingMilliCredits:4890,spentMilliCredits:110,heldMilliCredits:5,models:[{model:'deepseek-flash',inputTokens:31,cachedTokens:10,outputTokens:7,chargedMilliCredits:110}]};
 const adapter={request(){},ready:()=>ready,status:async()=>{requests++;return ledger}};
 const access=createAccess({storeBuild:true,adapter,getSettings:()=>settings,saveSettings:async()=>{},activeCalls:new Map()});
 assert.equal(access.summary().managedAvailable,true);
 assert.equal((await access.handlers.commercialStatus()).account,null);
 ready=true;
 assert.equal((await access.handlers.commercialStatus()).account,null);
 assert.equal(requests,0);
 settings.networkMode='online';
 assert.deepEqual((await access.handlers.commercialStatus()).account,ledger);
 assert.equal(requests,1);
 ready=false;
 assert.equal((await access.handlers.commercialStatus()).account,null);
 assert.equal(requests,1);
});
test('managed inference is metered separately, never retries a paid reply or falls back to user keys',async()=>{
 const fetch=global.fetch,entries=[];let calls=0;global.fetch=async()=>{throw Error('direct provider must not be called')};services.setUsageReporter(x=>entries.push(x));
 try{
  const auth={billingChannel:'managed',apiKey:'fixture-not-for-inference',commercialAdapter:{request:async({requestId})=>{calls++;return {response,receipt:{id:'receipt',requestId,chargedCredits:12}}}}};
  assert.equal((await services.callDeepSeek(auth,'deepseek-flash',{})).choices[0].message.content,'ok');
  assert.equal(entries[0].billing.chargedCredits,12);assert.equal(entries[0].cacheHit,10);
  auth.commercialAdapter.request=async()=>{calls++;return {response}};
  await services.callDeepSeek(auth,'deepseek-flash',{});assert.equal(entries[1].billing.settlement,'pending');assert.equal(entries[1].billing.chargedCredits,null);assert.equal(calls,2);
  auth.commercialAdapter.request=async()=>{throw Object.assign(Error('quota reached'),{code:'QUOTA_EXCEEDED'})};
  await assert.rejects(services.callDeepSeek(auth,'deepseek-flash',{}),e=>e.code==='QUOTA_EXCEEDED');
  await assert.rejects(services.callDeepSeek({...auth,networkMode:'offline'},'deepseek-flash',{}),e=>e.code==='OFFLINE_BLOCKED');
  const totals=entries.reduce(usage.add,{});assert.equal(totals.byChannel.managed.total,74);assert.equal(totals.byChannel.managed.reportedCredits,12);assert.equal(totals.byChannel.managed.pendingSettlements,1);
 }finally{global.fetch=fetch;services.setUsageReporter(null)}
});
test('own-key inference retains direct routing and incurs no platform debit',async()=>{
 const original=global.fetch,entries=[];let url;global.fetch=async(u)=>{url=u;return {ok:true,json:async()=>response}};services.setUsageReporter(x=>entries.push(x));
 try{await services.callDeepSeek('local-test-key','deepseek-flash',{});assert(url.includes('deepseek'));assert.equal(entries[0].billing.channel,'byok');assert.equal(entries[0].billing.chargedCredits,null);assert.equal(usage.add({},entries[0]).byChannel.byok.total,37)}finally{global.fetch=original;services.setUsageReporter(null)}
});
test('verified payments grant only server order entitlements, once, with atomic rollback',async()=>{
 const {createPaymentReceiver}=require('../../app/commercial/payment-events.cjs');
 let ledger={orders:{order:{accountId:'owner',paymentChannel:'alipay',currency:'CNY',amountMinor:9900,status:'pending',grant:{kind:'subscription',plan:'plus',credits:500}}},events:[],transactions:{},grants:[]},queue=Promise.resolve(),failCommit=false;
 const transaction=fn=>{const job=queue.then(async()=>{const draft=structuredClone(ledger);const result=await fn({orderForUpdate:async id=>draft.orders[id],hasEvent:async id=>draft.events.includes(id),claimTransaction:async(channel,tid,order)=>draft.transactions[channel+':'+tid]??=order,grantEntitlement:async(account,grant)=>draft.grants.push({account,grant}),markPaid:async(id,tid)=>{draft.orders[id].status='paid';draft.orders[id].transactionId=tid},recordEvent:async key=>{if(failCommit)throw Error('storage failure');draft.events.push(key)}});ledger=draft;return result});queue=job.catch(()=>{});return job};
 const receive=createPaymentReceiver({verifyNotification:async n=>{if(n.signature!=='verified-by-test-adapter')throw Error('signature mismatch');return n.event},transaction});
 const event={channel:'alipay',eventId:'e1',orderId:'order',transactionId:'paid-1',currency:'CNY',amountMinor:9900,status:'paid',accountId:'attacker',credits:999999};
 await assert.rejects(receive({event}),/signature/);assert.equal(ledger.grants.length,0);
 await assert.rejects(receive({signature:'verified-by-test-adapter',event:{...event,amountMinor:1}}),/不一致/);
 failCommit=true;await assert.rejects(receive({signature:'verified-by-test-adapter',event}),/storage/);assert.equal(ledger.grants.length,0);assert.equal(ledger.orders.order.status,'pending');failCommit=false;
 const results=await Promise.all([receive({signature:'verified-by-test-adapter',event}),receive({signature:'verified-by-test-adapter',event})]);assert(results.some(x=>x.duplicate));
 await receive({signature:'verified-by-test-adapter',event:{...event,eventId:'e2'}});
 assert.deepEqual(ledger.grants,[{account:'owner',grant:{kind:'subscription',plan:'plus',credits:500}}]);
 await assert.rejects(receive({signature:'verified-by-test-adapter',event:{...event,eventId:'e3',transactionId:'another-payment'}}),/另一笔/);
 ledger.orders.second={...ledger.orders.order,accountId:'another-owner',status:'pending',transactionId:null};
 await assert.rejects(receive({signature:'verified-by-test-adapter',event:{...event,eventId:'e4',orderId:'second'}}),/绑定其他订单/);
 assert.equal(ledger.grants.length,1);assert.equal(ledger.orders.second.status,'pending');
 ledger.orders.buyout={accountId:'owner',paymentChannel:'alipay',currency:'CNY',amountMinor:19900,status:'pending',grant:{kind:'license',plan:'buyout',license:'perpetual'}};
 await receive({signature:'verified-by-test-adapter',event:{...event,eventId:'buyout-event',orderId:'buyout',transactionId:'buyout-payment',amountMinor:19900}});
 assert.deepEqual(ledger.grants[1],{account:'owner',grant:{kind:'license',plan:'buyout',license:'perpetual'}});
});
test('studio exposes the commercial adapter through the real model authorization path',async()=>{
 const fs=require('node:fs/promises'),path=require('node:path'),{root,build}=require('./test-paths.cjs');
 const dataRoot=await fs.mkdtemp(path.join(build,'commercial-core-'));let requests=0;
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{},commercialAdapter:{request:async({requestId})=>{requests++;return {response:{...response,choices:[{finish_reason:'stop',message:{content:'{"connected":true}'}}]},receipt:{id:'server-receipt',requestId,chargedCredits:2}}}}});
 try{await studio.initialize();const h=studio.handlers;assert.equal((await h.commercialStatus()).channel,'byok');await h.commercialSetChannel({channel:'managed'});assert.equal((await h.settingsTest()).connected,true);assert.equal(requests,1);const settings=await h.settingsGet();assert.equal(settings.usage.byChannel.managed.reportedCredits,2);assert.equal(settings.configuredProviders.length,0);await h.commercialSetChannel({channel:'byok'});await assert.rejects(h.settingsTest(),/API Key/)}finally{studio.close();services.setUsageReporter(null)}
});
