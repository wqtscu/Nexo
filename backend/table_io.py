"""Local table ingestion and profiling. No model call, plotting imports or inferred units."""
import csv
import hashlib
import io
from itertools import islice
import json
import math
import statistics
from pathlib import Path

TYPES = ['line', 'scatter', 'bar', 'box', 'violin', 'histogram', 'heatmap', 'correlation', 'ecdf', 'strip', 'raincloud', 'forest']
MISSING = {'', 'na', 'n/a', 'nan', 'null', 'none'}

def absent(value):
    return value is None or str(value).strip().lower() in MISSING

def number(value):
    if absent(value):
        return None
    try:
        v = float(value)
    except (ValueError, TypeError):
        return None
    return v if math.isfinite(v) else None

def sha(file):
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()

def text_encoding(prefix):
    return 'utf-16' if prefix.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'

def table_delimiter(text, suffix):
    preferred = '\t' if suffix == '.tsv' else ','

    def consistent(delimiter):
        reader = csv.reader(io.StringIO(text, newline=''), delimiter=delimiter)
        rows = [row for row in islice(reader, 32) if any(cell.strip() for cell in row)]
        if len(rows) < 2:
            return False
        header = rows[0]
        return (len(header) > 1 and all(cell.strip() for cell in header)
                and all(len(row) == len(header) for row in rows[1:]))

    # Explicit TSV and ordinary CSV stay authoritative. Recognize alternate
    # instrument exports only if the header and records prove one delimiter.
    if suffix != '.csv' or consistent(preferred):
        return preferred
    alternatives = [delim for delim in (';', '\t') if consistent(delim)]
    return alternatives[0] if len(alternatives) == 1 else preferred

def header_review(file, *, include_preview=False, columns_only=False, scientific=False):
    """Infer a conservative default from records, never from filename or subject."""
    file = Path(file)
    if file.suffix.lower() not in ('.csv', '.tsv'):
        return None
    if columns_only and file.stat().st_size > (32 if scientific else 16) * 1024 ** 2:
        return None
    if file.stat().st_size > 100 * 1024 * 1024:
        raise ValueError('数据文件超过 100 MB，请拆分后导入')
    raw = file.read_bytes()
    text = raw.decode(text_encoding(raw))
    delim = table_delimiter(text, file.suffix.lower())
    reader = csv.reader(io.StringIO(text, newline=''), delimiter=delim)
    sample = list(islice((r for r in reader if any(v.strip() for v in r)), 33))
    if not sample:
        raise ValueError('没有可读取的数据行')
    first, rest = sample[0], sample[1:]
    if len(first)>200 or any(len(r)!=len(first) for r in rest):
        raise ValueError('列数不一致或超过 200 列，请检查分隔符')
    # A column that becomes numeric only after row one is evidence for labels.
    # Numeric labels are inherently ambiguous. Preserve the row and offer both parses.
    comparable = transitions = 0
    for i, v in enumerate(first):
        vals = [r[i] for r in rest if not absent(r[i])]
        if vals and all(number(x) is not None for x in vals):
            if number(v) is not None: comparable += 1
            elif not absent(v): transitions += 1
    legal = len(first)==len(set(first)) and all(v.strip() for v in first)
    mode = 'labels' if rest and legal and transitions and not comparable else 'none'
    review = {'mode':mode, 'first':[x[:80] for x in first[:10]], 'width':len(first),
            'canLabel':bool(legal and rest), 'sha256':hashlib.sha256(raw).hexdigest(),
            'reason':'首行与后续行类型不同，建议作为列名' if mode=='labels' else
                     '首行含可用数值，默认计入数据。若为数字列名，请改选有表头' if comparable else
                     '无法确认首行为列名，默认保留首行'}
    if columns_only:
        if len(first) > (200 if scientific else 100) or len(raw) > (32 if scientific else 16) * 1024 ** 2:
            return None
        result = {'mode': mode, 'columns': first, 'sha256': review['sha256']}
        if scientific:
            # A hint for plan selection only. Never send sample records or
            # assume that an integer column must be a pre-binned category.
            codes = []
            for i, label in enumerate(first):
                seen = {number(r[i]) for r in rest if not absent(r[i])}
                if (1 < len(seen) <= 12 and all(x is not None and x.is_integer()
                                                and 0 <= x < 32 for x in seen)):
                    codes.append(label)
            if codes:
                result['possibleCodes'] = codes
        return result
    if not include_preview:
        return review
    # Use the same parsed records as the header decision. Never drop row one.
    cells = [row[:12] for row in sample[:12]]
    return {'headerReview': review, 'delimiter': delim,
            'cells': [[value[:120] for value in row] for row in cells],
            'truncated': len(sample)>12 or len(first)>12 or any(len(v)>120 for row in cells for v in row)}

def numeric_summary(values):
    """Deterministic descriptive statistics only; undefined SD stays null."""
    values = [float(value) for value in values]
    if any(not math.isfinite(value) for value in values):
        raise ValueError('描述统计只接受有限数值')
    n = len(values)
    if not n:
        return {'n': 0, 'min': None, 'max': None, 'mean': None, 'median': None, 'sd': None}
    scale = max(abs(min(values)), abs(max(values))) or 1.0
    scaled = [value / scale for value in values]
    def finite(value):
        value *= scale
        return value if math.isfinite(value) else None
    # Keep median order statistics in original units: scaling every value by
    # an unrelated large extreme can underflow a representable small median.
    ordered = sorted(values)
    middle = n // 2
    if n % 2:
        median = ordered[middle]
    else:
        left, right = ordered[middle - 1:middle + 1]
        total = left + right
        # Sum first preserves positive subnormals; halve first only when the
        # same-sign sum overflows. Opposite-sign finite endpoints cannot overflow.
        median = total / 2 if math.isfinite(total) else left / 2 + right / 2
    # Original-value fmean retains tiny residuals after large-value cancellation.
    # Its internal sum can overflow even when the average is representable.
    try:
        mean = statistics.fmean(values)
    except OverflowError:
        mean = finite(statistics.fmean(scaled))
    if mean is not None and not math.isfinite(mean):
        mean = None
    return {'n': n, 'min': min(values), 'max': max(values),
            'mean': mean, 'median': median,
            'sd': finite(statistics.stdev(scaled)) if n > 1 else None}

def describe_columns(rows, fields, limit=8):
    """A pre-plot dataset summary, explicitly per-column rather than complete-case."""
    columns = profile(rows, fields)
    numeric = [column for column in columns if column['numeric']]
    return {'method': 'dataset_descriptive_summary', 'scope': 'dataset',
            'data_scope': 'per-column available values; counts can differ between fields and cannot identify curves, independent samples, or replicates',
            'n_scope': 'available_numeric_values_per_column',
            'input_rows': len(rows), 'numeric_field_count': len(numeric),
            'fields_truncated': len(numeric) > limit, 'sd_ddof': 1,
            'fields': [{'column': column['name'], 'role': 'source_column', 'missing': column['missing'],
                        **numeric_summary([row[column['name']] for row in rows if not absent(row.get(column['name']))])}
                       for column in numeric[:limit]],
            'non_numeric_field_count': len(columns)-len(numeric),
            'inference_performed': False, 'fit_performed': False}

def read(file, sheet=None, *, headerless=False, source_lines=None):
    file = Path(file)
    if file.suffix.lower() in ('.nda', '.ndax'):
        if sheet: raise ValueError('新威原始文件没有 Excel 工作表')
        import neware_io
        rows, fields, _ = neware_io.read(file)
        return rows, fields, []
    sheets = []
    if file.stat().st_size > 100 * 1024 * 1024:
        raise ValueError('数据文件超过 100 MB，请拆分后导入')
    if file.suffix.lower() == '.xlsx':
        import openpyxl
        book = openpyxl.load_workbook(file, read_only=True, data_only=True)
        try:
            sheets = book.sheetnames
            sheet = sheet or sheets[0]
            if sheet not in sheets:
                raise ValueError('工作表不存在')
            iterator = book[sheet].iter_rows(values_only=True)
            header = list(next(iterator, ()))
            while header and header[-1] is None:
                header.pop()
            fields = [str(x).strip() if x is not None else '' for x in header]
            rows = []
            for values in iterator:
                if not any(x is not None for x in values):
                    continue
                if any(x is not None for x in values[len(fields):]):
                    raise ValueError('工作表存在没有表头的数据列')
                rows.append(dict(zip(fields, ['' if v is None else str(v) for v in values[:len(fields)]])))
                if len(rows) > 200000:
                    raise ValueError('当前本地表格上限为 20 万行，请拆分后导入')
        finally:
            book.close()
    else:
        raw = file.read_bytes()
        text = raw.decode(text_encoding(raw))
        delimiter = table_delimiter(text, file.suffix.lower())
        reader = csv.reader(io.StringIO(text, newline=''), delimiter=delimiter)
        fields, rows = [], []
        end_line=0
        for values in reader:
            # csv.reader.line_num is the last physical line of a quoted record.
            first_line,end_line=end_line+1,reader.line_num
            if not values or not any(v.strip() for v in values):
                continue
            if not fields:
                fields = [f'column_{i+1}' for i in range(len(values))] if headerless else values
                if not headerless:
                    continue
            if len(values) != len(fields):
                raise ValueError('表格列数不一致，请检查分隔符与表头')
            if all(absent(v) for v in values):
                continue
            if source_lines is not None:
                source_lines.append(first_line)
            rows.append(dict(zip(fields, values)))
            if len(rows) > 200000:
                raise ValueError('当前本地表格上限为 20 万行，请拆分后导入')
    if not fields or any(not str(f).strip() for f in fields) or len(set(fields)) != len(fields):
        raise ValueError('表头为空或重复，请先整理列名')
    if len(fields) > 200:
        raise ValueError('当前表格上限为 200 列，请保留需要分析的字段')
    if not rows:
        raise ValueError('没有可读取的数据行')
    return rows, fields, sheets

def profile(rows, fields):
    result = []
    for field in fields:
        values = [r.get(field, '') for r in rows]
        present = [v for v in values if not absent(v)]
        numeric = bool(present) and all(number(v) is not None for v in present)
        categories = list(dict.fromkeys(str(v) for v in present)) if not numeric else []
        result.append({'name': field, 'type': 'number' if numeric else 'text', 'numeric': numeric,
                       'missing': len(rows)-len(present), 'valid': len(present),
                       'categories': [v[:80] for v in categories[:12]],
                       'category_count': len(categories) if not numeric else None})
    return result

def preview(req):
    lookup = req.get('lookup')
    if lookup is not None:
        rows, fields, _ = read(req['path'], req.get('sheet'))
        result = selected_cells(rows, fields, lookup, req.get('offset', 0), req.get('limit', 50))
        if req.get('lookup_mean'):
            selection = result['selection']
            if selection['mode'] != 'data_row' or len(result['fields']) != 1 or result['nextOffset'] is not None:
                raise ValueError('平均值需要完整读取所选数据行的同一列')
            field = result['fields'][0]
            values = [number(row[field]) for row in result['preview']]
            invalid = [row for row, value in zip(result['dataRowNumbers'], values) if value is None]
            mean = None if invalid or selection['missing'] else numeric_summary(values)['mean']
            result['selectedMean'] = {'value': mean, 'invalidRows': invalid}
        return result
    if Path(req['path']).suffix.lower() in ('.nda', '.ndax'):
        import neware_io
        return neware_io.preview(req['path'])
    review = header_review(req['path']) if req.get('detect_header') else None
    rows, fields, sheets = read(req['path'], req.get('sheet'), headerless=bool(review and review['mode']=='none'))
    offset = max(0, min(int(req.get('offset', 0)), len(rows)))
    limit = max(1, min(100, int(req.get('limit', 50))))
    return {'fields': fields, 'rows': len(rows), 'preview': rows[offset:offset+limit],
            'offset': offset, 'limit': limit, 'sheets': sheets, **({'headerReview':review} if review else {}),
            'sheet': req.get('sheet') or (sheets[0] if sheets else None),
            'profile': {'columns': profile(rows, fields)}}

def selected_cells(rows, fields, lookup, offset, limit):
    columns = lookup.get('columns')
    row_numbers = lookup.get('rowNumbers')
    match = lookup.get('match')
    if columns is None:
        raise ValueError('请明确要读取的列，只发送相关原始单元格')
    columns = list(dict.fromkeys(columns))
    if not columns or len(columns) > 12 or any(column not in fields for column in columns):
        raise ValueError('所选列无效。请使用实际列名：' + '、'.join(fields[:40]))
    offset = max(0, int(offset))
    limit = max(1, min(50, int(limit)))
    missing = []
    selection = {'mode': 'page'}
    if row_numbers is not None:
        if match is not None or offset or not 1 <= len(row_numbers) <= 25:
            raise ValueError('按数据行读取时不能同时按字段匹配或翻页')
        positions = list(dict.fromkeys(row_numbers))
        missing = [index for index in positions if not 1 <= index <= len(rows)]
        indices = [index for index in positions if 1 <= index <= len(rows)]
        selection = {'mode': 'data_row', 'requested': positions}
    elif match is not None:
        field, values = match['column'], match['values']
        if field not in fields or not 1 <= len(values) <= 25:
            raise ValueError('匹配字段或值无效。请使用实际列名：' + '、'.join(fields[:40]))
        if field not in columns:
            columns.insert(0, field)
        tokens = {str(value) for value in values}
        found = set()
        indices = []
        for index, row in enumerate(rows, start=1):
            cell = row.get(field)
            if cell is not None and str(cell) in tokens:
                found.add(str(cell))
                indices.append(index)
        missing = [value for value in values if str(value) not in found]
        selection = {'mode': 'column_value', 'column': field, 'requested': values}
    else:
        indices = range(1, len(rows) + 1)
    shown = indices[offset:offset+limit]
    return {'fields': columns, 'rows': len(rows), 'matchedRows': len(indices), 'offset': offset,
            'preview': [{column: rows[index-1].get(column) for column in columns} for index in shown],
            'dataRowNumbers': list(shown), 'selection': {**selection, 'missing': missing},
            'nextOffset': offset+len(shown) if offset+len(shown) < len(indices) else None}

def is_table(file, metadata=None):
    mp = Path(metadata) if metadata else Path(file).with_suffix('.metadata.json')
    if not mp.exists():
        return True
    return json.loads(mp.read_text()) .get('kind') == 'table'

def original_rows(meta):
    """Resolve a 1-based data record to its starting line in a delimited original.
    An archived database source is authoritative over its normalized canvas copy.
    Never map workbook matrices, derived samples or legacy data without anchors.
    """
    from bisect import bisect_right
    origin=meta.get('databaseSource') or {}
    layout=meta.get('extraction') or {}
    name=origin.get('name') if origin else meta.get('original_filename')
    if Path(str(name)).suffix.lower() not in ('.csv','.tsv'):return None
    first=origin.get('firstDataRow') if origin else layout.get('first_data_row')
    jumps=(origin.get('rowBreaks') if origin else layout.get('row_breaks')) or []
    if type(first) is not int or first<1:return None
    anchors=[(1,first)]
    for i,line in jumps:
        prev,n=anchors[-1]
        if type(i) is not int or type(line) is not int or i<=prev or line<n+i-prev:
            raise ValueError('原始文件行号映射不一致，请重新导入后再绘图')
        anchors.append((i,line))
    def locate(i):
        if type(i) is not int or i<1:raise ValueError('输入记录号无效')
        j,line=anchors[bisect_right(anchors,(i,float('inf')))-1]
        return line+i-j
    return locate


def inspect(file, metadata=None, data=None):
    file = Path(file)
    mp = Path(metadata) if metadata else file.with_suffix('.metadata.json')
    rows, fields = data if data is not None else read(file)[:2]
    meta = json.loads(mp.read_text()) if mp.exists() else {'id': file.stem, 'kind': 'table', 'title': file.stem, 'source_url': '', 'license': 'User supplied; not specified'}
    columns = profile(rows, fields)
    numeric = [c['name'] for c in columns if c['numeric']]
    return {'path': str(file), 'metadata': str(mp), 'title': meta.get('title', file.stem),
            'rows': len(rows), 'fields': fields, 'meta': meta, 'sha256': sha(file),
            'metadata_sha256': sha(mp) if mp.exists() else None,
            'context': {'kind': 'table', 'source_layout': {k:v for k,v in (meta.get('extraction') or {}).items() if k in ('header_mode','header_decision','source_columns','first_data_row','cell_range','sheet','row_breaks')},
                        'columns': columns, 'fields': fields, 'row_count': len(rows),
                        'capabilities': TYPES if numeric else [], 'numeric_columns': numeric,
                        'has_verified_mass': False, 'has_rate_definition': False},
            'quality': {'missing_cells': sum(c['missing'] for c in columns), 'columns': len(fields), 'numeric_columns': len(numeric)}}

def import_table(req):
    if Path(req['path']).suffix.lower() in ('.nda', '.ndax'):
        if any(req.get(k) for k in ('sheet', 'cell_range')) or req.get('header_row', 1) not in (None, 1) or req.get('layout', 'table') not in (None, 'table'):
            raise ValueError('新威文件由内置解析器读取，不适用 Excel 选区')
        import neware_io
        return neware_io.import_data(req)
    target = Path(req['target'])
    target.mkdir(parents=True, exist_ok=False)
    import shutil
    original=target/('original'+Path(req['path']).suffix.lower())
    shutil.copyfile(req['path'],original)
    # Project-record extraction retains deterministic instrument metadata.
    source_meta=Path(req['path']).with_suffix('.metadata.json')
    if source_meta.is_file():
        meta=json.loads(source_meta.read_text())
        if meta.get('neware',{}).get('adapter')=='neware-adapter/1.0':
            import neware_io, plot_engine
            rows,meta,fields=plot_engine.load_data(original,source_meta)
            file=target/'data.csv';shutil.copyfile(original,file)
            meta.pop('original_file',None)
            meta['normalized_snapshot_file']=original.name
            meta['normalized_snapshot_sha256']=sha(original)
            file.with_suffix('.metadata.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2))
            return neware_io.inspect(file,rows,fields,meta)
    options={k:req[k] for k in ('sheet','header_row','cell_range','layout','header_mode') if k in req}
    if original.suffix=='.xlsx':
        import workbook_io
        rows,fields,extraction=workbook_io.extract(original,options)
    else:
        review = None if options.get('header_mode') else header_review(original)
        mode = options.get('header_mode') or (review or {}).get('mode','labels')
        if (mode not in ('labels','none','column_letters') or options.get('sheet') or options.get('cell_range')
                or options.get('header_row') not in (None,1) or options.get('layout') not in (None,'table')):
            raise ValueError('CSV/TSV 请使用 headerMode=none 或 labels，不接受工作表、矩阵、跳行或 Excel 区域')
        no_header = mode in ('none', 'column_letters')
        lines = []
        rows,fields,_=read(original,headerless=no_header,source_lines=lines)
        extraction={'layout':'table','header_mode':'none' if no_header else 'labels',
                    'source_columns':{f:i+1 for i,f in enumerate(fields)},'first_data_row':lines[0] if lines else 1}
        if review: extraction['header_decision'] = review['reason']
        # Store discontinuities only. Preserve the original file alongside the normalized CSV.
        jumps = [[i+1,n] for i,n in enumerate(lines) if i and n != lines[i-1]+1]
        if jumps: extraction['row_breaks']=jumps
    file = target/'data.csv'
    with file.open('w', newline='', encoding='utf-8') as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    meta = {'id': target.name, 'kind': 'table', 'title': Path(req['path']).name + (' · '+req['sheet'] if req.get('sheet') else ''),
            'source_url': '', 'license': 'User supplied; not specified', 'creator': 'User supplied',
            'original_filename': Path(req['path']).name, 'original_sha256': sha(original), 'original_file':original.name, 'extraction':extraction,
            'sheet': req.get('sheet'), 'transformations': ['Preserve source rows; add one-based positional labels to the normalized CSV only'] if extraction.get('header_mode')=='none' else ['Read selected sheet as cached values; normalize to UTF-8 CSV; preserve measurements without unit conversion', 'Use original Excel column letters as identifiers; source header text remains in workbook' if options.get('header_mode')=='column_letters' else 'Preserve source column labels'],
            'warnings': ['来源与许可未提供；单位仅使用原始表头，不推测实验条件。']}
    file.with_suffix('.metadata.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2))
    return inspect(file, data=(rows,fields))
