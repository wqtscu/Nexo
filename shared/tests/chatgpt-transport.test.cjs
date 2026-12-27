'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {callDeepSeek, setUsageReporter} = require('../../app/models/services.cjs');
const {resource} = require('../../app/models/chatgpt-plan.cjs');
const {isConnectionFailure} = require('../../app/models/chatgpt-transport.cjs');
const model = 'chatgpt:gpt-6.2-sol';
const failure = cause => new TypeError('private transport detail', {cause});
const packet = data => Buffer.from('data: ' + JSON.stringify(data) + '\n\n');
const completed = () => new Response(packet({type:'response.completed', response:{status:'completed',
    output:[{type:'message',content:[{type:'output_text',text:'done'}]}],
    usage:{input_tokens:4,output_tokens:1,total_tokens:5}}}));

function fixture(t, send) {
    const attempts = [], retries = [], errors = [], usage = [];
    let acquisitions = 0;
    const key = {provider:'chatgpt',billingChannel:'chatgpt',language:'zh-Hans',
        chatGPTToken:async () => {acquisitions++; return 'fixture-access';},
        onPlanError:error => errors.push(error)};
    t.mock.method(globalThis,'fetch',async (url, options) => {
        attempts.push({url,...options});
        return send(attempts.length);
    });
    setUsageReporter(row => usage.push(row));
    t.after(() => setUsageReporter(null));
    return {attempts,retries,errors,usage,key,get acquisitions(){return acquisitions;},
        invoke:(options={},signal) => callDeepSeek(key,model,{messages:[{role:'user',content:'fixture'}]},
            signal,{onRetry:event => retries.push(event),...options})};
}

test('ChatGPT retries a failed connection once with the original account, model, data and deadline', async t => {
    const checks = [];
    const f = fixture(t,n => {
        if (n === 1) throw failure({code:'ETIMEDOUT',syscall:'connect'});
        return completed();
    });
    f.key.checkChatGPTRetry = token => checks.push(token);
    const result = await f.invoke({beforeRetry:async () => checks.push('evidence')});
    assert.equal(result.choices[0].message.content,'done');
    assert.equal(f.acquisitions,1);
    assert.deepEqual(checks,['evidence','fixture-access']);
    assert.equal(f.attempts.length,2);
    const [first,second] = f.attempts;
    assert.equal(first.url,resource+'/responses');
    assert.equal(JSON.parse(first.body).model,'gpt-6.2-sol');
    assert.equal(first.body,second.body);
    assert.equal(first.signal,second.signal);
    assert.equal(first.headers,second.headers);
    assert.equal(first.url,second.url);
    assert.deepEqual(f.retries,[{attempt:2,maxAttempts:2,status:null,delayMs:500}]);
    assert.equal(f.usage.length,1);
    assert.deepEqual(f.errors,[]);
});

test('all addresses failed before connecting, but a second DNS failure ends the request',async t => {
    const f = fixture(t,n => {
        if(n===1)throw failure(new AggregateError([{code:'UND_ERR_CONNECT_TIMEOUT'},{code:'EAI_AGAIN'}]));
        throw failure({code:'EAI_AGAIN',syscall:'getaddrinfo'});
    });
    await assert.rejects(f.invoke(),e=>e.code==='NETWORK_ERROR'&&isConnectionFailure(e));
    assert.equal(f.attempts.length,2);
    assert.equal(f.retries.length,1);
    assert.deepEqual(f.errors,[]);
    assert.deepEqual(f.usage,[]);
});

test('nested causes cannot grant a retry or excuse a missing proposal',async t => {
    let reason;
    const f = fixture(t,() => {throw reason;});
    const tls = {code:'ERR_TLS_CERT_ALTNAME_INVALID'};
    const dns = {code:'EAI_AGAIN'};
    const timeout = {code:'UND_ERR_CONNECT_TIMEOUT',cause:tls};
    const cases = [
        timeout, failure(timeout),
        failure(new AggregateError([{code:'ECONNREFUSED',syscall:'connect',cause:tls},dns])),
        failure(new AggregateError([dns,{...dns,cause:{name:'AbortError'}}])),
        new AggregateError([dns], 'private', {cause:{code:'ECONNRESET'}}),
        failure(Object.assign(new AggregateError([dns]),tls)),
        failure(new AggregateError([new AggregateError([dns,{name:'AbortError'}])]))
    ];
    for (const problem of cases) {
        reason = problem;
        const before = f.attempts.length;
        await assert.rejects(f.invoke(),e=>!!e.code&&!isConnectionFailure(e));
        assert.equal(f.attempts.length,before+1);
    }
    assert.deepEqual(f.retries,[]);
});

test('only a genuine connection rejection can excuse a missing optional proposal',async t => {
    let reason;
    const f = fixture(t,() => {throw reason;});
    for (const code of ['ECONNRESET','EPIPE','UND_ERR_SOCKET']) {
        reason = failure({code});
        await assert.rejects(f.invoke(),e => {
            assert(isConnectionFailure(e));
            assert(!isConnectionFailure(Object.assign(Error(e.message),e)));
            assert(!isConnectionFailure(reason));
            return e.code==='NETWORK_ERROR';
        });
    }
    for (const cause of [{code:'CERT_HAS_EXPIRED'}, {code:'UND_ERR_HEADERS_TIMEOUT'},
        {code:'ECONNRESET',cause:{code:'ERR_TLS_CERT_ALTNAME_INVALID'}},
        new AggregateError([{code:'ECONNRESET'}, {code:'EAI_AGAIN'}]), Error('ECONNRESET')]) {
        reason = failure(cause);
        await assert.rejects(f.invoke(),e=>!!e.code&&!isConnectionFailure(e));
    }
    assert.equal(f.attempts.length,8);
    assert.deepEqual(f.retries,[]);
});

test('resets, TLS, ambiguous waits, mixed causes and permanent DNS errors never replay or affect account status',async t => {
    let reason;
    const f = fixture(t,() => {throw reason;});
    const cases = [
        [failure({code:'ECONNRESET'}),/连接中断/],
        [Object.assign(Error('private'),{code:'ECONNRESET',cause:{code:'EAI_AGAIN'}}),/连接中断/],
        [failure({code:'ERR_TLS_CERT_ALTNAME_INVALID'}),/安全连接/],
        [failure({code:'CERT_HAS_EXPIRED'}),/安全连接/],
        [failure({code:'UND_ERR_SOCKET'}),/连接中断/],
        [failure({code:'ETIMEDOUT',syscall:'read'}),/超时/,'REQUEST_TIMEOUT'],
        [failure({code:'UND_ERR_HEADERS_TIMEOUT'}),/超时/,'REQUEST_TIMEOUT'],
        [failure({code:'ENOTFOUND'}),/网络/],
        [failure(new AggregateError([{code:'EAI_AGAIN'},{code:'EPIPE'}])),/网络/],
        [new Error('private ETIMEDOUT connect'),/网络/]
    ];
    for (const [problem,pattern,code='NETWORK_ERROR'] of cases) {
        reason=problem;
        await assert.rejects(f.invoke(),e => e.code===code && pattern.test(e.message) && !e.cause &&
            !/private|登录|用量|额度/.test(e.message));
    }
    assert.equal(f.attempts.length,cases.length);
    assert.deepEqual(f.retries,[]);
    assert.deepEqual(f.errors,[]);
});

test('even a connect-like error after SSE delivery cannot repeat partial text or become an account notice',async t => {
    let error;
    const f = fixture(t,() => ({ok:true,headers:new Headers(),body:(async function*(){
        yield packet({type:'response.output_text.delta',delta:'partial'});
        throw error;
    })()}));
    const text=[];
    for (const code of ['ECONNRESET','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT']) {
        error=Object.assign(Error('private detail'),{code});
        await assert.rejects(f.invoke({onText:s=>text.push(s)}),e =>
            e.code===(code==='UND_ERR_CONNECT_TIMEOUT'?'REQUEST_TIMEOUT':'NETWORK_ERROR') && !e.message.includes('private') &&
                !isConnectionFailure(e));
    }
    assert.deepEqual(text,['partial','partial','partial']);
    assert.equal(f.attempts.length,3);
    assert.deepEqual(f.retries,[]);
    assert.deepEqual(f.errors,[]);
    assert.deepEqual(f.usage,[]);
});

test('HTTP authorization, quota and service errors stay on the plan path without replay',async t => {
    let reply;
    const f = fixture(t,() => reply);
    for (const [status,code] of [[401,'subscription_sharing_invalid_user'],[403,'CHATGPT_HTTP_ERROR'],
        [429,'subscription_sharing_usage_limit_exceeded'],[503,'CHATGPT_HTTP_ERROR']]) {
        reply=Response.json({error:{code,message:'private'}},{status});
        await assert.rejects(f.invoke(),e=>e.code===code&&e.status===status&&!isConnectionFailure(e));
        assert.equal(f.errors.at(-1).code,code);
    }
    assert.equal(f.errors.length,4);
    assert.equal(f.attempts.length,4);
    assert.deepEqual(f.retries,[]);
});

test('cancellation and timeout interrupt the wait, with no second attempt or sensitive reason',async t => {
    const f = fixture(t,() => {throw failure({code:'EAI_AGAIN'});});
    for (const [name,code] of [['AbortError','REQUEST_CANCELLED'],['TimeoutError','REQUEST_TIMEOUT']]) {
        const c = new AbortController();
        await assert.rejects(f.invoke({onRetry:()=>c.abort(new DOMException('private',name))},c.signal),
            e=>e.name===name && e.code===code && !e.message.includes('private') && !isConnectionFailure(e));
    }
    assert.equal(f.attempts.length,2);
    assert.deepEqual(f.errors,[]);
});

test('withdrawing evidence or changing the signed-in account blocks the second send',async t => {
    const f = fixture(t,() => {throw failure({code:'UND_ERR_CONNECT_TIMEOUT'});});
    await assert.rejects(f.invoke({beforeRetry:async()=>{throw Error('access withdrawn');}}),/access withdrawn/);
    f.key.checkChatGPTRetry = () => false;
    await assert.rejects(f.invoke(),/授权已变化/);
    assert.equal(f.attempts.length,2);
    assert.equal(f.acquisitions,2);
});

test('the connection notice follows the selected language, with no private network details',async t => {
    const f = fixture(t,() => {throw failure({code:'ECONNRESET'});});
    for (const [language,pattern] of [['zh-Hans',/连接中断/],['zh-Hant',/連線中斷/],['en',/disconnected/],['ja',/接続が切れ/],['ko',/연결이 끊/]]) {
        f.key.language=language;
        await assert.rejects(f.invoke(),e=>e.code==='NETWORK_ERROR' && pattern.test(e.message));
    }
    assert.equal(f.attempts.length,5);
});

test('pending or rejected cleanup cannot block plan results or overwrite errors and usage',async t => {
    const usage = {input_tokens:4,output_tokens:1,total_tokens:5};
    let reply;
    const f = fixture(t,() => reply);
    for (const status of ['completed','failed','wrong-mime']) for (const reject of [false,true]) {
        const cleanup = Promise.withResolvers();
        const previous = f.usage.length;
        let cancelled = 0;
        const body = new ReadableStream({
            start(c) {
                const response = {status,output:[],usage};
                if (status==='failed') response.error = {code:'server_error'};
                c.enqueue(packet({type:'response.'+status,response}));
                c.enqueue(Buffer.alloc(16*1024));
            },
            cancel() {cancelled++;return reject?Promise.reject(Error('cleanup')):cleanup.promise;}
        });
        reply = new Response(body,{headers:{'Content-Type':status==='wrong-mime'?'text/html':'text/event-stream'}});
        const task = Promise.race([f.invoke(),new Promise(resolve=>setImmediate(resolve))]);
        try {
            if (status==='completed') assert.equal((await task)?.choices[0].finish_reason,'stop');
            else await assert.rejects(task,{code:status==='failed'?'CHATGPT_HTTP_ERROR':'CHATGPT_INVALID_STREAM'});
            assert.equal(cancelled,1);
            assert.deepEqual(f.usage.slice(previous).map(u=>u.total),status==='wrong-mime'?[]:[5]);
        } finally {cleanup.resolve();}
    }
    assert.equal(f.attempts.length,6);
    assert.deepEqual(f.retries,[]);
});

test('cancelling from a delta suppresses later events in the same chunk',async t => {
    const stop = new AbortController(), text = [];
    const deltas = ['first','second'].map(delta=>packet({type:'response.output_text.delta',delta}));
    const f = fixture(t,()=>new Response(Buffer.concat(deltas)));
    await assert.rejects(f.invoke({onText:s=>{text.push(s);stop.abort();}},stop.signal),{code:'REQUEST_CANCELLED'});
    assert.deepEqual(text,['first']);
    assert.equal(f.attempts.length,1);
    assert.deepEqual(f.usage,[]);
});

test('cancellation during metering keeps one receipt but never delivers the tool',async t => {
    const stop = new AbortController();
    const f = fixture(t,()=>new Response(packet({type:'response.completed',response:{status:'completed',
        output:[{type:'function_call',call_id:'a',name:'tool',arguments:'{}'}],
        usage:{input_tokens:4,output_tokens:1,total_tokens:5}}})));
    setUsageReporter(async row=>{f.usage.push(row);await Promise.resolve();stop.abort();});
    const body = {messages:[{role:'user',content:'fixture'}],tools:[{type:'function',function:{name:'tool'}}]};
    await assert.rejects(callDeepSeek(f.key,model,body,stop.signal),{code:'REQUEST_CANCELLED'});
    assert.deepEqual(f.usage.map(u=>u.total),[5]);
    assert.equal(f.attempts.length,1);
});

test('a failure receipt buffered with a cancelled delta is still counted once',async t => {
    const stop = new AbortController();
    const first = packet({type:'response.output_text.delta',delta:'first'});
    const failed = packet({type:'response.failed',response:{status:'failed',error:{code:'server_error'},
        usage:{input_tokens:4,output_tokens:1,total_tokens:5}}});
    const f = fixture(t,()=>new Response(Buffer.concat([first,failed,failed])));
    await assert.rejects(f.invoke({onText:()=>stop.abort()},stop.signal),{code:'REQUEST_CANCELLED'});
    assert.deepEqual(f.usage.map(u=>u.total),[5]);
    assert.equal(f.attempts.length,1);
});
