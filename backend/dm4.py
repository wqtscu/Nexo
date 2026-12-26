"""Read the primary scalar 2-D image and axis calibration from a DM4 file."""
from dataclasses import dataclass
import math
import struct

import numpy as np


# DM encoded primitive types, separate from the image-level DataType enum.
SCALARS = {2: 'i2', 3: 'i4', 4: 'u2', 5: 'u4', 6: 'f4', 7: 'f8',
           8: 'u1', 9: 'i1', 10: 'u1', 11: 'i8', 12: 'u8'}
IMAGE_TYPES = {1: 'i2', 2: 'f4', 6: 'u1', 7: 'i4', 9: 'i1', 10: 'u2',
               11: 'u4', 12: 'f8', 14: 'u1'}
MAX_PIXELS = 4096 * 4096


@dataclass(frozen=True)
class Tag:
    position: int
    end: int


class Tags:
    def __init__(self, payload):
        self.data = memoryview(payload)
        if len(self.data) < 26 or self.uint(0, 4) != 4 or self.uint(12, 4) not in (0, 1):
            raise ValueError('需要有效的 DigitalMicrograph DM4 文件')
        self.order = '<' if self.uint(12, 4) == 1 else '>'
        self.directory = {}
        self.visited = 0
        self.group(16, len(self.data), ())

    def uint(self, pos, size):
        return int.from_bytes(self.data[pos:pos + size], 'big')

    def group(self, position, end, parent):
        if len(parent) > 32 or position + 10 > end:
            raise ValueError('DM4 目录越界')
        count = self.uint(position + 2, 8)
        self.visited += count
        if self.visited > 50000:
            raise ValueError('DM4 目录过大')
        position += 10
        for index in range(count):
            if position + 11 > end:
                raise ValueError('DM4 标签不完整')
            kind = self.uint(position, 1)
            name_end = position + 3 + self.uint(position + 1, 2)
            start = name_end + 8
            tag_end = start + self.uint(name_end, 8)
            if start > end or tag_end > end:
                raise ValueError('DM4 标签超出文件')
            name = bytes(self.data[position + 3:name_end]).decode('utf-8', errors='replace') or str(index)
            path = (*parent, name)
            if kind == 20:
                self.group(start, tag_end, path)
            elif kind == 21:
                self.directory[path] = Tag(start, tag_end)
            else:
                raise ValueError('DM4 标签类型无效')
            position = tag_end

    def values(self, path):
        tag = self.directory.get(path)
        if tag is None:
            return None
        pos, end = tag.position, tag.end
        if pos + 20 > end or bytes(self.data[pos:pos + 4]) != b'%%%%':
            raise ValueError('DM4 数据标签无效')
        count = self.uint(pos + 4, 8)
        dtype = self.uint(pos + 12, 8)
        start, size = pos + 20, 1
        if count == 3 and dtype == 20 and pos + 36 <= end:
            dtype, size, start = self.uint(pos + 20, 8), self.uint(pos + 28, 8), pos + 36
        elif count != 1:
            return None
        if dtype not in SCALARS:
            return None
        item = np.dtype(self.order + SCALARS[dtype])
        if size > MAX_PIXELS or start + item.itemsize * size != end:
            raise ValueError('DM4 数据长度与标签定义不符')
        return np.frombuffer(self.data, dtype=item, count=size, offset=start)

    def scalar(self, path):
        value = self.values(path)
        return value[0].item() if value is not None and value.size == 1 else None

    def axis(self, root, index):
        axis = (*root, 'Calibrations', 'Dimension', str(index))
        scale = self.scalar((*axis, 'Scale'))
        units = self.values((*axis, 'Units'))
        unit = ''.join(chr(int(x)) for x in units if 0 < x < 65536) if units is not None and units.size <= 32 else ''
        origin = self.scalar((*axis, 'Origin'))
        return {'unit': unit.strip(), 'scale': scale if scale and math.isfinite(scale) and scale > 0 else None,
                'origin_px': origin if origin is not None and math.isfinite(origin) else None}


def read_dm4(payload):
    tags = Tags(payload)
    # ImageList can include a small RGB thumbnail. Prefer the full-resolution
    # scalar image and reject ambiguous stacks or equally large acquisitions.
    images = sorted({p[:3] for p in tags.directory if len(p) == 4 and p[0] == 'ImageList'
                     and p[2:] == ('ImageData', 'Data')})
    choices = []
    for root in images:
        dims = [tags.scalar((*root, 'Dimensions', str(i))) for i in range(3)]
        dtype = IMAGE_TYPES.get(tags.scalar((*root, 'DataType')))
        if dims[2] is not None or dtype is None or not all(type(n) is int and n >= 16 for n in dims[:2]):
            continue
        width, height = dims[:2]
        choices.append((width * height, root, width, height, dtype))
    if not choices:
        raise ValueError('DM4 中没有支持的二维灰度图像')
    choices.sort(reverse=True)
    size, root, width, height, dtype = choices[0]
    if size > MAX_PIXELS or len(choices) > 1 and choices[1][0] == size:
        raise ValueError('DM4 含多个同尺寸采集或图像过大，请先导出单张二维图像')
    values = tags.values((*root, 'Data'))
    if values is None or values.size != size or values.dtype.name != np.dtype(dtype).name:
        raise ValueError('DM4 图像内容与元数据不一致')
    image = values.reshape((height, width))
    if not np.isfinite(image).all():
        raise ValueError('DM4 图像含非有限像素')
    return image, [tags.axis(root, i) for i in range(2)]
