'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const extensions=Object.freeze(['csv','tsv','xlsx','nda','ndax','xy','xye','dat','txt','png','jpg','jpeg','tif','tiff','bmp']);
function supportsDataFile(file){
 const name=path.basename(file),dot=name.lastIndexOf('.');
 return dot>=0&&extensions.includes(name.slice(dot+1).toLowerCase());
}

// Bound both traversal and results before importing anything. Never follow
// symlinks out of a selected folder or descend into app/library packages.
async function collectImportFiles(paths,{maxFiles=200,maxEntries=20000}={}){
 if(!Array.isArray(paths)||!paths.length||paths.length>200||paths.some(p=>typeof p!=='string'||!path.isAbsolute(p)))throw Error('请选择本机数据文件或文件夹');
 const files=[],warnings=[],seen=new Set();let examined=0,skipped=0;
 const warn=text=>{if(warnings.length<20)warnings.push(text)};
 async function visit(file,explicit=false){
  if(++examined>maxEntries)throw Error('文件夹内容过多，请选择范围更小的子文件夹；本次尚未导入文件');
  const normalized=path.resolve(file);if(seen.has(normalized))return;seen.add(normalized);
  let stat;try{stat=await fs.lstat(normalized)}catch(e){warn(path.basename(file)+'：无法读取，请检查文件是否存在和访问权限');skipped++;return;}
  if(stat.isSymbolicLink()){skipped++;if(explicit)warn(path.basename(file)+'：请选择原文件，暂不导入符号链接');return;}
  if(stat.isDirectory()){
   if(/\.(app|bundle|framework|photolibrary|photoslibrary)$/i.test(file)){skipped++;return;}
   let dir;try{dir=await fs.opendir(file)}catch(e){skipped++;warn(path.basename(file)+'：无法打开文件夹，请检查访问权限');return;}
   for await(const child of dir){if(!child.name.startsWith('.'))await visit(path.join(file,child.name));}
  }else if(stat.isFile()){
   if(supportsDataFile(file)){files.push(normalized);if(files.length>maxFiles)throw Error('每批最多导入 '+maxFiles+' 个数据文件，请选择较小的范围；本次尚未导入文件');}
   else if(!file.endsWith('.metadata.json')){skipped++;if(explicit)warn(path.basename(file)+'：格式暂不支持');}
  }
 }
 for(const file of paths)await visit(file,true);
 if(!files.length)throw Error('没有找到可导入的数据。支持 CSV、TSV、XLSX、新威 NDA/NDAX、XRD 文本和图像；论文 PDF 请从文献库导入。'+(warnings.length?'\n'+warnings.join('\n'):''));
 files.sort((a,b)=>a.localeCompare(b,'en'));return {paths:files,warnings,skipped};
}
module.exports={collectImportFiles,supportsDataFile,extensions};
