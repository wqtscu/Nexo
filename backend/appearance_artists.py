"""Transfer supported appearance using vector artists."""


def coordinate_checksum(points):
    from hashlib import sha256
    import numpy as np

    array = np.ascontiguousarray(points, dtype='<f8')
    # IEEE -0 and +0 are the same plotted position.
    if (array == 0).any():
        array = array.copy()
        array[array == 0] = 0
    return sha256(array.tobytes()).hexdigest()


def nyquist_coordinates(req):
    import numpy as np
    import pandas as pd

    table = pd.read_csv(req['path'])
    checksums = []
    for pair in req['pairs']:
        for x,y in ((pair['x'],pair['y']),(pair['fitX'],pair['fitY'])):
            coordinates = table[[x,y]].apply(pd.to_numeric,errors='coerce').to_numpy(dtype=float)
            finite = coordinates[np.isfinite(coordinates).all(axis=1)]
            if not len(finite):
                raise ValueError('缺少有效的奈奎斯特坐标')
            checksums.append(coordinate_checksum(finite))
    return checksums


def sample_bar_gradient(req):
    """Sample color only from the suggested interior of a vertical bar."""
    from PIL import Image
    import numpy as np

    left,top,right,bottom = req['box']
    if not 0 <= left < right <= 1 or not 0 <= top < bottom <= 1:
        return None
    with Image.open(req['path']) as image:
        width,height = image.size
        if width*height > 40_000_000:
            return None
        trim = (right-left)*.3
        x0,x1 = round(width*(left+trim)),round(width*(right-trim))
        y0,y1 = round(height*top),round(height*bottom)
        if x1-x0 < 3 or y1-y0 < 18:
            return None
        pixels = np.asarray(image.crop((x0,y0,x1,y1)).convert('RGB'), dtype=float)
    colors = []
    for ratio in np.linspace(.94,.06,5):
        row = round((len(pixels)-1)*ratio)
        band = pixels[row-1:row+2].reshape(-1,3)
        median = np.median(band,axis=0)
        if np.percentile(np.abs(band-median),90)>12:
            return None
        colors.append(median)
    direction = colors[-1]-colors[0]
    magnitude = np.linalg.norm(direction)
    if magnitude<12 or any(np.dot(second-first,direction)<-2*magnitude
                           for first,second in zip(colors,colors[1:])):
        return None
    return ['#'+''.join(f'{round(value):02X}' for value in rgb) for rgb in colors]


def observed_appearance(fig):
    from matplotlib.colors import to_hex
    from matplotlib.legend import Legend

    axes = next((ax for ax in fig.axes if ax.name == 'rectilinear' and ax.get_visible()), None)
    if axes is None:
        return {}
    label = axes.xaxis.label if axes.get_xlabel() else axes.yaxis.label
    supported = ['Arial','DejaVu Sans','DejaVu Serif','DejaVu Sans Mono','Noto Sans SC','Arimo']
    face = next((name for name in label.get_fontfamily() if name in supported), None)
    if face is None:
        family = ' '.join(label.get_fontfamily()).lower().replace('sans-serif','sans')
        face = 'DejaVu Serif' if any(name in family for name in ('times','serif')) else 'DejaVu Sans'
    spine = axes.spines['left']
    style = {'font_family':face,'font_pt':label.get_fontsize(),'background':to_hex(fig.get_facecolor()),
             'axes_background':to_hex(axes.get_facecolor()),'show_top':axes.spines['top'].get_visible(),
             'show_right':axes.spines['right'].get_visible(),'spine_color':to_hex(spine.get_edgecolor()),
             'spine_pt':spine.get_linewidth(),'grid':any(line.get_visible() for line in axes.get_xgridlines()+axes.get_ygridlines())}
    if legend := axes.get_legend():
        style['legend_frame'] = legend.get_frame_on()
        location = getattr(legend, '_loc', None)
        style['legend'] = next((name for name,code in Legend.codes.items() if code == location), 'best')
        if legend.get_texts():
            style['legend_font_pt'] = legend.get_texts()[0].get_fontsize()
    else:
        style['legend'] = 'none'
    direction = axes.xaxis.get_tick_params().get('direction')
    if direction in ('in','out','inout'):
        style['tick_direction'] = direction
    return style


def gradient_bars(ax, colors, edge=None, edge_pt=None):
    from matplotlib.colors import LinearSegmentedColormap
    from matplotlib.container import BarContainer
    from matplotlib.patches import Rectangle

    bars = [bar for group in ax.containers if isinstance(group, BarContainer)
            and group.orientation == 'vertical' for bar in group.patches]
    if not bars:
        return
    for prior in list(ax.patches):
        if (prior.get_gid() or '').startswith('bar_gradient_'):
            prior.remove()
    # Keep vector output bounded even for large categorical charts.
    steps = max(1, min(48, 2400 // len(bars)))
    palette = LinearSegmentedColormap.from_list('bar-fill', colors)
    for index, bar in enumerate(bars):
        if not bar.get_visible() or not bar.get_height():
            continue
        x, y = bar.get_xy()
        height, width = bar.get_height(), bar.get_width()
        bar.set_facecolor('none')
        if edge is not None:
            bar.set_edgecolor(edge)
        if edge_pt is not None:
            bar.set_linewidth(edge_pt)
        for band in range(steps):
            # A tiny overlap avoids hairline gaps between adjacent vector bands.
            start = band / steps
            end = min(1, (band + 1.015) / steps)
            fill = Rectangle((x, y + height * start), width, height * (end - start),
                             facecolor=palette((band + .5) / steps), linewidth=0,
                             antialiased=False, alpha=bar.get_alpha(),
                             zorder=bar.get_zorder() - .01)
            fill.set_gid(f'bar_gradient_{index}_{band}')
            ax.add_artist(fill)


def gradient_legend_handler(colors, edge=None, edge_pt=None):
    from matplotlib.colors import LinearSegmentedColormap
    from matplotlib.legend_handler import HandlerBase
    from matplotlib.patches import Rectangle

    palette = LinearSegmentedColormap.from_list('legend-fill', colors)

    class GradientSwatch(HandlerBase):
        def create_artists(self, legend, handle, xdescent, ydescent, width, height, fontsize, transform):
            x, y = -xdescent, -ydescent
            bands = [Rectangle((x, y + height * index / 24), width, height / 24,
                               facecolor=palette((index + .5) / 24), linewidth=0,
                               antialiased=False, transform=transform) for index in range(24)]
            border = Rectangle((x, y), width, height, facecolor='none',
                               edgecolor=edge or handle.get_edgecolor(),
                               linewidth=.5 if edge_pt is None else edge_pt, transform=transform)
            return [*bands, border]

    return GradientSwatch()
