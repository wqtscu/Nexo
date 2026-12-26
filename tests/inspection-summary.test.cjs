const test=require('node:test'),assert=require('node:assert/strict');
const {interpretationView,methodsView}=require('../app/analysis/inspection-summary.cjs');
const visible=v=>[v.title,v.subtitle,...v.badges.flatMap(b=>[b.label,b.value]),...v.sections.flatMap(s=>[s.title,s.text,...(s.rows||[]).flatMap(r=>[r.label,r.value]),...(s.table?.rows||[]).flat()]),...v.notes].filter(Boolean).join('\n');
test('source records, missingness and bounded descriptive values remain distinct',()=>{
 const result=interpretationView({available:true,source_count:2,sources:[{title:'A',steps:[{method:'descriptive_summary',used_rows:3,missing_rows:1,fields:[{column:'voltage_V',n:3,mean:3.7,min:3.2,max:4.2}],groups:[{values:['cell 1'],n:3}]}]},{title:'B',steps:[{method:'descriptive_summary',used_rows:8,fields:[{column:'voltage_V',n:8,mean:4,min:3,max:5}]}]}],path:'/private/secret',code:'import os'});
 assert.equal(result.sections.find(s=>s.title==='A').rows[0].value,'3');assert.equal(result.sections.find(s=>s.title==='B').rows[0].value,'8');
 assert.deepEqual(result.sections[0].table.rows[0],['voltage_V','3','3.7','3.2 – 4.2']);assert(!visible(result).includes('/private/'));assert(!visible(result).includes('import os'));assert(result.sections.find(s=>s.title==='cell 1').collapsed);
});
test('battery coordinates retain axis units and do not become independent sample statistics',()=>{
 const out=interpretationView({available:true,plot_type:'gcd',sources:[{title:'Battery',steps:[{method:'plotted_coordinate_summary',used_rows:80,groups:[{values:['discharge'],n:80,y_label:'Voltage (V)',fields:[{column:'y',n:80,mean:3.6,min:2.5,max:4.2,first:4.2,last:2.5}]}]}]}]});
 assert(visible(out).includes('绘图坐标数'));assert(visible(out).includes('Voltage (V)'));assert(visible(out).includes('4.2 → 2.5'));assert(out.notes.some(n=>n.includes('不是独立')));assert(!visible(out).includes('标准差'));
});
test('estimate counts, undefined values and truncation are presented without invented certainty',()=>{
 const out=interpretationView({available:true,sources_truncated:true,sources:[{steps:[{method:'descriptive_summary',n_scope:'supplied_estimate_rows_not_underlying_sample_size',used_rows:3,fields_truncated:true,fields:[{column:'estimate',n:3,mean:null,min:NaN,max:Infinity}]}]}]});
 assert(visible(out).includes('估计值条目'));assert(out.notes.some(x=>x.includes('不是底层样本量')));assert(out.notes.some(x=>x.includes('部分来源')));assert.deepEqual(out.sections[0].table.rows[0],['estimate','3','—','— – —']);
});
test('unavailable summaries do not expose raw structure or imply measured results',()=>{
 const out=interpretationView({available:false,sources:[{steps:[{mean:123}]}],limitations:['No verified measurements.'],config:{},code:'secret'});
 assert.equal(out.badges.length,0);assert(!visible(out).includes('123'));assert.equal(out.suggestions.length,0);
});
test('methods use executed steps and only relevant battery declarations, not source code or credentials',()=>{
 const out=methodsView({versionNumber:2,config:{plot_type:'gcd',style:{font_family:'Arial',width_mm:118}},project:{code:'import os',environment:{apiKey:'secret'},calculations:{gcd:'CC segments only',capacity:'Recorded capacity',rate:'Never run'}}});
 const shown=visible(out);assert(shown.includes('CC segments only'));assert(!shown.includes('Never run'));assert(!shown.includes('import os'));assert(!shown.includes('secret'));assert(shown.includes('v2'));
});
test('method summaries preserve a performed fit without claiming a new one; all supported languages work',()=>{
 const a={config:{plot_type:'scatter'},project:{calculations:[{steps:[{method:'direct measured values'},{method:'unweighted ordinary least squares; no confidence interval',slope:2,intercept:1,r_squared:.9}]}]}};
 for(const language of ['zh-Hans','zh-Hant','en','ja','ko']){const r=methodsView(a,{language});assert(r.sections.some(s=>s.rows?.some(x=>x.value==='0.9')));assert(!visible(r).includes('"method"'));}
 assert(visible(methodsView(a,{language:'en'})).includes('Fit unweighted linear least squares'));
});
test('composition methods show source panels and immutable versions without aggregating records',()=>{
 const r=methodsView({config:{plot_type:'composition',composition:{layout:{columns:2}}},project:{panel_sources:[{title:'A'},{title:'SEM'}]}});assert(visible(r).includes('SEM'));assert(visible(r).includes('排版不改变原始测量值'));assert(!visible(r).includes('有效记录'));
});

test('generic and material plots do not inherit unused electrochemistry defaults in method descriptions',()=>{
 const config={cells:['cell-A'],cycles:[1,2],phases:['charge','discharge'],filters:[]};
 for(const plot_type of ['scatter','box','xrd','micrograph']){const r=methodsView({config:{...config,plot_type}});assert(!r.sections.some(s=>s.title==='数据范围'));}
 const gcd=methodsView({config:{...config,plot_type:'gcd'}});assert(gcd.sections.some(s=>s.rows?.some(r=>r.label==='阶段')));
 const cycling=methodsView({config:{...config,plot_type:'cycling'}});assert(cycling.sections.some(s=>s.rows?.some(r=>r.label==='循环')));assert(!cycling.sections.some(s=>s.rows?.some(r=>r.label==='阶段')));
});
