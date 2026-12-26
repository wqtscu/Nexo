'use strict';
// Only invoked on an explicit submission from the local desktop composer.
// A pasted address never grants a folder to a model, extension or future chat.
const path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises');
const {fileURLToPath}=require('node:url');
const batch=require('./reference-batch.cjs');
const overview=require('./neware-overview.cjs');
const read=/复制|副本|处理|识别|染色|提取|画一下|画出|读取|读一下|查看|搜索|查找|列出|打开|分析|检查|绘制|重绘|画图|可视化|作图|绘图|复刻|参考|(?:^|\s)(?:read|list|plot|analyze|visualize)\b/iu;
function address(input){
 const text=input.trim();
 if(!text||text.includes('\0'))return;
 const quoted=text.match(/(?:^|[\s：:]|(?<=读取|分析|可视化|绘制|打开|查看|使用))['"“‘]((?:\/|~\/|file:\/\/\/)[^'"”’\r\n]+)['"”’]/u);
 if(/[\r\n]/u.test(text)&&!quoted)return;
 const raw=quoted?.[1]||text.replace(/^(?:请|帮我|请帮我)?(?:读取|查看|打开|分析|列出|检查|搜索|从|在|查找|使用|read|list|plot)[：:\s]*/iu,'')
   .match(/^((?:\/|~\/|file:\/\/\/).+?)(?=\s+(?:请|帮我|复制|处理|读|打开|查看|搜索|查|列出|这个|里面|进行|中[的有]|下的|里[面的]|内的|分析|画|参|重绘|绘|可视化|作图|使用|按照|根据|plot|read|list|analyze)|$)/iu)?.[1];
 if(!raw||!raw.startsWith('~/')&&!raw.slice(1).includes('/'))return;
 const prompt=text.replace(quoted?.[0]||raw,' ').replace(/[\r\n]+/gu,' ').trim();
 // A refusal to attach files is compatible with a separate request to read them.
 const instruction=prompt.replace(/(?:不需要|不要|不用|无需|别)(?:自动)?(?:添加|上传|作为|附加|加为|当作)(?:到聊天的?)?附件(?=[，,。；;\s]|$)/gu,' ');
 if(prompt&&!read.test(prompt)&&!overview.request(prompt))return;
 if(/(?:^|\s|['"“‘])(?:\/Users\/|~\/|file:\/\/\/)/u.test(prompt)||/例如|假设|举例|示范|不要访问|别扫描|别处理|只讨论|比如|example\b/iu.test(prompt))return;
 if(/(?:不要|不许|不需要|禁止|不用|并非|先别|无法|不能|有没有|能否).{0,10}(?:访问|读|打开|分析|扫描|查看|处理)|如何|怎么|示例|命令行|别读|别打开|don.t|do not/iu.test(instruction))return;
 let file=raw.replace(/\\ /g,' ').trim();
 if(file.startsWith('file:///'))file=fileURLToPath(file);
 if(file.startsWith('~/'))file=path.join(os.homedir(),file.slice(2));
 if(!path.isAbsolute(file)||file.includes('\0')||file.split('/').some(x=>x.startsWith('.')))throw Error('请粘贴具体文件或目录的完整路径。');
 return {file:path.resolve(file),prompt:instruction.trim()};
}
const allowed=/\.(xlsx|nda|ndax|txt|csv|tsv|dat|xy|xye|png|jpe?g|tiff?|dm4|pdf)$/i;
const skip=name=>require('../runtime/secrets.cjs').privateName(name)||name.startsWith('.')||name.startsWith('~$')||/^(node_modules|Library|Applications|System|private|Volumes|Users|bin|etc|usr|var|dev)$/i.test(name)||/\.(app|bundle|photoslibrary|framework|keychain|pkg)$/i.test(name);
async function inventory(file,signal,artifact=false){
 const home=os.homedir(),parts=file.split('/').filter(Boolean);
 if(parts.length<2||file===home||file===path.dirname(home)||parts[0]==='Users'&&file!==home&&!file.startsWith(home+'/')||
   parts.some((x,i)=>i>0&&skip(x))||/^(bin|usr|sbin|System|etc|private|dev|Library|Applications|var|proc)$/i.test(parts[0]))
  throw Error('请指定自己的数据子目录或具体文件，不读取系统、用户主目录或隐藏目录。');
 if(await fs.realpath(file)!==file)throw Error('路径含有链接，请粘贴实际文件夹的地址。');
 const stat=await fs.lstat(file);
 if(stat.isFile())return {root:path.dirname(file),files:artifact||allowed.test(file)?[file]:[],partial:false,single:true};
 if(!stat.isDirectory())throw Error('该位置不是普通文件或文件夹。');
 const files=[];let visited=0,partial=false;
 async function walk(dir,depth){
  if(await fs.realpath(dir)!==dir)throw Error('目录在读取时发生变化，请重试。');
  const entries=await fs.opendir(dir);
  for await(const e of entries){
   signal?.throwIfAborted();
   if(++visited>5000){partial=true;break}
   if(skip(e.name)||e.isSymbolicLink())continue;
   const p=path.join(dir,e.name);
   if(e.isFile()&&allowed.test(e.name))files.push(p);
   if(e.isDirectory()){
    if(depth>=5){partial=true;continue}
    try{await walk(p,depth+1)}catch(err){if(!['EACCES','EPERM','ENOENT'].includes(err.code))throw err;partial=true}
   }
  }
 }
 await walk(file,0);return {root:file,files:files.sort(),partial};
}
async function resolve({s,request,refs,signal,root,engine,storeBuild}){
 const {file,prompt}=request;
 if(s.teamConfig?.enabled||s.marketAgent&&!(s.marketAgent.ref?.id==='nexo/stem-columns'&&/\.dm4$/iu.test(file)))return {notice:'请在普通聊天中粘贴路径读取。当前团队或固定工具未获得此路径的权限。'};
 if(storeBuild)return {notice:'此安装版本需要系统文件选择器授权。请用「添加文件」选择该文件，或从当前聊天授权这个文件夹。未读取该位置。'};
 const {root:base,files:found,partial,single}=await inventory(file,signal);
 const files=request.names?found.filter(f=>request.names.includes(path.relative(base,f))):found;
 if(request.names&&files.length!==request.names.length)return {notice:'上次列出的文件已移动或不可见。未改用其他文件。请粘贴该目录的新地址，或重新列出文件。'};
 const relative=f=>path.relative(base,f);
 async function select(paths,cycling=false){
  if(single){
   const added=await require('../workflows/chat-capabilities.cjs').attach(s,root,paths);
   return {refs:[...added.map(x=>x.id),...refs],prompt,source:relative(paths[0]),cycling};
  }
  const {folderFile,folderEntry}=require('./agent-files.cjs'),inputs=[];
  for(const f of paths){await verify(f);inputs.push(await folderFile(f,signal));}
  const folder={name:path.basename(base),url:require('node:url').pathToFileURL(base).href,
   files:inputs.map(ref=>{const entry=folderEntry(ref);return {name:relative(entry.path),sha256:entry.sha256};})};
  return {inputs,folder,refs,prompt,source:folder.name,cycling};
 }
 const subset=re=>files.filter(f=>re.test(f));
 const sheets=subset(/\.xlsx$/i),images=subset(/\.(png|jpe?g)$/i),cells=subset(/\.ndax?$/i);
 const names=a=>a.slice(0,32).map(relative).join('\n')+(a.length>32?'\n其余 '+(a.length-32)+' 个未列出。':'');
 const list='本次只读检查 · '+path.basename(base)+' · '+files.length+' 个支持的文件\n';
 if(partial)return {notice:list+'部分目录无法读取或已达扫描上限。请指定数据子目录。\n'+names(sheets.length?sheets:files)};
 if(!files.length)return {notice:list+'未找到支持的普通数据文件，已跳过隐藏目录和链接。'};
 const listing=notice=>({notice,selection:cells.length===files.length&&cells.length<=32?cells.map(relative):undefined});
 if((!prompt&&!/\.xlsx$/i.test(file))||/只列|只看文件名|列出.*文件|有哪些文件|文件清单|不要画|不要绘/.test(prompt))return listing(list+names(files));
 const plotting=/绘制|重绘|画图|绘图|可视化|作图|复刻|出图|画出|plot|visuali[sz]e/i.test(prompt);
 const dm4=subset(/\.dm4$/iu);
 const microscopy=require('../workflows/stem-chat.cjs').intent(prompt);
 if(dm4.length&&(microscopy||/\.dm4$/iu.test(file))){
  if(!microscopy)return {notice:list+names(dm4)+'\n可直接说「识别原子列和取向」或「给原图做暖金染色」。'};
  if(s.agentPermission==='read_only')return {notice:list+'当前为只读模式，未导入或运行工具。'};
  const target=dm4.length===1?dm4:dm4.filter(item=>prompt.includes(relative(item)));
  if(target.length!==1||refs.length)return {notice:list+'请明确指定一个 DM4 文件，不混用其他附件。\n'+names(dm4)};
  await verify(target[0]);
  return select(target);
 }
 const charts=overview.request(prompt);
 const cycling=(!!charts&&cells.length>0||/新威|ndax?|循环|容量保持率/i.test(prompt))&&!/excel|表格/i.test(prompt);
 let candidates=cycling?cells:sheets;
 const specified=candidates.filter(f=>prompt.includes(path.basename(f)));
 if(specified.length)candidates=specified;
 if(!candidates.length)return {notice:list+names(files)};
 const batchReview=candidates.length>1&&!refs.length&&s.agentPermission==='workspace'&&
    /全部|所有|逐个|分别|每个/u.test(prompt)&&/分析|检查|质控|保持率|运行/u.test(prompt);
 if(cycling&&(charts||batchReview)){
  if(refs.length)return {notice:'已同时指定文件路径和其他附件。请只保留本次要绘制的数据源。'};
  if(s.agentPermission==='read_only')return {notice:list+'当前为只读模式，未导入或绘图。'};
  if(candidates.length>12)return listing(list+'请指定较小的子目录，每次最多 12 个文件。');
  for(const item of candidates)await verify(item);
  return select(candidates,true);
 }
 if(candidates.length!==1)return listing(list+'有多个候选文件，请在原指令中注明文件名或指定子目录。\n'+names(candidates));
 const selected=candidates[0];
 async function verify(f){
  signal?.throwIfAborted();
  if(!f.startsWith(base+path.sep)||await fs.realpath(f)!==f||!(await fs.lstat(f)).isFile())throw Error('文件位置发生变化，已停止。');
 }
 await verify(selected);
 const summary=list+relative(selected);
 if(!cycling){
  const preview=await engine({action:'workbook_preview',path:selected,sheet_names_only:true},signal);
  const table=summary+'\n'+preview.sheets.map(x=>x.name+' · '+(x.rows??'?')+' 行 × '+(x.columns??'?')+' 列').join('\n');
  if(!plotting||s.agentPermission==='read_only')return {notice:table+(plotting?'\n当前是只读模式，未创建图表。':'')};
  const known=images.filter(f=>path.dirname(f)===path.dirname(selected)&&batch.kind(path.basename(f)));
  const supplied=refs.map(id=>s.referenceStyleImages?.find(x=>x.referenceId===id));
  if(supplied.some(x=>!x))return {notice:table+'\n另有其他已选数据，未混合来源。请只引用用于此工作簿的参考图。'};
  const titles=supplied.length?supplied.map(x=>x.name):known.map(x=>path.basename(x));
  const kinds=titles.map(batch.kind);
  if(titles.length>8||kinds.includes(undefined)||new Set(kinds).size!==titles.length||
     !batch.accepts(prompt,[{kind:'workflow_file',filename:selected},...titles.map(title=>({kind:'image',title}))]))
   return {notice:table+'\n无法唯一确定要复刻的参考系列。请指定同目录的配套图，或单独选入对应的参考图片。未作图。'};
  if(!supplied.length)return select([selected,...known]);
 }else if(refs.length||s.agentPermission==='read_only'||!/分析|检查|质控|保持率|运行/.test(prompt)){
  return {notice:summary+'\n已定位文件。请明确要求执行新威循环质控，不混用其他已选文件。'};
 }
 return select([selected],cycling);
}
function traceRequest(input){
 const match=input.trim().match(/^(?:请|帮我|请帮我)?(?:溯源|追溯|查找源文件|trace)\s*[：:]?\s*([^\n\r]*)$/iu);
 if(!match)return null;
 const [out,dir,...rest]=match[1].split(/\s+在\s+/u);
 const parse=x=>{
  const parsed=address(x);
  if(!parsed||parsed.prompt)throw Error('请提供本机完整路径。');
  return parsed.file;
 };
 if(rest.length)throw Error('每次只检查一个来源位置。');
 return {file:parse(out),folder:dir?parse(dir):null};
}
module.exports={address,inventory,resolve,traceRequest};

