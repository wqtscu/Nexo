'use strict';

const c = require('./contract.cjs');

// Reconstruct connections from the recorded input references. Equal bytes alone do not
// establish that one run used another run's output.
function history(id, messageId, read) {
    const steps = [], byMessage = new Map(), visiting = new Set(), inputs = new Map(), attachments = new Map();
    let references;
    function visit(message) {
        if (byMessage.has(message)) return byMessage.get(message);
        c.requireThat(!visiting.has(message) && steps.length + visiting.size < c.limits.nodes, '运行链过长或存在循环');
        visiting.add(message);
        const {session, library, receipt, context} = read(id, message);
        c.requireThat(!receipt.edit, '此结果包含运行后的手动编辑。请从编辑前的运行建立方法。');
        const workflow = library.resolve(receipt.workflow);
        const graph = c.graph(workflow, library.resolve);
        const bindings = {};
        const links = context?.attachments || {};
        for (const [port,spec] of Object.entries(workflow.inputs)) {
            const input = receipt.inputs[port], link = links[port];
            c.requireThat(input?.sha256, '运行凭据缺少输入指纹');
            if (typeof link === 'string' && link.startsWith('workflow-result:')) {
                references ??= new Map(require('./artifact-edits.cjs').references(session).map(ref=>[ref.id,ref]));
                const upstream = references.get(link);
                c.requireThat(upstream, '此方法引用的上游聊天结果已不可用');
                const parent = visit(upstream.messageId);
                c.requireThat(parent.fingerprints[upstream.port] === input.sha256, '上游结果与本次运行输入的指纹不符');
                bindings[port] = {from:parent.node + '.' + upstream.port};
            } else {
                const attachment = link && spec.type === 'file' ? link + ':' + c.digest(spec) : null;
                const previous = attachments.get(attachment);
                let key = previous?.key;
                if (!previous) {
                    key = port;
                    for (let n=2; inputs.has(key); n++) key = port.slice(0,34) + '_' + n;
                    const value = context?.parameters?.[port];
                    const pinnable = context?.parameters !== undefined && ['string','number','integer','boolean'].includes(spec.type) &&
                        value !== undefined && value !== null && c.digest(value) === input.sha256 && (typeof value !== 'string' || value.length <= 512);
                    inputs.set(key,{key, spec, ...(pinnable ? {value} : {})});
                    if (attachment) attachments.set(attachment,{key,sha256:input.sha256});
                } else {
                    c.requireThat(previous.sha256 === input.sha256, '复用的附件与运行输入指纹不符');
                }
                bindings[port] = {from:'inputs.' + key};
            }
        }
        const outputs = library.runOutputs(receipt.id);
        c.requireThat(outputs && c.digest(outputs) === receipt.resultDigest, '运行输出与凭据不符');
        const fingerprints = Object.fromEntries(Object.entries(outputs).map(([port,value])=>[port,
            workflow.outputs[port].schema.type === 'file' ? c.sha256(Buffer.from(value.base64,'base64')) : c.digest(value)]));
        const run = {node:'step' + (steps.length + 1), workflow, ref:receipt.workflow, bindings,
            trace:receipt.trace.map(event=>event.title), fingerprints, recorded: Boolean(context)};
        c.requireThat(graph.order.length > 0, '运行没有可复用的步骤');
        visiting.delete(message);
        byMessage.set(message,run);
        steps.push(run);
        return run;
    }
    const last = visit(messageId);
    return {steps, inputs, last};
}

function preview(chain) {
    return {title:chain.last.workflow.title, steps:chain.steps.map(({workflow,ref,trace})=>({title:workflow.title, ref, trace})),
        inputs:[...chain.inputs.values()].map(({key,spec,...saved})=>({key,type:spec.type,label:spec.description || key,...saved})),
        limitedHistory:chain.steps.some(step=>!step.recorded)};
}

function methodCard(last, fixed) {
    if (!last.workflow.resultCard) return {};
    const card = structuredClone(last.workflow.resultCard);
    if (card.sources) card.sources = card.sources.flatMap(item => {
        const from = last.bindings[item.input].from;
        if (!from.startsWith('inputs.') || fixed.has(from.slice(7))) return [];
        const source = {...item,input:from.slice(7)};
        if (source.pageInput) {
            const page = last.bindings[source.pageInput].from;
            if (!page.startsWith('inputs.')) return [];
            source.pageInput = page.slice(7);
            if (fixed.has(source.pageInput)) {
                source.page = fixed.get(source.pageInput);
                delete source.pageInput;
            }
        }
        return [source];
    });
    return {resultCard:card};
}

// Only method authors' existing examples and independent checks are eligible for
// sharing. Actual chat inputs, outputs, names and local paths never become examples.
async function publicExamples(chain, fixed, library) {
    const finalCases = chain.last.workflow.examples || [];
    const examples = [], cache = new Map(), steps = [...chain.steps].reverse();
    const equal = (a,b) => c.canonical(a) === c.canonical(b);
    for (const finalCase of finalCases) {
        const required = new Map([...fixed].map(([port,value])=>['inputs.'+port,value]));
        let valid = true;
        for (const step of steps) {
            const candidates = step === chain.last ? [finalCase] : (step.workflow.examples || []);
            const bindings = Object.entries(step.bindings);
            let sample;
            for (const candidate of candidates) {
                const proposed = new Map(required);
                if (!bindings.every(([port,{from}])=>{
                    const value = candidate.inputs[port];
                    if (proposed.has(from) && !equal(proposed.get(from),value)) return false;
                    proposed.set(from,value);
                    return true;
                })) continue;
                if (step !== chain.last) {
                    const key = step.ref.digest + ':' + candidate.id;
                    if (!cache.has(key)) {
                        try {
                            const {outputs} = await library.runWorkflow(step.workflow,candidate.inputs);
                            cache.set(key,Object.fromEntries(Object.entries(outputs).map(([port,value])=>[port,c.digest(value)])));
                        } catch {cache.set(key,null);}
                    }
                    const outputs = cache.get(key);
                    if (!outputs || Object.keys(step.workflow.outputs).some(port=>{
                        const source = step.node + '.' + port;
                        return required.has(source) && outputs[port] !== c.digest(required.get(source));
                    })) continue;
                }
                sample=candidate;
                break;
            }
            if (!sample) { valid=false; break; }
            for (const [port,{from}] of bindings) required.set(from,sample.inputs[port]);
        }
        if (valid) {
            const external = Object.fromEntries([...chain.inputs.keys()].filter(key=>!fixed.has(key)).map(key=>[key,required.get('inputs.'+key)]));
            examples.push({id:finalCase.id, inputs:external, checks:finalCase.checks});
        }
    }
    return examples;
}

async function draft(chain, {title, identifier, fixedInputs = [], requestId}, library, sourceKey) {
    c.requireThat(typeof identifier === 'string' && c.identifier.test(identifier), '请填写作者/方法标识');
    c.requireThat(typeof title === 'string' && title.trim() && Buffer.byteLength(title.trim()) <= 150, '请填写简短的方法名称');
    c.requireThat(typeof requestId === 'string' && /^[a-f\d-]{36}$/i.test(requestId), '建立方法的请求标识无效');
    c.requireThat(Array.isArray(fixedInputs) && fixedInputs.length === new Set(fixedInputs).size, '固定参数列表无效');
    const fixed = new Map(fixedInputs.map(key=>{
        const field = chain.inputs.get(key);
        c.requireThat(field && Object.hasOwn(field,'value'), '只能固定本次已核对的标量参数');
        return [key,field.value];
    }));
    const last = chain.last;
    const nodes = chain.steps.map(({node,ref,workflow,bindings}) => ({id:node,title:workflow.title,use:ref,
        bind:Object.fromEntries(Object.entries(bindings).map(([port,binding])=>{
            const [origin,key] = binding.from.split('.');
            return [port, origin === 'inputs' && fixed.has(key) ? {value:fixed.get(key)} : binding];
        }))}));
    const document = {format:'nexo.workflow/1', id:identifier, version:'1.0.0', title:title.trim(),
        description:last.workflow.description, task:last.workflow.task, parent:last.ref, nodes,
        inputs:Object.fromEntries([...chain.inputs].filter(([key])=>!fixed.has(key)).map(([key,field])=>[key,field.spec])),
        outputs:Object.fromEntries(Object.entries(last.workflow.outputs).map(([port,item])=>[port,{schema:item.schema,bind:{from:last.node+'.'+port}}])),
        ...methodCard(last,fixed), examples:await publicExamples(chain,fixed,library)};
    return library.saveDraft({workflow:document}, c.digest([sourceKey,requestId]));
}

module.exports = {history, preview, draft};
