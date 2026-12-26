'use strict';

const c = require('./contract.cjs');
const {projectOf, suggestedRecord, summarize} = require('./chat-capabilities.cjs');

function recordOverview(record, retained) {
    const attached = (record.payload.agentResultIds || []).map(id => retained.get(id)).filter(resource =>
        resource?.project_id === record.project_id && resource.payload.source?.recordRefs?.some(ref => ref.id === record.id) &&
        resource.snapshot.analysis?.workflowRun);
    if (!attached.length) return {};
    const scalar = value => ['number', 'boolean', 'string'].includes(typeof value);
    const recent = attached.slice(-3).map(resource => {
        const run = resource.snapshot.analysis.workflowRun, outputs = {};
        for (const [port, value] of Object.entries(run.outputs)) {
            if (scalar(value) || value?.file) outputs[port] = value;
            else if (typeof value?.count === 'number') {
                const last = value.last ?? value.rows?.at(-1);
                outputs[port] = {count: value.count};
                if (scalar(last)) outputs[port].last = last;
                else if (c.object(last)) outputs[port].last = Object.fromEntries(Object.entries(last).filter(([, item]) => scalar(item)));
            }
        }
        return {resourceId: resource.id, receipt: run.receipt, agent: run.agent, source: run.origin, exampleId: run.exampleId,
            outputs, resultDigest: run.resultDigest};
    });
    return {attachedAgentRuns: {total: attached.length, recent}};
}

function install({handlers, current, store, research, state, saveSessions, publicSession, activeCalls, getRoot}) {
    function source(id, messageId, includeParameters = false) {
        const session = current(id);
        const message=session.messages.find(m=>m.id===messageId&&m.role==='assistant');
        const result=message?.marketResult;
        c.requireThat(result?.receipt, '此聊天中没有这条 Agent 运行结果');
        const library = store(), receipt = library.runReceipt(result.receipt), context = library.runContext(result.receipt, includeParameters);
        c.requireThat(receipt && receipt.workflow.digest === result.workflow?.digest &&
            receipt.workflow.id === result.workflow.id && receipt.workflow.version === result.workflow.version &&
            (!context || context.sessionId === (message.receiptSessionId||id)), '运行凭据与聊天不一致');
        if (receipt.contextDigest) {
            c.requireThat(context, '运行来源凭据缺失');
            const {parameters, ...metadata} = context;
            c.requireThat(c.digest(metadata) === receipt.contextDigest, '运行来源凭据校验失败');
        }
        if (includeParameters && receipt.parametersDigest) {
            c.requireThat(c.object(context?.parameters) && c.digest(context.parameters) === receipt.parametersDigest, '运行参数与凭据不符');
        }
        const scopes = new Set([projectOf(session), context?.projectId, result.savedRecord?.projectId].filter(Boolean));
        c.requireThat(scopes.size <= 1, '聊天的数据库已改变，请回到本次运行的数据库');
        return {session, result, library, receipt, context, projectId: [...scopes][0]};
    }

    function verifiedOutputs(library, receipt) {
        const outputs = library.runOutputs(receipt.id);
        c.requireThat(outputs && c.digest(outputs) === receipt.resultDigest, '运行输出无法通过凭据校验');
        return outputs;
    }
    function savedOutputs(id, messageId, run = source(id, messageId)) {
        return {...run, outputs:verifiedOutputs(run.library, run.receipt)};
    }
    const methods = require('./run-method.cjs');
    const history = (id,messageId) => methods.history(id,messageId,(session,message)=>source(session,message,true));
    require('./tool-habits.cjs').install(handlers,store,history);
    handlers.marketMethodPreview = ({id,messageId}) => methods.preview(history(id,messageId));
    handlers.marketCreateMethod = async ({id,messageId,inChat,...settings}) => {
        const session=current(id);
        const check=()=>c.requireThat(session.agentPermission!=='read_only' && !activeCalls?.has(id) &&
            current(id)===session && session.messages.some(m=>m.id===messageId),'请在可编辑的原聊天中完成当前任务后重试。');
        if(inChat)check();
        const draft=await methods.draft(history(id,messageId),settings,store(),[id,messageId]);
        if(!inChat)return draft;
        check();
        if(!session.messages.some(m=>m.toolDraft?.id===draft.id)){
            session.messages.push({id:require('node:crypto').randomUUID(),role:'assistant',kind:'agent',createdAt:Date.now(),
                text:'已从本次分析建立「'+draft.workflow.title+'」草稿。可以发送“测试工具草稿”或添加文件后试跑。',
                toolDraft:{id:draft.id,revision:draft.revision,scope:require('./chat-applications.cjs').scope(session)}});
            session.updatedAt=Date.now();
            await saveSessions();
        }
        return {id:draft.id,session:publicSession(session)};
    };

    handlers.marketInputEvidence = async ({id,messageId,port}) => {
        const {library,receipt,context,result,session} = source(id,messageId,true);
        const workflow = library.resolve(receipt.workflow);
        const link = workflow.resultCard?.sources?.find(item=>item.input === port);
        c.requireThat(link && c.own(receipt.inputs,port), '请选择本次运行声明的输入依据');
        const fingerprint = receipt.inputs[port].sha256;
        const page = link.page ?? context?.parameters?.[link.pageInput];
        const location = Number.isSafeInteger(page) && page > 0 ? {page} : {};
        if (link.rowsFrom) {
            const card = result.resultCard && c.digest(result.resultCard) === receipt.cardDigest ? result.resultCard
                : require('./result-card.cjs').present(workflow,verifiedOutputs(library,receipt));
            const anchor = card.sources.find(item=>item.input === port);
            location.rows = anchor.rows;
            if (anchor.totalRows) location.totalRows = anchor.totalRows;
        }
        const example = context?.origin === 'example' && workflow.examples?.find(item=>item.id === context.exampleId);
        if (workflow.inputs[port].type === 'file') {
            let file = example?.inputs?.[port];
            const key = context?.attachments?.[port];
            if (!file && key && context.origin === 'chat') {
                const upstream = require('./artifact-edits.cjs').references(session).find(ref=>ref.id === key);
                if (upstream) file = savedOutputs(id,upstream.messageId).outputs[upstream.port];
                const stored = session.workflowAttachments?.find(item=>item.id === key);
                if (!file && stored && /^[\da-f-]{36}$/i.test(id) && /^[\da-f-]{36}$/i.test(key)) {
                    const path = require('node:path');
                    const local = path.join(getRoot(),'projects',id,'workflow-files',key,path.basename(stored.name));
                    if (stored.path === local && stored.sha256 === fingerprint) {
                        try {
                            const bytes = await require('./service.cjs').readBytes(local,c.limits.file);
                            file = {name:stored.name,base64:bytes.toString('base64')};
                        } catch (error) { if (error.code !== 'ENOENT') throw error; }
                    }
                }
            }
            if (!file) return {kind:'select',name:receipt.inputs[port].name,sha256:fingerprint,...location};
            const bytes=Buffer.from(file.base64,'base64');
            c.requireThat(c.sha256(bytes) === fingerprint, '原件与运行指纹不符');
            return {kind:'file',name:file.name,base64:file.base64,sha256:fingerprint,...location};
        }
        const value = example ? example.inputs[port] : context?.parameters?.[port];
        c.requireThat(value !== undefined && c.digest(value) === fingerprint, '找不到与运行指纹一致的原始参数');
        const parameters = {kind:'parameters', name:link.label, text:JSON.stringify(value,null,2), sha256:fingerprint};
        if (c.object(value) && Object.keys(value).length > 0 && Object.keys(value).length <= 64 &&
            Object.values(value).every(item => item === null || ['number','boolean','string'].includes(typeof item))) {
            const properties = workflow.inputs[port].properties || {};
            const order = [...new Set([...Object.keys(properties), ...Object.keys(value)])].filter(key => c.own(value,key));
            parameters.fields = order.map(key => {
                const spec = c.own(properties,key) ? properties[key] : {};
                return {key, label:spec.description || key, ...(spec.unit ? {unit:spec.unit} : {})};
            });
        }
        return parameters;
    };
    handlers.marketParticlePreview = ({id,messageId}) =>
        require('./particle-preview.cjs').preview(getRoot(), savedOutputs(id,messageId));
    handlers.marketResultPreview = ({id, messageId, includeImage=true}) => {
        const run = source(id, messageId);
        const {library, receipt, context, result} = run;
        const workflow = library.resolve(receipt.workflow);
        let outputs;
        const files = () => outputs ??= savedOutputs(id, messageId, run).outputs;
        // New receipts bind the bounded presentation to the run. Older chats can
        // rebuild it from the archived outputs without changing their history.
        const preview = receipt.previewDigest && result.preview && c.digest(result.preview) === receipt.previewDigest
            ? result.preview : summarize(workflow, files()).summary;
        const editedPort=receipt.edit?.port;
        const imagePorts=result.ports?.filter(port=>!editedPort || port.port===editedPort) || [];
        const resultCard = workflow.resultCard && (result.resultCard && receipt.cardDigest === c.digest(result.resultCard)
            ? result.resultCard : require('./result-card.cjs').present(workflow,files()));
        return {preview, inputs:receipt.inputs, workflow:receipt.workflow, ...(resultCard ? {resultCard} : {}),
            ...(includeImage && result.presentation !== 'data' && imagePorts.some(port=>/\.(?:png|jpe?g|tiff?|webp|bmp)$/iu.test(port.name||''))
                ? require('./run-summary.cjs').previewImage(files(),editedPort) : {}),
            title:context?.title || result.title || workflow.title, origin:context?.origin || 'legacy'};
    };

    handlers.marketReadArchivedExport = async ({project_id, resourceId, port}) => {
        const resource = await research.resource(project_id, resourceId);
        const run = resource.snapshot.analysis?.workflowRun;
        c.requireThat(run?.receipt && resource.payload.source?.agentReceipt === run.receipt, '归档结果缺少运行凭据');
        const library = store(), receipt = library.runReceipt(run.receipt);
        c.requireThat(receipt && receipt.resultDigest === run.resultDigest &&
            c.digest(receipt.workflow) === c.digest(run.workflow),
            '归档与原始运行凭据不一致');
        const outputs = verifiedOutputs(library, receipt);
        let bytes;
        if (port === undefined) {
            bytes = require('../data/provenance.cjs').workflowBytes(receipt,outputs);
        } else {
            c.requireThat(typeof port === 'string' && Object.hasOwn(run.outputFiles || {}, port) &&
                typeof outputs[port]?.base64 === 'string', '该输出端口没有可导出的文件');
            bytes = Buffer.from(outputs[port].base64, 'base64');
            c.requireThat(c.sha256(bytes) === run.outputFiles[port].sha256, '文件与归档校验值不一致');
        }
        c.requireThat(bytes.length <= 23 * 1024 ** 2, '单个导出超过 23 MiB，请分别保存结果文件');
        return {base64:bytes.toString('base64')};
    };

    handlers.marketResultDestinations = async ({id, messageId, project_id}) => {
        const run = source(id, messageId);
        c.requireThat(!run.projectId || !project_id || run.projectId === project_id, '请选择本次运行所属的数据库');
        const projectId = run.projectId || project_id;
        const notebook = await state(projectId ? {project_id: projectId} : {});
        const projects = notebook.projects.filter(p => !run.projectId || p.id === run.projectId)
            .map(p => ({id: p.id, title: p.payload.name}));
        const records = notebook.records.filter(r => r.project_id === projectId && ['experiment', 'operation', 'test'].includes(r.kind) &&
            ['draft', 'confirmed'].includes(r.state) && r.payload.entryType !== 'protocol' && r.payload.status !== 'archived')
            .map(r => ({id: r.id, title: r.payload.name, revision: r.revision}));
        const inContext = run.context ? run.context.suggestedRecord : suggestedRecord(run.session);
        return {projects, records, projectId, fixedProject: Boolean(run.projectId),
            suggestedRecord: records.find(r => r.id === inContext)?.id};
    };

    handlers.marketSaveResultToRecord = async ({id, messageId, project_id, record_id, expected_revision, newProjectName, newRecordName}) => {
        const {projectId, result, library, receipt, context} = source(id, messageId, true);
        const validName = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 300;
        const creatingProject = newProjectName !== undefined;
        const creatingRecord = newRecordName !== undefined;
        c.requireThat(creatingProject ? !project_id && validName(newProjectName) && creatingRecord :
            typeof project_id === 'string' && project_id, '请选择数据库或输入新数据库名称');
        c.requireThat(creatingRecord ? !record_id && !expected_revision && validName(newRecordName) :
            typeof record_id === 'string' && record_id && Number.isInteger(expected_revision) && expected_revision > 0,
            '请选择实验记录或输入新记录名称');
        c.requireThat(!projectId || project_id === projectId || (creatingProject && result.savedRecord?.projectId === projectId),
            '请选择本次运行所属的数据库');
        const workflow = library.resolve(receipt.workflow), outputs = verifiedOutputs(library, receipt);
        const argumentsUsed = context?.parameters;
        const {summary,resultCard} = summarize(workflow, outputs);
        const files = {};
        for (const [port, value] of Object.entries(outputs)) {
            if (workflow.outputs[port].schema.type === 'file') {
                const bytes = Buffer.from(value.base64, 'base64');
                files[port] = {name: value.name, bytes: bytes.length, sha256: c.sha256(bytes)};
            }
        }
        const run = {receipt: receipt.id, createdAt: receipt.createdAt, title: context?.title || result.title,
            agent: context?.agent || null, workflow: receipt.workflow, origin: context?.origin || 'legacy',
            exampleId: context?.exampleId, inputs: receipt.inputs, parameters: argumentsUsed, parametersDigest: receipt.parametersDigest,
            attachments: context?.attachments, outputs: summary, outputFiles: files, resultDigest: receipt.resultDigest,
            ...(resultCard ? {resultCard} : {}), ...(context?.application ? {application:context.application} : {}),
            ...(receipt.edit ? {edit:receipt.edit} : {})};
        const saved = await research.archiveMarketResult({project_id, record_id, expected_revision,
            newProjectName, newRecordName, requiredProject: projectId, chatId: id, messageId, run});
        result.savedRecord = {projectId: saved.record.project_id, id: saved.record.id, title: saved.record.payload.name};
        await saveSessions();
        return {savedRecord: result.savedRecord, record: saved.record, reused: saved.reused};
    };
    return savedOutputs;
}

module.exports = {install, recordOverview};
