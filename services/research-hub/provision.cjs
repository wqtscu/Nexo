'use strict';
// Issue per-user client configuration at the institution, never print access tokens.
const {randomBytes}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {digest}=require('./server.cjs');
function provision(dir,actor,endpoint,target,admin=false){
 if(!dir||!path.isAbsolute(dir)||!target||!path.isAbsolute(target)||!actor||actor!==actor.trim()||actor.length>100)throw Error('需要绝对数据目录、账号、服务地址和新的客户端配置文件绝对路径');
 const url=new URL(endpoint);
 if(url.username||url.password||!(url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='127.0.0.1'))throw Error('请输入 HTTPS 地址，HTTP 只可用于本机回环');
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const registry=path.join(dir,'users.json'),conf=path.join(dir,'server.json');
 if(!fs.existsSync(conf))fs.writeFileSync(conf,JSON.stringify({port:9463},null,2),{mode:0o600,flag:'wx'});
 const users=fs.existsSync(registry)?JSON.parse(fs.readFileSync(registry,'utf8')):[];
 if(users.some(u=>u.actor===actor))throw Error('账号已存在');
 const token='nexo_'+randomBytes(48).toString('base64url');
 const tmp=registry+'.'+process.pid+'.new';
 users.push({actor,administrator:admin,enabled:true,digest:digest(token)});
 fs.writeFileSync(target,JSON.stringify({url:url.origin,token}),{mode:0o600,flag:'wx'});
 fs.writeFileSync(tmp,JSON.stringify(users,null,2),{mode:0o600,flag:'wx'});
 fs.renameSync(tmp,registry);
}
if(require.main===module){
 const [dir,actor,endpoint,target,flag]=process.argv.slice(2);
 provision(dir,actor,endpoint,target,flag==='--admin');
}
module.exports={provision};
