"""Measure the appearance of an unambiguous boxed plot, never its data or text."""
import numpy as np
from PIL import Image


def runs(mask):
    edges = np.diff(np.r_[False, mask, False].astype(int))
    return list(zip(np.flatnonzero(edges == 1), np.flatnonzero(edges == -1)))


def measure(req):
    with Image.open(req['path']) as image:
        if image.width * image.height > 40_000_000:
            return None
        image.thumbnail((1600, 1600))
        pixels = np.asarray(image.convert('RGB'))
    h, w = pixels.shape[:2]
    dark = pixels.max(axis=2) < 100
    rows = runs(dark.sum(axis=1) > w * .55)
    cols = runs(dark.sum(axis=0) > h * .55)
    # Ambiguous, open, inset and multi-panel frames use the ordinary style path.
    if len(rows) != 2 or len(cols) != 2:
        return None
    left, right = [round((a+b-1)/2) for a, b in cols]
    top, bottom = [round((a+b-1)/2) for a, b in rows]
    if right-left < w*.5 or bottom-top < h*.5:
        return None
    if min(dark[top, left:right].mean(), dark[bottom, left:right].mean(),
           dark[top:bottom, left].mean(), dark[top:bottom, right].mean()) < .9:
        return None
    width_mm = min(300, max(50, float(req.get('width_mm') or 118)))
    point_per_pixel = width_mm / 25.4 * 72 / w
    stroke = float(np.median([b-a for a, b in rows+cols]))
    styles = {'spine_pt': round(min(5, max(.1, stroke*point_per_pixel)), 3)}
    # Dominant source colors refine approximate vision colors. No point positions are read.
    palette = req.get('palette', [])
    if palette:
        colors = np.array([[int(c[i:i+2], 16) for i in (1, 3, 5)] for c in palette])
        interior = pixels[top+round(stroke)+1:bottom-round(stroke), left+round(stroke)+1:right-round(stroke)].reshape(-1, 3)
        colored = interior[(interior.max(axis=1).astype(float)-interior.min(axis=1)) > 60]
        if len(colored):
            unique, counts = np.unique(colored, axis=0, return_counts=True)
            nearest = ((unique[:, None].astype(float)-colors)**2).sum(axis=2).argmin(axis=1)
            refined = list(palette)
            for i, original in enumerate(colors):
                choices = np.flatnonzero(nearest == i)
                if choices.size and original.max()-original.min() > 40:
                    best = choices[counts[choices].argmax()]
                    if counts[best] > 10 and np.linalg.norm(unique[best]-original.astype(float)) < 150:
                        refined[i] = '#'+''.join(f'{v:02X}' for v in unique[best])
            styles['palette_colors'] = refined
    # Legend swatches are isolated colored components above the plotted curves.
    # Only use multiple small, similarly sized components; never infer point count.
    from scipy.ndimage import label, find_objects
    legend = pixels[top+round(stroke)+1:top+round((bottom-top)*.48), left+round(stroke)+1:left+round((right-left)*.35)]
    saturated = (legend.max(axis=2).astype(float)-legend.min(axis=2)) > 80
    labels, _ = label(saturated)
    sizes = []
    swatches = []
    for region in find_objects(labels):
        if region is None:
            continue
        sh, sw = region[0].stop-region[0].start, region[1].stop-region[1].start
        if 3 <= min(sw, sh) and max(sw, sh) < (right-left)*.045 and .6 < sw/sh < 1.8:
            sizes.append(max(sw, sh))
            swatches.append((region[1].start+sw/2,region[0].start+sh/2))
    if len(sizes) >= 3 and np.percentile(sizes, 75)/np.percentile(sizes, 25) < 1.6:
        styles['marker_pt'] = round(min(15, max(1, float(np.median(sizes))*point_per_pixel)), 3)
    # Tick text height is measured below the bottom spine; its content is never decoded.
    tick_band = dark[bottom+round(stroke)+2:min(h, bottom+round(h*.075)), left:right]
    text_rows = runs(tick_band.sum(axis=1) > 3)
    if text_rows and 4 < text_rows[0][1]-text_rows[0][0] < h*.065:
        size = (text_rows[0][1]-text_rows[0][0])*point_per_pixel/.74
        styles['font_pt'] = round(min(24, max(5, size)), 3)
        styles['legend_font_pt'] = styles['font_pt']
    # Thickness of colored curve intersections, excluding broad marker bodies.
    widths = []
    for x in np.linspace(left+(right-left)*.3, right-(right-left)*.15, 60).astype(int):
        column = pixels[top+round((bottom-top)*.5):bottom-round(stroke), x]
        mask = column.max(axis=1).astype(float)-column.min(axis=1) > 80
        widths.extend(b-a for a,b in runs(mask) if 1 < b-a < (bottom-top)*.025)
    if len(widths) > 20:
        styles['line_pt'] = round(min(5, max(.2, float(np.percentile(widths, 25))*point_per_pixel)), 3)
    styles['tick_width'] = styles['spine_pt']
    depths = dark[max(top,bottom-round(h*.035)):bottom-round(stroke/2), left+round((right-left)*.12):right-round(stroke*3)].sum(axis=0)
    ticks = depths[(depths>stroke*1.8)&(depths<h*.03)]
    if len(ticks)>3:
        styles['tick_length'] = round(min(15, max(1, float(np.percentile(ticks,90))*point_per_pixel)),3)
    geometry_extra={}
    # Tick density and legend placement are appearance measurements, not values.
    major=[]
    if len(ticks)>3:
        threshold=float(np.percentile(ticks,90))*.8
        candidates=runs(depths>=threshold)
        major=[(a+b)/2+left+round((right-left)*.12) for a,b in candidates if b-a<stroke*3]
        centers=[left,*major,right]
        gaps=np.diff(centers)
        if 2<=len(gaps)<=8 and np.max(gaps)/np.min(gaps)<1.4:geometry_extra['major_intervals']=len(gaps)
    if len(swatches)>=3:
        # Anchor the legend's outer corner; account for its handle's half-width.
        sx=float(np.median([v[0] for v in swatches]));sy=min(v[1] for v in swatches)
        geometry_extra['legend_anchor']=[max(0,(sx-18)/float(right-left)),min(1,1-(sy-10)/float(bottom-top))]
    # The geometry describes pixels only, not axis values, units, or scientific scales.
    return {'schema': 1, 'method': 'boxed-frame-pixels', 'style': styles,
            'geometry': {'width_mm': width_mm, 'image_aspect': w/h,
                         'axes_bounds': [left/w, 1-bottom/h, (right-left)/w, (bottom-top)/h],**geometry_extra},
            'source_pixels': [w, h]}
