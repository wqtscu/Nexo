"""Summarize bounding regions with explicit source and pixel calibration."""


def run(inputs):
    image = inputs['image']
    if image['width'] < 1 or image['height'] < 1 or image['pixel_um'] <= 0:
        raise ValueError('图像尺寸和像素标定必须为正')
    out = []
    for item in inputs['regions']:
        left, top, right, bottom = (item[name] for name in ('left', 'top', 'right', 'bottom'))
        if not (0 <= left < right <= image['width'] and 0 <= top < bottom <= image['height']):
            raise ValueError(f"区域 {item['id']} 超出图像边界或没有面积")
        out.append({'id': item['id'], 'image_id': image['id'], 'area_um2': (right - left) * (bottom - top) * image['pixel_um'] ** 2})
    return {'areas': out}
