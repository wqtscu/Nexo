'use strict';
const fs=require('node:fs/promises');
const {randomUUID:uuid}=require('node:crypto');
const {sha256File}=require('./storage.cjs');
const path=require('node:path');
const {collectImportFiles,supportsDataFile,extensions}=require('./import-selection.cjs');
const {readImage}=require('../figures/reference-style.cjs');
const materialsSkill=require('../figures/materials-skill.cjs');
const {RESEARCH_TYPES}=require('../figures/plot-actions.cjs');
const {matchingSheet}=require('./data-memory.cjs');

function install({handlers,engine,dialog,activeCalls,current,getRoot,datasets,dataset,loadDataset,attachDataset,
  render,saveSessions,publicSession,publicDataset,progress,referenceRuntime,dataMemory,files}){
 const imports=new Map();
async function sourcePreview(file, signal) {
    try {
        return await engine({action: 'preview', path: file, detect_header:true}, signal);
    } catch (error) {
        const needsVisualReference = [
            '定量分析需灰度原始图', '透明图像不能直接用于强度测量', '万像素安全上限',
        ].some(reason => error.message.includes(reason));
        if (!/\.(png|jpe?g)$/i.test(file) || !needsVisualReference) throw error;
        const {width, height} = await readImage(file);
        return {
            kind: 'visual_reference', fields: [], rows: 0, preview: [], sheets: [],
            image_info: {width, height}, profile: {columns: []},
        };
    }
}

async function importVisualReference(s,file,budget,sourceName){
 const image=await readImage(file),source=sourceName||path.basename(file),reused=(s.referenceStyleImages||[]).some(r=>r.sha256===image.sha256&&r.source===source);
 if(!reused)budget?.beforeNew();const r=await referenceRuntime.importImage(s,{path:file,source});if(!reused)budget?.onNew();
 const warning='仅作视觉参考；未转换为灰度强度、显微测量或科学数据';
 return {dataset_id:r.referenceId,dataset:{id:r.referenceId,title:r.name,rows:0,sha256:r.sha256,meta:{warnings:[warning]},context:{kind:'image',capabilities:['reference_style'],columns:[],image_info:{width:r.width,height:r.height}}},reused,visualReference:true};
}
async function stageFiles(files) {
    const items = [], ignored = [];
    for (const file of files) {
        try {
            if ((await fs.stat(file)).size > 100 * 1024 * 1024) throw Error('超过 100 MB');
            if (path.extname(file).toLowerCase() === '.xlsx') {
                const remembered=await dataMemory.workbook(file);
                const sheets=remembered?.sheets ?? (await engine({action:'workbook_preview',path:file,sheet_names_only:true}))
                    .sheets.map(entry=>entry.name);
                for(const sheet of sheets){
                    try{
                        const rule=remembered ? matchingSheet(remembered,sheet) : null;
                        const info=rule?{kind:'table',sheet}:await engine({action:'preview',path:file,sheet});
                        const token=uuid();
                        imports.set(token,{file,sheet,kind:info.kind,importOptions:rule,dataMemoryId:rule?.id});
                        items.push({...info,token,name:path.basename(file)+' · '+sheet});
                    }catch(error){ignored.push(path.basename(file)+' · '+sheet+'：'+error.message+'。可在数据库导入时预览并选择数据区域。');}
                }
                continue;
            }
            const first = await sourcePreview(file);
            const sheets = first.sheets?.length ? first.sheets : [null];
            const canonical = sheets[0] === null && /\.(csv|tsv)$/i.test(file)
                && await fs.access(file.replace(/\.[^.]+$/, '.metadata.json')).then(() => true, () => false);
            for (const sheet of sheets) {
                const info = sheet && sheet !== first.sheet ? await engine({action: 'preview', path: file, sheet}) : first;
                const token = uuid();
                imports.set(token, {file, sheet, canonical, kind: info.kind, profile: info.profile});
                items.push({...info, token, canonical, name: path.basename(file) + (sheet ? ' · ' + sheet : '')});
            }
        } catch (error) {
            ignored.push(path.basename(file) + '：' + error.message);
        }
    }
    return {items, ignored};
}

 Object.assign(handlers,{
 droppedFiles:async files=>{if(!Array.isArray(files)||files.length>50||files.some(f=>typeof f!=='string'||!path.isAbsolute(f)||!supportsDataFile(f)))throw Error('请拖入最多 50 个 CSV、Excel、新威 NDA/NDAX、XRD 文本或灰度图像文件');return stageFiles(files)},
 chooseCsv:async()=>{const result=await dialog({properties:['openFile'],filters:[{name:'科研数据 / XRD / 显微图',extensions}]});if(result.canceled)return null;return stageFiles(result.filePaths)},
 chooseFolder:async()=>{const r=await dialog({properties:['openDirectory']});if(r.canceled)return null;const selection=await collectImportFiles(r.filePaths);const result=await stageFiles(selection.paths);result.ignored.push(...selection.warnings);if(selection.skipped)result.ignored.push('已跳过 '+selection.skipped+' 个不支持的文件或链接');return result},
 autoImport:async({id,token,append=false})=>{const root=getRoot();const s=current(id),entry=imports.get(token);if(!entry)throw new Error('读取选择已过期，请重新选择');if(activeCalls.has(id))throw new Error('上一项正在处理中');const controller=new AbortController();activeCalls.set(id,controller);let target,value;const previous=structuredClone(s);
  try{if(entry.kind==='visual_reference'){const r=await importVisualReference(s,entry.file);return {session:publicSession(s),capabilities:['reference_style'],warnings:r.dataset.meta.warnings,referenceId:r.dataset_id,templateFilled:false,appended:false};}
   if(materialsSkill.TYPES.includes(entry.kind)){target=path.join(root,'datasets',uuid());value=await engine({action:'material_import',path:entry.file,target},controller.signal);value.id=uuid();datasets.set(value.id,value)}else if(entry.canonical){target=path.join(root,'datasets',uuid());await fs.mkdir(target,{recursive:true,mode:0o700});const copy=path.join(target,'data.csv');await fs.copyFile(entry.file,copy);await fs.copyFile(entry.file.replace(/\.[^.]+$/,'.metadata.json'),path.join(target,'data.metadata.json'));value=await loadDataset(copy);}
   else{target=path.join(root,'datasets',uuid());const {id,state,...options}=entry.importOptions||{};value=await engine({action:'table_import',path:entry.file,sheet:entry.sheet,target,...options},controller.signal);value.id=uuid();if(entry.dataMemoryId)value.dataMemoryId=entry.dataMemoryId;datasets.set(value.id,value)}
   if(controller.signal.aborted)throw new Error('已停止自动识别');value.sourceFilename=path.basename(entry.file);
   value.origin={name:value.sourceFilename,sha256:await sha256File(entry.file,controller.signal),sheet:entry.sheet,range:entry.importOptions?.cell_range};attachDataset(s,value);let overlayError=null,templateFilled=false;
   if(!s.artifact)s.config={...s.config,plot_type:value.context.capabilities.includes(s.config.plot_type)?s.config.plot_type:value.context.capabilities[0],rate_axis:value.context.has_rate_definition?'C':'A',y_mode:'capacity',cycles:[],cells:[],phases:value.context.phases?.length===1&&value.context.phases[0]==='rest'?['rest']:['charge','discharge']};
   else if(s.templateSample&&value.context.kind!=='table'){
    if(value.context.capabilities.includes(s.config.plot_type)){
     try{const filled=await engine({action:'fill_template',path:value.path,metadata:value.metadata,config:s.config});s.datasetId=value.id;s.datasetPath=value.path;s.metadataPath=value.metadata;s.config=filled;s.templateSample=null;await render(s,{},'新数据填入所选图幅模板；图框、字号、线宽及视觉版式保留，数据单位/标签和坐标范围重新绑定');templateFilled=true;}
     catch(e){s.datasetId=previous.datasetId;s.datasetPath=previous.datasetPath;s.metadataPath=previous.metadataPath;s.config=previous.config;s.templateSample=previous.templateSample;overlayError='数据已导入，但不能填入此模板：'+e.message+'。公开样例图已保留，可继续聊天用新数据生成其他图。'}
    }else overlayError='数据已导入，但缺少当前模板图型所需字段，公开样例图已保留。继续聊天时 AI 会匹配可用图型。';
   }
   else if(append&&(!RESEARCH_TYPES.includes(s.config.plot_type)||s.config.mapping?.y?.length)){const layers=s.config.layers?.length?s.config.layers:[{dataset_id:s.datasetId,label:dataset(s.datasetId).title}];try{await render(s,{layers:[...layers,{dataset_id:value.id,label:value.title}]},'导入并叠加新数据；各来源独立确定性计算')}catch(e){overlayError='数据已导入，但无法叠加到当前图：'+e.message+'。当前图已保留，可继续聊天指定其他图型。'}}
   await saveSessions();return {session:publicSession(s),capabilities:value.context.capabilities,warnings:[...(value.dataMemoryId?['已复用「'+entry.sheet+'」的读取方式']:[]),...(value.meta.warnings||[]),...(overlayError?[overlayError]:[])],templateFilled,appended:!templateFilled&&append&&!overlayError&&!!previous.artifact};
  }catch(e){Object.assign(s,previous);if(target)await fs.rm(target,{recursive:true,force:true});if(value)datasets.delete(value.id);throw new Error('这份数据暂时不能自动绘图：'+e.message)}finally{imports.delete(token);activeCalls.delete(id)}
 },
 });
handlers.prepareImportPaths=async({paths})=>collectImportFiles(paths);
async function finishImport(id,staged){const warnings=[...staged.ignored];let imported=0;for(const entry of staged.items){try{const result=await handlers.autoImport({id,token:entry.token});warnings.push(...(result.warnings||[]));imported++;}catch(e){warnings.push(entry.name+'：'+e.message)}finally{imports.delete(entry.token)}}return {session:publicSession(current(id)),warnings,imported,failed:staged.ignored.length+staged.items.length-imported};}
handlers.importPaths=async({id,paths})=>finishImport(id,await handlers.droppedFiles(paths));
handlers.importFolder=async({id})=>{const staged=await handlers.chooseFolder();if(!staged)return {session:publicSession(current(id)),warnings:[],cancelled:true};return finishImport(id,staged)};
async function importAgentFile(s,a,controller,budget,roots=s.agentFolders||[]){
 const root=getRoot();
   if(s.nativeAllowedDatasets?.length)throw Error('本次已用 @ 限定数据范围，请在不限定数据的下一条指令中导入');
 return files.useForAgent(roots,async resolve=>{
   const file=await resolve(a.rootId,a.path);
   if(!supportsDataFile(file))throw Error('此文件仅可读取，不能单独导入绘图');
   if(a.purpose==='reference'){if(!/\.(png|jpe?g)$/i.test(file))throw Error('视觉参考需为 PNG 或 JPEG');return importVisualReference(s,file,budget);}
   if(/\.(csv|tsv)$/i.test(file)){
    const last=s.messages?.findLast(m=>m.role==='user'&&m.kind!=='agent_supplement');
    a=delimitedOptions(a,last?.text||'');
   }
   let dataMemoryId;
   if(/\.xlsx$/i.test(file)&&!a.headerRow&&!a.cellRange&&!a.layout&&!a.headerMode){
    const result=await dataMemory.workbook(file,controller.signal);
    const sheet=a.sheet||(result?.sheets.length===1?result.sheets[0]:null);
    const rule=matchingSheet(result,sheet);
    if(rule){
     dataMemoryId=rule.id;
     a={...a,sheet,cellRange:rule.cell_range,layout:rule.layout,headerMode:rule.header_mode};
    }
   }
   const sha256=await sha256File(file,controller.signal);let meta;
   if(/\.(csv|tsv)$/i.test(file)&&!a.headerMode){
    const previous=(s.datasetEntries||[]).map(e=>datasets.get(e.id)).findLast(d=>d?.origin?.sha256===sha256&&d.origin.headerMode);
    if(previous)a={...a,headerMode:previous.origin.headerMode};
    else {
     const ids=new Set((s.workflowAttachments||[]).filter(x=>x.sha256===sha256).map(x=>x.id));
     const prior=s.messages.findLast(m=>m.role==='user'&&m.workflowFiles?.some(f=>ids.has(f.id))&&delimitedOptions(a,m.text||'').headerMode);
     if(prior)a=delimitedOptions(a,prior.text);
    }
   }
   if(/\.(csv|tsv)$/i.test(file)){try{meta=await resolve(a.rootId,a.path.replace(/\.[^.]+$/,'.metadata.json'))}catch(e){if(e.code!=='ENOENT')throw e}}
   let inspected;
   if(!meta&&!a.headerMode&&/\.(csv|tsv)$/i.test(file)){
    inspected=await sourcePreview(file,controller.signal);
    if(inspected.headerReview){
     if(inspected.headerReview.sha256!==sha256)throw Error('预览后文件已变化，请重新读取');
     a={...a,headerMode:inspected.headerReview.mode};
    }
   }
   const signature=JSON.stringify([sha256,a.sheet||null,a.headerRow||null,a.cellRange||null,a.layout||'table',a.headerMode||'labels',meta?await sha256File(meta,controller.signal):null]);
   const reused=(s.datasetEntries||[]).map(e=>datasets.get(e.id)).find(d=>d&&(d.importSignature===signature||(/\.nda[x]?$/i.test(file)&&!a.sheet&&!a.headerRow&&!a.cellRange&&(!a.layout||a.layout==='table')&&d.meta?.original_sha256===sha256)));
   if(reused&&!reused.origin){
    reused.origin={name:path.basename(file),sha256,sheet:a.sheet,range:a.cellRange};
    const entry=s.datasetEntries.find(e=>e.id===reused.id);
    if(entry?.cached)entry.cached.origin=reused.origin;
   }
   if(reused)return {dataset_id:reused.id,dataset:publicDataset(reused),reused:true};
   const preview=inspected||(a.headerMode||/\.(xlsx|ndax?)$/i.test(file)?{kind:'table'}:await sourcePreview(file,controller.signal));if(preview.kind==='visual_reference')return importVisualReference(s,file,budget);
   budget?.beforeNew();const target=path.join(root,'datasets',uuid());let value;
   try{if(materialsSkill.TYPES.includes(preview.kind))value=await engine({action:'material_import',path:file,target},controller.signal);
    else {if(meta&&a.headerMode!=="none"){await fs.mkdir(target,{recursive:true,mode:0o700});const copy=path.join(target,'data.csv');await fs.copyFile(file,copy);await fs.copyFile(meta,path.join(target,'data.metadata.json'));value=await engine({action:'inspect',path:copy},controller.signal)}else value=await engine({action:'table_import',path:file,target,sheet:a.sheet,header_row:a.headerRow,cell_range:a.cellRange,layout:a.layout,header_mode:a.headerMode},controller.signal)}
    controller.signal.throwIfAborted();value.id=uuid();value.importSignature=signature;value.origin={name:path.basename(file),sha256,sheet:a.sheet,range:a.cellRange};if(a.headerMode) value.origin.headerMode=a.headerMode;if(inspected?.headerReview)value.origin.headerDecision=inspected.headerReview.reason;if(dataMemoryId)value.dataMemoryId=dataMemoryId;datasets.set(value.id,value);attachDataset(s,value);await saveSessions();budget?.onNew();return {dataset_id:value.id,dataset:publicDataset(value),next:'Use this dataset_id for plot.patch.dataset_id and inspect_data.datasetId. Fields are already included; no additional statistical query is needed just to draw.'};
   }catch(e){await fs.rm(target,{recursive:true,force:true});throw e}
 });
}
async function importWorkflowTable(s, value, ref, controller, budget, projection) {
 const supported=require('../workflows/artifact-edits.cjs').tableResult(ref);
 if(s.nativeAllowedDatasets?.length)throw Error('本轮已限定至指定数据，请另发一条指令导入工具结果');
 if(projection){
  if(ref.filename)throw Error('已有 CSV 或 TSV 时可直接导入，投影仅用于结构化数值输出');
  value=require('../workflows/table-projection.cjs').projectTable(value,projection);
 }else if(!supported||!value||typeof value.name!=='string'||path.basename(value.name)!==value.name||value.name!==ref.filename){
  throw Error('请选择 CSV 或 TSV 输出，或用 projection 指明结构化数值列');
 }
 const bytes=Buffer.from(value.base64,'base64');
 const signature='workflow-table:'+(projection?ref.id+':':'')+require('../workflows/contract.cjs').sha256(bytes);
 const reused=(s.datasetEntries||[]).map(entry=>datasets.get(entry.id)).find(row=>row?.importSignature===signature);
 if(reused)return {dataset_id:reused.id,dataset:publicDataset(reused),reused:true};
 budget?.beforeNew();
 const folder=path.join(getRoot(),'datasets'),target=path.join(folder,uuid());
 await fs.mkdir(folder,{recursive:true,mode:0o700});
 const staging=await fs.mkdtemp(path.join(folder,'.workflow-table-'));
 const previous={datasetEntries:s.datasetEntries?.slice(),datasetId:s.datasetId,
     datasetPath:s.datasetPath,metadataPath:s.metadataPath};
 let datasetId;
 try{
  const file=path.join(staging,value.name);
  await fs.writeFile(file,bytes,{flag:'wx',mode:0o600});
  const data=await engine({action:'table_import',path:file,target},controller.signal);
  controller.signal.throwIfAborted();
  data.id=datasetId=uuid();data.importSignature=signature;data.sourceFilename=value.name;
  data.workflowSource={referenceId:ref.id,messageId:ref.messageId,port:ref.port,...(projection?{projection}:{})};
  datasets.set(datasetId,data);
  attachDataset(s,data);
  await saveSessions();budget?.onNew();
  return {dataset_id:datasetId,dataset:publicDataset(data),next:'Use this dataset_id and actual column names to plot or analyze.'};
 }catch(error){
  if(datasetId){datasets.delete(datasetId);Object.assign(s,previous);}
  await fs.rm(target,{recursive:true,force:true});throw error;
 }finally{await fs.rm(staging,{recursive:true,force:true});}
}
async function importAgentFiles(s,a,controller,budget,roots=s.agentFolders||[]){
 require('../agent/agent-tools.cjs').validateTool('import_files',a);
 if(s.nativeAllowedDatasets?.length)throw Error('本次已用 @ 限定数据范围，不能导入其他文件');
 const seen=new Set();
 // Validate authorization for the whole batch before copying any source.
 for(const item of a.files){controller.signal.throwIfAborted();const key=JSON.stringify(item);if(seen.has(key))throw Error('批次包含重复文件');seen.add(key);await files.check(roots,a.rootId,item.path);}
 const results=[];
 for(const [index,item] of a.files.entries()){
  controller.signal.throwIfAborted();progress(s.id,'import',`正在导入 ${index+1}/${a.files.length} · ${item.path}`);
  try{const r=await importAgentFile(s,{...item,rootId:a.rootId},controller,budget,roots);results.push({path:item.path,status:'imported',reused:!!r.reused,dataset:require('../agent/agent-batch.cjs').compactDataset(r.dataset)});}
  catch(error){controller.signal.throwIfAborted();results.push({path:item.path,status:'failed',error:error.message});}
 }
 return {complete:results.every(r=>r.status==='imported'),requested:a.files.length,imported:results.filter(r=>r.status==='imported').length,results,next:'Account for every source. Use each returned dataset.id. Exclude incompatible files explicitly. Use native gcd/cycling and plot_batch with composition for a combined battery figure.'};
}
 return {importAgentFile,importAgentFiles,importVisualReference,importWorkflowTable};
}

// Intent is scoped to one source. An omitted mode on a follow-up inherits that source only.
function delimitedOptions(args,text){
 const a={...args},name=path.basename(a.path);
 const named=text.match(/[^，。；\s'"“”/]+\.(?:csv|tsv)\b/ig)||[];
 const scoped=!named.length||named.some(x=>x.toLowerCase().endsWith(name.toLowerCase()));
 if(scoped&&/(?:无|没有|不含|不带|非)\s*(?:列名|表头)|首行(?:是|为)数据|header\s*=\s*none|headerless|without (?:a )?header/i.test(text))a.headerMode='none';
 else if(scoped&&/(?:首行|第一行)(?:是|为|作为)(?:表头|列名)|(?:有表头|含表头)|\bwith (?:a )?header\b/i.test(text))a.headerMode='labels';
 if(a.headerMode==='column_letters')a.headerMode='none';
 return a;
}
module.exports={install,delimitedOptions};
