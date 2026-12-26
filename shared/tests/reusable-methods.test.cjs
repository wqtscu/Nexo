'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {root, build} = require('./test-paths.cjs');
const c = require('../../app/workflows/contract.cjs');
const presentation = require('../../app/workflows/result-card.cjs');
const {createStudio} = require('../studio-core.cjs');
const onMac = {skip:process.platform !== 'darwin' || process.arch !== 'arm64'};
const handoff = process.env.NEXO_METHOD_EVIDENCE;

async function workspace(t, name) {
    const directory = await fs.mkdtemp(path.join(build,name+'-'));
    const agentCatalog = path.join(directory,'catalog');
    require('../../scripts/build-official-agents.cjs').build(agentCatalog);
    const start = async () => {
        const studio = createStudio({projectRoot:root,dataRoot:directory,agentCatalog,emit(){},
            dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{throw Error('Unexpected external request');}});
        await studio.initialize();
        return studio;
    };
    let studio = await start();
    t.after(async()=>{await studio.close(); await fs.rm(directory,{recursive:true,force:true});});
    return {directory,get h(){return studio.handlers;}, async reopen(){await studio.close(); studio=await start();}};
}

function origin(session) {
    const message=session.messages.at(-1);
    assert.ok(message.marketResult,message.text);
    return {id:session.id,messageId:message.id};
}
function full(h,request) {
    return JSON.parse(Buffer.from(h.marketReadResultExport(request).base64,'base64'));
}
async function publish(h,draft) {
    const tested=await h.marketTestDraft({id:draft.id});
    assert.equal(tested.successRate,1,JSON.stringify(tested.cases));
    const result=await h.marketPublishDraft({id:draft.id,revision:draft.revision,agentCategory:'研究方法'});
    return result.installedAgent.ref;
}
async function importAgent(h,file) {
    const {item}=await h.marketInspectFile({path:file});
    await h.marketInstall({path:file,ref:item.ref});
    return item;
}
const fileValue=(name,contents)=>({name,base64:Buffer.from(contents).toString('base64')});
const from=from=>({from});
const port=(schema,binding)=>({schema,bind:from(binding)});
const field=(label,port,path,extra={})=>({label,port,path,...extra});

test('the empty chat runs and cites its actual CSV and PDF, then produces a tested method with a fixed page',onMac,async t=>{
    const a=await workspace(t,'comparison-method'), h=a.h;
    const session=await h.marketStartComparisonExample(), request=origin(session);
    const card=h.marketResultPreview(request).resultCard;
    assert.equal(card.fields.find(f=>f.label==='实验保持率').value,80);
    assert.equal(card.fields.find(f=>f.label==='论文保持率').value,90);
    assert.ok(card.fields.find(f=>f.label.startsWith('条件差异')).value.includes('4.3 / 4.5'));
    const csv=await h.marketInputEvidence({...request,port:'file'}), pdf=await h.marketInputEvidence({...request,port:'paper'});
    assert.deepEqual(csv.rows,[2,3,4,5]);
    assert.match(Buffer.from(csv.base64,'base64').toString().split('\n')[4],/discharge,1,recorded,8,/);
    assert.equal(pdf.page,1);
    assert.deepEqual(Buffer.from(pdf.base64,'base64'),await fs.readFile(path.join(root,'resources/samples/cycling-comparison-paper.pdf')));
    const parameters=await h.marketInputEvidence({...request,port:'experiment'});
    const input=JSON.parse(parameters.text);
    assert.equal(parameters.name,'实验条件');
    assert.deepEqual(parameters.fields.find(f=>f.key==='upper_v'),{key:'upper_v',label:'截止电压上限',unit:'V'});
    assert.equal(input.upper_v,4.3);
    assert.equal(c.digest(input),parameters.sha256);
    assert.deepEqual(parameters.fields.map(f=>f.key).sort(),Object.keys(input).sort());
    const options=h.marketMethodPreview(request);
    assert.equal(options.steps.length,1);
    assert.ok(options.steps[0].trace.length>=3);
    assert.equal(options.inputs.find(i=>i.key==='paper_page').value,1);
    assert.ok(!Object.hasOwn(options.inputs.find(i=>i.key==='experiment'),'value'));
    const create={...request,requestId:randomUUID(),identifier:'example/cycling-comparison',title:'循环条件复核',fixedInputs:['paper_page']};
    await assert.rejects(h.marketCreateMethod({...create,fixedInputs:['file']}),/标量/);
    const draft=await h.marketCreateMethod(create);
    assert.equal((await h.marketCreateMethod(create)).id,draft.id);
    assert.deepEqual(draft.workflow.nodes[0].use,options.steps[0].ref);
    assert.equal(draft.workflow.nodes[0].bind.paper_page.value,1);
    assert.equal(draft.workflow.resultCard.sources.find(s=>s.input==='paper').page,1);
    const reusable=await publish(h,draft);
    const rerun=await h.marketStart({ref:reusable});
    const sample=require('../../scripts/build-official-workflows.cjs').comparison.examples[0].inputs;
    const raw=Buffer.from(csv.base64,'base64').toString().replace('discharge,1,recorded,8,','discharge,1,recorded,7,');
    const changed=path.join(a.directory,'second-batch.csv');
    await fs.writeFile(changed,raw);
    const compare=async (experiment,cycle=2)=>{
        const result=await h.marketRun({id:rerun.id,inputs:{cell_id:'S1',target_cycle:cycle,experiment},
            files:{file:changed,paper:path.join(root,'resources/samples/cycling-comparison-paper.pdf')}});
        return {request:origin(result),outputs:full(h,origin(result))};
    };
    const same=await compare({...sample.experiment,upper_v:4.5});
    assert.equal(same.outputs.comparison.verdict,'已列条件一致');
    assert.equal(same.outputs.comparison.lab_retention,70);
    assert.equal(JSON.parse((await h.marketInputEvidence({...same.request,port:'experiment'})).text).upper_v,4.5);
    assert.equal((await h.marketInputEvidence({...same.request,port:'file'})).sha256,c.sha256(Buffer.from(raw)));
    const incomplete=await compare({...sample.experiment,upper_v:4.5,mass_basis:''});
    assert.match(incomplete.outputs.comparison.missing,/Mass basis/);
    assert.equal(incomplete.outputs.comparison.verdict,'依据不足，需核对原件');
    const absentCycle=await compare({...sample.experiment,upper_v:4.5},8);
    assert.equal(absentCycle.outputs.comparison.lab_retention,null);
    assert.match(absentCycle.outputs.comparison.differences,/Comparison cycle/);
    const saved=await h.marketSaveResultToRecord({...request,newProjectName:'离线教学',newRecordName:'循环条件核对'});
    await a.reopen();
    const stored=await a.h.researchReadResult({project_id:saved.savedRecord.projectId,resourceId:saved.record.payload.agentResultIds[0]});
    assert.deepEqual(stored.analysis.workflowRun.resultCard,card);
    if (handoff) {
        await fs.mkdir(handoff,{recursive:true});
        await a.h.marketExport({ref:reusable,path:path.join(handoff,'cycling-comparison.nexoagent')});
    }
});

const fileSpec={type:'file',extensions:['csv']}, integer={type:'integer'};
const measured={type:'object',properties:{mean:{type:'number',unit:'mm'},valid:integer,missing:integer,warning:{type:'string'}}};
const inputs={file:fileSpec,digits:integer};
const calibration=fileValue('example.csv','flipper_length_mm\n180\nNA\n200\n');
const sampleResult={mean:190,valid:2,missing:1,warning:'存在缺失的测量值'};
const ecology={format:'nexo.workflow/1',id:'field/flipper-measurement',version:'1.0.0',task:'ecology/flipper-length',
    title:'企鹅鳍长汇总',description:'读取 flipper_length_mm 列，以毫米报告有效测量的算术平均值，并列出缺失的记录数。',
    inputs,outputs:{measure:port(measured,'read.measure')},nodes:[{id:'read',title:'筛选并计算鳍长',inputs,outputs:{measure:measured},
        bind:{file:from('inputs.file'),digits:from('inputs.digits')},python:{requires:[],source:[
            'import base64, csv, io, math',
            'def run(inputs):',
            "    rows = csv.DictReader(io.StringIO(base64.b64decode(inputs['file']['base64']).decode('utf-8-sig')))",
            "    if 'flipper_length_mm' not in (rows.fieldnames or []) or not 0 <= inputs['digits'] <= 6:",
            "        raise ValueError('需要毫米鳍长列及 0–6 位小数')",
            '    values, missing = [], 0',
            '    for row in rows:',
            "        text = (row['flipper_length_mm'] or '').strip()",
            "        if text.upper() in ('', 'NA'):",
            '            missing += 1',
            '            continue',
            '        value = float(text)',
            '        if not math.isfinite(value) or value <= 0:',
            "            raise ValueError('鳍长应为有限正数')",
            '        values.append(value)',
            '    if not values:',
            "        raise ValueError('没有可用的鳍长测量')",
            "    return {'measure': {'mean': round(sum(values)/len(values), inputs['digits']), 'valid': len(values),",
            "                        'missing': missing, 'warning': '存在缺失的测量值' if missing else ''}}",
        ].join('\n')}}],
    resultCard:{fields:[field('平均鳍长','measure',['mean']),field('有效记录','measure',['valid']),
        field('数据质量','measure',['warning'],{kind:'warning'})],note:'对表中个体等权计算，缺失的鳍长单独计数。',
        sources:[{input:'file',label:'原始观测表'}]},
    examples:[{id:'known_lengths',inputs:{file:calibration,digits:3},checks:[{port:'measure',equals:sampleResult}]}]};

test('a different workspace imports an independently authored ecology method, runs public field data and shares a verified extra step',onMac,async t=>{
    const author=await workspace(t,'method-author'), lab=await workspace(t,'method-recipient');
    const a=author.h,h=lab.h, destination=handoff || author.directory;
    await fs.mkdir(destination,{recursive:true});
    const observed=await fs.readFile(path.join(root,'resources/research/penguins.csv'),'utf8');
    const privateFile=path.join(author.directory,'only-for-this-session.csv');
    await fs.writeFile(privateFile,observed.split('\n').slice(0,6).join('\n'));
    const original=await publish(a,await a.marketSaveDraft({workflow:ecology}));
    const chat=await a.marketStart({ref:original});
    const request=origin(await a.marketRun({id:chat.id,inputs:{digits:3},files:{file:privateFile}}));
    const derived=await a.marketCreateMethod({...request,title:'企鹅鳍长复核',identifier:'field/flipper-method',requestId:randomUUID(),fixedInputs:['digits']});
    assert.deepEqual(Object.keys(derived.workflow.inputs),['file']);
    assert.deepEqual(derived.workflow.examples[0].inputs,{file:calibration});
    const exported=await publish(a,derived), share=path.join(destination,'flipper-length.nexoagent');
    await a.marketExport({ref:exported,path:share});
    const bytes=await fs.readFile(share,'utf8');
    for (const privateText of [privateFile,path.basename(privateFile),request.id,request.messageId]) assert.ok(!bytes.includes(privateText));
    const listing=await importAgent(h,share);
    assert.deepEqual(listing.ref,exported);
    const imported=await h.marketStart({ref:listing.ref});
    const verified=origin(await h.marketRun({id:imported.id,exampleId:imported.marketAgent.exampleId}));
    assert.deepEqual(full(h,verified).measure,sampleResult);
    const publications=path.join(destination,'penguins.csv');
    await fs.writeFile(publications,observed);
    const real=origin(await h.marketRun({id:imported.id,files:{file:publications}}));
    const result=full(h,real).measure;
    const lengths=observed.trimEnd().split(/\r?\n/).slice(1).map(line=>line.split(',')[4]).filter(Boolean).map(Number);
    assert.equal(lengths.length,342);
    assert.equal(result.mean,Number((lengths.reduce((a,b)=>a+b,0)/lengths.length).toFixed(3)));
    assert.equal(result.missing,2);
    assert.deepEqual(h.marketResultPreview(real).resultCard.fields[0],{label:'平均鳍长',value:result.mean,unit:'mm'});
    const fork=await h.marketEditAgent({ref:listing.ref});
    const workflow={...fork.workflow,id:'field/flipper-completeness',title:'企鹅鳍长与测量完整率'};
    const percent={type:'number',unit:'%'};
    workflow.nodes=[...workflow.nodes,{id:'completeness',title:'计算有效测量所占比例',inputs:{measure:measured},outputs:{coverage:percent},
        bind:{measure:workflow.outputs.measure.bind},python:{requires:[],source:[
            'def run(inputs):',"    m = inputs['measure']","    return {'coverage': round(100 * m['valid'] / (m['valid'] + m['missing']), 2)}",
        ].join('\n')}}];
    workflow.outputs={...workflow.outputs,coverage:port(percent,'completeness.coverage')};
    workflow.resultCard={...workflow.resultCard,fields:[...workflow.resultCard.fields,{label:'测量完整率',port:'coverage'}]};
    workflow.examples=workflow.examples.map(ex=>({...ex,checks:[...ex.checks,{port:'coverage',equals:66.67}]}));
    const additional=await publish(h,await h.marketSaveDraft({id:fork.id,revision:fork.revision,workflow}));
    assert.deepEqual(workflow.parent,listing.workflow);
    const improved=await h.marketStart({ref:additional});
    const run=origin(await h.marketRun({id:improved.id,files:{file:publications}}));
    assert.equal(full(h,run).coverage,99.42);
    const returned=path.join(destination,'flipper-completeness.nexoagent');
    await h.marketExport({ref:additional,path:returned});
    await author.reopen();
    await importAgent(author.h,returned);
    const reopened=await author.h.marketStart({ref:additional});
    const replay=origin(await author.h.marketRun({id:reopened.id,files:{file:publications}}));
    const {_nexo:replayedTrace,...replayed}=full(author.h,replay);
    const {_nexo:originalTrace,...initialOutputs}=full(h,run);
    assert.deepEqual(replayed,initialOutputs);
    assert.equal(originalTrace.data,c.digest(initialOutputs));
    assert.equal(replayedTrace.data,originalTrace.data);
    assert.equal(replayedTrace.script,originalTrace.script);
    assert.deepEqual(replayedTrace.sources,originalTrace.sources);
    assert.notEqual(replayedTrace.receipt,originalTrace.receipt);
    if (handoff) await fs.writeFile(path.join(handoff,'verified.json'),JSON.stringify({source:'Palmer Penguins',
        rows:344,measured:result.valid,missing:result.missing,mean_mm:result.mean,coverage_percent:99.42,
        dataset_sha256:c.sha256(Buffer.from(observed)),original:listing.ref,derived:additional,replayedAfterRestart:true},null,2)+'\n');
});

test('declared fields use the full outputs, enforce schema and preserve honest warnings',()=>{
    const doc=structuredClone(ecology);
    doc.outputs.points=port({type:'array',items:{type:'number',unit:'mm'}},'read.points');
    doc.resultCard.fields.push(field('Middle point','points',[50]),{label:'Rows',port:'points',count:true});
    presentation.validate(doc.resultCard,doc);
    const shown=presentation.present(doc,{measure:{...sampleResult,warning:''},points:Array.from({length:75},(_,i)=>i/2)});
    assert.deepEqual(shown.fields.slice(-2),[{label:'Middle point',value:25,unit:'mm'},{label:'Rows',value:75}]);
    assert.ok(!shown.fields.some(f=>f.kind==='warning'));
    for (const bad of [field('Missing','measure',['absent']),field('Wrong type','measure',['valid'],{kind:'warning'}),
        {port:'measure',label:'Invalid count',count:true}]) assert.throws(()=>presentation.validate({fields:[bad]},doc));
    assert.throws(()=>presentation.validate({...doc.resultCard,sources:[{input:'file',label:'Wrong locator',rowsFrom:{port:'measure',path:['mean']}}]},doc));
});

test('ordinary chat file references preserve the two executed steps and only compatible public test cases',onMac,async t=>{
    const directory=await fs.mkdtemp(path.join(build,'linked-chat-method-'));
    const h={},sessions=new Map();
    const make=()=>{const session={id:randomUUID(),messages:[]}; sessions.set(session.id,session);return session;};
    const stop=require('../../app/workflows/workbench-market.cjs').install({handlers:h,options:{dataRoot:directory,projectRoot:root},
        current:id=>sessions.get(id),createSession:make,publicSession:s=>s,saveSessions:async()=>{},activeCalls:new Map(),
        progress(){},getRoot:()=>directory});
    t.after(async()=>{stop();await fs.rm(directory,{recursive:true,force:true});});
    const prep={format:'nexo.workflow/1',id:'field/normalize-lines',version:'1.0.0',title:'统一换行',description:'读取 UTF-8 观测表并将换行统一为 LF。',
        task:'ecology/normalize',inputs:{file:fileSpec},outputs:{clean:port(fileSpec,'normalize.clean')},
        nodes:[{id:'normalize',title:'规范换行',inputs:{file:fileSpec},outputs:{clean:fileSpec},bind:{file:from('inputs.file')},
            python:{requires:[],source:['import base64','def run(inputs):',
                "    lines = base64.b64decode(inputs['file']['base64']).decode('utf-8-sig').splitlines()",
                "    data = ('\\n'.join(lines)+'\\n').encode()",
                "    return {'clean': {'name':'example.csv','base64':base64.b64encode(data).decode()}}"].join('\n')}}],
        examples:[{id:'public',inputs:{file:calibration},checks:[{port:'clean',equals:calibration}]}]};
    const other=fileValue('example.csv','flipper_length_mm\n123\n');
    prep.examples.unshift({id:'other',inputs:{file:other},checks:[{port:'clean',equals:other}]});
    const first=await publish(h,await h.marketSaveDraft({workflow:prep}));
    const second=await publish(h,await h.marketSaveDraft({workflow:ecology}));
    const session=make(), privateSource=path.join(directory,'field-selection.csv');
    await fs.writeFile(privateSource,'flipper_length_mm\r\n210\r\n220\r\n');
    const {references}=await h.attachWorkflowChatFiles({id:session.id,paths:[privateSource]});
    const run=async (agent,selected,parameters)=>{
        const allowed=await h._marketContext(session,[selected],'计算研究数据');
        const {message}=await h._runMarketInChat(session,allowed,{agentDigest:agent.digest,files:[{port:'file',id:selected.id}],parameters});
        const saved={...message,id:randomUUID(),role:'assistant'};
        session.messages.push(saved);
        return saved;
    };
    const direct=await run(second,references[0],{digits:3});
    const selected=await h.marketInputEvidence({id:session.id,messageId:direct.id,port:'file'});
    assert.deepEqual(Buffer.from(selected.base64,'base64'),await fs.readFile(privateSource));
    const upstream=await run(first,references[0],{});
    const input=require('../../app/workflows/artifact-edits.cjs').references(session).find(r=>r.messageId===upstream.id && r.port==='clean');
    const result=await run(second,input,{digits:3});
    const request={id:session.id,messageId:result.id};
    const info=h.marketMethodPreview(request);
    assert.deepEqual(info.steps.map(s=>s.ref.id),[prep.id,ecology.id]);
    assert.deepEqual(info.inputs.map(s=>s.key),['file','digits']);
    const evidence=await h.marketInputEvidence({...request,port:'file'});
    assert.equal(evidence.kind,'file');
    assert.equal(Buffer.from(evidence.base64,'base64').toString(),'flipper_length_mm\n210\n220\n');
    const options={...request,requestId:randomUUID(),title:'两步观测方法',identifier:'field/combined',fixedInputs:['digits']};
    const draft=await h.marketCreateMethod(options);
    assert.deepEqual(draft.workflow.nodes[1].bind.file,{from:'step1.clean'});
    assert.deepEqual(draft.workflow.examples[0].inputs,{file:calibration});
    assert.equal(full(h,request).measure.mean,215);
    await publish(h,draft);
    const unmatched=await run(second,input,{digits:4});
    const noCases=await h.marketCreateMethod({...options,identifier:'field/precision-four',messageId:unmatched.id,requestId:randomUUID()});
    assert.deepEqual(noCases.workflow.examples,[]);
    await assert.rejects(h.marketPublishDraft({id:noCases.id,revision:noCases.revision}),/样例/);
    session.messages=session.messages.filter(m=>m.id!==upstream.id);
    assert.throws(()=>h.marketMethodPreview(request),/上游/);
});
