"""Bounded, explicit Excel extraction for agents. Never execute formulas or infer units."""
from pathlib import Path
import math
from itertools import chain
import openpyxl
from openpyxl.utils.cell import range_boundaries, get_column_letter

def ensure_dimensions(ws):
    # Some publisher workbooks declare A1 even when the XML contains a full table.
    # Recount only the selected sheet; never materialize the entire workbook.
    if ws.max_row == 1 and ws.max_column == 1:
        ws.reset_dimensions()
        ws.calculate_dimension(force=True)
    return ws

def bounds(ws, region=None, header_row=1):
    if not isinstance(header_row,int) or isinstance(header_row,bool) or header_row<1:raise ValueError('header_row must be a positive integer')
    if region:
        try:a,b,c,d=range_boundaries(region)
        except Exception:raise ValueError('Use an explicit cell range such as A2:D200')
        if not all(isinstance(n,int) for n in (a,b,c,d)):raise ValueError('Cell range must include row and column boundaries')
    else:a,b,c,d=1,header_row,ws.max_column,ws.max_row
    if min(a,b)<1 or c<a or d<b or c>ws.max_column or d>ws.max_row or c-a+1>200 or d-b+1>200001:raise ValueError('Invalid/out-of-bounds Excel selection, maximum 200 columns and 200000 data rows')
    return a,b,c,d

def book(path):
    path=Path(path)
    if path.suffix.lower()!='.xlsx' or path.stat().st_size>100*1024*1024:raise ValueError('Expected an XLSX file up to 100 MB')
    return openpyxl.load_workbook(path,read_only=True,data_only=True)


def memory_signature(sheet, left, top, right, mode):
    """Identify the format from headers and cell types without saving measurements."""
    import hashlib
    import json

    start = max(1, top - 12)
    end = min(sheet.max_row, top + (8 if mode == 'column_letters' else 9))
    rows = list(sheet.iter_rows(min_row=start, max_row=end, min_col=left, max_col=right, values_only=True))
    count = top - start + (mode != 'column_letters')
    headers = [[v.strip() if isinstance(v, str) else None for v in row] for row in rows[:count]]
    if not any(value for row in headers for value in row):
        raise ValueError('缺少能区分数据结构的表头')
    def cell_type(value):
        if type(value) in (int,float):return 'number'
        if isinstance(value, str):return 'text'
        if isinstance(value, bool):return 'boolean'
        return type(value).__name__
    types = [sorted({cell_type(row[col]) for row in rows[count:] if row[col] is not None})
             for col in range(right - left + 1)]
    signature = [1, sheet.title, left, top, right, mode, headers, types]
    return hashlib.sha256(json.dumps(signature, ensure_ascii=False).encode()).hexdigest()


def last_data_row(sheet, left, top, right):
    if sheet.max_row - top > 200000:
        raise ValueError('工作表超过可复用的行数上限')
    rows = sheet.iter_rows(min_row=top,max_row=sheet.max_row,min_col=left,max_col=right,values_only=True)
    return max((number for number,row in enumerate(rows,top) if any(v is not None for v in row)), default=top)


def memory_rules(req):
    workbook = book(req['path'])
    try:
        if req.get('extraction'):
            info = req['extraction']
            sheet = ensure_dimensions(workbook[info['sheet']])
            left,top,right,bottom = bounds(sheet, info.get('cell_range'), info.get('header_row') or 1)
            mode = info.get('header_mode') or 'labels'
            labels = next(sheet.iter_rows(min_row=max(1,top-1),max_row=max(1,top-1),
                          min_col=left,max_col=right,values_only=True),())
            return {'sheet':sheet.title,'left':left,'top':top,'right':right,'bottom':bottom,
                    'layout':info['layout'],'mode':mode,'fingerprint':memory_signature(sheet,left,top,right,mode),
                    'series_headers':[v[:120] if isinstance(v,str) else None for v in labels],
                    'to_end':bottom >= last_data_row(sheet,left,top,right)}

        matches = []
        for item in req.get('rules',[])[:48]:
            if item['sheet'] not in workbook.sheetnames:
                continue
            sheet = ensure_dimensions(workbook[item['sheet']])
            left,top,right,mode = (item[key] for key in ('left','top','right','mode'))
            if not 1 <= left <= right <= sheet.max_column or top > sheet.max_row:
                continue
            try:
                if memory_signature(sheet,left,top,right,mode) != item['fingerprint']:
                    continue
                bottom = last_data_row(sheet,left,top,right) if item['to_end'] else item['bottom']
                region = f'{get_column_letter(left)}{top}:{get_column_letter(right)}{bottom}'
                bounds(sheet,region)
                matches.append({'id':item['id'],'sheet':sheet.title,'cell_range':region,
                                'layout':item['layout'],'header_mode':mode})
            except ValueError:
                continue
        return {'sheets':workbook.sheetnames,'matches':matches}
    finally:
        workbook.close()

def column_context(req):
    import hashlib
    from pathlib import Path
    from openpyxl.utils.cell import column_index_from_string
    source=Path(req['path'])
    if hashlib.sha256(source.read_bytes()).hexdigest()!=req.get('sha256'):raise ValueError('原始工作簿校验失败，不能沿用列含义')
    columns=req.get('columns',[]);start=req.get('data_start_row',1)
    if not isinstance(start,int) or start<1 or start>200001 or not 1<=len(columns)<=200:raise ValueError('工作表列范围无效')
    w=book(source)
    try:
        sheet=ensure_dimensions(w[req['sheet']]);top=max(1,start-3)
        rows=list(sheet.iter_rows(min_row=top,max_row=max(1,start-1),values_only=True)) if start>1 else []
        return {'sheet':sheet.title,'header_rows':list(range(top,start)),
                'columns':[{'column':c,'headers':[str(row[column_index_from_string(c)-1])[:200] if column_index_from_string(c)<=len(row) and row[column_index_from_string(c)-1] is not None else None for row in rows]} for c in columns],
                'rule':'Original header text, not inferred meanings. Keep measured and Fit column pairs separate; a fitted pair is not an independent sample. Unknown axis quantities and units remain unknown.'}
    finally:w.close()

def chart_sources(req):
    """Return structural evidence only. Never use a raster as quantitative data."""
    from PIL import Image
    import hashlib
    from collections import Counter
    visuals=[]
    for ref in req['visual_profiles'][:8]:
        p=Path(ref['path'])
        if p.stat().st_size>12*1024*1024 or hashlib.sha256(p.read_bytes()).hexdigest()!=ref['sha256']:
            raise ValueError('参考图片副本已变化')
        with Image.open(p) as im:
            if im.width*im.height>50_000_000:
                raise ValueError('参考图片像素数量超出限制')
            # Sample original colours rather than antialiased boundaries.
            rgb=im.convert('RGB')
            thumb=rgb.resize((min(690,im.width),min(620,im.height)),Image.Resampling.NEAREST)
            counts=Counter(v for v in thumb.getdata() if max(v)-min(v)>38)
            hues=[]
            for c,n in counts.most_common(48):
                if n<10 or any(sum(abs(a-b) for a,b in zip(c,d))<68 for d in hues):continue
                hues.append(c)
            visuals.append({'id':ref['id'],'ratio':im.width/im.height,'colors':hues[:10]})
    w=book(req['path'])
    try:
        sheets=[]
        remaining=1500000
        for s in w.worksheets[:16]:
            s=ensure_dimensions(s)
            if not s.max_row or not s.max_column or s.max_row>100000 or s.max_column>80 or s.max_row*s.max_column>remaining:
                sheets.append({'name':s.title,'issue':'工作表超出自动匹配范围'});continue
            remaining-=s.max_row*s.max_column
            rows=[];last=width=start=0
            for r,row in enumerate(s.iter_rows(values_only=True),1):
                if r<=12:rows.append([str(c)[:90] if isinstance(c,str) else '' for c in row])
                nums=[i+1 for i,v in enumerate(row) if type(v) in (float,int) and math.isfinite(v)]
                if len(nums)>=2:
                    if not start:start=r
                    last=r;width=max(width,max(nums))
            sheets.append({'name':s.title,'start':start,'end':last,'width':width,'headers':rows[:max(0,start-1)]})
        return {'profiles':visuals,'sheets':sheets,'truncated':len(w.worksheets)>16}
    finally:w.close()

def preview(req):
    if req.get('visual_profiles'):return chart_sources(req)
    w=book(req['path'])
    try:
        sheets=[{'name':s.title,'rows':s.max_row,'columns':s.max_column} for s in w.worksheets]
        if req.get('sheet_names_only'):
            return {'sheets': sheets}
        import workbook_images
        visuals=workbook_images.inventory(req['path'])
        name=req.get('sheet')
        if not name:return {**visuals,'sheets':sheets,'hint':'Choose the requested sheet, then inspect cells before selecting a header or matrix range. No sheet is silently selected.'}
        if name not in w.sheetnames:raise ValueError('Requested worksheet not found')
        s=ensure_dimensions(w[name]);a,b,c,d=bounds(s,req.get('cell_range'))
        sheets=[{'name':q.title,'rows':q.max_row,'columns':q.max_column} for q in w.worksheets]
        # Preview a bounded rectangle, not a guessed table. Null cells stay null.
        c=min(c,a+11);d=min(d,b+11)
        return {**visuals,'sheets':sheets,'sheet':name,'start_row':b,'start_column':a,'end_row':d,'end_column':c,'column_letters':[get_column_letter(i) for i in range(a,c+1)],'row_numbers':list(range(b,d+1)),'cells':[[v[:500] if isinstance(v,str) else v.isoformat() if hasattr(v,'isoformat') else v for v in row] for row in s.iter_rows(min_row=b,max_row=d,min_col=a,max_col=c,values_only=True)],'matrix_hint':'A matrix range includes the row-label column and the header row, including its empty top-left corner. Do not start at the first numeric or column-label cell.'}
    finally:w.close()

def extract(path,options):
    w=book(path)
    try:
        name=options.get('sheet')
        if not name:
            if len(w.sheetnames)>1:raise ValueError('Multiple worksheets: inspect_file and explicitly choose sheet before importing')
            name=w.sheetnames[0]
        if name not in w.sheetnames:raise ValueError('Requested worksheet not found')
        s=ensure_dimensions(w[name]);a,b,c,d=bounds(s,options.get('cell_range'),options.get('header_row',1));iterator=s.iter_rows(min_row=b,max_row=d,min_col=a,max_col=c,values_only=True)
        header=list(next(iterator,[]));layout=options.get('layout') or 'table'
        header_mode=options.get('header_mode') or 'labels'
        if header_mode not in ('labels','column_letters'):raise ValueError('Unsupported header mode')
        if header_mode=='column_letters' and (layout!='table' or not options.get('cell_range')):raise ValueError('column_letters requires table layout and an explicit data-only cell_range')
        if layout=='matrix':
            if (c-a)*(d-b)>200000:raise ValueError('Matrix extraction is limited to 200000 cells; choose a smaller region')
            labels=[str(v).strip() if v is not None else '' for v in header[1:]]
            if not labels or any(not v for v in labels) or len(set(labels))!=len(labels):raise ValueError('Matrix column labels must be nonempty and unique; select only one matrix')
            rows=[];rowlabels=set()
            for number,row in enumerate(iterator,b+1):
                if not any(v is not None for v in row):continue
                label=str(row[0]).strip() if row[0] is not None else ''
                if not label or label in rowlabels:raise ValueError(f'Matrix row label at {get_column_letter(a)}{number} is empty or duplicate. Include the actual row-label column and the header row in cellRange, including a blank top-left corner; inspect_file before retrying.')
                rowlabels.add(label)
                for col,value in zip(labels,row[1:]):
                    if value is not None:
                        try:
                            if isinstance(value,bool) or not math.isfinite(float(value)):raise ValueError()
                        except (ValueError,TypeError):raise ValueError('Matrix contains non-numeric values; inspect the region before importing')
                    rows.append({'column':col,'row':label,'value':'' if value is None else str(value)})
            if not rows:raise ValueError('No matrix data rows in selected region')
            return rows,['column','row','value'],{'sheet':name,'cell_range':options.get('cell_range'),'header_row':b,'layout':'matrix','missing':'preserved as blank','row_order':list(dict.fromkeys(r['row'] for r in rows)),'column_order':labels}
        if layout!='table':raise ValueError('Unsupported extraction layout')
        if header_mode=='column_letters':
            iterator=chain([header],iterator)
            fields=[get_column_letter(i) for i in range(a,c+1)]
        else:
            while header and header[-1] is None:header.pop()
            fields=[str(v).strip() if v is not None else '' for v in header]
        if not fields or any(not f for f in fields) or len(set(fields))!=len(fields):raise ValueError('Empty or duplicate headers: inspect_file, then set header_row and cell_range; or explicitly use header_mode=column_letters with a data-only range; do not rewrite the source')
        rows=[]
        for values in iterator:
            if not any(v is not None for v in values):continue
            if any(v is not None for v in values[len(fields):]):raise ValueError('Data beyond headers; select an explicit rectangular table')
            rows.append(dict(zip(fields,['' if v is None else str(v) for v in values[:len(fields)]])))
        if not rows:raise ValueError('No data rows in selected table')
        return rows,fields,{'sheet':name,'cell_range':options.get('cell_range'),'header_row':b if header_mode=='labels' else None,'data_start_row':b+1 if header_mode=='labels' else b,'header_mode':header_mode,'source_columns':[get_column_letter(i) for i in range(a,a+len(fields))],'layout':'table'}
    finally:w.close()
