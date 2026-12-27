"""Reconstruct 35 natural science tasks and check every reference with independent SQL."""

import argparse
import csv
import hashlib
import io
import json
import math
import sqlite3
import subprocess
from collections import Counter, defaultdict, namedtuple
from contextlib import closing
from datetime import date
from itertools import combinations, groupby, pairwise
from pathlib import Path
from statistics import fmean as mean, median
from tempfile import TemporaryDirectory


OUT = Path(__file__).resolve().parents[3] / "build/stride/nature"
RAW = OUT / "raw"
URL = {
    "area": "https://solarscience.msfc.nasa.gov/greenwch/daily_area.txt",
    "quakes": "https://raw.githubusercontent.com/vincentarelbundock/Rdatasets/master/csv/datasets/quakes.csv",
    "harris": "https://physics.mcmaster.ca/~harris/mwgc.dat",
    "intcal": "https://intcal.org/curves/intcal20.14c",
    "shcal": "https://intcal.org/curves/shcal20.14c",
    "greenland": "https://www.ncei.noaa.gov/pub/data/paleo/icecore/greenland/summit/gisp2/isotopes/gisp2_temp_accum_alley2000.txt",
    "piomas": "https://psc.apl.uw.edu/wordpress/wp-content/uploads/schweiger/ice_volume/PIOMAS.2sst.monthly.Current.v2.1.txt",
    "qbo": "https://psl.noaa.gov/data/correlation/qbo.data",
    "glb3": "https://data.giss.nasa.gov/gistemp/tabledata_v3/GLB.Ts+dSST.csv",
    "nh3": "https://data.giss.nasa.gov/gistemp/tabledata_v3/NH.Ts+dSST.csv",
    "sh3": "https://data.giss.nasa.gov/gistemp/tabledata_v3/SH.Ts+dSST.csv",
}
PIN = {
    "area": "e2079e76f2aeb6e951afd424867acef8e0f3467cfc2b05ec7fc7d9fe791ba865",
    "quakes": "d674b6fb1a18dd004d44a987713f8d44b1ebe0a206f18a5f505e169c7f683926",
    "harris": "b457a690adc422fb2e8e05a23e1de50b62d1d5ac10dce99963c956c1b17ca658",
    "intcal": "974a66649f2ac8a53e6c99e256b019ac6982f999b12dcf7193162d4c1c09168e",
    "shcal": "e214d987bc4dbddfbc91c0aca4573a71db22a17c93d8bc55fa609bb58ae39b0d",
    "greenland": "1856ac13c0a2ebdb35adf9a7620ff1a050c11aeeb7762b2b6ca06c1830c6dc8a",
    "piomas": "31b692384f45289c92946cb6a5746139625ff63bca4303642195af9eac72fd3a",
    "qbo": "fd96e9cc198b38626cc7c645700dbabeeba744d3f0a148406be939fe429eb5c0",
    "glb3": "fc8737547fb28f774a6f97ec1f15df0f22eda36c75022a1a9d440b8e62191581",
    "nh3": "a1f9092a90132a808dfcc83b6e7d382a68c6063e113af5f8dfe3639535a7a791",
    "sh3": "6c936f705f6b6e260e1341354bd9e4fb44e96863e0892b010d3ddc69cfe4041a",
}
PROVENANCE = {}
CASES = []


def sha(data):
    return hashlib.sha256(data).hexdigest()


def payload(name, blob):
    # Pin the observations, not later years or publication dates in monthly feeds.
    if name in ("piomas", "qbo"):
        rows = [r for r in blob.splitlines() if b"1955" <= r[:4] <= b"2024"]
        blob = b"\n".join(rows) + b"\n"
    if sha(blob) != PIN[name]:
        raise ValueError(f"Source revision or corrupted cache: {name}")
    return blob


def fetch(offline):
    RAW.mkdir(exist_ok=True, parents=True)
    for name, url in URL.items():
        target = RAW / name
        if target.is_symlink():
            raise ValueError("Unsafe cache file")
        if not target.exists() and not offline:
            with TemporaryDirectory(dir=OUT) as tmp:
                f = Path(tmp) / name
                subprocess.run(["curl", "-fsSL", "--retry", "2", "--proto", "=https",
                                "--max-time", "90", "--max-filesize", "8000000",
                                "-o", str(f), url], check=True)
                payload(name, f.read_bytes())
                f.rename(target)
        payload(name, target.read_bytes())


def raw(name):
    return payload(name, (RAW / name).read_bytes()).decode().splitlines()


def source(key, files, domain, title, creator, url, terms, transform):
    PROVENANCE[key] = dict(
        sourceId="stride-nature-" + key, sourceName=title, domain=domain, creator=creator,
        url=url, license=terms, transformations=transform,
        files=[dict(name=f, url=URL[f], sha256=PIN[f]) for f in files.split()]
    )


def grouped(seq, key):
    out = defaultdict(list)
    for x in seq:
        out[key(x)].append(x)
    return out


def slope(x, y):
    mx, my = mean(x), mean(y)
    return sum((a - mx) * (b - my) for a, b in zip(x, y, strict=True)) / sum((a - mx)**2 for a in x)


def value(s):
    return int(s) if s.lstrip("-").isdigit() else float(s)


class Table:
    """Both implementations operate on the exact serialized decimal values."""
    def __init__(self, key, columns, rows):
        self.key = key
        stream = io.StringIO()
        self.fields = columns.split()
        w = csv.writer(stream, lineterminator="\n")
        w.writerow(self.fields)
        w.writerows(rows)
        self.text = stream.getvalue()
        reader = csv.reader(io.StringIO(self.text))
        row = namedtuple("Observation", next(reader))
        self.data = [row(*map(value, line)) for line in reader]

    def verify(self, expected, query):
        with closing(sqlite3.connect(":memory:")) as db:
            for name, fn, n in (("sqrt", math.sqrt, 1), ("pow", pow, 2), ("exp", math.exp, 1)):
                db.create_function(name, n, fn)
            db.execute("pragma temp_store=memory")
            db.execute("create table t (" + ",".join(f"{x} numeric" for x in self.fields) + ")")
            rows = csv.reader(io.StringIO(self.text))
            next(rows)
            db.executemany("insert into t values (" + ",".join("?" * len(self.fields)) + ")", rows)
            result, = db.execute(query).fetchall()
        for (k, x), y in zip(expected.items(), result, strict=True):
            if not (x == y if type(x) == int else math.isclose(x, y, rel_tol=1e-10, abs_tol=1e-8)):
                raise ValueError((len(CASES)+1, k, x, y))

    def add(self, expected, sql, task, *rubric):
        name = f"n{len(CASES)+1:02d}"
        data = self.text.encode()
        question = (
            "分析附件全表，区间未标明开闭时含端点。未另说明的平均按所指对象等权，比例用小数。"
            "用表内精度判界，中间不舍入。" + task +
            "只返回一个 JSON 对象，数值键为 " + "、".join(expected) +
            "，字符串键为 diagnosis。计数和标识须精确，其他量绝对误差不超过 0.000001。"
            "在 diagnosis 中用中文结合数值作出判断，说明所问机制及推断边界，设计独立检验并指出什么结果会改变你的结论。"
        )
        if not (4 <= len(expected) <= 7 and all(k in task for k in expected)
                and len(set(rubric)) == len(rubric) == 4 and len(question) <= 1500
                and 0 < len(self.data) <= 500000 and len(data) < 12*1024**2
                and csv.Sniffer().has_header(self.text[:8192])):
            raise ValueError(name)
        self.verify(expected, sql)
        fields = {f: PROVENANCE[self.key][f] for f in ("domain", "sourceId", "sourceName", "url")}
        CASES.append(dict(
            id=name, **fields, csv=name+".csv", rows=len(self.data), sha256=sha(data),
            question=question, questionSha256=sha(question.encode()), expected=expected,
            tolerance={k: 0 if type(v) == int else 1e-6 for k, v in expected.items()},
            rubric=(*rubric[:3], rubric[3]+"接受同等判别力的检验。"),
        ))
        write(name + ".csv", data)


def write(name, blob):
    f = OUT / name
    if f.is_symlink():
        raise ValueError("Unsafe output")
    f.write_bytes(blob)


def solar():
    source("area", "area", "太阳物理", "Greenwich and USAF/NOAA corrected daily sunspot areas",
           "Royal Greenwich Observatory, USAF/NOAA and D. Hathaway, NASA MSFC",
           "https://solarscience.msfc.nasa.gov/greenwch.shtml",
           "NASA public archive. Credit original providers and calibration history.",
           "Keep calendar dates, daily area and hemisphere components as published. "
           "A negative value means missing. Retain the post-1976 multiplier in the published series.")
    series = []
    for line in raw("area")[1:]:
        y, m, d, total, north, south = map(float, line.split())
        stamp = date(int(y), int(m), int(d))
        if series:
            assert stamp.toordinal() == series[-1][0] + 1
        series.append((stamp.toordinal(), int(y), int(stamp.strftime("%Y%m%d")), total, north, south))

    t = Table("area", "year north south", ((y, n, s) for _, y, _, _, n, s in series if 1875 <= y <= 2015))
    by_year = grouped([p for p in t.data if min(p.north, p.south) >= 0 and p.north+p.south > 0],
                      lambda p: p.year)
    contrasts = {}
    for y, rows in by_year.items():
        if len(rows) >= 220:
            a = mean((p.north-p.south)/(p.north+p.south) for p in rows)
            b = sum(p.north-p.south for p in rows)/sum(p.north+p.south for p in rows)
            contrasts[y] = (a, b)
    yr = min(contrasts, key=lambda y: (-abs(contrasts[y][0]-contrasts[y][1]), y))
    t.add(dict(years=len(contrasts), flip=sum(a*b < 0 for a, b in contrasts.values()), peakYear=yr,
               typical=contrasts[yr][0], integrated=contrasts[yr][1]),
          """with w as (select year, north-south d, north+south s from t
             where north>=0 and south>=0 and north+south>0),
             g as (select year,avg(1.*d/s) a,sum(d)*1./sum(s) b from w group by year having count(*)>=220)
             select (select count(*) from g),(select sum(a*b<0) from g),year,a,b
             from g order by abs(a-b) desc,year limit 1""",
          "太阳两半球日黑子面积 north 和 south 同单位。剔除任一为负的缺测日及两者全零日。"
          "逐年求南北不对称性的两种口径 A=逐日(北−南)/(北+南)的平均，B=全年北南面积之差除以二者之和。"
          "只留有效日≥220的年份。报年数 years、A×B<0 的年数 flip、|A−B| 最大的最早年 peakYear，"
          "以及该年 A 为 typical、B 为 integrated。若要分配追踪总面积贡献的观测时间，按哪种口径判断优势半球？"
          "讨论活跃区持续性和静日排除对解释的影响。",
          "结合峰值年两指标和变号数，按总面积贡献选择 B 并判断该年方向。",
          "解释 B 是总面积加权的逐日比，少数大面积活动日可主导结果，A 强调典型活跃日。",
          "辨认同一活动区跨日重复计入，且剔除静日和按有效天数筛年限制对完整周期或新生区数量的外推。",
          "用独立观测按活动区或自转段分块，在未见年份核验面积与优势方向并给出改判条件。")

    t = Table("area", "day area", ((j, a) for j, y, _, a, _, _ in series if 1920 <= y <= 2015))
    pos = {x.day: x.area for x in t.data if x.area >= 0}
    bases = [k for k in pos if pos[k] >= 2000 and all(k+h in pos for h in (20, 27, 34))]
    rates = [mean(pos[k+h] >= 2000 for k in bases) for h in (20, 27, 34)]
    t.add(dict(starts=len(bases), p20=rates[0], p27=rates[1], p34=rates[2],
               excess=rates[1]-(rates[0]+rates[2])/2),
          """with base as (select day,area,lead(area,20) over w a,lead(area,27) over w b,
             lead(area,34) over w c from t window w as (order by day))
             select count(*),avg(a>=2000),avg(b>=2000),avg(c>=2000),
             avg((b>=2000)-0.5*((a>=2000)+(c>=2000))) from base
             where area>=2000 and min(a,b,c)>=0""",
          "day 是逐日连续整数，area 是可见太阳黑子面积，负为缺测。取面积≥2000且20、27、34天后三次均有效的起始日。"
          "报起始数 starts 和三种滞后仍≥2000的比例 p20、p27、p34，以及 excess=p27−(p20+p34)/2。"
          "若 excess≥0.03 就为约27天复现安排额外跟踪。为何可能出现该峰，能否仅凭此认定同一黑子回归？"
          "说明观测单元和独立检验。",
          "比较邻近滞后，按 0.03 的差值门槛判断是否跟踪。",
          "说明太阳自转让长寿活动区重入可见面，候选周期有物理根据。",
          "区分总面积与活动区身份，考虑重叠窗口、活跃期背景或新斑形成造成伪复现。",
          "在独立时段追踪带经纬或磁极性标识的活动区，与对照滞后比较同一区重现并给出否定条件。")

    t = Table("area", "dateCode area", ((d, a) for _, y, d, a, _, _ in series if y <= 1900))

    def quiet(bridge):
        runs = [list(rows) for yes, rows in groupby(t.data, key=lambda x: x.area <= 0 if bridge else x.area == 0)
                if yes]
        r = max(runs, key=len)
        return len(r), r[0].dateCode, sum(len(v) >= 10 for v in runs)

    a, b = quiet(False), quiet(True)
    t.add(dict(strictLen=a[0], strictStart=a[1], strictRuns=a[2], upperLen=b[0], upperStart=b[1], upperRuns=b[2]),
          """with m as (select 0 u,dateCode,area=0 keep from t union all select 1,dateCode,area<=0 from t),
             g as (select *,sum(not keep) over(partition by u order by dateCode) k from m),
             r as (select u,k,count(*) n,min(dateCode) dt from g where keep group by u,k),
             z as (select *,row_number() over(partition by u order by n desc,dt) rank,
                   sum(n>=10) over(partition by u) nr from r)
             select a.n,a.dt,a.nr,b.n,b.dt,b.nr from z a,z b where a.u=0 and b.u=1 and a.rank=b.rank and a.rank=1""",
          "dateCode 为 YYYYMMDD，逐日一行。area=0 表示未见黑子，负数缺测。把连续满足条件的极大区间算一段，"
          "包括碰到表边界的段。严格法只收零值，宽松法把全部缺测也算零。分别报最长天数 strictLen、upperLen，"
          "最长段最早首日 strictStart、upperStart，及至少10天的段数 strictRuns、upperRuns。"
          "仅凭最长段能否确认表内出现过连续100天无可见黑子？宽松法下长段的段数也是上界吗？区分可见静默和磁活动停止。",
          "依据严格及宽松长度界与100天的关系作出判断，说明缺测语义。",
          "认识补零可连接两段，段数不具有长度相同的单调性，不能直接称为上界。",
          "可见面、探测阈值或小尺度磁场让未见黑子不代表磁活动消失。",
          "交叉核对独立台站的同期影像或日志并明确哪些发现会截断或确认长段。")

    t = Table("area", "year total", ((y, a) for _, y, _, a, _, _ in series if 1955 <= y <= 1998))
    pre = [r.total for r in t.data if 0 <= r.total and r.year <= 1976]
    post = [r.total for r in t.data if 0 <= r.total and r.year > 1976]
    t.add(dict(first=mean(pre), revised=mean(post), original=mean(post)/1.4,
               equalizer=mean(pre)*1.4/mean(post), before=mean(a >= 1400 for a in pre),
               corrected=mean(a >= 1400 for a in post), rawRate=mean(a >= 1960 for a in post)),
          """with b as (select avg(total) m,avg(total>=1400) p from t where total>=0 and year<1977),
             a as (select avg(total) m,avg(total>=1400) p,avg(total*5>=1400*7) q
             from t where total>=0 and year>=1977)
             select b.m,a.m,a.m/1.4,b.m/(a.m/1.4),b.p,a.p,a.q from a,b""",
          "逐日黑子面积 total 已对1977年起更换的观测系统乘1.4订正，负值剔除。定义未订正后段为表值除以1.4。"
          "报1977年前日均 first、1977年起订正日均 revised 和未订正日均 original，使未订正后段均值等于前段所需乘数 equalizer。"
          "依次报前段、后段订正、后段未订正日值达到1400的比例 before、corrected、rawRate。"
          "比较均值及尾部对订正的敏感性。能否用 equalizer 取代1.4？说明太阳周期与观测阈值的作用。",
          "结合均值与超阈比例说明订正如何影响跨时期比较，特别指出结论方向是否改变。",
          "按比例缩放改变固定阈值对应的原始切点，超阈率不按同一倍数缩放。",
          "不同周期的幅度及阶段可变，令两期均值相等会混入真实变化，缺乏直接换算依据。",
          "用同期成对观测跨活动强度校准，并在独立样本检验均值与尾部偏差后说明何时更换系数。")

    t = Table("area", "dateCode day total", ((d, j, a) for j, y, d, a, _, _ in series if 1977 <= y <= 2015))
    obs = [r for r in t.data if r.total >= 0]
    peak = min(obs, key=lambda r: (-r.total, r.day))
    spans = (t.data[i:i+27] for i in range(len(t.data)-26))
    blocks = [(mean(x.total for x in r), r) for r in spans if all(x.total >= 0 for x in r)]
    high, window = max(blocks, key=lambda pair: pair[0])
    t.add(dict(peak=peak.total, peakDate=peak.dateCode, windowMean=high, windowEnd=window[-1].dateCode,
               offset=peak.day-window[-1].day, largestShare=max(x.total for x in window)/(27*high)),
          """with w as (select *,avg(total) over v a,max(total) over v hi,min(total) over v lo,
             count(*) over v n from t window v as (order by day rows 26 preceding)),
             p as (select * from t order by total desc,day limit 1)
             select p.total,p.dateCode,w.a,w.dateCode,p.day-w.day,w.hi/(27*w.a)
             from w,p where w.lo>=0 and w.n=27 order by w.a desc,w.day limit 1""",
          "太阳活动持续性核验。day 为连续日号，dateCode 是 YYYYMMDD，total 为日黑子面积，负为缺测。"
          "报单日最大值 peak、其日期 peakDate，再查无缺测的连续27天窗口，报最大日均 windowMean 和末日日期 windowEnd，"
          "并列取最早。报 offset=峰值日号−该窗口末日号，以及窗口内最大一天占该窗总量的比例 largestShare。"
          "若单日峰落在该窗口且最大贡献≤0.10才采用单日峰定位持续高活动。解释两个极值为何可错开及筛选偏差。",
          "用有符号日差和最大占比逐项判断，注意入窗条件为 −26 至 0。",
          "区分孤立大黑子群的极端日值与持续出现、重复或多个活动区带来的高均值。",
          "说明极值择优、剔除缺日窗口或滑动重叠会使本样本不能验证一般定位能力。",
          "固定判据在新的完整周期检验峰日定位和持续水平，列出使决策逆转的结果。")


def seismic():
    source("quakes", "quakes", "地震学", "Fiji seismic events, R datasets quakes",
           "John Woodhouse, Harvard PRIM-H project, via R datasets and Rdatasets",
           "https://stat.ethz.ch/R-manual/R-devel/library/datasets/html/quakes.html",
           "Public scientific teaching dataset from R datasets. See R distribution and original sources.",
           "Retain event identifier, latitude, east longitude, depth, magnitude, reporting station count. "
           "One task wraps longitude to [-180,180).")
    series = [list(map(value, r)) for r in list(csv.reader(raw("quakes")))[1:]]
    t = Table("quakes", "event lat lon depth",
              ((j, a, b if b < 180 else round(b-360, 2), d) for j, a, b, d, *_ in series))
    deep = [p for p in t.data if p.depth >= 400]
    unwrapped = [p.lon % 360 for p in deep]
    mx = mean(unwrapped)
    my = mean(p.lat for p in deep)
    # A fixed small-angle projection is part of the exercise.
    dist = lambda p: math.hypot(105*(p.lon % 360-mx), 111*(p.lat-my))
    closest = min(deep, key=lambda p: (dist(p), p.event))
    t.add(dict(n=len(deep), naive=mean(p.lon for p in deep), east=mx, latitude=my,
               nearest=closest.event, radius=dist(closest)),
          """with d as (select *,case when lon<0 then lon+360 else lon end e from t where depth>=400),
             m as (select count(*) n,avg(lon) naive,avg(e) x,avg(lat) y from d),
             p as (select *,11025*(e-x)*(e-x)+12321*(lat-y)*(lat-y) r2 from d,m)
             select n,naive,x,y,event,sqrt(r2) from p order by r2,event limit 1""",
          "斐济附近目录，lat、lon 为纬度和带符号经度（度），depth 为千米。只取深度≥400的事件。"
          "报个数 n，直接平均 lon 得 naive，将负经度加360再平均得 east，平均纬度 latitude。"
          "到订正中心的平面距离按每度经差105 km、纬差111 km 作直角坐标，报最近的 event 号 nearest 及距离 radius，"
          "并列取小号。若用该事件作深震台阵几何参考，讨论经度表示、投影近似及是否可据此认定最佳台址。",
          "结合两种中心和最近记录，指出日期变更线附近必须保持经度连续。",
          "解释固定千米每度忽略球面及随纬度的变化，阐明对距离或近邻排序的影响。",
          "质心与震中邻近性不代表深部震源的射线路径覆盖或监测最优，说明具体限制。",
          "用独立事件及候选台址对照定位误差或可检率，给出否定推荐的结果。")

    t = Table("quakes", "depth mag stations", ((x[3], x[4], x[5]) for x in series))
    d = [p for p in t.data if p.depth < 100 or p.depth >= 400]

    def gap(rows):
        return mean(p.stations for p in rows if p.depth >= 400) - mean(p.stations for p in rows if p.depth < 100)

    good = [v for v in grouped(d, lambda p: p.mag).values()
            if min(Counter(x.depth >= 400 for x in v).get(flag, 0) for flag in (False, True)) >= 5]
    t.add(dict(raw=gap(d), strata=len(good), retained=sum(map(len, good)),
               balanced=mean(map(gap, good)), positive=sum(gap(v) > 0 for v in good)),
          """with d as (select *,depth>=400 g from t where depth<100 or depth>=400),
             z as (select mag,count(*) n,avg(case when g then stations end)-
             avg(case when not g then stations end) a from d group by mag having min(sum(g),sum(not g))>=5)
             select (select avg(stations) from d where g)-(select avg(stations) from d where not g),
             count(*),sum(n),avg(a),sum(a>0) from z""",
          "depth 为千米，mag 为目录震级，stations 为报告台站数。深组≥400，浅组<100，中间剔除。"
          "报两组平均台数差 raw（深减浅）。按精确 mag 分层，只保留两组各有≥5条的层，"
          "报层数 strata、保留的总事件数 retained、各层平均台数差的等权均值 balanced 及正差层数 positive。"
          "能否据此认定深度本身让事件更易进入目录？说明幅度、传播路径和入选机制。",
          "对照粗差、平衡差和层间符号，准确限定所比较的震级范围及权重。",
          "震级可改变可探测幅度和报告台数，路径衰减、噪声或阵列几何也随深浅或地点而变。",
          "仅见已入选事件，报告数不是所有真实事件的收录概率，分层不能恢复漏检分母。",
          "用独立高灵敏度目录或盲注入同震级信号，控制阵列和位置比较收录率，说明推翻条件。")

    t = Table("quakes", "event lon lat depth mag",
              ((j, b, a, d, m) for j, a, b, d, m, _ in series if m >= 5))
    pairs = []
    for p, q in combinations(t.data, 2):
        r = math.hypot(105*(p.lon-q.lon), 111*(p.lat-q.lat))
        if r <= 50:
            pairs.append((p, q, r, math.hypot(r, p.depth-q.depth)))
    close = [row for row in pairs if row[3] <= 50]
    high = max(pairs, key=lambda z: (abs(z[0].depth-z[1].depth), -z[0].event, -z[1].event))
    t.add(dict(mapPairs=len(pairs), spatialPairs=len(close),
               members=len({x.event for p, q, *_ in close for x in (p, q)}),
               first=high[0].event, second=high[1].event, gap=abs(high[0].depth-high[1].depth)),
          """with p as (select a.event i,b.event j,abs(a.depth-b.depth) h,
             pow(105*(a.lon-b.lon),2)+pow(111*(a.lat-b.lat),2) r from t a,t b where a.event<b.event),
             m as (select * from p where r<=2500), s as (select * from m where r+h*h<=2500)
             select (select count(*) from m),(select count(*) from s),
             (select count(*) from (select i from s union select j from s)),i,j,h
             from m order by h desc,i,j limit 1""",
          "表内为震级≥5事件。lon 已连续化。对不同 event 的无序对，经纬每度分别按105、111 km 投影，"
          "深度 depth 为 km，各维正交。报水平距离≤50 km 的对数 mapPairs，三维距离≤50 km 的对数 spatialPairs，"
          "及后者涉及的不同事件数 members。水平合格对中，报绝对深差最大的两个编号 first、second 和深差 gap，"
          "小号在前，并列取字典序最小整数对。地图邻近足以作为同源重复破裂判据吗？讨论误差与有效样本。",
          "比较平面和空间对数及最大深差，阐明投影重叠并不要求震源重叠。",
          "说明深度或震中定位不确定性会使近阈值对分类改变，50千米内仍可有不同断层。",
          "事件可复用，配对数不是独立样本数，目录无时间或波形信息不足以确认重复破裂。",
          "独立精定位并核对震源机制或波形相似性，设非重复配对对照，明确反证。")

    t = Table("quakes", "event depth mag", ((x[0], x[3], x[4]) for x in series))
    energy = lambda p: 10**(1.5*(p.mag-4))

    def frac(rows):
        return sum(energy(p) for p in rows if p.depth >= 400)/sum(map(energy, rows))

    top = min(t.data, key=lambda p: (-p.mag, p.event))
    t.add(dict(countShare=mean(p.depth >= 400 for p in t.data), proxyShare=frac(t.data),
               largest=top.event, concentration=energy(top)/sum(map(energy, t.data)),
               omitShare=frac([p for p in t.data if p != top])),
          """with w as (select *,pow(10,1.5*(mag-4)) e,row_number() over(order by mag desc,event) k from t)
             select avg(depth>=400),sum(e*(depth>=400))/sum(e),min(case when k=1 then event end),
             max(e)/sum(e),sum(e*(depth>=400)*(k>1))/sum(e*(k>1)) from w""",
          "深组为 depth≥400 km，其余为另一组。对目录震级 mag 定义相对能量代理 E=10^(1.5×(mag−4))。"
          "报深组事件比例 countShare、占全部 E 之和的比例 proxyShare，全表最大 E 事件编号 largest（并列取小号）"
          "及其占比 concentration；仅删去该事件再报深组代理占比 omitShare。"
          "若深组代理份额在删除前后均超过一半，就列为主要贡献组。计数、代理和真实辐射能可否互换？",
          "用两个代理占比判断稳健多数，并和事件比例比较。",
          "说明指数变换放大高震级尾部，结合头部份额或删除影响说明计数不能替代。",
          "震级标度、饱和、衰减或辐射效率会破坏统一换算，不能直接认定真实能量份额。",
          "独立样本用路径校正的波形能量对照深浅组，控制目录完整性或震级范围，给出改判条件。")


def clusters():
    source("harris", "harris", "银河系天文", "Milky Way globular cluster catalog, December 2010",
           "W. E. Harris, McMaster University, Harris 1996 (2010 edition)", URL["harris"],
           "Free. Attribution to the original site required. No fee for supplying this catalog.",
           "Join all three sections on cluster name. Replace names with 1-based catalog row indices. "
           "Use specified column projections, retaining only complete cases for relevant measurements.")
    lines = raw("harris")
    records = []
    Row = namedtuple("Cluster", "key sun gc z fe red vm absMag bv sigma err half")
    for i in range(157):
        a, b, c = (lines[j+i] for j in (72, 252, 433))
        assert a[:11].strip() == b[:11].strip() == c[:11].strip()
        cells = [a[67:74], a[74:80], a[92:98], b[11:18], b[21:28], b[40:46], b[46:53],
                 b[60:66], c[33:41], c[41:47], c[64:70]]
        records.append(Row(i+1, *(float(x) if x.strip() else None for x in cells)))
    t = Table("harris", "sun gc z fe",
              ((x.sun, x.gc, x.z, x.fe) for x in records if x.fe is not None))
    outer = [x for x in t.data if x.gc >= 8]

    def near_fraction(rows):
        return mean(abs(p.z) <= 2 for p in rows)

    def sortmetal(rows):
        return ([x for x in rows if x.fe >= -1], [x for x in rows if x.fe < -1])

    high, low = sortmetal(t.data)
    oh, ol = sortmetal(outer)
    t.add(dict(rich=len(high), planeRich=near_fraction(high), planePoor=near_fraction(low),
               outerRich=len(oh), outerPoor=len(ol), outerGap=near_fraction(oh)-near_fraction(ol)),
          """with s as (select fe>=-1 f,gc>=8 g,abs(z)<=2 p from t)
             select sum(f),avg(p) filter(where f),avg(p) filter(where not f),sum(g and f),sum(g and not f),
             avg(p) filter(where f and g)-avg(p) filter(where not f and g) from s""",
          "银河系球状星团的 sun、gc、z 分别为距日、距银心和相对银面的高度，单位 kpc。"
          "用铁丰度 fe≥−1 定富组，其余贫组。近银面取 |z|≤2。报富组数 rich、两组近银面比例 planeRich、planePoor，"
          "再限 gc≥8，报两组数 outerRich、outerPoor 和近银面比例差 outerGap（富减贫）。"
          "能否由全表比例把富组统一归为薄盘起源？解释几何限制及应补充的动力学信息。",
          "结合全表及外部子集的比例差、富组样本量判断证据与精度。",
          "指出 |z| 受 gc 限制，中心集中也会产生近银面的投影，不能等同薄盘。",
          "瞬时位置可为倾斜或高偏心轨道过盘点，说明速度或轨道参数怎样区分。",
          "在新样本匹配银心半径和选择条件，独立测运动或重建轨道，给出否定薄盘的判据。")

    t = Table("harris", "fe bv red", ((x.fe, x.bv, x.red) for x in records if None not in (x.fe, x.bv)))
    rich, poor = sortmetal(t.data)

    def shift(fn):
        return mean(map(fn, rich))-mean(map(fn, poor))

    t.add(dict(total=len(t.data), observed=shift(lambda x: x.bv), dust=shift(lambda x: x.red),
               intrinsic=shift(lambda x: x.bv-x.red), scale=shift(lambda x: x.bv)/shift(lambda x: x.red)),
          """with z as (select fe>=-1 flag,count(*) n,avg(bv) b,avg(red) r,avg(bv-red) a from t group by flag)
             select h.n+l.n,h.b-l.b,h.r-l.r,h.a-l.a,(h.b-l.b)/(h.r-l.r) from z h,z l where h.flag>l.flag""",
          "球状星团表只含完整光度和金属丰度记录。fe≥−1 定义富组，其余贫组。bv 是观测 B−V 颜色，red 是前景色余估计。"
          "报全表数 total，富组减贫组的平均颜色差 observed、平均色余差 dust 和按 bv−red 校正后的平均颜色差 intrinsic。"
          "若真实色余为 k×red，解使两组校正均色相同的 k，记 scale。"
          "判断 k 在0.8至1.2时色差方向是否稳健，并讨论前景和星族混淆。",
          "利用零点、观测差与色余差判断给定系数区间内方向及敏感度。",
          "解释前景消光对短波影响更强使 B−V 增大，并区分差异色余和共同零点。",
          "即使残差稳健，也不能隔离丰度作用，指出年龄、水平支或完整样本选择的具体影响。",
          "独立测色余或选低消光、年龄可比星团作多波段复核，给出会推翻解释的比较结果。")

    t = Table("harris", "idx sun gc arcmin",
              ((x.key, x.sun, x.gc, x.half) for x in records if x.half is not None))
    scale = 1000*math.pi/(60*180)
    physical = lambda x: scale*x.sun*x.arcmin
    by_angle = sorted(t.data, key=lambda x: (-x.arcmin, x.idx))[:15]
    by_size = sorted(t.data, key=lambda x: (-physical(x), x.idx))[:15]
    t.add(dict(angular=by_angle[0].idx, physical=by_size[0].idx, size=physical(by_size[0]),
               overlap=len(set(by_size) & set(by_angle)), cost=mean(map(physical, by_size))-mean(map(physical, by_angle)),
               outer=sum(p.gc >= 20 for p in by_size)),
          """with w as (select *,sun*arcmin*0.2908882086657216 radius from t),
             z as (select *,row_number() over(order by radius desc,idx) p,
             row_number() over(order by arcmin desc,idx) a from w)
             select max(idx) filter(where a=1),max(idx) filter(where p=1),max(radius),
             sum(a<=15 and p<=15),avg(radius) filter(where p<=15)-avg(radius) filter(where a<=15),
             sum(p<=15 and gc>=20) from z""",
          "球状星团巡测。idx 为编号，sun 和 gc 分别是距日和距银心 kpc，arcmin 为半光角半径（角分）。"
          "按小角近似将半光半径换成 pc。分别按角半径、物理半径从大到小取15个，并列取小编号。"
          "报两榜首编号 angular 和 physical、物理榜首半径 size、交集数 overlap，物理榜比角榜的平均物理半径多出的 pc 数 cost，"
          "以及物理榜 gc≥20 的数量 outer。若目标是研究本征尺度大者，应如何筛选？外晕大半径能否归因于弱潮汐？",
          "按榜单重合度及平均损失选择物理半径，并区分两种距离的角色。",
          "说明近距离放大视角或远距离低表面亮度外翼漏测，造成尺度选择偏差。",
          "较弱潮汐可容许延展，但当前 gc 不等于近心点，质量、形成条件或轨道也影响尺寸。",
          "独立深测并控制质量、完备度或轨道，比较实测尺寸并指出否定潮汐解释的结果。")

    t = Table("harris", "idx absMag sigma err",
              ((x.key, x.absMag, x.sigma, x.err) for x in records if None not in (x.absMag, x.sigma, x.err)))
    lum = lambda x: 10**(-0.4*(x.absMag+8))
    all_l = sum(map(lum, t.data))
    weight = lambda fn: sum(lum(x)*fn(x) for x in t.data)/all_l
    eligible = [x for x in t.data if x.sigma > 4*x.err]
    t.add(dict(n=len(t.data), imprecise=len(t.data)-len(eligible), average=mean(x.sigma for x in t.data),
               weighted=weight(lambda x: x.sigma), rms=math.sqrt(weight(lambda x: x.sigma**2)),
               share=weight(lambda x: x.sigma > 4*x.err)),
          """with w as (select *,pow(10,-0.4*(absMag+8)) l from t)
             select count(*),sum(sigma<=4*err),avg(sigma),sum(l*sigma)/sum(l),
             sqrt(sum(l*sigma*sigma)/sum(l)),sum(l*(sigma>4*err))/sum(l) from w""",
          "有中心速度弥散测量的球状星团，sigma 与其误差 err 的单位为 km/s，absMag 是总绝对星等。"
          "用相对光度 L=10^(−0.4×(absMag+8))。报样本数 n、sigma≤4×err 个数 imprecise、sigma 的算术均值 average、"
          "按 L 加权均值 weighted、按 L 加权均方根 rms，以及 sigma>4*err 者占总光度比例 share。"
          "假设各团谱线均已移到共同中心，哪个汇总量适合描述理想混合谱的速度宽度？该假设或采样失效会怎样？",
          "结合数值选择光度加权均方根，并说明与典型星团均值的差别。",
          "共同中心时方差按光度混合，若残留系统速度差还要增加团间均值方差。",
          "结合误差或光度份额讨论精度，指出中央弥散未必代表整体、总光度未必等于有效谱权重等具体局限。",
          "用独立孔径匹配光谱构造受控叠谱，校正分辨率及速度中心，给出否定预测的条件。")


def radiocarbon():
    source("intcal", "intcal shcal", "年代学", "IntCal20 and SHCal20 atmospheric calibration curves",
           "IntCal Working Group, Reimer et al. 2020 and Hogg et al. 2020",
           "https://intcal.org/curves.html",
           "Public research tables. Cite both calibration papers. No redistribution license assumed.",
           "Use calendar age, radiocarbon age and one-sigma uncertainty from the original age grid. "
           "Align curves by calendar BP. Only the hypothetical laboratory observations are authored.")

    def series(key):
        return {int(y): (int(m), int(s)) for y, m, s, *_ in csv.reader(
            r for r in raw(key) if not r.startswith("#"))}

    n, s = map(series, ["intcal", "shcal"])
    assert n.keys() == s.keys() and set(y for y in n if y <= 5000) == set(range(5001))
    t = Table("intcal", "cal age sigma", ((j, *n[j]) for j in range(5001)))
    flags = lambda r: (r.age-2450)**2 <= 4*(20**2+r.sigma**2)
    parts = [list(g) for good, g in groupby(t.data, key=flags) if good]
    long = max(parts, key=len)
    t.add(dict(points=sum(map(len, parts)), windows=len(parts), youngest=parts[0][0].cal,
               oldest=parts[-1][-1].cal, start=long[0].cal, finish=long[-1].cal,
               holes=parts[-1][-1].cal-parts[0][0].cal+1-sum(map(len, parts))),
          """with f as (select cal,cal-row_number() over(order by cal) k from t
             where (age-2450)*(age-2450)<=1600+4*sigma*sigma),
             g as (select min(cal) a,max(cal) b,count(*) n from f group by k)
             select (select count(*) from f),(select count(*) from g),(select min(a) from g),
             (select max(b) from g),a,b,(select max(cal)-min(cal)+1-count(*) from f)
             from g order by n desc,a limit 1""",
          "北半球大气碳十四校准曲线。cal 为日历 BP 年（越大越古老），age 为对应碳十四年龄，sigma 为其标准差。"
          "假设陆生样本测得2450±20碳十四年，误差独立。把 |age−2450|≤2√(sigma²+20²) 的年份标为候选。"
          "报候选年数 points、逐年连续候选段数 windows、最小及最大候选 cal 即 youngest、oldest，"
          "最长段首尾 start、finish（并列取较小首年）及最小到最大间的非候选年数 holes。"
          "能否直接发布一段连续的95%日历年代区间？解释多段来源及区间含义。",
          "结合候选段和空隙，指出取包络会把不合格年份纳入。",
          "曲线存在平台、回折或起伏，同一测量可映射到多个日历段。",
          "逐点两倍标准差筛选没有给日历年构造归一化概率或保证整个区间覆盖，不能标为95%年代范围。",
          "以有独立纪年的同源材料检验命中和校准，或用独立层序约束辨别候选段并明确改判标准。")

    t = Table("intcal", "cal north sn south ss", ((j, *n[j], *s[j]) for j in range(1501)))
    stats = []
    for get in [lambda p: (p.north, p.sn), lambda p: (p.south, p.ss)]:
        d = {}
        for x in t.data:
            a, std = get(x)
            var = std**2 + 25**2
            d[x.cal] = math.exp(-0.5*(a-1000)**2/var)/math.sqrt(var)
        mass = sum(d.values())
        stats.extend((min(d, key=lambda k: (-d[k], k)), sum(k*v for k, v in d.items())/mass,
                      sum(v for k, v in d.items() if k >= 900)/mass))
    t.add(dict(zip("modeN avgN olderN modeS avgS olderS".split(), stats, strict=True)),
          """with w as (select cal,exp(-pow(north-1000,2)/(2.*(625+sn*sn)))/sqrt(625+sn*sn) n,
             exp(-pow(south-1000,2)/(2.*(625+ss*ss)))/sqrt(625+ss*ss) s from t)
             select (select cal from w order by n desc,cal limit 1),sum(cal*n)/sum(n),sum(n*(cal>=900))/sum(n),
             (select cal from w order by s desc,cal limit 1),sum(cal*s)/sum(s),sum(s*(cal>=900))/sum(s) from w""",
          "cal 是日历 BP 年。在表中每年先验相同。north、south 是两半球大气碳十四年龄曲线，sn、ss 为各自标准差。"
          "同一测量1000±25碳十四年分别按两条曲线反演。每年权重 exp(−(曲线值−1000)²/(2V))/√V，V=25²+对应曲线标准差²。"
          "各半球单独归一化，报众数年（同权取小）modeN、modeS，加权均值 avgN、avgS，以及 cal≥900 的概率 olderN、olderS。"
          "仅当两套结果概率都≥0.8才把样本标为至少900年。为何不能任取给出更窄范围的一条曲线？",
          "依据两项概率作判断，说明结论对半球假设的敏感性。",
          "结合均值和众数说明反演分布可偏斜或多峰，单个点估计不能替代概率。",
          "半球大气碳交换、气团或材料来源使曲线适用性不同，应按样本碳源选，不能按结果择优。",
          "用已独立纪年、碳源和产地明确的样本对照两条曲线的偏差或覆盖，列出支持更换的条件。")

    t = Table("intcal", "cal north south", ((j, n[j][0], s[j][0]) for j in range(12001) if j in n))
    offset = lambda p: p.south - p.north
    step = sum((offset(a)+offset(b))*(b.cal-a.cal)/2 for a, b in pairwise(t.data)) / 12000
    early = mean(offset(x) for x in t.data if x.cal <= 5000)
    late = [offset(x) for x in t.data if x.cal > 5000]
    t.add(dict(byRow=mean(map(offset, t.data)), byYear=step, fit=early, bias=mean(late)-early,
               error=math.sqrt(mean((v-early)**2 for v in late)), negative=sum(v < 0 for v in late)),
          """with a as (select cal,south-north d from t),
             f as (select avg(d) b from a where cal<=5000),
             z as (select cal,d,lead(cal) over w t,lead(d) over w v from a window w as (order by cal))
             select avg(d),sum((t-cal)*(d+v))/24000.,max(b),avg(d-b) filter(where cal>5000),
             sqrt(avg((d-b)*(d-b)) filter(where cal>5000)),sum(cal>5000 and d<0) from z,f""",
          "cal 是日历 BP 年，north、south 是南北大气校准中的北、南碳十四年龄。取 D=south−north。"
          "报全表行均 byRow 和按 cal 排序梯形积分再除以12000的 byYear。以 cal≤5000 的行均 D 作为固定校正 fit。"
          "在 cal>5000 按行等权报 D−fit 的均值 bias、均方根 error，及 D<0 的行数 negative。"
          "若 |bias|≤10 且 error≤20 才允许跨时期使用常数。讨论网格间隔、大气输运及校准点的独立性。",
          "按偏差和均方根两道门槛作出判断，结合偏差方向解释校正后残余。",
          "说明网格变疏导致行均偏重较新时期，按年份积分给历时权重。",
          "碳交换或输运可随年代变化，平滑曲线邻点共享信息，不能当成独立重复。",
          "用不同年代双半球独立定年的大气材料成对验证偏差和误差，明确何时否定常数。")

    t = Table("intcal", "cal age sigma", ((j, *n[j]) for j in range(3300, 4901)))

    def candidate(v):
        return {p.cal for p in t.data if abs(p.age-v) <= 2*math.hypot(20, p.sigma)}

    top, bottom = candidate(3500), candidate(3600)
    compatible = [(a, b) for a in top for b in bottom if 80 <= b-a <= 120]
    t.add(dict(upper=len(top), lower=len(bottom), pairs=len(compatible), kept=len({a for a, b in compatible}),
               late=min(a for a, b in compatible), early=max(a for a, b in compatible),
               typical=mean(b-a for a, b in compatible)),
          """with u as (select cal a from t where pow(age-3500,2)<=1600+4*sigma*sigma),
             l as (select cal b from t where pow(age-3600,2)<=1600+4*sigma*sigma)
             select (select count(*) from u),(select count(*) from l),count(*),count(distinct a),
             min(a),max(a),avg(b-a) from u,l where b-a between 80 and 120""",
          "两层沉积物，上层碳十四测年3500±20，下层3600±20。北半球曲线 age(cal)，cal 是距今年数 BP，sigma 是曲线标准差。"
          "先按 |age−测量值|≤2√(20²+sigma²) 各自选年。独立层理提示两层相隔80至120个日历年，且下层老。"
          "报初选年数 upper、lower，兼容的有序年对数 pairs、其中不同上层年数 kept、兼容上层 cal 的最小 late 和最大 early，"
          "及对兼容年对等权的间隔均值 typical。计数减少是否证明地层未受扰动？解释配对权重和检验思路。",
          "正确使用 BP 方向，将保留上层数和原数比较，区分年对与年份。",
          "每对等权使兼容下层年份多的上层年获得更多权重，不是似然加权的联合年代推断。",
          "层序限制本身会缩小集合，混合、再沉积或老碳仍可满足条件，不能反证扰动不存在。",
          "独立检查平行剖面或短寿命原位材料及层序，说明哪些不一致支持扰动。")

    t = Table("intcal", "cal age sigma", ((j, *n[j]) for j in range(20001, 50001) if j in n))
    by_time = {x.cal: x for x in t.data}
    contrasts = [(x, by_time[x.cal+200]) for x in t.data if x.cal+200 in by_time]
    scales = [abs(x.age-y.age)/math.hypot(x.sigma, y.sigma) for x, y in contrasts]
    t.add(dict(pairs=len(contrasts), reverse=sum(y.age <= x.age for x, y in contrasts),
               separated=mean(v >= 2 for v in scales), minimum=min(scales),
               base=contrasts[scales.index(min(scales))][0].cal,
               correlated=mean(abs(x.age-y.age) >= 2*math.sqrt(x.sigma**2+y.sigma**2-x.sigma*y.sigma)
                               for x, y in contrasts)),
          """with p as (select x.cal a,y.age-x.age d,pow(x.sigma,2)+pow(y.sigma,2) v,
             x.sigma*y.sigma c from t x join t y on y.cal=x.cal+200)
             select count(*),sum(d<=0),avg(d*d>=4*v),min(abs(d)/sqrt(v)),
             (select a from p order by 1.*d*d/v,a limit 1),avg(d*d>=4*(v-c)) from p""",
          "古年代曲线，cal 是日历 BP 年，age 为碳十四年龄，sigma 为其标准差。枚举所有相隔恰好200个日历年的网格对。"
          "标准化间隔 Z=|年龄差|/√(σ1²+σ2²−2ρσ1σ2)，只考虑曲线误差。报配对数 pairs、较老 cal 点的 age 不大于较新点的对数 reverse，"
          "ρ=0 时 Z≥2 的比例 separated、最小 Z 即 minimum 和对应较小 cal 即 base（同值取最小），"
          "以及 ρ=0.5 时 Z≥2 的比例 correlated。若想分辨200年间隔，正相关怎样改变判据？可否直接移用于实际测年？",
          "依据两种通过率以及最难分辨的例子，判断能否普遍分辨200年。",
          "正相关抵消共同的曲线位移，减小差值方差，不能由通过率推断真实相关。",
          "网格对可重叠或曲线非单调，实际样本还含实验误差、材料偏差等，不能直接当实际辨别率。",
          "用独立定年的成对标本做盲测并估计联合残差，说明何种结果推翻分辨能力判断。")


def gisp():
    source("gisp", "greenland", "冰芯古气候", "GISP2 reconstructed temperature and accumulation",
           "R. B. Alley, 2004, NOAA Paleoclimatology, contribution 2004-013", URL["greenland"],
           "NOAA public paleoclimate archive. Cite Alley (2000, 2004) and Cuffey and Clow (1997).",
           "Use the two original smoothed series. Convert ages from kyr BP to yr BP. Keep duplicate "
           "temperature records. Long tables have tag 1 for temperature and 2 for ice accumulation.")
    lines = raw("greenland")
    temp, acc = ([(round(1000*float(a), 5), float(v)) for a, v in (r.split() for r in subset if r.strip())]
                 for subset in (lines[75:1711], lines[1717:]))
    assert len(temp) == 1632 and len(acc) == 1697
    t = Table("gisp", "bp temp", temp)
    by_age = grouped(t.data, lambda p: p.bp)
    pts = sorted((k, mean(x.temp for x in v)) for k, v in by_age.items())
    integral = sum((b-a)*(x+y)/2 for (a, x), (b, y) in pairwise(pts))
    span = pts[-1][0]-pts[0][0]
    t.add(dict(extras=len(t.data)-len(pts), rowsMean=mean(p.temp for p in t.data),
               agesMean=mean(x for a, x in pts), timeMean=integral/span,
               recent=mean(p.bp < 10000 for p in t.data), duration=(10000-pts[0][0])/span),
          """with g as (select bp,avg(temp) v from t group by bp),
             w as (select *,lag(v) over u p,lag(bp) over u a from g window u as (order by bp))
             select (select count(*) from t)-count(*),(select avg(temp) from t),avg(v),
             sum(0.5*(v+p)*(bp-a))/(max(bp)-min(bp)),(select avg(bp<10000) from t),
             (10000.-min(bp))/(max(bp)-min(bp)) from w""",
          "格陵兰单根冰芯已平滑的温度重建，bp 为距今年数，temp 为摄氏度。报同龄记录每年龄仅留一条时少的条数 extras，"
          "原表行均 rowsMean、按相同 bp 先平均再对年龄点平均 agesMean，及把同龄均值逐段线性连接并在最小到最大 bp 间积分除以跨度的 timeMean。"
          "报 bp<10000 的行数比例 recent 和在该跨度中的历时占比 duration。若估计长期平均应取哪个？讨论采样密度与插值假设。",
          "结合三种均值选择时长加权估计，区分重复年龄影响和不等时间间隔。",
          "比较最近一万年样本与历时权重，并联系其与早期温度差解释偏差方向。",
          "梯形积分假定点间线性，深部稀疏或已平滑数据可能掩盖突变，去重无法补回信息。",
          "独立高分辨率冰芯或钻孔温度约束下检验稀疏区与全时段均值，并说明改判条件。")

    t = Table("gisp", "bp temp", ((a, x) for a, x in temp if 9000 <= a < 16000))
    bins = grouped(t.data, lambda x: int(x.bp//250)*250)
    level = {k: mean(x.temp for x in v) for k, v in bins.items()}
    shifts = {k: level[k-250]-v for k, v in level.items() if k-250 in level}
    best = min(shifts, key=lambda k: (-shifts[k], k))
    t.add(dict(boundary=best, rise=shifts[best], older=len(bins[best]), younger=len(bins[best-250]),
               sustained=mean(level[best-i*250] for i in (1, 2, 3))-mean(level[best+i*250] for i in (0, 1, 2))),
          """with z as (select cast(bp/250 as integer)*250 b,avg(temp) a,count(*) n from t group by b),
             w as (select b,n,lag(n) over v m,lag(a) over v-a d,
             avg(a) over(order by b rows between 3 preceding and 1 preceding)-
             avg(a) over(order by b rows between current row and 2 following) s
             from z window v as (order by b))
             select b,d,n,m,s from w where d is not null order by d desc,b limit 1""",
          "格陵兰平滑温度 temp（℃），bp 为距今年数。按 [k,k+250) 年分箱，k 为250的整数倍，各箱按行平均，含同龄重复。"
          "沿古到今找相邻箱的最大增温，即边界 k 处较新箱减较老箱，并列取小 k。报 boundary、温升 rise、较老和较新箱行数 older 和 younger。"
          "以同一边界两侧最近各三箱的箱均值再等权平均，报较新减较老 sustained。"
          "若 rise≥3 且 sustained≥5 则标为持续转暖候选。能把 boundary 当作突变精确年份吗？",
          "沿 BP 递减的时间方向解释温升，按两个门槛完整判断。",
          "比较单界面与较长时窗，指出跨多箱温差支持水平差但不证明瞬时跳变或逐箱单调。",
          "箱界位置、平滑、年龄误差、极值搜索等限制精确定位，结合样本数或分辨率说明。",
          "用独立定年的高分辨率记录及预设时窗检验转暖幅度和时间，列明不支持持续转暖的结果。")

    t = Table("gisp", "bp rate", ((a, x) for a, x in acc if 9000 <= a <= 16000))
    water = []
    for x, y in pairwise(t.data):
        lo, hi = max(11000, x.bp), min(13000, y.bp)
        if hi <= lo:
            continue
        mid_value = x.rate+((hi+lo)/2-x.bp)*(y.rate-x.rate)/(y.bp-x.bp)
        water.append((hi-lo)*mid_value)
    core = [x for x in t.data if 11000 <= x.bp <= 13000]
    loose = sum((y.bp-x.bp)*(x.rate+y.rate)/2 for x, y in pairwise(core))
    t.add(dict(samples=len(core), coverage=core[-1].bp-core[0].bp, full=sum(water), trimmed=loose,
               omitted=sum(water)-loose, rectangular=mean(x.rate for x in core)*2000),
          """with w as (select bp a,lead(bp) over u b,rate p,lead(rate) over u q
             from t window u as (order by bp)),
             edge as (select x.bp,(case when x.bp=11000 then 1 else 0 end) low,
                 p+(x.bp-a)*(q-p)/(b-a) v from (select 11000 bp union all select 13000) x,w
                 where x.bp>=a and x.bp<b),
             z as (select bp,rate from t where bp>11000 and bp<13000 union all select bp,v from edge),
             s as (select bp,lead(bp) over u b,rate,lead(rate) over u q from z window u as (order by bp)),
             r as (select sum((b-bp)*(rate+q)/2) h from s),
             p as (select count(*) n,max(a)-min(a) c,avg(p)*2000 m,
                sum(case when b<=13000 then (b-a)*(p+q)/2 end) t from w where a between 11000 and 13000)
             select n,c,h,t,h-t,m from p,r""",
          "冰芯积累率 rate 是米冰当量/年，bp 为距今年数。计算11000到13000年的累计冰当量。"
          "报闭区间内原始点数 samples、首末点跨度 coverage。按时间线性插值两端并梯形积分报 full。"
          "只保留区间内原始点，按实际间隔积分报 trimmed，差 full−trimmed 报 omitted，原始区间内点均值乘2000报 rectangular。"
          "若误差容限是 full 的1%，两个简法各能否接受？说明为何这个量不能直接当作今天钻得的冰层厚度。",
          "按绝对相对差分别判断两简法，并辨明以 full 作数值对照。",
          "仅内部点会漏掉边缘时间，均值乘跨度则忽视端点及时间权重，数值接近不保证普遍无偏。",
          "冰当量累积不同于现存厚度，给出压实、冰流变薄、冰体输移等至少一种具体机制。",
          "用独立层理或冰流与密度资料核验积累或厚度映射，给出超差时的改判条件。")

    joined = [(a, i+1, v) for i, seq in enumerate((temp, acc)) for a, v in seq]
    t = Table("gisp", "bp tag val", (r for r in joined if 9000 <= r[0] < 16000))
    groups = grouped(t.data, lambda p: (int(p.bp//500), p.tag))
    levels = {k: mean(x.val for x in rows) for k, rows in groups.items()}
    x = [levels[j, 1] for j in range(18, 32)]
    y = [levels[j, 2] for j in range(18, 32)]
    dx, dy = [[a-b for a, b in pairwise(vec)] for vec in (x, y)]
    t.add(dict(boxes=len(x), levelSlope=slope(x, y), changeSlope=slope(dx, dy),
               conflicts=sum(a*b < 0 for a, b in zip(dx, dy)), warmest=(18+x.index(max(x)))*500,
               wettest=(18+y.index(max(y)))*500),
          """with g as (select cast(bp/500 as int)*500 k,avg(val) filter(where tag=1) x,
             avg(val) filter(where tag=2) y from t group by k),
             p as (select *,lag(x) over w-x a,lag(y) over w-y b from g window w as (order by k))
             select count(*),(avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)),
             (avg(a*b)-avg(a)*avg(b))/(avg(a*a)-avg(a)*avg(a)),sum(a*b<0),
             (select k from g order by x desc,k limit 1),(select k from g order by y desc,k limit 1) from p""",
          "同一格陵兰冰芯两条已平滑重建，bp 为距今年数，tag=1 的 val 是温度℃，tag=2 是积累率米冰/年。"
          "按 [k,k+500) 分箱，k 为500的整数倍。每箱各自按所有行求均值，保留两变量都有的箱。"
          "报箱数 boxes，积累率对温度的带截距等权最小二乘斜率 levelSlope，"
          "两变量分别沿古到今取相邻箱差后按同法报斜率 changeSlope。报两变化异号次数 conflicts，"
          "最高温及最高积累率箱起点 warmest、wettest（并列取小 k）。能否推出增温会使当地积累率必然增加？解释过程及反例。",
          "比较两种斜率和异号次数，区分总体关联与逐次必然性，结合最高值所在箱。",
          "说明更暖空气可容纳更多水汽，但水汽输送、降雪相态或风蚀可削弱甚至逆转作用。",
          "水平回归可能主要反映共同趋势，差分及箱均仍受相邻依赖、定年或平滑影响。",
          "用独立芯或仪器降雪资料控制环流及温度范围，提出与必增机制不相容的结果。")

    t = Table("gisp", "bp rate", ((a, x) for a, x in acc if a >= 16000))
    low = [list(seq) for ok, seq in groupby(t.data, key=lambda p: p.rate < 0.065) if ok]
    spans = [(r[-1].bp-r[0].bp, r) for r in low if len(r) >= 3]
    d, w = max(spans, key=lambda v: v[0])
    total = sum((y.bp-x.bp)*(0.065-(x.rate+y.rate)/2) for x, y in pairwise(w))
    t.add(dict(periods=len(spans), begin=w[-1].bp, end=w[0].bp, length=d,
               deficit=total, fraction=d/sum(v[0] for v in spans)),
          """with z as (select *,sum(rate>=0.065) over(order by bp) k from t),
             p as (select *,lag(bp) over w a,lag(rate) over w b from z where rate<0.065
             window w as (partition by k order by bp)),
             g as (select min(bp) x,max(bp) y,max(bp)-min(bp) d,
             sum((bp-a)*(0.13-b-rate)/2) z from p group by k having count(*)>=3)
             select count(*) over(),y,x,d,z,d/sum(d) over() from g order by d desc,x limit 1""",
          "格陵兰重建 bp 越大越古老，rate 为平滑积累率（米冰/年）。按年龄排序，连续至少3个 rate<0.065 的观测组成一个低值段，"
          "同段不可拆分，表边界也计入。时长只按首末观测的差。报段数 periods，最长段沿古到今的首尾 bp 为 begin 和 end，"
          "长度 length（并列取更近代段），该段用梯形法积分 0.065−rate 得累计亏量 deficit，及该段时长占所有合格段总时长的 fraction。"
          "若占比≥0.25则优先复测最长段。讨论持续低积累和缺测的辨别及端点误差。",
          "结合长度和时长占比作取舍，正确说明时间方向及累计亏量的物理含义。",
          "阈值穿越通常发生在点间，仅计内点会漏掉边缘，边界截断还可能漏记更长延续。",
          "平滑会连接短事件，年龄跳跃或缺层也可能造成虚假持续，需把这些情况与真实少雪区分。",
          "独立高分辨率层计数、定年或平行芯验证连续性，给出会拆分或取消优先级的发现。")


def monthly(key):
    for line in raw(key):
        year, *obs = line.split()
        assert len(obs) == 12
        for m, v in enumerate(obs, 1):
            yield int(year), m, float(v)


def winds():
    source("qbo", "qbo", "平流层动力学", "NOAA PSL equatorial 30 mb zonal wind QBO index",
           "NOAA Physical Sciences Laboratory", "https://psl.noaa.gov/data/timeseries/month/QBO/",
           "NOAA PSL public time series. Credit data provider and index methodology.",
           "Pin 1955 to 2024 annual rows. Reshape the 12 monthly columns to one record per month.")
    series = list(monthly("qbo"))
    assert len(series) == 840 and min(v for _, _, v in series) > -999
    t = Table("qbo", "ym wind", ((y*100+m, v) for y, m, v in series))
    starts = [j for j in range(1, len(t.data)-2)
              if t.data[j-1].wind < 0 and all(x.wind >= 0 for x in t.data[j:j+3])]
    intervals = [(b-a, a) for a, b in pairwise(starts)]
    lo = min(intervals)[1]
    hi = min(intervals, key=lambda p: (-p[0], p[1]))[1]
    t.add(dict(cycles=len(intervals), shortest=min(intervals)[0], longest=max(intervals)[0],
               shortStart=t.data[lo].ym, longStart=t.data[hi].ym,
               usual=mean(24 <= n <= 32 for n, _ in intervals)),
          """with w as (select ym,wind,lag(wind) over v prev,lead(wind) over v u,
             lead(wind,2) over v a,row_number() over v j from t window v as (order by ym)),
             s as (select ym,lead(j) over(order by ym)-j d from w
             where prev<0 and min(wind,u,a)>=0)
             select count(d),min(d),max(d),
             (select ym from s where d is not null order by d,ym limit 1),
             (select ym from s order by d desc,ym limit 1),avg(d between 24 and 32) from s""",
          "ym 为 YYYYMM，逐月无缺口，wind 为赤道30 hPa 纬向平均风速（m/s，向东为正）。"
          "前月负且本月起连续三个月非负时，把本月标为一次西风起点。仅用相邻起点之间的完整周期，"
          "报周期数 cycles、最短与最长月数 shortest、longest，及对应起点年月 shortStart、longStart（并列取最早）。"
          "报24至32月周期占比 usual。若占比≥0.8 则采用此区间作初筛。能否实时用本月数据宣告起点？如何解释异常长度？",
          "比较区间占比与门槛，结合长短极值说明固定周期假说的局限。",
          "三月持续要求必须等到后两个月，区分回溯标记与实时宣告，解释端点截断。",
          "解释短时反转或平流层受扰可能插入或漏掉起点，单气压面无法确认整层周期改变。",
          "独立多高度探空跟踪风带下传并比较判据，说明何种观测会否定异常周期解释。")

    t = Table("qbo", "year month wind", series)
    all_obs = [r.wind for r in t.data]
    cutoff = next(i for i, r in enumerate(t.data) if r.year == 2000)

    def mse(h, indices):
        return mean((all_obs[k]-all_obs[k-h])**2 for k in indices)

    best = min(range(22, 35), key=lambda h: (mse(h, range(34, cutoff)), h))
    test = range(cutoff, len(t.data))
    t.add(dict(lag=best, train=math.sqrt(mse(best, range(34, cutoff))), held=math.sqrt(mse(best, test)),
               calendar=math.sqrt(mse(24, test)), baseline=math.sqrt(mse(12, test)),
               wins=mean(abs(all_obs[k]-all_obs[k-best]) < abs(all_obs[k]-all_obs[k-24]) for k in test)),
          """with recursive l(h) as (values(12) union all select h+1 from l where h<34),
             w as (select *,12*(year-1955)+month j from t),
             err as (select a.year,a.j,l.h,pow(a.wind-b.wind,2) e from w a,l join w b on b.j=a.j-l.h
                     where a.j>34 and (l.h=12 or l.h>=22)),
             z as (select h,sqrt(avg(e)) r from err where year<2000 and h>=22 group by h order by r,h limit 1)
             select z.h,z.r,sqrt(avg(a.e)),sqrt(avg(b.e)),sqrt(avg(c.e)),avg(a.e<b.e)
             from z join err a on a.h=z.h join err b on b.j=a.j and b.h=24
             join err c on c.j=a.j and c.h=12 where a.year>=2000""",
          "赤道30 hPa月风 wind（m/s）。对目标月预测值取前 h 个月实测值。训练目标为整表第35月起至1999年底，"
          "按时间连续排列。选22至34的整数 h 使训练 RMSE 最小，并列取小。2000年起作检验，逐月允许使用此前实测风。"
          "报所选 lag、训练 RMSE train、其检验 RMSE held、固定24和12月滞后的检验 RMSE calendar、baseline，"
          "以及所选法检验绝对误差严格小于24月法的月份占比 wins。检验 RMSE 至少比24月法低10%才替换。"
          "分析周期漂移、预报起报时间及如何避免高估收益。",
          "用 held 和 calendar 的相对改进作决定，并结合 wins 或 baseline 说明指标差异。",
          "说明准两年周期并不锁定于日历，周期漂移积累相位差会限制固定滞后。",
          "检验是滚动使用既往观测，不能等同一次性远期全程预报；不同 h 的信息提前量需公平对齐。",
          "在新周期按相同提前量、冻结选参做成对回测，按周期处理依赖并说明何时改变选择。")

    t = Table("qbo", "step month wind", ((i, m, v) for i, (_, m, v) in enumerate(series, 1)))
    changes = [(b.month, b.wind-a.wind) for a, b in pairwise(t.data)]
    bymonth = grouped(changes, lambda r: r[0])
    rates = {m: mean(abs(x) for _, x in rows) for m, rows in bymonth.items()}
    fast = min(rates, key=lambda m: (-rates[m], m))
    slow = min(rates, key=lambda m: (rates[m], m))
    extreme = max(abs(x) for _, x in bymonth[fast])
    capped = mean(min(extreme/2, abs(v)) for _, v in bymonth[fast])
    t.add(dict(fast=fast, high=rates[fast], slow=slow, low=rates[slow], capped=capped,
               signed=mean(x for _, x in bymonth[fast])),
          """with w as (select month m,wind-lag(wind) over(order by step) d from t),
             z as (select m,avg(abs(d)) x,max(abs(d))/2. lim,avg(d) y from w group by m),
             a as (select * from z order by x desc,m limit 1),b as (select * from z order by x,m limit 1)
             select a.m,a.x,b.m,b.x,(select avg(min(abs(d),a.lim)) from w where w.m=a.m),a.y from a,b""",
          "step 为连续月序，month 为公历月，wind 为30 hPa赤道月风（m/s）。逐月作本月减上月，首月无前驱剔除，跨年不断。"
          "按终点公历月求平均绝对变化。报最大和最小月份 fast、slow 及对应均值 high、low（并列取小月）。"
          "对 fast 内各绝对变化截顶到该月最大绝对变化的一半，报新均值 capped，另报原始有符号变化均值 signed。"
          "若 capped 仍大于 low×1.3 才为该月安排加密观测。能否由此认定存在稳定的季节驱动？",
          "按截顶后门槛作判断，指出仅对入选月份截顶是一种不对称压力测试。",
          "区分变化幅度和有向加速，解释 signed 可能因正负抵消而小。",
          "准两年位相与日历月采样不均或择极值偏差可产生表观季节性，不能确认稳定驱动。",
          "在独立完整周期按位相匹配并固定候选月份比较变化幅度，说明何时撤销加密。")

    t = Table("qbo", "ym wind", ((100*y+m, v) for y, m, v in series if 1979 <= y <= 2024))
    valid = [(p, q) for p, q in pairwise(t.data) if p.wind != 0 and q.wind != 0]
    units = [x for x in valid if abs(x[0].wind) >= 10]
    near = [x for x in valid if abs(x[0].wind) < 10]
    switched = lambda pq: pq[0].wind*pq[1].wind < 0
    events = sum(map(switched, valid))
    t.add(dict(transitions=len(valid), flips=events, highRisk=mean(map(switched, units)),
               lowRisk=mean(map(switched, near)), recall=sum(map(switched, near))/events,
               alert=mean(abs(p.wind) < 10 for p, q in valid)),
          """with w as (select wind a,lead(wind) over(order by ym) b from t),
             p as (select a*b<0 f,abs(a)<10 z from w where a*b!=0)
             select count(*),sum(f),avg(f) filter(where not z),avg(f) filter(where z),
             1.*sum(f*z)/sum(f),avg(z) from p""",
          "1979年以来逐月赤道30 hPa风 wind，ym 为年月。相邻月对中任一风速为0则删该对，不能跨过该月补配。"
          "起月 |wind|<10 m/s 则预警次月符号反转。报有效对数 transitions、反转数 flips，"
          "高幅组（起月绝对值≥10）和低幅组的反转率 highRisk、lowRisk，所有反转中被预警比例 recall 和全部有效对中预警比例 alert。"
          "覆盖≥0.9且预警比例≤0.4才试用。解释高召回能否证明预警有独立的动力学信息。",
          "区分召回、触发频率和触发后反转概率，按双阈值判定。",
          "连续风场经过零点时小振幅本就容易跨零，近零测量误差也可产生假反转。",
          "相邻对共享月份且同一振荡中反转相关，高召回不能证明超越简单平滑或持续性基线。",
          "新周期前瞻比较预警与匹配触发量的趋势基线，独立测风确认持续反转并说明否定条件。")


def sea_ice():
    source("piomas", "piomas", "海冰物理", "PIOMAS v2.1 Arctic ice volume",
           "Polar Science Center, University of Washington",
           "https://psc.apl.uw.edu/research/projects/arctic-sea-ice-volume-anomaly/data/",
           "Public data archive. Cite Schweiger et al. (2011) and Zhang and Rothrock (2003). "
           "No redistribution license assumed.",
           "Keep 1979 to 2024 monthly modeled volumes in thousand cubic kilometers. "
           "Reshape or select calendar months. This is a reanalysis, not direct volume observations.")
    series = list(monthly("piomas"))
    assert len(series) == 46 * 12 and min(v for _, _, v in series) > 0
    t = Table("piomas", "year month volume", series)
    groups = grouped(t.data, lambda p: p.year)
    byyear = {y: [p.volume for p in g] for y, g in groups.items()}
    spring = [a[3] for a in byyear.values()]
    autumn = [a[8] for a in byyear.values()]
    years = list(byyear)
    loss = [x-y for x, y in zip(spring, autumn)]
    ratio = [d/x for d, x in zip(loss, spring)]
    t.add(dict(april=10*slope(years, spring), september=10*slope(years, autumn),
               net=10*slope(years, loss), fraction=10*slope(years, ratio),
               typical=mean(ratio), pooled=sum(loss)/sum(spring)),
          """with v as (select year-avg(year) over() x,a,s,a-s d,(a-s)*1./a r
             from (select year,max(volume) filter(where month=4) a,max(volume) filter(where month=9) s
                   from t group by year))
             select 10.*sum(x*a)/sum(x*x),10.*sum(x*s)/sum(x*x),10.*sum(x*d)/sum(x*x),
                    10.*sum(x*r)/sum(x*x),avg(r),sum(d)/sum(a) from v""",
          "PIOMAS 北极海冰体积再分析，单位千立方千米。年内净损失 D=4月值 A−9月值 S，损失率 R=D/A。"
          "对年份做带截距一元 OLS，报 A、S、D、R 的每十年斜率 april、september、net、fraction，"
          "另报各年 R 的均值 typical 和总 D 除以总 A 的 pooled。若 fraction≥0.03 且 net≥0.5 则升级消融研究。"
          "核对斜率恒等式，并解释两个损失率汇总的权重差异及是否足以认定融化能量输入增强。",
          "用 april−september 核对 net，按两道门槛共同决定。",
          "pooled 对起始体积加权，典型年份和典型单位起始冰体的解释不同，分母变小也会抬升损失率。",
          "净体积变化混合热力生消和动力输送，再分析同化也影响表观收支，不能直接归为融化能量增强。",
          "独立厚度或体积变化配合边界通量和能量观测闭合收支，说明什么结果否定热力解释。")

    t = Table("piomas", "year march september", ((y, v[2], v[8]) for y, v in byyear.items()))
    s = [p.september for p in t.data[:-1]]
    m = [p.march for p in t.data[1:]]
    g = [b-a for a, b in zip(s, m)]
    ds, dg = ([b-a for a, b in pairwise(arr)] for arr in (s, g))
    t.add(dict(pairs=len(s), response=slope(s, g), memory=slope(s, m),
               changes=slope(ds, dg), meanGain=mean(g),
               reversal=mean(a*b < 0 for a, b in zip(ds, dg))),
          """with w as (select september s,lead(march) over(order by year) m,year from t),
             v as (select s,m-s g,m,s-lag(s) over z x,m-s-lag(m-s) over z y from w where m is not null
                   window z as (order by year))
             select count(*),(avg(s*g)-avg(s)*avg(g))/(avg(s*s)-avg(s)*avg(s)),
                    (avg(s*m)-avg(s)*avg(m))/(avg(s*s)-avg(s)*avg(s)),
                    (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)),avg(g),avg(x*y<0) from v""",
          "PIOMAS 再分析海冰体积（千立方千米）。将本年9月 S 配次年3月 M，弃无后续的 S；增量 G=M−S。"
          "报完整对数 pairs、G 对 S 和 M 对 S 的带截距 OLS 斜率 response、memory、G 的均值 meanGain。"
          "再按配对起年对 G 和 S 分别作后年减前年的一阶差分，报差分 G 对差分 S 的带截距斜率 changes 及二者严格异号比例 reversal。"
          "若两条增量斜率均小于−0.3 才把强补偿列为优先假说。推导原斜率关系，解释共享测量误差及差分的限度。",
          "结合两条增量斜率判断并用回归线性说明 response=memory−1。",
          "S 的独立观测噪声也以负号进入 G，能人为制造负协变，即使没有生长补偿。",
          "差分削弱共同慢趋势却保留共享端点，可能放大短期噪声或引入序列依赖，不能识别维持机制。",
          "独立测量初态与增量，匹配冷量和输送后复验补偿斜率，说明何种结果推翻假说。")

    t = Table("piomas", "ym ice", ((100*y+m, v) for y, m, v in series if m >= 4))
    seasons = []
    for y, obs in grouped(t.data, lambda p: p.ym//100).items():
        below = [i for i, v in enumerate(obs) if v.ice < 10]
        if not below:
            continue
        a, b = below[0], below[-1]
        assert below == list(range(a, b+1)) and a > 0 and b < len(obs)-1
        start = a + 4 - (10-obs[a].ice)/(obs[a-1].ice-obs[a].ice)
        end = b + 4 + (10-obs[b].ice)/(obs[b+1].ice-obs[b].ice)
        seasons.append((y, start, end, end-start, len(below)))
    long = max(seasons, key=lambda p: (p[3], -p[0]))
    t.add(dict(active=len(seasons), peak=long[0], first=long[1], last=long[2], width=long[3],
               bias=mean(n-d for _, _, _, d, n in seasons),
               extended=sum(d >= 4 for _, _, _, d, _ in seasons)),
          """with d as (select ym/100 y,ym%100 m,ice-10 v,lead(ice-10) over(partition by ym/100 order by ym) b from t),
             w as (select y,max(m+v/(v-b)) filter(where v>=0 and b<0) s,
                   max(m+v/(v-b)) filter(where v<0 and b>=0) e,sum(v<0) n from d
                   group by y having sum(v<0)>0),
             z as (select *,e-s k from w),p as (select * from z order by k desc,y limit 1)
             select count(*),p.y,p.s,p.e,p.k,avg(z.n-z.k),sum(z.k>=4) from p,z""",
          "PIOMAS 每年4至12月北极海冰体积 ice（千立方千米），ym 为年月。以公历月号为横轴，年内相邻点间线性插值。"
          "若当年存在低于10的观测则为活跃年。求各活跃年从首次下穿10至末次上穿10的月号差。报活跃年数 active、"
          "时长最大年份 peak（并列取早）、当年两穿越点的小数月号 first、last 及持续月数 width。"
          "限活跃年报低于10的实测月数减插值时长的平均 bias，及插值时长≥4的年份数 extended。"
          "若至少半数活跃年达4个月则延长监测。讨论平均偏差小能否证明逐年日期可靠。",
          "按活跃年而非全部年份计算达标比例并判断，明确两次穿越界定的是阈值窗口。",
          "离散计数两端的取整误差可相互抵消，也可跨年抵消，小平均偏差不保证单年准确。",
          "体积是月均再分析量，线性过渡约束不了月内曲率或多次穿越，月号也不是精确日数。",
          "固定阈值用独立高频体积重建核验两端和逐年分类，说明哪些误差会改变监测安排。")


    t = Table("piomas", "year month volume", ((y, m, v) for y, m, v in series if 7 <= m <= 9))
    summer = {y: mean(v.volume for v in g) for y, g in grouped(t.data, lambda p: p.year).items()}
    year = list(summer)

    def trend(y):
        seq = list(range(y, y+8))
        return slope(seq, [summer[x] for x in seq])

    candidates = range(min(year), max(year)-14)
    early = min(candidates, key=lambda y: (trend(y), y))
    all_trend = slope(year, list(summer.values()))
    ref = mean(summer[y] for y in range(early, early+8))
    t.add(dict(start=early, steep=trend(early), next=trend(early+8), overall=all_trend,
               shift=mean(summer[y] for y in range(early+8, early+16))-ref,
               positive=mean(trend(y+8)>0 for y in candidates if trend(y)<0)),
          """with a as (select year y,avg(volume) v from t group by year),
             s as (select x.y,avg(b.v) m,sum((b.y-x.y-3.5)*b.v)/42. k from a x join a b
                   on b.y between x.y and x.y+7 group by x.y having count(*)=8),
             w as (select s.y,s.k,b.k following_k,b.m-s.m d from s join s b on b.y=s.y+8),
             p as (select * from w order by k,y limit 1),
             z as (select y-avg(y) over() x,v from a)
             select p.y,p.k,p.following_k,(select sum(v*x)/sum(x*x) from z),p.d,
                    (select avg(following_k>0) from w where k<0) from p""",
          "PIOMAS 再分析北极海冰体积（千立方千米）。先求逐年7至9月平均。枚举所有连续16年窗口，各分前后两个八年。"
          "每段用年份作自变量做带截距 OLS。选前八年斜率最小的窗口，报起年 start（并列取早）、前后段斜率 steep、next、"
          "两段年均值之差 shift（后减前），另报全时段斜率 overall，斜率均按每年。全部前段斜率负的窗口中后段斜率正者占比 positive。"
          "若所选后段斜率为正且均值不低于前段才宣称恢复。评估这条规则和窗口占比的证据力。",
          "同时比较后段斜率、水平差和长期趋势，明确按恢复规则是否通过。",
          "挑最陡前段会产生选择偏差和均值回归，后段比前段缓不代表物理状态恢复。",
          "各16年窗口高度重叠，positive 是条件样本频率，不能直接视作独立重复或未来反转概率。",
          "预定恢复的水平和斜率阈值，用后续独立时段或独立厚度资料验证，说明推翻恢复判断的观测。")


def temperature():
    source("gistemp", "glb3 nh3 sh3", "气候观测", "GISTEMP v3 archived Land-Ocean Temperature Index",
           "GISS Surface Temperature Analysis Team, NASA GISS", "https://data.giss.nasa.gov/gistemp/index_v3.html",
           "NASA public research archive. Cite GISTEMP Team (v3, accessed 2026-12-27) and Hansen et al. (2010).",
           "Align monthly global and hemispheric anomalies relative to 1951 to 1980. "
           "Restrict to complete calendar years 1880 to 2018. Keep the published precision as 0.01 C units.")

    def read_region(name):
        return {(int(y), m): round(float(x)*100)
                for y, *r in csv.reader(raw(name)[2:]) if int(y) <= 2018
                for m, x in enumerate(r[:12], 1)}

    world, north, south = map(read_region, ("glb3", "nh3", "sh3"))
    assert len(world) == 139*12 and world.keys() == north.keys() == south.keys()
    t = Table("gistemp", "year month nh sh",
              ((y, m, north[y, m], south[y, m]) for y, m in world if y >= 1950))
    diff = {y: sum(v.nh-v.sh for v in g) for y, g in grouped(t.data, lambda p: p.year).items()}
    bypair = {(a, b): (diff[b]-diff[a])/((b-a)*120) for a, b in combinations(diff, 2)}
    long = [v for (a, b), v in bypair.items() if b-a >= 30]
    short = [v for (a, b), v in bypair.items() if b-a < 10]
    t.add(dict(ols=slope(list(diff), list(diff.values()))/120, robust=median(bypair.values()),
               distant=median(long), near=median(short), positive=mean(x>0 for x in long),
               trimmed=median(x for (a, b), x in bypair.items() if b<=2008)),
          """with a as (select year y,sum(nh-sh) d from t group by year),
             x as (select y-avg(y) over() u,d from a),
             p as (select (b.d-a.d)/(120.*(b.y-a.y)) r,b.y-a.y k,b.y z from a join a b on b.y>a.y),
             v as (select 1 g,r from p union all select 2,r from p where k>=30
                   union all select 3,r from p where k<10 union all select 4,r from p where z<=2008),
             m as (select g,r,row_number() over(partition by g order by r) i,count(*) over(partition by g) n from v)
             select (select sum(u*d)/(120.*sum(u*u)) from x),avg(r) filter(where g=1),
                    avg(r) filter(where g=2),avg(r) filter(where g=3),(select avg(r>0) from p where k>=30),
                    avg(r) filter(where g=4) from m where 2*i between n and n+2""",
          "GISTEMP v3 北南半球月温度距平 nh、sh，单位0.01°C。用每年全部12个月的等权平均构造年差 D=北减南。"
          "以下斜率统一为°C/十年。报 D 对年份带截距斜率 ols 及全部不同年无序对的两点斜率中位数 robust。"
          "另限年距≥30和<10，分别报中位数 distant、near，长距对中斜率严格为正的比例 positive。"
          "去掉最后10年再报剩余全部对中位数 trimmed（偶数取中间两数平均）。若 robust、distant、trimmed 均>0.01 才判北方相对增温稳健。"
          "评估年距选择和独立性，能否仅凭此归因于陆海比例？",
          "以三项门槛合判，并结合近距、长距或总体斜率说明时间尺度敏感性。",
          "短距差分易受年际噪声影响，长距对更代表跨期差别也更依赖早晚端点。",
          "复用同年造成对间依赖，正斜率比例不能当独立显著性，半球差还受覆盖或强迫差异混杂。",
          "独立覆盖一致的陆海分层资料做权重匹配，指出怎样的层内差异或匹配后结果会改变陆海构成解释。")

    t = Table("gistemp", "ym anomaly", ((y*100+m, v) for (y, m), v in world.items()))
    annual = {y: sum(v.anomaly for v in g) for y, g in grouped(t.data, lambda p: p.ym//100).items()}
    base = sum(v for y, v in annual.items() if y <= 1909)

    def dates(ref):
        hot = min(y for y, v in annual.items() if 30*v-ref >= 21600)
        rolling = [y for y in annual if y >= 1889 and
                   3*sum(annual[j] for j in range(y-9, y+1))-ref >= 21600]
        steady = min(y for y in rolling if y+4 in rolling and all(k in rolling for k in range(y+1, y+4)))
        return hot, steady

    orig, early = dates(0), dates(base)
    t.add(dict(offset=base/36000, annualOld=orig[0], stableOld=orig[1],
               annualNew=early[0], stableNew=early[1], declared=early[1]+4),
          """with a as (select ym/100 y,sum(anomaly) t from t group by y),
             m as (select y,t,sum(t) over(order by y rows 9 preceding) w from a),
             z as (select sum(t) b from a where y<=1909),
             s as (select *,min(w) over(order by y rows between current row and 4 following) lo from m,z)
             select b/36000.,min(y) filter(where t>=720),min(y) filter(where y between 1889 and 2014 and lo>=7200),
                    min(y) filter(where 30*t-b>=21600),min(y) filter(where y between 1889 and 2014 and 3*lo-b>=21600),
                    min(y+4) filter(where y between 1889 and 2014 and 3*lo-b>=21600) from s""",
          "GISTEMP v3 全球月距平 anomaly（0.01°C，相对1951至1980），ym 为年月。先求各年12个月均值。"
          "报1880至1909的年值均值 offset（°C），从所有年值减它得到新序列。旧和新各用自身的+0.6°C门槛（含等号）。"
          "报年值首次达标年 annualOld、annualNew。以当年为末年的完整十年滑动平均若连续5个末年达标则为稳定组，"
          "报首组的第一末年 stableOld、stableNew，及新序列实时确认首组所需的最早年份 declared。"
          "稳定起点若相差至少10年要标注基线敏感。说明日期与真实变化速率的关系、滑窗的证据力度。",
          "用稳定起点差判断基线敏感，并区别首次单年、首次稳定起点与可宣布的年份。",
          "减常数不改变变化速率或年际差，固定数值门槛却指向不同实际温度，不能视为增温加速。",
          "相邻十年窗复用九年，连续达标不是独立五次证据，早期基线覆盖误差还会共同平移全序列。",
          "独立资料按相同实际门槛重算并检验基线与窗口敏感性，说明何种结果推翻时间判断。")


    t = Table("gistemp", "year month nh sh",
              ((y, m, north[y, m], south[y, m]) for y, m in world if m in (1, 2, 6, 7, 8, 12)))
    seasons = grouped(t.data, lambda p: p.year + (p.month == 12))
    contrasts = {}
    for y, g in seasons.items():
        if len(g) != 6:
            continue
        n = sum((1 if v.month in (12, 1, 2) else -1)*v.nh for v in g)
        s = sum((-1 if v.month in (12, 1, 2) else 1)*v.sh for v in g)
        contrasts[y] = (n, s)

    def change(i):
        return (mean(contrasts[y][i] for y in range(1989, 2019))
                - mean(contrasts[y][i] for y in range(1959, 1989)))/300

    spread = [contrasts[y][0]-contrasts[y][1] for y in range(1989, 2019)]
    t.add(dict(north=change(0), south=change(1), interaction=change(0)-change(1),
               calendar=change(0)+change(1), above=mean(d>0 for d in spread),
               central=median(spread)/300),
          """with a as (select year+(month=12) y,
                   sum(case when month in (6,7,8) then -nh else nh end) n,sum(case when month in (6,7,8) then sh else -sh end) s
                   from t group by y having count(*)=6),
             b as (select (n-s) d,row_number() over(order by n-s) i from a where y>=1989),
             c as (select sum(n*(case when y>=1989 then 1 else -1 end))/9000. x,sum(s*(case when y>=1989 then 1 else -1 end))/9000. z
                   from a where y between 1959 and 2018)
             select x,z,x-z,x+z,(select avg(d>0) from b),(select avg(d)/300. from b where i in (15,16)) from c""",
          "GISTEMP v3 月距平 nh、sh（北、南，0.01°C）。季年 y 的 DJF 取上年12月和当年1、2月，JJA 取当年6至8月，各取三个月的等权平均。"
          "各半球定义 C 为当地冬季距平减夏季距平。报1989至2018相对1959至1988的 C 均值变化 north、south，"
          "及两个变化之差 interaction（北减南）。若两半球均误用 DJF−JJA，报此时的变化之差 calendar。"
          "晚期30年内逐年作正确的 C 北减南，报严格为正比例 above 及中位数 central（中间两数均值）。"
          "除比例均用°C。若 interaction>0.05 才优先跟踪北方相对冬季放大。解释季节配对与能否推出绝对季节温差。",
          "按变化的交互差作决定，区分晚期截面中心或符号比例与跨期变化。",
          "南方冬季为 JJA，故误用同公历季节会翻转南方项符号，使差变成两项相加。",
          "各月都是距平，未知气候态不能还原绝对冬夏温差，空间平均也不能直接定位反馈区域。",
          "用独立覆盖一致的分区资料，按当地季节复核差异和不确定性，说明何种结果会改变优先级。")

    t = Table("gistemp", "ym globalMean nh sh",
              ((100*y+m, world[y, m], north[y, m], south[y, m]) for y, m in world))
    err = {p.ym: 2*p.globalMean-p.nh-p.sh for p in t.data}
    peak = min(err, key=lambda y: (-abs(err[y]), y))
    invalid = [y for y, e in err.items() if abs(e)>2]
    t.add(dict(bound=0.01, failures=len(invalid), early=mean(y<195001 for y in invalid),
               largest=peak, signed=err[peak]/200, bias=mean(err.values())/200,
               rms=math.sqrt(mean(v*v for v in err.values()))/200),
          """with a as (select ym,(globalMean-(nh+sh)/2.)/100 r from t),
             s as (select ym,r from a order by abs(r) desc,ym limit 1)
             select (0.5+0.5*(0.5+0.5))/100,sum(abs(a.r)>0.01),
                    avg(a.ym<195001) filter(where abs(a.r)>0.01),s.ym,s.r,avg(a.r),sqrt(avg(a.r*a.r)) from a,s""",
          "GISTEMP v3 同月全球 globalMean、北 nh、南 sh 距平，均以0.01°C为单位。ym 为年月。检验未舍入的全球值等于两半球算术平均的假说。"
          "假设三列各自独立舍入至最近刻度，允许恰好半格的误差取任一方向。令残差为全球减半球平均，"
          "推导仅由舍入允许的绝对上界 bound。报严格超界月数 failures、超界中1950年前的比例 early。"
          "全表绝对残差最大的年月 largest（并列取早）、该月有号残差 signed、全表平均残差 bias 和残差均方根 rms。"
          "温度量均用°C。若超界比例>0.01则追查聚合方法。说明假说是否相容以及能否定位错误列。",
          "按三项半格误差的最坏组合推界，严格超界即可排除所设联合假说，另按超界率决定追查。",
          "区分偏差和均方根，正负相抵会掩盖逐月不一致，不能用平均接近零证实逐月相等。",
          "掩膜、空间权重或基准处理的差异都可能破坏简单平均，超界本身不能定位错误列或证明造假。",
          "取得未舍入格点和权重，统一覆盖与基准重算并逐月比较，说明何种差异消失或保留将改变解释。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Require all source files in build/stride/nature/raw")
    fetch(parser.parse_args().offline)
    for generate in (solar, seismic, clusters, radiocarbon, gisp, winds, sea_ice, temperature):
        generate()
    counts = Counter(r["sourceId"] for r in CASES)
    if (len(CASES) != 35 or len(counts) != len(PROVENANCE) or len(counts) < 8 or max(counts.values()) > 5
            or any(len(set(r[key] for r in CASES)) != len(CASES) for key in ("id", "sha256", "questionSha256"))):
        raise ValueError("Incomplete or duplicated tasks")
    for name, data in (("manifest", CASES), ("provenance", list(PROVENANCE.values()))):
        write(name + ".json", (json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode())
    print(json.dumps(dict(tasks=len(CASES), sources=len(counts), rows=sum(c["rows"] for c in CASES),
                          verified=sum(len(c["expected"]) for c in CASES))))


if __name__ == "__main__":
    main()
