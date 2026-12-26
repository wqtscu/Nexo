'use strict';
// Deliberately local and read-only. No model calls, shell execution, file content
// uploads, OS notifications, or third-party messages are available to schedules.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const OMIT=/(?:^\.|(?:^|[-_.])(secret|credentials?|password|token|keychain)(?:[-_.]|$)|model-keys|id_rsa|id_ed25519)/i;
const LIMIT=2000,DEPTH=4;
function text(value,max,label){if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))throw Error(label+'无效');return value.trim()}
function validateReminder(payload){if(!payload||Array.isArray(payload)||Object.keys(payload).some(k=>k!=='message'))throw Error('提醒参数无效');text(payload.message,2000,'提醒内容')}
function validateFolder(payload){if(!payload||Array.isArray(payload)||Object.keys(payload).some(k=>k!=='path'))throw Error('目录检查参数无效');const p=text(payload.path,2048,'文件夹路径');if(!path.isAbsolute(p)||path.resolve(p)!==p||p===path.parse(p).root||p===os.homedir()||p.split(path.sep).some(x=>x.startsWith('.')))throw Error('请选择具体的普通文件夹，不支持系统根目录、主目录或隐藏目录')}
async function noLinks(directory){
 let current=path.parse(directory).root;
 for(const component of directory.slice(current.length).split(path.sep).filter(Boolean)){current=path.join(current,component);const stat=await fs.lstat(current);if(stat.isSymbolicLink())throw Error('文件夹包含符号链接，请重新选择');if(!stat.isDirectory())throw Object.assign(Error('文件夹已移动或不是目录，请重新选择'),{code:'ENOTDIR'})}
 return directory;
}
async function scanFolder(directory,signal){
 await noLinks(directory);const entries=[],queue=[{relative:'',depth:0}];let truncated=false,skipped=0,entryBytes=2,visited=0,directories=1,changedDuringScan=false;
 outer: while(queue.length){signal?.throwIfAborted();const current=queue.shift();let stream;
  try{await noLinks(path.join(directory,current.relative));stream=await fs.opendir(path.join(directory,current.relative),{bufferSize:32})}catch(e){if(current.relative&&['ENOENT','ENOTDIR'].includes(e.code)){changedDuringScan=true;skipped++;continue}throw e}
  for await(const child of stream){signal?.throwIfAborted();if(visited>=4000){truncated=true;break outer}visited++;if(require('../runtime/secrets.cjs').privateName(child.name)||OMIT.test(child.name)||child.isSymbolicLink()){skipped++;continue}
   const relative=path.join(current.relative,child.name),file=path.join(directory,relative);let stat;try{stat=await fs.lstat(file)}catch(e){if(['ENOENT','ENOTDIR'].includes(e.code)){changedDuringScan=true;skipped++;continue}throw e}if(stat.isSymbolicLink()){skipped++;continue}
   if(stat.isDirectory()){if(current.depth<DEPTH&&directories<256){queue.push({relative,depth:current.depth+1});directories++}else truncated=true;continue}
   if(!stat.isFile()){skipped++;continue}if(entries.length>=LIMIT){truncated=true;break outer}
   const entry=[relative,stat.size,Math.trunc(stat.mtimeMs)],bytes=Buffer.byteLength(JSON.stringify(entry))+1;if(entryBytes+bytes>48000){truncated=true;break outer}entryBytes+=bytes;entries.push(entry);
  }
 }
 entries.sort((a,b)=>a[0].localeCompare(b[0]));return {entries,truncated,skipped,visited,directories,changedDuringScan};
}
function createExecutors(){return {
 reminder:{safeToRetry:true,validatePayload:validateReminder,execute:async({task,signal})=>{signal.throwIfAborted();return {summary:task.payload.message,details:{kind:'reminder',delivery:'local_inbox'}}}},
 folder_watch:{safeToRetry:true,validatePayload:validateFolder,execute:async({task,signal})=>{
  const scan=await scanFolder(task.payload.path,signal);const digest=crypto.createHash('sha256').update(JSON.stringify(scan.entries)).digest('hex');
  const old=task.checkpoint;const previous=new Map((old?.entries||[]).map(x=>[x[0],x]));const current=new Map(scan.entries.map(x=>[x[0],x]));
  const added=scan.entries.filter(x=>!previous.has(x[0])).map(x=>x[0]);const changed=scan.entries.filter(x=>previous.has(x[0])&&(previous.get(x[0])[1]!==x[1]||previous.get(x[0])[2]!==x[2])).map(x=>x[0]);const removed=[...previous.keys()].filter(x=>!current.has(x));
  const incomplete=scan.truncated||scan.changedDuringScan;const initial=!old?.digest;const summary=initial?'已建立目录基线：'+scan.entries.length+' 个文件':digest===old.digest?'目录没有变化':'目录有变化：新增 '+added.length+'，修改 '+changed.length+'，未见 '+removed.length;
  return {summary:summary+(scan.changedDuringScan?'（扫描期间目录发生变化，结果不完整，将在下次复核）':scan.truncated?'（扫描达到限制，结果不完整）':''),notify:initial||digest!==old.digest||incomplete!==!!old.truncated,checkpoint:{entries:scan.entries,digest,truncated:incomplete},details:{kind:'folder_watch',metadataOnly:true,complete:!incomplete,changedDuringScan:scan.changedDuringScan,files:scan.entries.length,skipped:scan.skipped,visited:scan.visited,directories:scan.directories,maxVisited:4000,maxDirectories:256,maxFiles:LIMIT,maxDepth:DEPTH,added:initial?[]:added.slice(0,50),changed:changed.slice(0,50),removed:removed.slice(0,50),note:'只比较文件名、大小及修改时间；不读取内容，不判断科研结论。未见文件不等于已删除，目录权限和扫描限额也会影响结果。'}};
 }}
}}
module.exports={createExecutors,scanFolder,validateFolder,validateReminder};
