"""Candidate atomic columns and projected lattice-row directions from a scalar STEM image."""
import base64
import csv
import io
import math

import numpy as np
from scipy import fft, ndimage
from skimage.feature import peak_local_max
from PIL import Image, ImageDraw


def file_value(name, data):
    return {'name': name, 'base64': base64.b64encode(data).decode('ascii')}


def calibration(axes):
    units = {'nm': 1., 'µm': 1000., 'μm': 1000., 'um': 1000., 'Å': .1, 'pm': .001}
    if len(axes) != 2 or any(a['unit'] not in units or not a['scale'] for a in axes):
        return None
    return [a['scale'] * units[a['unit']] for a in axes]


def directions(image, nm_per_px):
    """Find distinct Friedel pairs. Angles describe rows, perpendicular to the reciprocal vector."""
    height, width = image.shape
    window = (np.hanning(height)[:, None] * np.hanning(width)).astype(np.float32)
    magnitude = np.abs(fft.fftshift(fft.fft2((image - image.mean()) * window, workers=1)))
    fy, fx = np.ogrid[-(height//2):height-height//2, -(width//2):width-width//2]
    radial2 = ((fy / height)**2 + (fx / width)**2).astype(np.float32)
    longest = min(96, max(24, min(height, width) // 8))
    ring = (radial2 >= 1 / longest**2) & (radial2 <= 1 / 4**2)
    # Suppress slow illumination modulation before ranking peaks.
    magnitude *= np.square(-np.expm1(-2 * (np.pi * 5)**2 * radial2))
    if not ring.any() or not np.isfinite(magnitude).all():
        return []
    floor = float(np.median(magnitude[ring]))
    strongest = float(magnitude[ring].max())
    if strongest <= 0:
        return []
    maxima = peak_local_max(np.where(ring, magnitude, 0), min_distance=2,
                            threshold_abs=max(floor * 9, strongest * .19), num_peaks=48)
    families = []
    for y, x in maxima:
        dx, dy = (x - width//2) / width, -(y - height//2) / height
        qx, qy = (dx / nm_per_px[0], dy / nm_per_px[1]) if nm_per_px else (dx, dy)
        angle = (math.degrees(math.atan2(qy, qx)) + 90) % 180
        if any(abs((angle - row['angle_deg'] + 90) % 180 - 90) < 7 for row in families):
            continue
        families.append({'angle_deg': round(angle, 2), 'spacing_px': round(1 / math.hypot(dx, dy), 3),
                         'spacing_nm': round(1 / math.hypot(qx, qy), 5) if nm_per_px else None,
                         'peak_to_median': round(float(magnitude[y, x]) / max(floor, 1e-12), 1)})
        if len(families) == 4:
            break
    return families


def locate_columns(image, families, polarity='bright'):
    # Detect on background-subtracted intensity. The CSV retains raw samples.
    blurred = ndimage.gaussian_filter(image, .8)
    response = blurred - ndimage.gaussian_filter(blurred, 4)
    if polarity == 'dark':
        response *= -1
    median = float(np.median(response))
    noise = 1.4826 * float(np.median(np.abs(response - median)))
    spacing = np.median([f['spacing_px'] for f in families[:3]]) if families else 12
    separation = max(4, min(24, round(float(spacing) * .68)))
    candidates = peak_local_max(response, min_distance=separation, p_norm=2, exclude_border=3,
                                threshold_abs=median + max(2.5 * noise, 1e-6), num_peaks=40001)
    if len(candidates) > 40000:
        raise ValueError('候选峰过密，请先裁剪到有代表性的区域')
    if not len(candidates):
        return np.empty((0, 5)), separation
    y, x = candidates.T
    center = response[y, x]
    gx = (response[y, x + 1] - response[y, x - 1]) * .5
    gy = (response[y + 1, x] - response[y - 1, x]) * .5
    xx = response[y, x - 1] + response[y, x + 1] - 2 * center
    yy = response[y - 1, x] + response[y + 1, x] - 2 * center
    xy = (response[y + 1, x + 1] + response[y - 1, x - 1] -
          response[y + 1, x - 1] - response[y - 1, x + 1]) * .25
    det = xx * yy - xy**2
    valid = (xx < 0) & (yy < 0) & (det > 1e-6)
    dx = np.divide(xy * gy - yy * gx, det, out=np.zeros_like(gx), where=valid)
    dy = np.divide(xy * gx - xx * gy, det, out=np.zeros_like(gy), where=valid)
    refined = valid & (np.abs(dx) <= .8) & (np.abs(dy) <= .8)
    return np.column_stack((x + np.where(refined, dx, 0), y + np.where(refined, dy, 0),
                            image[y, x], center, refined)), separation


def csv_bytes(columns, rows):
    output = io.StringIO(newline='')
    writer = csv.writer(output)
    writer.writerow(columns)
    writer.writerows(rows)
    return output.getvalue().encode('utf-8')


def preview(image, points, local, principal=False):
    low, high = np.percentile(image, [2, 99.5])
    shown = np.uint8(np.clip((image - low) / max(1e-9, high - low), 0, 1) * 255)
    height, width = image.shape
    raw = Image.fromarray(shown)
    raw.thumbnail((620, 620), Image.Resampling.LANCZOS)
    # Upscale only the display raster. Peak positions stay in original pixels.
    if raw.width < 256:
        raw = raw.resize((256, min(620, max(1, round(raw.height * 256 / raw.width)))), Image.Resampling.NEAREST)
    sx, sy = raw.width / width, raw.height / height
    plate = Image.new('RGB', (2 * raw.width + 27, raw.height + 51), '#131d29')
    plate.paste(raw, (9, 30))
    plate.paste(raw, (18 + raw.width, 30))
    draw = ImageDraw.Draw(plate)
    draw.text((9, 9), 'STEM / original intensity', fill='#e1e9f0')
    draw.text((18 + raw.width, 9), 'Column candidates / principal row' if principal else 'Column candidates / local row directions', fill='#e1e9f0')
    draw.text((9, raw.height + 34), f'{width} x {height} px  |  {len(points):,} candidates', fill='#b6c5d3')
    for x, y in points[:, :2]:
        x, y = 18 + raw.width + x * sx, 30 + y * sy
        draw.ellipse((x - 1, y - 1, x + 1, y + 1), outline='#63e0ce')
    for box, families in local:
        x0, y0, x1, y1 = box
        cx = 18 + raw.width + (x0 + x1) * sx / 2
        cy = 30 + (y0 + y1) * sy / 2
        length = min((x1 - x0) * sx, (y1 - y0) * sy) * .29
        for row, color in zip(families, ('#ffd173', '#a7baff', '#e2a8dd')):
            theta = math.radians(row['angle_deg'])
            dx, dy = math.cos(theta) * length, -math.sin(theta) * length
            draw.line((cx - dx, cy - dy, cx + dx, cy + dy), fill='#131d29', width=5)
            draw.line((cx - dx, cy - dy, cx + dx, cy + dy), fill=color, width=2)
    target = io.BytesIO()
    plate.save(target, format='PNG')
    return target.getvalue()


def principal_row(families, local):
    """One representative projected row, never a count of crystals or phases."""
    for peak in families:
        if peak['peak_to_median'] < 12:
            continue
        support = 0
        for _, rows in local:
            for row in rows:
                delta = abs((peak['angle_deg'] - row['angle_deg'] + 90) % 180 - 90)
                ratio = peak['spacing_px'] / row['spacing_px']
                if delta <= 5 and any(abs(ratio / n - 1) <= .12 for n in (1, 2)):
                    support += 1
                    break
        if support >= max(1, math.ceil(len(local) / 4)):
            return dict(peak, supporting_tiles=support, examined_tiles=len(local))
    return None


def intensity_png(image, palette):
    """Apply a display LUT directly to every original pixel, never to the point list."""
    low, high = np.percentile(image, [1, 99.5])
    if high <= low:
        low, high = float(image.min()), float(image.max())
    gray = np.uint8(np.clip((image - low) / max(1e-12, high - low), 0, 1) * 255)
    if palette == 'gold':
        anchors = np.array([[9, 5, 4], [72, 33, 13], [171, 89, 25], [239, 174, 61], [255, 248, 201]])
        lut = np.stack([np.interp(np.arange(256), np.linspace(0, 255, len(channel)), channel)
                        for channel in anchors.T], axis=-1).astype(np.uint8)
        gray = lut[gray]
    buffer = io.BytesIO()
    Image.fromarray(gray).save(buffer, format='PNG')
    return file_value('stem-intensity-' + palette + '.png', buffer.getvalue()), [float(low), float(high)]


def analyze_columns(image, axes, polarity='bright', display='principal'):
    if image.ndim != 2 or min(image.shape) < 32 or image.size > 4096**2 or not np.isfinite(image).all():
        raise ValueError('原子列分析需要 32 像素以上的二维有限灰度图')
    image = image.astype(np.float32, copy=False)
    scale = calibration(axes)
    families = directions(image, scale)
    points, separation = locate_columns(image, families, polarity=polarity)
    points = points[np.lexsort((points[:, 0], points[:, 1]))]
    height, width = image.shape
    local = []
    for y in range(0, height, 512):
        for x in range(0, width, 512):
            tile = image[y:y + 512, x:x + 512]
            if min(tile.shape) >= 64:
                local.append(((x, y, x + tile.shape[1], y + tile.shape[0]), directions(tile, scale)))
    main = principal_row(families, local)
    cols = ['id', 'x_px', 'y_px', 'raw_peak_intensity', 'local_peak_contrast', 'subpixel_refined']
    if scale:
        cols += ['x_nm_from_image_origin', 'y_nm_from_image_origin']
    rows = []
    for i, (x, y, intensity, contrast, refined) in enumerate(points, 1):
        row = [i, round(x, 4), round(y, 4), round(intensity, 6), round(contrast, 6), int(refined)]
        if scale:
            row += [round(x * scale[0], 7), round(y * scale[1], 7)]
        rows.append(row)
    orient = csv_bytes(['x0_px','y0_px','x1_px','y1_px','peak_rank','row_angle_deg','spacing_px','spacing_nm','peak_to_median'],
        ([*box, i, f['angle_deg'], f['spacing_px'], f['spacing_nm'], f['peak_to_median']]
         for box, tile_families in local for i, f in enumerate(tile_families, 1)))
    summary = {'candidate_count': len(points), 'subpixel_count': int(points[:, 4].sum()),
               'width_px': width, 'height_px': height, 'pixel_size_nm': scale, 'lattice_rows': families,
               'method': 'Gaussian background subtraction, robust peak threshold, local quadratic fit; high-pass Hann 2D FFT',
               'minimum_separation_px': separation, 'peak_polarity': polarity,
               'angle_convention': 'Projected row direction, CCW from image +x, modulo 180°',
               'identification': 'Unindexed 2D projections; candidate columns, no element or Miller assignment'}
    summary.update({'principal_row': main, 'display': display,
                    'interpretation': 'Multiple FFT reflections can arise from one lattice. No grain or phase count.'})
    if display in ('gold', 'gray'):
        overlay, summary['intensity_window'] = intensity_png(image, display)
        summary['display_source'] = 'raw_pixels'
    else:
        if display == 'principal':
            # A single full-frame axis and one CSV row, with the independent
            # local support count retained in the result summary.
            local = [((0, 0, width, height), [main])] if main else []
            orient = csv_bytes(['row_angle_deg','spacing_px','spacing_nm','peak_to_median','supporting_tiles','examined_tiles'],
                               [[main[k] for k in ('angle_deg','spacing_px','spacing_nm','peak_to_median','supporting_tiles','examined_tiles')]] if main else [])
        overlay = file_value('stem-analysis.png', preview(image, points, local, display == 'principal'))
    return {'summary': summary, 'coordinates': file_value('atomic-columns.csv', csv_bytes(cols, rows)),
            'orientations': file_value('lattice-orientations.csv', orient),
            'overlay': overlay}


def run(inputs):
    array = base64.b64decode(inputs['image']['base64'], validate=True)
    image = np.load(io.BytesIO(array), allow_pickle=False)
    return analyze_columns(image, inputs['calibration']['axes'], inputs.get('polarity', 'bright'), inputs.get('display', 'principal'))
