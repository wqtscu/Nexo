'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createProviderReachability,probeTargets,CACHE_MS,DEADLINE_MS}=require('../../app/models/provider-reachability.cjs');
const preferences=require('../../app/workspace/preferences.cjs');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function clock(){
 let time=1_000_000,sequence=0;const timers=new Map();
 return {now:()=>time,setTimer:(callback,delay)=>{const id=++sequence;timers.set(id,{callback,at:time+delay});return id;},clearTimer:id=>timers.delete(id),advance:async(ms)=>{time+=ms;for(const [id,timer] of [...timers])if(timer.at<=time){timers.delete(id);timer.callback();}await flush();},get count(){return timers.size;}};
}
function deferredTransport(){const calls=[];return {calls,transport:(url,options)=>new Promise((resolve,reject)=>calls.push({url,options,resolve,reject}))};}

test('five fixed public identities use the actual model routing and only API origins',()=>{
 const {catalog}=require('../../app/models/model-options.cjs'),{prepareRequest}=require('../../app/models/providers.cjs');
 const aliases={moonshot:'kimi'};
 for(const region of ['cn','intl']){
  const targets=probeTargets(region);assert.deepEqual(targets.map(x=>[x.id,x.label]),[['deepseek','DeepSeek'],['qwen','Qwen'],['openai','GPT'],['anthropic','Claude'],['moonshot','Kimi']]);
  for(const target of targets){const service=aliases[target.id]||target.id,model=catalog.models.find(x=>x.provider===service).id;const endpoint=prepareRequest({apiKey:'test-credential-never-sent',provider:service,region},model,{messages:[]}).url;assert.equal(target.url,new URL(endpoint).origin+'/');assert.equal(new URL(target.url).pathname,'/');}
 }
 assert.notEqual(probeTargets('cn')[1].url,probeTargets('intl')[1].url);
 assert.equal(preferences.read({}).providerSharksEnabled,true);assert.deepEqual(preferences.validate({providerSharksEnabled:false}),{providerSharksEnabled:false});assert.throws(()=>preferences.validate({providerSharksEnabled:'false'}));
});

test('all HTTP responses are reachable without authentication, body, generation or redirects',async()=>{
 const time=clock(),statuses=[401,403,404,405,302],requests=[];
 const service=createProviderReachability({...time,transport:async(url,options)=>{requests.push({url,options});return {status:statuses[requests.length-1]};}});
 const result=await service.check();
 assert.equal(requests.length,5);assert.equal(result.checkedAt,time.now());assert.equal(result.nextCheckAt,time.now()+CACHE_MS);
 assert(result.providers.every(x=>x.state==='reachable'&&x.latencyMs===0&&!('reason'in x)));
 for(const {url,options} of requests){assert.equal(new URL(url).pathname,'/');assert.equal(options.method,'HEAD');assert.deepEqual(options.headers,{});assert(!('body'in options));assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');}
 assert.equal(time.count,0);service.close();
});

test('cache lasts sixty seconds; force and overlapping clients share one batch with five requests',async()=>{
 const time=clock(),fake=deferredTransport(),service=createProviderReachability({...time,transport:fake.transport});
 const first=service.check(),overlap=service.check({force:true});await flush();assert.equal(fake.calls.length,5);assert.equal(time.count,5);
 fake.calls.forEach(call=>call.resolve({status:200}));const [a,b]=await Promise.all([first,overlap]);assert.deepEqual(a,b);
 a.providers[0].label='mutated';assert.equal((await service.check()).providers[0].label,'DeepSeek');assert.equal(fake.calls.length,5);
 await time.advance(CACHE_MS-1);await service.check();assert.equal(fake.calls.length,5);
 const forced=service.check({force:true}),ordinary=service.check();await flush();assert.equal(fake.calls.length,10);fake.calls.slice(5).forEach(call=>call.resolve({status:429}));assert.deepEqual(await forced,await ordinary);
 await time.advance(CACHE_MS);const expired=service.check();await flush();assert.equal(fake.calls.length,15);fake.calls.slice(10).forEach(call=>call.resolve({status:500}));await expired;assert.equal(time.count,0);service.close();
});

test('deadline aborts every request even when an injected transport ignores cancellation',async()=>{
 const time=clock(),fake=deferredTransport(),service=createProviderReachability({...time,transport:fake.transport});
 const resultPromise=service.check();await flush();assert.equal(fake.calls.length,5);
 await time.advance(DEADLINE_MS-1);assert(fake.calls.every(x=>!x.options.signal.aborted));
 await time.advance(1);const result=await resultPromise;assert(result.providers.every(x=>x.state==='unreachable'&&x.reason==='timeout'));assert(fake.calls.every(x=>x.options.signal.aborted));assert.equal(time.count,0);service.close();
});

test('errors expose only network categories and never underlying URLs or key-like values',async()=>{
 const time=clock(),codes=['ENOTFOUND','CERT_HAS_EXPIRED','ECONNRESET','ETIMEDOUT','EAI_AGAIN'];let calls=0;
 const service=createProviderReachability({...time,transport:async()=>{throw Object.assign(Error('https://private.example/secret?api_key=never-expose'),{cause:{code:codes[calls++]}});}});
 const result=await service.check();assert.deepEqual(result.providers.map(x=>x.reason),['dns','tls','network','timeout','dns']);assert(result.providers.every(x=>x.state==='unreachable'));assert(!JSON.stringify(result).includes('secret'));assert(!JSON.stringify(result).includes('example'));assert.equal(time.count,0);service.close();
});

test('offline and disabled make zero requests and cancel in-flight work without stale reachable results',async()=>{
 const time=clock(),fake=deferredTransport();let config={networkMode:'offline'};
 const service=createProviderReachability({...time,transport:fake.transport,getConfig:()=>config});
 for(const mode of [{networkMode:'offline'},{providerSharksEnabled:false}]){config=mode;const result=await service.check({force:true});assert.equal(result.nextCheckAt,0);assert.equal(result.checkedAt,0);assert(result.providers.every(x=>x.state==='offline'&&x.reason===(mode.networkMode?'offline':'disabled')));}
 assert.equal(fake.calls.length,0);
 config={};const pending=service.check();await flush();assert.equal(fake.calls.length,5);config={networkMode:'offline'};service.refresh();const offline=await pending;assert(offline.providers.every(x=>x.state==='offline'&&x.reason==='offline'));assert(fake.calls.every(x=>x.options.signal.aborted));assert.equal(time.count,0);
 fake.calls.forEach(x=>x.resolve({status:200}));await flush();config={};const resumed=service.check();await flush();assert.equal(fake.calls.length,10);fake.calls.slice(5).forEach(x=>x.resolve({status:200}));await resumed;
 config={providerSharksEnabled:false};service.refresh();assert((await service.check()).providers.every(x=>x.reason==='disabled'));assert.equal(time.count,0);service.close();
});

test('Qwen region invalidates the old batch and rechecks the correct origin, with no permanent timer',async()=>{
 const time=clock(),fake=deferredTransport();let config={qwenRegion:'cn'};
 const service=createProviderReachability({...time,transport:fake.transport,getConfig:()=>config});const pending=service.check();await flush();
 config={qwenRegion:'intl'};service.refresh();await flush();assert.equal(fake.calls.length,10);assert(fake.calls.slice(0,5).every(x=>x.options.signal.aborted));assert.equal(fake.calls[6].url,probeTargets('intl')[1].url);
 fake.calls.slice(5).forEach(x=>x.resolve({status:200}));await pending;assert.equal(time.count,0);await time.advance(10*CACHE_MS);assert.equal(fake.calls.length,10);service.close();
});

test('closing aborts work and releases all deadlines; invalid parameters cannot start networking',async()=>{
 const time=clock(),fake=deferredTransport(),service=createProviderReachability({...time,transport:fake.transport});
 for(const invalid of [null,[],{force:'yes'},{url:'https://example.org'}])await assert.rejects(service.check(invalid));assert.equal(fake.calls.length,0);
 const pending=service.check();await flush();service.close();const result=await pending;assert(result.providers.every(x=>x.state==='offline'&&x.reason==='closed'));assert(fake.calls.every(x=>x.options.signal.aborted));assert.equal(time.count,0);await service.check({force:true});assert.equal(fake.calls.length,5);
});

test('stdio reachability never blocks settings; disable and strict offline cancel probes immediately',async(t)=>{
 const fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process'),readline=require('node:readline');
 const root=path.resolve(__dirname,'../..'),build=path.join(root,'build','v'+require('../../package.json').version);await fs.mkdir(build,{recursive:true});const dir=await fs.mkdtemp(path.join(build,'provider-reachability-test-'));
 // Stub only the HTTPS transport before loading the real stdio server. Nothing
 // can reach an external network; withheld responses reproduce a slow endpoint.
 const script=`const https=require('node:https'),{EventEmitter}=require('node:events');https.request=(url,options)=>{const request=new EventEmitter();request.end=()=>process.stderr.write(JSON.stringify({probe:url})+'\\n');options.signal.addEventListener('abort',()=>request.emit('error',Object.assign(Error('aborted'),{code:'ABORT_ERR'})),{once:true});return request;};require(${JSON.stringify(path.join(root,'shared/server.cjs'))});`;
 const child=spawn(process.execPath,['-e',script],{cwd:root,env:{...process.env,VOLTF_ROOT:root,VOLTF_NATIVE_DATA:dir},stdio:['pipe','pipe','pipe']});
 const exited=new Promise(resolve=>child.once('exit',resolve));const pending=new Map(),probes=[];let sequence=0,errors='';
 const output=readline.createInterface({input:child.stdout}),diagnostic=readline.createInterface({input:child.stderr});
 output.on('line',line=>{const value=JSON.parse(line),waiter=pending.get(value.id);if(waiter){pending.delete(value.id);clearTimeout(waiter.timer);value.error?waiter.reject(Error(value.error)):waiter.resolve(value.result);}});
 diagnostic.on('line',line=>{try{const value=JSON.parse(line);if(value.probe)probes.push(value.probe);else errors+=line;}catch{errors+=line;}});
 const request=(method,params={},timeout=2000)=>new Promise((resolve,reject)=>{const id=String(++sequence),timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out: '+errors));},timeout);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,method,params})+'\n');});
 const waitProbes=async count=>{const start=Date.now();while(probes.length<count){if(Date.now()-start>2000)throw Error('probe did not start: '+errors);await new Promise(resolve=>setTimeout(resolve,10));}};
 t.after(async()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('test cleanup'));}pending.clear();child.stdin.end();child.kill('SIGTERM');await exited;output.close();diagnostic.close();await fs.rm(dir,{recursive:true,force:true});});
 const settings=await request('settingsGet',{},20000);assert.equal(settings.preferences.providerSharksEnabled,true);
 const first=request('providerReachability');await waitProbes(5);await request('settingsGet');
 await request('preferencesSave',{patch:{providerSharksEnabled:false}});assert((await first).providers.every(x=>x.reason==='disabled'));
 assert((await request('providerReachability',{force:true})).providers.every(x=>x.reason==='disabled'));assert.equal(probes.length,5);
 await request('preferencesSave',{patch:{providerSharksEnabled:true}});const second=request('providerReachability');await waitProbes(10);
 await request('settingsSave',{networkMode:'offline'});assert((await second).providers.every(x=>x.reason==='offline'));
 assert((await request('providerReachability',{force:true})).providers.every(x=>x.reason==='offline'));assert.equal(probes.length,10);
 await request('settingsSave',{networkMode:'cloud',qwenRegion:'intl'});const regional=request('providerReachability');await waitProbes(15);assert.equal(probes[11],probeTargets('intl')[1].url);
 await request('settingsSave',{qwenRegion:'cn'});await waitProbes(20);assert.equal(probes[16],probeTargets('cn')[1].url);
 await request('credentialsFileSave',{provider:'qwen',apiKey:'test-only-qwen-fixture',qwenRegion:'intl'});await waitProbes(25);assert.equal(probes[21],probeTargets('intl')[1].url);
 await request('preferencesSave',{patch:{providerSharksEnabled:false}});assert((await regional).providers.every(x=>x.reason==='disabled'));
 const persisted=await fs.readFile(path.join(dir,'settings.json'),'utf8');assert(!persisted.includes('checkedAt'));assert(!persisted.includes('latencyMs'));assert(!persisted.includes('reachable'));
 assert(!persisted.includes('test-only-qwen-fixture'));
});
