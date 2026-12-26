"""Build the separately scored blind cases and check them with independent SQLite queries."""
import argparse
import csv
import hashlib
import io
import json
import math
import sqlite3
import statistics
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT.parent
OUT = ROOT / 'blind'
PREVIOUS = {464: ['materials'], 551: ['turbine'], 501: ['air', 'air2']}


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def sha(content):
    return hashlib.sha256(content).hexdigest()


def prior_windows(prior, uid, src, member, lo, hi):
    previous = [item for item in prior if item['url'] == src['url']]
    if [item['id'] for item in previous] != PREVIOUS[uid]:
        raise ValueError(f'Missing or inconsistent prior provenance for source {uid}')
    old = []
    for item in previous:
        left, right = item.get('fresh_window', [1, item['rows']])
        digest = item.get('zip_sha256', item.get('sha256'))
        if digest != src['sha256'] or left < 1 or right-left+1 != item['rows']:
            raise ValueError(f'Prior source hash or row range mismatch for {item["id"]}')
        if item['member'] == member and max(left, lo) <= min(right, hi):
            raise ValueError(f'Overlapping records in {member} and {item["id"]}')
        old.append([item['member'], left, right])
    return old


def window(raw, lock, prior, uid, name, member, lo, hi, fields, columns):
    src = lock[str(uid)]
    old = prior_windows(prior, uid, src, member, lo, hi)
    content = (raw / f'{uid}.zip').read_bytes()
    if sha(content) != src['sha256']:
        raise ValueError(f'Source {uid} does not match sources.lock.json')
    for part in member.split('!'):
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            content = archive.read(part)
    rows = list(csv.DictReader(io.StringIO(content.decode('utf-8-sig'))))[lo-1:hi]
    if not 500 <= len(rows) == hi-lo+1 <= 6000:
        raise ValueError(f'Invalid row range for {name}')
    path = OUT / f'{name}.csv'
    with path.open('w', encoding='utf-8', newline='') as f:
        writer = csv.writer(f, lineterminator='\n')
        writer.writerow(columns)
        for row in rows:
            writer.writerow(['' if row[k] == 'NA' else row[k] for k in fields])
    info = dict(id=name, url=src['url'], source=src['repository_url'], license=src['license'],
                zip_sha256=src['sha256'], member=member, member_sha256=sha(content), previous=old,
                window=[lo, hi], numbering='one-based data rows inclusive, in member', overlap=0,
                source_fields=fields, fields=columns, missing='NA to blank', rows=len(rows),
                csv_sha256=sha(path.read_bytes()))
    return rows, info


def check(src, question, expected, sql):
    path = OUT / (src['id'] + '.csv')
    with path.open(encoding='utf-8', newline='') as f:
        head, *values = csv.reader(f)
    if head != src['fields'] or len(values) != src['rows']:
        raise ValueError(f'Unexpected CSV layout for {path.name}')
    with sqlite3.connect(':memory:') as db:
        db.row_factory = sqlite3.Row
        db.execute('CREATE TABLE t (' + ','.join(f'"{k}" NUMERIC' for k in head) + ')')
        db.executemany('INSERT INTO t VALUES (' + ','.join('?' * len(head)) + ')',
                       ([v or None for v in row] for row in values))
        other = dict(db.execute(sql).fetchone())
    if len(expected) != 3 or expected.keys() != other.keys():
        raise ValueError(f'Unexpected result fields for {path.name}')
    for key, value in expected.items():
        if not math.isfinite(value) or abs(value-other[key]) > (0 if type(value) is int else 1e-8):
            raise ValueError(f'Independent check failed for {path.name} {key}')
    text = ('对附件整表计算，不抽样。' + question + '只返回一个 JSON 对象，键为 ' + ', '.join(expected) +
            '，值均为数值，小数至少保留四位或给原值。不要输出解释或代码块。')
    return dict(id=src['id'], split='blind', csv=path.relative_to(ROOT).as_posix(), question=text,
                expected=expected, tolerance={k: 0 if type(v) is int else 0.0001 for k,v in expected.items()},
                url=src['url'], rows=src['rows'])


def materials(raw, lock, prior):
    rows, src = window(raw, lock, prior, 464, 'm3', 'train.csv', 7001, 10600,
                       ['number_of_elements','mean_atomic_mass','critical_temp'], ['elements','mass','temp'])
    temps = sorted(float(r['critical_temp']) for r in rows if int(r['number_of_elements']) >= 4)
    n = len(temps)
    task = check(src,
        '分析含四种及以上元素的超导材料。仅保留元素种数 elements 大于等于 4 的记录。给出记录数 count、'
        '临界温度 temp 的中位数 median（偶数条时取中间两项的算术平均）和第九十百分位数 p90'
        '（升序后取第 0.9 乘记录数向上取整的位置，首项位置为 1，不插值）。',
        dict(count=n, median=statistics.median(temps), p90=temps[math.ceil(0.9*n)-1]),
        '''WITH s AS (SELECT temp,row_number() OVER (ORDER BY temp) k,count(*) OVER () n
                      FROM t WHERE elements>=4)
           SELECT count(*) count,avg(CASE WHEN k IN ((n+1)/2,(n+2)/2) THEN temp END) median,
           max(CASE WHEN k=(9*n+9)/10 THEN temp END) p90 FROM s''')
    return task, src


def turbine(raw, lock, prior):
    fields = ['AT','AH','TEY','CO','NOX']
    rows, src = window(raw, lock, prior, 551, 't3', 'gt_2014.csv', 1, 4800, fields, fields)
    selected = [r for r in rows if float(r['TEY']) >= 130]
    low = statistics.fmean(float(r['NOX']) for r in selected if float(r['AH']) < 65)
    high = statistics.fmean(float(r['NOX']) for r in selected if float(r['AH']) >= 65)
    task = check(src,
        '在燃气轮机发电量 TEY 不低于 130 的工况下，比较不同湿度的氮氧化物排放水平。'
        '按环境湿度 AH 低于 65 和不低于 65 分为低湿和高湿两组。分别算出两组 NOX 的算术平均值 low 和 high，'
        '另给出高湿组相对低湿组的变化百分数 change，按高湿均值减低湿均值再除以低湿均值乘 100 计算，保留正负号。',
        dict(low=low, high=high, change=100*(high-low)/low),
        '''WITH a AS (SELECT avg(CASE WHEN AH<65 THEN NOX END) l,
                      avg(CASE WHEN AH>=65 THEN NOX END) h FROM t WHERE TEY>=130)
           SELECT l low,h high,(h/l-1)*100 change FROM a''')
    return task, src


def air(raw, lock, prior):
    member = ('PRSA2017_Data_20130301-20170228.zip!'
              'PRSA_Data_20130301-20170228/PRSA_Data_Aotizhongxin_20130301-20170228.csv')
    rows, src = window(raw, lock, prior, 501, 'a3', member, 11689, 14568,
                       ['No','year','month','day','hour','RAIN','TEMP'],
                       ['No','year','month','day','hour','rain','temp'])
    wet = [r for r in rows if r['RAIN'] != 'NA' and float(r['RAIN']) > 0]
    byday = {}
    for row in wet:
        key = tuple(row[k] for k in ('year','month','day'))
        byday.setdefault(key, []).append(float(row['RAIN']))
    task = check(src,
        '汇总监测站降雨情况。每行对应一个小时，rain 为该小时降雨量，空白跳过。以年、月、日三列合并识别自然日。'
        '求至少有一小时降雨量大于零的自然日数 days、全表降雨量大于零的小时数 hours，以及各自然日降雨量日合计中的最大值 peak。',
        dict(days=len(byday), hours=len(wet), peak=max(math.fsum(v) for v in byday.values())),
        '''WITH d AS (SELECT sum(rain>0) n,sum(rain) total FROM t
                      WHERE rain IS NOT NULL GROUP BY year,month,day)
           SELECT sum(n>0) days,sum(n) hours,max(total) peak FROM d''')
    return task, src


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--raw', type=Path, default=DATA / 'raw')
    args = parser.parse_args()
    lock = load(DATA / 'sources.lock.json')
    prior = load(DATA / 'provenance.json') + load(DATA / 'fresh' / 'provenance.json')
    OUT.mkdir(exist_ok=True)
    tasks, sources = zip(*(make(args.raw, lock, prior) for make in (materials, turbine, air)))
    for name, data in [('provenance.json', sources), ('manifest.json', tasks)]:
        temp = ROOT / (name + '.tmp')
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        temp.replace(ROOT / name)
    print('Verified blind tasks:', len(tasks))


if __name__ == '__main__':
    main()
