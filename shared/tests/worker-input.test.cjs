'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {prepareWorker, runWorker} = require('../../app/runtime/worker-client.cjs');

const echo = {
    command: process.execPath,
    args: ['-e', `
        let input = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', part => input += part);
        process.stdin.on('end', () => console.log(JSON.stringify({ok:true, result:input})));
    `],
};

test('a bounded worker writes the exact UTF-8 JSON checked before job setup', async () => {
    const inputs = {title:'电池 🧪', note:'line\n"2"'};
    const json = JSON.stringify({inputs, requires:[]});
    const bytes = Buffer.byteLength(json);
    let calls = 0;
    const request = {toJSON() { calls++; return {inputs, requires:[]}; }};
    const launch = prepareWorker(request, undefined, bytes, 'too large');
    inputs.title = 'changed during setup';
    assert.equal(await launch(echo, {timeoutMs:5000}), json);
    assert.equal(calls, 1);
    assert.throws(() => prepareWorker(JSON.parse(json), undefined, bytes - 1, '节点输入超过限制'), /节点输入超过限制/);
});

test('cancellation takes priority before encoding, during encoding and before launch', async () => {
    const controller = new AbortController();
    const pending = prepareWorker({}, controller.signal, 2, 'too large');
    const cancel = {toJSON() { controller.abort(); return 'overflow'; }};
    assert.throws(() => prepareWorker(cancel, controller.signal, 1, 'too large'), /取消/);
    const unreachable = {get command() { assert.fail('unexpected launch'); }};
    const unusable = {toJSON() { assert.fail('unexpected encoding'); }};
    assert.throws(() => prepareWorker(unusable, controller.signal, 1, 'too large'), /取消/);
    await assert.rejects(pending(unreachable), /取消/);
    await assert.rejects(runWorker(unreachable, unusable, controller.signal), /取消/);
});

test('ordinary workers still accept empty stdin and reject unserializable requests asynchronously', async () => {
    assert.equal(await runWorker(echo, undefined, undefined, {strictReply:true, timeoutMs:5000}), '');
    const circular = {};
    circular.self = circular;
    await assert.rejects(runWorker(echo, circular), TypeError);
});
