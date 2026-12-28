'use strict';
// Host-owned provenance and OS isolation. Generated code never sees credentials or the workspace.
const fs=require('node:fs/promises'),path=require('node:path');
const {constants}=require('node:fs');
const {sha256File}=require('../data/storage.cjs');
const clone=constants.COPYFILE_FICLONE;
const {resolvePython}=require('../runtime/platform.cjs'),{runWorker}=require('../runtime/worker-client.cjs');
const quote=s=>JSON.stringify(s);
async function checkedFiles(dir,base=dir,result={},transient=false){
 let entries;try{entries=await fs.readdir(dir,{withFileTypes:true})}catch(e){if(transient&&e.code==='ENOENT')return result;throw e;}
 for(const e of entries){
  const file=path.join(dir,e.name);let st;try{st=await fs.lstat(file)}catch(error){if(transient&&error.code==='ENOENT')continue;throw error;}if(st.isSymbolicLink())throw Error('绘图产物不能包含符号链接');
  if(st.isDirectory())await checkedFiles(file,base,result,transient);
  else if(st.isFile()){if(st.size>48*1024**2||Object.keys(result).length>=1000)throw Error('绘图产物超出限额');result[path.relative(base,file)]=st.size;}
  else throw Error('不支持的绘图产物');
 }
 if(Object.values(result).reduce((a,b)=>a+b,0)>256*1024**2)throw Error('绘图产物超过256MB');
 return result;
}
async function executeJob({paths,job:jobPath,out,inputs,code,sourceReference,style={},referenceStyle,chartKind,baseArtifact,interactionOnly=false,signal,timeoutMs=120000}){
 const windows=process.platform==='win32';
 if(!windows&&process.platform!=='darwin')throw Error('当前平台尚未配置通用绘图隔离环境；内置绘图仍可使用');
 if(typeof code!=='string'||!code.trim()||code.length>60000)throw Error('绘图脚本需为1–60000字符');
 const python=await resolvePython({paths}),realPython=await fs.realpath(python),base=path.dirname(path.dirname(realPython));
 await require('../runtime/local-dependencies.cjs').prepare(paths,python,['matplotlib','pandas'],signal);
 await fs.mkdir(jobPath,{recursive:true});
 // The macOS sandbox matches paths after resolving symlinks.
 const job=await fs.realpath(jobPath);
 for(const dir of ['inputs','code','output','cache'])await fs.mkdir(path.join(job,dir));
 const sources=[];
 for(let i=0;i<inputs.length;i++){
  const d=inputs[i],ext=path.extname(d.path),name='inputs/'+i+ext;
  if((await fs.stat(d.path)).size>100*1024**2)throw Error('单个数据源超过100MB');
  await fs.copyFile(d.path,path.join(job,name),clone);await fs.chmod(path.join(job,name),0o400);
  if((await fs.stat(path.join(job,name))).size>100*1024**2)throw Error('数据源在复制期间增大，超过100MB');
  const metadata='inputs/'+i+'.metadata.json',metadataPath=path.join(job,metadata);
  if(d.metadata) {
   await fs.copyFile(d.metadata,metadataPath,clone);
   await fs.chmod(metadataPath,0o400);
  } else {
   await fs.writeFile(metadataPath,'{}',{mode:0o400});
  }
  sources.push({dataset_id:d.id,label:d.title,data:name,...(d.origin?.sha256?{origin:d.origin}:{}),metadata,input_sha256:await sha256File(path.join(job,name),signal),metadata_sha256:await sha256File(metadataPath,signal)});
 }
 await fs.writeFile(path.join(job,'plot.py'),code,{mode:0o400});
 if(baseArtifact){await checkedFiles(baseArtifact);await fs.cp(baseArtifact,path.join(job,'base'),{recursive:true,mode:clone});}
 const provenance=require('../data/provenance.cjs').create(sources,code,sourceReference);
 await fs.writeFile(path.join(job,'request.json'),JSON.stringify({inputs:sources,provenance,interaction_only:interactionOnly,style,...(referenceStyle?{reference_style:referenceStyle}:{}),base:baseArtifact?'base':null}),{mode:0o400});
 for(const file of ['code_plot_runner.py','native_pptx.py','numeric_alignment.py','appearance_artists.py','custom_interaction.py'])await fs.copyFile(path.join(paths.backendDir,file),path.join(job,'code',file));
 await fs.mkdir(path.join(job,'code/fonts'));
 for(const file of await fs.readdir(path.join(paths.assetsDir,'fonts')))if(/NotoSansSC-Regular.ttf|OFL|LICENSE/i.test(file))await fs.copyFile(path.join(paths.assetsDir,'fonts',file),path.join(job,'code/fonts',file),clone);
 for(const file of ['NOTO_FONT_LICENSE.txt','FONT_LICENSE_DEJAVU.txt'])await fs.copyFile(path.join(paths.docsDir,file),path.join(job,'code/fonts',file));
 await fs.copyFile(path.join(paths.backendDir,'code_plot_LICENSE.txt'),path.join(job,'code/LICENSE.txt'));
 const run=async scopedSignal=>{
  if(windows)return require('./windows-code-plot.cjs').render({job,paths,interactionOnly,signal:scopedSignal,timeoutMs});
  const reads=[path.dirname(path.dirname(python)),base,job,'/System','/usr/lib','/usr/share','/Library/Fonts','/private/etc','/dev'];
  const profile=['(version 1)','(deny default)','(import "dyld-support.sb")',
   `(allow process-exec (literal ${quote(realPython)}) (literal ${quote(python)}))`,
   '(allow sysctl-read)','(allow file-read-metadata)','(allow syscall*)','(allow mach-bootstrap)',
   '(allow mach-lookup (global-name "com.apple.system.notification_center"))',
   ...reads.map(p=>`(allow file-read* (subpath ${quote(p)}))`),
   ...[base,path.dirname(path.dirname(python)),'/System','/usr/lib'].map(p=>`(allow file-map-executable (subpath ${quote(p)}))`),
   ...['output','cache'].map(d=>`(allow file-write* (subpath ${quote(path.join(job,d))}))`)].join('\n');
  await fs.writeFile(path.join(job,'sandbox.sb'),profile);
  const env={PATH:path.dirname(python)+':/usr/bin:/bin',LANG:'en_US.UTF-8',MPLBACKEND:'Agg',
   MPLCONFIGDIR:path.join(job,'cache'),TMPDIR:path.join(job,'cache'),OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'};
  return runWorker({command:'/usr/bin/sandbox-exec',args:['-f',path.join(job,'sandbox.sb'),python,'-I','-B','-X','pycache_prefix='+path.join(job,'cache'),path.join(job,'code/code_plot_runner.py'),job],options:{cwd:job,env,stdio:['pipe','pipe','pipe'],shell:false}}, {},scopedSignal,{timeoutMs,maxOutputBytes:20000,maxRssBytes:1536*1024**2});
 };
 let watchdogError;const budget=new AbortController();let busy=false;
 const watcher=setInterval(async()=>{if(busy)return;busy=true;try{await checkedFiles(path.join(job,'output'),undefined,{},true);await checkedFiles(path.join(job,'cache'),undefined,{},true)}catch(e){watchdogError=e;budget.abort()}finally{busy=false}},500);watcher.unref();
 try{
  const result=await run(signal?AbortSignal.any([signal,budget.signal]):budget.signal);
  const outputDir=path.join(job,'output');
  const produced=await checkedFiles(outputDir);
  if(interactionOnly)return JSON.parse(await fs.readFile(path.join(job,'output/interaction.json'),'utf8'));
  await fs.mkdir(out,{recursive:true});
  for(const dir of ['inputs','code'])await fs.cp(path.join(job,dir),path.join(out,dir),{recursive:true,mode:clone});
  if(baseArtifact)await fs.cp(path.join(job,'base'),path.join(out,'base'),{recursive:true,mode:clone});
  for(const file of ['plot.py','request.json'])await fs.copyFile(path.join(job,file),path.join(out,file));
  const expected={};
  for(const ext of ['png','svg','pdf','pptx']){
   const file='figure.'+ext,source=path.join(outputDir,file);
   if(ext==='pptx' && produced[file]===undefined)continue;
   if(produced[file]===0)throw Error('空图形产物');
   await fs.copyFile(source,path.join(out,file),clone);
   expected[ext]=await sha256File(source,signal);
  }
  await fs.copyFile(path.join(job,'output/preview.png'),path.join(out,'preview.png'));
  const config={plot_type:'custom',style},project={schema_version:1,custom_code:true,provenance,series:[],inputs:sources,environment:result.environment,calculations:[],presentation:result.axes,appearance:result.appearance,...(chartKind?{chartKind}:{})};
  await fs.writeFile(path.join(out,'code/requirements.txt'),Object.entries(result.environment).filter(([k])=>k!=='python').map(([k,v])=>k+'=='+v).join('\n')+'\n');
  await fs.writeFile(path.join(out,'config.json'),JSON.stringify(config));
  await fs.writeFile(path.join(out,'metadata.json'),JSON.stringify({inputs:sources,provenance}));
  await fs.writeFile(path.join(out,'caption.txt'),'Custom Python figure; see plot.py, inputs, and request.json for data provenance and method.');
  await fs.copyFile(path.join(job,'output/interaction.json'),path.join(out,'interaction.json'));
  // Project archives use portable relative keys, even on Windows. Keep
  // filesystem paths native when reading the actual files for hashing.
  const files={};
  for(const name of Object.keys(await checkedFiles(out))){
   files[name.split(path.sep).join('/')]=await sha256File(path.join(out,name),signal);
  }
  if(files['figure.pdf']!==expected.pdf)throw Error('PDF 注册校验失败');
  project.reproducibility={files,expected_figures:expected};
  await fs.writeFile(path.join(out,'project.json'),JSON.stringify(project));
  return {config,project,pdfPages:result.pdfPages,rows:0,warnings:result.warnings,presentation:result.axes,stdout:result.stdout,referenceAppearance:result.reference_appearance};
 }catch(e){if(out)await fs.rm(out,{recursive:true,force:true});throw watchdogError||e}
 finally{clearInterval(watcher);await fs.rm(job,{recursive:true,force:true});}
}
async function execute(args){try{return await executeJob(args)}finally{await fs.rm(args.job,{recursive:true,force:true});}}
module.exports={execute,checkedFiles};
