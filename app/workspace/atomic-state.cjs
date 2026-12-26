'use strict';
// Chat state is losslessly compressed. Callers keep the logical .json path.
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const {promisify}=require('node:util'),zlib=require('node:zlib');
const gzip=promisify(zlib.gzip),gunzip=promisify(zlib.gunzip);
const MAX_BYTES=256*1024*1024;
const compressed=file=>/^(sessions|trash)\.json(?:\.bak)?$/.test(path.basename(file));
const storedPath=file=>compressed(file)?file+'.gz':file;
// Keep hashes, never a second copy of a workspace. Check actual on-disk
// bytes before reusing a validated gzip as the previous recovery snapshot.
const known=new Map();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function validated(file,bytes,packed){
 if(known.size>=8)known.delete(known.keys().next().value);
 known.set(file,{plain:hash(bytes),packed:hash(packed)});
}
async function verify(packed,bytes){
 const stream=zlib.createGunzip();
 const digest=createHash('sha256');
 let size=0;
 stream.end(packed);
 for await(const piece of stream){
  size+=piece.length;
  if(size>MAX_BYTES)throw Error('聊天记录超出可恢复的容量');
  digest.update(piece);
 }
 if(digest.digest('hex')!==hash(bytes))throw Error('聊天压缩校验失败');
}
async function durable(file,bytes){
 const temp=file+'.'+randomUUID()+'.tmp';
 try{const h=await fs.open(temp,'wx',0o600);try{await h.writeFile(bytes);await h.sync()}finally{await h.close()}await fs.rename(temp,file)}finally{await fs.rm(temp,{force:true})}
}
async function readDocument(file){
 let source=storedPath(file),packed;
 try{packed=await fs.readFile(source)}catch(e){if(e.code!=='ENOENT')throw e;source=file;packed=await fs.readFile(source)}
 const bytes=(source===file?packed:await gunzip(packed,{maxOutputLength:MAX_BYTES})).toString('utf8');
 const value=JSON.parse(bytes);
 if(source!==file)validated(file,bytes,packed);
 return {value,bytes,source};
}
async function writeDocument(file,bytes){
 JSON.parse(bytes);
 if(!compressed(file)){await durable(file,bytes);return;}
 const packed=await gzip(bytes,{level:6});
 await verify(packed,bytes);
 await durable(storedPath(file),packed);
 validated(file,bytes,packed);
 await fs.rm(file,{force:true});
}
async function writeState(file,bytes){
 const prior=known.get(file);
 if(prior&&compressed(file)){
  let packed;
  try{packed=await fs.readFile(storedPath(file));}catch(e){if(e.code!=='ENOENT')throw e;}
  if(packed&&prior.packed===hash(packed)){
   if(prior.plain===hash(bytes))return;
   await durable(storedPath(file+'.bak'),packed);
   return writeDocument(file,bytes);
  }
  known.delete(file);
 }
 let previous;
 try{previous=await readDocument(file)}catch(e){if(e.code!=='ENOENT')throw Error('状态文件损坏，已阻止覆盖，请重新打开应用恢复')}
 if(previous?.bytes===bytes&&previous.source===storedPath(file))return;
 if(previous){
  let backup=previous.bytes;
  // Migration preserves the previous recovery snapshot when valid.
  if(previous.source===file&&previous.bytes===bytes)try{backup=(await readDocument(file+'.bak')).bytes}catch{}
  await writeDocument(file+'.bak',backup);
 }else await writeDocument(file+'.bak',bytes);
 await writeDocument(file,bytes);
}
async function readState(file){
 let current;
 try{
  current=await readDocument(file);
 }catch(error){
  let backup;try{backup=await readDocument(file+'.bak')}catch{if(error.code==='ENOENT')throw error;throw Error('工作区与恢复副本均无法读取，原文件已保留')}
  for(const source of new Set([storedPath(file),file]))try{await fs.copyFile(source,source+'.corrupt-'+Date.now())}catch(e){if(e.code!=='ENOENT')throw e}
  await writeDocument(file,backup.bytes);
  return {value:backup.value,recovered:true};
 }
 // A failed migration must not roll a readable current state back to its backup.
 if(compressed(file)&&current.source===file)await writeState(file,current.bytes);
 return {value:current.value,recovered:false};
}
async function syncBackup(file){await writeDocument(file+'.bak',(await readDocument(file)).bytes)}
module.exports={writeState,readState,readDocument,writeDocument,syncBackup,storedPath};
