'use strict';

const {randomUUID} = require('node:crypto');
const {normalizeTeamConfig} = require('./team-runner.cjs');
const {withReasoning} = require('../models/model-options.cjs');

function setupRequest(text) {
    const command = text.trim();
    if (/^(?:请|帮我|请帮我)?(?:为(?:这个|当前)聊天)?(?:配置|设置|调整|修改|组建|创建)(?:一个|我的|这个)?\s*(?:多\s*)?(?:Agent\s*)?(?:团队|智能体团队)(?:$|[\s：:,，。；;]|来|并|并用|并让)|^(?:please\s+)?(?:configure|set up|create|update) (?:the |my |an? )?agent team\b/iu.test(command)) return true;
    const assigns = /^(?:(?:请帮我|请|帮我|我想|我希望|我要|这次|此次|本次|这个任务)[，,\s]*)*(?:让|由|用|指定|选择|安排)/u.test(command);
    if (assigns && /^(?:[^。！？\n]{1,170}?)(?:当|担任|作为|做|负责)\s*(?:团队的?)?(?:总指挥|指挥模型|总调度)/u.test(command)) return true;
    if (assigns && /agent|智能体|节点|模型/iu.test(command) && (command.match(/(?:负责|承担)/gu)||[]).length >= 2) return true;
    return /^(?:please\s+)?(?:use|assign|have|make|let) [^.!?\n]{1,140}? (?:as |be |act as |serve as |become )(?:the |my )?(?:commander|team coordinator|lead agent)\b/iu.test(command);
}

// The model can refine only an explicitly requested execution clause. Keep the
// entire tail, including user constraints after commas. A role's example task,
// a quoted command, or wording that defers execution must not dispatch work.
function executionClause(text) {
    const visible = text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"(?:[^"\\]|\\.)*"/gu, quote => ' '.repeat(quote.length));
    const deferred = /(?:先别|先不|暂不|暂缓|不要|不必|不需要|无需|勿|稍后再|以后再|不马上|不立即|确认后再|确认再)\s*(?:启动|开始|执行|运行|跑|处理|分析)|(?:只|仅)(?:需|要)?(?:配置|设置|规划)/u;
    if (deferred.test(visible) || /\b(?:do not|don't|never) (?:start|execute|run)|\bonly (?:set up|configure)\b/iu.test(visible)) return '';
    const boundary = /[，,。.；;！!\n]|(?:配置|组建|设置)(?:完成|完毕|好|完)后|(?:然后|随后|并且|并)(?=(?:请)?(?:现在|立即|马上|直接))|\bthen\b/giu;
    const taskLabel = /^(?:请)?(?:执行|运行|开始)(?:以下|这个|这项|下列|当前)?(?:任务)?\s*[：:]\s*/u;
    const immediate = /^(?:请\s*)?(?:现在|立即|马上|直接)(?:就)?(?:请)?\s*/u;
    const viaTeam = /^(?:请)?(?:用|让|由|按)(?:上面的?|上述|该|以上|这套|这个|此)?(?:Agent\s*)?(?:团队|分工|配置)(?:来|去|帮我)?\s*/iu;
    const directlyRequested = /^(?:把|将|帮我|给我|用|让|按|根据|执行|运行|开始|处理|分析|读取|检查|复核|对比|比较|计算|检索|搜索|整理|生成|核对|绘制|做|跑|完成|统计|测量|提取|验证|评估|汇总|查找)/u;
    const enImmediate = /^(?:now\s+|immediately\s+|use (?:that|the|this) team to\s+)(?=run|execute|process|analy[sz]e|check|review|calculate|compare|retrieve|search)/iu;
    for (const match of visible.matchAll(boundary)) {
        let offset = match.index + match[0].length;
        offset += visible.slice(offset).match(/^\s*(?:然后|随后|并且|并)?\s*/u)[0].length;
        const tail = visible.slice(offset);
        const label = tail.match(taskLabel);
        if (label) return text.slice(offset + label[0].length).trim();
        const prefix = tail.match(immediate) || tail.match(viaTeam) || tail.match(enImmediate);
        if (!prefix) continue;
        const action = tail.slice(prefix[0].length);
        if (!directlyRequested.test(action) && !enImmediate.test(tail)) continue;
        const nested = action.match(taskLabel);
        return text.slice(offset + prefix[0].length + (nested?.[0].length || 0)).trim();
    }
    return '';
}

function install({handlers, current, publicSession, saveSessions, activeCalls, publicSettings, getKey, callDeepSeek}) {
    async function catalog({includeTools=true, required=false} = {}) {
        const settings = publicSettings();
        const models = settings.modelOptions.models.filter(item => !item.unavailable && item.nativeTools !== false);
        let installed = [];
        if (includeTools) {
            try { installed = (await handlers.marketList()).items.filter(item => item.installed); }
            catch (error) { if (required) throw Error('无法读取固定工具的安装记录：' + error.message); }
        }
        return {models, installed, defaultModel:settings.model};
    }
    function check(raw, available) {
        const config = normalizeTeamConfig(raw);
        if (!config.enabled) return config;
        for (const id of [config.commanderModel, ...config.nodes.map(node => node.model)]) {
            if (!available.models.some(model => model.id === id)) throw Error('模型已不可用：' + id);
        }
        for (const node of config.nodes.filter(node => node.toolId)) {
            const matches = available.installed.filter(item => item.ref.digest === node.toolId || item.ref.id === node.toolId);
            if (matches.length !== 1) throw Error('请为「' + node.name + '」选择已安装工具的确切版本');
            node.toolId = matches[0].ref.digest;
        }
        return config;
    }
    async function suggest(s, text, draft, signal, runnable = '') {
        if (typeof text !== 'string' || !text.trim() || text.length > 6000) throw Error('请描述团队分工及模型，最多 6000 字');
        const available = await catalog();
        const currentConfig = draft || s.teamConfig || {};
        const model = currentConfig.commanderModel || available.defaultModel;
        const key = getKey(model);
        const options = available.models.map(({id,title}) => ({id,title}));
        const tools = available.installed.map(({title,ref}) => ({title,id:ref.digest,version:ref.version}));
        const messages = [
            {role:'system',content:'Configure a user-editable scientific agent team. Return JSON {enabled:true,commanderModel,nodes:[{id,name,instructions,model,dependsOn,toolId?}],runTask?}. Use only supplied model IDs and installed tool IDs. Give each worker a stable ASCII id and a clear role in the user’s language. Preserve existing settings unless the user requested changes. Use the current model for unspecified roles. No dependencies for independent tasks. Only pin a tool when requested. If a requested model or tool is unavailable, return {"error":"specific explanation in the user’s language"}. Only include runTask if an explicit immediateTask is provided: copy that whole clause verbatim, including any constraints. Omit runTask for a setup, example, or role description.'},
            {role:'user',content:JSON.stringify({request:text,current:currentConfig,defaultModel:available.defaultModel,models:options,tools,...(runnable?{immediateTask:runnable}:{})})},
        ];
        for (let attempt = 0; ; attempt++) {
            const reply = await callDeepSeek(key, model, withReasoning({model,messages,response_format:{type:'json_object'},max_tokens:5200},'none'), signal);
            const content = reply.choices?.[0]?.message?.content || '';
            let parsed;
            try {
                parsed = JSON.parse(content);
                if (parsed && !parsed.error) {
                    const config = check({...parsed,enabled:true}, available);
                    // The user's text is authoritative even if a model omits,
                    // paraphrases or appends work to the optional field.
                    const proposedTask = typeof parsed.runTask === 'string' ? parsed.runTask.trim() : '';
                    // An optional execution prefix may be stripped, but the
                    // model must preserve the user's complete task and scope.
                    const prefix = proposedTask && runnable.endsWith(proposedTask)
                        ? runnable.slice(0,runnable.length-proposedTask.length) : null;
                    const runTask = prefix !== null && /^(?:请)?(?:执行|运行)(?:以下|这个)?任务[：:\s]*$/u.test(prefix)
                        ? proposedTask : runnable;
                    return {config,...(runTask?{runTask}:{})};
                }
                if (parsed?.error) throw Error(String(parsed.error).slice(0,500));
                throw Error('团队方案格式无效');
            } catch (error) {
                if (parsed?.error || attempt > 0) throw error;
                messages.push({role:'assistant',content:content.slice(0,6500)}, {role:'user',content:'Correct the full configuration. Validation error: ' + error.message});
            }
        }
    }
    handlers.teamConfigure = async ({id,config}) => {
        if (activeCalls.has(id)) throw Error('请在当前任务完成或停止后调整团队');
        const pins = config?.enabled!==false && Array.isArray(config?.nodes) && config.nodes.some(node=>node?.toolId);
        const s = current(id), normalized = check(config, await catalog({includeTools:pins,required:pins}));
        if (activeCalls.has(id)) throw Error('当前聊天已开始运行');
        s.teamConfig = normalized;
        await saveSessions();
        return publicSession(s);
    };
    handlers.teamSuggestConfig = async ({id,text,config}) => {
        const s = current(id);
        if (activeCalls.has(id)) throw Error('当前聊天正在执行任务');
        const controller = new AbortController();
        activeCalls.set(id, controller);
        try { const {config:suggested}=await suggest(s, text, config, controller.signal); return {config:suggested}; }
        finally { if (activeCalls.get(id) === controller) activeCalls.delete(id); }
    };
    return async function configureFromChat(s, text, signal) {
        const command = text.trim();
        const toggle = /^(?:请)?(关闭|停用|禁用|启用|开启|打开|恢复)(?:这个聊天的)?(?:Agent\s*)?团队[。！\s]*$/iu.exec(command);
        if (!toggle && !setupRequest(command)) return null;
        let config, runTask;
        if (toggle) {
            const enable = ['启用','开启','打开','恢复'].includes(toggle[1]);
            if (enable && !s.teamConfig?.nodes?.length) throw Error('请先配置这个聊天的 Agent 团队');
            config = normalizeTeamConfig({...s.teamConfig,enabled:enable});
        } else {
            ({config,runTask} = await suggest(s,text,s.teamConfig,signal,executionClause(text)));
        }
        signal.throwIfAborted();
        s.teamConfig = config;
        const summary = !config.enabled ? '已关闭当前聊天的 Agent 团队。' : '已保存当前聊天的团队。总指挥使用 ' + config.commanderModel + '。\n' +
            config.nodes.map(node => '• ' + node.name + ' · ' + node.model + ' · ' + node.instructions).join('\n') + (runTask ? '' : '\n下一条任务将按此分工运行。');
        for (const [role,body] of [['user',text],['assistant',summary]]) s.messages.push({id:randomUUID(),role,text:body,createdAt:Date.now()});
        await saveSessions();
        return runTask ? {continueWith:runTask} : publicSession(s);
    };
}

module.exports = {install};
