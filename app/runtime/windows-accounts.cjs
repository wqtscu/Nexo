'use strict';
// Only encrypted bytes are written. Passwords and refresh tokens never travel
// in command lines, environment variables, WebView storage or application logs.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const pin='__NEXO_ACCOUNT_SHA256__';
const helper=path.resolve(__dirname,'..','..','Nexo.Account.exe');
const max=4*1024*1024;
function dpapi(action,input){
 if(process.platform!=='win32'||!['protect','unprotect'].includes(action)||input.length>max||!input.length)throw Error('Windows 密钥存储不可用');
 if(!fs.lstatSync(helper).isFile()||crypto.createHash('sha256').update(fs.readFileSync(helper)).digest('hex')!==pin)throw Error('登录存储组件需要重新验证');
 const env={};
 for(const name of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 const result=spawnSync(helper,[action],{input,windowsHide:true,shell:false,env,timeout:15000,maxBuffer:max,cwd:path.dirname(helper)});
 if(result.status!==0||!result.stdout?.length||result.stdout.length>max)throw Error('Windows 无法保护登录记录');
 return result.stdout;
}
function create(file,transform=dpapi){
 const target=file+'.dpapi';
 let value={schema:1,hostID:'',activeID:'',accounts:[]},issue='';
 try{
  const info=fs.lstatSync(target)
  if(!info.isFile()||info.size>max)throw Error()
  const d=JSON.parse(transform('unprotect',fs.readFileSync(target)).toString('utf8'))
  if(d.schema!==1||!Array.isArray(d.accounts)||!/^urn:uuid:[a-f\d-]{36}$/.test(d.hostID))throw Error()
  value=d
 }catch(e){
  if(e.code!=='ENOENT'||fs.existsSync(target))issue='无法读取 Windows 登录记录，请核对当前 Windows 用户和应用完整性。'
 }
 return {get:()=>value,issue,save(next){
  if(issue)throw Error(issue)
  const encrypted=transform('protect',Buffer.from(JSON.stringify(next),'utf8'));
  if(!Buffer.isBuffer(encrypted)||!encrypted.length||encrypted.length>max)throw Error('无法保护登录记录')
  fs.mkdirSync(path.dirname(target),{recursive:true})
  const temp=target+'.'+crypto.randomUUID()+'.part'
  try{
   fs.writeFileSync(temp,encrypted,{flag:'wx',mode:0o600})
   fs.renameSync(temp,target)
   value=next
  }finally{try{fs.unlinkSync(temp)}catch{}}
 }}
}
module.exports={create};
