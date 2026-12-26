'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {collectImportFiles}=require('../app/data/import-selection.cjs');
const base=path.resolve('build/v'+require('../package.json').version+'/import-selection-tests');
test('folder selection recognizes battery data, bounds scanning and reports omissions',async t=>{
 await fs.mkdir(base,{recursive:true});
 const root=await fs.mkdtemp(path.join(base,'case-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.mkdir(path.join(root,'nested'));await fs.mkdir(path.join(root,'hidden.app'));
 for(const file of ['a.ndax','B.NDA','data.csv','nested/x.xlsx','paper.pdf','data.metadata.json','.hidden.csv','hidden.app/private.csv'])await fs.writeFile(path.join(root,file),'test only');
 await fs.symlink(root,path.join(root,'cycle'));
 await t.test('all Neware formats and nested tables; no metadata, packages, hidden files or symlink cycles',async()=>{
  const selected=await collectImportFiles([root,path.join(root,'a.ndax')]);
  assert.deepEqual(selected.paths.map(f=>path.relative(root,f)).sort(),['B.NDA','a.ndax','data.csv','nested/x.xlsx']);assert.equal(selected.skipped,3);
 });
 await t.test('zero matches is actionable rather than silently succeeding',async()=>{
  await assert.rejects(collectImportFiles([path.join(root,'paper.pdf')]),/没有找到.*文献库/);
 });
 await t.test('missing file reports access or location instead of an empty result',async()=>{
  await assert.rejects(collectImportFiles([path.join(root,'missing.csv')]),/无法读取/);
 });
 await t.test('file limit fails before import rather than dropping excess files',async()=>{
  await assert.rejects(collectImportFiles([root],{maxFiles:2}),/尚未导入/);
 });
 await t.test('entry traversal bound stops large folders',async()=>{
  await assert.rejects(collectImportFiles([root],{maxEntries:2}),/内容过多/);
 });
 await t.test('relative paths are rejected',async()=>{await assert.rejects(collectImportFiles(['data.csv']),/本机/)});
});
