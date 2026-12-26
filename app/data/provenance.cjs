'use strict';
// A portable recipe identifies inputs by content. Never open paths, URLs or code from a file's metadata.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {sha256File}=require('./storage.cjs');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const valid=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const clean=x=>String(x??'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,300);
function source(x){
 if(!valid(x?.sha256))throw Error('来源校验值缺失');
 return {name:clean(path.basename(String(x.name||'data').replaceAll('\\','/'))),sha256:x.sha256,
  ...(x.sheet?{sheet:clean(x.sheet)}:{}),...(x.range?{range:clean(x.range)}:{}),
  ...(Number.isInteger(x.panel)&&x.panel>0&&x.panel<=12?{panel:x.panel}:{}),...(valid(x.input)?{input:x.input}:{})};
}
function create(inputs,code,reference){
 const recipe={v:1,sources:inputs.map(x=>source({...x.origin||{name:x.data,sha256:x.input_sha256},input:x.input_sha256})),script:hash(code)};
 if(reference)recipe.reference=source(reference);
 return seal(recipe);
}
function seal(recipe){
 const payload=Buffer.from(JSON.stringify(recipe)).toString('base64url');
 if(payload.length>48000)throw Error('来源过多，请分批生成图表。');
 const id=hash(payload);
 return {...recipe,id,token:'NEXO1.'+id+'.'+payload};
}
function workflowResult(receipt,outputs){
 const sources=Object.values(receipt.inputs).filter(x=>x.name&&valid(x.sha256)).map(source);
 if(!sources.length||Object.hasOwn(outputs,'_nexo'))return outputs;
 return {...outputs,_nexo:seal({v:1,method:'workflow',receipt:receipt.id,sources,script:receipt.workflow.digest,data:receipt.resultDigest})};
}
function workflowBytes(receipt,outputs){
 return Buffer.from(JSON.stringify(workflowResult(receipt,outputs),null,2)+'\n');
}
function extract(bytes){
 // Read only PNG text chunks. The CRC immediately following the payload can
 // itself start with a valid base64url character. IDAT bytes are not metadata.
 if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))){
  let pos=8,found=null;
  while(pos+12<=bytes.length){
   const size=bytes.readUInt32BE(pos),type=bytes.toString('ascii',pos+4,pos+8);
   if(pos+size+12>bytes.length)throw Error('PNG 文件不完整。');
   if((type==='tEXt'||type==='iTXt')&&size<512*1024){
    const chunk=bytes.subarray(pos+8,pos+8+size);
    if(chunk.includes('NEXO1.')){found=chunk;break}
   }
   if(type==='IEND')break;
   pos+=size+12;
  }
  if(!found)return null;
  bytes=found;
 }
 const match=/NEXO1\.([a-f0-9]{64})\.([A-Za-z0-9_-]{12,48000})/.exec(bytes.toString('latin1'));
 if(!match)return null;
 const [,id,payload]=match;
 if(hash(payload)!==id)throw Error('溯源信息不完整或已被改动。');
 const recipe=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
 if(recipe.v!==1||!Array.isArray(recipe.sources)||recipe.sources.length>128||!valid(recipe.script))throw Error('溯源信息格式无效。');
 return {id,method:recipe.method,receipt:clean(recipe.receipt),sources:recipe.sources.map(source),reference:recipe.reference&&source(recipe.reference),script:recipe.script};
}
function artifacts(s){
 return (s.figures||[]).flatMap(f=>(f.versions||[]).map(v=>({f,v})));
}
function localMatch(sessions,digest){
 for(const s of sessions)for(const {f,v} of artifacts(s)){
  const r=v.project?.reproducibility||{};
  if(!v.project?.provenance)continue;
  if([...Object.values(r.expected_figures||{}),...Object.entries(r.files||{}).filter(([k])=>/^((?:inputs\/[^/]+)|metadata\.json|preview\.png|request\.json)$/.test(k)).map(([,hash])=>hash),v.project.plot_data_sha256].includes(digest))return {s,f,v};
 }
}
async function lookup({file,folder,sessions,signal,inventory,readWorkflow}){
 const selected=await inventory(file,signal,true);
 if(!selected.single||!/\.(png|pdf|svg|json|csv|pptx)$/i.test(file))throw Error('请指定一份导出图片、数据或来源清单。');
 if((await fs.stat(file)).size>64*1024**2)throw Error('文件超过 64 MB，请改用同一版本的来源清单。');
 const bytes=await fs.readFile(file,{signal}),digest=hash(bytes);
 let local=localMatch(sessions,digest);
 const manifest=local?.v.project.provenance||extract(bytes);
 if(!manifest)return '没有可核验的 Nexo 来源信息。图片可能经过重新编码，或由旧版本生成。请尝试原始导出文件或同版 metadata.json。';
 if(!local&&manifest.method==='workflow'&&readWorkflow){
  for(const s of sessions){
   const message=s.messages?.find(x=>x.marketResult?.receipt===manifest.receipt);
   if(!message)continue;
   try{
    const result=await readWorkflow({id:s.id,messageId:message.id});
    if(hash(Buffer.from(result.base64,'base64'))===digest)local={s,workflow:message.marketResult.workflow?.id||'工具'};
   }catch{}
   break;
  }
 }
 const lines=['溯源编号  '+manifest.id,local?'产物 SHA-256 与本机记录一致 · '+local.s.title+' / '+(local.workflow||local.f.title+' · v'+local.v.versionNumber):
  '未找到内容完全一致的本机产物。以下为文件自述，尚未证实图像或数据未被修改。'];
 const candidates=folder?await inventory(folder,signal):null;
 const hashes=new Map();let remaining=512*1024**2,partial=candidates?.partial;
 for(const x of manifest.sources){
  lines.push('\n'+(x.panel?'子图 '+x.panel+' · ':'')+'数据源  '+x.name+(x.sheet?' · '+x.sheet:'')+(x.range?'!'+x.range:''),'原件 SHA-256  '+x.sha256);
  if(local){
   const entry=local.s.workflowAttachments?.find(a=>a.sha256===x.sha256&&a.name===x.name);
   if(entry){
    try{
     const link=JSON.parse(await fs.readFile(path.join(path.dirname(entry.path),'.nexo-source.json'),'utf8'));
     if(link.sha256===x.sha256&&path.isAbsolute(link.original))lines.push('导入时位置（未重新读取）  '+link.original);
    }catch{}
    lines.push('原对话附件  '+entry.name+' · '+local.s.id.slice(0,8));
   }
  }
  if(!candidates)continue;
  const hits=[];let changed=false;
  for(const p of candidates.files){
   signal?.throwIfAborted();
   if(!hashes.has(p)){
    try{
     const st=await fs.lstat(p);
     if(!st.isFile()||await fs.realpath(p)!==p||st.size>remaining){partial=true;continue}
     remaining-=st.size;hashes.set(p,await sha256File(p,signal));
    }catch{signal?.throwIfAborted();partial=true;continue}
   }
   if(hashes.get(p)===x.sha256)hits.push(p);
   else if(path.basename(p)===x.name)changed=true;
  }
  if(changed)lines.push('同名文件内容已变，不能作为相同原件。');
  lines.push(hits.length?'内容校验一致  '+hits.slice(0,8).join('\n'):'在已检查文件中未找到相同内容。');
 }
 if(partial)lines.push('有不可读文件或达到扫描上限，未检查全部文件。');
 if(manifest.reference)lines.push('\n参考图  '+manifest.reference.name+' · SHA-256  '+manifest.reference.sha256);
 lines.push((manifest.method==='workflow'?'工作流':manifest.method==='composition'?'组图配置':manifest.method==='config'?'绘图配置':'绘图脚本')+' SHA-256  '+manifest.script);
 if(!folder)lines.push('核对移动或改名后的原件，可发送「溯源 "产物完整路径" 在 "文件或目录完整路径"」。');
 return lines.join('\n');
}
module.exports={workflowBytes,create,extract,lookup,workflowResult};
