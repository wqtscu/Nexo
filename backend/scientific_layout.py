"""Validated scientific axes and vector insets; no resampling or inferred units."""
import copy, math, re
import numpy as np

XY_TYPES={'line','scatter','cycling','cycling_ce','rate','gcd','coulombic_efficiency','voltage_time','current_time','dqdv','dvdq','energy','energy_efficiency','cv','nyquist','bode_magnitude','bode_phase'}
AXIS_IDS=('left','right','right2','right3')

def number(v):return type(v) in (int,float) and math.isfinite(v)
def pair(v):return isinstance(v,list) and len(v)==2 and all(number(x) for x in v) and v[0]<v[1]
def validate(st):
    for axis in ('x','y','y2'):
        if st.get(axis+'scale')=='log' and st.get(axis+'lim') is not None and min(st[axis+'lim'])<=0:raise ValueError('对数坐标范围必须为正数')
    if st.get('error_display','bars') not in ('bars','band','both','none'):raise ValueError('误差显示方式需 bars/band/both/none')
    if not number(st.get('band_alpha',.18)) or not 0<=st.get('band_alpha',.18)<=1:raise ValueError('误差带透明度需0–1')
    if st.get('step_where','none') not in ('none','pre','mid','post'):raise ValueError('阶梯位置需 none/pre/mid/post')
    renderers=st.get('series_renderers',{})
    if not isinstance(renderers,dict) or len(renderers)>100 or any(not isinstance(k,str) or not k or v not in ('line','scatter','bar') for k,v in renderers.items()):raise ValueError('系列画法需真实系列名称到 line/scatter/bar 的映射')
    assignments=st.get('series_axes',{})
    if not isinstance(assignments,dict) or len(assignments)>100 or any(not isinstance(k,str) or not k or len(k)>300 or v not in AXIS_IDS for k,v in assignments.items()):raise ValueError('series_axes 需实际系列名称到 left/right/right2/right3 的映射')
    extra=st.get('extra_y_axes',[])
    if not isinstance(extra,list) or len(extra)>2:raise ValueError('最多支持两根额外纵轴（总计四根）')
    ids=[]
    for a in extra:
        if not isinstance(a,dict) or set(a)-{'id','label','lim','scale','ticks','tick_step','color'} or a.get('id') not in ('right2','right3'):raise ValueError('额外纵轴需 right2/right3 标识和独立参数')
        ids.append(a['id'])
        if a.get('lim') is not None and not pair(a['lim']):raise ValueError('额外轴范围需递增有限数值')
        if a.get('scale','linear') not in ('linear','log'):raise ValueError('额外轴支持 linear/log')
        if a.get('scale')=='log' and a.get('lim') is not None and min(a['lim'])<=0:raise ValueError('对数轴范围必须为正数')
        if a.get('label') is not None and (not isinstance(a['label'],str) or len(a['label'])>300):raise ValueError('额外轴标题无效')
        if a.get('color') is not None and not re.fullmatch('#[0-9a-fA-F]{6}',str(a['color'])):raise ValueError('轴颜色需 #RRGGBB')
        if a.get('ticks') is not None and (not isinstance(a['ticks'],list) or not 1<=len(a['ticks'])<=100 or not all(number(x) for x in a['ticks'])):raise ValueError('轴刻度无效')
        if a.get('tick_step') is not None and (not number(a['tick_step']) or a['tick_step']<=0):raise ValueError('轴刻度间隔需正数')
    if len(ids)!=len(set(ids)):raise ValueError('额外纵轴 ID 重复')
    top=st.get('secondary_x')
    if top is not None:
        if not isinstance(top,dict) or set(top)-{'scale','offset','label'} or not number(top.get('scale')) or top['scale']==0 or not number(top.get('offset',0)) or not isinstance(top.get('label',''),str) or len(top.get('label',''))>300:raise ValueError('顶部换算轴需用户明确提供 scale（非零）、offset 和 label；不猜测换算关系')
    insets=st.get('insets',[])
    if not isinstance(insets,list) or len(insets)>4:raise ValueError('一张图最多四个嵌入小图')
    ids=[]
    for v in insets:
        if not isinstance(v,dict) or set(v)-{'id','bounds','series','xlim','ylim','xlabel','ylabel','title','legend','font_pt','connectors','xscale','yscale','xtick_step','ytick_step','axis','legend_font_pt','legend_columns','legend_title'}:raise ValueError('小图参数包含未知字段')
        ident=v.get('id');b=v.get('bounds');ids.append(ident)
        if not isinstance(ident,str) or not re.fullmatch('[A-Za-z][A-Za-z0-9_-]{0,31}',ident):raise ValueError('小图 ID 需字母开头，最多32位')
        if not isinstance(b,list) or len(b)!=4 or not all(number(x) for x in b) or min(b[:2])<0 or min(b[2:])<.12 or b[0]+b[2]>1.000001 or b[1]+b[3]>1.000001:raise ValueError('小图 bounds 为主轴内 [left,bottom,width,height]，需完整位于0–1，宽高至少0.12')
        if not isinstance(v.get('series',[]),list) or len(v.get('series',[]))>40 or any(not isinstance(x,str) or not x or len(x)>300 for x in v.get('series',[])):raise ValueError('小图 series 需实际曲线名称列表')
        if v.get('axis','left') not in AXIS_IDS:raise ValueError('小图 axis 无效')
        for k in ('xlim','ylim'):
            if v.get(k) is not None and not pair(v[k]):raise ValueError('小图范围需两个递增有限数值')
        for k in ('xlabel','ylabel','title'):
            if k in v and (not isinstance(v[k],str) or len(v[k])>200):raise ValueError('小图文字无效')
        for k in ('xscale','yscale'):
            if v.get(k,'linear') not in ('linear','log'):raise ValueError('小图轴支持 linear/log')
        for k in ('xtick_step','ytick_step'):
            if v.get(k) is not None and (not number(v[k]) or v[k]<=0):raise ValueError('小图刻度间隔需正数')
        if 'font_pt' in v and (not number(v['font_pt']) or not 4<=v['font_pt']<=24):raise ValueError('小图字号需4–24pt')
        if 'legend_font_pt' in v and (not number(v['legend_font_pt']) or not 4<=v['legend_font_pt']<=24):raise ValueError('小图图例字号需4–24pt')
        if 'legend_columns' in v and (type(v['legend_columns']) is not int or not 1<=v['legend_columns']<=8):raise ValueError('小图图例列数需1–8')
        if 'legend_title' in v and (not isinstance(v['legend_title'],str) or len(v['legend_title'])>200):raise ValueError('小图图例标题无效')
        if type(v.get('connectors',False)) is not bool:raise ValueError('小图 connectors 需布尔值')
        if v.get('connectors') and (v.get('xlim') is None or v.get('ylim') is None):raise ValueError('放大区域框与连线需要明确 xlim 和 ylim')
        if v.get('legend','none') not in ('none','upper right','upper left','lower right','lower left','best'):raise ValueError('小图图例位置无效')
    if len(ids)!=len(set(ids)):raise ValueError('小图 ID 重复')

def assign_axes(points,c,selectors):
    # Presentation assignment is separate from stored numeric plot_data.
    values=copy.deepcopy(points);groups={}
    for p in values:groups.setdefault(p['series'],[]).append(p)
    mapping=c['style'].get('series_axes',{});known=set()
    if (mapping or c['style'].get('extra_y_axes') or c['style'].get('insets') or c['style'].get('secondary_x')) and c['plot_type'] not in XY_TYPES:raise ValueError('多轴与嵌入小图当前用于XY曲线/散点；此统计图请用独立面板组图，不会静默忽略')
    for i,(key,pts) in enumerate(groups.items()):
        choices=selectors(key,pts,i,key);known.update(choices)
        chosen=next((mapping[k] for k in choices if k in mapping),pts[0].get('axis') or 'left')
        for p in pts:p['axis']=chosen
    missing=(set(mapping)|set(c['style'].get('series_renderers',{})))-known
    if (c['style'].get('series_renderers') or c['style'].get('step_where','none')!='none' or c['style'].get('error_display','bars')!='bars') and c['plot_type'] not in ('line','scatter'):raise ValueError('混合画法、阶梯和误差带当前用于通用 line/scatter 图')
    if missing:raise ValueError('坐标轴分配找不到实际系列：'+', '.join(sorted(missing)))
    used={p['axis'] for p in values}
    extra={a['id']:a for a in c['style'].get('extra_y_axes',[])}
    if used-{'left','right'}-set(extra):raise ValueError('请为 right2/right3 提供 extra_y_axes 参数')
    if set(extra)-used:raise ValueError('额外纵轴没有对应数据系列')
    return values

def make_axes(fig,ax,grouped,c):
    used={p[0].get('axis','left') for p in grouped.values()};axes={'left':ax};ax._volt_axis_role='left'
    if 'left' not in used:raise ValueError('至少保留一个左轴数据系列；右轴用于叠加其他量纲')
    rights=[key for key in AXIS_IDS[1:] if key in used]
    for i,key in enumerate(rights):
        a=ax.twinx();a._volt_axis_role=key
        if i:a.spines['right'].set_position(('outward',42*i))
        axes[key]=a
    if rights:fig.subplots_adjust(right=max(.50,.80-.12*(len(rights)-1)))
    return axes

def finish_extra_axes(fig,axes,grouped,c,tpl,configure_ticks):
    st=c['style'];options={a['id']:a for a in st.get('extra_y_axes',[])}
    for key,a in axes.items():
        if key in ('left','right'):continue
        o=options[key];a.spines[['top','bottom','left']].set_visible(False);a.patch.set_visible(False)
        color=o.get('color',st['label_color'] or '#333333');a.spines['right'].set_color(color);a.spines['right'].set_linewidth(st['spine_pt'] or tpl['spine_pt'])
        a.set_ylabel(o.get('label',key),fontsize=st['label_font_pt'] or tpl['font_pt'],color=color);a.tick_params(axis='y',colors=color,labelsize=st['tick_font_pt'] or tpl['font_pt'],direction=st['tick_direction'])
        a.set_yscale(o.get('scale','linear'))
        if o.get('scale')=='log' and any(p['y']<=0 for ps in grouped.values() for p in ps if p['axis']==key):raise ValueError('对数轴对应的数据必须为正数')
        if o.get('ticks') is not None:a.set_yticks(o['ticks'])
        if o.get('lim') is not None:a.set_ylim(o['lim'])
        configure_ticks(a,'y',{'ytick_step':o.get('tick_step')})
    top=st.get('secondary_x')
    if top:
        # A separate real Axes keeps ticks/text editable in SVG and native PPTX.
        parent=axes['left'];a=parent.twiny();a._volt_axis_role='top';a.patch.set_visible(False)
        scale,offset=top['scale'],top.get('offset',0)
        if parent.get_xscale()!='linear':raise ValueError('顶部线性换算轴仅支持线性主横轴；对数换算需单独定义方法')
        a.set_xlim([x*scale+offset for x in parent.get_xlim()]);a.set_xticks([x*scale+offset for x in parent.get_xticks() if min(parent.get_xlim())<=x<=max(parent.get_xlim())])
        a.set_xlabel(top.get('label',''),fontsize=st['label_font_pt'] or tpl['font_pt']);a.tick_params(labelsize=st['tick_font_pt'] or tpl['font_pt'],direction=st['tick_direction'])
        a.spines[['left','right','bottom']].set_visible(False);a.spines['top'].set_linewidth(st['spine_pt'] or tpl['spine_pt'])
        if not st['margins']:fig.subplots_adjust(top=min(fig.subplotpars.top,.83))
        axes['top']=a

def add_insets(fig,ax,grouped,c,tpl,selectors,configure_ticks):
    from matplotlib.lines import Line2D
    from matplotlib.patches import Rectangle,ConnectionPatch
    from matplotlib.collections import LineCollection
    specs=c['style'].get('insets',[]);sources={line.get_gid():line for a in fig.axes for line in a.lines};result=[]
    for spec in specs:
        ident=spec['id'];prefix='inset_'+ident+'_';wanted=spec.get('series',[]);chosen=[]
        for i,(key,pts) in enumerate(grouped.items()):
            line=sources['curve_'+str(i)]
            if wanted and any(s in selectors(key,pts,i,line.get_label()) for s in wanted) or not wanted and pts[0].get('axis','left')==spec.get('axis','left'):chosen.append((i,key,pts,line))
        if not chosen:raise ValueError('小图没有匹配的实际曲线')
        unknown=[s for s in wanted if not any(s in selectors(key,pts,i,line.get_label()) for i,key,pts,line in chosen)]
        if unknown:raise ValueError('小图找不到曲线：'+', '.join(unknown))
        roles={pts[0].get('axis','left') for i,key,pts,line in chosen}
        if len(roles)>1:raise ValueError('一个小图使用一种纵轴量纲；请指定 series 或 axis，或创建多个小图')
        parent=chosen[0][3].axes;px,py,pw,ph=ax.get_position().bounds;x,y,w,h=spec['bounds'];rect=[px+x*pw,py+y*ph,w*pw,h*ph]
        inner=fig.add_axes(rect,zorder=8+len(result));inner._volt_axis_role='inset:'+ident;inner._volt_inset_id=ident
        inner.set_facecolor(c['style']['axes_background']);font=spec.get('font_pt',max(4,tpl['font_pt']-1))
        for i,key,pts,line in chosen:
            # Preserve marker and segment styles already resolved by the parent.
            prefixes=(f'point_style_{i}_',f'segment_style_{i}_')
            candidates=[a for a in parent.lines if a.get_gid() in (f'curve_{i}',f'series_markers_{i}') or (a.get_gid() or '').startswith(prefixes)]
            for source in candidates:
                clone=Line2D([],[]);clone.update_from(source);clone.set_data(source.get_xdata(),source.get_ydata());clone.set_transform(inner.transData);clone.set_clip_box(None);clone.set_clip_path(inner.patch);clone.set_gid(prefix+source.get_gid());inner.add_line(clone)
            for source in parent.patches:
                if (source.get_gid() or '').startswith(f'mixed_bar_{i}_'):
                    clone=Rectangle(source.get_xy(),source.get_width(),source.get_height());clone.update_from(source);clone.set_transform(inner.transData);clone.set_gid(prefix+source.get_gid());inner.add_patch(clone)
            add_uncertainty(inner,pts,c,line,prefix+f'uncertainty_{i}',inset=True)
        inner.relim();inner.autoscale_view()
        for axis in ('x','y'):
            scale=spec.get(axis+'scale',getattr(parent,'get_'+axis+'scale')());getattr(inner,'set_'+axis+'scale')(scale)
            if scale=='log' and any(p[axis]<=0 for _,_,pts,_ in chosen for p in pts):raise ValueError('小图对数轴对应的数据必须为正数')
            lim=spec.get(axis+'lim')
            if lim is not None:getattr(inner,'set_'+axis+'lim')(lim)
            if scale=='log' and min(getattr(inner,'get_'+axis+'lim')())<=0:raise ValueError('小图对数范围必须为正数')
            configure_ticks(inner,axis,{axis+'tick_step':spec.get(axis+'tick_step')})
            getattr(inner,'set_'+axis+'label')(spec.get(axis+'label',''),fontsize=font,labelpad=2)
        inner.tick_params(labelsize=font,direction=c['style']['tick_direction'],length=2,pad=2)
        for spine in inner.spines.values():spine.set_linewidth(tpl['spine_pt']);spine.set_color(c['style']['spine_color'])
        inner.set_title(spec.get('title',''),fontsize=font,pad=3)
        if spec.get('legend','none')!='none':inner.legend(loc=spec['legend'],fontsize=spec.get('legend_font_pt',font),ncol=spec.get('legend_columns',1),title=spec.get('legend_title',''),title_fontsize=spec.get('legend_font_pt',font),frameon=False)
        if spec.get('connectors'):
            x0,x1=spec['xlim'];y0,y1=spec['ylim'];box=Rectangle((x0,y0),x1-x0,y1-y0,fill=False,edgecolor='#777777',linewidth=.6,zorder=5);box.set_gid(prefix+'zoom_region');parent.add_patch(box)
            for j,(xyA,xyB) in enumerate([((x0,y1),(0,0)),((x1,y1),(1,0))]):
                connector=ConnectionPatch(xyA=xyA,xyB=xyB,coordsA=parent.transData,coordsB=inner.transAxes,color='#999999',linewidth=.5,zorder=6,clip_on=False);connector.set_gid(prefix+'connector_'+str(j));parent.add_artist(connector)
        result.append({'id':ident,'bounds':list(inner.get_position().bounds),'xlim':list(inner.get_xlim()),'ylim':list(inner.get_ylim()),'series':[key for _,key,_,_ in chosen],'axis':next(iter(roles))})
    return result

def add_uncertainty(ax,points,c,line,prefix,inset=False):
    from matplotlib.lines import Line2D
    if not points or not any(p.get('y_error',0) or 'y_lower' in p for p in points):return []
    x=np.array([p['x'] for p in points]);y=np.array([p['y'] for p in points]);low=np.array([p.get('y_lower',p['y']-p.get('y_error',0)) for p in points]);high=np.array([p.get('y_upper',p['y']+p.get('y_error',0)) for p in points])
    mode=c['style'].get('error_display','bars');artists=[]
    if mode in ('band','both'):
        if len(x)>1 and not (np.all(np.diff(x)>0) or np.all(np.diff(x)<0)):raise ValueError('误差带需要每个系列横轴严格单调；请明确排序或分组，不会自动修改数据')
        step=c['style'].get('step_where','none');band=ax.fill_between(x,low,high,color=line.get_color(),alpha=c['style'].get('band_alpha',.18),step=None if step=='none' else step,zorder=line.get_zorder()-.2);band.set_gid(prefix+'_band');band._volt_alpha_factor=c['style'].get('band_alpha',.18);artists.append(band)
    if mode in ('bars','both'):
        e=ax.errorbar(x,y,yerr=[y-low,high-y],fmt='none',ecolor=line.get_color(),elinewidth=line.get_linewidth(),capsize=2)
        for i,a in enumerate([*e[1],*e[2]]):a.set_gid(prefix+'_'+str(i));artists.append(a)
    return artists
