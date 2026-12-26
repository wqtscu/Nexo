'use strict'
// The backend creates a new snapshot. Never accept paths or archive names from the page.
const {realpath}=require('node:fs/promises')
const {execFile}=require('node:child_process')
const path=require('node:path')
const run=require('node:util').promisify(execFile)
const zip=String.raw`
import sys,pathlib,re,io,zipfile
root=pathlib.Path(sys.argv[1]).resolve(strict=True)
dest=io.BytesIO()
with zipfile.ZipFile(dest,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=5) as z:
    for f in sorted(root.rglob('*')):
        name=f.relative_to(root).as_posix()
        if f.is_symlink() or f.resolve(strict=True)!=f: raise ValueError('Invalid link')
        if name=='datasets' and f.is_dir(): continue
        if not re.fullmatch(r'(?:datasets/[a-zA-Z0-9_-]+(?:\.v[0-9]+)?|[a-zA-Z0-9_-]+)\.(?:csv|json)',name) or not f.is_file(): raise ValueError('Unexpected export')
        z.write(f,name)
        if dest.tell()>40*1024*1024: raise ValueError('Too large')
    if 'experiment.json' not in z.namelist() or 'record_features.csv' not in z.namelist(): raise ValueError('Incomplete export')
sys.stdout.buffer.write(dest.getbuffer())
`
exports.pack=async(h,p)=>{
 if(!process.env.VOLTF_NATIVE_DATA||!path.isAbsolute(process.env.VOLTF_PYTHON||'')||p.confirmed!==true)throw Error('请先确认导出研究项目的范围')
 const {directory,recordCount,datasetCount,analysisCount}=await h.notebookStructuredExport({project_id:p.project_id})
 const base=path.join(await realpath(process.env.VOLTF_NATIVE_DATA),'research-workbench','exports')
 const dir=await realpath(directory)
 if(path.dirname(dir)!==base||!/^structured-[a-f0-9-]{36}$/i.test(path.basename(dir)))throw Error('项目导出目录无效')
 const {stdout}=await run(process.env.VOLTF_PYTHON,['-I','-B','-c',zip,dir],{encoding:'buffer',windowsHide:true,maxBuffer:41*1024**2,timeout:120000})
  .catch(()=>{throw Error('特征包未能生成，请核对本地文件和数据量。压缩包上限为 40 MiB。')})
 if(stdout.length>40*1024**2)throw Error('特征包超过 40 MiB')
 return {recordCount,datasetCount,analysisCount,base64:stdout.toString('base64')}
}
