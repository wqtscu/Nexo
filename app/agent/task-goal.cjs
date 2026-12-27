'use strict';
// Only demand receipts for concrete deliverables. Conversation, explanations and
// scientific interpretation still use the domain validators in chat-runtime.
const chart=/画(?:出|好|个|一)?图|(?:绘制|生成|做|制作|画出?|绘|作出?)\s*(?:[一二两三四五六七八九十\d]+[幅张个])?[^，。？！；\n]{0,18}(?:曲线|散点|柱状|热图|直方图|性能图|谱图|折线|图表|图(?!片|例|中|里|型|样|上|的))|\b(?:plot|draw|make|create|generate)\s+.{0,24}(?:charts?|plots?|figures?|curves?)\b/iu;
const panel=/(?:合成|组合成|拼成|拼接|排成|合并成|做|生成|组成).{0,9}(?:组图|一张图|大图|多面板)|\b(?:compose|combine|assemble).{0,20}(?:panels?|figures?)\b/iu;
const explanation=/如何|怎么|怎样|能否|能不能|为什么|讲解|解释一下|教我|教程|举例|例如|假如|如果|只(?:需|要)?(?:说|给方案|讨论)|\b(?:how to|how do|explain|example|what if)\b/iu;
const skip=/(?:别|不要|不必|无需|不用|禁止|先不|取消|停止|暂不|无需再|不再|不需要)|\b(?:do not|don't|skip|cancel|without)\b/iu;
const names={chart:'单图',panel:'组图',analysis:'本次计算',run:'工具运行'};
const numerals={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
// Only treat an unqualified instruction as a ban on all tools.
function forbidsTools(text){
 return /(?:^|[：:。！？；，,;\n])\s*(?:(?:请|本次|本轮|这次|全程|先|暂){0,3}\s*(?:不(?:要|必|用|可|得|许|需要|允许)?|禁止|勿|别|无需)\s*(?:再)?(?:调用|使用|执行|运行|动用)\s*(?:任何|任意|所有)?工具|(?:please\s+)?(?:(?:do not|don['’]t|never)\s+(?:call|use|run|invoke)\s+(?:any\s+)?tools|no tools|without (?:using )?(?:any )?tools))\s*(?=$|[。！；，,;.!?\n])/iu.test(text);
}
function requirements(text,targets={}) {
 if(forbidsTools(text)){
  for(const key of Object.keys(targets))delete targets[key];
  return targets;
 }
 for(const part of text.split(/[。！？；，,;\n]|然后|再把|接着/u)){
  if(explanation.test(part))continue;
  const set=(item,n=1)=>{if(skip.test(part)||/不(?:调用|执行|运行|试跑|计算|绘制|画)/u.test(part))delete targets[item];else targets[item]=n;};
  if(panel.test(part))set('panel');
  else if(chart.test(part)&&!/参考图|示意图|流程图|结构图|截图|代码|脚本|原理|风格|样式/u.test(part)){
   const count=part.match(/(?:画|绘制|生成|制作|做|绘|draw|make|plot|create)(?:出)?\s*(\d{1,2}|[一二两三四五六七八九十])(?:张|幅|\s+(?:plots?|charts?|figures?))/iu)?.[1];
   set('chart',Number(count)||numerals[count]||1);
  }
  if(/(?:计算|算出|统计出).{0,15}(?:平均值|均值|标准差|中位数|分位数)|\bcalculate (?:the )?(?:mean|median|standard deviation)\b/iu.test(part)&&!/公式|方法|流程|工具|软件/u.test(part))set('analysis');
  if(/(?:运行|执行|调用|试跑)(?:已安装的?|这个|该|上次的?|当前|本地的?)?工具(?:[。！\s]|$)|\brun (?:this|the) installed tool\b/iu.test(part))set('run');
 }
 return targets;
}
function create(text,prior=[],enabled=true){
 const targets=enabled?requirements(text):{}, charts=new Set(), done=new Set();
 function observe(tool,result){
  if(!result||result.error||result.complete===false||result.status==='failed')return;
  const composite=tool==='compose'||result.presentation?.plot_type==='composition';
  if((composite&&result.artifactId)||result.composition?.figureId||(tool==='plot_battery_files'&&result.plotted>1&&result.artifactId))done.add('panel');
  if(!composite&&['plot','run_plot_code','plot_batch','plot_battery_files'].includes(tool)){
   const rows=result.figures?.length?result.figures:[result];
   for(const row of rows)if(row.figureId&&row.artifactId)charts.add(row.figureId);
  }
  if(tool==='run_installed_agent'&&result.receipt)done.add('run');
  if(['analyze_data','run_battery_analysis','run_plot_code','run_installed_agent'].includes(tool)&&!result.query_catalog&&!result.omitted&&Object.keys(result).length)done.add('analysis');
 }
 for(const step of prior)if(!step.failed)observe(step.tool,step.result);
 function snapshot(){
  const requested=Object.keys(targets);
  if(!requested.length)return;
  const missing=requested.filter(k=>k==='chart'?charts.size<targets.chart:!done.has(k));
  return {targets:{...targets},figures:charts.size,pending:missing.map(k=>names[k]+(k==='chart'?' '+charts.size+'/'+targets.chart:''))};
 }
 function validate(answer){
  const missing=snapshot()?.pending;
  if(!missing?.length||/(?:缺少|无法|没有可用|不支持|未授权|请(?:提供|补充|选择|上传|确认|指定)|\b(?:cannot|missing|please (?:provide|select|specify))\b)/iu.test(answer))return null;
  return {message:'尚缺可核验的结果（'+missing.join('、')+'）。请继续完成尚缺的部分，保留已有成果。仅当缺少输入或权限时说明阻碍。',requireComplete:true};
 }
 function permitsTableResult(){
  return Object.keys(targets).every(k=>k==='analysis');
 }
 return {snapshot,observe,validate,permitsTableResult,revise(update){if(enabled)requirements(update,targets);}};
}
module.exports={create,requirements,forbidsTools};
