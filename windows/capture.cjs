'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {Worker}=require('node:worker_threads');
const {readImage}=require('../app/figures/reference-style.cjs');
const limit=40*1024*1024;
const mimeByExt={'.wav':'audio/wav','.m4a':'audio/mp4','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.pdf':'application/pdf','.txt':'text/plain','.md':'text/markdown','.markdown':'text/markdown'};
const analysisMime={'.csv':'text/csv','.tsv':'text/tab-separated-values','.json':'application/json',
 '.svg':'image/svg+xml','.tif':'image/tiff','.tiff':'image/tiff','.xy':'text/plain',
 '.ctf':'application/octet-stream','.ang':'application/octet-stream','.dat':'application/octet-stream'};
function assetMime(name,analysis){
 const ext=path.extname(name).toLowerCase();
 return mimeByExt[ext]||(analysis?analysisMime[ext]:undefined);
}
let busy=false;

const eligible=r=>['experiment','operation','test'].includes(r.kind)&&r.payload.entryType!=='protocol'&&r.payload.status!=='archived';
async function writable(h,{project_id,id,expected_revision},all=false){
 if(typeof project_id!=='string'||!project_id)throw Error('请选择研究项目');
 const {records}=await h.notebookState({project_id});
 if(all){
  if(records.some(r=>eligible(r)&&r.state!=='confirmed'))throw Error('请先审核项目中的草稿，再发送关联建议请求');
  return;
 }
 const record=records.find(r=>r.id===id&&eligible(r));
 if(!record||record.state!=='confirmed')throw Error('请选择当前项目中已确认且可编辑的实验记录');
 if(record.revision!==expected_revision)throw Error('版本冲突：请保存当前记录后重试');
 return record;
}
async function attach(h,{project_id,id,expected_revision,captureImage,captureTextFile,path:file}){
 const mime=mimeByExt[path.extname(file).toLowerCase()];
 if(process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(file))throw Error('请先将文件复制到本机磁盘');
 if(!mime||!!captureImage!==mime.startsWith('image/')||!!captureTextFile!==mime.startsWith('text/'))throw Error('请选择 PNG、JPEG、PDF、PCM WAV、M4A 或纯文本附件，并核对材料类型');
 const stat=await fs.lstat(file);
 if(!stat.isFile()||!stat.size||stat.size>limit)throw Error('请选择非空且不超过 40 MB 的本地常规文件');
 await writable(h,{project_id,id,expected_revision});
 if(captureImage&&(await readImage(file)).mime!==mime)throw Error('图片格式与文件名不符');
 if(mime==='audio/wav')require('./audio.cjs').wave(await fs.readFile(file));
 if(mime==='audio/mp4'){
  const header=Buffer.alloc(16),input=await fs.open(file,'r');
  try{await input.read(header,0,16,0)}finally{await input.close()}
  if(stat.size<16||header.toString('latin1',4,8)!=='ftyp'||header.readUInt32BE(0)<16||
     header.readUInt32BE(0)>stat.size)throw Error('附件缺少有效 M4A 文件头');
 }
 if(mime==='application/pdf'){
  const header=Buffer.alloc(5),input=await fs.open(file,'r');
  try{await input.read(header,0,5,0)}finally{await input.close()}
  if(header.toString()!=='%PDF-')throw Error('附件缺少 PDF 文件头');
 }
 return h.notebookAttach({project_id,id,expected_revision,path:file,captureImage,captureTextFile});
}
async function recognize(bytes,language){
 if(!['chi_sim+eng','chi_sim','eng'].includes(language))throw Error('仅支持简体中文和英文识别');
 if(busy)throw Error('正在识别另一张图片，请稍后重试');
 busy=true;
 let worker,timer;
 try{
  worker=new Worker(path.join(__dirname,'ocr','recognize.cjs'),{workerData:{bytes,language},stdout:true,stderr:true});
  worker.stdout.resume();worker.stderr.resume();
  const result=await new Promise((resolve,reject)=>{
   timer=setTimeout(()=>reject(Error('本地识别超时，请裁剪为较小区域')),45000);
   worker.once('message',resolve);
   const failed=()=>reject(Error('无法完成本地识别，请检查图片和离线识别组件'));
   worker.once('error',failed);worker.once('exit',failed);
  });
  if(result.integrity)throw Error('离线识别组件校验失败，请重新解压完整程序包');
  if(result.failed||!result.text)throw Error('未能识别文字，请尝试清晰正向的图片或手动录入');
  if(result.text.length>40000)throw Error('识别结果过长，请分块识别');
  return result;
 }finally{
  clearTimeout(timer);
  try{if(worker)await worker.terminate()}finally{busy=false}
 }
}
async function asset(h,p,ocr,audio=false){
 const {project_id,id,record_id,language='chi_sim+eng'}=p;
 if([project_id,id,record_id].some(v=>typeof v!=='string'||!v)||Object.hasOwn(p,'path'))throw Error('请从当前实验记录选择附件');
 const {records}=await h.notebookState({project_id});
 const record=records.find(r=>r.id===record_id&&['experiment','operation','test'].includes(r.kind));
 const data=records.find(r=>r.id===id&&r.kind==='asset')?.payload;
 if(!record?.payload.attachment_ids?.includes(id)||!data||!/^[a-f0-9]{64}$/.test(data.sha256))throw Error('当前记录未包含此附件');
 const {path:file}=await h.labOpenRecordAsset({project_id,id});
 const root=path.join(await fs.realpath(process.env.VOLTF_NATIVE_DATA),'research-workbench','blobs');
 const stat=await fs.lstat(file);
 const actual=await fs.realpath(file);
 if(!stat.isFile()||path.relative(root,path.dirname(actual))!==''||!path.basename(actual).startsWith(data.sha256)||
   stat.size!==data.bytes||stat.size>limit)throw Error('附件路径或大小校验失败');
 const name=path.basename(data.filename);
 const mime=assetMime(name,record.payload.batteryAnalysis?.pack==='battery');
 if(!mime)throw Error('此类附件暂不支持预览');
 if(audio&&mime!=='audio/wav')throw Error('请选择 WAV 音频附件');
 if(ocr){
  if(!mime.startsWith('image/'))throw Error('请选择 PNG 或 JPEG 实验图片');
  const image=await readImage(actual);
  if(image.sha256!==data.sha256)throw Error('附件完整性校验失败');
  return {...await recognize(image.bytes,language),sha256:data.sha256};
 }
 const bytes=await fs.readFile(actual);
 if(bytes.length!==stat.size||createHash('sha256').update(bytes).digest('hex')!==data.sha256)throw Error('附件完整性校验失败');
 if(audio)return {bytes,record,sha256:data.sha256};
 return {base64:bytes.toString('base64'),bytes:bytes.length,mime,name,sha256:data.sha256};
}
module.exports={attach,asset,writable,assetMime};
