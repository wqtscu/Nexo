"""Portable material figure renderer: raster micrographs with editable vector overlays."""
import copy,json,os
from pathlib import Path
import numpy as np

def asset(target,name):
    target=Path(target);root=Path(__file__).resolve().parent.parent
    for p in (target/name,root/'data'/name,root/name):
        if p.is_file():return p
    raise ValueError('绘图数据缺失：'+name)

def draw_plot(points,xlabel,ylabel,c,target,attribution=None):
    import visualizer as v
    st=c['style'];m=c['materials'];target=Path(target);target.mkdir(parents=True,exist_ok=True)
    info=json.loads(asset(target,'material_display.json').read_text())
    # Portable exports redraw stored results. Analysis changes require a new local run.
    display_keys={'label_peaks'} if c['plot_type']=='xrd' else {'view','overlay_color','contour_width','scale_bar','colormap','atom_color_by'}
    original=info.get('analysis_config')
    if original is not None and any(m.get(k)!=original.get(k) for k in set(m)|set(original) if k not in display_keys):
        raise ValueError('分析参数已修改：请在应用中重新计算后再导出。此复现代码只重绘已保存的计算结果，不会把旧测量冒充新分析。')
    if c['plot_type']=='xrd':
        cfg=copy.deepcopy(c);cfg.pop('materials');cfg['plot_type']='line';cfg['analysis']={'color_map':'auto','color_range':None,'cell_labels':False,'color_label':None};cfg['mapping']={'x':'two_theta_deg','y':['intensity']}
        # Reserve room for scientific-notation offsets without changing figure size.
        if cfg['style']['margins'] is None:
            font_pt=st['font_pt'] or v.TEMPLATES[c['template']]['font_pt']
            cfg['style']['margins']=[.20 if font_pt>=10 else .18,.97,.22 if font_pt>=10 else .18,.90]
        if m['label_peaks']:
            observed=[p for p in points if p['series']=='Observed']
            # Automatic limits include peak labels. Explicit user limits stay authoritative.
            limits=st['ylim'] or [None,None]
            if info['peaks'] and limits[1] is None and st['yscale']=='linear':
                values=[p['y'] for p in points];span=max(values)-min(values)
                cfg['style']['ylim']=[limits[0],max(values)+max(span,abs(max(values)),1)*.18]
            for p in info['peaks']:
                yy=float(np.interp(p['two_theta_deg'],[x['x'] for x in observed],[x['y'] for x in observed]))
                cfg['style']['annotations'].append({'text':f"{p['two_theta_deg']:.2f}°",'x':p['two_theta_deg'],'y':yy,'coordinate':'data','font_pt':st['font_pt'] or 8,'color':st['label_color'] or '#444444','ha':'center','va':'bottom','rotation':90})
        return v.draw_plot(points,xlabel,ylabel,cfg,target,attribution)
    if info.get('stats',{}).get('renderer_version')==2:
        return draw_microscopy_v2(points,c,target,info,attribution)
    v.setup_fonts();plt=v.plt
    plt.rcParams.update({'font.family':v.font_families(st['font_family']),'font.size':st['font_pt'] or 9,'svg.fonttype':'none','svg.hashsalt':'voltfigure-materials-1','pdf.fonttype':42,'path.simplify':False,'axes.linewidth':st['spine_pt'] or .6,'axes.unicode_minus':False,'text.parse_math':False,'font.weight':st['font_weight'],'font.style':st['font_style'],'axes.labelweight':st['font_weight'],'axes.titleweight':st['font_weight']})
    arrays=np.load(asset(target,'image_arrays.npz'),allow_pickle=False);raw=arrays['raw'];processed=arrays['processed'];fft=arrays['fft'];stats=info['stats'];roi=stats['roi'];extent=[roi[0]-.5,roi[2]-.5,roi[3]-.5,roi[1]-.5]
    comparison=m['view']=='comparison' and m['operation']!='image'
    n=3 if comparison and m['operation']=='denoise' else 2 if comparison else 1
    fig,axes=plt.subplots(1,n,figsize=((st['width_mm'] or 180)/25.4,(st['height_mm'] or 85)/25.4),squeeze=False);axes=list(axes[0]);fig.patch.set_facecolor(st['background'])
    if n>1:
        axes[0].imshow(raw,cmap='gray',vmin=0,vmax=1,extent=extent,interpolation='nearest').set_gid('raw_micrograph');axes[0].set_title('Original')
    ax=axes[1] if n>1 else axes[0]
    shown=fft if m['operation']=='fft' else processed
    if m['operation']=='fft':
        ax.imshow(shown,cmap='magma',interpolation='nearest',extent=[-.5,.5,-.5,.5]);ax.set_xlabel('Spatial frequency (cycles/px)');ax.set_ylabel('Spatial frequency (cycles/px)');ax.set_title('FFT · Hann window')
    else:
        ax.imshow(shown,cmap='gray',vmin=0,vmax=1,extent=extent,interpolation='nearest').set_gid('processed_micrograph');ax.set_title({'segment':'Segmented regions','denoise':'Denoised','image':'Micrograph'}[m['operation']])
        for i,line in enumerate(info.get('contours',[])):
            xy=np.array(line['xy']);artist,=ax.plot(xy[:,0]+roi[0],xy[:,1]+roi[1],color=m['overlay_color'],lw=m['contour_width']);artist.set_gid(f"region_{line['region']}_outline_{i}")
        if m['scale_bar'] is not None:
            length=m['scale_bar']/stats['pixel_size'];h,w=raw.shape
            if length>w*.8:raise ValueError('标尺长度超出当前 ROI 的 80%')
            x=roi[0]+w*.08;y=roi[1]+h*.9
            bar,=ax.plot([x,x+length],[y,y],color='white',lw=2);bar.set_gid('physical_scale_bar')
            ax.text(x+length/2,y-h*.03,f"{m['scale_bar']:g} {stats['unit']}",ha='center',color='white').set_gid('physical_scale_label')
    if n==3:
        residual=processed-raw;limit=max(float(np.max(abs(residual))),1e-9);axes[2].imshow(residual,cmap='coolwarm',vmin=-limit,vmax=limit,extent=extent,interpolation='nearest').set_gid('denoising_difference');axes[2].set_title('Difference · symmetric scale')
    for item in axes:
        item.set_aspect('equal');item.set_facecolor(st['axes_background']);item.tick_params(labelsize=max(5,(st['font_pt'] or 9)-1));item.spines[['top','right']].set_visible(False)
        if item is not ax or m['operation']!='fft':item.set_xlabel('x (px)');item.set_ylabel('y (px)')
    grouped={}
    if points:
        grouped={'Region centroids':points};line,=ax.plot([p['x'] for p in points],[p['y'] for p in points],ls='none',marker='none',label='Region centroids');line.set_gid('curve_0')
    tpl={'width_mm':st['width_mm'] or 180,'height_mm':st['height_mm'] or 85,'font_pt':st['font_pt'] or 9,'line_pt':st['line_pt'] or 1,'spine_pt':st['spine_pt'] or .6,'marker_pt':st['marker_pt'] or 3}
    fig.subplots_adjust(left=.065,right=.98,bottom=.15,top=.87,wspace=.27)
    v.apply_style(fig,ax,c,grouped,tpl);v.tag_components(fig);v.write_interaction(fig,target,grouped,c)
    for ext in ('svg','pdf','png'):
        md={'Creator':'VoltFigure materials','CreationDate':None,'ModDate':None,'Subject':attribution or ''} if ext=='pdf' else {'Creator':'VoltFigure materials','Date':None,'Description':attribution or ''} if ext=='svg' else {'Attribution':attribution or ''}
        fig.savefig(target/('figure.'+ext),dpi=300,metadata=md)
        if ext=='svg':v.make_svg_editable(target/'figure.svg',allow_raster=True)
    fig.savefig(target/'preview.png',dpi=min(250,1200/max(fig.get_size_inches())))
    from native_pptx import write_pptx
    tpl['pptx']=write_pptx(fig,target/'figure.pptx',attribution)
    tpl['geometry']={'axes_bounds':list(ax.get_position().bounds),'xlim':list(ax.get_xlim()),'ylim':list(ax.get_ylim())};tpl['series_catalog']=[{'key':k,'index':i+1,'display_label':k} for i,k in enumerate(grouped)]
    plt.close(fig);return tpl


def draw_microscopy_v2(points,c,target,info,attribution=None):
    """Stored-result renderer: no fitting or analysis occurs during export."""
    import visualizer as v
    from matplotlib.patches import Rectangle,ConnectionPatch
    v.setup_fonts();plt=v.plt;st=c['style'];m=c['materials'];stats=info['stats'];roi=stats['roi'];op=m['operation']
    plt.rcParams.update({'font.family':v.font_families(st['font_family']),'font.size':st['font_pt'] or 9,'svg.fonttype':'none','svg.hashsalt':'voltfigure-microscopy-2','pdf.fonttype':42,'path.simplify':False,'axes.linewidth':st['spine_pt'] or .6,'axes.unicode_minus':False,'text.parse_math':False,'font.weight':st['font_weight'],'font.style':st['font_style'],'axes.labelweight':st['font_weight'],'axes.titleweight':st['font_weight']})
    with np.load(asset(target,'image_arrays.npz'),allow_pickle=False) as z:
        raw=z['raw'];processed=z['processed'];fft=z['fft'];full=z['full']
    roi_extent=[roi[0]-.5,roi[2]-.5,roi[3]-.5,roi[1]-.5];full_extent=stats['overview_extent'];has_roi=roi!=[0,0,stats['source_width'],stats['source_height']]
    # Zoom always includes source context. FFT and profile retain their source frame.
    overview=op in ('zoom','fft','profile') or m['view']=='comparison' and op not in ('image','crop')
    n=3 if overview and op=='denoise' else 2 if overview else 1
    fig,axes=plt.subplots(1,n,figsize=((st['width_mm'] or 180)/25.4,(st['height_mm'] or 85)/25.4),squeeze=False);axes=list(axes[0]);fig.patch.set_facecolor(st['background']);ax=axes[1] if overview else axes[0];image_axes=[];grouped={}
    def draw_image(axis,array,extent,title,cmap='gray',gid='micrograph'):
        artist=axis.imshow(array,cmap=cmap,vmin=0,vmax=1,extent=extent,interpolation='nearest');artist.set_gid(gid);axis.set_title(title,pad=8);axis.set_xlabel('x (px)');axis.set_ylabel('y (px)');image_axes.append(axis);return artist
    if overview:
        draw_image(axes[0],full,full_extent,'Original · selected ROI' if has_roi else 'Original',gid='source_overview')
        axes[0].set_xlim(-.5,stats['source_width']-.5);axes[0].set_ylim(stats['source_height']-.5,-.5)
        if has_roi:
            patch=Rectangle((roi[0]-.5,roi[1]-.5),roi[2]-roi[0],roi[3]-roi[1],fill=False,edgecolor=m['overlay_color'],linewidth=m['contour_width']);patch.set_gid('source_roi_selection');axes[0].add_patch(patch)
    if op=='fft':
        fm=stats['fft'];img=ax.imshow(fft,cmap=m.get('colormap','magma'),interpolation='nearest',origin='lower',extent=fm['extent']);img.set_gid('roi_fft_log_magnitude');ax.set_title('ROI FFT · '+fm['window'],pad=8);ax.set_xlabel('fx ('+fm['frequency_unit']+')');ax.set_ylabel('fy ('+fm['frequency_unit']+')');ax.set_aspect('equal')
        colorbar=fig.colorbar(img,ax=ax,fraction=.046,pad=.04);colorbar.set_label('log(1 + |F|)')
    elif op=='profile':
        rows=info['profile'];line,=ax.plot([r['distance'] for r in rows],[r['raw_intensity'] for r in rows],color=m['overlay_color'],lw=st['line_pt'] or 1);line.set_gid('curve_0');line.set_label('Raw intensity profile');ax.set_title('Raw intensity profile',pad=8);ax.set_xlabel('Distance ('+stats['unit']+')');ax.set_ylabel('Raw intensity (recorded units)');ax.set_aspect('auto');grouped={'Raw intensity profile':points}
        x0,y0,x1,y1=stats['profile_line'];selection,=axes[0].plot([x0,x1],[y0,y1],color=m['overlay_color'],lw=max(m['contour_width'],1));selection.set_gid('profile_sampling_line')
        length=np.hypot(x1-x0,y1-y0);dx=-(y1-y0)/length*(stats['profile_width_px']-1)/2;dy=(x1-x0)/length*(stats['profile_width_px']-1)/2
        if stats['profile_width_px']>1:
            for sign in (-1,1):
                edge,=axes[0].plot([x0+sign*dx,x1+sign*dx],[y0+sign*dy,y1+sign*dy],color=m['overlay_color'],lw=.5,ls='--');edge.set_gid('profile_width_edge_'+str(sign))
        for text,x,y in [('A',x0,y0),('B',x1,y1)]:axes[0].annotate(text,(x,y),xytext=(4,4),textcoords='offset points',color=m['overlay_color']).set_gid('profile_endpoint_'+text)
    else:
        title={'image':'Micrograph','crop':'Cropped ROI','zoom':'ROI · original resolution','segment':'Segmented regions','denoise':'Denoised','atoms':'Atom-column candidates','pseudocolor':'Intensity pseudocolor'}[op]
        img=draw_image(ax,processed,roi_extent,title,cmap=m.get('colormap','viridis') if op=='pseudocolor' else 'gray',gid='roi_processed_micrograph')
        if op=='pseudocolor':fig.colorbar(img,ax=ax,fraction=.046,pad=.04).set_label('Normalized intensity')
        for i,line in enumerate(info.get('contours',[])):
            xy=np.array(line['xy']);artist,=ax.plot(xy[:,0]+roi[0],xy[:,1]+roi[1],color=m['overlay_color'],lw=m['contour_width']);artist.set_gid(f"region_{line['region']}_outline_{i}")
        atoms=info.get('atoms',[])
        if atoms:
            amplitudes=[r['peak_raw_intensity'] for r in atoms];lo=min(amplitudes);span=max(amplitudes)-lo;cm=plt.get_cmap(m.get('colormap','viridis'))
            for r in atoms:
                color=cm((r['peak_raw_intensity']-lo)/(span or 1)) if m.get('atom_color_by')=='intensity' else m['overlay_color']
                artist,=ax.plot(r['centroid_x_px'],r['centroid_y_px'],marker='o' if r['fit_ok'] else 'x',ms=st['marker_pt'] or 4,markeredgewidth=m['contour_width'],mfc='none',mec=color,ls='none');artist.set_gid('atom_candidate_'+str(r['candidate']))
            if m.get('atom_color_by')=='intensity':
                from matplotlib.cm import ScalarMappable
                from matplotlib.colors import Normalize
                fig.colorbar(ScalarMappable(norm=Normalize(lo,lo+span if span else lo+1e-9),cmap=cm),ax=ax,fraction=.046,pad=.04).set_label('Peak raw intensity')
        if m['scale_bar'] is not None:
            length=m['scale_bar']/stats['pixel_size'];h,w=raw.shape
            if length>w*.8:raise ValueError('标尺长度超出当前 ROI 的 80%')
            x=roi[0]+w*.08;y=roi[1]+h*.9;bar,=ax.plot([x,x+length],[y,y],color='white',lw=2);bar.set_gid('physical_scale_bar');ax.text(x+length/2,y-h*.03,f"{m['scale_bar']:g} {stats['unit']}",ha='center',color='white').set_gid('physical_scale_label')
        if op=='zoom' and has_roi:
            for i,y in enumerate((roi[1]-.5,roi[3]-.5)):
                conn=ConnectionPatch(xyA=(roi[2]-.5,y),coordsA=axes[0].transData,xyB=(roi[0]-.5,y),coordsB=ax.transData,color=m['overlay_color'],lw=.6,linestyle='--',alpha=.7);conn.set_gid('roi_zoom_connector_'+str(i));fig.add_artist(conn)
    if n==3:
        residual=processed-raw;limit=max(float(np.max(abs(residual))),1e-9);axes[2].imshow(residual,cmap='coolwarm',vmin=-limit,vmax=limit,extent=roi_extent,interpolation='nearest').set_gid('denoising_difference');axes[2].set_title('Difference · symmetric scale',pad=8);axes[2].set_xlabel('x (px)');axes[2].set_ylabel('y (px)');image_axes.append(axes[2])
    for axis in image_axes:axis.set_aspect('equal')
    for axis in axes:axis.set_facecolor(st['axes_background']);axis.tick_params(labelsize=max(5,(st['font_pt'] or 9)-1));axis.spines[['top','right']].set_visible(False)
    tpl={'width_mm':st['width_mm'] or 180,'height_mm':st['height_mm'] or 85,'font_pt':st['font_pt'] or 9,'line_pt':st['line_pt'] or 1,'spine_pt':st['spine_pt'] or .6,'marker_pt':st['marker_pt'] or 3}
    has_colorbar=op in ('fft','pseudocolor') or op=='atoms' and m.get('atom_color_by')=='intensity'
    fig.subplots_adjust(left=.075,right=.90 if has_colorbar else .96,bottom=.18,top=.86,wspace=.38)
    v.apply_style(fig,ax,c,grouped,tpl);v.tag_components(fig);v.write_interaction(fig,target,grouped,c)
    for ext in ('svg','pdf','png'):
        md={'Creator':'VoltFigure materials','CreationDate':None,'ModDate':None,'Subject':attribution or ''} if ext=='pdf' else {'Creator':'VoltFigure materials','Date':None,'Description':attribution or ''} if ext=='svg' else {'Attribution':attribution or ''}
        fig.savefig(target/('figure.'+ext),dpi=300,metadata=md)
        if ext=='svg':v.make_svg_editable(target/'figure.svg',allow_raster=True)
    fig.savefig(target/'preview.png',dpi=min(250,1200/max(fig.get_size_inches())))
    from native_pptx import write_pptx
    tpl['pptx']=write_pptx(fig,target/'figure.pptx',attribution);tpl['geometry']={'axes_bounds':list(ax.get_position().bounds),'xlim':list(ax.get_xlim()),'ylim':list(ax.get_ylim())};tpl['series_catalog']=[{'key':k,'index':i+1,'display_label':k} for i,k in enumerate(grouped)]
    plt.close(fig);return tpl
