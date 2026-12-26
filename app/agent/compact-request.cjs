'use strict';

// Refer only to large fields that are already present in this exact request.
// Keep live lists (dataset, figure and folder IDs), permissions and evidence
// receipts inline, even if those happen to match the initial workspace too.
const fields = ['database_context', 'database_workbook_labels', 'experiment', 'plot_guidance'];
const marker = 'unchanged_from_initial_workspace';
const minimum = 1024;

function objectFromMessage(text) {
    if (typeof text !== 'string') return;
    try {
        const value = JSON.parse(text);
        // Native messages use JSON.stringify. Avoid normalizing ambiguous keys
        // or changing numeric precision in foreign or hand-built payloads.
        if (value && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(value) === text) return value;
    } catch { /* Other chat formats pass through unchanged. */ }
}

function compactResult(message, workspace) {
    if (typeof message.content !== 'string' || message.content.length < minimum) return message;
    const result = objectFromMessage(message.content);
    if (!result || Object.hasOwn(result, marker) || result.ok === false || result.complete === false ||
        ['error', 'errors', 'image', 'images', 'image_url', 'truncated', 'skipped', 'superseded'].some(key => Object.hasOwn(result,key)) ||
        ['error', 'failed'].includes(result.status)) return message;
    const unchanged = [];
    for (const key of fields) {
        if (!Object.hasOwn(workspace, key) || !Object.hasOwn(result, key)) continue;
        const current = JSON.stringify(result[key]);
        if (current.length >= minimum && current === JSON.stringify(workspace[key])) {
            unchanged.push(key);
            delete result[key]; // Private parse of this message, never the tool's result.
        }
    }
    if (!unchanged.length) return message;
    result[marker] = unchanged;
    return {...message, content:JSON.stringify(result)};
}

function compactBody(body) {
    const messages = body?.messages;
    if (!Array.isArray(messages) || !messages.some(m => m?.role === 'tool')) return body;
    const first = messages.findIndex(m => m?.role === 'user');
    if (first < 0) return body;

    // Accept only unique, paired native calls. A tool's own text cannot claim
    // it is a workspace listing. Preserve queue order and every tool_call_id.
    const seen = new Set(), pending = new Map(), targets = [];
    for (let i = first + 1; i < messages.length; i++) {
        const message = messages[i];
        if (message?.role === 'tool') {
            const id = message.tool_call_id;
            if (!pending.has(id)) return body;
            if (pending.get(id) === 'list_workspace') targets.push(i);
            pending.delete(id);
        } else {
            if (pending.size) return body;
            if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
            for (const call of message.tool_calls) {
                if (call?.type !== 'function' || typeof call.id !== 'string' || !call.id || seen.has(call.id)) return body;
                seen.add(call.id);
                pending.set(call.id,call.function?.name);
            }
        }
    }
    if (!targets.length || pending.size) return body;
    const workspace = objectFromMessage(messages[first].content)?.workspace;
    if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) return body;
    let copy;
    for (const i of targets) {
        const compact = compactResult(messages[i], workspace);
        if (compact === messages[i]) continue;
        copy ??= messages.slice();
        copy[i] = compact;
    }
    return copy ? {...body, messages:copy} : body;
}

// Keep the original request function in charge of streaming, retries,
// cancellation, provider conversion and usage accounting.
function withCompactRequest(request) {
    return function (...args) {
        if (args.length > 2) args[2] = compactBody(args[2]);
        return Reflect.apply(request, this, args);
    };
}
module.exports = {withCompactRequest, compactBody};
