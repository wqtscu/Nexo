'use strict';

function blocksProcessingProposal(instruction, scopedAnalysis){
 const text=String(instruction||'').normalize('NFKC');
 if(/只读|只(?:看|核对|读取|计算)\s*(?:原文|原始)|(?:不要|不用|无需|别)(?:做|加|提出|建议|推荐|运行)?(?:任何|额外|其他)?\s*(?:数据处理|衍生处理|处理方案|处理建议|处理计划)|\b(?:read.only|no extra processing)\b/iu.test(text))return true;
 if(!scopedAnalysis)return false;
 const processing=/(?:还有什么|还能怎么|能否推荐|可以试|想试|推荐|建议|尝试|进一步|下一步|接下来)[^。！？；;\n]{0,20}(?:数据处理|预处理|降噪|去噪|滤波|平滑|归一|去基线|异常值|离群点|建模|探索性分析)|\b(?:suggest|recommend|try|explore)\b.{0,32}\b(?:preprocessing|smoothing|denoising|normalization|outliers|exploratory analysis)\b/iu.test(text);
 return !processing;
}

function checksBeforePlanning(instruction){
 const text=String(instruction||'').normalize('NFKC');
 const before=/(?:写|拟|做|准备|设计|起草)(?:实验)?(?:方案|计划|草案)(?:之|以)?前|\bbefore\s+(?:I\s+)?(?:write|draft|design|prepare)\b.{0,20}\b(?:plan|protocol|proposal)\b/iu;
 if(!before.test(text)||!/确认|核对|查|记录|有没有|是否|\b(?:check|verify|recorded|confirm)\b/iu.test(text))return false;
 return !text.split(/[，,。！？!?；;\n]+/u).some(clause=>!before.test(clause)&&
  /(?:请|帮我|接着|然后|顺便|再).{0,12}(?:写|拟|做|准备|设计|生成|给).{0,12}(?:方案|计划|草案)|\b(?:then|also)\b.{0,20}\b(?:write|draft|prepare)\b.{0,20}\b(?:plan|protocol|proposal)\b/iu.test(clause));
}

module.exports={blocksProcessingProposal,checksBeforePlanning};
