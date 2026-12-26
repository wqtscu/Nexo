'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash,randomUUID,randomBytes} = require('node:crypto');
const {openLedger} = require('../../services/managed-api/ledger.cjs');
const {createGateway} = require('../../services/managed-api/server.cjs');
const rates = require('../../app/commercial/rates.cjs');
const {createGatewayClient} = require('../../app/commercial/gateway-client.cjs');
const {build} = require('./test-paths.cjs');

const model = 'deepseek-flash';
const at = Date.parse('2026-11-26T03:00:00Z');
const key = randomUUID();
const body = {model,messages:[{role:'user',content:'hello'}],max_tokens:60};
const upstreamResponse = {id:'test-receipt',choices:[{finish_reason:'stop',message:{content:'answer'}}],
  usage:{prompt_tokens:130,completion_tokens:12,prompt_cache_hit_tokens:100,total_tokens:142}};
test('tariffs use actual input, cache, and output with separate peak and holiday rates', () => {
  for (const origin of ['http://untrusted.example','https://gateway.example/override','malformed'])
    assert.equal(createGatewayClient(origin,()=>''),undefined);
  assert.deepEqual(rates.tariff(model,at),{input:2200,cached:44,output:8800});
  assert.deepEqual(rates.tariff(model,Date.parse('2026-10-01T02:00Z')),{input:1100,cached:22,output:4400});
  assert.equal(rates.tariff(model,Date.parse('2026-11-26T04:00Z')).input,1100);
  assert.equal(rates.cost(upstreamResponse.usage,rates.tariff(model,at)).milliCredits,176000);
  assert.equal(rates.cost({prompt_tokens:130,completion_tokens:12,prompt_tokens_details:{cached_tokens:100}},rates.tariff('qwen3.8-flash',at)).milliCredits,62040);
  assert.throws(()=>rates.cost({prompt_tokens:130,completion_tokens:12},rates.tariff(model,at)));
  const qwen='qwen3.8-flash';
  assert.equal(rates.cost({prompt_tokens:130,completion_tokens:12},rates.tariff(qwen,at),qwen).milliCredits,150040);
  assert.throws(()=>rates.cost({prompt_tokens:1024,completion_tokens:12},rates.tariff(qwen,at),qwen));
  assert.throws(()=>rates.cost({...upstreamResponse.usage,prompt_cache_miss_tokens:31},rates.tariff(model,at)));
  assert.throws(()=>rates.cost({...upstreamResponse.usage,prompt_tokens_details:{cached_tokens:99}},rates.tariff(model,at)),/不一致/);
  assert.throws(()=>rates.cost({...upstreamResponse.usage,prompt_cache_hit_tokens:-1},rates.tariff(model,at)));
});
test('gateway debits once, persists fractional use and replays without a second model call', async t => {
  const dir = await fs.mkdtemp(path.join(build,'managed-ledger-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const dbPath = path.join(dir,'data.sqlite');
  const token = 'nexo_'+randomBytes(32).toString('hex');
  const account = {id:'test-account',limitCredits:80000,tokenSHA256:createHash('sha256').update(token).digest('hex')};
  let ledger=openLedger(dbPath), calls=0, release;
  const gate = new Promise(resolve=>{release=resolve});
  const begun = Promise.withResolvers();
  const server = createGateway({ledger,accounts:[account],keys:{deepseek:'server-secret'},now:()=>at,
    upstream:async (url,options)=>{
      assert.equal(url,'https://api.deepseek.com/chat/completions');
      assert.equal(options.headers.Authorization,'Bearer server-secret');
      assert.equal(JSON.parse(options.body).model,model);
      calls++; begun.resolve(); await gate; return Response.json(upstreamResponse);
    }});
  t.after(async()=>{server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));ledger.close()});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const hardPost = (payload,bearer=token)=>fetch(origin+'/v1/inference',{method:'POST',headers:{authorization:'Bearer '+bearer},body:JSON.stringify(payload)});
  const client = createGatewayClient(origin,()=>token);
  const payload={requestId:key,model,body,rateVersion:rates.version};
  const first = client.request({requestId:key,model,body});
  await begun.promise;
  assert.equal((await hardPost(payload)).status,409);
  assert((await client.status()).heldMilliCredits>0);
  release();
  const response=await first; assert.equal(response.receipt.chargedCredits,176);
  const replay=await client.request({requestId:key,model,body});
  assert.deepEqual(replay,response); assert.equal(calls,1);
  assert.deepEqual((await client.status()).models,[{model,requests:1,inputTokens:130,cachedTokens:100,outputTokens:12,chargedMilliCredits:176000}]);
  ledger.purgeReplay(at+600000);
  assert.equal((await hardPost(payload)).status,409);assert.equal(calls,1);
  assert.equal((await hardPost({...payload,body:{...body,max_tokens:32}})).status,409);
  assert.equal((await hardPost(payload,'wrong')).status,401);
  assert.equal((await hardPost({...payload,requestId:randomUUID(),model:'chatgpt:gpt-6'})).status,400);
  assert.equal((await hardPost({...payload,requestId:randomUUID(),rateVersion:'other'})).status,409);
  assert.equal((await hardPost({...payload,requestId:randomUUID(),body:{...body,max_tokens:64000}})).status,402);
  assert.deepEqual(ledger.status(account),{limitCredits:80000,heldMilliCredits:0,spentMilliCredits:176000,remainingMilliCredits:79824000});
  const second=openLedger(dbPath);try{assert.equal(second.status(account).spentMilliCredits,176000);}finally{second.close();}
});
test('sub-token costs carry across separate calls and unfinished calls stay reserved', () => {
  const ledger=openLedger(':memory:'),acct={id:'a',limitCredits:10};
  try {
    for(const [i,expected] of [[0,0],[1,1]]) {
      ledger.begin(acct,{key:String(i),digest:'abc',model,at,rate:rates.tariff(model,at),reserved:2000});
      const r=ledger.finish(acct,String(i),{input:0,cached:0,output:1,milliCredits:600},'upstream'+i);
      assert.equal(r.chargedCredits,expected);
    }
    ledger.begin(acct,{key:'failed',digest:'xyz',model,at,rate:rates.tariff(model,at),reserved:5000});
    assert.throws(()=>ledger.begin(acct,{key:'second',digest:'q',model,at,rate:rates.tariff(model,at),reserved:5000}),/剩余/);
    ledger.decline(acct,'failed');
    assert.deepEqual(ledger.status(acct),{limitCredits:10,spentMilliCredits:1200,heldMilliCredits:0,remainingMilliCredits:8800});
  }finally{ledger.close();}
});

test('one provider receipt can settle only one request, including after restart and reconciliation', async t=>{
  const dir=await fs.mkdtemp(path.join(build,'receipt-reconcile-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'usage.sqlite'),a={id:'fixture-a',limitCredits:100},b={id:'fixture-b',limitCredits:100};
  let ledger=openLedger(file);
  const begin=(account,key,chosen)=>ledger.begin(account,{key,digest:key,model:chosen,at,rate:rates.tariff(chosen,at),reserved:2000});
  const usage={input:500,cached:0,output:500,milliCredits:1000};
  try {
    begin(a,'first',model);begin(b,'second','deepseek-v4-pro');
    ledger.rememberUpstream(a,'first','receipt-one');
    assert.equal(ledger.pending().find(r=>r.key==='first').upstreamID,'receipt-one');
    assert.throws(()=>ledger.finish(a,'first',usage,'different'),/不一致/);
    ledger.finish(a,'first',usage,'receipt-one');
    ledger.close();
    // Model a ledger installed before provider IDs were indexed; its original receipt survives.
    const old=new (require('node:sqlite').DatabaseSync)(file);
    try{old.exec('DROP INDEX requests_upstream; ALTER TABLE requests DROP COLUMN upstream_id');}finally{old.close();}
    ledger=openLedger(file);
    assert.throws(()=>ledger.finish(b,'second',usage,'receipt-one'),/其他请求/);
    assert.throws(()=>ledger.finish(b,'second',usage,null),/缺少/);
    assert.equal(ledger.status(a).spentMilliCredits,1000);
    assert.equal(ledger.status(b).spentMilliCredits,0);
    assert.equal(ledger.status(b).heldMilliCredits,2000);
    begin(b,'qwen','qwen3.8-flash');
    assert.equal(ledger.finish(b,'qwen',usage,'receipt-one').chargedMilliCredits,1000);
    ledger.decline(b,'second');assert.equal(ledger.status(b).heldMilliCredits,0);
  } finally { ledger.close(); }
});

test('incomplete provider receipts retain the answer and reserve without automatically forwarding or charging again',async t=>{
  const ledger=openLedger(':memory:');
  const token='nexo_'+randomBytes(32).toString('hex');
  const account={id:'pending-fixture',limitCredits:100000,tokenSHA256:createHash('sha256').update(token).digest('hex')};
  const responses=[{...upstreamResponse,usage:{prompt_tokens:130,completion_tokens:12}},upstreamResponse,{...upstreamResponse,id:null}];
  let calls=0;
  const server=createGateway({ledger,accounts:[account],keys:{deepseek:'fixture-upstream'},now:()=>at,upstream:async()=>Response.json(responses[calls++])});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(done=>server.close(done));ledger.close();});
  const client=createGatewayClient('http://127.0.0.1:'+server.address().port,()=>token);
  const ids=[randomUUID(),randomUUID(),randomUUID()];
  for(const requestId of ids){
    const result=await client.request({requestId,model,body});
    assert.equal(result.response.choices[0].message.content,'answer');
    assert.equal(result.receipt,null);
    await assert.rejects(client.request({requestId,model,body}),{status:409});
  }
  assert.equal(calls,3);assert.equal(ledger.status(account).spentMilliCredits,0);
  assert.equal(ledger.pending().find(row=>row.key===ids[0]).upstreamID,upstreamResponse.id);
  assert.equal(ledger.pending().find(row=>row.key===ids[2]).upstreamID,null);
  const cost=rates.cost(upstreamResponse.usage,rates.tariff(model,at),model);
  ledger.finish(account,ids[0],cost,upstreamResponse.id);
  assert.throws(()=>ledger.finish(account,ids[1],cost,upstreamResponse.id),/其他请求/);
  assert.equal((await client.status()).spentMilliCredits,176000);
});

test('desktop setup routes a Qwen account request through the gateway and reports the persisted receipt', async t => {
  const {root}=require('./test-paths.cjs');
  const dataRoot=await fs.mkdtemp(path.join(build,'managed-desktop-'));
  const token='nexo_'+randomBytes(32).toString('hex');
  const account={id:'qwen-test',limitCredits:80000,tokenSHA256:createHash('sha256').update(token).digest('hex')};
  const ledger=openLedger(path.join(dataRoot,'gateway.sqlite'));
  const qwen='qwen3.8-flash';
  let upstreamCalls=0;
  const server=createGateway({ledger,accounts:[account],keys:{qwen:'provider-test-key'},now:()=>at,
    upstream:async(url,request)=>{
      assert.equal(url,'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
      assert.equal(request.headers.Authorization,'Bearer provider-test-key');
      const b=JSON.parse(request.body);
      assert.equal(b.model,qwen);assert.equal(b.enable_thinking,false);
      upstreamCalls++;
      return Response.json({id:'upstream-1',choices:[{finish_reason:'stop',message:{content:'{"connected":true}'}}],
        usage:{prompt_tokens:130,completion_tokens:12,total_tokens:142}});
    }});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},
    dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{},
    managedGatewayURL:'http://127.0.0.1:'+server.address().port});
  t.after(async()=>{
    studio.close();require('../../app/models/services.cjs').setUsageReporter(null);
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));ledger.close();
    await fs.rm(dataRoot,{recursive:true,force:true});
  });
  await studio.initialize();
  const h=studio.handlers;
  assert.equal((await h.commercialStatus()).account,null);
  await h.commercialCredentialLoad({token,verify:true});
  await assert.rejects(h.commercialCredentialLoad({token:'nexo_'+randomBytes(32).toString('hex'),verify:true}),/凭证无效/);
  await h.commercialSetChannel({channel:'managed',model:qwen});
  assert.equal((await h.settingsTest()).connected,true);
  assert.equal(upstreamCalls,1);
  const settings=await h.settingsGet();
  const {account:balance}=await h.commercialStatus();
  assert.equal(settings.model,qwen);
  assert.equal(settings.usage.byChannel.managed.reportedCredits,150);
  assert.equal(balance.models[0].chargedMilliCredits,150040);
  assert.equal(balance.spentMilliCredits,150040);
  await h.settingsSave({networkMode:'offline'});
  assert.equal((await h.commercialStatus()).account,null);
  await assert.rejects(h.settingsTest(),/离线/);
  assert.equal(upstreamCalls,1);
});
