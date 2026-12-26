'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {constants}=require('node:fs');

function absolute(value,label,paths=path){
 if(typeof value!=='string'||value.includes('\0')||!paths.isAbsolute(value)||
   (paths===path.win32 && !/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(value)))
  throw Error(label+' 必须是完整的绝对文件路径');
 return paths.normalize(value);
}

function resolveRuntimePaths({projectRoot=path.resolve(__dirname,'../..'),arch=process.arch,platform=process.platform}={}){
 const windows=platform==='win32', paths=windows?path.win32:path.posix;
 const coreRoot=absolute(projectRoot,'projectRoot',paths);
 if(!/^[a-z0-9_]+$/i.test(arch))throw Error('运行时架构名称无效');
 const backendDir=paths.join(coreRoot,'backend');
 return {
  coreRoot,backendDir,
  assetsDir:paths.join(coreRoot,'resources'),
  docsDir:paths.join(coreRoot,'docs'),
  worker:paths.join(backendDir,'worker.py'),
  pythonDefault:windows?paths.join(coreRoot,'runtime','python','python.exe'):paths.join(coreRoot,'runtime','darwin-'+arch,'python','bin','python3'),
  pythonDevelopment:windows?paths.join(coreRoot,'work','.venv','Scripts','python.exe'):paths.join(coreRoot,'work','.venv','bin','python'),
 };
}

async function fileWithAccess(file,mode){
 try{
  if(!(await fs.stat(file)).isFile())return false;
  await fs.access(file,mode);
  return true;
 }catch{return false}
}

async function resolvePython({paths,env=process.env,canExecute=file=>fileWithAccess(file,constants.X_OK)}){
 const override=env.VOLTF_PYTHON;
 const candidates=override?[absolute(override,'VOLTF_PYTHON')]:[paths.pythonDefault,paths.pythonDevelopment];
 for(const command of candidates){
  if(await canExecute(command))return command;
 }
 const error=Error((override?'指定的 Python 不可用':'未找到本地 Python 绘图环境')+'。请检查 '+(process.platform==='win32'?'Windows':'macOS')+' 运行时，或将 VOLTF_PYTHON 设为已有解释器的绝对路径；程序不会自动安装或改用系统 Python。');
 error.code='PYTHON_NOT_FOUND';
 throw error;
}

function windowsEnvironment(command,env,temporary){
 const system=env.SystemRoot||env.SYSTEMROOT||env.WINDIR;
 const temp=temporary||env.TEMP||env.TMP||env.TMPDIR;
 // Windows pathlib uses USERPROFILE, including during font registration.
 // A reviewed operator gets only its per-run profile and temporary directory.
 const profile=temporary||env.USERPROFILE||temp;
 const local=temporary||env.LOCALAPPDATA||profile;
 const directories=[path.win32.dirname(command)];
 if(system)directories.push(path.win32.join(system,'System32'),system);
 return {
  ...(system?{SYSTEMROOT:system,WINDIR:system}:{}),
  ...(profile?{USERPROFILE:profile,HOME:profile}:{}),
  ...(local?{LOCALAPPDATA:local}:{}),
  ...(temp?{TEMP:temp,TMP:temp,TMPDIR:temp}:{}),
  PATH:directories.join(';')
 };
}

async function workerLaunch({paths,dataRoot,env=process.env,canExecute,canRead=file=>fileWithAccess(file,constants.R_OK)}){
 dataRoot=absolute(dataRoot,'dataRoot');
 if(!await canRead(paths.worker)){
  const error=Error('找不到本地绘图核心 backend/worker.py；请检查调试目录或资源目录。');
  error.code='WORKER_NOT_FOUND';
  throw error;
 }
 const command=await resolvePython({paths,env,canExecute});
 const windows=process.platform==='win32';
 return {command,args:windows?['-X','utf8','-B','-u',paths.worker]:[paths.worker],options:{cwd:paths.coreRoot,shell:false,stdio:['pipe','pipe','pipe'],env:{...require('./secrets.cjs').workerEnvironment(env),
  ...(windows?windowsEnvironment(command,env):{}),
  PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1',
  PYTHONPYCACHEPREFIX:path.join(dataRoot,'python-cache'),
  MPLCONFIGDIR:path.join(dataRoot,'font-cache'),MPL_IGNORE_SYSTEM_FONTS:'1',VOLTF_FONT_PATH:path.join(paths.assetsDir,'fonts','NotoSansSC-Regular.ttf'),
  VOLTF_SOURCE_DIR:paths.backendDir,VOLTF_NOTICE_DIR:paths.docsDir}}};
}

module.exports={resolveRuntimePaths,resolvePython,workerLaunch,windowsEnvironment};
