#!/usr/bin/env python3
"""Build the natural science confirmation set, checking each projection independently in SQLite."""

import argparse
import csv
import gzip
import hashlib
import io
import json
import math
import sqlite3
import subprocess
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict, namedtuple
from datetime import date
from operator import attrgetter
from pathlib import Path
from statistics import fmean as avg
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/confirmation/nature"
CACHE = OUT / "cache"
NOAA = "https://library.noaa.gov/blogs/news-research-highlights/question-of-the-quarter-noaacopyright"
NASA = "https://eclipse.gsfc.nasa.gov/SEcat5/SEcatalog.html"
CC = "https://creativecommons.org/licenses/by/4.0/"
UCI = "https://archive.ics.uci.edu/static/public/"
SOURCES, CASES = {}, []
STATIONS = [72503014732, 74486094789, 72502014734, 72505394728, 72508014740, 72507014765]


def source(
    key,
    subject,
    name,
    creator,
    page,
    changes,
    files,
    license="US federal observations and products (US public domain)",
    terms=NOAA,
):
    SOURCES[key] = dict(
        sourceId="confirmation-nature-" + key,
        domain=subject,
        sourceName=name,
        creator=creator,
        url=page,
        license=license,
        licenseUrl=terms,
        transformations=changes,
        files=[dict(file=f, url=u, sha256=HASH[f]) for f, u in files.items()],
    )


def sources():
    source(
        "magic",
        "高能天体物理",
        "MAGIC Gamma Telescope",
        "R. Bock (2004), UCI Machine Learning Repository",
        "https://doi.org/10.24432/C52C8B",
        "取模拟事件原始特征，按文件序编号，g/h 分别编码 1/0。",
        {"magic.zip": UCI + "159/magic+gamma+telescope.zip"},
        "CC BY 4.0",
        CC,
    )
    source(
        "fire",
        "火生态统计",
        "Forest Fires",
        "P. Cortez and A. Morais (2007), UCI Machine Learning Repository",
        "https://doi.org/10.24432/C5D88D",
        "全体事件，保留原始零值与重复记录，月份转数字，面积转百分之一公顷。",
        {"forest.zip": UCI + "162/forest+fires.zip"},
        "CC BY 4.0",
        CC,
    )
    source(
        "cover",
        "地形制图",
        "Covertype",
        "J. Blackard (1998), UCI Machine Learning Repository",
        "https://doi.org/10.24432/C50K5N",
        "按荒野区选取像元，解码地表与区域类别，不按标签筛选。",
        {"cover.zip": UCI + "31/covertype.zip"},
        "CC BY 4.0",
        CC,
    )
    source(
        "eclipse",
        "天体力学",
        "Five Millennium Catalog of Solar Eclipses",
        "Eclipse Predictions by Fred Espenak (NASA's GSFC)",
        NASA,
        "保留天文年编号，食型取首字母，食带宽度、持续时间按题目筛选。",
        {"eclipse.csv": "https://eclipse.gsfc.nasa.gov/eclipse_besselian_from_mysqldump2.csv"},
        "Reproduction permitted with the specified acknowledgement",
        NASA,
    )
    source(
        "surfrad",
        "地表辐射",
        "SURFRAD Table Mountain",
        "NOAA GML",
        "https://gml.noaa.gov/grad/surfrad/",
        "2021 年第 166 至 168 个 UTC 日，非零质量码置空，保留负测值。",
        {
            f"surfrad{i or ''}.dat": f"https://gml.noaa.gov/aftp/data/radiation/surfrad/Boulder_CO/2021/tbl21{day}.dat"
            for i, day in [(0, 166), (2, 167), (3, 168)]
        },
    )
    source(
        "omni",
        "空间等离子体",
        "OMNI2 hourly 2020",
        "NASA GSFC/SPDF OMNIWeb, Wind and ACE teams",
        "https://omniweb.gsfc.nasa.gov/html/ow_data.html",
        "2020 年逐时行星际磁场和太阳风产品，缺测码转空，不用地磁台指数。",
        {"omni.dat": "https://spdf.gsfc.nasa.gov/pub/data/omni/low_res_omni/omni2_2020.dat"},
        "NASA open heliophysics data with attribution",
        "https://science.nasa.gov/wp-content/uploads/2023/08/hpd-data-policy-final-20230202.pdf",
    )
    source(
        "gsod",
        "区域气候",
        "Global Summary of the Day 2021",
        "NOAA NCEI",
        "https://www.ncei.noaa.gov/data/global-summary-of-the-day/access/2021/",
        "美国东北部六站按原日标签配对，1 至 6 号对应来源文件顺序。温度保留至 0.1 °F，降水仅用 G 码。",
        {
            f"gsod{n if n > 1 else ''}.csv": f"https://www.ncei.noaa.gov/data/global-summary-of-the-day/access/2021/{station}.csv"
            for n, station in enumerate(STATIONS, 1)
        },
    )
    source(
        "storm",
        "强对流气象",
        "Storm Events 2019",
        "NOAA NWS / NCEI",
        "https://www.ncei.noaa.gov/stormevents/",
        "只投影 NWS 事件类型、过程及报告编号、时间和量值，不含叙述、人员、住址或精确坐标。",
        {
            "storm.csv.gz": "https://www.ncei.noaa.gov/pub/data/swdi/stormevents/csvfiles/StormEvents_details-ftp_v1.0_d2019_c20260323.csv.gz"
        },
    )
    source(
        "igra",
        "高空气象",
        "IGRA 2.2 Athens, Georgia",
        "NOAA NCEI",
        "https://www.ncei.noaa.gov/products/weather-balloon/integrated-global-radiosonde-archive",
        "USM00072311 站，1970–1989 年 UTC 00/12 时标准气压层。剔除重复层，测值缺测码置空，保留源表精度。",
        {
            "USM00072311-data.txt": "https://www.ncei.noaa.gov/pub/data/igra/data/data-por/USM00072311-data.txt.zip"
        },
    )
    SOURCES["igra"]["files"][0].update(
        initialArchiveSha256="6f17e17d71d314f82da1d7bcf2661a97e0383fadc1ead85e40f413c3a19a1eda",
        hashScope="USM00072311-data.txt (uncompressed)",
    )


HASH = {
    "cover.zip": "89a975c2457cd48e824238ae43c5a3cb762e42c4b4078d9b44a4514055105f6d",
    "eclipse.csv": "44460be3ed5a5c69a7627af6ffa875c82c70872f067e2907d20b49068e792b44",
    "forest.zip": "abd40d6142b5e30fea73ff7292f91dcdd8b64bf3b3f36e20f96c37f5d14f06fb",
    "gsod.csv": "059110f5ff7c50488f26800a8122a673df42a8b0a59a047c7671a57ee8736c66",
    "gsod2.csv": "177ac375d171bf5426279b22a62efb23de0558fb207214ef48d2a20da31a6cd2",
    "gsod3.csv": "ea2507451f8993ff75354c21664fcb44fff807097a55324466ff48686ab0eeb0",
    "gsod4.csv": "c834178cd62e4cff8236e2c3b793f74765c694bd5a2f27714c9ec315ff9f7075",
    "gsod5.csv": "221ca11d12e58b190afbc6ec1f083c64dfe97649e5f441cc380aee9078820bf7",
    "gsod6.csv": "9a74a0651327139b98dcdc2f39b467f26ce207ec06b8fe8924c91e1b84aee82f",
    "USM00072311-data.txt": "dd2da4d3e71e5b7dcafa6dc667ae3657610f786438c044cd01c66e35db1cc360",
    "magic.zip": "252e0a78333c108d0ea54537b61154aa781e95a15675e65ddf9b76993617191d",
    "omni.dat": "11c2de98f1fd1ebe0156ca36c439fd4063d28c95e3706ec8752e7f59eea41700",
    "storm.csv.gz": "f5043ecc776818b0feffdf1e0fcbaf63329db0635eab1057c7b8ba00ef332e3b",
    "surfrad.dat": "bcaf1dc3e9cf0d142716d59f2f8118ea64ec7606ad71c71c0487cadb6d060076",
    "surfrad2.dat": "ade3d6385ea1ef33325783d1f820dab939f670f09530c2431ddb1b75f39d0fdd",
    "surfrad3.dat": "fd3ec130cc84023ff6d1ee18ca9778af4eb37c620d750a1b5bb350b8d754dcfa",
}


def sha(blob):
    return hashlib.sha256(blob).hexdigest()


def fetch(offline):
    CACHE.mkdir(parents=True, exist_ok=True)
    for s in SOURCES.values():
        for item in s["files"]:
            p = CACHE / item["file"]
            if p.exists():
                blob = p.read_bytes()
            elif offline:
                raise FileNotFoundError(p)
            else:
                blob = subprocess.check_output(
                    [
                        "curl",
                        "-q",
                        "-fsSL",
                        "--proto",
                        "=https",
                        "--proto-redir",
                        "=https",
                        "--retry",
                        "2",
                        "--max-time",
                        "150",
                        "--max-filesize",
                        "30000000",
                        item["url"],
                    ]
                )
                # The IGRA station file is archived again daily, even for retired stations.
                if p.name == "USM00072311-data.txt":
                    with ZipFile(io.BytesIO(blob)) as z:
                        if z.namelist() != [p.name] or z.getinfo(p.name).file_size > 70000000:
                            raise ValueError("Unexpected IGRA archive")
                        blob = z.read(p.name)
            if sha(blob) != item["sha256"]:
                raise ValueError(f"Unexpected input: {p} {sha(blob)}")
            if not p.exists():
                with p.open("xb") as dest:
                    dest.write(blob)


def rows(fields, data):
    row = namedtuple("Row", fields)
    return [row(*r) for r in data]


def groups(items, key, val=lambda r: r):
    d = defaultdict(list)
    for r in items:
        d[key(r)].append(val(r))
    return d


def check(tid, text, fields, sql, expected):
    db = sqlite3.connect(":memory:")
    try:
        for f in ("exp", "log", "sin", "cos", "radians", "sqrt", "atan2"):
            db.create_function(f, 2 if f == "atan2" else 1, getattr(math, f))
        db.execute("CREATE TABLE t (" + ",".join(x + " NUMERIC" for x in fields) + ")")
        reader = csv.reader(io.StringIO(text))
        if next(reader) != fields:
            raise ValueError(tid)
        db.executemany(
            "INSERT INTO t VALUES (" + ",".join("?" * len(fields)) + ")",
            ([v or None for v in r] for r in reader),
        )
        (result,) = db.execute(sql).fetchall()
        for (k, v), w in zip(expected.items(), result, strict=True):
            if not (v == w if type(v) is int else math.isclose(v, w, rel_tol=1e-12, abs_tol=1e-8)):
                raise ValueError((tid, k, v, w))
    finally:
        db.close()


def task(key, data, fields, expected, sql, body, *rubric):
    tid = f"n{len(CASES) + 1:02d}"
    question = (
        "请对附件整表计算，不抽样，中间步骤不舍入。"
        + body
        + "只返回一个 JSON 对象，数值键为 "
        + "、".join(expected)
        + "，另给字符串键 diagnosis，用中文说明判断、证据、局限和验证方案。计数用整数，其余数值至少保留六位小数或给出原值。"
    )
    fields = fields.split()
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(fields)
    writer.writerows(map(attrgetter(*fields), data))
    text = buf.getvalue()
    raw = text.encode("utf8")
    if not (
        4 <= len(expected) <= 7
        and len(set(rubric)) == len(rubric) == 4
        and 0 < len(data) <= 600000
        and len(question) <= 1500
        and len(raw) < 12 * 1024**2
        and csv.Sniffer().has_header(text[:8192])
        and all(k in body for k in expected)
    ):
        raise ValueError(tid)
    check(tid, text, fields, sql, expected)
    (OUT / f"{tid}.csv").write_bytes(raw)
    CASES.append(
        dict(
            id=tid,
            **{k: SOURCES[key][k] for k in ("domain", "sourceId", "sourceName", "url")},
            csv=tid + ".csv",
            rows=len(data),
            sha256=sha(raw),
            question=question,
            questionSha256=sha(question.encode()),
            expected=expected,
            tolerance={k: 0 if type(v) is int else 1e-6 for k, v in expected.items()},
            rubric=rubric,
        )
    )
    print(tid, len(data), flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--offline", action="store_true")
    sources()
    fetch(p.parse_args().offline)
    for generate in (magic, fire, cover, eclipse, surfrad, omni, gsod, storm, igra):
        generate()
    counts = Counter(r["sourceId"] for r in CASES)
    if (
        len(counts) != len(SOURCES)
        or max(counts.values()) > 5
        or any(len({r[k] for r in CASES}) != 35 for k in ("sha256", "questionSha256"))
    ):
        raise ValueError("incomplete or duplicate tasks")
    for s in SOURCES.values():
        s["tables"] = [
            {k: r[k] for k in ("id", "csv", "rows", "sha256", "questionSha256")}
            for r in CASES
            if r["sourceId"] == s["sourceId"]
        ]
    for name, v in [("manifest", CASES), ("provenance", list(SOURCES.values()))]:
        (OUT / (name + ".json")).write_bytes(
            (json.dumps(v, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()
        )
    print(len(CASES), "tasks,", len(counts), "sources,", sum(r["rows"] for r in CASES), "rows")


def magic():
    with ZipFile(CACHE / "magic.zip") as z:
        d = rows(
            "event major minor light alpha radius signal",
            (
                (i, *map(float, a[:3] + a[8:10]), int(a[-1] == "g"))
                for i, a in enumerate(csv.reader(z.read("magic04.data").decode().splitlines()), 1)
            ),
        )
    label = "切伦科夫望远镜模拟事件，signal 为1代表伽马，0为强子背景，alpha 为像长轴对指源方向的夹角（度）。"
    train = [r for r in d if r.event % 5]
    test = [r for r in d if not r.event % 5]

    def rates(data, a, b):
        count = Counter(r.signal for r in data if r.alpha <= a and r.minor <= b)
        total = sum(r.signal for r in data)
        return count[1] / total, count[0] / (len(data) - total)

    candidates = []
    for a in (3, 6, 9, 12, 15, 18):
        for b in (12, 18, 24, 30):
            t, f = rates(train, a, b)
            if f <= 0.05:
                candidates.append((-t, f, a, b))
    _, _, a, b = min(candidates)
    t, f = rates(test, a, b)
    task(
        "magic",
        d,
        "event alpha minor signal",
        dict(angle=a, width=b, eff=t, leak=f, purity=t / (t + 49 * f)),
        """with grid as (select x.column1 a,y.column1 b from (values(3),(6),(9),(12),(15),(18)) x
         cross join (values(12),(18),(24),(30)) y), fit as (select a,b,
         sum(signal*(alpha<=a and minor<=b)) s,sum((1-signal)*(alpha<=a and minor<=b)) h,sum(1-signal) n
         from grid cross join t where event%5<>0 group by a,b having 20*h<=n order by s desc,h,a,b limit 1),
         test as (select a,b,avg(case when signal=1 then alpha<=a and minor<=b end) u,
         avg(case when signal=0 then alpha<=a and minor<=b end) v from fit,t where event%5=0)
         select a,b,u,v,u/(u+49*v) from test""",
        label
        + "按编号 event 能否被5整除分组，能整除的只作验证。训练中保留 alpha≤angle 且短轴 minor（毫米）≤width 的事件，angle 从3、6、9、12、15、18选，width 从12、18、24、30选。在背景保留率≤5%下最大化伽马保留率，并列依次选背景保留率小、angle 小、width 小者。报两阈值及冻结后验证集伽马和背景各自保留率 eff、leak。假设实际伽马先验仅2%且类内保留率可迁移，报入选中的伽马比例 purity。只有验证 leak≤5% 且 purity≥20%才接受。逐项判断，解释先验对纯度的影响以及模拟保留率为何可能不适用于实测，给出独立实测复核。",
        "对照两个验证门槛作决定。",
        "说明稀少目标会被数量多的背景污染，纯度依赖先验。",
        "说明模拟到实测时类内保留率可能变化的原因。",
        "提出冻结规则后以独立观测核查背景泄漏或纯度的办法。",
    )

    def pairs(g):
        b = sorted(r.alpha for r in g if not r.signal)
        s = [r.alpha for r in g if r.signal]
        return len(s) * len(b), sum(2 * len(b) - bisect_left(b, x) - bisect_right(b, x) for x in s)

    alln, allp = pairs(d)
    bins = groups(d, lambda r: int(r.light * 2))
    local = [(x, y) for x, y in map(pairs, bins.values()) if x]
    task(
        "magic",
        d,
        "light alpha signal",
        dict(
            allPairs=alln,
            overall=allp / (2 * alln),
            within=sum(x for x, y in local),
            conditional=sum(y for x, y in local) / (2 * sum(x for x, y in local)),
            weak=sum(5 * y < 7 * x for x, y in local),
        ),
        """with x as (select cast(light*2 as integer) g,alpha,signal from t union all select -1,alpha,signal from t),
         a as (select g,alpha,sum(signal) s,sum(1-signal) b from x group by g,alpha),
         z as (select *,sum(b) over(partition by g order by alpha desc) h from a),
         k as (select g,sum(s)*sum(b) n,sum(s*(2*h-b)) m from z group by g)
         select max(case when g=-1 then n end),max(case when g=-1 then 0.5*m/n end),
         sum(case when g>=0 then n end),0.5*sum(case when g>=0 then m end)/sum(case when g>=0 then n end),
         sum(g>=0 and n>0 and 5*m<7*n) from k""",
        label
        + "light 是光量的十进对数。把每个伽马和每个背景各配一次，伽马 alpha 更小记1分，相同记0.5，否则0。报总对数 allPairs 和平均分 overall。再以 floor(2×light) 为亮度层，只留同层配对，报对数 within、按对等权的平均分 conditional、层内平均分严格低于0.70的有配对层数 weak。判断是否每个可评层都达标。解释总体分数和受限分数为何可不同、配对能否当作独立重复，设计稳健性检验。",
        "按弱层数判断是否全部达到0.70。",
        "说明跨亮度对被排除或层权重由两类数量乘积决定。",
        "指出同一事件反复参与配对导致相关。",
        "提出按原事件或更高独立单位重抽样、另取数据复核等可行方案。",
    )

    def estimate(g):
        on = sum(r.alpha < 10 for r in g)
        off = sum(30 <= r.alpha < 80 for r in g)
        truth = sum(r.alpha < 10 and r.signal for r in g)
        return on, off, truth

    on, off, true = estimate(d)
    bon, boff, _ = estimate([r for r in d if not r.signal])
    task(
        "magic",
        d,
        "alpha signal",
        dict(on=on, off=off, known=true, excess=on - off / 5, shape=bon - boff / 5, spill=(off - boff) / 5),
        """select sum(alpha<10),sum(alpha>=30 and alpha<80),sum(signal*(alpha<10)),
         sum((alpha<10)-0.2*(alpha>=30 and alpha<80)),
         sum((1-signal)*((alpha<10)-0.2*(alpha>=30 and alpha<80))),
         sum(signal*(alpha>=30 and alpha<80))/5. from t""",
        label
        + "以 [0,10) 为信号窗，[30,80) 为背景侧窗。报各窗总数 on、off 和信号窗内伽马真数 known。按角宽外推，超额 excess=on−off/5。另报只代入强子计算的同式残差 shape、侧窗伽马数除以5所得 spill。若相对 known 的绝对误差≤3%才可就本表接受该扣底法。判定并核对偏差分解，说明扣底法对背景角分布和侧窗信号的假设，以及模拟组分变化的风险，提出检验。",
        "按相对误差对照3%作判断。",
        "说明 excess−known=shape−spill 或等价分解。",
        "指出该方法依赖背景按角宽缩放及侧窗少信号，组分变化会影响偏差。",
        "提出独立空场、已知信号注入、变侧窗等能检验偏差来源的方案。",
    )

    def outside(r):
        return (
            math.hypot(
                r.radius + r.major * math.cos(math.radians(r.alpha)),
                r.major * math.sin(math.radians(r.alpha)),
            )
            > 300
        )

    chosen = [r for r in d if outside(r)]
    task(
        "magic",
        d,
        "radius major alpha signal",
        dict(
            center=sum(r.radius > 300 for r in d),
            edge=len(chosen),
            bound=sum(r.radius + r.major > 300 for r in d),
            gamma=sum(r.signal for r in chosen) / sum(r.signal for r in d),
            hadron=sum(1 - r.signal for r in chosen) / sum(1 - r.signal for r in d),
        ),
        """select sum(radius>300),sum(h>90000),sum(radius+major>300),avg(case when signal then h>90000 end),
         avg(case when not signal then h>90000 end) from (select *,radius*radius+major*major+
         2*major*radius*abs(cos(radians(alpha))) h from t)""",
        label
        + "radius 是像心离光轴的距离，major 是长轴尺度，均为毫米。用沿长轴从像心向两侧各走一个 major 的线段近似像。视场半径300毫米。报仅按像心越界数 center、任一端点越界数 edge 和用 radius+major>300 标记的上界数 bound；越界指严格大于，端点较大半径平方为 radius²+major²+2×radius×major×|cos(alpha)|。报各类中端点越界比例 gamma、hadron。若两比例绝对差超过0.05，否决把端点删选视为类别中性。判断、解释上界与模型误差，说明如何用原始相机图像复核。",
        "比较两类比例差并按门槛决定。",
        "说明长轴不沿径向时半径与尺度直接相加会高估最远端。",
        "指出有限线段忽略的至少一种真实图像特性。",
        "提出用原始像素、不同视场图像或相机响应模拟核查边缘损失的方法。",
    )


def fire():
    with ZipFile(CACHE / "forest.zip") as z:
        d = rows(
            "x y month humidity area",
            (
                (
                    int(r["X"]),
                    int(r["Y"]),
                    "jan feb mar apr may jun jul aug sep oct nov dec".split().index(r["month"]) + 1,
                    int(r["RH"]),
                    round(100 * float(r["area"])),
                )
                for r in csv.DictReader(z.read("forestfires.csv").decode().splitlines())
            ),
        )
    label = "葡萄牙公园火情事件表，area 是记录过火面积（0.01公顷），保留零值和重复记录。"

    def decompose(g):
        p = [r.area for r in g if r.area > 0]
        return len(p) / len(g), avg(p) / 100

    a, b = decompose([r for r in d if r.month not in (8, 9)])
    c, e = decompose([r for r in d if r.month in (8, 9)])
    task(
        "fire",
        d,
        "month area",
        dict(
            off=a,
            summer=c,
            severity=e - b,
            delta=c * e - a * b,
            rate=(c - a) * (b + e) / 2,
            scale=(e - b) * (a + c) / 2,
        ),
        """with a as (select month in(8,9) hi,avg(area>0) p,avg(nullif(area,0))/100 m,avg(area)/100 y from t group by hi)
          select l.p,h.p,h.m-l.m,h.y-l.y,(h.p-l.p)*(h.m+l.m)/2,(h.m-l.m)*(h.p+l.p)/2 from a l,a h where h.hi>l.hi""",
        label
        + "按月份 month 分8至9月和其余月。每组均值（公顷）分解为正面积比例 p 乘以正值条件均值 m。报其余月和8至9月的 p 为 off、summer，后组减前组的 m 差 severity、全事件均值差 delta。按对称分解给出 rate=两组 p 差×两组 m 的简单平均、scale=两组 m 差×两组 p 的简单平均，面积量均报公顷。核对分解并按绝对贡献判断主导项；说明能否推断月份起火概率和大事件的影响，提出检验。",
        "核对分解相加并按绝对贡献说明哪一项主导。",
        "说明没有非火情暴露分母，不能估计起火概率。",
        "指出大面积事件会明显改变正值均值或其贡献。",
        "提出删极端值、稳健统计或独立时段复核等具体检验。",
    )

    by = groups(d, lambda r: (r.x, r.y))

    def gap(g):
        return (avg(r.area for r in g if r.humidity < 40) - avg(r.area for r in g if r.humidity >= 40)) / 100

    full = gap(d)
    estimates = {k: gap([r for r in d if (r.x, r.y) != k]) for k in by}
    i, j = min(by, key=lambda k: (-abs(estimates[k] - full), k))
    task(
        "fire",
        d,
        "x y humidity area",
        dict(
            raw=full,
            cells=len(by),
            low=min(estimates.values()),
            high=max(estimates.values()),
            switches=sum(v * full < 0 for v in estimates.values()),
            xcell=i,
            ycell=j,
        ),
        """with a as (select x,y,sum(area*(humidity<40)) f,sum(humidity<40) n,sum(area*(humidity>=40)) g,sum(humidity>=40) m from t group by x,y),
         b as (select sum(f) tf,sum(g) tg,sum(n) tn,sum(m) tm from a),
         c as (select x,y,(tf*1./tn-tg*1./tm)/100 base,((tf-f)*1./(tn-n)-(tg-g)*1./(tm-m))/100 v from a,b)
         select base,count(*) over(),min(v) over(),max(v) over(),sum(base*v<0) over(),x,y from c order by abs(base-v) desc,x,y limit 1""",
        label
        + "比较相对湿度 humidity<40% 与其余记录的每事件平均面积差（低湿减其余，公顷）。报全样本差 raw。以 (x,y) 为地图格，轮流删除一整格重算差值。报格数 cells、删格后差值最小 low 和最大 high、与 raw 异号的格数 switches、使差值相对 raw 的绝对变化最大的格坐标 xcell、ycell（并列先小 x 再小 y）。若删格后方向均相同才称方向稳健。评价稳健性，解释为何整格删除、湿度因果解读的限制，并提出验证方法。",
        "依据删格差值的符号判断方向是否稳健。",
        "指出同格事件可能相关或格内极端事件有杠杆作用。",
        "举出湿度与面积关联的混杂或选择机制。",
        "说明如何在独立区域、时期或可比条件下复核湿度关联。",
    )

    pred = []
    for k, test in by.items():
        train = [r.area / 100 for r in d if (r.x, r.y) != k]
        naive = math.expm1(avg(map(math.log1p, train)))
        pred.extend((r.area / 100, naive, avg(train)) for r in test)

    def err(j, loss):
        return avg(loss(r[j] - r[0]) for r in pred)

    task(
        "fire",
        d,
        "x y month area",
        dict(
            maeLog=err(1, abs),
            maeRaw=err(2, abs),
            mseLog=err(1, lambda x: x * x),
            mseRaw=err(2, lambda x: x * x),
            ratio=sum(r[1] for r in pred) / sum(r[0] for r in pred),
        ),
        """with a as (select x,y,area/100. v,log(1+area/100.) z from t), b as
         (select v,(sum(v) over()-sum(v) over w)/(count(*) over()-count(*) over w) m,
         exp((sum(z) over()-sum(z) over w)/(count(*) over()-count(*) over w))-1 g from a window w as(partition by x,y))
         select avg(abs(g-v)),avg(abs(m-v)),avg((g-v)*(g-v)),avg((m-v)*(m-v)),sum(g)/sum(v) from b""",
        label
        + "用公顷数 v，比较两种常数预测。每次留出整个地图格 (x,y)，对该格每条记录只用其他格全部记录预测。Log 预测 exp(mean(ln(1+v)))−1，Raw 预测 mean(v)，忽略月份 month。合并所有留出预测按事件等权，报两法平均绝对误差 maeLog、maeRaw，均方误差 mseLog、mseRaw（不开方），Log 预测总量除以实际总量 ratio。分别为降低典型绝对误差和降低平方损失选法。解释损失分歧、反变换偏差，提出不泄漏的总量校准验证。",
        "按两种损失分别选较优方案。",
        "说明平方损失对少量大误差惩罚更重。",
        "指出非线性反变换一般不还原算术均值并联系总量比。",
        "提出只用训练数据校准、在未参与校准的独立数据比较总量。",
    )


def cover():
    def records():
        with ZipFile(CACHE / "cover.zip") as z:
            for line in gzip.decompress(z.read("covtype.data.gz")).splitlines():
                r = line.split(b",")
                yield (
                    r[10:14].index(b"1") + 1,
                    *map(int, r[:5] + r[6:9:2]),
                    r[14:54].index(b"1") + 1,
                    int(r[54]),
                )

    d = rows("zone elev aspect slope horizontal vertical morning afternoon soil kind", records())
    label = "科罗拉多荒野区地形表，每行一个30米见方像元。"
    data = [r for r in d if r.zone != 1]

    def key(r):
        return (r.soil, r.elev // 100)

    source = Counter(key(r) for r in data if r.zone == 3)
    a = Counter(key(r) for r in data if r.zone == 2)
    b = Counter(key(r) for r in data if r.zone == 4)

    def support(z, n):
        return sum(v for k, v in z.items() if source[k] >= n) / sum(z.values())

    task(
        "cover",
        data,
        "zone elev soil",
        dict(
            north=support(a, 20),
            south=support(b, 20),
            loose=support(a + b, 1),
            pooled=support(a + b, 20),
            equal=(support(a, 20) + support(b, 20)) / 2,
        ),
        """with g as (select soil,elev/100 h,sum(zone=3) n,sum(zone=2) a,sum(zone=4) b from t group by soil,h),
         r as (select sum((n>=20)*a)*1./sum(a) u,sum((n>=20)*b)*1./sum(b) v,
         sum((n>0)*(a+b))*1./sum(a+b) w,sum((n>=20)*(a+b))*1./sum(a+b) z from g)
         select u,v,w,z,(u+v)/2 from r""",
        label
        + "zone 为区号。仅用3区建参照库，拟向2、4区推广。以土壤类别 soil 与 floor(海拔 elev 米/100) 联合为格。若格内参照像元≥20，该格目标像元视为有支持。分别报2区 north 和4区 south 的有支持像元比例、合并目标像元等权比例 pooled、两个区比例等权均值 equal，以及门槛放宽至≥1的合并比例 loose。仅当两区严格口径（≥20）均覆盖80%或以上才允许推广。判断，解释汇总权重、样本支持与准确性区别，提出补样验证。",
        "分别核查两区严格支持率并作推广判断。",
        "说明合并率受像元较多的区影响更大。",
        "指出格内有样本不能保证跨区关系不变或预测准确。",
        "提出面向稀疏区或无支持格补样并独立核验的方法。",
    )

    data = [r for r in d if r.zone < 3 and r.slope >= 10]
    z = [r for r in data if min(r.aspect, 360 - r.aspect) <= 30]
    naive = [r for r in z if r.aspect <= 30]
    x = avg(math.cos(math.radians(r.aspect)) for r in z)
    y = avg(math.sin(math.radians(r.aspect)) for r in z)

    def contrast(items):
        return avg(r.morning - r.afternoon for r in items)

    task(
        "cover",
        data,
        "zone aspect slope morning afternoon",
        dict(
            n=len(z),
            miss=len(z) - len(naive),
            direction=math.degrees(math.atan2(y, x)),
            linear=avg(r.aspect for r in z),
            full=contrast(z),
            naive=contrast(naive),
        ),
        """select count(*),sum(aspect>30),atan2(sum(sin(radians(aspect))),sum(cos(radians(aspect))))/radians(1),
         avg(aspect),avg(morning-afternoon),avg(case when aspect<=30 then morning-afternoon end)
         from t where aspect<=30 or aspect>=330""",
        label
        + "仅含1、2区坡角 slope≥10°。aspect 是从正北顺时针的坡向角（度），morning 和 afternoon 是9时、15时地形阴影指数。北向为距正北≤30°。报北向像元数 n、误用 aspect≤30 漏掉的个数 miss。对完整北向组报圆周均向 direction（atan2(平均正弦,平均余弦)，度，−180至180）、源角度的算术均值 linear。报完整及误选组上午减下午指数的像元平均差 full、naive。若 |full−naive|>5则弃用误选口径。判断，解释均向算法与阴影偏差，并说明怎样验证实际受光差异。",
        "按指数差异相对5的门槛判断。",
        "解释角度跨零点使普通算术均值失真。",
        "说明漏掉西北侧坡向可能系统性偏向晨光或午后光。",
        "提出用辐射观测、独立地形光照模型等复核实际光照。",
    )

    data = [r for r in d if r.zone in (2, 4)]

    def impurity(g):
        return 1 - sum((v / len(g)) ** 2 for v in Counter(r.kind for r in g).values())

    u, v = [impurity([r for r in data if r.zone == i]) for i in (2, 4)]
    bins = groups(data, attrgetter("zone"))
    mix = sum(
        (sum(r.kind == k for r in bins[2]) / len(bins[2]))
        * (sum(r.kind == k for r in bins[4]) / len(bins[4]))
        for k in range(1, 8)
    )
    task(
        "cover",
        data,
        "zone kind",
        dict(
            first=u,
            second=v,
            cross=1 - mix,
            pooled=impurity(data),
            within=sum(impurity(g) * len(g) for g in bins.values()) / len(data),
        ),
        """with g as (select kind,sum(zone=2) a,sum(zone=4) b from t group by kind),
         z as (select a*1. x,b*1. y,sum(a) over() n,sum(b) over() m from g)
         select 1-sum(x*x/n/n),1-sum(y*y/m/m),1-sum(x*y/n/m),1-sum((x+y)*(x+y)/(n+m)/(n+m)),
         1-sum(x*x/n+y*y/m)/(n+m) from z""",
        label
        + "zone 是区号，kind 为覆盖类型。均按像元等概率，有放回独立抽两次。报两次类型不同的概率：两次均从2区抽 first、均从4区抽 second、各区各抽一次 cross、合并全体像元后抽 pooled；另报按区像元数加权的 first 与 second 均值 within。若 pooled−within>0.10，则拒绝用合并概率概括典型像元所在区内的差异。说明判断、跨区构成影响、为何不能由此推断邻像元差异，并设计核验。",
        "按 pooled 与 within 的差值应用门槛。",
        "说明跨区抽取包含不同区的类型构成差异。",
        "说明随机抽取未使用邻接信息，空间相关可能使邻域不同。",
        "提出依据坐标、邻接关系或独立样带核验局地类型差异。",
    )

    data = [r for r in d if r.zone in (3, 4)]
    nonzero = [r for r in data if r.horizontal > 0]

    def close(r):
        return 2 * abs(r.vertical) >= r.horizontal

    unstable = [r for r in nonzero if close(r) and 2 * abs(r.vertical) < max(90, r.horizontal)]
    task(
        "cover",
        data,
        "zone horizontal vertical slope",
        dict(
            zero=len(data) - len(nonzero),
            negative=sum(r.vertical < 0 for r in nonzero),
            high=sum(map(close, nonzero)),
            lost=len(unstable),
            retained=(sum(map(close, nonzero)) - len(unstable)) / sum(map(close, nonzero)),
            disagree=sum(close(r) and r.slope < 20 for r in nonzero),
        ),
        """with a as (select *,horizontal>0 and 2*abs(vertical)>=horizontal f,2*abs(vertical)>=max(horizontal,90) g from t)
         select sum(horizontal=0),sum(horizontal>0 and vertical<0),sum(f),sum(f and not g),1.*sum(f and g)/sum(f),
         sum(f and slope<20) from a""",
        label
        + "3、4区像元到最近水系的水平距离 horizontal 与有符号高差 vertical 均为米，slope 是本地坡角（度）。报水平距离为0的像元数 zero，并从后续计算排除。报负高差数 negative、|高差|/水平距离≥0.5的像元数 high，其中本地坡角<20°的个数 disagree。改用 max(90,水平距离) 作分母，报原达标者中跌出者数 lost 及保留比例 retained。若保留不足90%则标记尺度敏感。判断，解释两类坡度为何不一致、为水平距离设下限的利弊，并提出尺度复验。",
        "按保留率判定尺度敏感性。",
        "区分到水系的两点高差比与像元局地坡角。",
        "说明设下限减弱小分母放大，也可能压低真实近距离陡坡。",
        "提出多分辨率地形、不同距离下限或实地断面复算的方案。",
    )


def eclipse():
    with (CACHE / "eclipse.csv").open() as f:
        d = rows(
            "num yr lunation series kind lon width seconds",
            (
                (
                    int(float(r["cat_no"])),
                    int(r["year"]),
                    int(r["luna_num"]),
                    int(r["saros"]),
                    r["eclipse_type"][0],
                    *[float(r[k]) for k in ("lng_dd_ge", "path_width", "duration_secs")],
                )
                for r in csv.DictReader(f)
            ),
        )
    label = "NASA 五千年日食推算目录，num 为时间顺序号。"
    by = groups(d, attrgetter("series"))
    arcs = [
        (
            abs(b.lon - a.lon),
            abs((b.lon - a.lon + 180) % 360 - 180),
            abs(c.lon - a.lon),
            abs((c.lon - a.lon + 180) % 360 - 180),
        )
        for g in by.values()
        for a, b, c in zip(g, g[1:], g[3:])
    ]
    task(
        "eclipse",
        d,
        "num series lon",
        dict(
            starts=len(arcs),
            single=avg(v[1] for v in arcs),
            triple=avg(v[3] for v in arcs),
            falseMiss=sum(v[2] > 15 and v[3] <= 15 for v in arcs),
            near=avg(v[3] <= 15 for v in arcs),
        ),
        """with a as (select abs(lead(lon) over w-lon) d,abs(lead(lon,3) over w-lon) e from t
         window w as(partition by series order by num))
         select count(*),avg(min(d,360-d)),avg(min(e,360-e)),sum(e>15 and 360-e<=15),avg(min(e,360-e)<=15) from a where e is not null""",
        label
        + "series 为沙罗序列，lon 为食甚点东经（度，负为西）。在每个序列内按 num 递增，选有至少3个后继的每一条为起点。经差 D 为绝对差与360减绝对差中的小者。报起点数 starts、到第1和第3个后继的 D 均值 single、triple。对第3个后继，报 D≤15°的起点比例 near、D≤15°但直接绝对差>15°的个数 falseMiss。若 near≥0.8才采纳三周期近似回归经度。判断，解释跨日界误判和同经度不保证同地可见的原因，提出地点复核。",
        "以三周期近邻率与0.8比较并决定。",
        "说明东西经180°附近的角度环绕会造成误判。",
        "指出纬度、食带宽度或局地几何也影响可见性。",
        "提出按目标地点复算接触、可见区或与路径图交叉核对。",
    )

    seq = groups(d, attrgetter("yr"))
    gaps = {year: [b.lunation - a.lunation for a, b in zip(g, g[1:])] for year, g in seq.items()}
    # Windows built from the whole timeline, including the last/first event of consecutive years.
    spans = [(r.yr, q.yr, q.lunation - r.lunation) for r, q in zip(d, d[1:])]
    adj = sum(c == 1 for a, b, c in spans)
    annual = sum(g.count(1) for g in gaps.values())
    task(
        "eclipse",
        d,
        "num yr lunation",
        dict(
            events=len(d),
            adjacent=adj,
            hidden=adj - annual,
            years=sum(1 in g for g in gaps.values()),
            runs=sum(a[2] == b[2] == 1 for a, b in zip(spans, spans[1:])),
            fraction=annual / adj,
        ),
        """with a as (select *,lead(yr) over w y,lead(lunation) over w-lunation k from t window w as(order by num)),
         b as (select *,lead(k) over(order by num) z from a) select count(*),sum(k=1),sum(k=1 and y<>yr),
         count(distinct case when k=1 and y=yr then yr end),sum(k=1 and z=1),sum(k=1 and y=yr)*1./sum(k=1) from b""",
        label
        + "yr 为天文年（含0年），lunation 每朔递增1。按 num 升序，连续两条的 lunation 差为1称连朔日食对。报总条数 events、全时序连朔对数 adjacent；若逐年分表且不跨年匹配，报漏掉的对数 hidden、仍含至少一对的年份数 years、保留对占全时序对的比例 fraction。另报全时序连续三条形成两个连朔对的三元组数 runs（可重叠）。保留率不足95%就否决年内检索。判断，解释年界、零三元组或非零三元组的证据范围，给出检查分表漏配的方法。",
        "依保留率判定是否可按年独立检索。",
        "说明年界可能截断连续朔序。",
        "说明三元组统计是指定目录时段的证据，不能仅据此断定普遍规律。",
        "提出跨界携带前后记录、改变分表边界或与全序列核对等检查。",
    )

    g = [r for r in d if r.kind in "TA" and r.width > 0 and r.seconds > 0]
    h = [r for r in g if r.width >= 200]
    thin = [r for r in g if r.width < 200]

    def cond(data):
        return avg(r.seconds for r in data if r.kind == "T") - avg(r.seconds for r in data if r.kind == "A")

    task(
        "eclipse",
        g,
        "num kind width seconds",
        dict(
            eligible=len(g),
            wide=len(h),
            raw=cond(g),
            broad=cond(h),
            narrow=cond(thin),
            standard=(len(h) * cond(h) + len(thin) * cond(thin)) / len(g),
        ),
        """with a as (select width>=200 w,count(*) n,avg(case when kind='T' then seconds end)-avg(case when kind='A' then seconds end) z
        from t group by w) select count(*),sum(width>=200),avg(case when kind='T' then seconds end)-avg(case when kind='A' then seconds end),
        (select z from a where w),(select z from a where not w),(select sum(z*n)/sum(n) from a) from t""",
        label
        + "kind 的 T、A 分别为全食、环食。仅含食带宽 width（千米）与食甚持续时间 seconds（秒）均为正的全食、环食。比较平均持续时间（全食减环食）。按 width≥200 分为宽、窄两层。报全体行数 eligible、宽带行数 wide、原始差 raw、两层各自差 broad 与 narrow，及按两层各自占全体行数份额加权的差 standard。若 |standard−raw|≥10秒就须报告宽度构成敏感。判断，解释加权含义、能否由此认定宽度的因果效应，给出稳健性方案。",
        "按标准化前后差值变化对照10秒门槛。",
        "指出标准化让两食型使用相同的宽窄层权重。",
        "说明共同轨道几何等因素可能同时影响宽度和时长，不能推因果。",
        "提出更细宽度层、变门槛、按轨道条件匹配或独立模拟等核查。",
    )

    def crossing(g):
        return [(a, b) for a, b in zip(g, g[1:]) if {a.kind, b.kind} == {"A", "T"}]

    jump = sum(len(crossing(g)) for g in by.values())
    reduced = [[r for r in g if r.kind in "AT"] for g in by.values()]
    transitions = [(a, b) for g in reduced for a, b in crossing(g)]
    hidden = [
        {r.kind for r in by[a.series] if a.num < r.num < b.num}
        for a, b in transitions
        if b.lunation - a.lunation > 223
    ]
    task(
        "eclipse",
        d,
        "num series lunation kind",
        dict(
            direct=jump,
            after=len(transitions),
            affected=len({a.series for a, b in transitions}),
            skipped=len(hidden),
            hybrid=sum("H" in v for v in hidden),
            share=len(hidden) / len(transitions),
        ),
        """with a as (select *,row_number() over w pos,sum(kind='H') over w h from t window w as(partition by series order by num)),
        b as (select *,pos-lag(pos) over w v,lag(kind) over w k,h-lag(h) over w y,lunation-lag(lunation) over w z from a
        where kind in ('T','A') window w as(partition by series order by num))
        select sum(v=1),count(*),count(distinct series),sum(z>223),sum(z>223 and y>0),avg(z>223) from b where k<>kind""",
        label
        + "series 为沙罗序列，kind 的 P、A、T、H 分别为偏、环、全、混合食。lunation 是朔序号，同一 series 相邻项相差223。逐序列按 num 升序，报原表相邻项 T→A 或 A→T 的总对数 direct。先删 P 和 H 再判相邻，报这两种转换的总对数 after、涉及序列数 affected。对筛后转换，报朔序差>223的对数 skipped、其中原表中间夹有 H 的对数 hybrid、skipped 占 after 比例 share。是否可以将筛后的所有转换称为下一周期转型？解释 H 和序列端点的影响，设计复核。",
        "依据跳过记录的转换数判断能否一概称为下一周期转型。",
        "指出删除混合食会把多步转变压成相邻对。",
        "说明目录端点缺前驱或后继，不能当成完整序列。",
        "提出用完整序列、朔序间隔或独立历表逐对核对的方法。",
    )


def surfrad():
    def stream():
        for f in ("surfrad.dat", "surfrad2.dat", "surfrad3.dat"):
            for a in (x.split() for x in (CACHE / f).read_text().splitlines()[2:]):
                yield (
                    (int(a[1]) - 166) * 1440 + 60 * int(a[4]) + int(a[5]),
                    float(a[7]),
                    *(float(a[i]) if a[i + 1] == "0" else None for i in (8, 10, 12, 14, 16, 22, 36)),
                )

    d = rows("minute zen down up beam diffuse incoming outgoing net", stream())
    if any(r.minute != i for i, r in enumerate(d)):
        raise ValueError("SURFRAD chronology")
    label = "Table Mountain 连续三个 UTC 日逐分钟观测，辐照度单位 W/m²，down 为向下总短波，空白为缺测。"
    active = [r for r in d if r.zen < 80 and None not in (r.down, r.beam, r.diffuse)]
    residual = [r.down - r.beam * math.cos(math.radians(r.zen)) - r.diffuse for r in active]
    task(
        "surfrad",
        d,
        "minute zen down beam diffuse",
        dict(
            n=len(active),
            bias=avg(residual),
            mae=avg(map(abs, residual)),
            high=sum(abs(x) > 15 for x in residual),
            share=sum(residual) / sum(r.down for r in active),
            uncorrected=avg(abs(r.down - r.beam - r.diffuse) for r in active),
        ),
        """with x as (select down,down-beam*cos(radians(zen))-diffuse z,down-beam-diffuse raw from t
        where zen<80 and down is not null and beam is not null and diffuse is not null)
        select count(*),avg(z),avg(abs(z)),sum(abs(z)>15),sum(z)/sum(down),avg(abs(raw)) from x""",
        label
        + "仅取太阳天顶角 zen<80°且所需通量完整的分钟。以 down−法向直射 beam×cos(zen)−水平散射 diffuse 为残差。报分钟数 n、残差均值 bias、平均绝对值 mae、绝对值>15的分钟数 high、残差和与 down 总和之比 share、误用 beam 不投影时的平均绝对误差 uncorrected。仅当 |share|≤2% 且 high/n≤5%才通过一致性检查。逐项判断，解释投影及累计误差的局限，给出仪器复核。",
        "比较累计和逐分钟两个门槛并判定。",
        "说明直射的法面与水平接收面不同，需按天顶角投影。",
        "说明正负偏差可能相消或瞬时大偏差可能被累计量掩盖。",
        "提出时间同步、标定、跟踪或独立辐射计对照等可执行复核。",
    )

    active = [r for r in d if None not in (r.down, r.up) and r.down >= 20]
    bright = [r for r in active if r.down >= 300]

    def ratio(g):
        return sum(r.up for r in g) / sum(r.down for r in g)

    task(
        "surfrad",
        d,
        "minute down up",
        dict(
            minutes=len(active),
            mean=avg(r.up / r.down for r in active),
            integrated=ratio(active),
            bright=ratio(bright),
            timeShare=len(bright) / len(active),
            energyShare=sum(r.down for r in bright) / sum(r.down for r in active),
        ),
        """select count(*),avg(1.*up/down),1.*sum(up)/sum(down),1.*sum((down>=300)*up)/sum((down>=300)*down),
         avg(down>=300),1.*sum((down>=300)*down)/sum(down) from t where down>=20 and up is not null""",
        label
        + "取 down≥20 且向上短波 up 有效的分钟，报分钟数 minutes、每分钟 up/down 的均值 mean、总 up 除以总 down 的 integrated。取其中 down≥300 的强光子集，报子集总量比 bright、占入选分钟比例 timeShare 及占入选 down 总量比例 energyShare。若 |mean−integrated|>0.01则两口径不可互换。判断并为反射能量占比选择估计量，解释弱光风险及如何检验。",
        "按相差0.01门槛判断可否互换。",
        "为能量占比选择总量比并解释其按入射量加权。",
        "指出弱光小分母会放大偏置或噪声。",
        "提出改变入射门槛、分光照条件或独立仪器核验等方法。",
    )

    valid = [r for r in d if None not in (r.net, r.down, r.up, r.incoming, r.outgoing)]
    recon = [r.down - r.up + r.incoming - r.outgoing for r in valid]
    task(
        "surfrad",
        d,
        "minute down up incoming outgoing net",
        dict(
            valid=len(valid),
            reconstructed=math.fsum(recon) * 0.00006,
            reported=math.fsum(r.net for r in valid) * 0.00006,
            opposing=sum(x * r.net < 0 for x, r in zip(recon, valid)),
            positive=math.fsum(max(x, 0) for x in recon) * 0.00006,
            negative=math.fsum(min(x, 0) for x in recon) * 0.00006,
        ),
        """with a as (select down-up+incoming-outgoing x,net from t where net is not null)
        select count(x),sum(x)*6e-5,sum(case when x is not null then net end)*6e-5,
        sum(x*net<0),sum(max(0,x))*6e-5,sum(min(0,x))*6e-5 from a""",
        label
        + "向上短波 up、向下和向上长波 incoming、outgoing、站方净辐射 net。站方净短波优先采用直射投影与散射合成的下行量，夜间另有处理。仅用五项齐全分钟。自算向下为正的净通量 down−up+incoming−outgoing。报分钟数 valid、自算及站方累计能量 reconstructed 和 reported（每分钟乘60秒，均用 MJ/m²），两通量严格异号的分钟数 opposing，以及自算正、负部分各自积分 positive、negative（负值保留）。若累计相差>0.5 MJ/m²就拒绝直接替代。判断并核对能量平衡，说明两口径不同的原因、缺测影响及复核方法。",
        "按累计差判定并检查自算正负积分之和。",
        "指出站方可能采用不同短波组合或夜间处理。",
        "说明缺测分钟未积分，不能当成完整三日总量。",
        "提出检查分量、夜间处理、逐分钟质控或独立测量等具体方法。",
    )

    block = {}
    for i, g in groups(d, lambda r: r.minute // 5).items():
        if all(r.down is not None for r in g):
            block[i] = sum(round(r.down * 10) for r in g)
    edges = [
        (
            abs(v - block[i - 1]) / 50,
            max(abs(round(10 * d[j].down) - round(10 * d[j - 1].down)) for j in range(5 * i - 4, 5 * i + 5))
            / 10,
        )
        for i, v in block.items()
        if i - 1 in block
    ]
    truth = sum(b >= 200 for a, b in edges)
    tp = sum(b >= 200 and a >= 200 for a, b in edges)
    task(
        "surfrad",
        d,
        "minute down",
        dict(
            windows=len(edges),
            actual=truth,
            flags=sum(a >= 200 for a, b in edges),
            hits=tp,
            recall=tp / truth,
            peak=max(b for a, b in edges),
        ),
        """with a as (select minute/5 j,minute,round(down*10) v,abs(round(down*10)-lag(round(down*10)) over(order by minute)) e from t),
        b as (select j,sum(v) s,max(case when minute%5<>0 then e end) u,max(e) w from a group by j having count(v)=5),
        c as (select abs(l.s-r.s)>=10000 f,max(l.u,r.w) peak from b l join b r on r.j=l.j+1)
        select count(*),sum(peak>=2000),sum(f),sum(f and peak>=2000),avg(case when peak>=2000 then f end),max(peak)/10 from c""",
        label
        + "minute 从0连续编号，按 floor(minute/5) 固定分块。以每对相邻块为一个可重叠窗口，仅留10分钟完整的窗口。其内部9个相邻分钟差只要一个绝对值≥200即为真实剧变；两块均值绝对差≥200即为检出。报有效窗数 windows、真实窗数 actual、检出窗数 flags、交集 hits、对真实窗的召回率 recall、全部有效窗内最大绝对分钟差 peak。召回不足0.8就否决只留五分钟均值。判断，解释分块平均与窗口重叠的影响，设计采样复验。",
        "依据真实剧变窗召回率判断。",
        "说明短时尖峰或反向波动会被平均削弱。",
        "指出相邻窗口共用观测，不能视为独立重复。",
        "提出改变分块起点、采样间隔或用独立天气过程复核等方案。",
    )


def omni():
    missing = {23: 999.9, 24: 9999, 27: 9.999, 28: 99.99}

    def stream():
        for line in (CACHE / "omni.dat").read_text().splitlines():
            a = list(map(float, line.split()))
            yield (
                int((a[1] - 1) * 24 + a[2]),
                *(
                    x if x != missing.get(i, 999.9) else None
                    for i, x in enumerate(a)
                    if i in (8, 9, 12, 13, 14, 16, 23, 24, 27, 28)
                ),
            )

    d = rows("hour magnitude norm bx byfield bz south density speed alpha pressure", stream())
    if not all(i == r.hour for i, r in enumerate(d)):
        raise ValueError("OMNI hourly index")
    label = "2020 年近地太阳风逐小时数据，hour 从0连续计时，空白表示缺测。"
    days = groups(d, lambda r: r.hour // 24)

    def quantities(g):
        return (
            avg(r.magnitude for r in g),
            avg(r.norm for r in g),
            math.sqrt(sum(avg(getattr(r, k) for r in g) ** 2 for k in ("bx", "byfield", "bz"))),
        )

    triplets = [quantities(g) for g in days.values()]
    task(
        "omni",
        d,
        "hour magnitude norm bx byfield bz",
        dict(
            days=len(days),
            scalar=avg(x for x, y, z in triplets),
            vector=avg(z for x, y, z in triplets),
            fast=avg(x - y for x, y, z in triplets),
            slow=avg(y - z for x, y, z in triplets),
            half=sum(2 * z < x for x, y, z in triplets),
        ),
        """with a as (select hour/24 j,avg(magnitude) x,avg(norm) y,
         sqrt(avg(bx)*avg(bx)+avg(byfield)*avg(byfield)+avg(bz)*avg(bz)) z from t group by j)
         select count(*),avg(x),avg(z),avg(x-y),avg(y-z),sum(2*z<x) from a""",
        label
        + "小时内磁场模长的均值 magnitude、平均矢量的模长 norm 和该平均矢量分量 bx、byfield、bz 均为 nT。按 floor(hour/24) 分日。每日 X=该日 magnitude 均值，Y=norm 均值，Z=各分量日均值构成的矢量的欧氏模。报日数 days，日等权的 X、Z 均值 scalar、vector 和 X−Y、Y−Z 均值 fast、slow，另报 Z<X/2 的日数 half。若 vector 比 scalar 低逾15%（相对 scalar）则不可互代。判断，说明两部分差值各反映哪个尺度的方向抵消、平均矢量能否给出磁能及如何验证。",
        "据相对差判定能否互代。",
        "分别解释小时内和跨小时的矢量抵消。",
        "说明磁能涉及模长平方的平均，平均矢量不能完整恢复。",
        "提出用更高时间分辨率磁场或改变平均窗口等具体复核。",
    )

    pairs = [r for r in d if None not in (r.speed, r.density, r.pressure)]

    def err(r, full):
        c = (2 if r.alpha is None else 1.67 * (1 + 4 * r.alpha)) if full else 1.67
        return c * r.density * r.speed**2 / 1e6 - r.pressure

    task(
        "omni",
        d,
        "hour density speed alpha pressure",
        dict(
            n=len(pairs),
            fallback=sum(r.alpha is None for r in pairs),
            bare=avg(abs(err(r, False)) for r in pairs),
            mixed=avg(abs(err(r, True)) for r in pairs),
            bias=avg(err(r, False) for r in pairs),
            worst=max(abs(err(r, True)) for r in pairs),
        ),
        """with a as (select density*speed*speed*1e-6 t0,coalesce(1.67*(1+4*alpha),2.) c,pressure p,alpha from t
         where density is not null and speed is not null and pressure is not null)
         select count(*),sum(alpha is null),avg(abs(t0*1.67-p)),avg(abs(t0*c-p)),avg(t0*1.67-p),max(abs(t0*c-p)) from a""",
        label
        + "质子数密度 density（cm⁻³）、速度 speed（km/s）和发布动压 pressure（nPa）三者完整才入选。按 c×density×speed²×10⁻⁶ 重算 nPa。纯质子版 c=1.67；发布口径版 c=1.67×(1+4×氦核质子数比 alpha)，缺 alpha 时 c=2。报入选数 n、其中缺 alpha 数 fallback。相对发布值，报两版平均绝对误差 bare、mixed、纯质子版平均有符号偏差 bias（重算减发布）、发布口径版最大绝对误差 worst。若纯质子版平均绝对误差>0.05 nPa 则拒绝简化。判断，解释粒子组成、发布值作为验证的局限及独立检验。",
        "以 bare 对照0.05决定。",
        "解释忽略氦核质量可能低估动压。",
        "说明复原同源公式只是内部一致性检查，不能独立证实动压准确。",
        "提出独立仪器、另一来源的粒子数据或标定实验等外部复核。",
    )

    valid = [r for r in d if None not in (r.bz, r.south, r.speed)]

    def integrate(k):
        return math.fsum(max(0, -getattr(r, k)) * r.speed / 1000 for r in valid)

    x, y = integrate("bz"), integrate("south")
    task(
        "omni",
        d,
        "hour speed bz south",
        dict(
            n=len(valid),
            sign=sum(r.bz * r.south < 0 for r in valid),
            onlyGsm=sum(r.bz >= 0 > r.south for r in valid),
            gsm=y,
            gse=x,
            relative=(x - y) / y,
        ),
        """with a as (select *,speed*max(0,-bz) u,speed*max(0,-south) v from t
         where speed is not null and bz is not null and south is not null)
         select count(*),sum(bz*south<0),sum(bz>=0 and south<0),sum(v)/1000.,sum(u)/1000.,sum(u-v)*1./sum(v) from a""",
        label
        + "bz 与 south 分别为 GSE 和 GSM 两坐标系的带符号磁场 Z 分量（nT，负为向南），speed 为 km/s。只取三项完整行。以 speed×max(0,−Z)/1000（mV/m）为南向驱动代理。报有效小时 n、两个 Z 严格异号小时 sign、仅 GSM 为负小时 onlyGsm、两系代理的时间积分 gsm、gse（均乘每条1小时），以及 relative=(gse−gsm)/gsm。替换 GSM 同时要求 |relative|≤5% 且 sign/n≤5%。判断，解释坐标与截零效应、总量和时序差别，给出验证方法。",
        "分别检查两个指标并决定。",
        "说明坐标轴旋转改变投影，截零会改变被累计的小时或幅度。",
        "说明累计接近不保证逐时南向事件一致。",
        "提出同一矢量独立变换、按季节分层或对齐逐时事件等核验。",
    )

    by = {r.hour: r.speed for r in d if r.speed is not None}
    triples = [(v, by[h - 24], by[h - 648]) for h, v in by.items() if h - 24 in by and h - 648 in by]
    task(
        "omni",
        d,
        "hour speed",
        dict(
            n=len(triples),
            daily=avg(abs(v - u) for v, u, w in triples),
            rotation=avg(abs(v - w) for v, u, w in triples),
            wins=sum(abs(v - w) < abs(v - u) for v, u, w in triples),
            ties=sum(abs(v - w) == abs(v - u) for v, u, w in triples),
            fastDiff=avg(abs(v - w) - abs(v - u) for v, u, w in triples if v >= 500),
        ),
        """with a as (select speed,abs(speed-lag(speed,24) over w) u,abs(speed-lag(speed,648) over w) v from t window w as(order by hour))
          select count(*),avg(u),avg(v),sum(v<u),sum(v=u),avg(case when speed>=500 then v-u end) from a
          where u is not null and v is not null""",
        label
        + "速度 speed 单位 km/s。比较24小时前和648小时（27日）前的速度作为当前速度估计，只保留三个时点都有效的当前小时。报样本数 n，两种滞后的平均绝对误差 daily、rotation，27日法绝对误差严格较小的小时数 wins、相等小时数 ties。另报真实当前速度≥500时两法平均绝对误差之差 fastDiff（27日减1日）。27日法须总体和高速段误差均更低才可替代1日法。判断，解释复现和短时持续机制、按当前速度分段的应用边界，并设计时间外检验。",
        "检查总体及高速段两项误差并作判断。",
        "说明太阳自转可使结构再现，短时连续性也会使近邻速度相似。",
        "指出真实当前速度分组只能事后评估，不能用于事前选法。",
        "提出在独立后续时段以可用历史信息冻结规则重测。",
    )


def gsod():
    def stream():
        for f in SOURCES["gsod"]["files"]:
            with (CACHE / f["file"]).open() as fp:
                for r in csv.DictReader(fp):
                    dt = date.fromisoformat(r["DATE"])
                    yield (
                        STATIONS.index(int(r["STATION"])) + 1,
                        dt.toordinal() - date(2020, 12, 31).toordinal(),
                        dt.month,
                        *(round(float(r[k]) * 10) for k in ("TEMP", "MIN")),
                        (
                            round(float(r["PRCP"]) * 100)
                            if r["PRCP_ATTRIBUTES"] == "G" and float(r["PRCP"]) < 99
                            else None
                        ),
                    )

    d = rows("site day month temp low rain", stream())
    days = groups(d, attrgetter("day"))
    if len(days) != 365 or any({r.site for r in g} != set(range(1, 7)) or len(g) != 6 for g in days.values()):
        raise ValueError("GSOD dates")
    label = "美国东北部六站2021年日资料，site 为站号，每行一个站日。"
    # Optimize on six months of site data, then freeze the site and offset.
    by = {i: {r.day: r.temp / 10 for r in d if r.site == i} for i in range(1, 7)}
    delta = {i: [by[4][j] - by[i][j] for j in sorted(days)] for i in by if i != 4}

    def rmse(v, c):
        return math.sqrt(avg((x - c) ** 2 for x in v))

    shifts = {i: avg(v[:181]) for i, v in delta.items()}
    winner = min(delta, key=lambda i: (rmse(delta[i][:181], shifts[i]), i))
    scores = {i: rmse(v[181:], shifts[i]) for i, v in delta.items()}
    v = delta[winner]
    task(
        "gsod",
        d,
        "site day month temp",
        dict(
            proxy=winner,
            offset=shifts[winner],
            train=rmse(v[:181], shifts[winner]),
            raw=rmse(v[181:], 0),
            test=scores[winner],
            oracle=min(scores.values()),
        ),
        """with d as (select t.site i,t.month m,(b.temp-t.temp)/10. v from t join t b on t.day=b.day where b.site=4 and t.site<>4),
         f as (select i,avg(v) a from d where m<=6 group by i),
         k as (select i,a,sqrt(avg(case when m<=6 then (v-a)*(v-a) end)) fit,
         sqrt(avg(case when m>6 then v*v end)) r,sqrt(avg(case when m>6 then (v-a)*(v-a) end)) z from d join f using(i) group by i)
         select i,a,fit,r,z,min(z) over() from k order by fit,i limit 1""",
        label
        + "拟为4站补日均温 temp（表中单位是0.1°F）。每个其他站独立用1至6月（month≤6）拟合一个加性偏移，即逐日4站减该站的均值。候选站温度加该偏移估计4站。选训练期校正后均方根误差最小的站（并列小站号），冻结站号 proxy 和偏移 offset。报该站训练校正误差 train、7至12月校正前和后误差 raw、test，以及事后挑站所得最小下半年校正误差 oracle（仍用各自上半年偏移）。误差均为 RMSE，温度量全报°F。若 test<raw 且 test≤2°F才接受。判断并解释季节偏移与事后选择风险，提出验证。",
        "比较校正前后及2°F门槛作决定。",
        "说明站间温差可能因季节、下垫面等改变。",
        "指出事后挑最优站使用测试期真值，有乐观偏差风险。",
        "提出新时段或模拟独立缺测段的冻结验证。",
    )

    def hot(g):
        return sum(r.low >= 700 for r in g)

    counts = [hot(g) for g in days.values()]
    k = sum(counts)
    pairs = sum(n * (n - 1) for n in counts)
    daily = avg(n >= 3 for n in counts)
    p = k / len(d)
    iid = sum(math.comb(6, n) * p**n * (1 - p) ** (6 - n) for n in range(3, 7))
    task(
        "gsod",
        d,
        "day site low",
        dict(
            hits=k,
            regional=sum(n >= 3 for n in counts),
            pair=pairs / (5 * k),
            rate=p,
            observed=daily,
            independent=iid,
        ),
        """with a as (select day,sum(low>=700) n from t group by day),
        b as (select sum(n) h,sum(n>=3) g,sum(n*n-n)/(5.*sum(n)) s,avg(n)/6 p,avg(n>=3) d from a)
        select h,g,s,p,d,1-(1-p)*(1-p)*(1-p)*(1-p)*((1-p)*(1-p)+6*p*(1-p)+15*p*p) from b""",
        label
        + "日最低气温 low 单位0.1°F。low≥700 为高温站日。同日≥3站高温称区域日。报高温站日数 hits、区域日数 regional、高温站日占全部站日的比例 rate、区域日占全部日的比例 observed。均匀抽一个高温站日，再等概率抽同日另一个站，报其高温概率 pair。假设六站独立同率 rate，以六次二项分布算至少3次高温概率 independent。若 observed>2×independent 就否决该简化。判断，解释 pair 和 rate 的差异、共同季节与天气的作用，提出区分机制的检验。",
        "按区域日概率与二倍参照的关系决定。",
        "解释在高温站日条件下其他站发生高温的机会与无条件概率的差异。",
        "指出季节性共同变化及同一天气系统均可造成聚集。",
        "提出分季节或相近日期打乱、分层基准或独立天气过程分析等区分办法。",
    )

    def bounds(g):
        h = sum(r.rain is not None and r.rain >= 50 for r in g)
        return h, sum(r.rain is None for r in g)

    flags = [bounds(g) for g in days.values()]
    alln = sum(m == 0 for n, m in flags)
    task(
        "gsod",
        d,
        "site day rain",
        dict(
            complete=alln,
            known=sum(n >= 3 for n, m in flags),
            uncertain=sum(n < 3 <= n + m for n, m in flags),
            upper=sum(n + m >= 3 for n, m in flags),
            completeRate=sum(n >= 3 and not m for n, m in flags) / alln,
        ),
        """with a as (select day,count(rain) n,sum(case when rain>=50 then 1 else 0 end) k from t group by day)
        select sum(n=6),sum(k>=3),sum(k<3 and k+6-n>=3),sum(k+6-n>=3),avg(case when n=6 then k>=3 end) from a""",
        label
        + "rain 是同日标签下保留的24小时降水量（0.01英寸），空白未知。至少3站 rain≥50 则定义为广域降水日。报六站齐全日数 complete、无论缺测如何都可确认的广域日数 known、判定取决于缺测值的日数 uncertain、全年广域日数最大可能值 upper，及在六站齐全日中的广域日比例 completeRate。能否仅凭表内信息确认全年至少35个广域日？用上下界判断，说明完整日比例的偏差风险、同日标签的限制并提出复核。",
        "用已知数和最大可能数界定35日结论，区分确定与无法确定。",
        "指出缺测可能与降水或站点相关而影响完整日选择。",
        "指出相同日期标签不保证相同积分窗口或降水发生在同一时间。",
        "提出核回缺测记录、逐时重算同窗降水或独立雨量资料复核等方案。",
    )

    site_month = groups(d, lambda r: (r.site, r.month))

    def daily(g):
        return sum(max(650 - r.temp, 0) for r in g)

    def monthly(g):
        return max(0, 650 * len(g) - sum(r.temp for r in g))

    diffs = {k: daily(g) - monthly(g) for k, g in site_month.items()}
    per = groups(d, attrgetter("site"))
    annual = {i: daily(g) - sum(monthly(site_month[i, m]) for m in range(1, 13)) for i, g in per.items()}
    task(
        "gsod",
        d,
        "site month temp",
        dict(
            detail=daily(d) / 10,
            coarse=sum(monthly(g) for g in site_month.values()) / 10,
            mixed=sum(v > 0 for v in diffs.values()),
            loss=sum(diffs.values()) / daily(d),
            worst=max(annual, key=lambda i: (annual[i], -i)),
            peak=max(annual.values()) / 10,
        ),
        """with a as (select site,month,sum(max(650-temp,0)) x,max(sum(650-temp),0) y from t group by site,month),
        b as (select site,sum(x) s,sum(y) u,sum(x>y) n from a group by site)
        select sum(s) over()/10.,sum(u) over()/10.,sum(n) over(),1.-sum(u) over()*1./sum(s) over(),site,
        (s-u)/10. from b order by s-u desc,site limit 1""",
        label
        + "temp 为日均温（0.1°F），month 是月份。计算基准65°F的低温积温，单位°F·日。按全部站日累加 max(0,65−日均°F) 得 detail；另按站和月，算 max(0,65−月均°F) 乘当月日数再汇总得 coarse。报月法严格低估的站月数 mixed、总相对损失 loss=(detail−coarse)/detail，站年度绝对低估最大站号 worst（并列选小）及低估量 peak。若 loss≤3%才允许以月代日。判断，推导偏差方向和何时无偏，说明积温解释边界及验证。",
        "对照损失率与3%门槛作判断。",
        "说明截零的凸性或同月冷热相抵导致月法不会更高，并指出未跨阈值时相等。",
        "指出积温由温度定义，不能直接代表实际耗能或其他物理响应。",
        "提出换年份、站点、基准温度或对照独立日尺度记录等验证。",
    )


def storm():
    with gzip.open(CACHE / "storm.csv.gz", "rt", encoding="latin1") as file:
        a = [r for r in csv.DictReader(file) if r["EVENT_TYPE"] in ("Hail", "Thunderstorm Wind", "Tornado")]
    label = "美国2019年风暴报告，episode 是过程编号，每个过程可有多条报告。"
    hail = rows(
        "episode event size",
        (
            (int(r["EPISODE_ID"]), int(r["EVENT_ID"]), round(100 * float(r["MAGNITUDE"])))
            for r in a
            if r["EVENT_TYPE"] == "Hail"
        ),
    )
    maxima = [max(g) for g in groups(hail, attrgetter("episode"), attrgetter("size")).values()]
    task(
        "storm",
        hail,
        "event episode size",
        dict(
            reports=len(hail),
            heaped=sum(r.size == 100 for r in hail),
            episodes=len(maxima),
            nominal=sum(v >= 100 for v in maxima),
            certain=sum(v >= 106 for v in maxima),
            possible=sum(v >= 94 for v in maxima),
        ),
        """with g as (select episode,max(size) z,count(*) n,sum(size=100) c from t group by episode)
        select sum(n),sum(c),count(*),sum(z>=100),sum(z-6>=100),sum(z+6>=100) from g""",
        label
        + "本表均为冰雹，event 为报告号，直径 size 单位0.01英寸。报报告数 reports、恰好1英寸的报告数 heaped、过程数 episodes。只要一条直径≥1英寸就算该过程达标。报原值达标过程数 nominal。若每条真值都可在记录值±0.06英寸闭区间独立变化，分别报确定达标过程数 certain 和最多可达标过程数 possible。若 (possible−certain)/episodes>0.1 则标记选择对精度敏感。判断，解释阈值堆积的可能机制、该区间能否视为置信区间及如何检验。",
        "将上下界之差除以过程数后按门槛判断。",
        "提出测量取整、参照物或报告门槛等堆积机制。",
        "区分假设误差界下的可行范围与统计置信区间。",
        "提出以独立量具、照片尺度、原记录或其他实测资料核验误差。",
    )

    def wind():
        for r in a:
            if r["EVENT_TYPE"] != "Thunderstorm Wind" or r["MAGNITUDE_TYPE"] not in ("EG", "MG"):
                continue
            month = int(r["BEGIN_YEARMONTH"][-2:])
            days = (date(2019, month, int(r["BEGIN_DAY"])) - date(2019, 1, 1)).days
            hour, minute = divmod(int(r["BEGIN_TIME"]), 100)
            yield (
                int(r["EPISODE_ID"]),
                int(r["EVENT_ID"]),
                60 * (24 * days + hour + int(r["CZ_TIMEZONE"].split("-")[1])) + minute,
                int(r["MAGNITUDE_TYPE"] == "MG"),
                float(r["MAGNITUDE"]),
            )

    d = rows("episode event minute measured gust", wind())
    mg = groups([r for r in d if r.measured], attrgetter("episode"))
    paired = []
    for r in d:
        if not r.measured and r.episode in mg:
            m = min(mg[r.episode], key=lambda z: (abs(z.minute - r.minute), z.event))
            if abs(m.minute - r.minute) <= 30:
                paired.append((r.episode, m.event, r.gust - m.gust))
    diff = groups(paired, lambda q: q[0], lambda q: q[2])
    task(
        "storm",
        d,
        "episode event minute measured gust",
        dict(
            matches=len(paired),
            readings=len({m for k, m, v in paired}),
            episodes=len(diff),
            bias=avg(v for k, m, v in paired),
            mae=avg(abs(v) for k, m, v in paired),
            macro=avg(map(avg, diff.values())),
        ),
        """with a as (select l.event,l.episode,r.event id,l.gust-r.gust z,
         row_number() over(partition by l.event order by abs(l.minute-r.minute),r.event) seq
         from t l join t r on l.episode=r.episode and abs(l.minute-r.minute)<=30 where l.measured=0 and r.measured=1),
         b as (select * from a where seq=1),c as (select avg(z) v from b group by episode)
         select count(*),count(distinct id),count(distinct episode),avg(z),avg(abs(z)),(select avg(v) from c) from b""",
        label
        + "只含雷暴阵风 gust（节），measured 为1是实测、0是估计，minute 为统一 UTC 分钟序。每条估计配同过程时间差绝对值≤30分钟且最近的一条实测，并列取实测报告号 event 小者，可重复使用。报匹配对数 matches、用到的不同实测报告数 readings、匹配涉及过程数 episodes。以估计减实测为差，报按对平均差 bias、平均绝对差 mae、先逐过程平均差再按过程等权的 macro。若 |bias|≤3 且 mae≤8 才允许互换。判断，解释空间错配及重复匹配，提出验证。",
        "逐项比较偏差和绝对误差并判断能否互换。",
        "指出同过程时间接近不保证同地或同一阵风。",
        "说明实测复用或报告密集过程会产生相关或权重偏差。",
        "提出同址对照、时间距离双匹配或限制复用等复核设计。",
    )

    d = rows(
        "episode grade length width",
        (
            (
                int(r["EPISODE_ID"]),
                -1 if r["TOR_F_SCALE"] == "EFU" else int(r["TOR_F_SCALE"][-1]),
                round(100 * float(r["TOR_LENGTH"])),
                float(r["TOR_WIDTH"]),
            )
            for r in a
            if r["EVENT_TYPE"] == "Tornado"
        ),
    )
    allarea = math.fsum(r.length * r.width for r in d)
    high = math.fsum(r.length * r.width for r in d if r.grade >= 2)
    unknown = math.fsum(r.length * r.width for r in d if r.grade < 0)
    task(
        "storm",
        d,
        "episode grade length width",
        dict(
            unknown=sum(r.grade < 0 for r in d),
            area=allarea / 176000,
            byCount=sum(r.grade >= 2 for r in d) / len(d),
            lower=high / allarea,
            upper=(high + unknown) / allarea,
            complete=high / (allarea - unknown),
        ),
        """select sum(grade<0),sum(x)/176000.,avg(grade>=2),sum(x*(grade>=2))*1./sum(x),
         sum(x*(grade<>0 and grade<>1))*1./sum(x),sum(x*(grade>=2))*1./sum(x*(grade>=0))
         from (select *,length*width x from t)""",
        label
        + "龙卷风段长 length（0.01英里）、宽 width（码，1760码=1英里），grade 为 EF 等级，−1 为未知。按每段矩形相加，不去重叠。报未知段数 unknown、总面积代理 area（平方英里）、确认 EF≥2 段占全部段数比例 byCount。报 EF≥2 段占总面积比例的下界 lower、上界 upper（未知段作任意等级），以及剔除未知段后的同类面积比例 complete。能否确认 EF≥2 贡献超过半数面积代理？解释按段和按面积差别、与实际覆盖的区别并提出验证。",
        "利用面积比例上下界判定能否确认过半。",
        "说明长或宽的段在面积统计中权重更大。",
        "说明矩形、段重叠或宽度变化使代理不等于实际覆盖。",
        "提出查验等级、轨迹多边形、遥感或独立调查资料等具体核验。",
    )

    d = rows(
        "episode hail event",
        (
            (int(r["EPISODE_ID"]), int(r["EVENT_TYPE"] == "Hail"), int(r["EVENT_ID"]))
            for r in a
            if r["EVENT_TYPE"] != "Tornado"
        ),
    )
    g = groups(d, attrgetter("episode"), attrgetter("hail"))
    p = avg(r.hail for r in d)
    mixed = [v for v in g.values() if min(v) != max(v)]
    task(
        "storm",
        d,
        "episode event hail",
        dict(
            groups=len(g),
            mixed=len(mixed),
            events=sum(map(len, mixed)),
            probability=p,
            expected=math.fsum(1 - p ** len(v) - (1 - p) ** len(v) for v in g.values()),
            pairs=sum(sum(v) * (len(v) - sum(v)) for v in g.values()),
        ),
        """with a as (select episode,count(*) n,sum(hail) h from t group by episode),
         z as (select avg(hail) p from t)
         select count(*),sum(h>0 and h<n),sum(n*(h>0 and h<n)),p,sum(1-exp(n*log(p))-exp(n*log(1-p))),sum(h*(n-h)) from a,z""",
        label
        + "仅留冰雹（hail=1）和雷暴风（0），event 为唯一报告编号。报过程数 groups、同时有两种报告的混合过程数 mixed、这些过程含报告数 events、全表冰雹报告比例 probability。设每个过程大小 n 固定，各报告按全表比例 p 独立取类型，则各过程混合概率为 1−pⁿ−(1−p)ⁿ。报模型期望混合过程总数 expected 和实际同过程异类报告无序对总数 pairs。若 |mixed−expected|/expected>10% 则拒用该模型描述。判断，解释对数统计的偏重、为何不宜直接归因天气机制，并提出更合适的对照。",
        "按实际和期望的相对差异判断。",
        "解释异类对数随两类报告数的乘积增长，偏重大过程。",
        "指出报告方式、地区或时段构成也可影响共现。",
        "提出按时间、地域或观测条件等分层的对照或置换方法。",
    )


def soundings():
    seen = set()
    unique = {}
    with (CACHE / "USM00072311-data.txt").open("rb") as f:
        for line in f:
            if line.startswith(b"#"):
                _, yr, mo, dy, h = line.split()[:5]
                use = 1970 <= int(yr) < 1990 and h in (b"00", b"12")
                if use:
                    day = (date(int(yr), int(mo), int(dy)) - date(1970, 1, 1)).days
                    hour = int(h)
            elif use and line[:1] == b"1":
                p = int(line[9:15])
                if p in (85000, 70000, 50000, 40000, 30000):
                    key = (day, hour, p // 100)
                    if key in seen:
                        unique.pop(key, None)
                        continue
                    vals = [int(line[j : j + 5]) for j in (16, 22, 40, 46)]
                    unique[key] = tuple(v if v not in (-9999, -8888) else None for v in vals)
                    seen.add(key)
    return rows("day hour level height temp bearing speed", ((*k, *v) for k, v in sorted(unique.items())))


def igra():
    d = soundings()
    profiles = defaultdict(dict)
    for r in d:
        profiles[r.day, r.hour][r.level] = r
    label = "美国佐治亚州 Athens 探空，以日序 day 和 UTC 小时 hour 标识一次剖面，level 是气压层（hPa），空白缺测。"
    lapse = {}
    for k, p in profiles.items():
        if {850, 700} <= p.keys():
            a, b = p[850], p[700]
            if None not in (a.height, b.height, a.temp, b.temp) and b.height > a.height:
                lapse[k] = 100 * (a.temp - b.temp) / (b.height - a.height)
    paired = [(v, lapse[i, 12]) for (i, h), v in lapse.items() if h == 0 and (i, 12) in lapse]
    task(
        "igra",
        [r for r in d if r.level >= 700],
        "day hour level height temp",
        dict(
            days=len(paired),
            change=avg(b - a for a, b in paired),
            rising=sum(b > a for a, b in paired),
            new=sum(a >= 0 > b for a, b in paired),
            ended=sum(a < 0 <= b for a, b in paired),
            prevalence=avg((b < 0) - (a < 0) for a, b in paired),
        ),
        """with a as (select l.day,l.hour,100.*(l.temp-h.temp)/(h.height-l.height) v from t l join t h using(day,hour)
         where l.level=850 and h.level=700 and h.height>l.height and l.temp is not null and h.temp is not null),
         b as (select day,min(case when hour=0 then v end) x,min(case when hour=12 then v end) y from a group by day having count(*)=2)
         select count(*),avg(y-x),sum(y>x),sum(x>=0 and y<0),sum(x<0 and y>=0),avg(y<0)-avg(x<0) from b""",
        label
        + "用850与700两层温度 temp（0.1°C）和位势高度 height（米），递减率定义为下层减上层温度除以上层减下层高度，换算成°C/km。仅保留两层温高齐全且700高度更高的剖面，按同一 UTC 日配对00、12时，两次都有效才用。报配对日数 days、12减00时递减率平均差 change、递减率严格上升的天数 rising。负递减率为逆温，报新出现逆温天数 new、逆温消失天数 ended、12减00时逆温比例差 prevalence。若比例差为正才称12时逆温更常见。判断，核对转换恒等式，解释两层逆温指标的局限及怎样验证。",
        "根据逆温比例差符号判断频率方向。",
        "核对比例差等于新增减消失再除配对日数。",
        "指出层平均可能漏掉薄层逆温或两时点不足以描述日变化。",
        "提出利用高垂直分辨率、更多时次或独立探空复核等方案。",
    )

    values = []

    def thickness(a, b):
        return 287.05 / 9.80665 * (273.15 + (a.temp + b.temp) / 20) * math.log(a.level / b.level)

    for p in profiles.values():
        if {850, 700, 500} <= p.keys():
            a, b, c = p[850], p[700], p[500]
            if None not in (a.height, c.height, a.temp, b.temp, c.temp):
                h = c.height - a.height
                values.append((thickness(a, c) - h, thickness(a, b) + thickness(b, c) - h))
    task(
        "igra",
        [r for r in d if r.level >= 500],
        "day hour level temp height",
        dict(
            profiles=len(values),
            one=avg(abs(x) for x, y in values),
            two=avg(abs(y) for x, y in values),
            bias=avg(y for x, y in values),
            wins=sum(abs(y) < abs(x) for x, y in values),
        ),
        """with g as (select day,hour,max(case when level=850 then temp end) a,max(case when level=700 then temp end) b,
         max(case when level=500 then temp end) c,max(case when level=500 then height end)-max(case when level=850 then height end) h
         from t group by day,hour), x as (select 287.05/9.80665*(273.15+(a+c)/20.)*log(1.7)-h u,
         287.05/9.80665*((273.15+(a+b)/20.)*log(850./700)+(273.15+(b+c)/20.)*log(1.4))-h v from g
         where a is not null and b is not null and c is not null and h is not null)
         select count(*),avg(abs(u)),avg(abs(v)),avg(v),sum(abs(v)<abs(u)) from x""",
        label
        + "以850、700、500三层温度 temp（0.1°C）及850和500两端位势高度 height（米）完整为准。干空气测高公式估算从 p1 到 p2 的厚度 H=(287.05/9.80665)×两端绝对温度算术均值×ln(p1/p2)，温度 K=摄氏度+273.15，p1>p2。比较直接850到500与经700分两段相加，相对 height(500)−height(850) 计算。报剖面数 profiles，两法平均绝对误差 one、two（米），分段法平均偏差 bias（估计减记录，米）、绝对误差严格改善剖面数 wins。若 two<one 且 wins 过半才采纳分段。判断，解释分段和忽略水汽的影响，提出检验。",
        "同时比较平均绝对误差和改善占比，按规则判断。",
        "说明中间层可刻画垂直温度曲率或可能引入测量误差。",
        "说明湿空气需虚温，忽略水汽可能低估厚度。",
        "提出用湿度修正、加密层积分或独立高度资料等验证。",
    )

    pairs = []
    for p in profiles.values():
        if {850, 300} <= p.keys():
            a, b = p[850], p[300]
            if None not in (a.speed, b.speed, a.bearing, b.bearing):
                theta = math.radians(a.bearing - b.bearing)
                vector = math.hypot(a.speed * math.sin(theta), a.speed * math.cos(theta) - b.speed) / 10
                pairs.append((abs(b.speed - a.speed) / 10, vector, math.cos(theta) < -1e-10))
    task(
        "igra",
        [r for r in d if r.level in (850, 300)],
        "day hour level bearing speed",
        dict(
            valid=len(pairs),
            scalar=avg(x for x, y, z in pairs),
            vector=avg(y for x, y, z in pairs),
            strong=sum(y >= 20 - 1e-10 for x, y, z in pairs),
            missed=sum(x < 20 and y >= 20 - 1e-10 for x, y, z in pairs),
            obtuse=sum(x < 20 and y >= 20 - 1e-10 and z for x, y, z in pairs),
        ),
        """with a as (select abs(l.speed-h.speed)/10. x,abs(l.bearing-h.bearing) d,
         l.speed*l.speed+h.speed*h.speed-2*l.speed*h.speed*cos(radians(l.bearing-h.bearing)) q
         from t l join t h using(day,hour) where l.level=850 and h.level=300 and l.speed is not null and l.bearing is not null
         and h.speed is not null and h.bearing is not null)
         select count(*),avg(x),avg(sqrt(max(0,q))/10),sum(q>=40000-1e-7),sum(x<20 and q>=40000-1e-7),
         sum(x<20 and q>=40000-1e-7 and d>90 and d<270) from a""",
        label
        + "只用850、300两层风向 bearing（从北顺时针，度）和风速 speed（0.1 m/s）均有效的剖面。两风速先换成 m/s，记作 a、b，风向差 θ。报有效剖面数 valid、|a−b|的均值 scalar、矢量差模 V=√(a²+b²−2ab cosθ) 的均值 vector。以 V≥20 为强切变（距20不足10⁻¹⁰按相等），报强切变数 strong、其中 |a−b|<20 的漏判数 missed 及漏判中最小夹角严格大于90°的个数 obtuse。若漏判比例超过10%则不用标量差替代。判定，说明漏判和误报方向、风向误差影响及复验方法。",
        "以漏判数除以强切变数对照10%决定。",
        "说明转向也产生切变，标量差不超过矢量差，理论上不会产生该阈值的额外误报。",
        "说明方向不确定会影响矢量差、夹角或临界分类。",
        "提出扰动方向、提高测量精度或独立风廓线对照等核查。",
    )

    heights = []

    def freeze(a, b):
        return a.height + (b.height - a.height) * a.temp / (a.temp - b.temp)

    for p in profiles.values():
        if {850, 700, 500, 400, 300} <= p.keys():
            profile = [p[i] for i in (850, 700, 500, 400, 300)]
            if any(r.temp is None or r.height is None for r in profile):
                continue
            layers = list(zip(profile, profile[1:]))
            if profile[0].temp > 0 >= profile[-1].temp and all(a.height < b.height for a, b in layers):
                zeros = [freeze(a, b) for a, b in layers if a.temp > 0 >= b.temp]
                heights.append((zeros[0], freeze(profile[0], profile[-1]), len(zeros)))
    task(
        "igra",
        d,
        "day hour level height temp",
        dict(
            n=len(heights),
            multi=sum(z > 1 for x, y, z in heights),
            base=avg(x for x, y, z in heights),
            bias=avg(y - x for x, y, z in heights),
            mae=avg(abs(x - y) for x, y, z in heights),
            large=sum(abs(x - y) > 500 + 1e-8 for x, y, z in heights),
        ),
        """with a as (select *,lead(temp) over w u,lead(height) over w h from t window w as(partition by day,hour order by level desc)),
         b as (select *,case when temp>0 and u<=0 then height+(h-height)*1.*temp/(temp-u) end f from a),
         g as (select day,hour,count(f) c,min(f) x,min(height) l,max(height) m,
         max(case when level=850 then temp end) k,max(case when level=300 then temp end) z from b group by day,hour
         having count(temp)=5 and count(height)=5 and sum(h>height)=4 and k>0 and z<=0),
         e as (select c,x,l+(m-l)*1.*k/(k-z)-x d from g)
         select count(*),sum(c>1),avg(x),avg(d),avg(abs(d)),sum(abs(d)>500+1e-8) from e""",
        label
        + "取850、700、500、400、300五层位势高度 height（米）与温度 temp（0.1°C）完整且高度依次严格增加、850温度>0、300温度≤0的剖面。从低到高，相邻温度由正到非正就计一次穿越，按温度随高度线性变化插得零度高度。以首次穿越为参照，比较仅用850与300两端直接插值。报剖面数 n、多次穿越数 multi、参照高度均值 base、两端法减参照的均值 bias、平均绝对差 mae（均为米）及绝对差严格>500米的个数 large（与阈值相距≤10⁻⁸米按相等）。若 large/n>0.10则拒绝两端近似。判断，解释多次穿越和参照的局限并设计核验。",
        "按大误差比例判定是否接受两端近似。",
        "说明非单调温度廓线可能导致多次穿越，两端连线不能表达。",
        "说明五层插值仍可能漏掉薄层或存在层内非线性。",
        "提出以高分辨率探空、其他独立廓线或加密层重建等复核。",
    )


if __name__ == "__main__":
    main()
