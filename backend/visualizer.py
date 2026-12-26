"""Exact deterministic visualization used by VoltFigure and portable exports.
This module draws already computed points; it never infers experimental conditions.
Exported visualization source is provided under the accompanying MIT license.
"""
import copy,os,re,json
import numpy as np
from pathlib import Path
from collections import defaultdict

def rate_annotation_blocks(points, unit):
    """Display-only blocks; measured values stay unchanged. Adjacent currents
    within 1% of the first value share an approximate label, not a nominal rate."""
    blocks=[]
    for point in points:
        if point.get('axis','left')!='left':continue
        same=bool(blocks) and blocks[-1][0]['series']==point['series']
        first=blocks[-1][0]['rate_value'] if same else 0
        close=abs(first-point['rate_value'])<=.01*abs(first) if unit=='A' and first else first==point['rate_value']
        if not same or not close:blocks.append([])
        blocks[-1].append(point)
    result=[]
    for block in blocks:
        value=float(np.median([p['rate_value'] for p in block]));label_unit=unit
        if unit=='A' and abs(value)<1:value*=1000;label_unit='mA'
        text=('≈' if unit=='A' else '')+format(value,'.3g')+' '+label_unit
        result.append({'text':text,'x':sum(p['x'] for p in block)/len(block),'y':max(p['y'] for p in block)})
    return result
def _scientific_layout():
    # Replay loads the helper alongside this exact source snapshot, never the
    # current installed backend's module with the same name.
    global _layout_module
    if '_layout_module' not in globals():
        import importlib.util
        spec=importlib.util.spec_from_file_location('voltfigure_snapshot_layout',Path(__file__).with_name('scientific_layout.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);_layout_module=module
    return _layout_module

def register_system_arial():
    """Load only supported, licensed system Arial files without a machine-wide scan."""
    from matplotlib import font_manager
    # The worker sets this only for FontManager initialization. Afterwards allow
    # lookups among explicitly registered fonts outside Matplotlib's own folder.
    os.environ.pop('MPL_IGNORE_SYSTEM_FONTS',None)
    registered={str(Path(f.fname).resolve()) for f in font_manager.fontManager.ttflist}
    roots=[Path('/System/Library/Fonts/Supplemental'),Path('/Library/Fonts'),Path.home()/'Library/Fonts']
    if os.name=='nt':roots=[Path(os.environ.get('WINDIR','C:/Windows'))/'Fonts',Path(os.environ.get('LOCALAPPDATA',str(Path.home())))/'Microsoft/Windows/Fonts']
    for folder in roots:
        for name in ('Arial.ttf','Arial Bold.ttf','Arial Italic.ttf','Arial Bold Italic.ttf','arial.ttf','arialbd.ttf','ariali.ttf','arialbi.ttf'):
            font=folder/name
            if font.is_file() and str(font.resolve()) not in registered:
                font_manager.fontManager.addfont(str(font));registered.add(str(font.resolve()))
def setup_fonts():
    global plt,font_manager
    if "plt" in globals():return
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib import font_manager
    register_system_arial()
    font_dir=os.environ.get('VOLTF_FONT_DIR')
    if font_dir:
        for f in sorted(Path(font_dir).glob('*.ttf')):font_manager.fontManager.addfont(str(f))
    font_path=Path(os.environ.get('VOLTF_FONT_PATH',Path(__file__).resolve().parent.parent/'resources/fonts/NotoSansSC-Regular.ttf'))
    if font_path.is_file():font_manager.fontManager.addfont(str(font_path))
    for font in font_path.parent.glob('Arimo*.ttf'):font_manager.fontManager.addfont(str(font))
def font_families(family):
    return [family,'DejaVu Sans']+(['Noto Sans SC'] if globals().get('_use_cjk',True) else [])

class ValidationError(ValueError):pass
VERSION = '0.12.0'
RESEARCH_TYPES=('line','scatter','bar','box','violin','histogram','heatmap','correlation','ecdf','strip','raincloud','forest')
PALETTES = {'accessible': ['#0072B2','#D55E00','#009E73','#CC79A7','#E69F00','#56B4E9','#333333','#8C564B'],
            'blue_red': ['#0072B2','#D55E00','#56B4E9','#CC79A7','#009E73','#E69F00','#333333','#8C564B']}
TEMPLATES = {
 'nature_compact': {'width_mm':89.0,'height_mm':65.0,'font_pt':7.0,'line_pt':0.75,'marker_pt':2.6,'spine_pt':0.6},
 'am_clear': {'width_mm':85.0,'height_mm':70.0,'font_pt':10.0,'line_pt':1.0,'marker_pt':3.0,'spine_pt':0.75}}
PLOT_TYPES=('cycling','cycling_ce','rate','gcd','coulombic_efficiency','voltage_time','current_time','dqdv','dvdq','energy','energy_efficiency','cv','nyquist','bode_magnitude','bode_phase')
TEMPLATES.update({'nature_2025':dict(TEMPLATES['nature_compact']), 'nature_2026':dict(TEMPLATES['nature_compact']), 'am_2025':dict(TEMPLATES['am_clear']), 'am_2026':dict(TEMPLATES['am_clear'])})
PALETTES.update({'nature_2025':['#086a6d','#f44343','#4472c3','#ef908b'], 'nature_2026':['#277ab9','#bb1f2f','#fcb797','#8ab9e5'], 'am_2025':['#5cb7ee','#c7cd6b','#a1a1a1','#e2ab44'], 'am_2026':['#fb6f6f','#4fbdff','#999999','#416b9b']})

def configure_ticks(ax,axis,st,prefix=None):
    from matplotlib.ticker import MultipleLocator,FormatStrFormatter
    prefix=prefix or axis;step=st.get(prefix+'tick_step');obj=getattr(ax,axis+'axis')
    if step is not None:
        if getattr(ax,'get_'+axis+'scale')()!='linear':raise ValidationError('固定刻度间隔仅适用于线性坐标；对数轴可指定刻度列表')
        lo,hi=getattr(ax,'get_'+axis+'lim')()
        if abs(hi-lo)/step>500:raise ValidationError('刻度过密，当前范围最多 500 个刻度，请增大间隔')
        obj.set_major_locator(MultipleLocator(step))
    minor=st.get(prefix+'minortick_step')
    if minor is not None:
        if getattr(ax,'get_'+axis+'scale')()!='linear':raise ValidationError('次刻度固定间隔仅用于线性轴')
        lo,hi=getattr(ax,'get_'+axis+'lim')()
        if abs(hi-lo)/minor>1000:raise ValidationError('次刻度过密')
        obj.set_minor_locator(MultipleLocator(minor))
    if minor is None and st.get('minor_ticks') and getattr(ax,'get_'+axis+'scale')()=='linear':
        from matplotlib.ticker import AutoMinorLocator
        obj.set_minor_locator(AutoMinorLocator(2))
    if getattr(ax,'get_'+axis+'scale')()=='log':
        from matplotlib.ticker import FuncFormatter
        obj.set_major_formatter(FuncFormatter(lambda value,pos:f'{value:g}'))
    decimals=st.get(prefix+'tick_decimals')
    if decimals is not None:obj.set_major_formatter(FormatStrFormatter('%.'+str(decimals)+'f'))
    ax.tick_params(axis=axis,labelrotation=st.get(prefix+'tick_rotation',0))
    labels=st.get(prefix+'tick_labels')
    if labels is not None:
        ticks=getattr(ax,'get_'+axis+'ticks')()
        if len(labels)!=len(ticks):raise ValidationError('刻度显示文字数量需对应实际刻度，请同时指定刻度位置')
        getattr(ax,'set_'+axis+'ticks')(ticks,labels=labels)

def series_selectors(key,points,index=None,label=None):
    p=points[0]
    return [key,('curve:'+str(index+1)) if index is not None else None,label,p.get('legend_key'),p.get('derived_id'),p.get('source_dataset_id'),p.get('source_series'),p.get('cell_id'),'cycle:'+str(p.get('cycle_index')),'phase:'+p.get('phase',''),'axis:'+p.get('axis','left'),'*']

def matches_series(selector,key,points,index=None,label=None):return selector in series_selectors(key,points,index,label)

def cascade(mapping,selectors):
    out={}
    for key in reversed(selectors):
        if key in mapping:out.update(mapping[key])
    return out

def draw_highlights(grouped,st,byid):
    for index,h in enumerate(st.get('point_highlights',[])):
        chosen=[(key,points) for i,(key,points) in enumerate(grouped.items()) if matches_series(h['series'],key,points,i,byid['curve_'+str(i)].get_label()) and byid['curve_'+str(i)].get_visible()]
        if not chosen:raise ValidationError('圈点指定的曲线不存在或已隐藏，请明确曲线名称')
        if h['series']!='*' and len(chosen)>1:raise ValidationError('圈点对象对应多条曲线，请明确其中一条曲线')
        for j,(key,points) in enumerate(chosen):
            if max(h['point_indices'])>len(points):raise ValidationError('圈点序号超出这条曲线的数据点数量')
            selected=[points[i-1] for i in h['point_indices']]
            axes=byid['curve_'+str(list(grouped).index(key))].axes
            artist,=axes.plot([p['x'] for p in selected],[p['y'] for p in selected],linestyle='none',marker=h.get('marker','o'),markersize=h.get('size_pt',12),markerfacecolor=h.get('fill','none'),markeredgecolor=h.get('color','#ff0000'),markeredgewidth=h.get('line_pt',1.2),label=h.get('label') if j==0 and h.get('label') else '_nolegend_',zorder=8,scalex=False,scaley=False)
            artist.set_gid('point_highlight_'+str(index)+'_'+str(j))

def draw_point_labels(fig,grouped,c,tpl,byid):
    pl=c['style'].get('point_labels',{})
    if not pl.get('enabled'):return
    selected=[]
    for item in pl.get('overrides',[]):
        chosen=[p for i,(key,p) in enumerate(grouped.items()) if matches_series(item['series'],key,p,i,byid['curve_'+str(i)].get_label())]
        if not chosen or (item['series']!='*' and len(chosen)!=1):raise ValidationError('独立点值标注需指定唯一实际曲线')
        if any(item['index']>len(p) for p in chosen):raise ValidationError('独立点值标注序号超出实际点数')
    for i,(key,points) in enumerate(grouped.items()):
        line=byid['curve_'+str(i)]
        if not line.get_visible() or (pl.get('series') and not any(matches_series(selector,key,points,i,line.get_label()) for selector in pl['series'])):continue
        if pl.get('point_indices'):
            if max(pl['point_indices'])>len(points):raise ValidationError('点值标注序号超出曲线点数')
            indices=pl['point_indices']
        else:indices=range(1,len(points)+1,pl.get('every',1))
        for j in indices:
            options=dict(pl)
            for item in pl.get('overrides',[]):
                if item['index']==j and matches_series(item['series'],key,points,i,line.get_label()):options.update(item)
            selected.append((line.axes,points[j-1],options))
    if len(selected)>300:raise ValidationError('点值标注超过 300 个；请增大每隔 N 点标注的间隔')
    for index,(axes,p,options) in enumerate(selected):
        pl=options
        texts=[]
        for field in pl.get('fields',['y']):
            if field=='rate':
                if 'rate_value' not in p:raise ValidationError('这些数据点没有已验证的倍率/电流标签')
                texts.append(format(p['rate_value'],'.'+str(pl.get('decimals',2))+'f')+' '+c['rate_axis'])
            elif field=='cycle':texts.append('cycle '+str(p['cycle_index']))
            else:texts.append(format(p[field],'.'+str(pl.get('decimals',2))+'f'))
        artist=axes.annotate('\n'.join(texts),(p['x'],p['y']),xytext=pl.get('offset',[0,6]),textcoords='offset points',ha=pl.get('ha','center'),va=pl.get('va','baseline'),rotation=pl.get('rotation',0),fontweight=pl.get('font_weight',c['style']['font_weight']),fontstyle=pl.get('font_style',c['style']['font_style']),fontsize=pl.get('font_pt') or tpl['font_pt'],color=pl.get('color','#333333'));artist.set_gid('point_label_'+str(index))

def apply_style(fig,ax,c,grouped,tpl):
    st=c['style'];fig.set_facecolor(st['background']);ax.set_facecolor(st['axes_background'])
    gradient=st.get('axes_gradient')
    if gradient:
        # Axes-coordinate vector strips preserve data limits and editable exports.
        from matplotlib.colors import LinearSegmentedColormap
        from matplotlib.patches import Rectangle
        cmap=LinearSegmentedColormap.from_list('battery_background',gradient);strips=128
        for i in range(strips):
            band=Rectangle((i/strips,0),1/strips+0.0001,1,transform=ax.transAxes,facecolor=cmap(i/(strips-1)),edgecolor='none',linewidth=0,antialiased=False,zorder=-10,clip_on=True)
            band.set_gid('axes_gradient_'+str(i));ax.add_artist(band)
    for k in ('x','y'):
        label=st[k+'label']
        if label is not None:getattr(ax,'set_'+k+'label')(label)
        getattr(ax,'set_'+k+'scale')(st[k+'scale'])
        ticks=st[k+'ticks']
        if ticks is not None:getattr(ax,'set_'+k+'ticks')(ticks)
        lim=st[k+'lim']
        if lim is not None:getattr(ax,'set_'+k+'lim')(*lim)
        configure_ticks(ax,k,st)
        if st[k+'scale']=='log' and any(v[k]<=0 for values in grouped.values() for v in values if k=='x' or v.get('axis','left')=='left'):raise ValidationError('对数坐标不能包含非正测量值')
    if st.get('invert_x') and not ax.xaxis_inverted():ax.invert_xaxis()
    if st.get('invert_y') and not ax.yaxis_inverted():ax.invert_yaxis()
    if st['title']:ax.set_title(st['title'],fontsize=st['title_font_pt'] or tpl['font_pt']+1,**({'pad':st['title_pad']} if st['title_pad'] is not None else {}))
    for label in (ax.xaxis.label,ax.yaxis.label):
        label.set_fontsize(st['label_font_pt'] or tpl['font_pt']);label.set_fontfamily(font_families(st['font_family']));label.set_color(st['label_color'] or '#000000')
    if st['xlabel_pad'] is not None:ax.xaxis.labelpad=st['xlabel_pad']
    if st['ylabel_pad'] is not None:ax.yaxis.labelpad=st['ylabel_pad']
    if st.get('xlabel_position') is not None:ax.xaxis.set_label_coords(*st['xlabel_position'])
    if st.get('ylabel_position') is not None:ax.yaxis.set_label_coords(*st['ylabel_position'])
    if st.get('title_position') is not None:ax.set_title(st['title'],x=st['title_position'][0],y=st['title_position'][1])
    ax.title.set_color(st['title_color'] or '#000000')
    ax.tick_params(direction=st['tick_direction'],labelsize=st['tick_font_pt'] or tpl['font_pt'])
    tick_params={name:st[key] for name,key in [('length','tick_length'),('width','tick_width'),('pad','tick_pad'),('colors','tick_color')] if st[key] is not None}
    ax.tick_params(**tick_params)
    minor_params={key:st[name] for key,name in [('length','minor_tick_length'),('width','minor_tick_width')] if st.get(name) is not None}
    ax.tick_params(which='minor',direction=st['tick_direction'],**minor_params)
    for name,spine in ax.spines.items():
        spine.set_color(st['spine_color']);spine.set_linewidth(st['spine_pt'] or tpl['spine_pt'])
        if name=='top':spine.set_visible(st['show_top'])
        if name=='right':spine.set_visible(st['show_right'])
    if st['zero_y_min'] and st['ylim'] is None:ax.set_ylim(bottom=0)
    if st['grid']:ax.grid(True,alpha=st['grid_alpha'],linestyle=st['grid_style'])
    byid={line.get_gid():line for axes in fig.axes for line in axes.lines}
    known=[series_selectors(k,p,i,byid['curve_'+str(i)].get_label()) for i,(k,p) in enumerate(grouped.items())]
    for name in ['colors','series_styles','legend_styles','legend_labels']:
        unknown=[key for key in st[name] if not any(key in choices for choices in known)]
        if unknown:raise ValidationError('样式找不到对应曲线或图例：'+', '.join(unknown))
    for index,(series,values) in enumerate(grouped.items()):
        line=byid['curve_'+str(index)]
        selectors=series_selectors(series,values,index,line.get_label());options=cascade(st['series_styles'],selectors)
        if values[0].get('fit_line'):
            # Measured marker styles must not turn a fitted line into endpoint dots.
            # A fit has its own explicit series/derived selector; colour may follow source.
            source=values[0].get('source_series')
            own=cascade(st['series_styles'],[k for k in selectors if k!=source])
            for prop,fallback in [('line_style','--'),('marker','none')]:
                options[prop]=own.get(prop,fallback)

        # Resolve specific selectors against the actual artists, including hidden
        # GCD phase duplicates. Renaming must change the printed legend too.
        renamed=next((st['legend_labels'][key] for key in selectors[:3] if key in st['legend_labels']),None)
        if renamed is None:
            renamed=next((st['legend_labels'][key] for key in selectors[8:11] if key in st['legend_labels']),None)
        if renamed is not None and not (c['plot_type']=='gcd' and st['gcd_legend_mode']=='by_cycle' and line.get_label()=='_nolegend_'):
            if values[0].get('derived_id') and '(derived)' not in renamed:renamed+=' (derived)'
            line.set_label(renamed)
        color=options.get('color',next((st['colors'][key] for key in selectors if key in st['colors']),None))
        remembered=st.get('series_colors')
        if color is None and remembered and index < len(remembered):color=remembered[index]
        if color:line.set_color(color)
        if 'visible' in options:line.set_visible(options['visible'])
        if 'alpha' in options:line.set_alpha(options['alpha'])
        if 'marker_edge' in options:line.set_markeredgecolor(options['marker_edge'])
        if 'marker_edge_pt' in options:line.set_markeredgewidth(options['marker_edge_pt'])
        if 'line_pt' in options:line.set_linewidth(options['line_pt'])
        ls=options.get('line_style',st['line_style'])
        if ls!='auto':line.set_linestyle(ls)
        marker=options.get('marker',st['marker'])
        if 'marker' not in options and st.get('series_markers') and not values[0].get('fit_line') and c['plot_type'] in ('nyquist','scatter','cv','bode_phase','bode_magnitude'):
            marker=st['series_markers'][index%len(st['series_markers'])]
        if marker!='auto':line.set_marker('' if marker=='none' else marker)
        line.set_markersize(options.get('marker_pt',st['marker_pt'] if st['marker_pt'] is not None else tpl['marker_pt']));line.set_markerfacecolor(options.get('marker_face',color or (line.get_color() if st['marker_face']=='series' else st['marker_face'])))
    # Local line opacity is independent from its measured markers. Keep one
    # vector marker artist per series rather than N point-style records.
    marker_lines={}
    for index,(series,values) in enumerate(grouped.items()):
        line=byid['curve_'+str(index)];options=cascade(st['series_styles'],series_selectors(series,values,index,line.get_label()))
        if options.get('marker_alpha') is not None and line.get_marker() not in ('None','none','',' '):
            marker_line,=line.axes.plot(line.get_xdata(),line.get_ydata(),ls='none',marker=line.get_marker(),ms=line.get_markersize(),color=line.get_markerfacecolor(),markerfacecolor=line.get_markerfacecolor(),markeredgecolor=line.get_markeredgecolor(),markeredgewidth=line.get_markeredgewidth(),alpha=options['marker_alpha'],visible=line.get_visible(),label='_nolegend_',scalex=False,scaley=False,zorder=line.get_zorder())
            marker_line.set_gid('series_markers_'+str(index));marker_lines[index]=marker_line;line._volt_marker_artist=marker_line;line.set_marker('None')
    # Replace only the requested measured marker, without altering its curve,
    # remaining points, numeric values or legend symbol.
    modified={};all_styles={};legend_marker_snapshots={}
    for point_style in st.get('point_styles',[]):
        chosen=[(i,key,p) for i,(key,p) in enumerate(grouped.items()) if matches_series(point_style['series'],key,p,i,byid['curve_'+str(i)].get_label()) and byid['curve_'+str(i)].get_visible()]
        if not chosen or (point_style['series']!='*' and len(chosen)!=1):raise ValidationError('单点样式需指定唯一实际曲线')
        options={k:v for k,v in point_style.items() if k not in ('series','point_indices','all')}
        for i,key,points in chosen:
            if point_style.get('all'):
                all_styles.setdefault(i,{}).update(options)
                for (si,j),existing in modified.items():
                    if si==i:existing.update(options)
            else:
                if max(point_style['point_indices'])>len(points):raise ValidationError('单点样式序号超出实际点数')
                for j in point_style['point_indices']:modified.setdefault((i,j),dict(all_styles.get(i,{}))).update(options)
    for i,options in all_styles.items():
        line=byid['curve_'+str(i)];source=marker_lines.get(i,line);legend_marker_snapshots[i]=copy.copy(source)
        # One marker artist for an entire series, not one artist per point.
        if i not in marker_lines:
            source,=line.axes.plot(line.get_xdata(),line.get_ydata(),ls='none',marker=line.get_marker(),ms=line.get_markersize(),color=line.get_color(),markerfacecolor=line.get_markerfacecolor(),markeredgecolor=line.get_markeredgecolor(),markeredgewidth=line.get_markeredgewidth(),alpha=line.get_alpha(),label='_nolegend_',scalex=False,scaley=False,zorder=line.get_zorder())
            source.set_gid('series_markers_'+str(i));marker_lines[i]=source;line._volt_marker_artist=source;line.set_marker('None')
        if 'color' in options:source.set_color(options['color']);source.set_markerfacecolor(options['color']);source.set_markeredgecolor(options['color'])
        for key,method in [('marker','set_marker'),('marker_pt','set_markersize'),('marker_face','set_markerfacecolor'),('marker_edge','set_markeredgecolor'),('marker_edge_pt','set_markeredgewidth'),('alpha','set_alpha'),('visible','set_visible')]:
            if key in options:getattr(source,method)(options[key])
        if options.get('marker') is None and source.get_marker() in ('None','none','',' '):source.set_marker('o')
    remaining_by_series={i:[k for k in range(len(grouped[list(grouped)[i]])) if (i,k+1) not in modified] for i in {key[0] for key in modified}}
    for (i,j),options in modified.items():
        key=list(grouped)[i];line=marker_lines.get(i,byid['curve_'+str(i)]);point=grouped[key][j-1]
        line.set_markevery(remaining_by_series[i]);marker=options.get('marker',line.get_marker())
        if marker=='none' or options.get('visible') is False:continue
        if marker in ('auto','','None',' '):marker='o'
        marker_color=options.get('color',line.get_color())
        artist,=line.axes.plot([point['x']],[point['y']],ls='none',marker=marker,ms=options.get('marker_pt',line.get_markersize()),color=marker_color,markerfacecolor=options.get('marker_face',options.get('color',line.get_markerfacecolor())),markeredgecolor=options.get('marker_edge',marker_color),markeredgewidth=options.get('marker_edge_pt',line.get_markeredgewidth()),alpha=options.get('alpha',line.get_alpha()),label='_nolegend_',zorder=4,scalex=False,scaley=False)
        artist.set_gid('point_style_'+str(i)+'_'+str(j))
    # Split connected paths into styled contiguous runs. Source coordinates and
    # marker artists remain unchanged; SVG/PDF/PPTX keep actual vector paths.
    segment_overrides={}
    for entry in st.get('segment_styles',[]):
        matches=[i for i,(key,pts) in enumerate(grouped.items()) if key==entry['series']]
        if len(matches)!=1:raise ValidationError('局部线段需唯一实际曲线')
        i=matches[0];line=byid['curve_'+str(i)];n=len(grouped[list(grouped)[i]])
        if line.get_linestyle() in ('None','none','',' '):raise ValidationError('所选系列没有连接线段')
        if max(entry['segment_indices'])>=n:raise ValidationError('线段序号超出实际曲线')
        for j in entry['segment_indices']:segment_overrides.setdefault(i,{}).setdefault(j,{}).update({k:v for k,v in entry.items() if k not in ('series','segment_indices')})
    for i,overrides in segment_overrides.items():
        line=byid['curve_'+str(i)];line._volt_full_line=copy.copy(line);xy=line.get_xydata();base={'color':line.get_color(),'line_pt':line.get_linewidth(),'line_style':line.get_linestyle(),'alpha':line.get_alpha(),'visible':line.get_visible()};line.set_linestyle('None')
        first=1;previous=None
        def run(a,b,opt):
            if opt.get('visible') is False:return
            pts=xy[a-1:b+1]
            artist,=line.axes.plot(pts[:,0],pts[:,1],color=opt['color'],lw=opt['line_pt'],ls=opt['line_style'],alpha=opt['alpha'],marker='None',label='_nolegend_',scalex=False,scaley=False,zorder=line.get_zorder()-.01)
            artist.set_solid_capstyle(line.get_solid_capstyle());artist.set_dash_capstyle(line.get_dash_capstyle());artist.set_gid(f'segment_style_{i}_{a}_{b}')
        for j in range(1,len(xy)):
            current={**base,**overrides.get(j,{})}
            if previous is not None and current!=previous:run(first,j-1,previous);first=j
            previous=current
        if previous is not None:run(first,len(xy)-1,previous)
    draw_highlights(grouped,st,byid)
    legend=ax.get_legend()
    if legend:legend.remove()
    if st['legend']!='none':
        handles=[];labels=[]
        for axes in fig.axes:
            hs,ls=axes.get_legend_handles_labels();handles+=hs;labels+=ls
        visible=[]
        for h,l in zip(handles,labels):
            if not h.get_visible():continue
            handle=copy.copy(getattr(h,'_volt_full_line',h));selector=[l]
            gid=h.get_gid() or ''
            if gid.startswith('curve_'):
                i=int(gid.split('_')[1]);key=list(grouped)[i];selector=series_selectors(key,grouped[key],i,l)
                if i in marker_lines:
                    source=legend_marker_snapshots.get(i,marker_lines[i]);handle.set_marker(source.get_marker());handle.set_markersize(source.get_markersize());handle.set_markerfacecolor(source.get_markerfacecolor());handle.set_markeredgecolor(source.get_markeredgecolor())
            options=cascade(st.get('legend_styles',{}),selector)
            if options.get('visible') is False:continue
            for k,method in [('marker','set_marker'),('color','set_color'),('marker_face','set_markerfacecolor'),('marker_edge','set_markeredgecolor'),('marker_edge_pt','set_markeredgewidth'),('marker_pt','set_markersize'),('line_pt','set_linewidth'),('line_style','set_linestyle'),('alpha','set_alpha')]:
                if k in options and options[k]!='auto':getattr(handle,method)('' if k=='marker' and options[k]=='none' else options[k])
            visible.append((handle,l))
        if st.get('legend_pair_axes') and (c['plot_type']=='cycling_ce' or (c['plot_type']=='rate' and st.get('rate_show_ce'))):
            paired=[];used=set()
            for handle,label in visible:
                gid=handle.get_gid() or ''
                if gid in used:continue
                if gid.startswith('curve_'):
                    pts=list(grouped.values())[int(gid.split('_')[1])];cell=pts[0].get('cell_id')
                    partners=[(h,l) for h,l in visible if (h.get_gid() or '').startswith('curve_') and list(grouped.values())[int(h.get_gid().split('_')[1])][0].get('cell_id')==cell]
                    if len(partners)==2:
                        paired.append((tuple(h for h,l in partners),cell));used.update(h.get_gid() for h,l in partners);continue
                paired.append((handle,label))
            visible=paired
        if visible:
            from matplotlib.legend_handler import HandlerTuple
            kw={'bbox_to_anchor':st['legend_bbox']} if st['legend_bbox'] else ({'bbox_to_anchor':(0.08,0)} if c['plot_type']=='gcd' and st['legend']=='lower left' else {})
            handlers = {tuple: HandlerTuple(ndivide=None, pad=0.3)}
            if c['plot_type']=='bar' and st.get('bar_gradient'):
                from appearance_artists import gradient_legend_handler
                from matplotlib.patches import Rectangle
                handlers[Rectangle] = gradient_legend_handler(st['bar_gradient'],st.get('bar_edge_color'),st.get('bar_edge_pt'))
                visible = [(Rectangle((0,0),1,1,edgecolor=handle.get_color()), label) for handle,label in visible]
            font_size = st['legend_font_pt'] or max(5, tpl['font_pt'] - 1)
            legend_options = dict(loc=st['legend'], frameon=st['legend_frame'], ncols=st['legend_columns'],
                title=st['legend_title'], handler_map=handlers,
                borderpad=st.get('legend_border_pad', 0.1), handletextpad=st.get('legend_handle_text_pad', 0.8),
                handlelength=st['legend_handle_length'], labelspacing=st['legend_label_spacing'],
                facecolor=st['legend_facecolor'], edgecolor=st['legend_edgecolor'], framealpha=st['legend_alpha'], **kw)
            legend = ax.legend(*zip(*visible), fontsize=font_size, **legend_options)
            title_size = st['legend_title_font_pt']
            if title_size is not None:
                legend.get_title().set_fontsize(title_size)
            if not kw:
                renderer = fig.canvas.get_renderer()
                for _ in range(4):
                    bounds = legend.get_window_extent(renderer)
                    if ax.bbox.contains(bounds.x0, bounds.y0) and ax.bbox.contains(bounds.x1, bounds.y1):
                        break
                    scale = min(.92, .88 * ax.bbox.width / max(1, bounds.width),
                                .88 * ax.bbox.height / max(1, bounds.height))
                    if font_size <= 4:
                        break
                    font_size = max(4, font_size * scale)
                    legend = ax.legend(*zip(*visible), fontsize=font_size, **legend_options)
                    if title_size is not None:
                        title_size = max(4, title_size * scale)
                        legend.get_title().set_fontsize(title_size)
            legend.set_gid('legend')
    draw_point_labels(fig,grouped,c,tpl,byid)
    for index,a in enumerate(st['annotations']):
        style={k:a[k] for k in ['ha','va','rotation','alpha'] if k in a}
        style.update(fontweight=a.get('font_weight',st['font_weight']),fontstyle=a.get('font_style',st['font_style']))
        transform=fig.transFigure if a.get('coordinate')=='figure' else ax.transAxes if a.get('coordinate','axes')=='axes' else ax.transData
        if 'point_ref' in a:
            ref=a['point_ref'];selected=[(i,p) for i,(key,p) in enumerate(grouped.items()) if matches_series(ref['series'],key,p,i,byid['curve_'+str(i)].get_label()) and byid['curve_'+str(i)].get_visible()]
            if len(selected)!=1:raise ValidationError('标注需指定唯一的实际曲线')
            i,p=selected[0]
            if ref['index']>len(p):raise ValidationError('标注点序号超出实际点数')
            axes=byid['curve_'+str(i)].axes;point=p[ref['index']-1]
            artist=axes.annotate(a['text'],xy=(point['x'],point['y']),xytext=a.get('offset',[12,12]),textcoords='offset points',fontsize=a.get('font_pt',tpl['font_pt']),color=a.get('color','#333333'),arrowprops={'arrowstyle':a.get('arrow_style','->'),'color':a.get('color','#333333'),'linewidth':a.get('line_pt',1.3)},**style)
        else:artist=ax.annotate(a['text'],xy=a.get('arrow_to',[a['x'],a['y']]),xytext=(a['x'],a['y']),xycoords=transform,textcoords=transform,fontsize=a.get('font_pt',tpl['font_pt']),color=a.get('color','#333333'),arrowprops={'arrowstyle':a.get('arrow_style','->'),'color':a.get('color','#333333'),'linewidth':a.get('line_pt',1.3)} if 'arrow_to' in a else None,**style)
        artist.set_gid('annotation_'+str(index))
        if artist.arrow_patch:artist.arrow_patch.set_gid('annotation_arrow_'+str(index))
    for index,shape in enumerate(st['shapes']):
        from matplotlib.patches import Rectangle,Ellipse
        transform=fig.transFigure if shape.get('coordinate')=='figure' else ax.transAxes if shape.get('coordinate','axes')=='axes' else ax.transData
        kw=dict(transform=transform,edgecolor=shape.get('color','#333333'),facecolor=shape.get('fill','none'),linewidth=shape.get('line_pt',1),alpha=shape.get('alpha',1),linestyle=shape.get('line_style','-'))
        if shape['type']=='rectangle':artist=ax.add_patch(Rectangle((shape['x'],shape['y']),shape['width'],shape['height'],**kw))
        elif shape['type']=='ellipse':artist=ax.add_patch(Ellipse((shape['x'],shape['y']),shape['width'],shape['height'],**kw))
        elif shape['type']=='path':
            from matplotlib.path import Path as ArtistPath
            from matplotlib.patches import PathPatch
            artist=ax.add_patch(PathPatch(ArtistPath(shape['points']),**kw))
        else:artist,=ax.plot([shape['x'],shape['x']+shape['width']],[shape['y'],shape['y']+shape['height']],transform=transform,color=shape.get('color','#333333'),lw=shape.get('line_pt',1),alpha=shape.get('alpha',1),ls=shape.get('line_style','-'))
        if shape.get('coordinate')=='figure':artist.set_clip_on(False)
        artist.set_gid('shape_'+str(index))
    ax2=next((a for a in fig.axes if getattr(a,'_volt_axis_role',None)=='right'),None)
    if ax2 is not None:
        ax2.set_ylabel(st['y2label'] if st['y2label'] is not None else ('Coulombic efficiency (%)' if c['plot_type']=='cycling_ce' or c['plot_type']=='rate' and st.get('rate_show_ce') else ' / '.join(k for k,p in grouped.items() if p[0].get('axis')=='right')),fontsize=st['label_font_pt'] or tpl['font_pt']);ax2.tick_params(direction=st['tick_direction'],labelsize=st['tick_font_pt'] or tpl['font_pt']);ax2.spines[['top','left']].set_visible(False);ax2.spines['right'].set_linewidth(st['spine_pt'] or tpl['spine_pt'])
        ax2.tick_params(**tick_params)
        ax2.tick_params(which='minor',direction=st['tick_direction'],**minor_params)
        ax2.spines['right'].set_color(st['spine_color'])
        ax2.yaxis.label.set_color(st['label_color'] or '#000000')
        if st['ylabel_pad'] is not None:ax2.yaxis.labelpad=st['ylabel_pad']
        if st.get('y2label_position') is not None:ax2.yaxis.set_label_coords(*st['y2label_position'])
        ax2.set_yscale(st.get('y2scale','linear'))
        if st.get('y2scale')=='log' and any(p['y']<=0 for g in grouped.values() for p in g if p.get('axis')=='right'):raise ValidationError('右轴对数坐标不能包含非正测量值')
        if st['y2ticks'] is not None:ax2.set_yticks(st['y2ticks'])
        if st['y2lim'] is not None:ax2.set_ylim(*st['y2lim'])
        configure_ticks(ax2,'y',st,prefix='y2')
    if st['margins']:
        left,right,bottom,top=st['margins'];fig.subplots_adjust(left=left,right=right,bottom=bottom,top=top)
    elif st['title']:
        # Reserve physical space for the actual title instead of clipping it above the canvas.
        height_pt=fig.get_size_inches()[1]*72
        reserve=((st['title_font_pt'] or tpl['font_pt']+1)*1.3+6)/height_pt
        fig.subplots_adjust(top=min(fig.subplotpars.top,1-reserve))

def tag_components(fig):
    for index,ax in enumerate(fig.axes):
        role=getattr(ax,'_volt_axis_role','left' if index==0 else 'right' if index==1 else 'axis'+str(index))
        suffix='' if role=='left' else '_'+role.replace(':','_')
        ax.set_gid('plot_area'+suffix);ax.xaxis.set_gid('x_axis'+suffix);ax.yaxis.set_gid('y_axis'+suffix)
        ax.xaxis.label.set_gid('x_axis_title'+suffix);ax.yaxis.label.set_gid('y_axis_title'+suffix);ax.title.set_gid('figure_title'+suffix)
        for name,spine in ax.spines.items():spine.set_gid('spine_'+name+suffix)
        for name,axis in [('x',ax.xaxis),('y',ax.yaxis)]:
            for j,tick in enumerate(axis.get_major_ticks()):
                tick.label1.set_gid(name+'_tick_label_'+str(j)+suffix);tick.tick1line.set_gid(name+'_tick_mark_'+str(j)+suffix)
                tick.label2.set_gid(name+'_tick_label_'+str(j)+suffix+'_opposite');tick.tick2line.set_gid(name+'_tick_mark_'+str(j)+suffix+'_opposite')
        legend=ax.get_legend()
        if legend:
            for j,text in enumerate(legend.get_texts()):text.set_gid('legend_text_'+str(j)+suffix)
            for j,line in enumerate(legend.get_lines()):line.set_gid('legend_symbol_'+str(j)+suffix)
            legend.get_title().set_gid('legend_title'+suffix)

def make_svg_editable(file,allow_raster=False):
    # Inline every marker instance, so each measured point and each tick can
    # be moved/recolored without changing a shared SVG symbol. Text stays text.
    import xml.etree.ElementTree as ET
    for prefix,uri in [('','http://www.w3.org/2000/svg'),('xlink','http://www.w3.org/1999/xlink'),('dc','http://purl.org/dc/elements/1.1/'),('cc','http://creativecommons.org/ns#'),('rdf','http://www.w3.org/1999/02/22-rdf-syntax-ns#')]:ET.register_namespace(prefix,uri)
    tree=ET.parse(file);root=tree.getroot();lookup={e.get('id'):e for e in root.iter() if e.get('id')};counts={};ns='{http://www.w3.org/2000/svg}'
    def visit(parent,group='object'):
        group=parent.get('id') or group
        for index,child in enumerate(list(parent)):
            if child.tag==ns+'use':
                ref=child.get('{http://www.w3.org/1999/xlink}href',child.get('href','')).lstrip('#');source=lookup.get(ref)
                if source is None:raise ValidationError('SVG 含无法解析的共享对象')
                item=copy.deepcopy(source);item.attrib.pop('id',None)
                inherited=item.get('style','');override=child.get('style','');item.set('style',inherited+';'+override)
                for key,value in child.attrib.items():
                    if key not in ('x','y','style','href','{http://www.w3.org/1999/xlink}href'):item.set(key,value)
                position='translate('+child.get('x','0')+' '+child.get('y','0')+')';item.set('transform',position+' '+item.get('transform',''))
                counts[group]=counts.get(group,0)+1;item.set('id',group+'_point_'+str(counts[group]));parent.remove(child);parent.insert(index,item)
            else:visit(child,group)
    visit(root)
    if any((e.tag==ns+'image' and not allow_raster) or e.tag==ns+'use' for e in root.iter()):raise ValidationError('矢量导出含位图或未拆开的共享对象')
    root.set('data-editable-components','text curves points axes ticks legend annotations shapes')
    tree.write(file,encoding='utf-8',xml_declaration=True)


class InteractionReady(Exception):pass

def editable_artists(fig):
    """Stable leaf objects; appearance edits never set underlying measurements."""
    from matplotlib.text import Text
    from matplotlib.lines import Line2D
    from matplotlib.patches import Patch
    from matplotlib.collections import Collection
    from matplotlib.image import AxesImage
    result=[];seen=set();ids=set()
    for ai,axis in enumerate(fig.axes):
        candidates=[axis.title,axis.xaxis.label,axis.yaxis.label,*axis.texts,*axis.lines,*axis.patches,*axis.collections,*axis.images,*axis.spines.values()]
        for axis_obj in [axis.xaxis,axis.yaxis]:
            for tick in [*axis_obj.get_major_ticks(),*axis_obj.get_minor_ticks()]:candidates.extend([tick.label1,tick.label2,tick.tick1line,tick.tick2line,tick.gridline])
        legend=axis.get_legend()
        if legend:candidates.extend([*legend.get_texts(),legend.get_title(),*legend.legend_handles,legend.get_frame()])
        for i,a in enumerate(candidates):
            if id(a) in seen:continue
            seen.add(id(a));gid=a.get_gid() or f'editable_{ai}_{i}'
            if gid in ids:gid=f'{gid}_axis{ai}_{i}'
            ids.add(gid);a.set_gid(gid)
            fields=['visible','alpha']
            if isinstance(a,Text):fields+=(['text'] if 'tick_label' not in gid else [])+['font_pt','color','rotation']
            elif isinstance(a,Line2D):fields+=['color','line_pt','line_style','marker','marker_pt','marker_face','marker_edge']
            elif isinstance(a,(Patch,Collection)):fields+=['color','fill','line_pt','line_style']
            elif isinstance(a,AxesImage):fields+=['colormap']
            else:continue
            result.append((gid,a,fields,ai))
    return result

def apply_component_styles(fig,c):
    for gid,a,fields,ai in editable_artists(fig):
        options=c['style'].get('component_styles',{}).get(gid,{})
        if set(options)-set(fields):raise ValidationError('所选组件不支持此修改：'+gid)
        for k,value in options.items():
            if k=='color':
                if hasattr(a,'set_color'):a.set_color(value)
                else:a.set_edgecolor(value);a.set_facecolor(value)
            elif k=='fill':a.set_facecolor(value)
            else:
                method={'line_pt':'set_linewidth','line_style':'set_linestyle','font_pt':'set_fontsize','marker_pt':'set_markersize','marker_face':'set_markerfacecolor','marker_edge':'set_markeredgecolor','colormap':'set_cmap'}.get(k,'set_'+k)
                getattr(a,method)(value)


def write_interaction(fig,target,grouped,c):
    """Bounded, normalized hit targets derived from the actual rendered artists."""
    apply_component_styles(fig,c)
    fig.canvas.draw();renderer=fig.canvas.get_renderer();w,h=fig.bbox.width,fig.bbox.height;objects=[];total=0
    def bounds(artist):
        b=artist.get_window_extent(renderer);return [float(b.x0/w),float(1-b.y1/h),float(b.width/w),float(b.height/h)]
    inset_boxes=[a.bbox for a in fig.axes if hasattr(a,'_volt_inset_id')]
    for ai,axis in enumerate(fig.axes):
        if axis.get_label()=='<colorbar>':continue
        role=getattr(axis,'_volt_axis_role','left' if ai==0 else 'right');inset=getattr(axis,'_volt_inset_id',None)
        objects.append({'id':f'axes:{ai}','kind':'axes','label':('小图 '+inset) if inset else {'left':'主坐标轴','right':'右侧纵轴','right2':'第三纵轴','right3':'第四纵轴','top':'顶部换算轴'}.get(role,'坐标轴'),'axis_role':role,'inset_id':inset,'bounds':bounds(axis),'xlim':list(map(float,axis.get_xlim())),'ylim':list(map(float,axis.get_ylim()))})
        for kind,artist in [('xlabel',axis.xaxis.label),('ylabel' if ai==0 else 'y2label',axis.yaxis.label),('title',axis.title)]:
            if artist.get_text():objects.append({'id':f'{kind}:{ai}','kind':kind,'label':artist.get_text(),'bounds':bounds(artist),'component':artist.get_gid(),'editable':['text','font_pt','color','rotation','visible','alpha']})
        legend=axis.get_legend()
        if legend:objects.append({'id':f'legend:{ai}','kind':'legend','label':'小图图例' if inset else '图例','inset_id':inset,'bounds':bounds(legend)})
        if c.get('plot_type')=='micrograph' and axis.get_xlabel()=='x (px)' and axis.images:
            objects.append({'id':f'image:{ai}','kind':'image','label':'显微区域','bounds':bounds(axis),'xlim':list(map(float,axis.get_xlim())),'ylim':list(map(float,axis.get_ylim()))})
        for artist in axis.texts:
            gid=artist.get_gid() or ''
            if gid.startswith('annotation_') and gid[11:].isdigit():objects.append({'id':gid,'kind':'annotation','index':int(gid[11:])+1,'label':artist.get_text(),'bounds':bounds(artist),'component':artist.get_gid(),'editable':['text','font_pt','color','rotation','visible','alpha']})
        for line in axis.lines:
            gid=line.get_gid() or ''
            if not gid.startswith('curve_') or not gid[6:].isdigit() or not line.get_visible():continue
            i=int(gid[6:]);keys=list(grouped)
            if i>=len(keys):continue
            key=keys[i];original=getattr(line,'_volt_full_line',line);xy=line.get_xydata();screen=axis.transData.transform(xy);total+=len(xy)
            markers=getattr(line,'_volt_marker_artist',line)
            objects.append({'id':'curve:'+key,'kind':'curve','series':key,'axis_role':role,'label':str(line.get_label()),'point_count':len(grouped[key]),'source_dataset_id':grouped[key][0].get('source_dataset_id','primary'),'derived':bool(grouped[key][0].get('derived_id') or grouped[key][0].get('fit_line')),'connected':original.get_linestyle() not in ('None','none','',' '),'current_style':{'line_pt':float(line.get_linewidth()),'line_style':str(original.get_linestyle()),'alpha':line.get_alpha() if line.get_alpha() is not None else 1,'marker_alpha':markers.get_alpha() if markers.get_alpha() is not None else 1,'marker_pt':float(markers.get_markersize()),'color':str(line.get_color()),'marker':str(markers.get_marker()),'marker_face':str(markers.get_markerfacecolor()),'marker_edge':str(markers.get_markeredgecolor())},'bounds':bounds(axis)})
            budget=min(max(1,5000//max(1,len(grouped))),max(0,5000-sum(o['kind']=='point' for o in objects)));stride=max(1,int(np.ceil(len(xy)/max(budget,1))))
            for index in range(0,len(xy),stride):
                if budget<=0:break
                x,y=screen[index];u,v=float(x/w),float(1-y/h)
                if np.isfinite([u,v]).all() and axis.bbox.contains(x,y) and not any(b.contains(x,y) for b in inset_boxes):objects.append({'id':f'point:{key}:{index+1}','kind':'point','series':key,'index':index+1,'label':str(line.get_label())+' · '+str(index+1),'position':[u,v]});budget-=1
    series_style={o['series']:o.get('current_style',{}) for o in objects if o['kind']=='curve'}
    for o in objects:
        if o['kind']=='point':
            base=series_style.get(o['series'],{});overrides={}
            for style in c['style'].get('point_styles',[]):
                if style.get('series')==o['series'] and (style.get('all') or o['index'] in style.get('point_indices',[])):overrides.update({k:v for k,v in style.items() if k not in ('series','point_indices','all')})
            face=overrides.get('marker_face',overrides.get('color',base.get('marker_face')));edge=overrides.get('marker_edge',overrides.get('color',base.get('marker_edge')))
            o['current_style']={**{k:v for k,v in base.items() if k in ('marker','marker_pt')},**overrides,'color':face if face!='none' else edge,'marker_face':face,'marker_edge':edge,'alpha':overrides.get('alpha',base.get('marker_alpha',1))}
    artist_by_id={gid:a for gid,a,fields,ai in editable_artists(fig)}
    def current(a,fields):
        getters={'font_pt':'get_fontsize','line_pt':'get_linewidth','marker_pt':'get_markersize','line_style':'get_linestyle','marker_face':'get_markerfacecolor','marker_edge':'get_markeredgecolor'};result={}
        for key in fields:
            try:
                val=getattr(a,getters.get(key,'get_'+key))()
                if key=='alpha' and val is None:val=1
                if isinstance(val,(str,int,float,bool)) and (not isinstance(val,float) or np.isfinite(val)):result[key]=val
            except (AttributeError,TypeError,ValueError):pass
        return result
    for o in objects:
        if o.get('component') in artist_by_id:o['current_style']=current(artist_by_id[o['component']],o.get('editable',[]))
    registered={o.get('component') for o in objects}
    for gid,a,fields,ai in editable_artists(fig):
        if gid in registered or not a.get_visible() or gid.startswith(('curve_','point_style_','series_markers_','segment_style_')):continue
        if hasattr(a,'get_text') and not a.get_text():continue
        try:
            b=bounds(a)
            if not np.isfinite(b).all() and hasattr(a,'get_datalim'):
                bbox=fig.axes[ai].transData.transform_bbox(a.get_datalim(fig.axes[ai].transData));b=[bbox.x0/w,1-bbox.y1/h,bbox.width/w,bbox.height/h]
            if not np.isfinite(b).all() or (b[2]<=0 and b[3]<=0):continue
            b=[b[0]-.002 if b[2]<.004 else b[0],b[1]-.002 if b[3]<.004 else b[1],max(.004,b[2]),max(.004,b[3])]
            if b[0]+b[2]<0 or b[1]+b[3]<0 or b[0]>1 or b[1]>1:continue
            text=a.get_text() if hasattr(a,'get_text') else ''
            name=next((v for k,v in [('legend','图例元素'),('spine','轴线'),('tick_label','刻度文字'),('tick_mark','刻度线'),('bar_','柱形'),('bin_','直方柱'),('box_','箱线组件'),('violin_','分布轮廓'),('heat_cell','热图单元'),('error_','误差线'),('shape_','形状'),('annotation_','标注'),('physical_scale','比例尺'),('atom_','原子标记'),('roi_','区域标记')] if k in gid),'图形组件')
            o={'id':'component:'+gid,'kind':'component','component':gid,'label':text or name,'bounds':b,'editable':fields,'current_style':current(a,fields)}
            if hasattr(a,'get_xydata'):
                o['connected']=a.get_linestyle() not in ('None','none','',' ');xy=a.get_transform().transform(a.get_xydata());o['vertices']=[[float(x/w),float(1-y/h)] for x,y in xy if np.isfinite([x,y]).all()][:500]
            objects.append(o)
        except (ValueError,TypeError,OverflowError):continue
    if len(objects)>7000:objects=objects[:7000]
    Path(target,'interaction.json').write_text(json.dumps({'schema':2,'scope_revision':2,'aspect':w/h,'objects':objects,'point_count':total,'sampled':total>sum(o['kind']=='point' for o in objects)},ensure_ascii=False,allow_nan=False))
    if os.environ.get('VOLTF_INTERACTION_ONLY')=='1':raise InteractionReady()

def draw_plot(points,xlabel,ylabel,c,target,attribution=None):
    setup_fonts()
    global _use_cjk
    text=json.dumps(c,ensure_ascii=False)+xlabel+ylabel+' '.join(str(v) for row in points for v in row.values() if isinstance(v,str))
    _use_cjk=c['style']['font_family']=='Noto Sans SC' or any('\u2e80'<=char<='\u9fff' or '\uac00'<=char<='\ud7af' or '\uff00'<=char<='\uffef' for char in text)
    # Use this version's copied fonts for BOTH the original draw and portable
    # regeneration. Matplotlib orders embedded PDF objects by font filename;
    # different source/export directory order otherwise changes PDF bytes.
    directory=Path(os.environ.get('VOLTF_FONT_DIR',Path(target)/'code/fonts'))
    if not directory.is_dir():return _draw_plot(points,xlabel,ylabel,c,target,attribution)
    manager=font_manager.fontManager;original=list(manager.ttflist)
    files=sorted(directory.glob('*.ttf'))
    names={font_manager.FontProperties(fname=str(f)).get_name() for f in files}
    manager.ttflist=[entry for entry in original if entry.name not in names]
    for f in files:manager.addfont(str(f))
    manager._findfont_cached.cache_clear()  # pinned Matplotlib runtime
    try:return _draw_plot(points,xlabel,ylabel,c,target,attribution)
    finally:
        manager.ttflist=original;manager._findfont_cached.cache_clear()

def draw_research(ax,grouped,c,tpl,colors,label_for,axes=None):
    """All artists are vector paths/text, including heatmap cells and color scale."""
    import numpy as np
    from matplotlib.patches import Rectangle
    from matplotlib.colors import Normalize
    from matplotlib.cm import ScalarMappable
    kind=c['plot_type'];attached=[];colorbar=None
    category_labels={};row_labels={}
    if kind in ('heatmap','correlation'):
        values=[p['value'] for points in grouped.values() for p in points]
        lo,hi=c['analysis'].get('color_range') or ((-1,1) if kind=='correlation' else (min(values),max(values)))
        if lo==hi:lo-=.5;hi+=.5
        cmap=c['analysis'].get('color_map','auto');cmap=('coolwarm' if kind=='correlation' else 'viridis') if cmap=='auto' else cmap
        colorbar=ScalarMappable(norm=Normalize(lo,hi),cmap=cmap)
        if c['analysis'].get('cell_labels') and len(values)>300:raise ValidationError('单元格标签超过 300 个，请明确筛选范围')
    source_colors={key:colors[i%len(colors)] for i,key in enumerate(k for k,p in grouped.items() if not p[0].get("fit_line"))}
    for index,(series,points) in enumerate(grouped.items()):
        if axes is not None:ax=axes.get(points[0].get('axis','left'),axes['left'])
        color=source_colors.get(points[0].get("source_series",series),colors[index%len(colors)]);label=label_for(series,series)
        xx=[p['x'] for p in points];yy=[p['y'] for p in points]
        fit=bool(points[0].get('fit_line'))
        renderer=next((c['style'].get('series_renderers',{})[k] for k in series_selectors(series,points,index,label) if k in c['style'].get('series_renderers',{})),kind)
        if kind in ('line','scatter'):
            line,=ax.plot(xx,yy,label=label,color=color,lw=tpl['line_pt'],ls='--' if fit else '-' if renderer=='line' else 'none',marker='' if fit or renderer=='line' else 's' if renderer=='bar' else 'o',ms=tpl['marker_pt'],markerfacecolor=color,markeredgewidth=.4)
        elif kind=='ecdf':
            line,=ax.plot(xx,yy,label=label,color=color,lw=tpl['line_pt'],drawstyle='steps-post')
        elif kind in ('strip','raincloud','forest'):
            line,=ax.plot(xx,yy,label=label,color=color,lw=tpl['line_pt'],ls='none',marker='s' if kind=='forest' else 'o',ms=tpl['marker_pt'],markerfacecolor=color,markeredgewidth=.4)
        else:
            line,=ax.plot([],[],label=label,color=color,lw=tpl['line_pt'],ls='none',marker='s')
        line.set_gid('curve_'+str(index))
        if kind in ('line','scatter') and c['style'].get('step_where','none')!='none':line.set_drawstyle('steps-'+c['style']['step_where'])
        artists=[]
        if kind in ('line','scatter') and renderer=='bar':
            distances=np.diff(sorted(set(xx)));width=(min(distances) if len(distances) else 1)*.75
            line.set_data([],[])
            for j,bar in enumerate(ax.bar(xx,yy,width=width,color=color,edgecolor=color,linewidth=.5)):
                bar.set_gid(f'mixed_bar_{index}_{j}');artists.append(bar)
        if kind=='ecdf':
            # The left limit at the first observed value is zero; the actual
            # ECDF knots stay one-to-one with plot_data for point editing.
            start,=ax.plot([xx[0],xx[0]],[0,yy[0]],color=color,lw=tpl['line_pt'])
            start.set_gid(f'ecdf_left_limit_{index}');start._volt_follow_line_style=True;artists.append(start)
        elif kind in ('strip','raincloud'):
            center=points[0]['x_center'];category_labels[center]=series
            if kind=='raincloud':
                violin=ax.violinplot([yy],positions=[center-.06],widths=.64,showmedians=False,showextrema=False,bw_method='scott',points=100)
                for i,body in enumerate(violin['bodies']):
                    for path in body.get_paths():path.vertices[:,0]=np.minimum(path.vertices[:,0],center-.06)
                    body.set_gid(f'raincloud_{index}_density_{i}');body._volt_alpha_factor=.28;artists.append(body)
                box=ax.boxplot([yy],positions=[center+.045],widths=.12,patch_artist=True,manage_ticks=False,whis=1.5,showfliers=False,medianprops={'linewidth':1.2})
                for part,items in box.items():
                    for i,item in enumerate(items):
                        item.set_gid(f'raincloud_{index}_{part}_{i}')
                        if part=='boxes':item._volt_alpha_factor=.35
                        artists.append(item)
        elif kind=='forest':
            row_labels.update({p['y_center']:p['y_category'] for p in points})
            if any(p['x_error_low']>0 or p['x_error_high']>0 for p in points):
                errors=ax.errorbar(xx,yy,xerr=[[p['x_error_low'] for p in points],[p['x_error_high'] for p in points]],fmt='none',ecolor=color,elinewidth=tpl['line_pt'],capsize=2.5)
                for i,art in enumerate([*errors[1],*errors[2]]):art.set_gid(f'forest_interval_{index}_{i}');artists.append(art)
        elif kind=='bar':
            bars=ax.bar(xx,yy,width=.72/max(1,len(grouped)),color=color,edgecolor=color,linewidth=.5)
            for i,bar in enumerate(bars):bar.set_gid(f'bar_{index}_{i}');artists.append(bar)
            category_labels.update({round(p['x']):p['x_category'] for p in points})
        elif kind=='histogram':
            bars=ax.bar(xx,yy,width=[p['bin_right']-p['bin_left'] for p in points],color=color,alpha=.5,edgecolor=color,linewidth=.5)
            line.set_alpha(.5)
            for i,bar in enumerate(bars):bar.set_gid(f'bin_{index}_{i}');artists.append(bar)
        elif kind=='box':
            box=ax.boxplot([yy],positions=[xx[0]],widths=.52,patch_artist=True,manage_ticks=False,whis=1.5,showfliers=True,medianprops={'color':'#20242d','linewidth':1},flierprops={'marker':'o','markersize':2.5})
            for part,items in box.items():
                for i,item in enumerate(items):
                    item.set_gid(f'box_{index}_{part}_{i}')
                    if part=='boxes':item.set_facecolor(color);item.set_alpha(.55);artists.append(item)
            category_labels[xx[0]]=series
        elif kind=='violin':
            violin=ax.violinplot([yy],positions=[xx[0]],widths=.7,showmedians=True,showextrema=True,bw_method='scott',points=100)
            for part,items in violin.items():
                for i,item in enumerate(items if isinstance(items,list) else [items]):item.set_gid(f'violin_{index}_{part}_{i}');artists.append(item)
            line.set_alpha(.65);category_labels[xx[0]]=series
        elif kind in ('heatmap','correlation'):
            for i,p in enumerate(points):
                rect=Rectangle((p['x']-.5,p['y']-.5),1,1,facecolor=colorbar.to_rgba(p['value']),edgecolor='white',linewidth=.3)
                rect.set_gid(f'heat_cell_{index}_{i}');ax.add_patch(rect)
                if c['analysis'].get('cell_labels'):
                    rgba=colorbar.to_rgba(p['value']);ink='#ffffff' if sum(a*b for a,b in zip(rgba[:3],[.2126,.7152,.0722]))<.5 else '#1e2430'
                    text=ax.text(p['x'],p['y'],f"{p['value']:.2f}",ha='center',va='center',fontsize=c['style']['point_labels'].get('font_pt',tpl['font_pt']),color=ink);text.set_gid(f'cell_label_{index}_{i}')
            xs={p['x']:p['x_category'] for p in points};ys={p['y']:p['y_category'] for p in points}
            ax.set_xticks(list(xs),list(xs.values()),rotation=35,ha='right');ax.set_yticks(list(ys),list(ys.values()))
            ax.set_xlim(min(xs)-.5,max(xs)+.5);ax.set_ylim(max(ys)+.5,min(ys)-.5)
        if kind in ('line','scatter','bar'):artists.extend(_scientific_layout().add_uncertainty(ax,points,c,line,f'error_{index}'))
        attached.append((line,artists))
    if category_labels:
        ax.set_xticks(list(category_labels),list(category_labels.values()))
    if row_labels:
        ax.set_yticks(list(row_labels),list(row_labels.values()));ax.set_ylim(max(row_labels)+.6,min(row_labels)-.6)
    if kind in ('box','violin','strip','raincloud'):ax.set_xlim(-.6,len(grouped)-.4)
    if kind=='ecdf':ax.set_ylim(-.02,1.04)
    if kind in ('bar','histogram'):ax.set_ylim(bottom=0)
    return attached,colorbar

def _draw_plot(points,xlabel,ylabel,c,target,attribution=None):
    if c.get('analysis',{}).get('scientific',{} ) and c['analysis']['scientific'].get('operation')!='none':
        # Reproduction redraws verified computed values, never recomputes science.
        import json
        base=Path(__file__).resolve().parent.parent
        candidates=[Path(target)/'scientific_display.json',base/'data/scientific_display.json',base/'scientific_display.json']
        saved=next((p for p in candidates if p.is_file()),None)
        if not saved:raise ValueError('缺少科学分析配置快照，不能重绘旧结果')
        if json.loads(saved.read_text())['scientific']!=c['analysis']['scientific']:raise ValueError('科学分析参数已变更，请回到应用重新计算；复现脚本只重绘保存的结果')
    if c.get('plot_type')=='xrd' and c.get('materials',{}).get('fit')=='rietveld':
        from rietveld_visualizer import draw_plot as refinement_plot
        return refinement_plot(points,xlabel,ylabel,c,target,attribution)
    if c.get('plot_type') in ('xrd','micrograph'):
        from material_visualizer import draw_plot as material_plot
        return material_plot(points,xlabel,ylabel,c,target,attribution)
    target=Path(target);target.mkdir(parents=True,exist_ok=True)
    tpl=copy.deepcopy(TEMPLATES[c['template']])
    for k in ('width_mm','height_mm','font_pt','line_pt'):
        if c['style'][k] is not None: tpl[k]=c['style'][k]
    plt.rcParams.update({'font.family':font_families(c['style']['font_family']),'font.size':tpl['font_pt'],
        'text.parse_math':False,'svg.fonttype':'none','svg.hashsalt':'batteryplot-'+VERSION,'pdf.fonttype':42,
        'path.simplify':False,'axes.linewidth':tpl['spine_pt'],'axes.unicode_minus':False,'font.weight':c['style']['font_weight'],'font.style':c['style']['font_style'],'axes.labelweight':c['style']['font_weight'],'axes.titleweight':c['style']['font_weight']})
    fig,ax=plt.subplots(figsize=(tpl['width_mm']/25.4,tpl['height_mm']/25.4))
    # Fixed margins preserve physical width and typography. No bbox_inches=tight size drift.
    fig.subplots_adjust(left=0.20 if tpl['font_pt']>=10 else 0.18,right=0.97,bottom=0.22 if tpl['font_pt']>=10 else 0.18,top=0.97)
    if c['plot_type']=='gcd' and len(c['phases'])==2 and c['style']['phase_key']:
        fig.subplots_adjust(bottom=0.28 if tpl['font_pt']>=10 else 0.24)
        fig.text(0.20 if tpl['font_pt']>=10 else 0.18,0.025,'Solid: charge; dashed: discharge',fontsize=max(5,tpl['font_pt']-1.5))
    layout=_scientific_layout()
    assign_axes,make_axes,finish_extra_axes,add_insets=layout.assign_axes,layout.make_axes,layout.finish_extra_axes,layout.add_insets
    points=assign_axes(points,c,series_selectors)
    grouped=defaultdict(list)
    for p in points: grouped[p['series']].append(p)
    colors=c['style'].get('palette_colors') or PALETTES[c['style']['palette']]; gcd_keys={}
    def label_for(original,cell,derived=None,source_id=None):
        labels=c['style']['legend_labels'];text=labels.get(original,labels.get(derived,labels.get(source_id,labels.get(cell,labels.get('*',original)))))
        return text+' (derived)' if derived and '(derived)' not in text else text
    axes=make_axes(fig,ax,grouped,c);ax2=axes.get('right')
    research_artists=[]
    colorbar_info=None
    if c['plot_type'] in RESEARCH_TYPES:
        research_artists,colorbar_info=draw_research(ax,grouped,c,tpl,colors,label_for,axes)
    for index,(series,p) in enumerate(grouped.items()):
        if c['plot_type'] in RESEARCH_TYPES:continue
        plot_ax=axes[p[0].get('axis','left')]
        phase=p[0]['phase']
        if c['plot_type']=='gcd':
            key=(p[0]['cell_id'],p[0]['cycle_index'],p[0].get('source_dataset_id',''),p[0].get('derived_id',''));  first_key=key not in gcd_keys; gcd_keys.setdefault(key,len(gcd_keys)); color_index=gcd_keys[key]
            line,=plot_ax.plot([q['x'] for q in p],[q['y'] for q in p],color=colors[color_index%len(colors)],
                         ls='-' if phase=='charge' else '--',lw=tpl['line_pt'],label=(label_for(p[0].get('legend_key',f"{key[0]}, cycle {key[1]}"),key[0],p[0].get('derived_id'),p[0].get('source_dataset_id'))+(' · '+phase if c['style']['gcd_legend_mode']=='by_phase' else '')) if first_key or c['style']['gcd_legend_mode']=='by_phase' else '_nolegend_')
        else:
            # Input order represents test chronology for rate; cycling has been validated monotonic.
            line,=plot_ax.plot([q['x'] for q in p],[q['y'] for q in p],color=colors[(list(dict.fromkeys(g[0].get('cell_id',k) for k,g in grouped.items())).index(p[0]['cell_id']) if ax2 is not None else index)%len(colors)],
                         lw=tpl['line_pt'],marker=('s' if p[0].get('axis')=='right' else 'o') if ax2 is not None else ('o' if c['plot_type'] in ('cycling','nyquist') else ('s' if c['plot_type']=='rate' else '')),ms=tpl['marker_pt'],
                         markerfacecolor='white',markeredgewidth=0.7,label=label_for(p[0].get('cell_id',series) if c['plot_type'] in ('cv','nyquist','bode_magnitude','bode_phase') and p[0].get('cycle_index')==0 else series,p[0].get('cell_id',series),p[0].get('derived_id'),p[0].get('source_dataset_id')))
        line.set_gid('curve_'+str(index))
    if c["plot_type"] in RESEARCH_TYPES and len(axes)>1 and c["style"]["ylabel"] is None:ylabel=" / ".join(k for k,g in grouped.items() if g[0].get("axis","left")=="left")
    ax.set_xlabel(xlabel); ax.set_ylabel(ylabel)
    if c['plot_type']=='rate':
        ax.set_xticks(sorted({p['x'] for p in points}))
        if c['rate_presentation']=='by_cycle' and c['style'].get('rate_annotations',True):
            first=next(iter(grouped.values()))
            for index,block in enumerate(rate_annotation_blocks(first,c['rate_axis'])):
                artist=ax.annotate(block['text'],(block['x'],block['y']),xytext=(0,6),textcoords='offset points',ha='center',fontsize=c['style'].get('legend_font_pt') or max(5,tpl['font_pt']-1))
                artist.set_gid('rate_label_'+str(index))
    if c['template']=='am_clear':
        ax.set_xlabel(re.sub(r'\(([^()]*)\)$',r'[\1]',xlabel))
        ax.set_ylabel(re.sub(r'\(([^()]*)\)$',r'[\1]',ylabel))
    ax.spines[['top','right']].set_visible(False); ax.tick_params(direction='out',width=tpl['spine_pt'],length=3,pad=2)
    if c['style']['xlim']: ax.set_xlim(c['style']['xlim'])
    if c['style']['ylim']: ax.set_ylim(c['style']['ylim'])
    if c['style']['legend']!='none':
        legend_anchor={'bbox_to_anchor':(0.08,0.0)} if c['plot_type']=='gcd' and c['style']['legend']=='lower left' else {}
        legend=ax.legend(loc=c['style']['legend'],frameon=False,fontsize=max(5,tpl['font_pt']-1),handlelength=1.5,
                         labelspacing=0.3,borderpad=0.1,**legend_anchor)
        legend.set_gid('legend')
    apply_style(fig,ax,c,grouped,tpl)
    # Setting a Matplotlib scale resets its locator/formatter. Restore category
    # labels after the shared styling step without undoing explicit axis edits.
    if c['plot_type'] in ('bar','box','violin','heatmap','correlation','strip','raincloud','forest'):
        st=c['style'];all_points=[p for values in grouped.values() for p in values]
        category_axes=['x','y'] if c['plot_type'] in ('heatmap','correlation') else ['y'] if c['plot_type']=='forest' else ['x']
        for axis in category_axes:
            if st[axis+'scale']!='linear':raise ValidationError('类别坐标轴不能改为对数轴')
            if st.get(axis+'ticks') is not None or st.get(axis+'tick_step') is not None:continue
            labels={p.get(axis+'_center',round(p[axis])):p.get(axis+'_category','') for p in all_points}
            bounds=getattr(ax,'get_'+axis+'lim')()
            getattr(ax,'set_'+axis+'ticks')(list(labels),list(labels.values()),rotation=st.get(axis+'tick_rotation',0))
            getattr(ax,'set_'+axis+'lim')(bounds)
    for line,artists in research_artists:
        for artist in artists:
            artist.set_visible(line.get_visible())
            factor=getattr(artist,'_volt_alpha_factor',None)
            artist.set_alpha((line.get_alpha() if line.get_alpha() is not None else 1)*factor if factor is not None else line.get_alpha())
            if hasattr(artist,'set_facecolor'):artist.set_facecolor(line.get_color())
            if hasattr(artist,'set_edgecolor'):artist.set_edgecolor(line.get_color())
            if hasattr(artist,'set_color'):artist.set_color(line.get_color())
            if hasattr(artist,'set_linewidth'):artist.set_linewidth(line.get_linewidth())
            if getattr(artist,'_volt_follow_line_style',False):artist.set_linestyle(line.get_linestyle())
    if c['plot_type']=='bar' and c['style'].get('bar_gradient'):
        from appearance_artists import gradient_bars
        st=c['style']
        gradient_bars(ax,st['bar_gradient'],st.get('bar_edge_color'),st.get('bar_edge_pt'))
    if colorbar_info is not None:
        colorbar=fig.colorbar(colorbar_info,ax=ax,fraction=.045,pad=.035)
        colorbar.set_label(c['analysis'].get('color_label') or ('Pearson r' if c['plot_type']=='correlation' else c['mapping']['value']))
        colorbar.solids.set_rasterized(False)
        # Reserve space for long matrix labels and the colorbar without changing
        # physical output size. Explicit user margins remain authoritative.
        if c['style'].get('margins') is None:fig.tight_layout(pad=1.0)
    bbox=c['style'].get('legend_bbox')
    if c['style'].get('margins') is None and bbox and any(v<0 or v>1 for v in bbox):
        fig.tight_layout(pad=1.0)
    finish_extra_axes(fig,axes,grouped,c,tpl,configure_ticks)
    tpl['insets']=add_insets(fig,ax,grouped,c,tpl,series_selectors,configure_ticks)
    tpl['series_catalog']=[{'key':key,'index':i+1,'display_label':next(line for axes in fig.axes for line in axes.lines if line.get_gid()=='curve_'+str(i)).get_label(),'phase':p[0].get('phase'),'cycle_index':p[0].get('cycle_index'),'axis':p[0].get('axis','left')} for i,(key,p) in enumerate(grouped.items())]
    tag_components(fig)
    write_interaction(fig,target,grouped,c)
    for ext in ('svg','pdf','png'):
        export_meta={'Creator':'Battery Plot Agent '+VERSION,'CreationDate':None,'ModDate':None,**({'Subject':attribution} if attribution else {})} if ext=='pdf' else ({'Creator':'Battery Plot Agent '+VERSION,'Date':None,**({'Description':attribution} if attribution else {})} if ext=='svg' else ({'Attribution':attribution} if attribution else None))
        fig.savefig(target/('figure.'+ext),dpi=600,metadata=export_meta)
        if ext=='svg':make_svg_editable(target/'figure.svg')
    fig.savefig(target/'preview.png',dpi=min(300,1200/max(fig.get_size_inches())),metadata={'Software':'VoltFigure preview'})
    from native_pptx import write_pptx
    tpl['pptx']=write_pptx(fig,target/'figure.pptx',attribution)
    tpl['geometry']={'axes_bounds':list(map(float,ax.get_position().bounds)),'xlim':list(map(float,ax.get_xlim())),'ylim':list(map(float,ax.get_ylim())),'xticks':list(map(float,ax.get_xticks())),'yticks':list(map(float,ax.get_yticks())),'xscale':ax.get_xscale(),'yscale':ax.get_yscale()}
    tpl['geometry']['axis_catalog']=[{'id':key,'xlabel':a.get_xlabel(),'ylabel':a.get_ylabel(),'xlim':list(map(float,a.get_xlim())),'ylim':list(map(float,a.get_ylim())),'xscale':a.get_xscale(),'yscale':a.get_yscale()} for key,a in axes.items()]
    if ax2 is not None:tpl['geometry'].update(y2lim=list(map(float,ax2.get_ylim())),y2ticks=list(map(float,ax2.get_yticks())),y2scale=ax2.get_yscale())
    plt.close(fig)
    return tpl
