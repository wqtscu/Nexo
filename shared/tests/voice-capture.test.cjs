'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {test} = require('node:test');
const {createCaptures, execute} = require('../../app/notebook/local-speech.cjs');
const {build} = require('./test-paths.cjs');

test('local voice cancellation and shutdown wait for process exit and remove recordings', {timeout: 12000}, async t => {
    const root = await fs.mkdtemp(path.join(build, 'voice-capture-'));
    const marker = path.join(root, 'child');
    const speech = {
        status: async () => ({ready: true}),
        transcribe: (_file, _folder, signal) => execute(process.execPath, ['-e',
            "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)",
            marker], {signal}),
    };
    const captures = createCaptures(speech, () => root);
    t.after(async () => {
        await captures.close();
        await fs.rm(root, {recursive: true, force: true});
    });
    async function activeChild() {
        for (let i = 0; i < 120; i++) {
            const pid = Number(await fs.readFile(marker, 'utf8').catch(error => {
                if (error.code !== 'ENOENT') throw error;
                return '';
            }));
            if (pid) return pid;
            await delay(20);
        }
        assert.fail('Synthetic transcription worker did not start');
    }

    const first = await captures.begin();
    await fs.writeFile(first.path, 'synthetic input');
    const cancelled = assert.rejects(captures.finish(first), /转写已取消/);
    const firstPid = await activeChild();
    process.kill(firstPid, 0);
    await assert.rejects(captures.finish(first), /正在结束此录音/);
    const abort = {token: first.token, cancel: true};
    assert.deepEqual(await Promise.all([captures.finish(abort), captures.finish(abort)]),
        [{cancelled: true}, {cancelled: true}]);
    await cancelled;
    assert.throws(() => process.kill(firstPid, 0), {code: 'ESRCH'});
    assert.deepEqual(await fs.readdir(path.dirname(first.path)), []);
    assert.deepEqual(await captures.finish(abort), {cancelled: true});
    await fs.rm(marker);

    const second = await captures.begin();
    const unused = await captures.begin();
    await Promise.all([fs.writeFile(second.path, 'synthetic input'), fs.writeFile(unused.path, 'unsent recording')]);
    const shutdown = assert.rejects(captures.finish(second), /转写已取消/);
    const secondPid = await activeChild();
    await captures.close();
    await shutdown;
    assert.throws(() => process.kill(secondPid, 0), {code: 'ESRCH'});
    assert.deepEqual(await fs.readdir(path.dirname(second.path)), []);
    await assert.rejects(captures.begin(), /应用已退出/);
});
