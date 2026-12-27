"""Rebuild industrial science challenges from public measurements. Standard library only."""
import argparse
from collections import Counter, defaultdict
from contextlib import closing
import csv
from datetime import datetime
from hashlib import sha256
from io import BytesIO
import json
from math import isclose, isfinite, sqrt
from pathlib import Path
import sqlite3
import ssl
from statistics import fmean as mean, median, stdev
from tempfile import TemporaryDirectory
from time import sleep
from urllib.request import Request, urlopen
from xml.etree import ElementTree
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / 'build/stride/industry'
CACHE = OUT / 'raw'
NIST = 'https://www.itl.nist.gov/div898/software/dataplot/'
# Name, credit, original column names or local aliases in source order, rows, bytes, SHA-256.
SOURCES = {
    'TIETJEN': ('RHEED phosphor intensity during molecular beam epitaxy', 'Mike Tietjen, EEEL',
                'y run', 5473, 111156, '486cc4465c24d3bb0fc8788dcd57b5cdc876e891ba14405853d3ec61135a54a2'),
    'NEGIZ4': ('Particle sizes in an aerosol mini-spray dryer', 'Autuan Negiz, NIST SED and IIT',
               'auxA auxB y auxC auxD', 559, 46855, '1a4811911eefbc3ce273f22fd65d14f89c899a695ab122766e03ec63936d15c7'),
    'ALVAREZ': ('Mexican interlaboratory atomic absorption spectrometry', 'Laura Alvarez-Rojas, NIST contact',
                'fe cu mg lab day slot sample', 90, 5919, '4300b1b39726489ab5beca359a8ce1d72571a60024dc9c90f4cc246a6bad40e0'),
    'ESPINA4': ('Dual rotor turbine meters in a large pipe', 'Pedro Espana & Don Ward, November 2001',
                'y rotor meter pos flow', 16, 1812, 'beae32382bcba1e83add9c404f64e8adedbcca0537048052a0b3d322b8678514'),
    'TOB201': ('Resistor degradation at two temperatures', 'Tobias & Trindade, Applied Reliability, 2nd ed., p. 201',
               'part hour temp y', 60, 2481, '57f115956447f212ae3e9ce58afac80eb7201aa69217d73f69da752505bc5311'),
    'LEIGH4': ('Cu/Cr coating thickness on steel by atomic absorption and magnetic probe',
               'Carlos Beauchamp & Stefan Leigh, NIST, 1998', 'y probe',
               24, 1383, '8bfbe299e843c9305c14ac0ec8c32fcd4839187ce7b22f574dd73ad43850e07b'),
    'MANDEL8': ('Timber compressive stress in a randomized block design',
                'John Mandel, Evaluation and Control of Measurements (1991), Table 7.1',
                'y tree temp', 50, 1824, 'b32bdd921b6074a9189bf634b1e21e2ed74b1e5f515fd713b50d7a2a900c2e5d'),
    'LASHMORE': ('Electrodeposition and resistivity field sweep', 'Lashmore, NIST Dataplot, December 1993',
                 'y field auxA auxB auxC', 312, 18166, '19a14b45ef9da4381e7b26deae2b31fda15837a0f8a89a98aa53f5190813a329'),
    'ur3': ('UR3 CobotOps', 'Tyrovolas, M., Aliev, K., Antonelli, D., & Stylios, C. (2024). UCI, doi:10.24432/C5J891',
            'Num Timestamp Current_J0 Temperature_T0 Current_J1 Temperature_J1 Current_J2 Temperature_J2 '
            'Current_J3 Temperature_J3 Current_J4 Temperature_J4 Current_J5 Temperature_J5 Speed_J0 Speed_J1 '
            'Speed_J2 Speed_J3 Speed_J4 Speed_J5 Tool_current cycle Robot_ProtectiveStop grip_lost',
            7409, 1767936, '233334eeb5370e594ea621796ca2d693bd4980cc2bb24fa749b1b633a4993c8d'),
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(raw):
    return sha256(raw).hexdigest()


def num(x):
    value = float(x)
    return int(value) if value.is_integer() else value


def download(url, size):
    context = ssl.create_default_context()
    cert = Path('/etc/ssl/cert.pem')
    if cert.is_file():
        context.load_verify_locations(str(cert))
    for i in range(3):
        try:
            req = Request(url, headers={'User-Agent': 'Nexo-research/1.0'})
            with urlopen(req, timeout=45, context=context) as response:
                require(response.url.startswith('https://'), 'unsafe redirect')
                return response.read(size + 1)
        except OSError:
            if i == 2:
                raise
            sleep(2**i)


def robot_table(blob, columns):
    with ZipFile(BytesIO(blob)) as outer:
        with ZipFile(BytesIO(outer.read('dataset_02052023.xlsx'))) as sheet:
            strings = [v.findtext('{*}t') for v in ElementTree.fromstring(sheet.read('xl/sharedStrings.xml'))]
            rows = ElementTree.fromstring(sheet.read('xl/worksheets/sheet1.xml')).find('{*}sheetData')

    def read(row):
        result = {}
        for cell in row:
            key = cell.get('r').rstrip('0123456789')
            value = cell.findtext('{*}v')
            if value is not None and key in 'ABCDEFGHIJKLMNOPQRSTUVWX' and len(key) == 1:
                result[key] = strings[int(value)].strip().strip('"') if cell.get('t') == 's' else num(value)
        return result

    require(list(read(rows[0]).values()) == columns, 'unexpected columns')
    data = []
    for row in rows[1:]:
        values = read(row)
        instant = datetime.fromisoformat(values['B'])
        if not data:
            first = instant
        ms = round((instant - first).total_seconds() * 1000)
        require(values['A'] == len(data)+1 and (not data or ms > data[-1]['ms']), 'unordered robot readings')
        data.append(dict(idx=values['A'], ms=ms, cycle=values['V'], lost=values['X'], stop=values.get('W', -1),
                         temp=values.get('L'), amp=values.get('K'), speed=values.get('S'), tool=values.get('U')))
    return data


def load(key, offline):
    title, author, fields, count, size, pin = SOURCES[key]
    columns = fields.split()
    if key == 'ur3':
        path = CACHE / 'ur3.zip'
        info = dict(sourceId='uci-963', sourcePage='https://archive.ics.uci.edu/dataset/963/ur3+cobotops',
                    url='https://archive.ics.uci.edu/static/public/963/ur3+cobotops.zip',
                    license='CC BY 4.0', licenseUrl='https://creativecommons.org/licenses/by/4.0/',
                    sheet='dataset_02052023.xlsx/sheet1',
                    mapping='idx=Num, ms=milliseconds since first Timestamp (strip quotes), cycle=cycle, '
                            'lost=grip_lost, stop=Robot_ProtectiveStop (-1 missing), '
                            'temp=Temperature_J4, amp=Current_J4, speed=Speed_J4, tool=Tool_current')
    else:
        path = CACHE / (key + '.DAT')
        info = dict(sourceId='nist-' + key.lower(), sourcePage=NIST+'datasets.htm', url=NIST+'data/'+path.name,
                    license='NIST public information, subject to individual notices',
                    licenseUrl='https://www.nist.gov/copyrights-disclaimers', headerLines=50 if key == 'NEGIZ4' else 25)
    if not path.exists() and not offline:
        blob = download(info['url'], size)
        require(len(blob) == size and digest(blob) == pin, 'source changed: '+key)
        with TemporaryDirectory(dir=CACHE) as temp:
            part = Path(temp) / path.name
            part.write_bytes(blob)
            part.replace(path)
    require(path.is_file() and path.stat().st_size == size, 'missing or incomplete cache: '+key)
    blob = path.read_bytes()
    require(digest(blob) == pin, 'cache hash mismatch: '+key)
    if key == 'ur3':
        data = robot_table(blob, columns)
    else:
        lines = blob.decode('ascii').splitlines()[info['headerLines']:]
        data = [dict(zip(columns, map(num, line.split()), strict=True)) for line in lines if line.strip()]
        for i, row in enumerate(data, 1):
            row['idx'] = i
    require(len(data) == count, 'unexpected observations: '+key)
    info.update(sourceName=title, author=author, archive=path.name, bytes=size, sha256=pin,
                sourceColumns=columns, rows=count)
    return info, data


def group(data, key):
    groups = defaultdict(list)
    for row in data:
        groups[key(row)].append(row)
    return groups


def check_sql(path, sql, expected):
    # Independent reference path. Read the exact CSV again instead of using Python summaries.
    with closing(sqlite3.connect(':memory:')) as db, path.open(encoding='ascii', newline='') as f:
        db.execute('pragma temp_store=memory')
        db.create_function('sqrt', 1, sqrt)
        reader = csv.reader(f)
        columns = next(reader)
        db.execute('create table x ('+', '.join('"'+n+'" numeric' for n in columns)+')')
        db.executemany('insert into x values ('+','.join('?'*len(columns))+')', reader)
        rows = db.execute(sql).fetchall()
    require(len(rows) == 1, path.name+' SQL result count')
    for (name, val), other in zip(expected.items(), rows[0], strict=True):
        require(other is not None and isfinite(val) and
                (other == val if type(val) is int else isclose(other, val, rel_tol=0, abs_tol=1e-7)),
                f'{path.name} {name}: Python {val} vs SQL {other}')


class Suite:
    def __init__(self, offline):
        self.data = {k: load(k, offline) for k in SOURCES}
        self.cases, self.audit = [], []

    def table(self, source, columns, transform=None, note=''):
        meta, raw = self.data[source]
        ident = f'i{len(self.cases)+1:02d}'
        self.path = OUT / (ident+'.csv')
        fields = columns.split()
        require(len(set(fields)) == len(fields) and all(n.isalpha() and n.isascii() for n in fields), ident)
        if transform is None:
            rows = ([r[f] for f in fields] for r in raw)
        else:
            require(note, 'expected transformation note')
            rows = transform(raw)
        with self.path.open('w', encoding='ascii', newline='') as f:
            writer = csv.writer(f, lineterminator='\n')
            writer.writerow(fields)
            writer.writerows(rows)
        with self.path.open('r', encoding='ascii', newline='') as f:
            reader = csv.reader(f)
            require(next(reader) == fields, 'wrong header')
            table = [tuple(map(num, r)) for r in reader]
        require(0 < len(table) <= 500000 and all(len(r) == len(fields) and all(map(isfinite, r)) for r in table), ident)
        blob = self.path.read_bytes()
        require(len(blob) <= 12*1024**2, 'oversized '+ident)
        self.audit.append(dict(id=ident, source=meta, members=[meta['archive']], columns=fields, rows=len(table),
                               projection=note or 'Select named columns in source order. idx is 1-based row index.',
                               bytes=len(blob), sha256=digest(blob)))
        return table

    def add(self, expected, query, prompt, decision, mechanism, limit, validation):
        meta = self.audit[-1]
        source = meta['source']
        require(len(self.cases)+1 == len(self.audit) and 4 <= len(expected) <= 7, meta['id'])
        require(all(k in prompt for k in expected), 'missing result label: '+meta['id'])
        check_sql(self.path, query, expected)
        question = ('用附件整表计算，不抽样。'+prompt+
                    '只返回一个 JSON 对象。数值键为 '+'、'.join(expected)+'，字符串键为 diagnosis。'
                    '计数及编号填整数，比例用小数，其他数值给原值或至少六位小数，中间不舍入。'
                    'diagnosis 用中文结合计算作判断，解释物理或统计机制及证据边界，设计能独立复核的对照与观测并指出会怎样改判。')
        self.cases.append(dict(id=meta['id'], domain='industry', sourceId=source['sourceId'], url=source['url'],
                               sourceName=source['sourceName'], csv=self.path.name, rows=meta['rows'], sha256=meta['sha256'],
                               question=question, questionSha256=digest(question.encode()), expected=expected,
                               tolerance={k: 0 if type(v) is int else 1e-5 for k, v in expected.items()},
                               rubric=[decision, mechanism, limit, validation+'接受同等判别力的方案。']))

    def finish(self):
        counts = Counter(t['sourceId'] for t in self.cases)
        require(len(self.cases) == len(self.audit) == 35 and len(counts) == len(SOURCES)
                and max(counts.values()) <= 5 and len(counts) >= 8, 'incomplete group')
        require(all(len({t[k] for t in self.cases}) == 35 for k in ('id', 'sha256', 'questionSha256')), 'duplicate')
        for name, records in [('manifest', self.cases), ('provenance', self.audit)]:
            path = OUT / (name+'.tmp')
            path.write_text(json.dumps(records, allow_nan=False, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
            path.replace(OUT / (name+'.json'))
        print(len(counts), 'sources,', len(self.cases), 'cases,', sum(t['rows'] for t in self.cases), 'rows,',
              sum(len(t['expected']) for t in self.cases), 'checked numerical targets')

def epitaxy(c):
    source = 'TIETJEN'
    pre = '半导体分子束外延 RHEED 荧光屏强度 y，run 是试验编号，t 是试验内等间隔采样序号。'

    def indexed(rows):
        counts = Counter()
        for r in rows:
            counts[r['run']] += 1
            yield r['run'], counts[r['run']], r['y']

    note = 'Assign one-based t in source order separately in each run. '
    d = c.table(source, 'run t y', indexed, note)
    peaks = []
    for rows in group(d, lambda a: a[0]).values():
        y = [r[2] for r in rows]

        def period(w):
            return min(range(40, 86), key=lambda k: mean((u-v)**2 for u, v in zip(w, w[k:])))

        peaks.append((period(y[:170]), period(y[-170:])))
    delta = [l-e for e, l in peaks]
    c.add(dict(early=mean(x for x, _ in peaks), late=mean(z for _, z in peaks), slower=sum(k > 0 for k in delta),
               maxChange=max(map(abs, delta)), inverse=mean(e/l for e, l in peaks)), """
    with recursive k(v) as (values(40) union all select v+1 from k where v<85),
    a as (select *,max(t) over(partition by run) n from x),
    w as (select run,t,y,1 side from a where t<=170 union all select run,t,y,2 from a where t>n-170),
    g as (select p.run,p.side,v,avg((p.y-q.y)*(p.y-q.y)) loss from w p cross join k
          join w q on p.run=q.run and p.side=q.side and q.t=p.t+v group by p.run,p.side,v),
    b as (select *,row_number() over(partition by run,side order by loss,v) rankid from g),
    r as (select run,min(case when side=1 then v end) e,min(case when side=2 then v end) l
          from b where rankid=1 group by run)
    select avg(e),avg(l),sum(l>e),max(abs(l-e)),avg(1.*e/l) from r
    """, pre+'各 run 的最初和末尾 170 点各自寻找周期。对整数滞后 40 到 85，以窗口内所有相隔该滞后的强度差平方均值最小者为周期，并列取小。'
    '报各 run 等权的前、后周期均值 early、late，后周期严格更长的 run 数 slower，周期改变量绝对值的最大值 maxChange。'
    '假设每周期代表同样生长厚度，报各 run 后段与前段生长速率之比的算术均值 inverse。能断定所有试验后段生长都变慢吗？',
    '用变慢的试验数和速率比区分总体倾向与全称判断。',
    '相同厚度增量和采样间隔下，生长速率与周期成反比，不能直接用强度高低表征。',
    '小窗口只含少数周期，振幅衰减、噪声或整数滞后分辨率可能影响估计，指出至少一种。',
    '新试验按阶段对照独立膜厚增量和时间，明确什么实测速率或周期映射会推翻判断。')

    def windows(rows):
        for run, t, y in indexed(rows):
            if t <= 300:
                yield run, (t-1)//60+1, (t-1) % 60+1, y

    d = c.table(source, 'run block phase y', windows, note+'First 300 samples. Split into five 60-point blocks.')
    changes = []
    for rows in group(d, lambda r: r[0]).values():
        levels = [mean(t[3] for t in g) for g in group(rows, lambda r: r[1]).values()]
        changes.append((levels[-1]-levels[0], sum(b > a for a, b in zip(levels, levels[1:]))))
    c.add(dict(drop=sum(x < 0 for x, _ in changes), avgChange=mean(x for x, _ in changes),
               reversals=sum(n for _, n in changes), monotone=sum(n == 0 for _, n in changes),
               extreme=min(x for x, _ in changes)), """
    with g as (select run,block,avg(y) m from x group by run,block),
    a as (select *,lag(m) over(partition by run order by block) p from g),
    b as (select run,sum(m>p) n,sum(case block when 5 then m when 1 then -m else 0 end) z from a group by run)
    select sum(z<0),avg(z),sum(n),sum(n=0),min(z) from b
    """, '外延荧光屏强度 y，各 run 取最初 300 点，等分为连续的五段 block，phase 为段内序号。先求段均值。'
    '按末段减首段，报严格下降的 run 数 drop、各 run 平均变化 avgChange 及最小变化 extreme。'
    '再报所有 run 内相邻段均值严格上升的次数合计 reversals，以及从未上升的 run 数 monotone。能把首尾变化解释成逐段单调的设备灵敏度衰减吗？',
    '区分首尾下降和逐段单调，引用两类结果。',
    '解释固定窗口与实际振荡周期不一致时的相位偏差，或表面形貌、对准变化如何改变强度。',
    '没有稳定光源或独立校准，不能从样品信号单独识别仪器灵敏度。',
    '对照恒定参考信号与样品分段趋势，给出会支持或否定灵敏度漂移的判据。')

    def illumination(rows):
        return ((run, t, y, int(y >= 900)) for run, t, y in indexed(rows))

    d = c.table(source, 'run t y lit', illumination, note+'lit indicates y >= 900.')
    lengths = defaultdict(list)
    for run, t, _, lit in d:
        if lit:
            if t == 1 or not prev:
                lengths[run].append(0)
            lengths[run][-1] += 1
        prev = lit
    spans = sum(lengths.values(), [])
    c.add(dict(raw=len(spans), confirmed=sum(n >= 5 for n in spans), longest=max(spans),
               runs=sum(max(v) >= 5 for v in lengths.values()), kept=sum(n for n in spans if n >= 5)/sum(spans)), """
    with litrows as (select run,t-row_number() over(partition by run order by t) island from x where lit=1),
    b as (select run,island,count(*) n from litrows group by run,island)
    select count(*),sum(n>=5),max(n),count(distinct case when n>=5 then run end),
           sum(case when n>=5 then n else 0 end)*1./sum(n) from b
    """, pre+'lit=1 表示 y≥900。各 run 内连续亮点构成一段，首尾的段也计入。'
    '报全表段数 raw、至少五点的段数 confirmed、所有段中最长点数 longest、至少一个合格段的 run 数 runs，'
    '以及保留整段合格记录的亮点数占原亮点数 kept。五点规则适合精确定位发光起始吗？请兼顾事后统计和在线时延。',
    '用段数和保留比例判断短段剔除的代价。',
    '连续门槛能抑制孤立尖峰，但会排除真实的短亮段或在阈值附近分裂事件。',
    '事后可回填起点，在线最早第五点才能确认，至少延迟四个间隔，真实起点还受采样限制。',
    '以独立同步的高频信号作为起始参照，比较延迟与漏检并说明何时改判。')

    d = c.table(source, 'run t y', lambda rows: (r for r in indexed(rows) if r[1] <= 336), note+'First 336 per run.')
    levels = defaultdict(list)
    for rows in group(d, lambda r: r[0]).values():
        for n in (7, 28, 56, 84):
            b = [mean(r[2] for r in rows[k:k+n]) for k in range(0, 336, n)]
            levels[n].append(mean((a-z)**2 for a, z in zip(b, b[1:]))/2)
    av = {k: mean(v) for k, v in levels.items()}
    c.add(dict(best=min(av, key=av.get), short=av[7], middle=av[28], broad=av[56], long=av[84],
               above=sum(l > b for l, b in zip(levels[84], levels[56]))), """
    with sizes(m) as (values(7),(28),(56),(84)),
    b as (select run,m,cast((t-1)/m as integer) k,avg(y) val from x cross join sizes group by run,m,k),
    d as (select *,val-lag(val) over(partition by run,m order by k) dif from b),
    s as (select run,m,avg(dif*dif)/2 a from d group by run,m),
    v as (select m,avg(a) f from s group by m)
    select (select m from v order by f,m limit 1),min(iif(m=7,f,null)),min(iif(m=28,f,null)),
           min(iif(m=56,f,null)),min(iif(m=84,f,null)),
           (select count(*) from s p join s q on p.run=q.run and p.m=84 and q.m=56 where p.a>q.a) from v
    """, pre+'对每个 run 的这 336 点，从 t=1 起分别以 7、28、56、84 点为块长做不重叠均值。'
    '每个 run 每种块长，取相邻块均值之差的平方的平均再除以二。按 run 等权平均，依次报 short、middle、broad、long。'
    '报最小指标对应块长 best 和 84 点指标严格大于 56 点指标的 run 数 above。能否推断平均越久，读数越稳定？',
    '说明最小指标和更长块反弹，否定简单的单调规律。',
    '周期分量可能因块长接近周期而被平均消去，另一个块长残留不同相位。也接受能解释非单调性的其他机制。',
    '长块可用差分少，相邻差分还共享读数，不能把一次最小值当成普遍最佳块长。',
    '新 run 比较多个块长及起始相位或改变周期，指定评价用的独立稳定性指标和改判条件。')

    def paired(rows):
        history = defaultdict(list)
        for run, t, y in indexed(rows):
            h = history[run]
            if t > 61:
                yield run, t, y, h[-1], h[-61]
            h.append(y)

    d = c.table(source, 'run t y near lagged', paired, note+'Include t>61 with lags 1 and 61.')
    trips = group(d, lambda r: r[0])
    errors = {k: [mean(abs(r[2]-r[k]) for r in rows) for rows in trips.values()] for k in [3, 4]}
    deltas = [x-z for x, z in zip(errors[3], errors[4])]
    c.add(dict(last=mean(errors[3]), cycle=mean(errors[4]), better=sum(v > 0 for v in deltas),
               worst=min(deltas), runWorst=min(zip(deltas, trips))[1]), """
    with a as (select run,avg(abs(y-near)) p,avg(abs(y-lagged)) q from x group by run)
    select avg(p),avg(q),sum(p>q),min(p-q),(select run from a order by p-q,run limit 1) from a
    """, pre+'给出 t>61 的每一点以及之前第 1 和第 61 点 near、lagged，作为两种单步预测。每种预测先按 run 求平均绝对误差，再按 run 等权平均，报 last、cycle。'
    '每 run 以 near 的误差减 lagged 的误差为收益，报严格为正的 run 数 better、最小收益 worst 与对应编号 runWorst（并列取小）。'
    '若每个 run 都必须不变差，可用周期预测全面替换上点预测吗？能推广到无新输入的多步预测吗？',
    '按照最差收益判断是否全面替换，并与平均表现相比较。',
    '周期预测依赖相位重现，周期偏离、振幅衰减或慢漂会增大滞后误差，说明至少一种。',
    '这些是一点预测，每步依赖已观测历史，不能当成无新输入的多步预测实绩。',
    '独立未来批次按相同预测时点比较两者，检验最坏 run 或预先指定的容许边界并说明何时改判。')


def drying(c):
    src = 'NEGIZ4'
    pre = '喷雾干燥装置的等时距粒径读数 y，idx 是顺序。'
    d = c.table(src, 'idx y')
    y = [val for _, val in d]
    m = mean(y)
    gains = {}
    for t in range(60, len(y)-59):
        gains[t] = t*(mean(y[:t])-m)**2+(len(y)-t)*(mean(y[t:])-m)**2
    split = max(gains, key=gains.get)
    c.add(dict(cut=split, before=mean(y[:split]), after=mean(y[split:]),
               gain=gains[split], fraction=gains[split]/sum((v-m)**2 for v in y)), """
    with s as (select idx t,sum(y) over(order by idx) a,sum(y) over() b,
               count(*) over() n,sum(y*y) over() v from x),
    f as (select *,a*a/t+(b-a)*(b-a)/(n-t)-b*b/n z from s where t>=60 and n-t>=60)
    select t,a/t,(b-a)/(n-t),z,z/(v-b*b/n) from f order by z desc,t limit 1
    """, pre+'比较全表常数均值和两段均值。枚举断点使每段至少 60 行，取段内残差平方和最小时左段末行 cut（并列取最早）。'
    '报左右均值 before、after，残差平方和减少量 gain 及其占全表均值模型残差平方和的比例 fraction。'
    '拟合收益能否证明在 cut 后装置发生了一次永久性切换？讨论断点筛选的影响。',
    '结合断点、均值及改善幅度，区分单断点拟合与永久切换证据。',
    '解释启动瞬态、循环漂移或自相关如何产生看似显著的段间变化。',
    '用同一序列寻找最优断点再评价会夸大改善，未计入扫描选择。',
    '独立运行用预指定时间或外部工艺日志验证切换并跟踪是否恢复，给出反证条件。')

    def quant(rows):
        return ((r['y'], len(rs)) for v, rs in sorted(group(rows, lambda r: r['y']).items()) for r in rs[:1])

    d = c.table(src, 'y n', quant, 'Frequency table of particle size, ascending y.')
    total = sum(n for _, n in d)
    shares = [sum(n for y, n in d if y+v > 114.1)/total for v in (-0.125, 0, 0.125)]
    c.add(dict(nominal=shares[1], floor=shares[0], ceiling=shares[2], ambiguous=round(total*(shares[2]-shares[0])),
               occupied=len(d)), """
    select 1.*sum(n*(y>114.1))/sum(n),1.*sum(n*(y>114.225))/sum(n),
           1.*sum(n*(y>113.975))/sum(n),sum(n*(y>113.975 and y<=114.225)),count(*) from x
    """, '喷雾干燥粒径频数表，y 为显示值，n 为相应读数次数。每次真实值可在 y±0.125 内（含两端），不假设概率分布。'
    '计算真实粒径严格大于 114.1 的比例的紧下界 floor、紧上界 ceiling、按显示值直接计算的比例 nominal、'
    '分类不确定的读数次数 ambiguous 和不同显示值数 occupied。任意允许误差下该比例都不超 46% 才通过，能否通过？解释边界的含义。',
    '按上界判断有无保证，不把不能保证等同于真实比例必然违规。',
    '阈值附近的离散档位可使同一档的许多读数一起变类，说明要按频数加权。',
    '这是允许误差下的确定性范围，不能给出概率、置信度或未来批次保证。',
    '新批次用更高精度参照同步复测含临界档的数据，说明什么结果会改变保证或判定。')

    def history(rows):
        seq = [r['y'] for r in rows]
        for i in range(10, len(seq)):
            yield i+1, seq[i], seq[i-1], mean(seq[i-10:i])

    d = c.table(src, 'idx y recent smooth', history, 'Starting at 11, attach previous and trailing ten sample mean.')
    parts = [d[:390], d[390:]]
    err = [[sqrt(mean((r[j]-r[1])**2 for r in rows)) for j in (2, 3)] for rows in parts]
    best = 0 if err[0][0] <= err[0][1] else 1
    c.add(dict(recentTrain=err[0][0], smoothTrain=err[0][1], method=best+1, test=err[1][best],
               bias=mean(r[best+2]-r[1] for r in parts[1]), hindsight=err[1][best]-min(err[1])), """
    with g as (select idx>400 h,sqrt(avg((recent-y)*(recent-y))) a,sqrt(avg((smooth-y)*(smooth-y))) b,
               avg(recent-y) u,avg(smooth-y) v from x group by h)
    select p.a,p.b,iif(p.a<=p.b,1,2),iif(p.a<=p.b,q.a,q.b),iif(p.a<=p.b,q.u,q.v),
           iif(p.a<=p.b,q.a,q.b)-min(q.a,q.b) from g p,g q where p.h=0 and q.h=1
    """, pre+'recent（方法 1）为前一点实测，smooth（方法 2）为之前 10 点实测均值，均用于预测下一点。'
    '只用 idx≤400 选 RMSE 较低者（相等取 1），报 recentTrain、smoothTrain、所选编号 method。其余行作验证，报入选法 RMSE test、'
    '平均预测减实测 bias 及 test 减验证集两法中更小 RMSE 的 hindsight。若要一次性预报完整验证段，能照搬该误差吗？',
    '按训练误差选法，用验证表现说明单步预测质量及有无事后换法收益。',
    '解释平滑抑制噪声但滞后于真实变化，或持续性对最近点预测的好处。',
    '验证段内的实测前值对逐点滚动可用，但整段起点不可得，不能照搬。',
    '在新批次预先设定多个预测起点，固定每次可用信息比较完整路径误差并说明改判条件。')

    d = c.table(src, 'idx segment y', lambda rows: ((r['idx'], (r['idx']-1)//25+1, r['y']) for r in rows[:550]),
                'First 550 records partitioned in 22 blocks of 25.')
    values = [r[2] for r in d]
    means = [mean(r[2] for r in rows) for rows in group(d, lambda r: r[1]).values()]
    naive = stdev(values)/sqrt(len(values))
    blocked = stdev(means)/sqrt(len(means))
    c.add(dict(overall=mean(values), iid=naive, chunk=blocked, ratio=blocked/naive,
               effective=len(d)*(naive/blocked)**2), """
    with b as (select segment,avg(y) z from x group by segment),
    p as (select avg(y) m,count(*) n,sqrt((avg(y*y)-avg(y)*avg(y))/(count(*)-1)) a from x),
    q as (select sqrt((avg(z*z)-avg(z)*avg(z))/(count(*)-1)) c from b)
    select m,a,c,c/a,n*a*a/(c*c) from p,q
    """, pre+'保留前 550 点，segment 每 25 个连续点为一组。报全表均值 overall、把各点当独立时的均值标准误 iid、'
    '改把各组均值当独立时的均值标准误 chunk（均用样本标准差除以对应样本数平方根）、ratio=chunk/iid 与诊断量 effective=550/ratio²。'
    '能否把 effective 当作确切的独立试验次数？判断均值精度应如何报告。',
    '引用两种标准误与比值，说明点级精度估计可能过于乐观。',
    '正相关或工况漂移会使相邻读数共享同一偏移，组均值不按独立噪声那么快收敛。',
    '固定块长不保证组间独立，换算量不是独立重复试验的实测次数。',
    '更换块长并与独立重复运行的均值离散比较，说明支持或推翻当前精度报告的条件。')


def spectroscopy(c):
    key = 'ALVAREZ'
    p = '实验室间原子吸收强度，lab、day、slot、sample 分别为实验室、日、时段和样品编号。-999 表示未测。'
    d = c.table(key, 'lab day slot sample fe')
    cells = defaultdict(dict)
    for lab, day, slot, sample, v in d:
        if v != -999:
            cells[day, slot, sample][lab] = v
    common = [g[2]-g[1] for g in cells.values() if 1 in g and 2 in g]
    naive = [mean(g[j] for g in cells.values() if j in g) for j in (1, 2)]
    c.add(dict(raw=naive[1]-naive[0], shared=len(common), paired=mean(common),
               shift=mean(common)-naive[1]+naive[0], lower=sum(z < 0 for z in common)), """
    with a as (select * from x where fe!=-999),
    q as (select avg(iif(lab=2,fe,null))-avg(iif(lab=1,fe,null)) d from a),
    b as (select r.fe-l.fe diff from a l join a r using(day,slot,sample) where r.lab=2 and l.lab=1)
    select d,count(*),avg(diff),avg(diff)-d,sum(diff<0) from b,q
    """, p+'以实验室 2 减 1，报各自所有有效铁强度 fe 均值之差 raw，再按日、时段、样品完全配对，'
    '报配对数 shared、差均值 paired、shift=paired−raw 和严格负差数 lower。只调整样品和时段构成后，两室能否视为无偏互换？',
    '结合两种差和负差频次，说明共同单元上的偏差是否仍存在。',
    '未测组合不同会改变边际均值权重。配对仅抵消同一组合的共同影响。',
    '室间差不能指明哪室偏离真值，或共同组合无法覆盖缺测条件。',
    '分发盲编码标准样，平衡缺测组合重测，与独立真值和预定互换容差比较并给出改判条件。')

    d = c.table(key, 'lab day slot sample mg')
    spans = []
    for lab, rows in group(d, lambda r: r[0]).items():
        partial = sum(r[-1] for r in rows if r[-1] >= 0)
        missing = sum(r[-1] < 0 for r in rows)
        spans.append(((partial+8*missing)/18, (partial+18*missing)/18, lab))
    best = min(spans, key=lambda r: (-r[0], r[2]))
    rivals = [hi for _, hi, k in spans if k != best[2]]
    c.add(dict(winner=best[2], low=best[0], rival=max(rivals), margin=best[0]-max(rivals),
               possible=sum(hi >= best[0] for _, hi, _ in spans)), """
    with a as (select lab,avg(iif(mg<0,8,mg)) l,avg(iif(mg<0,18,mg)) u from x group by lab),
    b as (select * from a order by l desc,lab limit 1)
    select b.lab,b.l,max(iif(a.lab<>b.lab,a.u,null)),b.l-max(iif(a.lab<>b.lab,a.u,null)),sum(a.u>=b.l) from a,b
    """, p+'每室均有 18 个计划值，缺测镁强度 mg 只知各在 [8,18] 内。算每室计划均值上下界，'
    '报下界最大者 winner（并列取小）、其下界 low、其他室最高上界 rival、margin=low−rival 与上界不小于 low 的实验室总数 possible（含自身）。'
    '能否保证唯一最高？能否用最高强度认定最准？',
    '用余量和可能人数判断计划均值最高者是否稳健唯一。',
    '缺测同时取端点给出界，若缺测受信号大小影响，直接平均实测可能偏移。',
    '强度更高可能源于增益或背景，不等于对已知标准的准确度更高。',
    '补齐遗漏组合、盲测标准回收偏差，给出排序或准确性判断的反证。')

    d = c.table(key, 'lab day slot sample cu')
    gaps = defaultdict(list)
    for (lab, day, sample), rows in group(d, lambda r: (r[0], r[1], r[3])).items():
        a, b = sorted(rows, key=lambda r: r[2])
        if min(a[-1], b[-1]) >= 0:
            gaps[lab].append(b[-1]-a[-1])
    centers = {k: mean(v) for k, v in gaps.items()}
    c.add(dict(pairs=sum(map(len, gaps.values())), pooled=mean(sum(gaps.values(), [])),
               equal=mean(centers.values()), magnitude=mean(map(abs, centers.values())),
               rising=sum(v > 1e-9 for v in centers.values())), """
    with a as (select p.lab,q.cu-p.cu v from x p join x q using(lab,day,sample)
               where p.slot=1 and q.slot=2 and min(p.cu,q.cu)>=0),
    b as (select lab,avg(v) u from a group by lab)
    select (select count(*) from a),(select avg(v) from a),avg(u),avg(abs(u)),sum(u>1e-9) from b
    """, p+'铜强度 cu 按同室同日同样品取时段 2 减 1，仅用两次均有效的对。报总对数 pairs、逐对等权均差 pooled、'
    '先求各室均差再等权平均 equal、各室均差绝对值的等权平均 magnitude，以及均差大于 1e-9 的室数 rising。只看总体均差能否排除各室时段漂移？',
    '结合绝对与有符号指标，以及上升室数判断总体均差的局限。',
    '各室方向可抵消，完整对数不同也改变逐对平均的室权重。',
    '时段效应与进样次序、样品变化或仪器预热等可能混杂。',
    '独立日期交错进样稳定标准，比较各室方向及漂移并给出改判条件。')

    d = c.table(key, 'lab day slot sample fe cu mg')
    out = Counter()
    for rows in group(d, lambda r: r[1:4]).values():
        if any(min(r[4:]) < 0 for r in rows):
            continue
        centers = [median(v) for v in list(zip(*rows))[4:]]
        for r in rows:
            count = sum(abs(v/m-1) > 0.1 for m, v in zip(centers, r[4:]))
            out['total'] += 1
            out['single'] += count == 1
            out['multi'] += count >= 2
            out[r[0]] += count >= 2
    c.add(dict(blocks=out['total']//5, single=out['single'], multi=out['multi'],
               peak=max(out[k] for k in range(1, 6)), labs=sum(out[k] > 0 for k in range(1, 6))), """
    with a as (select *,min(min(fe,cu,mg)) over w lo from x window w as (partition by day,slot,sample)),
    b as (select *,nth_value(fe,3) over(partition by day,slot,sample order by fe rows between unbounded preceding and unbounded following) f,
             nth_value(cu,3) over(partition by day,slot,sample order by cu rows between unbounded preceding and unbounded following) c,
             nth_value(mg,3) over(partition by day,slot,sample order by mg rows between unbounded preceding and unbounded following) m
          from a where lo>=0),
    z as (select lab,(abs(fe-f)>.1*f)+(abs(cu-c)>.1*c)+(abs(mg-m)>.1*m) k from b),
    g as (select lab,count(*) n,sum(k=1) s,sum(k>=2) t from z group by lab)
    select sum(n)/5,sum(s),sum(t),max(t),sum(t>0) from g
    """, p+'只留同日同段同样品下五室三元素都有效的组合，报组合数 blocks。各组合对 fe、cu、mg 分别取五室中位数作参照。'
    '某元素与参照的绝对差严格超过参照的 10% 算异常。按实验室行统计仅一个异常 single、至少两个异常 multi，'
    '后者按室计数的最大值 peak 和非零室数 labs。多元素共异常是否足以证明共同稀释误差？',
    '用共异常次数和集中程度判断应否排查共同因素。',
    '共同稀释偏差应使读数同向且大致同比例变化，绝对阈值计数丢失这些信息。',
    '中位数含被检室且非独立真值，或完整组合筛选可能偏向稳定条件。',
    '用同批标准和独立配制交叉比对各元素有符号相对偏差，给出反驳共同稀释的结果。')


def turbine(c):
    src = 'ESPINA4'
    p = ('双转子涡轮流量计试验，y 为 Strouhal 指标的单元均值，'
         'rotor、meter、pos、flow 各按 −1/+1 编码，依次表示表内上游/下游转子、表 1/表 2、整表安装在上游/下游、低/高流量。')
    d = c.table(src, 'rotor meter pos flow y')
    effect = defaultdict(list)
    for (_, meter, flow), rows in group(d, lambda r: (r[0], r[1], r[3])).items():
        effect[meter, flow].append(sum(r[2]*r[4] for r in rows))
    a, b = (mean(effect[m, 1]) for m in [-1, 1])
    lowdiff = mean(effect[1, -1])-mean(effect[-1, -1])
    c.add(dict(first=a, second=b, interaction=b-a, low=lowdiff, triple=b-a-lowdiff), """
    with g as (select flow,meter,sum(pos*y)/2.0 v from x group by flow,meter),
    a as (select flow,sum(meter*v) z,max(iif(meter=1,v,null)) b,max(iif(meter=-1,v,null)) a from g group by flow)
    select p.a,p.b,p.z,q.z,p.z-q.z from a p,a q where p.flow=1 and q.flow=-1
    """, p+'固定表号和流量，先对两转子等权平均，再算安装位效应（下游减上游）。报高流量两表效应 first、second，'
    '两表效应之差（表 2 减表 1）在高、低流量分别为 interaction、low，及 triple=interaction−low。能否采用统一的安装位加法补偿？',
    '依据效应方向和差的差判断统一补偿的局限。',
    '流场畸变或上游尾流随流量改变，两个表的响应可不同。给出可解释交互的机制。',
    '单元均值未给出重复离散，或只有两只表无法区分型号与个体。',
    '独立重复交换安装位并对照参考流量，检验效应能否落入统一补偿的容许区间。')

    def pair(rows):
        for ids, g in group(rows, lambda r: (r['meter'], r['pos'], r['flow'])).items():
            yield *ids, *(v['y'] for v in sorted(g, key=lambda r: r['rotor']))

    d = c.table(src, 'meter pos flow up down', pair, 'Pivot rotor -1/+1 into up/down within meter, position and flow.')
    ratio = [(v-u)/(v+u) for _, _, _, u, v in d]
    center = (max(ratio)+min(ratio))/2
    c.add(dict(mid=center, worst=(max(ratio)-min(ratio))/2,
               meanError=max(abs(x-mean(ratio)) for x in ratio),
               outside=sum(abs(x-center) > .006 for x in ratio),
               span=max(ratio)-min(ratio)), """
    with a as (select (down-up)/(down+up) r from x), b as (select (min(r)+max(r))/2 c,avg(r) m from a)
    select c,max(abs(r-c)),max(abs(r-m)),sum(abs(r-c)>.006),max(r)-min(r) from a,b
    """, '同一双转子表的上游、下游转子指标均值分别为 up、down，每行一个表号×安装位×流量组合。'
    '不对称度 (down−up)/(down+up)。拟以单一常数代表全部组合并使最大绝对误差最小。报最优常数 mid、对应最大误差 worst、'
    '改取各行不对称度算术均值时的最大误差 meanError、最优方案误差严格超过 0.006 的行数 outside 及原不对称度极差 span。'
    '解释最优性、共模增益影响以及能否保证全域 0.006 容差。',
    '结合最小最大误差和越界数说明能否达标。',
    '任一常数至少离某个端点半个极差，中点能达到该下界。',
    '同一非零乘法增益在比值中约掉，但差异增益或加性零偏仍可影响。',
    '换表或改变增益，在新增工况检查最坏误差，给出会改变共模假设或容差判断的结果。')

    def rates(rows):
        for ids, g in group(rows, lambda r: (r['rotor'], r['meter'], r['pos'])).items():
            yield *ids, *(v['y'] for v in sorted(g, key=lambda r: r['flow']))

    d = c.table(src, 'rotor meter pos lo hi', rates, 'Pivot flow -1/+1 into low and high indicators.')
    factor = sum(r[3]*r[4] for r in d)/sum(r[3]**2 for r in d)
    e = [r[3]*factor-r[4] for r in d]
    c.add(dict(scale=factor, rmse=sqrt(mean(t*t for t in e)), peak=max(map(abs, e)),
               signed=mean(e), over=sum(v > 0 for v in e)), """
    with a as (select sum(hi*lo)/sum(lo*lo) s from x),
    b as (select s,s*lo-hi e from x,a)
    select s,sqrt(avg(e*e)),max(abs(e)),avg(e),sum(e>0) from b
    """, '双转子涡轮表同一转子、表号、安装位下的低流量指标均值 lo、高流量均值 hi。以全表等权过原点最小二乘拟合 hi=scale×lo。'
    '报 scale、预测减实测误差的均方根 rmse、最大绝对值 peak、均值 signed 及严格正误差数 over。若每个组合都要在 ±200 内，'
    '仅检查平均偏差是否合适？说明为何过原点拟合不保证平均偏差为零。',
    '以最大绝对误差而非仅平均误差决定全组合达标性。',
    '最小二乘使残差与 lo 加权内积为零，无截距时不强制残差和为零。',
    '指出抵消、训练集评价或只给单元均值掩盖单次误差的局限。',
    '固定比例系数，用新表或独立重复检验最差组合及容差，说明改判条件。')


def reliability(c):
    src = 'TOB201'
    pre = '电阻退化记录，temp 为摄氏温度，part 为元件号，温度和元件号联合标识一条轨迹。数值为退化百分数（30 代表 30%）。'
    d = c.table(src, 'temp part hour y')
    events = []
    for records in group(d, lambda r: r[:2]).values():
        for left, right in zip(records, records[1:]):
            if left[3] < 30 <= right[3]:
                events.append((left[2], right[2], left[2]+(30-left[3])*(right[2]-left[2])/(right[3]-left[3])))
                break
    c.add(dict(failures=len(events), meanTime=mean(z for _, _, z in events),
               early=sum(z <= 135 for _, _, z in events), certain=sum(b <= 135 for _, b, _ in events),
               possible=sum(a < 135 for a, _, _ in events)), """
    with a as (select *,lag(hour) over w h,lag(y) over w v from x window w as (partition by temp,part order by hour)),
    b as (select h,hour,h+1.*(30-v)*(hour-h)/(y-v) z,
          row_number() over(partition by temp,part order by hour) i from a where v<30 and y>=30)
    select count(*),avg(z),sum(z<=135),sum(hour<=135),sum(h<135) from b where i=1
    """, pre+'以 y 首次达到或超过 30 作为不可逆失效，hour 为小时。全表报截至末次检测失效件数 failures。仅对已失效件，在相邻检测点间线性插值，'
    '报失效时刻平均 meanTime、其中不晚于 135 小时的件数 early。放弃线性假设，仅依失效所在检测区间，全表截至 135 小时'
    '累计失效件数最少 certain、最多 possible。能把 meanTime 当平均寿命吗？',
    '区分插值结果和区间内可能范围，并结合失效件数作判断。',
    '退化速度可在检测间隔内变化，首次检测到与实际首次跨越不同。',
    '未失效件右删失，失效件均值倾向于选出较短寿命，不能代表总体。',
    '独立元件加密检测并延长随访，注明什么区间或寿命结果会改变估计。')

    def wide(rows):
        for k, records in group(rows, lambda r: (r['temp'], r['part'])).items():
            yield *k, *(v['y'] for v in sorted(records, key=lambda r: r['hour']))

    note = 'Pivot hours 24, 96, 168 into a, b, c within temperature and component.'
    d = c.table(src, 'temp part a b c', wide, note)
    e = [2*b-a-z for _, _, a, b, z in d]
    means = [mean(v for v, row in zip(e, d) if row[0] == t) for t in (105, 125)]
    c.add(dict(cool=means[0], hot=means[1], larger=sum(v > 0.000001 for v in e),
               mae=mean(map(abs, e)), peak=max(map(abs, e))), """
    with a as (select temp,(b-a)-(c-b) v from x)
    select avg(iif(temp=105,v,null)),avg(iif(temp=125,v,null)),sum(v>1e-6),avg(abs(v)),max(abs(v)) from a
    """, pre+'a、b、c 依次为第 24、96、168 小时读数。以前两点直线外推第三点，误差为预测减实测（百分点）。'
    '报 105、125 度组各自平均误差 cool、hot，全体误差大于 1e-6 的件数 larger、平均绝对误差 mae、最大绝对误差 peak。'
    '若每件都要求绝对误差不超过 1 个百分点，能据此提前结束测量吗？解释正误差对应的曲率。',
    '比较峰值与门槛，不能让组平均或总体平均替代逐件检验。',
    '两段等长，正误差表示后一段增量变小，对应向下弯曲或减速。',
    '仪器读数噪声可能形成表观曲率，或仅三个时点不能识别更长期退化形状。',
    '独立批次固定早期预测，继续对照实测，规定逐件误差或曲率判定的反证。')

    d = c.table(src, 'temp part b c', lambda r: ((t, j, b, z) for t, j, _, b, z in wide(r)),
                note+' Omit a.')
    pairs = [(b1-b2, c1-c2) for i, (t, j, b1, c1) in enumerate(d) for g, _, b2, c2 in d[:i] if t == g]
    reverse = [abs(y) for x, y in pairs if x*y < 0]
    valid = sum(x*y != 0 for x, y in pairs)
    c.add(dict(pairs=len(pairs), valid=valid, inversions=len(reverse), rate=len(reverse)/valid,
               maxGap=max(reverse)), """
    with q as (select (a.b-d.b)*(a.c-d.c) z,abs(a.c-d.c) v from x a join x d on a.temp=d.temp and a.part<d.part)
    select count(*),sum(z<>0),sum(z<0),1.*sum(z<0)/sum(z<>0),max(iif(z<0,v,null)) from q
    """, pre+'b、c 为 96、168 小时读数。各温度内枚举不重复的元件对，合并两组对数。报原对数 pairs、'
    '删去任一时刻平局后的对数 valid、余下两时刻排序相反的对数 inversions 和占有效对比例 rate、逆序对中末时刻最大绝对读数差 maxGap。'
    '能否以早期排序无误替代末期排序？对数能否视为独立样本量？',
    '用逆序占比与最大后果判断无误替代是否成立。',
    '不同元件后续退化速度不同或早期差值受噪声影响会导致交叉排序。',
    '多对共享元件，误差相关，不能按对数当独立样本量。',
    '用独立元件按温度分组前瞻复核排序，按元件而非按对取样，给出改判条件。')

    d = c.table(src, 'temp part hour y', lambda rows: ((r['temp'], r['part'], r['hour'], r['y'])
                for r in rows if r['hour'] != 96), 'First and final measurements only.')
    rates = {t: [(records[1][-1]-records[0][-1])/144 for (_, j), records in group(g, lambda r: r[:2]).items()]
             for t, g in group(d, lambda r: r[0]).items()}
    lo, hi = rates[105], rates[125]
    ratios = [mean(hi[:i]+hi[i+1:])/mean(lo) for i in range(len(hi))]
    c.add(dict(average=mean(hi)/mean(lo), typical=median(hi)/median(lo), low=min(ratios),
               high=max(ratios), nonpositive=sum(x <= 0 for x in lo+hi)), """
    with a as (select temp,part,sum(iif(hour=168,y,-y)) v from x group by temp,part),
    b as (select *,row_number() over(partition by temp order by v) r from a),
    z as (select temp,avg(v) m,avg(iif(r in (5,6),v,null)) c,min(v) l,max(v) h,sum(v<=0) n from b group by temp)
    select t.m/s.m,t.c/s.c,(10*t.m-t.h)/9/s.m,(10*t.m-t.l)/9/s.m,t.n+s.n from z s,z t where s.temp=105 and t.temp=125
    """, pre+'每条轨迹以末次 y 减首次 y 除以时间差作为平均速率。报高温组相对低温组的速率均值比 average、'
    '速率中位数比 typical（偶数取中间两值平均）、只在高温组每次删一件时均值比的最小 low 与最大 high、全表非正速率件数 nonpositive。'
    '若要求删任一高温件均至少加速 4 倍，能否接受？能把均值比直接当成寿命换算系数吗？',
    '按删一最小值判断四倍标准，结合均值比与中位数比讨论稳健性。',
    '高温可能加速老化，但用速率比换算寿命还需共同起点、同一阈值和可按时间缩放的轨迹等条件。',
    '两档温度和首末点不能识别完整温度响应或时变速率，指出一种具体风险。',
    '多档温度新元件跟踪至共同阈值，检验样本外寿命比是否等于速率换算值。')


def coating(c):
    key = 'LEIGH4'
    p = '钢基体铜铬镀层，y 是原子吸收法参考厚度，probe 是磁感应探头读数。'
    d = c.table(key, 'idx probe y')
    errors = []
    for i, u, y in d:
        others = [row for row in d if row[0] != i]
        m = mean(r[1] for r in others)
        a = mean(1/r[2] for r in others)
        b = sum((x-m)*(1/z-a) for _, x, z in others)/sum((x-m)**2 for _, x, _ in others)
        errors.append((abs(1/(a+b*(u-m))/y-1), i))
    peak, idx = min(errors, key=lambda r: (-r[0], r[1]))
    c.add(dict(worst=peak, idxWorst=idx, failed=sum(v >= .05 for v, _ in errors),
               avg=mean(v for v, _ in errors)), """
    with g as (select p.idx,p.y,p.probe t,avg(q.probe) m,avg(1./q.y) a,
        (avg(q.probe/q.y)-avg(q.probe)*avg(1./q.y))/(avg(q.probe*q.probe)-avg(q.probe)*avg(q.probe)) b
        from x p join x q on p.idx<>q.idx group by p.idx),
    h as (select idx,abs(1./((a+(t-m)*b)*y)-1) e from g)
    select max(e),(select idx from h order by e desc,idx limit 1),sum(e>=.05),avg(e) from h
    """, p+'按样品编号 idx 逐个留一，每次用其余行等权带截距最小二乘拟合 1/y 对 probe 的直线，将留出行预测取倒数回到厚度。'
    '误差定义为预测厚度与参考值的绝对差除以参考值，报最大值 worst、其编号 idxWorst（并列取小）、'
    '不满足严格小于 5% 的行数 failed 和平均误差 avg。能否在这些留出点全部达标？解释反变换敏感性。',
    '用留一最差误差和失败数判断，不以均值替代最差点。',
    '拟合倒数的损失不同于原尺度相对损失，接近零的预测倒数会放大反变换误差。',
    '在同一校准数据内留一不能检验不同基材、镀层结构或测量批次的迁移。',
    '以独立制样和参考测厚覆盖薄厚两端，冻结标定后检查逐点相对误差并给出判据。')

    d = c.table(key, 'probe y')
    bins = group(d, lambda r: int(100*r[0]+.5))
    gaps = {b: max(t[1] for t in items)-min(t[1] for t in items) for b, items in bins.items()}
    worst = max(gaps, key=gaps.get)
    pairs = [(max(r[1] for r in items), min(r[1] for r in items)) for items in bins.values()]
    c.add(dict(occupied=len(bins), merged=sum(len(items) for items in bins.values() if len(items) >= 2),
               code=worst, spread=gaps[worst], impossible=sum(.95*hi > 1.05*lo for hi, lo in pairs)), """
    with g as (select cast(100*probe+.5 as integer) k,count(*) n,max(y) h,min(y) l from x group by k)
    select count(*),sum(n*(n>=2)),(select k from g order by h-l desc,k limit 1),max(h-l),sum(h/l>1.05/.95) from g
    """, p+'旧系统只存整数码 floor(100×probe+0.5)。报有记录码数 occupied、落入非单例码的总行数 merged、'
    '码内参考厚度极差最大者 code（并列取小）和极差 spread。每码只准报一个厚度，求不存在任何公共报告值可让码内每行'
    '相对各自参考值误差均在 ±5% 内的码数 impossible。更灵活的单输入回归能解决吗？论证可行条件。',
    '用不可行码数判断量化后的单值映射能否达标。',
    '共同允许区间非空等价于 0.95×最大厚度不高于 1.05×最小厚度。',
    '同码对应多厚度的信息损失无法靠更复杂的单码函数消除。样本可行也不保证新样可行。',
    '新样同时记录原始读数、量化码和独立厚度，比较不同分辨率下的冲突和达标率，说明改判条件。')

    def adjacent(rows):
        s = sorted(rows, key=lambda r: r['probe'])
        for i, (left, right) in enumerate(zip(s, s[1:]), 1):
            yield i, left['probe'], right['probe'], left['y'], right['y']

    d = c.table(key, 'band u v a b', adjacent, 'Adjacent pairs after sorting by probe, with both response values.')
    slopes = [(abs((b-a)/(v-u)), i) for i, u, v, a, b in d]
    slope, band = min(slopes, key=lambda r: (-r[0], r[1]))
    c.add(dict(peak=slope, band=band, error=slope*.0001, typical=median(v for v, _ in slopes)*.0001,
               decreases=sum(b < a for _, _, _, a, b in d)), """
    with a1 as (select band,abs(b-a)/(v-u) s,b<a f from x),
    a2 as (select *,row_number() over(order by s) r from a1)
    select max(s),(select band from a1 order by s desc,band limit 1),.0001*max(s),
           .0001*max(iif(r=12,s,null)),sum(f) from a2
    """, '钢基体镀层的相邻标定点，每行 band 对应磁探头读数 u<v，参考厚度分别为 a、b。将厚度视为读数的分段线性函数。'
    '报最大绝对斜率 peak、对应区段编号 band（并列取小）、各段绝对斜率乘 0.0001 的最大值 error 和中位数 typical，'
    '另报厚度随读数反降的段数 decreases。仅考虑探头读数在标定域内变化不超过 0.0001，该模型能否给出厚度变化不超 2 的保证？'
    '区分最坏情形上界和实际误差。',
    '依据最大斜率给出上界，若据此声称存在越界则需有足够宽的区间或具体反例。',
    '局部区间内读数差很小但厚度有差时，斜率及读数扰动传播被放大。',
    '分段模型中的传播上界不含参考厚度误差或真实曲率，不能等同于实际测厚误差。',
    '独立密集覆盖敏感区间，用重复探头和参考测厚检验最坏变化及是否需重标。')


def timber(c):
    key = 'MANDEL8'
    p = '木材抗压强度 y，每个树号 tree 与摄氏温度 temp 组合只有两次测量的平均值。'
    d = c.table(key, 'tree temp y')
    by_tree = group(d, lambda r: r[0])
    by_temp = group(d, lambda r: r[1])
    grand = mean(r[2] for r in d)
    tree_ss = sum(len(g)*(mean(r[2] for r in g)-grand)**2 for g in by_tree.values())
    temp_ss = sum(len(g)*(mean(r[2] for r in g)-grand)**2 for g in by_temp.values())
    resid = [(abs(v-mean(r[2] for r in by_tree[i])-mean(r[2] for r in by_temp[t])+grand), i, t)
             for i, t, v in d]
    total = sum((r[2]-grand)**2 for r in d)
    high, tree, temp = min(resid, key=lambda r: (-r[0], r[1], r[2]))
    c.add(dict(treeShare=tree_ss/total, tempShare=temp_ss/total, rest=sum(v*v for v, _, _ in resid)/total,
               peak=high, idTree=tree, deg=temp), """
    with g as (select *,avg(y) over(partition by tree) a,avg(y) over(partition by temp) b,avg(y) over() m from x),
    z as (select *,abs(a+b-m-y) e from g),
    s as (select sum((a-m)*(a-m)) u,sum((b-m)*(b-m)) v,sum((y-m)*(y-m)) w from z)
    select u/w,v/w,1-(u+v)/w,e,tree,temp from z,s order by e desc,tree,temp limit 1
    """, p+'平衡两因素表，按单元均值等权，分解离总体均值的总平方和。报树主效应、温度主效应以及加性模型残差各自占比 treeShare、tempShare、rest。'
    '报最大绝对残差 peak、对应树号 idTree 与温度 deg（并列先树号再温度取小）。若逐格容差 300，可否用两主效应之和加总均值预测各格？'
    '能否认定残差全是互作？',
    '对比总体解释比例与最大局部误差，按逐格容差作判断。',
    '加性模型假定不同树的温度曲线平行，温度敏感性依树而变会形成系统残差。',
    '表内只有均值，无格内重复离散，难分互作与测量噪声。',
    '新树各温度随机分配独立试件并保留单件值，对照误差与格内离散，说明如何改判。')

    def wide(rows):
        for k, g in group(rows, lambda r: r['tree']).items():
            yield k, *(r['y'] for r in sorted(g, key=lambda r: r['temp']))

    d = c.table(key, 'tree cold zero room warm hot', wide, 'Pivot temperature in ascending order per tree.')
    values = {r[0]: r[1:] for r in d}
    maxima = list(map(max, zip(*values.values())))
    regret = {i: max((m-y)/m for m, y in zip(maxima, ys)) for i, ys in values.items()}
    chosen = min(regret, key=regret.get)
    avg = max(values, key=lambda i: mean(values[i]))
    c.add(dict(average=avg, robust=chosen, loss=regret[chosen], baseline=regret[avg],
               penalty=mean(values[avg])-mean(values[chosen])), """
    with a as (select *,(cold+zero+room+warm+hot)/5. m,
             max(1-1.*cold/max(cold) over(),1-1.*zero/max(zero) over(),1-1.*room/max(room) over(),
             1-1.*warm/max(warm) over(),1-1.*hot/max(hot) over()) r from x),
    b as (select * from a order by m desc,tree limit 1),
    c as (select * from a order by r,tree limit 1)
    select b.tree,c.tree,c.r,b.r,b.m-c.m from b,c
    """, '木材强度按树号 tree 列出 −20、0、20、40、60 度的两次测量均值，依次为 cold、zero、room、warm、hot。'
    '每个温度的遗憾值为该温度下（全表最佳强度减此树强度）除以该温度全表最佳强度，若只能选一棵，报五温等权平均强度最高树号 average，'
    '最大遗憾最小树号 robust（并列取小），两者的最大遗憾分别记 baseline、loss，以及采用后者损失的平均强度（原单位）penalty。'
    '若环境频率未知而在意相对各温最佳值的最坏短板，该选谁？和保障最低绝对强度有何区别？',
    '按最小最大遗憾选择，量化相对均值方案的权衡。',
    '最小最大遗憾随各温最佳基准变化，最大化最低绝对强度只关心各树最弱格。',
    '试样均值上的选择不保证同一来源新料或个体下尾，或未覆盖温度的表现。',
    '新料在各温独立比较两种方案和当温候选，按最坏遗憾是否反转决定。')

    d = c.table(key, 'tree temp y', lambda rows: ((r['tree'], r['temp'], r['y']) for r in rows if 0 <= r['temp'] <= 40),
                'Retain 0, 20, 40 Celsius only.')
    contrast = [g[0][2]+g[2][2]-2*g[1][2] for g in group(d, lambda r: r[0]).values()]
    total = abs(sum(contrast))
    null = [0]
    for v in contrast:
        null = [k+z for k in null for z in (-v, v)]
    count = sum(abs(v) >= total for v in null)
    c.add(dict(bend=mean(contrast), upward=sum(v > 0 for v in contrast), extreme=count,
               exact=count/len(null), chord=mean(contrast)/2), """
    with recursive z as (select tree,sum(iif(temp=20,-2*y,y)) v from x group by tree),
    signs(d) as (values(1),(-1)),
    seq(i,s) as (values(0,0) union all select i+1,s+d*v from seq join z on tree=i+1 cross join signs),
    a as (select avg(v) m,sum(v>0) p,abs(sum(v)) lim from z)
    select m,p,sum(abs(s)>=lim),avg(abs(s)>=lim),m/2 from seq,a where i=10
    """, p+'每树算 0 度强度加 40 度强度再减两倍 20 度强度，报均值 bend、正值树数 upward。'
    '对每树差分别乘 ±1，穷举所有符号向量，报新总和的绝对值至少与原总和一样大的向量数 extreme 和比例 exact。'
    '另报用两端直线插值预测 20 度的平均预测减实测 chord。用 0.05 水平判断线性偏离，说明这种符号翻转检验需要什么假设。',
    '结合双侧比例与曲率方向解释线性偏离证据。',
    '二阶差消去树内常数和线性项，正值表示中点低于弦线，插值偏差为其一半。',
    '需要零假设下树间可独立翻号，例如独立且各自零对称，仅平均为零不够。',
    '另取独立树和试件增加中间温度，比较预定曲率及插值偏差，说明改判条件。')

    d = c.table(key, 'tree a b', lambda rows: ((i, r, h) for i, _, _, r, _, h in wide(rows)),
                'Match 20 and 60 Celsius within each tree.')
    errors = []
    for k, a, b in d:
        pool = [v for i, *v in d if i != k]
        errors.append((a+mean(v-u for u, v in pool)-b, a*mean(v/u for u, v in pool)-b))
    x, y = zip(*errors)
    c.add(dict(add=sqrt(mean(v*v for v in x)), scale=sqrt(mean(v*v for v in y)),
               wins=sum(abs(i) < abs(j) for i, j in errors), highAdd=max(map(abs, x)), highScale=max(map(abs, y))), """
    with g as (select *,a-b+(sum(b-a) over()-(b-a))/9. u,
            a*(sum(1.*b/a) over()-1.*b/a)/9.-b v from x)
    select sqrt(avg(u*u)),sqrt(avg(v*v)),sum(abs(u)<abs(v)),max(abs(u)),max(abs(v)) from g
    """, '每棵树 tree 有 20、60 摄氏度的木材抗压强度均值 a、b。逐树留一，两种方法从 a 预测 b，一种加上其余树 b−a 的均值，另一种乘以其余树 b/a 的均值。'
    '报全表留出 RMSE add、scale，加法绝对误差严格较小的树数 wins，最大绝对误差 highAdd、highScale。'
    '若按平均平方误差选法，是否也保证最坏误差更小、每棵都获益？解释两种方法的材料假设。',
    '依据 RMSE、峰值与逐树胜数逐项判断三种口径。',
    '解释温升导致固定强度损失与按初始强度同比例折减的区别。',
    '同一小批树上留一验证训练集高度重合，或不能据此断言其他树种和含水率表现。',
    '固定两条预测规则在独立树上配对测强，控制含水率等，检验平均与尾部表现是否支持选择。')


def resistance(c):
    src = 'LASHMORE'
    pre = ('电沉积与电阻率扫描，y 是响应的百分变化，field 是场强，idx 是原记录序号。'
           '按原序前 157 点和余下各点分为去程与返程。')
    d = c.table(src, 'idx field y')
    integrals = []
    for rows in (d[:157], d[157:]):
        integrals.append(sum((x2-x1)*(y2+y1)/2 for (_, x1, y1), (_, x2, y2) in zip(rows, rows[1:])))
    a, b = integrals
    bridge = lambda p, q: (q[1]-p[1])*(p[2]+q[2])/2
    closure = bridge(d[156], d[157])+bridge(d[-1], d[0])
    c.add(dict(outbound=a, inbound=b, joins=closure, loop=a+b+closure, ratio=abs(a+b+closure)/(abs(a)+abs(b))), """
    with v as (select idx,field f,y,
        lead(field,1,firstf) over(order by idx) g,lead(y,1,firsty) over(order by idx) z
        from (select *,first_value(field) over(order by idx) firstf,first_value(y) over(order by idx) firsty from x)),
    g as (select case when idx in(157,312) then 0 when idx<157 then 1 else 2 end k,sum((g-f)*(y+z)*.5) v
          from v group by k)
    select a.v,b.v,j.v,a.v+b.v+j.v,abs(a.v+b.v+j.v)/(abs(a.v)+abs(b.v)) from g a,g b,g j
    where a.k=1 and b.k=2 and j.k=0
    """, pre+'每相邻对以梯形法算 y 对 field 的有向积分，保留场差符号。报两程各自内部积分 outbound、inbound，'
    '以及连接去程末点到返程首点、返程末点到去程首点的两段积分之和 joins，闭合全程积分 loop 和 |loop|/(|outbound|+|inbound|) 的 ratio。'
    '若有向面积小，能否排除局部路径依赖？能否直接解释为每圈耗散能量？',
    '引用两个方向和抵消后的结果判断有向面积大小。',
    '正负局部面积可相互抵消，或对称的双峰错位在两侧贡献相反，小积分不足以排除路径依赖。',
    '响应为百分变化，缺少与场强构成能量的共轭量或物理换算依据。',
    '独立重复双向扫描，在同一场强逐点比较方向差，控制速率或漂移并说明改判条件。')

    def steps(rows):
        for r in rows:
            yield 1 if r['idx'] <= 157 else 2, r['idx'], r['field'], r['y']

    d = c.table(src, 'branch idx field y', steps, 'Define branch 1 on source rows 1..157 and 2 otherwise.')
    zeroes = defaultdict(list)
    for (i, _, u, a), (j, _, v, b) in zip(d, d[1:]):
        if i == j and a*b < 0:
            zeroes[i].append(u+(v-u)*(-a)/(b-a))
    centers = [mean(zeroes[j]) for j in (1, 2)]
    widths = [abs(z[0]-z[1]) for z in zeroes.values()]
    c.add(dict(left=centers[0], right=centers[1], split=centers[1]-centers[0],
               shift=mean(centers), width=max(widths)), """
    with a as (select *,lag(y) over w v,lag(field) over w f from x window w as (partition by branch order by idx)),
    b as (select branch,(f*y-v*field)/(y-v) z from a where y*v<0),
    g as (select branch,(max(z)+min(z))/2 u,max(z)-min(z) h from b group by branch)
    select x.u,y.u,y.u-x.u,(x.u+y.u)/2,max(x.h,y.h) from g x,g y where x.branch=1 and y.branch=2
    """, pre+'branch=1 去程，2 返程。各程内相邻 y 严格异号时线性插值得到零交叉场强。'
    '每程两个交叉位置的中点代表该程峰中心，距离为峰宽。报两程中心 left、right，split=right−left、两中心平均 shift 和较大峰宽 width。'
    '若所有场强读数同加一个未知常数，哪些量仍可靠？能否用这个常数解释两峰分离？',
    '结合峰位置和间距判断单一共同偏移能否造成分离。',
    '共同加法偏置平移两个中心及其平均，在差值与宽度中相消。',
    '区分插值定义的中心与真实峰顶，或不同方向的动态延迟、漂移也能造成分离。',
    '用独立校准的场强记录、改变速率或反转扫描次序，给出区分固定偏置与方向效应的结果。')

    d = c.table(src, 'field y', lambda rows: ((r['field'], r['y']) for r in rows[:157]), 'First sweep only.')
    widths = [abs(u-v) for (u, _), (v, _) in zip(d, d[1:])]
    row = mean(y for _, y in d)
    weighted = sum(w*(a+b)/2 for w, (_, a), (_, b) in zip(widths, d, d[1:]))/sum(widths)
    c.add(dict(rows=row, space=weighted, diff=row-weighted, central=mean(abs(x) <= .1 for x, _ in d),
               extent=.2/(max(x for x, _ in d)-min(x for x, _ in d))), """
    with v as (select *,abs(field-lag(field) over w) dx,(lag(y) over w+y)/2 val from x window w as (order by rowid)),
    g as (select avg(y) m,sum(val*dx)/sum(dx) s,avg(abs(field)<=.1) c,.2/(max(field)-min(field)) f from v)
    select m,s,m-s,c,f from g
    """, '电阻率扫描一次去程，y 是响应百分变化，field 是场强，按原行序。报等行均值 rows，'
    '相邻 y 均值用相邻场差的绝对值加权得到的均值 space，diff=rows−space，|field|≤0.1 的行数比例 central，'
    '以及 [−0.1,0.1] 宽度占全场极差的比例 extent。若目标是场强均匀分布的平均响应，该选哪一个？重复采样同一场强有何影响？',
    '按目标分布选取场差加权结果，引用差异及中心占比。',
    '高密度区在按行平均中过重，在本表联系中心响应与偏差方向解释。',
    '重复点给等行均值加权，但零间距不增积分宽度，端点值仍可能影响邻段。',
    '在独立等场差网格采集，比较两估计与参照平均，说明哪种结果会动摇推荐。')


def cobot(c):
    key = 'ur3'
    pre = 'UR3 协作机器人日志，idx 是记录序号，cycle 是原循环标签。'
    d = c.table(key, 'idx cycle stop lost')
    blocks = []
    for row in d:
        if not blocks or row[1] != blocks[-1][-1][1]:
            blocks.append([])
        blocks[-1].append(row)

    def overlap(g):
        return any(r[2] == 1 for r in g) and any(r[3] == 1 for r in g)

    labels = group(d, lambda r: r[1])
    c.add(dict(missing=sum(s < 0 for _, _, s, _ in d), same=sum(s == l == 1 for _, _, s, l in d),
               labels=len(labels), byLabel=sum(map(overlap, labels.values())),
               segments=len(blocks), bySegment=sum(map(overlap, blocks))), """
    with a as (select *,cycle is not lag(cycle) over(order by idx) f from x),
    b as (select *,sum(f) over(order by idx) j from a),
    q as (select max(stop)=1 and max(lost)=1 v from x group by cycle),
    r as (select max(stop)=1 and max(lost)=1 v from b group by j)
    select sum(stop=-1),sum(stop=1 and lost=1),(select count(*) from q),(select sum(v) from q),
           (select count(*) from r),(select sum(v) from r) from x
    """, pre+'stop=1 表示保护停机，−1 未测，lost=1 表示抓取丢失。未测不作阳性，但保留其行、标签和其他信号。'
    '报 stop 未测行数 missing 和同时两阳性行数 same。再分别用相同 cycle 的全部行、按 idx 连续相同 cycle 的极大段分组。'
    '报组数 labels、segments，及各组内两标志各至少一次阳性的组数 byLabel、bySegment。能由这些计数确定两事件同时发生或先后因果吗？',
    '用同一行与两种组级结果区分同时标记和共现。',
    '标签可在不连续段中复用，合并后可将相隔记录当成同组。不预设这一定改变共现数。',
    '未测不等于未发生，同组也不保证物理同步、事件顺序或因果。',
    '独立同步日志或视频按真实循环编号对齐带时标的起点，以先后分布和对照检验共现解释。')

    d = c.table(key, 'idx ms lost')
    pieces = [(next_ms-ms, lost) for (_, ms, lost), (_, next_ms, _) in zip(d, d[1:])]
    total = sum(v for v, _ in pieces)
    observed = sum(v for v, _ in pieces if v <= 2000)
    events = sum(v for v, flag in pieces if v <= 2000 and flag)
    c.add(dict(naive=sum(v*l for v, l in pieces)/total, coverage=observed/total,
               local=events/observed, least=events/total, most=(events+total-observed)/total,
               gaps=sum(v > 2000 for v, _ in pieces)), """
    with d as (select lost,lead(ms) over(order by idx)-ms dt from x),
    z as (select sum(dt) n,sum(lost*dt) a,sum(iif(dt<=2000,dt,0)) m,sum(iif(dt<=2000,lost*dt,0)) v,
         sum(dt>2000) g from d)
    select 1.*a/n,1.*m/n,1.*v/m,1.*v/n,1.-1.*(m-v)/n,g from z
    """, '夹具日志，idx 有序，ms 是毫秒，lost=1 是抓取丢失标志。相邻行界定区间，全时段从首行到末行。'
    '每段取左端状态恒定，报时间加权阳性比例 naive。若只在时长≤2000 毫秒的段保留该假设，其他长段状态完全未知，'
    '报长段数 gaps、可信时长占比 coverage、可信段内时间加权阳性比例 local、全时段阳性时间比例的紧界 least 和 most。'
    '若以 5% 为全时段日志审查线，能否确认超线？',
    '按全时段上下界判断能否确认超线，区分局部比例。',
    '解释用短时测点代表整个长缺口的左端保持会产生极大权重或方向性偏差。',
    '即便短段可信，缺口是否处于停机、运行或异常状态仍未知，不能按可见时段外推。',
    '用独立持续采集的带时标夹具信号补核缺口，按全时长重算并说明改判条件。')

    def complete(rows, *fields):
        for r in rows:
            if r['stop'] >= 0:
                yield tuple(r[f] for f in fields)

    filtered = 'Keep rows with a recorded protective stop flag. '
    d = c.table(key, 'idx cycle amp speed', lambda rows: complete(rows, 'idx', 'cycle', 'amp', 'speed'),
                filtered+'Use J4 current and speed.')
    obs = defaultdict(list)
    for _, label, current, speed in d:
        obs[label, abs(speed) > .01].append(current**2)
    shared = [k for k, moving in obs if moving and (k, False) in obs]
    diffs = [mean(obs[k, True])-mean(obs[k, False]) for k in shared]
    overall = [mean(e for (k, b), v in obs.items() if b == moving for e in v) for moving in (False, True)]
    c.add(dict(raw=overall[1]-overall[0], common=len(shared), adjusted=mean(diffs), positive=sum(v > 0 for v in diffs),
               minDiff=min(diffs), maxDiff=max(diffs)), """
    with a as (select cycle,abs(speed)>.01 m,amp*amp u from x),
    b as (select cycle,m,avg(u) v from a group by cycle,m),
    g as (select p.v-q.v z from b p join b q using(cycle) where p.m and not q.m)
    select (select avg(iif(m,u,null))-avg(iif(m,null,u)) from a),count(*),avg(z),sum(z>0),min(z),max(z) from g
    """, pre+'J4 关节电流 amp、速度 speed，|speed|>0.01 记运动，其余为低速。以运动减低速，考察每行电流平方的均值差。'
    '报全表差 raw，按 cycle 标签分层后两状态俱全的标签数 common、这些标签内均值差的等权平均 adjusted、正差标签数 positive 及最小最大差 minDiff、maxDiff。'
    '能否据此判定运动导致更高的绕组发热功率？',
    '用总体、分层和正差比例或范围判断方向是否一致。',
    '焦耳热与电流平方及电阻有关。低速保持力矩也可产生显著电流。',
    '标签内姿态、负载、电阻或采样相位仍可能不同，不能单独识别速度效应。',
    '独立匹配负荷姿态、比较电阻校正后发热功率或热测量，说明什么结果会改变判断。')

    d = c.table(key, 'idx ms temp stop', lambda rows: complete(rows, 'idx', 'ms', 'temp', 'stop'),
                filtered+'Use J4 temperature and stop status.')
    split = max(range(1, len(d)), key=lambda j: d[j][1]-d[j-1][1])
    left, right = d[:split], d[split:]
    def diff(data):
        return mean(t for _, _, t, s in data if s)-mean(t for _, _, t, s in data if not s)
    c.add(dict(restart=right[0][0], support=min(r[2] for r in right)-max(r[2] for r in left),
               pooled=diff(d), before=diff(left), after=diff(right), equal=(diff(left)+diff(right))/2), """
    with g as (select idx,ms-lag(ms) over(order by idx) gap from x),
    z as (select idx k from g order by gap desc,idx limit 1),
    a as (select idx>=k block,temp,stop from x,z),
    b as (select avg(temp*(1.0)) filter(where stop=1)-avg(temp) filter(where stop=0) v from a group by block),
    f as (select avg(iif(stop,temp,null))-avg(iif(stop,null,temp)) v from a)
    select k,min(iif(block,temp,null))-max(iif(block,null,temp)),(select v from f),
           avg(iif(block or not stop,null,temp))-avg(iif(block or stop,null,temp)),
           avg(iif(not block or not stop,null,temp))-avg(iif(not block or stop,null,temp)),(select avg(v) from b)
    from a,z
    """, '协作机器人日志，按 idx 排序，在毫秒时标 ms 的最大相邻缺口处分两段，报后段首行 idx 为 restart 和'
    '后段最小 J4 温度 temp 减前段最大温度 support。计算保护停机标志 stop=1 行与 stop=0 行的温度均值差（1 减 0），'
    '分别报全表 pooled、前段 before、后段 after、两段差的简单平均 equal。高温是否足以解释停机？讨论温度覆盖与时间方向。',
    '结合段间温度范围分离及段内外差异判断高温解释是否充分。',
    '随运行升温、热惯性或任务阶段变化能造成历时混杂，指出一种具体途径。',
    '两段温度支持不重叠，或同一行温度未必先于停机，说明对因果判断的影响。',
    '独立任务周期匹配载荷和时长，在重叠温区比较停机前温度，说明会推翻温度解释的结果。')

    d = c.table(key, 'idx cycle tool lost', lambda rows: complete(rows, 'idx', 'cycle', 'tool', 'lost'),
                filtered+'Use tool current and grip-loss status.')
    episodes = []
    for row in d:
        if not episodes or row[1] != episodes[-1][-1][1]:
            episodes.append([])
        episodes[-1].append(row)
    matrix = Counter((max(r[2] for r in g[:5]) >= .5, max(r[3] for r in g[5:]))
                     for g in episodes if len(g) > 5 and not any(r[3] for r in g[:5]))
    tp, fp, fn, tn = (matrix[key] for key in [(True, 1), (True, 0), (False, 1), (False, 0)])
    c.add(dict(eligible=tp+fp+fn+tn, flagged=tp+fp, hits=tp, precision=tp/(tp+fp), recall=tp/(tp+fn),
               net=3*tp-fp), """
    with a as (select *,lag(cycle) over(order by idx) p from x),
    b as (select *,sum(cycle is not p) over(order by idx) j from a),
    d as (select *,row_number() over(partition by j order by idx) rn from b),
    z as (select j,max(iif(rn<=5,tool,null))>=.5 f,max(iif(rn>5,lost,null)) y from d
          group by j having count(*)>5 and max(iif(rn<=5,lost,null))=0)
    select count(*),sum(f),sum(f*y),1.*sum(f*y)/sum(f),1.*sum(f*y)/sum(y),sum(iif(y,3,-1)*f) from z
    """, pre+'按 idx 顺序，以相同 cycle 的极大连续段为单位，忽略序号跳号。段长必须超过 5 行且前 5 行均无抓取丢失（lost=0）。'
    '若前 5 行的工具电流 tool 最大值≥0.5，则标记此段交人工复盘。阳性定义为该段剩余行出现 lost=1。'
    '报合格段数 eligible、标记段数 flagged、命中阳性段数 hits、阳性预测值 precision、召回率 recall、'
    '相对从不标记的净收益 net（每命中 +3，每误标 −1）。若净收益须为正，能否推荐？部署时哪些筛选条件在决策点可能尚未知？',
    '以净收益、查准或召回表现论证取舍。',
    '工具电流峰可能反映正常夹持动作或负载变化，与后续丢失并非一一对应。',
    '第五行时段是否还有后续行尚未知，用完整段长筛选可能产生前视偏差。',
    '在新日志中按实际可见历史在线标记，单独处理未完成段，比较净收益与不标记并给出改判条件。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true', help='Only use verified local downloads.')
    args = parser.parse_args()
    CACHE.mkdir(parents=True, exist_ok=True)
    suite = Suite(args.offline)
    for section in (epitaxy, drying, spectroscopy, turbine, reliability, coating, timber, resistance, cobot):
        section(suite)
    suite.finish()


if __name__ == '__main__':
    main()
