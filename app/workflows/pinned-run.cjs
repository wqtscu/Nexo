'use strict';

const contract = require('./contract.cjs');
const {marketText} = require('./chat-capabilities.cjs');

// Limit local execution to an unqualified request to run the open extension.
// Tasks containing analysis instructions continue to the configured model.
function asksToRun(text) {
    return /^(?:(?:请|帮我)?(?:用(?:这些|这个|选中(?:的)?|我的)(?:文件|数据)|按默认(?:参数|设置))?(?:运行|执行|试跑|分析|处理)(?:一下)?(?:这(?:些|个|份)|选中(?:的)?|我的)?(?:附件|文件|数据|工具|扩展)?|(?:please )?(?:run|execute|analy[sz]e|process)(?: (?:this|it|the (?:extension|tool)|(?:my|these|the selected) (?:data|files?)))?(?: with (?:the )?defaults)?|继续|继续运行|執行|運行|繼續|実行|続行|실행|계속|continue)[。.!！]?$/iu.test(text.trim());
}

function pendingQuestion(session) {
    const last = session.messages.at(-1);
    const question = last?.role === 'assistant' && last.extensionQuestion;
    return question?.digest === session.marketAgent?.ref?.digest && question ? question : null;
}

function readAnswer(text, spec) {
    let raw = text.trim();
    if (spec.description && raw.startsWith(spec.description)) {
        raw=raw.slice(spec.description.length).replace(/^\s*(?:是|为|[:：=])\s*/u,'').trim();
    }
    let value;
    if (spec.type === 'number' || spec.type === 'integer') {
        const input = spec.unit && raw.endsWith(spec.unit) ? raw.slice(0,-spec.unit.length).trim() : raw;
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input)) return;
        value = Number(input);
    } else if (spec.type === 'boolean') {
        if (/^(?:是|true|yes)$/i.test(raw)) value = true;
        else if (/^(?:否|false|no)$/i.test(raw)) value = false;
    } else if (spec.type === 'string') {
        const quoted=raw.match(/^(?:"([^"\n]+)"|“([^”\n]+)”|「([^」\n]+)」)$/u);
        if (quoted) value=quoted.slice(1).find(Boolean);
        else if (spec.choices?.includes(raw) || /^[\p{L}\d][\p{L}\d_.+-]{0,63}$/u.test(raw) &&
            !/先|取消|停止|等一下|请|帮我|什么|为什么|如何|怎么|解释|分析|修改|运行|切换|换成|stop|cancel|why|how|instead/iu.test(raw)) value=raw;
    }
    if (value === undefined) return;
    try { contract.assertValue(value,spec,'answer'); return value; } catch { return; }
}

function acceptsReply(question, agent, selected, text) {
    if (!question) return false;
    const spec = agent.inputs[question.port];
    if (!spec) return false;
    if (asksToRun(text)) return true;
    if (spec.type === 'file') {
        return selected.some(item=>item.kind==='workflow_file' || item.kind==='workflow_result' && item.filename) &&
            /^(?:已添加|已选|这个|这里|给你|用这个|好了|好的|here(?: it is)?|attached|use this)[。.!！]?$/iu.test(text.trim());
    }
    return readAnswer(text,spec) !== undefined || ['number','integer'].includes(spec.type) &&
        /^[\s+-]*\d[\d.e+-]*\s*[\p{L}%°/µμ]*[。.]?$/iu.test(text);
}

function prepare(agent, available, text, question, newFiles, language) {
    const digest = agent.ref.digest, choice = available.capabilities.find(item=>item.ref.digest===digest);
    const parameters = {...question?.parameters};
    const assigned = {...question?.assigned};
    const ask = (port, message) => {
        const fileIds=agent.inputs[port].type==='file' ? available.files.map(file=>file.id) : Object.values(assigned);
        return {message,extensionQuestion:{digest,port,parameters,assigned,fileIds}};
    };
    const label = (key,spec) => marketText(spec.description || key,language);
    const entries = Object.entries(agent.inputs);
    const modelDefaults=available.selectedModels || agent.models;
    const matches = (file,spec) => !spec.extensions || spec.extensions.includes(file.extension);
    if (question) {
        const spec = agent.inputs[question.port];
        if (spec.type==='file' && newFiles.length===1) {
            const picked=available.files.find(file=>file.id===newFiles[0].id);
            if (picked && matches(picked,spec)) assigned[question.port]=picked.id;
        } else if (!asksToRun(text)) {
            const answer=readAnswer(text,spec);
            if (answer !== undefined) parameters[question.port]=answer;
        }
    }
    for (const [port,spec] of entries.filter(([,spec])=>spec.type==='file')) {
        if (assigned[port] || modelDefaults?.files?.[port]) continue;
        const candidates=available.files.filter(file=>!Object.values(assigned).includes(file.id) && matches(file,spec));
        const competing=entries.some(([key,other])=>key!==port && other.type==='file' && !assigned[key] &&
            !modelDefaults?.files?.[key] && candidates.some(file=>matches(file,other)));
        if (candidates.length===1 && !competing) assigned[port]=candidates[0].id;
        else {
            const type=spec.extensions?.length ? ' ('+spec.extensions.join(' / ')+')' : '';
            return ask(port,marketText('请选择用于「%@」的文件。',language,label(port,spec)+type));
        }
    }
    const explicitlySelected=question && newFiles.length===1 && agent.inputs[question.port]?.type==='file' &&
        assigned[question.port]===newFiles[0].id;
    if (!explicitlySelected && available.files.some(file=>!Object.values(assigned).includes(file.id))) {
        const port=entries.find(([,spec])=>spec.type==='file')?.[0];
        if (!port) return {needsModel:true};
        return ask(port,marketText('请选择用于「%@」的文件。',language,label(port,agent.inputs[port])));
    }
    if (!choice) return {message:marketText('此工具当前无法运行，请检查已安装的版本。',language)};
    for (const [port,spec] of entries) {
        if (spec.type==='file' || Object.hasOwn(parameters,port) || Object.hasOwn(choice.userPreferences?.parameters || {},port) ||
            Object.hasOwn(modelDefaults?.parameters || {},port)) continue;
        if (spec.type==='object' && spec.required?.length===0) { parameters[port]={}; continue; }
        if (['array','object'].includes(spec.type)) return {needsModel:true};
        const suffix=spec.choices?.length ? ' ('+spec.choices.join(' / ')+')' : spec.unit ? ' ('+spec.unit+')' : '';
        return ask(port,marketText('请提供本次的%@。',language,label(port,spec)+suffix));
    }
    return {command:{agentDigest:digest,parameters,files:Object.entries(assigned).map(([port,id])=>({port,id}))}};
}

module.exports = {asksToRun,pendingQuestion,acceptsReply,prepare};
