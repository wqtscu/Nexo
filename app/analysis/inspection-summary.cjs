// Presentation-only summaries. All numbers come from verified local reports;
// no model call, new statistical inference, or serialization of arbitrary objects.
const locales=require('../../shared/locales/ui.json');
const plots={scatter:'散点图',line:'折线图',bar:'柱状图',box:'箱线图',violin:'小提琴图',histogram:'直方图',heatmap:'热图',correlation:'相关矩阵',ecdf:'累积分布',strip:'散点分布',raincloud:'雨云图',forest:'森林图',cycling:'循环性能',cycling_ce:'循环与效率',coulombic_efficiency:'库仑效率',rate:'倍率性能',gcd:'恒流充放电',cv:'循环伏安',nyquist:'阻抗谱',composition:'组图',xrd:'XRD',micrograph:'显微图像'};
const text=(v,max=180)=>typeof v==='string'?v.replace(/[\u0000-\u001f]/g,' ').slice(0,max):'';
const num=v=>typeof v==='number'&&Number.isFinite(v)?String(Number(v.toPrecision(5))):'—';
const list=v=>Array.isArray(v)?v:[];
function presenter(language){const t=s=>locales[language]?.[s]||locales.en?.[s]||s;return {t,pair:(label,value)=>({label:t(label),value:String(value)}),table:fields=>({columns:['变量','有效值','均值','范围'].map(t),rows:fields.slice(0,8).map(f=>[text(f.display||f.column,70),num(f.n),num(f.mean),`${num(f.min)} – ${num(f.max)}`])})};}
function interpretationView(report={},options={}){
 const {t,pair,table}=presenter(options.language||'zh-Hans'),sections=[],notes=[];
 const view={title:t('数据解读'),subtitle:t('基于当前版本的本地数值摘要'),badges:[],sections,notes,suggestions:[]};
 if(!report.available){sections.push({title:t('暂无可用的数值摘要'),text:t('当前结果尚无可核实的测量统计。可以在下方继续提问，或选择含测量结果的图表。')});notes.push(...list(report.limitations).filter(x=>typeof x==='string'&&!/[{}]|```/.test(x)).slice(0,4).map(x=>t(text(x,400))));return view;}
 view.badges=[pair('数据来源',report.source_count??list(report.sources).length),...(report.plot_type?[pair('图型',t(plots[report.plot_type]||report.plot_type))]:[])];
 for(const source of list(report.sources).slice(0,4)){
  const steps=list(source.steps),summary=steps.find(s=>s.method==='descriptive_summary')||steps.find(s=>s.method==='plotted_coordinate_summary')||steps.find(s=>s.method==='dataset_descriptive_summary')||steps.find(s=>list(s.fields).length||list(s.groups).length);
  const section={title:text(source.title)||t('数据来源'),rows:[]};sections.push(section);
  if(!summary){section.text=t('此来源没有可展示的数值统计。');continue;}
  const coordinate=summary.method==='plotted_coordinate_summary',estimates=/estimate/.test(summary.n_scope||''),measured=/measurements|stored_analysis/.test(report.data_scope||'');
  const countLabel=coordinate?'绘图坐标数':estimates?'估计值条目':measured?'测量结果行数':'有效记录';
  if(summary.used_rows!==undefined)section.rows.push(pair(countLabel,num(summary.used_rows)));
  else if(summary.input_rows!==undefined)section.rows.push(pair('数据行数',num(summary.input_rows)));
  if(summary.missing_rows!==undefined)section.rows.push(pair('缺失而未使用',num(summary.missing_rows)));
  if(summary.group_count)section.rows.push(pair('分组数',num(summary.group_count)));
  if(list(summary.fields).length)section.table=table(summary.fields);
  const groups=list(summary.groups);
  for(const [index,g] of groups.slice(0,8).entries()){
   const name=list(g.values).map(v=>text(String(v),70)).join(' · ')||t('全部记录');
   const fields=list(g.fields).map(f=>({...f,display:coordinate?(f.column==='x'?g.x_label:g.y_label)||f.column:f.column}));
   const block={title:name,collapsed:!coordinate||index>0,rows:[pair(countLabel,num(g.n))]};
   if(fields.length)block.table=table(fields);
   if(coordinate)for(const f of fields){if(f.first!==undefined&&f.last!==undefined)block.rows.push(pair(`${text(f.display)} · ${t('首值 → 末值')}`,`${num(f.first)} → ${num(f.last)}`));}
   sections.push(block);
  }
  if(summary.fields_truncated||summary.groups_truncated||source.steps_truncated)notes.push(t('此处仅显示部分变量或分组；可在下方指定内容继续查询。'));
  if(coordinate)notes.push(t('这里统计的是绘图坐标，不是独立实验样本；首末值遵循原曲线顺序。'));
  else if(estimates)notes.push(t('条目数表示输入的估计值数量，不是底层样本量；误差含义沿用原始数据。'));
  else if(measured)notes.push(t('测量结果或拟合参数不等同于独立重复实验，也不自动构成物相或元素鉴定。'));
  else notes.push(t('统计范围为当前图所用数据；记录数不自动等于独立重复实验次数。'));
  const meta=[];if(source.license)meta.push(pair('数据许可',text(source.license,250)));if(source.source_url)meta.push(pair('来源',text(source.source_url,400)));
  if(meta.length)sections.push({title:t('来源与许可'),collapsed:true,rows:meta});
 }
 if(report.sources_truncated)notes.push(t('此处仅显示部分来源，未将不同来源合并统计。'));
 notes.push(t('描述统计用于说明数据分布，不直接证明显著性或因果关系。'));
 view.notes=[...new Set(notes)];
 view.suggestions=['比较各组的均值与范围','有哪些缺失值？','按我指定的区间重新解读'].map(t);
 return view;
}
function methodLabel(step,t){
 const m=text(step.method,300),known={complete_case:'按必需字段处理缺失值',descriptive_summary:'计算描述统计',dataset_descriptive_summary:'逐列描述统计',explicit_filters:'按指定条件筛选','direct measured values':'直接绘制测量值',mean:'按组计算均值','Pearson correlation':'计算 Pearson 相关系数','long-form heatmap':'按指定变量排列热图','frozen-panel-assembly':'使用固定版本排版组图'};
 if(known[m])return t(known[m]);
 for(const [pattern,key] of [[/^box:/,'箱线图：四分位数与 1.5 IQR 须线'],[/^violin:/,'小提琴图：高斯核密度估计'],[/^raincloud:/,'雨云图：原始观测、密度与箱线图'],[/^raw observations/,'展示原始观测，水平错开重叠点'],[/^empirical cumulative/,'计算经验累积分布'],[/^equal-width histogram/,'按等宽区间统计频数'],[/^forest plot/,'展示给定估计值及原有误差区间'],[/^unweighted ordinary/,'进行无权重线性最小二乘拟合'],[/^explicit affine/,'按指定变换生成派生曲线'],[/^GSAS-II/,'使用 GSAS-II 进行结构精修'],[/^XRD raw/,'按已选参数处理 XRD 强度与峰'],[/complex nonlinear least/,'使用固定等效电路拟合阻抗']])if(pattern.test(m))return t(key);
 // Plain, recorded method descriptions may be shown; never object/code dumps.
 return /[{}]|```|\b(?:import |def |function\(|return )/.test(m)||!m?t('已记录的本地计算'):m.split(';')[0];
}
function methodsView(artifact={},options={}){
 const {t,pair}=presenter(options.language||'zh-Hans'),c=artifact.config||{},p=artifact.project||{},sections=[],notes=[];
 const view={title:t('方法'),subtitle:t('当前图的处理流程与绘图设置'),badges:[pair('图型',t(plots[c.plot_type]||c.plot_type||'—')),pair('版本',artifact.versionNumber?`v${artifact.versionNumber}`:'—')],sections,notes,suggestions:[]};
 if(c.plot_type==='composition'){
  const layout=c.composition?.layout||{},panels=list(p.panel_sources);sections.push({title:t('组图排版'),rows:[pair('面板数',panels.length),pair('排版',layout.frames?t('自由布局'):String(layout.columns??'—')+' '+t('列'))],text:t('各面板使用选定版本，排版不改变原始测量值。')});
  sections.push({title:t('组成面板'),rows:panels.map((x,i)=>({label:String.fromCharCode(97+i),value:text(x.title)||t('图表')}))});
 }else{
  const mapping=c.mapping||{},style=c.style||{},rows=[];
  if(mapping.x||style.xlabel)rows.push(pair('横轴',text(style.xlabel||mapping.x)));
  if(list(mapping.y).length||style.ylabel)rows.push(pair('纵轴',text(style.ylabel||list(mapping.y).join(' · '))));
  if(mapping.group)rows.push(pair('分组变量',text(mapping.group)));
  if(rows.length)sections.push({title:t('绘图设置'),rows});
  const filters=list(c.filters),ranges=[];const ops={eq:'=',ne:'≠',gt:'>',gte:'≥',lt:'<',lte:'≤',in:'∈',between:'↔'};
  for(const f of filters.slice(0,8)){const v=f.value??f.values;const value=Array.isArray(v)?v.slice(0,12).map(x=>text(String(x),45)).join(', '):text(String(v??''),120);ranges.push({label:text(f.column||f.field),value:`${ops[f.op]||text(f.op)} ${value}`});}
  // Shared defaults contain battery fields even for generic plots. Describe only
  // selections that the current scientific renderer actually uses.
  const battery=['cycling','cycling_ce','coulombic_efficiency','rate','gcd','cv','nyquist','bode_magnitude','bode_phase','energy','energy_efficiency','voltage_time','current_time','dqdv','dvdq'].includes(c.plot_type);
  const selections=battery?[['cycles','循环'],['cells','样品']]:[];
  if(['gcd','voltage_time','current_time','dqdv','dvdq'].includes(c.plot_type))selections.push(['phases','阶段']);
  for(const [key,label] of selections)if(list(c[key]).length)ranges.push(pair(label,c[key].slice(0,12).map(x=>text(String(x),40)).join(', ')));
  if(ranges.length)sections.push({title:t('数据范围'),rows:ranges});
  let steps=Array.isArray(p.calculations)?p.calculations.flatMap(x=>list(x.steps)):[];
  if(!steps.length&&p.calculations&&typeof p.calculations==='object'&&!Array.isArray(p.calculations)){
   const relevant={gcd:['capacity','gcd'],rate:['capacity','rate'],cycling:['capacity',...(c.y_mode==='retention'?['retention']:[])],cycling_ce:['capacity','ce'],coulombic_efficiency:['ce'],dqdv:['derivatives'],dvdq:['derivatives'],nyquist:['eis'],bode_magnitude:['eis'],bode_phase:['eis']}[c.plot_type]||[];
   steps=relevant.filter(k=>typeof p.calculations[k]==='string').map(k=>({method:p.calculations[k]}));
  }
  const unique=[...new Set(steps.map(s=>methodLabel(s,t)))];
  sections.push({title:t('处理步骤'),rows:unique.slice(0,10).map((value,i)=>({label:String(i+1).padStart(2,'0'),value})),...(!unique.length?{text:t('此图未记录额外计算步骤。')}:{})});
  if(unique.length>10)notes.push(t('此处仅显示主要处理步骤；完整记录保存在项目导出中。'));
  const fit=steps.filter(s=>s.slope!==undefined||s.r_squared!==undefined||s.metrics).slice(0,8);
  for(const s of fit){const rows=[];for(const [k,label] of [['slope','斜率'],['intercept','截距'],['r_squared','R²']])if(s[k]!==undefined)rows.push(pair(label,num(s[k])));if(rows.length)sections.push({title:text(s.series)||t('拟合结果'),collapsed:true,rows});}
 }
 const style=c.style||{},layout=c.composition?.layout||{},size=[];
 if(style.width_mm||layout.width_mm)size.push(pair('图宽',`${num(style.width_mm??layout.width_mm)} mm`));
 if(style.height_mm||layout.height_mm)size.push(pair('图高',`${num(style.height_mm??layout.height_mm)} mm`));
 if(style.font_family)size.push(pair('字体',text(style.font_family)));if(style.font_pt)size.push(pair('字号',`${num(style.font_pt)} pt`));
 if(size.length)sections.push({title:t('版式'),collapsed:true,rows:size});
 for(const warning of [...list(artifact.warnings),...list(p.warnings)])if(typeof warning==='string'&&!/[{}]|```/.test(warning))notes.push(t(text(warning,500)));
 view.notes=[...new Set(notes)].slice(0,10);
 view.footer=t('完整参数、数据与可复现代码可通过“完整项目”导出。');
 return view;
}
module.exports={interpretationView,methodsView};
