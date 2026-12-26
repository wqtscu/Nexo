"""Prepare a small, read-only sample for the extension authoring model."""

import base64
import io
import numpy as np
from PIL import Image


def run(inputs):
    file = inputs['file']
    data = base64.b64decode(file['base64'], validate=True)
    axes = None
    if file['name'].lower().endswith('.dm4'):
        values, axes = read_dm4(data)
        finite = values[np.isfinite(values)]
        if not finite.size:
            raise ValueError('图像没有有限像素')
        low, high = np.percentile(finite, [1, 99])
        image = Image.fromarray((np.clip((values - low) / (high - low or 1), 0, 1) * 255).astype('uint8'))
        details = {'shape': list(values.shape), 'dtype': str(values.dtype), 'axes': axes,
                   'intensity_p01_p99': [float(low), float(high)]}
    else:
        image = Image.open(io.BytesIO(data))
        if image.width * image.height > 24_000_000:
            raise ValueError('图像超过预览像素限制')
        # Capture native pixel values before resizing or converting the visual preview.
        width, height = image.size
        crop = np.asarray(image.crop((0, 0, min(width, 4), min(height, 4))))
        pixels = np.where(np.isfinite(crop), crop, None) if crop.dtype.kind == 'f' else crop
        details = {'shape': [height, width], 'width': width, 'height': height, 'mode': image.mode,
                   'format': image.format, 'dtype': crop.dtype.name,
                   'pixel_sample': {'x': 0, 'y': 0, 'rows': pixels.tolist()}}
        if image.format == 'TIFF':
            bits = image.tag_v2.get(258)
            details['frames'] = image.n_frames
            if bits:
                details['stored_bits_per_sample'] = list(bits) if isinstance(bits, tuple) else [int(bits)]
    preview = image.convert('RGB')
    preview.thumbnail((336, 336))
    buffer = io.BytesIO()
    preview.save(buffer, format='JPEG', quality=80)
    return {'details': details, 'image': base64.b64encode(buffer.getvalue()).decode('ascii')}
