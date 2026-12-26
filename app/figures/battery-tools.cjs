'use strict';
const catalog=require('../../resources/toolpacks/battery/catalog.json');
function schema(tool){const item=catalog.tools.find(x=>x.id===tool);if(!item)throw Error('未知电池工具');return {...item,packVersion:catalog.version,notice:'Parameter columns and units must be verified from the actual data. Missing mass, wavelength and image calibration must remain blank. No network or model calls during computation.'};}
async function analyze({session,args,dataset,lab,signal}){
 const project=session.researchProjectId||session.experimentContext?.projectId||session.labRecords?.project_id;
 if(!project)throw Error('请从实验记录发起分析，使结果保存到对应实验项目');
 if(!session.datasetEntries?.some(x=>x.id===args.datasetId)||session.nativeAllowedDatasets?.length&&!session.nativeAllowedDatasets.includes(args.datasetId))throw Error('数据不属于当前聊天或超出引用范围');
 schema(args.tool);signal?.throwIfAborted();const input=dataset(args.datasetId);
 const r=await lab({project_id:project,tool:args.tool,path:input.path,options:args.options},signal);
 return {recordId:r.record.id,projectId:project,title:r.record.payload.name,report:r.report,complete:true,location:'实验记录：结果记录包含原始文件、图像、计算表与参数报告。',notice:'Computed analysis only, not proof of experiment execution or mechanism.'};
}
module.exports={schema,analyze};
