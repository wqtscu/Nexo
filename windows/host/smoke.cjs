// Windows QA uses disposable app data, a fixed DOM check plus synthetic bytes and the shipped astronomy dataset.
'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
if(process.platform!=='win32'||process.arch!=='x64') throw Error('Requires Windows x64');
const root=path.resolve(__dirname,'..','..');
function account(op,buffer,success){
  const r=spawnSync(path.join(root,'Nexo.Account.exe'),[op],{windowsHide:true,input:buffer,timeout:15000});
  if(r.error) throw r.error;
  if(r.stderr.length || (success ? (r.status!==0||!r.stdout.length) : (!r.status||r.stdout.length))) throw Error('Unexpected DPAPI result');
  return r.stdout;
}
const sample=Buffer.from(Array.from({length:256},(_,i)=>i));
const sealed=account('protect',sample,true);
assert(!sealed.equals(sample));
if(!account('unprotect',sealed,true).equals(sample))throw Error('DPAPI round-trip failed');
account('unprotect',sample,false);
console.log('PASS: protected, restored and rejected synthetic account data.');
const labels=spawnSync(path.join(root,'Nexo.exe'),['--local-sample-labels'],{cwd:root,windowsHide:true,input:Buffer.from('invalid'),timeout:8000});
assert.equal(labels.status,0);assert.equal(labels.stdout.toString(),'null');
console.log('PASS: damaged label input rejected without starting the desktop.');
const window=spawnSync(path.join(root,'Nexo.exe'),['--ui-smoke'],{cwd:root,timeout:70000,stdio:'ignore'});
if(window.error) throw window.error;
if(window.status===8) throw Error('Check menu layout, language, composer shortcuts, WebView2 search, the PDF worker and offline ChatGPT settings.');
if(window.status!==0) throw Error('Nexo --ui-smoke failed with exit code '+window.status);
console.log('PASS: WebView2 startup, menu bounds at three sizes, language, menu focus, IME guard, Shift+Enter, keyboard slash templates, search, local PDF links, parallel and Chinese views, formula indices, notebook table edits, protocol undo, RTF export, simulated platform usage and offline ChatGPT entry.');

const study=spawnSync(path.join(root,'Nexo.exe'),['--study-smoke'],{cwd:root,timeout:175000,stdio:'ignore'});
if(study.error)throw study.error;
if(study.status!==0){
  const steps=['start','find astronomy tool','select study','check result and open save dialog',
    'save record','open archived result','verify archived value and follow source','verify original message',
    'open attachments','start comparison','verify rates and voltage','render cited page','inspect raw data','verify flagged rows',
    'new chat','handoff menu','handoff entry','select hypothesis','place draft','verify unsent draft'];
  throw Error('Nexo --study-smoke failed, code '+study.status+' at '+(steps[study.status-10]||'native startup or deadline'));
}
console.log('PASS: native WebView2 study, 17 observations, saved record, exact message, 80% vs 90%, cited PDF, four source rows and unsent hypothesis draft.');
