'use strict';

// The signed-in desktop never launches Python with generated code. Send a
// snapshot to the same pinned, fail-closed AppContainer as workflow steps.
const fs=require('node:fs/promises');
const path=require('node:path');
const isolation=require('../runtime/windows-isolate.cjs');

async function snapshot(job){
 const files=Object.create(null);
 let bytes=0;
 async function add(name){
  const source=path.join(job,name);
  const stat=await fs.lstat(source);
  if(!stat.isFile()||stat.isSymbolicLink())throw Error('无效的绘图输入');
  bytes+=stat.size;
  if(bytes>21*1024**2)throw Error('数据和绘图资源超过 Windows 隔离传输上限，请缩小数据范围。');
  files[name]=await fs.readFile(source,'base64');
 }
 for(const name of ['request.json','plot.py'])await add(name);
 for(const dir of ['inputs','code','code/fonts']){
  for(const file of await fs.readdir(path.join(job,dir),{withFileTypes:true})){
   if(file.isFile())await add(dir+'/'+file.name);
  }
 }
 const spec=JSON.parse(Buffer.from(files['request.json'],'base64'));
 if(spec.base){
  for(const name of ['plot_spec.json','config.json','plot_data.csv'])await add('base/'+name);
  for(const name of await fs.readdir(path.join(job,'base/code'))){
   if(name.endsWith('.py'))await add('base/code/'+name);
  }
 }
 return files;
}

async function receive(dir,{report,files},interactionOnly){
 // No filenames or executable code from the worker may choose a destination.
 const expected=new Set(['interaction.json']);
 if(!interactionOnly){
  for(const name of ['figure.png','preview.png','figure.svg','figure.pdf'])expected.add(name);
  if(Object.hasOwn(files,'figure.pptx'))expected.add('figure.pptx');
  const versions=report?.environment;
  if(!versions||Object.keys(versions).length!==4||
    !['python','numpy','matplotlib','pandas'].every(k=>typeof versions[k]==='string'&&/^[0-9][a-zA-Z0-9.+_-]{0,63}$/.test(versions[k]))||
    !Array.isArray(report.axes)||!Number.isInteger(report.pdfPages)||report.pdfPages<1||report.pdfPages>24)
   throw Error('隔离绘图报告无效');
 }
 if(Object.keys(files).some(name=>!expected.has(name)))throw Error('隔离绘图返回了未知文件');
 for(const name of expected){
  const entry=files[name];
  if(typeof entry!=='string'||!entry.length)throw Error('缺少绘图产物 '+name);
  const data=Buffer.from(entry,'base64');
  if(data.toString('base64')!==entry)throw Error('无效的绘图产物 '+name);
  if(name==='interaction.json')JSON.parse(data);
  await fs.writeFile(path.join(dir,name),data,{flag:'wx'});
 }
 return report;
}

async function render({job,paths,interactionOnly,signal,timeoutMs}){
 const files=await snapshot(job);
 const source=await fs.readFile(path.join(paths.backendDir,'windows_code_plot.py'),'utf8');
 await isolation.checkWindowsIsolation(signal);
 const timeout=AbortSignal.timeout(timeoutMs);
 try{
  const reply=await isolation.runIsolatedOperator({source,inputs:{files,interactionOnly},signal:AbortSignal.any([signal,timeout])});
  return await receive(path.join(job,'output'),reply,interactionOnly);
 }catch(error){
  if(timeout.aborted&&!signal.aborted)throw Error('绘图超时');
  throw error;
 }
}

module.exports={render,receive};
