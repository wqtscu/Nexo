"""Compose an independent, searchable Chinese edition with the bundled Noto font."""
import hashlib
import io
import json
import logging
import math
from pathlib import Path
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (ArrayObject, DecodedStreamObject, DictionaryObject,
                           NameObject, NumberObject, TextStringObject)

N = NameObject
number = NumberObject
scripts = str.maketrans('₀₁₂₃₄₅₆₇₈₉₊₋⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻', '0123456789+-0123456789+-')


def dictionary(**entries):
    return DictionaryObject({N('/' + k): v for k, v in entries.items()})


def stream(writer, data, **fields):
    body = DecodedStreamObject()
    body.set_data(data)
    body.update(dictionary(**fields))
    return writer._add_object(body.flate_encode())


def make_font(writer, source, chars):
    """Each CID has its own Unicode mapping, including typographic indices."""
    font = TTFont(source, recalcTimestamp=False)
    cmap = font.getBestCmap()
    mapping = {c: ord(c.translate(scripts)) for c in chars if ord(c.translate(scripts)) in cmap}
    if not mapping or len(mapping) >= 65535:
        raise ValueError('没有可用的译文字形。')
    sub = subset.Subsetter()
    sub.populate(unicodes=list(mapping.values()))
    sub.subset(font)
    out = io.BytesIO()
    font.save(out)
    subset_bytes = out.getvalue()
    scale = 1000 / font['head'].unitsPerEm
    table = font.getBestCmap()
    label = N('/NEXOZH+NotoSansSC-Regular')
    desc = dictionary(Type=N('/FontDescriptor'), FontName=label, Flags=number(4),
                      FontBBox=ArrayObject(number(round(getattr(font['head'], a) * scale))
                                           for a in ['xMin', 'yMin', 'xMax', 'yMax']),
                      ItalicAngle=number(0), CapHeight=number(730), StemV=number(80),
                      Ascent=number(round(font['hhea'].ascent * scale)),
                      Descent=number(round(font['hhea'].descent * scale)),
                      FontFile2=stream(writer, subset_bytes, Length1=number(len(subset_bytes))))
    codes, widths, unicode_rows = {}, {}, []
    gids = bytearray(2)
    for cid, (char, code) in enumerate(sorted(mapping.items()), 1):
        name = table[code]
        gids.extend(font.getGlyphID(name).to_bytes(2, 'big'))
        codes[char] = f'{cid:04X}'
        widths[char] = round(font['hmtx'][name][0] * scale)
        unicode_rows.append(f'<{cid:04X}> <{char.encode("utf-16-be").hex()}>')
    lines = ['/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
             '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
             '/CMapName /NexoUnicode def /CMapType 2 def',
             '1 begincodespacerange <0000> <FFFF> endcodespacerange']
    for i in range(0, len(unicode_rows), 100):
        part = unicode_rows[i:i + 100]
        lines.extend([f'{len(part)} beginbfchar', *part, 'endbfchar'])
    lines.append('endcmap CMapName currentdict /CMap defineresource pop end end')
    system = dictionary(Registry=TextStringObject('Adobe'), Ordering=TextStringObject('Identity'), Supplement=number(0))
    child = dictionary(Type=N('/Font'), Subtype=N('/CIDFontType2'), BaseFont=label, CIDSystemInfo=system,
                       FontDescriptor=writer._add_object(desc), CIDToGIDMap=stream(writer, bytes(gids)),
                       W=ArrayObject([number(1), ArrayObject(number(v) for v in widths.values())]))
    top = dictionary(Type=N('/Font'), Subtype=N('/Type0'), BaseFont=label, Encoding=N('/Identity-H'),
                     DescendantFonts=ArrayObject([writer._add_object(child)]),
                     ToUnicode=stream(writer, '\n'.join(lines).encode('ascii')))
    return writer._add_object(top), codes, widths


def overlay(writer, page, plan, font):
    ref, codes, widths = font
    crop = page.cropbox
    unit = float(page.user_unit)
    if page.rotation or not math.isfinite(unit) or unit <= 0:
        return False
    if abs(float(crop.width) * unit - plan['width']) > .25 or abs(float(crop.height) * unit - plan['height']) > .25:
        raise ValueError('版面与原件尺寸不符。')
    resources = DictionaryObject(page['/Resources']) if '/Resources' in page else DictionaryObject()
    fonts = DictionaryObject(resources['/Font']) if '/Font' in resources else DictionaryObject()
    key = '/NexoChinese'
    while key in fonts:
        key += 'X'
    ops = []
    for block in plan['blocks']:
        if not all(c in codes for line in block['lines'] for run in line['runs'] for c in run['text']):
            continue
        for r in block['rects']:
            x, y = float(crop.left) + r['x'] / unit, float(crop.top) - (r['y'] + r['h']) / unit
            ops.append(f'1 g {x:.4f} {y:.4f} {r["w"]/unit:.4f} {r["h"]/unit:.4f} re f')
        for line in block['lines']:
            span = line['size'] / unit
            x = float(crop.left) + line['x'] / unit
            y = float(crop.top) - (line['y'] + .5 * line['h']) / unit - .38 * span
            runs = []
            for item in line['runs']:
                script = item.get('script')
                size = span if not script else .71 * span
                shift = (.38 if script == 'sup' else -.16 if script == 'sub' else 0) * span
                length = sum(widths[c] for c in item['text']) * size / 1000
                runs.append((size, shift, length, ''.join(codes[c] for c in item['text'])))
            factor = min(1.0, line['w'] / unit / max(.001, sum(r[2] for r in runs)))
            ops.append('0 g 0 G')
            for size, shift, length, data in runs:
                weight = '2 Tr 0.22 w' if line['strong'] else '0 Tr'
                ops.append(f'BT {key} {size:.4f} Tf {weight} {factor:.6f} 0 0 1 {x:.4f} {y+shift:.4f} Tm <{data}> Tj ET')
                x += length * factor
    if not ops:
        return False
    fonts[N(key)] = ref
    resources[N('/Font')] = fonts
    page[N('/Resources')] = resources
    original = page.raw_get('/Contents') if '/Contents' in page else None
    old = original.get_object() if original else None
    parts = list(old) if isinstance(old, ArrayObject) else [original] if original else []
    page[N('/Contents')] = ArrayObject([stream(writer, b'q\n'), *parts,
        stream(writer, ('\nQ\nq\n' + '\n'.join(ops) + '\nQ\n').encode('ascii'))])
    return True


def render(request):
    with Path(request['source']).open('rb') as src:
        data = src.read(128 * 1024**2 + 1)
    if len(data) > 128 * 1024**2 or hashlib.sha256(data).hexdigest() != request['sha256']:
        raise ValueError('文献原件已变更，请重新打开。')
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted or len(reader.pages) != request['count']:
        raise ValueError('无法核对论文页数或原件已加密。')
    plans = {p['page']: p for p in request['pages']}
    chars = {c for p in plans.values() for b in p['blocks'] for line in b['lines'] for run in line['runs'] for c in run['text']}
    writer = PdfWriter()
    font = make_font(writer, request['font'], chars)
    changed = 0
    for i, source in enumerate(reader.pages, 1):
        # Rebuild a static document. Do not copy catalog scripts, actions,
        # file attachments, interactive annotations or form controls.
        page = writer.add_page(source, excluded_keys=('/Annots', '/AA', '/OpenAction', '/AF', '/PresSteps'))
        if i in plans and overlay(writer, page, plans[i], font):
            changed += 1
    if not changed:
        raise ValueError('没有可排入中文版的译文。')
    with Path(request['output']).open('xb') as handle:
        writer.write(handle)
    return {'changed': changed}


if __name__ == '__main__':
    logging.disable(logging.WARNING)
    try:
        print(json.dumps({'ok': True, 'result': render(json.load(sys.stdin))}))
    except Exception:
        print(json.dumps({'ok': False, 'error': '未能导出中文 PDF。请核对原件、页码及已缓存的译文。'}))
        sys.exit(1)
