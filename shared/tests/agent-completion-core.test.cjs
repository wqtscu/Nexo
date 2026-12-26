'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {root,build,output}=require('./test-paths.cjs');
const dataRoot=path.join(build,'completion-core-'+Date.now()),folder=path.join(dataRoot,'synthetic-sources');let responses=[],requestCount=0;
require('../../app/models/services.cjs').callDeepSeek=async(_auth,_model,body)=>{
 const action=responses.shift();assert(action,'Unexpected model call');const value=typeof action==='function'?action(body):action;requestCount++;
 return {choices:[{finish_reason:value.tool?'tool_calls':'stop',message:value.tool?{tool_calls:[{id:'completion-'+requestCount,type:'function',function:{name:value.tool,arguments:JSON.stringify(value.args)}}]}:{content:value.message}}]};
};
const last=body=>JSON.parse(body.messages.filter(m=>m.role==='tool').at(-1).content);
const digest=async name=>crypto.createHash('sha256').update(await fs.readFile(path.join(folder,name))).digest('hex');
test('real parser repairs a failed input after a full 32-file batch, reuses identical data and persists accurate completion',async()=>{
 await fs.mkdir(folder,{recursive:true});const csvNames=Array.from({length:31},(_,i)=>`same-data-${i+1}.csv`);for(const name of csvNames)await fs.writeFile(path.join(folder,name),'x,y\n1,2\n2,4\n3,6\n');
 execFileSync(path.join(root,'work/.venv/bin/python'),['-c','from openpyxl import Workbook\nimport sys\nw=Workbook(); s=w.active; s.title="Data"; s.append(["Synthetic fixture",None]); s.append(["No experimental measurements",None]); s.append(["x","y"]); s.append([1,3]); s.append([2,7]); w.save(sys.argv[1])',path.join(folder,'headers.xlsx')],{cwd:root});
 const sources=[...csvNames,'headers.xlsx'],before=await Promise.all(sources.map(digest));const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:path.join(dataRoot,'workspace'),emit:()=>{},dialog:async()=>({canceled:false,filePaths:[folder]}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({model:'deepseek-flash',apiKey:'test-only-synthetic-completion'});let s=await h.createSession();s=await h.agentGrantFolder({id:s.id});const rootId=s.agentFolders[0].id;
  responses=[{tool:'import_files',args:{rootId,files:[...csvNames.map(path=>({path})),{path:'headers.xlsx',sheet:'Data',headerRow:1}]}},body=>{const r=last(body);assert.equal(r.complete,false);assert.equal(r.imported,31);assert.equal(r.results.filter(x=>x.reused).length,30);assert.equal(r.coverage.failed,1);return {message:'所有文件已导入'};},body=>{assert(body.messages.at(-1).content.includes('headers.xlsx'));return {tool:'import_file',args:{rootId,path:'headers.xlsx',sheet:'Data',headerRow:3}};},{message:'32个文件均已检查并导入，重复内容已复用，Excel表头已修正。'}];
  s=await h.chat({id:s.id,text:'导入32个文件，逐一核查；遇到表头问题根据实际内容修正后继续，不重复导入成功文件。'});assert.equal(s.datasets.length,2);assert.equal(s.agentRun.status,'completed_with_errors',s.messages.at(-1).text);assert.equal(s.agentRun.completion.completion.pending.length,0);assert.equal(s.agentRun.completion.completion.succeeded,32);assert.equal(s.agentRun.step,2);
  const ids=s.datasets.map(d=>d.id);responses=[{tool:'import_files',args:{rootId,files:[{path:'headers.xlsx',sheet:'Data',headerRow:2}]}},{message:'全部完成'},{message:'全部完成'},{message:'全部完成'}];s=await h.chat({id:s.id,text:'导入该Excel，使用第二行作为表头。'});assert.equal(s.agentRun.status,'incomplete');assert.match(s.messages.at(-1).text,/headers.xlsx/);assert.match(s.messages.at(-1).text,/尚未全部完成/);assert.deepEqual(s.datasets.map(d=>d.id),ids);
  const priorFigures=s.figures.map(f=>({id:f.id,artifactId:f.artifact?.id})),excluded=await h.plotBatteryFiles({id:s.id,datasetIds:ids,firstCycles:10});assert.equal(excluded.complete,true);assert.equal(excluded.plotted,0);assert.equal(excluded.excluded,2);assert.equal(excluded.files.length,2);assert(excluded.files.every(f=>f.status==='excluded'&&f.reason));assert.match(excluded.session.messages.at(-1).text,/本次没有生成图形/);assert.deepEqual(excluded.session.figures.map(f=>({id:f.id,artifactId:f.artifact?.id})),priorFigures);
  assert.deepEqual(await Promise.all(sources.map(digest)),before);
  await fs.writeFile(path.join(output,'agent-completion-core.json'),JSON.stringify({passed:true,dataRoot,network:'mocked native tools; no cloud request',fixtures:'31 identical synthetic CSV files and one synthetic XLSX',actualParser:true,batchFiles:32,newDatasets:2,reusedSources:30,originalHashesUnchanged:true,successfulImportsPreserved:true,correctedHeaderRecoveredWithoutUserRepeat:true,incompleteCannotClaimCompleted:true,allInapplicableAccountedWithoutFalsePlotClaim:true},null,2));
 }finally{studio.close();}
});
