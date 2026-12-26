'use strict';
// Fixed local plotting operations. Never interpret cell text as code, convert
// undeclared units, infer missing fits, or transcribe measurements from PNGs.
const patterns={nyquist:/nyquist|奈奎斯特/i,bode:/bode|波特图/i,pd:/^pd(?:\b|图)|动电位|极化曲线/i,ms:/^(?:m[-_ ]?s)(?:\b|图)|mott.?schottky/i,rate:/腐蚀速率|corrosion.?rate/i,profile:/白光|轮廓|height.?profile/i};
const kind=name=>Object.keys(patterns).find(k=>patterns[k].test(name));
function accepts(text,refs){
 const images=refs.filter(r=>r.kind==='image');
 return (images.length>=2||images.length===1&&/重试|再试一次/.test(text))&&images.some(r=>kind(r.title))&&refs.length===images.length+1&&
 refs.some(r=>r.kind==='workflow_file'&&/\.xlsx$/i.test(r.filename))&&
 /可视化|画图|绘图|绘制|重绘|作图|复刻|出图|画出|重试|再试一次|重新画|plot|visuali[sz]e/i.test(text)&&
 !/暂不|先别|不要(?:画|绘|出图)|只(?:要|画|做|绘)|仅(?:限|画|做|绘)|拟合参数|预测|修改原图|创建(?:工具|扩展)|don't|do not/i.test(text);
}
function plan(sheet,type){
 const {width:w,start,end,headers:h}=sheet;
 if(!start||end<=start||start>12||w>26)return null;
 const first=h[0]||[],letter=n=>String.fromCharCode(65+n);
 const spec={type,cellRange:'A'+start+':'+letter(w-1)+end,pairs:[],note:''};
 const pair=(a,b,label,fit=false)=>spec.pairs.push([letter(a),letter(b),String(label).slice(0,32),fit?1:0]);
 if(type==='rate'&&/腐蚀速率|corrosion.?rate/i.test(first[0])&&/样品|sample/i.test(first[3])&&w===4){
  pair(3,0,'');spec.note='D 样品标号（原值）对应 A 腐蚀速率。未假设浸泡时间、单位或误差定义。';
 }else if(type==='profile'&&w===2&&/^X\b/i.test(first[0])&&/\bY\b/i.test(first[1])){
  pair(0,1,'');spec.note='A、B 按原始单位显示，不从图片推断长度单位和工况。';
 }else if(type==='ms'&&w>1&&/^X$/i.test(first[0])&&first.slice(1,w).every(v=>/^Y$/i.test(v))){
  for(let i=1;i<w;i++)pair(0,i,letter(i));
  spec.note='共享 X 列 A。Y 列没有成分或单位标识，按列号标注，不移植参考线。';
 }else if(type==='pd'&&w%2===0&&first.slice(0,w).every((v,i)=>i%2?/^Y[:：]/i.test(v):/^X$/i.test(v))){
  for(let i=0;i<w;i+=2)pair(i,i+1,first[i+1].slice(2));
  spec.note='每两列为一组 XY。X 用对数轴，不换算电流密度或电位单位。';
 }else if(['nyquist','bode'].includes(type)&&w%2===0){
  const labels=h.find(row=>row.some(x=>/fit|拟合/i.test(x)));
  if(!labels||!labels.slice(0,w).every((v,i)=>i%2?v.trim():!v))return null;
  if(type==='bode'&&(!first.some(v=>/hz/i.test(v))||!first.some(v=>/phase.*degree/i.test(v))))return null;
  for(let i=0;i<w;i+=2)pair(i,i+1,labels[i+1].trim().replace(/\s*(Si|Fit|拟合)$/i,''),/fit|拟合/i.test(labels[i+1]));
  if(!spec.pairs.some(p=>!p[3]))return null;
  spec.note='逐对 XY 读取，点为实测，线为原表 Fit，没有重新拟合。'+(type==='bode'?'仅有频率 Hz 和相位 degree，未绘制缺失的阻抗模值。':'保留表中符号，单位及面积归一化未确认。');
 }else return null;
 return spec;
}
function script(id,spec,profile){
 const targets=[[0,0,0],[241,64,64],[26,111,223],[0,255,0],[240,97,243],[204,153,0]];
 const dist=(a,b)=>a.reduce((n,x,i)=>n+Math.abs(x-b[i]),0);
 const hex=c=>'#'+c.map(v=>v.toString(16).padStart(2,'0')).join('');
 const colors=targets.map((t,i)=>i===0?'#000000':hex(profile.colors.filter(a=>dist(a,t)<125).sort((a,b)=>dist(a,t)-dist(b,t))[0]||t));
 const kind=spec.type;
 const names={nyquist:["Z' (source X)","Y (source sign)"],bode:['Frequency / Hz','-Phase angle / degree'],rate:['Sample ID','Corrosion rate (source units)'],ms:['X (source units)','Y (source units)'],pd:['X (source units)','Y (source units)'],profile:['Distance (source units)','Height (source units)']};
 const lines=['df=data['+JSON.stringify(id)+']','fig,ax=plt.subplots(figsize=(6.2,'+Math.max(4,Math.min(6.5,6.2/profile.ratio)).toFixed(2)+'))',
 'palette='+JSON.stringify(colors),'marks=["s","o","^","v","D","<"]','series='+JSON.stringify(spec.pairs.map(([a,b,label,fit])=>[a,b,label.replace(/[^\p{L}\d +.%_-]/gu,''),fit])),
 'labels=[]','omitted=0','for a,b,label,fit in series:',
 '    xy=df[[a,b]].apply(pd.to_numeric,errors="coerce").replace([np.inf,-np.inf],np.nan).dropna()',
 '    x=xy[a].to_numpy()','    y=xy[b].to_numpy()',
 '    if label not in labels: labels.append(label)','    k=labels.index(label)%6','    color=palette[k]'];
 if(['pd','bode'].includes(kind))lines.push('    keep=x>0','    omitted+=int((~keep).sum())','    x=x[keep]','    y=y[keep]');
 lines.push('    if len(x)==0: raise ValueError("No valid XY measurements in "+a+b)');
 if(kind==='rate')lines.push('    ax.bar(np.arange(len(y)),y,color="'+hex(profile.colors[0]||[220,164,189])+'",edgecolor="black",width=.6,linewidth=.9)','    ax.set_xticks(np.arange(len(x)),[str(v) for v in x])');
 else if(kind==='profile')lines.push('    ax.plot(x,y,color="'+hex(profile.colors[0]||[255,0,0])+'",lw=1.4)','    ax.axhline(0,color="black",ls="--",lw=1)');
 else if(['pd','ms'].includes(kind))lines.push('    ax.plot(x,y,color=color,lw=1.45,marker="o",mfc="white",ms=3,markevery=max(1,len(x)//55),label=label)');
 else lines.push('    ax.plot(x,y,color=color,lw=1.55,ls="-" if fit else "none",marker="none" if fit else marks[k],ms=4.7,label="_nolegend_" if fit else label)');
 if(['pd','bode'].includes(kind))lines.push('ax.set_xscale("log")','if omitted: print("对数轴排除的非正 X 点数",omitted)');
 if(kind==='nyquist')lines.push('ax.set_aspect("equal",adjustable="datalim")');
 if(!['rate','profile'].includes(kind))lines.push('ax.legend(frameon=False,loc="best",fontsize=9)');
 lines.push('ax.set_xlabel('+JSON.stringify(names[kind][0])+',fontweight="bold")','ax.set_ylabel('+JSON.stringify(names[kind][1])+',fontweight="bold")','ax.tick_params(direction="in",width=1.3)','for spine in ax.spines.values(): spine.set_linewidth(1.35)','fig.tight_layout()');
 return lines.join('\n');
}
async function run({file,images,source,invoke,append,signal,progress,onReference}){
 const audit=[],completed=[],recovered=[],failedIds=[],notes=[];
 for(const img of images){
  signal.throwIfAborted();
  const type=kind(img.title),matches=source.sheets.filter(s=>type&&kind(s.name)===type);
  const sheet=matches.length===1?matches[0]:null;
  const spec=sheet&&plan(sheet,type);
  if(!spec){failedIds.push(img.id);audit.push(img.title+' · '+(matches.length>1?'存在多个候选表':'没有唯一且列结构相符的工作表'));continue;}
  progress('正在绘制 '+sheet.name+' · '+(completed.length+1)+'/'+images.length);
  const opts={rootId:file.id,path:file.name,sheet:sheet.name,cellRange:spec.cellRange,headerMode:'column_letters'};
  try{
  const imported=await invoke('import_file',opts);
  if(!imported?.dataset_id)throw Error('未取得工作表数据，已保留完成的图。');
  const id=imported.dataset_id,profile=source.profiles.find(x=>x.id===img.id);
  onReference?.(img.id);
  if(!profile)throw Error('缺少可验证的参考图信息');
  const chartKind=({pd:'polarization',ms:'mott_schottky',rate:'corrosion_rate',profile:'interferometry',bode:'bode',nyquist:'nyquist'})[type];
  const args={datasetIds:[id],chartKind,title:sheet.name.slice(0,80),useRememberedMethod:false,useRememberedStyle:false};
  let plot;
  try{
   plot=await invoke('run_plot_code',{...args,code:script(id,spec,profile)});
  }catch(e){
   signal.throwIfAborted();
   if(e.agentFatal||e.code==='AGENT_PERMISSION_DENIED'||!/tight_layout|font|legend|aspect|layout|色彩|字体|布局|图例/i.test(e.message))throw e;
   progress(sheet.name+' · 正在调整排版并保留原始数据…');
   const simplified=script(id,spec,{...profile,ratio:1.25}).replace('fig.tight_layout()','fig.subplots_adjust(left=0.2,bottom=0.2,right=0.92,top=0.95)');
   plot=await invoke('run_plot_code',{...args,code:simplified});
   recovered.push(sheet.name);
  }
  if(!plot?.artifactId)throw Error('没有收到成图凭据，已停止。');
  const line=file.name+' · '+sheet.name+'!'+spec.cellRange+' → '+img.title;
  append(line+'\n'+spec.note+(plot.stdout?'\n'+plot.stdout.slice(0,180):''),{kind:'agent',figureId:plot.figureId,artifactId:plot.artifactId,workbookSource:{...opts,datasetId:id,referenceId:img.id}});
  completed.push(sheet.name);
  if(type==='bode')notes.push(file.name+' · '+sheet.name+'!'+spec.cellRange+' 仅有频率 Hz 和相位 degree，缺少阻抗模值列，未补画第二轴。');
  if(type==='rate')notes.push('腐蚀速率按原值展示。若 B 列“均方差”的定义、单位和重复设计未确认，只能比较观测值，不能据此判断显著性或最优条件。');
  }catch(e){
   signal.throwIfAborted();
   if(e.agentFatal||e.code==='AGENT_PERMISSION_DENIED'||/授权|只读模式|权限|校验失败|已取消/.test(e.message))throw e;
   failedIds.push(img.id);
   audit.push(sheet.name+' · 未完成，'+String(e.message).split('\n').filter(Boolean).at(-1).slice(0,180));
   progress(sheet.name+' 未完成，继续核对其他工作表…');
  }
 }
 if(source.truncated)audit.push('仅检查前 16 张工作表');
 const unmatched=source.sheets.filter(s=>!images.some(i=>kind(i.title)===kind(s.name))).map(s=>s.name);
 append('已按工作表结构和图片名称匹配并生成 '+completed.length+' 张独立图。参考图片用于配色和比例，数据来自原始表格。'+(recovered.length?'已自动调整排版：'+recovered.join('、')+'。':'')+(unmatched.length?'无对应参考图的表未绘制，包含'+unmatched.slice(0,8).join('、')+'。':'')+(notes.length?'\n'+notes.join('\n'):'')+(audit.length?'\n'+audit.join('\n'):'')+(failedIds.length?'\n已保留成功图。发送“重试绘图”可只重试未完成项。':'')+'\n未声明的单位、样品成分和工况均未从图中补写。\n导出原图后发送「溯源 + 图片路径」可核对来源。',{kind:'agent'});
 return {completed,audit,recovered,unmatched,failedIds};
}
module.exports={accepts,kind,plan,script,run};

