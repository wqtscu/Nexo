"""Selectable Matplotlib artists and bounded local edits for code-generated figures.
No pickles, model code, source-data writes or scientific transforms in this adapter.
"""
import json
import numpy as np
from matplotlib.lines import Line2D
from matplotlib.collections import PathCollection, LineCollection
from matplotlib.colors import to_hex
from matplotlib.markers import MarkerStyle

TEXT_FIELDS = ['text', 'font_pt', 'color', 'rotation', 'visible', 'alpha']
LINE_FIELDS = ['color', 'line_pt', 'line_style', 'visible', 'alpha', 'marker', 'marker_pt']
OVERLAY = 'nexo-selection-overlay'


def catalog(fig):
    result = []
    def add(key, artist, kind, label, fields, **extra):
        if artist is not None:
            result.append((dict(id=key, kind=kind, label=str(label)[:160], editable=fields, **extra), artist))
    for ai, ax in enumerate(fig.axes):
        if ax.name != 'rectilinear':
            continue
        prefix = f'a{ai}'
        add(prefix+':axes', ax, 'axes', '坐标轴 '+str(ai+1), ['xlim','ylim','xscale','yscale'], axis_index=ai)
        for name, text in [('xlabel',ax.xaxis.label),('ylabel',ax.yaxis.label),('title',ax.title)]:
            if text.get_text():add(prefix+':'+name,text,'component',text.get_text(),TEXT_FIELDS,component=prefix+':'+name)
        for axis_name, axis in [('x',ax.xaxis),('y',ax.yaxis)]:
            for ti, text in enumerate(axis.get_ticklabels()):
                if text.get_text():
                    key=f'{prefix}:{axis_name}tick{ti}';add(key,text,'component',text.get_text(),[f for f in TEXT_FIELDS if f!='text'],component=key)
        for li, line in enumerate(ax.lines):
            if line.get_gid()==OVERLAY or line.get_transform()!=ax.transData:continue
            key=f'{prefix}:line{li}'
            add('curve:'+key,line,'curve',line.get_label(),LINE_FIELDS,series=key,connected=getattr(line,'_nexo_original_linestyle',line.get_linestyle()) not in ('None','none','',' '))
        for ci, collection in enumerate(ax.collections):
            if not isinstance(collection,PathCollection) or collection.get_gid()==OVERLAY:continue
            key=f'{prefix}:scatter{ci}'
            add('curve:'+key,collection,'curve',collection.get_label(),['color','marker','marker_pt','alpha','visible'],series=key,connected=False)
        legend=ax.get_legend()
        if legend:
            key=prefix+':legend';add(key,legend,'component','图例', ['font_pt','position','columns','title','visible'],component=key)
            for ti,text in enumerate(legend.get_texts()):
                key=f'{prefix}:legend_text_{ti}';add(key,text,'component',text.get_text(),TEXT_FIELDS,component=key)
            for hi,handle in enumerate(legend.legend_handles):
                if isinstance(handle,Line2D):
                    key=f'{prefix}:legend_handle_{hi}';add(key,handle,'component','图例符号 '+str(hi+1),LINE_FIELDS,component=key)
        for ti,text in enumerate(ax.texts):
            if text.get_gid()!=OVERLAY:
                key=f'{prefix}:text{ti}';add(key,text,'component',text.get_text(),TEXT_FIELDS,component=key)
    return result


def coordinates(artist):
    if isinstance(artist,Line2D):return np.asarray(artist.get_xydata(),dtype=float)
    if isinstance(artist,PathCollection):return np.ma.filled(artist.get_offsets(),np.nan).astype(float)
    return None


def geometry(fig):
    fig.canvas.draw();renderer=fig.canvas.get_renderer();width,height=fig.canvas.get_width_height()
    objects=[];budget=7000;sampled=False
    def bounds(artist):
        box=artist.get_window_extent(renderer)
        return [float(box.x0/width),float(1-box.y1/height),float(box.width/width),float(box.height/height)]
    for item,artist in catalog(fig):
        if not artist.get_visible():continue
        row=dict(item)
        if row['kind']=='curve':
            xy=coordinates(artist)
            if xy is None or not len(xy):continue
            ax=artist.axes;row['bounds']=bounds(ax);row['point_count']=len(xy)
            row['current_style']={'color':to_hex(artist.get_color()) if isinstance(artist,Line2D) else to_hex(artist.get_facecolors()[0]) if len(artist.get_facecolors()) else '#000000'}
            objects.append(row)
            step=max(1,int(np.ceil(len(xy)/max(1,budget))));sampled=sampled or step>1
            screen=ax.transData.transform(xy)
            for index in range(0,len(xy),step):
                x,y=screen[index]
                if not budget:sampled=True;break
                if np.isfinite([x,y]).all() and ax.bbox.contains(x,y):
                    objects.append(dict(id=f"point:{row['series']}:{index+1}",kind='point',series=row['series'],index=index+1,label=row['label']+' · '+str(index+1),position=[float(x/width),float(1-y/height)]));budget-=1
        else:
            box=bounds(artist)
            if not np.isfinite(box).all():continue
            row['bounds']=box
            if row['kind']=='axes':row.update(xlim=list(map(float,artist.get_xlim())),ylim=list(map(float,artist.get_ylim())))
            objects.append(row)
    return dict(schema=2,scope_revision=2,custom_revision=1,width=width,height=height,objects=objects,sampled=sampled,code_editable=True)


def style(artist,changes):
    from matplotlib.legend import Legend
    if isinstance(artist,Legend):
        if 'font_pt' in changes:
            for text in artist.get_texts():text.set_fontsize(changes['font_pt'])
        if 'position' in changes:artist.set_loc(changes['position'])
        if 'columns' in changes:artist.set_ncols(changes['columns'])
        if 'title' in changes:artist.set_title(changes['title'])
        if 'visible' in changes:artist.set_visible(changes['visible'])
        return
    setters={'text':'set_text','font_pt':'set_fontsize','line_pt':'set_linewidth','line_style':'set_linestyle','marker_pt':'set_markersize','marker_face':'set_markerfacecolor','marker_edge':'set_markeredgecolor','marker_edge_pt':'set_markeredgewidth'}
    for key,value in changes.items():
        if key=='marker_pt' and isinstance(artist,PathCollection):artist.set_sizes([value**2]);continue
        if key=='marker' and isinstance(artist,PathCollection):
            marker=MarkerStyle(value);artist.set_paths([marker.get_path().transformed(marker.get_transform())]);continue
        getattr(artist,setters.get(key,'set_'+key))(value)


def apply_edits(fig,operations):
    """Targets came from locally resolved selection; verify again against this replay."""
    entries={item['id']:(item,artist) for item,artist in catalog(fig)}
    before={key:coordinates(artist).copy() for key,(item,artist) in entries.items() if item['kind']=='curve'}
    for operation in operations:
        target=operation['target'];changes=operation['changes'];kind=target['kind']
        key='curve:'+target['series'] if kind in ('point','points','segments') else target['id']
        if key not in entries:raise ValueError('选择对象在重放中已改变，请重新选择')
        item,artist=entries[key]
        if kind in ('points','point'):
            xy=coordinates(artist);indices=target.get('point_indices',[target.get('index')]);indices=list(range(1,len(xy)+1)) if target.get('all') else indices
            idx=np.array(indices,dtype=int)-1
            if np.any(idx<0) or np.any(idx>=len(xy)):raise ValueError('选中的点索引已失效')
            if not set(changes)<=set(['color','marker','marker_pt','marker_face','marker_edge','marker_edge_pt','alpha','visible']):raise ValueError('当前脚本图的点选支持颜色、符号、大小和可见性；文字标注请直接描述')
            state=getattr(artist,'_nexo_point_state',None)
            if state is None:
                state={'edits':{},'overlays':[]}
                if isinstance(artist,Line2D):state['markevery']=artist.get_markevery()
                else:state.update(faces=artist.get_facecolors().copy(),edges=artist.get_edgecolors().copy(),sizes=artist.get_sizes().copy())
                artist._nexo_point_state=state
            for index in idx:state['edits'][int(index)]={**state['edits'].get(int(index),{}),**changes}
            for overlay in state['overlays']:overlay.remove()
            state['overlays']=[]
            selected=set(state['edits'])
            if isinstance(artist,Line2D):
                markevery=state['markevery'];base_indices=np.arange(len(xy))
                if isinstance(markevery,int):base_indices=base_indices[::markevery]
                elif isinstance(markevery,tuple) and all(isinstance(v,int) for v in markevery):base_indices=base_indices[markevery[0]::markevery[1]]
                elif isinstance(markevery,(list,np.ndarray,slice)):base_indices=base_indices[markevery]
                elif markevery is not None:raise ValueError('此曲线使用屏幕距离采样标记，请先改用索引标记再局部修改')
                artist.set_markevery([int(i) for i in base_indices if i not in selected])
            else:
                for attr,original in [('facecolors',state['faces']),('edgecolors',state['edges'])]:
                    if len(original):
                        colors=np.tile(original,(len(xy),1)) if len(original)==1 else original.copy();colors[list(selected),3]=0;getattr(artist,'set_'+attr)(colors)
            groups={}
            for index,patch in state['edits'].items():groups.setdefault(json.dumps(patch,sort_keys=True),[]).append(index)
            for encoded,indices in groups.items():
                local=np.array(indices);patch=json.loads(encoded)
                if isinstance(artist,Line2D):
                    overlay=Line2D(xy[local,0],xy[local,1],linestyle='None',marker=artist.get_marker(),markersize=artist.get_markersize(),color=artist.get_color(),markerfacecolor=artist.get_markerfacecolor(),markeredgecolor=artist.get_markeredgecolor(),markeredgewidth=artist.get_markeredgewidth(),alpha=artist.get_alpha(),zorder=artist.get_zorder()+.1,label='_nolegend_');artist.axes.add_line(overlay)
                else:
                    faces,edges,sizes=state['faces'],state['edges'],state['sizes']
                    overlay=artist.axes.scatter(xy[local,0],xy[local,1],s=sizes[local] if len(sizes)==len(xy) else sizes[0] if len(sizes) else 36,facecolors=faces[local] if len(faces)==len(xy) else faces,edgecolors=edges[local] if len(edges)==len(xy) else edges,alpha=artist.get_alpha(),label='_nolegend_',zorder=artist.get_zorder()+.1);overlay.set_paths(artist.get_paths())
                overlay.set_gid(OVERLAY);style(overlay,patch);state['overlays'].append(overlay)
        elif kind=='segments':
            if not isinstance(artist,Line2D):raise ValueError('所选对象没有可修改的连线')
            from matplotlib.colors import to_rgba
            xy=coordinates(artist);indices=set(target['segment_indices']);state=getattr(artist,'_nexo_segment_state',None)
            if state is None:
                artist._nexo_original_linestyle=artist.get_linestyle()
                state={'edits':{},'overlay':None};artist._nexo_segment_state=state
            for i in indices:
                j=i-1
                if not 0<=j<len(xy)-1:raise ValueError('线段索引已失效')
                state['edits'][j]={**state['edits'].get(j,{}),**changes}
            if state['overlay'] is not None:state['overlay'].remove()
            segments=np.stack([xy[:-1],xy[1:]],axis=1);colors=[];widths=[];styles=[]
            for j in range(len(segments)):
                patch=state['edits'].get(j,{})
                colors.append(to_rgba(patch.get('color',artist.get_color()),patch.get('alpha',artist.get_alpha())))
                widths.append(0 if patch.get('visible') is False else patch.get('line_pt',artist.get_linewidth()))
                styles.append(patch.get('line_style',artist._nexo_original_linestyle))
            collection=LineCollection(segments,colors=colors,linewidths=widths,linestyles=styles,zorder=artist.get_zorder());collection.set_gid(OVERLAY);artist.axes.add_collection(collection);artist.set_linestyle('None');state['overlay']=collection
        else:
            if not set(changes)<=set(item['editable']):raise ValueError('修改字段不属于所选对象')
            style(artist,changes)
    for key,xy in before.items():
        if not np.array_equal(xy,coordinates(entries[key][1]),equal_nan=True):raise ValueError('局部外观修改改变了数据，未保存')
