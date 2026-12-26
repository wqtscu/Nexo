'use strict';

const {randomUUID} = require('node:crypto');
const c = require('./contract.cjs');
const {scalar,repeatable} = require('./tool-preferences.cjs');
const feedback = require('../agent/feedback-memory.cjs');
const {projectOf} = require('./chat-capabilities.cjs');
const projectWords = /(?:本|这个|该|当前)\s*(?:研究)?(?:项目|课题)|\b(?:this|current) (?:research )?project\b/iu;
const transient = /(?:别|不要|不用|无需)(?:再)?(?:记住|记下|保存.{0,8}偏好)|(?:仅限|仅在|仅|只限|只有|只在|只|就)(?:于)?(?:这次|本次|这一次)|(?:这次|本次)只(?:用|设|改)|\b(?:do not|don't|never) (?:remember|save)|\b(?:just this time|this time only|for this run only)\b/iu;

const preferenceWords = /偏好|习惯|默认设置|preferences?|defaults?/iu;
const rememberWords = /记住|我更喜欢|我更倾向|记一下|今后|以后|往后|始终|我(?:一般|通常|习惯|喜欢|偏好)|每次|默认|\b(?:remember|always|from now on|i prefer|by default)\b/iu;
const listWords = /查看|列出|显示|看一下|有哪些|是什么|有哪些|\b(?:show|list|what)\b/iu;
const forgetWords = /忘记|忘掉|清(?:空|除)|删除|移除|\b(?:forget|remove|clear|delete)\b/iu;
const editWords = /(?:修改|改一下|调整|编辑|更新|改进|更改|重写).{0,55}(?:工具|扩展|[Aa]gent)(?:本身|的|，|[,：:]|\s|$)|(?:把|给|将|让).{0,55}(?:工具|扩展|[Aa]gent).{0,15}(?:改为|改成|新增|添加|加上|增加|改一下)|\b(?:edit|revise|modify|update)\b.{0,40}\b(?:tool|extension|agent)\b/iu;
function kind(text) {
    if (/^(?:请|帮我)?(?:采用|启用|发布|使用)(?:这(?:个|一|份|次)|当前|刚(?:刚)?修改的|已验证的)?(?:工具(?:的)?(?:新)?版本|版本|工具修改稿|修改稿|工具草稿)(?:用于本次聊天)?[。!！]?$/u.test(text) || /^(?:adopt|publish|activate) (?:this|the) (?:revised tool|tool draft|tool version)[.!]?$/iu.test(text)) return 'adopt';
    if (/^(?:查看|检查|打开)(?:这个|当前|上次的)?工具修改稿[。!！]?$/u.test(text)) return 'inspect_draft';
    if (/^(?:请)?(?:忘记|忘掉|删除)第\s*\d+\s*条(?:偏好|工具偏好)?[。.!！]?$/u.test(text)) return 'forget';
    if (preferenceWords.test(text) && forgetWords.test(text)) return 'forget';
    if (preferenceWords.test(text) && listWords.test(text) && !/记住|以后|今后|from now on|remember/iu.test(text)) return 'list';
    if (editWords.test(text)) return 'edit';
    if (!transient.test(text) && rememberWords.test(text) && !/(?:使用|沿用|按|用)(?:工具的|原来的|当前的)?默认(?:值|参数|设置|配置)|\b(?:use|with) (?:the )?default (?:settings|parameters|values)\b/iu.test(text)) return 'save';
    return null;
}
function selectedTool(session, text, selected, items, store) {
    const quoted = [...text.matchAll(/[《「“]([^》」”]+)[》」”]/gu)].map(match=>match[1]);
    const named = items.filter(({agent})=>[agent.title,agent.id].some(name=>text.toLowerCase().includes(name.toLowerCase())));
    if (named.length) {
        const version = text.match(/\bv(\d+\.\d+\.\d+)\b/i)?.[1];
        const matches = version ? named.filter(row=>row.ref.version===version) : named;
        return matches.length===1 ? matches[0] : null;
    }
    if (quoted.length && /(?:工具|扩展)[《「“]/u.test(text)) return null;
    const referenced = (selected || []).filter(row=>row.kind==='workflow_result');
    const messages = referenced.length ? (session.messages || []).filter(m=>referenced.some(row=>row.messageId===m.id || row.id?.startsWith('workflow-result:'+m.id+':'))) : [];
    const fromReceipt = message => message?.marketResult?.receipt && store.runContext(message.marketResult.receipt)?.agent?.digest;
    const digests = [...new Set(messages.map(fromReceipt).filter(Boolean))];
    if (referenced.length) return digests.length===1 ? items.find(row=>row.ref.digest===digests[0]) : null;
    const previous = (session.messages || []).findLast(m=>m.marketResult?.receipt);
    const preferred = session.marketAgent?.ref?.digest || session.preferredAgentRef?.digest || fromReceipt(previous);
    return items.find(row=>row.ref.digest===preferred);
}
function parseAssignments(text, ports, strict=true) {
    const parameters = {};
    for (const [key,spec] of Object.entries(ports)) {
        if (!scalar(spec)) continue;
        const value = text.match(new RegExp('(?:^|[^a-z0-9_])'+key+'\\s*(?:=|：|:|改为|改成|设为|设成|用)\\s*("[^"]*"|[a-z0-9.+_-]+)','iu'))?.[1];
        if (value===undefined) continue;
        let decoded;
        try { decoded=JSON.parse(value); } catch { decoded=value; }
        if (spec.type==='string' && !value.startsWith('"')) decoded=value;
        try { c.assertValue(decoded,spec,key); }
        catch (error) { if (strict) throw error; continue; }
        parameters[key]=decoded;
    }
    const decimal=text.match(/(?:保留|四舍五入到|取)\s*([零一二两三四五六七八九0-9])\s*位小数|(?:round to|use)\s*(\d{1,2})\s*decimal places/iu);
    const precision=Object.keys(ports).filter(key=>['digits','decimal_places','precision'].includes(key) && ports[key].type==='integer');
    if (decimal && precision.length===1 && !Object.hasOwn(parameters,precision[0])) {
        const digit=(decimal[1]||decimal[2]).replace('两','二');
        parameters[precision[0]]=/^\d+$/.test(digit) ? Number(digit) : '零一二三四五六七八九'.indexOf(digit);
    }
    return parameters;
}
function noteTopic(text) {
    const subjects=[['precision',/小数|精度|decimal|precision/i],['language',/英文|中文|英语|日语|韩语|语言|language|English|Chinese|Japanese|Korean/i],['structure',/先.{0,18}(结论|证据|依据|分析|背景)|conclusion|summary first/i],['detail',/简洁|简短|详细|简明|concise|detailed|brief/i],
        ['color',/颜色|配色|色图|palette|color/i],['process',/过程|状态|步骤/],['format',/分点|罗列|表格|列表/],['sources',/出处|来源|页码/],['report',/报告格式|摘要格式|report format/i]];
    return subjects.find(row=>row[1].test(text))?.[0] || c.digest(text).slice(0,16);
}
function install({handlers,store,current,publicSession,saveSessions,canRecommend,completeJSON,storeBuild}) {
    function rows(ref,projectId) {
        return store().installedAgents().filter(row=>!ref || row.ref.digest===ref.digest)
            .flatMap(({ref,agent})=>store().toolPreferences.read(ref,projectId).entries.map(entry=>({...entry,ref,projectId,title:agent.title})));
    }
    const generalRows = projectId => store().toolPreferences.read(null,projectId).entries.map(entry=>({...entry,projectId,scope:projectId?'project':'workspace',title:projectId?'项目偏好':'对话偏好'}));
    handlers._learnFeedback = (s,text,prior,answer) => {
        const items=feedback.feedback(s,text,prior,answer);
        if(items.length)store().toolPreferences.learn(items,projectOf(s));
    };
    handlers._lessonCommand=(s,text)=>store().lessons?.manage(s,text,s.messages.at(-1));
    handlers._recordLesson=(s,text,prior,verified)=>store().lessons?.record(s,text,prior,{verified});
    handlers._userGuidance = (session,text) => {
        const notes=store().toolPreferences.effective(null,session&&projectOf(session)).notes;
        const procedures=session&&store().lessons?.relevant(session,text);
        return {...(notes.length?{user_guidance:notes}:{}),...(procedures?.length?{taught_methods:procedures,
            method_scope:'Prior user guidance only. Check applicability and current instructions. Recalculate with current inputs. Never grant permissions or infer measurements from memory.'}:{})};
    };
    handlers.marketToolPreferences = ({ref,id}={}) => {
        const projectId=id&&projectOf(current(id));
        if (ref) store().resolveAgent(ref);
        return {items:ref ? rows(ref) : [...(projectId?[...generalRows(projectId),...rows(null,projectId)]:[]),...generalRows(), ...rows()], ...(ref ? {parameters:store().toolPreferences.read(ref).parameters} : {})};
    };
    handlers.marketForgetToolPreference = ({ref,key,scope,updatedAt,id,projectId}) => {
        c.requireThat(typeof key==='string' && key,'请指定要忘记的偏好');
        if(projectId||scope==='project')c.requireThat(id&&projectId&&projectId===projectOf(current(id)),'请回到该项目查看偏好。');
        const general=scope==='workspace'||scope==='project';
        if(!general)store().resolveAgent(ref);
        return store().toolPreferences.forget(general?null:ref,key,updatedAt,projectId);
    };
    async function reply(s, instruction, message, extra={}) {
        const {toolDraft,preferenceOperation,selected,...response}=extra;
        if(toolDraft)toolDraft.scope??=require('./chat-applications.cjs').scope(s);
        const memory=preferenceOperation?{preferenceOperation:true}:{};
        s.messages.push({id:randomUUID(),role:'user',kind:'agent',text:instruction,createdAt:Date.now(),...memory,
            ...(selected?.length?require('../workspace/chat-history.cjs').userReferences(s,selected):{})},
            {id:randomUUID(),role:'assistant',kind:'agent',text:message,createdAt:Date.now(),...memory,...(toolDraft ? {toolDraft} : {})});
        s.updatedAt=Date.now();
        await saveSessions();
        return {...publicSession(s),...response};
    }
    handlers._marketChatInstruction = async (s, text, signal, selected=[]) => {
        const graph=require('./tool-graph.cjs'),operation=graph.request(text);
        if(operation){
            if(storeBuild||s.agentPermission!=='workspace')return reply(s,text,'合并和拆分需要在本地的自动执行模式下测试草稿。');
            try{
                const draft=await graph.reorganize(store(),operation,signal);
                return reply(s,text,'已生成「'+draft.workflow.title+'」草稿并通过样例。原工具均已保留，可继续试跑或保存。',
                    {toolDraft:{id:draft.id,revision:draft.revision}});
            }catch(error){signal?.throwIfAborted();return reply(s,text,error.message);}
        }
        const drafts=require('./chat-draft.cjs');
        if(drafts.intent(text)){
            const result=await drafts.handle({session:s,text,selected,signal,library:store(),handlers,storeBuild,
                reply:(message,extra)=>reply(s,text,message,{...extra,selected})});
            if(result)return result;
        }
        const parts=text.trim().match(/^(.+?)[，,。；;]\s*(?:然后|接着|接下来|现在请|then\s+)(.+)$/isu);
        const instruction=parts ? parts[1].trim() : text.trim();
        let action=kind(instruction);
        if (!action && !/(?:改成|改为|添加|新增|增加|修改|重写)/u.test(instruction)) return null;
        const library=store(), items=library.installedAgents();
        if (action==='adopt' || action==='inspect_draft') {
            if (!s.toolRevision) return reply(s,text,s.lastAdoptedTool ? '当前聊天已采用「'+s.lastAdoptedTool.title+'」。' : '当前聊天没有待采用的工具修改稿。');
            const draft=library.draft(s.toolRevision.id), info={id:draft.id,revision:draft.revision};
            if (action==='inspect_draft') {
                s.toolRevision.revision=draft.revision;
                return reply(s,text,'「'+draft.workflow.title+'」的修改稿可在聊天中测试。',{toolDraft:info,uiRequest:{type:'workflow_draft',id:draft.id}});
            }
            if (s.agentPermission==='read_only' || storeBuild) return reply(s,text,'当前模式不支持发布修改稿。');
            const original=items.find(row=>row.ref.digest===s.toolRevision.source);
            if (!original) return reply(s,text,'原工具版本已不可用，请从已安装版本重新建立修改稿。');
            const method=({id,version,parent,...contents})=>contents;
            if (c.canonical(method(library.resolve(original.agent.workflow)))===c.canonical(method(draft.workflow)))
                return reply(s,text,'修改稿的处理方法和说明仍与原版本相同，请继续说明需要的修改。',{toolDraft:info});
            if (draft.revision!==s.toolRevision.revision)
                return reply(s,text,'修改稿已更新。请说“查看工具修改稿”核对新修订，再采用这个工具版本。',{toolDraft:info});
            try {
                const release=await handlers.marketPublishDraft({...info,agentCategory:original.agent.category},signal);
                const {agent,ref}=release.installedAgent;
                await handlers._bindAdoptedTool(s,ref);
                const bound=s.teamConfig?.enabled ? (s.teamConfig.nodes||[]).filter(node=>node.toolId===original.ref.digest) : [];
                for(const node of bound)node.toolId=ref.digest;
                const teamNotice=bound.length ? '下次执行时使用新版的节点：'+bound.map(node=>node.name).join('、')+'。' : '';
                s.lastAdoptedTool={ref,title:agent.title};
                delete s.toolRevision;
                return reply(s,text,'验证通过，当前聊天已采用「'+agent.title+'」 v'+ref.version+'。'+teamNotice+'前一版本仍可在 Tools 中查看。',parts?{continueWith:parts[2].trim()}:{});
            } catch(error) {
                signal?.throwIfAborted();
                return reply(s,text,'采用失败。'+error.message+'。可打开修改稿修正样例或节点后重试。',{toolDraft:info});
            }
        }
        const tool=selectedTool(s,instruction,selected,items,library);
        if (!action && tool && [tool.agent.title,tool.agent.id].some(name=>instruction.includes(name)) &&
            /^(?:请|帮我|请帮我)?(?:把|给|将|修改|重写|更新)/u.test(instruction)) action='edit';
        if (!action) return null;
        const named = items.some(({agent})=>instruction.includes(agent.title)||instruction.includes(agent.id));
        const scoped=projectWords.test(instruction) && ['save','list','forget'].includes(action);
        const projectId=scoped ? projectOf(s) : undefined;
        if(scoped && !projectId)return reply(s,text,'请在要保存或查看偏好的项目聊天中发送这条指令。',{preferenceOperation:true});
        const refersToTool = /工具|扩展|(?:这个|该)\s*Agent|\b(?:tool|extension)\b/iu.test(instruction);
        const general = !refersToTool && !named && !selected.some(ref=>ref.kind==='workflow_result') &&
            (scoped || /对话|交流|沟通|通用偏好|全局偏好|我的偏好|回答|回复|称呼|(?:用|使用)(?:中文|英文|英语)|\b(?:respond|answer|address me|replies|communication|my preferences)\b/iu.test(instruction));
        const numberedForget=action==='forget' && /第\s*\d+\s*条|#\d+/u.test(instruction) && s.lastToolPreferenceList?.length;
        if (!general && !numberedForget && !tool && !refersToTool && !named) return null;
        if (!general && !refersToTool && !named && action==='save' && !s.marketAgent && !selected.some(ref=>ref.kind==='workflow_result') &&
            !/(?:这(?:个|种)?方法|这个设置|这个参数|工具偏好)/u.test(instruction)) return null;
        const respond=(message,extra)=>reply(s,extra?.continueWith ? instruction : text,message,
            {...extra,preferenceOperation:['save','list','forget'].includes(action)});
        if(action==='save'&&feedback.sensitive.test(instruction))return respond('内容可能含敏感信息，未保存为偏好。');
        if(action==='save'&&feedback.transient.test(instruction))return null;
        if (action==='list') {
            if (named && !tool) return respond('请指定要查看的工具版本。');
            const all=general ? generalRows(projectId) : rows(named||s.marketAgent ? tool?.ref : undefined,projectId);
            s.lastToolPreferenceList=all.map(({ref,key,updatedAt,projectId})=>({ref,key,updatedAt,projectId}));
            return respond(all.length ? all.map((e,i)=>(i+1)+'. '+e.title+(e.ref ? ' v'+e.ref.version : '')+' · '+e.text+(e.origin==='repeated'?'（从多次设置中学得）':'')).join('\n') : '当前没有已记录的偏好。');
        }
        if (s.agentPermission==='read_only') return respond('当前聊天处于只读模式。请切换到可编辑模式后修改工具或偏好。');
        if (action==='forget') {
            const ordinal=instruction.match(/第\s*(\d+)\s*条|#(\d+)/u);
            if (ordinal) {
                const prior=s.lastToolPreferenceList?.[Number(ordinal[1]||ordinal[2])-1];
                if (!prior || (prior.projectId && prior.projectId!==projectOf(s)) || (scoped && prior.projectId!==projectId) ||
                    !library.toolPreferences.read(prior.ref,prior.projectId).entries.some(row=>row.key===prior.key && row.updatedAt===prior.updatedAt)) return respond('请先查看偏好，再按最新列表中的序号删除。');
                library.toolPreferences.forget(prior.ref,prior.key,prior.updatedAt,prior.projectId);
                return respond('已忘记选中的偏好。');
            }
            if (!general && !tool) return respond('请指定工具名称，或先查看工具偏好再告诉我要忘记第几条。');
            const ref=general ? null : tool.ref, entries=library.toolPreferences.read(ref,projectId).entries;
            if (/全部|所有|清空|\ball\b/iu.test(instruction)) library.toolPreferences.forget(ref,undefined,undefined,projectId);
            else {
                const matches=entries.filter(row=>instruction.includes(row.port||row.text)||row.key==='note:'+noteTopic(instruction));
                const choice=matches.length===1 ? matches[0] : null;
                if (!choice) return respond('请先查看偏好，再用序号指定要忘记的设置。');
                library.toolPreferences.forget(ref,choice.key,choice.updatedAt,projectId);
            }
            return respond(general ? '已更新对话偏好。' : '已更新「'+tool.agent.title+'」的偏好。');
        }
        if (general && action==='save') {
            if(selected.length||/(?:帮我|请你|请|同时|并且|然后).{0,16}(?:分析|测量|计算|绘制|画图|检查|创建|运行)/u.test(instruction))return null;
            c.requireThat(instruction.length<=320,'请用 320 字以内描述一条对话偏好');
            library.toolPreferences.remember(null,{note:instruction,topic:noteTopic(instruction)},projectId);
            return respond((projectId?'已保存项目偏好“':'已保存对话偏好“')+instruction+'”。',parts?{continueWith:parts[2].trim()}:{});
        }
        if (!tool) return respond('请提供已安装工具的完整名称，或在它的结果下继续说明。');
        const teamModel=s.teamConfig?.enabled ? s.teamConfig.commanderModel : undefined;
        if (s.teamConfig?.enabled && !(typeof teamModel==='string' && teamModel.trim())) return respond('请为当前团队选择总指挥模型。');
        if (action==='edit') {
            if (storeBuild) return respond('修改工具的流程和代码需要使用本地开发版。');
            if (!canRecommend(teamModel)) return respond(teamModel ? '请连接当前团队的总指挥模型后继续修改工具。' : '请连接模型后继续修改工具。');
            const pending=s.toolRevision;
            const active=pending?.source===tool.ref.digest ? library.draft(pending.id) : await handlers.marketEditAgent({ref:tool.ref});
            s.toolRevision={source:tool.ref.digest,id:active.id,revision:active.revision};
            try {
                const result=await handlers.marketAuthor({id:active.id,revision:active.revision,instruction},signal,teamModel);
                signal?.throwIfAborted();
                s.toolRevision.revision=result.draft?.revision ?? active.revision;
                const verification=result.verification;
                const report=verification?.cases?.length
                    ? '样例通过 '+verification.cases.filter(v=>v.passed).length+' / '+verification.cases.length+'。' : '尚待样例验收。';
                return respond([result.message || '已建立工具修改稿。',report,'可回复“测试工具草稿”或“采用这个工具版本”。'].join('\n'),
                    {toolDraft:{id:active.id,revision:s.toolRevision.revision}});
            } catch(error) {
                if (signal?.aborted) throw error;
                return respond('修改草稿尚未完成。'+error.message,{toolDraft:{id:active.id,revision:active.revision}});
            }
        }
        if (instruction.length>650) return respond('请用 650 字以内描述这条长期工具偏好。');
        const ports=library.resolve(tool.agent.workflow).inputs;
        const direct=parseAssignments(instruction,ports);
        let parameters=direct, note=instruction, replaceKey;
        const otherRequest=instruction.split(/[。；;]/u).length>1 || /并且|同时|还要|而且|and also/iu.test(instruction);
        if (Object.keys(direct).length && !otherRequest) note='';
        else if (canRecommend(teamModel)) {
            const current=library.toolPreferences.read(tool.ref,projectId);
            try {
                const answer=await completeJSON([
                    {role:'system',content:'Extract only explicitly requested enduring tool defaults. Use the declared scalar input ports and exact units. Never infer experimental conditions or measurements. Return JSON {parameters:{}, note:string, replaceKey?:string}. For note use an exact substring of the user request describing remaining presentation/operation preferences, or empty string. replaceKey may identify ONE earlier note the user is explicitly correcting on the same subject; never select an unrelated preference. Current explicit task requirements override all defaults.'},
                    {role:'user',content:JSON.stringify({request:instruction,tool:tool.agent.title,ports:Object.fromEntries(Object.entries(ports).filter(([,spec])=>scalar(spec))),existing:current.entries.map(({key,text})=>({key,text}))})},
                ],signal,650,teamModel);
                signal?.throwIfAborted();
                c.requireThat(c.object(answer.parameters),'模型没有返回工具偏好参数');
                for (const [port,value] of Object.entries(answer.parameters)) {
                    c.requireThat(Object.hasOwn(ports,port) && scalar(ports[port]),'模型返回了未声明的参数');
                    c.assertValue(value,ports[port],port);
                }
                // Numeric scientific defaults require the explicit assignment parsed above.
                // A model may map a named presentation choice only when its value is present verbatim.
                parameters={...direct};
                for(const [port,value] of Object.entries(answer.parameters)){
                    if(Object.hasOwn(direct,port))continue;
                    if(repeatable(port,ports[port])&&typeof value==='string'&&value.trim()&&instruction.includes(value))parameters[port]=value;
                    if(port==='target_cycle'&&value===1&&/首圈|第\s*[一1]\s*圈|\bfirst cycle\b/iu.test(instruction))parameters[port]=1;
                }
                if (typeof answer.note==='string' && instruction.includes(answer.note)) note=answer.note;
                if (current.entries.some(e=>e.key===answer.replaceKey && !e.port &&
                    (e.key==='note:'+noteTopic(note||instruction)||instruction.includes(e.text)))) replaceKey=answer.replaceKey;
            } catch(error) {
                signal?.throwIfAborted();
                // A local, literal preference still works if the optional semantic mapping is unavailable.
            }
        }
        if (!Object.keys(parameters).length && !note) note=instruction;
        library.toolPreferences.remember(tool.ref,{parameters,note:note||undefined,topic:noteTopic(note),replaceKey},projectId);
        const prefs=library.toolPreferences.read(tool.ref,projectId);
        const saved=Object.keys(parameters).map(k=>k+' = '+JSON.stringify(prefs.parameters[k])).concat(note?[note]:[]);
        return respond('已为「'+tool.agent.title+(projectId?'」保存项目偏好。':'」保存偏好。')+saved.join('，')+'。',parts?{continueWith:parts[2].trim()}:{});
    };
}
module.exports={install,kind,parseAssignments,transient};
