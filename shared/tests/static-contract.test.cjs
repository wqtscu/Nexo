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
test('Windows and macOS share the connection choices and ChatGPT actions in every UI language',async t=>{
 const locales=JSON.parse(read('shared/locales/ui.json'));
 const {setLanguage,t:label}=await import('../../windows/ui/locale.js');
 const mac=read('macOS/Sources/App/SettingsView.swift')+read('macOS/Sources/App/ChatGPTConnectionSettings.swift');
 const win=read('windows/ui/app.js')+read('windows/ui/accounts.js');
 const keys=['联网策略','严格离线','仅文献联网','云端模型与文献联网','模型连接方式','使用 ChatGPT 登录',
  '重新登录并授权额度','启用云端模型联网后可登录和使用额度。','选择 ChatGPT 模型','读取可用模型',
  '重新检查连接','测试连接','查看用量','退出此账户','刷新模型','连接另一个账户'];
 const prior=globalThis.document;
 t.after(()=>{if(prior===undefined)delete globalThis.document;else globalThis.document=prior});
 globalThis.document={documentElement:{}};
 for(const key of keys)assert(mac.includes('"'+key+'"')&&win.includes("'"+key+"'"),key);
 for(const [language,strings] of Object.entries(locales)){
  setLanguage(language);
  for(const key of keys)assert.equal(label(key),strings[key],language+' '+key);
 }
});
