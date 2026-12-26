'use strict';
const path=require('node:path');
const {lstat,mkdtemp,rm}=require('node:fs/promises');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const selector=path.join(__dirname,'python','battery_groups.py');
const table=tool=>['cv','eis','xrd','gcd'].includes(tool);
async function inspect(file,cell='',dest=''){
 const python=process.env.VOLTF_PYTHON;
 if(!path.isAbsolute(python||'')||typeof cell!=='string'||cell.length>300||cell.includes('\0'))throw Error('请重新选择文件及样品');
 const {stdout}=await exec(python,['-I','-B','-X','utf8',selector,file,cell,dest],{
   windowsHide:true,maxBuffer:2*1024**2,timeout:60000,encoding:'utf8'
 }).catch(()=>{throw Error('无法核对样品编号，请检查表格、编码和本机计算运行时')});
 const summary=JSON.parse(stdout);
 if(summary.error)throw Error(summary.error);
 return summary;
}
const {writable,assetMime}=require('./capture.cjs');
const isId=v=>typeof v==='string'&&v.length>0&&v.length<160;
async function handle(h,method,p){
 const catalog=await h.notebookBatteryCatalog({});
 if(method==='notebookBatteryCatalog')return catalog;
 if(method!=='notebookBatteryPreview'&&(p.confirmed!==true||!isId(p.project_id)))throw Error('请确认研究项目和本次操作');
 if(method==='notebookBatteryProfile'){
  const {project_id,profile,expected_revision}=p;
  if(!Number.isSafeInteger(expected_revision)||!profile||typeof profile.enabled!=='boolean')throw Error('请重新读取项目研究偏好');
  return h.notebookBatteryProfile({project_id,expected_revision,profile});
 }
 if(!['notebookBatteryPreview','notebookBatteryRun'].includes(method))throw Error('未知工具');
 const file=p.path,tool=catalog.tools.find(t=>t.id===p.tool);
 if(!tool||typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0')||
    (process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(file))||
    !tool.formats.includes(path.extname(file).slice(1).toLowerCase()))throw Error('请选择符合所选工具格式的本地文件');
 const stat=await lstat(file).catch(()=>null);
 if(!stat?.isFile()||!stat.size||stat.size>32*1024**2)throw Error('单个文件须为本地非空常规文件，最大 32 MiB');
 const input={tool:tool.id,path:file};
 if(method==='notebookBatteryPreview'){
  const info=table(tool.id)?await inspect(file):{};
  return {...await h.notebookBatteryPreview(input),...info};
 }
 const {project_id,record_id,record_revision,options={}}=p;
 if(!options||typeof options!=='object'||Array.isArray(options)||
    Object.entries(options).some(([key,v])=>!tool.fields.some(f=>f.id===key)||
      !(typeof v==='string'&&v.length<=2000||Number.isFinite(v))))throw Error('请核对工具参数及选定列');
 if(record_id!=null&&record_id!==''){
  await writable(h,{project_id,id:record_id,expected_revision:record_revision});
  Object.assign(input,{record_id,record_revision});
 }
 // The shared backend saves each analysis as a new record. Discard its native
 // preview path. Files can be requested by membership in that record only.
 let temp,result,subset;
 try{
  if(table(tool.id)){
   let dest='';
   if(p.cellId){
    if(typeof p.cellId!=='string'||p.cellId.length>300)throw Error('请选择样品。');
    const label=Array.from(p.cellId.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu,'-')).slice(0,28).join('');
    const hash=require('node:crypto').createHash('sha256').update(p.cellId).digest('hex').slice(0,8);
    temp=await mkdtemp(path.join(process.env.VOLTF_NATIVE_DATA,'battery-scope-'));
    dest=path.join(temp,Array.from(path.parse(file).name).slice(0,42).join('')+'-selected-'+label+'-'+hash+'.csv');
   }
   const info=await inspect(file,p.cellId,dest);
   if(p.expectedSHA256!==undefined&&info.inputSHA256!==p.expectedSHA256)throw Error('源文件已变化，请重新预览并核对列名');
   if(info.cells&&!info.subset)throw Error('表格中有多个样品，请按编号选定一份后再分析。');
   if(p.cellId&&!info.subset)throw Error('找不到所选样品，请重新预览。');
   if(info.subset){input.path=dest;subset=info.subset}
  }else if(p.cellId)throw Error('请选择正确的数据类型。');
  result=await h.notebookBatteryRun({...input,project_id,options});
 }finally{
  if(temp)await rm(temp,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
 }
 const {report,record}=result;
 const state=await h.notebookState({project_id});
 const byId=new Map(state.records.filter(r=>r.kind==='asset').map(r=>[r.id,r.payload]));
 const assets=(record.payload.attachment_ids||[]).flatMap(id=>{
  const row=byId.get(id);
  if(!row)return [];
  const {filename:name,sha256,bytes}=row;
  return [{id,name,bytes,sha256,mime:assetMime(name,true)}];
 });
 return {report,record,assets,...(subset?{subset}:{})};
}
module.exports={handle};
