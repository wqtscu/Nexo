const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function seriesCatalog(session){
 const artifact=session.artifact;if(!artifact)return [];
 const catalog=artifact.project.resolved_template?.series_catalog||[];const labels=session.config.style.legend_labels||{};
 return artifact.project.series.map((s,i)=>{const resolved=catalog.find(x=>x.key===s.key);const original=session.config.plot_type==='gcd'?s.legend_key:s.key;const display=resolved?.display_label||labels[original]||labels[s.derived_id]||labels[s.source_dataset_id]||labels[s.cell_id]||labels['*']||original;return {...s,...resolved,index:i+1,display_label:display}});
}
function resolveSelectors(patch,series){
 const out=structuredClone(patch);const real=new Set(series.flatMap(s=>[s.key,s.cell_id,s.derived_id,s.source_dataset_id]));
 const names=new Map();for(const s of series){if(!s.display_label||s.display_label==='_nolegend_')continue;const keys=names.get(s.display_label)||[];keys.push(s.key);names.set(s.display_label,keys)}
 const expand=key=>real.has(key)||!names.has(key)?[key]:names.get(key);
 for(const field of ['colors','series_styles','legend_styles','legend_labels'])if(out.style?.[field]){
  const mapped={};for(const [selector,value] of Object.entries(out.style[field]))for(const key of expand(selector)){if(Object.hasOwn(mapped,key))throw Error('同一曲线的样式重复，请明确修改');mapped[key]=value}out.style[field]=mapped;
 }
 const scalar=value=>{const matches=expand(value);if(matches.length!==1)throw Error('这个显示名称对应多条曲线，请指定充电/放电或曲线序号');return matches[0]};
 for(const h of out.style?.point_highlights||[])h.series=h.series==='*'?'*':scalar(h.series);
 if(out.style?.point_labels?.series)out.style.point_labels.series=out.style.point_labels.series.flatMap(expand);
 for(const a of out.style?.annotations||[])if(a.point_ref)a.point_ref.series=scalar(a.point_ref.series);
 for(const a of out.style?.point_labels?.overrides||[])if(a.series!=='*')a.series=scalar(a.series);
 for(const a of out.style?.point_styles||[])if(a.series!=='*')a.series=scalar(a.series);
 for(const op of out.edit_operations||[]){if(op.values?.point_ref)op.values.point_ref.series=scalar(op.values.point_ref.series);if(['point_highlights','point_styles','point_label_overrides'].includes(op.target)&&op.values?.series&&op.values.series!=='*')op.values.series=scalar(op.values.series)}
 return out;
}
function describe(before,after){
 if(!before)return ['已生成新图'];const changed=[];
 if(before.plot_type!==after.plot_type)changed.push('图型');
 if(['mapping','analysis','filters','capacity_unit','y_mode','rate_axis','rate_presentation','cells','cycles','phases','reference_cycle','layers','derived_series'].some(k=>!equal(before[k],after[k])))changed.push('数据展示与选择');
 const styles=Object.keys(after.style).filter(k=>!equal(before.style?.[k],after.style[k]));
 const groups=[['坐标与刻度',/^(xlim|ylim|y2lim|.*ticks|.*tick_.*|.*scale|invert_|zero_y_min|show_top|show_right)/],['文字与字体',/^(title|xlabel|ylabel|y2label|label_|font_|tick_color)/],['图例',/^legend/],['曲线与数据点',/^(series_styles|colors|palette|marker|line_|point_highlights|point_styles)/],['标注',/^(annotations|point_labels|shapes)/],['尺寸与版式',/^(width_mm|height_mm|margins|background|axes_background|spine_|grid|phase_key)/]];
 for(const [label,re] of groups)if(styles.some(k=>re.test(k)))changed.push(label);
 const materialKeys=Object.keys(after.materials||{}).filter(k=>!equal(before.materials?.[k],after.materials[k]));
 if(materialKeys.some(k=>['overlay_color','contour_width'].includes(k)))changed.push('轮廓样式');
 if(materialKeys.some(k=>['view','scale_bar','label_peaks'].includes(k)))changed.push('表征图展示');
 if(materialKeys.some(k=>!['overlay_color','contour_width','view','scale_bar','label_peaks'].includes(k)))changed.push('材料分析参数');
 return changed.length?changed:styles.length?['图形样式']:[];
}
module.exports={seriesCatalog,resolveSelectors,describe};
