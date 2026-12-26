'use strict';

const {randomUUID} = require('node:crypto');
const c = require('./contract.cjs');
const {design} = require('./agent.cjs');
const {projectOf, suggestedRecord} = require('./chat-capabilities.cjs');

const create = /(?:^|[。！？；\n，,;]\s*)(?:(?:我想让你|我想请你|请你|请|帮我|麻烦|先|然后|接着|给我|就|自己)\s*)*(?:制作|做一个|做个|创建|新建|构建|开发|写(?:一)?个|生成|搭建)[^。！？；\n]{0,64}(?:工具|应用|扩展|工作流)|(?:^|[.!?;\n]\s*)(?:(?:please|then|can you|could you)\s+)*(?:build|create|make|write|develop|generate)\b[^.!?;\n]{0,85}\b(?:app|application|tool|extension|workflow)\b/iu;
const convert = /(?:^|[。！？；\n，,;]\s*)(?:(?:我想让你|请你|请|帮我|麻烦|先|然后|给我)\s*)*(?:把|将)[^。！？；\n]{1,90}?(?:做成|封装成|整理成|变成|转成|打包成|封装为|转为|生成)[^。！？；\n]{0,30}(?:工具|应用|扩展|工作流)|(?:^|[.!?;\n]\s*)(?:(?:please|can you|could you)\s+)*(?:turn|package|wrap|convert)\b[^.!?;\n]{1,80}\b(?:into|as)\s+(?:an? )?(?:reusable )?(?:app|application|tool|extension|workflow)\b/iu;
const skip = /(?:不要|不用|无需|禁止|别|仅讨论)\s*(?:自动\s*)?(?:把|将|制作|做|封装|转成|创建|新建|构建|开发|写|生成|搭建)|\b(?:do not|don't|never)\s+(?:build|create|make|write|develop|generate|turn|package|wrap|convert)\b/iu;
const publication = /(?:保存|安装|发布)(?:这个|当前|刚做的|刚创建的)?(?:工具|应用|工作流)?(?:到|为)\s*(?:本地)?(?:扩展|工具库|tools?)|(?:保存|保留|发布)[^。！？\n]{0,24}(?:供|用于|让)[^。！？\n]{0,16}(?:其他聊天|跨聊天)|\b(?:save|install|publish)\b[^.!?\n]{0,56}\b(?:as a local extension|for reuse in other chats|for other chats)\b/iu;
const deferRun = /(?:不要|无需|不用|先不|暂不|别|不)\s*(?:实际|直接|自动)?(?:用[^。！？；\n，,;]{0,18})?(?:调用|运行|执行|试跑|实跑|跑|测试)|\b(?:do not|don't|never|without)\s+(?:run|running|invoke|invoking|execute|executing)\b/iu;

function requested(instruction) {
    return (create.test(instruction.trim()) || convert.test(instruction.trim())) && !skip.test(instruction);
}

function requestsRun(instruction) {
    return !deferRun.test(instruction) &&
        /(?:并(?:且)?|然后|再|接着|依次|按顺序|顺次)[^。！？；\n]{0,12}(?:调用|运行|执行|试跑|实跑|跑一下|跑一遍)(?!环境|配置|参数|方式|说明)|(?:用|拿|在|对)(?:这|所选|当前|选中|上传|提供|本轮|我|的|[一二两三四五\d张个份幅组]){0,14}(?:图像?|表格?|文件|附件|数据|样本|电镜图)(?:上|来|直接|实际|进行|先|分别|各){0,4}(?:运行|执行|跑一遍|试跑|实跑|跑一下|测试)(?!环境|配置|参数|方式|说明)|(?:实跑|试跑|实际运行|直接运行)(?:一下)?(?:这|所选|附件|文件|样本|数据)|\b(?:run|test|execute)\s+(?:it\s+)?(?:on|with|using)\s+(?:this|these|the|my|attached|selected)\b|\b(?:and|then)\s+(?:then\s+)?(?:run|invoke|execute|test it on)\b/iu.test(instruction);
}

const claimsFileRun = answer => /已(?:经)?(?:替你|为你)?(?:成功)?(?:运行|执行|处理|分析|试跑)(?:了|过)?\s*(?:你(?:提供|选中|选择|上传|添加)的)?(?:这(?:份|些|个)|本轮|本次|所选|已选|当前|选中的|实际)?(?:附件|文件|原始数据)|\b(?:I|we)\s+(?:have\s+)?(?:successfully\s+)?(?:run|ran|processed|executed|analyzed)\s+(?:the\s+)?(?:selected|attached|provided)\s+(?:file|data|attachment)s?\b/iu.test(answer);

function requestsPublication(instruction) {
    return publication.test(instruction) && !/(?:不用|不要|无需|先不|暂不|禁止|别)\s*(?:自动|再|把[^。！？\n]{1,18})?(?:保存|发布|安装)|\b(?:do not|don't|never)\s+(?:save|install|publish)\b/iu.test(instruction);
}

// Restrict the first pass only for self-contained file-based requests.
// A supplement or a request involving other workspace tools reopens the full set.
function reuseLast(instruction) {
    return /(?:使用|用|调用|运行)(?:上次|刚才|上一个|刚刚用过)(?:的)?(?:那个|这个)?(?:工具|应用|扩展|工作流)|\b(?:run|use|invoke) (?:the )?(?:same|previous|last) (?:tool|workflow|extension)\b/iu.test(instruction);
}

function focused(instruction, files, reuse = false) {
    if (reuse && (deferRun.test(instruction) || /(?:不要|不用|无需|禁止|别|先不|暂不)\s*(?:再|直接|自动)?(?:使用|用|调用|运行)|\b(?:do not|don't|never|without)\s+(?:use|using|run|invoke)\b/iu.test(instruction))) return false;
    return files.length > 0 && (reuse ? reuseLast(instruction) || /(?:使用|用|调用|运行)(?:已安装的?|本地的?|上次的?)[^。！？；\n]{1,52}(?:工具|应用|扩展|工作流)|\b(?:run|use|invoke)\b[^.!?\n]{0,60}\binstalled\b/iu.test(instruction) : requested(instruction)) &&
        !/文献|论文|实验记录|数据库|项目|工作区|目录|文件夹|绘图|画图|制图|作图|图表|搜索|联网|检索|查找|查询|导入|校准后再|修改结果|编辑结果|工作表|另存|画出|绘制|[Pp][Dd][Ff]|literature|papers?|records?|project|workspace|folder|chart|plot|search|import|research/iu.test(instruction);
}

function scope(session) {
    return {projectId: projectOf(session) || null, recordId: suggestedRecord(session) || null};
}

function visible(session, application) {
    if (!application?.scope) return false;
    const current = scope(session);
    return application.scope.projectId === current.projectId && application.scope.recordId === current.recordId;
}

function answersQuestion(question, reply, selected) {
    if (/[?？]/u.test(reply)) return false;
    const answer = reply.replace(/[。.!！]+$/u, '').trim();
    const field = answer.match(/^(?<name>列名|字段名?|单位|格式|分隔符|阈值|column(?: name)?|unit|format|delimiter|threshold)\s*(?:是|为|[:：=]|\bis\b)\s*(?<value>[^，。！？；,;\n]{1,64})$/iu);
    if (field && question.toLowerCase().includes(field.groups.name.toLowerCase())) return true;
    if (/列名|字段名|哪(?:一|几)?列|哪(?:一|几)?个字段|\b(?:column|field)(?: name)?\b/iu.test(question) &&
        /^(?:(?:列名|字段名?|数据列|(?:the )?column(?: name)?)\s*(?:是|为|[:：=]|\bis\b)\s*)?(?:[a-z][\w./%+-]{0,63}|[\p{L}\p{N}_ -]{1,50}列|"[^"\n]{1,64}"|“[^”\n]{1,64}”)$/iu.test(answer)) return true;
    if (/数值|多少|阈值|系数|单位|精度|\b(?:value|threshold|factor|units?|precision)\b/iu.test(question) &&
        /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?\s*[\p{L}°%µμ/²³·-]{0,16}$/iu.test(answer)) return true;
    return /文件|附件|\b(?:file|attachment)\b/iu.test(question) &&
        /^(?:已添加|已选|用这个|这个|就是这(?:个|份)|here it is|attached|use this)$/iu.test(answer) &&
        selected.some(ref => ref.kind === 'workflow_file' || ref.kind === 'workflow_result' && ref.filename);
}

function pendingQuestion(session, instruction, selected = []) {
    const pending = session.messages.at(-1)?.pendingApplication;
    const reply = instruction.trim();
    const continues = /^(?:(?:请\s*)?(?:继续|接着|按刚才(?:说的|的)?做)|(?:please\s+)?(?:continue|go ahead)\b)/iu;
    if (!pending || !visible(session, pending) || skip.test(reply)) return null;
    if (/^(?:请\s*)?(?:(?:先|暂时)\s*)?(?:取消|暂停|停止|改聊|换个话题|算了|cancel\b|stop\b)/iu.test(reply)) return null;
    return continues.test(reply) || answersQuestion(pending.question, reply, selected) ? pending : null;
}

function capability(library, application, workflow = library.resolve(application.ref)) {
    const {title, description, task} = workflow;
    const {inputs, outputs} = library.summary(workflow);
    return {ref: application.ref, title, description: description.slice(0, 550), task, inputs, outputs,
        localApplication: application};
}

async function build({library, session, instruction, specification, files, model, completeJSON, checkCurrent, signal}) {
    const fixtures = require('./chat-fixtures.cjs');
    const trials = fixtures.fixtures(files);
    const structures = requestsRun(instruction) ? await fixtures.structures(session,files,signal) : [];
    checkCurrent();
    const result = await design(library, {instruction, identity:{id:'local/chat-app-' + randomUUID(),version:'1.0.0'},
        ...(/\bgradio\b/iu.test(instruction) ? {interface:'gradio'} : {}),
        trials, chatApplication:{specification,structures,exampleFiles:trials.exampleFiles,files:files.map(({id,name,extension}) => ({id,name,extension}))}}, completeJSON, signal);
    checkCurrent();
    if (result.status === 'needs_input') return {status:'needs_input', question:result.message};
    const {draft, verification} = result;
    const toolDraft = {id:draft.id, revision:draft.revision,scope:scope(session)};
    if (verification.successRate !== 1) return {status:'unverified', toolDraft,
        error:verification.cases.length ? '本机样例验收未通过' : '缺少带预期结果的样例'};
    const {ref, verification:release} = await library.publish(toolDraft, signal, {beforeCommit:checkCurrent,unlisted:true});
    const application = {ref, scope:scope(session), verification:{model,
        authoredCases:release.cases.length - (release.standard?.cases.length || 0),
        ...(release.suite ? {suite:release.suite, standardCases:release.standard.cases.length} : {})}};
    return {status:'validated', application, toolDraft, capability:capability(library, application, draft.workflow)};
}

async function publish(library, session, application, checkCurrent, signal) {
    c.requireThat(visible(session, application), '请选择当前聊天已通过验收的应用');
    const workflow = library.resolve(application.ref);
    const verification = await library.testWorkflow(workflow, signal);
    c.requireThat(verification.successRate === 1, '此版本未通过本机验收');
    signal?.throwIfAborted();
    checkCurrent();
    return library.createAgent({format:'nexo.agent/1', id:workflow.id, version:workflow.version,
        title:workflow.title, description:workflow.description, category:'本地应用', workflow:application.ref});
}

module.exports = {focused, reuseLast, requested, requestsRun, claimsFileRun, requestsPublication, defersRun:instruction => deferRun.test(instruction),
    scope, visible, pendingQuestion, capability, build, publish};
