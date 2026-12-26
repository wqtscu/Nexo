'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const c = require('./contract.cjs');
const {summarize} = require('./run-summary.cjs');
const locales = require('../../shared/locales/ui.json');
const {localInputs, readBytes} = require('./service.cjs');
const {relevance, terms, compare} = require('./plan.cjs');

function references(session) {
    return (session.workflowAttachments || []).map(({id, name}) => ({
        id, kind: 'workflow_file', title: name, filename: name, detail: 'Agent 输入文件',
    }));
}

async function attach(session, root, paths, inline=false) {
    c.requireThat(Array.isArray(paths) && paths.length > 0 && paths.length <= 12, '一次最多选择 12 个文件');
    c.requireThat(/^[0-9a-f-]{36}$/i.test(session.id), '聊天标识无效');
    const base = path.join(root, 'projects', session.id, 'workflow-files');
    const saved = [];
    try {
        for (const original of [...new Set(paths)]) {
            const name=inline?original.name:path.basename(original);
            const bytes=inline?null:await readBytes(original,c.limits.file);
            const file=inline?original:{name,base64:bytes.toString('base64')};
            c.assertValue(file,{type:'file'},'附件');
            c.requireThat(!require('../runtime/secrets.cjs').privateName(name),'请勿添加包含凭据的文件。');
            const content=bytes||Buffer.from(file.base64,'base64');
            const id = randomUUID(), directory = path.join(base, id);
            const entry = {id, name, path: path.join(directory, name), sha256: c.sha256(content)};
            await fs.mkdir(directory, {recursive: true, mode: 0o700});
            saved.push(entry);
            await fs.writeFile(entry.path, content, {flag: 'wx', mode: 0o600});
            // Private locator beside the snapshot, never in a workflow port or exported recipe.
            if(!inline)await fs.writeFile(path.join(directory, '.nexo-source.json'),
                JSON.stringify({original: path.resolve(original), sha256: entry.sha256}), {flag:'wx',mode:0o600});
        }
    } catch (error) {
        await Promise.allSettled(saved.map(entry => fs.rm(path.dirname(entry.path), {recursive: true, force: true})));
        throw error;
    }
    (session.workflowAttachments ??= []).push(...saved);
    const added = new Set(saved.map(item => item.id));
    return references(session).filter(item => added.has(item.id));
}

function describeFile({id, filename, messageId, port}) {
    return {
        id, name: filename, extension: path.extname(filename).slice(1).toLowerCase(),
        ...(messageId ? {messageId,port} : {}),
    };
}

async function context(library, session, selected, instruction, pinned, {allowLocalApplications = false} = {}) {
    const files = selected.map(describeFile);
    const query = terms(instruction), preferred = session.marketAgent?.ref?.digest || session.preferredAgentRef?.digest;
    const entries = library.installedAgents().map(({agent, ref}) => ({agent, ref, workflow: library.resolve(agent.workflow)}));
    const measured = await library.measurements(entries.map(item => item.workflow));
    const groups = new Map(), missing = [], signatures=new Map();
    let selectedModels;
    for (const {agent, ref, workflow} of entries) {
        if (pinned && ref.digest !== pinned && ref.id !== pinned) continue;
        const score = relevance(query, {...workflow, title: `${agent.title} ${workflow.title}`,
            description: `${agent.description} ${workflow.description}`});
        const models = Object.values(workflow.inputs).some(c.isModelPort) ? library.modelConfiguration(agent.workflow) : null;
        if (ref.digest===session.marketAgent?.ref?.digest) selectedModels=models;
        const unsupplied = Object.entries(workflow.inputs).filter(([port, spec]) => spec.type === 'file' && !models?.files[port] &&
            !files.some(file => !spec.extensions || spec.extensions.includes(file.extension)));
        if (unsupplied.length) {
            if (score || ref.digest === preferred) missing.push({title: agent.title, relevance: score,
                files: Object.fromEntries(unsupplied.map(([port, spec]) => [port, spec.extensions || []]))});
            continue;
        }
        const {verification, inputs, outputs, task} = library.summary(workflow, measured.get(agent.workflow.digest));
        if (verification && verification.successRate !== 1) continue;
        if (!groups.has(task)) groups.set(task, []);
        const preferences=library.toolPreferences?.effective(ref,projectOf(session));
        if(Array.isArray(workflow.nodes)&&!models&&!preferences?.entries.length&&ref.digest!==preferred&&!pinned&&
           !instruction?.includes(agent.title)&&!instruction?.includes(agent.id)){
            signatures.set(ref.digest,require('./tool-graph.cjs').fingerprint(workflow));
        }
        groups.get(task).push({ref, ...(preferences?.entries.length ? {userPreferences:{parameters:preferences.parameters,notes:preferences.notes}} : {}), title: agent.title, description: agent.description.slice(0, 550), task,
            inputs, outputs, verification, relevance: score, ...(models ? {modelDefaults:{parameters:models.parameters,
                files:Object.fromEntries(Object.entries(models.files).map(([port,file])=>[port,file.name]))}} : {})});
    }
    const capabilities = [...groups.values()].sort((a, b) => Math.max(...b.map(item => item.relevance)) - Math.max(...a.map(item => item.relevance)))
        .flatMap(items => items.sort((a, b) => compare(a, b, 'quality')));
    if (allowLocalApplications && !pinned) {
        const applications = require('./chat-applications.cjs');
        const published = new Set(entries.map(({agent}) => agent.workflow.digest));
        const choices = [];
        for (let index=session.messages.length-1;index>=0;index--) {
            const {localApplication}=session.messages[index];
            if (!localApplication?.ref || !applications.visible(session, localApplication) || published.has(localApplication.ref.digest)) continue;
            // A restored chat can outlive its local workflow database.
            try { choices.push(applications.capability(library, localApplication)); } catch { continue; }
            published.add(localApplication.ref.digest);
            if (choices.length === 24) break;
        }
        capabilities.unshift(...choices);
    }
    // A chat-local workflow and its published Agent have different refs. Only
    // match a previous run through the actual workflow digest, never its title.
    const previous = !pinned && require('./chat-applications.cjs').reuseLast(instruction)
        && session.messages?.findLast(m=>m.marketResult?.receipt && m.marketResult.workflow?.digest)?.marketResult.workflow.digest;
    const lastRun = previous ? capabilities.find(item=>item.localApplication
        ? item.ref.digest===previous
        : entries.some(entry=>entry.ref.digest===item.ref.digest && entry.agent.workflow.digest===previous)) : undefined;
    const preferredIndex=capabilities.findIndex(item=>item.ref.digest===(lastRun?.ref.digest||preferred));
    if (preferredIndex > 0) capabilities.unshift(...capabilities.splice(preferredIndex,1));
    const seen=new Set();
    const unique=capabilities.filter(item=>{
        const key=signatures.get(item.ref.digest);
        if(!key)return true;
        if(seen.has(key))return false;
        seen.add(key);return true;
    });
    return {files, capabilities:unique.slice(0,24), preferred, instruction,
        ...(previous ? {previousWorkflow:previous, previousAgent:lastRun?.ref.digest} : {}),...(selectedModels ? {selectedModels} : {}),
        missing: missing.sort((a, b) => b.relevance - a.relevance).slice(0, 6)};
}

function localCommand(available, text) {
    // Preserve explicit alternative baselines and refusals. A request to
    // leave the input alone is already satisfied by read-only analysis.
    const intent = text.replace(/(?:请)?(?:不要|不得|禁止|别)(?:修改|覆盖|更改)(?:我的|任何)?(?:原始|源|原)(?:文件|数据|附件)/g,'')
        .replace(/(?:容量保持率的?)?(?:计算基准|基准(?:圈)?(?:是|为)什么)/g,'');
    if(available?.files.length===1 && /^ndax?$/.test(available.files[0].extension) &&
       /质控|分析|检查|计算|运行|保持率|重试|再试一次|analy[sz]e|retention|quality check/i.test(text) &&
       !/不要|不得|禁止|别运行|别分析|无需|先不|暂不|取消|仅|只|怎么|如何|为什么|对比|比较|基准|改用|换成|第.{0,4}圈|绘|画|出图|建[立个]|创建|开发|don't|do not|how|plot|build|compare/i.test(intent)){
        const candidates=available.capabilities.filter(x=>x.task==='battery/neware-retention' &&
          x.ref.id==='nexo/neware-review' && (!available.preferred||x.ref.digest===available.preferred));
        if(candidates.length===1)return {agentDigest:candidates[0].ref.digest,files:[{port:'file',id:available.files[0].id}],parameters:{}};
    }
    if (available?.files.length===1 && /^(?:请|帮我)?(?:使用|运行|调用|用一下|用工具)/.test(intent.trim()) &&
        !/(?:不|别|取消|暂缓|仅|只|安装|更改|怎么|如何|比较|对比|参数|保存|改成|修改|然后|再用|并且)/.test(intent)) {
        const [file]=available.files;
        const matches=available.capabilities.filter(c=>!c.localApplication&&c.ref.id!=='nexo/stem-columns'&&c.ref.id!=='nexo/neware-review'&&
            (c.title?.length>=3&&intent.includes(c.title)||intent.includes(c.ref.id))&&Object.keys(c.inputs).length===1);
        if(matches.length===1){
            const [port,spec]=Object.entries(matches[0].inputs)[0];
            if(spec.extensions?.includes(file.extension))return {agentDigest:matches[0].ref.digest,files:[{port,id:file.id}],parameters:{}};
        }
    }
    const stem = require('./stem-workflow.cjs');
    if (available?.files.length !== 1 || available.files[0].extension !== 'dm4' || !stem.asksToRun(text)) return null;
    const [file] = available.files;
    const candidates = available.capabilities.filter(item => item.task === stem.task &&
        (!available.preferred || item.ref.digest === available.preferred) &&
        Object.keys(item.inputs).length === 1 && item.inputs.file?.extensions?.includes('dm4') &&
        item.outputs.summary?.semantic === 'microscopy/stem-summary');
    if (candidates.length !== 1) return null;
    return {agentDigest:candidates[0].ref.digest, files:[{port:'file', id:file.id}], parameters:{}};
}

function projectOf(session) {
    return require('../research/research-workspace.cjs').projectOf(session) || session.databaseContext?.snapshot?.project?.id;
}

function suggestedRecord(session) {
    if (session.experimentContext?.recordId) return session.experimentContext.recordId;
    const selected = session.databaseContext?.snapshot?.records?.map(r => r.id) ||
        session.labRecords?.records?.map(r => r.record_id) || [];
    const distinct = [...new Set(selected.filter(Boolean))];
    if (distinct.length === 1) return distinct[0];
}

function runSource(session, origin, details = {}) {
    return {sessionId: session.id, projectId: projectOf(session), suggestedRecord: suggestedRecord(session), origin, ...details};
}

function marketText(key, language, ...values) {
    const template = locales[language]?.[key] || key;
    let index = 0;
    return values.length ? template.replace(/%@|%ld/g, () => String(values[index++])) : template;
}

function description(agent, result, language = 'zh-Hans', title = agent.title) {
    const ports = result.ports;
    if (result.resultCard) {
        const dictionary = locales[language] || {};
        const show = text => Object.hasOwn(dictionary,text) ? dictionary[text] : text;
        const lines = result.resultCard.fields.map(field => {
            const value = typeof field.value === 'string' ? show(field.value) : field.value ?? '—';
            return show(field.label) + ' · ' + value + (field.unit ? ' ' + field.unit : '');
        });
        return {kind:'workflow_result', text:[`**${title} v${agent.version}**`, ...lines].join('\n\n'),
            marketResult:{receipt:result.receipt.id, ports, workflow:result.workflow, inputs:result.receipt.inputs,
                title:agent.title, preview:result.summary, resultCard:result.resultCard}};
    }
    const details = [];
    const {retention, excluded} = result.summary;
    if (Number.isInteger(retention?.count) && Number.isInteger(excluded?.count)) {
        details.push(marketText('%ld 个完整循环 · %ld 个排除循环', language, retention.count, excluded.count));
        const first=retention.rows?.[0],last=retention.rows?.at(-1);
        if(first?.reference_cycle && Number.isFinite(last.retention_percent)){
            details.push('放电容量保持率 = 本圈放电容量（mAh）÷ 同一电芯基准圈放电容量（mAh）× 100%。');
            for(const row of retention.rows.slice(0,3))if(Number.isFinite(row.discharge_capacity_mAh)&&Number.isFinite(row.retention_percent)&&row.reference_cycle)details.push('第 '+row.cycle_index+' 圈 · 放电 '+Number(row.discharge_capacity_mAh.toPrecision(6))+' mAh · 相对第 '+row.reference_cycle+' 圈 '+Number(row.retention_percent.toFixed(3))+'%');
        }
        for (const row of excluded.rows?.slice(0,3) || []) {
            if (!Number.isInteger(row.cycle_index) || !row.reason) continue;
            const rows = row.source_rows;
            const evidence = Array.isArray(rows) && rows.length && rows.every(Number.isInteger)
                ? ' · 原始记录号 ' + rows.slice(0,8).join('、') + (rows.length>8 ? '…' : '') : '';
            details.push('排除第 '+row.cycle_index+' 圈 · '+String(row.reason).slice(0,160)+evidence);
        }
        if (!retention.count) {
            const reasons = new Set((excluded.rows || []).map(row => row.reason).filter(Boolean));
            for (const reason of reasons) details.push(marketText(reason, language));
        }
    }
    for (const [port, value] of Object.entries(result.summary)) {
        if (port === 'summary' && Number.isInteger(value?.candidate_count) && Array.isArray(value.lattice_rows)) {
            details.push(language === 'en' ? `${value.candidate_count} candidate atomic columns` : `候选原子列 ${value.candidate_count} 个`);
            if (!value.candidate_count) details.push('当前阈值下未检出候选点。周期取向与单点检测独立，不能据此判断样品没有晶格。');
            if (value.display_source==='raw_pixels') {
                details.push('原始 DM4 像素逐点映射 · '+(value.display==='gold'?'暖金':'灰度')+' · '+value.width_px+' × '+value.height_px+' px');
            } else if (value.display==='principal') {
                const row=value.principal_row;
                details.push(row?'主条纹方向 '+row.angle_deg+'°，间距 '+(row.spacing_nm==null?row.spacing_px+' px':row.spacing_nm+' nm')+'，'+row.supporting_tiles+'/'+row.examined_tiles+' 个分区支持。':'分区证据不足，未指定主条纹方向。');
                details.push('方向相对图像水平向右逆时针计。多个傅里叶峰不能直接当作多个晶体取向。');
            } else if (value.lattice_rows.length) {
                const numbers = value.lattice_rows.map(row => `${row.angle_deg}° (${row.spacing_nm ?? row.spacing_px} ${row.spacing_nm == null ? 'px' : 'nm'})`).join(' · ');
                details.push((language === 'en' ? 'Projected row directions ' : '图像平面内的晶格条纹取向 ') + numbers);
            }
            continue;
        }
        if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
            details.push(port + ' · ' + String(value));
        } else if (value?.rows?.[0]?.area_um2 !== undefined && value.count === 1) {
            details.push(marketText('区域面积 %@ µm²', language, value.rows[0].area_um2));
        } else if (value?.file) {
            details.push(value.file);
        } else if (value?.count !== undefined && !result.summary.retention) {
            const total = value.count === 1 ? marketText('1 条', language) : marketText('%ld 条', language, value.count);
            details.push(port + ' · ' + total);
        }
    }
    return {kind: 'workflow_result',
        text: [`**${title} v${agent.version}** · ${Math.round(result.milliseconds)} ms`, ...details].join('\n\n'),
        marketResult: {receipt: result.receipt.id, ports, workflow: result.workflow, inputs: result.receipt.inputs,
            title: agent.title, preview: result.summary}};
}

async function run(library, agent, inputs, signal, completed, source) {
    const chatContext = source && {...source, agent: c.refOf(agent), title: agent.title};
    const result = await library.run({ref: agent.workflow, inputs, keepOutputs: true, chatContext}, signal, completed);
    return result;
}

async function runSelected(library, session, allowed, args, signal, completed, language, displayTitle, readArtifact) {
    const choice = allowed.capabilities.find(item => item.ref.digest === args.agentDigest);
    c.requireThat(choice, '请选择当前聊天可用的 Agent 版本');
    const application = choice.localApplication;
    if (application) c.requireThat(require('./chat-applications.cjs').visible(session, application), '此应用属于另一个研究上下文');
    const agent = application ? library.resolve(choice.ref) : library.resolveAgent(choice.ref);
    const slots = args.files || [];
    c.keys(args.parameters || {}, Object.keys(choice.inputs).filter(port => choice.inputs[port].type !== 'file'), 'Agent 参数');
    const files = {}, artifacts = {};
    for (const {port, id} of slots) {
        const ref = allowed.files.find(file => file.id === id);
        c.requireThat(ref && choice.inputs[port]?.type === 'file' && !c.own(files,port) && !c.own(artifacts,port),
            '请选择本条消息所引用的文件和对应输入端口');
        if (ref.messageId) artifacts[port] = readArtifact(session,ref);
        else {
            const file = session.workflowAttachments.find(item => item.id === id);
            files[port] = file.path;
        }
    }
    const inputs = {...await localInputs({...choice.userPreferences?.parameters,...args.parameters}, files),...artifacts};
    const evidence={};
    for (const {port, id} of slots) {
        if (!c.own(files,port)) continue;
        const stored = session.workflowAttachments.find(item => item.id === id);
        const bytes=Buffer.from(inputs[port].base64, 'base64');
        c.requireThat(c.sha256(bytes) === stored.sha256, '附件内容已改变，请重新选择文件');
        const flags=require('./chat-fixtures.cjs').tableEvidence(bytes,path.extname(stored.name||'').slice(1).toLowerCase());
        if (flags) evidence[port]=flags;
    }
    const source = runSource(session, 'chat', {attachments: Object.fromEntries(slots.map(({port, id}) => [port, id]))});
    const value = application
        ? await library.run({ref:choice.ref, inputs, keepOutputs:true,
            chatContext:{...source, title:agent.title, application:application.verification}}, signal, completed)
        : await run(library, agent, inputs, signal, completed, source);
    if (!application && session.agentPermission !== 'read_only' && allowed.instruction && !require('./tool-conversation.cjs').transient.test(allowed.instruction)) {
        const stated = require('./tool-conversation.cjs').parseAssignments(allowed.instruction,choice.inputs,false);
        const used = Object.fromEntries(Object.entries(stated).filter(([key,value])=>inputs[key]===value));
        if (Object.keys(used).length) library.toolPreferences?.observe(choice.ref,used,projectOf(session));
    }
    const title = !application && displayTitle ? await displayTitle(agent, choice.ref, language) : agent.title;
    const message = description(agent,value,language,title);
    let particleStats;
    const particle = require('./particle-preview.cjs');
    if (particle.original(null,session,value.receipt,source.attachments)) {
        const valid = particle.measurements(value.outputs);
        if (valid) {
            message.marketResult.particlePreview=true;
            const {particles,...stats}=valid;
            particleStats=stats;
        }
    }
    if (args.presentation === 'data') message.marketResult.presentation='data';
    return {message, result: {agent: agent.title, version: agent.version,
        workflow: value.workflow, receipt: value.receipt.id, outputs: value.summary,
        ...(Object.keys(evidence).length?{tableEvidence:evidence}:{}), ...(particleStats?{particleStats}:{})}};
}

module.exports = {references, attach, context, describeFile, localCommand, run, marketText, description, runSelected, summarize, runSource, projectOf, suggestedRecord};
