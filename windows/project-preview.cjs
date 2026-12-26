'use strict';
// Local project grants belong to the shared workspace. Never expose a native
// path, preload neighbouring files, or pass their contents to a model.
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const path=require('node:path');
const {privateName,redact}=require('../app/runtime/secrets.cjs');
const {readImage,MAX_IMAGE_BYTES}=require('../app/figures/reference-style.cjs');
const textType=/\.(csv|tsv|xy|xye|dat|txt|cif|instprm|metadata\.json)$/i;
const maxText=64*1024;
const fileTypes=/\.(xlsx|nda|ndax|png|jpg|jpeg|tif|tiff|bmp)$/i;
const denied='文件不在当前项目的授权范围内，请重新选择。';
const stale='文件已移动、更改或权限已失效，请刷新文件列表。';
const sizeError='文件超过 100 MB，无法预览。';
function check(ok,message=denied){if(!ok)throw Error(message)}
function same(a,b){
 return a.ino===b.ino&&a.dev===b.dev&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
}
async function grant(h,projectId,folderId){
 const {projects}=await h.folderProjects();
 const folder=projects.find(p=>p.id===projectId&&!p.archived)?.folders?.find(f=>f.id===folderId);
 const root=folder?.path;
 check(typeof root==='string'&&path.isAbsolute(root)&&!/^[/\\]{2}/.test(root));
 if(process.platform==='win32')check(/^[a-z]:[\\/]/i.test(root));
 check(path.relative(root,await fs.realpath(root))===''&&(await fs.lstat(root)).isDirectory());
 return folder;
}
async function source(root,parts){
 // Reject intermediate links as well as a linked filename, even when a link
 // resolves to a second file under the same root. The list excludes them too.
 let file=root,stat;
 for(const part of parts){
  file=path.join(file,part);
  stat=await fs.lstat(file,{bigint:true});
  check(!stat.isSymbolicLink());
 }
 check(stat.isFile()&&path.relative(file,await fs.realpath(file))==='');
 check(stat.size<=100n*1024n*1024n,sizeError);
 return {file,stat};
}
async function readText(file,stat){
 const handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  check(same(stat,await handle.stat({bigint:true})),stale);
  const bytes=Buffer.alloc(Math.min(Number(stat.size),maxText));
  let n=0;
  while(n<bytes.length){
   const {bytesRead}=await handle.read(bytes,n,bytes.length-n,n);
   check(bytesRead>0,stale);n+=bytesRead;
  }
  const truncated=stat.size>BigInt(bytes.length);
  const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
  const text=new TextDecoder(encoding,{fatal:true}).decode(bytes,{stream:truncated});
  if(/[\u0000-\u0008\u000b\u000e-\u001f]/.test(text))return {kind:'metadata'};
  return {kind:'text',text:redact(text),truncated};
 }finally{await handle.close()}
}
async function content(h,file,stat){
 if(textType.test(file)){
  try{return await readText(file,stat)}
  catch(e){if(e.code==='ERR_ENCODING_INVALID_ENCODED_DATA')return {kind:'metadata'};throw e}
 }
 if(/\.jpe?g$|\.png$/i.test(file)&&stat.size<=MAX_IMAGE_BYTES){
  const image=await readImage(file);
  check(image.mime===(/\.png$/i.test(file)?'image/png':'image/jpeg'),stale);
  return {kind:'image',base64:image.bytes.toString('base64'),mime:image.mime,width:image.width,height:image.height};
 }
 if(/\.xlsx$/i.test(file)&&stat.size<=8*1024**2){
  // The shared parser reads cached cell values only. Return the first sheet's
  // bounded sample and sheet summaries, never the workbook itself.
  const book=await h.notebookWorkbookPreview({path:file});
  const sheets=book.sheets.slice(0,100).map(s=>({name:redact(s.name),rows:s.rows,columns:s.columns}));
  const cells=book.cells.slice(0,20).map(row=>row.slice(0,30).map(s=>redact(String(s??'').slice(0,300))));
  return {kind:'workbook',sheet:redact(book.sheet),sheets,sheetCount:book.sheets.length,cells};
 }
 return {kind:'metadata'};
}
async function preview(h,p){
 try{
  check(p&&Object.keys(p).every(key=>['projectId','folderId','relative'].includes(key)));
  const {projectId,folderId,relative}=p;
  check([projectId,folderId].every(id=>typeof id==='string'&&id&&id.length<=160));
  check(typeof relative==='string'&&relative.length<=1000&&!path.isAbsolute(relative)&&!path.win32.isAbsolute(relative));
  check(textType.test(relative)||fileTypes.test(relative));
  const parts=relative.split(/[\\/]/);
  check(parts.length<=64&&parts.every(x=>x&&!privateName(x)&&!/[\x00-\x1f:*?"<>|]|[. ]$/.test(x)&&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(x)));
  const {path:root,dataFolderId}=await grant(h,projectId,folderId);
  const {file,stat}=await source(root,parts);
  const response=await h.projectFolderFilePreview({projectId,folderId,relative});
  check(response.staged===false&&path.isAbsolute(response.path)&&path.relative(file,response.path)==='');
  const data=await content(h,file,stat);
  const current=await grant(h,projectId,folderId);
  check(current.path===root&&current.dataFolderId===dataFolderId,stale);
  check(same(stat,(await source(root,parts)).stat),stale);
  return {name:parts.at(-1),bytes:Number(stat.size),dataFolderId,...data};
 }catch(e){
  // OS and parser exceptions may include private directory names.
  throw Error([denied,stale,sizeError].includes(e.message)?e.message:'无法预览该文件。请检查文件格式、读取权限或刷新列表。');
 }
}
module.exports={preview};
