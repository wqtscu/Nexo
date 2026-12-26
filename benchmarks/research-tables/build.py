"""Download, verify and project the fixed Nexo public-table benchmark with Python 3.9+."""
import argparse
import csv
import hashlib
import io
import json
import math
import time
import urllib.request
import zipfile
from pathlib import Path
from statistics import fmean
from xml.etree import ElementTree as ET

BASE = Path(__file__).resolve().parent
RAW = BASE / 'raw'
LOCK = {int(k): v for k, v in json.loads((BASE / 'sources.lock.json').read_text(encoding='utf-8')).items()}
tasks, provenance = [], []


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def download(i, offline):
    src = LOCK[i]
    dest = RAW / f'{i}.zip'
    if not dest.exists() and not offline:
        for attempt in range(3):
            try:
                with urllib.request.urlopen(src['url'], timeout=60) as f:
                    data = f.read(src['bytes'] + 1)
                if hashlib.sha256(data).hexdigest() != src['sha256']:
                    raise ValueError(f'Source {i} has changed since the locked snapshot')
                dest.write_bytes(data)
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(1 << attempt)
    if not dest.exists() or sha(dest) != src['sha256']:
        raise ValueError(f'Missing or mismatched Source {i} snapshot at {dest}')


def archive(i):
    return zipfile.ZipFile(RAW / f'{i}.zip')


def records(i, member, sep=','):
    with archive(i) as z:
        return list(csv.reader(io.StringIO(z.read(member).decode('utf-8-sig')), delimiter=sep))


def project(full, cols, add_id=False):
    return [(['row_id' if n == 0 else n] if add_id else []) + [r[j] for j in cols]
            for n, r in enumerate(full)]


def add(i, name, split, table, q, expected, full, member, steps, total=None):
    p = BASE / split / f'{name}.csv'
    p.parent.mkdir(exist_ok=True)
    assert 0 < len(table)-1 <= 10000 and all(len(r) == len(table[0]) for r in table)
    assert all(len(r) == len(full[0]) for r in full)
    assert all(math.isfinite(v) for v in expected.values())
    data = io.StringIO(newline='')
    csv.writer(data, lineterminator='\n').writerows(table)
    encoded = data.getvalue().encode('utf-8')
    assert len(encoded) < 2_000_000
    if not p.exists() or p.read_bytes() != encoded:
        p.write_bytes(encoded)
    q = '对附件整表计算，不抽样。' + q + '只返回一个 JSON 对象，键为 ' + ', '.join(expected) + '，值均为数值，小数至少保留四位或给原值。不要输出解释或代码块。'
    info = dict(id=name, split=split, csv=p.relative_to(BASE).as_posix(), rows=len(table)-1)
    tasks.append(dict(**info, question=q, expected=expected, url=LOCK[i]['url'],
                      tolerance={k: 0 if type(v) is int else 0.0001 for k,v in expected.items()}))
    provenance.append(dict(**info, uci_id=i if i != 426021980 else None, **LOCK[i], member=member, source_rows=total or len(full)-1,
                           member_rows=len(full)-1, source_columns=len(full[0]), columns=len(table[0]),
                           field_names=table[0], steps=steps, csv_bytes=len(encoded), csv_sha256=sha(p)))


def development():
    full = records(182, 'slump_test.data')
    tab = [['No','Cement','Slag','Fly_ash','Water','SP','Coarse','Fine','Slump_cm','Flow_cm','Strength_MPa'], *full[1:]]
    bad = [r for r in tab[1:] if float(r[1]) >= 300 and float(r[-1]) < 40]
    lowest = min(bad, key=lambda r: (float(r[-1]),int(r[0])))
    add(182, 'concrete', 'dev', tab,
        '检查“Cement 不小于 300 的试样强度 Strength_MPa 均不低于 40”的反例。给出反例数 exceptions，反例中最低强度 minimum 及其 No 编号 sample（同值取最小编号）。',
        dict(exceptions=len(bad), minimum=float(lowest[-1]), sample=int(lowest[0])),
        full, 'slump_test.data', '保留全部记录和列，简化列名，Strength_MPa 对应 28 天抗压强度。')

    full = records(851, 'Steel_industry_data.csv')
    tab = project(full[:2977], (0,1,8,9,10))
    weekday = [float(r[1]) for r in tab[1:] if r[2] == 'Weekday']
    weekend = [float(r[1]) for r in tab[1:] if r[2] == 'Weekend']
    add(851, 'energy', 'dev', tab,
        '按 WeekStatus 分组，分别计算 Weekday 与 Weekend 组全部记录的 Usage_kWh 算术平均值 weekday_mean 和 weekend_mean，再给出 Weekend 组 Usage_kWh 大于等于 75 的记录数 high_count。',
        dict(weekday_mean=fmean(weekday), weekend_mean=fmean(weekend), high_count=sum(x>=75 for x in weekend)),
        full, 'Steel_industry_data.csv', '取前 2976 行，保留第 1、2、9、10、11 列，去除 UTF-8 BOM。')

    with archive(198) as z:
        head = z.read('Faults27x7_var').decode().splitlines()
    full = [head, *records(198, 'Faults.NNA', '\t')]
    tab = project(full, (4,11,12,13,27,30,32), add_id=True)
    group = [r for r in tab[1:] if r[2]=='1' and int(r[1])>=1000]
    peak = max(group, key=lambda r: int(r[1]))
    add(198, 'plates', 'dev', tab,
        '限定 TypeOfSteel_A300 等于 1 且 Pixels_Areas 不小于 1000。求符合条件的记录数 count、其中最大 Pixels_Areas 值 peak 和对应的 row_id 编号 evidence（并列取最小编号）。',
        dict(count=len(group), peak=int(peak[1]), evidence=peak[0]), full, 'Faults.NNA + Faults27x7_var',
        '用独立列名文件解析制表符数据。保留第 5、12、13、14、28、31、33 列，添加从 1 计的原始行号 row_id。')


def holdout():
    nested = 'PRSA2017_Data_20130301-20170228.zip'
    station = 'PRSA_Data_20130301-20170228/PRSA_Data_Aotizhongxin_20130301-20170228.csv'
    with archive(501) as z, zipfile.ZipFile(io.BytesIO(z.read(nested))) as sub:
        names = sorted(n for n in sub.namelist() if n.endswith('.csv'))
        assert len(names) == 12
        total = 0
        for n in names:
            current = list(csv.reader(io.StringIO(sub.read(n).decode('utf-8-sig'))))
            assert all(len(r) == 18 for r in current)
            total += len(current)-1
            if n == station:
                full = current
    tab = project(full[:8761], (0,1,2,3,4,5,6,11))
    tab[0][5] = 'PM25'
    tab = [['' if cell == 'NA' else cell for cell in r] for r in tab]
    pairs = [r for r in tab[1:] if r[5] and r[6]]
    anomalies = [r for r in pairs if float(r[5]) > float(r[6])]
    add(501, 'air', 'holdout', tab,
        '空白表示缺失。给出 PM25 或 PM10 至少一项缺失的行数 missing（每行最多计一次），在两列都有值的行中统计 PM25 严格大于 PM10 的异常行数 anomalies，并给出这些异常行中最小的 No 编号 first_no。',
        dict(missing=len(tab)-1-len(pairs), anomalies=len(anomalies), first_no=min(int(r[0]) for r in anomalies)),
        full, nested+'!'+station, '只计嵌套压缩包内 12 个站点的独立观测。取奥体中心站前 8760 行，保留第 1 到 7 列及第 12 列，PM2.5 改名 PM25，NA 转为空白。', total)

    member = 'CCPP/Folds5x2_pp.xlsx'
    with archive(294) as z, zipfile.ZipFile(io.BytesIO(z.read(member))) as book:
        strings = [r.findtext('{*}t') for r in ET.fromstring(book.read('xl/sharedStrings.xml'))]
        rows = ET.fromstring(book.read('xl/worksheets/sheet1.xml')).findall('{*}sheetData/{*}row')
        tab = [[c.findtext('{*}v') for c in r] for r in rows]
        tab[0] = [strings[int(c)] for c in tab[0]]
    assert tab[0] == ['AT','V','AP','RH','PE']
    unique = set(tuple(map(float, r)) for r in tab[1:])
    add(294, 'plant', 'holdout', tab,
        '五列 AT、V、AP、RH、PE 全部数值相同才算重复。每组仅保留一行，求去重后的总行数 unique_rows、被移除的多余行数 removed，以及去重后 PE 不小于 480 的行数 high_count。',
        dict(unique_rows=len(unique), removed=len(tab)-1-len(unique), high_count=sum(r[-1]>=480 for r in unique)),
        tab, member+'!xl/worksheets/sheet1.xml', '只读第一张工作表，保留全部列和重复行。其余四张重排表不重复计数。')

    full = records(464, 'train.csv')
    tab = project(full[:7001], (0,1,2,7,80,81), add_id=True)
    assert tab[0][1] == 'number_of_elements' and tab[0][-1] == 'critical_temp'
    group_a = [float(r[-1]) for r in tab[1:] if int(r[1])==4]
    group_b = [float(r[-1]) for r in tab[1:] if int(r[1])==5]
    diff = fmean(group_a) - fmean(group_b)
    hot = [r for r in tab[1:] if int(r[1])==4 and float(r[-1])>=90]
    add(464, 'materials', 'holdout', tab,
        '将 number_of_elements 等于 4 的记录定为 A 组，等于 5 的记录定为 B 组。求 critical_temp 算术平均值之差 mean_delta（A 减 B），并求 A 组中 critical_temp 大于等于 90 的行数 hot_count 及这些行中最小的 row_id 编号 first_id。',
        dict(mean_delta=diff, hot_count=len(hot), first_id=min(int(r[0]) for r in hot)), full, 'train.csv',
        '只计 train.csv，与其逐行对应的化学式表不重复计数。取前 7000 行，保留第 1、2、3、8、81、82 列，添加从 1 计的原始行号 row_id。')


def extra_holdout():
    annual = [records(551, f'gt_{year}.csv') for year in range(2011, 2016)]
    full = annual[-1]
    assert all(a[0] == full[0] for a in annual)
    total = sum(len(a)-1 for a in annual)
    tab = project(full, (0,1,2,7,9,10), add_id=True)
    assert tab[0][-3:] == ['TEY','CO','NOX']
    high = [r for r in tab[1:] if float(r[-3]) >= 130]
    alerts = [r for r in high if float(r[-2]) > 3 and float(r[-1]) > 70]
    worst = max(alerts, key=lambda r: float(r[-1]))
    add(551, 'turbine', 'holdout', tab,
        '筛查高负荷时两项排放同时偏高的情况。以 TEY 至少为 130 的全部记录作分母，其中 CO 严格大于 3 且 NOX 严格大于 70 为关注记录。给出关注记录数 flagged、占分母的百分数 percent（0 到 100），以及关注记录中 NOX 最高者的 row_id 编号 evidence（并列取最小编号）。',
        dict(flagged=len(alerts), percent=100*len(alerts)/len(high), evidence=worst[0]),
        full, 'gt_2015.csv', '原始行数按 2011 到 2015 年五张独立年表合计。选取 2015 全年，保留第 1、2、3、8、10、11 列，添加从 1 计的原始行号 row_id。题目阈值仅是分析条件。', total)

    member = 'Tetuan City power consumption.csv'
    full = records(849, member)
    tab = project(full[:4465], (0,1,2,6,7,8), add_id=True)
    tab[0][-3:] = ['Zone1','Zone2','Zone3']
    totals = [sum(float(v) for v in r[-3:]) for r in tab[1:]]
    peak = max(totals)
    which = totals.index(peak)+1
    add(849, 'grid', 'holdout', tab,
        '为核对三片区同时用电的峰值，按行求 Zone1、Zone2 与 Zone3 的和。给出全表最高合计 peak、该行的 row_id 编号 evidence（并列取最小编号），以及同一行 Zone1 占合计的百分数 share（0 到 100）。',
        dict(peak=peak, evidence=which, share=100*float(tab[which][-3])/peak),
        full, member, '取 2017 年 1 月前 4464 条十分钟记录，保留第 1 到 3 列和第 7 到 9 列，简化三个区域的列名，添加从 1 计的原始行号 row_id。原始行数按解析后实际观测数计，不含表头。')

    i = 426021980
    member = 'hourly_42602_1980.csv'
    with archive(i) as z, z.open(member) as raw:
        reader = csv.reader(io.TextIOWrapper(raw, encoding='latin-1', newline=''))
        header = next(reader)
        assert header[9:11] == ['Date Local', 'Time Local'] and header[13] == 'Sample Measurement'
        first = next(reader)
        station = first[:5]
        full = [header, first]
        total = 1
        for row in reader:
            assert len(row) == len(header)
            total += 1
            if row[:5] == station:
                full.append(row)
    assert all(r[14] == 'Parts per billion' for r in full[1:])
    tab = [['DateCode','Hour','NO2_ppb']]
    days = {}
    for row in full[1:]:
        date = int(row[9].replace('-', ''))
        hour = int(row[10].split(':')[0])
        value = row[13]
        hours = days.setdefault(date, {})
        assert hour not in hours and 0 <= hour < 24
        hours[hour] = float(value)
        tab.append([date, hour, value])
    complete = {d: fmean(hours.values()) for d,hours in days.items() if len(hours)==24}
    highest = max(complete.values())
    evidence = min(d for d,v in complete.items() if v==highest)
    add(i, 'monitor', 'holdout', tab,
        '核对同一监测站的二氧化氮日均值。按 DateCode 分日，只保留 Hour 从 0 到 23 各有一条记录的完整日。给出完整日数 days、其中最高的 NO2_ppb 日算术平均值 daily_peak，以及该日的八位 DateCode 数值 date_code（并列取最早日期）。',
        dict(days=len(complete), daily_peak=highest, date_code=evidence),
        full, member, '取首次出现的州、县、站点、参数、POC 五列组合的全年数据（' + '/'.join(station) +
        '）。只投影第 10、11、14 列，本地日期转成 YYYYMMDD 数值，本地时间取小时，浓度原值单位 ppb。', total)



def save(file, obj):
    temp = BASE / (file + '.tmp')
    temp.write_text(json.dumps(obj, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    temp.replace(BASE / file)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    RAW.mkdir(exist_ok=True)
    for uid in LOCK:
        download(uid, args.offline)
    development()
    holdout()
    extra_holdout()
    assert len(tasks) == len({p['url'] for p in provenance}) == len(LOCK)
    save('provenance.json', provenance)
    save('manifest.json', tasks)
    print('Source records:', sum(p['source_rows'] for p in provenance))
    print('Benchmark records:', sum(t['rows'] for t in tasks))
