"""Versioned, read-only instrument/table adapters. No model or network access."""
import csv, io, hashlib, math
from pathlib import Path
import table_io

VERSION = 'table-adapter/1.0'
IMAGE_FORMATS = {'.dm4', '.tif', '.tiff', '.png'}
IMAGE_VERSION = 'microscopy-profile/1.0'
MAX_BYTES = 100 * 1024 * 1024

def current_version(file):
    if Path(file).suffix.lower() in IMAGE_FORMATS:
        return IMAGE_VERSION
    if Path(file).suffix.lower() in ('.nda','.ndax'):
        from neware_io import VERSION as adapter, READER_VERSION
        return adapter + '/NewareNDA-' + READER_VERSION
    return VERSION

def digest(file):
    h = hashlib.sha256()
    with open(file, 'rb') as stream:
        for block in iter(lambda: stream.read(1024*1024), b''): h.update(block)
    return h.hexdigest()

def image_profile(file):
    # Archive the original 2-D file; a bounded row profile supports table previews
    # without expanding millions of pixels into JSON dictionaries.
    import numpy as np
    file = Path(file)
    if file.stat().st_size > MAX_BYTES:
        raise ValueError('单文件上限为 100 MB')
    if file.suffix.lower() == '.dm4':
        from dm4 import read_dm4
        image, axes = read_dm4(file.read_bytes())
    else:
        from microscopy_tools import read_gray
        image, axes = read_gray(file), []
    height, width = image.shape
    fields = ['row_y_px', 'intensity_min', 'intensity_mean', 'intensity_max']
    values = zip(range(height), image.min(axis=1), image.mean(axis=1, dtype=np.float64), image.max(axis=1))
    rows = [dict(zip(fields, (y, float(low), float(mean), float(high)))) for y, low, mean, high in values]
    meta = {'kind':'microscopy', 'width_px':width, 'height_px':height, 'axes':axes,
            'dtype':str(image.dtype), 'warnings':[f'原始灰度图 {width} × {height} px 已保留。表格按像素行汇总强度，行号从 0 开始。']}
    return rows, fields, meta

def preview(file, sheet=None):
    file=Path(file)
    if file.suffix.lower() in IMAGE_FORMATS:
        rows, fields, meta = image_profile(file)
        return {'parser':IMAGE_VERSION,'sheets':[],'fields':fields,'rows':len(rows),'preview':rows[:8],
                'profile':table_io.profile(rows,fields),'instrument_metadata':meta,'warnings':meta['warnings']}
    if file.suffix.lower() in ('.nda','.ndax'):
        import neware_io
        return neware_io.preview(file)
    if file.stat().st_size>MAX_BYTES: raise ValueError('单文件上限为 100 MB')
    if file.suffix.lower()=='.xlsx':
        import openpyxl
        book=openpyxl.load_workbook(file,read_only=True,data_only=True)
        try:
            chosen=sheet or book.sheetnames[0]
            if chosen not in book.sheetnames: raise ValueError('工作表不存在')
            from workbook_io import ensure_dimensions
            ws=ensure_dimensions(book[chosen])
            return {'parser':VERSION,'sheets':[{'name':s.title,'rows':s.max_row,'columns':s.max_column} for s in book],
                    'sheet':chosen,'cells':[[str(v)[:300] if v is not None else None for v in row] for row in ws.iter_rows(min_row=1,max_row=min(ws.max_row or 20,20),max_col=min(ws.max_column or 20,30),values_only=True)],'bounded':True}
        finally: book.close()
    review=table_io.header_review(file)
    if review:
        rows,fields=read(file,header_mode=review['mode'])
        count=len(rows)+int(review['mode']=='labels')
        return {'headerReview':dict(review, records=count),'rows':len(rows),'fields':fields,'preview':rows[:3]}
    rows,fields=read(file,sheet=sheet)
    return {'parser':VERSION,'sheets':[],'fields':fields,'rows':len(rows),'preview':rows[:8],'profile':table_io.profile(rows,fields)}

def read(file,sheet=None,header_row=1,cell_range=None,header_mode='labels'):
    file=Path(file)
    if file.stat().st_size>MAX_BYTES: raise ValueError('单文件上限为 100 MB')
    if file.suffix.lower() in IMAGE_FORMATS: return image_profile(file)[:2]
    if not isinstance(header_row,int) or isinstance(header_row,bool) or not 1<=header_row<=1000: raise ValueError('表头行应为 1–1000 的整数')
    if header_mode in ('none','column_letters') and file.suffix.lower() in ('.csv','.tsv'):
        if sheet or cell_range or header_row!=1: raise ValueError('CSV/TSV 无表头读取不能同时指定工作表、跳行或区域')
        return table_io.read(file,headerless=True)[:2]
    if header_mode not in ('labels','column_letters'): raise ValueError('无效的表头方式')
    if header_mode=='column_letters':
        if file.suffix.lower()!='.xlsx' or not sheet or not cell_range:
            raise ValueError('用列字母作列名时，请选择 Excel 工作表和数据区域')
        from workbook_io import extract
        rows,fields,_=extract(file,{'sheet':sheet,'cell_range':cell_range,'header_mode':header_mode})
        return rows,fields
    if file.suffix.lower()!='.xlsx':
        if sheet or cell_range or header_row!=1: raise ValueError('工作表和区域选项仅适用于 Excel')
        if file.suffix.lower() in ('.nda','.ndax'): return table_io.read(file)[:2]
        if file.suffix.lower() not in ('.csv','.tsv','.txt','.dat'): raise ValueError('支持 CSV、TSV、XLSX、分隔文本、NDA、NDAX、DM4 和单帧灰度 TIFF、PNG')
        if file.suffix.lower() in ('.csv','.tsv'): return table_io.read(file)[:2]
        raw=file.read_bytes();text=raw.decode('utf-16' if raw.startswith((b'\xff\xfe',b'\xfe\xff')) else 'utf-8-sig')
        try: dialect=csv.Sniffer().sniff(text[:8000],delimiters=',\t;')
        except csv.Error: raise ValueError('无法确认文本分隔符，未猜测列结构')
        reader=csv.DictReader(io.StringIO(text),dialect=dialect);fields=reader.fieldnames or [];rows=[]
        for row in reader:
            if None in row or any(v is None for v in row.values()): raise ValueError('文本列数不一致')
            if len(rows)>=200000: raise ValueError('表格超过 20 万行')
            if any(not table_io.absent(v) for v in row.values()): rows.append(row)
    else:
        import openpyxl
        from openpyxl.utils.cell import range_boundaries
        book=openpyxl.load_workbook(file,read_only=True,data_only=True)
        try:
            chosen=sheet or book.sheetnames[0]
            if chosen not in book.sheetnames: raise ValueError('工作表不存在')
            from workbook_io import ensure_dimensions
            ws=ensure_dimensions(book[chosen]);start_col,start_row,end_col,end_row=1,header_row,ws.max_column,ws.max_row
            if cell_range:
                try:start_col,start_row,end_col,end_row=range_boundaries(cell_range)
                except Exception:raise ValueError('区域须为 A1:J50 格式')
                if not all(isinstance(x,int) and x>0 for x in (start_col,start_row,end_col,end_row)):raise ValueError('必须指定有限行列区域')
            if start_col>end_col or start_row>=end_row or end_col>(ws.max_column or 0) or end_row>(ws.max_row or 0):raise ValueError('区域顺序无效、没有数据行或超出工作表范围')
            if end_col-start_col+1>200 or end_row-start_row>200000:raise ValueError('选区超过 200 列或 20 万行')
            values=ws.iter_rows(min_row=start_row,max_row=end_row,min_col=start_col,max_col=end_col,values_only=True)
            header=list(next(values,()))
            while header and header[-1] is None:header.pop()
            fields=[str(v).strip() if v is not None else '' for v in header];rows=[]
            for v in values:
                if not any(x is not None for x in v):continue
                if any(x is not None for x in v[len(fields):]):raise ValueError('存在无表头的数据列，请选择明确区域')
                rows.append(dict(zip(fields,['' if x is None else str(x) for x in v[:len(fields)]])))
        finally:book.close()
    if not fields or len(fields)>200 or any(not f.strip() for f in fields) or len(set(fields))!=len(fields):raise ValueError('表头为空或重复；请选择正确工作表、表头行和区域')
    if not rows:raise ValueError('没有数据行')
    return rows,fields

def parse(file,options=None):
    options=options or {};allowed={'sheet','header_row','cell_range','header_mode'}
    if set(options)-allowed:raise ValueError('未知解析选项')
    instrument_meta=None
    if Path(file).suffix.lower() in IMAGE_FORMATS:
        if options.get('sheet') or options.get('cell_range') or options.get('header_row',1)!=1 or options.get('header_mode','labels')!='labels':
            raise ValueError('灰度图像不适用 Excel 选区')
        rows,fields,instrument_meta=image_profile(file)
    elif Path(file).suffix.lower() in ('.nda','.ndax'):
        if any(options.get(k) for k in ('sheet','cell_range')) or options.get('header_row',1)!=1 or options.get('header_mode','labels')!='labels':raise ValueError('新威文件不适用 Excel 选区')
        import neware_io
        rows,fields,instrument_meta=neware_io.read(file)
    else:rows,fields=read(file,**options)
    columns=table_io.profile(rows,fields)
    group=next((f for f in fields if f.lower() in ('cell_id','sample_id','sample','样品编号','电池编号')),None)
    groups=list(dict.fromkeys(r.get(group,'') for r in rows)) if group else ['']
    units={}
    for f in fields:
        lower=f.lower()
        for suffix,unit in [('_cm','cm'),('(cm)','cm'),('_mm','mm'),('_nm','nm'),('(nm)','nm'),('_hz','Hz'),('(hz)','Hz'),('_degree','degree'),('(degree)','degree'),('mah_g','mAh/g'),('mah/g','mAh/g'),('mah','mAh'),('(mv)','mV'),('_mv','mV'),('(v)','V'),('_v','V'),('(ma)','mA'),('_ma','mA'),('(a)','A'),('_a','A'),('(s)','s'),('_s','s'),('(mm)','mm'),('_mm','mm'),('(mg)','mg'),('_mg','mg'),('(g)','g'),('_g','g')]:
            if lower.endswith(suffix):units[f]=unit;break
        if lower in ('cycle_index','cycle','cycle number','循环序号'):units[f]='cycle'
    if 'row_y_px' in fields and instrument_meta and instrument_meta.get('kind')=='microscopy':
        units['row_y_px']='px'
    return {'rows':rows,'fields':fields,'columns':columns,'group_column':group,'groups':groups,'units':units,
            'parser':current_version(file),'options':options,'instrument_metadata':instrument_meta,
            'warnings':instrument_meta['warnings'] if instrument_meta else ['仅使用原始字段与明确单位；未推断质量、倍率、实验配方或独立重复。']}
