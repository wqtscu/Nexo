"""Convert explicitly mapped battery data to Nexo’s canonical columns."""
import csv
import io
import re
from pathlib import Path

import plot_engine as p

def read_rows(req):
    file = Path(req['path'])
    if file.suffix.lower() == '.xlsx':
        import openpyxl
        book = openpyxl.load_workbook(file, read_only=True, data_only=True)
        try:
            sheet = req.get('sheet') or book.sheetnames[0]
            if sheet not in book.sheetnames:
                raise p.ValidationError('工作表不存在')
            values = book[sheet].iter_rows(values_only=True)
            header = list(next(values, ()))
            while header and header[-1] is None:
                header.pop()
            fields = [str(value) if value is not None else '' for value in header]
            rows = [
                {key: '' if value is None else value for key, value in zip(fields, row[:len(fields)])}
                for row in values if any(value is not None for value in row)
            ]
        finally:
            book.close()
    else:
        raw = file.read_bytes()
        encoding = 'utf-16' if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
        delimiter = '\t' if file.suffix.lower() == '.tsv' else ','
        reader = csv.DictReader(io.StringIO(raw.decode(encoding)), delimiter=delimiter)
        fields, rows = reader.fieldnames or [], list(reader)

    if not fields or any(not field for field in fields) or len(fields) != len(set(fields)):
        raise p.ValidationError('表头为空或重复，请先整理列名')
    if not rows or len(rows) > 2_000_000 or any(None in row for row in rows):
        raise p.ValidationError('表格为空、列数不一致或超过 200 万行')
    return rows


def import_source(req):
    target=Path(req['target']);target.mkdir(parents=True,exist_ok=False)
    mapping=req['mapping'];meta=req['metadata'];kind=meta['kind']
    rows = read_rows(req)
    required={'cycling_summary':['cycle_index','discharge_capacity_mAh'],'timeseries':['cycle_index','segment_id','phase','control','segment_time_s','voltage_V','capacity_mAh'],'cv':['voltage_V','current_A'],'eis':['frequency_Hz','z_real_Ohm','z_imag_Ohm']}[kind]
    if any(not mapping.get(k) for k in required):raise p.ValidationError('自动识别缺少必需字段，不能绘制此类图')
    canon=[]
    for i,row in enumerate(rows,2):
        out={'source_row':i,'cell_id':row[mapping['cell_id']] if mapping.get('cell_id') else 'Cell1'}
        if kind in ('cv','eis'):out['cycle_index']=0 # one imported sweep/spectrum; not inferred experimental aging count
        for dest,src in mapping.items():
            if not src or dest=='cell_id':continue
            val=row.get(src,'')
            if dest=='phase':
                if req.get('phase_values'):val=req['phase_values'].get(str(val).strip(),val)
                elif val==req.get('charge_label','charge'):val='charge'
                elif val==req.get('discharge_label','discharge'):val='discharge'
                if val not in ('charge','discharge','rest'):raise p.ValidationError(f'第 {i} 行充放电方向未匹配')
            elif dest=='control':
                if req.get('control_values'):val=req['control_values'].get(str(val).strip(),val)
                elif val==req.get('cc_label','CC'):val='CC'
                elif val==req.get('cv_label','CV'):val='CV'
                if val not in ('CC','CV','rest'):raise p.ValidationError(f'第 {i} 行控制模式未匹配')
            else:
                if dest in ('capacity_mAh','discharge_capacity_mAh','charge_capacity_mAh') and req.get('capacity_unit')=='Ah':val=float(val)*1000
                if dest=='current_A':val=float(val)*{'A':1,'mA':.001,'uA':.000001}.get(req.get('current_unit','A'),1)
                if dest=='voltage_V' and req.get('voltage_unit')=='mV':val=float(val)/1000
                if dest=='frequency_Hz' and req.get('frequency_unit')=='kHz':val=float(val)*1000
                if dest in req.get('energy_units',{}) and req['energy_units'][dest]=='mWh':val=float(val)/1000
                if dest in req.get('impedance_units',{}):val=float(val)*{'Ohm':1,'mOhm':.001,'kOhm':1000}[req['impedance_units'][dest]]
                if dest in ('segment_time_s','test_time_s') and req.get('time_unit')=='ms':val=float(val)/1000
                if dest in ('segment_time_s','test_time_s') and req.get('time_unit')=='min':val=float(val)*60
                if dest in ('segment_time_s','test_time_s') and req.get('time_unit')=='h':val=float(val)*3600
                if dest in ('segment_time_s','test_time_s') and req.get('time_unit')=='hms':
                    if not re.fullmatch(r'\d+:[0-5]\d:[0-5]\d(?:\.\d+)?',str(val)):raise p.ValidationError('时间格式不能确认为 HH:MM:SS')
                    h,m,sec=map(float,str(val).split(':'));val=h*3600+m*60+sec
            out[dest+'_g' if req.get('capacity_unit')=='mAh/g' and dest in ('capacity_mAh','charge_capacity_mAh','discharge_capacity_mAh') else dest]=val
        canon.append(out)
    if req.get('global_time_source'):
        origins={}
        for row in canon:
            group=(row['cell_id'],row['cycle_index'],row['segment_id']);origins.setdefault(group,float(row['test_time_s']));row['segment_time_s']=float(row['test_time_s'])-origins[group]
    file=target/'data.csv';mp=target/'data.metadata.json'
    with file.open('w',encoding='utf-8',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(canon[0]));w.writeheader();w.writerows(canon)
    p.write_json(mp,meta)
    data,meta,fields=p.load_data(file,mp)
    return file, data, meta, fields
