'use strict';

const supported = new Set(['2025-11-25', '2025-06-18', '2025-03-26']);
const object = {type: 'object'};
const string = {type: 'string'};
const integer = {type: 'integer'};
const ref = {type: 'object', properties: {id: string, version: string, digest: string}, required: ['id', 'version', 'digest'], additionalProperties: false};
const preference = {type: 'string', enum: ['quality', 'speed']};
const readOnly = new Set(['workflow_list', 'workflow_find', 'workflow_read', 'workflow_export', 'workflow_task',
    'agent_list', 'agent_find', 'agent_export']);

function tool(name, description, properties = {}, required = []) {
    return {name, description, inputSchema: {type: 'object', properties, required, additionalProperties: false},
        annotations: {readOnlyHint: readOnly.has(name), openWorldHint: false}};
}

const tools = [
    tool('workflow_list', 'List installed workflows and draft revisions, task suites, rankings, and pinned packages in the bundled Python runtime.'),
    tool('workflow_find', 'Find published workflows compatible with the exact supplied inputs and requested output schemas. Shared quality and timing benchmarks rank comparable candidates.', {instruction: string, task: string, inputs: object, outputs: object, preference}),
    tool('workflow_read', 'Inspect one exact published workflow ref or an editable draft ID. Read node bindings, Python code and pinned dependencies.', {ref, id: string}),
    tool('workflow_compose', 'Find compatible published workflows to compose into a draft. Reuses immutable references and returns any usable prefix when further code is needed.', {inputs: object, outputs: object, task: string, id: string, title: string, preference}, ['inputs', 'outputs', 'task', 'id', 'title']),
    tool('workflow_save_draft', 'Validate and save a nexo.workflow/1 graph. A Python node declares inputs, outputs, bind, and python.source with run(inputs). A reusable node pins use{id,version,digest}. Workflow outputs have schema and bind. Bindings are {from:"inputs.port"}, {from:"node.port"}, or {value:...}. Include independent synthetic examples with checks. Provide id and revision to edit an existing draft.', {workflow: object, id: string, revision: integer}, ['workflow']),
    tool('workflow_replace_node', 'Replace one identified node in an existing draft, preserving every other node, port and validation case. Supply the current draft revision and a complete node with the same ID.', {id: string, revision: integer, nodeId: string, node: object}, ['id', 'revision', 'nodeId', 'node']),
    tool('workflow_test', 'Execute the task suite or authored examples in an isolated process. Reports expected-check pass rates and elapsed time.', {id: string}, ['id']),
    tool('workflow_run', 'Run an exact installed version or a draft with inline inputs. Files use {name,base64}; the MCP client cannot submit machine-local paths.', {ref, id: string, inputs: object, record: {type: 'boolean'}}, ['inputs']),
    tool('workflow_publish', 'Run required verification and publish an immutable version into this Nexo library after explicit author instruction.', {id: string, revision: integer}, ['id', 'revision']),
    tool('workflow_import', 'Import a complete previously shared nexo.bundle/1 package. Verifies each pinned identity and graph before installing.', {bundle: object}, ['bundle']),
    tool('workflow_export', 'Return a complete nexo.bundle/1 document with dependencies for that exact version; save the result as a .nexoworkflow file.', {ref}, ['ref']),
    tool('workflow_task', 'Read the latest common benchmark suite version for a task by ID.', {id: string}, ['id']),
    tool('workflow_benchmark', 'Compare every compatible installed version under the same locally installed task suite and host environment.', {task: string}, ['task']),
    tool('agent_list', 'List installed Nexo Agent packages and their exact workflow references.'),
    tool('agent_find', 'Find installed Agents for an instruction and inspect their input and output contracts.', {instruction: string}, ['instruction']),
    tool('agent_run', 'Run the exact installed Agent reference. Provide inline inputs, using {name,base64} for files. Returns outputs and a run receipt.', {ref, inputs: object}, ['ref', 'inputs']),
    tool('agent_create', 'Package an exact published workflow ref as a locally installed Agent. Fields are format (nexo.agent/1), id (author/name), version (x.y.z), title, category, description, and workflow (exact id/version/digest ref).', {agent: object}, ['agent']),
    tool('agent_import', 'Install a nexo.agent-bundle/1 document and the workflow versions it pins.', {bundle: object}, ['bundle']),
    tool('agent_export', 'Export a locally installed Agent by exact reference with its pinned workflow dependencies as a .nexoagent package.', {ref}, ['ref']),
];

function mcp(service, version) {
    return async (request, signal) => {
        const {id, method, params = {}} = request || {};
        const good = result => ({jsonrpc: '2.0', id, result});
        const error = (code, message) => ({jsonrpc: '2.0', id: id ?? null, error: {code, message}});
        if (request?.jsonrpc !== '2.0' || typeof method !== 'string') return error(-32600, 'Invalid Request');
        if (id === undefined) return;
        if (method === 'initialize') return good({protocolVersion: supported.has(params.protocolVersion) ? params.protocolVersion : '2025-11-25',
            capabilities: {tools: {}}, serverInfo: {name: 'nexo-workflows', version},
            instructions: 'Find and inspect published Nexo workflows before authoring. Reuse pinned nodes, verify draft with workflow_test, and publish only on author instruction.'});
        if (method === 'ping') return good({});
        if (method === 'tools/list') return good({tools});
        if (method !== 'tools/call') return error(-32601, 'Method not found');
        const entry = tools.find(tool => tool.name === params.name);
        if (!entry) return error(-32602, 'Unknown workflow tool');
        const args = params.arguments ?? {};
        const fields = entry.inputSchema.properties;
        if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => !Object.hasOwn(fields, key))
            || entry.inputSchema.required.some(key => !Object.hasOwn(args, key))) return error(-32602, 'Invalid tool arguments');
        try {
            const result = await service.common[entry.name](args, signal);
            const text = JSON.stringify(result);
            if (Buffer.byteLength(text) > 8 * 1024 ** 2) throw Error('MCP 结果过大，请用桌面端或 CLI 保存文件');
            return good({content: [{type: 'text', text}], structuredContent: result});
        } catch (cause) {
            return good({isError: true, content: [{type: 'text', text: String(cause.message || cause).slice(0, 1600)}]});
        }
    };
}

module.exports = {mcp};
