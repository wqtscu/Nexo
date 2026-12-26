'use strict';
// Selection supplies context; explicit locks remain the authoritative constraints.
const NUMBER_KEYS=['xlabel_pad','ylabel_pad','title_pad','tick_pad','xtick_step','ytick_step','y2tick_step','legend_label_spacing','legend_handle_text_pad','legend_border_pad','legend_handle_length','legend_columns','legend_font_pt','width_mm','height_mm'];
const ARRAY_KEYS=['margins','legend_bbox','xlabel_position','ylabel_position','y2label_position','title_position'];
const OBJECT_KEYS=['series_axes','secondary_x'];const LIST_KEYS=['extra_y_axes','insets'];
const KEYS=[...NUMBER_KEYS,...ARRAY_KEYS,...OBJECT_KEYS,...LIST_KEYS,'legend','y2label','y2lim','y2ticks','y2scale'];
function patch(s,style,instruction){
 if(!s.artifact)throw Error('请先生成图表');
 if(!style||Array.isArray(style)||!Object.keys(style).length||Object.keys(style).some(k=>!KEYS.includes(k)))throw Error('布局工具仅接受间距、位置、刻度间隔、坐标轴和小图；不会修改原始数据');
 const text=String(instruction||'');
 const selected=JSON.stringify(s.selection||{});
 // Preservation clauses are not an instruction to change the named component.
 const active=text.split(/[，,。;；\n]/).filter(v=>!/(保持|保留|不要|不改|不动|不变|unchanged|preserve|keep|do not)/i.test(v)).join(' ');
 for(const key of Object.keys(style)){
  let allowed;
  if(key==='insets')allowed=/(小图|插图|嵌图|嵌入|放大|局部|inset|zoom)/i.test(active);
  else if([...OBJECT_KEYS,...LIST_KEYS,'y2label','y2lim','y2ticks','y2scale'].includes(key))allowed=/(坐标|左轴|右轴|双轴|纵轴|横轴|顶部|轴|axis|axes|scale)/i.test(active);
  else if(key.startsWith('legend'))allowed=/(图例|legend)/i.test(active)||/legend/.test(selected)&&/(间距|间隔|位置|移|排|列|字号|spacing|gap|move|position|column|font)/i.test(active);
  else if(['width_mm','height_mm','margins'].includes(key))allowed=/(画幅|画布|整图|尺寸|宽度|高度|留白|边距|边界|canvas|figure|width|height|margin)/i.test(active);
  else allowed=/(坐标|横轴|纵轴|[xy]轴|标题|刻度|标签|axis|axes|tick|label|title|横向|纵向)/i.test(active)||/(axes|spine_|axis_title|tick_|xlabel|ylabel|title)/.test(selected)&&/(间距|间隔|距离|挪|移|位置|spacing|gap|padding|move|position|interval)/i.test(active);
  if(!allowed)throw Error('请明确需要调整的间距或布局对象；选区仍保留，未修改其他对象');
 }
 return {style:structuredClone(style)};
}
module.exports={patch,KEYS,NUMBER_KEYS,ARRAY_KEYS,OBJECT_KEYS,LIST_KEYS};
