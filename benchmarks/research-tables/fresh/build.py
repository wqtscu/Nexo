"""Build three fresh tasks from unused records in the shared source archives."""
import argparse
import csv
import hashlib
import io
import json
import math
import zipfile
from datetime import datetime, timedelta
from pathlib import Path
from statistics import fmean

ROOT = Path(__file__).resolve().parent
LOCK = json.loads((ROOT.parent / 'sources.lock.json').read_text(encoding='utf-8'))
# Row numbers exclude headers. Each tuple names the file, previous ending row and fresh range.
SOURCE = {
    851: ('energy2', 'Steel_industry_data.csv', 2976, 2977, 5664),
    501: ('air2', 'PRSA2017_Data_20130301-20170228.zip!'
          'PRSA_Data_20130301-20170228/PRSA_Data_Aotizhongxin_20130301-20170228.csv',
          8760, 8761, 11688),
    849: ('grid2', 'Tetuan City power consumption.csv', 4464, 4465, 8496),
}


def hash256(data):
    return hashlib.sha256(data).hexdigest()


def read(raw, uid):
    name, member, prev, start, end = SOURCE[uid]
    lock = LOCK[str(uid)]
    digest = lock['sha256']
    assert prev < start <= end and 500 <= end-start+1 <= 6000
    content = (raw / f'{uid}.zip').read_bytes()
    if hash256(content) != digest:
        raise ValueError(f'Source {uid} does not match sources.lock.json')
    for path in member.split('!'):
        with zipfile.ZipFile(io.BytesIO(content)) as z:
            content = z.read(path)
    data = list(csv.reader(io.StringIO(content.decode('utf-8-sig'))))
    assert len(data) > end and all(len(r) == len(data[0]) for r in data[start:end+1])
    src = dict(id=name, url=lock['url'],
               zip_sha256=digest, member=member, member_sha256=hash256(content),
               numbering='1-based inclusive data records, excluding header, same member',
               prior_window=[1,prev], fresh_window=[start,end], overlap_rows=0,
               source_columns=data[0], license=lock['license'],
               repository=lock['repository_url'])
    return src, [dict(zip(data[0], r)) for r in data[start:end+1]]


def energy2(rows):
    fields = ['date', 'Usage_kWh', 'CO2(tCO2)', 'Load_Type']
    tab = [['date','Usage_kWh','CO2_t','Load_Type']] + [[r[c] for c in fields] for r in rows]
    kwh = math.fsum(float(r['Usage_kWh']) for r in rows)
    tonnes = math.fsum(float(r['CO2(tCO2)']) for r in rows)
    expected = dict(total_kwh=kwh, total_t=tonnes, intensity=tonnes*1000/kwh)
    q = ('做一份钢厂用电与排放汇总。每行表示一个时段。给出所有时段的用电量 Usage_kWh 合计 total_kwh、'
         '二氧化碳排放量 CO2_t 合计 total_t（吨），以及整个期间每千瓦时对应的千克排放量 intensity，'
         '用总排放量换算成千克后除以总用电量。')
    return tab, fields, q, expected


def air2(rows):
    fields = ['No','year','month','day','hour','WSPM','PM2.5']
    tab = [['No','year','month','day','hour','WSPM','PM25']] + [
        ['' if r[c]=='NA' else r[c] for c in fields] for r in rows]
    pairs = [(float(r['WSPM']),float(r['PM2.5'])) for r in rows if 'NA' not in (r['WSPM'],r['PM2.5'])]
    assert 1 < len(pairs) < len(rows)
    mx,my = map(fmean,zip(*pairs))
    beta = math.fsum((x-mx)*(y-my) for x,y in pairs)/math.fsum((x-mx)**2 for x,y in pairs)
    expected = dict(n=len(pairs), slope=beta, intercept=my-beta*mx)
    q = ('估计颗粒物浓度与风速的线性关系。剔除 WSPM 或 PM25 为空的行，保留零值。'
         '以风速 WSPM 为自变量、浓度 PM25 为因变量，使用带截距的普通最小二乘法拟合直线，'
         '给出有效配对数 n、斜率 slope 和截距 intercept。')
    return tab, fields, q, expected


def grid2(rows):
    fields = ['DateTime','Temperature','Zone 2  Power Consumption']
    tab = [['DateTime','Temperature','Zone2']] + [[r[c] for c in fields] for r in rows]
    dates = [datetime.strptime(r['DateTime'],'%m/%d/%Y %H:%M') for r in rows]
    assert all(b-a == timedelta(minutes=10) for a,b in zip(dates,dates[1:]))
    z = [float(r[fields[2]]) for r in rows]
    changes = [y-x for x,y in zip(z,z[1:])]
    expected = dict(max_rise=max(changes), max_drop=-min(changes), mean_abs=fmean(map(abs,changes)))
    q = ('评估二区负荷在相邻十分钟之间的波动。表已按时间升序排列，'
         '从第二行数据起计算每行 Zone2 减去上一行 Zone2 的变化量，跨午夜也连续计算。'
         '给出最大上升幅度 max_rise、最大下降幅度 max_drop（用正数），以及全部变化量的绝对值的算术平均 mean_abs。')
    return tab, fields, q, expected


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--raw', type=Path, default=ROOT.parent / 'raw')
    args = parser.parse_args()
    tasks, meta = [], []
    folder = ROOT/'fresh'
    folder.mkdir(exist_ok=True)
    for uid, generate in ((851,energy2),(501,air2),(849,grid2)):
        src, rows = read(args.raw,uid)
        tab, fields, question, expected = generate(rows)
        p = folder / (src['id']+'.csv')
        with p.open('w',encoding='utf-8',newline='') as f:
            csv.writer(f,lineterminator='\n').writerows(tab)
        assert len(expected)==3 and len(tab)==len(rows)+1 and p.stat().st_size<2_000_000
        question = ('对附件整表计算，不抽样。'+question+'只返回一个 JSON 对象，键为 '+', '.join(expected)+
                    '，值均为数值，小数至少保留四位或给原值。不要输出解释或代码块。')
        tasks.append(dict(id=src['id'],split='fresh',csv=p.relative_to(ROOT).as_posix(),
                          question=question,expected=expected,
                          tolerance={k:0 if isinstance(v,int) else 0.0001 for k,v in expected.items()},
                          url=src['url'],rows=len(rows)))
        meta.append(dict(**src,rows=len(rows),fields=fields,output_columns=tab[0],
                         missing='NA converted to empty' if uid==501 else 'unchanged',
                         csv_sha256=hash256(p.read_bytes()),csv_bytes=p.stat().st_size))
    for name,data in (('provenance.json',meta),('manifest.json',tasks)):
        temp = ROOT/(name+'.tmp')
        temp.write_text(json.dumps(data,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
        temp.replace(ROOT/name)
    print('Ready', len(tasks))


if __name__ == '__main__':
    main()
