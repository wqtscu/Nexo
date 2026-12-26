const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('native startup has zero npm UI dependencies',()=>{const p=JSON.parse(read('package.json'));assert(!p.dependencies);assert(!p.devDependencies);assert.equal(p.scripts.start,'node shared/launch.cjs');for(const f of ['shared/server.cjs','shared/studio-core.cjs'])assert(!/require\(['"](?:electron|react|react-dom)/.test(read(f)));});
test('the native bridge uses the local JSON Lines server',()=>{
 const bridge=read('macOS/Sources/App/Bridge.swift');
 assert(bridge.includes('server.cjs'));
 assert(!/WKWebView|BrowserWindow/.test(bridge));
});
test('macOS chat opens without a decorative WebKit view or provider polling',()=>{
 for (const file of ['App/WorkspaceView','Chat/EmptyConversationView','Chat/AgentWaitingView']){
  assert.doesNotMatch(read('macOS/Sources/'+file+'.swift'),/WKWebView|ProviderOcean|providerReachability/);
 }
 assert(!read('macOS/build.sh').includes('ambient/ocean'));
});
test('the macOS design matches the compact size token',()=>{
 const tokens=JSON.parse(read('shared/design-tokens.json'));
 assert.equal(tokens.font,'Arial');
 assert(read('macOS/Sources/App/NexoApp.swift').includes(`minWidth:${tokens.layout.minimumWidth}`));
});
