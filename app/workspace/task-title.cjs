'use strict';
// Synchronous and local so the sidebar can identify a job before the first model response.
const path=require('node:path');
const tidy=value=>String(value||'').replace(/\s+/g,' ').trim();
const short=(s,n)=>Array.from(s).length>n?Array.from(s).slice(0,n-1).join('')+'…':s;
function title(input,names=[]){
 const raw=tidy(input);
 const trace=/^(?:请|请帮我|帮我)?(?:溯源|追溯|查找源文件|trace\b)/i.test(raw);
 const local=raw.match(/(?:^|[\s'“"‘：])((?:\/Users\/|\/Volumes\/|file:\/\/\/|~\/)[^'“”"’]+?)(?=['”"’]|\s+(?:请|读|看|分析|查|绘|参考)|$)/u);
 const files=names.filter(Boolean).map(x=>path.basename(x));
 const label=files.find(f=>/\.(ndax?|csv|xlsx|dm4|tsv)$/i.test(f))||files[0]||(local?path.basename(local[1]):'');
 const text=tidy(raw.replace(local?.[1]||'','').replace(/^(?:请帮我|麻烦你|帮我|请你|我想让你|能不能帮我|请|你好[，, ]*)+/u,'')
  .replace(/^\/(?:研究问题|回忆|跟踪|记住)\s+/u,'').replace(/['“”"‘’。？！!，,]+$/gu,'').replace(/^['“”"‘’ ]+/u,''));
 let goal=text;
 if(trace)goal='文件溯源';
 else if(/口令|密码|密钥|token\s*[:=]|sk-[\w-]{10}/iu.test(raw))goal='本机任务';
 else if(/新威|ndax?|容量保持率/iu.test(raw+' '+label)&&/分析|质控|检查|保持率|循环|运行/u.test(text))
  goal=/保持率/u.test(text)&&/电压/.test(text)?'新威 · 电压容量曲线与保持率':/保持率/u.test(text)?'新威 · 放电容量保持率分析':/循环|质控/u.test(text)?'新威 · 循环数据质控':text;
 else if(/excel|工作簿|表格|\.xlsx/iu.test(raw+' '+label)&&/画|绘|复刻|可视化|作图|出图/u.test(raw))
  goal=(raw.includes('腐蚀')?'金属腐蚀 · ':'')+(/参考|风格|照着/u.test(raw)?'按参考图重绘 Excel':'Excel 数据可视化');
 else if(/(?:\/Users\/|\/Volumes\/|file:\/\/\/|~\/)/.test(goal)||!goal)goal='读取本地数据';
 else if(/^(?:\/|[a-zA-Z]:\\)/.test(goal))goal='本机任务';
 const suffix=label&&!goal.includes(label)?' · '+short(label,19):'';
 return short(goal,suffix?25:38)+suffix;
}
function assign(s,input,names){
 if(s.titleSource==='manual'||s.titleSource==='sample'||s.titleSource==='task'||s.messages?.some(m=>m.role==='user'))return;
 if(s.titleSet&&s.titleSource!=='fixed'&&s.titleSource!=='placeholder')return;
 const value=title(input,names);
 if(value){s.title=value;s.titleSet=true;s.titleSource='task';s.titleStatus='local';}
}
module.exports={title,assign};
