"""Reconstruct 35 natural science tasks and check every reference with independent SQL."""

import argparse
import csv
import hashlib
import io
import json
import math
import sqlite3
import struct
import subprocess
import tarfile
from calendar import monthrange
from collections import Counter, defaultdict, namedtuple
from contextlib import closing
from datetime import date
from itertools import groupby, pairwise
from pathlib import Path
from statistics import fmean as mean
from tempfile import TemporaryDirectory


OUT = Path(__file__).resolve().parents[3] / "build/horizon/nature"
RAW = OUT / "raw"
URL = {
    "ndk": "https://www.ldeo.columbia.edu/~gcmt/projects/CMT/catalog/jan76_dec20.ndk",
    "ny": "https://www.ncei.noaa.gov/pub/data/ghcn/daily/all/USW00094728.dly",
    "sf": "https://www.ncei.noaa.gov/pub/data/ghcn/daily/all/USW00023234.dly",
    "meteor": "https://raw.githubusercontent.com/rfordatascience/tidytuesday/master/data/2019/2019-06-11/meteorites.csv",
    "vulc": "https://raw.githubusercontent.com/rfordatascience/tidytuesday/master/data/2020/2020-05-12/eruptions.csv",
    "volcano": "https://raw.githubusercontent.com/rfordatascience/tidytuesday/master/data/2020/2020-05-12/volcano.csv",
    "psr": "https://www.atnf.csiro.au/research/pulsar/psrcat/downloads/psrcat_pkg.tar.gz",
    "rr": "https://raw.githubusercontent.com/astroML/astroML-data/main/datasets/RRLyrae.fit",
    "ewp": "https://www.metoffice.gov.uk/hadobs/hadukp/data/monthly/HadEWP_monthly_totals.txt",
    "igrf": "https://www.ngdc.noaa.gov/IAGA/vmod/coeffs/igrf14coeffs.txt",
}
PIN = {
    "ndk": "baed5ad29a69b57344c6025b27769b1012858aa6b5c807f984696d573c0f0eb4",
    "ny": "11381407dcda36e9cf88bdc903b82eca40acfda1fb35daa74ffdeeb719472e26",
    "sf": "b2358f88ddfa43c2a04ffc07278a9ff71c1e7db97c457afe8586a42ada75113b",
    "meteor": "dea9a2f630c660d0d9d53cfbcb49eecb376bfe756199013c007d8846a540856b",
    "vulc": "460d4f5afcd23465ff30a50973d04ffb63cc4cabb845cdf40db44bf27005db1f",
    "volcano": "3ab7c7b02f813d68512a360d1f2da23098409b564a70f0e84610db8fdad9f8f8",
    "psr": "bac32471fef3e60cfd734f1db85503a9bd0a565018cb98edff54475f87eb642f",
    "rr": "081d3b34e9e38d27cd22f42b0f52e08303db41810d475e41fed9643000e4818d",
    "ewp": "b6ff8ce7016d15fc0d7b8162c7635cbff6ddea463f2a4cc297edfb5f51e9e2f4",
    "igrf": "8f8d88403028fc4ee92c4f38d97b46e0a87e2cfc496045b43c9e26c1d6b0903c",
}
PROVENANCE = {}
CASES = []


def sha(data):
    return hashlib.sha256(data).hexdigest()


def observed(name, blob):
    # Freeze complete windows of live feeds, excluding unrelated additions.
    if name in ("ny", "sf"):
        rows = [
            r
            for r in blob.splitlines()
            if b"1870" <= r[11:15] <= b"1990" and r[17:21] in (b"TMAX", b"TMIN", b"PRCP", b"SNOW")
        ]
        return b"\n".join(rows) + b"\n"
    if name == "ewp":
        rows = [r for r in blob.splitlines() if b"1766" <= r.strip()[:4] <= b"2024"]
        return b"\n".join(rows) + b"\n"
    if name == "psr":
        with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as archive:
            member = archive.getmember("psrcat_tar/psrcat.db")
            if not member.isfile() or member.size > 16_000_000:
                raise ValueError("Bad database member")
            return archive.extractfile(member).read()
    return blob


def payload(name, blob):
    blob = observed(name, blob)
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
                subprocess.run(
                    [
                        "curl",
                        "-fsSL",
                        "--retry",
                        "2",
                        "--proto",
                        "=https",
                        "--max-time",
                        "90",
                        "--max-filesize",
                        "30000000",
                        "-o",
                        str(f),
                        url,
                    ],
                    check=True,
                )
                payload(name, f.read_bytes())
                f.rename(target)
        payload(name, target.read_bytes())


def raw(name):
    return payload(name, (RAW / name).read_bytes()).decode().splitlines()


def source(key, files, domain, title, creator, url, terms, transform):
    PROVENANCE[key] = dict(
        sourceId="horizon-nature-" + key,
        sourceName=title,
        domain="nature",
        discipline=domain,
        creator=creator,
        url=url,
        license=terms,
        transformations=transform,
        files=[
            dict(name=f, url=URL[f], sha256=sha((RAW / f).read_bytes()), inputsSha256=PIN[f]) for f in files.split()
        ],
    )


def grouped(seq, key):
    out = defaultdict(list)
    for x in seq:
        out[key(x)].append(x)
    return out


def slope(x, y):
    mx, my = mean(x), mean(y)
    return sum((a - mx) * (b - my) for a, b in zip(x, y, strict=True)) / sum((a - mx) ** 2 for a in x)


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
            for name, fn, n in (
                ("sqrt", math.sqrt, 1),
                ("pow", pow, 2),
                ("log10", math.log10, 1),
                ("floor", math.floor, 1),
                ("acos", math.acos, 1),
                ("pi", lambda: math.pi, 0),
            ):
                db.create_function(name, n, fn)
            db.execute("pragma temp_store=memory")
            db.execute("create table t (" + ",".join(f"{x} numeric" for x in self.fields) + ")")
            rows = csv.reader(io.StringIO(self.text))
            next(rows)
            db.executemany("insert into t values (" + ",".join("?" * len(self.fields)) + ")", rows)
            (result,) = db.execute(query).fetchall()
        for (k, x), y in zip(expected.items(), result, strict=True):
            if not (x == y if isinstance(x, int) else math.isclose(x, y, rel_tol=1e-10, abs_tol=1e-8)):
                raise ValueError((len(CASES) + 1, k, x, y))

    def add(self, expected, sql, task, *rubric):
        name = f"n{len(CASES) + 1:02d}"
        data = self.text.encode()
        question = (
            "分析附件全表，区间未标明开闭时含端点。未另说明的平均按所指对象等权，比例用小数。"
            "用表内精度判界，中间不舍入。"
            + task
            + "只返回一个 JSON 对象，数值键为 "
            + "、".join(expected)
            + "，字符串键为 diagnosis。计数和标识须精确，其他量绝对误差不超过 0.000001。"
            "在 diagnosis 中用中文结合数值作出判断，说明所问机制及推断边界，设计独立检验并指出什么结果会改变你的结论。"
        )
        if not (
            4 <= len(expected) <= 7
            and all(k in task for k in expected)
            and len(set(rubric)) == len(rubric) == 4
            and len(question) <= 1500
            and 0 < len(self.data) <= 500000
            and len(data) < 12 * 1024**2
            and csv.Sniffer().has_header(self.text[:8192])
        ):
            raise ValueError(name)
        self.verify(expected, sql)
        fields = {f: PROVENANCE[self.key][f] for f in ("domain", "sourceId", "sourceName", "url")}
        CASES.append(
            dict(
                id=name,
                **fields,
                csv=name + ".csv",
                rows=len(self.data),
                sha256=sha(data),
                question=question,
                questionSha256=sha(question.encode()),
                expected=expected,
                tolerance={k: 0 if isinstance(v, int) else 1e-6 for k, v in expected.items()},
                rubric=(*rubric[:3], rubric[3] + "接受同等判别力的检验。"),
            )
        )
        write(name + ".csv", data)


def write(name, blob):
    f = OUT / name
    if f.is_symlink():
        raise ValueError("Unsafe output")
    f.write_bytes(blob)


def moments():
    source(
        "gcmt",
        "ndk",
        "地震学",
        "Global CMT historical moment tensor solutions 1976–1999",
        "Global CMT Project",
        URL["ndk"],
        "Cite Global CMT, Dziewonski et al. (1981), Ekström et al. (2012)",
        "1976–1999 NDK, file order. Depth and half-duration in tenths. Components ×1000 before restoring exponent.",
    )
    rows = []
    lines = raw("ndk")
    for i in range(0, len(lines), 5):
        a, b, c, d, e = lines[i : i + 5]
        if int(a[5:9]) >= 2000:
            continue

        def ten(s):
            return round(float(s) * 10)

        tensor = d.split()
        h = e.split()
        assert b[69:74] == "BOXHD" and len(h) == 17 and len(tensor) == 13
        rr, tt, pp = (round(float(tensor[k]) * 1000) for k in (1, 3, 5))
        rows.append(
            (
                i // 5 + 1,
                ten(a[42:47]),
                ten(c[48:53]),
                int(c[59:63] == "FREE"),
                ten(b[75:]),
                int(tensor[0]),
                round(float(h[10]) * 1000),
                int(h[12]),
                int(h[13]),
                int(h[15]),
                int(h[16]),
                int(b[67]),
                rr,
                tt,
                pp,
            )
        )
    assert len(rows) == 16706

    t = Table("gcmt", "event ref10 cen10 free", (r[:4] for r in rows))

    def cross(r):
        return (r.ref10 >= 700) != (r.cen10 >= 700)

    t.add(
        dict(
            deeper=sum(r.ref10 < 700 <= r.cen10 for r in t.data),
            shallower=sum(r.cen10 < 700 <= r.ref10 for r in t.data),
            free_rate=mean(cross(r) for r in t.data if r.free),
            other_rate=mean(cross(r) for r in t.data if not r.free),
            far=sum(cross(r) and abs(r.ref10 - 700) >= 100 and abs(r.cen10 - 700) >= 100 for r in t.data),
        ),
        """with x as (select *, (ref10>=700)<>(cen10>=700) as changed from t)
          select sum(ref10<700 and cen10>=700),sum(cen10<700 and ref10>=700),
          avg(case when free then changed end),avg(case when not free then changed end),
          sum(changed and abs(ref10-700)>=100 and abs(cen10-700)>=100) from x""",
        "全球地震矩目录拟以矩心深度替换参考起震深度分层。ref10、cen10依次为这两种深度，单位0.1 km。"
        "深组定义为≥70 km。给出由浅转深数deeper、反向数shallower，矩心深度自由反演(free=1)和其余解各自的任向换组率free_rate、other_rate，"
        "两深度都距界线至少10 km的换组数far。换组能否都归因于临界舍入，能否据此判哪种反演约束更准？",
        "利用双向计数及远界换组检验单纯临界舍入说，净变化不能替代总换组量。",
        "区分起震点与矩释放中心，有限破裂或空间分布可产生实际差异。",
        "结合两组率说明约束选择与深度、资料质量可能混杂，换组率不等于定位误差。",
        "提出匹配深度和观测条件的独立深度相位或有限断层检验，并给出改用或保留分层口径的结果条件。",
    )

    t = Table("gcmt", "event cen10 expo mant", ((r[0], r[2], *r[5:7]) for r in rows))

    def moment(r):
        return r.mant * 10.0 ** (r.expo - 28)

    big = sorted(t.data, key=lambda r: (-moment(r), r.event))

    def share(seq):
        return sum(moment(r) for r in seq if r.cen10 >= 3000) / sum(map(moment, seq))

    t.add(
        dict(
            deep=sum(r.cen10 >= 3000 for r in big),
            frequency=mean(r.cen10 >= 3000 for r in big),
            release=share(big),
            top=sum(map(moment, big[:10])) / sum(map(moment, big)),
            trimmed=share(big[10:]),
        ),
        """with a as (select *,mant*pow(10,expo-28) as m from t),
          b as (select *,row_number() over(order by m desc,event) as k from a)
          select sum(cen10>=3000),avg(cen10>=3000),sum(m*(cen10>=3000))/sum(m),sum(m*(k<=10))/sum(m),
          sum(m*(cen10>=3000)*(k>10))/sum(m*(k>10)) from b""",
        "用全球矩张量目录检验深部事件的次数份额能否代表地震矩份额。cen10为矩心深度(0.1 km)，标量矩为mant×10^(expo−3) dyn·cm。"
        "深部取≥300 km，报深部个数deep、占总数比例frequency、占总矩比例release、全表最大十个事件占总矩比例top，"
        "再去除这十个后重算深部矩比例trimmed（同矩先去event小者）。据此评估量级极端值与小震漏检会怎样影响代理指标。",
        "区分两个分母，依据实算差异评价次数能否代理矩释放。",
        "联系前十权重及删除前后变化解释少数大事件的杠杆，区分敏感性分析与纠偏。",
        "小事件漏记对计数和矩的影响不同，深度间探测差异使偏向不一定单向。",
        "设定共同完备矩阈并按独立时段复核，给出何种跨窗稳定性或反转会改变代理判断。",
    )

    t = Table("gcmt", "event dip_a rake_a dip_b rake_b", ((r[0], *r[7:11]) for r in rows))

    def eligible(dip, rake):
        return dip <= 30 and 45 <= rake <= 135

    flags = [(eligible(r.dip_a, r.rake_a), eligible(r.dip_b, r.rake_b)) for r in t.data]
    t.add(
        dict(
            first=sum(a for a, b in flags),
            second=sum(b for a, b in flags),
            certain=sum(a and b for a, b in flags),
            possible=sum(a or b for a, b in flags),
            random_rate=mean((a + b) / 2 for a, b in flags),
        ),
        """with x as (select dip_a<=30 and rake_a between 45 and 135 as a,
          dip_b<=30 and rake_b between 45 and 135 as b from t)
          select sum(a),sum(b),sum(a and b),sum(a or b),avg(a+b)/2 from x""",
        "每个地震的最佳双力偶有两候选节面a、b，dip倾角与rake滑动角均为度。定义低角逆冲候选为dip≤30且45≤rake≤135。"
        "分别只取a或b时入选事件数first、second；假定实际破裂面必居其一，求符合定义的事件数下界certain、上界possible，"
        "及各事件随机等概率取一面时入选比例的期望random_rate。是否可以用首面或随机期望估计真实比例？",
        "用首、次面计数检查排序敏感性，不能把两个面当两场地震。",
        "由两面都满足和至少一面满足解释事件级识别区间，指出双力偶节面歧义。",
        "随机期望需要等概率假设，目录排序或物理先验可能不满足，不是已识别真实比例。",
        "用独立余震排列、地表破裂或地质构造判面，在代表性样本上说明怎样的符合率会改变取面策略。",
    )

    t = Table("gcmt", "event half10 expo mant", ((r[0], *r[4:7]) for r in rows if r[4] > 0))
    x = [math.log10(moment(r)) for r in t.data]
    y = [math.log10(r.half10 / 10) for r in t.data]
    b = slope(x, y)
    z = [yi - xi / 3 for xi, yi in zip(x, y)]
    center = mean(z)
    t.add(
        dict(
            beta=b,
            intercept=mean(y) - b * mean(x),
            cube_mean=mean(z),
            rms=math.sqrt(mean((v - center) ** 2 for v in z)),
            off=sum(abs(v - center) > math.log10(2) for v in z),
        ),
        """with a as (select log10(mant)+expo-28 as x,log10(half10/10.0) as y from t),
          b as (select x,y,y-x/3 as z from a), c as (select avg(x) as u,avg(y) as v,avg(z) as w from b),
          d as (select sum((x-u)*(y-v))/sum((x-u)*(x-u)) as slope from b,c)
          select slope,v-slope*u,w,sqrt(avg((z-w)*(z-w))),sum(abs(z-w)>log10(2)) from b,c,d""",
        "限正半持续时间，目录给出箱形源时间函数的半持续时间half10(0.1秒)及矩mant×10^(expo−3) dyn·cm。"
        "x=log10(矩/10^25 dyn·cm)，y=log10(半持续时间秒数)。给出含截距最小二乘斜率beta、截距intercept。"
        "固定斜率1/3后报最优截距cube_mean、纵残差均方根rms（分母为事件数）、实际时间与该固定斜率模型预测之比严格超出[0.5,2]的个数off。"
        "这些目录参数足以独立验证物理标度吗？",
        "对照自由斜率和1/3，结合残差及偏离数评价固定标度的适用程度。",
        "说明对数偏差对应倍数，离散时间分辨率对短时事件相对影响更强。",
        "同一反演或预设的矩与时间关系可能制造关联，拟合接近不构成独立物理证据。",
        "用不施加该标度的波形持续时间或独立破裂反演并按矩分层，说明什么偏差会推翻标度。",
    )

    t = Table("gcmt", "event mode rr tt pp mant", ((r[0], *r[11:], r[6]) for r in rows))

    def tr(r):
        return abs(r.rr + r.tt + r.pp)

    def ratio(r):
        return tr(r) / r.mant

    t.add(
        dict(
            unconstrained=sum(r.mode == 0 for r in t.data),
            nonzero=sum(r.mode == 1 and tr(r) != 0 for r in t.data),
            outside=sum(r.mode == 1 and tr(r) > 1.5 for r in t.data),
            peak=max(ratio(r) for r in t.data if r.mode == 1),
            largest=max(t.data, key=lambda r: (ratio(r), -r.event)).event,
        ),
        """with a as (select *,abs(rr+tt+pp) as z from t), b as (select *,1.0*z/mant as f from a)
          select sum(mode=0),sum(mode=1 and z>0),sum(mode=1 and z>1.5),
          max(case when mode=1 then f end),(select event from b order by f desc,event limit 1) from b""",
        "矩张量对角元rr、tt、pp与标量矩mant在行内同尺度。mode=1规定迹为零，mode=0无此约束。"
        "若三个分量分别就近舍入至整数，每项最大误差0.5。报无约束行数unconstrained、受约束行中非零迹数nonzero、其中超出舍入解释上限的行数outside、"
        "受约束行的最大|迹|/mant值peak及全表该比值最大者的event编号largest（并列取小）。能否据非零迹断言存在体积源？",
        "由误差绝对和推得迹的界限1.5并据超界数判断舍入解释范围。",
        "区分有约束与无约束反演，不能按非零计数直接判定体积变化。",
        "说明归一化防止跨行尺度误判，单个极端比值也可能受反演误差或约束差异影响。",
        "回查全精度张量并对同一波形比较受限及全张量解，说明何种稳定性与独立拟合改善会支持体积项。",
    )


def ghcn():
    source(
        "ghcn",
        "ny sf",
        "气候观测",
        "GHCN Daily station observations 1870–1990, USW00094728 and USW00023234",
        "NOAA NCEI",
        "https://www.ncei.noaa.gov/pub/data/ghcn/daily/all/USW00094728.dly",
        "NOAA GHCN-Daily, cite Menne et al. and relevant stations",
        "Calendar days 1870–1990. Reject -9999, nonblank quality flags and presumed zero P. Preserve trace flag. "
        "New York throughout, San Francisco from 1946 in paired analyses. Complete observations per question.",
    )

    def station(name):
        out = defaultdict(dict)
        for line in raw(name):
            y, m, var = int(line[11:15]), int(line[15:17]), line[17:21]
            for i in range(monthrange(y, m)[1]):
                s = line[21 + 8 * i : 29 + 8 * i]
                if int(s[:5]) == -9999 or s[6] != " " or s[5] == "P":
                    continue
                row = out[date(y, m, i + 1)]
                row[var] = int(s[:5])
                row[var + "_trace"] = int(s[5] == "T")
        return out

    ny, sf = station("ny"), station("sf")

    def series(*cols, paired=False):
        for d, obs in sorted(ny.items()):
            if all(k in obs for k in cols):
                data = tuple(obs[k] for k in cols)
                if paired:
                    if d.year < 1946 or not all(k in sf.get(d, {}) for k in cols):
                        continue
                    data += tuple(sf[d][k] for k in cols)
                yield (d.toordinal(), d.year, d.month, *data)

    t = Table("ghcn", "day yr mo lo hi", series("TMIN", "TMAX"))

    def count(shift):
        return sum(r.lo + shift < 0 < r.hi + shift for r in t.data)

    t.add(
        dict(
            n=count(0),
            cold=count(-5),
            warm=count(5),
            stable=sum(r.lo < -5 and r.hi > 5 for r in t.data),
            tie=sum(r.lo == 0 or r.hi == 0 for r in t.data),
        ),
        """select sum(lo<0 and hi>0),sum(lo<5 and hi>5),sum(lo< -5 and hi> -5),
          sum(lo< -5 and hi>5),sum(lo=0 or hi=0) from t""",
        "纽约日最低lo及最高hi以0.1°C计。以lo<0<hi作气温跨冰点日。报告原计数n，假定仪器整段共同偏移−0.5和+0.5°C时的计数cold、warm，"
        "以及在闭区间[−0.5,+0.5]°C的任何共同偏移下均判跨界的日数stable，原表任一极值恰为0的日数tie。"
        "评估把跨界日数作为地表实际冻融循环次数的合理性及误差。",
        "按共同偏移而非放宽两端处理，结合稳定数和原数区分原有入选日的稳定性与新增入选。",
        "解释零值堆积、精度或舍入使严格与非严格界线有别。",
        "日极值不能给出日内次序及多次循环，空气跨界也不代表地表温度与水分相变。",
        "设计独立高频地表温湿或相态观测逐日对照并说明错配如何改变代理选择。",
    )

    t = Table("ghcn", "day yr mo rain trace", series("PRCP", "PRCP_trace"))
    pairs = [(a.rain >= 10, b.rain >= 10) for a, b in pairwise(t.data) if b.day == a.day + 1]
    events = [r for r in t.data if r.rain >= 10]
    runs = [len(list(g)) for _, g in groupby(enumerate(events), lambda z: z[1].day - z[0])]
    t.add(
        dict(
            pairs=len(pairs),
            after_wet=mean(b for a, b in pairs if a),
            after_dry=mean(b for a, b in pairs if not a),
            longest=max(runs),
            blocks=len(runs),
            traces=sum(r.trace for r in t.data),
        ),
        """with p as (select a.rain>=10 as u,b.rain>=10 as v from t a join t b on b.day=a.day+1),
          w as (select day-row_number() over(order by day) as k from t where rain>=10),
          lengths as (select count(*) as n from w group by k)
          select count(*),avg(case when u then v end),avg(case when not u then v end),
          (select max(n) from lengths),(select count(*) from lengths),(select sum(trace) from t) from p""",
        "纽约降水rain单位0.1 mm，trace=1为微量。day为连续公历日序号。以≥1 mm为湿日。报相邻自然日均有记录的有序对总数pairs，"
        "前日湿、非湿条件下次日湿的概率after_wet、after_dry。跨月年连续、缺日断开，报最长连续湿段日数longest、全部极大湿段数blocks（含单日）和微量日数traces。"
        "讨论独立逐日重排对长湿段复现的影响，如何区分季节混合与天气持续？",
        "比较两条件概率并指出独立重排会消除日序依赖，说明对长段的预期影响。",
        "缺测截断和观测阈值影响分段，微量未达定义阈值。",
        "季节间基率变化也会带来表观持续，不能仅凭条件概率差认定同一场天气。",
        "按年内季节分层保留缺测掩码做置换，对照长段或条件差的零分布并写明何结果改变判断。",
    )

    t = Table("ghcn", "day yr mo low high p", series("TMIN", "TMAX", "PRCP"))

    def gap(rs):
        return (mean(r.high - r.low for r in rs if r.p >= 10) - mean(r.high - r.low for r in rs if r.p == 0)) / 10

    cells = [
        g
        for g in grouped(t.data, lambda r: (r.yr, r.mo)).values()
        if sum(r.p >= 10 for r in g) >= 5 and sum(r.p == 0 for r in g) >= 5
    ]
    diffs = list(map(gap, cells))
    t.add(
        dict(
            pooled=gap(t.data),
            strata=len(cells),
            matched=mean(diffs),
            negative=sum(v < -1e-10 for v in diffs),
            large=mean(v <= -5 + 1e-10 for v in diffs),
        ),
        """with a as (select *,high-low as d from t), b as (
          select sum(d*(p>=10)) as x,sum(p>=10) as n,sum(d*(p=0)) as y,sum(p=0) as m from a group by yr,mo
          having n>=5 and m>=5)
          select (select (avg(case when p>=10 then d end)-avg(case when p=0 then d end))/10 from a),
          count(*),avg((x*1.0/n-y*1.0/m)/10),sum(x*m<y*n),avg(x*m-y*n<= -50*m*n) from b""",
        "检验纽约降水与气温日较差关系。low、high单位0.1°C，p单位0.1 mm，湿日p≥10，干日p=0（含记零微量），其余不用。"
        "以°C报全表湿减干的平均日较差之差pooled。按年×月分层，保留两类各至少5天的层，报层数strata、层内同方向差的跨层等权均值matched、"
        "严格负差层数negative、差≤−5°C的层比例large。判断是否仅是季节构成造成，能否认定降水本身有因果效应？",
        "比较合并与匹配估计及负向层普遍性，评估仅靠季节混合的解释。",
        "说明层等权与天数加权目标不同且剔除层改变支持范围。",
        "解释云量、辐射或气团同时影响降水与温差，不能从匹配直接推断降水因果。",
        "增加独立云量或辐射、气团观测做匹配，给出效应衰减或保留如何修正判断。",
    )

    t = Table("ghcn", "day yr mo pr snow tr", series("PRCP", "SNOW", "SNOW_trace"))
    cold = [r for r in t.data if r.mo in {12, 1, 2} and r.snow > 0 and r.pr >= 10]
    t.add(
        dict(
            days=len(cold),
            pooled=10 * sum(r.snow for r in cold) / sum(r.pr for r in cold),
            typical=mean(10 * r.snow / r.pr for r in cold),
            tail=sum(r.snow >= 2 * r.pr for r in cold),
            mismatch=sum(r.mo in {12, 1, 2} and r.snow > 0 and r.pr == 0 for r in t.data),
            trace_days=sum(r.tr for r in t.data if r.mo in {12, 1, 2}),
        ),
        """with a as (select * from t where mo in (12,1,2))
          select count(*),10.0*sum(snow)/sum(pr),avg(10.0*snow/pr),sum(snow>=2*pr),
          (select sum(snow>0 and pr=0) from a),(select sum(tr) from a) from a where snow>0 and pr>=10""",
        "纽约pr为总降水水当量(0.1 mm)，snow为新雪厚度(mm)，tr=1为微量雪。只看12、1、2月。"
        "在snow>0且pr≥10的子集报日数days、同单位总雪厚/总水量pooled、逐日同单位厚水比均值typical、该比≥20的日数tail。"
        "另对所有冬日报snow>0但pr=0的日数mismatch、微量雪日数trace_days。哪种比更适合换算季总量？它能代表纯新雪密度倒数吗？",
        "指出总量比按水量加权，说明与日等权值不同及对季总量的含义。",
        "说明大比值可能受小分母放大，零水量不能除，微量或筛选造成遗漏。",
        "混合雨雪、观测时窗或吹雪压实等会破坏纯雪厚度与水当量对应，需注意与水密度的相对量纲。",
        "用同步纯雪样和独立雪水当量测量验证，给出何种偏差会放弃固定换算。",
    )

    t = Table("ghcn", "day yr mo ny sf", series("PRCP", paired=True))

    def wet(r):
        return r.ny >= 10 and r.sf >= 10

    def baseline(rows):
        return sum(r.ny >= 10 for r in rows) * sum(r.sf >= 10 for r in rows) / len(rows)

    t.add(
        dict(
            coincide=sum(map(wet, t.data)),
            unmatched=baseline(t.data),
            calendar=sum(map(baseline, grouped(t.data, lambda r: r.mo).values())),
            matched=sum(map(baseline, grouped(t.data, lambda r: (r.yr, r.mo)).values())),
            both_heavy=sum(min(r.ny, r.sf) >= 200 for r in t.data),
        ),
        """with a as (select yr,mo,ny>=10 as u,sf>=10 as v from t),
          b as (select 1.0*sum(u)*sum(v)/count(*) as e from a group by mo),
          c as (select 1.0*sum(u)*sum(v)/count(*) as e from a group by yr,mo)
          select sum(u*v),1.0*sum(u)*sum(v)/count(*),(select sum(e) from b),(select sum(e) from c),
          (select sum(ny>=200 and sf>=200) from t) from a""",
        "1946–1990纽约ny和旧金山sf同标记日期的降水(0.1 mm)。湿日≥1 mm，求同时湿的日数coincide。"
        "只随机打乱sf标签，分别在全表、同历月跨年、各年各月内部均匀置换，给出三种情况下同时湿日数的精确期望unmatched、calendar、matched。"
        "另报两地均≥20 mm的日数both_heavy。是否有充分证据支持跨海岸同步降水机制？",
        "由层内边际湿日数推导置换期望，比较观察与三种基线的差异。",
        "说明季节和年际频率会改变机会重叠，强降水同现数本身缺少相适配的基准。",
        "指出点期望不提供显著性，连续降水或两站日界不同影响同步解释。",
        "统一日界，用保留湿段和季节结构的独立块移位或替代站复制，给出改变同步结论的结果。",
    )


def records(name):
    return list(csv.DictReader(io.StringIO(payload(name, (RAW / name).read_bytes()).decode("utf-8-sig"))))


def meteorites():
    source(
        "meteorites",
        "meteor",
        "行星科学",
        "Meteorite Landings, Meteoritical Society catalogue",
        "Meteoritical Society via NASA and TidyTuesday 2019-06-11",
        URL["meteor"],
        "Consult provider terms and credit Meteoritical Society, NASA and TidyTuesday.",
        "Use Valid names, positive mass where required, exclude missing or invalid locations and (0,0) in spatial analyses. "
        "Fell=1, Found=0. Class codes are exact strings. Date analysis uses complete calendar years 1900–2010.",
    )
    all_rows = [r for r in records("meteor") if r["name_type"] == "Valid"]

    def entry(r):
        return int(r["id"]), int(r["fall"] == "Fell")

    def located(r):
        if "NA" in (r["lat"], r["long"]):
            return False
        x, y = float(r["lat"]), float(r["long"])
        return abs(x) <= 90 and abs(y) <= 180 and (x, y) != (0, 0)

    mass = [r for r in all_rows if r["mass"] != "NA" and float(r["mass"]) > 0]
    site = [r for r in all_rows if located(r)]

    t = Table("meteorites", "uid fell grams", ((*entry(r), r["mass"]) for r in mass))
    rank = sorted(t.data, key=lambda r: (-r.grams, r.uid))

    def part(seq):
        return sum(r.grams for r in seq if r.fell) / sum(r.grams for r in seq)

    t.add(
        dict(
            fell_rate=mean(r.fell for r in rank),
            mass_rate=part(rank),
            drop20=part(rank[20:]),
            share20=sum(r.grams for r in rank[:20]) / sum(r.grams for r in rank),
            effective=sum(r.grams for r in rank) ** 2 / sum(r.grams**2 for r in rank),
        ),
        """with a as (select *,row_number() over(order by grams desc,uid) as k from t)
          select avg(fell),sum(1.0*grams*fell)/sum(grams),sum(1.0*grams*fell*(k>20))/sum(grams*(k>20)),
          sum(1.0*grams*(k<=20))/sum(grams),pow(sum(grams),2)/sum(1.0*grams*grams) from a""",
        "正质量陨石目录中fell=1为目击坠落，0为事后发现。报目击记录的条数占比fell_rate与质量占比mass_rate，"
        "按grams降序（同质量按uid升序）移去全表前20条后的目击质量占比drop20及前20条占原总质量比例share20。"
        "算全表质量权重集中度倒数effective=(Σgrams)²/Σ(grams²)。质量加权能否更好重建入射物质通量？",
        "区分条数与质量占比，结合前20条及删前删后结果评价杠杆。",
        "解释集中度倒数相当于多少个等权条目，不能直接视为独立事件样本量。",
        "大气烧蚀、碎裂或回收不全使记录质量不同于入射质量，且缺观测面积与时长。",
        "用独立测光或轨迹反推入射质量并匹配回收记录，明确何种质量依赖残差会否定加权方案。",
    )

    t = Table("meteorites", "uid fell lat lon", ((*entry(r), r["lat"], r["long"]) for r in site))
    locs = grouped(t.data, lambda r: (r.lat, r.lon))
    southern = [r for r in t.data if r.lat < 0]
    t.add(
        dict(
            south=len(southern),
            raw_rate=mean(r.lat < 0 for r in t.data),
            locations=len(locs),
            site_rate=mean(x < 0 for x, y in locs),
            max_group=max(map(len, locs.values())),
            witnessed=mean(r.lat < 0 for r in t.data if r.fell),
        ),
        """with l as (select lat,lon,count(*) as n from t group by lat,lon)
          select sum(lat<0),avg(lat<0),(select count(*) from l),(select avg(lat<0) from l),
          (select max(n) from l),avg(case when fell then lat<0 end) from t""",
        "有有效经纬度的陨石（排除0,0）中，报南半球(lat<0)条数south及全表占比raw_rate。"
        "完全相同(lat,lon)视作一坐标，报坐标数locations、坐标等权南半球占比site_rate、同坐标最大记录数max_group。"
        "仅目击坠落(fell=1)按记录重算南半球比例witnessed。能据之认定半球间的真实坠落密度不同吗？",
        "据两种权重下南方占比判断坐标聚集是否影响方向或幅度。",
        "解释同坐标可能源自取整、集中采集或碎片，合并不必然恢复独立坠落事件。",
        "目击样本也受人口、陆地分布及观测覆盖选择，缺面积时间分母。",
        "设计两半球覆盖和灵敏度可比的监测或独立事件配对，说明何种校正后密度差会支持半球差异。",
    )

    t = Table(
        "meteorites",
        "uid fell yr polar",
        (
            (*entry(r), r["year"], int(float(r["lat"]) <= -60))
            for r in site
            if r["year"] != "NA" and 1900 <= int(r["year"]) <= 2010
        ),
    )
    counts = Counter(r.yr for r in t.data if not r.fell)
    peak = min(counts, key=lambda y: (-counts[y], y))
    cur = [r for r in t.data if r.yr == peak and not r.fell]
    other = Counter(r.yr for r in t.data if not r.fell and not r.polar)
    t.add(
        dict(
            peak=peak,
            records=len(cur),
            polar_share=mean(r.polar for r in cur),
            reports=sum(r.yr == peak and r.fell for r in t.data),
            low_peak=min(other, key=lambda y: (-other[y], y)),
            low_count=max(other.values()),
        ),
        """with a as (select yr,count(*) as n,avg(polar) as f from t where fell=0 group by yr order by n desc,yr limit 1),
          b as (select yr,count(*) as n from t where fell=0 and polar=0 group by yr order by n desc,yr limit 1)
          select a.yr,a.n,a.f,(select sum(fell) from t where yr=a.yr),b.yr,b.n from a,b""",
        "定位有效且年份在1900–2010的陨石中，fell=1为目击坠落、0为事后发现，yr为相应记录年份，polar为纬度≤−60°。"
        "求事后发现数最多的年份peak及该数records、当年事后发现中的polar比例polar_share、当年目击数reports。"
        "排除polar=1后再求事后发现峰年low_peak和峰值low_count，峰值并列取早。检验峰年是否意味着同年入射暴增。",
        "结合峰年、极区贡献和剔除后峰值评估集中搜寻的可能影响。",
        "发现年不等于坠落年，地表多年积累或搬运可集中于一次调查。",
        "当年目击是不同观测通道，缺少稳定监测率不能由原始记录断定通量突变。",
        "以独立地球居留年龄或同年监测网校正通量复核，并说明集中同龄或年代分散怎样改变解释。",
    )

    t = Table("meteorites", "uid fell grams lat", ((*entry(r), r["mass"], r["lat"]) for r in mass if located(r)))
    strata = grouped(t.data, lambda r: (r.fell, r.lat <= -60))
    a, b, c = strata[(1, False)], strata[(0, False)], strata[(0, True)]

    def frac(seq):
        return mean(r.grams < 10 for r in seq)

    t.add(
        dict(
            fell=frac(a),
            found=frac(b),
            polar_found=frac(c),
            logdiff=mean(math.log10(r.grams) for r in a) - mean(math.log10(r.grams) for r in b),
            trimmed=mean(math.log10(r.grams) for r in a if r.grams >= 100)
            - mean(math.log10(r.grams) for r in b if r.grams >= 100),
        ),
        """with x as (select *,log10(grams) as g from t)
          select avg(case when fell and lat> -60 then grams<10 end),avg(case when not fell and lat> -60 then grams<10 end),
          avg(case when not fell and lat<= -60 then grams<10 end),
          avg(case when fell and lat> -60 then g end)-avg(case when not fell and lat> -60 then g end),
          avg(case when fell and lat> -60 and grams>=100 then g end)
          -avg(case when not fell and lat> -60 and grams>=100 then g end) from x""",
        "有有效位置和正质量的陨石中，按lat>−60°目击(fell列=1)、lat>−60°事后发现(fell列=0)、lat≤−60°事后发现三个样本，"
        "分别报各自grams<10的比例fell、found、polar_found。对前两个样本求log10(grams)均值差logdiff（目击减发现），"
        "两边均只留≥100g再算差trimmed。共同截断是否已经消除两种途径的检出偏差？",
        "据轻小样本比例讨论地理回收环境和发现途径变化。",
        "比较截断前后均值差，明确对数差反映几何均值的倍数关系。",
        "共同阈值改变估计对象，未知选择函数、保存或碎裂差异不会自动消失。",
        "用标准化搜索回收率或独立已知质量目录估计分层完备性，说明何种结果允许共同阈值。",
    )

    classes = {f"{s}{k}": (j, k) for j, s in enumerate(("H", "L", "LL"), 1) for k in (4, 5, 6)}
    t = Table(
        "meteorites",
        "uid fell family grade",
        ((*entry(r), *classes[r["class"]]) for r in all_rows if r["class"] in classes),
    )
    g = grouped(t.data, lambda r: r.family)

    def diff(seq):
        return mean(r.grade == 6 for r in seq if r.fell) - mean(r.grade == 6 for r in seq if not r.fell)

    t.add(
        dict(
            pooled=diff(t.data),
            h=diff(g[1]),
            l=diff(g[2]),
            ll=diff(g[3]),
            standardized=sum(diff(seq) * len(seq) for seq in g.values()) / len(t.data),
        ),
        """with a as (select family,avg(case when fell then grade=6 end)-avg(case when not fell then grade=6 end) as d,
          count(*) as n from t group by family) select
          (select avg(case when fell then grade=6 end)-avg(case when not fell then grade=6 end) from t),
          max(case when family=1 then d end),max(case when family=2 then d end),max(case when family=3 then d end),
          sum(d*n)/sum(n) from a""",
        "只收分类精确为H、L、LL族且岩石学级别为4、5、6的普通球粒陨石，family依次为1、2、3。"
        "比较目击(fell=1)和事后发现(fell=0)中grade=6的比例，方向为目击减发现。报混合差pooled、各族差h、l、ll，"
        "及以全表各族条数份额为共同权重的标准化差standardized。族构成能否独自解释混合差？能据之判定母体热史不同吗？",
        "用各族差的方向及标准化前后幅度检验族构成解释。",
        "说明共同权重针对相同目标总体，族内仍可能有异质性，等级是类别并非线性温标。",
        "地表风化、保存或可分类性选择等也可改变比例，不能直接归为母体热史差异。",
        "提出盲法岩相复分、匹配风化程度及独立坠落事件复核，并说明差异怎样变化时才支持热史解释。",
    )


def eruptions():
    source(
        "gvp",
        "vulc volcano",
        "火山学",
        "Global Volcanism Program eruptions and volcanoes, May 2020",
        "Smithsonian Institution GVP via TidyTuesday",
        URL["vulc"],
        "See Smithsonian GVP data policy. Credit GVP and TidyTuesday.",
        "Confirmed eruptions with known start year 1800–2019. Unknown VEI and end year coded −1, month/day 0. "
        "Setting comparison restricted to unique volcano matches with classified tectonic setting.",
    )
    data = [
        r
        for r in records("vulc")
        if r["eruption_category"] == "Confirmed Eruption"
        and r["start_year"] != "NA"
        and 1800 <= int(r["start_year"]) <= 2019
    ]
    assert len(set(r["eruption_number"] for r in data)) == len(data)

    def base(r):
        return int(r["eruption_number"]), int(r["volcano_number"]), int(r["start_year"])

    def code(r, k, default=-1):
        return default if r[k] == "NA" else int(r[k])

    t = Table("gvp", "event volcano yr vei", ((*base(r), code(r, "vei")) for r in data if int(r["start_year"]) < 2000))
    early, late = [[r.vei for r in t.data if (r.yr < 1900) == flag] for flag in (True, False)]

    def rate(a):
        return mean(v >= 4 for v in a if v >= 0)

    def lower(a):
        return mean(v >= 4 for v in a)

    def upper(a):
        return mean(v >= 4 or v < 0 for v in a)

    t.add(
        dict(
            early=rate(early),
            late=rate(late),
            missing1=early.count(-1),
            missing2=late.count(-1),
            min_diff=lower(late) - upper(early),
            max_diff=upper(late) - lower(early),
        ),
        """with x as (select yr>=1900 as era,avg(case when vei>=0 then vei>=4 end) as f,sum(vei<0) as m,
          avg(vei>=4) as lo,avg(vei<0 or vei>=4) as hi from t group by era)
          select a.f,b.f,a.m,b.m,b.lo-a.hi,b.hi-a.lo from x a,x b where a.era=0 and b.era=1""",
        "已确认火山喷发按起年分1800–1899和1900–1999两期。爆发指数vei=−1为未知。各期在已知指数中报≥4比例early、late，"
        "另报未知数missing1、missing2。对表内全体记录，允许未知任意归类，求后期减前期≥4比例差的最小值min_diff、最大值max_diff。"
        "方向是否可识别，能否外推至历史上所有喷发？",
        "用已知率比较两期并解释完整记录分析的选择假设。",
        "以两期缺失相反分配构成差值边界，据是否跨零判断符号可识别性。",
        "目录未收录和已收录但指数缺失是不同层次，小喷发的记录机会可随时代改变。",
        "以独立沉积物或稳定观测地区重建收录率，说明校正后哪种差异会改变历史比较。",
    )

    t = Table(
        "gvp",
        "event volcano yr month dom",
        ((*base(r), code(r, "start_month", 0), code(r, "start_day", 0)) for r in data),
    )

    def dates(seq):
        a = [r for r in seq if r.month > 0]
        return mean(r.dom == 1 for r in a if r.dom > 0)

    t.add(
        dict(
            no_month=sum(r.month == 0 for r in t.data),
            month_only=sum(r.month > 0 and r.dom == 0 for r in t.data),
            jan_all=sum(r.month in (0, 1) for r in t.data),
            jan_known=sum(r.month == 1 for r in t.data),
            first_early=dates(r for r in t.data if r.yr < 1900),
            first_late=dates(r for r in t.data if r.yr >= 1900),
        ),
        """select sum(month=0),sum(month>0 and dom=0),sum(month in (0,1)),sum(month=1),
          avg(case when yr<1900 and month>0 and dom>0 then dom=1 end),
          avg(case when yr>=1900 and month>0 and dom>0 then dom=1 end) from t""",
        "1800–2019喷发起始年月日yr、month、dom中0表示不详。求月不详数no_month、已知月未知日数month_only、"
        "缺月全填1时的1月数jan_all和只用已知月的1月数jan_known。仅月日均已知，求1800–1899和1900–2019分别落在月首日的比例first_early、first_late。"
        "判断用统一补齐至所属时段第一天的日期序列研究喷发季节性有何问题。",
        "量化补月对一月计数的贡献，并区分缺日与缺月的影响。",
        "联系两期月首堆积说明时间精度或编目差异，已知日期也可能是估计值。",
        "讨论月份天数、异质观测或跨地区混合会影响自然季节信号的解释。",
        "以独立精确时标记录复核并校正暴露天数，说明季节峰如何变化会使其被判为编目伪影。",
    )

    t = Table(
        "gvp",
        "event volcano yr finish",
        ((*base(r), code(r, "end_year")) for r in data if 1900 <= int(r["start_year"]) <= 1999),
    )
    assert all(r.finish < 0 or r.finish >= r.yr for r in t.data)
    # If the year gap is k, actual duration is strictly between k−1 and k+1 years (k>0).
    t.add(
        dict(
            open_count=sum(r.finish == -1 for r in t.data),
            guaranteed=sum(r.finish - r.yr >= 2 for r in t.data),
            uncertain=sum(r.finish - r.yr == 1 for r in t.data),
            lower=mean(r.finish - r.yr >= 2 for r in t.data),
            upper=mean(r.finish == -1 or r.finish > r.yr for r in t.data),
            naive=mean(r.finish > r.yr for r in t.data if r.finish != -1),
        ),
        """select sum(finish<0),sum(finish-yr>=2),sum(finish=yr+1),avg(finish-yr>=2),
          avg(finish<0 or finish>yr),avg(case when finish>=0 then finish>yr end) from t""",
        "对1900–1999年起始的喷发，只有起年yr与终年finish（−1未知），年内位置任意，终止不早于起始。"
        "长事件定义为终止不早于起始一周年。报终年未知数open_count、必长数guaranteed、终年已知但长短不确定数uncertain。"
        "给出全体长事件比例的严格可行下上界lower、upper，以及已知终年中简单按跨年判长所得比例naive。评价跨年法偏差。",
        "区分同年、相邻年、相差至少两年的周年判定，解释边界。",
        "将未知终年与年内不确定性同时计入全样本界限，未知不代表仍在持续。",
        "已知样本跨年法可高估，但删去未知的选择效应使对总体的偏向未必确定。",
        "抽查独立起止月日并追踪缺终年原因，说明实际周年分类或缺失模式怎样改变结论。",
    )

    lookup = {r["volcano_number"]: r["tectonic_settings"] for r in records("volcano")}
    t = Table(
        "gvp",
        "event volcano yr arc vei",
        (
            (*base(r), int(lookup[r["volcano_number"]].startswith("Subduction")), code(r, "vei"))
            for r in data
            if lookup.get(r["volcano_number"], "Unknown") != "Unknown" and code(r, "vei") >= 0
        ),
    )
    g = grouped(t.data, lambda r: r.volcano)

    def rates(seq):
        return mean(r.vei >= 3 for r in seq)

    def diff(m):
        return mean(rates(a) for a in g.values() if a[0].arc and len(a) >= m) - mean(
            rates(a) for a in g.values() if not a[0].arc and len(a) >= m
        )

    t.add(
        dict(
            sites=len(g),
            arc_rate=rates(r for r in t.data if r.arc),
            other_rate=rates(r for r in t.data if not r.arc),
            equal=diff(1),
            repeated=diff(5),
        ),
        """with a as (select volcano,arc,count(*) as n,avg(vei>=3) as p from t group by volcano,arc)
          select count(*),(select avg(vei>=3) from t where arc),(select avg(vei>=3) from t where not arc),
          avg(case when arc then p end)-avg(case when not arc then p end),
          avg(case when arc and n>=5 then p end)-avg(case when not arc and n>=5 then p end) from a""",
        "1800–2019确认喷发中仅留可匹配构造环境且vei已知者。报火山数sites，俯冲带(arc=1)和其他环境(0)按事件算vei≥3比例arc_rate、other_rate。"
        "对各火山先算该比例，再求两组火山等权均值差equal（俯冲减其他），仅留表内≥5次喷发的火山重算差repeated。"
        "不同权重回答什么问题，是否足以归因于构造环境？",
        "解释事件等权对活跃火山加权更大，火山等权针对不同估计对象。",
        "结合两种差和重复观测子集判断方向稳定性，次数门槛改变火山构成。",
        "地球化学组成、监测或保存差异以及同火山内依赖限制构造因果解释。",
        "独立匹配岩性和覆盖时期并按火山分组验证，说明校正后差异怎样改变机制判断。",
    )


def pulsars():
    source(
        "atnf",
        "psr",
        "射电天文",
        "ATNF Pulsar Catalogue v2.9.0",
        "CSIRO Australia Telescope National Facility",
        "https://www.atnf.csiro.au/research/pulsar/psrcat/",
        "Cite Manchester et al. (2005), catalogue version and relevant individual source references.",
        "Plain database member only. One row per PSRJ, direct parameters when present. "
        "GC association if any comma-separated ASSOC entry starts with GC:. "
        "A and B are catalogue DIST_DM and DIST_DM1 distances in kpc; parallax in mas.",
    )
    text = payload("psr", (RAW / "psr").read_bytes()).decode("latin1")
    objs = []
    for block in text.split("@--------"):
        obj = dict(
            line.split()[:2] for line in block.splitlines() if not line.startswith("#") and len(line.split()) >= 2
        )
        if "PSRJ" in obj:
            objs.append(obj)
    assert len({r["PSRJ"] for r in objs}) == len(objs) == 4503

    def sample(*keys):
        for i, r in enumerate(objs, 1):
            if all(k in r for k in keys):
                gc = any(entry.startswith("GC:") for entry in r.get("ASSOC", "").split(","))
                yield (i, *(r[k] for k in keys), int(gc))

    t = Table("atnf", "obj hz fdot gc", sample("F0", "F1"))

    def age(r):
        return -r.hz / (2 * r.fdot * 31557600e9)

    fast = [r for r in t.data if r.hz >= 100 and r.fdot < 0]
    t.add(
        dict(
            rising=sum(r.fdot > 0 for r in t.data),
            cluster=mean(r.fdot > 0 for r in t.data if r.gc),
            rest=mean(r.fdot > 0 for r in t.data if not r.gc),
            fast=len(fast),
            old=sum(age(r) > 13.8 for r in fast),
            log_age=mean(math.log10(age(r)) for r in fast),
        ),
        """with x as (select *,hz>=100 and fdot<0 as keep,
          case when fdot<0 then -hz/fdot/63115200000000000.0 end as a from t)
          select sum(fdot>0),avg(case when gc then fdot>0 end),avg(case when not gc then fdot>0 end),
          sum(keep),sum(case when keep then a>13.8 else 0 end),avg(case when keep then log10(a) end) from x""",
        "脉冲星自转频率hz(Hz)、观测导数fdot(Hz/s)，gc=1表示目录有球状星团关联标记。求fdot>0总数rising及标记组和其余组各自正值率cluster、rest。"
        "在hz≥100且fdot<0中给出个数fast、特征年龄τ=−hz/(2fdot)超过13.8 Gyr数old及log10(τ/Gyr)均值log_age（1年31557600秒）。"
        "正导数和超长年龄是否足以证明内禀加速及真实年龄？",
        "比较标记组正值率与其他组，星团引力造成的视向加速度可进入观测导数。",
        "结合超长年龄数说明特征时间与真实年龄有别，近零导数使估计敏感。",
        "说明特征年龄依赖制动律及初始自转等假设，不直接据符号宣称内禀自转加快。",
        "以独立动力学约束校正视向加速度或独立年龄交叉验证，并说明何种残差会改变解释。",
    )

    t = Table("atnf", "obj dm a b", (r[:-1] for r in sample("DM", "DIST_DM", "DIST_DM1")))

    def contrast(r):
        return math.log10(r.a / r.b)

    clean = [r for r in t.data if r.a < 25 and r.b < 49.998]
    t.add(
        dict(
            mean_log=mean(map(contrast, t.data)),
            discrepant=sum(max(r.a, r.b) > 2 * min(r.a, r.b) for r in t.data),
            kept=len(clean),
            adjusted=mean(map(contrast, clean)),
            high=mean(abs(contrast(r)) for r in clean if r.dm >= 100),
            low=mean(abs(contrast(r)) for r in clean if r.dm < 100),
        ),
        """with x as (select *,log10(1.0*a/b) as v,a<25 and b<49.998 as keep from t)
          select avg(v),sum(a>2*b or b>2*a),sum(keep),avg(case when keep then v end),
          avg(case when keep and dm>=100 then abs(v) end),avg(case when keep and dm<100 then abs(v) end) from x""",
        "同一脉冲星有色散量dm(pc cm⁻³)和两套电子密度模型距离a、b(kpc)。报log10(a/b)均值mean_log、较大距离严格超过较小两倍的条数discrepant。"
        "为检验尾部敏感性，只留a<25且b<49.998，报保留数kept、重算有符号均值adjusted及dm≥100、dm<100两组各自的|log10(a/b)|均值high、low。"
        "判断差异是否主要表现为统一尺度偏移；能否据此判谁更准？",
        "结合有符号差与个体倍数偏离说明均值可能抵消异向误差。",
        "对照截尾前后及不同色散组的绝对差，指出截尾改变支持且不是物理有效性筛查。",
        "两者共享电子柱积分，沿视线密度结构不确定使模型一致也可能共同偏误。",
        "在独立几何距离样本中按色散与方向分层检验，明示何种偏差或离散度差会影响模型选择。",
    )

    t = Table("atnf", "obj dm rm", (r[:-1] for r in sample("DM", "RM")))

    def field(r):
        return 1.232 * r.rm / r.dm

    core = [r for r in t.data if abs(r.rm) < 1000]

    def average(seq):
        return 1.232 * sum(r.rm for r in seq) / sum(r.dm for r in seq)

    t.add(
        dict(
            positive=sum(r.rm > 0 for r in t.data),
            signed=mean(map(field, t.data)),
            strength=mean(abs(field(r)) for r in t.data),
            weighted=average(t.data),
            excluded=len(t.data) - len(core),
            trimmed=average(core),
        ),
        """with x as (select *,1.232*rm/dm as f from t) select sum(rm>0),avg(f),avg(abs(f)),1.232*sum(rm)/sum(dm),
          sum(abs(rm)>=1000),1.232*sum(rm*(abs(rm)<1000))/sum(dm*(abs(rm)<1000)) from x""",
        "对有法拉第旋转量rm(rad m⁻²)和色散量dm(pc cm⁻³)的脉冲星，用B=1.232 rm/dm估计电子加权视向场(μG)。"
        "报正B条数positive、逐源B均值signed、逐源|B|均值strength、以dm为权的B均值weighted，去除|rm|≥1000后报剔除数excluded及重算加权均值trimmed。"
        "接近零的平均视向场能否排除有序磁场？",
        "用有符号与绝对均值解释不同方向间抵消，不能把绝对视向均值当三维场强。",
        "指出单条路径也可有反向场且电子加权不等于空间体积加权。",
        "联系去极端前后值及dm加权解释少量高旋转或高电子柱视线的影响。",
        "以独立分区方向和距离层析或背景射电源检验符号连贯性，写明什么结构会改变有序场判断。",
    )

    t = Table("atnf", "obj px a b gc", sample("PX", "DIST_DM", "DIST_DM1"))

    def err(r, side):
        return abs(1 / getattr(r, side) - r.px)

    usable = [r for r in t.data if r.px > 0 and not r.gc]
    t.add(
        dict(
            nonpos=sum(r.px <= 0 for r in t.data),
            mae_a=mean(err(r, "a") for r in t.data),
            mae_b=mean(err(r, "b") for r in t.data),
            kept=len(usable),
            delta=mean(err(r, "a") - err(r, "b") for r in usable),
            wins=sum(err(r, "a") < err(r, "b") for r in usable),
        ),
        """with x as (select *,abs(1.0/a-px) as x1,abs(1.0/b-px) as x2,px>0 and gc=0 as keep from t)
          select sum(px<=0),avg(x1),avg(x2),sum(keep),avg(case when keep then x1-x2 end),
          sum(keep and x1<x2) from x""",
        "脉冲星目录视差px(mas)与两模型距离a、b(kpc)，预测视差=1/距离。报非正视差数nonpos，保留全部视差求两个模型的视差平均绝对误差mae_a、mae_b。"
        "仅留px>0且无星团标记(gc=0)后报条数kept、平均绝对误差之差delta（a减b）、a严格优于b的条数wins。"
        "讨论据此给模型排名的不确定性，以及为何不直接用倒数视差当真距离。",
        "结合两组误差与逐条胜数说明排序对样本和损失函数的依赖。",
        "非正或近零视差在噪声下可能出现，直接取倒数不稳定，按符号筛选也有偏。",
        "星团共享视差或误差不等使记录未必独立等精度，目录视差并非无噪声真值。",
        "使用独立高精度测量、视差误差模型或按星团留出，说明何种校正后差异会支持改选。",
    )


def rrlyrae():
    source(
        "rrlyrae",
        "rr",
        "恒星物理",
        "SDSS Stripe 82 RR Lyrae, J/ApJ/708/717",
        "Sesar et al. (2010), VizieR via astroML",
        URL["rr"],
        "Credit Sesar et al. (2010), CDS and astroML.",
        "All 483 FITS rows, big-endian fixed records. c=1, ab=0. Period 6, epoch and angle 8, amplitude 9, "
        "distance 2 decimal places. Epoch in days and heliocentric distance in kpc.",
    )
    b = payload("rr", (RAW / "rr").read_bytes())
    data = list(struct.iter_unpack(">i2s12d8f", b[14400 : 14400 + 134 * 483]))
    assert Counter(r[1] for r in data) == {b"ab": 379, b"c ": 104}

    def project(*cols):
        for r in data:
            yield (r[0], int(r[1] == b"c "), *(round(r[k], n) for k, n in cols))

    t = Table("rrlyrae", "star c period tg tr", project((2, 6), (6, 8), (8, 8)))
    phases = [((r.tr - r.tg) / r.period) % 1 for r in t.data]
    lag = [x - 1 if x >= 0.5 else x for x in phases]
    t.add(
        dict(
            naive=mean(phases),
            signed=mean(lag),
            ab=mean(v for v, r in zip(lag, t.data) if not r.c),
            overtone=mean(v for v, r in zip(lag, t.data) if r.c),
            close_count=sum(abs(v) <= 0.02 for v in lag),
        ),
        """with a as (select c,(tr-tg)/period as x from t), b as (select *,x-floor(x+0.5) as y from a)
          select avg(x-floor(x)),avg(y),avg(case when not c then y end),avg(case when c then y end),
          sum(abs(y)<=0.02) from b""",
        "RR Lyrae星拟合最大光时刻tg、tr与周期period均用日。求x=(tr−tg)/period在[0,1)取模后算术均值naive，"
        "以及改映射到[−0.5,0.5)后的算术均值signed、其中ab型(c=0)与c型(c=1)各自均值ab、overtone及全体|有符号相位差|≤0.02数close_count。"
        "评估哪种表示适合小相位差；能否认定两波段存在物理滞后？",
        "说明相位首尾相邻，直接平均会把轻微负差推近一周期。",
        "结合近零比例及分型均值评价居中表示并明确正差对应r较晚。",
        "同模板拟合、非同时采样或周期误差均可影响小偏移，样本均值不独立证明物理延迟。",
        "用独立高频同步多色观测跨周期复测，明确何种符号和误差范围会支持或否定滞后。",
    )

    t = Table("rrlyrae", "star c amp_g amp_r", project((5, 9), (7, 9)))

    def flux(r):
        return 10 ** (0.4 * (r.amp_g - r.amp_r))

    t.add(
        dict(
            larger=sum(r.amp_g > r.amp_r for r in t.data),
            arithmetic=mean(map(flux, t.data)),
            geometric=10 ** mean(0.4 * (r.amp_g - r.amp_r) for r in t.data),
            ab=mean(flux(r) for r in t.data if not r.c),
            overtone=mean(flux(r) for r in t.data if r.c),
        ),
        """with x as (select *,0.4*(amp_g-amp_r) as d from t)
          select sum(d>0),avg(pow(10,d)),pow(10,avg(d)),avg(case when not c then pow(10,d) end),
          avg(case when c then pow(10,d) end) from x""",
        "RR Lyrae两波段峰谷星等振幅amp_g、amp_r对应各自亮暗通量比R=10^(0.4×振幅)。"
        "报R_g>R_r的星数larger，逐星Q=R_g/R_r的算术均值arithmetic、几何均值geometric及ab型(c=0)、c型(c=1)的Q算术均值ab、overtone。"
        "为何先平均星等振幅差再换算与逐星换算后平均会不同？能否据此推断平均色温？",
        "用两个均值说明指数非线性或凸性以及先平均对数对应几何平均。",
        "结合计数和分型结果判断振幅的波段依赖，避免把振幅当成平均亮度。",
        "不同波段峰谷可能非同时，通量变化比缺少绝对颜色和消光信息，不能唯一反推色温。",
        "独立获取同步定标多色或光谱及消光校正，说明何种相位温度变化会支持温度解释。",
    )

    t = Table("rrlyrae", "star c period amp_g", project((2, 6), (5, 9)))

    def pred(r):
        return r.period < 0.4

    true = sum(pred(r) and r.c for r in t.data)
    sensitivity = true / sum(r.c for r in t.data)
    spec = mean(not pred(r) for r in t.data if not r.c)
    t.add(
        dict(
            tp=true,
            fp=sum(pred(r) and not r.c for r in t.data),
            recall=sensitivity,
            balanced=(sensitivity + spec) / 2,
            weak=mean(pred(r) != r.c for r in t.data if r.amp_g < 0.6),
            strong=mean(pred(r) != r.c for r in t.data if r.amp_g >= 0.6),
        ),
        """with a as (select *,period<0.4 as p from t)
          select sum(c*p),sum((1-c)*p),(avg(case when c then p end)),
          (avg(case when c then p end)+avg(case when not c then 1-p end))/2,
          avg(case when amp_g<0.6 then p<>c end),avg(case when amp_g>=0.6 then p<>c end) from a""",
        "以目录型别c=1为正类、ab(c=0)为负类。试用period<0.4天预测正类，求真阳数tp、假阳数fp、召回率recall、"
        "平衡准确率balanced（两类各自识别率的平均）及g波段振幅amp_g低于0.6星等和不低于该值两组内的错分比例weak、strong。"
        "能否认为周期阈值已提供独立的物理分型验证？",
        "结合漏检和误检或平衡准确率评价阈值，说明类比例对普通准确率的影响。",
        "对照振幅分层错误率，注意组内型别比例或测量精度混杂。",
        "目录标签可能也参考周期或同一光变曲线，内部符合不能独立证明物理模态。",
        "用独立巡天和不依赖该阈值的模态诊断盲验，明确哪些分组错误会促使改换规则。",
    )

    t = Table("rrlyrae", "star c ra kpc", project((12, 8), (15, 2)))

    def side(r):
        return r.ra >= 180

    t.add(
        dict(
            naive=mean(r.ra for r in t.data),
            center=mean(r.ra - 360 * side(r) for r in t.data),
            left=sum(map(side, t.data)),
            left_far=mean(r.kpc >= 40 for r in t.data if side(r)),
            right_far=mean(r.kpc >= 40 for r in t.data if not side(r)),
            ab_diff=mean(r.kpc >= 40 for r in t.data if side(r) and not r.c)
            - mean(r.kpc >= 40 for r in t.data if not side(r) and not r.c),
        ),
        """select avg(ra),avg(ra-360*(ra>=180)),sum(ra>=180),avg(case when ra>=180 then kpc>=40 end),
          avg(case when ra<180 then kpc>=40 end),avg(case when ra>=180 and not c then kpc>=40 end)
          -avg(case when ra<180 and not c then kpc>=40 end) from t""",
        "跨越赤经零点的窄条带内有RR Lyrae，ra为度，kpc为日心距离。报原赤经算术均值naive和映到[−180,180)后的算术均值center。"
        "映后负侧星数left、负侧及非负侧各自距离≥40 kpc比例left_far、right_far，仅ab型(c=0)重算两比例差ab_diff（负减非负）。"
        "能否将两侧差异解释为真实远晕子结构？",
        "说明原赤经均值的零点不连续问题与局部展开的适用性。",
        "比较两侧远星比例以及限制型别后的差异，指出比例并非空间密度。",
        "距离标定、消光、测光深度或覆盖体积会改变探测概率。",
        "以独立选择函数校正后的空间分布或运动学聚集复核，说明何种一致性证据会支持子结构。",
    )


def ewp():
    source(
        "ewp",
        "ewp",
        "区域水文学",
        "HadUKP England and Wales precipitation series 1766–2024",
        "UK Met Office Hadley Centre",
        URL["ewp"],
        "See Met Office HadUKP terms, attribution and references.",
        "Complete calendar years 1766–2024; published mm converted to integer tenths. Regional aggregate, not stations.",
    )
    years = {int(line.split()[0]): [round(float(s) * 10) for s in line.split()[1:]] for line in raw("ewp")}
    assert list(years) == list(range(1766, 2025)) and all(len(row) == 13 and min(row) >= 0 for row in years.values())
    series = [(y, m, v) for y, vs in years.items() for m, v in enumerate(vs[:12], 1)]

    t = Table("ewp", "yr mo p annual", ((y, m, v, years[y][-1]) for y, m, v in series))
    delta = {y: sum(r.p for r in g) - g[0].annual for y, g in grouped(t.data, lambda r: r.yr).items()}
    t.add(
        dict(
            count=sum(v != 0 for v in delta.values()),
            peak=max(map(abs, delta.values())) / 10,
            signed=sum(delta.values()) / 10,
            first=min(y for y, v in delta.items() if v),
            impossible=sum(abs(v) > 6.5 for v in delta.values()),
        ),
        """with a as (select yr,sum(p)-max(annual) as d from t group by yr)
          select sum(d<>0),max(abs(d))/10.0,sum(d)/10.0,min(case when d<>0 then yr end),
          sum(abs(d)>6.5) from a""",
        "英格兰及威尔士月降水p和当年公布年量annual（重复列）均为0.1 mm。按年定义月和减公布年量，"
        "报非零年数count、最大绝对差peak(mm)、全期有符号差之和signed(mm)、首次不一致年份first。"
        "若月与年均由同一未舍入资料各自就近舍至0.1 mm，报误差界无法容纳的年数impossible。能否判定内部不一致或数据源发生变更？",
        "识别重复年量不能按行累加，并区分累计净差和最大绝对偏差。",
        "由12个分项加一个总量的舍入误差推导保守界0.65 mm。",
        "落在界内是相容而非来源相同的证明，独立修订等也能产生小差。",
        "对照同版本未舍入月年值和处理元数据，说明何种超界或版本差会触发重算。",
    )

    t = Table("ewp", "yr mo p", series)
    sums = [(r.yr * 100 + r.mo, sum(v.p for v in t.data[i - 11 : i + 1])) for i, r in enumerate(t.data) if i >= 11]
    end, total = min(sums, key=lambda x: (x[1], x[0]))
    cal, amount = min(((k // 100, v) for k, v in sums if k % 100 == 12), key=lambda x: (x[1], x[0]))
    t.add(
        dict(
            windows=len(sums),
            driest=end,
            volume=total / 10,
            calendar=cal,
            calendar_min=amount / 10,
            below=sum(v < amount for k, v in sums),
        ),
        """with x as (select yr,mo,yr*100+mo as k, sum(p) over w as v,count(*) over w as n from t
          window w as (order by yr,mo rows between 11 preceding and current row)),a as (select * from x where n=12),
          b as (select * from a where mo=12 order by v,k limit 1)
          select count(*),(select k from a order by v,k limit 1),min(a.v)/10.0,b.yr,b.v/10.0,sum(a.v<b.v) from a,b""",
        "英格兰及威尔士月降水p单位0.1 mm。用所有完整连续12个月窗口，逐月滑动。报窗口数windows、最干窗口终月driest（整数YYYYMM）"
        "及总量volume(mm)，再报最干自然年calendar和年量calendar_min(mm)，并列均取早。求严格低于最干自然年总量的滚动窗口数below。"
        "如何解释两种极值差异，能否把below当独立干旱次数？",
        "比较自然年与滚动极值，说明固定边界可能切开横跨年界的少雨段。",
        "连续窗口共享最多11个月，多个越阈窗口可能来自同一段异常。",
        "搜索窗口数量改变极值机会，区域降水低值也不直接等于流域水文干旱。",
        "按不重叠事件去簇并以独立径流或土壤水分记录复核，说明何种结果改变事件数判断。",
    )

    t = Table("ewp", "yr mo days p", ((y, m, monthrange(y, m)[1], v) for y, m, v in series if m in (12, 1, 2, 6, 7, 8)))
    totals = grouped(
        (r for r in t.data if 1767 <= r.yr + (r.mo == 12) <= 2024), lambda r: (r.yr + (r.mo == 12), r.mo in (1, 2, 12))
    )

    def rate(g):
        return sum(r.p for r in g) / (10 * sum(r.days for r in g))

    contrast = {y: rate(totals[y, True]) - rate(totals[y, False]) for y in range(1767, 2025)}
    t.add(
        dict(
            positive=sum(x > 0 for x in contrast.values()),
            early=mean(x for y, x in contrast.items() if y <= 1866),
            recent=mean(x for y, x in contrast.items() if y >= 1925),
            slope=100 * slope(list(contrast), list(contrast.values())),
            reverse=sum(
                (sum(r.p for r in totals[y, True]) > sum(r.p for r in totals[y, False])) != (x > 0)
                for y, x in contrast.items()
            ),
        ),
        """with a as (select yr+(mo=12) as y,mo in (12,1,2) as w,sum(p) as q,sum(days) as n
          from t group by y,w having count(*)=3),b as (
          select y,sum(case when w then q else -q end) as delta,
          sum(case when w then 0.1*q/n else -0.1*q/n end) as d from a group by y having count(*)=2)
          select sum(d>0),avg(case when y<=1866 then d end),avg(case when y>=1925 then d end),
          100*(avg(y*d)-avg(y)*avg(d))/(avg(y*y)-avg(y)*avg(y)),sum((delta>0)<>(d>0)) from b""",
        "区域月降水p为0.1 mm，days为当月天数。对1767–2024每年，冬季取上年12月与当年1、2月，夏季当年6–8月。"
        "以季总量除季总天数求日均(mm/日)，冬减夏为D。报D>0年数positive、1767–1866及1925–2024各自D均值early、recent、"
        "D对年份带截距最小二乘每百年变化slope，以及改用季总量判冬严格大于夏时真假改变的年数reverse。能据此归因于冬季暴雨增强吗？",
        "说明跨年冬季配对和季长、闰日对日均及总量判据的影响。",
        "联系早晚均值与斜率评价季节对比，不把差值趋势等同冬季自身变化。",
        "湿日频率和单日强度都能改变日均，月总量不识别极端强度。",
        "用同质日值分解冬夏湿日率和强度尾部，指出何种变化会支持或排除冬季强降水解释。",
    )

    t = Table("ewp", "yr mo p", ((y, m, p) for y, m, p in series if y >= 1961))

    def flags(start):
        base = grouped((r for r in t.data if start <= r.yr < start + 30), lambda r: r.mo)
        return {(r.yr, r.mo) for r in t.data if r.yr >= 1991 and r.p * 60 > 3 * sum(x.p for x in base[r.mo])}

    a, b = flags(1961), flags(1991)
    t.add(
        dict(
            fixed=len(a),
            concurrent=len(b),
            shared=len(a & b),
            lost=len(a - b),
            gained=len(b - a),
            later=sum(y > 2020 for y, m in a ^ b),
        ),
        """with a as (select mo,sum(p) filter(where yr between 1961 and 1990) as u,
          sum(p) filter(where yr between 1991 and 2020) as v from t group by mo),
          b as (select yr,20*p>u as x,20*p>v as z from t join a using(mo) where yr>=1991)
          select sum(x),sum(z),sum(x*z),sum(x and not z),sum(z and not x),sum(yr>2020 and x<>z) from b""",
        "月降水p单位0.1 mm，以同历月30年均值的1.5倍为阈，严格超过才标偏湿。评价1991–2024各月。"
        "报用1961–1990固定基准的标记数fixed和改用1991–2020基准的标记数concurrent、共同数shared、"
        "换基准丢失数lost和新增数gained、仅2021–2024判定不一致数later。能否用两套回算直接比较实时异常识别能力？",
        "用交集及增减说明净计数变化不反映所有换标月份。",
        "固定旧基准与较新气候参照的问题不同，阈值变化不等于降水本身改变。",
        "1991–2020既用于估计又用于评价，回算含未来信息；区分之后共同外样本。",
        "以只用过去的滚动基准做前向检验并对照独立异常指标，给出何种结果改变基准选择。",
    )


def igrf():
    source(
        "igrf14",
        "igrf",
        "地球磁场",
        "IAGA International Geomagnetic Reference Field 14",
        "IAGA Working Group V-MOD via NOAA NCEI",
        URL["igrf"],
        "Credit IAGA IGRF-14 and NOAA NCEI. Field models derived from observations, not direct measurements.",
        "Schmidt semi-normalized coefficients in nT. kind=0 for g, 1 for h. Use common supported degrees only. "
        "2025–30 secular variation restricted to degree 8 and labelled as projection.",
    )
    lines = raw("igrf")
    dates = [int(float(s)) for s in lines[3].split()[3:-1]]
    assert dates == list(range(1900, 2026, 5))
    data = []
    for line in lines[4:]:
        k, n, m, *values = line.split()
        assert k in {"g", "h"} and len(values) == 27
        data.append((int(k == "h"), int(n), int(m), *values))

    t = Table("igrf14", "yr g10 g11 h11", ((y, *(r[3 + i] for r in data[:3])) for i, y in enumerate(dates)))

    def level(r):
        return math.hypot(r.g10, r.g11, r.h11)

    def angle(r):
        return math.degrees(math.acos(abs(r.g10) / level(r)))

    changes = [(r.yr, level(r) - level(s)) for s, r in pairwise(t.data)]
    end, drop = min(changes, key=lambda kv: (kv[1], kv[0]))
    t.add(
        dict(
            start=level(t.data[0]),
            finish=level(t.data[-1]),
            tilt=angle(t.data[-1]) - angle(t.data[0]),
            fastest=end,
            change=drop,
            rises=sum(v > 0 for _, v in changes),
        ),
        """with a as (select yr,g10,sqrt(g10*g10+g11*g11+h11*h11) as d from t),
          b as (select yr,d,d-lag(d) over(order by yr) as gap,acos(abs(g10)/d)*180/pi() as angle from a)
          select max(case when yr=1900 then d end),max(case when yr=2025 then d end),
          max(case when yr=2025 then angle end)-max(case when yr=1900 then angle end),
          (select yr from b where gap is not null order by gap,yr limit 1),min(gap),sum(gap>0) from b""",
        "IGRF14地磁一阶系数(nT)的欧氏范数记D，轴倾角定义为acos(|g10|/D)。报1900和2025的D为start、finish，"
        "倾角末减初tilt（度）。考察全部相邻五年D增量，报最小增量对应终年fastest（并列取早）、该有符号增量change及增量为正次数rises。"
        "能否由这些结果断言每地场强同步变化或轴向极性翻转？",
        "比较端点和五年增量，区分长期方向与局部速率变化。",
        "区分范数、方向及轴向符号，绝对值倾角本身不能证明极性反转。",
        "非偶极项及空间投影使局地总场可与偶极强度不同步。",
        "用独立长期地磁台站及矢量场重建分区复核，说明何种符号或空间差异改变判断。",
    )

    t = Table(
        "igrf14", "yr kind n m c", ((y, *r[:3], r[i + 3]) for i, y in enumerate(dates) if y >= 2000 for r in data)
    )

    def spectrum(r, h):
        return (r.n + 1) * r.c**2 * (6371.2 / (6371.2 + h)) ** (2 * r.n + 4)

    def fraction(y, h, lo):
        seq = [r for r in t.data if r.yr == y]
        return sum(spectrum(r, h) for r in seq if r.n >= lo) / sum(spectrum(r, h) for r in seq)

    t.add(
        dict(
            ground=fraction(2025, 0, 2),
            high=fraction(2025, 500, 2),
            ppm_ground=1e6 * fraction(2025, 0, 9),
            ppm_high=1e6 * fraction(2025, 500, 9),
            max_year=max(dates[-6:], key=lambda y: fraction(y, 0, 2)),
        ),
        """with x as (select yr,n,(n+1)*c*c as p from t),
          y as (select *,p*pow(6371.2/6871.2,2*n+4) as q from x),
          s as (select yr,1.0*sum(p*(n>=2))/sum(p) as a,sum(q*(n>=2))/sum(q) as b,
          1e6*sum(p*(n>=9))/sum(p) as u,1e6*sum(q*(n>=9))/sum(q) as v from y group by yr)
          select a,b,u,v,(select yr from s order by a desc,yr limit 1) from s where yr=2025""",
        "地磁模型每行一个系数c(nT)，kind、n、m区分类型、阶次与序号。定义高度h(km)行功率=(n+1)c²[6371.2/(6371.2+h)]^(2n+4)，同年对所有行加总。"
        "求2025年n≥2占总功率比例，在h=0、500分别为ground、high；再求n≥9占总功率的百万分数ppm_ground、ppm_high（比例乘10^6）。"
        "报全表地表n≥2占比最大年份max_year（并列取早）。高空功率较弱是否说明高阶结构随时间消失？",
        "联系两组份额说明不同阶次的相对衰减差异。",
        "解释径向因子指数随阶次增加，高阶短尺度信号向上延拓衰减更强。",
        "同年高度滤波不是时间演化，年度份额还受总功率变化及模型截断影响。",
        "以相同高度、共同分辨率和独立重复观测检验绝对分阶功率，说明何种跨期结果才支持结构减弱。",
    )

    t = Table("igrf14", "kind n m c sv", ((*r[:3], *r[-2:]) for r in data if r[1] <= 8))

    def energy(x):
        return sum((r.n + 1) * (r.c + x * r.sv) ** 2 for r in t.data) / 1e6

    linear = sum(10 * (r.n + 1) * r.c * r.sv for r in t.data) / 1e6
    t.add(
        dict(
            initial=energy(0),
            projected=energy(5),
            linear=linear,
            quadratic=energy(5) - energy(0) - linear,
            increasing=sum(abs(r.c + 5 * r.sv) > abs(r.c) for r in t.data),
            dipole=sum(2 * ((r.c + 5 * r.sv) ** 2 - r.c**2) for r in t.data if r.n == 1) / 1e6,
        ),
        """with x as (select *,c+5*sv as f,(n+1)/1e6 as w from t)
          select sum(w*c*c),sum(w*f*f),sum(2*w*c*(f-c)),sum(w*(f-c)*(f-c)),sum(abs(f)>abs(c)),
          sum(case when n=1 then w*(f*f-c*c) end) from x""",
        "地磁主场模型n≤8的2025系数c(nT)及预测年变sv(nT/年)。假设5年线性外推，定义P=Σ(n+1)c²/10^6，单位μT²。"
        "报2025的initial与2030外推的projected、P增量展开后一次交叉项linear与二次项quadratic（均包含时间因子）、"
        "绝对值严格增加的系数数increasing和仅n=1对P增量的贡献dipole。为何线性系数变化对应非线性功率，能把结果视作2030实测吗？",
        "结合初末功率及分解说明平方产生交叉项和非负二次项。",
        "系数绝对值增加个数不决定总功率方向，需考虑背景幅度、阶权和偶极贡献。",
        "年变外推是给定截断与变化率下的预测，非实测且可能漏掉加速度。",
        "以独立未来时期场解或较早版本回报检验同阶同单位功率，说明何种预测误差要求放弃线性假设。",
    )

    t = Table(
        "igrf14",
        "yr kind n m c",
        ((y, *r[:3], r[3 + i]) for i, y in enumerate(dates) if 1945 <= y <= 2020 for r in data if r[1] <= 10),
    )
    losses = defaultdict(lambda: [0.0, 0.0])
    for seq in grouped(t.data, lambda r: (r.kind, r.n, r.m)).values():
        for a, b, c in zip(seq, seq[1:], seq[2:]):
            losses[c.yr][0] += (c.n + 1) * (c.c - b.c) ** 2
            losses[c.yr][1] += (c.n + 1) * (c.c - 2 * b.c + a.c) ** 2
    t.add(
        dict(
            targets=len(losses),
            persistence=math.sqrt(mean(v[0] for v in losses.values())),
            extrapolated=math.sqrt(mean(v[1] for v in losses.values())),
            wins=sum(b < a for a, b in losses.values()),
            worst=max(losses, key=lambda k: losses[k][1]),
            latest=math.sqrt(losses[2020][1]),
        ),
        """with x as (select yr,n,c,lag(c) over w as p,lag(c,2) over w as q from t
          window w as (partition by kind,n,m order by yr)),a as (
          select yr,sum((n+1)*pow(c-p,2)) as s,sum((n+1)*pow(c-2*p+q,2)) as v from x where q is not null group by yr)
          select count(*),sqrt(avg(s)),sqrt(avg(v)),sum(v<s),(select yr from a order by v desc,yr limit 1),
          sqrt(max(case when yr=2020 then v end)) from a""",
        "地磁回溯场解每5年一期，同(kind,n,m)对应同一系数c(nT)。每个有连续前两期的年份为一次目标。"
        "以预测值取上期、取2×上期−上上期两法比较。每目标损失为全系数Σ(n+1)×(预测−实际)²。"
        "报目标数targets、两法先平均损失再开方persistence、extrapolated、后法严格胜的期数wins、后法损失最大年份worst（并列取早）及后法2020损失平方根latest。"
        "能否把回溯优势直接当作实时外推优势？",
        "结合总体损失与逐期胜数评价线性外推并说明少数大误差的影响。",
        "识别同系数跨期配对及重叠窗口依赖，目标数不等于独立重复数。",
        "回溯场解可能共同拟合或平滑并使用未来资料，历史误差不等于实时误差。",
        "冻结历史发布版本按当时可得资料前向回测，对照独立后续观测，说明何种相对损失会改变方法选择。",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Require all source files in build/horizon/nature/raw")
    fetch(parser.parse_args().offline)
    for generate in (moments, ghcn, meteorites, eruptions, pulsars, rrlyrae, ewp, igrf):
        generate()
    counts = Counter(r["sourceId"] for r in CASES)
    if (
        len(CASES) != 35
        or len(counts) != len(PROVENANCE)
        or len(counts) < 8
        or max(counts.values()) > 5
        or any(len(set(r[key] for r in CASES)) != len(CASES) for key in ("id", "sha256", "questionSha256"))
    ):
        raise ValueError("Incomplete or duplicated tasks")
    for name, data in (("manifest", CASES), ("provenance", list(PROVENANCE.values()))):
        write(name + ".json", (json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode())
    print(
        json.dumps(
            dict(
                tasks=len(CASES),
                sources=len(counts),
                rows=sum(c["rows"] for c in CASES),
                verified=sum(len(c["expected"]) for c in CASES),
            )
        )
    )


if __name__ == "__main__":
    main()
