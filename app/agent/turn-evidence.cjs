'use strict';
const path=require('node:path');
const clean=value=>String(value??'').replace(/[\r\n\t]/g,' ').slice(0,160);
function receipt({command={},result={}}={},s,failed){
 const a=command.args||{},r=result||{},d=s.datasetEntries?.find(e=>e.id===(a.datasetId||r.dataset_id))?.cached||r.dataset;
 const fields=[],add=(key,value)=>{if(typeof value==='number'||typeof value==='string'&&value)fields.push(key+' '+clean(value));};
 add('文件',a.path?path.basename(a.path):d?.origin?.name||d?.title);
 add('工作表',a.sheet||d?.origin?.sheet||d?.meta?.sheet||r.sheet);
 add('范围',a.cellRange||d?.origin?.range||d?.meta?.extraction?.cell_range);
 const mode=d?.meta?.extraction?.header_mode||d?.origin?.headerMode||a.headerMode;
 add('首行',{none:'计入数据',labels:'作为列名',column_letters:'采用列字母'}[mode]||mode);
 add('识别依据',d?.origin?.headerDecision||d?.meta?.extraction?.header_decision);
 add('解析版本',d?.meta?.databaseSource?.datasetId||d?.origin?.datasetId);
 add('总行数',d?.rows??r.rows);add('偏移',a.offset);add('条数',a.limit);
 add('数据',a.datasetId||r.dataset_id);add('图',a.title||a.figureId);
 if(['discover_papers','fetch_open_full_text'].includes(command.tool))add('范围','联网文献服务');
 if(['import_file','import_files','run_plot_code','plot','plot_batch'].includes(command.tool))add('范围','原文件只读 · 当前聊天工作区');
 if(command.tool==='run_installed_agent'){add('工具',a.agentDigest?.slice(0,12));add('输入',a.files?.map(f=>f.port+' '+f.id).join('、'));}
 add('版本',r.version);add('PDF 页数',r.pdfPages);
 add('操作',a.operation||a.method||a.action);add('检索',a.query);add('已检查',r.visited);
 add('文献',a.documentId);add('页码',a.page);
 const list=(name,v)=>{if(Array.isArray(v))add(name,v.slice(0,16).map(x=>clean(x?.column||x)).join('、'));};
 list('数据源',a.datasetIds);list('列',a.lookup?.columns||a.columns);list('数据行',r.dataRowNumbers||a.lookup?.rowNumbers);
 if(a.lookup?.match){add('匹配列',a.lookup.match.column);list('条件',a.lookup.match.values);}
 const layout=d?.meta?.extraction;
 if(!failed&&layout?.data_start_row&&Array.isArray(layout.source_columns)&&Array.isArray(r.dataRowNumbers)){
  const letters=(r.fields||[]).map(f=>layout.source_columns[d.fields?.indexOf(f)]).filter(Boolean);
  list('原单元格',r.dataRowNumbers.flatMap(i=>letters.map(col=>col+(layout.data_start_row+i-1))));
 }else if(!failed&&layout?.first_data_row&&Array.isArray(r.dataRowNumbers)){
  list('原始行',r.dataRowNumbers.map(i=>{
   const [n,row]=(layout.row_breaks||[]).findLast(([j])=>j<=i)||[1,layout.first_data_row];
   return row+i-n;
  }));
 }
 add('SHA-256',d?.origin?.sha256||d?.meta?.original_sha256);
 const error=String(r.error||'');
 let status=failed?'本步未完成':r.lookupRecovered?'按用户原文重新匹配列，读取完成':'已完成';
 if(failed&&error.includes('requestedAs'))status='读数对应的原话未通过校验，未采用本次结果';
 if(failed&&error.includes('RecursionError'))status='导出时发生递归调用，未注册本次产物';
 if(failed&&/授权|权限/.test(error))status='没有读取权限';
 return {detail:fields.join(' · ').slice(0,1100),summary:status,
  object:clean(a.path?[a.rootId,a.path,a.sheet].join('/'):a.datasetId||a.documentId||a.figureId||a.datasetIds?.join(',')||a.query)};
}
function attempts(m,list){
 const item={id:m.id,tool:m.tool,detail:m.receipt?.detail||'',status:m.status,summary:m.receipt?.summary||'',
   diagnostic:m.status==='failed'?String(m.text||'').slice(-3800):''};
 if(m.status==='failed'){
  const next=list.find(n=>n.runId===m.runId&&n.tool===m.tool&&n.status==='completed'&&
    (!m.receipt?.object||n.receipt?.object===m.receipt.object));
  if(next)item.summary=(item.summary||'本步未完成')+(m.receipt?.object?' · 同一对象后续操作成功':' · 同工具后续已成功，未核实是否同一对象');
 }
 return item;
}
function pageTarget(text){
 const m=/(?:^|[^\d第])([一二两三四五六七八九]|[1-9]\d?)\s*(?:页|pages?\b)/iu.exec(text);
 return m?Number(m[1].replace('两','二'))||'零一二三四五六七八九'.indexOf(m[1].replace('两','二')):undefined;
}
const guidance='For CSV/TSV without headers, import with headerMode=none. The normalized CSV includes synthetic column_1 etc; index from 1 in human captions and from 0 in iloc. For CSV/TSV check source_layout.header_mode, first_data_row and row_count. If legacy data has measurements as names, reimport the same authorized source with none before calculation. Never manually compensate for a skipped first row. Do not silently change a frozen database snapshot. Give the exact input version and sample counts used in a plot or table. Use lookup only for readings explicitly named verbatim; for derived summaries page or analyze. Reports: set report_pages=[fig1,fig2,...], never patch savefig. Check returned pdfPages, cite only the saved card. For Bode identify frequency, phase and magnitude independently, including units, exact sheet/range and missing mappings. Never infer |Z| from phase or a visual reference. For uncertainty columns such as 均方差, verify definition, dimensions, independent replicates and design before comparing to a difference. Otherwise state only the observed minimum, no significance or overall optimum. Identify material, medium and independent variable of each paper separately; state transfer limits. FFT reconstruction is derived, not original pixels. Identify source, scale calibration and limitations. Candidate columns or frequencies do not verify a phase.';
module.exports={receipt,attempts,pageTarget,guidance};
