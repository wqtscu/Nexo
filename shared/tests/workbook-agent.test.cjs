'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {root,build,output}=require('./test-paths.cjs'),state=path.join(build,'workbook-agent-'+crypto.randomUUID()),folder=path.join(state,'sources');
let commands=[],calls=0;global.fetch=async()=>{throw Error('Network forbidden in synthetic test')};
require('../../app/models/services.cjs').callDeepSeek=async(_auth,_model,body)=>{
 if(body.messages[0].content.startsWith('Name a scientific'))return {choices:[{finish_reason:'stop',message:{content:'{"title":"Synthetic sensor QA"}'}}]};
 const item=commands.shift();assert(item,'unexpected model call');const c=typeof item==='function'?item(body):item;calls++;
 return {choices:[{finish_reason:c.tool?'tool_calls':'stop',message:c.tool?{tool_calls:[{id:'workbook-'+calls,type:'function',function:{name:c.tool,arguments:JSON.stringify(c.args)}}]}:{content:c.message}}]};
};
const last=b=>JSON.parse(b.messages.filter(m=>m.role==='tool').at(-1).content);
test('generic workbook: inspect, in-cell reference, explicit raw import and actual sandbox plot',async()=>{
 await fs.mkdir(folder,{recursive:true});execFileSync(path.join(root,'work/.venv/bin/python'),['-B','-c','import sys;from pathlib import Path;sys.path.insert(0,"tests");from workbook_generic_test import fixture;fixture(Path(sys.argv[1]))',folder],{cwd:root});
 const file=path.join(folder,'sensors.xlsx'),before=crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:path.join(state,'workspace'),emit:()=>{},dialog:async()=>({canceled:false,filePaths:[folder]}),openPath:async()=>{},openExternal:async()=>{throw Error('external open forbidden')}});
 try{
  await studio.initialize();const h=studio.handlers;await h.settingsSave({model:'deepseek-flash',apiKey:'synthetic-no-network',networkMode:'cloud'});let s=await h.createSession();s=await h.agentGrantFolder({id:s.id});const rootId=s.agentFolders[0].id;let imageId,workbookSha,datasetId;
  commands=[{tool:'inspect_file',args:{rootId,path:'sensors.xlsx',sheet:'Sensors'}},body=>{const r=last(body);assert.equal(r.images.length,1);imageId=r.images[0].image_id;workbookSha=r.workbook_sha256;assert.equal(r.images[0].cell,'F2');return {tool:'import_workbook_image',args:{rootId,path:'sensors.xlsx',imageId,workbookSha256:workbookSha}};},body=>{const r=last(body);assert.equal(r.visualReference,true);assert.equal(r.workbookSource.workbook_sha256,before);return {tool:'import_file',args:{rootId,path:'sensors.xlsx',sheet:'Sensors',cellRange:'A2:D4',headerMode:'column_letters'}};},body=>{const r=last(body);assert.equal(r.dataset.rows,3);datasetId=r.dataset_id;return {tool:'run_plot_code',args:{datasetIds:[datasetId],title:'Independent sensor axes',code:`df = data[${JSON.stringify(datasetId)}]\nfig, ax = plt.subplots()\nfor x,y in [('A','B'),('C','D')]:\n    pair=df[[x,y]].dropna()\n    ax.plot(pair[x],pair[y],label=x+'/'+y)\nax.legend()\nax.set_xlabel('Recorded independent variable')\nax.set_ylabel('Signal $x^{-2}$')\n`}};},body=>{const r=last(body);assert(!r.error,JSON.stringify(r));return {message:'Synthetic sensor source preserved; two independently paired curves and one reference image imported.'};}];
  s=await h.chat({id:s.id,text:'Use the synthetic sensor workbook and its picture as a reference. Preserve independently paired columns and missing values.'});assert.equal(commands.length,0);assert.equal(s.agentRun.status,'completed',s.messages.at(-1).text);assert.equal(s.figures.length,1);assert.equal(s.config.plot_type,'custom');
  const art=JSON.parse(await fs.readFile(path.join(s.artifact.out,'project.json')));assert.equal(art.presentation[0].lines,2);assert((await fs.stat(path.join(s.artifact.out,'figure.svg'))).size>0);assert((await fs.stat(path.join(s.artifact.out,'figure.pptx'))).size>0);
  const refs=await h.referenceIndex({id:s.id});assert(refs.some(x=>x.kind==='image'));
  s=await h.agentPermission({id:s.id,mode:'read_only'});commands=[{tool:'import_workbook_image',args:{rootId,path:'sensors.xlsx',imageId,workbookSha256:workbookSha}}];s=await h.chat({id:s.id,text:'Read-only permission must refuse a new image import.'});assert.equal(s.agentRun.status,'denied');
  assert.equal(crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex'),before);
  await fs.writeFile(path.join(output,'workbook-agent-verification.json'),JSON.stringify({passed:true,syntheticOnly:true,networkCalls:0,model:'controlled response stub',actualParser:true,actualSandboxPlot:true,readOnlyEnforced:true,sourceUnchanged:true,artifact:s.artifact.out,state},null,2));
 }finally{await studio.close()}
});
test('high-resolution appearance images remain byte-identical and bounded',async()=>{
 await fs.mkdir(folder,{recursive:true});const image=path.join(folder,'high-resolution.png');execFileSync(path.join(root,'work/.venv/bin/python'),['-B','-c','from PIL import Image;import sys;Image.new("RGB",(6400,4600),"white").save(sys.argv[1])',image]);const ref=require('../../app/figures/reference-style.cjs'),parsed=await ref.readImage(image);assert.equal(parsed.width*parsed.height,29440000);assert.deepEqual(parsed.bytes,await fs.readFile(image));const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot:path.join(state,'hires-workspace'),emit:()=>{},dialog:async()=>({canceled:false,filePaths:[folder]}),openPath:async()=>{},openExternal:async()=>{}});try{await studio.initialize();let s=await studio.handlers.createSession();s=await studio.handlers.agentGrantFolder({id:s.id});const r=await studio.handlers.importFiles({id:s.id,rootId:s.agentFolders[0].id,files:[{path:'high-resolution.png',purpose:'reference'}]});assert.equal(r.complete,true,JSON.stringify(r));assert.equal(r.results[0].dataset.kind,'image');}finally{await studio.close()}
});

test('desktop import recognizes instrument CSV delimiters and isolates ambiguous workbook sheets',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'import-formats-'));
 t.after(()=>fs.rm(dataRoot,{recursive:true,force:true}));
 const fixtures=path.join(dataRoot,'fixtures');
 await fs.mkdir(fixtures);
 const source=path.join(fixtures,'instrument.csv'),utf16=path.join(fixtures,'utf16.csv'),book=path.join(fixtures,'sheets.xlsx');
 const measurements='sample;potential (V);current (mA)\n"a;1";0.1;2.8\n"b;2";0.2;4.4\n';
 await fs.writeFile(source,measurements);
 await fs.writeFile(utf16,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(measurements.replaceAll(';','\t'),'utf16le')]));
 execFileSync(path.join(root,'work/.venv/bin/python'),['-B','-c',
  'from openpyxl import Workbook\nimport sys\nw=Workbook()\nw.active.title="Header notes"\nw.active.append(["Notes"])\nw.active.append([1,2])\ns=w.create_sheet("Measurements")\ns.append(["x","y"])\ns.append([0.1,2.8])\nw.save(sys.argv[1])',book],{cwd:root});
 const visual=path.join(fixtures,'large-chart.png');
 execFileSync(path.join(root,'work/.venv/bin/python'),['-B','-c',
  'from PIL import Image;import sys;Image.new("RGB",(5000,4000),"white").save(sys.argv[1])',visual]);
 const inputs=[source,utf16,book,visual], digests=await Promise.all(inputs.map(file=>fs.readFile(file)));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},
  dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
 try{
  await studio.initialize();
  const h=studio.handlers;
  await h.settingsSave({networkMode:'offline'});
  const result=await h.importPaths({id:(await h.createSession()).id,paths:inputs});
  assert.equal(result.imported,4);
  assert.equal(result.failed,1);
  assert.match(result.warnings.join(' '),/Header notes.*数据区域/);
  assert.deepEqual(result.session.datasets.map(item=>item.fields),[
   ['sample','potential (V)','current (mA)'],['sample','potential (V)','current (mA)'],['x','y']]);
  assert.deepEqual(result.session.datasets.map(item=>item.rows),[2,2,1]);
  assert((await h.referenceIndex({id:result.session.id})).some(item=>item.kind==='image'));
  assert.deepEqual(await Promise.all(inputs.map(file=>fs.readFile(file))),digests);
 }finally{await studio.close();}
});

test('inspect_file previews only the selected CSV/TSV records before import',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'delimited-agent-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true})});
 t.after(async()=>{await studio.close();await fs.rm(dataRoot,{recursive:true,force:true});});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave({model:'deepseek-flash',apiKey:'synthetic-no-network',networkMode:'cloud'});
 const {id}=await h.createSession();
 const bytes=Buffer.from('\uFEFFcycle;capacity;note\n1;120;"a;b"\n2;108;"two\nlines"\n');
 const csv={name:'cycles.CSV',base64:bytes.toString('base64')};
 const {references:[source]}=await h.attachWorkflowChatFiles({id,files:[csv]});
 const args={rootId:source.id,path:csv.name};
 commands=[{tool:'inspect_file',args},body=>{
  const r=last(body);
  assert.equal(r.delimiter,';');assert.equal(r.headerReview.mode,'labels');
  assert.equal(r.headerReview.sha256,crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(r.cells,[['cycle','capacity','note'],['1','120','a;b'],['2','108','two\nlines']]);
  assert.equal(r.truncated,false);
  return {tool:'import_file',args};
 },body=>{
  const r=last(body);assert.equal(r.dataset.rows,2);assert.deepEqual(r.dataset.fields,['cycle','capacity','note']);
  return {message:'已核对两行记录。'};
 }];
 const run=await h.chat({id,text:'读取附件，检查数据行。',references:[source.id]});
 assert.equal(run.agentRun.status,'completed',run.messages.at(-1).text);assert.equal(commands.length,0);
 const second=await h.createSession();
 const line=['1','2','x'.repeat(130),'Bearer '+('z'.repeat(32)),...Array(9).fill('3')].join('\t');
 const tsv={name:'raw.tsv',base64:Buffer.from('\uFEFF'+Array(13).fill(line).join('\r\n'),'utf16le').toString('base64')};
 const {references:[table]}=await h.attachWorkflowChatFiles({id:second.id,files:[tsv]});
 await h.agentPermission({id:second.id,mode:'read_only'});
 const tab={rootId:table.id,path:tsv.name};
 commands=[{tool:'inspect_file',args:tab},body=>{
  const r=last(body);assert.equal(r.delimiter,'\t');assert.equal(r.headerReview.mode,'none');
  assert.equal(r.truncated,true);assert.equal(r.cells.length,12);assert.equal(r.cells[0].length,12);
  assert.deepEqual(r.cells[0].slice(0,3),['1','2','x'.repeat(120)]);
  assert.equal(r.cells[0][3],'Bearer [REDACTED_SECRET]');
  assert.equal(r.headerReview.first[3],'Bearer [REDACTED_SECRET]');
  return {message:'首行保留为数据。'};
 }];
 const viewed=await h.chat({id:second.id,text:'只预览附件。',references:[table.id]});
 assert.equal(viewed.agentRun.status,'completed',viewed.messages.at(-1).text);assert.equal(commands.length,0);
 assert.deepEqual(viewed.datasets,[]);
 for(const [request,reason] of [[{...tab,sheet:'Sheet1'},/CSV\/TSV/],[{...tab,path:csv.name},/仅能读取/]]){
  commands=[{tool:'inspect_file',args:request},body=>{
   const r=last(body);assert.match(r.error,reason);assert(!r.cells);return {message:'无法预览。'};
  }];
  const denied=await h.chat({id:second.id,text:'检查附件范围。',references:[table.id]});
  assert.equal(denied.agentRun.status,'completed_with_errors',denied.messages.at(-1).text);assert.equal(commands.length,0);
 }
});

test('chat table tools reject credential columns before exposing opaque values or creating datasets',async t=>{
 const dataRoot=await fs.mkdtemp(path.join(build,'delimited-scope-'));
 const studio=require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,emit:()=>{},dialog:async()=>({canceled:true})});
 t.after(async()=>{await studio.close();await fs.rm(dataRoot,{recursive:true,force:true});});
 await studio.initialize();
 const h=studio.handlers;
 await h.settingsSave({model:'deepseek-flash',apiKey:'synthetic-no-network',networkMode:'cloud'});
 const sentinel='syntheticOpaqueCellValue';
 for(const [tool,name,column] of [['inspect_file','a.csv','API Key'],['read_file','b.tsv','access_token'],
                                  ['import_file','c.csv','password'],['import_files','d.tsv','Refresh-Token']]){
  const {id}=await h.createSession(),tsv=name.endsWith('.tsv'),delim=tsv?'\t':';';
  const header=[...Array.from({length:12},(_,i)=>'x'+i),'"'+column+'"'].join(delim);
  const row=[...Array(12).fill('0'),sentinel].join(delim);
  const base64=Buffer.from('\uFEFF\r\n'+header+'\r\n'+row+'\r\n',tsv?'utf16le':'utf8').toString('base64');
  const {references:[file]}=await h.attachWorkflowChatFiles({id,files:[{name,base64}]});
  const args=tool==='import_files'?{rootId:file.id,files:[{path:name}]}:{rootId:file.id,path:name,...(tool==='import_file'?{headerMode:'none'}:{})};
  let checked=false;
  commands=[{tool,args},body=>{
   assert(!JSON.stringify(body).includes(sentinel));
   const result=last(body);
   assert.match(tool==='import_files'?result.results[0].error:result.error,/凭据列/);
   checked=true;return {message:'请移除凭据列后重试。'};
  }];
  const run=await h.chat({id,text:'检查所选附件的列。',references:[file.id]});
  assert.equal(commands.length,0);assert(checked,tool+' did not report a protected field');
  assert.deepEqual(run.datasets,[]);
  assert(!JSON.stringify(run).includes(sentinel));
 }
 const {id}=await h.createSession(),name='measurements.csv';
 const base64=Buffer.from('key,token,token_count,access_time,api_key_index,capacity_mAh\nA,alpha,4,10,2,120\n').toString('base64');
 const {references:[source]}=await h.attachWorkflowChatFiles({id,files:[{name,base64}]});
 commands=[{tool:'import_file',args:{rootId:source.id,path:name}}, {message:'已读取记录。'}];
 const run=await h.chat({id,text:'检查所选附件的列。',references:[source.id]});
 assert.equal(run.agentRun.status,'completed',run.messages.at(-1).text);
 assert.equal(run.datasets[0].rows,1);
});
