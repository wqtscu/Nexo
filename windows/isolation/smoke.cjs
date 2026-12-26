// Windows release test. No user documents, credentials or network requests.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Use Windows x64');
const exe = path.resolve(__dirname, '..', '..', 'Nexo.Isolate.exe');
const {setupTimeoutMs}=require('../../app/runtime/windows-isolate.cjs');
const env={NEXO_DUMMY_MARKER:'must not be copied'};
for (const key of ['SYSTEMROOT','WINDIR','LOCALAPPDATA','USERPROFILE','TEMP','TMP']) {
  if (process.env[key]) env[key]=process.env[key];
}
function check(args, request, expected, timeout=65000) {
  const output = spawnSync(exe, args, {
    input: request ? Buffer.from(JSON.stringify(request)) : Buffer.alloc(0),
    timeout, windowsHide:true, maxBuffer:1024*1024, env
  });
  if(output.error) throw output.error;
  const reply = JSON.parse(output.stdout.toString('utf8'));
  if (expected && !reply.ok) throw Error(String(reply.error).slice(0,200));
  assert.equal(output.status,expected?0:1);
  assert.equal(reply.ok,expected);
  return reply;
}
assert.equal(check(['--prepare-runtime'],null,true,setupTimeoutMs).result,true);
const probe=check(['--self-test'],null,true,180000);
for (const flag of ['appContainer','isolated','arithmetic','pandas']) assert.equal(probe.result[flag],true);
const arithmetic=check([],{source:'def run(inputs):\n    return inputs["x"]*7',inputs:{x:6},requires:[]},true);
assert.equal(arithmetic.result,42);
const result=check([],{
  source:'import pandas as pd\ndef run(inputs):\n    return float(pd.Series(inputs["样本"]).median())',
  inputs:{样本:[8,2,4]},requires:['pandas==3.1.0','numpy==2.5.4']
},true);
assert.equal(result.result,4);
const rejected=check([],{source:'def run(inputs): return 0',inputs:{},requires:['pandas==0.0.0']},false);
assert.match(rejected.error,/pandas==0\.0\.0/);
console.log('PASS: isolated canary, synthetic arithmetic, UTF-8 pandas and package mismatch.');
