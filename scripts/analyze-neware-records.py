"""Analyze the user-requested two-record demonstration locally, using frozen links."""
import hashlib,html,json,statistics,subprocess,sys
from collections import defaultdict
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'backend'))
import neware_io as n,lab_store,lab_analysis,lab_export
version=json.loads((ROOT/'package.json').read_text())['version'];OUT=ROOT/'outputs'/('v'+version)/'neware-records'
links=json.loads((OUT/'links.json').read_text());store=lab_store.Store(links['lab_root']);pid=links['project_id']
report={'project_id':pid,'simulation_scope':'Only grouping into two records is simulated; all numerical results use real archived inputs.','model_used':False,'files':[],'record_groups':[]}
try:
 for record in links['records']:
  report['record_groups'].append({'id':record['id'],'name':record['name'],'file_count':len(record['files'])})
  for item in record['files']:
   dataset,asset,parsed=store.load(item['dataset']['id'],pid);rows=parsed['rows'];meta=parsed['instrument_metadata'];summary,excluded=n.summarize(rows)
   by_cycle=defaultdict(list)
   for row in rows:
    if row['phase']=='discharge' and row['control']=='CC':by_cycle[row['cycle_index']].append(row)
   current={cy:statistics.median(abs(r['current_A'])*1000 for r in group) for cy,group in by_cycle.items()}
   blocks=[]
   for point in summary:
    cy=point['cycle_index'];ma=current.get(cy)
    if ma is None:continue
    if not blocks or abs(ma-blocks[-1]['reference_mA'])>.01*max(ma,blocks[-1]['reference_mA']) or cy!=blocks[-1]['end_cycle']+1:
     blocks.append({'reference_mA':ma,'start_cycle':cy,'end_cycle':cy,'currents_mA':[],'capacities_mAh':[],'ce_percent':[]})
    block=blocks[-1];block['end_cycle']=cy;block['currents_mA'].append(ma);block['capacities_mAh'].append(point['discharge_capacity_mAh']);block['ce_percent'].append(100*point['discharge_capacity_mAh']/point['charge_capacity_mAh'])
   for block in blocks:
    qs=block.pop('capacities_mAh');cs=block.pop('currents_mA');ces=block.pop('ce_percent');block.update(n=len(qs),current_mA=statistics.median(cs),first_capacity_mAh=qs[0],last_capacity_mAh=qs[-1],mean_capacity_mAh=statistics.fmean(qs),median_ce_percent=statistics.median(ces));block.pop('reference_mA')
   longest=max(blocks,key=lambda b:b['n']) if blocks else None
   result={'record_group':record['group'],'record_id':record['id'],'dataset_id':dataset['id'],'filename':asset['payload']['filename'],'sha256':asset['payload']['sha256'],'internal_cell_id':rows[0]['cell_id'],'rows':len(rows),'paired_cycles':len(summary),'excluded_cycles':excluded,'reconstructed_rows':meta['neware']['reconstructed_rows'],'voltage_range_V':[min(r['voltage_V'] for r in rows),max(r['voltage_V'] for r in rows)],'timestamp_start':rows[0]['timestamp'],'timestamp_end':rows[-1]['timestamp'],'current_blocks':blocks,'longest_current_block':longest,'first':summary[0] if summary else None,'last':summary[-1] if summary else None,'capabilities':meta['capabilities']}
   if longest and longest['n']>=10:result['same_current_block_capacity_ratio_percent']=100*longest['last_capacity_mAh']/longest['first_capacity_mAh']
   report['files'].append(result)
 # The record-bound analysis supplies generic quality checks, not performance claims
 # based on matching row numbers. Independent replication remains explicitly unknown.
 with store.db:
  analysis=lab_analysis.calculate(store,pid,{'record_link_ids':[f['link']['id'] for r in links['records'] for f in r['files']],'x':'source_row','y':'voltage_V','at_x':1,'missing':'error','technical_reducer':'error'})
  replayed=lab_analysis.calculate(store,pid,{**analysis['payload']['recipe'],'parent_id':analysis['id']},recompute=True)
  assert replayed['payload']['result_hash']==analysis['payload']['result_hash']
  assert all(b['independent_n']==0 for b in analysis['payload']['result']['batch_summary'])
  report['quality_analysis_id']=analysis['id'];report['quality_result']=analysis['payload']['result'];report['recompute_matches']=True
  for record in links['records']:
   original=store.get(record['id'],pid);files=[f for f in report['files'] if f['record_id']==record['id']]
   paragraphs=['本地分析（真实数值；记录分组模拟）：']
   for f in files:
    if f['first']:
     line=f"{f['internal_cell_id']}：{f['paired_cycles']} 个配对循环，首/末放电容量 {f['first']['discharge_capacity_mAh']:.4f} / {f['last']['discharge_capacity_mAh']:.4f} mAh。"
     b=f['longest_current_block']
     if 'same_current_block_capacity_ratio_percent' in f:line+=f" 最长相近放电电流段 {b['start_cycle']}–{b['end_cycle']} 圈，约 {b['current_mA']:.4g} mA，段末/段首容量比 {f['same_current_block_capacity_ratio_percent']:.1f}%。"
    else:line=f"{f['filename']}：只有 {f['rows']} 行静置，不能进行循环或倍率分析。"
    paragraphs.append(line)
   paragraphs+=['首末电流可能不同，首/末容量不直接当作标准容量保持率。相近电流段比较也不证明其他测试条件相同。','待补充：样品/批次和独立重复身份、活性物质质量、1C 定义、温度与电压窗口、程序修改与暂停记录。','全部图表已在本项目画布生成，可通过“分析这条记录”进入。详细数值与来源见 outputs/v'+version+'/neware-records/两次实验记录分析.html。']
   payload=dict(original['payload']);base=payload.get('notes','').split('\n\n本地分析（')[0];payload['notes']=base+'\n\n'+'\n'.join(paragraphs)
   store.put('operation',payload,pid,original['id'],original['revision'],'simulation',action='local_demonstration_analysis')
  store.put('finding',{'name':'九个新威文件的数据质量与分析边界','claim_type':'observation','analysis_ids':[analysis['id']],'notes':'本地计算已核查 117663 行。两条实验记录的归属为模拟，不能认为是两个真实独立实验。当前无已确认独立实验单元，不计算独立 n、SD/SEM 或显著性。1 个静置文件不参与循环比较；缺少质量和 1C 定义。source_row=1 的电压只作初始读数与解析核查，不用于性能排序。'},pid,origin='computed')
 archive=OUT/'quality-analysis';assert not archive.exists(),'Existing analysis archive must not be overwritten'
 lab_export.export(store,pid,analysis['id'],archive)
 proc=subprocess.run([sys.executable,str(archive/'code/lab_replay.py')],capture_output=True,text=True)
 assert proc.returncode==0,proc.stderr;report['portable_analysis_verification']=json.loads(proc.stdout)
 (OUT/'analysis.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
 print(json.dumps({'files':len(report['files']),'records':len(links['records']),'quality_rows':analysis['payload']['result']['point_count'],'recompute':True,'portable_replay':report['portable_analysis_verification']['matches']},ensure_ascii=False))
finally:store.close()

e=html.escape
table=[]
for f in report['files']:
 b=f['longest_current_block'];ratio=f.get('same_current_block_capacity_ratio_percent')
 detail=f"{b['start_cycle']}–{b['end_cycle']} 圈 · {b['current_mA']:.4g} mA<br>段末/段首 {ratio:.1f}%" if ratio is not None else '未给出长区间保持率'
 cap=f"{f['first']['discharge_capacity_mAh']:.4f} → {f['last']['discharge_capacity_mAh']:.4f}" if f['first'] else '仅静置'
 table.append(f'<tr><td>{f["record_group"]}</td><td>{e(f["filename"])}</td><td>{f["rows"]:,}</td><td>{f["paired_cycles"]}</td><td>{cap}</td><td>{detail}</td></tr>')
cards=[]
for i,figure in enumerate(links['figures']):
 import shutil
 source=Path(figure['artifact']);folder=OUT/'figures'/str(i+1);folder.mkdir(parents=True,exist_ok=True)
 for ext in ('png','svg','pptx'):shutil.copyfile(source/('figure.'+ext),folder/('figure.'+ext))
 cards.append(f'<article><h3>{e(figure["title"])}</h3><a href="figures/{i+1}/figure.png"><img src="figures/{i+1}/figure.png" loading="lazy"></a><a href="figures/{i+1}/figure.svg">SVG</a> · <a href="figures/{i+1}/figure.pptx">可编辑 PPTX</a></article>')
blocks=[]
for f in report['files']:
 if f['record_group']!='B':continue
 text='；'.join(f"{b['start_cycle']}–{b['end_cycle']} 圈：{b['current_mA']:.4g} mA，平均放电容量 {b['mean_capacity_mAh']:.4f} mAh" for b in f['current_blocks'])
 blocks.append('<p><b>'+e(f['internal_cell_id'])+'</b><br>'+e(text)+'</p>')
page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>两次实验记录 · 新威真实数据分析</title><style>body{font:16px/1.75 Arial,sans-serif;color:#1e2937;background:#f5f6f8;margin:0}main{max-width:1120px;margin:auto;padding:40px 24px}h1{font-size:34px}h2{margin-top:38px}p{color:#596576}.notice,article{background:white;border:1px solid #e0e5eb;border-radius:16px;padding:20px}.gallery{display:grid;grid-template-columns:1fr 1fr;gap:18px}img{width:100%}a{color:#2769bc}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;background:white;font-size:14px}td,th{text-align:left;vertical-align:top;padding:12px;border-bottom:1px solid #dde3e9}td:nth-child(2){max-width:350px;overflow-wrap:anywhere}h3{font-size:18px}code{font-size:13px}@media(max-width:700px){.gallery{grid-template-columns:1fr}main{padding:20px 14px}}</style><main><p>0.34.0 · 本机真实数据 / 模拟归档 · 2026-11-03</p><h1>两条记录，九个文件，一个可追溯项目</h1><div class="notice">已在应用创建「新威 · 两次实验演示（模拟关联）」。记录 1 关联 6 个文件（5 个循环、1 个仅静置）；记录 2 关联 3 个多电流文件。记录归属为模拟，不意味着两次真实独立实验。没有编造工艺条件、测试日期或样品批次。</div><h2>怎样查看</h2><p>应用侧栏 → 新威 · 两次实验演示（模拟关联） → 记录与数据。选中记录，可看到关联文件和各文件说明；点击“分析这条记录”进入同一个项目画布，顶部可切换 8 张图。两个记录均保留原始文件和规范化数据来源。</p><h2>数值结果</h2><div class="scroll"><table><tr><th>记录</th><th>文件</th><th>行数</th><th>配对循环</th><th>首→末放电容量 / mAh</th><th>最长相近电流段</th></tr>'''+''.join(table)+'''</table></div><p>首末容量用于展示观测值，不直接解释为标准容量保持率。只有至少 10 圈的相邻、相近放电电流段才报告段末/段首比值（电流相差 ≤1%）；即使电流相近，也未证明温度、电压窗口和其他条件相同。</p><h2>记录 2 的电流档</h2>'''+''.join(blocks)+'''<p>这是测试过程中电流与容量的共同变化，不据此单独推断电流造成全部容量变化。通道 6 文件名含 rate，但内部标识为 Duo-cycle；归属和实验目的须回看原实验日志。</p><h2>数据质量与下一步补证</h2><ul><li>9 个文件共 117663 行；1 个静置文件没有充放电对。8 个末尾未完成或未配对循环不参与容量/CE 汇总，原始点保留。</li><li>50395 行读取库重建值逐行标记；本次循环汇总要求设备记录的工步终点。不会把补点当成独立测量。</li><li>当前缺少活性质量、1C 定义、真实批次/样品独立性。不能据 mAh 判断材料比容量高低，也不计算独立重复 SD、SEM 或显著性。</li><li>下一步优先补：各通道对应哪个样品及是否同一电极重复测量、活性质量及称量依据、1C 定义、温度/电压窗口、程序修改与暂停。出现容量或 CE 跳变时，先核对这些记录；不直接归因于材料机理。</li></ul><h2>项目中的 8 张图</h2><div class="gallery">'''+''.join(cards)+'''</div><h2>可复现性</h2><p>已创建绑定 9 个记录文件链接的质量分析版本，显式使用 source_row / voltage_V、比较位置 1；此比较只核查首条读数，不用于电池性能排名。全部独立实验数保留为 0。应用内复算一致；另将 9 个原始 NDAX、冻结记录、方法、读取代码和固定依赖导出，在独立进程从原始文件重新计算，结果哈希一致。</p><p>新增 NDAX 分析档案会携带新威解析器及依赖版本，修复了仅携带普通表格解析代码时无法独立复算的问题。本轮没有云端模型调用；结论来自确定性计算与人工解释。</p><p><a href="analysis.json">逐文件完整结果</a> · <a href="links.json">记录、文件与图表的关联清单</a> · <a href="quality-analysis/README.txt">原始数据到分析结果的复算说明</a> · <a href="quality-analysis/verification.json">独立复算校验</a> · <a href="../新威数据适配与绘图验收.html">原始格式适配报告</a></p></main></html>'''
(OUT/'两次实验记录分析.html').write_text(page)
