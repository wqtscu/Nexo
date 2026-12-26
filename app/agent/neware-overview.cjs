'use strict';

// Fixed local operations only. Paths never become agent roots. The existing
// import and render tools validate the selected copies, locks and permissions.
function request(text) {
 const intent=text.replace(/\s+/gu,' ');
 if(!/(?:画|绘|作图|可视化|出图|plot\b|draw\b|visuali[zs]e\b)/iu.test(intent) ||
    /不要|不需要|不用|只列|别画|禁止|不许|先不|暂不|如何|怎么|示例|例如|假如|解释|不必|无需|别绘|取消|能否|能不能|don't|do not|without|how to|example/iu.test(intent))return;
 const voltage=/电压\s*[-–—－_\/]?\s*(?:比)?容量|容量\s*[-–—－_\/]?\s*电压|充放电(?:曲线|图)|\b(?:gcd|voltage\s*[-–—/]?\s*capacity)\b/iu.test(intent);
 const retention=/容量保持率|循环保持率|保持率(?:曲线|图)|\b(?:capacity )?retention\b/iu.test(intent);
 if(!voltage&&!retention)return;
 // Do not silently substitute an overview for a different baseline, unit,
 // selection, or per-file layout. A connected model can handle those on attachments.
 if(/比容量|mAh\s*\/\s*g|第\s*[\d一二三四五六七八九十百]+[圈次个]|前\s*[\d一二三四五六七八九十百]+|基准|全部循环|所有圈|每一?圈|逐个|每个文件|单独绘|分别为|各自绘|库仑效率|倍率曲线|筛选|只用|只选|排除|除了|仅用|baseline|each file|per file|all cycles|first \d/iu.test(intent))return;
 return {voltage,retention};
}

function plan(files,requested) {
 const groups=new Map(),seen=new Set(),excluded=[];
 let unpaired=0;
 for(const {name,data} of files){
  const {id,context,meta}=data, paired=meta.neware?.paired_cycle_indices||[];
  if(seen.has(id)){excluded.push(name+' 与已有文件内容相同，合并显示');continue;}
  seen.add(id);
  const first=paired[0];
  const gcd=requested.voltage&&context.capabilities.includes('gcd');
  const cycling=requested.retention&&context.capabilities.includes('cycling')&&Number.isInteger(first);
  const cycle=first??context.cycles?.find(Number.isInteger);
  if(!cycling&&!(gcd&&Number.isInteger(cycle))){
   excluded.push(name+(context.phases?.every(p=>p==='rest')?' 只有静置记录':' 没有符合要求的循环'));
   continue;
  }
  const label=String(context.cells?.[0]||name).replace(/-\d{8}-/u,'-').replace(/\.ndax?$/iu,'').slice(0,48);
  unpaired+=meta.neware?.excluded_cycles?.length||0;
  const add=(type,index)=>{
   const key=type+'-'+index;
   if(!groups.has(key))groups.set(key,{type,index,inputs:[]});
   const inputs=groups.get(key).inputs;
   inputs.push({dataset_id:id,label:inputs.some(x=>x.label===label)?label+' ('+(inputs.length+1)+')':label});
  };
  if(gcd&&Number.isInteger(cycle))add('gcd',cycle);
  else if(requested.voltage)excluded.push(name+' 缺少恒流充放电段');
  if(cycling)add('cycling',first);
  else if(requested.retention)excluded.push(name+' 没有闭合的充放电循环，未计算保持率');
 }
 const plots=Array.from(groups.values(),({type,index,inputs})=>{
  const voltage=type==='gcd';
  const style={legend_labels:Object.fromEntries(inputs.map(x=>[x.dataset_id,x.label]))};
  if(inputs.length>3)Object.assign(style,{width_mm:165,height_mm:115,legend_font_pt:8,legend_columns:2,legend:'best',line_pt:1});
  return {figure_action:'new',dataset_id:inputs[0].dataset_id,layers:inputs,plot_type:type,capacity_unit:'mAh',cells:[],
   phases:['charge','discharge'],style,cycles:voltage?[index]:[],y_mode:voltage?'capacity':'retention',reference_cycle:index,
   figure_title:voltage?'电压–容量曲线 · 第'+index+'圈':'放电容量保持率 · 基准第'+index+'圈'};
 });
 return {plots,excluded,unpaired};
}

async function run({files,requested,invoke,dataset,progress,signal,settings}){
 const imported=[],failures=[];
 const check=result=>{
  signal.throwIfAborted();
  if(result?.superseded)throw Object.assign(Error('收到补充指令，已暂停本地绘图。请核对新的要求后重试。'),{superseded:true});
 };
 for(const [i,file] of files.entries()){
  signal.throwIfAborted();
  progress('正在读取新威数据 '+(i+1)+'/'+files.length);
  try{
   const r=await invoke('import_file',{rootId:file.id,path:file.name});
   check(r);
   imported.push({name:file.name,data:dataset(r.dataset_id)});
  }catch(error){
   signal.throwIfAborted();
   if(error.agentFatal||error.code==='AGENT_PERMISSION_DENIED'||error.superseded)throw error;
   failures.push(file.name+' 读取失败，'+error.message);
  }
 }
 const {plots,excluded,unpaired}=plan(imported,requested);
 // The suggested many-series layout is only a fallback. Keep the user's
 // updated style for each plot family; never carry over sample labels.
 for(const plot of plots){
  const memory=settings?.plotStyleMemory?.find(x=>x.kind===plot.plot_type);
  if(memory||settings?.styleReferences?.some(x=>x.kind===plot.plot_type))
   plot.style={legend_labels:plot.style.legend_labels};
 }
 const figures=[];
 for(let i=0;i<plots.length;i+=12){
  const batch=plots.slice(i,i+12);
  progress('正在绘制'+batch.map(p=>p.figure_title.split(' · ')[0]).join('和'));
  const result=await invoke('plot_batch',{plots:batch});
  check(result);
  if(!result.complete||result.figures?.length!==batch.length)throw Error('尚未确认全部图表，已保留导入的数据。');
  figures.push(...result.figures.map(({figureId,artifactId})=>({figureId,artifactId})));
 }
 const has=type=>plots.some(x=>x.plot_type===type);
 const complete=!failures.length&&(!requested.voltage||has('gcd'))&&(!requested.retention||has('cycling'));
 const lines=['已读取 '+imported.length+'/'+files.length+' 个新威文件。'+(plots.length?plots.map(x=>x.figure_title+'（'+x.layers.length+' 份数据）').join('，')+'。':'没有符合要求的可绘制数据。')];
 if(has('cycling'))lines.push('保持率按各文件当圈放电容量除以首个完整配对循环的放电容量计算，基准为 100%。'+(unpaired?'共排除 '+unpaired+' 个不完整或未配对循环。':''));
 if(has('cycling')&&imported.some(x=>x.data.meta.rate_cycles?.length))lines.push('部分记录的电流发生变化，保持率变化不能单独归因于衰减。');
 if(excluded.length||failures.length)lines.push([...excluded,...failures].join('\n'));
 return {complete,text:lines.join('\n'),figures,excluded,failures};
}
module.exports={request,plan,run};
