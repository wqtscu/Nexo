'use strict';
const c = require('./contract.cjs');
const apps = require('./chat-applications.cjs');
const {readBytes} = require('./service.cjs');
const {runTrial} = require('./draft-trial.cjs');
const {summarize} = require('./run-summary.cjs');

function intent(text) {
    const value=text.trim().replace(/[。!！.]$/u,'');
    if (/^(?:请|帮我)?(?:查看|检查|打开)(?:这个|当前|上次的)?(?:工具)?(?:草稿|修改稿)$/u.test(value)) return 'view';
    if (/^(?:请|帮我)?(?:用(?:这个|当前|选中的|这份)?(?:附件|文件|数据|样例))?(?:验证|验收|测试|试跑|跑一下|运行)(?:一下)?(?:这个|当前|上次的|刚才的)?(?:工具草稿|工具修改稿|草稿|修改稿|样例|工具)?(?:的样例)?(?:[，, ].*)?$/u.test(value)) return 'trial';
    if (/^(?:请|帮我)?(?:保存|发布|采用)(?:这个|当前|刚才的)?(?:工具草稿|草稿|修改稿|工具修改稿)(?:到(?:本地)?(?:工具库|tools))?$/iu.test(value)) return 'save';
    if (/^(?:请|帮我)?(?:继续)?(?:修改|调整|修复|更新|完善|改一下)(?:这个|当前|刚才的)?(?:工具草稿|草稿|工具修改稿|修改稿)/u.test(value)) return 'edit';
}

async function trial(library,session,draft,text,selected,signal) {
    const {workflow}=draft;
    if (!selected.length) {
        if (/附件|文件|数据/u.test(text)) return '请先把试跑文件添加到当前消息。';
        const result=await library.testDraft(draft.id,signal);
        c.requireThat(result.revision===draft.revision && library.draft(draft.id).revision===draft.revision,'草稿已更新，请重新测试。');
        const failed=result.cases.filter(row=>!row.passed);
        return '「'+workflow.title+'」样例通过 '+(result.cases.length-failed.length)+' / '+result.cases.length+'。'+
            (failed.length?'未通过的样例有 '+failed.map(row=>row.id).join('、')+'。':'');
    }
    if (text.includes('样例')) return '请移除附件后运行样例，或发送“用附件试跑草稿”。';
    const slots=Object.entries(workflow.inputs).filter(([,spec])=>spec.type==='file');
    c.requireThat(slots.length===selected.length && selected.every(x=>x.kind==='workflow_file'),'请按工具输入要求添加试跑文件。');
    const files={},used=new Set();
    for(const [port,spec] of slots) {
        const matches=selected.filter(x=>!spec.extensions || spec.extensions.includes(require('node:path').extname(x.filename).slice(1).toLowerCase()));
        c.requireThat(matches.length===1 && !used.has(matches[0].id),'无法唯一匹配输入 '+port+'，请核对文件类型。');
        const file=session.workflowAttachments?.find(x=>x.id===matches[0].id);
        c.requireThat(file && c.sha256(await readBytes(file.path,c.limits.file))===file.sha256,'试跑附件已变化，请重新添加。');
        used.add(file.id);files[port]=file.path;
    }
    const params=require('./tool-conversation.cjs').parseAssignments(text,workflow.inputs);
    const result=await runTrial(library,draft,params,files,{signal});
    c.requireThat(library.draft(draft.id).revision===draft.revision,'试跑期间草稿已更新，请重新测试。');
    const {summary}=summarize(workflow,result.outputs);
    const details=Object.entries(summary).map(([k,v])=>k+' · '+(v?.file ?? (Number.isInteger(v?.count)?v.count+' 条':JSON.stringify(v).slice(0,240))));
    return '「'+workflow.title+'」已用本次附件试跑。\n'+details.slice(0,6).join('\n');
}

async function handle({session:s,text,selected,signal,library,handlers,reply,storeBuild}) {
    const mode=intent(text);
    if(!mode || storeBuild) return;
    const previous=s.messages.findLast(m=>m.role==='assistant'&&m.toolDraft?.id);
    if(!previous) return;
    if(!/草稿|修改稿/u.test(text) && (s.marketAgent || !/测试|试跑|样例/u.test(text))) return;
    const scope=previous.toolDraft.scope || previous.localApplication?.scope;
    if(scope && !apps.visible(s,{scope})) return reply('原草稿属于其他研究上下文，请回到原对话。');
    const revision=s.toolRevision?.id===previous.toolDraft.id?s.toolRevision:null;
    if(mode==='save' && revision)return;
    if(mode!=='view' && s.agentPermission==='read_only')return reply('当前为只读模式，无法修改或试跑工具草稿。');
    let info=previous.toolDraft;
    try {
        const draft=library.draft(info.id), workflow=draft.workflow;
        if(mode==='view'){
            info={id:draft.id,revision:draft.revision,scope:apps.scope(s)};
            if(revision)revision.revision=draft.revision;
            return reply('「'+workflow.title+'」第 '+draft.revision+' 版草稿，含 '+workflow.nodes.length+' 个步骤。可直接测试或继续修改。',
                {toolDraft:info,uiRequest:{type:'workflow_draft',id:draft.id}});
        }
        c.requireThat(info.revision===draft.revision,'草稿已更新，请先发送“查看工具草稿”。');
        if(mode==='trial')return reply(await trial(library,s,draft,text,selected,signal),{toolDraft:info});
        if(mode==='edit'){
            const parent=c.refOf(workflow);
            let published=false;
            try{published=!!library.resolve(parent);}catch{}
            const target=published?library.saveDraft({workflow:{...workflow,parent,id:'local/revision-'+require('node:crypto').randomUUID(),version:'1.0.0'}}):draft;
            info={...info,id:target.id,revision:target.revision};
            const result=await handlers.marketAuthor({id:target.id,revision:target.revision,instruction:text},signal,s.teamConfig?.enabled?s.teamConfig.commanderModel:undefined);
            info={...info,revision:result.draft?.revision??draft.revision};
            if(revision)revision.revision=info.revision;
            return reply(result.message||'已修改草稿，发送“测试工具草稿”可再次验收。',{toolDraft:info});
        }
        const {installedAgent}=await handlers.marketPublishDraft({id:draft.id,revision:draft.revision,agentCategory:'本地应用'},signal);
        await handlers._bindAdoptedTool(s,installedAgent.ref);
        return reply('样例通过，已将「'+installedAgent.agent.title+'」保存到 Tools。');
    }catch(e){
        signal?.throwIfAborted();
        return reply('草稿操作未完成。'+e.message,{toolDraft:info});
    }
}
module.exports={handle,intent};
