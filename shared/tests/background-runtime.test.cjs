'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{EventEmitter}=require('node:events');
const {createRuntime,MIN,MAX}=require('../../app/background/background-runtime.cjs');
const {createHost,parsePower,hasAssertion}=require('../../app/background/background-runtime-macos.cjs');
const qa=require('./test-paths.cjs').build;
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function waitFor(fn){for(let i=0;i<100;i++){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,5))}throw Error('Runtime fixture did not settle')}
async function fixture(t,{power='ac',probeTimeoutMs=30}={}){
 await fs.mkdir(qa,{recursive:true});
 const directory=await fs.mkdtemp(path.join(qa,'background-runtime-'));
 let now=1000000,assertion=false,probes=0,acquires=0,releases=0,probeFailure=null,releaseFailure=null,hang=false;
 const timers=new Map();let timerID=0;
 const clock={setTimeout(fn,ms){const id={id:++timerID,unref(){}};timers.set(id,{fn,ms});return id},clearTimeout(id){timers.delete(id)}};
 const host={
  async probe(){probes++;if(hang)return new Promise(()=>{});if(probeFailure)throw Error(probeFailure);return {available:true,powerSource:power,assertionActive:assertion,lastError:null}},
  async acquire(){acquires++;assertion=true;return {available:true,powerSource:power,assertionActive:true,lastError:null}},
  async release(){releases++;if(releaseFailure)throw Error(releaseFailure);assertion=false}
 };
 const runtime=await createRuntime({directory,host,now:()=>now,timers:clock,probeTimeoutMs});
 t.after(async()=>{releaseFailure=null;hang=false;await runtime.close().catch(()=>{});await fs.rm(directory,{recursive:true,force:true})});
 return {directory,runtime,host,timers,clock,now:()=>now,counts:()=>({probes,acquires,releases}),setPower:v=>{power=v},setReleaseFailure:v=>{releaseFailure=v},setProbeFailure:v=>{probeFailure=v},setHang:v=>{hang=v},setAssertion:v=>{assertion=v},
  async tick(ms=5000){now+=ms;const jobs=[...timers.values()];timers.clear();jobs.forEach(t=>t.fn());for(let i=0;i<5;i++)await flush()},
  advance(ms){now+=ms}
 };
}
function osFixture({power='ac',assertion=true}={}){
 let child=null,spawnCount=0,kills=0,killWorks=true,hang=false;
 const calls=[];
 async function run(file,args,options){calls.push({file,args,options});if(hang)return new Promise(()=>{});return {stdout:file.endsWith('ioreg')?`      "ExternalConnected" = ${power==='ac'?'Yes':'No'}\n`:assertion&&child?`   pid ${child.pid}(caffeinate): [0x123] 00:00:01 PreventSystemSleep named: "caffeinate command-line tool"\n`:''}}
 function spawnProcess(file,args,options){spawnCount++;calls.push({file,args,options});child=new EventEmitter();child.pid=98765;child.exitCode=null;child.signalCode=null;child.kill=signal=>{kills++;if(killWorks)setImmediate(()=>{child.signalCode=signal;child.emit('exit',null,signal)});return true};setImmediate(()=>child.emit('spawn'));return child;}
 const host=createHost({run,spawnProcess,pid:12345,platform:'darwin'});
 return {host,calls,counts:()=>({spawnCount,kills}),setPower:p=>{power=p},setAssertion:v=>{assertion=v},setKillWorks:v=>{killWorks=v},setHang:v=>{hang=v},exit(){child.exitCode=7;child.emit('exit',7,null)}};
}
test('Mac power parser requires one root field, never the contradictory pmset header',()=>{
 assert.equal(parsePower('Now drawing from \'AC Power\'\n      "ExternalConnected" = No\n'), 'battery');
 assert.equal(parsePower('      "ExternalConnected" = Yes\n'), 'ac');
 assert.equal(parsePower('      "ChargerData" = {"ExternalConnected"=Yes}\n'), 'unknown');
 assert.equal(parsePower('"ExternalConnected" = Yes\n"ExternalConnected" = No'), 'unknown');
 assert.equal(parsePower('AC Power'), 'unknown');
});
test('Mac assertion verifier only accepts the exact owned process and assertion type',()=>{
 assert.equal(hasAssertion(' pid 123(caffeinate): [0x1] 00:00:00 PreventSystemSleep named: "test"',123),true);
 for(const line of [' pid 1234(caffeinate): PreventSystemSleep',' pid 123(other): PreventSystemSleep',' pid 123(caffeinate): PreventUserIdleSystemSleep'])assert.equal(hasAssertion(line,123),false);
});
test('Mac host rejects battery supply before spawning a power assertion',async()=>{
 const f=osFixture({power:'battery'});await assert.rejects(f.host.acquire({durationMs:MIN}),/连接外部电源/);assert.equal(f.counts().spawnCount,0);assert.equal((await f.host.probe()).powerSource,'battery');
});
test('Mac host uses fixed bounded AC-only arguments and releases its own child',async()=>{
 const f=osFixture();const result=await f.host.acquire({durationMs:MIN});assert.equal(result.assertionActive,true);
 const call=f.calls.find(c=>c.file==='/usr/bin/caffeinate');assert.deepEqual(call.args,['-s','-t','900','-w','12345']);assert.equal(call.options.detached,false);assert.equal(call.options.stdio,'ignore');
 await f.host.release();assert.equal((await f.host.probe()).assertionActive,false);assert.equal(f.counts().kills,1);await f.host.release();assert.equal(f.counts().kills,1);
});
test('Mac child early exit is exposed and never automatically restarted',async()=>{
 const f=osFixture();await f.host.acquire({durationMs:MIN});f.exit();const result=await f.host.probe();assert.equal(result.assertionActive,false);assert.match(result.lastError,/已退出/);assert.equal(f.counts().spawnCount,1);await f.host.release();assert.equal((await f.host.probe()).lastError,null);
});
test('Mac unresponsive verification has a total deadline and does not spawn on unknown power',async()=>{
 const f=osFixture();f.setHang(true);const before=Date.now();await assert.rejects(f.host.acquire({durationMs:MIN}),/电源/);assert.ok(Date.now()-before<3500);assert.equal(f.counts().spawnCount,0);
});
test('Mac failed release stays observable until an explicit successful retry',async()=>{
 const f=osFixture();await f.host.acquire({durationMs:MIN});f.setKillWorks(false);await assert.rejects(f.host.release(),/尚未退出/);assert.equal((await f.host.probe()).assertionActive,true);await assert.rejects(f.host.acquire({durationMs:MIN}),/已有保活/);f.setKillWorks(true);await f.host.release();assert.equal((await f.host.probe()).assertionActive,false);
});
test('default OFF does not create a receipt or acquire; idle checks are low frequency',async t=>{
 const f=await fixture(t);for(let i=0;i<100;i++)assert.equal((await f.runtime.status()).active,false);
 assert.equal(f.counts().acquires,0);assert.equal(f.counts().probes,1);assert.deepEqual([...f.timers.values()].map(v=>v.ms),[60000]);
 await assert.rejects(fs.stat(path.join(f.directory,'runtime-session.json')),{code:'ENOENT'});await f.runtime.close();await assert.rejects(fs.stat(path.join(f.directory,'runtime-session.json')),{code:'ENOENT'});
});
test('duration bounds and unknown/battery power fail closed without persistent intent',async t=>{
 const f=await fixture(t);for(const durationMs of [0,MIN-1,MAX+1,NaN,'900000'])await assert.rejects(f.runtime.startSession({durationMs}),/15 分钟/);
 for(const power of ['battery','unknown']){f.setPower(power);await assert.rejects(f.runtime.startSession({durationMs:MIN}),/电源/)}
 assert.equal(f.counts().acquires,0);await assert.rejects(fs.stat(path.join(f.directory,'runtime-session.json')),{code:'ENOENT'});
});
test('concurrent starts and retry after a lost reply never duplicate or extend a session',async t=>{
 const f=await fixture(t);const results=await Promise.allSettled([f.runtime.startSession({durationMs:MIN}),f.runtime.startSession({durationMs:MAX})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.counts().acquires,1);
 const before=await f.runtime.status();f.advance(1000);await assert.rejects(f.runtime.startSession({durationMs:MAX}),/不会重复/);const after=await f.runtime.status();assert.equal(after.active,true);assert.equal(after.assertionActive,true);assert.equal(after.expiresAt,before.expiresAt);assert.equal(f.counts().acquires,1);
 assert.equal((await fs.stat(path.join(f.directory,'runtime-session.json'))).mode&0o777,0o600);
});
test('expiry and repeated stop/close preserve the actual ending reason',async t=>{
 const f=await fixture(t);await f.runtime.startSession({durationMs:MIN});await f.tick(MIN);await waitFor(async()=>!(await f.runtime.status()).active);assert.equal((await f.runtime.status()).lastEndedReason,'expired');await f.runtime.stopSession();await f.runtime.close();assert.equal((await f.runtime.status()).lastEndedReason,'expired');assert.equal((await f.runtime.status()).requested,false);
});
test('power loss ends the assertion and reconnecting never resumes it automatically',async t=>{
 const f=await fixture(t);await f.runtime.startSession({durationMs:MIN});f.setPower('battery');await f.tick();assert.equal((await f.runtime.status()).lastEndedReason,'power_lost');assert.equal((await f.runtime.status()).assertionActive,false);f.setPower('ac');await f.tick();assert.equal((await f.runtime.status()).active,false);assert.equal(f.counts().acquires,1);assert.equal((await f.runtime.status()).lastError,null);assert.match((await f.runtime.status()).lastSessionError,/电源/);
});
test('sleep-like health gaps and clock rollback end the session without a replay',async t=>{
 for(const delta of [90001,-1000]){const f=await fixture(t);await f.runtime.startSession({durationMs:MAX});await f.tick(delta);assert.equal((await f.runtime.status()).lastEndedReason,'suspended');assert.equal(f.counts().acquires,1)}
});
test('lost assertion and probe errors end the session; a fresh probe clears current error only',async t=>{
 const f=await fixture(t);await f.runtime.startSession({durationMs:MIN});f.setAssertion(false);await f.tick();assert.equal((await f.runtime.status()).lastEndedReason,'assertion_failed');assert.equal((await f.runtime.status()).active,false);
 await f.runtime.startSession({durationMs:MIN});f.setProbeFailure('synthetic probe failure');await f.tick();assert.equal((await f.runtime.status()).active,false);assert.match((await f.runtime.status()).lastError,/synthetic/);f.setProbeFailure(null);await f.tick();assert.equal((await f.runtime.status()).lastError,null);assert.ok((await f.runtime.status()).lastSessionError);
});
test('release failure rejects stop, retains true assertion, blocks restart and permits explicit retry',async t=>{
 const f=await fixture(t);await f.runtime.startSession({durationMs:MIN});f.setReleaseFailure('synthetic release failure');await assert.rejects(f.runtime.stopSession(),e=>e.code==='BACKGROUND_STOP_UNCERTAIN');const uncertain=await f.runtime.status();assert.equal(uncertain.stopUncertain,true);assert.equal(uncertain.assertionActive,true);assert.equal(uncertain.available,false);assert.equal(uncertain.requested,true);await assert.rejects(f.runtime.startSession({durationMs:MIN}),/无法确认/);
 f.setReleaseFailure(null);await f.runtime.stopSession();const stopped=await f.runtime.status();assert.equal(stopped.stopUncertain,false);assert.equal(stopped.assertionActive,false);assert.equal(stopped.lastError,null);await f.runtime.startSession({durationMs:MIN});assert.equal(f.counts().acquires,2);
});
test('cached status never waits for a hung probe and demand refreshes are coalesced',async t=>{
 const f=await fixture(t,{probeTimeoutMs:60});await f.runtime.startSession({durationMs:MIN});f.setHang(true);f.advance(6000);const before=f.counts().probes;const started=Date.now();await Promise.all(Array.from({length:80},()=>f.runtime.status()));assert.ok(Date.now()-started<40);assert.ok(f.counts().probes<=before+1);const closed=Date.now();await f.runtime.close();assert.ok(Date.now()-closed<300);assert.equal((await f.runtime.status()).assertionActive,false);
});
test('persisted interrupted intent is preserved as history but never reacquired',async t=>{
 const f=await fixture(t);const receipt={version:1,requested:true,startedAt:f.now(),expiresAt:f.now()+MIN,endedAt:null,lastEndedReason:null,lastError:null};await fs.writeFile(path.join(f.directory,'runtime-session.json'),JSON.stringify(receipt),{mode:0o600});
 const fresh=await createRuntime({directory:f.directory,host:f.host,now:f.now,timers:f.clock});t.after(()=>fresh.close());const status=await fresh.status();assert.equal(status.active,false);assert.equal(status.requested,false);assert.equal(status.lastEndedReason,'interrupted');assert.equal(f.counts().acquires,0);assert.match(status.lastSessionError,/未自动恢复/);
});
test('corrupt or linked receipt fails closed and is never overwritten',async t=>{
 for(const linked of [false,true]){const f=await fixture(t);const file=path.join(f.directory,'runtime-session.json');if(linked){const target=path.join(f.directory,'outside.json');await fs.writeFile(target,'{"not":"a receipt"}',{mode:0o600});await fs.symlink(target,file)}else await fs.writeFile(file,'{broken',{mode:0o600});const original=await fs.readFile(file,'utf8');
  const invalid=await createRuntime({directory:f.directory,host:f.host,now:f.now,timers:f.clock});t.after(()=>invalid.close());assert.equal((await invalid.status()).available,false);await assert.rejects(invalid.startSession({durationMs:MIN}));assert.equal(await fs.readFile(file,'utf8'),original);assert.equal(f.counts().acquires,0);
 }
});
test('main navigation exposes the account and no retired background control',async()=>{
 const rail=await fs.readFile(path.join(__dirname,'../../macOS/Sources/Research/ResearchWorkspace.swift'),'utf8');
 assert.match(rail,/账户与设置/);assert.doesNotMatch(rail,/BackgroundAssistantView|backgroundStartSession/);
});
