# Nexo · Round foreground instances, v1. Labels only. The published workflow
# carries this exact implementation so a local rerun never needs a model.
def nexo_round_labels(gray, dark=True, exclude_border=True, min_area=16):
    """For approximately round objects with a contrasted background.
    Return a labeled 2-D array, zero outside accepted objects. No calibration.
    """
    import numpy as np
    from scipy import ndimage as ndi
    from skimage.filters import threshold_otsu
    from skimage.measure import regionprops
    from skimage.morphology import h_maxima
    from skimage.segmentation import watershed

    a = np.asarray(gray)
    if a.ndim != 2 or a.size > 8000000 or min(a.shape) < 8 or not np.isfinite(a).all():
        raise ValueError('Expected a finite grayscale plane up to 8 megapixels')
    if not np.isfinite(min_area) or min_area < 1:
        raise ValueError('Invalid minimum area')
    out = np.zeros(a.shape, dtype=np.int32)
    if a.max() == a.min():
        return out
    intensity = np.asarray(a, dtype=np.float32)
    if not dark:
        intensity = -intensity
    # Estimate slowly varying illumination from robust grid quantiles. Only
    # remove the slope, preserving contrast and the image coordinate system.
    if min(a.shape) >= 64:
        rows = np.linspace(0, a.shape[0], 9, dtype=int)
        cols = np.linspace(0, a.shape[1], 9, dtype=int)
        samples = []
        for y0,y1 in zip(rows,rows[1:]):
            for x0,x1 in zip(cols,cols[1:]):
                samples.append(((x0+x1)/2, (y0+y1)/2, np.percentile(intensity[y0:y1,x0:x1],65)))
        pts = np.asarray(samples)
        design = np.column_stack((pts[:,0], pts[:,1], np.ones(len(pts))))
        keep = np.ones(len(pts),dtype=bool)
        for _ in range(4):
            slope = np.linalg.lstsq(design[keep], pts[keep,2], rcond=None)[0]
            residual = pts[:,2] - design @ slope
            delta = np.abs(residual-np.median(residual))
            keep = delta <= max(1e-6, 3.5*np.median(delta))
        intensity = intensity - slope[0]*np.arange(a.shape[1],dtype=np.float32)[None,:] - slope[1]*np.arange(a.shape[0],dtype=np.float32)[:,None]
    smooth = ndi.gaussian_filter(intensity, 1.05)
    noise = np.median(np.abs(intensity-smooth))
    threshold = threshold_otsu(smooth)
    if noise > .07 * (np.percentile(smooth,95)-np.percentile(smooth,5)):
        smooth = ndi.gaussian_filter(intensity, 2.25)
        threshold = threshold_otsu(smooth)
    binary = smooth <= threshold
    if binary.mean() > .88 or not binary.any():
        return out
    # Reject saturated printing before filling holes. Compare a component
    # against typical foreground contrast instead of assuming 8-bit black ink.
    fg = np.median(smooth[binary])
    bg = np.median(smooth[~binary])
    # Hysteresis: recover the dimly shaded side of a particle from its
    # confident interior. Background-only fluctuations cannot seed a region.
    core = ndi.binary_opening(binary, iterations=2)
    spread = np.median(np.abs(smooth[~binary]-bg))
    shoulder = smooth <= max(threshold,min(threshold + .70*(bg-threshold),bg-2.0*spread))
    binary = ndi.binary_propagation(core, mask=shoulder)
    # Locate a printed horizontal ruler near either border by its uninterrupted
    # flat stroke. Hide only that annotation band, never a whole corner.
    height, width = a.shape
    cutoff = max(18, int(.075*width))
    raw = a.astype(np.float32,copy=False)
    lo, hi = np.percentile(raw,[.2,99.8])
    ignore = np.zeros_like(binary)
    for print_mask in (raw <= lo+.08*(hi-lo), raw >= hi-.08*(hi-lo)):
        horizontal = ndi.binary_opening(print_mask, structure=np.ones((1,cutoff),bool))
        zones, _ = ndi.label(horizontal)
        for slab in ndi.find_objects(zones):
            ys, xs = slab
            length, thick = xs.stop-xs.start, ys.stop-ys.start
            if not (2 <= thick <= height*.06 and 4*thick <= length <= .6*width):
                continue
            if ys.stop > .18*height and ys.start < .82*height:
                continue
            if horizontal[slab].mean() < .86:
                continue
            pad = round(min(.115*height, max(3.5*thick,.38*length)))
            margin = round(.22*length)
            ignore[max(0,ys.start-pad):ys.stop+pad, max(0,xs.start-margin):xs.stop+margin] = True
    binary &= ~ignore
    labels, _ = ndi.label(binary)
    areas = np.bincount(labels.ravel())
    components = np.where(areas >= min_area)[0]
    components = components[components != 0]
    keep = np.zeros_like(areas, dtype=bool)
    if components.size:
        means = ndi.mean(intensity, labels, components)
        # The interior of typeset glyphs may be white. Check the fraction
        # of dark ink before closing the glyph or its hollow counter.
        ink = ndi.mean(intensity < fg - .65 * (bg - fg), labels, components)
        # A genuinely dark, compact particle has a substantial interior.
        # Thin lettering and ruler strokes have much smaller inradii.
        thickness = ndi.maximum(ndi.distance_transform_edt(binary),labels,components)
        compact = thickness >= .63 * np.sqrt(areas[components]/np.pi)
        keep[components] = compact | ((means >= fg - .55 * (bg - fg)) & (ink < .25))
    mask = keep[labels]
    # Fill pinholes, not the much larger background gaps between touching particles.
    gaps, _ = ndi.label(ndi.binary_fill_holes(mask) & ~mask)
    sizes = np.bincount(gaps.ravel())
    mask |= (gaps > 0) & (sizes[gaps] < max(24,min_area))
    if not mask.any():
        return out
    # Suppress shallow, noisy peaks while keeping separate touching objects.
    d = ndi.distance_transform_edt(mask)
    radius = max(1., float(np.quantile(d[mask], .90)))
    ds = ndi.gaussian_filter(d, max(.8, radius * .08))
    seeds = h_maxima(ds, max(.85, radius * .13)) & mask
    markers, _ = ndi.label(seeds)
    if not markers.any():
        return out
    labels = watershed(-ds, markers, mask=mask)
    counter = 0
    for obj in regionprops(labels):
        if obj.area < min_area:
            continue
        top, left, bottom, right = obj.bbox
        if exclude_border and (top == 0 or left == 0 or bottom == a.shape[0] or right == a.shape[1]):
            continue
        if obj.solidity < .80 or obj.eccentricity > .92 or 4*np.pi*obj.area < .48 * obj.perimeter**2:
            continue
        counter += 1
        out[obj.slice][obj.image] = counter
    return out
