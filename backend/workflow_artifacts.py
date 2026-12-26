"""Bounded edits of a frozen workflow file. Every edit returns a new value."""
import base64
import csv
import io
import math
import re
from pathlib import PurePath


def _image(data, edit, stem):
    from PIL import Image, ImageDraw

    source = Image.open(io.BytesIO(data))
    width, height = source.size
    if width * height > 24_000_000 or getattr(source, 'n_frames', 1) != 1:
        raise ValueError('请选择单帧且不超过 2400 万像素的图像')
    image = source.copy()
    output_format = source.format
    match edit['operation']:
        case 'transparent':
            if output_format not in {'PNG', 'TIFF', 'WEBP'}:
                raise ValueError('此文件格式需要先转换为支持透明度的格式')
            image = image.convert('RGBA')
            if stem:
                panel = (width - 27) // 2
                pixels = image.load()
                for y in range(height):
                    for x in range(width):
                        if 30 <= y < height - 21 and (9 <= x < panel + 9 or panel + 18 <= x < 2 * panel + 18):
                            continue
                        if pixels[x, y] == (19, 29, 41, 255):
                            pixels[x, y] = (19, 29, 41, 0)
            else:
                corners = [(0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1)]
                color = image.getpixel(corners[0])
                if any(image.getpixel(point) != color for point in corners) or color[3] != 255:
                    raise ValueError('背景颜色无法唯一确定，请指定裁切范围或用兼容扩展处理')
                transparent = (*color[:3], 0)
                for point in corners:
                    ImageDraw.floodfill(image, point, transparent)
        case 'crop':
            box = edit.get('box')
            if not isinstance(box, list) or len(box) != 4 or any(type(n) is not int for n in box):
                raise ValueError('裁切需要四个整数像素坐标')
            left, top, right, bottom = box
            if not (0 <= left < right <= width and 0 <= top < bottom <= height):
                raise ValueError('裁切坐标超出图像范围')
            image = image.crop(box)
        case 'resize':
            target = edit.get('width')
            if type(target) is not int or target < 1 or target > 8192:
                raise ValueError('请指定 1 至 8192 像素的宽度')
            size = (target, max(1, round(height * target / width)))
            if math.prod(size) > 24_000_000:
                raise ValueError('缩放后图像超过 2400 万像素')
            image = image.resize(size, Image.Resampling.LANCZOS)
        case _:
            raise ValueError('无法应用此图像编辑')
    result = io.BytesIO()
    image.save(result, format=output_format)
    return result.getvalue()


def _table(data, delimiter, edit):
    text = data.decode('utf-8-sig')
    rows = csv.reader(io.StringIO(text, newline=''), delimiter=delimiter, strict=True)
    columns = next(rows, [])
    if not columns or len(set(columns)) != len(columns):
        raise ValueError('表头缺失或列名重复')
    rows = list(rows)
    if any(len(row) != len(columns) for row in rows):
        raise ValueError('表格行宽不一致')
    match edit['operation']:
        case 'columns':
            names = edit.get('columns')
            if not isinstance(names, list) or not names or len(set(names)) != len(names) or not all(name in columns for name in names):
                raise ValueError('请选择已有列名')
            indices = [columns.index(name) for name in names]
            columns = names
            rows = [[row[index] for index in indices] for row in rows]
        case 'sort':
            column = edit.get('column')
            if column not in columns:
                raise ValueError('请选择已有列名')
            index = columns.index(column)

            def key(row):
                try:
                    value = float(row[index])
                    if math.isfinite(value):
                        return 0, value
                except ValueError:
                    pass
                return 1, row[index].casefold()

            rows.sort(key=key, reverse=edit.get('descending') is True)
        case 'limit':
            count = edit.get('count')
            if type(count) is not int or count < 0:
                raise ValueError('请填写保留的行数')
            rows = rows[:count]
        case _:
            raise ValueError('无法应用此表格编辑')
    result = io.StringIO(newline='')
    writer = csv.writer(result, delimiter=delimiter, lineterminator='\n')
    writer.writerow(columns)
    writer.writerows(rows)
    return result.getvalue().encode('utf-8')


def _stem_image(recipe, style):
    """Repaint the published STEM preview from its frozen data and intensity panel."""
    from PIL import Image, ImageDraw

    layout = style.get('layout', 'side_by_side')
    canvas = style.get('canvas', 'dark')
    show_image = style.get('showImage', True)
    show_atoms = style.get('showAtoms', True)
    show_directions = style.get('showDirections', True)
    atom_color = style.get('atomColor', '#63e0ce')
    radius = style.get('atomRadius', 1)
    if (layout not in ('side_by_side', 'overlay', 'original') or canvas not in ('dark', 'light', 'transparent')
            or any(type(value) is not bool for value in (show_image, show_atoms, show_directions))
            or not isinstance(atom_color, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', atom_color)
            or type(radius) is not int or not 1 <= radius <= 12):
        raise ValueError('图层参数无效：点半径需为 1–12 px，颜色用 6 位十六进制值')
    if layout == 'original' and not show_image or layout != 'original' and not any((show_image, show_atoms, show_directions)):
        raise ValueError('至少显示一个图层')

    def read(artifact):
        return base64.b64decode(artifact['base64'], validate=True)

    preview = Image.open(io.BytesIO(read(recipe['overlay'])))
    panel_width, panel_height = (preview.width - 27) // 2, preview.height - 51
    summary = recipe['summary']
    width, height = summary['width_px'], summary['height_px']
    if (not 1 <= panel_width <= 620 or not 1 <= panel_height <= 620
            or preview.size != (2 * panel_width + 27, panel_height + 51)
            or type(width) is not int or type(height) is not int or min(width, height) < 32
            or abs(panel_width / width - panel_height / height) > 1 / min(width, height)):
        raise ValueError('无法按原始运行的版式重新绘制')
    sx, sy = panel_width / width, panel_height / height
    raw = preview.crop((9, 30, 9 + panel_width, 30 + panel_height)).convert('RGBA')
    paper = {'dark':'#131d29', 'light':'#ffffff', 'transparent':(0, 0, 0, 0)}[canvas]
    overlay = Image.new('RGBA', raw.size, paper)
    if show_image:
        overlay.paste(raw)
    draw = ImageDraw.Draw(overlay)
    if show_atoms:
        points = csv.DictReader(io.StringIO(read(recipe['coordinates']).decode('utf-8-sig')))
        for row in points:
            x, y = float(row['x_px']) * sx, float(row['y_px']) * sy
            if not (math.isfinite(x) and math.isfinite(y)):
                raise ValueError('原子列坐标无法绘制')
            draw.ellipse((x - radius, y - radius, x + radius, y + radius), outline=atom_color)
    if show_directions:
        directions = csv.DictReader(io.StringIO(read(recipe['orientations']).decode('utf-8-sig')))
        for row in directions:
            x0, y0, x1, y1, angle = (float(row[key]) for key in ('x0_px','y0_px','x1_px','y1_px','row_angle_deg'))
            if not all(math.isfinite(value) for value in (x0, y0, x1, y1, angle)):
                raise ValueError('晶格取向无法绘制')
            cx, cy = (x0 + x1) * sx / 2, (y0 + y1) * sy / 2
            length = min((x1 - x0) * sx, (y1 - y0) * sy) * .29
            dx, dy = math.cos(math.radians(angle)) * length, -math.sin(math.radians(angle)) * length
            color = ('#ffd173', '#a7baff', '#e2a8dd')[(int(row['peak_rank']) - 1) % 3]
            draw.line((cx - dx, cy - dy, cx + dx, cy + dy), fill=color, width=2)

    if layout == 'side_by_side':
        image = Image.new('RGBA', preview.size, paper)
        if show_image:
            image.paste(raw, (9, 30))
        image.paste(overlay, (18 + panel_width, 30))
        labels = ImageDraw.Draw(image)
        ink = '#e1e9f0' if canvas == 'dark' else '#203047'
        if show_image:
            labels.text((9, 9), 'STEM / original intensity', fill=ink)
        labels.text((18 + panel_width, 9), 'STEM / selected layers', fill=ink)
        labels.text((9, panel_height + 34), f'{width} x {height} px  |  {summary["candidate_count"]:,} candidates', fill=ink)
    else:
        image = raw if layout == 'original' else overlay
    result = io.BytesIO()
    image.save(result, format='PNG')
    return result.getvalue()


def _stem_marked_image(recipe, style):
    import numpy as np
    from PIL import Image
    from stem_fft import mark

    def decode(artifact):
        raw = base64.b64decode(artifact['base64'], validate=True)
        with Image.open(io.BytesIO(raw)) as image:
            if image.format != 'PNG' or getattr(image, 'n_frames', 1) != 1 or math.prod(image.size) > 24_000_000:
                raise ValueError('叠加图与底图必须为单帧 PNG，且不超过 2400 万像素')
            if (('A' in image.getbands() or 'transparency' in image.info)
                    and image.convert('RGBA').getchannel('A').getextrema() != (255, 255)):
                raise ValueError('透明度改变过的图像不能按原底图重画标记')
            return np.array(image.convert('RGB'))

    base, original = decode(recipe['denoised']), decode(recipe['overlay'])
    if (base.shape != original.shape or not np.array_equal(base[:, :, 0], base[:, :, 1])
            or not np.array_equal(base[:, :, 1], base[:, :, 2])):
        raise ValueError('叠加图与灰度底图未对齐')
    changed = original[np.any(original != base, axis=2)]
    if not len(changed) or not np.all(changed == changed[0]):
        raise ValueError('原图没有可唯一识别的同色点标记')
    original_color = '#' + ''.join(f'{channel:02x}' for channel in changed[0])
    inputs = {'image': recipe['denoised'], 'coordinates': recipe['coordinates'], 'color': original_color}
    if not np.array_equal(decode(mark(inputs)['overlay']), original):
        raise ValueError('原子点坐标无法逐像素复现这张叠加图')
    color = style.get('atomColor', original_color)
    visible = style.get('showAtoms', True)
    if not isinstance(color, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', color) or type(visible) is not bool:
        raise ValueError('原子点颜色需要 6 位十六进制值，显示设置需要布尔值')
    if visible:
        return base64.b64decode(mark({**inputs, 'color': color})['overlay']['base64'], validate=True)
    buffer = io.BytesIO()
    Image.fromarray(base).save(buffer, format='PNG')
    return buffer.getvalue()


def revise(req):
    artifact, edit = req['artifact'], req['edit']
    data = base64.b64decode(artifact['base64'], validate=True)
    ext = PurePath(artifact['name']).suffix.lower()
    operation = edit['operation']
    if operation == 'stem_style' and ext == '.png':
        recipe = req['recipe']
        changed = _stem_marked_image(recipe, edit['style']) if recipe.get('denoised') else _stem_image(recipe, edit['style'])
    elif operation in {'transparent', 'crop', 'resize'} and ext in {'.png', '.jpg', '.jpeg', '.tiff', '.tif', '.webp', '.bmp'}:
        changed = _image(data, edit, req.get('stem') is True)
    elif operation in {'columns', 'sort', 'limit'} and ext in {'.csv', '.tsv'}:
        changed = _table(data, '\t' if ext == '.tsv' else ',', edit)
    elif operation == 'replace_text' and ext in {'.txt', '.md', '.json', '.svg', '.xml'}:
        text = data.decode('utf-8')
        old, new = edit.get('old'), edit.get('text')
        if not isinstance(old, str) or not old or not isinstance(new, str) or text.count(old) != 1:
            raise ValueError('需提供能在文件中唯一定位的原文')
        changed = text.replace(old, new, 1).encode('utf-8')
        if ext == '.json':
            import json
            json.loads(changed)
    else:
        raise ValueError('请用支持此格式的扩展继续处理该文件')
    if changed == data:
        raise ValueError('这次操作没有改变文件')
    return {'name': artifact['name'], 'base64': base64.b64encode(changed).decode('ascii')}
