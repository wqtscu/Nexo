'use strict';
// A file provider can leave the interpreter executable in place while Python
// modules are offline. Materialise only bundled code for the selected stack.
// Do not import a plug-in, access user data, or start another network service.
const fs=require('node:fs/promises'),path=require('node:path');
const warmed=new Set();
async function prepare(paths,python,requires,signal){
 if(process.platform!=='darwin'||python!==paths.pythonDefault||!requires?.length)return;
 const specs=requires.join(' ').toLowerCase();
 const groups=['numpy'];
 if(/pandas|newarenda/.test(specs))groups.push('pandas','dateutil','NewareNDA','xmltodict.py','six.py','pytz','tzdata');
 if(/scipy|scikit-image/.test(specs))groups.push('scipy','skimage','lazy_loader','packaging');
 if(/pillow|matplotlib/.test(specs))groups.push('PIL','matplotlib','mpl_toolkits','cycler','kiwisolver','pyparsing','contourpy','fontTools','packaging');
 const base=path.resolve(path.dirname(python),'../lib/python3.12');
 const key=base+groups.join('/');
 if(warmed.has(key))return;
 signal?.throwIfAborted();
 // list offline files with one metadata traversal instead of opening
 // thousands of resident modules or forcing downloads of bytecode caches.
 const execFile=require('node:util').promisify(require('node:child_process').execFile);
 let files;
 try{
  const {stdout}=await execFile('/usr/bin/find',[base,'-type','f','-flags','+dataless','-print0'],
    {signal,timeout:5500,maxBuffer:8*1024*1024});
  files=stdout.split('\0').filter(Boolean);
 }catch(e){signal?.throwIfAborted();return;}
 const pending=files.filter(file=>{
  const parts=path.relative(base,file).split(path.sep);
  if(parts.some(k=>['..','tests','test','testing','idlelib','tkinter','turtledemo','lib2to3','venv'].includes(k)))return false;
  if(parts[0]==='site-packages'&&!groups.includes(parts[1]))return false;
  return /\.(?:py|so|dylib|ttf|afm)$|\/matplotlibrc$/.test(file);
 });
 const run=async()=>{
  while(pending.length){
   signal?.throwIfAborted();
   const f=pending.pop();
   const st=await fs.lstat(f).catch(e=>{if(e.code!=='ENOENT')throw e;});
   if(!st?.isFile()||!st.size||st.blocks!==0)continue;
   const fd=await fs.open(f,'r');
   try{await fd.read(Buffer.alloc(1),0,1,0);}finally{await fd.close();}
  }
 };
 try{await Promise.all(Array.from({length:16},run));}
 catch(e){pending.length=0;signal?.throwIfAborted();throw Error('本机科学计算依赖暂不可读。请在 Finder 将 Nexo 项目的 runtime 文件夹保留下载后重试，原附件仍在。');}
 warmed.add(key);
}
module.exports={prepare};
