'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBoundary}=require('../../app/runtime/local-proxy.cjs');
const env={NEXO_LOCAL_PROXY_PORT:'4101',NEXO_NATIVE_UI:'1',HTTPS_PROXY:'http://127.0.0.1:4101',
 NODE_USE_ENV_PROXY:'1',NO_PROXY:'localhost,127.0.0.1,::1'};
test('a Mac native proxy change applies at an idle boundary and cannot replace a manual proxy',async()=>{
 const changes=[];
 const factory=(config=env,platform='darwin')=>createBoundary({platform,env:config,reset:next=>changes.push(next)});
 const exec=factory();
 for(const port of [null,4101,0,-1,65536,'443',2.5,'http://example.org'])await exec(port,()=>true);
 for(const changed of [{...env,https_proxy:'http://other'},{...env,NEXO_NATIVE_UI:'0'},
  {...env,NEXO_LOCAL_PROXY_PORT:''},{...env,HTTPS_PROXY:'http://other:4101'}])await factory(changed)(4102,()=>true);
 await factory(env,'win32')(4102,()=>true);
 assert.equal(changes.length,0);
 let release;
 const pending=exec(4101,()=>new Promise(resolve=>{release=resolve}));
 await assert.rejects(exec(4102,()=>assert.fail('port changed during an active operation')),/端口/);
 release();await pending;
 assert.equal(await exec(4102,()=>42),42);
 await exec(4102,()=>true);
 assert.deepEqual(changes,[{...env,HTTPS_PROXY:'http://127.0.0.1:4102'}]);
 await exec(4101,()=>true);assert.deepEqual(changes[1],env);
});
