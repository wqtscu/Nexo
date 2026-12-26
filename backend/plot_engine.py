"""Battery plotting MVP. Scientific operations are deterministic and allowlisted.

The local engine performs no network calls. Models supply validated configuration only.
"""
from __future__ import annotations
import argparse, base64, copy, csv, hashlib, json, math, os, re, shutil, sys, uuid
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
import numpy as np
os.environ.setdefault('MPLCONFIGDIR',str(Path(__file__).resolve().parent/'.cache/matplotlib'))
import matplotlib
from visualizer import VERSION,PALETTES,TEMPLATES,PLOT_TYPES,ValidationError,draw_plot
from exporter import snapshot,prepare_fonts
ROOT=Path(__file__).resolve().parent
DEFAULT = {'schema_version':1,'plot_type':'cycling','template':'nature_compact',
 'current_unit':'A','capacity_unit':'mAh','y_mode':'capacity','reference_cycle':0,'rate_axis':'C','rate_presentation':'by_rate',
 'cells':[],'cycles':[],'phases':['charge','discharge'],'layers':[],'derived_series':[],
 'style':{'error_display':'bars','band_alpha':0.18,'step_where':'none','series_renderers':{},'series_axes':{},'extra_y_axes':[],'secondary_x':None,'insets':[],'palette':'accessible','legend':'upper right','line_pt':None,'font_pt':None,
 'width_mm':None,'height_mm':None,'xlim':None,'ylim':None,'legend_labels':{},
 'title':'','xlabel':None,'ylabel':None,'legend_title':'','legend_columns':1,'legend_font_pt':None,
 'title_font_pt':None,'label_font_pt':None,'tick_font_pt':None,'font_family':'Arial',
 'palette_colors':None,'minor_tick_length':None,'minor_tick_width':None,'xminortick_step':None,'yminortick_step':None,'y2minortick_step':None,'legend_pair_axes':False,'legend_border_pad':0.1,'legend_handle_text_pad':0.8,'rate_show_ce':False,'rate_annotations':True,'point_highlights':[],'point_styles':[],'segment_styles':[],'legend_styles':{},'marker':'auto','marker_pt':None,'marker_face':'white','line_style':'auto','colors':{},
 'font_weight':'normal','font_style':'normal','title_color':None,'label_color':None,'tick_color':None,
 'xlabel_pad':None,'ylabel_pad':None,'title_pad':None,'tick_length':None,'tick_width':None,'tick_pad':None,
 'xlabel_position':None,'ylabel_position':None,'y2label_position':None,'title_position':None,
 'xtick_labels':None,'ytick_labels':None,'y2tick_labels':None,'y2tick_rotation':0,
 'legend_title_font_pt':None,'legend_facecolor':'#ffffff','legend_edgecolor':'#333333','legend_alpha':1.0,
 'legend_handle_length':1.5,'legend_label_spacing':0.3,'gcd_legend_mode':'by_cycle',
 'component_styles':{},'series_styles':{},'grid':False,'grid_style':':','grid_alpha':0.25,'background':'#ffffff',
 'axes_background':'#ffffff','axes_gradient':None,'bar_gradient':None,'bar_edge_color':None,'bar_edge_pt':None,'series_markers':None,'series_colors':None,
 'minor_ticks':False,'spine_color':'#333333','spine_pt':None,'tick_direction':'out',
 'xticks':None,'yticks':None,'xscale':'linear','yscale':'linear','show_top':False,'show_right':False,
 'legend_frame':False,'legend_bbox':None,'annotations':[],'margins':None,'phase_key':True,'zero_y_min':False,'y2label':None,'y2lim':None,'y2ticks':None,'shapes':[],**{'xtick_step': None, 'ytick_step': None, 'y2tick_step': None, 'xtick_decimals': None, 'ytick_decimals': None, 'y2tick_decimals': None, 'xtick_rotation': 0, 'ytick_rotation': 0, 'invert_x': False, 'invert_y': False, 'y2scale': 'linear', 'point_labels': {'enabled': False, 'fields': ['y'], 'decimals': 2, 'every': 1, 'offset': [0, 6], 'font_pt': None, 'color': '#333333', 'series': [],'overrides': []}}}}


def digest(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def write_json(path, value):
    Path(path).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')

def validate_config(config):
    if not isinstance(config,dict) or set(config)-set(DEFAULT): raise ValidationError('配置含未知字段')
    c=copy.deepcopy(DEFAULT);c.update({k:v for k,v in config.items() if k!='style'})
    st=config.get('style',{})
    if not isinstance(st,dict) or set(st)-set(DEFAULT['style']): raise ValidationError('不允许的 style 字段')
    c['style'].update(st);st=c['style']
    from scientific_layout import validate as validate_layout
    validate_layout(st)
    if c['schema_version']!=1: raise ValidationError('未知 schema_version')
    for k,options in [('plot_type',PLOT_TYPES),('template',tuple(TEMPLATES)),('current_unit',('A','mA','uA')),('capacity_unit',('mAh','Ah','mAh_g')),('y_mode',('capacity','retention')),('rate_axis',('C','A')),('rate_presentation',('by_rate','by_cycle'))]:
        if c[k] not in options:raise ValidationError(f'{k} 只能是 {options}')
    if c['y_mode']=='retention' and c['plot_type']!='cycling':raise ValidationError('保持率仅用于循环性能')
    if type(c['reference_cycle']) is not int or c['reference_cycle']<0:raise ValidationError('基准循环需非负整数')
    if not isinstance(c['cells'],list) or any(not isinstance(x,str) for x in c['cells']):raise ValidationError('cells 必须是字符串列表')
    if not isinstance(c['cycles'],list) or any(type(x) is not int or x<0 for x in c['cycles']):raise ValidationError('cycles 需非负整数列表')
    if not isinstance(c['phases'],list) or not c['phases'] or any(x not in ('charge','discharge','rest') for x in c['phases']):raise ValidationError('未知 phase')
    enums={'palette':tuple(PALETTES),'legend':('upper right','upper left','lower right','lower left','center right','center left','upper center','lower center','center','best','none'),
    'marker':('auto','none','o','s','^','v','D','x','+','.','*','p','h','H','<','>','d','P','X'),'line_style':('auto','none','-','--',':','-.'),'grid_style':('-',':','--','-.'),'tick_direction':('in','out','inout'),
    'font_family':('Arial','DejaVu Sans','DejaVu Serif','DejaVu Sans Mono','Noto Sans SC','Arimo'),'font_weight':('normal','bold'),'font_style':('normal','italic'),'gcd_legend_mode':('by_cycle','by_phase'),'xscale':('linear','log'),'yscale':('linear','log'),'y2scale':('linear','log')}
    for k,v in enums.items():
        if st[k] not in v:raise ValidationError(f'未知 {k}')
    markers=st['series_markers']
    if markers is not None and (not isinstance(markers,list) or not 1<=len(markers)<=16 or any(m not in enums['marker'][1:] for m in markers)):
        raise ValidationError('系列标记需 1–16 个有效标记')
    for k,lo,hi in [('font_pt',5,36),('line_pt',0.1,8),('width_mm',25,400),('height_mm',20,300),('marker_pt',0,15),('spine_pt',0.1,5),('legend_font_pt',4,36),('title_font_pt',5,48),('label_font_pt',4,36),('tick_font_pt',4,30),('grid_alpha',0,1)]:
        v=st[k]
        if v is not None and (type(v) not in (int,float) or not math.isfinite(v) or not lo<=v<=hi):raise ValidationError(f'{k} 超出范围 [{lo},{hi}]')
    for k in ('grid','show_top','show_right','legend_frame','phase_key','zero_y_min','invert_x','invert_y','legend_pair_axes','rate_annotations','rate_show_ce','minor_ticks'):
        if type(st[k]) is not bool:raise ValidationError(f'{k} 需布尔值')
    for k,lo,hi in [('xlabel_pad',-100,100),('ylabel_pad',-100,100),('title_pad',-100,100),('tick_pad',-20,50),('tick_length',0,30),('tick_width',0.05,8),('legend_title_font_pt',4,48),('legend_alpha',0,1),('legend_handle_length',0,10),('legend_label_spacing',0,10),('legend_border_pad',0,5),('legend_handle_text_pad',0,5),('minor_tick_length',0,30),('minor_tick_width',0.05,8)]:
        v=st[k]
        if v is not None and (type(v) not in (int,float) or not math.isfinite(v) or not lo<=v<=hi):raise ValidationError(f'{k} 超出范围 [{lo},{hi}]')
    if st['palette_colors'] is not None and (not isinstance(st['palette_colors'],list) or not 1<=len(st['palette_colors'])<=100 or any(not isinstance(v,str) or not re.fullmatch('#[0-9a-fA-F]{6}',v) for v in st['palette_colors'])):raise ValidationError('自定义调色板需 1–100 个 #RRGGBB 颜色')
    colors=st['series_colors']
    if colors is not None and (not isinstance(colors,list) or not 1<=len(colors)<=60 or any(v is not None and (not isinstance(v,str) or not re.fullmatch('#[0-9a-fA-F]{6}',v)) for v in colors)):
        raise ValidationError('顺序配色需 1–60 个颜色或 null')
    for key in ('xminortick_step','yminortick_step','y2minortick_step'):
        v=st[key]
        if v is not None and (type(v) not in (int,float) or not math.isfinite(v) or v<=0):raise ValidationError('次刻度间隔需正数')
    for k in ['title_color','label_color','tick_color','legend_facecolor','legend_edgecolor']:
        if st[k] is not None and (not isinstance(st[k],str) or not re.fullmatch('#[0-9a-fA-F]{6}',st[k])):raise ValidationError(f'{k} 需 #RRGGBB')
    for k in ('title','xlabel','ylabel','y2label','legend_title'):
        v=st[k]
        if v is not None and (not isinstance(v,str) or len(v)>300 or any(ord(x)<32 and x!='\n' for x in v)):raise ValidationError('标题/标签需短文本')
    for key in ('axes_gradient','bar_gradient'):
        colors=st[key]
        if colors is not None and (not isinstance(colors,list) or not 2<=len(colors)<=8 or any(not isinstance(v,str) or not re.fullmatch('#[0-9a-fA-F]{6}',v) for v in colors)):
            raise ValidationError(f'{key} 需 2–8 个 #RRGGBB 颜色，或 null 关闭')
    if st['bar_edge_color'] is not None and (not isinstance(st['bar_edge_color'],str) or not re.fullmatch('#[0-9a-fA-F]{6}',st['bar_edge_color'])):
        raise ValidationError('柱边框颜色需 #RRGGBB')
    edge=st['bar_edge_pt']
    if edge is not None and (type(edge) not in (int,float) or not math.isfinite(edge) or not 0<=edge<=5):
        raise ValidationError('柱边框线宽需为 0–5 pt')
    for k in ('background','axes_background','spine_color','marker_face'):
        if st[k]!='none' and not re.fullmatch('#[0-9a-fA-F]{6}',st[k]) and st[k] not in ('white','black','series'):raise ValidationError(f'{k} 需六位十六进制颜色')
    for k in ('xlim','ylim','y2lim','legend_bbox','xticks','yticks','y2ticks','margins','xlabel_position','ylabel_position','y2label_position','title_position'):
        v=st[k]
        if v is None:continue
        if not isinstance(v,list) or not 1<=len(v)<=100 or any((x is not None or k not in ('xlim','ylim','y2lim')) and (type(x) not in (int,float) or not math.isfinite(x)) for x in v):raise ValidationError(f'{k} 需数字列表；范围端点可以为 null（自动）')
        if k in ('xlim','ylim','y2lim') and (len(v)!=2 or (all(x is not None for x in v) and v[0]>=v[1])):raise ValidationError(f'{k} 需两个递增端点；一个端点可为 null')
        if k=='legend_bbox' and (len(v)!=2 or any(abs(x)>2 for x in v)):raise ValidationError('图例坐标超出范围')
        if k.endswith('_position') and (len(v)!=2 or any(abs(x)>2 for x in v)):raise ValidationError('文字位置需两个 -2 到 2 的轴比例坐标')
        if k=='margins' and (len(v)!=4 or not 0<=v[0]<v[1]<=1 or not 0<=v[2]<v[3]<=1):raise ValidationError('margins 为 left,right,bottom,top')
    for k in ['xtick_labels','ytick_labels','y2tick_labels']:
        if st[k] is not None and (not isinstance(st[k],list) or not 1<=len(st[k])<=100 or any(not isinstance(v,str) or len(v)>100 for v in st[k])):raise ValidationError('刻度显示文字需短文本列表')
    if type(st['legend_columns']) is not int or not 1<=st['legend_columns']<=8:raise ValidationError('图例列数 1 到 8')
    for k in ('legend_labels','colors','series_styles','legend_styles'):
        if not isinstance(st[k],dict) or len(st[k])>100 or any(not isinstance(x,str) or len(x)>150 for x in st[k]):raise ValidationError(f'{k} 需有限映射')
    if any(not isinstance(v,str) or not v or len(v)>120 or any(ord(x)<32 for x in v) for v in st['legend_labels'].values()):raise ValidationError('图例标签需短文本')
    if any(not re.fullmatch('#[0-9a-fA-F]{6}',v) for v in st['colors'].values()):raise ValidationError('曲线颜色需 #RRGGBB')
    components=st['component_styles']
    if not isinstance(components,dict) or len(components)>500:raise ValidationError('组件样式最多 500 项')
    for gid,options in components.items():
        if not isinstance(gid,str) or not 1<=len(gid)<=180 or not isinstance(options,dict):raise ValidationError('组件样式无效')
        if set(options)-{'color','fill','visible','alpha','text','font_pt','rotation','line_pt','line_style','marker','marker_pt','marker_face','marker_edge','colormap'}:raise ValidationError('组件属性无效')
        for k,v in options.items():
            if k in ('color','fill','marker_face','marker_edge') and (not isinstance(v,str) or v not in ('none','white','black') and not re.fullmatch('#[0-9a-fA-F]{6}',v)):raise ValidationError('组件颜色无效')
            if k=='visible' and type(v) is not bool:raise ValidationError('组件 visible 需布尔值')
            if k in ('alpha','font_pt','rotation','line_pt','marker_pt'):
                lo,hi={'alpha':(0,1),'font_pt':(4,48),'rotation':(-360,360),'line_pt':(.1,8),'marker_pt':(0,20)}[k]
                if type(v) not in (int,float) or not math.isfinite(v) or not lo<=v<=hi:raise ValidationError('组件数值超出范围')
            if k=='text' and (not isinstance(v,str) or len(v)>300 or any(ord(x)<32 and x!='\n' for x in v)):raise ValidationError('组件文字无效')
            if k in ('line_style','marker') and (v not in enums[k] or v=='auto'):raise ValidationError('组件线型或标记无效')
            if k=='colormap' and v not in ('gray','viridis','magma','inferno','plasma','cividis','coolwarm','turbo'):raise ValidationError('组件色图无效')
    if not isinstance(st['point_styles'],list) or len(st['point_styles'])>100:raise ValidationError('最多 100 组单点样式')
    for point in st['point_styles']:
        if not isinstance(point,dict) or not isinstance(point.get('series'),str) or not point['series']:raise ValidationError('单点样式需真实曲线')
        indices=point.get('point_indices')
        if not (point.get('all') is True and indices is None) and (not isinstance(indices,list) or not indices or len(indices)>5000 or any(type(i) is not int or i<1 for i in indices) or len(set(indices))!=len(indices)):raise ValidationError('单点样式序号从 1 开始且不能重复')
        if ('all' in point and point['all'] is not True) or ('all' in point and indices is not None):raise ValidationError('整组点不能同时指定局部序号')
        if 'line_style' in point or 'line_pt' in point:raise ValidationError('单点仅编辑标记，线条样式需 series_styles')
    if not isinstance(st['segment_styles'],list) or len(st['segment_styles'])>100:raise ValidationError('最多 100 组局部线段样式')
    for entry in st['segment_styles']:
        if not isinstance(entry,dict) or set(entry)-{'series','segment_indices','color','line_pt','line_style','alpha','visible'} or not isinstance(entry.get('series'),str):raise ValidationError('线段样式格式无效')
        indices=entry.get('segment_indices')
        if not isinstance(indices,list) or not indices or len(indices)>5000 or any(type(i) is not int or i<1 for i in indices) or len(set(indices))!=len(indices):raise ValidationError('线段序号需从 1 开始且不重复')
    for v in [*st['series_styles'].values(),*st['legend_styles'].values(),*[{k:v for k,v in x.items() if k not in ('series','point_indices','all')} for x in st['point_styles']],*[{k:v for k,v in x.items() if k not in ('series','segment_indices')} for x in st['segment_styles']]]:
        if not isinstance(v,dict) or set(v)-{'color','marker_face','marker_edge','marker_edge_pt','marker_alpha','line_pt','line_style','marker','marker_pt','visible','alpha'}:raise ValidationError('未知曲线样式')
        if 'color' in v and not re.fullmatch('#[0-9a-fA-F]{6}',v['color']):raise ValidationError('无效曲线颜色')
        if 'marker_face' in v and v['marker_face'] not in ('white','none') and not re.fullmatch('#[0-9a-fA-F]{6}',v['marker_face']):raise ValidationError('标记颜色无效')
        if 'visible' in v and type(v['visible']) is not bool:raise ValidationError('visible 需布尔值')
        if 'alpha' in v and (type(v['alpha']) not in (int,float) or not math.isfinite(v['alpha']) or not 0<=v['alpha']<=1):raise ValidationError('曲线透明度 0–1')
        if 'marker_alpha' in v and (type(v['marker_alpha']) not in (int,float) or not math.isfinite(v['marker_alpha']) or not 0<=v['marker_alpha']<=1):raise ValidationError('数据点透明度 0–1')
        if 'marker_edge' in v and (not isinstance(v['marker_edge'],str) or not re.fullmatch('#[0-9a-fA-F]{6}',v['marker_edge'])):raise ValidationError('标记边缘颜色无效')
        if 'marker_edge_pt' in v and (type(v['marker_edge_pt']) not in (int,float) or not math.isfinite(v['marker_edge_pt']) or not 0<=v['marker_edge_pt']<=8):raise ValidationError('标记边缘线宽无效')
        for k,lo,hi in [('line_pt',0.1,8),('marker_pt',0,15)]:
            if k in v and (type(v[k]) not in (int,float) or not math.isfinite(v[k]) or not lo<=v[k]<=hi):raise ValidationError('曲线尺寸无效')
        for k in ('line_style','marker'):
            if k in v and v[k] not in enums[k]:raise ValidationError('曲线样式无效')
    if not isinstance(st['point_highlights'],list) or len(st['point_highlights'])>50:raise ValidationError('最多 50 组数据点标记')
    for h in st['point_highlights']:
        allowed={'series','point_indices','marker','color','fill','size_pt','line_pt','label'}
        if not isinstance(h,dict):raise ValidationError('point_highlights 格式需要对象数组')
        if set(h)-allowed:raise ValidationError('数据点标记未知字段 '+','.join(sorted(set(h)-allowed))+'；允许 '+','.join(sorted(allowed))+'；空心填充使用 fill:"none"')
        fill=h.get('fill','none')
        if not isinstance(fill,str) or (fill not in ('none','white') and not re.fullmatch('#[0-9a-fA-F]{6}',fill)):raise ValidationError('圈点 fill 需要 none、white 或十六进制颜色')
        if not isinstance(h.get('series'),str) or not h['series']:raise ValidationError('圈点需要指定曲线')
        indices=h.get('point_indices')
        if not isinstance(indices,list) or not 1<=len(indices)<=100 or any(type(i) is not int or i<1 for i in indices) or len(set(indices))!=len(indices):raise ValidationError('数据点序号从 1 开始且不能重复')
        if h.get('marker','o') not in enums['marker'] or h.get('marker','o') in ('auto','none'):raise ValidationError('数据点标记形状无效')
        if not isinstance(h.get('color','#ff0000'),str) or not re.fullmatch('#[0-9a-fA-F]{6}',h.get('color','#ff0000')):raise ValidationError('圈点颜色无效')
        for k,lo,hi,default in [('size_pt',1,60,12),('line_pt',.1,8,1.2)]:
            v=h.get(k,default)
            if type(v) not in (int,float) or not math.isfinite(v) or not lo<=v<=hi:raise ValidationError('圈点尺寸无效')
        if not isinstance(h.get('label',''),str) or len(h.get('label',''))>100:raise ValidationError('圈点图例需短文本')
    if not isinstance(st['annotations'],list) or len(st['annotations'])>50:raise ValidationError('最多 50 个标注')
    for a in st['annotations']:
        if not isinstance(a,dict) or set(a)-{'text','x','y','coordinate','font_pt','color','arrow_to','point_ref','offset','ha','va','rotation','font_weight','font_style','arrow_style','alpha','line_pt'} or not isinstance(a.get('text'),str) or len(a['text'])>200:raise ValidationError('标注格式错误')
        if a.get('coordinate','axes') not in ('axes','data','figure'):raise ValidationError('标注坐标 axes/data/figure')
        if 'line_pt' in a and (type(a['line_pt']) not in (int,float) or not .1<=a['line_pt']<=8):raise ValidationError('箭头线宽无效')
        if 'point_ref' in a:
            ref=a['point_ref']
            if not isinstance(ref,dict) or set(ref)!={'series','index'} or not isinstance(ref['series'],str) or not ref['series'] or type(ref['index']) is not int or ref['index']<1:raise ValidationError('标注 point_ref 需真实曲线与从 1 开始的点序号')
            if any(k in a for k in ['x','y','arrow_to']):raise ValidationError('数据点标注不能同时填写猜测的坐标')
        elif any(type(a.get(k)) not in (int,float) or not math.isfinite(a[k]) for k in ('x','y')):raise ValidationError('标注需有限坐标')
        if 'font_pt' in a and (type(a['font_pt']) not in (int,float) or not 4<=a['font_pt']<=36):raise ValidationError('标注字号无效')
        if 'color' in a and not re.fullmatch('#[0-9a-fA-F]{6}',a['color']):raise ValidationError('标注颜色无效')
        if 'arrow_to' in a and (not isinstance(a['arrow_to'],list) or len(a['arrow_to'])!=2 or any(type(x) not in (int,float) or not math.isfinite(x) for x in a['arrow_to'])):raise ValidationError('箭头目标无效')
        if 'offset' in a and (not isinstance(a['offset'],list) or len(a['offset'])!=2 or any(type(x) not in (int,float) or not math.isfinite(x) or abs(x)>500 for x in a['offset'])):raise ValidationError('标注偏移需两个 pt 数值')
        for k,choices in [('ha',['left','center','right']),('va',['top','center','bottom','baseline']),('font_weight',['normal','bold']),('font_style',['normal','italic']),('arrow_style',['->','-|>','<->','-'])]:
            if k in a and a[k] not in choices:raise ValidationError('未知标注 '+k)
        if 'rotation' in a and (type(a['rotation']) not in (int,float) or not math.isfinite(a['rotation']) or not -180<=a['rotation']<=180):raise ValidationError('标注角度无效')
        if 'alpha' in a and (type(a['alpha']) not in (int,float) or not math.isfinite(a['alpha']) or not 0<=a['alpha']<=1):raise ValidationError('标注透明度无效')
    if not isinstance(st['shapes'],list) or len(st['shapes'])>50:raise ValidationError('最多 50 个图形标记')
    for shape in st['shapes']:
        if not isinstance(shape,dict) or set(shape)-{'type','x','y','width','height','coordinate','color','fill','line_pt','alpha','line_style','points'} or shape.get('type') not in ('rectangle','ellipse','line','path'):raise ValidationError('无效图形标记')
        if any(type(shape.get(k)) not in (int,float) or not math.isfinite(shape[k]) for k in ('x','y','width','height')):raise ValidationError('标记需要有限坐标与尺寸')
        if shape.get('type')=='path' and (not isinstance(shape.get('points'),list) or not 2<=len(shape['points'])<=512 or any(not isinstance(p,list) or len(p)!=2 or any(type(v) not in (int,float) or not math.isfinite(v) for v in p) for p in shape['points'])):raise ValidationError('手绘路径需要 2–512 个有限坐标')
        if shape.get('type')!='path' and 'points' in shape:raise ValidationError('只有手绘路径可以使用 points')
        if shape.get('coordinate','axes') not in ('axes','data','figure'):raise ValidationError('标记坐标错误')
        for key in ('color','fill'):
            value=shape.get(key,'none' if key=='fill' else '#333333')
            if value!='none' and (not isinstance(value,str) or not re.fullmatch('#[0-9a-fA-F]{6}',value)):raise ValidationError('标记颜色错误')
        if 'line_pt' in shape and (type(shape['line_pt']) not in (int,float) or not .1<=shape['line_pt']<=8):raise ValidationError('标记线宽错误')
        if shape.get('line_style','-') not in ['-','--',':','-.']:raise ValidationError('标记线型无效')
        if 'alpha' in shape and (type(shape['alpha']) not in (int,float) or not math.isfinite(shape['alpha']) or not 0<=shape['alpha']<=1):raise ValidationError('标记透明度无效')
    for k in ('xtick_step','ytick_step','y2tick_step'):
        v=st[k]
        if v is not None and (type(v) not in (int,float) or not math.isfinite(v) or v<=0):raise ValidationError('刻度间隔必须为正数')
    for k in ('xtick_decimals','ytick_decimals','y2tick_decimals'):
        if st[k] is not None and (type(st[k]) is not int or not 0<=st[k]<=8):raise ValidationError('刻度小数位数 0–8')
    for k in ('xtick_rotation','ytick_rotation','y2tick_rotation'):
        if type(st[k]) not in (int,float) or not math.isfinite(st[k]) or not -180<=st[k]<=180:raise ValidationError('刻度角度 -180–180')
    pl=st['point_labels']
    if not isinstance(pl,dict) or set(pl)-{'enabled','fields','decimals','every','offset','font_pt','color','series','point_indices','ha','va','rotation','font_weight','font_style','overrides'}:raise ValidationError('点值标注需 point_labels 对象')
    pl={**DEFAULT['style']['point_labels'],**pl};st['point_labels']=pl
    if type(pl['enabled']) is not bool or not isinstance(pl['fields'],list) or not pl['fields'] or any(k not in ('x','y','rate','cycle') for k in pl['fields']):raise ValidationError('点值标注字段 x/y/rate/cycle')
    if type(pl['decimals']) is not int or not 0<=pl['decimals']<=8 or type(pl['every']) is not int or not 1<=pl['every']<=100000:raise ValidationError('点值小数位 0–8，采样间隔为正整数')
    if not isinstance(pl['offset'],list) or len(pl['offset'])!=2 or any(type(x) not in (int,float) or not math.isfinite(x) or abs(x)>200 for x in pl['offset']):raise ValidationError('点值偏移需两个有限 pt 数值')
    if pl['font_pt'] is not None and (type(pl['font_pt']) not in (int,float) or not 2<=pl['font_pt']<=36):raise ValidationError('点值字号 2–36')
    if not isinstance(pl['color'],str) or not re.fullmatch('#[0-9a-fA-F]{6}',pl['color']) or not isinstance(pl['series'],list) or any(not isinstance(x,str) for x in pl['series']):raise ValidationError('点值颜色或曲线列表无效')
    if 'point_indices' in pl and (not isinstance(pl['point_indices'],list) or len(pl['point_indices'])>300 or any(type(i) is not int or i<1 for i in pl['point_indices'])):raise ValidationError('标注点序号从 1 开始，最多 300 个')
    for k,choices in [('ha',['left','center','right']),('va',['top','center','bottom','baseline']),('font_weight',['normal','bold']),('font_style',['normal','italic'])]:
        if k in pl and pl[k] not in choices:raise ValidationError('未知点值 '+k)
    if 'rotation' in pl and (type(pl['rotation']) not in (int,float) or not math.isfinite(pl['rotation']) or not -180<=pl['rotation']<=180):raise ValidationError('点值角度无效')
    overrides=pl.get('overrides',[])
    if not isinstance(overrides,list) or len(overrides)>300:raise ValidationError('最多 300 组独立点值标注设置')
    identities=[]
    for item in overrides:
        if not isinstance(item,dict) or set(item)-{'series','index','offset','font_pt','color','ha','va','rotation','font_weight','font_style'} or not isinstance(item.get('series'),str) or not item['series'] or type(item.get('index')) is not int or item['index']<1:raise ValidationError('独立点值标注需曲线与从 1 开始的点序号')
        identities.append((item['series'],item['index']))
        if 'offset' in item and (not isinstance(item['offset'],list) or len(item['offset'])!=2 or any(type(x) not in (int,float) or not math.isfinite(x) or abs(x)>200 for x in item['offset'])):raise ValidationError('独立标注偏移需 pt 数值')
        if 'font_pt' in item and (type(item['font_pt']) not in (int,float) or not math.isfinite(item['font_pt']) or not 2<=item['font_pt']<=36):raise ValidationError('独立标注字号无效')
        if 'color' in item and (not isinstance(item['color'],str) or not re.fullmatch('#[0-9a-fA-F]{6}',item['color'])):raise ValidationError('独立标注颜色无效')
        for key,choices in [('ha',['left','center','right']),('va',['top','center','bottom','baseline']),('font_weight',['normal','bold']),('font_style',['normal','italic'])]:
            if key in item and item[key] not in choices:raise ValidationError('独立标注样式无效')
        if 'rotation' in item and (type(item['rotation']) not in (int,float) or not math.isfinite(item['rotation']) or not -180<=item['rotation']<=180):raise ValidationError('独立标注角度无效')
    if len(set(identities))!=len(identities):raise ValidationError('同一点的独立标注设置重复')
    if not isinstance(c['layers'],list) or len(c['layers'])>30:raise ValidationError('同一图最多 30 组输入数据')
    ids=[]
    for layer in c['layers']:
        if not isinstance(layer,dict) or set(layer)-{'dataset_id','label'} or not isinstance(layer.get('dataset_id'),str) or not layer['dataset_id']:raise ValidationError('图层仅含 dataset_id 和可选 label')
        ids.append(layer['dataset_id'])
        if 'label' in layer and (not isinstance(layer['label'],str) or len(layer['label'])>80):raise ValidationError('数据图层标签需短文本')
    if len(set(ids))!=len(ids):raise ValidationError('同一输入不能重复叠加；请用派生曲线表示变换')
    if not isinstance(c['derived_series'],list) or len(c['derived_series'])>20:raise ValidationError('最多 20 组派生曲线')
    for d in c['derived_series']:
        if not isinstance(d,dict) or set(d)-{'id','label','source','x_scale','x_offset','y_scale','y_offset'} or any(not isinstance(d.get(k),str) or not d[k] or len(d[k])>150 for k in ('id','label','source')):raise ValidationError('派生曲线需 id、label、source 和明确的线性变换')
        for k,default in [('x_scale',1),('x_offset',0),('y_scale',1),('y_offset',0)]:
            d.setdefault(k,default)
            if type(d[k]) not in (int,float) or not math.isfinite(d[k]) or abs(d[k])>1e12:raise ValidationError('派生变换仅接受有限常数')
    if len({d['id'] for d in c['derived_series']})!=len(c['derived_series']):raise ValidationError('派生曲线 ID 重复')
    return c

def merge_patch(base,patch):
    c=copy.deepcopy(base)
    for k,v in patch.items():
        if k=='edit_operations':continue
        if k=='style' and isinstance(v,dict):
            st=c.setdefault('style',{})
            for key,value in v.items():
                if key in ('series_styles','legend_styles','component_styles') and isinstance(value,dict) and value:
                    merged=copy.deepcopy(st.get(key,{}))
                    for selector,options in value.items():
                        if options is None:merged.pop(selector,None);continue
                        if not isinstance(options,dict):merged[selector]=options;continue
                        settings=merged.setdefault(selector,{})
                        for prop,item in options.items():
                            if item is None:settings.pop(prop,None)
                            else:settings[prop]=copy.deepcopy(item)
                    st[key]=merged
                elif key=='point_labels' and isinstance(value,dict) and value:
                    old=st.get(key,{});merged={**old,**copy.deepcopy(value)}
                    if value.get('overrides'):
                        entries=copy.deepcopy(old.get('overrides',[]))
                        for item in value['overrides']:
                            if not isinstance(item,dict):raise ValidationError('独立标注设置需对象')
                            pos=next((i for i,x in enumerate(entries) if (x.get('series'),x.get('index'))==(item.get('series'),item.get('index'))),None)
                            if pos is None:entries.append(copy.deepcopy(item))
                            else:entries[pos].update(copy.deepcopy(item))
                        merged['overrides']=entries
                    st[key]=merged
                elif key in ('legend_labels','colors','series_axes','series_renderers') and isinstance(value,dict) and value:
                    merged=copy.deepcopy(st.get(key,{}))
                    for selector,item in value.items():
                        if item is None:merged.pop(selector,None)
                        else:merged[selector]=copy.deepcopy(item)
                    st[key]=merged
                else:st[key]=copy.deepcopy(value)
        else: c[k]=v
    operations=patch.get('edit_operations',[])
    if not isinstance(operations,list) or len(operations)>100:raise ValidationError('组件操作最多 100 项')
    for op in operations:
        if not isinstance(op,dict) or set(op)-{'target','action','index','values'} or op.get('target') not in ['annotations','shapes','point_highlights','point_styles','point_label_overrides','derived_series','insets'] or op.get('action') not in ['add','update','remove']:raise ValidationError('组件操作格式错误')
        parent=c if op['target']=='derived_series' else c.setdefault('style',{})
        if op['target']=='point_label_overrides':items=parent.setdefault('point_labels',{}).setdefault('overrides',[])
        else:items=parent.setdefault(op['target'],[])
        if op['action']=='add':
            if not isinstance(op.get('values'),dict) or 'index' in op:raise ValidationError('新增组件需 values，不需序号')
            items.append(copy.deepcopy(op['values']))
        else:
            index=op.get('index')
            if type(index) is not int or not 1<=index<=len(items):raise ValidationError('组件序号不存在，序号从 1 开始')
            if op['action']=='remove':
                if 'values' in op:raise ValidationError('删除组件无需 values')
                items.pop(index-1)
            else:
                if not isinstance(op.get('values'),dict):raise ValidationError('更新组件需 values')
                for key,value in op['values'].items():
                    if value is None:items[index-1].pop(key,None)
                    else:items[index-1][key]=copy.deepcopy(value)
    return validate_config(c)

def load_data(path,metadata_path=None):
    path=Path(path).resolve()
    meta_path=Path(metadata_path).resolve() if metadata_path else path.with_suffix('.metadata.json')
    with meta_path.open(encoding='utf-8') as f: meta=json.load(f)
    for key in ('id','kind','source_url','license','capabilities'):
        if key not in meta or not meta[key]: raise ValidationError(f'元数据缺少 {key}')
    with path.open(encoding='utf-8-sig',newline='') as f:
        reader=csv.DictReader(f); fields=list(reader.fieldnames or []); rows=list(reader)
    if not rows: raise ValidationError('数据为空')
    specific=meta.get('capacity_basis')=='recorded_mAh_g'
    if specific and not meta.get('capacity_origin'):raise ValidationError('直接使用源比容量需要字段与单位来源')
    required={'cell_id','cycle_index'} | {'cycling_summary':{'discharge_capacity_mAh'},'timeseries':{'segment_id','phase','control','segment_time_s','voltage_V','capacity_mAh'},'cv':{'voltage_V','current_A'},'eis':{'frequency_Hz','z_real_Ohm','z_imag_Ohm'},'rate_summary':{'discharge_capacity_mAh','rate_C'},'gcd_curves':{'segment_id','phase','voltage_V','capacity_mAh'}}.get(meta['kind'],set())
    if specific:required={k.replace('_mAh','_mAh_g') if k.endswith('_mAh') else k for k in required}
    if meta['kind'] not in ('cycling_summary','timeseries','cv','eis','rate_summary','gcd_curves'): raise ValidationError('未知数据 kind')
    if not required<=set(fields): raise ValidationError(f'CSV 缺少字段: {sorted(required-set(fields))}')
    numeric=(required|set(fields)&{'current_A','charge_capacity_mAh','efficiency_percent','charge_energy_Wh','discharge_energy_Wh','rate_C','capacity_mAh_g','discharge_capacity_mAh_g','charge_capacity_mAh_g'})-{'cell_id','segment_id','phase','control'}
    for i,row in enumerate(rows,2):
        if None in row or any(row[k] in (None,'') for k in required): raise ValidationError(f'第 {i} 行缺字段或列数不符')
        for key in numeric|({'current_A'} if 'current_A' in fields else set()):
            if row.get(key,'')=='': continue
            try: value=float(row[key])
            except (TypeError,ValueError) as e: raise ValidationError(f'第 {i} 行 {key} 非数字') from e
            if not math.isfinite(value): raise ValidationError(f'第 {i} 行 {key} 非有限数')
            row[key]=value
        if specific:
            for key in ('capacity_mAh','discharge_capacity_mAh','charge_capacity_mAh'):
                if key+'_g' in row:row[key]=row[key+'_g'] # internal numerical carrier; source CSV retains truthful specific field names
        if meta['kind']=='gcd_curves':
            if not meta.get('cc_protocol_source'):raise ValidationError('GCD 曲线缺少恒流协议依据')
            row['control']='CC'
        if row['cycle_index']<0 or row['cycle_index']!=int(row['cycle_index']): raise ValidationError('循环号必须为非负整数')
        row['cycle_index']=int(row['cycle_index'])
        cap=row.get('discharge_capacity_mAh',row.get('capacity_mAh'))
        if cap is not None and cap<0: raise ValidationError('规范容量列必须非负；源 signed q 应另列保存')
    groups=defaultdict(list)
    for row in rows: groups[(row['cell_id'],row.get('segment_id','summary'),row['cycle_index'])].append(row)
    if meta['kind'] in ('cycling_summary','rate_summary'):
        if any(len(g)!=1 for g in groups.values()): raise ValidationError('同一电芯、循环号存在重复容量记录')
        by_cell=defaultdict(list)
        for row in rows: by_cell[row['cell_id']].append(row['cycle_index'])
        if any(np.any(np.diff(v)<=0) for v in by_cell.values()): raise ValidationError('容量表循环号未严格递增；程序不静默排序')
    elif meta['kind']=='timeseries':
        for key,g in groups.items():
            if any(row['phase'] not in ('charge','discharge','rest') or row['control'] not in ('CC','CV','rest') for row in g): raise ValidationError(f'{key}: 未知控制模式')
            if len({(r['phase'],r['control']) for r in g})!=1: raise ValidationError(f'{key}: 分段控制模式不一致')
            if np.any(np.diff([r['segment_time_s'] for r in g])<0): raise ValidationError(f'{key}: 分段时间倒退；禁止自动排序修复')
        # A global clock is optional, but if supplied it must not run backwards.
        if 'test_time_s' in fields:
            by_cell=defaultdict(list)
            for row in rows:
                try: t=float(row['test_time_s'])
                except ValueError as e: raise ValidationError('test_time_s 非数字') from e
                if not math.isfinite(t): raise ValidationError('test_time_s 非有限数')
                by_cell[row['cell_id']].append(t)
            if any(np.any(np.diff(v)<0) for v in by_cell.values()): raise ValidationError('全局时间倒退；禁止自动排序修复')
    return rows,meta,fields

def dataset_context(meta,fields,rows):
    return {'columns':fields,'capabilities':capabilities(meta,fields),'cells':sorted({r['cell_id'] for r in rows}),
            'cycles':sorted({r['cycle_index'] for r in rows}),'reviewed_rate_cycles':meta.get('rate_cycles',[]),
            'phases':sorted({r['phase'] for r in rows if r.get('phase')}),
            'instrument_reader':meta.get('neware',{}).get('reader'),
            'cycle_definition':meta.get('neware',{}).get('cycle_rule'),
            'paired_cycle_count':meta.get('neware',{}).get('paired_cycles'),
            'reconstructed_rows':meta.get('neware',{}).get('reconstructed_rows'),
            'has_recorded_specific_capacity':meta.get('capacity_basis')=='recorded_mAh_g' and bool(meta.get('capacity_origin')),
            'has_verified_mass':bool(meta.get('active_mass_g') and meta.get('active_mass_source')),
            'has_rate_definition':bool((meta.get('rate_reference_A') and meta.get('rate_reference_source')) or (meta.get('recorded_rate_C') and meta.get('rate_definition_source')))}

def capacity_scale(unit,meta):
    if meta.get('capacity_basis')=='recorded_mAh_g':
        if unit=='mAh_g' and meta.get('capacity_origin'):return 1.0,'Specific capacity (mAh g−1)'
        raise ValidationError('源数据只记录比容量且缺少活性物质质量，不能换算为 mAh/Ah；请保留 mAh/g')
    if unit=='mAh': return 1.0,'Capacity (mAh)'
    if unit=='Ah': return 0.001,'Capacity (Ah)'
    mass=meta.get('active_mass_g')
    if type(mass) not in (int,float) or not math.isfinite(mass) or mass<=0 or not meta.get('active_mass_source'):
        raise ValidationError('缺少有来源的正活性物质质量，不能计算 mAh/g')
    return 1/mass,'Specific capacity (mAh g−1)'

def rate_reference(meta):
    ref=meta.get('rate_reference_A')
    if type(ref) not in (int,float) or not math.isfinite(ref) or ref<=0 or not meta.get('rate_reference_source'):
        raise ValidationError('缺少有来源的倍率定义，不能标注 C-rate；可选择电流轴 A')
    return ref

def integrate_current(t_s,current_A):
    """Explicit utility; plots use recorded capacities, never silently this method."""
    t=np.asarray(t_s,dtype=float); i=np.asarray(current_A,dtype=float)
    if len(t)!=len(i) or len(t)<2 or not np.isfinite(t).all() or not np.isfinite(i).all() or np.any(np.diff(t)<=0):
        raise ValidationError('积分需要等长有限数组和严格递增时间')
    return float(np.trapezoid(i,t)/3600*1000)

def capabilities(meta,fields):
    caps=list(meta['capabilities']);f=set(fields)
    if meta.get('capacity_basis')=='recorded_mAh_g':f|={k[:-2] for k in f if k.endswith('_mAh_g')}
    if meta['kind']=='timeseries' and 'current_A' not in f and not meta.get('protocol_current_A'):caps=[x for x in caps if x not in ('gcd','rate','current_time')]
    if meta['kind']=='gcd_curves':caps+=['gcd','dqdv','dvdq']
    if meta['kind']=='timeseries' and not meta.get('neware'):
        caps+=['voltage_time','dqdv','dvdq']
        if 'current_A' in f:caps+=['current_time']
    if meta['kind']=='cycling_summary':
        if ('efficiency_percent' in f and meta.get('efficiency_definition')) or ('charge_capacity_mAh' in f and meta.get('ce_pairing')):caps+=['coulombic_efficiency','cycling_ce']
        if 'discharge_energy_Wh' in f:caps+=['energy']
        if {'charge_energy_Wh','discharge_energy_Wh'}<=f and meta.get('ce_pairing'):caps+=['energy_efficiency']
    return list(dict.fromkeys(caps))

def compute_extra(rows,meta,c):
    selected=[r for r in rows if (not c['cells'] or r['cell_id'] in c['cells']) and (not c['cycles'] or r['cycle_index'] in c['cycles'])]
    if not selected:raise ValidationError('筛选后无数据')
    if c['cells'] and set(c['cells'])-set(r['cell_id'] for r in rows):raise ValidationError('电芯不存在')
    if c['cycles'] and set(c['cycles'])-set(r['cycle_index'] for r in rows):raise ValidationError('循环不存在')
    out=[];warnings=list(meta.get('warnings',[]));kind=c['plot_type']
    if kind in ('cycling_ce','coulombic_efficiency','energy','energy_efficiency'):
        for r in selected:
            if kind in ('cycling_ce','coulombic_efficiency'):
                if 'efficiency_percent' in r and meta.get('efficiency_definition'):y=r['efficiency_percent']
                else:
                    if not meta.get('ce_pairing') or r.get('charge_capacity_mAh',0)<=0:raise ValidationError('CE 需要确认同一循环充放电配对和正充电容量')
                    y=100*r['discharge_capacity_mAh']/r['charge_capacity_mAh']
            elif kind=='energy':y=r['discharge_energy_Wh']
            else:
                if not meta.get('ce_pairing') or r.get('charge_energy_Wh',0)<=0:raise ValidationError('能量效率需要明确配对和正充电能量')
                y=100*r['discharge_energy_Wh']/r['charge_energy_Wh']
            if kind=='cycling_ce':
                scale,_=capacity_scale(c['capacity_unit'],meta);out.append({'series':r['cell_id']+' capacity','cell_id':r['cell_id'],'cycle_index':r['cycle_index'],'phase':'discharge','axis':'left','x':r['cycle_index'],'y':r['discharge_capacity_mAh']*scale})
            out.append({'series':r['cell_id']+' CE' if kind=='cycling_ce' else r['cell_id'],'axis':'right' if kind=='cycling_ce' else 'left','cell_id':r['cell_id'],'cycle_index':r['cycle_index'],'phase':'discharge','x':r['cycle_index'],'y':y})
        xlabel='Cycle number';ylabel={'cycling_ce':capacity_scale(c['capacity_unit'],meta)[1] if kind=='cycling_ce' else '', 'coulombic_efficiency':'Coulombic efficiency (%)','energy':'Discharge energy (Wh)','energy_efficiency':'Energy efficiency (%)'}[kind]
    elif kind in ('cv','nyquist','bode_magnitude','bode_phase'):
        for r in selected:
            if kind=='cv':x,y=r['voltage_V'],r['current_A']*{'A':1,'mA':1000,'uA':1e6}[c['current_unit']]
            else:
                if meta.get('imaginary_convention') not in ('signed','negative'):raise ValidationError('EIS 需要确认虚部符号定义 signed/negative')
                im=r['z_imag_Ohm'] if meta['imaginary_convention']=='signed' else -r['z_imag_Ohm']
                if r['frequency_Hz']<=0:raise ValidationError('频率必须为正')
                x,y=(r['z_real_Ohm'],-im) if kind=='nyquist' else (r['frequency_Hz'], math.hypot(r['z_real_Ohm'],im) if kind=='bode_magnitude' else math.degrees(math.atan2(im,r['z_real_Ohm'])))
            out.append({'series':f"{r['cell_id']} · {r['cycle_index']}",'cell_id':r['cell_id'],'cycle_index':r['cycle_index'],'phase':'measurement','x':x,'y':y})
        xlabel,ylabel={'cv':('Potential (V)','Current ('+c['current_unit']+')'), 'nyquist':("Z′ (Ω)","−Z″ (Ω)"),'bode_magnitude':('Frequency (Hz)','|Z| (Ω)'),'bode_phase':('Frequency (Hz)','Phase (deg)')}[kind]
    else:
        groups=defaultdict(list)
        for r in selected:
            if r['phase'] in c['phases'] and (kind in ('voltage_time','current_time') or r['control']=='CC'):groups[(r['cell_id'],r['cycle_index'],r['segment_id'],r['phase'])].append(r)
        skipped=0
        for (cell,cyc,seg,phase),g in groups.items():
            if kind in ('voltage_time','current_time'):
                for r in g:out.append({'series':f'{cell} · {cyc} · {phase} · {seg}','cell_id':cell,'cycle_index':cyc,'phase':phase,'x':r['segment_time_s'],'y':r['voltage_V'] if kind=='voltage_time' else r['current_A']*{'A':1,'mA':1000,'uA':1e6}[c['current_unit']]})
            else:
                scale,label=capacity_scale(c['capacity_unit'],meta)
                if any(b['capacity_mAh']<a['capacity_mAh'] for a,b in zip(g,g[1:])):raise ValidationError('导数段容量倒退，请显式分段')
                for a,b in zip(g,g[1:]):
                    dv=b['voltage_V']-a['voltage_V'];dq=(b['capacity_mAh']-a['capacity_mAh'])*scale
                    # Neighboring finite differences only. No smoothing, interpolation or model-estimated values.
                    denom=dv if kind=='dqdv' else dq
                    epsilon=1e-6 if kind=='dqdv' else 1e-6*scale
                    if abs(denom)<=epsilon:skipped+=1;continue
                    out.append({'series':f'{cell} · {cyc} · {phase} · {seg}','cell_id':cell,'cycle_index':cyc,'phase':phase,'x':(a['voltage_V']+b['voltage_V'])/2 if kind=='dqdv' else ((a['capacity_mAh']+b['capacity_mAh'])/2-g[0]['capacity_mAh'])*scale,'y':dq/dv if kind=='dqdv' else dv/dq})
        if skipped:warnings.append(f'{skipped} adjacent pairs have near-zero denominator and are excluded; fixed epsilon recorded, no smoothing.')
        unit={'mAh':'mAh','Ah':'Ah','mAh_g':'mAh g−1'}[c['capacity_unit']]
        xlabel,ylabel={'voltage_time':('Segment time (s)','Voltage (V)'), 'current_time':('Segment time (s)','Current ('+c['current_unit']+')'), 'dqdv':('Voltage (V)',f'dQ/dV ({unit} V−1)'), 'dvdq':(f'Capacity ({unit})',f'dV/dQ (V / {unit})')}[kind]
    if not out or any(not math.isfinite(r['x']) or not math.isfinite(r['y']) for r in out):raise ValidationError('没有有限的绘图数据')
    return out,xlabel,ylabel,warnings

def compute(rows,meta,config):
    c=validate_config(config)
    if c['plot_type'] not in capabilities(meta,list(rows[0])): raise ValidationError('数据没有经审核的此图型 capability')
    if meta.get('neware',{}).get('adapter')=='neware-adapter/1.0' and c['plot_type'] in ('cycling','cycling_ce','coulombic_efficiency','energy','energy_efficiency'):
        from neware_io import summarize
        summary,_=summarize(rows)
        if not summary:raise ValidationError('新威记录没有已闭合并可配对的充放电循环')
        summary_meta={**meta,'kind':'cycling_summary','ce_pairing':'Closed chronological charge then discharge; sum recorded terminal accumulators once per step'}
        summary_meta.pop('neware',None)
        return compute(summary,summary_meta,c)
    if c['plot_type'] not in ('cycling','rate','gcd'):return compute_extra(rows,meta,c)
    if c['plot_type']=='rate' and c['style'].get('rate_show_ce') and meta['kind']!='rate_summary':raise ValidationError('倍率 CE 需要已审核的倍率/效率汇总数据')
    scale,label=capacity_scale(c['capacity_unit'],meta)
    if c['cells'] and set(c['cells'])-set(r['cell_id'] for r in rows): raise ValidationError('选中了不存在的电芯')
    allrows=rows
    rows=[r for r in rows if (not c['cells'] or r['cell_id'] in c['cells']) and (not c['cycles'] or r['cycle_index'] in c['cycles'])]
    if c['cycles'] and set(c['cycles'])-set(r['cycle_index'] for r in rows): raise ValidationError('选中了不存在的循环号')
    if not rows: raise ValidationError('筛选后无数据')
    out=[]; warnings=list(meta.get('warnings',[]))
    if c['plot_type']=='cycling':
        if meta['kind'] not in ('cycling_summary','rate_summary'): raise ValidationError('循环性能需导入已审核的容量汇总表')
        reference={r['cell_id']:r['discharge_capacity_mAh'] for r in allrows if r['cycle_index']==c['reference_cycle']}
        for r in rows:
            if c['y_mode']=='retention':
                if reference.get(r['cell_id'],0)<=0: raise ValidationError('保持率缺少选定基准循环的有效容量')
                y=r['discharge_capacity_mAh']/reference[r['cell_id']]*100
            else: y=r['discharge_capacity_mAh']*scale
            out.append({'series':r['cell_id'],'x':r['cycle_index'],'y':y,'phase':'discharge','cycle_index':r['cycle_index']})
        xlabel='Completed drive cycles' if 'drive' in meta.get('cycle_meaning','').lower() else 'Cycle number'
        ylabel='Capacity retention (%)' if c['y_mode']=='retention' else 'Discharge '+label[0].lower()+label[1:]
    elif c['plot_type']=='rate' and meta['kind']=='rate_summary':
        if not meta.get('recorded_rate_C') or not meta.get('rate_definition_source'):raise ValidationError('源倍率汇总缺少倍率定义来源')
        for r in rows:
            if r['cycle_index'] not in meta.get('rate_cycles',[]):continue
            if c['rate_axis']=='C':value=r['rate_C']
            elif 'current_A' in r:value=abs(r['current_A'])
            else:raise ValidationError('比容量倍率表没有实测电流，不能换成 A')
            out.append({'series':r['cell_id'],'cell_id':r['cell_id'],'x':r['cycle_index'] if c['rate_presentation']=='by_cycle' else value,'rate_value':value,'y':r['discharge_capacity_mAh']*scale,'phase':'discharge','cycle_index':r['cycle_index']})
        if c['style'].get('rate_show_ce'):
            if not meta.get('efficiency_definition'):raise ValidationError('倍率效率右轴需要已审核的效率字段与定义')
            for point in out:point['axis']='left';point['series']=point['cell_id']+' capacity'
            for row in rows:
                if row.get('efficiency_percent','')=='':continue
                if row['cycle_index'] not in meta.get('rate_cycles',[]):continue
                value=row['rate_C'] if c['rate_axis']=='C' else abs(row['current_A'])
                out.append({'series':row['cell_id']+' CE','cell_id':row['cell_id'],'axis':'right','x':row['cycle_index'] if c['rate_presentation']=='by_cycle' else value,'rate_value':value,'y':row['efficiency_percent'],'phase':'discharge','cycle_index':row['cycle_index']})
        xlabel='Cycle number' if c['rate_presentation']=='by_cycle' else ('Discharge rate (C)' if c['rate_axis']=='C' else 'Discharge current (A)');ylabel=label
    else:
        groups=defaultdict(list)
        for r in rows:
            if r['control']=='CC' and r['phase'] in c['phases']: groups[(r['cell_id'],r['cycle_index'],str(r['segment_id']),r['phase'])].append(r)
        if not groups: raise ValidationError('筛选后没有 CC 段')
        if c['plot_type']=='rate':
            if not meta.get('rate_cycles'): raise ValidationError('倍率性能需要审核过的 rate_cycles，不能从文件名推测')
            ref=rate_reference(meta) if c['rate_axis']=='C' else 1.0
            seen=set()
            for (cell,cyc,seg,phase),g in groups.items():
                if phase!='discharge' or cyc not in meta['rate_cycles']: continue
                if (cell,cyc) in seen: raise ValidationError('一个倍率循环包含多个 CC 放电段，缺少明确汇总规则，无法绘制倍率性能')
                seen.add((cell,cyc))
                if any(r.get('current_A','')=='' for r in g): raise ValidationError('倍率性能缺少实测电流')
                currents=np.abs([r['current_A'] for r in g]); current=float(np.median(currents))
                if current<=0 or np.max(np.abs(currents-current))>0.01*current: raise ValidationError('标注 CC 的放电电流变化超过 1%')
                x=current/ref
                reported=meta.get('rate_labels',{}).get(str(cyc))
                if c['rate_axis']=='C' and reported is not None:
                    if abs(x-reported)>0.02*reported: raise ValidationError('实测电流与源倍率定义冲突')
                    x=reported
                # Accumulator belongs to a reviewed whole discharge phase. Do not sum per-step maxima.
                y=max(r['capacity_mAh'] for r in g)*scale
                out.append({'series':cell,'cell_id':cell,'x':cyc if c['rate_presentation']=='by_cycle' else x,'rate_value':x,'y':y,'phase':phase,'cycle_index':cyc,'current_A':current,'segment_id':seg})
            xlabel='Cycle number' if c['rate_presentation']=='by_cycle' else ('Discharge rate (C)' if c['rate_axis']=='C' else 'Discharge current (A)'); ylabel='Discharge '+label[0].lower()+label[1:]
        else:
            for (cell,cyc,seg,phase),g in groups.items():
                if len(g)<2: continue
                # Each CC segment gets its own explicitly zeroed capacity axis; original remains in source CSV.
                q0=g[0]['capacity_mAh']
                if np.any(np.diff([r['capacity_mAh'] for r in g])<-1e-6): raise ValidationError('CC 段容量累加器发生重置，需显式分段')
                values=[r.get('current_A','') for r in g]
                if meta['kind']=='gcd_curves':pass
                elif any(v=='' for v in values):
                    if not meta.get('protocol_current_A'): raise ValidationError('CC 无实测电流，也无明确协议电流来源')
                else:
                    current=float(np.median(np.abs(values)))
                    if current<=0 or np.max(np.abs(np.abs(values)-current))>0.01*current: raise ValidationError('标注 CC 的电流变化超过 1%')
                for r in g:
                    out.append({'series':f'{cell} · {cyc} · {phase} · {seg}','x':(r['capacity_mAh']-q0)*scale,'y':r['voltage_V'],
                                'phase':phase,'cell_id':cell,'cycle_index':cyc,'segment_id':seg,'source_row':r.get('source_row','')})
            xlabel=label; ylabel='Voltage (V)'
    if not out: raise ValidationError('没有可绘制的有效数据')
    for key,axis in [('xlim','x'),('ylim','y')]:
        lim=c['style'][key]
        if lim and any((lim[0] is not None and r[axis]<lim[0]) or (lim[1] is not None and r[axis]>lim[1]) for r in out): warnings.append(f'{key} clips measured data; explicit configuration recorded.')
    return out,xlabel,ylabel,warnings

def portable_source(origin, name, fingerprint):
    """Keep only the fields that can safely travel with a public figure."""
    origin = origin or {}
    if not re.fullmatch('[0-9a-f]{64}', str(origin.get('sha256', ''))):
        origin = {'name': name, 'sha256': fingerprint}
    basename = str(origin.get('name') or name).replace('\\', '/').rsplit('/', 1)[-1]
    safe = {'name': re.sub(r'[\x00-\x1f]', ' ', basename)[:300], 'sha256': origin['sha256']}
    for field in ('sheet', 'range'):
        if origin.get(field):
            safe[field] = str(origin[field])[:300]
    return safe


def seal_sources(target, origins, method='config', reference=None):
    record = {'v': 1, 'sources': origins, 'script': digest(target/'config.json'), 'method': method}
    if (target/'plot_data.csv').is_file():
        record['data'] = digest(target/'plot_data.csv')
    if reference and re.fullmatch('[0-9a-f]{64}', str(reference.get('sha256', ''))):
        record['reference'] = portable_source(reference, 'reference', reference['sha256'])
    payload = base64.urlsafe_b64encode(json.dumps(record, ensure_ascii=False, separators=(',', ':')).encode()).decode().rstrip('=')
    record['id'] = hashlib.sha256(payload.encode()).hexdigest()
    record['token'] = 'NEXO1.' + record['id'] + '.' + payload
    return record


def source_manifest(target, sources, inputs):
    origins = []
    for src, item in zip(sources, inputs, strict=True):
        item['origin'] = portable_source(src.get('origin'), src['path'], item['input_sha256'])
        origins.append(dict(item['origin'], input=item['input_sha256']))
    return seal_sources(target, origins, reference=sources[0].get('style_reference'))


def render(data_path,config,outdir,metadata_path=None,instruction='',provider='local',parent_project=None,inputs=None):
    c=validate_config(config);sources=inputs or [{'path':str(data_path),'metadata':str(metadata_path) if metadata_path else None,'dataset_id':'primary'}]
    if not sources or len(sources)>30:raise ValidationError('输入数据列表为空或过多')
    points=[];warnings=[];loaded=[];xlabel=ylabel=None
    for index,src in enumerate(sources):
        rows,meta,fields=load_data(src['path'],src.get('metadata'))
        values,xl,yl,ws=compute(rows,meta,c)
        if xlabel is not None and (xl!=xlabel or yl!=ylabel):raise ValidationError('各输入的坐标物理量不一致，无法叠加')
        xlabel,ylabel=xl,yl;warnings.extend(ws)
        label=src.get('label') or meta.get('title',meta['id']);loaded.append((src,meta))
        for v in values:
            v['source_dataset_id']=src['dataset_id'];v.setdefault('source_series',v['series']);v['source_label']=label
            if c['plot_type']=='gcd':v.setdefault('legend_key',v['cell_id']+', cycle '+str(v['cycle_index']))
        if len(sources)>1:
            prefix=str(index+1)+' '+label
            for v in values:
                v['series']=prefix+' · '+v['series']
                v['legend_key']=prefix+' · '+v['cell_id']+', cycle '+str(v['cycle_index']) if c['plot_type']=='gcd' else v['series']
        points.extend(values)
    original=list(points)
    for d in c['derived_series']:
        matched=[p for p in original if d['source']=='*' or d['source'] in (p['series'],p.get('source_series'),p.get('source_dataset_id'),p.get('cell_id'))]
        if not matched:raise ValidationError('派生曲线找不到对应的原始曲线：'+d['source'])
        for p in matched:
            q={**p,'series':p['series']+' · '+d['label']+' (derived)','derived_id':d['id'],'source_series':p['series'],'base_x':p['x'],'base_y':p['y'],
               'x':p['x']*d['x_scale']+d['x_offset'],'y':p['y']*d['y_scale']+d['y_offset']}
            q['legend_key']=p.get('legend_key',p['cell_id']+', cycle '+str(p['cycle_index']))+' · '+d['label']+' (derived)'
            if not math.isfinite(q['x']) or not math.isfinite(q['y']):raise ValidationError('派生计算结果不是有限值')
            points.append(q)
        warnings.append('Explicit derived series '+d['label']+': x = base_x * '+str(d['x_scale'])+' + '+str(d['x_offset'])+'; y = base_y * '+str(d['y_scale'])+' + '+str(d['y_offset'])+'; not measured experimental data.')
    target=Path(outdir).resolve(); target.mkdir(parents=True,exist_ok=False)
    sources_manifest=[]
    for i,(src,m) in enumerate(loaded):
        if i==0:raw='input.csv';metadata='metadata.json'
        else:
            (target/'inputs').mkdir(exist_ok=True);(target/'input_metadata').mkdir(exist_ok=True)
            raw='inputs/input_'+str(i+1)+'.csv';metadata='input_metadata/experiment_'+str(i+1)+'.json'
        shutil.copy2(src['path'],target/raw);write_json(target/metadata,m)
        sources_manifest.append({'dataset_id':src['dataset_id'],'label':src.get('label') or m.get('title',m['id']),'data':raw,'metadata':metadata,'input_sha256':digest(target/raw),'metadata_sha256':digest(target/metadata),'source_url':m['source_url'],'license':m['license']})
    meta=loaded[0][1]

    write_json(target/'config.json',c)
    fields_out=list(dict.fromkeys(k for row in points for k in row))
    with (target/'plot_data.csv').open('w',newline='',encoding='utf-8') as f:
        w=csv.DictWriter(f,fields_out); w.writeheader(); w.writerows(points)
    prepare_fonts(target,c,[xlabel,ylabel]+[str(v) for row in points for v in row.values() if isinstance(v,str)])
    attribution='\n'.join('Data: '+m.get('title',m['id'])+'; Source: '+m['source_url']+'; License: '+m['license'] for _,m in loaded)
    if any(m['id'].startswith('oxford') for _,m in loaded):attribution+='\nContains information from Oxford Battery Degradation Dataset 1, DOI 10.5287/bodleian:KO2kdmYGg, ODbL 1.0 https://opendatacommons.org/licenses/odbl/1-0/; individual contents DbCL 1.0. Cite Christoph R. Birkl, Diagnosis and Prognosis of Degradation in Lithium-Ion Batteries, PhD thesis, Oxford, 2017.'
    # The recipe travels with both figures and numerical exports. The exact
    # attribution string also goes into plot_spec so replay is deterministic.
    provenance=source_manifest(target,[src for src,_ in loaded],sources_manifest)
    attribution+='\n'+provenance['token']
    tpl=draw_plot(points,xlabel,ylabel,c,target,attribution)
    grouped=defaultdict(list)
    for point in points:grouped[point['series']].append(point)
    reproducibility=snapshot(target,points,xlabel,ylabel,c,attribution)
    project={'embedded_attribution':True,'provenance':provenance,'project_version':2,'reproducibility':reproducibility,'calculation_version':VERSION,'created_utc':datetime.now(timezone.utc).isoformat(),
             'data':'input.csv','metadata':'metadata.json','config':'config.json','instruction':instruction,'provider':provider,'inputs':sources_manifest,'derived_series':c['derived_series'],
             'cloud_payload_scope':'instruction, current config and column/cell/cycle metadata; optionally the current figure preview when user enables vision; no raw CSV rows',
             'input_sha256':digest(target/'input.csv'),'metadata_sha256':digest(target/'metadata.json'),
             'plot_data_sha256':digest(target/'plot_data.csv'),'config_sha256':digest(target/'config.json'),
             'parent_project_sha256':digest(parent_project) if parent_project else None,
             'warnings':warnings,'calculations':{'capacity':meta.get('capacity_origin'),'gcd':'CC only; segment capacity zeroed at first selected row; CV omitted',
                'rate':'reviewed rate_cycles; max recorded whole-discharge accumulator; no replicate error bars',
                'retention':'100 * Q(cycle) / Q(reference_cycle)', 'smoothing':False,'interpolation':False,'ce':'recorded CE or 100*Qd/Qc with verified pairing','derivatives':'adjacent finite difference; epsilon 1e-6 V or 1e-6 mAh; signed slopes; no smoothing','eis':'Nyquist uses explicit signed/negative imaginary convention; Bode magnitude hypot and phase atan2 in degrees'},
             'series':[{'key':key,'legend_key':g[0].get('legend_key',f"{g[0]['cell_id']}, cycle {g[0]['cycle_index']}") if c['plot_type']=='gcd' else key,'points':len(g),'source_dataset_id':g[0].get('source_dataset_id'),'cell_id':g[0].get('cell_id'),'derived_id':g[0].get('derived_id')} for key,g in grouped.items()],
             'resolved_template':tpl,'environment':{'python':sys.version.split()[0],'numpy':np.__version__,'matplotlib':matplotlib.__version__}}
    write_json(target/'project.json',project)
    caption=f"Data: {meta.get('title',meta['id'])}\nSource: {meta['source_url']}\nCreator: {meta.get('creator','See cited dataset author record')}\nLicense: {meta['license']}\nConditions: {meta.get('conditions','See reviewed metadata')}\nPlot: {c['plot_type']}; capacity unit: {c['capacity_unit']}; cells: {c['cells'] or 'all available'}; cycles: {c['cycles'] or 'all reviewed available'}\nCapacity method: {meta.get('capacity_origin','See input/metadata')}\nNo smoothing, interpolated data, automatic outlier deletion or inferred active-material mass.\n"
    if meta['id'].startswith('oxford'):
        caption+='Contains information from Oxford Battery Degradation Dataset 1, DOI 10.5287/bodleian:KO2kdmYGg, available under the Open Database License (ODbL) 1.0: https://opendatacommons.org/licenses/odbl/1-0/ . Individual contents: DbCL 1.0. Please cite Christoph R. Birkl, Diagnosis and Prognosis of Degradation in Lithium-Ion Batteries, PhD thesis, Oxford, 2017.\n'
    for src,m in loaded[1:]:
        caption+='Additional data: '+m.get('title',m['id'])+'; source: '+m['source_url']+'; license: '+m['license']+'; conditions: '+str(m.get('conditions','See corresponding metadata'))+'\n'
        if m['id'].startswith('oxford'):caption+='Oxford Battery Degradation Dataset 1; DOI 10.5287/bodleian:KO2kdmYGg; ODbL 1.0 https://opendatacommons.org/licenses/odbl/1-0/; contents DbCL 1.0; cite Christoph R. Birkl, Oxford PhD thesis, 2017.\n'
    if c['derived_series']:caption+='Explicit user-defined derived curves (not experimental measurements): '+json.dumps(c['derived_series'],ensure_ascii=False)+'\n'
    (target/'caption.txt').write_text(caption,encoding='utf-8')
    return project

