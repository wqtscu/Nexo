#!/usr/bin/env python3
"""Rebuild n01–n35 using only Python 3.10+, SQLite 3.32+ and curl (online)."""
import argparse
import csv
import gzip
import hashlib
import io
import json
import math
import sqlite3
import subprocess
import zipfile
from collections import Counter, defaultdict, namedtuple
from datetime import datetime
from operator import attrgetter
from pathlib import Path
from statistics import fmean as avg, median

OUT = Path(__file__).resolve().parents[3] / 'build' / 'frontier' / 'nature'
CACHE = OUT / 'cache'
SOURCES, TASKS = {}, {}
NOAA = 'https://library.noaa.gov/blogs/news-research-highlights/question-of-the-quarter-noaacopyright'
NWS = 'https://www.weather.gov/disclaimer'
COOPS = 'https://tidesandcurrents.noaa.gov/disclaimers.html'
TIDE = (
    'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?begin_date=20180101'
    '&end_date=20181231&station=9414290&product={}&datum=MLLW&time_zone=gmt&units=metric'
    '&interval=h&application=scientific-reproducibility&format=csv'
)


def source(key, domain, title, author, page, terms, note, *files):
    SOURCES[key] = dict(
        sourceId='nature-' + str(key),
        domain=domain,
        sourceName=title,
        creator=author,
        url=page,
        license=(
            'CC BY 4.0'
            if isinstance(key, int)
            else 'US public domain (NOAA federal observations and products)'
        ),
        licenseUrl=terms,
        transformations=note,
        files=[dict(file=f, url=u, sha256=s) for f, u, s in files],
    )


def uci(uid, slug, name, subject, author, doi, note, digest):
    source(
        uid,
        subject,
        name,
        author + ', UCI Machine Learning Repository',
        'https://doi.org/10.24432/' + doi,
        'https://creativecommons.org/licenses/by/4.0/',
        note,
        (f'{uid}.zip', f'https://archive.ics.uci.edu/static/public/{uid}/{slug}.zip', digest),
    )


uci(
    372,
    'htru2',
    'HTRU2',
    '射电天文学',
    'R. Lyon (2015)',
    'C5DK6R',
    'HTRU_2.csv 全部候选。按原列号命名形状特征，避免 ARFF 与说明文件对高阶矩名称的差异。',
    'ba442c076dd22a8952700f26e38499fc1806037dcf7bea0e125e6bfba393f379',
)
uci(
    89,
    'solar+flare',
    'Solar Flare',
    '太阳物理',
    'G. Bradshaw, donor (1989)',
    'C5530G',
    'flare.data1、flare.data2 去各自说明行后加年份合并，保留重复行。',
    '3375fec68ba1e3215081e25de66752fd96a26dbcfada9d0767c4a413b9b03c63',
)
uci(
    52,
    'ionosphere',
    'Ionosphere',
    '空间物理',
    'V. Sigillito, S. Wing, L. Hutton, K. Baker (1989)',
    'C5W01B',
    'ionosphere.data 顺序编号，每条记录的实部、虚部按脉冲序号展开，g 映为 1。',
    '4d218ece62756c99659011a13052d06464f13cb2b3d0410ce2aef16de1403860',
)
uci(
    146,
    'statlog+landsat+satellite',
    'Statlog (Landsat Satellite)',
    '地表遥感',
    'A. Srinivasan (1993)',
    'C55887',
    'sat.trn 后接 sat.tst，每个窗口展开为九个像元，中心标签不扩作邻居真值。',
    '7c54e0e11c872a1b0b647da370d596dcb06746159cce4121d92ccd70b7d7ce3c',
)
uci(
    172,
    'ozone+level+detection',
    'Ozone Level Detection',
    '大气环境',
    'K. Zhang, W. Fan, X. Yuan (2008)',
    'C5NG6W',
    '仅 eighthr.data。日期改为公历日序和年月，问号置空。气象指标保留源表刻度，不作单位换算。',
    'b0ff07fc723325743441dac8239ed1de6c9e1410afc40cb50cc273bd4b359325',
)
uci(
    122,
    'el+nino',
    'El Nino (TAO)',
    '热带海气相互作用',
    'TOGA / NOAA PMEL (1999)',
    'C5WG62',
    'tao-all2.dat.gz。还原四位年份，小数点占位符置空，经度统一为东经 0–360 度。仅使用题中指定覆盖区。',
    '345c0553201b3ea8963062b5ac38bde90b00898a418b3a7ff864e9e9efdc99c8',
)
source(
    'ndbc',
    '海面气象',
    'NDBC 41001 standard meteorological data (2021)',
    'NOAA NDBC',
    'https://www.ndbc.noaa.gov/station_history.php?station=41001',
    NWS,
    '2021 年历史文件全部观测，转 UTC 分钟序，按字段清除缺测码。保留时段空缺。',
    (
        'ndbc.gz',
        'https://www.ndbc.noaa.gov/data/historical/stdmet/41001h2021.txt.gz',
        'f174b171f4d487c089f6d7fc0ef44ef997edcbea9bd755622ee333b28f9d36c0',
    ),
)
source(
    'hurdat',
    '热带气旋气候学',
    'Atlantic HURDAT2 1851–2023 (May 2024)',
    'NOAA National Hurricane Center',
    'https://www.nhc.noaa.gov/data/#hurdat',
    NWS,
    '取 2004–2023 年编号的大西洋气旋，含非常规观测。时刻转 UTC 分钟序，缺测码 -999 置空。',
    (
        'hurdat.txt',
        'https://www.nhc.noaa.gov/data/hurdat/hurdat2-1851-2023-051124.txt',
        '7c54d0a527ff943b7d2a049df88b59062f042aee9f6474f7259eab3b7ba91943',
    ),
)
source(
    'crn',
    '陆面气候',
    'USCRN Goodwell 2 E hourly (2021)',
    'NOAA NCEI',
    'https://www.ncei.noaa.gov/access/crn/products.html',
    NOAA,
    '取本地标准时小时结束时刻，按小时连续编号。去除缺测码及质控未通过的辐射、地表温度和相对湿度。',
    (
        'uscrn.txt',
        'https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/2021/CRNH0203-2021-OK_Goodwell_2_E.txt',
        '0eb33b18b202d833b396b4da7f43cd2d3a08b33255387c3b27278a32d3fbf51b',
    ),
)
source(
    'coops',
    '潮汐观测',
    'CO-OPS San Francisco 9414290 (2018)',
    'NOAA CO-OPS',
    'https://tidesandcurrents.noaa.gov/stationhome.html?id=9414290',
    COOPS,
    '逐 UTC 小时匹配审定水位和潮汐预报，以 MLLW 为基准，将米换作整数毫米。',
    (
        'hourly_height.csv',
        TIDE.format('hourly_height'),
        'dff1a9c57457ca9153e21b3ad111b539435c015adef3a24dac0963aef4025efe',
    ),
    (
        'predictions.csv',
        TIDE.format('predictions'),
        'c43d94a59a37041893a21d039e29db32305a37185db28293f4b7286be12d44c4',
    ),
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def prepare(offline):
    CACHE.mkdir(parents=True, exist_ok=True)
    for s in SOURCES.values():
        for item in s['files']:
            path = CACHE / item['file']
            if not path.exists():
                if offline:
                    raise FileNotFoundError(path)
                content = subprocess.check_output(
                    [
                        'curl',
                        '--disable',
                        '--fail',
                        '--silent',
                        '--show-error',
                        '--location',
                        '--proto',
                        '=https',
                        '--proto-redir',
                        '=https',
                        '--max-time',
                        '150',
                        '--max-filesize',
                        '16000000',
                        item['url'],
                    ]
                )
                if sha(content) != item['sha256']:
                    raise ValueError(f"Upstream changed: {path.name} {sha(content)}")
                with path.open('xb') as f:
                    f.write(content)
            if sha(path.read_bytes()) != item['sha256']:
                raise ValueError(f"Unexpected local checksum: {path}")


def lines(uid, member):
    with zipfile.ZipFile(CACHE / f'{uid}.zip') as z:
        raw = z.read(member)
    if member.endswith('.gz'):
        raw = gzip.decompress(raw)
    return raw.decode('ascii').splitlines()


def table(columns, records):
    row = namedtuple('Row', columns)
    return [row(*r) for r in records]


def grouped(records, key, value=lambda r: r):
    groups = defaultdict(list)
    for r in records:
        groups[key(r)].append(value(r))
    return groups


def check_sql(buf, fields, query, results):
    # Read back the exact CSV as a second implementation. No Python-derived grouping
    # or answer values are given to this query.
    db = sqlite3.connect(':memory:')
    try:
        for f in ('sqrt', 'exp', 'sin', 'cos', 'radians', 'atan2', 'log'):
            fn = getattr(math, f)
            db.create_function('ln' if f == 'log' else f, 2 if f == 'atan2' else 1, fn)
        db.execute('create table t (' + ','.join(x + ' numeric' for x in fields) + ')')
        reader = csv.reader(io.StringIO(buf))
        if next(reader) != fields:
            raise ValueError('header')
        db.executemany(
            'insert into t values (' + ','.join('?' * len(fields)) + ')',
            ([x if x else None for x in r] for r in reader),
        )
        if 't' in fields:
            db.execute('create index by_hour on t(t)')
        (reference,) = db.execute(query).fetchall()
        for (k, val), other in zip(results.items(), reference, strict=True):
            if isinstance(val, int):
                ok = val == other
            else:
                ok = math.isfinite(val) and math.isclose(val, other, abs_tol=2e-9, rel_tol=1e-10)
            if not ok:
                raise ValueError((k, val, other))
    finally:
        db.close()


def task(n, source_key, data, columns, result, check, question, *rubric):
    tid = f'n{n:02d}'
    s = SOURCES[source_key]
    fields = columns.split()
    question = (
        '请对附件整表计算，不抽样，中间步骤不舍入。'
        + question
        + '只返回一个 JSON 对象，数值键为 '
        + '、'.join(result)
        + '，另给字符串键 diagnosis，用中文说明判断、证据、局限和验证方案。计数用整数，其余数值至少保留六位小数或给出原值。'
    )
    if not (
        4 <= len(result) <= 7
        and len(rubric) == 4
        and len(question) <= 1500
        and 0 < len(data) <= 600000
        and tid not in TASKS
        and all(k in question.split('只返回')[0] for k in result)
    ):
        raise ValueError(tid)
    fp = io.StringIO()
    writer = csv.writer(fp, lineterminator='\n')
    writer.writerow(fields)
    writer.writerows(map(attrgetter(*fields), data))
    payload = fp.getvalue().encode('utf8')
    if not csv.Sniffer().has_header(fp.getvalue()[:8192]):
        raise ValueError(f'unrecognized header: {tid}')
    if len(payload) >= 12 * 1024**2:
        raise ValueError(tid)
    check_sql(fp.getvalue(), fields, check, result)
    (OUT / (tid + '.csv')).write_bytes(payload)
    TASKS[tid] = dict(
        id=tid,
        **{k: s[k] for k in ('domain', 'sourceId', 'sourceName', 'url')},
        csv=tid + '.csv',
        rows=len(data),
        sha256=sha(payload),
        question=question,
        questionSha256=sha(question.encode('utf8')),
        expected=result,
        tolerance={k: 0 if isinstance(v, int) else 1e-6 for k, v in result.items()},
        rubric=rubric,
    )
    print(tid, len(data), flush=True)


def pulsars():
    d = table(
        'idx center scale p3 p4 dm rms d7 d8 star',
        (
            (i, *map(float, a[:-1]), int(a[-1]))
            for i, a in enumerate(map(lambda x: x.split(','), lines(372, 'HTRU_2.csv')), 1)
        ),
    )
    label = '射电脉冲候选的 star=1 表示标为脉冲星，0 为其余候选。'
    p = {r.idx for r in sorted(d, key=lambda x: (-x.p3, x.idx))[:1300]}
    v = {r.idx for r in sorted(d, key=lambda x: (x.d7, x.idx))[:1300]}
    y = {r.idx for r in d if r.star}
    task(
        1,
        372,
        d,
        'idx p3 d7 star',
        dict(
            overlap=len(p & v),
            onlyP=len((p - v) & y),
            onlyD=len((v - p) & y),
            gain=len((v - p) & y) / len(v - p),
            misses=len(y - p - v),
        ),
        """with z as (select *,row_number() over(order by p3 desc,idx)<=1300 a,
              row_number() over(order by d7,idx)<=1300 b from t)
            select sum(a*b),sum(a*(1-b)*star),sum(b*(1-a)*star),avg(star) filter(where b and not a),
            sum((1-a)*(1-b)*star) from z""",
        label
        + 'p3、d7 分别为轮廓、色散搜索曲线的无量纲形状特征。P 复查 p3 最大的1300条，D 复查 d7 最小的1300条，同值按 idx 小者先。求两名单重叠条数 overlap、仅 P 和仅 D 各自的真阳性条数 onlyP 和 onlyD、在 P 后追加 D 的新增真阳性占新增条目的比例 gain、两名单都漏掉的真阳性数 misses。若新增名单纯度至少20%才值得追加，是否接受？解释互补性与候选和天体计数差异，给出新观测盲验及否决条件。',
        '用新增条目而非整份 D 作分母，按 20% 门槛决策。',
        '结合两个独占真阳性数说明两种特征的互补或冗余。',
        '指出多候选可能对应同一天体，不能把新增条目当新天体。',
        '新天区独立标注新增候选，并说明纯度未达标时停用。',
    )
    tp = sum(r.star for r in d if r.p3 >= 1)
    fp = sum(1 - r.star for r in d if r.p3 >= 1)
    hit, fa = tp / len(y), fp / (len(d) - len(y))
    task(
        2,
        372,
        d,
        'p3 star',
        dict(sens=hit, fpr=fa, sample=tp / (tp + fp), field=hit / (hit + 199 * fa), critical=fa / (fa + hit)),
        """with u as (select avg(p3>=1) filter(where star) a,avg(p3>=1) filter(where not star) b,
         avg(star) filter(where p3>=1) s from t) select a,b,s,a*.005/(a*.005+b*.995),b/(a+b) from u""",
        label
        + '用无量纲轮廓特征 p3≥1 初筛。求真阳性率 sens、假阳性率 fpr（在负类内）及样本阳性预测值 sample。若新巡天只把阳性先验变为0.005，条件命中率不变，按贝叶斯公式 π·sens/[π·sens+(1−π)·fpr] 算新纯度 field，并反解达到0.5纯度所需的最低先验 critical。能否承诺新台站入选者至少一半为真？解释基率、仪器漂移风险及如何实测检验迁移假设。',
        '比较 field 与一半并核对先验相对 critical 的位置。',
        '说明背景基数如何放大假阳性对纯度的影响。',
        '指出台站噪声或增益变化可能改变类条件通过率。',
        '新台站对入选和未入选样本独立标注，分真值比较通过率并界定何时拒绝迁移。',
    )
    cuts = [i / 10 for i in range(5, 31)]

    def cost(c, validation):
        return sum(
            (8 if r.star else 1) for r in d if (r.idx % 5 == 0) == validation and (r.p3 >= c) != r.star
        )

    c = min(cuts, key=lambda x: (cost(x, False), -x))
    q = [r for r in d if r.idx % 5 == 0]
    task(
        3,
        372,
        d,
        'idx scale p3 star',
        dict(
            cut=c,
            trainCost=cost(c, False),
            testCost=cost(c, True),
            fixed=cost(1, True),
            testMiss=sum(r.star for r in q if r.p3 < c),
            weakMiss=avg(r.p3 < c for r in q if r.star and r.scale < 45),
        ),
        """with recursive grid(j) as (select 5 union all select j+1 from grid where j<30),
         fit as (select j/10.0 u,sum((1+7*star)*((p3>=j/10.0)<>star)) e from grid,t where idx%5<>0
         group by j order by e,j desc limit 1)
         select u,e,sum((1+7*star)*((p3>=u)<>star)),sum((1+7*star)*((p3>=1)<>star)),
         sum(star*(p3<u)),avg(p3<u) filter(where star and scale<45) from t,fit where idx%5=0""",
        label
        + 'idx 为原行号，scale 为积分轮廓标准差（原始强度单位），p3 无量纲。留出 idx 能被5整除的行，其余训练。筛选 p3≥阈值，漏一条损失8、误选一条损失1。仅在训练集从 k/10（整数 k 从5到30）中最小化总损失，平局取大阈值。报阈值 cut、训练最小损失 trainCost、冻结后留出总损失 testCost、固定阈值1的留出损失 fixed、优化规则留出漏检数 testMiss 及留出中 scale<45 的正类漏检率 weakMiss。相较固定阈值，是否降低留出损失且该亚组漏检率≤0.1？解释代价权衡、按行切分的风险及更可靠的验证。',
        '同时比较留出损失和亚组漏检门槛。',
        '解释漏检比误选昂贵时扩大复查范围的动机。',
        '指出行号切分可能让同一观测源或批次跨集。',
        '建议整源或整批留出，冻结阈值同时复核损失及亚组漏检。',
    )


def flares():
    d = table(
        'yr kind spot dist activity change prev hist became area largest c m x',
        (
            (yr, *a[:3], *map(int, a[3:]))
            for idx, yr in enumerate((1969, 1978), 1)
            for a in (line.split() for line in lines(89, 'flare.data' + str(idx))[1:])
        ),
    )
    label = '太阳活动区记录按 yr 分两个观测期，每行 c、m、x 为未来24小时各级耀斑次数。'
    t = [r for r in d if r.yr == 1978]
    counts = [r.c + r.m + r.x for r in t]
    mean = avg(counts)
    task(
        4,
        89,
        d,
        'yr c m x',
        dict(
            rate=mean,
            zero=counts.count(0) / len(t),
            poisson=math.exp(-mean),
            dispersion=avg((x - mean) ** 2 for x in counts) / mean,
            tail=sum(x for x in counts if x >= 3) / sum(counts),
        ),
        """with a as (select c+m+x z from t where yr=1978)
         select avg(z),avg(z=0),exp(-avg(z)),avg(z*z)/avg(z)-avg(z),
         1.*sum(iif(z>=3,z,0))/sum(z) from a""",
        label
        + '只诊断1978期。令 N=c+m+x，求每行均值 rate、零次行占比 zero、同均值泊松分布的零概率 poisson=exp(−rate)、总体方差（分母为行数）除以均值 dispersion、N≥3 的行贡献的耀斑次数占比 tail。若离散比必须介于0.8与1.2且零概率误差≤0.03，是否接受同强度泊松模型？解释高活动区、重复观测局限和可证伪的分层检验。',
        '按两个门槛判断泊松模型是否合格。',
        '用高计数尾部或不同区域强度的混合解释过度离散。',
        '指出同活动区的重叠时窗可能相关。',
        '按活动区属性分层，在独立区域复查零概率和离散比，给出否决条件。',
    )
    a = [r for r in d if r.yr == 1969]
    event = lambda r: int(r.m + r.x > 0)

    def risk(group):
        return (sum(map(event, group)) + 1) / (len(group) + 2)

    f = {k: risk(g) for k, g in grouped(a, lambda r: r.kind).items()}
    base = risk(a)
    prob = [f[r.kind] for r in t]
    obs = list(map(event, t))
    task(
        5,
        89,
        d,
        'yr kind c m x',
        dict(
            training=base,
            pred=avg(prob),
            observed=avg(obs),
            model=avg((x - y) ** 2 for x, y in zip(prob, obs)),
            nullModel=avg((base - y) ** 2 for y in obs),
        ),
        """with z as (select *,m+x>0 y from t),a as (select kind,(sum(y)+1.)/(count(*)+2) p
         from z where yr=1969 group by kind), b as (select (sum(y)+1.)/(count(*)+2) q from z where yr=1969)
         select q,avg(p),avg(y),avg((y-p)*(y-p)),avg((y-q)*(y-q)) from z join a using(kind),b where yr=1978""",
        label
        + '以 m+x>0 为事件，按形态类别 kind 建概率表。仅用1969期，以(事件行数+1)/(总行数+2)估计全局概率 training 及各类概率。冻结后预测1978期，未见类别回退到 training。求后期平均预测 pred、实测发生比例 observed、分类表及全局常数的 Brier 分 model 和 nullModel（逐行计算概率减去0/1真值，再平方求均值）。分类表是否同时改善误差且平均校准差绝对值≤0.02？说明平滑的作用、跨期观测差异及如何独立重校准。',
        '比较两分数和平均校准误差，判定是否两项都合格。',
        '说明加一平滑可避免小类别概率极端化。',
        '指出两期类别内风险或观测质量可能不同。',
        '用单独标定期校正概率后在未参与调校的活动区或时段复测。',
    )
    gg = grouped(t, lambda r: r.kind)
    ds = [
        avg(event(r) for r in g if r.change == 3) - avg(event(r) for r in g if r.change != 3)
        for g in gg.values()
        if 0 < sum(r.change == 3 for r in g) < len(g)
    ]
    task(
        6,
        89,
        d,
        'yr kind change c m x',
        dict(
            growth=avg(event(r) for r in t if r.change == 3),
            rest=avg(event(r) for r in t if r.change != 3),
            common=len(ds),
            neg=sum(v < 0 for v in ds),
            equal=avg(ds),
            worst=min(ds),
        ),
        """with a as (select kind,change=3 g,m+x>0 y from t where yr=1978),
         z as (select kind,avg(y) filter(where g)-avg(y) filter(where not g) d from a group by kind)
         select (select avg(y) from a where g),(select avg(y) from a where not g),count(d),sum(d<0),avg(d),min(d) from z""",
        label
        + '只看1978期，change=3 为增长，其余为非增长。求两组 m+x>0 的行比例 growth、rest。按形态 kind 分层，取两组都在的层算增长减非增长的比例差。报可比层数 common、严格负差层数 neg、层等权平均差 equal、最小差 worst。增长是否在每种可比形态中都严格提高事件比例？指出最小差对应的形态，解释构成和稀少事件的影响，设计控制近期活动史的验证。',
        '结合最小差和对应形态 B 判断是否逐层严格为正。',
        '指出形态构成改变可使总体差与层等权差不同。',
        '事件少时零计数或小差值不能证明无作用。',
        '在同形态、相似既往活动水平下，用独立活动区复测增长与非增长事件率。',
    )


def iono():
    samples = [line.split(',') for line in lines(52, 'ionosphere.data')]
    d = table(
        'echo lag re im good',
        (
            (i, j, float(r[2 * j]), float(r[2 * j + 1]), int(r[-1] == 'g'))
            for i, r in enumerate(samples, 1)
            for j in range(17)
        ),
    )
    groups = grouped(d, lambda r: r.echo)
    label = '电离层记录按 echo 编号，每条含 lag=0…16 的无量纲复数相关量 z=re+i·im，good=1 为有结构的回波。'
    data = [[complex(r.re, r.im) for r in g] for g in groups.values()]
    y = [g[0].good for g in groups.values()]
    amp = lambda zs: abs(sum(zs)) / sum(map(abs, zs)) if any(zs) else 0.0
    u = [amp(row[1:]) for row in data]
    v = [amp(row) for row in data]
    task(
        7,
        52,
        d,
        'echo lag re im good',
        dict(
            pos=avg(x for x, b in zip(u, y) if b),
            neg=avg(x for x, b in zip(u, y) if not b),
            tp=sum(x >= 0.7 and b for x, b in zip(u, y)),
            fp=sum(x >= 0.7 and not b for x, b in zip(u, y)),
            flipped=sum((x >= 0.7) != (z >= 0.7) for x, z in zip(u, v)),
        ),
        """with parts as (select *,sqrt(re*re+im*im) w from t),s as
         (select echo,good,sum(re) a,sum(im) b,sum(w) c,sum(re*(lag>0)) x,sum(im*(lag>0)) y,sum(w*(lag>0)) z
         from parts group by echo),f as (select good,coalesce(sqrt(x*x+y*y)/z,0) q,coalesce(sqrt(a*a+b*b)/c,0) r from s)
         select avg(q) filter(where good),avg(q) filter(where not good),sum(good*(q>=.7)),sum((1-good)*(q>=.7)),sum((q>=.7)<>(r>=.7)) from f""",
        label
        + '用 lag=1…16 算每条的相干比 Q=|Σz|/Σ|z|，分母为零记0。报正负类平均 Q 即 pos、neg，以 Q≥0.7 报阳的真阳性数 tp、假阳性数 fp，以及改将 lag=0 也纳入后两种规则判别不同的条数 flipped。可否把低 Q 直接解释为无结构？用阈值漏检和相位旋转解释，讨论首项影响，提出可证伪的去旋转验证。',
        '由正类总数和 tp 判断低 Q 是否排除了好回波。',
        '指出有规律的相位旋转也能使复向量抵消。',
        '结合 flipped 说明包含首项的判别敏感性。',
        '用独立数据估计或验证相位趋势，去旋转后在可比误报水平检查漏检。',
    )
    stats = []
    for z, b in zip(data, y):
        pairs = [(p, q) for p, q in zip(z[1:], z[2:]) if p and q]
        if len(pairs) >= 8:
            k = avg((p.conjugate() * q).real / (abs(p) * abs(q)) for p, q in pairs)
            stats.append((b, len(pairs), k))
    task(
        8,
        52,
        [r for r in d if r.lag > 0],
        'echo good lag re im',
        dict(
            kept=len(stats),
            omittedBad=y.count(0) - sum(1 - b for b, n, k in stats),
            pairAvg=sum(n * k for b, n, k in stats) / sum(n for b, n, k in stats),
            echoAvg=avg(k for b, n, k in stats),
            negativeGood=sum(b and k < 0 for b, n, k in stats),
        ),
        """with u as (select p.echo,p.good,(p.re*q.re+p.im*q.im)/sqrt((p.re*p.re+p.im*p.im)*(q.re*q.re+q.im*q.im)) h
         from t p join t q on p.echo=q.echo and p.lag+1=q.lag where (p.re<>0 or p.im<>0) and (q.re<>0 or q.im<>0)),
         f as (select echo,good,avg(h) k,count(*) n from u group by echo having count(*)>=8)
         select count(*),(select count(distinct echo) from t where good=0)-sum(1-good),
         (select avg(h) from u where echo in (select echo from f)),avg(k),sum(good*(k<0)) from f""",
        '电离层，每个 echo 仅列 lag=1…16，无量纲复量向量 (re,im)，good=1 为结构回波。对同条相邻 lag 做向量点积除以两模长乘积（相位差余弦），任一模为零跳过，不跨缺口。保留至少8对的回波。给保留数 kept、被排除的负类条数 omittedBad、保留集合中逐对均值 pairAvg、先每条均值再逐条等权 echoAvg、条内均值严格负的正类数 negativeGood。能否要求每个结构回波均值非负？解释相位差、两种权重及入选偏差，给出最低对数敏感性验证。',
        '依据 negativeGood 限定逐条断言在保留集上的真伪。',
        '说明大于直角的相位差可令余弦为负。',
        '解释对数权重及剔除少对回波可能改变类别构成。',
        '改变最低对数，比较类别覆盖和负均值反例是否保留。',
    )
    rows = [r for r in d if r.lag > 0 and r.echo > 200]
    score = lambda z: sum(abs(x) ** 2 for x in z) / len(z)
    a = [(b, score(z[1:9]), score(z[9:])) for b, z in zip(y[200:], data[200:])]
    task(
        9,
        52,
        rows,
        'echo lag good im re',
        dict(
            early=avg(x for b, x, z in a if b),
            late=avg(z for b, x, z in a if b),
            rising=sum(b and z > x + 1e-9 for b, x, z in a),
            ratio=sum(z for b, x, z in a if b) / sum(x for b, x, z in a if b),
            tailBad=avg(z for b, x, z in a if not b),
        ),
        """with u as (select echo,good,avg(re*re+im*im) filter(where lag<=8) a,
         avg(re*re+im*im) filter(where lag>=9) b from t group by echo)
         select avg(a) filter(where good),avg(b) filter(where good),sum(good*(b>a+1e-9)),
         sum(good*b)/sum(good*a),avg(b) filter(where not good) from u""",
        label.replace('0…16', '1…16')
        + '附件为原编号>200的留出部分。每条分别算 lag 1至8和9至16的平均模平方。正类中求前、后段均值 early、late，后段比前段高出超过1e-9的回波数 rising，以及 late/early 即 ratio。另给负类后段均值 tailBad。能否把相关强度衰减作为所有正类的必要条件？说明逐条与总体差异、模平方的物理含义与标定限制，设计噪声对照。',
        '比较均值与 rising 判断逐条必要性。',
        '说明复相关模平方保留幅度信息而不含相位。',
        '指出归一化相关强度不能直接当绝对回波功率。',
        '用同设置的噪声对照及独立结构回波比较分段变化，明确反例如何否决。',
    )


def landsat():
    windows = []
    for split, file in enumerate(('sat.trn', 'sat.tst')):
        for line in lines(146, file):
            vals = list(map(int, line.split()))
            windows.append(
                (len(windows) + 1, split, vals[-1], [tuple(vals[i : i + 4]) for i in range(0, 36, 4)])
            )
    center = table('idx hold label b1 b2 b3 b4', ((i, h, y, *w[4]) for i, h, y, w in windows))
    patches = table(
        'idx hold label pix b1 b2 b3 b4',
        ((i, h, y, j, *v) for i, h, y, w in windows for j, v in enumerate(w, 1)),
    )
    prefix = 'Landsat 同一景，hold=0 为训练、1 为留出，label 是中心地类代码，b1至b4为四个波段的8位数字量。'
    cls = grouped([w for w in windows if w[1] == 0], lambda row: row[2], lambda row: row[3][4])
    centers = {k: list(map(avg, zip(*vs))) for k, vs in cls.items()}

    def pred(x):
        return min(centers, key=lambda k: (math.dist(x, centers[k]), k))

    val = [(y, pred(w[4])) for i, h, y, w in windows if h]
    recall = {k: avg(p == k for y, p in val if y == k) for k in cls}
    task(
        10,
        146,
        center,
        'idx hold label b1 b2 b3 b4',
        dict(
            acc=avg(y == p for y, p in val),
            macro=avg(recall.values()),
            minimum=min(recall.values()),
            weak=min(recall, key=recall.get),
            wetErrors=sum(y in (4, 7) and p in (4, 7) and p != y for y, p in val),
        ),
        """with c as (select label k,avg(b1) a,avg(b2) b,avg(b3) c,avg(b4) d from t where hold=0 group by label),
         scores as (select idx,label,k,row_number() over(partition by idx order by
         (a-b1)*(a-b1)+(b-b2)*(b-b2)+(c-b3)*(c-b3)+(d-b4)*(d-b4),k) j from c,t where hold),
         z as (select * from scores where j=1),r as (select label,avg(k=label) x from z group by label)
         select (select avg(k=label) from z),avg(x),min(x),(select label from r order by x,label limit 1),
         (select sum(label in (4,7) and k in (4,7) and k<>label) from z) from r""",
        prefix
        + '每行一个中心像元。仅训练集按类别求四维均值，以欧氏距离最近的类均值预测留出集，不标准化，平局取小代码。给留出准确率 acc、各真类召回率的等权均值 macro、最低召回 minimum 和对应代码 weak（平局取小），以及湿灰土4和极湿灰土7互判的总次数 wetErrors。若要求每类召回≥0.7，能否使用？解释平均指标及湿度连续性、同景依赖，设计跨景验证。',
        '依据最低召回和对应类别判定门槛。',
        '解释总体准确率按类别频数加权，可能掩盖少数类。',
        '结合互判说明土壤湿度连续且同景相邻像元可能相关。',
        '在独立景上冻结中心，用地面核验的各类召回复检门槛。',
    )
    trainpix = {px for i, h, y, w in windows if not h for px in w}
    traincenter = {w[4] for i, h, y, w in windows if not h}
    hits = [
        (w[4] in traincenter, w[4] in trainpix, sum(px in trainpix for px in w))
        for i, h, y, w in windows
        if h
    ]
    task(
        11,
        146,
        patches,
        'idx hold pix b1 b2 b3 b4',
        dict(
            sameCenter=sum(x for x, y, n in hits),
            extra=sum(y and not x for x, y, n in hits),
            anyMatch=sum(n > 0 for x, y, n in hits),
            allMatch=sum(n == 9 for x, y, n in hits),
            fraction=avg(n for x, y, n in hits) / 9,
        ),
        """with u as (select b1,b2,b3,b4,max(pix=5) mid from t where not hold group by b1,b2,b3,b4),
         a as (select idx,max(pix=5 and coalesce(mid,0)) x,max(pix=5 and mid is not null) y,count(mid) n
         from t left join u using(b1,b2,b3,b4) where hold group by idx)
         select sum(x),sum(y-x),sum(n>0),sum(n=9),avg(n)/9 from a""",
        prefix.replace('label 是中心地类代码，', '')
        + '每个 idx 是3×3窗口，pix 按行编号1至9，5是中心。同谱定义为四元组逐项相等。求留出窗口中中心在训练中心出现的数量 sameCenter、中心只匹配到训练非中心像元的额外窗口数 extra。允许各像元独立匹配任意训练像元，给至少一处匹配、九处均匹配的留出窗口数 anyMatch、allMatch，以及所有留出像元位置中匹配比例 fraction，重复位置逐次计。能否证明空间泄漏？解释量化碰撞、重叠窗口风险和有坐标时的独立复验。',
        '区分中心和全窗口的实测重合程度。',
        '说明量化后不同地物也可能同谱，不能据此确认同一坐标。',
        '解释相邻窗口像元重用会使留出表现过于乐观。',
        '用坐标划分独立区块，设置隔离带避免窗口重叠后重评。',
    )
    subset = [r for r in patches if r.hold and r.label in (3, 4, 7)]
    eq = [
        (y, w[4][3], avg(p[3] for j, p in enumerate(w) if j != 4))
        for i, h, y, w in windows
        if h and y in (3, 4, 7)
    ]
    diff = [b - a for y, a, b in eq]
    task(
        12,
        146,
        subset,
        'idx label pix b4',
        dict(
            bias=avg(diff),
            mae=avg(map(abs, diff)),
            up=sum(a < 60 <= b for y, a, b in eq),
            down=sum(b < 60 <= a for y, a, b in eq),
            contrast=avg(x for y, a, x in eq if y == 7) - avg(x for y, a, x in eq if y == 3),
            original=avg(a for y, a, x in eq if y == 7) - avg(a for y, a, x in eq if y == 3),
        ),
        """with a as (select idx,label,max(b4) filter(where pix=5) x,avg(b4) filter(where pix<>5) z from t group by idx)
         select avg(z-x),avg(abs(z-x)),sum(x<60 and z>=60),sum(x>=60 and z<60),
         avg(z) filter(where label=7)-avg(z) filter(where label=3),avg(x) filter(where label=7)-avg(x) filter(where label=3) from a""",
        '留出景内灰土窗口，每个 idx 有9个 pix，label 仅描述中心（3灰土、4湿灰土、7极湿灰土），b4 为第四波段数字量。比较 pix=5 的中心值与其余8点均值替代值。按窗口求替代减中心的均差 bias 和平均绝对差 mae，中心低于60而替代≥60的个数 up、反向个数 down。给两种取值下7类均值减3类均值 contrast（替代）、original（中心）。若要求零跨阈且类别差幅度保留至少95%，能否替代？解释偏差抵消、地物边界风险及高分辨率验证。',
        '核对跨阈数及类别差绝对值比的双重要求。',
        '说明正负误差可抵消，均差不足以保证单窗口一致。',
        '说明八邻域可能跨地物边界，中心标签不代表邻居。',
        '用独立高分辨率参照分边界和内部检验跨阈及对比度。',
    )


def ozone():
    def records():
        for line in lines(172, 'eighthr.data'):
            v = line.split(',')
            day = datetime.strptime(v[0], '%m/%d/%Y')
            yield (
                day.toordinal(),
                day.year,
                day.month,
                int(float(v[-1])),
                *(None if v[i] == '?' else float(v[i]) for i in (26, 51)),
            )

    d = table('day yr mo event wind peak', records())
    lead = '休斯敦地区源表八小时臭氧日标签 event=1，其他为0，day 为公历日序，差1代表相邻日，缺日不补。'
    days = sorted(r.day for r in d if r.event)

    def spans(gap):
        z = []
        for x in days:
            if not z or x - z[-1][-1] > gap:
                z.append([])
            z[-1].append(x)
        return z

    a, b = spans(1), spans(2)
    task(
        13,
        172,
        d,
        'day yr event',
        dict(
            positives=len(days),
            strict=len(a),
            single=sum(len(z) == 1 for z in a),
            longest=max(map(len, a)),
            merged=len(b),
            span=max(z[-1] - z[0] + 1 for z in b),
        ),
        """with p as (select day,day-lag(day) over(order by day) g from t where event),
         h as (select day,sum(coalesce(g>1,1)) over(order by day) a,sum(coalesce(g>2,1)) over(order by day) b from p),
         s as (select count(*) n from h group by a),v as (select max(day)-min(day)+1 n from h group by b)
         select sum(n),count(*),sum(n=1),max(n),(select count(*) from v),(select max(n) from v) from s""",
        lead
        + '对全部阳性日依时间聚类，跨年不断开。相邻阳性日相差≤1天归为同段，给阳性日数 positives、段数 strict、只有1天的段数 single 和最长连续天数 longest。改成相差≤2天就连接（不论间隔日阴性或缺报），给段数 merged、最长段首尾含两端跨度 span。能把阳性日作为独立重复吗？解释持续性、缺报与桥接的风险，提出用气象观测检验过程边界的方法。',
        '用阳性日与段数、最长连续天数说明独立重复假设的风险。',
        '解释持续静稳或污染输送可能跨日。',
        '指出跨接会合并不同过程，缺报不等于无事件。',
        '比较边界前后风场等变化，并说明什么证据会否决跨接。',
    )
    a = [r for r in d if r.yr <= 2001]
    y = {r.day: r.event for r in d}
    v = [r for r in d if r.yr > 2001 and r.day - 1 in y]
    fit = lambda g: (sum(r.event for r in g) + 1) / (len(g) + 2)
    p = {m: fit(g) for m, g in grouped(a, lambda r: r.mo).items()}
    z = [(r.event - p[r.mo]) ** 2 for r in v]
    costs = [int(r.event != y[r.day - 1]) for r in v]
    task(
        14,
        172,
        d,
        'day yr mo event',
        dict(
            n=len(v),
            monthly=avg(z),
            persistence=avg(costs),
            beats=sum(i < j for i, j in zip(z, costs)),
            starts=sum(r.event and not y[r.day - 1] for r in v),
            bias=avg(p[r.mo] - r.event for r in v),
        ),
        """with a as (select mo,(sum(event)+1.)/(count(*)+2) p from t where yr<=2001 group by mo),
         b as (select q.event y,p,h.event j from t q join t h on h.day=q.day-1 join a on a.mo=q.mo where q.yr>=2002)
         select count(*),avg((p-y)*(p-y)),avg(y<>j),sum((p-y)*(p-y)<(y<>j)),sum(y*(1-j)),avg(p-y) from b""",
        lead
        + 'yr 年 mo 月。训练至2001年底，按月份汇集各训练年，以(阳性日数+1)/(记录数+2)作冻结月概率。对2002年起且上一公历日有记录的目标日，和直接报昨日标签（概率0或1）相比。给有效天数 n、两者逐日概率平方误差的均值 monthly、persistence，月概率误差严格更小的天数 beats，昨阴今阳天数 starts，月概率减真值的均差 bias。较小平均损失是否意味着多数日胜出？解释反差、持续规则对起点的局限，设计滚动验证。',
        '比较平均损失排序与 beats 是否过半。',
        '解释确定性预报错一天损失为1，少数大错会改变均值。',
        '昨日规则在昨阴今阳日必漏报。',
        '逐年滚动训练并在同一可见信息下复核平均损失和起点检出。',
    )
    yes, no, unk = [], [], []
    for r in d:
        if r.wind is not None and r.wind > 2 or r.peak is not None and r.peak < 30:
            no.append(r)
        elif None in (r.wind, r.peak):
            unk.append(r)
        else:
            yes.append(r)
    hit = sum(r.event for r in yes)
    b = sum(r.event for r in unk)
    task(
        15,
        172,
        d,
        'day event peak wind',
        dict(
            known=len(yes),
            possible=len(unk),
            unknownHits=b,
            lo=hit / (len(yes) + len(unk) - b),
            hi=(hit + b) / (len(yes) + b),
            minimumRecall=hit / len(days),
        ),
        """with a as (select event y,(peak>=30 and wind<=2) z from t),q as
         (select sum(z) n,sum(z is null) u,sum(y*(z is null)) b,sum(y*z) h,sum(y) s from a)
         select n,u,b,h*1./(n+u-b),(h+b)*1./(n+b),h*1./s from q""",
        lead
        + 'peak、wind 是源表温度峰值与平均风速的原刻度数值，门槛只适用本表。用 peak≥30 且 wind≤2 选日，缺测空白可取任意数值，逐格独立，标签完整。求确定入选数 known、因缺测可选可不选数 possible、后者中的事件数 unknownHits。求所有可行补全下入选事件比例的最小 lo 和最大 hi，以及事件召回率下界 minimumRecall。能否保证纯度≥0.2？解释已知一项否决的逻辑、两端补全及其局限，提出缺测审计。',
        '根据 lo 判断纯度保证，不能只引用完整行结果。',
        '正确处理一项确定不合格即排除，解释两端分别加入哪些未知日。',
        '说明极端补全是界限而非实际发生概率。',
        '调阅缺测日独立气象站或原始日志，复算门槛表现并说明否决标准。',
    )


def tao():
    def records():
        for line in lines(122, 'tao-all2.dat.gz'):
            a = line.split()
            day = datetime(1900 + int(a[1]), int(a[2]), int(a[3]))
            if day.year >= 1992:
                yield (
                    day.toordinal(),
                    day.year,
                    day.month,
                    float(a[5]),
                    round(float(a[6]) % 360, 2),
                    *(None if a[j] == '.' else float(a[j]) for j in (7, 8, 10, 11)),
                )

    d = table('day yr mo lat lon u v air sea', records())
    prefix = '太平洋浮标，海温 sea 单位℃，day 为公历日序，lat 北纬、lon 东经（度）。同一日可有多站，空白按所需字段剔除。'
    belt = [r for r in d if abs(r.lat) <= 5 and 190 <= r.lon <= 240 and r.yr <= 1997]
    a = grouped([r for r in belt if r.sea != None], lambda r: (r.yr, r.mo), lambda r: r.sea)
    monthly = {k: avg(z) for k, z in a.items()}
    dev = [monthly[1997, m] - avg(monthly[y, m] for y in range(1992, 1997)) for m in range(1, 13)]
    bars = [avg(dev[i : i + 3]) for i in range(10)]
    task(
        16,
        122,
        belt,
        'yr mo lat lon sea',
        dict(
            annual=avg(dev),
            first=next((i + 2 for i, x in enumerate(bars) if x >= 0.5), 0),
            highest=max(bars),
            peak=bars.index(max(bars)) + 2,
            hot=sum(v >= 0.5 for v in bars),
            cold=sum(v < 0 for v in dev),
        ),
        """with a as (select yr,mo,avg(sea) s from t group by yr,mo),
         b as (select mo,max(s) filter(where yr=1997)-avg(s) filter(where yr<1997) z from a group by mo),
         c as (select mo,z,avg(z) over(order by mo rows between 1 preceding and 1 following) v from b)
         select avg(z),min(mo) filter(where mo between 2 and 11 and v>=.5),max(v) filter(where mo between 2 and 11),
         (select mo from c where mo between 2 and 11 order by v desc,mo limit 1),sum(mo between 2 and 11 and v>=.5),sum(z<0) from c""",
        '太平洋浮标，附件限南北纬5°间、东经190至240°。yr 年 mo 月 sea 海温℃（空白剔除）。先在每年月逐记录求均值。1997年每月减去1992至1996年同月五个均值的等权平均。求12个月距平等权均值 annual、负距平月数 cold。再在1997年内取连续三月等权滑动均值，以中月编号，给首次≥0.5℃的中月 first（无则0）、达标窗口数 hot、最大值 highest 及最早峰月 peak。能据此称全年每月均偏暖或直接发布正式气候指数吗？解释基准、窗口滞后，设计空间代表性复核。',
        '由负距平月数及年度均值区分全年平均与逐月暖。',
        '指出短基期和仅浮标记录不能等同正式气候指数。',
        '居中三月均值需后一个月数据，不能在中月末实时确认。',
        '用固定网格或独立分析场复算并提出何时撤回峰月或暖期判断。',
    )
    equator = [
        r
        for r in d
        if abs(r.lat) <= 2 and r.yr in (1996, 1997) and (155 <= r.lon < 175 or 235 <= r.lon <= 260)
    ]
    by = grouped([r for r in equator if r.sea != None], lambda r: (r.day, r.lon > 200), lambda r: r.sea)
    dates = {r.day: r.yr for r in equator}
    gaps = {k: avg(by[k, True]) - avg(by[k, False]) for k in dates if (k, True) in by and (k, False) in by}
    years = [[v for k, v in gaps.items() if dates[k] == year] for year in (1996, 1997)]
    task(
        17,
        122,
        equator,
        'yr day lat lon sea',
        dict(
            firstDays=len(years[0]),
            nextDays=len(years[1]),
            firstMean=avg(years[0]),
            nextMean=avg(years[1]),
            change=avg(years[1]) - avg(years[0]),
            reversed=sum(v > 0 for v in years[1]),
        ),
        """with q as (select yr,day,avg(sea) filter(where lon>=235)-avg(sea) filter(where lon<175) v
         from t group by yr,day),a as (select yr,count(v) n,avg(v) m,sum(v>0) z from q group by yr)
         select l.n,r.n,l.m,r.m,r.m-l.m,r.z from a l,a r where l.yr=1996 and r.yr=1997""",
        prefix
        + '限南北纬2°内，西区东经155至不足175°，东区235至260°。先按日和区平均，限两区均有有效温度的日子，算东减西。报1996和1997年的可比日数 firstDays、nextDays，逐日等权均差 firstMean、nextMean，1997减1996的年均差变化 change，及1997年东区更暖的日数 reversed。后一年是否平均温差转正，又是否有单日反号？说明纬向梯度、缺站及季节覆盖风险，设计固定站点复核。',
        '结合两年均差和 reversed 区分平均方向与逐日例外。',
        '说明东减西增大意味着东西热力差异如何改变。',
        '指出可比日及站点分布变化可能影响年际比较。',
        '固定两区站点并匹配季节重算，给出会削弱年际判断的结果。',
    )
    strip = [r for r in d if abs(r.lat) <= 5 and r.yr == 1997]
    ok = [r for r in strip if None not in (r.u, r.v, r.air, r.sea)]
    speeds = [math.hypot(r.u, r.v) for r in ok]
    diffs = [r.sea - r.air for r in ok]
    proxy = [x * y for x, y in zip(speeds, diffs)]
    product = avg(speeds) * avg(diffs)
    task(
        18,
        122,
        strip,
        'day lon lat u v sea air',
        dict(
            n=len(ok),
            meanFlux=avg(proxy),
            shortcut=product,
            cov=avg(proxy) - product,
            reverse=sum(x < 0 for x in proxy),
            magnitude=avg(map(abs, proxy)),
        ),
        """with a as (select sqrt(u*u+v*v) s,sea-air d from t where u is not null and v is not null and sea is not null and air is not null)
         select count(*),avg(s*d),avg(s)*avg(d),avg((s-(select avg(s) from a))*(d-(select avg(d) from a))),sum(s*d<0),avg(abs(s*d)) from a""",
        prefix
        + '1997年赤道±5°内，air 气温℃，u、v 东、北风速分量 m/s。只留四量齐全行。令 S=√(u²+v²)，D=sea−air，感热交换代理 F=S·D。求行数 n、F 均值 meanFlux、均值乘积 shortcut、S和D的总体协方差 cov（分母 n）、F<0 行数 reverse、|F|均值 magnitude。若 |shortcut−meanFlux|/|meanFlux|≤2%才可简化，能否改用 shortcut？解释协方差、正负抵消及所缺物理量，提出实测验证。',
        '核对相对误差和 2% 门槛。',
        '以总体协方差说明两个均值算法的关系。',
        '说明正负抵消且缺空气密度、比热或交换系数，不能直接报热通量。',
        '与独立湍流通量观测同时段比对，说明何种误差会否决简化。',
    )
    west = [r for r in d if abs(r.lat) <= 5 and 150 <= r.lon <= 180 and r.yr <= 1997]
    pairs = [r for r in west if None not in (r.u, r.v)]
    g = grouped(pairs, lambda r: (r.yr, r.mo))

    def block(a):
        return avg(math.hypot(r.u, r.v) for r in a), math.hypot(avg(r.u for r in a), avg(r.v for r in a))

    x = [block(z) for z in g.values()]
    task(
        19,
        122,
        west,
        'yr mo u v lat lon',
        dict(
            months=len(x),
            scalar=avg(p for p, q in x),
            vector=avg(q for p, q in x),
            extreme=max(1 - q / p for p, q in x),
            small=sum(q < p / 2 for p, q in x),
        ),
        """with z as (select yr,mo,avg(sqrt(u*u+v*v)) a,avg(u) x,avg(v) y from t where u is not null and v is not null group by yr,mo),
         s as (select a,sqrt(x*x+y*y) b from z) select count(*),avg(a),avg(b),max(1-b/a),sum(b<a*.5) from s""",
        '1992至1997年赤道±5°、东经150至180°浮标，u、v 为东、北风速分量 m/s，空白任一者整行排除。每个有效年月分别算 A=逐条风速模的平均、B=逐分量平均后向量的模。报年月数 months、按年月等权的 A 和 B 均值 scalar、vector、最大相对损失 extreme=max(1−B/A)、B<A/2 的月数 small。能否保证每月损失≤10%？用向量几何解释方向变化，区分空间与时间混合，提出定点复核。',
        '由最大损失判断逐月保证。',
        '以向量抵消或三角不等式解释 A 和 B 的关系。',
        '单月混合多站不能将抵消全归为时间变向。',
        '在固定站内按月分别计算并与跨站结果对照，说明何种结果削弱时间解释。',
    )


def buoy():
    def records():
        for line in gzip.decompress((CACHE / 'ndbc.gz').read_bytes()).decode().splitlines()[2:]:
            a = line.split()
            time = datetime(*map(int, a[:5]))
            minute = int((time - datetime(2021, 1, 1)).total_seconds() / 60)
            yield (
                minute,
                *[
                    None if float(a[i]) == miss else float(a[i])
                    for i, miss in [(5, 999), (6, 99), (7, 99), (8, 99), (9, 99), (10, 99), (11, 999)]
                ],
            )

    d = table('minute wd wind gust h peak period wave', records())
    waves = [r for r in d if r.h != None]
    lead = '北大西洋41001浮标，minute 为从2021年初起算的 UTC 分钟，记录有中断，空白为缺测。'
    z = [abs(r.wd - r.wave) for r in d if None not in (r.wind, r.wd, r.wave) and r.wind >= 5]
    angle = [min(x, 360 - x) for x in z]
    task(
        20,
        'ndbc',
        d,
        'minute wd wind wave',
        dict(
            n=len(z),
            naive=sum(x > 90 for x in z),
            opposite=sum(x > 90 for x in angle),
            aligned=sum(x <= 30 for x in angle),
            gap=avg(angle),
            component=avg(math.cos(math.radians(x)) for x in angle),
        ),
        """with a as (select abs(wd-wave) v from t where wind>=5 and wd is not null and wave is not null)
         select count(*),sum(v>90),sum(v>90 and v<270),sum(v<=30 or v>=330),avg(180-abs(v-180)),avg(cos(radians(v))) from a""",
        lead
        + 'wind 为风速 m/s，wd 和 wave 是风与主波来向（真北起顺时针度）。只取风速≥5且三项齐全行。令 d 为两角之差绝对值，θ=min(d,360−d)。给行数 n、d>90 和 θ>90 各自的条数 naive、opposite、θ≤30 的条数 aligned、θ 的均值 gap（度）、cosθ 均值 component。若要求八成在30°内，能否视为共向？解释跨北、涌浪和同刻匹配的局限，提出独立检验。',
        '按 aligned/n 与八成比较。',
        '用两种超90度的计数说明环绕问题。',
        '说明远源涌浪或传播滞后可使同期方向不同。',
        '借助独立方向谱分离风浪、涌浪，分别复核共向比例并设否决条件。',
    )
    e = [2 * math.pi * r.h / (9.81 * r.peak**2) for r in waves]
    f = [2 * math.pi * r.h / (9.81 * r.period**2) for r in waves]
    task(
        21,
        'ndbc',
        waves,
        'minute h peak period',
        dict(
            avgPeak=avg(e),
            avgPeriod=avg(f),
            changed=sum((a > 0.03) != (b > 0.03) for a, b in zip(e, f)),
            added=sum(a <= 0.03 < b for a, b in zip(e, f)),
            maximum=max(f),
            at=waves[f.index(max(f))].minute,
        ),
        """with a as (select minute,6.283185307179586*h/9.81/(peak*peak) a,6.283185307179586*h/9.81/(period*period) b from t)
         select avg(a),avg(b),sum((a>.03)<>(b>.03)),sum(a<=.03 and b>.03),max(b),(select minute from a order by b desc,minute limit 1) from a""",
        lead
        + '只列有效波高时次。h 为有效波高 m，peak、period 是主周期和平均周期 s。仅作深水线性波尺度近似，令 L=9.81·T²/(2π) m，比较 h/L。报采用主周期与平均周期的均值 avgPeak、avgPeriod，以严格>0.03 为研究标记时改用平均周期后标记改变数 changed、其中新增数 added、平均周期法最大比值 maximum 和最早出现分钟 at。若最多允许1%改变，能否互换？解释平方关系、谱宽和水深局限，提出实测验证。',
        '以改变比例判断 1% 门槛。',
        '说明较短周期会通过平方关系放大陡度代理。',
        '指出混合波谱或有限水深限制单周期深水近似。',
        '用实测谱和水深或实测波长作参照并复核分类差异。',
    )
    lookup = {r.minute: r.wind for r in d}
    ok = [
        (r.h, lookup[r.minute], lookup[r.minute - 360])
        for r in waves
        if lookup.get(r.minute) != None and lookup.get(r.minute - 360) != None
    ]

    def corr(x, y):
        a, b = avg(x), avg(y)
        return sum((v - a) * (u - b) for v, u in zip(x, y)) / math.sqrt(
            sum((v - a) ** 2 for v in x) * sum((u - b) ** 2 for u in y)
        )

    x, y, w = zip(*ok)
    pair = corr(x, y), corr(x, w)
    task(
        22,
        'ndbc',
        d,
        'minute wind h',
        dict(n=len(ok), now=pair[0], earlier=pair[1], gain=pair[1] - pair[0], persistence=corr(y, w)),
        """with q as (select a.h x,a.wind y,b.wind z from t a join t b on b.minute=a.minute-360
         where a.h not null and a.wind not null and b.wind not null),s as
         (select avg(x*y)-avg(x)*avg(y) xy,avg(x*z)-avg(x)*avg(z) xz,avg(y*z)-avg(y)*avg(z) yz,
         sqrt(avg(x*x)-avg(x)*avg(x)) sx,sqrt(avg(y*y)-avg(y)*avg(y)) sy,sqrt(avg(z*z)-avg(z)*avg(z)) sz from q)
         select (select count(*) from q),xy/sx/sy,xz/sx/sz,xz/sx/sz-xy/sx/sy,yz/sy/sz from s""",
        lead
        + 'h 有效波高 m、wind 风速 m/s。只取波高、同刻风速和恰好6小时前风速都有效的目标分钟。给三元组数 n、波高对同刻和提前6小时风速的 Pearson 相关 now、earlier，差 gain=earlier−now，两风速相关 persistence。提前风速是否更相关？能否认定6小时为物理响应时间？解释相关持续性、错位风险，提出预注册的跨时段检验。',
        '依据 gain 比较同一支持集上的相关。',
        '用风速自身相关解释滞后相关不能唯一确定响应时间。',
        '指出数据中断时按行平移会错配实际时差。',
        '预先固定候选滞后，在独立时段或事件块上检验相关峰是否稳定。',
    )
    a = [r for r in d if r.gust != None and r.wind != None and r.wind >= 2]
    hot = [r.minute for r in a if 2 * round(r.gust * 10) >= 3 * round(r.wind * 10)]

    def runs(g):
        z = []
        for x in hot:
            if not z or x - z[-1][-1] > g:
                z.append([])
            z[-1].append(x)
        return z

    task(
        23,
        'ndbc',
        d,
        'minute wind gust',
        dict(
            valid=len(a),
            flags=len(hot),
            episodes=len(runs(10)),
            longest=max(map(len, runs(10))),
            bridged=len(runs(30)),
            ratio=avg(r.gust / r.wind for r in a),
            pooled=sum(r.gust for r in a) / sum(r.wind for r in a),
        ),
        """with q as (select *,round(10*gust)*2>=round(10*wind)*3 f from t where wind>=2 and gust not null),
         z as (select minute,minute-lag(minute) over(order by minute) g from q where f),
         u as (select *,sum(coalesce(g>10,1)) over(order by minute) a from z)
         select count(*),sum(f),(select count(distinct a) from u),(select max(n) from (select count(*) n from u group by a)),
         (select 1+sum(g>30) from z),avg(gust*1./wind),sum(gust)*1./sum(wind) from q""",
        lead
        + 'gust 阵风、wind 平均风速（m/s）均保留源数据一位小数。仅用二者有效且 wind≥2 的行，以 gust≥1.5·wind 标记，等号纳入。给有效数 valid、标记数 flags、连续标记时刻间隔≤10分钟连段的段数 episodes 及最长段标记数 longest。放宽至≤30分钟（忽略中间其他记录）报段数 bridged。求有效行风速比 gust/wind 的均值 ratio 和两列总和之比 pooled。是否可用标记数替代独立过程数？解释分母权重、间隔与缺报，设计过程核验。',
        '结合标记、段数与最长段判断独立过程计数。',
        '说明两列总和之比实为按 wind 加权的比值。',
        '指出宽松连接可能跨过平静期或缺测，影响分段。',
        '用高频独立风记录核验间断并说明什么结果会否决合并。',
    )


def hurricanes():
    def records():
        for line in (CACHE / 'hurdat.txt').read_text().splitlines():
            a = [s.strip() for s in line.split(',')]
            if a[0].startswith('AL'):
                storm = a[0]
                yr = int(storm[-4:])
            elif yr >= 2004:
                m = int(
                    (datetime.strptime(a[0] + a[1], '%Y%m%d%H%M') - datetime(2004, 1, 1)).total_seconds() / 60
                )
                yield (storm, yr, m, a[3], *(None if x == '-999' else int(x) for x in a[6:12]))

    d = table('storm yr minute state wind pres ne se sw nw', records())
    if len({(r.storm, r.minute) for r in d}) != len(d):
        raise ValueError('ambiguous best track')
    label = '大西洋历史最佳路径，storm 为气旋编号，yr 为编号年，minute 是2004年初起 UTC 分钟，wind 为最大持续风速（节）。'
    core = '常规点指 minute 能被360整除。'
    use = [r for r in d if r.state in ('TS', 'HU', 'SS') and r.wind >= 34]
    scores = grouped([r for r in use if r.minute % 360 == 0], lambda r: r.yr, lambda r: r.wind**2)
    totals = {k: sum(v) / 10000 for k, v in scores.items()}
    raw = {k: sum(v) / 10000 for k, v in grouped(use, lambda r: r.yr, lambda r: r.wind**2).items()}
    task(
        24,
        'hurdat',
        d,
        'storm yr minute state wind',
        dict(
            reference=sum(totals.values()),
            naive=sum(raw.values()),
            winner=max(totals, key=totals.get),
            largest=max(raw[k] / x - 1 for k, x in totals.items()),
            changed=sum(raw[k] != x for k, x in totals.items()),
        ),
        """with z as (select yr,sum(wind*wind) f,sum(wind*wind) filter(where minute%360=0) e
            from t where state in ('TS','HU','SS') and wind>=34 group by yr)
            select sum(e)/10000.,sum(f)/10000.,(select yr from z order by e desc,yr limit 1),max((f-e)*1./e),sum(e<>f) from z""",
        label
        + core
        + '只看状态 state 为 TS、HU 或 SS 且 wind≥34 的行。以常规点风速平方和除以10000构造逐年活动指数，另算纳入所有非常规点后的版本。求全期两版指数总和 reference、naive，常规版指数最大的编号年 winner（并列取早），各年相对增幅(全点版/常规版−1)最大值 largest 和有变化的年数 changed。若每年误差须≤1%能否混用？解释时距、事件加密和能量含义，提出积分复核。',
        '用最大相对增幅和变动年数判断能否混用。',
        '说明不等时距逐点相加会高估观测加密时段。',
        '指出风速平方指数不含风场面积等，不能代表实际总能量。',
        '在同气旋时间段以时长积分并对比重采样结果，说明何种差异不支持忽略加密。',
    )
    syn = [r for r in d if r.minute % 360 == 0 and r.state in ('TS', 'HU')]
    storms = grouped(syn, lambda r: r.storm)
    shifts = []
    for group in storms.values():
        if len(group) >= 8:
            p = min(group, key=lambda r: (r.pres, r.minute))
            w = min(group, key=lambda r: (-r.wind, r.minute))
            shifts.append((p.minute - w.minute) / 60)
    task(
        25,
        'hurdat',
        syn,
        'storm minute wind pres',
        dict(
            n=len(shifts),
            same=shifts.count(0.0),
            late=sum(x > 0 for x in shifts),
            early=sum(x < 0 for x in shifts),
            mae=avg(map(abs, shifts)),
            far=sum(abs(x) > 12 for x in shifts),
        ),
        """with z as (select storm,minute,row_number() over(partition by storm order by pres,minute) p,
         row_number() over(partition by storm order by wind desc,minute) w,count(*) over(partition by storm) n from t),
         u as (select storm,sum(minute*((p=1)-(w=1)))/60. v from z where n>=8 group by storm)
         select count(*),sum(v=0),sum(v>0),sum(v<0),avg(abs(v)),sum(abs(v)>12) from u""",
        label.replace('yr 为编号年，', '')
        + '附件仅含热带风暴或飓风的常规六小时点，pres 为中心气压 hPa。每个气旋至少8条才纳入。用最低气压首次出现时刻减最大风速首次出现时刻，按实际分钟换算为小时。给纳入数 n、同时 same、低压较晚 late、较早 early、时间差绝对值均值 mae 和超过12小时的个数 far。低压极值能否在每场中替代风速峰值定位到±12小时？说明压力梯度、离散并列与改用极值时窗的复核方法。',
        '由 far 判定逐场定位条件。',
        '解释风速还取决于气压梯度或风场尺度。',
        '说明采样间隔和并列取首次可改变峰值时差。',
        '用全部并列极值构造时窗或最小配对时差，检查超限是否仍在。',
    )
    valid = [r for r in d if r.minute % 360 == 0 and r.state == 'HU']
    radii = [r[-4:] for r in valid if None not in r[-4:] and max(r[-4:]) > 0]
    actual = [math.pi * sum(x * x for x in q) / 4 for q in radii]
    circle = [math.pi * avg(q) ** 2 for q in radii]
    loss = [1 - b / a for a, b in zip(actual, circle)]
    task(
        26,
        'hurdat',
        valid,
        'storm minute ne se sw nw',
        dict(
            valid=len(actual),
            meanArea=avg(actual),
            pooled=1 - sum(circle) / sum(actual),
            meanLoss=avg(loss),
            large=sum(x > 0.1 + 1e-12 for x in loss),
            maximum=max(loss),
        ),
        """with z as (select ne*ne+se*se+sw*sw+nw*nw q,ne+se+sw+nw s from t),
         v as (select q,s*s a from z where q>0)
         select count(*),avg(q)*3.141592653589793/4,1.-sum(a)*.25/sum(q),
         avg((4*q-a)*.25/q),sum(10*a<36*q),max(1.-a*.25/q) from v""",
        '大西洋飓风常规六小时记录，ne、se、sw、nw 为四象限34节风圈半径（海里），0有效。剔除任一空白或全零的行。按四扇区面积 A=πΣr²/4 与均半径圆 B=π(Σr/4)² 比较。求有效行数 valid、A 均值 meanArea（平方海里）、总面积损失 pooled=1−ΣB/ΣA、逐行损失1−B/A的均值 meanLoss、严格超过10%损失的行数 large、最大损失 maximum。可否保证每时次误差≤10%？解释误差方向、两种加权及真实形状局限，提出验证。',
        '由最大损失和超限数判断逐时保证。',
        '由平方凸性或半径方差说明 B 不大于 A。',
        '解释 pooled 按 A 加权，且象限最远半径未必代表整个扇区。',
        '在独立高分辨率风场上积分阈值面积，给出拒绝近似的比较标准。',
    )
    lookup = {(r.storm, r.minute): r.wind for r in syn}
    changes = [
        (r.storm, r.minute, lookup[r.storm, r.minute + 1440] - r.wind)
        for r in syn
        if all((r.storm, r.minute + j * 360) in lookup for j in range(1, 5))
    ]
    flags = grouped([r for r in changes if r[2] >= 30], lambda r: r[0], lambda r: r[1])
    task(
        27,
        'hurdat',
        syn,
        'storm yr minute wind',
        dict(
            windows=len(changes),
            high=sum(map(len, flags.values())),
            storms=len(flags),
            episodes=sum(1 + sum(q - p > 1440 for p, q in zip(g, g[1:])) for g in flags.values()),
            peak=max(z for _, _, z in changes),
            repeat=max(map(len, flags.values())),
        ),
        """with a as (select storm,minute,lead(minute,4) over w m,lead(wind,4) over w-wind z
         from t window w as (partition by storm order by minute)), b as (select * from a where m-minute=1440),
         c as (select *,lag(minute) over w j,count(*) over(partition by storm) n from b where z>=30
         window w as (partition by storm order by minute))
         select (select count(*) from b),count(*),count(distinct storm),sum(j is null or minute-j>1440),
         (select max(z) from b),max(n) from c""",
        label
        + '附件仅含热带风暴与飓风的常规点。每场按实际时间滑动，须含起点及其后6、12、18、24小时共5条方成窗。以末减初风速≥30节为快速增强。报有效窗数 windows、快速窗数 high、涉及的不同气旋数 storms、快速窗起点相差≤24小时则在同一气旋内传递合并后的段数 episodes、所有有效窗最大增量 peak、单气旋最多快速窗数 repeat。能否用快速窗数估独立个例？解释重叠、状态筛选和时间间隔敏感性，设计复核。',
        '对照快速窗、段数和气旋数，区分统计单位。',
        '指出相邻滑窗共享观测，频数不能直接作独立样本数。',
        '仅纳入两类状态会截断生命周期或排除过渡窗。',
        '改变合并间隔或状态范围并按整场比较，说明何种结果削弱稳健性。',
    )


def climate():
    def rows():
        for t, line in enumerate((CACHE / 'uscrn.txt').read_text().splitlines(), 1):
            a = line.split()
            lt = datetime.strptime(a[3] + a[4], '%Y%m%d%H%M')
            if int((lt - datetime(2020, 12, 31, 18)).total_seconds()) != 3600 * t:
                raise ValueError('USCRN hour')

            def val(j):
                return None if float(a[j]) < -100 or (j in (13, 20, 26) and int(a[j + 1])) else float(a[j])

            yield (t, lt.toordinal(), lt.hour, lt.month, *map(val, (9, 12, 13, 20, 26)))

    d = table('t day hr mo air rain sun skin rh', rows())
    lead = '美国 Goodwell 站逐小时资料，t 为连续小时序号，day 标识当地标准时小时结束时刻所属日期，hr 为结束小时。'
    valid = [r for r in d if r.air is not None and 200 <= r.sun < 800 and 8 <= r.hr <= 18 and r.hr != 13]
    bins = grouped(valid, lambda r: (r.day, int(r.sun // 100), r.hr >= 14), lambda r: r.skin - r.air)
    diffs = [
        (k[0], avg(bins[k[0], k[1], True]) - avg(v))
        for k, v in bins.items()
        if not k[2] and (k[0], k[1], True) in bins
    ]
    days = grouped(diffs, lambda z: z[0], lambda z: z[1])
    task(
        28,
        'crn',
        d,
        'day hr air skin sun',
        dict(
            pairs=len(diffs),
            days=len(days),
            pooled=avg(z for k, z in diffs),
            equalDay=avg(avg(a) for a in days.values()),
            nonpos=sum(avg(a) <= 1e-9 for a in days.values()),
        ),
        """with x as (select day,cast(sun/100 as int) band,hr>=14 pm,(skin-air) z from t
         where air not null and sun>=200 and sun<800 and (hr between 8 and 12 or hr between 14 and 18)),
         v as (select day,band,avg(z) filter(where pm)-avg(z) filter(where not pm) w from x group by day,band),
         q as (select day,avg(w) y from v where w not null group by day)
         select (select count(w) from v),count(*),(select avg(w) from v),avg(y),sum(y<=1e-9) from q""",
        lead.replace('t 为连续小时序号，', '')
        + 'skin 为地表温度、air 为气温（℃），sun 为辐照度 W/m²。剔除所需量空白行。仅200≤sun<800，每100为一箱含下界，按日期和箱比较 hr 14至18 减8至12（端点均含）的 skin−air 组均值。只纳入双侧皆有的箱日。给箱日数 pairs、日期数 days、差的逐箱日均值 pooled、先在各日平均再按日等权的 equalDay、日均差≤1e−9 的日期数 nonpos。能否断言每天相近太阳辐射下午地表相对更热？说明热惯性、箱内混杂与更细的匹配验证。',
        '结合日等权结果及 nonpos 判断逐日主张。',
        '说明热储存或蒸发变化如何引起日内滞后。',
        '同辐照度粗箱不保证辐射或风湿完全相同。',
        '用细化辐射匹配并控制其他气象量，给出何种结果削弱下午增温判断。',
    )
    a = [r for r in d if r.rain is not None and r.rain > 0]

    def events(gap):
        groups = []
        for r in a:
            if not groups or r.t - groups[-1][-1].t > gap:
                groups.append([])
            groups[-1].append(r)
        return groups

    z = events(6)
    wet = [sum(r.rain for r in e) for e in z]
    unknown = {r.t for r in d if r.rain is None}
    task(
        29,
        'crn',
        d,
        't day rain',
        dict(
            gaps=len(unknown),
            storms=len(z),
            strict=len(events(1)),
            peak=max(wet),
            share=sum(sorted(wet)[-3:]) / sum(wet),
            crosses=sum(e[0].day != e[-1].day for e in z),
        ),
        """with x as (select *,t-lag(t) over(order by t) j from t where rain>0),
         y as (select *,sum(coalesce(j>6,1)) over(order by t) p from x),
         v as (select p,sum(rain) s,min(day)<>max(day) w from y group by p)
         select (select count(*) from t where rain is null),count(*),
         (select sum(coalesce(j>1,1)) from x),max(s),(select sum(s) from (select s from v order by s desc limit 3))/sum(s*1.),sum(w) from v""",
        lead.replace('，hr 为结束小时', '')
        + 'rain 是上一小时降水量 mm，空白未知。按有记录的正雨量小时分段，相邻正雨小时 t 相差≤6就连在一起，跨午夜不断开，间隔空白不加量也不阻断。求缺测小时数 gaps、段数 storms、改用相差≤1的段数 strict、原规则段内累计毫米数最大值 peak、雨量最大的三段合计占全部已测雨量比例 share、首尾日期不同的段数 crosses。是否可称三段贡献全年过半？区分观测口径与全量，解释缺口及日界，设计雨量核验。',
        '将 share 与一半比较并限定为已测部分。',
        '说明缺测可同时改变雨量和过程切分。',
        '依据跨日段或两种段数说明日界和事件边界不同。',
        '用独立雨量计或雷达核对缺口，重算贡献并指出何时结论改变。',
    )
    q = grouped([r for r in d if r.air != None and r.rh != None], lambda r: r.day)

    def deficit(t, h):
        return 0.6108 * math.exp(17.27 * t / (237.3 + t)) * (1 - h / 100)

    z = [
        (avg(deficit(r.air, r.rh) for r in g), deficit(avg(r.air for r in g), avg(r.rh for r in g)))
        for g in q.values()
        if len(g) == 24
    ]
    task(
        30,
        'crn',
        d,
        'day hr air rh',
        dict(
            valid=len(z),
            hourly=avg(a for a, b in z),
            daily=avg(b for a, b in z),
            mae=avg(abs(b - a) for a, b in z),
            low=sum(b < a for a, b in z),
            flips=sum((a >= 1.5) != (b >= 1.5) for a, b in z),
        ),
        """with u as (select day,avg(.6108*exp(17.27*air/(237.3+air))*(1.-rh/100.)) x,
         avg(air) a,avg(rh) h from t where air not null and rh not null group by day having count(distinct hr)=24),
         z as (select x,.6108*exp(17.27*a/(237.3+a))*(1.-h/100.) y from u)
         select count(*),avg(x),avg(y),avg(abs(y-x)),sum(y<x),sum((x>=1.5)<>(y>=1.5)) from z""",
        lead.replace('t 为连续小时序号，', '')
        + 'air 是气温℃，rh 是相对湿度百分数。只取24小时两量齐全日。定义饱和水汽压差函数 F(T,H)=0.6108·exp(17.27T/(237.3+T))·(1−H/100) kPa。A 为各小时 F 的日均，B 为日均温和日均湿代入 F。给完整日数 valid、逐日等权的 A、B 均值 hourly、daily、日绝对差均值 mae、B<A 日数 low、以≥1.5作研究标签时两法不一致日数 flips。若要求平均绝对误差≤0.1且标签一致率≥95%，能否简化？说明非线性、温湿共变和缺日局限，设计跨季节复核。',
        '同时判定平均绝对误差和标签一致率。',
        '指出指数非线性及温湿共变会改变先后平均结果。',
        '完整日筛选可能排除极端天气，不能无条件外推。',
        '独立年份分季节比较两种算法的日误差和跨阈率并据门槛决策。',
    )
    bucket = grouped([r for r in d if r.air != None], lambda r: r.day, lambda r: r.air)
    z = [
        (avg(max(18 - v, 0) for v in a), max(18 - avg(a), 0), min(a) < 18 < max(a))
        for a in bucket.values()
        if len(a) == 24
    ]
    task(
        31,
        'crn',
        d,
        'day hr mo air',
        dict(
            full=len(z),
            fine=sum(x for x, y, c in z),
            coarse=sum(y for x, y, c in z),
            crossing=sum(c for x, y, c in z),
            lost=sum(y == 0 and x > 0 for x, y, c in z),
            maxLoss=max(x - y for x, y, c in z),
        ),
        """with z as (select day,avg(max(18-air,0)) x,max(18-avg(air),0) y,min(air)<18 and max(air)>18 c
         from t where air not null group by day having count(distinct hr)=24)
         select count(*),sum(x),sum(y),sum(c),sum(y=0 and x>0),max(x-y) from z""",
        lead.replace('t 为连续小时序号，', '')
        + 'mo 月，air 气温℃。仅取24个气温均有效日。冷度积累以18℃为研究基准，精算值 X=Σ小时 max(18−air,0)/24，简算 Y=max(18−日均温,0)，单位℃·日。给完整日数 full、两种全期和 fine、coarse、日最低<18且最高>18的日数 crossing、Y=0但X>0的日数 lost、单日 X−Y 最大值 maxLoss。日均法能否使总漏计≤精算的5%？证明偏差方向，解释等号和时间分辨率局限，提出更高频核验。',
        '以总漏计相对 fine 判断 5% 条件。',
        '用截断凸性或冷热抵消论证 Y 不超过 X。',
        '指出温度全在基准同侧时相等，小时均值仍可掩盖短时越界。',
        '用同日更高频温度按时长累计并检验 5% 条件。',
    )


def tides():
    def load(product):
        with (CACHE / (product + '.csv')).open(encoding='utf-8', newline='') as fp:
            rows = csv.reader(fp)
            next(rows)
            return {datetime.strptime(r[0], '%Y-%m-%d %H:%M'): round(float(r[1]) * 1000) for r in rows}

    a = load('hourly_height')
    b = load('predictions')
    if a.keys() != b.keys() or len(a) != 8760:
        raise ValueError('missing UTC hours')
    d = table(
        't day mo obs tide',
        (
            (int((x - datetime(2018, 1, 1)).total_seconds() / 3600), x.toordinal(), x.month, a[x], b[x])
            for x in sorted(a)
        ),
    )
    lead = '旧金山潮位站2018年逐 UTC 小时记录，t 为连续小时序号，obs 为审定水位，tide 为天文潮预报，均相对同一 MLLW 基准，单位毫米。'
    z = [r.obs - r.tide for r in d if r.mo <= 6]
    val = [r.obs - r.tide for r in d if r.mo >= 7]
    mu = avg(z)
    task(
        32,
        'coops',
        d,
        't mo obs tide',
        dict(
            offset=mu,
            base=math.sqrt(avg(x * x for x in val)),
            adjusted=math.sqrt(avg((x - mu) ** 2 for x in val)),
            bias=mu - avg(val),
            worse=sum(abs(x - mu) > abs(x) for x in val),
            adverse=sum(abs(x - mu) > abs(x) for x in val if x >= 150),
        ),
        """with u as (select mo,obs-tide x from t),s as (select avg(x) m from u where mo<=6)
         select m,sqrt(avg(x*x)),sqrt(avg((m-x)*(m-x))),avg(m-x),sum(abs(m-x)>abs(x)),sum(x>=150 and abs(m-x)>abs(x))
         from u,s where mo>=7""",
        lead
        + 'mo 月。前6个月估计常数 offset=平均(obs−tide)，冻结后下半年用 tide+offset 校正。报下半年原预报与校正的 RMSE base、adjusted，校正后预测减实测的均差 bias，校正后绝对误差严格增大的小时数 worse，及其中 obs−tide≥150 的小时数 adverse。要求整体 RMSE 降低且高正残差小时无一变差，可否采用？解释基准偏移和气象残差、单年局限，设计滚动检验。',
        '依据两项 RMSE 和 adverse 判断双重条件。',
        '解释常数可校正均值但不能跟随变化的风压残差。',
        '指出半年差可能受季节影响，单年不足以证明可迁移。',
        '跨年份滚动用过往数据标定，在后续同一小时集复查整体及高残差表现。',
    )
    peaks = [i for i in range(2, len(d) - 2) if d[i - 1].tide < d[i].tide >= d[i + 1].tide]
    targets = [max(range(i - 2, i + 3), key=lambda j: d[j].obs) for i in peaks]
    shifts = [j - i for i, j in zip(peaks, targets)]
    task(
        33,
        'coops',
        d,
        't tide obs',
        dict(
            peaks=len(peaks),
            same=shifts.count(0),
            early=sum(x < 0 for x in shifts),
            edge=sum(abs(x) == 2 for x in shifts),
            uplift=avg(d[j].obs - d[i].obs for i, j in zip(peaks, targets)),
            lag=avg(shifts),
        ),
        """with p as (select t.t i,t.obs y from t join t a on a.t=t.t-1 join t b on b.t=t.t+1
         where t.t between 2 and 8757 and t.tide>a.tide and t.tide>=b.tide),
         q as (select i,y,t.t-i v,t.obs,row_number() over(partition by i order by t.obs desc,t.t) r
         from p join t on t.t between i-2 and i+2)
         select count(*),sum(v=0),sum(v<0),sum(abs(v)=2),avg(obs-y),avg(v) from q where r=1""",
        lead
        + '在两侧各有完整2小时处，以 tide 严格大于前1小时且不小于后1小时为预报峰。逐峰找±2小时含端点的最高 obs，并列取最早，窗口独立计算。给峰数 peaks、实测窗口峰与预报同刻数 same、实测更早数 early、落在任一边界数 edge、窗口最高 obs 比预报峰时刻 obs 的平均增量 uplift，以及平均时差 lag（实测减预报，小时）。若要求至少95%同刻，能否按预报峰时抽测？解释搜索偏差、截窗和采样分辨率，并给复核。',
        '比较 same/peaks 和 95%。',
        '说明窗口取最大值必不小于同刻值，不能把增量全归给潮相差。',
        '说明边界可能截断真峰且逐时格点无法判定分钟级时差。',
        '用更高频独立记录改变窗口宽度复核峰时匹配，明确否决条件。',
    )
    e = [(r.day, abs(r.obs - d[r.t - 24].obs), abs(r.obs - d[r.t - 25].obs)) for r in d[25:]]
    diffs = grouped(e, lambda z: z[0], lambda z: z[1] - z[2])
    task(
        34,
        'coops',
        d,
        't day obs',
        dict(
            pairs=len(e),
            solar=avg(x for i, x, y in e),
            lunar=avg(y for i, x, y in e),
            wins=sum(y < x for i, x, y in e),
            ties=sum(y == x for i, x, y in e),
            badDays=sum(sum(v) < 0 for v in diffs.values() if len(v) == 24),
        ),
        """with z as (select p.day,abs(p.obs-x.obs) a,abs(p.obs-y.obs) b from t p
         join t x on x.t=p.t-24 join t y on y.t=p.t-25),g as (select day,sum(a)<sum(b) w from z group by day having count(*)=24)
         select count(*),avg(a),avg(b),sum(a>b),sum(a=b),(select sum(w) from g) from z""",
        '旧金山2018年逐 UTC 小时水位 obs（mm），t 为连续小时序号、day 为 UTC 日期序号。用恰好24和25小时前 obs 分别回报当前水位，仅取两者都可用的目标小时。求比较数 pairs、两法平均绝对误差 solar 和 lunar、25小时法绝对误差更小的小时数 wins 及两者相等数 ties。限24个目标小时齐全的日期，报25小时法日平均绝对误差严格更大的日数 badDays。整体更好是否保证每日更好？从月球日约24小时50分解释时差选择和混合分潮局限，提出独立测试。',
        '比较两个平均绝对误差并据 badDays 核对逐日主张。',
        '说明25小时更接近月球日，减小某些分潮的相位差。',
        '不同分潮及非潮水位变化使固定滞后不能普遍最佳。',
        '在其他年份或独立站按完整潮周期分块检验平均误差和逐日反例。',
    )
    z = [r.obs - r.tide for r in d]
    k = math.ceil(0.975 * len(z))
    c = sorted(z)[k - 1]
    bins = grouped(d, lambda r: r.day, lambda r: int(r.obs - r.tide >= c))
    f = [sum(g) for g in bins.values()]
    w = sum(f) / len(d)
    task(
        35,
        'coops',
        d,
        'day mo obs tide',
        dict(
            cut=c,
            flagged=sum(f),
            days=sum(n > 0 for n in f),
            busiest=max(f),
            observed=avg(n > 0 for n in f),
            iid=1 - (1 - w) ** 24,
        ),
        """with a as (select day,obs-tide v,row_number() over(order by obs-tide) j,count(*) over() n from t),
         b as (select min(v) c from a where 40*j>=39*n),
         z as (select day,c,sum(v>=c) m from a,b group by day)
         select c,sum(m),sum(m>0),max(m),avg(m>0),1-exp(24*ln(1-avg(m)/24.)) from z""",
        '旧金山站2018年每个 UTC 日期 day 有24小时水位 obs 与天文潮预报 tide（同基准，毫米），mo 为月份。以 obs−tide 从小到大第 ceil(0.975×总行数) 项（首项为1，不插值）作 cut。以大于等于 cut 统计超阈小时 flagged、涉及日期 days、最集中日的超阈小时数 busiest。给有超阈的日期比例 observed，及以实际超阈小时比例 p、各小时独立同率时的日概率 iid=1−(1−p)^24。若两者相差超过0.05则拒用独立模型做描述。判断并解释并列、天气持续性与季节异质性，提出区分两者的检验。',
        '比较日比例与独立同率模型并按门槛决定。',
        '解释离散并列使超阈率不一定恰为2.5%。',
        '区分天气过程内的持续性与各季节基率差异。',
        '在季节内打乱时序或分层构造独立基线，说明何种结果仍支持持续性。',
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true', help='use pinned cache only')
    args = parser.parse_args()
    prepare(args.offline)
    for build in (pulsars, flares, iono, landsat, ozone, tao, buoy, hurricanes, climate, tides):
        build()
    tasks = [TASKS[f'n{i:02d}'] for i in range(1, 36)]
    counts = Counter(t['sourceId'] for t in tasks)
    if len(counts) != len(SOURCES) or max(counts.values()) > 5:
        raise ValueError('unexpected dataset distribution')
    if any(len({t[k] for t in tasks}) != 35 for k in ('questionSha256', 'sha256')):
        raise ValueError('duplicate question or input')
    provenance = []
    for s in SOURCES.values():
        inputs = [
            {k: t[k] for k in ('id', 'csv', 'rows', 'sha256', 'questionSha256')}
            for t in tasks
            if t['sourceId'] == s['sourceId']
        ]
        provenance.append(dict(**s, tables=inputs))
    for name, payload in [('provenance', provenance), ('manifest', tasks)]:
        (OUT / (name + '.json')).write_bytes(
            (json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False) + '\n').encode('utf8')
        )
    print(f'{len(tasks)} tasks, {len(counts)} sources, {sum(x["rows"] for x in tasks)} rows')


if __name__ == '__main__':
    main()
