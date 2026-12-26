'use strict';
const {mkdtemp,readFile,rm,lstat,realpath}=require('node:fs/promises');
const path=require('node:path');
async function pack(h,{ref}) {
 const base=process.env.VOLTF_NATIVE_DATA;
 if(!base||!path.isAbsolute(base))throw Error('请先打开工作区');
 const dir=await mkdtemp(path.join(base,'agent-export-'));
 try {
  const file=path.join(dir,'agent.nexoagent');
  await h.marketExport({ref,path:file});
  const bytes=await readFile(file);
  if(bytes.length>23*1024**2)throw Error('扩展超过窗口导出限制');
  return {base64:bytes.toString('base64')};
 } finally {await rm(dir,{recursive:true,force:true,maxRetries:3})}
}
function checked(data){
 if(typeof data.path!=='string'||!path.isAbsolute(data.path)||path.extname(data.path).toLowerCase()!=='.nexoagent'||data.path.includes('\0'))throw Error('请选择一个 .nexoagent 文件');
 return data.path;
}
async function inspect(h,data){
 const file=checked(data);
 if(process.platform==='win32'&&(!/^[a-z]:[\\/]/i.test(file)||file.slice(2).includes(':')))throw Error('请从本机磁盘选择扩展');
 const stats=await lstat(file).catch(()=>null);
 if(!stats?.isFile()||!stats.size||stats.size>23*1024**2||path.relative(file,await realpath(file))!=='')throw Error('请选择本地常规扩展文件，大小不超过 23 MiB');
 return h.marketInspectFile({path:file});
}
async function install(h,data) {
 if(data.confirmed!==true)throw Error('请先检查扩展来源和版本，并确认安装。');
 const inspected=await inspect(h,data);
 if(!data.ref||!require('node:util').isDeepStrictEqual(data.ref,inspected.item.ref))throw Error('扩展文件已更改，请重新选择');
 return h.marketInstall({ref:inspected.item.ref,path:checked(data)})
}
module.exports={pack,install,inspect};
