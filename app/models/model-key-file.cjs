'use strict';
// Per-user credentials only. Never expose values through public settings,
// Agent context, exports or source packages. No watcher/background process.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const providers=['deepseek','openai','anthropic','qwen','kimi'];
function parse(text){
 let d;try{d=JSON.parse(text)}catch{throw Error('密钥文件不是有效 JSON，请检查格式后重新读取');}
 if(!d||d.schema!==1||!d.providers||typeof d.providers!=='object'||Array.isArray(d.providers)||Object.keys(d).some(k=>!['schema','providers'].includes(k))||Object.keys(d.providers).some(k=>!providers.includes(k)))throw Error('密钥文件结构无效：需要 schema: 1 和 providers');
 const result={};for(const [name,v] of Object.entries(d.providers)){
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['apiKey',...(name==='qwen'?['region']:[])].includes(k))||typeof v.apiKey!=='string'||(v.apiKey!==''&&(v.apiKey.length<12||v.apiKey.length>300||/\s/.test(v.apiKey))))throw Error('密钥文件中 '+name+' 的配置格式无效');
  if(name==='qwen'&&v.region!==undefined&&!['cn','intl'].includes(v.region))throw Error('千问 region 需为 cn 或 intl');result[name]={...v};
 }return {schema:1,providers:result};
}
function create(file){let stamp=null,document={schema:1,providers:{}},error='';
 function refresh(force=false){try{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>32768)throw Error('密钥文件必须是小于 32 KB 的本地普通文件');const next=[st.mtimeMs,st.ctimeMs,st.size,st.ino].join(':');if(force||next!==stamp){document=parse(fs.readFileSync(file,'utf8'));stamp=next;error='';}}catch(e){document={schema:1,providers:{}};stamp=null;error=e.code==='ENOENT'?'':e.code?'无法读取模型密钥文件，请检查文件权限':e.message;}return status(false);}
 function status(update=true){if(update)refresh();return {path:file,configuredProviders:providers.filter(p=>document.providers[p]?.apiKey),qwenRegion:document.providers.qwen?.region,error};}
 function get(provider){refresh();if(error)throw Error(error);return document.providers[provider]?.apiKey?{apiKey:document.providers[provider].apiKey,region:document.providers[provider].region}:null;}
 function write(next){parse(JSON.stringify(next));fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const temp=file+'.'+randomUUID()+'.tmp';try{fs.writeFileSync(temp,JSON.stringify(next,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(temp,file);if(process.platform!=='win32')fs.chmodSync(file,0o600);}finally{fs.rmSync(temp,{force:true});}refresh(true);return status(false);}
 function ensure(){refresh(true);if(error)throw Error(error);if(!fs.existsSync(file))write({schema:1,providers:Object.fromEntries(providers.map(p=>[p,{apiKey:'',...(p==='qwen'?{region:'cn'}:{})}]))});return status(false);}
 function save(provider,apiKey,region){if(!providers.includes(provider))throw Error('未知服务商');refresh(true);if(error)throw Error(error);const next=structuredClone(document);next.providers[provider]={apiKey,...(provider==='qwen'?{region:region||document.providers.qwen?.region||'cn'}:{})};return write(next);}
 return {get,status,refresh,ensure,save};
}
module.exports={create,parse,providers};
