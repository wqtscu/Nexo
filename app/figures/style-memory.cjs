'use strict';

const {KEYS,TYPES}=require('./plot-skills.cjs');
const MARKERS=new Set(['none','o','s','^','v','D','d','*','+','x','.','P','X','<','>']);
const EXTRA_KINDS=['polarization','corrosion_rate','bode','mott_schottky','interferometry','coulombic_efficiency','voltage_time','current_time','dqdv','dvdq','energy','energy_efficiency'];
const KINDS=[...TYPES,...EXTRA_KINDS];
const VISUAL_KEYS=new Set([...KEYS,'palette','axes_gradient','width_mm','height_mm','margins','minor_ticks',
    'marker_face','label_font_pt','title_font_pt','tick_font_pt','tick_pad','legend_columns','legend_handle_length','series_colors',
    'legend_label_spacing','legend_handle_text_pad','legend_border_pad','legend_facecolor','legend_edgecolor']);

function chartKind(config, title, artifact) {
    if(KINDS.includes(config?.plot_type)) return config.plot_type;
    if(typeof artifact?.project?.chartKind==='string'&&artifact.project.chartKind.length<=60) return artifact.project.chartKind;
    if(/nyquist|奈奎斯特/i.test(title||'')) return 'nyquist';
    if(/腐蚀速率|corrosion.?rate/i.test(title||''))return 'corrosion_rate';
    if(/bode|波特/i.test(title||'')) return /幅值|模值|magnitude/i.test(title||'')?'bode_magnitude':'bode_phase';
    if(/tafel|极化曲线|动电位/i.test(title||'')) return 'polarization';
    if(/mott.schottky|m.s 曲线/i.test(title||'')) return 'mott_schottky';
    if(/白光干涉|interferometry/i.test(title||'')) return 'interferometry';
    const names=[['dqdv',/dQ\/dV|增量容量/i],['dvdq',/dV\/dQ|差分电压/i],['xrd',/\bxrd\b|衍射谱/i],
        ['cv',/循环伏安|\bcv\b/i],['gcd',/充放电曲线|\bgcd\b/i],['cycling_ce',/循环性能.*(?:效率|ce)/i],
        ['cycling',/循环性能|cycling performance/i],['rate',/倍率性能/],['heatmap',/热图|heatmap/i],
        ['bar',/柱状图|条形图|bar chart/i],['scatter',/散点图|scatter plot/i],['line',/折线图|line chart/i]];
    return names.find(([,test])=>test.test(title||''))?.[0]||null;
}

function capture(figure) {
    const {config,artifact,title}=figure;
    const kind=chartKind(config,title,artifact);
    if(!artifact||!kind||kind==='composition'||kind==='micrograph')throw Error('请先选择一张已生成并能识别图型的图');
    const recorded={...config.style,...artifact.project?.appearance};
    const style=Object.fromEntries(Object.entries(recorded).filter(([key])=>VISUAL_KEYS.has(key)));
    if(config.plot_type!=='custom'&&artifact.project?.series?.length){
        const colors=artifact.project.series.slice(0,60).map((item,index)=>{
            const selectors=[item.key,'curve:'+(index+1),item.legend_key,item.source_dataset_id,item.cell_id,'*'];
            return selectors.map(key=>config.style?.series_styles?.[key]?.color).find(Boolean)||
                selectors.map(key=>config.style?.colors?.[key]).find(Boolean)||style.series_colors?.[index]||null;
        });
        if(colors.some(Boolean))style.series_colors=colors;
    }
    if(config.plot_type==='custom'){
        const series=(artifact.project?.presentation||[]).flatMap(axis=>Array.isArray(axis.series)?axis.series:[]);
        const plotted=series.filter(item=>item.finite_points>0);
        const colors=[...new Set(plotted.map(item=>item.color?.slice(0,7)).filter(color=>/^#[0-9a-f]{6}$/i.test(color)))];
        if(colors.length)style.palette_colors=colors.slice(0,16);
        const markers=[...new Map(plotted.filter(item=>MARKERS.has(item.marker)&&item.marker!=='none')
            .map(item=>[item.color,item.marker])).values()];
        if(markers.length>1)style.series_markers=markers.slice(0,16);
        const widths=[...new Set(plotted.map(item=>item.linewidth))];
        if(widths.length===1&&widths[0]>=.1&&widths[0]<=8)style.line_pt=widths[0];
    }
    if(!Object.keys(style).length)throw Error('这张图缺少可复用的外观，请重新绘制后再记住');
    return {kind,style,sourceTitle:String(title||kind).slice(0,80),updatedAt:Date.now()};
}

function savedStyle(settings, kind) {
    return settings.plotStyleMemory?.find(item=>item.kind===kind)?.style||{};
}

function editedStyle(settings,kind){
    const entry=settings.plotStyleMemory?.find(item=>item.kind===kind);
    const reference=settings.styleReferences?.find(item=>item.kind===kind);
    if(reference&&reference.updatedAt>entry?.updatedAt&&reference.reference?.sha256!==entry.reference?.sha256)return {};
    return entry?.edited||{};
}

function codeStyle(style) {
    const {style:validate,LEGEND_POSITIONS}=require('./plot-skills.cjs');
    const input=Object.fromEntries(Object.entries(style).filter(([key,value])=>KEYS.includes(key)&&value!==null&&
        (key!=='legend'||LEGEND_POSITIONS.includes(value))&&(key!=='line_style'||value!=='auto')));
    // Old custom plots may carry renderer-only settings. Keep only the supported artist edits.
    return Object.fromEntries(Object.entries(input).filter(([key,value])=>{
        try{validate({[key]:value});return true;}catch{return false;}
    }));
}

module.exports={capture,chartKind,savedStyle,editedStyle,codeStyle,KINDS};
