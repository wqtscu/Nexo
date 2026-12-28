'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {setTimeout: wait} = require('node:timers/promises');
const {test} = require('node:test');
const {root, build} = require('./test-paths.cjs');
const {resource, scope} = require('../../app/models/chatgpt-plan.cjs');
const {createStudio} = require('../studio-core.cjs');

const issuer = 'https://auth.openai.com';
const clientID = 'oaiapp_nexo_test_registration';
const model = 'chatgpt:gpt-6.1-terra';
const baseTime = 1795305600000;

test('ChatGPT plan authorization binds the account, invokes local chat tools, and respects quota and logout', async t => {
    const dataRoot = await fs.mkdtemp(path.join(build, 'chatgpt-plan-'));
    const windows = process.platform === 'win32' && require('./windows-account-fixture.cjs')(t);
    const {publicKey, privateKey} = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
    const publicJWK = {...publicKey.export({format: 'jwk'}), kid: 'fixture', use: 'sig', alg: 'RS256'};
    let opened, now = baseTime, grantPlan = false, subject = 'fake-signed-account', authExchanges = 0, refreshes = 0, revoked = '';
    let inferenceCalls = 0, exhaustQuota = false, sawToolOutput = false;
    function signedToken() {
        const header = Buffer.from(JSON.stringify({kid:'fixture', alg:'RS256'})).toString('base64url');
        const identity = {iss: issuer, aud: clientID, exp: now / 1000 + 3600, nonce: opened.searchParams.get('nonce'), sub: subject, email: 'fixture@example.invalid'};
        const payload = Buffer.from(JSON.stringify(identity)).toString('base64url');
        const data = header + '.' + payload;
        return data + '.' + crypto.sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
    }
    const renewed = {token_type:'Bearer', access_token:'fixture-renewed-access', refresh_token:'fixture-renewed-refresh', expires_in:3600};
    const transport = async (url, args) => {
        if (url.endsWith('openid-configuration')) return Response.json({issuer, jwks_uri: issuer + '/.well-known/jwks.json', revocation_endpoint: issuer + '/api/accounts/oauth/revoke'});
        if (url.endsWith('jwks.json')) return Response.json({keys:[publicJWK]});
        if (url.endsWith('oauth/token')) {
            assert.equal(args.body.get('client_id'), clientID);
            assert.equal(args.body.get('resource'), resource);
            if (args.body.get('grant_type') === 'refresh_token') {
                refreshes++;
                assert.equal(args.body.get('refresh_token'), 'fixture-initial-refresh');
                return Response.json(renewed);
            }
            authExchanges++;
            assert.equal(args.body.get('redirect_uri'), opened.searchParams.get('redirect_uri'));
            const challenge = crypto.createHash('sha256').update(args.body.get('code_verifier')).digest('base64url');
            assert.equal(challenge, opened.searchParams.get('code_challenge'));
            return Response.json({...renewed, access_token:'fixture-initial-access', refresh_token:'fixture-initial-refresh',
                id_token:signedToken(), scope:grantPlan ? opened.searchParams.get('scope') : 'openid profile email'});
        }
        if (url.endsWith('oauth/revoke')) {
            assert.equal(args.body.get('client_id'), clientID);
            revoked = args.body.get('token');
            return new Response(null, {status: 200});
        }
        if (url === resource + '/models') {
            assert.match(args.headers.Authorization, /^Bearer fixture-(initial|renewed)-access$/);
            return Response.json({models:[{slug:'gpt-6.1-terra', visibility:'list', display_name:'GPT from account'},
                {slug:'hidden-fixture', visibility:'hide', display_name:'Hidden'}]});
        }
        assert.fail('Unexpected authorization network request');
    };
    const localFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (url, args) => {
        if (url !== resource + '/responses') return localFetch(url, args);
        inferenceCalls++;
        assert.match(args.headers.Authorization, /^Bearer fixture-(initial|renewed)-access$/);
        const body = JSON.parse(args.body);
        assert.equal(body.model, 'gpt-6.1-terra');
        assert.equal(body.store, false);
        assert.equal(body.stream, true);
        assert.equal(body.max_output_tokens, undefined);
        assert(body.input.every(item => item.role !== 'system'));
        const event = (type, response) => new Response('data: ' + JSON.stringify({type,response}) + '\n\n', {headers:{'Content-Type':'text/event-stream'}});
        if (exhaustQuota) return event('response.failed', {error:{code:'subscription_sharing_usage_limit_exceeded'}});
        let output;
        if (body.tools) {
            const [workspace] = body.tools;
            assert.equal(workspace.type, 'namespace');
            assert.equal(workspace.name, 'nexo');
            assert(workspace.tools.some(tool => tool.name === 'list_workspace'));
            sawToolOutput = body.input.some(item => item.type === 'function_call_output' && item.call_id === 'call_fixture');
            output = sawToolOutput ? [{type:'message',role:'assistant',content:[{type:'output_text',text:'已查看工作区。'}]}]
                : [{type:'function_call',call_id:'call_fixture',namespace:'nexo',name:'list_workspace',arguments:'{}'}];
        } else {
            assert.equal(body.text.format.type, 'json_object');
            output = [{type:'message',role:'assistant',content:[{type:'output_text',text:'{"connected":true}'}]}];
        }
        return event('response.completed', {status:'completed', output, usage:{input_tokens:10,output_tokens:4,total_tokens:14}});
    });

    const studio = createStudio({projectRoot:root, dataRoot, emit:()=>{}, dialog:async()=>({canceled:true}), openPath:async()=>{},
        openExternal:async url => {opened = new URL(url); return true;}, chatGPTAccount:{transport, now:()=>now}});
    t.after(async () => {await studio.close(); await fs.rm(dataRoot,{recursive:true,force:true});});
    const h = studio.handlers;
    await studio.initialize();
    await h.settingsSave({networkMode:'offline'});
    await assert.rejects(h.chatGPTLogin({}), /联网/);
    await h.settingsSave({networkMode:'cloud'});
    await h.chatGPTLogin({});
    assert.equal(opened.origin, issuer);
    assert.equal(opened.searchParams.get('client_id'), 'dynamic_agent_client');
    assert.equal(opened.searchParams.get('agent_name_hint'), 'Nexo');
    assert.equal(opened.searchParams.has('id_token_hint'),false);
    assert(opened.searchParams.get('scope').split(' ').includes(scope));
    const host = opened.searchParams.get('ext_agent_host_id');
    assert.match(host, /^urn:uuid:/);
    async function callback(overrides = {}) {
        const redirect = new URL(opened.searchParams.get('redirect_uri'));
        assert.equal(redirect.hostname, '127.0.0.1');
        redirect.search = new URLSearchParams({code:'fixture-code',client_id:clientID,state:opened.searchParams.get('state'),...overrides});
        return new Promise((resolve,reject) => {
            const request = http.get(redirect, {agent:false, signal:AbortSignal.timeout(5000)}, response => {
                response.resume();
                response.on('end', () => resolve({status:response.statusCode}));
            });
            request.on('error',reject);
        });
    }
    async function expectCallback(status, overrides) {
        const reply = await callback(overrides);
        assert.equal(reply.status, status, (await h.settingsGet()).chatGPT.notice);
    }
    async function settled() {
        for (let attempt=0;attempt<100;attempt++) {
            const info = await h.settingsGet();
            if (!info.chatGPT.waiting) return info;
            await wait(15);
        }
        assert.fail('ChatGPT login not settled');
    }
    await expectCallback(400,{state:'wrong-state'});
    assert.equal(authExchanges,0);
    await expectCallback(200);
    const firstIdentityHint=signedToken();
    const info = await settled(), id = info.chatGPT.activeID;
    assert(info.chatGPT.accounts[0].signedIn);
    assert.equal(info.chatGPT.accounts[0].connected,false);
    await assert.rejects(h.settingsSave({model}), /可用模型/);

    subject = 'another-account';
    grantPlan = true;
    await h.chatGPTLogin({id,consent:true});
    assert.equal(opened.searchParams.get('client_id'),clientID);
    assert.equal(opened.searchParams.get('ext_agent_host_id'),host);
    assert.equal(opened.searchParams.get('prompt'),'consent');
    assert.equal(opened.searchParams.get('id_token_hint'),firstIdentityHint);
    assert(!require('../../app/runtime/secrets.cjs').redact(opened.href).includes(firstIdentityHint));
    assert(!JSON.stringify(info).includes(firstIdentityHint));
    await expectCallback(400);
    assert.equal((await settled()).chatGPT.accounts[0].connected,false);
    subject = 'fake-signed-account';
    await h.chatGPTLogin({id,consent:true});
    await expectCallback(200);
    const ready = await settled();
    assert.equal(ready.chatGPT.activeID,id);
    assert.equal(ready.model,'deepseek-flash');
    assert.equal(ready.modelOptions.models.find(entry=>entry.id===model).title,'GPT from account');
    assert.equal(ready.modelOptions.models.some(entry=>entry.id.includes('hidden-fixture')),false);
    assert(!JSON.stringify(ready).includes('fixture-initial-access'));
    const saved = await h.settingsSave({model});
    assert.equal(saved.hasApiKey,true);
    const credentials = path.join(dataRoot,'credentials-chatgpt.json');
    if (windows) {
        await assert.rejects(fs.stat(credentials), {code:'ENOENT'});
        const stored = await fs.readFile(credentials + '.dpapi');
        assert(!stored.includes('fixture-initial-access') && !stored.includes('fixture-initial-refresh'));
        assert.equal(windows.create(credentials).get().activeID, id);
    } else {
        assert.equal((await fs.stat(credentials)).mode & 0o777,0o600);
    }

    now += 3590000;
    assert.deepEqual(await h.settingsTest(),{connected:true});
    assert.equal(refreshes,1);
    const chat = await h.createSession();
    const result = await h.chat({id:chat.id,text:'请查看这个工作区。'});
    assert.equal(result.agentRun.status,'completed');
    assert(sawToolOutput);
    assert.equal((await h.settingsGet()).usage.byChannel.chatgpt.requests,3);
    assert.equal(inferenceCalls,3);

    exhaustQuota = true;
    await assert.rejects(h.settingsTest(),{code:'subscription_sharing_usage_limit_exceeded'});
    assert((await h.settingsGet()).chatGPT.limited);
    await assert.rejects(h.settingsTest(),{code:'subscription_sharing_usage_limit_exceeded'});
    assert.equal(inferenceCalls,4);
    await h.chatGPTModels({});
    exhaustQuota = false;
    assert.deepEqual(await h.settingsTest(),{connected:true});
    const signedOut = await h.chatGPTLogout({id});
    assert.equal(revoked,'fixture-renewed-refresh');
    assert.equal(signedOut.hasApiKey,false);
    assert.equal(signedOut.model,model);
    await assert.rejects(h.settingsTest(), /连接 ChatGPT/);
    assert.equal(inferenceCalls,5);
    await h.chatGPTLogin({id});
    assert.equal(opened.searchParams.get('client_id'),clientID);
    assert.equal(opened.searchParams.has('id_token_hint'),false);
    await h.chatGPTCancel({});
});

test('plan streaming tolerates a missing media type, without retry or JSON fallback', async t => {
    const {callDeepSeek, setUsageReporter} = require('../../app/models/services.cjs');
    const usage = [];
    setUsageReporter(entry => usage.push(entry));
    t.after(() => setUsageReporter(null));
    const key = {provider:'chatgpt', billingChannel:'chatgpt', chatGPTToken:async ()=>'fixture-access'};
    const done = {type:'response.completed', response:{status:'completed', output:[
        {type:'message',content:[{type:'output_text',text:'完成'}]}
    ],usage:{input_tokens:4,output_tokens:2,total_tokens:6}}};
    const packet = event => 'data: ' + JSON.stringify(event) + '\r\n\r\n';
    const payload = packet({type:'response.output_text.delta',delta:'完成'}) + packet(done);
    let calls=0, reply, text='';
    t.mock.method(globalThis,'fetch',async (url, args)=>{
        calls++;
        assert.equal(url,resource+'/responses');
        assert.equal(JSON.parse(args.body).stream,true);
        return reply;
    });
    const send = options => callDeepSeek(key,model,{messages:[{role:'user',content:'fixture'}]},undefined,options);
    for (const stream of [false,true]) {
        const bytes = Buffer.from(payload);
        reply = new Response(new ReadableStream({start(out){
            for(let i=0;i<bytes.length;i+=3) out.enqueue(bytes.subarray(i,i+3));
            out.close();
        }}));
        assert.equal(reply.headers.get('content-type'),null);
        const result=await send(stream ? {onText:part=>{text+=part}} : undefined);
        assert.equal(result.choices[0].message.content,'完成');
        assert.equal(result.usage.total_tokens,6);
    }
    assert.equal(text,'完成');
    assert.equal(calls,2);
    const invalid = [
        new Response(Buffer.from('<html>not a response</html>')),
        new Response(Buffer.from(JSON.stringify(done.response))),
        new Response(Buffer.from(packet({type:'response.output_text.delta',delta:'partial'}))),
        new Response(Buffer.from(packet({...done,type:'response.incomplete'}))),
        new Response(Buffer.from('data: {broken\n\n')),
        new Response(payload,{headers:{'Content-Type':'application/json'}}),
        new Response(null)
    ];
    for(const response of invalid){
        reply=response;
        await assert.rejects(send(),{code:'CHATGPT_INVALID_STREAM'});
    }
    reply=new Response(Buffer.from(packet({type:'response.failed',response:{error:{code:'subscription_sharing_usage_limit_exceeded'}}})));
    await assert.rejects(send(),{code:'subscription_sharing_usage_limit_exceeded'});
    reply=new Response(Buffer.from(packet({error:{code:'subscription_sharing_usage_limit_exceeded'}})));
    await assert.rejects(send(),{code:'subscription_sharing_usage_limit_exceeded'});
    assert.equal(usage.length,2);
    reply=new Response(Buffer.from(packet({type:'response.incomplete',response:{
        ...done.response,status:'incomplete',output:[{type:'function_call',name:'preview',call_id:'test-call',arguments:'{'}]
    }})));
    await assert.rejects(callDeepSeek(key,model,{messages:[{role:'user',content:'fixture'}],
        tools:[{type:'function',function:{name:'preview',parameters:{type:'object',properties:{}}}}]}),
        {code:'MODEL_INCOMPLETE',finishReason:'length'});
    assert.equal(calls,5+invalid.length);
    assert.equal(usage.length,3);
});
