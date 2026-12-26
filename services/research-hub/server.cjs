'use strict';
// Self-hosted. The HTTP socket is private to this machine. Terminate TLS at
// the institution's reverse proxy, or use the built-in TLS listener.
const http=require('node:http'),https=require('node:https'),path=require('node:path'),fs=require('node:fs');
const {createHash}=require('node:crypto');
const {openKnowledge}=require('../../app/research/knowledge-store.cjs');
const digest=s=>createHash('sha256').update(s).digest('hex');
function createHub({directory,credentials,tls}){
 const db=openKnowledge(directory);
 const timer=setInterval(()=>db.tick().catch(()=>console.error('科研空间任务检查失败')),30000);
 timer.unref();
 const options={requestTimeout:15000,headersTimeout:10000,...tls};
 async function receive(req,res){
  function reply(code,body){
   res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   res.end(JSON.stringify(body));
  }
  try{
   if(req.method!=='POST'||req.url!=='/v1/knowledge')return reply(404,{error:'没有该接口'});
   const token=/^Bearer ([a-zA-Z0-9_-]{40,160})$/.exec(req.headers.authorization||'')?.[1];
   const users=credentials();
   const user=token&&users.find(u=>u.digest===digest(token)&&u.enabled!==false);
   if(!user)return reply(401,{error:'单位账号未获授权'});
   const buffers=[];let size=0;
   for await(const c of req){size+=c.length;if(size>131072)return reply(413,{error:'请求过大'});buffers.push(c);}
   const p=JSON.parse(Buffer.concat(buffers).toString());
   const actor=user.actor;
   if(!p||typeof p.action!=='string'||typeof actor!=='string'||!actor.trim()||actor!==actor.trim())return reply(400,{error:'请求无效'});
   if(p.action==='member'&&p.role!=='remove'&&!users.some(u=>u.actor===p.member&&u.enabled!==false))throw Error('没有该单位账号');
   const exec=payload=>db.execute(actor,payload,{sharedOnly:true,canCreate:user.administrator===true});
   if(p.action==='run'){
    if(!p.id||!p.space)throw Error('请指定任务');
    await db.tick({actor,space:p.space,id:p.id});return reply(200,{ok:true});
   }
   const result=exec(p);
   if(p.action==='follow'&&p.mode!=='remind')await db.tick({actor,space:p.space,id:result.id});
   reply(200,result);
  }catch(e){
   const safe=e instanceof Error&&/^[\u3400-\u9fff]/u.test(e.message);
   reply(400,{error:safe?e.message:'单位服务无法处理此请求，请检查配置和输入'});
  }
 }
 const server=(tls?https:http).createServer(options,receive);
 server.once('close',()=>{clearInterval(timer);db.close();});
 return server;
}
if(require.main===module){
 const dir=process.argv[2];
 if(!dir||!path.isAbsolute(dir))throw Error('请指定单位服务的绝对数据目录');
 const cfg=JSON.parse(fs.readFileSync(path.join(dir,'server.json'),'utf8'));
 const credentials=()=>JSON.parse(fs.readFileSync(path.join(dir,'users.json'),'utf8'));
 const tls=cfg.cert&&cfg.key?{cert:fs.readFileSync(cfg.cert),key:fs.readFileSync(cfg.key)}:null;
 const server=createHub({directory:dir,credentials,tls});
 server.listen(cfg.port||9463,tls?cfg.host||'127.0.0.1':'127.0.0.1');
 for(const s of ['SIGTERM','SIGINT'])process.on(s,()=>server.close());
}
module.exports={createHub,digest};
