'use strict';

const {randomUUID} = require('node:crypto');
const c = require('./contract.cjs');

const number = {type: 'number'};
const series = {type: 'array', items: number};
const file = extension => ({type: 'file', extensions: [extension]});
const sampleCSV = {name: 'series.csv', base64: Buffer.from('1\n3\n2\n').toString('base64')};

const components = {
    read: {
        title: '读取单列 CSV', icon: 'doc.text', input: file('csv'), output: series, port: 'file', out: 'values',
        sample: sampleCSV, expected: [1, 3, 2],
        source: `import base64, csv, io, math
def run(inputs):
    text = base64.b64decode(inputs["file"]["base64"], validate=True).decode("utf-8-sig")
    values = []
    for row in csv.reader(io.StringIO(text)):
        if not row:
            continue
        if len(row) != 1:
            raise ValueError("需要单列、无表头的数值 CSV")
        value = float(row[0])
        if not math.isfinite(value):
            raise ValueError("数据包含非有限数值")
        values.append(value)
    return {"values": values}`,
    },
    process: {
        title: '数值排序', icon: 'arrow.up.arrow.down', input: series, output: series, port: 'values', out: 'sorted',
        sample: [1, 3, 2], expected: [1, 2, 3], predict: v => [...v].sort((a, b) => a - b),
        source: 'def run(inputs):\n    return {"sorted": sorted(inputs["values"])}',
    },
    plot: {
        title: '绘制折线图', icon: 'chart.xyaxis.line', input: series, output: file('svg'), port: 'values', out: 'chart',
        sample: [1, 3, 2], fileName: 'series.svg',
        source: `import base64
def run(inputs):
    values = inputs["values"]
    if not values or len(values) > 100000:
        raise ValueError("折线图需要 1 至 100000 个数值")
    low, high = min(values), max(values)
    def point(i, y):
        x = 28 + 584 * i / max(1, len(values) - 1)
        y = 132 if high == low else 240 - 216 * (y - low) / (high - low)
        return x, y
    coords = [point(i, y) for i, y in enumerate(values)]
    points = " ".join(f"{x:.2f},{y:.2f}" for x, y in coords)
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 264"><rect width="640" height="264" fill="white"/><path d="M28 20V240H614" fill="none" stroke="#88929c"/><polyline fill="none" stroke="#287b86" stroke-width="2" points="{points}"/><circle cx="{coords[0][0]:.2f}" cy="{coords[0][1]:.2f}" r="2" fill="#287b86"/></svg>'
    return {"chart": {"name": "series.svg", "base64": base64.b64encode(svg.encode()).decode()}}`,
    },
    export: {
        title: '导出 CSV', icon: 'square.and.arrow.up', input: series, output: file('csv'), port: 'values', out: 'csv',
        sample: [1, 3, 2], fileName: 'values.csv',
        source: `import base64
def run(inputs):
    data = "".join(str(value) + "\\n" for value in inputs["values"])
    return {"csv": {"name": "values.csv", "base64": base64.b64encode(data.encode()).decode()}}`,
    },
    parameter: {
        title: '数值输入框', icon: 'number', input: number, output: number, port: 'value', out: 'parameter',
        sample: 1, expected: 1, predict: v => v,
        source: 'def run(inputs):\n    return {"parameter": inputs["value"]}',
    },
    custom: {
        title: '自定义 Python', icon: 'chevron.left.forwardslash.chevron.right', input: series, output: series, port: 'values', out: 'result',
        sample: [1, 3, 2], expected: [1, 3, 2], predict: v => v,
        source: 'def run(inputs):\n    values = inputs["values"]\n    return {"result": values}',
    },
};

const roles = {
    input: ['输入','tray.and.arrow.down'],
    transform: ['处理','slider.horizontal.3'],
    decision: ['判断','arrow.triangle.branch'],
    display: ['可视化','chart.xyaxis.line'],
    output: ['输出','tray.and.arrow.up'],
    control: ['交互','switch.2'],
};
function palette() {
    return Object.entries(roles).map(([id,[title,icon]])=>({id,title,icon}));
}

function addTemplate(workflow, role, selected, resolve) {
    const title=roles[role][0], defaultSchema={type:'object'};
    const next=workflow ? structuredClone(workflow) : {
        format:'nexo.workflow/1',id:'local/agent-'+randomUUID(),version:'1.0.0',task:'general/custom',
        title:'未命名 Agent',description:'待定义的科研 Agent',inputs:{},outputs:{},nodes:[],
        examples:[{id:'sample',inputs:{},checks:[]}]
    };
    const ports=workflow ? c.graph(workflow,resolve).ports : new Map();
    const previous=selected==='inputs' || selected==='outputs' || !selected ? next.nodes.at(-1)?.id : selected;
    const upstream=role!=='input' && Object.entries(ports.get(previous)||{})[0];
    const ext=vacant('value',next.inputs), id=vacant(role,Object.fromEntries(next.nodes.map(n=>[n.id,true])));
    const from=upstream ? previous+'.'+upstream[0] : 'inputs.'+ext;
    if (!upstream) next.inputs[ext]=defaultSchema;
    const node={id,title,draftRole:role,inputs:{value:upstream ? upstream[1] : defaultSchema},outputs:{result:defaultSchema},
        bind:{value:{from}},python:{requires:[],source:'def run(inputs):\n    raise ValueError("请先定义此节点的功能")'}};
    next.nodes.push(node);
    const out=vacant('result',next.outputs);
    next.outputs[out]={schema:defaultSchema,bind:{from:id+'.result'}};
    for (const example of next.examples || []) {
        if (!upstream) example.inputs[ext]={};
        example.checks.push({port:out,equals:{}});
    }
    if (role==='control') next.interface='form';
    return {workflow:next,selected:id};
}

// Nodes outside the selection keep their implementation and bindings. Only the
// port declarations of directly wired draft placeholders follow a changed type.
function defineTemplate(workflow,id,patch) {
    c.keys(patch,['title','input','output','python','examples'],'节点定义');
    const node=workflow.nodes.find(n=>n.id===id);
    c.requireThat(node?.draftRole && patch.python && patch.input && patch.output,'需要说明所选节点的输入、输出和实现');
    const from=node.bind.value.from;
    if (from.startsWith('inputs.')) workflow.inputs[from.slice(7)]=patch.input;
    Object.assign(node,{title:patch.title||node.title,inputs:{value:patch.input},outputs:{result:patch.output},python:patch.python});
    delete node.draftRole;
    const aliases=Object.keys(workflow.outputs).filter(k=>workflow.outputs[k].bind.from===id+'.result');
    for (const port of aliases) workflow.outputs[port].schema=patch.output;
    for (const other of workflow.nodes) if (other.draftRole && other.bind.value?.from===id+'.result') other.inputs.value=patch.output;
    for (const ex of workflow.examples || []) {
        const sample=Array.isArray(patch.examples) && patch.examples.find(v=>v?.id===ex.id);
        c.requireThat(sample && Object.hasOwn(sample,'output'),'缺少此节点的样例预期输出');
        if (from.startsWith('inputs.')) {
            c.requireThat(Object.hasOwn(sample,'input'),'缺少此节点的样例输入');
            ex.inputs[from.slice(7)]=sample.input;
        }
        ex.checks=ex.checks.filter(v=>!aliases.includes(v.port));
        for (const port of aliases) ex.checks.push({port,equals:sample.output});
    }
}

function vacant(name, existing) {
    let suffix = 2, next = name;
    while (Object.hasOwn(existing, next)) next = name + '_' + suffix++;
    return next;
}

function caseOutput(workflow, example, source) {
    if (source.startsWith('inputs.')) return example.inputs[source.slice(7)];
    const aliases = Object.keys(workflow.outputs).filter(port => workflow.outputs[port].bind.from === source);
    return example.checks.find(check => aliases.includes(check.port) && !check.path?.length && !check.tolerance)?.equals;
}

function addComponent({workflow, component, selected, resolve}) {
    if (Object.hasOwn(roles,component)) return addTemplate(workflow,component,selected,resolve);
    c.requireThat(Object.hasOwn(components, component), '未知组件');
    const spec = components[component];
    const next = workflow ? structuredClone(workflow) : {
        format: 'nexo.workflow/1', id: 'local/workflow-' + randomUUID(), version: '1.0.0', task: 'general/custom',
        title: spec.title, description: spec.title, inputs: {}, nodes: [], outputs: {},
        examples: [{id: 'sample', inputs: {}, checks: []}],
    };
    const ports = workflow ? c.graph(workflow, resolve).ports : new Map();
    const upstream = selected && ports.has(selected) ? selected : next.nodes.at(-1)?.id;
    const compatible = Object.entries(ports.get(upstream) || {}).find(([, schema]) => c.compatible(schema, spec.input));
    const inputPort = vacant(spec.port, next.inputs);
    const from = compatible ? upstream + '.' + compatible[0] : 'inputs.' + inputPort;
    const id = vacant(component, Object.fromEntries(next.nodes.map(node => [node.id, true])));
    const outputPort = vacant(spec.out, next.outputs);
    for (const example of next.examples || []) {
        // Keep the author's previous checks. Derive new expectations only from known fixture values.
        let check;
        if (!compatible) example.inputs[inputPort] = structuredClone(spec.sample);
        if (spec.fileName) check = {path: ['name'], equals: spec.fileName};
        else if (!compatible) check = {equals: spec.expected};
        else {
            const source = caseOutput(next, example, from);
            c.requireThat(source !== undefined && spec.predict, '此连接缺少已知的样例输出。请用 AI 添加节点和对应验收样例。');
            check = {equals: spec.predict(source)};
        }
        example.checks.push({port: outputPort, ...check});
    }
    if (!compatible) next.inputs[inputPort] = spec.input;
    next.nodes.push({id, title: spec.title, inputs: {[spec.port]: spec.input}, outputs: {[spec.out]: spec.output},
        bind: {[spec.port]: {from}}, python: {requires: [], source: spec.source}});
    next.outputs[outputPort] = {schema: spec.output, bind: {from: id + '.' + spec.out}};
    if (component === 'parameter') next.interface = 'form';
    return {workflow: next, selected: id};
}

module.exports = {palette, addComponent, defineTemplate};
