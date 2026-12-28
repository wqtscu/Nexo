"""Run only inside the host's OS sandbox. This file is not itself a sandbox."""
import json, sys, os, traceback, contextlib, io
from pathlib import Path

def check_column_labels(script, pages, used_columns, data):
    # Only check unambiguous single-field statements. Never relabel a measurement by guessing.
    import re, ast
    if len(data) != 1:
        return
    columns = list(next(iter(data.values())).columns)
    if not columns or columns != [f'column_{i+1}' for i in range(len(columns))]:
        return
    positions = set(used_columns)
    for node in ast.walk(ast.parse(script)):
        if isinstance(node, ast.Subscript):
            key = node.slice
            if isinstance(key, ast.Constant) and key.value in columns:
                positions.add(columns.index(key.value)+1)
            if isinstance(node.value,ast.Attribute) and node.value.attr=='iloc' and isinstance(key,ast.Tuple) and len(key.elts)==2:
                j=key.elts[1]
                if isinstance(j,ast.Constant) and isinstance(j.value,int) and 0<=j.value<len(columns):
                    positions.add(j.value+1)
    if len(positions) != 1:
        return
    from matplotlib.text import Text
    for page in pages:
        for t in page.findobj(Text):
            for match in re.finditer(r'(?:\bcolumn\s+(\d+)\b|第\s*(\d+)\s*列)',t.get_text(),re.I):
                if int(match[1] or match[2]) not in positions:
                    raise ValueError(f'Column note {match[0]} conflicts with source column {next(iter(positions))}. Check calculation and label before retrying.')


def presentation_review(fig):
    """Observed artist geometry only; no domain assumptions or data changes."""
    import numpy as np
    from matplotlib.axes import Axes
    from appearance_artists import coordinate_checksum
    renderer=fig.canvas.get_renderer(); canvas=fig.bbox
    plot_axes=fig.findobj(Axes)[:60]
    legends=[ax.get_legend() for ax in plot_axes]+list(fig.legends)
    legend_boxes=[legend.get_window_extent(renderer) for legend in legends if legend is not None and legend.get_visible()]
    texts=list(fig.texts)
    for ax in plot_axes:
        texts.extend([ax.title,ax.xaxis.label,ax.yaxis.label,*ax.texts])
        legend=ax.get_legend()
        if legend and legend.get_visible(): texts.extend(legend.get_texts())
        for axis in (ax.xaxis,ax.yaxis):
            lo,hi=sorted(axis.get_view_interval())
            for tick in axis.get_major_ticks()+axis.get_minor_ticks():
                if lo<=tick.get_loc()<=hi: texts.extend([tick.label1,tick.label2])
    clipped=[]
    for text in texts:
        if not text.get_visible() or not text.get_text().strip(): continue
        box=text.get_window_extent(renderer)
        if box.width and box.height and (box.x0 < canvas.x0-2 or box.y0 < canvas.y0-2 or box.x1 > canvas.x1+2 or box.y1 > canvas.y1+2):
            clipped.append(text.get_text()[:80])
    axes=[]
    for index,ax in enumerate(plot_axes):
        row={'index':index,'title':ax.get_title(),'xlabel':ax.get_xlabel(),'ylabel':ax.get_ylabel(),
             'lines':len(ax.lines),'collections':len(ax.collections),'projection':ax.name,
             'review_scope':'Line point coverage and text/legend bounds only; scatter, bars, rasters and scientific meaning still require visual/source review',
             'xlim':[float(v) for v in ax.get_xlim()],'ylim':[float(v) for v in ax.get_ylim()],
             'xscale':ax.get_xscale(),'yscale':ax.get_yscale()}
        legend=ax.get_legend(); box=legend.get_window_extent(renderer) if legend and legend.get_visible() else None
        if box is not None: row['legend']={'fully_visible':bool(canvas.contains(box.x0,box.y0) and canvas.contains(box.x1,box.y1)),'data_points_under_box':0}
        series=[]
        if ax.name=='rectilinear':
            for line in ax.lines[:60]:
                if not line.get_visible() or line.get_transform()!=ax.transData: continue
                try:
                    points=np.ma.filled(np.ma.asarray(line.get_xydata(),dtype=float),np.nan)
                    if len(points)>1000000: continue
                    finite=np.isfinite(points).all(axis=1); xy=points[finite]
                    limits=(sorted(ax.get_xlim()),sorted(ax.get_ylim()))
                    visible=(xy[:,0]>=limits[0][0])&(xy[:,0]<=limits[0][1])&(xy[:,1]>=limits[1][0])&(xy[:,1]<=limits[1][1])
                    if ax.get_xscale()=='log': visible &= xy[:,0]>0
                    if ax.get_yscale()=='log': visible &= xy[:,1]>0
                    from matplotlib.colors import to_hex
                    item={'label':str(line.get_label())[:100],'finite_points':int(finite.sum()),'outside_view':int((~visible).sum()),
                          'coordinates_sha256':coordinate_checksum(xy),
                          'color':to_hex(line.get_color(),keep_alpha=True),'marker':str(line.get_marker()),
                          'linestyle':str(line.get_linestyle()),'linewidth':float(line.get_linewidth()),'markersize':float(line.get_markersize())}
                    if box is not None:
                        screen=ax.transData.transform(xy[visible]); overlap=int(((screen[:,0]>=box.x0)&(screen[:,0]<=box.x1)&(screen[:,1]>=box.y0)&(screen[:,1]<=box.y1)).sum()); item['points_under_legend_box']=overlap;row['legend']['data_points_under_box']+=overlap
                    if legend_boxes:
                        screen=ax.transData.transform(xy[visible]); covered=np.zeros(len(screen),dtype=bool)
                        for other in legend_boxes:
                            covered|=(screen[:,0]>=other.x0)&(screen[:,0]<=other.x1)&(screen[:,1]>=other.y0)&(screen[:,1]<=other.y1)
                        item['points_under_any_legend_box']=int(covered.sum())
                    series.append(item)
                except (TypeError,ValueError,IndexError): pass
        row['series']=series;axes.append(row)
    warnings=[]
    if clipped: warnings.append('Visible text extends outside the saved canvas: '+', '.join(dict.fromkeys(clipped))[:500])
    for a in axes:
        if a.get('legend',{}).get('data_points_under_box',0): warnings.append('Axes '+str(a['index'])+': legend box overlaps plotted data points; inspect and repair unintended overlap.')
        elif any(s.get('points_under_any_legend_box',0) for s in a['series']): warnings.append('Axes '+str(a['index'])+': a legend on another axis or the figure overlaps plotted data points; inspect shared-axis layout.')
        if any(x['outside_view'] for x in a['series']): warnings.append('Axes '+str(a['index'])+': plotted points lie outside the displayed limits; preserve source data and disclose any intentional cropping.')
    return axes,warnings

def render(job):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    import numpy as np
    import pandas as pd
    import random
    np.random.seed(0);random.seed(0)
    from matplotlib import font_manager
    def register_sandbox_fonts():
        for directory in [Path('/System/Library/Fonts/Supplemental'),Path('/Library/Fonts')]:
            for name in ['Arial.ttf','Arial Bold.ttf','Arial Italic.ttf','Arial Bold Italic.ttf']:
                font=directory/name
                if font.is_file():font_manager.fontManager.addfont(str(font))
        for font in (job/'code/fonts').glob('*.ttf'):font_manager.fontManager.addfont(str(font))
    register_sandbox_fonts()
    from matplotlib.ticker import AutoMinorLocator
    from matplotlib.colors import LinearSegmentedColormap
    from matplotlib.patches import Rectangle
    spec = json.loads((job/'request.json').read_text())
    plt.rcParams.update({'font.family':['Arial','Noto Sans SC','DejaVu Sans'],'font.size':10,'axes.linewidth':1.0,
                         'svg.fonttype':'none','pdf.fonttype':42,'axes.spines.top':True,
                         'axes.spines.right':True,'axes.grid':False,'lines.linewidth':1.25})
    default_style = spec['style']
    def apply_style(ax, battery=False):
        """Optional appearance helper; never changes data, units or axis ranges."""
        ax.tick_params(which='both', direction='in')
        if battery:
            for axis in (ax.xaxis, ax.yaxis):
                if axis.get_scale() == 'linear': axis.set_minor_locator(AutoMinorLocator(2))
            colors = default_style.get('axes_gradient')
            if colors and 'axes_background' not in spec.get('reference_style', {}):
                cmap = LinearSegmentedColormap.from_list('battery',colors)
                for i in range(128):
                    band = Rectangle((i/128,0),1/128+.0001,1, transform=ax.transAxes,
                                     color=cmap(i/127),linewidth=0,zorder=-10)
                    band.set_gid('axes_gradient_'+str(i))
                    ax.add_artist(band)
    # Native styles use null/[] to request the default palette.
    palette = default_style.get('palette_colors') or ['#7584FF','#F5CB67','#83BEC5']
    plt.rcParams['axes.prop_cycle'] = matplotlib.cycler(color=palette)
    from matplotlib.figure import Figure
    from matplotlib.backends.backend_pdf import PdfPages
    save_figure = Figure.savefig
    class PlotInput(dict):
        @property
        def path(self):
            return self['path']
    inputs = {x['dataset_id']:PlotInput(x,path=str(job/x['data'])) for x in spec['inputs']}
    used_columns = set()
    def source_column(dataset_id,field):
        source = inputs[dataset_id]
        meta = json.loads((job/source['metadata']).read_text()) if source.get('metadata') else {}
        mapping = (meta.get('extraction') or {}).get('source_columns',{})
        if not isinstance(mapping,dict) or field not in mapping:
            raise ValueError('Original column not mapped. Inspect the source before giving a column number.')
        used_columns.add(mapping[field])
        return mapping[field]
    data = {key:pd.read_csv(value['path']) for key,value in inputs.items() if value['path'].endswith('.csv')}
    def base_figure():
        """Recover the existing native artist tree without changing its data or styling."""
        if not spec.get('base'): raise ValueError('No native base figure attached; use the returned plotting script.')
        import importlib.util, csv
        base = job/spec['base']
        ps = json.loads((base/'plot_spec.json').read_text())
        config = json.loads((base/'config.json').read_text())
        with (base/'plot_data.csv').open(newline='') as handle:
            points = [{k:int(v) if ps['point_field_types'][k]=='integer' else float(v) if ps['point_field_types'][k]=='number' else v for k,v in row.items() if v!=''} for row in csv.DictReader(handle)]
        sys.path.insert(0,str(base/'code'))
        loader = importlib.util.spec_from_file_location('base_visualizer',base/'code/visualizer.py')
        module = importlib.util.module_from_spec(loader);loader.loader.exec_module(module)
        # Legacy snapshots attempt Path.home() solely for optional user fonts.
        # Keep their artists/data intact, register only permitted system/bundled fonts.
        module.register_system_arial=register_sandbox_fonts
        os.environ['VOLTF_FONT_DIR']=str(base/'code/fonts')
        target = job/'output/base-render';target.mkdir(exist_ok=True)
        captured=[];original_close=plt.close
        from matplotlib.figure import Figure
        plt.close=lambda value=None: captured.append(value) if isinstance(value,Figure) else None
        try: module.draw_plot(points,ps['xlabel'],ps['ylabel'],config,target,ps.get('attribution'))
        finally: plt.close=original_close
        if not captured: raise ValueError('Native renderer did not provide an editable artist tree.')
        return captured[-1]
    sys.path.insert(0,str(job/'code'))
    from numeric_alignment import match_numeric_sequence
    env = {'__name__':'__plot__','plt':plt,'np':np,'pd':pd,'data':data,'inputs':inputs,'source_column':source_column,'match_numeric_sequence':match_numeric_sequence,
           'apply_style':apply_style,'style':default_style,'palette':palette,'output_dir':job/'output','base_figure':base_figure}
    class BoundedLog(io.StringIO):
        def write(self, value):
            if self.tell() < 10000: super().write(value[:10000-self.tell()])
            return len(value)
    log = BoundedLog()
    os.chdir(job/'output')
    with contextlib.redirect_stdout(log):
        script = (job/'plot.py').read_text()
        exec(compile(script, 'plot.py', 'exec'),env)
        pages = env.get('report_pages')
        fig = env.get('fig')
        if pages is not None:
            if not isinstance(pages,(tuple,list)) or not 1 <= len(pages) <= 24:
                raise ValueError('report_pages must contain 1–24 matplotlib Figures in page order.')
            fig = pages[0]
        elif fig is None and len(plt.get_fignums()) == 1:
            fig = plt.figure(plt.get_fignums()[0])
        if pages is None:
            pages = [fig]
            other_pdfs = list((job/'output').glob('*.pdf'))
            if other_pdfs:
                from pypdf import PdfReader
                if any(len(PdfReader(p).pages)>1 for p in other_pdfs):
                    raise ValueError('A separate multipage PDF would be lost. Set report_pages=[fig1,fig2,...] and retry.')
        Figure.savefig = save_figure
        for page in pages:
            if not isinstance(page,Figure): raise ValueError('Assign the completed matplotlib.figure.Figure to fig.')
            w,h = page.get_size_inches()
            if not 0 < w <= 40 or not 0 < h <= 40: raise ValueError('Figure size must be within 40 inches per side.')
            if 'savefig' in vars(page):
                raise ValueError('Do not replace savefig. Use report_pages=[fig1,fig2,...] for a multi-page PDF.')
        check_column_labels(script, pages, used_columns, data)
        w,h = fig.get_size_inches()
        out = job/'output'
        fig.canvas.draw()
        from custom_interaction import geometry
        interaction=geometry(fig)
        (out/'interaction.json').write_text(json.dumps(interaction,allow_nan=False))
        if spec.get('interaction_only'):
            return {'interactionOnly':True}
        fig.canvas.draw()
        dpi=min(300,(32000000/(w*h))**.5)
        trace = spec.get('provenance', {}).get('token')
        for ext in ('png','svg','pdf'):
            metadata={'Creator':'Nexo','CreationDate':None,'ModDate':None} if ext=='pdf' else {'Creator':'Nexo','Date':None} if ext=='svg' else {}
            if trace:
                metadata[{'png':'NexoSource','svg':'Description','pdf':'Subject'}[ext]] = trace
            if ext=='pdf' and len(pages)>1:
                with PdfPages(out/'figure.pdf',metadata=metadata) as pdf:
                    for page in pages:
                        pdf.savefig(page,dpi=dpi)
            else:
                save_figure(fig,out/('figure.'+ext),dpi=dpi,metadata=metadata)
        fig.savefig(out/'preview.png',dpi=100,metadata={'NexoSource':trace} if trace else {})
        warnings=[]
        reference_appearance=getattr(fig,'_vf_reference_appearance',None)
        if isinstance(reference_appearance,dict) and reference_appearance.get('font_limited_by_layout'):
            warnings.append('参考字号已按当前画布适配：主轴约 '+str(reference_appearance['applied_main_font_pt'])+' pt；保留原字号层级与内嵌图位置，未强制复制截图字号。')
        try:
            sys.path.insert(0,str(job/'code'))
            from native_pptx import write_pptx
            write_pptx(fig,out/'figure.pptx','Nexo; source data and plotting script accompany this figure.')
        except Exception as e:
            (out/'figure.pptx').unlink(missing_ok=True)
            warnings.append('PPTX unavailable: '+str(e)[:300])
        fig.canvas.draw()
        axes,review_warnings=presentation_review(fig)
        warnings.extend(review_warnings)
        from appearance_artists import observed_appearance
        appearance=observed_appearance(fig)
    return {'axes':axes,'warnings':warnings,'pdfPages':len(pages),'stdout':log.getvalue().replace(str(job/'output'),'[图卡]').replace(str(job),'[临时环境]'),'reference_appearance':reference_appearance,
          'appearance':appearance,
          'environment':{'python':sys.version.split()[0],'matplotlib':matplotlib.__version__,'numpy':np.__version__,'pandas':pd.__version__}}


if __name__ == '__main__':
    try:
        # The macOS launcher constrains files via sandbox-exec. Windows invokes
        # render() only in the existing, resource-limited AppContainer job.
        import resource
        resource.setrlimit(resource.RLIMIT_CPU, (90, 90))
        resource.setrlimit(resource.RLIMIT_FSIZE, (48 * 1024**2, 48 * 1024**2))
        resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
        print(json.dumps({'ok':True,'result':render(Path(sys.argv[1]).resolve())}))
    except BaseException:
        print(json.dumps({'ok':False,'error':traceback.format_exc()[-6000:]}));sys.exit(1)
