"""Portable rendering of saved GSAS-II results. No refinement during reproduction."""
import copy,json
from collections import OrderedDict
from pathlib import Path

def draw_plot(points,xlabel,ylabel,c,target,attribution=None):
    import visualizer as v
    from material_visualizer import asset
    info=json.loads(asset(target,'material_display.json').read_text())
    m=c['materials'];old=info['analysis_config']
    appearance={'label_peaks','show_refinement_metrics','show_bragg','show_difference'}
    if any(m.get(k)!=old.get(k) for k in set(m)|set(old) if k not in appearance):raise ValueError('精修参数已改变，请回到应用运行 GSAS-II；复现绘图不以旧结果冒充新精修')
    cfg=copy.deepcopy(c);cfg.pop('materials');cfg['plot_type']='line';cfg['analysis']={'color_map':'auto','color_range':None,'cell_labels':False,'color_label':None};cfg['mapping']={'x':'two_theta_deg','y':['intensity']}
    colors={'Observed':'#2F3C50','Calculated':'#C75A4A','Difference (offset)':'#506DA5'}
    styles={'Observed':{'line_style':'none','marker':'o','marker_pt':1.2,'marker_face':'none','marker_edge_pt':.4},'Calculated':{'line_pt':.8,'marker':'none'},'Difference (offset)':{'line_pt':.7,'marker':'none'}}
    grouped=OrderedDict()
    for p in points:grouped.setdefault(p['series'],[]).append(p)
    for name in grouped:
        if name.startswith('Bragg '):styles[name]={'line_style':'none','marker':'|','marker_pt':5,'color':'#4C897B'}
    st=cfg['style'];user_maps={k:copy.deepcopy(st[k]) for k in ('colors','series_styles','legend_labels','legend_styles')}
    choices={name:v.series_selectors(name,values,i,name) for i,(name,values) in enumerate(grouped.items())}
    for field,mapping in user_maps.items():
        unknown=[key for key in mapping if not any(key in selectors for selectors in choices.values())]
        if unknown:raise v.ValidationError('样式找不到对应曲线或图例：'+', '.join(unknown))
    visible=[name for name in grouped if (m.get('show_bragg',True) or not name.startswith('Bragg ')) and (m.get('show_difference',True) or name!='Difference (offset)')]
    # Resolve user selectors above template defaults. Installing default exact-name
    # keys first would incorrectly override an explicit wildcard or curve:N edit.
    # Resolve before hiding tracks, so a hidden track does not shift selector IDs.
    for field in user_maps:st[field]={}
    global_overrides={k:st[k] for k in ('line_pt','marker_pt') if st.get(k) is not None}
    global_overrides.update({k:st[k] for k in ('marker','line_style') if st.get(k) not in (None,'auto')})
    if st.get('marker_face') not in (None,'white'):global_overrides['marker_face']=st['marker_face']
    for name in visible:
        selectors=choices[name];base={**styles.get(name,{}),**global_overrides}
        color=next((user_maps['colors'][k] for k in selectors if k in user_maps['colors']),colors.get(name,base.get('color')))
        if color:base['color']=color
        st['series_styles'][name]={**base,**v.cascade(user_maps['series_styles'],selectors)}
        legend=v.cascade(user_maps['legend_styles'],selectors)
        if legend:st['legend_styles'][name]=legend
        label=next((user_maps['legend_labels'][k] for k in selectors if k in user_maps['legend_labels']),None)
        if label is not None:st['legend_labels'][name]=label
    if st['margins'] is None:st['margins']=[.15,.97,.18,.91]
    if m.get('show_refinement_metrics',True):
        metrics=info['metrics'];text=f"Rwp = {metrics['Rwp']:.2f}%    GOF = {metrics['GOF']:.2f}"
        st['annotations'].append({'text':text,'x':.02,'y':.97,'coordinate':'axes','font_pt':st['font_pt'] or 9,'color':'#404A55','ha':'left','va':'top'})
    shown=[p for p in points if p['series'] in visible]
    result=v.draw_plot(shown,xlabel,ylabel,cfg,target,attribution)
    result['rietveld_metrics']=info['metrics'];return result
