'use strict';

const {runTeam} = require('./team-runner.cjs');
const {runAgent} = require('./workspace-agent.cjs');
const {guardedExecutor} = require('./agent-tools.cjs');
const {createNativeNext, toolsFor} = require('./native-agent.cjs');
const {modelInfo, withReasoning} = require('../models/model-options.cjs');
const {redact} = require('../runtime/secrets.cjs');
// These operations read immutable files or a stable workspace view. Other
// tools can update shared selection, citations, permissions or run receipts.
const parallelReads=new Set(['list_workspace','get_plot_schema','get_battery_tool_schema',
    'search_files','read_file','read_plot_code','inspect_data']);

function preview(value, limit) {
    const safe = JSON.stringify(value, (key, item) => {
        if (/^(?:base64|apiKey|authorization|token|pathToFile)$/i.test(key)) return undefined;
        if (typeof item === 'string' && item.startsWith('data:')) return '[attachment]';
        if (Array.isArray(item) && item.length > 24) return [...item.slice(0,24), '…'];
        return item;
    });
    return redact(safe || '').slice(0,limit);
}

async function executeTeam({config, runId, task, signal, request, checkModel, reasoningEffort, recent, instructionContext,
    initialImages, getContext, marketContext, availableTools, execute, onToolStep, onUpdate, receiveSupplements, validateFinal,
    checkpoint, savedHandoffs}) {
    const corrections = [], handoffs = new Map(savedHandoffs), toolLabels = new Map();
    let readingCorrections = Promise.resolve(), lastWrite = Promise.resolve();
    const reads=new Set();
    function schedule(tool, action) {
        if(parallelReads.has(tool)){
            const job=lastWrite.then(action), done=job.catch(()=>{});
            reads.add(done);done.then(()=>reads.delete(done));
            return job;
        }
        const job=Promise.all([lastWrite,...reads]).then(action);
        lastWrite=job.catch(()=>{});
        return job;
    }
    function collectUpdates() {
        readingCorrections = readingCorrections.then(async () => corrections.push(...await receiveSupplements()));
        return readingCorrections;
    }
    function modelBody(model, body) {
        const efforts = modelInfo(model).efforts;
        return withReasoning({model,...body}, efforts.includes(reasoningEffort) ? reasoningEffort : 'none');
    }
    async function commander({model, phase, messages, signal}) {
        if (phase === 'plan') {
            for (const [label,id] of [['总指挥',model],...config.nodes.map(node=>[node.name,node.model])]) {
                try { checkModel(id); } catch (error) { throw Error(label + '（' + id + '）：' + error.message); }
            }
        }
        const context = getContext();
        const workspace = {datasets:(context.datasets || []).map(({id,title,kind})=>({id,title,kind})),
            figures:context.figures?.map(({id,title})=>({id,title})),library:context.literature?.name,
            user_guidance:context.user_guidance,installed:context.installed_agents?.map(({title,ref})=>({title,id:ref.digest})),selected:instructionContext.slice(0,8000)};
        const summary=recent[0]?.kind==='context_summary' ? recent[0] : undefined;
        const history=recent.filter(item=>item!==summary).slice(-10).map(({role,text})=>({
            role,text:text.length<=1200?text:text.slice(0,480)+' […] '+text.slice(-700),
        }));
        const messagesForTurn = [...messages];
        await collectUpdates();
        let seen = corrections.length;
        const correctionMessage = items => ({role:'user',content:'User follow-up: '+JSON.stringify(items.map(item=>item.text))});
        messagesForTurn.splice(1,0,{role:'user',content:'Current workspace: '+preview(workspace,9000)+
            '\nEarlier conversation summary: '+preview(summary?.text||'',4000)+'\nRecent conversation: '+preview(history,16000)});
        if (seen) messagesForTurn.push(correctionMessage(corrections));
        for (let attempt = 0;; attempt++) {
            const response = await request(model, modelBody(model,{messages:messagesForTurn,max_tokens:phase === 'plan' ? 6500 : 8500,
                ...(phase === 'plan' ? {response_format:{type:'json_object'}} : {})}), signal);
            const choice = response.choices?.[0];
            if (choice?.finish_reason !== 'stop' || !choice.message?.content?.trim()) throw Error('总指挥没有返回完整的' + (phase === 'plan' ? '计划' : '汇总'));
            await collectUpdates();
            if (corrections.length > seen) {
                messagesForTurn.push(correctionMessage(corrections.slice(seen))); seen = corrections.length;
                continue;
            }
            const answer = choice.message.content;
            const issue = phase === 'synthesis' && validateFinal(answer);
            if (!issue) return answer;
            const message = typeof issue === 'string' ? issue : issue.message;
            if (attempt >= 1) throw Error('总指挥的结论未通过复核：' + message);
            messagesForTurn.push({role:'assistant',content:answer},{role:'user',content:message+' Revise the answer using actual evidence, noting any uncompleted work.'});
        }
    }
    async function worker({node,model,instruction,assignment,inputs,signal,onStep}) {
        const predecessors = inputs.flatMap(({id})=>handoffs.get(id) || []);
        const allowed = await marketContext(node, predecessors.flatMap(item=>item.references || []));
        const pinned = node.toolId && allowed?.capabilities.find(item => [item.ref.digest,item.ref.id].includes(node.toolId));
        if (node.toolId && !pinned) throw Error('指定的工具缺少兼容输入或该版本已不可用：' + node.toolId);
        if (pinned) toolLabels.set(node.id,{toolTitle:pinned.title,toolVersion:pinned.ref.version});
        const workspace = {...getContext(),installed_agents:pinned ? [pinned] : allowed?.capabilities,
            workflow_files:allowed?.files,team_bundled_tools:true};
        const selectedTools = () => availableTools(toolsFor(workspace)).filter(tool =>
            tool.function.name !== 'view_image' || modelInfo(model).vision);
        const delivered = [], seenTools = new Set(), unresolved = new Set();
        let cursor = 0, detail = '';
        const next = createNativeNext({model,
            instruction:[instruction, instructionContext,'You are the worker '+node.name+'. Complete only your assigned work.',
                'Role: '+node.instructions, 'Assignment: '+assignment,
                'Upstream worker reports: '+preview(inputs,22000), 'Verified upstream tool observations: '+preview(predecessors,18000),
                ...(pinned ? ['You must execute this exact installed tool via run_installed_agent: '+pinned.ref.digest] : []),
                ...(!modelInfo(model).vision && initialImages.length ? ['Images are available to vision-capable team members. Defer visual claims to their observations.'] : [])
            ].join('\n'),
            recent, initialContext:workspace, initialImages:modelInfo(model).vision ? initialImages : [], signal,
            takeSupplements:async()=>{await collectUpdates();const updates=corrections.slice(cursor);cursor=corrections.length;
                return updates.map(update=>({...update,images:modelInfo(model).vision ? update.images : []}));},
            availableTools:tools=>tools.filter(t=>selectedTools().some(x=>x.function.name===t.function.name)),
            request:(body,signal)=>request(model,body,signal), reasoning:body=>modelBody(model,body),
            validateFinal:()=>pinned&&!seenTools.has(pinned.ref.digest) ? {message:'The assigned extension has no successful receipt. Run the pinned tool with its actual inputs.',requireComplete:true} : null,
        });
        let outcome;
        const executeOnce = guardedExecutor((tool,args)=>execute(tool,args,{model,signal,installed:allowed,nodeId:node.id}),()=>cursor);
        const output = await runAgent({next, context:()=>workspace, signal, onFinish:result=>{outcome=result;},
            execute:(tool,args)=>{
                return schedule(tool,async()=>{
                    signal.throwIfAborted();
                    await collectUpdates();
                    if (cursor < corrections.length) return {superseded:true};
                    detail = preview(args,740);
                    if (!selectedTools().some(t=>t.function.name===tool)) throw Error('该节点当前不可调用此工具');
                    if (pinned && tool==='run_installed_agent' && args.agentDigest !== pinned.ref.digest) throw Error('此节点已固定到指定的工具版本');
                    const value = await executeOnce(tool,args);
                    signal.throwIfAborted();
                    if (!value?.error && !value?.superseded && value?.complete !== false) {
                        if (value?.receipt) seenTools.add(args.agentDigest);
                        delivered.push({tool,summary:preview(value,1400),references:value?.references||[]});
                    }
                    detail += ' → '+preview(value,880);
                    return value;
                });
            },
            onStep:async event=>{
                if (event.status==='failed') unresolved.add(event.tool);
                if (event.status==='completed') unresolved.delete(event.tool);
                await onStep({...event,...(event.status!=='running' ? {detail} : {})});
                await onToolStep(event,node);
            },
        });
        if (outcome?.status !== 'completed' && outcome?.status !== 'completed_with_errors') throw Error(output);
        if (unresolved.size) throw Error('这些操作未完成：' + [...unresolved].join('、') + '。' + output.slice(0,1000));
        if (pinned && !seenTools.has(pinned.ref.digest)) throw Error('缺少指定工具的成功运行记录');
        handoffs.set(node.id,delivered);
        return output;
    }
    try {
        return await runTeam({config,instruction:task,runId,signal,callCommander:commander,runWorker:worker,checkpoint,
            onUpdate:state=>onUpdate({...state,nodes:state.nodes.map(node=>({...node,...toolLabels.get(node.id)}))},
                state.nodes.filter(node=>node.status==='completed' && handoffs.has(node.id)).map(node=>[node.id,handoffs.get(node.id)]))});
    } finally {
        await Promise.all([lastWrite,...reads]);
    }
}
module.exports = {executeTeam};
