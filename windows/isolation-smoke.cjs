'use strict';
// Run this from a packaged Windows build. It uses the exact same release gate
// and isolation mechanism as non-catalog workflows and table analysis.
const assert = require('node:assert/strict');
const path = require('node:path');
const {checkWindowsIsolation} = require('../app/runtime/windows-isolate.cjs');
const {createPythonExecutor} = require('../app/workflows/execute.cjs');

async function main() {
    if (process.platform !== 'win32') throw Error('请在 Windows x64 开发包中运行此自检。');
    await checkWindowsIsolation();
    console.log('PASS AppContainer, isolation, arithmetic and pandas checks');
    const execute = createPythonExecutor({projectRoot:path.resolve(__dirname, '..')});
    const inputs = {title:'科研 数据',rows:[2,3,9,10]};
    const source = [
        'import pandas as pd',
        'def run(inputs):',
        '    series = pd.Series(inputs["rows"])',
        '    return {"title":inputs["title"],"average":float(series.mean()),"count":int(series.size)}'
    ].join('\n');
    const request = {source, inputs, requires:['pandas==3.1.0','numpy==2.5.4']};
    const result = await execute(request);
    assert.deepEqual(result, {title:inputs.title, average:6, count:4});
    await assert.rejects(execute({...request, signal:AbortSignal.abort()}), {name:'AbortError'});
    console.log('PASS isolated workflow, UTF-8 input/output and pre-start cancellation');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
