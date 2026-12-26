"""Build the held-out industrial decisions and check every scalar against a separate SQL query."""
import argparse
from collections import Counter, defaultdict
from contextlib import closing
import csv
from hashlib import sha256
from itertools import combinations, product
import json
from math import exp, isclose, isfinite, log, sqrt
from pathlib import Path
import sqlite3
import ssl
from statistics import fmean as mean, median, stdev, variance
from tempfile import TemporaryDirectory
from time import sleep
from urllib.request import Request, urlopen

OUT = Path(__file__).resolve().parents[3] / 'build/clarity/industry'
RAW = OUT / 'raw'
NIST = 'https://www.itl.nist.gov/div898/software/dataplot/'
# Source name, attribution, source columns (in order), rows, bytes and SHA-256.
SOURCES = {
    'KAHN': ('Steel axle eddy current measurements', 'Eric Lagergren & Arnold Kahn',
             'z f sz sf d h p', 72, 4552, '8487b99d7654bbaa3aae5577e0bc7e68b83aefa0a4c0823cc72a662ade008a1c'),
    'VANGEL34': ('Graphite/epoxy composite tensile strength', 'MIL-Handbook-17 Coordination Group, 1994',
                 'y g p b yr mo dy', 130, 7565, 'cdb4f90afc81f9266962691346eb5e36defaae632e3dd49a96073af867dccddc'),
    'STUTZ86': ('Cement reference material phase measurements', 'NIST Building and Fire Research Lab, Stefan Leigh',
                'a b f c m lab', 46, 3200, 'aaa28d973895c87fd073b5280b8f4466e571aa43586c710e660fdd0b5098be5a'),
    'OCHOA2': ('Gas metal arc welding spatter', 'Juan E. Ochoa-Saldivar',
               'burn grade face path small med big total v w s a b d o g seq', 35, 4575,
               'e402b8bce2cb58e405b02b3628b1d568b7daac5f4523e5ba9da26b28aeccc1ce'),
    'ROSSIT15': ('Roof tape seam strength', 'Walt Rossiter & Jim Lechner, 1995',
                 'y t r g k', 88, 5153, 'cd62d4dfabb428af7ae604604530741a1446eac0723faeff30642cba52cc176b'),
    'NELSON': ('Breakdown voltage after accelerated ageing', 'Wayne Nelson, IEEE Trans. Reliability R-30 (1981), 149–155',
               'y w c', 128, 5522, 'eae4c2ab700377901c0857cabf528c9772c4b9477c8065a8743af92dd1dac4f5'),
    'NELS393': ('Class-H motorette turn failures', 'Wayne Nelson, Accelerated Testing (1990), Table 5.1, p. 393',
                't tag c motor', 40, 2551, 'b42662eec3cd8eab519b8710f17f5f62fa866cd9eb9c67bb5aade504e3f3f279'),
    'MATTINGL': ('Interlaboratory flow meter comparison', 'George Mattingly, March 1993',
                 'a b lab', 18, 1154, '7f8564b62d22a00a0d7d2cecfeeedc715a2225f2893e8665ef50c272fd9dc896'),
    'MCCOOL82': ('Rolling contact fatigue lives of steels', 'Brown & Potts, AFAPL-TR-77-26 via McCool (2012) p. 238',
                 'a b c d e', 10, 999, 'b6d1c8a80bb6b7092b434510c5ba62f8a9fefcc21716c881e79fb49903e2b742'),
}


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def fetch(url, size):
    ctx = ssl.create_default_context()
    if Path('/etc/ssl/cert.pem').is_file():
        ctx.load_verify_locations('/etc/ssl/cert.pem')
    for attempt in range(3):
        try:
            req = Request(url, headers={'User-Agent': 'Nexo-research/1.0'})
            with urlopen(req, context=ctx, timeout=45) as stream:
                check(stream.url.startswith('https://'), 'unsafe redirect')
                return stream.read(size + 1)
        except OSError:
            if attempt == 2:
                raise
            sleep(2**attempt)


def digest(data):
    return sha256(data).hexdigest()


def number(s):
    n = float(s)
    return int(n) if n.is_integer() else n


def source(key, offline):
    title, by, columns, count, size, expected = SOURCES[key]
    path = RAW / (key + '.DAT')
    url = NIST + 'data/' + path.name
    if not offline and not path.exists():
        data = fetch(url, size)
        check(len(data) == size and digest(data) == expected, 'changed upstream ' + key)
        with TemporaryDirectory(dir=RAW) as tmp:
            temp = Path(tmp) / path.name
            temp.write_bytes(data)
            temp.replace(path)
    check(path.is_file() and path.stat().st_size == size, 'missing or truncated ' + key)
    data = path.read_bytes()
    check(digest(data) == expected, 'corrupt ' + key)
    skip = 50 if key == 'OCHOA2' else 25
    fields = columns.split()
    rows = [dict(zip(fields, map(number, line.split()), strict=True))
            for line in data.decode('ascii').splitlines()[skip:] if line.strip()]
    check(len(rows) == count, 'bad source row count ' + key)
    meta = dict(sourceId='nist-' + key.lower(), sourceName=title, author=by,
                sourcePage=NIST + 'datasets.htm', url=url, archive=path.name, bytes=size, sha256=expected,
                license='NIST public information, subject to individual notices',
                licenseUrl='https://www.nist.gov/copyrights-disclaimers', sourceColumns=fields, headerLines=skip)
    return meta, rows


def group(rows, key):
    result = defaultdict(list)
    for row in rows:
        result[key(row)].append(row)
    return result


def sql_check(path, query, answers):
    with closing(sqlite3.connect(':memory:')) as db, path.open(newline='', encoding='ascii') as f:
        for name, func in [('ln', log), ('sqrt', sqrt), ('exp', exp)]:
            db.create_function(name, 1, func)
        db.execute('pragma temp_store=memory')
        reader = csv.reader(f)
        names = next(reader)
        db.execute('create table x (' + ','.join(n + ' numeric' for n in names) + ')')
        db.executemany('insert into x values (' + ','.join('?' * len(names)) + ')', reader)
        result = db.execute(query).fetchall()
    check(len(result) == 1, 'bad query shape ' + path.name)
    for (key, v), z in zip(answers.items(), result[0], strict=True):
        check(z is not None and isfinite(v) and (z == v if type(v) is int else isclose(z, v, abs_tol=1e-8, rel_tol=1e-11)),
              f'{path.name} failed independent check for {key}: {v} vs {z}')


class Cases:
    def __init__(self, offline):
        self.data = {k: source(k, offline) for k in SOURCES}
        self.tasks, self.audit = [], []

    def table(self, key, fields, transform=None, note=''):
        meta, rows = self.data[key]
        label = f'i{len(self.tasks)+1:02d}'
        self.path = OUT / (label + '.csv')
        names = fields.split()
        check(len(set(names)) == len(names) and all(n.isalpha() and n.isascii() for n in names), 'bad columns')
        with self.path.open('w', newline='', encoding='ascii') as f:
            writer = csv.writer(f, lineterminator='\n')
            writer.writerow(names)
            if transform:
                check(note, 'missing provenance')
                writer.writerows(transform(rows))
            else:
                writer.writerows([r[n] for n in names] for r in rows)
        raw = self.path.read_bytes()
        check(len(raw) <= 12 * 1024**2 and csv.Sniffer().has_header(raw[:8192].decode('ascii')), label + ' csv')
        with self.path.open(newline='', encoding='ascii') as f:
            reader = csv.reader(f)
            check(next(reader) == names, label)
            table = [tuple(map(number, row)) for row in reader]
        check(0 < len(table) <= 500000 and all(len(r) == len(names) and all(map(isfinite, r)) for r in table), label)
        self.audit.append(dict(id=label, source=meta, members=[meta['archive']], columns=names, rows=len(table),
                               projection=note or 'Select named source columns in original row order.',
                               bytes=len(raw), sha256=digest(raw)))
        return table

    def add(self, expected, query, question, action, mechanism, scope, test):
        item = self.audit[-1]
        tag, data = item['id'], item['source']
        check(len(self.tasks)+1 == len(self.audit) and 4 <= len(expected) <= 7, tag)
        check(all(k in question for k in expected) and len({action, mechanism, scope, test}) == 4, tag)
        sql_check(self.path, query, expected)
        prompt = ('对附件整表计算，不抽样。' + question +
                  '只返回一个 JSON 对象，含数值键 ' + '、'.join(expected) +
                  ' 和字符串键 diagnosis。计数和编号用整数，比例用小数，其他数值给原值或至少保留六位小数，中途不舍入。'
                  'diagnosis 用中文引用关键结果作出取舍，解释题中机理和证据局限。为该判断或机理假说设计独立验证，写清对照、观测量及会迫使你改判的结果。')
        check(len(prompt) < 1500, tag + ' length')
        self.tasks.append(dict(id=tag, domain='industry', sourceId=data['sourceId'], sourceName=data['sourceName'],
                               url=data['url'], csv=self.path.name, rows=item['rows'], sha256=item['sha256'],
                               question=prompt, questionSha256=digest(prompt.encode()), expected=expected,
                               tolerance={k: 0 if type(v) is int else 1e-5 for k, v in expected.items()},
                               rubric=[action, mechanism, scope, test + '接受同等判别力的方案。']))

    def finish(self):
        counts = Counter(t['sourceId'] for t in self.tasks)
        check(len(self.tasks) == len(self.audit) == 35 and 8 <= len(counts) == len(SOURCES)
              and max(counts.values()) <= 5, 'incomplete group')
        check(all(len({t[k] for t in self.tasks}) == 35 for k in ('id', 'sha256', 'questionSha256')), 'duplicates')
        for name, entries in [('manifest', self.tasks), ('provenance', self.audit)]:
            output = OUT / (name + '.tmp')
            output.write_text(json.dumps(entries, allow_nan=False, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
            output.replace(OUT / (name + '.json'))
        print(len(counts), 'datasets,', len(self.tasks), 'tasks,', sum(len(t['expected']) for t in self.tasks), 'checks')


def axles(c):
    src = 'KAHN'
    pre = '钢轴涡流检测，d 为标称硬化深度，h 为炉次，读数和深度沿用各自原表单位。'
    data = c.table(src, 'd h z f')
    errors = {}
    for j, furnace in product((2, 3), (1, 2, 3)):
        train = [r for r in data if r[1] != furnace]
        xm, ym = mean(r[j] for r in train), mean(r[0] for r in train)
        slope = sum((r[j]-xm)*(r[0]-ym) for r in train)/sum((r[j]-xm)**2 for r in train)
        errors[j, furnace] = [ym + slope*(r[j]-xm) - r[0] for r in data if r[1] == furnace]
    loss = {k: sqrt(mean(e*e for e in v)) for k, v in errors.items()}
    worst = [max(loss[j, h] for h in (1, 2, 3)) for j in (2, 3)]
    j = 2 + worst.index(min(worst))
    h = max((1, 2, 3), key=lambda h: loss[j, h])
    c.add(dict(zMax=worst[0], fMax=worst[1], channel=j-1, furnace=h, bias=mean(errors[j, h]),
               tail=sum(abs(v) > .5 for v in errors[j, h])),
          """with units as (select 1 j,z u,d,h from x union all select 2,f,d,h from x),
          train as (select j,q,avg(u) a,avg(d) b,(avg(u*d)-avg(u)*avg(d))/(avg(u*u)-avg(u)*avg(u)) k
          from units cross join (select distinct h q from x) where h<>q group by j,q),
          err as (select j,h,b+k*(u-a)-d e from units join train using(j) where h=q),
          scores as (select j,h,sqrt(avg(e*e)) r,avg(e) bias,sum(abs(e)>0.5) n from err group by j,h),
          ranker as (select *,row_number() over(partition by j order by r desc,h) rn from scores)
          select (select max(r) from scores where j=1),(select max(r) from scores where j=2),j,h,bias,n
          from ranker where rn=1 order by r,j limit 1""",
          pre+'z 为平均峰值阻抗（通道1），f 为平均峰值频率（通道2）。逐炉留出，对每个通道用其余炉全部行以普通最小二乘拟合 d=截距+斜率×通道值，在留出炉算逐行预测减标称的均方根误差。分别报通道跨炉最大误差 zMax、fMax。选该最大值小的通道 channel，报其最差炉 furnace、该炉平均有符号误差 bias 和绝对误差>0.5 的行数 tail，并列取小编号。仅当所选最大值≤0.4 且 tail≤3 才试行统一标定。结合两通道误差解释选型、炉次影响及标称标签局限。',
          '引用两个最坏误差选择通道，并按最差炉误差和超界数决定能否统一标定。',
          '说明炉次材料成分或组织差异能经磁导率或电导率改变涡流响应，产生跨炉偏差。',
          '指出标称深度可能偏离局部实际值，留炉误差含标签偏差，不能等同于实测精度。',
          '新炉盲测并在同位置用截面硬度等独立参照定深，说明何种误差结果会改判。')

    data = c.table(src, 'h p d f sf')
    rows = []
    for (h, p), r in group(data, lambda v: v[:2]).items():
        r.sort(key=lambda v: v[2])
        for a, b in zip(r, r[1:]):
            rows.append(((b[3]-a[3])/sqrt(a[4]**2+b[4]**2), h, p, a[2]))
    s, h, p, d = min(rows)
    c.add(dict(pairs=len(rows), inverted=sum(x[0] <= 0 for x in rows), weak=sum(x[0] < 1 for x in rows),
               minimum=s, heat=h, site=p, lower=d),
          """with a as (select h,p,d,lead(f) over w-f delta,sf,lead(sf) over w u from x
          window w as(partition by h,p order by d)),
          b as (select h,p,d,delta/sqrt(sf*sf+u*u) v from a where u is not null)
          select count(*) over(),sum(v<=0) over(),sum(v<1) over(),v,h,p,d from b order by v,h,p,d limit 1""",
          pre+'p 为测点，f、sf 是峰值频率均值和标准差。各炉各测点内按 d 递增，仅配相邻档。分离度定义为高档 f 减低档 f，再除以两档 sf 平方和的平方根。报总对数 pairs、分离度≤0 的对数 inverted、<1 的对数 weak、最低分离度 minimum 及该对的 heat（h）、site（p）、lower（低档 d），并列按 h、p、低档 d 依次取小。若 inverted>0 或 weak/pairs>0.2 则不采用单调逐档识别。定位最弱档对，解释信号重叠原因及该分数能否代表显著性检验。',
          '依据倒序与弱分离比例核对识别规则，并定位最弱档对。',
          '说明相近硬化深度的电磁变化可能小于定位、组织或仪表引起的散布。',
          '区分读数标准差与均值标准误，指出缺失重复数或协方差使该分数不能充当显著性统计量。',
          '用新轴在相邻深度盲测复位重复性及误分，给出足以改变识别决定的结果。')

    data = c.table(src, 'h p d z sz')
    triplets = []
    for items in group(data, lambda v: (v[0], v[2])).values():
        u, v, w = sorted(items, key=lambda r: r[1])
        delta = v[3] - (u[3]+w[3])/2
        triplets.append((v[0], delta, sqrt(v[4]**2+(u[4]**2+w[4]**2)/4)))
    effects = [mean(d for h, d, s in triplets if h == k) for k in (1, 2, 3)]
    c.add(dict(first=effects[0], second=effects[1], third=effects[2], spread=max(effects)-min(effects),
               low=sum(d < -s for h, d, s in triplets), high=sum(d > s for h, d, s in triplets)),
          """with a as (select h,d,sum(case p when 2 then z else -z/2. end) u,
          sqrt(sum(case p when 2 then sz*sz else sz*sz/4. end)) v from x group by h,d),
          b as (select h,avg(u) y,sum(u< -v) l,sum(u>v) r from a group by h)
          select max(case h when 1 then y end),max(case h when 2 then y end),max(case h when 3 then y end),
          max(y)-min(y),sum(l),sum(r) from b""",
          pre+'p 是测点，z、sz 为峰值阻抗均值和标准差。每个 h、d 组合算位置差 U=z₂−(z₁+z₃)/2，下标为测点，参照尺度 V=√[sz₂²+(sz₁²+sz₃²)/4]。报炉1到3各自的 U 均值 first、second、third，三均值的极差 spread，以及全部组合中 U<−V 和 U>V 的个数 low、high。若 low≥12 且 spread>0.1 则分炉排查测点2。说明炉间位置差的方向，解释可能的几何效应与真实材料不均如何混杂，以及 V 的相关性假设。',
          '根据负向超界数和跨炉差异决定是否分炉排查，交代差异方向。',
          '解释探头提离或曲率变化可改变耦合，而局部硬化差异也会改变阻抗，现有位置差无法区分。',
          '指出 V 按不相关读数传播方差，共同漂移等相关项会改变该尺度。',
          '新轴交换探头或控制提离并独立测量局部硬度，写明怎样的跟随关系推翻位置异常解释。')

    def pivot(rows):
        for (h, d), values in group(rows, lambda v: (v['h'], v['d'])).items():
            yield h, d, *(r['z'] for r in sorted(values, key=lambda v: v['p']))

    data = c.table(src, 'h d za zb zc', pivot, 'Pivot impedance by locations 1, 2, 3 within each heat and depth.')

    def errors(h, threshold, votes):
        a = b = 0
        for g, d, *z in data:
            if g == h:
                passed = sum(v <= threshold for v in z) >= votes
                a += passed and d < 4.6
                b += not passed and d >= 4.6
        return 5*a+b, a, b

    options = []
    for votes, k in product((1, 2, 3), range(650, 751, 5)):
        costs = [errors(h, k/100, votes)[0] for h in (1, 2)]
        options.append((max(costs), sum(costs), -votes, k))
    worst, total, neg, k = min(options)
    _, a, b = errors(3, k/100, -neg)
    c.add(dict(votes=-neg, cut=k/100, worst=worst, total=total, escapes=a, rejects=b),
          """with recursive grid(k) as (values(650) union all select k+5 from grid where k<750),
          r as (select h,d,k,j,((za<=k/100.)+(zb<=k/100.)+(zc<=k/100.)>=j) ok from x,grid,
          (select 1 j union all select 2 union all select 3)),
          q as (select h,k,j,sum(ok and d<4.6) a,sum(not ok and d>=4.6) b from r group by h,k,j),
          best as (select k,j,max(5*a+b) m,sum(5*a+b) s from q where h<>3 group by k,j
          order by m,s,j desc,k limit 1)
          select j,k/100.,m,s,a,b from best join q using(k,j) where h=3""",
          pre+'每行 za、zb、zc 为三处的平均峰值阻抗。某处≤阈值投一张通过票，票数≥门槛则整行通过。d≥4.6 视为合格。炉1、2用于选参，炉3只测一次。阈值6.50到7.50每0.05一档，门槛1到3。每炉损失=5×不合格误放行数+合格误拒数。按训练两炉的最大损失小、损失和小、门槛大、阈值小依次择优。报门槛 votes、阈值 cut、训练最大损失 worst、训练损失和 total、炉3误放行数 escapes、误拒数 rejects。仅炉3无误放且误拒≤1 才做现场试点。结合两类代价，解释表决门槛如何影响单点噪声和局部薄弱漏检，讨论共因误差。',
          '结合炉3两类错误给出试点决定，明确误放的较高代价。',
          '说明所选全票规则可拦下一处未通过的情形，但单点噪声也可能否掉整行。较低门槛可能放过局部薄弱。',
          '明确同炉或同轴共有偏差会导致票间相关，增加票数不能消除系统误差。',
          '固定参数在额外炉次逐点核验真实深度，给出推翻试点决定的误放或误拒结果。')


def composites(c):
    src = 'VANGEL34'
    pre = '石墨纤维/环氧复材拉伸试验，y 为强度（ksi），g=1、2 为两种预浸料形态。'
    data = c.table(src, 'g b p y')
    diffs = []
    for g in (1, 2):
        rows = [r for r in data if r[0] == g]
        panels = group(rows, lambda r: r[2])
        batches = group(rows, lambda r: r[1])
        y = lambda v: mean(r[-1] for r in v)
        diffs.append((y(rows), mean(map(y, panels.values())), mean(map(y, batches.values()))))
    a, b, d = [v-w for v, w in zip(*diffs)]
    c.add(dict(coupon=a, panel=b, batch=d, shift=d-a, span=max(a, b, d)-min(a, b, d)),
          """with pavg as (select g,p,avg(y) u from x group by g,p),
          bavg as (select g,b,avg(y) u from x group by g,b),
          v as (select g,avg(y) a,(select avg(u) from pavg where g=x.g) b,
          (select avg(u) from bavg where g=x.g) d from x group by g),
          q as (select sum((3-2*g)*a) a,sum((3-2*g)*b) b,sum((3-2*g)*d) d from v)
          select a,b,d,d-a,max(a,b,d)-min(a,b,d) from q""",
          pre+'p 是板号，b 是批号，每行一个试条。采购关注随机批次。分别按试条等权、板等权（先算每板试条均值）、批等权（直接算每批试条均值）求两形态平均强度之差，方向均为1减2，报 coupon、panel、batch，再报 shift=batch−coupon 和三差极差 span。仅 batch≥15 且 span≤5 才按均值优势优先试购1。结合具体批次或差值说明权重改变的影响，以及为何难以归因于形态。',
          '用批差和极差共同判断是否试购，区分按批采购和按条汇总的目标。',
          '明确多取样的板或批在试条均值中权重更大，若强度不同会改变差异，举表内具体批次或差值为证。',
          '指出批次未跨形态配对，材料批、固化或生产时段等可与形态混杂。',
          '独立来源批内配对两形态或分块随机制造，等额取样复测，明确推翻采购结论的结果。')

    data = c.table(src, 'b p y')
    vals = [y for b, p, y in data if b == 6]
    panels = group([r for r in data if r[0] == 6], lambda r: r[1])
    ys = [[r[2] for r in rows] for rows in panels.values()]
    k, n = len(ys), len(ys[0])
    w = mean(variance(v) for v in ys)
    z = n*variance(mean(v) for v in ys)
    v = max(0., (z-w)/n)
    rho = v/(w+v)
    c.add(dict(within=w, between=z, component=v, rho=rho, effective=len(vals)/(1+(n-1)*rho),
               gain=(v/6+w/24)-(v/12+w/24)),
          """with a as (select p,count(*) n,sum(y) s,sum(y*y) t,avg(y) m from x where b=6 group by p),
          z as (select sum(t-1.*s*s/n)/(sum(n)-count(*)) w,
          max(n)*(sum(m*m)-sum(m)*sum(m)/count(*))/(count(*)-1) u,max(n) n,sum(n) total from a),
          f as (select *,max(0.,(u-w)/n) v from z)
          select w,u,v,v/(v+w),total*(v+w)/(n*v+w),v/12 from f""",
          '石墨纤维/环氧复材拉伸试验，b 为批号，p 为板号，y 为试条强度（ksi）。只用批6，各板等量 n 条。算板内样本方差的均值 within、板均值的样本方差乘 n 得 between，样本方差均用组内观测数减1作分母。板方差分量 component=max(0,(between−within)/n)，板内相关 rho=component/(component+within)，报有效条数 effective=总条数/[1+(n−1)rho]。若再测24条，均分到 k 块新板时均值方差估为 component/k+within/24，报 k=6 减 k=12 的方差差 gain（ksi²）。仅 gain>2 才付费增加到12板。联系有效条数或板间波动解释增板收益、同板相关来源及单批外推风险。',
          '引用 gain 与预算门槛判断增板，联系有效条数或板方差分量解释收益。',
          '说明同板共用铺层、孔隙或固化史带来共同波动，多取同板试条不能等效替代独立板。',
          '指出仅批6估计不到批间差异，其他批次板内相关或板方差可能不同。',
          '对独立新批平行比较两种抽样方案或重新估计方差分量，给出会改变增板决定的结果。')

    data = c.table(src, 'g p y')
    results = {}
    for g in (1, 2):
        rows = [r for r in data if r[0] == g]
        counts = [(len(v), sum(r[2] < 360 for r in v)) for v in group(rows, lambda r: r[1]).values()]
        results[g] = (sum(k for n, k in counts)/len(rows), mean(k/n for n, k in counts),
                      mean(1-(n-k)*(n-k-1)/(n*(n-1)) for n, k in counts))
    c.add(dict(zip(('rawA', 'boardA', 'hitA', 'rawB', 'boardB', 'hitB'), results[1]+results[2])),
          """with a as (select g,p,count(*) n,sum(y<360) k from x group by g,p),
          b as (select g,1.*sum(k)/sum(n) r,avg(1.*k/n) s from a group by g),
          pairs as (select a.g,a.p,avg(a.y<360 or b.y<360) h from x a join x b using(g,p)
          where a.rowid<b.rowid group by a.g,a.p),
          v as (select g,r,s,avg(h) h from pairs join b using(g) group by g)
          select a.r,a.s,a.h,b.r,b.s,b.h from v a,v b where a.g=1 and b.g=2""",
          pre+'p 为板号，一行一条。弱条定义 y<360。对 g=1（A）、g=2（B）分别报全组弱条比例 rawA、rawB，先等概率选一板再从该板等概率选一条时抽到弱条的概率 boardA、boardB，以及等概率选板后在板内均匀无放回抽两条至少一弱的概率 hitA、hitB，均仅针对表内有限样本。若该组 hit 减同组 board 的概率增量≥0.05 则该组采用双条筛查。解释同板缺陷聚集、为何不能套总体独立公式、对未来产品的局限。',
          '分别按板等权的一条与两条概率增量作两组筛查决定。',
          '联系同板共有工艺条件或局部缺陷解释弱条可集中在少数板，抽两条的增益受限。',
          '说明板内无放回与不同板弱条比例使总体独立公式失效，有限样本结果受板和批次覆盖限制。',
          '在独立批次先盲抽再加密或全板破坏性验证，指出哪种增益结果会改判。')

    data = c.table(src, 'g p yr mo dy y')
    bydate = group(data, lambda v: v[2:5])
    common = [r for r in bydate.values() if len({v[0] for v in r}) == 2]
    check(len(common) == 1, 'date overlap')
    def gap(rows):
        return mean(r[-1] for r in rows if r[0] == 1) - mean(r[-1] for r in rows if r[0] == 2)
    overlap = common[0]
    leaves = [gap([r for r in overlap if r[1] != p]) for p in sorted({v[1] for v in overlap})]
    c.add(dict(dates=len(common), support=len(overlap)/len(data), overall=gap(data), matched=gap(overlap),
               low=min(leaves), high=max(leaves)),
          """with a as (select yr,mo,dy from x group by yr,mo,dy having min(g)<max(g)),
          b as (select * from x join a using(yr,mo,dy)),
          j as (select z.p,avg(case g when 1 then y end)-avg(case g when 2 then y end) u
          from b cross join (select distinct p from b) z where z.p<>b.p group by z.p)
          select (select count(*) from a),1.*(select count(*) from b)/(select count(*) from x),
          (select avg(case g when 1 then y end)-avg(case g when 2 then y end) from x),
          (select avg(case g when 1 then y end)-avg(case g when 2 then y end) from b),min(u),max(u) from j""",
          pre+'p 是板号，yr、mo、dy 为记录年月日。共同日须同一天两种形态均有数据。报共同日数 dates、共同日试条数占全表比例 support。全表、仅共同日分别合并试条按条等权算 g=1 减 g=2 的均值差 overall、matched。在共同日子集中每次剔除一个整板，重算差值（不重筛共同日），报最小 low 和最大 high。仅当 dates≥2 且 low>0 才把优势作为跨日期采购依据。对比两种均值差，解释日期匹配能控制什么、剩余混杂与删板范围能说明什么。',
          '对比两种均值差并按日期覆盖及删板最小差决定能否跨日引用。',
          '说明同期环境或测试系统状态可能共同影响强度，日期匹配可部分抵消同期差异。',
          '指出匹配后仍有批次或板差异，用删板范围说明结果对单板的依赖程度，不把范围当置信区间。',
          '在多日同时测试独立批板并控制设备或随机次序，明确什么跨日结果会改判。')


def cement(c):
    src = 'STUTZ86'
    pre = '水泥熟料比对，lab 为原表实验室组号，各相读数为质量百分数。'
    data = c.table(src, 'lab a b f c m')
    bylab = group(data, lambda v: v[0])
    total = [sum(r[1:]) for r in data]
    complete = [r for r in data if min(r[1:]) > 0]
    share = lambda r: 100*r[1]/sum(r[1:])
    byok = group(complete, lambda v: v[0])
    c.add(dict(flagged=sum(abs(v-100) > 2 for v in total), minimum=min(total),
               naive=mean(mean(map(share, v)) for v in bylab.values()), rows=len(complete),
               pooled=mean(map(share, complete)), equal=mean(mean(map(share, v)) for v in byok.values())),
          """with q as (select *,a+b+f+c+m s,min(a,b,f,c,m) u from x),
          g as (select lab,avg(100.*a/s) v,avg(case when u>0 then 100.*a/s end) w from q group by lab)
          select sum(abs(s-100)>2),min(s),(select avg(v) from g),sum(u>0),
          avg(case when u>0 then 100.*a/s end),(select avg(w) from g) from q""",
          pre+'a、b、f、c、m 依次为阿利特、贝利特、铁相、铝酸盐、方镁石。逐行求五相和 S，报 |S−100|>2 的行数 flagged 及 S 最小值 minimum。阿利特归一值为 100a/S。先全表按组内算术平均再组等权，报 naive。另仅保留五相全正的行，报剩余行数 rows、归一值行等权均值 pooled、先组内再组间等权均值 equal（空组剔除）。若 |naive−equal|>1 个百分点则暂停全表归一，结合异常行讨论零值可能的不同含义及闭合处理风险，说明行与组等权目标、删行代表性的差别。',
          '使用两个组等权结果及其差决定是否暂停，并指出行等权目标不同。',
          '解释缺项使分母偏小，强制闭合可抬高已报告相，结合最小总量或异常组说明。',
          '指出零可能表示未报告、未检出或实际不存在，不能凭和偏低判定，筛除也会改变代表性。',
          '对异常组独立复测各相并核查报告口径或用内标做质量平衡，说明何种结果支持恢复或继续暂停。')

    data = c.table(src, 'lab a b')
    bylab = group(data, lambda v: v[0])
    ratios = [log(a/b) for k, a, b in data]
    centers = {k: mean(log(a/b) for _, a, b in rows) for k, rows in bylab.items()}
    center = mean(centers.values())
    removed = {k: exp(mean(v for g, v in centers.items() if g != k)) for k in centers}
    pick = max(removed, key=lambda k: abs(removed[k]-exp(center)))
    c.add(dict(pooled=exp(mean(ratios)), balanced=exp(center), lo=min(removed.values()),
               hi=max(removed.values()), labId=pick, change=removed[pick]-exp(center)),
          """with g as (select lab,avg(ln(a)-ln(b)) u from x group by lab),
          v as (select z.lab,exp(avg(g.u)) r from g join g z on g.lab<>z.lab group by z.lab),
          ref as (select exp(avg(u)) b from g)
          select (select exp(avg(ln(1.*a/b))) from x),b,min(r) over(),max(r) over(),lab,r-b
          from v,ref order by abs(r-b) desc,lab limit 1""",
          pre+'a、b 为阿利特和贝利特。对逐行 ln(a/b) 算全表均值再取指数得 pooled。先组内均值再组等权平均，最后取指数得 balanced。依次删掉一整个组，重算 balanced，报删组结果最小 lo、最大 hi，造成相对原 balanced 绝对差最大的组 labId（并列取小），以及删去该组后的值减原 balanced 得 change。若所有删组结果都在[2.4,2.6]才采用单一比值作跨组内部目标。结合最大影响组及方向，说明比值对共同缩放、相间误分的反应及组等权的局限。',
          '按整个删组区间而非仅中心值决策，结合 change 指出影响最大的组及方向。',
          '说明共同乘性缩放在比值中抵消，但两相定量互串会改变分子分母，可能放大偏差。',
          '说明行汇总偏向重复多的组，组等权不能自动保证真值或消除共同系统误差。',
          '用独立已知配比样或正交方法跨组盲测，写明何种比值偏离或一致性改变决定。')

    data = c.table(src, 'lab a f')
    def slope(rows):
        return sum(a*f for a, f in rows)/sum(a*a for a, f in rows)
    def center(rows):
        x, y = [mean(col) for col in zip(*rows)]
        return [(a-x, f-y) for a, f in rows]
    bylab = group([r for r in data if r[2] > 0], lambda v: v[0])
    cells = [[r[1:] for r in v] for v in bylab.values()]
    pool = [r for v in cells for r in v]
    within = [r for v in cells for r in center(v)]
    means = [tuple(map(mean, zip(*v))) for v in cells]
    c.add(dict(n=len(pool), pooled=slope(center(pool)), within=slope(within), between=slope(center(means)),
               share=sum(x*x for x, y in within)/sum(x*x for x, y in center(pool))),
          """with a1 as (select *,avg(a) over(partition by lab) u,avg(f) over(partition by lab) v
          from x where f>0),g as (select distinct lab,u,v from a1)
          select count(*),(avg(a*f)-avg(a)*avg(f))/(avg(a*a)-avg(a)*avg(a)),
          sum((a-u)*(f-v))/sum((a-u)*(a-u)),
          (select (avg(u*v)-avg(u)*avg(v))/(avg(u*u)-avg(u)*avg(u)) from g),
          sum((a-u)*(a-u))/(sum(a*a)-sum(a)*avg(a)) from a1""",
          pre+'a、f 为阿利特与铁相，仅用 f>0 的行。以 a 解释 f，报行数 n、所有行带截距最小二乘斜率 pooled、各列分别扣除本组均值后把全部残差合并过原点拟合的斜率 within、对组均值点等权带截距拟合的斜率 between。另报 a 的组内离差平方和除以其全体离差平方和 share。若 |within−between|>0.3 则不借用跨组关系作组内校正。结合 share 或 pooled 解释分层必要性，以及负斜率能否证明相转化。',
          '对比组内与组间斜率及门槛给出校正取舍，用 share 或 pooled 说明汇总的局限。',
          '说明实验室方法或校准偏差可能共同移动两相均值，组间关系未必适用于组内。',
          '指出总量约束、峰重叠或拟合竞争能产生负相关，横截面回归不能证实真实相转化。',
          '独立制备配比梯度盲样跨组复测，说明何种组内外斜率或预测残差会改变校正决定。')

    data = c.table(src, 'lab c m')
    stats = []
    for k, rows in group(data, lambda v: v[0]).items():
        sub = [m-c for _, c, m in rows if c > 0 and m > 0]
        if sub:
            stats.append((mean(sub), variance(sub)/len(sub)))
    m = mean(v for v, _ in stats)
    u = sqrt(sum(z for _, z in stats))/len(stats)
    v = stdev(x for x, _ in stats)/sqrt(len(stats))
    c.add(dict(groups=len(stats), contrast=m, repeat=u, scatter=v, ratio=v/u, lower=m-2*max(v, u)),
          """with q as (select lab,m-c d from x where c>0 and m>0),
          g as (select lab,avg(d) y,(sum(d*d)-sum(d)*avg(d))/(count(*)-1)/count(*) r from q group by lab),
          w as (select count(*) n,avg(y) z,sqrt(sum(r))/count(*) u,
          sqrt((avg(y*y)-avg(y)*avg(y))/(count(*)-1)) v from g)
          select n,z,u,v,v/u,z-2*max(u,v) from w""",
          pre+'c 为铝酸盐，m 为方镁石，保留两者均正的行。对每组求逐行差 D=m−c 的均值 d、样本方差 s² 和行数 n。报非空组数 groups=G、组均值 d 的等权均值 contrast、repeat=√[Σ(s²/n)]/G、scatter=各组 d 的样本标准差/√G、ratio=scatter/repeat、保守筛查量 lower=contrast−2×max(repeat,scatter)。样本方差分母均为样本量减1。仅 lower>0 才标记方镁石稳定较高。解释配对意义、两尺度差异及该判据能否作置信声明。',
          '按 lower 的符号作标记决定，并用两种尺度或比值解释变化来源。',
          '说明同一行两相共享测量或归一化误差，先作差保留协方差影响。',
          '说明组内重复误差不涵盖组间系统差异，少数组和经验倍数不能保证给定置信水平。',
          '以独立组和新样重复配对定量，说明怎样的组间差异或下界将推翻结论。')


def welding(c):
    src = 'OCHOA2'
    pre = '熔化极气体保护焊试验。'
    data = c.table(src, 'seq burn path face small med big')
    feasible = [(n, abs(face-2), s+3*m+9*l) for n, b, p, face, s, m, l in data if b == p == 1]
    front = [(i, f, v) for i, f, v in feasible if not any(
        g <= f and z <= v and (g, z) != (f, v) for j, g, z in feasible)]
    def winner(k):
        return min((v+k*f, i) for i, f, v in feasible)
    cost, a = winner(3)
    _, b = winner(6)
    flip = next(k for k in range(1, 100) if winner(k)[1] != winner(0)[1])
    c.add(dict(eligible=len(feasible), frontier=len(front), first=a, loss=cost, second=b, switchAt=flip),
          """with recursive w(k) as (values(0) union all select k+1 from w where k<99),
          a as (select seq,abs(face-2) f,small+3*med+9*big v from x where burn=1 and path=1),
          q as (select * from a where not exists
          (select 1 from a b where b.f<=a.f and b.v<=a.v and b.f+b.v<a.f+a.v)),
          r as (select k,seq,v+k*f y,row_number() over(partition by k order by v+k*f,seq) j from a,w),
          z as (select * from r where j=1)
          select (select count(*) from a),(select count(*) from q),(select seq from z where k=3),
          (select y from z where k=3),(select seq from z where k=6),min(k) from z where seq<>(select seq from z where k=0)""",
          pre+'seq 是试验顺序。仅 burn=1（未烧穿）且 path=1（未偏轨）可选。表面状态 face=1凹、2平、3凸，外形损失 F=|face−2|。按小中大飞溅颗粒数算清理成本 C=small+3×med+9×big。报可选行数 eligible，以及可选中不存在另一行在 F、C 两项均不更大且至少一项更小的行数 frontier（并列均计）。按 C+kF 最小选行，并列取 seq 小。报 k=3 时选中 seq 即 first 和最小成本 loss、k=6 时选中 seq 即 second，以及 k 从0增至99逐个整数尝试，首次使所选行不同于 k=0 的 k 即 switchAt。为 k=6 的工段建议复验行，说明外形代价变化如何影响复验选择，解释加权与硬约束的工艺依据、对焊缝可靠性的证据限制。',
          '按 k=6 推荐可选行，用切换点或两档最优行说明取舍随外形代价的变化。',
          '说明大颗粒更难清理或凹凸影响后续装配，烧穿或偏轨属于不可由成本抵消的失效。',
          '指出外观和飞溅不能排除内部未熔合、孔隙等缺陷，单次最优也不保证复现。',
          '独立重复候选工况并测内部质量和清理或整形代价，给出否决该行的观察。')

    data = c.table(src, 'v w s a b d o g total')
    corners = [r for r in data if r[0]]
    aliases = [(i+1, j+1) for i, j in combinations(range(8), 2) if (i, j) != (0, 2)
               and all(r[i]*r[j] == r[0]*r[2] for r in corners)]
    def contrast(i, j):
        return mean(r[-1] for r in corners if r[i]*r[j] == 1)-mean(r[-1] for r in corners if r[i]*r[j] == -1)
    u, v = [mean(r[-1] for r in corners if r[2] == y and r[0] == 1) -
            mean(r[-1] for r in corners if r[2] == y and r[0] == -1) for y in (-1, 1)]
    factors = 'v w s a b d o g'.split()
    sql = ' union all '.join(f'select rowid id,{i} j,{name} val from x where v<>0'
                             for i, name in enumerate(factors, 1))
    c.add(dict(matches=len(aliases), code=sum(10*i+j for i, j in aliases), effect=contrast(0, 2),
               slow=u, fast=v, change=v-u),
          f"""with z as ({sql}),
          p as (select a.j i,b.j j from z a join z b using(id) join x on x.rowid=a.id where a.j<b.j
          and not(a.j=1 and b.j=3) group by a.j,b.j having min(a.val*b.val=v*s)=1),
          q as (select s,avg(case v when 1 then total end)-avg(case v when -1 then total end) y
          from x where v<>0 group by s)
          select (select count(*) from p),(select sum(10*i+j) from p),avg(2*total*v*s),
          (select y from q where s=-1),(select y from q where s=1),(select sum(s*y) from q) from x where v<>0""",
          pre+'v、w、s、a、b、d、o、g 依次编号1到8，表示电压、送丝、行速、行进角、工作角、导电嘴到工件距离、焊枪偏移和气体配比的设计编码。去掉8个设计编码全为0的行。枚举1≤i<j≤8的两列乘积，除(1,3)自身，报与 v×s 逐行完全相同的乘积列对数 matches 和这些对的 (10i+j) 之和 code。total 为飞溅总数，报按 v×s 分组的+1均值减−1均值 effect。再在 s=−1、+1 内分别按 v 作同方向均值差 slow、fast，报 change=fast−slow。若 |change|≥1 但有相同乘积列，则优先补试，不单独归因。说明行速改变时电压效应的变化及物理假说，解释设计如何限制归因，有混杂时举出一对相关因素并说明如何补试拆分。',
          '根据 change 和相同乘积列数判断是否补试，准确解释电压效应随行速的变化方向。',
          '提出电弧状态随电压改变且单位长度热输入受行速影响等能解释飞溅交互的可检验假说。',
          '指出完全相同乘积导致交互系数不可单独识别，至少正确指明一对混杂因素。',
          '补充能独立改变目标乘积而不同时改变混杂乘积的组合，明确何种新对比会否定原交互解释。')

    data = c.table(src, 'seq grade med big')
    def grade_score(k, test):
        cases = [(g >= k, m+3*l >= 3) for n, g, m, l in data if (n > 18) == test]
        missed = cases.count((False, True))
        extra = cases.count((True, False))
        return 4*missed+extra, missed, extra, sum(y for _, y in cases), sum(v for v, _ in cases)
    cost, k = min((grade_score(i, False)[0], i) for i in range(1, 6))
    result, missed, extra, pos, calls = grade_score(k, True)
    c.add(dict(cut=k, fit=cost, test=result, missed=missed, extra=extra,
               recall=1-missed/pos, load=calls),
          """with s as (select seq>18 h,grade>=k flag,med+3*big>=3 target,k from x cross join
          (select 1 k union all select 2 union all select 3 union all select 4 union all select 5)),
          q as (select h,k,sum(target and not flag) m,sum(flag and not target) e,sum(target) n,sum(flag) u
          from s group by h,k),
          z as (select k,4*m+e y from q where h=0 order by y,k limit 1)
          select k,y,4*m+e,m,e,1-1.*m/n,u from z join q using(k) where h=1""",
          pre+'按试验顺序 seq≤18 训练，余下测试。用目视飞溅等级 grade≥阈值触发清理复查，候选整数1至5。按中、大颗粒数 med+3×big≥3 定义确需复查。训练期总损失=4×漏查行数+多查行数，取最小损失阈值，并列取小。报阈值 cut、训练损失 fit。固定阈值后仅在测试集报同口径损失 test、漏查数 missed、多查数 extra、确需行中的触发比例 recall 及触发总行数 load。仅 recall≥0.9 且 load≤12 才采用该筛查。解释漏查代价、目视等级与清理需求可能错位的原因及按顺序留出的外推局限。',
          '同时考虑测试期召回与复查负荷决定采用与否，说明漏查的代价。',
          '指出目视等级与中大粒数加权不等价，例如分布范围或大量细粒会影响目视判断。',
          '说明同一轮试验按顺序留出仍共享设备、人员或工况设计，不能代表跨线表现。',
          '锁定阈值在新班次或产线盲评并另行计粒，写明何种召回或负荷将改变结论。')

    data = c.table(src, 'seq v small med big')
    a = sorted((n, s+3*m+9*b) for n, v, s, m, b in data if not v)
    b = [(n, s+3*m+9*b) for n, v, s, m, b in data if v]
    delta = a[2][1] - a[0][1]
    drift = a[1][1] - (a[2][1]+a[0][1])/2
    values = [v for n, v in a]
    c.add(dict(center=mean(values), corners=mean(v for n, v in b), swing=delta, bend=drift,
               scatter=stdev(values), late=mean(v for n, v in b if n>18)-mean(v for n, v in b if n<18)),
          """with q as (select seq,v,small+3*med+9*big y from x),
          a as (select seq,y,row_number() over(order by seq) j from q where v=0),
          z as (select avg(y) m,sum((j-2)*y) s,sum(case j when 2 then y else -y/2. end) d,
          sqrt((sum(y*y)-sum(y)*avg(y))/2) u from a)
          select m,avg(y),s,d,u,avg(case when seq>18 then y end)-avg(case when seq<18 then y end)
          from z,q where v<>0""",
          pre+'seq 是执行次序，v 为电压编码，本试验 v=0 恰对应三次相同设置的中心试验，其余为角点。按小、中、大飞溅颗粒数定义清理负担 Y=small+3×med+9×big。报中心与角点 Y 均值 center、corners。按 seq 排序三个中心，报末减首 swing、中间减首末均值 bend、三点样本标准差 scatter（分母2）。在角点内报 seq>18 均值减 seq<18 均值 late。若 |swing|≥10 且 |bend|≥5 则暂停用单一线性时间漂移校正。对照角点和中心变化方向，解释潜在漂移机理、中心对比为何有用以及能否把角点前后差归因于时间。',
          '用中心首末差和中点偏离同时判断漂移校正，并结合 late 比较方向。',
          '说明相同设置复测可减少因子差异，焊枪升温、耗材变化等可令飞溅随时间变化。',
          '指出三个中心仍有运行噪声且角点前后组合不同，不能从前后差单独识别时间效应。',
          '在独立运行内穿插多次固定设置和随机化角点，给出线性校正成立或失效的残差证据。')

    data = c.table(src, 'v w b o burn path total')
    cells = group([r for r in data if r[0]], lambda r: r[:4])
    options = []
    for v, w, b in product((-1, 1), repeat=3):
        losses = [mean(t+10*(u>1)+6*(p==2) for *_, u, p, t in cells[v, w, b, o]) for o in (-1, 1)]
        options.append((max(losses), mean(losses), v, w, b, *losses))
    top, avg, v, w, b, l, h = min(options)
    c.add(dict(voltage=v, wire=w, angle=b, minus=l, plus=h, worst=top, regret=avg-min(x[1] for x in options)),
          """with q as (select v,w,b,o,avg(total+10*(burn>1)+6*(path=2)) y from x where v<>0 group by v,w,b,o),
          s as (select v,w,b,max(case o when -1 then y end) l,max(case o when 1 then y end) h,
          max(y) z,avg(y) m from q group by v,w,b)
          select v,w,b,l,h,z,m-min(m) over() from s order by z,m,v,w,b limit 1""",
          pre+'排除 v=0 的中心行。v、w、b 为电压、送丝和工作角编码，o 为焊枪偏移编码。每行损失=飞溅总数 total，加烧穿 burn>1 罚10，再加偏轨 path=2 罚6。对每个(v,w,b)分别求 o=−1、+1 的行均损失。最小化两者较大值，并列时依次取两者平均小、v 小、w 小、b 小者。报选中编码 voltage、wire、angle，两个偏移损失 minus、plus，较大值 worst 和该方案的两者平均减去全体方案中最小的两者平均 regret。仅 worst≤8 且 regret≤1 才进入稳健性试验。解释最坏偏移准则的工艺依据、未列工况可能的影响，以及均值与罚分能否保证单道合格。',
          '依据两端损失、最坏值及平均代价增量决定是否进入稳健性试验。',
          '说明偏移可改变热量或熔滴落点导致偏轨或烧穿，最坏端准则保护不确定偏移。',
          '指出均值掩盖单道失效，未展示的其他工况可能混杂，罚分也非单项合格约束。',
          '新试件固定其余因素、独立改变偏移并重复焊接，给出失效或成本结果如何推翻判断。')


def tape(c):
    src = 'ROSSIT15'
    pre = '屋面胶带接缝试验，g 为厂家，t 为天数，y 为强度（磅/英寸）。'
    data = c.table(src, 'g r t y')
    curves = group(data, lambda v: v[:2])
    timing = defaultdict(list)
    for (g, r), records in curves.items():
        points = sorted((t, y) for _, _, t, y in records)
        target = .9*mean(y for t, y in points[-3:])
        i = next(i for i, (t, y) in enumerate(points) if y >= target)
        a, b = points[i-1]
        t, y = points[i]
        cross = a+(t-a)*(target-b)/(y-b)
        stable = next(t for t, y in points if all(u >= target for s, u in points if s >= t)) \
            if points[-1][1] >= target else -1
        timing[g].append((cross, stable))
    c.add(dict(one=median(t for t, _ in timing[1]), two=median(t for t, _ in timing[2]),
               first=sum(t <= 7 for v in timing.values() for t, _ in v),
               stableA=sum(0 <= s <= 7 for _, s in timing[1]), stableB=sum(0 <= s <= 7 for _, s in timing[2]),
               lost=sum(s == -1 for v in timing.values() for _, s in v)),
          """with q as (select g,r,t,y,lag(t) over w a,lag(y) over w b,
          .9*avg(case when t>=35 then y end) over(partition by g,r) z,
          min(y) over(partition by g,r order by t rows between current row and unbounded following) u
          from x window w as (partition by g,r order by t)),
          s as (select g,r,min(case when y>=z and b<z then a+(t-a)*(z-b)/(y-b) end) v,
          min(case when u>=z then t end) h from q group by g,r),
          j as (select *,row_number() over(partition by g order by v) k from s)
          select avg(case when g=1 and k in (2,3) then v end),avg(case when g=2 and k in (2,3) then v end),
          sum(v<=7),sum(g=1 and h<=7),sum(g=2 and h<=7),sum(h is null) from j""",
          pre+'r 是厂家内重复号。每条(g,r)曲线以自身最后三个观测日的 y 均值乘0.9为目标。首次达到目标的时刻按相邻实测点线性插值，报厂家1、2各自的中位时刻 one、two（偶数取中间两值平均）及全体首次时刻≤7的曲线数 first。另找首次从该观测日起含当日、以后所有观测均达标的观测日，不插值。报该日存在且≤7的曲线数 stableA（厂家1）、stableB（厂家2）及全体无此日的条数 lost。每厂至少3条七日内持续达标才试行七日验收。解释首次与持续达标为何可能不同、后期参照的局限。',
          '按两厂各自持续达标条数分别判断，区分插值首达与观测持续达标。',
          '说明接缝强度可随润湿或固化建立，也可能因后续老化、取样或测试波动回落。',
          '说明末三日是事后相对参照，未必等于稳定强度或绝对需求，实测间隙也无保证。',
          '在独立接缝上预设验收目标并加密七日前后和后期复测，给出改变验收建议的结果。')

    data = c.table(src, 'g t y')
    summary = {}
    for g, items in group(data, lambda r: r[0]).items():
        points = sorted((t, mean(r[2] for r in v)) for t, v in group(items, lambda r: r[1]).items() if t <= 14)
        areas = []
        for (t, y), (u, z) in zip(points, points[1:]):
            a, b = 10-y, 10-z
            if min(a, b) >= 0:
                areas.append((a+b)*(u-t)/2)
            elif max(a, b) <= 0:
                areas.append(0.)
            else:
                areas.append(max(a, b)**2*(u-t)/(2*abs(a-b)))
        summary[g] = sum(areas), sum(areas[:3]), mean(max(0., 10-y) for t, y in points)
    a, b = summary[1], summary[2]
    c.add(dict(areaA=a[0], areaB=b[0], early=(a[1]-b[1])/(a[0]-b[0]), breakEven=a[0]-b[0],
               net=2*(a[0]-b[0])-25, naive=a[2]-b[2]),
          """with q as (select g,t,10-avg(y) a from x where t<=14 group by g,t),
          p as (select *,lead(t) over w u,lead(a) over w b from q window w as(partition by g order by t)),
          cells as (select g,t,u,max(0,a) h,(u-t)*(max(0,a)+max(0,b))/2.*
          case when a*b<0 then max(a,b)/abs(a-b) else 1 end z from p),
          s as (select g,sum(z) y,sum(case when u<=3 then z end) v,avg(h) n from cells group by g)
          select l.y,r.y,(l.v-r.v)/(l.y-r.y),l.y-r.y,2*(l.y-r.y)-25,l.n-r.n from s l,s r where l.g=1 and r.g=2""",
          pre+'各厂先按 t 求 y 均值，再在相邻观测间线性插值为曲线 Y(t)。积分 max(0,10−Y(t)) 从0到14天，跨越10时必须在交点截断。报厂1、厂2的面积 areaA、areaB（磅·天/英寸），面积差 breakEven=areaA−areaB、0到3天同口径面积差占 breakEven 的比例 early。每单位面积罚2元，从厂1换到厂2另付25元，报换厂净节省 net。另报0至14天所有观测日（含两端）等权平均的 max(0,10−Y(t)) 之差 naive（厂1减2，不乘时间）。仅 net>0 才换厂。引用面积差和早期占比，解释日等权偏差、先合并再截断对个体风险的影响及实际失效机理。',
          '以净节省判断换厂，引用面积差和早期贡献解释代价来自哪个阶段。',
          '指出早期接缝尚未充分粘合可能易剥离，观测间隔不均导致日等权不能衡量缺口持续时间。',
          '说明先平均使高值可抵消低值，对正部缺口可能低估逐条风险，面积罚分也不是实测失效率。',
          '用新接缝分时加载并独立记录损伤或修复成本，说明什么结果会改变经济判断。')

    def wide(rows):
        for (g, t), records in group(rows, lambda r: (r['g'], r['t'])).items():
            yield g, t, *(v['y'] for v in sorted(records, key=lambda r: r['r']))

    data = c.table(src, 'g t ya yb yc yd', wide, 'Pivot seam strengths by replicate number within manufacturer and day.')
    stats = {}
    for g in (1, 2):
        times = sorted((t, y) for group_id, t, *y in data if group_id == g and t > 0)
        def plateau(skip):
            vals = [mean(y for i, y in enumerate(values) if i != skip) for t, values in times]
            for i in range(len(times)-2):
                if max(vals[i:])-min(vals[i:]) <= 1:
                    return times[i][0]
            return -1
        omit = [plateau(i) for i in range(4)]
        stats[g] = (plateau(-1), sum(t < 0 for t in omit), sum(0 < t <= 14 for t in omit))
    c.add(dict(zip(('dayA', 'failedA', 'earlyA', 'dayB', 'failedB', 'earlyB'), stats[1]+stats[2])),
          """with q as (select g,t,h,
          (ya+yb+yc+yd-case h when 1 then ya when 2 then yb when 3 then yc when 4 then yd else 0 end)
          /case h when 0 then 4. else 3. end y from x,(select 0 h union all select 1 union all select 2
          union all select 3 union all select 4) where t>0),
          s as (select g,t,h,count(*) over w n,max(y) over w-min(y) over w span
          from q window w as(partition by g,h order by t rows between current row and unbounded following)),
          f as (select g,h,coalesce(min(case when n>=3 and span<=1 then t end),-1) z from s group by g,h),
          b as (select g,max(case when h=0 then z end) d,sum(h>0 and z<0) p,sum(h>0 and z>0 and z<=14) e from f group by g)
          select u.d,u.p,u.e,v.d,v.p,v.e from b u,b v where u.g=1 and v.g=2""",
          '屋面胶带试验，g=1或2 为厂家，t 为天数，ya 到 yd 是同厂四个重复号各自的接缝强度（磅/英寸）。每厂只用 t>0 的观测日，逐日求所用列均值。平台日为最早的观测日，要求从该日含当日到末日共至少三天有观测，且这段所有日均值极差≤1，找不到报−1。先用四列报 dayA（厂1）、dayB（厂2），再每次从全部日期排除同一列，各做四次。分厂报删列后无平台的次数 failedA、failedB，以及存在平台且平台日≤14的次数 earlyA、earlyB。仅四列结果和全部删列结果均有平台且平台日≤14才缩短该厂复测。解释为何限制尾段长度、如何理解删列差异以及平台对长期耐候性的含义。',
          '各厂联合检查完整及删列结果，排除−1的误读，分别决定能否缩短复测。',
          '解释少数尾点易偶然平稳，删列差异反映重复间施工或粘合波动对平台日的影响。',
          '指出均值平台可掩盖个别接缝弱化，短期平稳不能证明长期受水、热等作用后的耐久性。',
          '独立批次跟踪平台前后及环境老化后的强度，明确改变复测周期的观测结果。')

    data = c.table(src, 'k t y')
    records = group(data, lambda r: r[0])
    test = []
    for k, values in records.items():
        y = {t: z for _, t, z in values}
        for t in (28, 56):
            pred = y[14]+(y[14]-y[7])*log(t/14)/log(2)
            test.append((k, t, pred-y[t], y[14]-y[t]))
    c.add(dict(trend=mean(abs(u) for k, t, u, v in test), hold=mean(abs(v) for k, t, u, v in test),
               bias=mean(u for k, t, u, v in test if t == 56), unsafe=sum(u > 1 for k, t, u, v in test),
               wins=sum(sum(abs(u)-abs(v) for _, t, u, v in rows) < 0 for rows in group(test, lambda r: r[0]).values())),
          """with q as (select a.k,b.t,a.y-b.y v,a.y-b.y+(a.y-c.y)*(case b.t when 28 then 1 else 2 end) u
          from x a join x b using(k) join x c using(k) where a.t=14 and c.t=7 and b.t in(28,56)),
          j as (select k,sum(abs(u)) s,sum(abs(v)) r from q group by k)
          select avg(abs(u)),avg(abs(v)),avg(case when t=56 then u end),sum(u>1),(select sum(s<r) from j) from q""",
          '屋面胶带试验，k 为厂家与重复号的组合编号，t 为天数，y 为接缝强度（磅/英寸）。每个 k 用第7、14天预测第28、56天，趋势法预测=y₁₄+(y₁₄−y₇)log₂(t/14)，保持法始终用 y₁₄。报全部预测点等权的平均绝对误差 trend、hold，趋势法仅56天预测减实测的平均偏差 bias、两预测日合计高估>1的点数 unsafe、按 k 汇总两日绝对误差和后趋势法严格更小的 k 数 wins。仅 trend<hold 且 unsafe≤2 才用趋势法作排程。结合后期偏差或逐组胜数，解释强度增长机理、为何单向高估需另控及样本独立性限制。',
          '按平均绝对误差与高估数决定是否用趋势法，并以延后偏差或逐组胜数说明。',
          '说明润湿或固化趋于饱和会使早期增长外推失准，高估可能导致过早加载。',
          '指出同一组合的两个预测复用早期观测且同厂重复可能相关，不能当作独立新批证据。',
          '固定预测算法对独立批次前瞻留出长龄期，给出误差或高估结果如何改变选择。')


def dielectric(c):
    src = 'NELSON'
    pre = '绝缘材料热老化，c 为温度（°C），w 为周数，击穿电压单位 kV。'
    data = c.table(src, 'c w y')
    fit = {}
    for temp, items in group(data, lambda r: r[0]).items():
        train = [(w, log(y)) for _, w, y in items if w <= 32]
        x, u = map(mean, zip(*train))
        b = sum((w-x)*(y-u) for w, y in train)/sum((w-x)**2 for w, y in train)
        fit[temp] = (b, [exp(u+b*(w-x))-y for _, w, y in items if w > 32])
    rmse = {k: sqrt(mean(e*e for e in v[1])) for k, v in fit.items()}
    worst = max(rmse, key=rmse.get)
    c.add(dict(rateA=-fit[225][0], rateB=-fit[250][0], rateC=-fit[275][0], temp=worst,
               error=rmse[worst], unsafe=sum(e > 1 for b, es in fit.values() for e in es)),
          """with a as (select c,avg(w) u,avg(ln(y)) v,(avg(w*ln(y))-avg(w)*avg(ln(y)))/
          (avg(w*w)-avg(w)*avg(w)) b from x where w<=32 group by c),
          z as (select c,exp(v+b*(w-u))-y e from a join x using(c) where w>32),
          p as (select c,sqrt(avg(e*e)) r from z group by c)
          select (select -b from a where c=225),(select -b from a where c=250),(select -b from a where c=275),
          c,r,(select sum(e>1) from z) from p order by r desc,c limit 1""",
          pre+'y 是单次读数。各温度仅用 w≤32 的行，等权最小二乘拟合 ln(y)=a−k·w。报225、250、275°C的 k（每周）为 rateA、rateB、rateC。对全部温度的 w>32 行，用原温度模型指数还原，不作偏差校正。以 kV 算各温度预测均方根误差，报最大者温度 temp（同分取低温）和误差 error，以及全测试行预测高于实测超过1 kV的行数 unsafe。仅 error≤1 且 unsafe≤2 才用作长期排程。根据斜率判断是否支持温度越高劣化越快，讨论热老化机理、反变换和长期外推风险。',
          '按最坏温度误差与全部高估数判断排程适用性，并定位最差温度。',
          '指出275°C降速最大但225与250°C间不单调，热加速只是可能机理，速率还可能随老化阶段改变。',
          '说明直接指数还原对数均值给几何尺度，通常不等于电压算术均值，早期拟合不保证晚期预测。',
          '新增独立长时间试样按温度验证固定模型，说明何种误差或高估结果将改变判断。')

    def ordered(rows):
        for (temp, week), items in group(rows, lambda v: (v['c'], v['w'])).items():
            yield temp, week, *sorted(v['y'] for v in items)

    data = c.table(src, 'c w a b d e', ordered, 'Pivot the four breakdown voltages in each cell in ascending order.')
    times = []
    for temp, rows in group(data, lambda r: r[0]).items():
        points = sorted((w, (b+d)/2) for _, w, a, b, d, e in rows)
        t = next((w*(u/w)**((10-y)/(z-y)) for (w, y), (u, z) in zip(points, points[1:]) if y > 10 >= z), -1)
        low = min((w for _, w, a, b, d, e in rows if a <= 10), default=-1)
        times.append((temp, t, low))
    crossing = {k: t for k, t, _ in times}
    c.add(dict(hot=crossing[275], mid=crossing[250], ratio=crossing[250]/crossing[275],
               unseen=sum(t < 0 for k, t, u in times), early=sum(u > 0 and (t < 0 or u < t) for k, t, u in times),
               first=min(k for k, t, u in times if u > 0)),
          """with q as (select c,w,a,(b+d)/2. y,lag(w) over z v,lag((b+d)/2.) over z s
          from x window z as(partition by c order by w)),
          agg as (select c,min(case when s>10 and y<=10 then exp(ln(v)+(s-10)*(ln(w)-ln(v))/(s-y)) end) t,
          min(case when a<=10 then w end) u from q group by c),
          b as (select (select t from agg where c=275) h,(select t from agg where c=250) m)
          select h,m,m/h,sum(t is null),sum(u is not null and (t is null or u<t)),min(case when u is not null then c end)
          from agg,b""",
          pre+'每个温度周次有四次击穿测量，按电压升序记 a、b、d、e，非跨周配对。以中间两数均值作为中位数，按时间升序找中位数从>10降至≤10的首次区间，在 ln(w) 轴对电压线性插值求达到10的周数。报275°C和250°C的周数 hot、mid，比值 ratio=mid/hot，未见中位交点的温度数 unseen。另报首次有单值≤10的实测周严格早于中位交点或已有单值≤10却未见中位交点的温度数 early，以及全期出现过单值≤10的最低温度 first。若 early>0 则不只看中位数安排抽检。解释薄弱个体、未交点含义和比值的适用边界。',
          '据 early 与最低出现温度判断单看中位数是否足够，区分实测周与插值周。',
          '说明绝缘的局部缺陷可使少数试件在中位性能尚好时提前击穿。',
          '指出未交点只表示观察期内未见，插值跨温比依赖阈值、网格和插值假设，并非常数寿命倍率。',
          '独立批次在交点前后加密检测低尾和中位电压，明确何种早期低值或交点变化会改判。')

    def by_week(rows):
        for w, v in group(rows, lambda r: r['w']).items():
            for j in range(4):
                yield w, *(sorted(r['y'] for r in v if r['c'] == k)[j] for k in (180, 225, 250, 275))

    data = c.table(src, 'w low mild warm hot', by_week,
                   'At each week place ordered readings for 180, 225, 250 and 275 C side by side, not paired.')
    scores = {}
    for week, rows in group(data, lambda r: r[0]).items():
        cols = [list(col) for col in list(zip(*rows))[1:]]
        scores[week] = [mean((a>b)+.5*(a==b) for a, b in product(l, r)) for l, r in zip(cols, cols[1:])]
    days = sorted(scores)
    valid = [t for t in days if all(min(scores[w]) >= .875 for w in days if w >= t)]
    means = [mean(v) for v in zip(*scores.values())]
    c.add(dict(first=means[0], second=means[1], third=means[2],
               failures=sum(min(v) < .875 for v in scores.values()), start=min(valid, default=-1),
               weakest=min(min(v) for v in scores.values())),
          """with a as (select l.w,
          avg((l.low>r.mild)+.5*(l.low=r.mild)) p,avg((l.mild>r.warm)+.5*(l.mild=r.warm)) q,
          avg((l.warm>r.hot)+.5*(l.warm=r.hot)) s from x l join x r using(w) group by l.w),
          f as (select *,min(p,q,s) m from a),
          z as (select *,min(m) over(order by w rows between current row and unbounded following) u from f)
          select avg(p),avg(q),avg(s),sum(m<0.875),coalesce(min(case when u>=0.875 then w end),-1),min(m) from z""",
          '绝缘材料热老化，w 为周数，low、mild、warm、hot 分别是180、225、250、275°C下的击穿电压（kV），各温度列按周内升序独立排列。每个实测周相邻温度间做全部4×4个跨列比较，较低温电压更大计1，平局计0.5，否则0，取平均为分离分。按升温顺序报三对温度各自的实测周等权均分 first、second、third。某周任一对分数<0.875 即不合格，报不合格的实测周数 failures，从该周起所有实测周均合格的最早实测周 start（无则−1）和所有实测周、温度对中的最低分 weakest。仅 start 存在且≤32才用32周及以后作区分温度的筛查。结合三对均分指出最难区分的温度对，说明分离机理、为何不可逐行配对或把16个比较当独立样本。',
          '用最早持续合格周次判断32周方案，并结合三组均分说明区分较难的温度对。',
          '说明老化累积的温度效应可超过试样离散，早期或邻近温度仍可能重叠。',
          '明确各列排序不代表共同试件，交叉比较反复使用同一读数导致比较之间相关。',
          '用全新独立试件按温度和周次重复，说明何种周次或温度分离结果将推翻决策。')

    def summary(rows):
        for (t, w), items in group(rows, lambda v: (v['c'], v['w'])).items():
            y = [r['y'] for r in items]
            yield t, w, len(y), round(100*sum(y)), sum(round(100*q)**2 for q in y)

    data = c.table(src, 'c w n total squares', summary,
                   'Group all replicates by temperature and week. Count, sum and sum of squares in centi-kV.')
    parts = []
    for t, rows in group(data, lambda r: r[0]).items():
        terms = [(w, s/n/100, (q-s*s/n)/10000) for _, w, n, s, q in rows]
        base = mean(y for w, y, v in terms)
        pure = sum(v for w, y, v in terms)
        linear = sum((w-mean(r[0] for r in terms))*(y-base) for w, y, v in terms)
        length = sum((w-mean(r[0] for r in terms))**2 for w, y, v in terms)
        residual = 4*(sum((y-base)**2 for w, y, v in terms)-linear**2/length)
        parts.append((t, pure, residual, residual*4/pure))
    ratios = {t: r for t, p, l, r in parts}
    c.add(dict(pure=sum(p for t, p, l, r in parts), lack=sum(l for t, p, l, r in parts),
               peak=max(ratios, key=ratios.get), ratio=max(ratios.values()), count=sum(r > 4 for r in ratios.values())),
          """with a as (select c,w,n,total/(100.*n) y,(squares-total*1.*total/n)/10000. p from x),
          fit as (select c,avg(w) u,avg(y) z,(avg(y*w)-avg(y)*avg(w))/(avg(w*w)-avg(w)*avg(w)) b from a group by c),
          v as (select c,sum(p) p,sum(n*(y-z-b*(w-u))*(y-z-b*(w-u))) s from a join fit using(c) group by c),
          f as (select c,p,s,4*s/p r from v)
          select sum(p) over(),sum(s) over(),c,r,sum(r>4) over() from f order by r desc,c limit 1""",
          pre+'每行汇总同温同周的 n=4 个读数，total、squares 分别是各读数先乘100后的和及平方和。各温度对8个周均值按周等权做最小二乘，拟合带截距直线（原电压对 w）。还原到 kV²，求每温度纯误差平方和 P（各次减所在周均值的平方和）、失拟平方和 L（各周均值减直线预测的平方和乘4）及 R=(L/6)/(P/24)。报 P、L 各自跨温之和 pure、lack，R 最大温度 peak（并列取低温）、其 R 即 ratio 和 R>4 的温度数 count。若 count>0 则否决所有温度各用一条直线的统一做法。说明哪一温度失拟最突出、能否推广到每个温度，解释误差分解、非线性机理和门槛的统计局限。',
          '依据超标温度数与最严重温度判断统一直线做法，不将局部失拟直接推广为每个温度均失拟。',
          '区分周内重复散布与跨周系统失拟，提出热损伤加速、阶段变化或残余平台等非线性机理。',
          '指出固定经验门槛不能直接当显著性结论，方差不齐、重复相关或多温筛查会影响校准。',
          '新批次独立加密老化周次，比较直线与有物理依据的备选模型并给出改判条件。')


def motors(c):
    src = 'NELS393'
    pre = 'H级绝缘电机模型试验，c 为温度（°C），t 为记录时长（小时）。'
    data = c.table(src, 'c t tag')
    out = []
    for temp in (240, 260):
        items = [v for v in data if v[0] == temp]
        survival, area, prev = 1., 0., 0
        for t in sorted({v[1] for v in items if v[1] <= 1800}):
            area += survival*(t-prev)
            risk = sum(y >= t for _, y, _ in items)
            events = sum(y == t and tag == 1 for _, y, tag in items)
            survival *= 1-events/risk
            prev = t
        out.extend([survival, area+survival*(1800-prev), sum(t >= 1800 for _, t, tag in items)])
    c.add(dict(zip(('survA', 'meanA', 'riskA', 'survB', 'meanB', 'riskB'), out)),
          """with q as (select c,t,sum(tag=1) d from x where c>=240 and t<=1800 group by c,t),
          p as (select c,t,1.-1.*d/(select count(*) from x where x.c=q.c and x.t>=q.t) r from q
          union all select distinct c,0,1. from q),
          s as (select c,t,lead(t,1,1800) over w u,exp(sum(ln(r)) over w) y from p window w as(partition by c order by t)),
          v as (select c,min(y) z,sum((u-t)*y) m,(select count(*) from x where x.c=s.c and x.t>=1800) k
          from s group by c)
          select a.z,a.m,a.k,b.z,b.m,b.k from v a,v b where a.c=240 and b.c=260""",
          pre+'每行一台，tag=1 为匝间失效，2 为右删失。只比较240°C（A）与260°C（B）。各自按时间做 Kaplan–Meier 估计，从1开始，每个时刻乘(1−当时失效数/记录时长≥该时刻的台数)，删失仅退出后续风险集。报到1800小时含端点的生存率 survA、survB，0至1800小时生存阶梯曲线下面积 meanA、meanB（小时）以及紧邻1800小时前风险集台数 riskA、riskB。若两组生存率和限制均值的排序方向不一致，或任一风险集少于3台，则不单凭该时点排序决定加速温度。解释两指标、尾部信息量和删失假设。',
          '核对生存率与限制均值的排序，并结合两组风险集规模作温度决策。',
          '说明时点生存只看终点，限制均值累积了早晚失效造成的在役小时差异，排序可能不同。',
          '明确需非信息删失，若因绝缘异常退出则有偏，尾段在险台数少也使估计不稳。',
          '独立同条件队列追踪至目标时刻并查清退出原因，提出会改变排序采信的结果。')

    def events(rows):
        for (temp, t), items in group(rows, lambda v: (v['c'], v['t'])).items():
            yield temp, t, sum(r['tag'] == 1 for r in items), sum(r['tag'] == 2 for r in items)

    data = c.table(src, 'c t failed cens', events, 'Count failures and censorings at each distinct temperature and time.')
    bounds = []
    for temp in (240, 260):
        items = [(t, f, u) for g, t, f, u in data if g == temp]
        total = sum(f+u for t, f, u in items)
        bounds.extend([sum(f for t, f, u in items if t <= 1900)/total,
                       sum(f*(t <= 1900)+u*(t < 1900) for t, f, u in items)/total])
    al, au, bl, bu = bounds
    c.add(dict(lowA=al, highA=au, lowB=bl, highB=bu, best=bl-au, worst=bu-al),
          """with q as (select c,sum(failed+cens) n,sum(case when t<=1900 then failed else 0 end) known,
          sum(case when t>1900 then failed else 0 end)+sum(case when t>=1900 then cens else 0 end) alive
          from x group by c),g as (select c,known*1./n l,1.-1.*alive/n h from q)
          select a.l,a.h,b.l,b.h,b.l-a.h,b.h-a.l from g a,g b where a.c=240 and b.c=260""",
          pre+'每行是该温度该时刻失效台数 failed 和未失效退出台数 cens。只比较240°C（A）与260°C（B）。估计本批原始整组截至1900小时含端点的失效比例，不设删失独立性。退出时仍存活，之后未知，可在下一瞬失效或存活过终点。分别报可行下、上界 lowA、highA、lowB、highB，以及 B 减 A 比例差的最小 best 与最大 worst。仅 best>0 才断言本批B的终点失效比例必然更高。解释为何不能仅比较已知失效台数、这些界和总体推断的区别。另提出关于新批次两温排序的可证伪假说并设计检验。',
          '结合比例差上下界判断必然性，正确说明允许的方向或相等情况。',
          '说明早退个体后续失效未知，若退出与退化或其他故障相关，已知失效数可能低估风险。',
          '明确上下界只覆盖这批退出者的可能结局，不是新批次总体比例的置信区间。',
          '独立追踪同温新批并尽量获得终点完整状态，提出支持或否定实际高温失效排序的结果，区分与原批界限。')

    def totals(rows):
        for temp, values in group(rows, lambda r: r['c']).items():
            yield temp, len(values), sum(r['tag'] == 1 for r in values), sum(r['t'] for r in values)

    data = c.table(src, 'c n failures hours', totals, 'Cohort sizes, failures, and exposure including all censored hours.')
    rates = {t: 1000*f/h for t, n, f, h in data}
    train = [(1000/(t+273.15), log(r)) for t, r in rates.items() if t < 260]
    x, y = [mean(v) for v in zip(*train)]
    slope = sum((a-x)*(b-y) for a, b in train)/sum((a-x)**2 for a, b in train)
    prediction = exp(y+slope*(1000/533.15-x))
    c.add(dict(slope=slope, predicted=prediction, observed=rates[260], factor=prediction/rates[260],
               fraction=next(f/n for t, n, f, h in data if t == 260)),
          """with q as (select c,1000./(c+273.15) z,1000.*failures/hours r,failures*1./n u from x),
          a as (select avg(z) v,avg(ln(r)) w,(avg(z*ln(r))-avg(z)*avg(ln(r)))/(avg(z*z)-avg(z)*avg(z)) b
          from q where c<>260),p as (select b,exp(w+b*(z-v)) y,r,u from a,q where c=260)
          select b,y,r,y/r,u from p""",
          'H级绝缘匝间失效试验，c 为温度（°C），n 为台数，failures 为所见失效数，hours 为含删失贡献的总在试台时。以 r=1000×failures/hours 作每千台时失效率。仅用 c<260 的温度点等权做带截距最小二乘，拟合 ln(r) 对 1000/(c+273.15) 的直线，报斜率 slope、外推260°C的还原速率 predicted、该温度所见速率 observed、factor=predicted/observed 和该组 failures/n 即 fraction。仅 factor 在[0.8,1.25]才允许沿用低温拟合排程。解释为何用台时、热加速模型依赖何种失效机理和危险率假设，以及删失可能造成的偏差。',
          '引用外推与实测速率及倍数，判断能否沿用并说明偏差方向。',
          '解释同一主导热激活过程可支持对数速率与绝对温度倒数近似线性，机理切换会破坏外推。',
          '说明台时计及不同跟踪长度，作为恒定危险率解释依赖近似指数寿命与非信息删失，观测失效份额不等于速率。',
          '以新温度或新批延长跟踪并核实失效模式，给出速率误差或机理证据的否决条件。')

    def ranked(rows):
        for temp, values in group(rows, lambda r: r['c']).items():
            yield temp, *(sorted(r['t'] for r in values if r['tag'] == 1)[:5])

    data = c.table(src, 'c a b d e f', ranked, 'First five observed failure times, retaining tied events separately.')
    spreads = [(f-a, t, len({a, b, d, e, f}), max(y-x for x, y in zip([a, b, d, e], [b, d, e, f])), f)
               for t, a, b, d, e, f in data]
    feasible = [v for v in spreads if v[2] >= 4 and v[-1] <= 2000]
    s, t, k, pause, last = max(feasible, key=lambda v: (v[0], -v[1]))
    c.add(dict(options=len(feasible), chosen=t, span=s, distinctTimes=k, gap=pause, delay=last-min(v[-1] for v in spreads)),
          """with a1 as (select c,f-a s,1+(a<b)+(b<d)+(d<e)+(e<f) k,max(b-a,d-b,e-d,f-e) p,f from x)
          select count(*) over(),c,s,k,p,f-(select min(f) from x) from a1 where k>=4 and f<=2000 order by s desc,c limit 1""",
          'H级绝缘电机试验，每个温度 c（°C）取最早五次已观测匝间失效时间 a、b、d、e、f（小时），同刻失效各占一列。为分阶段拆检选温度，要求第五次≤2000 且前五次至少四个不同时刻。在可选温度中优先取首末时间跨度最大者，并列取较低温。报可选温度数 options、所选 chosen、其跨度 span、不同时间数 distinctTimes、四个相邻时间差最大值 gap 及第五次时间比全表最早第五次晚多少小时 delay。若 gap>300 则另设固定中检。解释拆检覆盖与时长取舍、同刻失效和只看前五次的证据局限。',
          '按约束选择温度并决定是否加中检，结合跨度和相对延时解释取舍。',
          '说明较分散的时刻有利于区分老化阶段，但最大空档可能漏掉快速变化。',
          '指出同刻记录或由定期检查造成，最早五次偏向早期失效且无完整删失信息，不能代表寿命分布。',
          '独立批次加密或连续监测并分阶段拆检，明确何种事件间隔或损伤进展将改变中检建议。')


def flow(c):
    src = 'MATTINGL'
    pre = '流量计实验室间比对，lab 是实验室编号。'
    data = c.table(src, 'lab a b')
    u = median(y for k, y, z in data)
    v = median(z for k, y, z in data)
    scores = [(k, 500000*((y-u)/u+(z-v)/v), 500000*((y-u)/u-(z-v)/v)) for k, y, z in data]
    shared = max(scores, key=lambda r: abs(r[1]))
    mismatch = max(scores, key=lambda r: abs(r[2]))
    c.add(dict(commonLab=shared[0], common=shared[1], diffLab=mismatch[0], diff=mismatch[2],
               commonN=sum(abs(z) > 1500 for k, z, w in scores), diffN=sum(abs(w) > 400 for k, z, w in scores)),
          """with r as (select a,b,row_number() over(order by a) i,row_number() over(order by b) j from x),
          mid as (select avg(case when i in (9,10) then a end) u,avg(case when j in (9,10) then b end) v from r),
          q as (select lab,500000*(a/u+b/v-2) z,500000*(a/u-b/v) d from x,mid)
          select (select lab from q order by abs(z) desc,lab limit 1),(select z from q order by abs(z) desc,lab limit 1),
          (select lab from q order by abs(d) desc,lab limit 1),(select d from q order by abs(d) desc,lab limit 1),
          sum(abs(z)>1500),sum(abs(d)>400) from q""",
          pre+'a、b 为两台表在同实验室的流量结果（原表单位）。各列以自身中位数 M 为参照（偶数取中间两值平均），算相对偏差 10⁶×(读数/M−1)，单位 ppm。记两列偏差为 A、B，逐行求 U=(A+B)/2、V=(A−B)/2。报 |U| 最大的 commonLab 及其带符号值 common，|V| 最大的 diffLab 及其带符号值 diff，并列取小编号。报 |U|>1500、|V|>400 的实验室数 commonN、diffN。两类只要有超限就分别安排共同比例偏差排查和仪表差异排查，各优先检查最极端者。解释两方向如何定位原因、中位参照的局限。',
          '对两种超限分别决定排查并指出优先实验室和偏差方向。',
          '说明共同标准或介质修正偏差可令两表同向变化，单表安装、漂移或响应差异更可能改变半差。',
          '明确跨室中位数可随共同偏差移动，极端半和或半差都不能单独认定真实故障。',
          '独立可溯源流量基准下交叉换表或换实验室，写明跟随表还是跟随实验室将如何改判。')

    def long(rows):
        for r in rows:
            yield r['lab'], 1, r['a']
            yield r['lab'], 2, r['b']

    data = c.table(src, 'lab meter rate', long, 'Unpivot each paired result into meters 1 (3082) and 2 (37846).')
    pairs = {k: tuple(v for _, m, v in sorted(rows)) for k, rows in group(data, lambda r: r[0]).items()}
    errors = []
    for lab, (a, b) in pairs.items():
        train = [v for k, v in pairs.items() if k != lab]
        delta = mean(y-x for x, y in train)
        multiplier = sum(x*y for x, y in train)/sum(x*x for x, y in train)
        errors.append((abs(a+delta-b), abs(a*multiplier-b)))
    additive, scale = zip(*errors)
    c.add(dict(offset=mean(additive), factor=mean(scale), peakA=max(additive), peakB=max(scale),
               wins=sum(b < a for a, b in errors), margin=mean(additive)-mean(scale)),
          """with p as (select lab,max(case meter when 1 then rate end) a,max(case meter when 2 then rate end) b
          from x group by lab),z as (select *,sum(b-a) over() s,sum(a*b) over() t,sum(a*a) over() u from p),
          err as (select abs(a+(s-b+a)/17.-b) v,abs(a*(t-a*b)/(u-a*a)-b) w from z)
          select avg(v),avg(w),max(v),max(w),sum(w<v),avg(v-w) from err""",
          pre+'meter=1、2 是两台表，rate 为同一原表单位的流量结果。记同室表1、表2为 A、B。每次完整留出一室，只用其余室比较两种由 A 预测 B 的换算，平移法为 A+训练室(B−A)均值，倍率法为 A×Σ(AB)/Σ(A²)，求和仅含训练室。汇总各留出室的绝对误差，依平移、倍率的顺序报平均绝对误差 offset、factor 和最大绝对误差 peakA、peakB，倍率法绝对误差严格更小的室数 wins，以及 margin=offset−factor。仅当 margin≥1 且 peakB≤peakA 才换用倍率法。说明胜场数的局限、零偏与比例误差的成因，以及为何跨室留出仍不足以证明跨流量适用或绝对准确。',
          '根据平均误差收益及最坏误差代价判断换算方法，说明胜场数不能替代误差幅度。',
          '区分固定零点偏移产生的加性差与灵敏度或流量系数误差产生的比例差。',
          '指出样本集中于一个流量区间，跨室仍未覆盖宽量程非线性，换算接近不证明绝对准确。',
          '在独立实验室以多档可溯源流量验证锁定模型，说明何种误差模式会推翻选择。')

    def contrasts(rows):
        for r in rows:
            a, b = round(10*r['a']), round(10*r['b'])
            yield r['lab'], a+b, b-a

    data = c.table(src, 'lab total gap', contrasts,
                   'Sum and second-minus-first difference of paired readings, in tenths of source units.')
    g = [d/10 for _, u, d in data]
    all_pairs = [(abs(b-a)/10, min(i, j), max(i, j)) for (i, _, a), (j, _, b) in combinations(data, 2)]
    diff = [v for v in all_pairs if v[0] > 30]
    ranked = []
    for i, u, d in data:
        rest = [q/10 for j, _, q in data if j != i]
        ranked.append((stdev(rest), i, mean(rest)))
    best, k, avg = min(ranked)
    # Use total to check whether the largest gap disagreement also has a common flow discrepancy.
    biggest, x, y = min(all_pairs, key=lambda v: (-v[0], v[1], v[2]))
    sums = {i: u for i, u, _ in data}
    c.add(dict(pairs=len(diff), maxGap=biggest, meanDiff=abs(sums[x]-sums[y])/20,
               full=stdev(g), labId=k, reduced=best, shift=avg-mean(g)),
          """with p as (select a.lab i,b.lab j,abs(a.gap-b.gap)/10. d,abs(a.total-b.total)/20. v
          from x a join x b on a.lab<b.lab),f as (select sum(d>30) over() n,d,v from p order by d desc,i,j limit 1),
          s as (select a.lab,avg(b.gap) u,sqrt((sum(b.gap*b.gap)-sum(b.gap)*avg(b.gap))/(count(*)-1))/10. w
          from x a join x b on a.lab<>b.lab group by a.lab order by w,a.lab limit 1)
          select n,d,v,sqrt((sum(gap*gap)-sum(gap)*avg(gap))/(count(*)-1))/10.,s.lab,w,(u-avg(gap))/10. from x,s,f""",
          pre+'total 和 gap 分别为同室两表流量和、表2减表1，均为原值乘10。先还原单位。枚举不同实验室的无序对，报两室表差之差的绝对值>30的对数 pairs、最大绝对差 maxGap 以及最大那对的室内两表平均流量之绝对差 meanDiff（并列按小编号再大编号升序）。报各室表差的样本标准差 full。每次删除一室重算，报标准差最小时的 labId（并列取小）、最小标准差 reduced 及此时表差均值减全体均值 shift。标准差分母用相应室数减1。若 reduced/full<0.9 则优先复测该室。结合 shift 和 meanDiff 解释异常影响方向与流量水平的作用，讨论配对数的独立性和删室能否作为剔除依据。',
          '依据删室前后标准差比值确定复测优先级，并引用均值位移说明影响方向。',
          '解释共同偏移可在表差中抵消，但量程依赖、流速场等能改变表差，结合最大差那对的平均流量差讨论。',
          '指出事后选取降幅最大者有选择偏差且多对共享实验室，不能凭降幅或配对数认定错误并剔除。',
          '在可比流量水平按盲序复测该室与对照室，说明何种表差复现或消失会改判。')


def bearing(c):
    src = 'MCCOOL82'
    pre = '五种钢的滚动接触疲劳试验，寿命单位为百万转。'
    data = c.table(src, 'a b c d e')
    stats = []
    for k, series in enumerate(zip(*data), 1):
        x = list(map(log, sorted(series)))
        y = [log(-log(1-(i-.3)/(len(series)+.4))) for i in range(1, len(series)+1)]
        slope = sum((u-mean(x))*(v-mean(y)) for u, v in zip(x, y))/sum((u-mean(x))**2 for u in x)
        intercept = mean(y)-slope*mean(x)
        value = exp((log(-log(.9))-intercept)/slope)
        stats.append((value, k, slope, exp(-intercept/slope), min(series)))
    (life, k, slope, scale, first), (runner, j, *_) = sorted(stats, key=lambda r: (-r[0], r[1]))[:2]
    sql = ' union all '.join(f'select {i} k,{n} y from x' for i, n in enumerate('abcde', 1))
    c.add(dict(steel=k, shape=slope, scale=scale, life=life, first=first, runner=j, advantage=life-runner),
          f"""with q as ({sql}),p as (select k,y,(row_number() over(partition by k order by y)-.3)/10.4 r from q),
          l as (select k,ln(y) u,ln(-ln(1-r)) v,y from p),
          b as (select k,(avg(u*v)-avg(u)*avg(v))/(avg(u*u)-avg(u)*avg(u)) beta,
          avg(u) a,avg(v) d,min(y) f from l group by k),
          s as (select k,beta,exp(a-d/beta) eta,exp(a+(ln(-ln(.9))-d)/beta) t,f from b)
          select k,beta,eta,t,f,lead(k) over w,t-lead(t) over w from s window w as(order by t desc,k)
          order by t desc,k limit 1""",
          pre+'a 至 e 对应钢号1至5，各列独立排序。每种钢单独按寿命 t 从小到大给秩 i（从1起），n 为该钢样本量，令 p=(i−0.3)/(n+0.4)。等权最小二乘拟合 ln[−ln(1−p)]=A+B ln(t)，取形状 B、尺度 exp(−A/B)、拟合10%失效寿命 L=exp((ln[−ln(0.9)]−A)/B)。按 L 从高到低排，并列取小号。报冠军 steel、其形状 shape、尺度 scale、L 即 life、其最小观测寿命 first、亚军编号 runner 和冠军 L 减亚军 L 得 advantage。仅 advantage≥1 且 life≥6 才优先试制冠军。解释低分位选择、形状参数对应的危险率趋势及物理机理，以及这种估计能否当保证下限。',
          '用冠军低分位和对亚军的优势决定试制，说明关注早期失效而非平均寿命。',
          '根据拟合形状指出危险率变化方向，并联系接触疲劳裂纹累积等合理机制。',
          '说明小样本排序拟合的低分位受尾部和分布假设影响，不能当有覆盖保证的保守下限。',
          '新批钢在可比载荷及润滑下独立验证早期失效分位，给出优势或达标性改变的条件。')

    def unpivot(rows):
        for k, col in enumerate('abcde', 1):
            for row in rows:
                yield k, row[col]

    data = c.table(src, 'g t', unpivot, 'Stack independent steel samples 1 to 5 from the five columns.')
    options = []
    for g in range(1, 6):
        times = [y for k, y in data if k == g]
        for horizon in range(5, 21):
            fail = sum(t <= horizon for t in times)
            uptime = sum(min(t, horizon) for t in times)
            cost = (120*fail+30*(len(times)-fail))/uptime
            options.append((cost, g, horizon, fail, uptime))
    price, g, h, fail, days = min(options)
    base = min(v for v in options if v[2] == 12)
    c.add(dict(grade=g, interval=h, failures=fail, uptime=days, rate=price,
               fixed=base[0], saving=1-price/base[0]),
          """with recursive h(d) as (values(5) union all select d+1 from h where d<20),
          e as (select g,d,sum(t<=d) n,sum(min(t,d)) u,sum(case when t<=d then 120. else 30. end)/sum(min(t,d)) z
          from x,h group by g,d),b as (select min(z) y from e where d=12)
          select g,d,n,u,z,y,(y-z)/y from e,b order by z,g,d limit 1""",
          pre+'g 为钢号，t 为单件寿命。候选预防更换间隔 h 是5至20的每个整数。若 t≤h 则失效更换，费用120元，否则到期更换，费用30元。每件贡献运行量 min(t,h)，更换停时忽略。每种钢每种间隔用费用总和除以运行量总和作单位运行成本（元/百万转），按成本、钢号、间隔依次升序选择。报钢号 grade、间隔 interval、该组合失效数 failures、总运行量 uptime、单位成本 rate，另报固定 h=12 时跨钢号最低单位成本 fixed 及 saving=1−rate/fixed。仅 saving≥0.1 才允许更换间隔偏离12。解释为什么用总量之比、提前更换的物理取舍和经验最优化局限。',
          '按固定间隔下也重选钢号的基准核对节省比例，决定是否调整间隔并指明候选。',
          '说明早换可在疲劳损伤扩展前减少高价失效，却舍弃剩余寿命并增加更换频次。',
          '说明更新周期长期成本按运行量加权，依赖更新后寿命分布稳定，样本内筛选多方案会高估收益。',
          '用独立批次同工况对比锁定方案与固定间隔基准，记录实际总成本和运行量，给出改判条件。')

    def paired(rows):
        for g, name in enumerate('abcde', 1):
            for rank, row in enumerate(rows, 1):
                yield g, rank, round(row[name]*100)

    data = c.table(src, 'g pos life', paired, 'Index ascending ranks within each steel and express lives in 10,000 revolutions.')
    samples = {g: [t for k, r, t in data if k == g] for g in range(1, 6)}
    wins = {}
    for g, h in product(samples, repeat=2):
        if g == h:
            continue
        a, b = samples[g], samples[h]
        win = lambda x, y: (x>y)+.5*(x==y)
        full = mean(win(u, v) for u, v in product(a, b))
        robust = min(mean(win(u, v) for u, v in product(a[:i]+a[i+1:], b[:j]+b[j+1:]))
                     for i, j in product(range(10), repeat=2))
        wins[g, h] = full, robust
    scores = {g: min((v, h, u) for (k, h), (u, v) in wins.items() if k == g) for g in samples}
    g = max(scores, key=lambda k: (scores[k][0], -k))
    robust, h, full = scores[g]
    paired_rate = mean((u > v)+.5*(u == v) for u, v in zip(samples[g], samples[h]))
    c.add(dict(chosen=g, rival=h, score=robust, base=full, drop=full-robust, ranked=paired_rate),
          """with pairs as (select a.g i,b.g j,a.pos u,b.pos v,(a.life>b.life)+.5*(a.life=b.life) z
          from x a join x b on a.g<>b.g),allpairs as (select i,j,avg(z) b from pairs group by i,j),
          cut as (select i,j,avg(z) w from pairs where u<10 and v>1 group by i,j),
          q as (select i,j,w,b,row_number() over(partition by i order by w,j) k from cut join allpairs using(i,j)),
          r as (select i,j,avg(z) y from pairs where u=v group by i,j)
          select i,j,w,b,b-w,y from q join r using(i,j) where k=1 order by w desc,i limit 1""",
          '滚动接触疲劳，g 是钢号，pos 是各钢内寿命升序秩，life 为寿命（万转）。对每一有序钢对 (i,j)，i≠j，取两组全部跨组组合，i 寿命更长计1，相同计0.5，否则0，取均值得胜分。两组各任删一件，重算胜分，所有删法中最小值为该对保守分。每种 i 的得分是对其所有对手的最小保守分，选得分最高者，选钢与选最难对手时同分均取小钢号。报所选 chosen、最难对手 rival、得分 score、这对未删原胜分 base、drop=base−score，另报这对未删时只比较相同 pos 的平均胜分 ranked。若 score≥0.65 才列为稳健候选。解释最不利删法、同秩比较的含义及跨工况外推边界。',
          '按最差对手下的保守分判定并结合原胜分说明敏感度，区分全组合与同秩结果。',
          '说明移除候选最长寿件和对手最短寿件可使候选最不利，删件检验的是对极端样件的依赖。',
          '指出同秩是人为按寿命排序、不是实际成对，接触载荷或润滑改变损伤机制时排名可能改变。',
          '以独立钢批、匹配工况或受控载荷分层重测胜分，给出否定稳健排序的观察。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true', help='Require the exact cached files without using the network.')
    args = parser.parse_args()
    RAW.mkdir(parents=True, exist_ok=True)
    cases = Cases(args.offline)
    for build in (axles, composites, cement, welding, tape, dielectric, motors, flow, bearing):
        build(cases)
    cases.finish()


if __name__ == '__main__':
    main()
