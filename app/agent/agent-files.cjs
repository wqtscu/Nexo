'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const DATA=/\.(csv|tsv|xlsx|nda|ndax|xy|xye|dat|txt|png|jpg|jpeg|tif|tiff|bmp|cif|instprm|metadata\.json)$/i;
const TEXT=/\.(csv|tsv|xy|xye|dat|txt|cif|instprm|metadata\.json)$/i;
const {privateName:blocked,redact}=require('../runtime/secrets.cjs');
// Only descriptors built from the current turn can grant a single file. Never
// trust persisted or model-supplied folder flags as a substitute for selection.
const scoped=new WeakMap(),folderEntries=new WeakMap();
// Created only by the local directory picker after inventory. Nothing from a
// persisted message or model arguments can recreate these single-turn handles.
async function folderFile(file,signal){
 const name=path.basename(file),stat=await fs.lstat(file);
 if(!stat.isFile()||await fs.realpath(file)!==file||stat.size>100*1024*1024||blocked(name))throw Error('目录文件不可用或超过 100 MB');
 const id=require('node:crypto').randomUUID();
 const sha256=await require('../data/storage.cjs').sha256File(file,signal);
 const ref={id,kind:/\.(png|jpe?g)$/i.test(name)?'image':'workflow_file',title:name,filename:name};
 folderEntries.set(ref,{id,name,path:file,sha256});
 return ref;
}
function folderEntry(ref){return folderEntries.get(ref);}
function selectedRoots(session,selected,workspace){
 const out=[];
 for(const ref of selected){
  if(ref.kind!=='workflow_file')continue;
  const direct=folderEntry(ref);
  if(direct){
   const slot={id:direct.id,name:direct.name};
   scoped.set(slot,{entry:direct,workspace:path.dirname(direct.path),relative:direct.name,direct:true});
   out.push(slot);continue;
  }
  const entry=session.workflowAttachments?.find(x=>x.id===ref.id);
  if(!entry||!DATA.test(entry.name)||blocked(entry.name))continue;
  if(![session.id,entry.id].every(id=>/^[0-9a-f-]{36}$/i.test(id))||path.basename(entry.name)!==entry.name)throw Error('附件标识无效');
  const slot={id:entry.id,name:entry.name};
  scoped.set(slot,{entry,workspace,relative:path.join('projects',session.id,'workflow-files',entry.id,entry.name)});
  out.push(slot);
 }
 return out;
}
async function selectedPath(root,relative){
 const {entry,workspace,relative:expected,direct}=scoped.get(root);
 if(relative!==entry.name)throw Object.assign(Error('仅能读取明确选入的文件'),{code:'ENOENT'});
 const base=await fs.realpath(workspace),file=path.join(base,expected);
 try{
  if(direct&&file!==entry.path||await fs.realpath(file)!==file||await fs.realpath(entry.path)!==file)throw Error('附件位置已改变');
  const stat=await fs.stat(file);
  if(!stat.isFile()||stat.size>100*1024*1024)throw Error('附件格式或大小不支持');
  if(await require('../data/storage.cjs').sha256File(file)!==entry.sha256)throw Error('数据源校验失败，请核实原始文件');
  return file;
 }catch(e){if(direct)throw Error('指定目录文件已更改或不可用，请重新读取。');if(e.code)throw Error('聊天附件副本不可用，请从原文件恢复该附件');throw e}
}
function folderIssue(e){
 return ['EACCES','EPERM'].includes(e.code)?'文件夹访问受限，请在数据库中重新授权。':
 ['ENOENT','ENOTDIR'].includes(e.code)?'原文件夹已移动、改名或尚未同步。请在数据库点「重新连接文件夹」并选择原目录的新位置。':'文件夹暂时无法读取，请检查同步状态后重试。';
}
function fileRoot(roots,rootId,relative){
 const root=roots.find(x=>x.id===rootId);if(!root)throw Error('文件夹未授权');
 if(typeof relative!=='string'||relative.length>1000||path.isAbsolute(relative)||relative.split(/[\\/]/).some(x=>x==='..'||blocked(x)))throw Error('文件路径超出授权范围');
 return root;
}
async function resolveFile(roots,rootId,relative){
 const root=fileRoot(roots,rootId,relative);
 if(scoped.has(root))return selectedPath(root,relative);
 const base=await fs.realpath(root.path).catch(e=>{throw Error(folderIssue(e))}),candidate=path.resolve(base,relative),real=await fs.realpath(candidate);
 if(!real.startsWith(base+path.sep)||path.relative(base,real).split(path.sep).some(blocked)||!DATA.test(real)||!DATA.test(relative))throw Error('文件不在授权数据范围内');
 const stat=await fs.stat(real);if(!stat.isFile()||stat.size>100*1024*1024)throw Error('文件类型或大小不支持');
 return real;
}
async function searchFiles(roots,{rootId,query='',offset=0},signal,scopedList){
 const selected=rootId?roots.filter(x=>x.id===rootId):roots;if(rootId&&!selected.length)throw Error('文件夹未授权');
 if(typeof query!=='string'||query.length>120||!Number.isInteger(offset)||offset<0||offset>100000)throw Error('检索参数无效');
 const results=[];let visited=0,matched=0,truncated=false;const warnings=[];
 for(const root of selected){
  signal?.throwIfAborted();
  if(scoped.has(root)){
   visited++;
   if(root.name.toLowerCase().includes(query.toLowerCase())){
    try{await selectedPath(root,root.name);if(matched++>=offset&&results.length<120)results.push({rootId:root.id,name:root.name,path:root.name,source:scoped.get(root).direct?'folder':'chat_attachment'});}
    catch(e){warnings.push(e.message);}
   }
   continue;
  }
  const scope=await scopedList?.(root,query,Math.max(0,offset-matched));
  if(scope){
   results.push(...(scope.files||[]).slice(0,120-results.length).map(file=>({...file,rootId:root.id})));
   matched+=scope.total||0;visited+=scope.visited||0;truncated ||= !!scope.scanLimited;
   warnings.push(...(scope.warnings||[]));
   continue;
  }
  let base;
  try{base=await fs.realpath(root.path)}catch(e){warnings.push(folderIssue(e));continue}
  const queue=[''];
  while(queue.length&&visited<100000){signal?.throwIfAborted();const relative=queue.shift();
   let entries;try{entries=await fs.readdir(path.join(base,relative),{withFileTypes:true})}catch(error){
    if(!relative&&['EPERM','EACCES'].includes(error.code))warnings.push('当前没有此项目文件夹的读取权限，请重新选择原目录。');
    else warnings.push('无法读取目录：'+(relative||root.name));
    continue;
   }
   entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
   for(const e of entries){if(++visited>100000){truncated=true;break}if(blocked(e.name)||e.isSymbolicLink())continue;const rel=path.join(relative,e.name);
    if(e.isDirectory()){if(rel.split(path.sep).length<64)queue.push(rel);else truncated=true;continue}
    if(e.isFile()&&DATA.test(e.name)&&rel.toLowerCase().includes(query.toLowerCase())){if(matched++>=offset&&results.length<120)results.push({rootId:root.id,path:rel,name:e.name});}
   }
  }
  if(queue.length)truncated=true;
 }
 const nextOffset=offset+results.length<matched?offset+results.length:null;
 return {files:results,total:matched,nextOffset,truncated:truncated||nextOffset!==null,scanLimited:truncated,visited,warnings:warnings.slice(0,10)};
}
// A credential column can hold opaque values that per-cell redaction cannot
// recognize. Check the entire first nonempty record before exposing any rows,
// independent of the model's header mode and the displayed preview width.
const credentialColumns=new Set(['apikey','accesskey','accesskeyid','secretaccesskey','secretkey','accesstoken',
 'refreshtoken','idtoken','authtoken','clientsecret','privatekey','password','passwd','密码','登录密码','访问令牌','刷新令牌','api密钥','私钥']);
async function checkDelimitedHeader(file){
 if(!/\.(csv|tsv)$/i.test(file))return;
 const input=await fs.open(file,'r');
 try{
  const bytes=Buffer.alloc(65536);
  let decoder,quoted=false,closingQuote=false,field='',nonempty=false;
  const check=()=>{
   if(credentialColumns.has(field.normalize('NFKC').replace(/[\s_.-]/gu,'').toLowerCase()))
    throw Error('表格包含凭据列，已停止读取。请先移除凭据列后再添加副本。');
   if(field.trim())nonempty=true;
   field='';
  };
  for(;;){
   const {bytesRead}=await input.read(bytes,0,bytes.length);
   decoder??=new TextDecoder(bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8');
   const text=decoder.decode(bytes.subarray(0,bytesRead),{stream:bytesRead>0});
   for(const ch of text){
    if(closingQuote){
     closingQuote=false;
     if(ch==='"'){field+='"';quoted=true;continue;}
    }
    if(ch==='"'&&(quoted||!field)){
     closingQuote=quoted;quoted=!quoted;continue;
    }
    if(!quoted&&(ch===','||ch===';'||ch==='\t'||ch==='\r'||ch==='\n')){
     check();
     if(nonempty&&(ch==='\r'||ch==='\n'))return;
    }else{
     if(field.length>262144)throw Error('表格首行字段过长，无法安全预览。');
     field+=ch;
    }
   }
   if(!bytesRead){check();return;}
  }
 }finally{await input.close();}
}
function createAccess({dataRoot,host,bookmarkFor}={}){
 const stagedRoot=()=>path.join(dataRoot(),'cache','store-project-files');
 const reauthorize='项目目录权限不可用，请重新授权。';
 async function call(root,action,args){
  if(scoped.has(root))return null;
  const grant=bookmarkFor?.(root.id);
  if(!grant)return null;
  if(!grant.bookmarkId)throw Error(reauthorize);
  const result=await host({action,bookmarkId:grant.bookmarkId,...args});
  if(result?.error)throw Object.assign(Error(result.error),{code:result.code});
  if(!result||typeof result!=='object')throw Error(reauthorize);
  return result;
 }
 async function acquire(roots,rootId,relative){
   const root=fileRoot(roots,rootId,relative);
   const scoped=await call(root,'stage',{path:relative});
   if(!scoped)return {path:await resolveFile(roots,rootId,relative),staged:false};
   if(typeof scoped.path!=='string')throw Error('项目文件副本不可用');
   const file=path.resolve(scoped.path),folder=path.dirname(file);
   if(path.dirname(folder)!==stagedRoot()||!/^[\da-f-]{36}$/i.test(path.basename(folder))||path.basename(file)!==path.basename(relative))throw Error('项目文件副本不在受管目录');
   return {path:file,staged:true};
 }
 async function use(roots,operation){
  const cleanup=[];
  try{return await operation(async(rootId,relative)=>{
   const file=await acquire(roots,rootId,relative);
   if(file.staged)cleanup.push(path.dirname(file.path));
   return file.path;
  });}finally{await Promise.allSettled(cleanup.map(folder=>fs.rm(folder,{recursive:true,force:true})));}
 }
 const useForAgent=(roots,operation)=>use(roots,resolve=>operation(async(rootId,relative)=>{
  const file=await resolve(rootId,relative);
  await checkDelimitedHeader(file);
  return file;
 }));
 return {
  use,useForAgent,
  preview:(roots,rootId,relative)=>acquire(roots,rootId,relative),
  searchFiles:(roots,args,signal)=>searchFiles(roots,args,signal,async(root,query,offset)=>{
   try{return await call(root,'list',{query,offset});}
   catch(error){return {warnings:[error.message]};}
  }),
  async check(roots,rootId,relative){
   const root=fileRoot(roots,rootId,relative);
   if(!await call(root,'check',{path:relative}))await resolveFile(roots,rootId,relative);
  },
  readText:(roots,args)=>useForAgent(roots,async resolve=>{
   if(!TEXT.test(args.path))throw Error('请先导入此文件，再查看表格或图片');
   const file=await resolve(args.rootId,args.path);
   if(!TEXT.test(file))throw Error('请先导入此文件，再查看表格或图片');
   const handle=await fs.open(file,'r');
   try{const bytes=Buffer.alloc(24000),result=await handle.read(bytes,0,bytes.length,0);const stat=await handle.stat();return {text:redact(bytes.subarray(0,result.bytesRead).toString('utf8')),truncated:stat.size>bytes.length,bytes:stat.size}}finally{await handle.close();}
  }),
 };
}
module.exports={folderFile,folderEntry,selectedRoots,createAccess,resolveFile,searchFiles,readText:createAccess().readText};
