'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {root,build}=require('./test-paths.cjs'),{create,parse}=require('../../app/models/model-key-file.cjs');
const service=require('../../app/models/services.cjs');let observed;
service.callDeepSeek=async credential=>{observed=credential;return {choices:[{message:{content:'{"connected":true}'},finish_reason:'stop'}]}};
const {createStudio}=require('../studio-core.cjs');
test('key file persists providers independently, refreshes safely and never exposes secrets in status',async()=>{
 const dir=path.join(build,'key-file-unit');await fs.rm(dir,{recursive:true,force:true});const file=path.join(dir,'model-keys.json'),store=create(file);assert.deepEqual(store.status().configuredProviders,[]);store.ensure();assert.equal(Object.keys(JSON.parse(await fs.readFile(file)).providers).length,5);
 store.save('deepseek','fake_deepseek_123456');store.save('qwen','fake_qwen_123456','intl');assert.equal(store.get('qwen').region,'intl');assert.equal(store.get('deepseek').apiKey,'fake_deepseek_123456');assert(!JSON.stringify(store.status()).includes('fake_'));
 if(process.platform!=='win32')assert.equal((await fs.stat(file)).mode&0o777,0o600);
 const loaded=create(file);assert.equal(loaded.get('deepseek').apiKey,'fake_deepseek_123456');store.save('deepseek','fake_new_key_123456');assert.equal(loaded.get('deepseek').apiKey,'fake_new_key_123456');store.save('deepseek','');assert.equal(loaded.get('deepseek'),null);assert.equal(loaded.get('qwen').apiKey,'fake_qwen_123456');
 await fs.writeFile(file,'{"secret":"fake_do_not_echo_123456" invalid');assert.throws(()=>loaded.get('qwen'),/JSON/);assert(!JSON.stringify(loaded.status()).includes('fake_'));assert.throws(()=>loaded.save('qwen','fake_replacement_123456'),/JSON/);assert((await fs.readFile(file,'utf8')).includes('fake_do_not_echo_123456'));
 await fs.rm(file);assert.equal(loaded.get('qwen'),null);
});
test('key file rejects unknown provider/endpoints, huge input and symlinks',async()=>{
 assert.throws(()=>parse(JSON.stringify({schema:1,providers:{custom:{apiKey:'fake_123456789'}}})),/结构/);assert.throws(()=>parse(JSON.stringify({schema:1,providers:{deepseek:{apiKey:'fake_123456789',endpoint:'https://other.invalid'}}})),/格式/);
 const dir=path.join(build,'key-file-boundary');await fs.mkdir(dir,{recursive:true});const target=path.join(dir,'model-keys.json');await fs.writeFile(target,' '.repeat(33000));assert.match(create(target).status().error,/32 KB/);const link=path.join(dir,'linked.json');await fs.rm(link,{force:true});await fs.symlink(target,link);assert.match(create(link).status().error,/普通文件/);
});
test('core loads file keys after restart and passes only the matching provider to the API',async()=>{
 const dataRoot=path.join(build,'key-file-core');await fs.rm(dataRoot,{recursive:true,force:true});const opts={projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}};let studio=createStudio(opts);await studio.initialize();let h=studio.handlers;
 await h.credentialsFileOpen();await h.credentialsFileSave({provider:'deepseek',apiKey:'fake_deepseek_saved_123456'});await h.credentialsFileSave({provider:'qwen',apiKey:'fake_qwen_saved_123456',qwenRegion:'intl'});const saved=await h.settingsGet();assert(saved.hasApiKey);assert(saved.keyFile.configuredProviders.includes('deepseek'));assert(!JSON.stringify(saved).includes('fake_'));studio.close();
 studio=createStudio(opts);await studio.initialize();h=studio.handlers;assert((await h.settingsGet()).hasApiKey);await h.credentialsTest({provider:'qwen'});assert.equal(observed.provider,'qwen');assert.equal(observed.apiKey,'fake_qwen_saved_123456');assert.equal(observed.region,'intl');
 await h.credentialsSave({provider:'deepseek',apiKey:'fake_session_override_123456'});await h.credentialsTest({provider:'deepseek'});assert.equal(observed.apiKey,'fake_session_override_123456');
 await h.credentialsSave({provider:'qwen',apiKey:'fake_qwen_session_123456'});await h.credentialsTest({provider:'qwen'});assert.equal(observed.apiKey,'fake_qwen_session_123456');assert.equal(observed.region,'intl','memory key must preserve the file region');
 await h.credentialsFileSave({provider:'deepseek',apiKey:'fake_new_file_123456'});await h.credentialsTest({provider:'deepseek'});assert.equal(observed.apiKey,'fake_new_file_123456','file save replaces the prior memory override');
 await h.credentialsFileSave({provider:'qwen',apiKey:'fake_qwen_new_file_123456',qwenRegion:'cn'});await h.credentialsTest({provider:'qwen'});assert.equal(observed.apiKey,'fake_qwen_new_file_123456');assert.equal(observed.region,'cn');
 await h.credentialsRegionSave({qwenRegion:'intl'});await h.credentialsTest({provider:'qwen'});assert.equal(observed.apiKey,'fake_qwen_new_file_123456');assert.equal(observed.region,'intl');assert.equal((await h.settingsGet()).qwenRegion,'intl');
 await h.credentialsSave({provider:'deepseek',apiKey:'fake_last_memory_123456'});await h.credentialsClear({provider:'deepseek'});assert(!(await h.settingsGet()).configuredProviders.includes('deepseek'));assert((await h.settingsGet()).configuredProviders.includes('qwen'));const lastCall=observed;await assert.rejects(h.credentialsTest({provider:'deepseek'}),/请先保存/);assert.equal(observed,lastCall,'clear must fail before any provider request');assert(!JSON.stringify(await h.settingsGet()).includes('fake_'));studio.close();
 studio=createStudio(opts);await studio.initialize();h=studio.handlers;await assert.rejects(h.credentialsTest({provider:'deepseek'}),/请先保存/);await h.credentialsTest({provider:'qwen'});assert.equal(observed.apiKey,'fake_qwen_new_file_123456');studio.close();
});
test('keychain fallback stays distinct from a temporary override and is not written to the workspace',async()=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'credential-continuity-'));
 const opts={projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}};
 const keychain='fake_keychain_value_123456',temporary='fake_temporary_value_123456';
 let studio=createStudio(opts);
 try {
  await studio.initialize();let h=studio.handlers;
  assert.deepEqual((await h.settingsGet()).credentialSources,{});
  assert.deepEqual((await h.credentialsKeychainLoad({provider:'deepseek',apiKey:keychain})).credentialSources,{deepseek:'keychain'});
  await h.credentialsTest({provider:'deepseek'});assert.equal(observed.apiKey,keychain);
  assert.deepEqual((await h.credentialsSave({provider:'deepseek',apiKey:temporary})).credentialSources,{deepseek:'temporary'});
  await h.credentialsTest({provider:'deepseek'});assert.equal(observed.apiKey,temporary);
  assert(!JSON.stringify(await h.settingsGet()).includes('fake_'));
  assert(!(await fs.readFile(path.join(dataRoot,'settings.json'),'utf8')).includes('fake_'));
  await studio.close();studio=createStudio(opts);
  await studio.initialize();h=studio.handlers;
  assert.deepEqual((await h.settingsGet()).credentialSources,{});
  await h.credentialsKeychainLoad({provider:'deepseek',apiKey:keychain});
  await h.credentialsFileSave({provider:'deepseek',apiKey:'fake_file_value_123456'});
  assert.equal((await h.settingsGet()).credentialSources.deepseek,'file');
  await h.credentialsClear({provider:'deepseek'});
  assert.deepEqual((await h.settingsGet()).credentialSources,{});
 } finally {await studio.close();}
});
