'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {compactBody,withCompactRequest} = require('../../app/agent/compact-request.cjs');
const {createNativeNext} = require('../../app/agent/native-agent.cjs');
const {estimate} = require('../../app/agent/agent-context.cjs');

const field = 'unchanged_from_initial_workspace';
const large = {notes:'synthetic observations '.repeat(80)};
const op = (id='w',name='list_workspace') => ({id,type:'function',function:{name,arguments:'{}'}});
const request = (initial={experiment:large}, result=initial) => ({messages:[
    {role:'user',content:JSON.stringify({workspace:initial})},
    {role:'assistant',tool_calls:[op()]},
    {role:'tool',tool_call_id:'w',content:JSON.stringify(result)}
]});

test('the actual native agent sends one copy of frozen notes, not a second copy on list_workspace', async()=>{
    const records = Array.from({length:8},(_,i)=>({
        id:'record-'+i, title:'模拟实验 '+i, revision:i+1,
        notes:Array.from({length:36},(_,k)=>'试样 '+i+'，序号 '+k+'，读数 '+(12.5+i+k/10).toFixed(1)+'；检查温湿度和标定值。').join('\n')
    }));
    const workspace = {
        permissions:{mode:'workspace',originalFiles:'read-only',codeNetwork:false},
        figures:[],folders:[{id:'folder-1',name:'合成数据'}],
        datasets:[{id:'dataset-1',title:'质量与强度',kind:'table',columns:['x','y']}],
        database_context:{project:{id:'project-1',name:'演示项目'},records},
        research_evidence:{projectId:'project-1',records:records.map(({id,revision})=>({id,revision}))}
    };
    const snapshot = structuredClone(workspace);
    const original = [], sent = [];
    const transport = withCompactRequest(async(key,model,body)=>{
        sent.push(body);
        return {choices:[sent.length===1?
            {finish_reason:'tool_calls',message:{content:null,tool_calls:[op()]}}:
            {finish_reason:'stop',message:{content:'已检查记录。'}}]};
    });
    const next = createNativeNext({
        model:'deepseek-flash',instruction:'请结合实验记录检查这份数据。',initialContext:workspace,
        reasoning:b=>b, request:async(body,signal)=>{
            original.push(body);
            return transport({},body.model,body,signal);
        }
    });
    const command = await next({remaining:4,history:[]});
    assert.equal(command.tool,'list_workspace');
    const answer = await next({remaining:3,history:[{command,result:workspace}]});
    assert.equal(answer.message,'已检查记录。');
    assert.deepEqual(workspace,snapshot);
    assert.equal(sent.length,2);
    assert.equal(sent[0],original[0]);
    const before = original[1], after = sent[1];
    assert.equal(after.tools,before.tools);
    assert.equal(after.tool_choice,before.tool_choice);
    assert.deepEqual(after.messages.slice(0,-1),before.messages.slice(0,-1));
    assert.equal(after.messages.at(-1).tool_call_id,'w');
    assert.deepEqual(JSON.parse(before.messages.at(-1).content),snapshot);
    const {database_context,...live}=snapshot;
    assert.deepEqual(JSON.parse(after.messages[1].content).workspace.database_context,database_context);
    assert.deepEqual(JSON.parse(after.messages.at(-1).content),{...live,[field]:['database_context']});
    assert.equal(compactBody(after),after);
    assert(estimate(before)-estimate(after)>5000);
});

test('only identical, large, allowlisted fields are referenced; changed and live state stays inline',()=>{
    const initial={experiment:large,database_context:large,database_workbook_labels:[large],
        plot_guidance:large,permissions:large,folders:[large],figures:[large],datasets:[large],
        research_evidence:large,record_context:large,active_figure_id:'f1',current_dataset_id:'d1'};
    const changed={...initial,database_context:{...large,revision:2},current_dataset_id:'d2'};
    const body=request(initial,changed);
    const result=JSON.parse(compactBody(body).messages.at(-1).content);
    assert.deepEqual(result[field],['database_workbook_labels','experiment','plot_guidance']);
    for(const key of result[field]){
        assert(!Object.hasOwn(result,key));
        result[key]=initial[key];
    }
    delete result[field];
    assert.deepEqual(result,changed);
    const reordered=request({experiment:{revision:1,...large}},{experiment:{...large,revision:1}});
    assert.equal(compactBody(reordered),reordered);
});

test('error, image, truncated, unknown, small and conflicting payloads are untouched',()=>{
    for(const extra of [{error:'failed'},{complete:false},{ok:false},{truncated:true},{skipped:true},
        {image:'data:image/png;base64,AAAA'},{images:[]},{[field]:[]},{status:'failed'}]){
        const body=request({experiment:large},{experiment:large,...extra});
        assert.equal(compactBody(body),body);
    }
    const empty=request({}, {experiment:large});
    const tiny=request({experiment:{notes:'short'}});
    const unmatched=request({experiment:large},{experiment:{...large,revision:3}});
    for (const body of [empty,tiny,unmatched,null,{}, {messages:[]}]) assert.equal(compactBody(body),body);
    for(const value of [null,'{invalid','[]',[],[{type:'image_url'}],'{"workspace":null}','{"workspace":[]}']){
        for(const index of [0,2]){
            const body=request();
            body.messages[index].content=value;
            assert.equal(compactBody(body),body);
        }
    }
    const later=request();
    later.messages.unshift({role:'user',content:'do not use later user messages as a source'});
    assert.equal(compactBody(later),later);
});

test('only paired list_workspace results are reduced; preserve mixed call order and opaque metadata',()=>{
    const body=request();
    const [,assistant,reply]=body.messages;
    assistant.tool_calls.unshift(op('a','inspect_data'));
    assistant.providerItems=[{type:'function_call',call_id:'a'}];
    assistant.reasoning_content='transport-only';
    const sibling={...reply,tool_call_id:'a'};
    body.messages.splice(2,0,sibling);
    const reduced=compactBody(body);
    assert.deepEqual(reduced.messages.map(m=>m.tool_call_id),[undefined,undefined,'a','w']);
    assert.equal(reduced.messages[1],assistant);
    assert.equal(reduced.messages[2],sibling);
    assert.notEqual(reduced.messages[3],reply);
    for(const mutate of [
        b=>b.messages[1].tool_calls=[op('w','inspect_data')],
        b=>b.messages[2].tool_call_id='other',
        b=>b.messages[1].tool_calls.push(op()),
        b=>b.messages.push(b.messages[2]),
        b=>b.messages.reverse(),
        b=>b.messages.splice(1,1)
    ]){
        const malformed=request();
        mutate(malformed);
        assert.equal(compactBody(malformed),malformed);
    }
});

test('same transport, signal, options, retry callbacks, return identity, usage and failure behavior',async()=>{
    const key={}, signal=new AbortController().signal, body=request(), original=structuredClone(body);
    const activity=[],context={},extra={};
    const options={beforeRetry:()=>activity.push('check'),onRetry:()=>activity.push('retry'),onText:t=>activity.push(t)};
    const reply=Promise.resolve({usage:{prompt_tokens:84,completion_tokens:17}});
    const send=withCompactRequest(function (k,model,sent,s,opts,tail){
        assert.equal(this,context);
        assert.equal(k,key);
        assert.equal(model,'model');
        assert.notEqual(sent,body);
        assert.equal(s,signal);
        assert.equal(opts,options);
        assert.equal(tail,extra);
        opts.onRetry();
        opts.beforeRetry();
        opts.onText('stream');
        return reply;
    });
    assert.equal(send.call(context,key,'model',body,signal,options,extra),reply);
    assert.deepEqual(activity,['retry','check','stream']);
    assert.deepEqual(body,original);
    const error=Error('cancelled');
    await assert.rejects(withCompactRequest(async()=>{throw error;})(key,'model',body),e=>e===error);
});
