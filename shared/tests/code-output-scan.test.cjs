'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{build}=require('./test-paths.cjs'),{checkedFiles}=require('../../app/figures/code-plot.cjs');
test('running cache scans tolerate disappeared temporary files but final scans stay strict',async()=>{
 const dir=path.join(build,'transient-scan-'+crypto.randomUUID());await fs.mkdir(dir);const file=path.join(dir,'fontlist.json.matplotlib-lock');await fs.writeFile(file,'temporary');const native=fs.lstat;
 try{fs.lstat=async p=>{if(p===file)throw Object.assign(Error('simulated natural cache-lock deletion'),{code:'ENOENT'});return native(p)};assert.deepEqual(await checkedFiles(dir,undefined,{},true),{});await assert.rejects(checkedFiles(dir),{code:'ENOENT'});}finally{fs.lstat=native;}
 const target=path.join(dir,'link');await fs.symlink(file,target);await assert.rejects(checkedFiles(dir,undefined,{},true),/符号链接/);await assert.rejects(checkedFiles(dir),/符号链接/);
});
