#!/usr/bin/env python3
"""Build the natural science fieldstudy set, checking each projection independently in SQLite."""

import argparse
import csv
import hashlib
import io
import json
import math
import sqlite3
import subprocess
from collections import Counter, defaultdict, namedtuple
from datetime import datetime
from operator import attrgetter
from pathlib import Path
from statistics import fmean as avg
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/fieldstudy/nature"
CACHE = OUT / "cache"
NOAA = "https://library.noaa.gov/blogs/news-research-highlights/question-of-the-quarter-noaacopyright"
SOURCES, CASES = {}, []


URL = {
    "stars.csv": "https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv",
    "geo.txt": "https://kp.gfz.de/app/files/Kp_ap_Ap_SN_F107_since_1932.txt",
    "eop.txt": "https://raw.githubusercontent.com/astropy/astropy-iers-data/95d00b2ebab26a70982b2aa5a01be2e81cf4f78b/astropy_iers_data/data/eopc04.1962-now",
    "w2019a.zip": "https://www.bgc-jena.mpg.de/wetter/data/mpi_roof_2019a.zip",
    "w2019b.zip": "https://www.bgc-jena.mpg.de/wetter/data/mpi_roof_2019b.zip",
    "w2020a.zip": "https://www.bgc-jena.mpg.de/wetter/data/mpi_roof_2020a.zip",
    "w2020b.zip": "https://www.bgc-jena.mpg.de/wetter/data/mpi_roof_2020b.zip",
    "mlo.csv": "https://gml.noaa.gov/webdata/ccgg/trends/co2/co2_mm_mlo.csv",
    "gl.csv": "https://gml.noaa.gov/webdata/ccgg/trends/co2/co2_mm_gl.csv",
    "sst.txt": "https://www.cpc.ncep.noaa.gov/data/indices/ersst5.nino.mth.91-20.ascii",
    "vk.txt": "https://www.ncei.noaa.gov/pub/data/paleo/icecore/antarctica/vostok/deutnat.txt",
    "iceco2.txt": "https://www.ncei.noaa.gov/pub/data/paleo/icecore/antarctica/vostok/co2nat.txt",
    "sn.txt": "https://raw.githubusercontent.com/PantheonPlusSH0ES/DataRelease/82af1443540fa9e046c317545c9b93cbbad573f8/Pantheon%2B_Data/4_DISTANCES_AND_COVAR/Pantheon%2BSH0ES.dat",
}
HASH = {
    "stars.csv": "d9f69fd86bbf90a4e4d52b4c5c53eacfa6dfc0bfdef85bfd94f095e0bebe4ebd",
    "geo.txt": "eb62077fabf85315a57d3716f723b7dd81db42c59949e700677c27dd0e03b93a",
    "eop.txt": "582e23adbcec80e90fa8e204cc8c956eaa53cc0ed5c18207fc33c987f9907c0d",
    "w2019a.zip": "25c580b02ff62394ac2510a505cc54afa03dedb1ebb7f439ae0e52e04e9e0119",
    "w2019b.zip": "c24fce30fec418b7430102b8c01692d8eff9cc6b609b43e76f5a9966b4e2fcde",
    "w2020a.zip": "6a0be0552a2a26a04c3b41a5281d4a55ae251d4c65ce630971a8662f43b31f9f",
    "w2020b.zip": "c37eca910ee2803b17b8c587f3194bc7625abf994576c50f32538dd7cb65ac77",
    "mlo.csv": "8b7268713a131a4dfa74360f0286bf36f97a171603177ae20df5ff0dbe256493",
    "gl.csv": "995b47ff566fb02df8c311abba6010307111c35be58c0d6f40206c2b247e92f0",
    "sst.txt": "1f4035ee558b9aa2d4f95c13fad68f5a4b7a68215db86213630b3edd3e1dce2d",
    "vk.txt": "c69eca96499bece4b2f65d4e40240f52e0bfb4027383b3f2db68a1b3e36c75f6",
    "iceco2.txt": "22a688bf42651d157a974f585af00583531c88e2b3f6e90ec904ec50ab9e7f65",
    "sn.txt": "1cb0fc379ef066afdc2ffd1857681cc478024570d8a3eba284fb645775198cf8",
}
FULL = {
    "geo.txt": "f84a04eb90261ac0bdfd657b01df1e1284c14508185c01c3ad1ef874acf98462",
    "mlo.csv": "6b9fb4b215dfc1b83c5248c37c2b6b2d87728600bbd920aaee7bc67b144a52a6",
    "gl.csv": "d6621deed45dd49827e479b3b243ec7f13fb3f8ae2caec8d428a65cb5fdf150b",
    "sst.txt": "bedcd0683c07f7ccb2ae358a90cb39d57413dcc8881027e0c30a1811f6d58012",
}


def sources():
    source(
        "hyg",
        "恒星天文学",
        "HYG 4.1",
        "David Nash / Astronomy Nexus",
        "https://github.com/astronexus/HYG-Database/tree/main/hyg",
        "Project fields and retain 0 < distance < 100000 pc. Variable subset requires both limits.",
        ["stars.csv"],
        "CC BY-SA 4.0",
        "https://github.com/astronexus/HYG-Database/blob/main/LICENSE",
    )
    source(
        "kp",
        "空间物理",
        "GFZ Kp, ap and F10.7",
        "Matzka et al. (2021) / GFZ, DRAO and Natural Resources Canada",
        "https://doi.org/10.5880/Kp.0001",
        "1960–2019 UT days. Strip header, sunspot numbers and normalize whitespace. Expand three-hour bins.",
        ["geo.txt"],
        "CC BY 4.0 for included fields",
        "https://kp.gfz.de/en/data",
    )
    source(
        "eop",
        "地球物理",
        "IERS 20 C04, 0h UTC",
        "IERS Earth Orientation Centre / Paris Observatory via Astropy",
        "https://data.iers.org/eop.php",
        "1985–2019, select fields and dates.",
        ["eop.txt"],
        "Public data, acknowledge IERS. Astropy package BSD-3-Clause. No additional data rights presumed.",
        "https://github.com/astropy/astropy-iers-data",
    )
    source(
        "wx",
        "大气物理",
        "Jena Beutenberg roof observations",
        "Max Planck Institute for Biogeochemistry, Jena",
        "https://www.bgc-jena.mpg.de/wetter/weather_data.html",
        "2019–2020 timestamps. Exclude duplicate times and invalid wind.",
        [n for n in URL if n.startswith("w20")],
        "CC BY 4.0",
        "https://creativecommons.org/licenses/by/4.0/",
    )
    source(
        "co",
        "大气化学",
        "NOAA GML monthly CO2, MLO and global marine",
        "Lan, Keeling, Tans and Thoning / NOAA GML and SIO",
        "https://gml.noaa.gov/ccgg/trends/data.html",
        "Match monthly rows 1980–2020. Retain sampling and uncertainty fields.",
        ["gl.csv", "mlo.csv"],
        "NOAA public data, cite providers",
        "https://gml.noaa.gov/ccgg/trends/data.html",
    )
    source(
        "sst",
        "海洋学",
        "CPC ERSSTv5 Niño regions, 1991–2020 reference",
        "NOAA Climate Prediction Center",
        "https://www.cpc.ncep.noaa.gov/data/indices/",
        "1950–2019. Monthly projections and sequential month ID.",
        ["sst.txt"],
    )
    source(
        "ice",
        "古气候学",
        "Vostok isotope and gas data, GT4",
        "Petit et al. (1999, 2001) / NOAA WDS Paleoclimatology",
        "https://www.ncei.noaa.gov/metadata/geoportal/rest/metadata/item/noaa-icecore-2453/html",
        "Retain GT4 ice ages and local proxy records. Pair gas ages with nearest ice ages for comparison.",
        ["vk.txt", "iceco2.txt"],
        "NOAA WDS public archive, cite original publication and dataset",
        "https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=noaa-icecore-2453",
    )
    source(
        "sn",
        "观测宇宙学",
        "Pantheon+SH0ES nominal supernova distances",
        "Brout et al. and Riess et al. (2022)",
        "https://github.com/PantheonPlusSH0ES/DataRelease",
        "Select nominal light curve fields. Prefix CID to preserve text identifiers.",
        ["sn.txt"],
        "Public research data, no separate redistribution licence assumed",
        "https://github.com/PantheonPlusSH0ES/DataRelease/tree/main/Pantheon%2B_Data/4_DISTANCES_AND_COVAR",
    )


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
        sourceId="fieldstudy-nature-" + key,
        domain=subject,
        sourceName=name,
        creator=creator,
        url=page,
        license=license,
        licenseUrl=terms,
        transformations=changes,
        files=[
            dict(file=f, url=URL[f], sha256=HASH[f], initialDownloadSha256=FULL.get(f, HASH[f]))
            for f in files
        ],
    )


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
                        "480",
                        "--max-filesize",
                        "50000000",
                        item["url"],
                    ]
                )
                blob = extract(p.name, blob)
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
        for f in ("sqrt", "log10"):
            db.create_function(f, 1, lambda x, fn=getattr(math, f): None if x is None else fn(x))
        db.create_function("power", 2, math.pow)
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
        "按附件整表计算。未注明开闭的区间含端点，占比和各项比率均用小数，不乘100。按表中十进制值判界，中间不舍入。"
        + body
        + "仅返回一个 JSON 对象，数值键为 "
        + "、".join(expected)
        + "，另给字符串键 diagnosis，用中文结合数值作决策，解释物理机制、可能的偏差或替代解释，设计能区分解释的检验并说明什么结果会推翻判断。计数用整数，其余数值至少保留六位小数或给出原值。"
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
        and 0 < len(data) <= 500000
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
    CASES.clear()
    SOURCES.clear()
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--offline", action="store_true")
    sources()
    fetch(p.parse_args().offline)
    for generate in (stars, geomag, eop, weather, carbon, sst, ice, supernova):
        generate()
    counts = Counter(r["sourceId"] for r in CASES)
    if (
        len(CASES) != 35
        or len(SOURCES) < 8
        or len(counts) != len(SOURCES)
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
    print(
        len(CASES),
        "tasks,",
        len(counts),
        "sources,",
        sum(len(r["expected"]) for r in CASES),
        "numbers,",
        sum(r["rows"] for r in CASES),
        "rows",
    )


def extract(name, b):
    if name in ("gl.csv", "mlo.csv"):
        return b"".join(line for line in b.splitlines(True) if b"1980" <= line[:4] <= b"2020")
    if name == "geo.txt":
        # Remove SN (separate licence), preserve raw index fields.
        return b"".join(
            b" ".join(line.split()[:24] + line.split()[25:]) + b"\n"
            for line in b.splitlines()
            if b"1960" <= line[:4] <= b"2019"
        )
    if name == "sst.txt":
        return b"".join(line for line in b.splitlines(True) if b"1950" <= line[:4] <= b"2019")
    return b


def span(values):
    return max(values) - min(values)


def stars():
    with (CACHE / "stars.csv").open(encoding="utf8") as fh:
        stars = rows(
            "sid primary_id pc v abs_v bv pmra pmdec faint bright",
            (
                (
                    int(r["id"]),
                    int(r["comp_primary"]),
                    float(r["dist"]),
                    float(r["mag"]),
                    float(r["absmag"]),
                    float(r["ci"]) if r["ci"] else None,
                    float(r["pmra"]),
                    float(r["pmdec"]),
                    float(r["var_min"]) if r["var_min"] else None,
                    float(r["var_max"]) if r["var_max"] else None,
                )
                for r in csv.DictReader(fh)
                if 0 < float(r["dist"]) < 100000
            ),
        )
    red = [r for r in stars if r.bv is not None and r.bv >= 1 and r.pc <= 200]

    def bright_fraction(lo, hi, limit):
        return avg(r.abs_v <= 1 for r in red if lo < r.pc <= hi and r.abs_v <= limit)

    task(
        "hyg",
        stars,
        "sid pc bv v abs_v",
        dict(
            n_red=len(red),
            near=bright_fraction(0, 50, math.inf),
            outer=bright_fraction(100, 200, math.inf),
            near_cut=bright_fraction(0, 50, 2.4),
            outer_cut=bright_fraction(100, 200, 2.4),
        ),
        """WITH a AS (SELECT *,abs_v<=1 AS b FROM t WHERE bv>=1 AND pc<=200)
        SELECT count(*),avg(CASE WHEN pc<=50 THEN b END),avg(CASE WHEN pc>100 THEN b END),
        avg(CASE WHEN pc<=50 AND abs_v<=2.4 THEN b END),avg(CASE WHEN pc>100 AND abs_v<=2.4 THEN b END) FROM a""",
        "研究组拟利用高光度成员占红星的比例判断远处恒星是否演化更快。B−V 色指数 bv≥1 mag 且距离 pc≤200 秒差距的行数 n_red（空值排除）。"
        "其中绝对目视星等 abs_v≤1 mag 的比例分别在 pc≤50 和 100<pc≤200 壳层算 near、outer。在两壳分别先限 abs_v≤2.4 再算 near_cut、outer_cut。"
        "视星等 v 越小越亮。判断是否采纳推断，结合视亮度随距离变化解释截断对分母和可比分布的影响，给出更深巡天能检验的预测。",
        "结合原始与截断后两组差异判定演化推断的证据强度。",
        "说明远处同光度星更暗，漏掉暗红星可抬高高光度比例。",
        "指出共同绝对星等截断改变目标总体且不保证完备，或具体分析消光或视差误差的残余影响。",
        "在相同体积和色限下测完备率或补测暗星，用校正后远近差是否持续区分解释。",
    )

    def speed(r):
        return 0.00474047 * r.pc * math.hypot(r.pmra, r.pmdec)

    d = [r for r in stars if r.pc <= 150 and r.v <= 9]
    fast = [r for r in d if speed(r) >= 60]

    def high(r):
        return math.hypot(r.pmra, r.pmdec) >= 150

    task(
        "hyg",
        stars,
        "sid v pc pmra pmdec",
        dict(
            sample=len(d),
            fast=len(fast),
            selected=sum(map(high, d)),
            hit=sum(map(high, fast)),
            inner_recall=avg(high(r) for r in fast if r.pc <= 50),
            outer_recall=avg(high(r) for r in fast if r.pc > 50),
        ),
        """WITH a AS (SELECT pc,sqrt(pmra*pmra+pmdec*pmdec) u FROM t WHERE pc<=150 AND v<=9),
        b AS (SELECT pc,u>=150 h,0.00474047*pc*u>=60 f FROM a)
        SELECT count(*),sum(f),sum(h),sum(h*f),avg(CASE WHEN f AND pc<=50 THEN h END),
        avg(CASE WHEN f AND pc>50 THEN h END) FROM b""",
        "后续观测拟只按自行筛选星表中的高速星。距离 pc≤150 秒差距且视星等 v≤9 mag 为样本 sample 行。"
        "两个自行分量 pmra、pmdec（毫角秒/年）平方和开方为 u，切向速率代理量为 0.00474047×pc×u km/s。"
        "在该样本中，速率≥60 为 fast 行，u≥150 为 selected 行，交集 hit 行。在 fast 内算 pc≤50、pc>50 各自入选比例 inner_recall、outer_recall。"
        "是否应改成随距离变化的阈值？讨论测距误差及由切向速率到空间速率的限制，设计独立检验。",
        "用命中及两区召回差评估统一阈值的代价。",
        "由角速度的投影关系说明距离增加时同速星可能漏选并给出阈值调整方向。",
        "解释距离误差怎样使速率跨阈，且径向分量缺失会漏掉近视线高速运动。",
        "对入选及漏选对象做独立视差、自行或光谱复核，说明如何据分层召回变化推翻方案。",
    )
    variable = [r for r in stars if r.faint is not None and r.bright is not None]
    cross = [r for r in variable if r.bright <= 8 < r.faint]
    task(
        "hyg",
        variable,
        "sid pc v bright faint",
        dict(
            cross=len(cross),
            miss=sum(r.v > 8 for r in cross),
            swing=avg(r.faint - r.bright for r in cross),
            wide=sum(r.faint - r.bright >= 1 for r in cross),
            persistent=sum(r.faint <= 8 for r in variable),
        ),
        """SELECT sum(bright<=8 AND faint>8),sum(bright<=8 AND faint>8 AND v>8),
        avg(CASE WHEN bright<=8 AND faint>8 THEN faint-bright END),
        sum(bright<=8 AND faint>8 AND faint-bright>=1),sum(faint<=8) FROM t""",
        "变星跟踪器极限为8 mag（越小越亮）。本表有亮端 bright、暗端 faint 及目录视星等 v，单位均为 mag。"
        "求 bright≤8<faint 的行数 cross，其中 v>8 的行数 miss、faint−bright 均值 swing 及该差≥1 的行数 wide。另求全表 faint≤8 的行数 persistent。"
        "临时捕获和持续跟踪是否共用 v≤8 名单？结合星等与通量、极值采样的关系说明，并设计测试区分相位遗漏与仪器漏检。",
        "以跨界和漏选数据区分捕获机会与连续可见的名单需求。",
        "解释星等变暗对应通量下降穿过检测限，跨界目标并非全相位可用。",
        "说明目录极值或单个代表星等受采样影响，无法给出占空比或保证未来可见。",
        "给出独立更深同步测光或等价对照并说明何种相位和检出对应关系否定某一解释。",
    )
    multi = [a for a in groups(stars, attrgetter("primary_id")).values() if len(a) > 1]

    def combined(a):
        return -2.5 * math.log10(sum(10 ** (-0.4 * r.v) for r in a))

    tasks = [(min(r.v for r in a), combined(a)) for a in multi]
    task(
        "hyg",
        stars,
        "sid primary_id v pc",
        dict(
            groups=len(tasks),
            resolved=sum(x <= 8 for x, y in tasks),
            merged=sum(y <= 8 for x, y in tasks),
            gain=avg(x - y for x, y in tasks),
            strong=sum(x - y >= 0.5 for x, y in tasks),
        ),
        """WITH a AS (SELECT min(v) x,-2.5*log10(sum(power(10,-0.4*v))) y FROM t
        GROUP BY primary_id HAVING count(*)>1) SELECT count(*),sum(x<=8),sum(y<=8),avg(x-y),sum(x-y>=0.5) FROM a""",
        "预算评估把星表相同 primary_id 且至少两行的分组视为可能混叠的系统。求组数 groups。"
        "视星等 v（mag）取组内最小值 x，假设各分量通量独立且完全混叠，合成星等 y=−2.5 log10(Σ10^(−0.4v))。"
        "x≤8 的组数为 resolved、y≤8 的组数为 merged。全组 x−y 均值 gain（mag）、该差≥0.5 的组数 strong。"
        "能否把新增系统数直接计入低分辨率设备收益？说明角分辨率及目录测光口径如何影响这一判断，并提出实测判据。",
        "根据两个达标组数及增亮分布评估可计入的候选收益。",
        "解释通量叠加为何可能让各自偏暗的系统越过阈值。",
        "指出同编号不保证在点扩散函数内且若目录已有合并测光会重复计光。",
        "用高分辨率分量图像模拟或实测不同分辨率下的测光，说明何种新增检出结果会否定预测。",
    )
    d = [r for r in stars if r.bv is not None and r.pc <= 300 and r.v <= 9]

    def weights(r):
        return 10 ** (-0.4 * r.v)

    def share(a):
        return sum(weights(r) for r in a if r.bv < 0.3) / sum(map(weights, a))

    task(
        "hyg",
        stars,
        "sid pc bv v",
        dict(
            targets=len(d),
            fraction=avg(r.bv < 0.3 for r in d),
            flux=share(d),
            masked=share([r for r in d if r.v >= 3]),
            masked_count=sum(r.v < 3 for r in d),
        ),
        """WITH a AS (SELECT bv<0.3 b,power(10,-0.4*v) w,v FROM t
        WHERE bv IS NOT NULL AND pc<=300 AND v<=9)
        SELECT count(*),avg(b),sum(w*b)/sum(w),sum(w*b*(v>=3))/sum(w*(v>=3)),sum(v<3) FROM a""",
        "光度计要模拟星表目标叠加后的目视光通量，能否按星数配置蓝星贡献？距离 pc≤300 秒差距、视星等 v≤9 mag 且 B−V 色指数 bv 非空为 targets 行。"
        "其中蓝星 bv<0.3 mag 的行数占比 fraction 和以 10^(−0.4v) 为权的通量占比 flux。"
        "屏蔽 v<3 的 masked_count 行后重算通量占比 masked。结合亮源权重、波段及漏检讨论模拟局限并设计标定。",
        "比较星数和两种通量占比，说明按星数配比的误差方向。",
        "解释对数星等对应指数通量权重，亮源屏蔽可能改变蓝星相对贡献。",
        "说明波段响应与星色耦合或限星等缺失怎样影响模拟适用性。",
        "用同波段实测叠加及屏蔽前后对照，说明什么结果会否定加权预测。",
    )


def geomag():
    data = [line.split() for line in (CACHE / "geo.txt").read_text().splitlines()]
    bins = rows(
        "utday slot kp amp daily",
        ((int(r[3]), i + 1, float(r[7 + i]), int(r[15 + i]), int(r[23])) for r in data for i in range(8)),
    )
    days = rows(
        "utday month_no year_no daily observed adjusted",
        ((int(r[3]), int(r[1]), int(r[0]), int(r[23]), float(r[24]), float(r[25])) for r in data),
    )
    if any(a.utday + 1 != b.utday for a, b in zip(days, days[1:])) or any(
        min(r.kp, r.amp, r.daily) < 0 for r in bins
    ):
        raise ValueError("incomplete geomagnetic coverage")
    daily = groups(bins, attrgetter("utday"))
    storm = [a for a in daily.values() if max(r.kp for r in a) >= 5]
    task(
        "kp",
        bins,
        "utday slot kp daily",
        dict(
            events=len(storm),
            flagged=sum(r.daily >= 30 for r in days),
            missed=sum(a[0].daily < 30 for a in storm),
            brief=sum(sum(r.kp >= 5 for r in a) == 1 and a[0].daily < 30 for a in storm),
            false_days=sum(r.daily >= 30 for r in days) - sum(a[0].daily >= 30 for a in storm),
        ),
        """WITH a AS (SELECT utday,sum(kp>=5) n,max(daily) d FROM t GROUP BY utday)
        SELECT sum(n>0),sum(d>=30),sum(n>0 AND d<30),sum(n=1 AND d<30),sum(n=0 AND d>=30) FROM a""",
        "地磁台站想用日 Ap≥30 代替三小时峰值筛选复查日。utday 为连续世界日编号，slot 为日内三小时序号，daily 为日 Ap，kp 为三小时 Kp，两者无量纲。"
        "以任一 kp≥5 为目标日 events，daily≥30 为标记日 flagged。求漏标日 missed、其中仅一个时段 kp 达标的日数 brief 以及误标日 false_days。"
        "是否替代？区分峰值与持续扰动，说明由 Kp 查表换算等效幅度再平均得到的日指标与峰值是否独立，如何用台站实测检验方案。",
        "对照漏标与误标并联系短峰数量判断日规则能否替代。",
        "解释短时峰值会被日均稀释，持续中等扰动也可能抬高日值。",
        "说明 Ap 由 Kp 转换后的分段指数聚合，两者比较不提供独立地面影响证据。",
        "以独立地方磁场变化对比两类错分日，给出改变规则选择的实测标准。",
    )
    cases = [
        i
        for i in range(2, len(days) - 2)
        if days[i].daily >= 40 and max(days[i - 1].daily, days[i - 2].daily) < 20
    ]
    task(
        "kp",
        days,
        "utday daily",
        dict(
            onsets=len(cases),
            before=avg(days[i - 1].daily for i in cases),
            peak_day=avg(days[i].daily for i in cases),
            next_day=avg(days[i + 1].daily for i in cases),
            second=avg(days[i + 2].daily for i in cases),
            sustained=sum(days[i + 2].daily >= 20 for i in cases),
        ),
        """WITH a AS (SELECT daily d,lag(daily,2) OVER w p2,lag(daily) OVER w p,
        lead(daily) OVER w n,lead(daily,2) OVER w n2 FROM t WINDOW w AS (ORDER BY utday))
        SELECT count(*),avg(p),avg(d),avg(n),avg(n2),sum(n2>=20) FROM a
        WHERE p2<20 AND p<20 AND d>=40 AND n2 IS NOT NULL""",
        "地磁观测拟在突增日后只加密一天。utday 连续，daily 为日 Ap（无量纲）。仅取前后各两日齐全、前两日各<20 且当日≥40 的突增日。"
        "求其个数 onsets，前一日、当日、次日、后天的 Ap 跨事件均值依次为 before、peak_day、next_day、second，后天仍≥20 的次数 sustained。"
        "判断漏掉持续扰动的风险。解释可能的恢复过程、选择峰值带来的偏差，如何区分缓慢恢复与二次外部驱动？",
        "结合尾日的均值和仍高事件数评价单日延长覆盖。",
        "给出磁层储能耗散或持续能量输入维持扰动的具体过程。",
        "说明按高值触发并限定低基线会带来回归均值，平均下降不直接测量恢复时间。",
        "用同期太阳风输入和磁层或台站响应的时序区分再驱动与恢复，明确否定条件。",
    )
    a = [i for i in range(len(days) - 28) if days[i].daily >= 30]

    def recur(k):
        return avg(days[i + k].daily >= 30 for i in a)

    task(
        "kp",
        days,
        "utday year_no daily",
        dict(
            starts=len(a),
            week=recur(7),
            early=recur(26),
            rotation=recur(27),
            late=recur(28),
            background=avg(r.daily >= 30 for r in days),
        ),
        """WITH a AS (SELECT daily,lead(daily,7) OVER w a7,lead(daily,26) OVER w a26,
        lead(daily,27) OVER w a27,lead(daily,28) OVER w a28 FROM t WINDOW w AS (ORDER BY utday))
        SELECT count(*),avg(a7>=30),avg(a26>=30),avg(a27>=30),avg(a28>=30),
        (SELECT avg(daily>=30) FROM t) FROM a WHERE daily>=30 AND a28 IS NOT NULL""",
        "连续世界日 utday，daily 为日 Ap（无量纲）。拟按太阳自转安排下一次地磁加密。定义活动日 daily≥30。"
        "以之后有完整28天的每个活动日为起点，共 starts 个。求恰好第7、26、27、28天也是活动日的起点占比 week、early、rotation、late，另给全表活动日占比 background。"
        "是否固定只排第27天？解释复现与非唯一性、连日入选的影响，设计可检验的留出方案。",
        "将第27天的命中与相邻日、短滞后和基线对比，给出排程及漏测代价。",
        "说明共转结构可随日面转动重现，源区演变或传播时间变化会展宽窗口。",
        "指出连续起点及跨期活动水平变化可能使有效事件数偏少或背景不可比。",
        "按事件或年份留出，在相同观测预算下与基线对比，说明何种结果否定自转排程优势。",
    )
    a = [a for a in daily.values() if max(r.kp for r in a) >= 6]

    def top_share(a):
        return max(r.amp for r in a) / sum(r.amp for r in a)

    task(
        "kp",
        bins,
        "utday slot kp amp",
        dict(
            severe=len(a),
            mean_share=avg(map(top_share, a)),
            dominant=sum(top_share(v) > 0.5 for v in a),
            diluted=sum(avg(r.kp for r in v) < 4 for v in a),
            mean_amp=avg(avg(r.amp for r in v) for v in a),
        ),
        """WITH a AS (SELECT utday,1.0*max(amp)/sum(amp) f,avg(kp) k,avg(amp) m FROM t
        GROUP BY utday HAVING max(kp)>=6) SELECT count(*),avg(f),sum(f>0.5),sum(k<4),avg(m) FROM a""",
        "资源有限，强扰动日只保存最强三小时能否代表全天？utday 为世界日编号，slot 为三小时序号。kp 是准对数 Kp，amp 为由它查表得到的等效幅度 ap，均无量纲。"
        "仅取日最大 kp≥6 的 severe 天。算每天最大单段 amp 占当日 amp 总和的比例，报这些比例的均值 mean_share、超过一半的天数 dominant。"
        "另给这些天里日平均 kp<4 的天数 diluted 及各天平均 amp 的跨日均值 mean_amp。说明压缩损失、指标尺度和检验方式。",
        "利用最大段占比及过半天数判断只存单段能否反映全天。",
        "说明准对数值平均与按幅度求和对短峰的权重不同。",
        "指出指数总和不能直接当物理能量或单站完整波形，说明可能损失的时序信息。",
        "在保留全日的独立事件对照峰段和全日重建误差，给出能推翻压缩策略的指标。",
    )
    ok = [r for r in days if min(r.observed, r.adjusted) > 0]

    def ratio(m):
        return avg(r.observed / r.adjusted for r in ok if r.month_no == m)

    task(
        "kp",
        days,
        "utday month_no observed adjusted daily",
        dict(
            valid=len(ok),
            jan=ratio(1),
            jul=ratio(7),
            changed=sum((r.observed >= 150) != (r.adjusted >= 150) for r in ok),
            joint=sum(r.adjusted >= 150 and r.daily >= 30 for r in ok),
            high=sum(r.adjusted >= 150 for r in ok),
        ),
        """SELECT count(*),avg(CASE WHEN month_no=1 THEN 1.0*observed/adjusted END),
        avg(CASE WHEN month_no=7 THEN 1.0*observed/adjusted END),sum((observed>=150)!=(adjusted>=150)),
        sum(adjusted>=150 AND daily>=30),sum(adjusted>=150) FROM t WHERE observed>0 AND adjusted>0""",
        "要比较太阳本征活动并调度地磁加测。F10.7 射电流量 observed 为观测值，adjusted 归一到1个天文单位，单位 sfu（10⁻²² W m⁻² Hz⁻¹）。"
        "month_no 表示月份。仅取两者都正的 valid 天，求1月与7月各自 observed/adjusted 的日比值均值 jan、jul。"
        "按≥150 分类，求两者分类不一致的天数 changed。adjusted≥150 的 high 天中日 Ap（daily，无量纲）≥30 的天数 joint。"
        "选哪列比较太阳？能否单独触发地磁观测？解释年内变化、磁扰与辐射的区别，提出检验。",
        "用月比值和重分类判断本征活动比较应如何处理距离。",
        "说明日地距离变化经反平方律影响地球收到的射电流量并解释季节方向。",
        "根据联合和高流量天数说明单列触发局限，区分太阳辐射和磁层受太阳风驱动。",
        "给出距离订正复核或引入太阳风的独立期触发比较，并说明什么结果能推翻建议。",
    )


def eop():
    d = rows(
        "year_no month_no mjd polar_x polar_y dut1 rate_x rate_y lod lod_err",
        (
            (int(r[0]), int(r[1]), int(float(r[4])), *(float(r[i]) for i in (5, 6, 7, 10, 11, 12, 20)))
            for line in (CACHE / "eop.txt").read_text().splitlines()
            if "1985" <= line[:4] <= "2019"
            for r in [line.split()]
        ),
    )
    if any(a.mjd + 1 != b.mjd for a, b in zip(d, d[1:])):
        raise ValueError("nonconsecutive Earth orientation days")
    residuals = [b.dut1 - a.dut1 + (a.lod + b.lod) / 2 for a, b in zip(d, d[1:])]
    corrected = [x - 1 if x > 0.5 else x for x in residuals]
    task(
        "eop",
        d,
        "mjd dut1 lod",
        dict(
            intervals=len(residuals),
            jumps=sum(x > 0.5 for x in residuals),
            raw_ms=avg(abs(x) * 1000 for x in residuals),
            fixed_ms=avg(abs(x) * 1000 for x in corrected),
            peak_ms=max(map(abs, corrected)) * 1000,
        ),
        """WITH a AS (SELECT lead(dut1) OVER w-dut1+(lod+lead(lod) OVER w)/2.0 r FROM t WINDOW w AS (ORDER BY mjd)),
        b AS (SELECT r,r-(r>0.5) z FROM a WHERE r IS NOT NULL)
        SELECT count(*),sum(r>0.5),1000*avg(abs(r)),1000*avg(abs(z)),1000*max(abs(z)) FROM b""",
        "时间服务团队正在逐日核对地球自转数据。mjd 为连续修正儒略日，UTC 0时的 dut1=UT1−UTC 和 lod=日长相对86400秒的偏差，单位秒。"
        "相邻日残差 r=次日 dut1−当日 dut1+两日 lod 均值。r>0.5 秒时试减1秒。报日对 intervals、触发次数 jumps、"
        "处理前后平均绝对残差 raw_ms、fixed_ms 和处理后最大绝对残差 peak_ms（后三项毫秒）。"
        "应先查时间标尺还是突发物理加速？说明残差符号、阈值误改风险和独立核验方式。",
        "根据触发和残差的变化判断优先检查哪一环节。",
        "从日长增加导致 UT1 相对落后、正闰秒使差值正跳解释符号和量级。",
        "指出硬阈值可能吸收真实错误或无法处理反方向跳变，不能直接作为最终改数规则。",
        "逐日对照独立闰秒公告或连续原子时标重算，说明哪些未匹配跳变会否定解释。",
    )

    def moves(a, b):
        return math.hypot(b.polar_x - a.polar_x, b.polar_y - a.polar_y) * 1000

    def error(k):
        return [moves(a, b) for a, b in zip(d, d[k:])]

    yr, ch = error(365), error(433)
    task(
        "eop",
        d,
        "mjd polar_x polar_y",
        dict(
            annual=avg(yr),
            chandler=avg(ch),
            carry=avg(error(1)),
            paired=len(ch),
            wins=sum(a < b for a, b in zip(yr[68:], ch)),
        ),
        """WITH a AS (SELECT mjd,polar_x x,polar_y y,lag(polar_x) OVER w p,lag(polar_y) OVER w q,
        lag(polar_x,365) OVER w a,lag(polar_y,365) OVER w b,lag(polar_x,433) OVER w c,lag(polar_y,433) OVER w d
        FROM t WINDOW w AS (ORDER BY mjd)), z AS (SELECT sqrt((x-a)*(x-a)+(y-b)*(y-b)) u,
        sqrt((x-c)*(x-c)+(y-d)*(y-d)) v,sqrt((x-p)*(x-p)+(y-q)*(y-q)) f FROM a)
        SELECT 1000*avg(u),1000*avg(v),1000*avg(f),count(v),sum(u<v) FROM z""",
        "极移预测拟复用历史坐标。连续修正儒略日 mjd，polar_x、polar_y 单位角秒。分别以365、433、1天前的二维坐标代替当日值，"
        "在各自有前值的所有日期上算欧氏距离均值 annual、chandler、carry（毫角秒）。两长滞后同时可用的目标日数 paired，其中365天方案严格更优的天数 wins。"
        "能否据此认定只有周年项或只有钱德勒摆动？讨论混合运动与可用信息时点，设计同提前量比较。",
        "结合两个长滞后误差和同日期胜数评价复用，避免仅凭平均误差确认单一周期。",
        "解释周年强迫与自由摆动叠加或振幅相位变化会破坏精确重现。",
        "指出一天保持能用更新数据，误差小不等于具备长期预测能力。",
        "以共同信息截止日滚动留出比较单周期与双周期模型并给出推翻单周期假说的表现。",
    )
    a = [
        (moves(r, s), 1000 * math.hypot(s.polar_x - r.polar_x - r.rate_x, s.polar_y - r.polar_y - r.rate_y))
        for r, s in zip(d, d[1:])
        if r.year_no >= 2000
    ]
    task(
        "eop",
        d,
        "year_no mjd polar_x polar_y rate_x rate_y",
        dict(
            pairs=len(a),
            hold=avg(x for x, y in a),
            linear=avg(y for x, y in a),
            worse=sum(y > x for x, y in a),
            tail=sum(y > 0.5 for x, y in a),
        ),
        """WITH a AS (SELECT lead(polar_x) OVER w-polar_x x,lead(polar_y) OVER w-polar_y y,
        rate_x u,rate_y v FROM t WHERE year_no>=2000 WINDOW w AS (ORDER BY mjd)), b AS
        (SELECT 1000*sqrt(x*x+y*y) l,1000*sqrt((x-u)*(x-u)+(y-v)*(y-v)) r FROM a WHERE x IS NOT NULL)
        SELECT count(*),avg(l),avg(r),sum(r>l),sum(r>0.5) FROM b""",
        "导航服务拟用最终整编的逐日极移率做次日外推。起日 year_no≥2000、有下一日的连续 mjd 日对共 pairs。"
        "polar_x、polar_y 为角秒，rate_x、rate_y 为角秒/日。两种预报分别取起日坐标与起日坐标加上起日速率乘以一天的结果，"
        "求次日欧氏误差均值 hold、linear（毫角秒），外推严格更差的日数 worse 和外推误差>0.5毫角秒日数 tail。"
        "能否照搬到实时服务？说明运动曲率和最终产品可能利用未来信息的影响，设计上线前检验。",
        "结合误差改善及恶化或尾部天数区分回算收益和部署决策。",
        "说明速率抵消一阶位移而转向、加速或速率噪声会产生残差。",
        "说明整编速率若使用未来观测平滑会高估实时性能。",
        "用当时可得的发布版本盲推次日并与保持基线比，明确均值或尾部风险的否决条件。",
    )
    g = groups(d, lambda r: int(r.year_no >= 2000))

    def mean_span(a):
        return avg(span([r.lod for r in b]) * 1000 for b in groups(a, attrgetter("year_no")).values())

    task(
        "eop",
        d,
        "mjd year_no lod lod_err",
        dict(
            early=avg(r.lod for r in g[0]) * 1000,
            late=avg(r.lod for r in g[1]) * 1000,
            early_range=mean_span(g[0]),
            late_range=mean_span(g[1]),
            early_error=avg(r.lod_err for r in g[0]) * 1000,
            late_error=avg(r.lod_err for r in g[1]) * 1000,
        ),
        """WITH a AS (SELECT *,year_no>=2000 h FROM t), b AS (SELECT h,max(lod)-min(lod) r FROM a GROUP BY year_no)
        SELECT avg(CASE WHEN h=0 THEN lod END)*1000,avg(CASE WHEN h THEN lod END)*1000,
        (SELECT avg(r)*1000 FROM b WHERE h=0),(SELECT avg(r)*1000 FROM b WHERE h),
        avg(CASE WHEN h=0 THEN lod_err END)*1000,avg(CASE WHEN h THEN lod_err END)*1000 FROM a""",
        "有人认为日长变化主要来自精度换代。连续日 mjd，lod 为日长相对86400秒的偏差，lod_err 为形式误差，均以秒计。"
        "按 year_no<2000 和≥2000 分期。各期求日偏差均值 early、late，每个自然年内极差的等年均值 early_range、late_range，"
        "每日形式误差均值 early_error、late_error，六项全换成毫秒。评价该解释，区分角动量交换与系统偏差，设计独立检验。",
        "对照均值变化、年内范围与形式误差量级评价单纯精度解释。",
        "说明大气、海洋或地核与固体地球交换角动量如何影响转速和日长。",
        "区分形式误差和系统漂移，指出分期混合长期自然波动或技术变化。",
        "用独立测地技术或角动量序列做同时段对照，说明何种一致性或断点会否定当前判断。",
    )


def weather():
    raw = []
    for f in SOURCES["wx"]["files"]:
        with ZipFile(CACHE / f["file"]) as z:
            names = z.namelist()
            reader = csv.reader(io.StringIO(z.read(names[0]).decode("latin1")))
            next(reader)
            raw.extend(reader)
    count = Counter(r[0] for r in raw)

    def project(r):
        stamp = datetime.strptime(r[0], "%d.%m.%Y %H:%M:%S")
        tick = int((stamp - datetime(2019, 1, 1)).total_seconds() / 600)
        return (
            tick,
            int(stamp.strftime("%Y%m%d")),
            stamp.hour,
            stamp.month,
            *(float(r[i]) for i in (1, 2, 4, 5, 7, 8, 12, 13, 15, 16, 17, 18)),
        )

    d = rows(
        "tick ymd hour_no month_no pressure temp dew rh vapor deficit wind gust rain wet_sec solar par",
        (
            project(r)
            for r in raw
            if count[r[0]] == 1 and float(r[12]) >= 0 and r[0][6:10] in ("2019", "2020")
        ),
    )
    bytime = {r.tick: r for r in d}
    if len(bytime) != len(d):
        raise ValueError("ambiguous weather time")
    pairs = [(bytime[r.tick - 6], r) for r in d if r.tick - 6 in bytime]
    wet = [(a, b) for a, b in pairs if a.rain == 0 and b.rain >= 0.5 and a.solar >= 300]
    dry = [(a, b) for a, b in pairs if a.rain == 0 and b.rain == 0 and a.solar >= 300]
    task(
        "wx",
        d,
        "tick temp rain solar wind",
        dict(
            wet=len(wet),
            dry=len(dry),
            rain_delta=avg(b.temp - a.temp for a, b in wet),
            dry_delta=avg(b.temp - a.temp for a, b in dry),
            light_delta=avg(b.solar - a.solar for a, b in wet),
            wind_delta=avg(b.wind - a.wind for a, b in wet),
        ),
        """WITH a AS (SELECT b.rain>=0.5 w,b.temp-a.temp t,b.solar-a.solar s,b.wind-a.wind v
        FROM t a JOIN t b ON b.tick=a.tick+6 WHERE a.rain=0 AND a.solar>=300 AND (b.rain=0 OR b.rain>=0.5))
        SELECT sum(w),sum(1-w),avg(CASE WHEN w THEN t END),avg(CASE WHEN NOT w THEN t END),
        avg(CASE WHEN w THEN s END),avg(CASE WHEN w THEN v END) FROM a""",
        "屋顶气象站要判断骤冷能否归因于降雨蒸发。tick 每步10分钟，仅对实际存在且相差6步的两端配对，允许重叠。"
        "前端 rain=0 mm 且短波 solar≥300 W/m²，后端10分钟降雨量 rain≥0.5 或=0 mm 分别为 wet、dry 对。"
        "求各组对数及后减前的气温 temp 均差 rain_delta、dry_delta（°C），并求 wet 组短波和风速 wind 均差 light_delta（W/m²）、wind_delta（m/s）。"
        "是否将温降全部计作蒸发冷却？结合辐射和输送讨论端点配对偏差，给出判别方案。",
        "参考两组温变和伴随辐射或风变化评价单因解释。",
        "区分蒸发耗热与云遮减少短波加热或冷空气输送的降温路径。",
        "解释只看端点不能确定中途雨况或重叠对夸大独立样本量。",
        "用完整降雨序列和辐射、风场匹配并增加湿度等观测，指出什么结果否定纯蒸发解释。",
    )
    nights = [r for r in d if 0 <= r.hour_no <= 5 and r.rain == 0 and r.solar < 5]
    calm = [r for r in nights if r.wind < 1]
    windy = [r for r in nights if r.wind >= 3]

    def risk(r):
        return r.rh >= 95 and r.temp <= 2

    task(
        "wx",
        d,
        "tick hour_no rain solar rh temp wind",
        dict(
            calm=len(calm),
            windy=len(windy),
            calm_rate=avg(map(risk, calm)),
            windy_rate=avg(map(risk, windy)),
            missed=sum(risk(r) and r.wind >= 1 for r in nights),
            alerts=sum(map(risk, nights)),
        ),
        """WITH a AS (SELECT wind,rh>=95 AND temp<=2 b FROM t
        WHERE hour_no BETWEEN 0 AND 5 AND rain=0 AND solar<5)
        SELECT sum(wind<1),sum(wind>=3),avg(CASE WHEN wind<1 THEN b END),
        avg(CASE WHEN wind>=3 THEN b END),sum(b AND wind>=1),sum(b) FROM a""",
        "为屋顶光学窗决定是否只在弱风夜监测结露。10分钟行，站内小时数 hour_no 为0至5、rain=0 mm、solar<5 W/m² 为夜样本。"
        "相对湿度 rh≥95% 且气温 temp≤2°C 为代理告警。风速 wind<1 和≥3 m/s 各有 calm、windy 行，"
        "求组内告警率 calm_rate、windy_rate。全夜样本告警行数 alerts 及仅监测弱风（<1）漏掉的行数 missed。"
        "评价方案，区分辐射冷却与湿平流、传感器空气值和真实窗面状态，提出实测。",
        "同时参考条件告警率和全体漏掉的告警行数判断监测范围。",
        "说明弱风时辐射冷却与混合减弱可促结露，湿空气输入也可在有风时触发。",
        "解释窗面温度相对露点决定凝结，空气温湿阈值不足以确证。",
        "同步测窗温、露点和实际凝露，比较不同风况下漏检并说明何时否定弱风规则。",
    )
    hot = [
        (a, b) for a, b in pairs if round(100 * b.temp) - round(100 * a.temp) >= 300 and a.rain == b.rain == 0
    ]
    drop = [(a, b) for a, b in hot if b.rh < a.rh]
    task(
        "wx",
        d,
        "tick temp rain rh vapor deficit",
        dict(
            warming=len(hot),
            lower=len(drop),
            moister=sum(b.vapor > a.vapor for a, b in drop),
            vapor_change=avg(b.vapor - a.vapor for a, b in drop),
            deficit_change=avg(b.deficit - a.deficit for a, b in drop),
        ),
        """WITH a AS (SELECT y.rh<x.rh f,y.vapor-x.vapor v,y.deficit-x.deficit d
        FROM t x JOIN t y ON y.tick=x.tick+6 WHERE x.rain=0 AND y.rain=0
        AND round(100*y.temp)-round(100*x.temp)>=300)
        SELECT count(*),sum(f),sum(f AND v>0),avg(CASE WHEN f THEN v END),avg(CASE WHEN f THEN d END) FROM a""",
        "能否把相对湿度下降解释成局地水汽被带走？tick 为10分钟序号，取实际相差6步且两端 rain=0 mm、"
        "后端气温 temp 比前端至少高3°C（含恰好3°C，按0.01°C 刻度比较）的所有时段 warming 个。其中两端相对湿度 rh（%）后低于前的有 lower 个。"
        "仅在 lower 组求实际水汽压 vapor 上升的个数 moister，以及后减前的 vapor 和水汽压亏缺 deficit 均差 vapor_change、deficit_change（hPa）。"
        "从饱和条件和水汽收支解释，给出可分辨机制的独立证据。",
        "用下降组内的逆向个数和压差判断湿度下降能否作为失水标志。",
        "说明升温抬升饱和蒸汽压，实际水汽压增加也能伴随相对湿度下降和亏缺增大。",
        "说明水汽压不直接度量净平流，混合、地表通量或同源推算有混淆。",
        "通过独立水汽廓线、风场或通量对照检验，指出与净带走解释不相容的结果。",
    )
    a = [r for r in d if r.solar >= 100]
    low = [r for r in a if r.solar < 300]
    high = [r for r in a if r.solar >= 700]

    def ratio(r):
        return r.par / r.solar

    fit = sum(r.par for r in low) / sum(r.solar for r in low)
    task(
        "wx",
        d,
        "tick solar par hour_no",
        dict(
            weak=len(low),
            strong=len(high),
            coefficient=fit,
            bright_ratio=avg(map(ratio, high)),
            bias=avg(fit * r.solar - r.par for r in high),
            mae=avg(abs(fit * r.solar - r.par) for r in high),
        ),
        """WITH a AS (SELECT count(*) n,1.0*sum(par)/sum(solar) k FROM t WHERE solar>=100 AND solar<300)
        SELECT n,count(*),k,avg(1.0*par/solar),avg(k*solar-par),avg(abs(k*solar-par))
        FROM t CROSS JOIN a WHERE solar>=700""",
        "辐射站要用短波总辐照度 solar（W/m²）代替光合有效波段的光子通量密度 par（μmol m⁻² s⁻¹）。"
        "弱光 100≤solar<300 和强光 solar≥700 分别计 weak、strong 行。弱光 coefficient=Σpar/Σsolar，强光 bright_ratio 为逐行 par/solar 均值，单位 μmol/J。"
        "在强光用 coefficient×solar 估计 par，给出估计减实测的均值 bias 和绝对误差均值 mae，单位同 par。"
        "判断是否支持通用系数，解释光谱与传感器响应的竞争解释，并说明两种加权口径对比较的影响和验证方法。",
        "根据偏差与绝对误差判断迁移风险，区分平均抵消和逐次误差。",
        "解释云或太阳高度改变光谱分布，使宽带能量与特定波段光子数的比例变化。",
        "指出总和之比按辐照度加权，不能将其与简单均值差全部归因于物理变化。",
        "用校准光谱仪和不同照度或角度对照，说明如何识别仪器非线性而否定光谱解释或反之。",
    )
    byday = groups(d, attrgetter("ymd"))
    wetdays = [a for a in byday.values() if len(a) == 144 and sum(r.rain for r in a) > 0]

    def wet_time(a):
        return sum(r.wet_sec for r in a)

    task(
        "wx",
        d,
        "ymd tick rain wet_sec",
        dict(
            complete=sum(len(a) == 144 for a in byday.values()),
            rain_days=len(wetdays),
            proxy_h=sum(r.rain > 0 for a in wetdays for r in a) / 6,
            sensor_h=sum(wet_time(a) for a in wetdays) / 3600,
            silent=sum(r.wet_sec > 0 and r.rain == 0 for a in wetdays for r in a),
            misses=sum(r.wet_sec == 0 and r.rain > 0 for a in wetdays for r in a),
        ),
        """WITH a AS (SELECT ymd FROM t GROUP BY ymd HAVING count(*)=144 AND sum(rain)>0)
        SELECT (SELECT count(*) FROM (SELECT ymd FROM t GROUP BY ymd HAVING count(*)=144)),
        count(distinct ymd),sum(rain>0)/6.0,sum(wet_sec)/3600.0,
        sum(wet_sec>0 AND rain=0),sum(wet_sec=0 AND rain>0) FROM t JOIN a USING(ymd)""",
        "户外试验要估算雨中暴露时长。按站内记录日期分组，每个 ymd 有144条不同10分钟时刻 tick 才算完整，共 complete 天。"
        "其中当日雨量 rain 之和>0 mm 有 rain_days 天。仅在这些天，将 rain>0 行各计10分钟的总小时数 proxy_h，与降雨时长列 wet_sec 的秒数合计折算小时 sensor_h 对照。"
        "计 wet_sec>0 且 rain=0 的行数 silent 和反向（wet_sec=0 且 rain>0）行数 misses。"
        "是否可直接替换时长列？解释方向相反的偏差及如何判别仪器响应。",
        "根据两种总时长和错配行数判断替换的净效应。",
        "指出把有雨时段全部计满会高估，而微雨未达雨量分辨率会漏计。",
        "说明计量延迟、湿润残留或排除零雨量日可能使两列均不能充当真值。",
        "与高时间分辨率独立雨滴观测同步并分强度检查起止偏移，给出否定替换的证据。",
    )


def carbon():
    def monthly(name):
        with (CACHE / name).open() as file:
            return {(int(r[0]), int(r[1])): r for r in csv.reader(file)}

    g, m = monthly("gl.csv"), monthly("mlo.csv")
    d = rows(
        "yr mo local_ppm local_adj days local_unc marine_ppm marine_adj marine_unc",
        (
            (
                y,
                z,
                float(r[3]),
                float(r[4]),
                int(r[5]),
                float(r[7]),
                float(g[y, z][3]),
                float(g[y, z][5]),
                float(g[y, z][4]),
            )
            for (y, z), r in m.items()
        ),
    )
    if len(d) != 41 * 12 or list(m) != sorted(g):
        raise ValueError("monthly alignment")
    desc = "CO₂ 干空气摩尔分数单位 ppm。local 为冒纳罗亚单站，marine 为全球海洋表面站网平均，后缀 ppm 为月均、adj 为去季节值。"

    def delta(r):
        return r.local_ppm - r.marine_ppm

    def resid(r):
        return r.local_adj - r.marine_adj

    task(
        "co",
        d,
        "yr mo local_ppm local_adj marine_ppm marine_adj",
        dict(
            may=avg(delta(r) for r in d if r.mo == 5),
            sept=avg(delta(r) for r in d if r.mo == 9),
            raw=avg(abs(delta(r)) for r in d),
            adjusted=avg(abs(resid(r)) for r in d),
            crossing=sum(delta(r) * resid(r) < 0 for r in d),
        ),
        """SELECT avg(CASE WHEN mo=5 THEN local_ppm-marine_ppm END),
        avg(CASE WHEN mo=9 THEN local_ppm-marine_ppm END),avg(abs(local_ppm-marine_ppm)),
        avg(abs(local_adj-marine_adj)),sum((local_ppm-marine_ppm)*(local_adj-marine_adj)<0) FROM t""",
        desc + "能否用单站代替全球背景？分别求5月、9月的单站减站网原始月均差的跨年平均 may、sept。"
        "全表配对原始月均、去季节值的平均绝对差 raw、adjusted（前四项单位 ppm），两种有符号差严格异号的月份数 crossing。"
        "解释季节输送和空间代表性，说明如何检验订正能否跨地点迁移。",
        "结合月份差及去季节前后的误差评价可替代性。",
        "解释南北半球季节相位和大气混合使单站年内振幅可能偏离全球平均。",
        "指出去季节不能消除纬度梯度、海拔或输送路径的系统差。",
        "在独立站点和年份固定订正后比较分季误差，说明何种残差将否定迁移。",
    )
    diff = [(a, b, b.local_adj - a.local_adj, b.marine_adj - a.marine_adj) for a, b in zip(d, d[12:])]
    task(
        "co",
        d,
        "yr mo days local_adj marine_adj",
        dict(
            pairs=len(diff),
            early=avg(global_inc for a, b, local, global_inc in diff if b.yr <= 2000),
            late=avg(global_inc for a, b, local, global_inc in diff if b.yr > 2000),
            gap=avg(abs(local - global_inc) for a, b, local, global_inc in diff),
            filtered=avg(
                abs(local - global_inc) for a, b, local, global_inc in diff if min(a.days, b.days) >= 25
            ),
            retained=sum(min(a.days, b.days) >= 25 for a, b, local, global_inc in diff),
        ),
        """WITH a AS (SELECT b.yr y,b.local_adj-a.local_adj l,b.marine_adj-a.marine_adj g,
        min(a.days,b.days)>=25 ok FROM t a JOIN t b ON b.yr=a.yr+1 AND b.mo=a.mo)
        SELECT count(*),avg(CASE WHEN y<=2000 THEN g END),avg(CASE WHEN y>2000 THEN g END),
        avg(abs(l-g)),avg(CASE WHEN ok THEN abs(l-g) END),sum(ok) FROM a""",
        desc
        + "以相隔一年同月后减前定义年增量（ppm）。求全部月对 pairs，再按每对中较晚一年的 yr≤2000 和>2000 分组，给出站网年增量均值 early、late。"
        "全表两序列年增量之差的绝对值均值 gap，限两端单站有效天数 days 都≥25 后重算 filtered 并报保留对数 retained。"
        "增量差能否归因于缺测，站网增量升高能否直接解释为同幅源排放增加？讨论重叠和验证。",
        "联系筛选前后增量差和保留量，判断单纯缺测解释是否充分。",
        "结合两期站网增量指出大气净累积还取决于源与汇，不能直接换算排放变化。",
        "指出相邻年增量覆盖窗口重叠或筛选非随机，说明对不确定性或外推的影响。",
        "用完整日序列模拟缺测或独立碳收支约束，给出可否定所测解释的结果。",
    )
    grouped = groups(d, attrgetter("yr"))
    ranges = [
        (span([r.local_ppm - r.local_adj for r in a]), span([r.marine_ppm - r.marine_adj for r in a]))
        for a in grouped.values()
    ]
    task(
        "co",
        d,
        "yr mo days local_ppm marine_ppm local_adj marine_adj",
        dict(
            years=len(ranges),
            local_span=avg(x for x, y in ranges),
            marine_span=avg(y for x, y in ranges),
            ratio=avg(x / y for x, y in ranges),
            larger=sum(round(x * 100) * 2 > 3 * round(y * 100) for x, y in ranges),
            dense_ratio=avg(
                x / y for (x, y), a in zip(ranges, grouped.values()) if min(r.days for r in a) >= 20
            ),
        ),
        """WITH a AS (SELECT yr,max(local_ppm-local_adj)-min(local_ppm-local_adj) x,
        max(marine_ppm-marine_adj)-min(marine_ppm-marine_adj) y,min(days) n FROM t GROUP BY yr)
        SELECT count(*),avg(x),avg(y),avg(x/y),sum(round(100*x)*2>3*round(100*y)),avg(CASE WHEN n>=20 THEN x/y END) FROM a""",
        desc + "要把单站的年内季节分量按固定比例缩放到全球。每月季节分量等于原始月均值减去季节调整后的值。"
        "各序列按自然年 yr 取该分量的最大减最小。报告年份数 years、两序列极差的等年均值 local_span、marine_span（ppm）、"
        "各年单站极差除以站网极差的等年均值 ratio、单站极差严格超过站网1.5倍的年份数 larger。仅在单站每个月有效天数 days 都≥20 的年份重算极差比的等年均值 dense_ratio。"
        "判断固定倍数外推的局限，解释振幅与相位、加工方法的影响，提出检验。",
        "用极差比及其对观测覆盖的敏感性或超过1.5倍的年份数判断固定比例是否有充分依据。",
        "说明全球异相季节信号平均可相互抵消，单站的振幅优势不保证逐月相位一致。",
        "指出去季节算法的平滑和估计窗口会影响计算出的极差。",
        "固定训练期倍数，在独立年份或站网检查相位及逐月重建偏差，说明推翻条件。",
    )
    good = [r for r in d if min(r.local_unc, r.marine_unc) > 0]

    def exceeds(r):
        return round(delta(r) * 100) ** 2 > 4 * (
            round(100 * r.local_unc) ** 2 + round(100 * r.marine_unc) ** 2
        )

    task(
        "co",
        d,
        "yr mo days local_ppm local_unc marine_ppm marine_unc",
        dict(
            valid=len(good),
            outside=sum(map(exceeds, good)),
            sparse=sum(r.days < 20 for r in good),
            sparse_rate=avg(exceeds(r) for r in good if r.days < 20),
            dense_rate=avg(exceeds(r) for r in good if r.days >= 20),
            offset=avg(delta(r) for r in good if exceeds(r)),
        ),
        """WITH a AS (SELECT days<20 s,local_ppm-marine_ppm x,
        abs(round(100*local_ppm)-round(100*marine_ppm))*abs(round(100*local_ppm)-round(100*marine_ppm))>
        4*(round(100*local_unc)*round(100*local_unc)+round(100*marine_unc)*round(100*marine_unc)) u
        FROM t WHERE local_unc>0 AND marine_unc>0)
        SELECT count(*),sum(u),sum(s),avg(CASE WHEN s THEN u END),
        avg(CASE WHEN NOT s THEN u END),avg(CASE WHEN u THEN x END) FROM a""",
        desc + "两列 unc 分别是单站月均和站网月均的报告不确定度（ppm）。仅保留两列都正的 valid 月。"
        "若两月均差绝对值严格大于两不确定度平方和开方的两倍就标记。求标记总月数 outside，"
        "按单站有效天数 days<20 与≥20 分组，前组总月数 sparse 和两组各自标记率 sparse_rate、dense_rate，"
        "所有标记月单站减站网均差 offset（ppm）。是否据此判单站仪器漂移？讨论误差来源和共址验证。",
        "参照两组比例、样本量和偏差，判断单凭标记是否足以判漂移。",
        "说明真实空气团或季节差异会导致源自不同位置的均值超出测量误差带。",
        "指出不确定度涵盖的误差不同或平方合成隐含独立性，不能将超限率直接当故障率。",
        "安排同地点同时间的独立标准气或比对仪器，说明哪种长期差值轨迹支持或否定漂移。",
    )


def sst():
    d = rows(
        "serial yr mo east_raw east central_raw central west_raw west band_raw band",
        (
            (i + 1, int(r[0]), int(r[1]), *map(float, r[2:]))
            for i, line in enumerate((CACHE / "sst.txt").read_text().splitlines())
            for r in [line.split()]
        ),
    )
    if any((r.yr - 1950) * 12 + r.mo != r.serial for r in d):
        raise ValueError("month sequence")
    base = "热带太平洋各区月海温距平单位 °C，基期1991–2020。serial 为连续月序号。"
    hot = [r for r in d if r.band >= 1]
    task(
        "sst",
        d,
        "serial yr mo east central west band",
        dict(
            warm=len(hot),
            both=sum(min(r.west, r.east) >= 1 for r in hot),
            eastern=sum(r.east > r.west for r in hot),
            western=sum(r.west > r.east for r in hot),
            gradient=avg(r.east - r.west for r in hot),
            opposed=sum(r.east * r.west < 0 for r in hot),
        ),
        """SELECT count(*),sum(east>=1 AND west>=1),sum(east>west),sum(west>east),
        avg(east-west),sum(east*west<0) FROM t WHERE band>=1""",
        base
        + "east、central、west、band 分别为 Niño 1+2、3、4、3.4。拟用 band≥1 触发东西两端同步暖异常观测。"
        "这些 warm 个月中，求 east、west 同时≥1 的月数 both，east>west 和 west>east 各自月数 eastern、western，"
        "east−west 均值 gradient 及两端严格异号月数 opposed。能否把触发看成两端同步？讨论暖区位置、区域重叠和补充观测。",
        "结合同时达标比例与两种梯度方向评价同步假设。",
        "说明暖水位移、信风变化或沿岸上升流可使暖中心偏东或偏中西。",
        "指出多个区域共享海域或同一事件连续多月，不能充当独立验证。",
        "安排东西两端独立浮标或剖面测温并给出会否定同步解释的温差与时序表现。",
    )
    b = [r for r in d if r.mo == 3 and r.yr <= 2019]
    future = {r.yr: r for r in d if r.mo == 12}
    task(
        "sst",
        d,
        "serial yr mo band west",
        dict(
            years=len(b),
            target=sum(future[r.yr].band >= 1 for r in b),
            alerts=sum(r.band >= 0.5 for r in b),
            hits=sum(r.band >= 0.5 and future[r.yr].band >= 1 for r in b),
            west_hits=sum(r.west >= 0.5 and future[r.yr].band >= 1 for r in b),
            west_alerts=sum(r.west >= 0.5 for r in b),
        ),
        """SELECT count(*),sum(y.band>=1),sum(x.band>=0.5),sum(x.band>=0.5 AND y.band>=1),
        sum(x.west>=0.5 AND y.band>=1),sum(x.west>=0.5)
        FROM t x JOIN t y USING(yr) WHERE x.mo=3 AND y.mo=12""",
        base + "每年3月决定是否预订当年12月的异常暖水航次。以12月 Niño 3.4（band）≥1 为目标年。"
        "求两月数据齐全的年数 years、目标年数 target。3月若 band≥0.5 则预订，报预订年数 alerts 和命中目标年数 hits。"
        "改按3月 Niño 4（west）≥0.5，报 west_alerts、west_hits。比较误订和漏订并判断是否足以采纳。解释春季到冬季持续性的物理限制及回测偏差。",
        "以命中、误订和漏订比较两个规则，说明资源与漏测取舍。",
        "指出春季异常可能衰退或再发展，风应力及次表层热储可改变后续演变。",
        "说明固定后验气候态或重建海温与实时数据不同，或跨年事件使有效样本减少。",
        "给出时间前推的独立期预算相同回测和参照基线，说明哪些表现否定提前预订策略。",
    )
    # Integer hundredths preserve exact threshold ties in running means.
    smooth = {i: sum(round(d[j].band * 100) for j in (i - 1, i, i + 1)) >= 150 for i in range(1, len(d) - 1)}
    warm = [i for i in smooth if smooth[i]]
    runs = groups(enumerate(warm), lambda kv: kv[1] - kv[0])
    task(
        "sst",
        d,
        "serial yr mo band",
        dict(
            centers=len(smooth),
            positive=len(warm),
            episodes=len(runs),
            durable=sum(len(a) >= 5 for a in runs.values()),
            months=sum(len(a) for a in runs.values() if len(a) >= 5),
            longest=max(map(len, runs.values())),
        ),
        """WITH a AS (SELECT serial,sum(round(100*band)) OVER w z,count(*) OVER w n FROM t
        WINDOW w AS (ORDER BY serial ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING)),
        b AS (SELECT serial-row_number() OVER (ORDER BY serial) k FROM a WHERE n=3 AND z>=150),
        c AS (SELECT count(*) n FROM b GROUP BY k)
        SELECT (SELECT count(*) FROM a WHERE n=3),sum(n),count(*),sum(n>=5),sum(n*(n>=5)),max(n) FROM c""",
        base
        + "试行持续暖事件定义。Niño 3.4（band）连续三个月的算术平均值赋给中心月，只取窗口完整的 centers 个月。"
        "均值≥0.50（按表中十进制精确判界）的中心月数 positive。这些月构成的极大连续段数 episodes（可跨年），"
        "其中至少5个中心月的段数 durable 及其合计中心月数 months。全部段最大长度 longest。"
        "能否以中心月为实时出航时点并确认海气耦合？讨论平滑延迟和事件归并，提出验证。",
        "通过段数和持续月数比较阈值与持续规则对调度的影响。",
        "指出中心平均用到下月且确认持续段还需更多未来观测，说明实时可用时点。",
        "说明窗口重叠可延长或合并异常，海温持续本身不足以确认大气反馈。",
        "用只含已发布观测的逐月重放和风场或气压验证，明确何种时差或响应会否定规则。",
    )
    raw = [r for r in d if r.east_raw >= 26]
    task(
        "sst",
        d,
        "serial yr mo east_raw east",
        dict(
            warm_abs=len(raw),
            warm_rel=sum(r.east >= 1 for r in d),
            overlap=sum(r.east >= 1 for r in raw),
            first=sum(r.mo <= 4 for r in raw),
            low_anom=sum(r.east <= 0 for r in raw),
            missed_mean=avg(r.east_raw for r in d if r.east >= 1 and r.east_raw < 26),
        ),
        """SELECT sum(east_raw>=26),sum(east>=1),sum(east_raw>=26 AND east>=1),
        sum(east_raw>=26 AND mo<=4),sum(east_raw>=26 AND east<=0),
        avg(CASE WHEN east>=1 AND east_raw<26 THEN east_raw END) FROM t""",
        base
        + "东部 Niño 1+2 的月海温 east_raw（°C）、距平 east。研究异常增暖的航次拟以实际海温≥26°C 代替距平≥1°C。"
        "求两规则各自触发月数 warm_abs、warm_rel 和交集 overlap，绝对阈值触发中1至4月的月数 first、距平≤0 的月数 low_anom。"
        "仅距平触发的月份中实际海温均值 missed_mean。区分热暴露与异常升温的需求，讨论季节性和基期依赖，给出检验。",
        "根据交集、季节集中或相对规则独有的样本判断哪个指标适合哪个目标。",
        "解释沿岸上升流或季节日照等如何改变当地正常温度和固定阈值命中。",
        "说明距平参照期在长期变化下会改变触发名单，实际热暴露和偏离常态可能错位。",
        "按月分层更换基期或独立检验温度剖面，说明何种结果推翻固定阈值的替代性。",
    )


def ice():
    def records(name, start):
        # Skip the fixed metadata preamble in each immutable WDS archive.
        return [line.split() for line in (CACHE / name).read_text("latin1").splitlines()[start:]]

    ice = rows(
        "depth_m age_bp deuterium temp",
        ((int(m), int(t), float(v), float(z)) for m, t, v, z in records("vk.txt", 111)),
    )
    ages = [(a, b, b.age_bp - a.age_bp) for a, b in zip(ice, ice[1:])]
    base = "南极 Vostok 冰芯，age_bp 为 GT4 冰龄（以1950年为基准，单位年，越大越古老），temp 为相对近期的当地重建温度差（°C）。"
    task(
        "ice",
        ice,
        "depth_m age_bp temp",
        dict(
            layers=len(ice),
            row_mean=avg(r.temp for r in ice),
            time_mean=sum((a.temp + b.temp) * dt / 2 for a, b, dt in ages) / sum(dt for a, b, dt in ages),
            recent=avg(dt for a, b, dt in ages if b.depth_m <= 500),
            deep=avg(dt for a, b, dt in ages if a.depth_m >= 2800),
            gap=max(dt for a, b, dt in ages),
        ),
        """WITH a AS (SELECT depth_m m,age_bp-lag(age_bp) OVER w d,(temp+lag(temp) OVER w)/2.0 z,
        lag(depth_m) OVER w prev FROM t WINDOW w AS (ORDER BY depth_m))
        SELECT (SELECT count(*) FROM t),(SELECT avg(temp) FROM t),sum(d*z)/sum(d),
        avg(CASE WHEN m<=500 THEN d END),avg(CASE WHEN prev>=2800 THEN d END),max(d) FROM a""",
        base + "档案按等深度间隔插值，每米一行 depth_m。估算全期时间平均温差，报行数 layers、行均 row_mean。"
        "将相邻两行温差均值按冰龄间隔加权求均值 time_mean。深度两端都≤500 m 和都≥2800 m 的相邻行分别求平均年龄间隔 recent、deep，"
        "全表最大相邻间隔 gap，后三项单位年。判断按行平均的代表性及深层短事件检出能力，说明如何检验。",
        "按两种均值及浅深层间隔解释哪种平均对应时间目标。",
        "说明积累率差异或深部冰层减薄使等深不等时，影响各气候段权重。",
        "指出线性插值不能恢复窄于间隔的事件，说明漏检或振幅削弱。",
        "以高分辨率独立冰芯或降采样回放量化短事件漏检并给出改变判断的结果。",
    )

    def error(r):
        return (r.deuterium + 438) / 9 - r.temp

    task(
        "ice",
        ice,
        "age_bp deuterium temp",
        dict(
            cold=sum(r.temp <= -6 for r in ice),
            cold_bias=avg(error(r) for r in ice if r.temp <= -6),
            mild_bias=avg(error(r) for r in ice if r.temp >= 0),
            mae=avg(abs(error(r)) for r in ice),
            worst=max(abs(error(r)) for r in ice),
        ),
        """WITH a AS (SELECT temp,(deuterium+438)/9.0-temp e FROM t)
        SELECT sum(temp<=-6),avg(CASE WHEN temp<=-6 THEN e END),avg(CASE WHEN temp>=0 THEN e END),
        avg(abs(e)),max(abs(e)) FROM a""",
        base
        + "deuterium 为氘同位素组成（‰ SMOW）。有人想以简式 (deuterium+438)/9 °C 代替已考虑海水同位素修正的重建值。"
        "残差为简式减 temp。报 temp≤−6 的行数 cold 及其平均残差 cold_bias、temp≥0 的平均残差 mild_bias、"
        "全表平均和最大绝对残差 mae、worst（误差单位 °C）。判断简式在两个气候状态间的可迁移性，说明同源验证局限及独立检验。",
        "对比冷暖残差和总体误差，说明简式在哪些状态存在偏差。",
        "说明水源同位素组成改变会让固定参考值将非温度变化转为温度偏差。",
        "指出 temp 也是由氘推算，残差只能衡量对已有重建的复现，无法直接量出真实温度误差。",
        "用独立温标或海水同位素约束分状态检验残差，指出否定拟议修正的证据。",
    )

    def matched(t, c):
        r = min(ice, key=lambda r: (abs(r.age_bp - t), r.age_bp))
        return (t, c, r.age_bp, r.temp, r.depth_m)

    gas = rows(
        "gas_bp co2 age_bp temp depth_m", (matched(int(t), float(c)) for t, c in records("iceco2.txt", 155))
    )
    good = [r for r in gas if abs(r.age_bp - r.gas_bp) <= 100]

    def contrast(d):
        return avg(r.temp for r in d if r.co2 >= 260) - avg(r.temp for r in d if r.co2 <= 210)

    desc = base + "co2（ppmv）按气体年龄 gas_bp（同一基准，单位年）与最近冰龄的温差配对。"
    task(
        "ice",
        gas,
        "gas_bp co2 age_bp temp",
        dict(
            pairs=len(gas),
            retained=len(good),
            contrast=contrast(gas),
            restricted=contrast(good),
            old_before=sum(r.gas_bp >= 300000 for r in gas),
            old_after=sum(r.gas_bp >= 300000 for r in good),
        ),
        """WITH a AS (SELECT *,abs(age_bp-gas_bp)<=100 f FROM t)
        SELECT count(*),sum(f),avg(CASE WHEN co2>=260 THEN temp END)-avg(CASE WHEN co2<=210 THEN temp END),
        avg(CASE WHEN f AND co2>=260 THEN temp END)-avg(CASE WHEN f AND co2<=210 THEN temp END),
        sum(gas_bp>=300000),sum(gas_bp>=300000 AND f) FROM a""",
        desc
        + "拟据此给出每个冰期都通用的 CO₂ 致暖量。求全表 pairs 对及 |gas_bp−age_bp|≤100 年的 retained 对。"
        "分别在全表和保留子集内，算 co2≥260 组温差均值减 co2≤210 组温差均值 contrast、restricted（°C），"
        "另报两集合中 gas_bp≥300000 的对数 old_before、old_after。讨论配对限制、年代分布与因果问题，设计检验。",
        "结合两种温差对比及古老记录留存情况评价关联稳健性和外推。",
        "区分 CO₂ 辐射反馈与其他共同驱动或温度对碳循环的反向作用。",
        "解释气体封存与积雪成冰时差或深层分辨率造成配对误差，筛选可能改变年代构成。",
        "按冰期分层并扰动年龄模型或增加独立代用记录，提出能推翻跨期通用性的判据。",
    )
    window = [r for r in gas if 120000 <= r.gas_bp <= 140000]

    def onset(rows, threshold):
        return max(r.gas_bp for r in rows if threshold(r))

    gas_on = onset(window, lambda r: r.co2 >= 260)
    warm_on = onset(window, lambda r: r.temp >= 0)
    alt = onset(window, lambda r: r.co2 >= 250)
    task(
        "ice",
        gas,
        "gas_bp co2 age_bp temp depth_m",
        dict(
            samples=len(window),
            warm_bp=warm_on,
            gas_bp_260=gas_on,
            lag=warm_on - gas_on,
            lag_250=warm_on - alt,
            spacing=max(b.gas_bp - a.gas_bp for a, b in zip(window, window[1:])),
        ),
        """WITH a AS (SELECT gas_bp t,co2,temp,gas_bp-lag(gas_bp) OVER (ORDER BY gas_bp) dt
        FROM t WHERE gas_bp BETWEEN 120000 AND 140000), b AS (SELECT count(*) n,
        max(CASE WHEN temp>=0 THEN t END) w,max(CASE WHEN co2>=260 THEN t END) g,
        max(CASE WHEN co2>=250 THEN t END) h,max(dt) s FROM a) SELECT n,w,g,w-g,w-h,s FROM b""",
        desc + "仅看 gas_bp 在120000至140000年的 samples 对，从古到今沿气体时间轴读数，不插值。"
        "首次 temp≥0 和首次 co2≥260 各自所在行的 gas_bp 记作 warm_bp、gas_bp_260，"
        "报 lag=warm_bp−gas_bp_260。CO₂ 阈值改为250后同式求 lag_250。求窗口内最大相邻气体年龄差 spacing（以上时间单位年）。"
        "能否断定谁先变化并触发另一方？解释方向、阈值和测年精度，给出复核。",
        "按距今年方向解释两个时差，并与采样间隔比较后判断先后是否稳健。",
        "解释达到给定阈值和物理起始不同，响应速率或反馈可改变阈值先后。",
        "指出冰气两套年龄模型的不确定性及最近配对限制了时序推断。",
        "以更密的同步独立记录或年龄集合下的起变点比较说明何种结果推翻固定领先。",
    )


def supernova():
    records = [line.split() for line in (CACHE / "sn.txt").read_text().splitlines()[1:]]
    d = rows(
        "cid survey zhd zhel mag_std mu ceph calibrator color stretch mag_b err_stat err_vel bias",
        (
            (
                "SN_" + r[0],
                int(r[1]),
                float(r[2]),
                float(r[6]),
                float(r[8]),
                float(r[10]),
                float(r[12]),
                int(r[13]),
                *(float(r[i]) for i in (15, 17, 19, 41, 42, 43)),
            )
            for r in records
        ),
    )
    desc = "Ia 型超新星表每行是一份光变曲线拟合，cid 标识天体，survey 为巡天编号。"
    c = [r for r in d if r.calibrator == 1]
    per = groups(c, attrgetter("cid"), lambda r: r.mag_std - r.ceph)
    task(
        "sn",
        d,
        "cid survey calibrator mag_std ceph",
        dict(
            curves=len(c),
            objects=len(per),
            repeated=sum(len(a) > 1 for a in per.values()),
            by_row=avg(r.mag_std - r.ceph for r in c),
            by_object=avg(map(avg, per.values())),
            max_span=max(map(span, per.values())),
        ),
        """WITH a AS (SELECT cid,mag_std-ceph x FROM t WHERE calibrator=1),
        b AS (SELECT cid,avg(x) y,count(*) n,max(x)-min(x) s FROM a GROUP BY cid)
        SELECT sum(n),count(*),sum(n>1),(SELECT avg(x) FROM a),avg(y),max(s) FROM b""",
        desc
        + "标定标准化绝对星等时，限 calibrator=1。mag_std 为标准化表观星等，ceph 为宿主造父变星距离模数（未标定时为−9），单位 mag。"
        "求标定曲线数 curves、独立编号数 objects、有多行的编号数 repeated。以 mag_std−ceph 为每行估计，"
        "报行均 by_row、先编号内平均再等编号平均 by_object 和编号内极差的最大值 max_span，单位 mag。"
        "是否能把所有行当独立标尺？说明两种加权、宿主共享误差和可检验的校准方式，不拟合宇宙学参数。",
        "用两种均值、重复数或最大组内差说明中心估计与独立信息量的区别。",
        "解释同一天体共享本征光度和距离，按行会额外加权多次观测天体。",
        "指出即使按编号平均，宿主或造父变星共同零点误差仍可造成相关性。",
        "用按宿主留出、独立距离或跨巡天标定复核，说明什么偏移会否定当前零点。",
    )
    mult = [a for a in groups(d, attrgetter("cid")).values() if len({r.survey for r in a}) >= 2]
    pairs = [(span([r.mag_b for r in a]), span([r.mag_std for r in a])) for a in mult]
    task(
        "sn",
        d,
        "cid survey mag_b mag_std",
        dict(
            systems=len(pairs),
            raw=avg(x for x, y in pairs),
            standard=avg(y for x, y in pairs),
            worse=sum(round(y, 5) > round(x, 5) for x, y in pairs),
            large=sum(round(y, 5) >= 0.2 for x, y in pairs),
        ),
        """WITH a AS (SELECT cid,max(round(100000*mag_b))-min(round(100000*mag_b)) x,
        max(round(100000*mag_std))-min(round(100000*mag_std)) y FROM t
        GROUP BY cid HAVING count(distinct survey)>=2)
        SELECT count(*),avg(x)/100000.0,avg(y)/100000.0,sum(y>x),sum(y>=20000) FROM a""",
        desc
        + "只分析至少两个不同 survey 观测的天体，共 systems 个。每个天体用全部所在行分别求未校正 B 星等 mag_b "
        "和标准化星等 mag_std 的极差，跨天体等权均值为 raw、standard（mag）。按表中十进制精确比较，"
        "标准化后极差严格增大的有 worse 个，标准化后极差≥0.20 mag 的有 large 个。"
        "是否可据此判断标准化改善了跨巡天重复性乃至距离准确度？说明校正传播与选择偏差，提出对照。",
        "以两种极差和恶化或大差值个数判断重复性是否改善。",
        "说明标准化虽可减小天体间本征散布，颜色或展宽估计误差也会传入同一天体差值。",
        "指出重复观测子集的选择性或共同系统误差会使重复性无法直接说明距离准确度。",
        "以独立宿主距离或已知输入的多巡天模拟检验，说明何种偏差否定准确度改善。",
    )
    near = [r for r in d if 0.01 <= r.zhd < 0.03]
    far = [r for r in d if 0.08 <= r.zhd < 0.12]
    task(
        "sn",
        d,
        "cid survey zhd zhel err_stat err_vel",
        dict(
            near=len(near),
            far=len(far),
            near_fraction=avg(r.err_vel > r.err_stat for r in near),
            far_fraction=avg(r.err_vel > r.err_stat for r in far),
            near_shift=avg(abs(r.zhd - r.zhel) / r.zhd for r in near),
            far_shift=avg(abs(r.zhd - r.zhel) / r.zhd for r in far),
        ),
        """WITH a AS (SELECT zhd<0.03 l,err_vel>err_stat f,abs(zhd-zhel)/zhd s FROM t
        WHERE (zhd>=0.01 AND zhd<0.03) OR (zhd>=0.08 AND zhd<0.12))
        SELECT sum(l),sum(NOT l),avg(CASE WHEN l THEN f END),avg(CASE WHEN NOT l THEN f END),
        avg(CASE WHEN l THEN s END),avg(CASE WHEN NOT l THEN s END) FROM a""",
        desc
        + "zhd 为经微波背景参考系及本动速度订正的红移，zhel 为日心红移。err_vel、err_stat 分别为本动速度传播和拟合统计星等误差（mag）。"
        "近组 0.01≤zhd<0.03，远组 0.08≤zhd<0.12。按行算组大小 near、far，各自 err_vel>err_stat 的组内比例 near_fraction、far_fraction，"
        "各自 |zhd−zhel|/zhd 的均值 near_shift、far_shift。应优先在哪组补测速场？区分参考系订正和残余误差，说明如何验证。",
        "以两组误差主导比例及相对红移改变量给出资源优先级。",
        "说明相似本动速度在小红移时占比更大，导致距离模数误差放大。",
        "区分确定性参考系变换或已施加的修正与未消除的本动速度不确定度。",
        "用独立星系群速度或距离复核，说明何种分组残差变化否定补测收益。",
    )
    hi = [r for r in d if r.zhd >= 0.5]
    lo = [r for r in d if 0.05 <= r.zhd < 0.15]

    def common(a):
        return [r for r in a if abs(r.color) <= 0.05 and abs(r.stretch) <= 1]

    task(
        "sn",
        d,
        "cid survey zhd color stretch bias",
        dict(
            low=avg(abs(r.bias) for r in lo),
            high=avg(abs(r.bias) for r in hi),
            kept_low=len(common(lo)),
            kept_high=len(common(hi)),
            low_cut=avg(abs(r.bias) for r in common(lo)),
            high_cut=avg(abs(r.bias) for r in common(hi)),
        ),
        """WITH a AS (SELECT zhd>=0.5 h,abs(bias) b,abs(color)<=0.05 AND abs(stretch)<=1 f FROM t
        WHERE zhd>=0.5 OR (zhd>=0.05 AND zhd<0.15))
        SELECT avg(CASE WHEN NOT h THEN b END),avg(CASE WHEN h THEN b END),
        sum(f AND NOT h),sum(f AND h),avg(CASE WHEN f AND NOT h THEN b END),
        avg(CASE WHEN f AND h THEN b END) FROM a""",
        desc
        + "选择偏差校正量 bias 单位 mag，zhd 为订正后红移。按行比较低红移 0.05≤zhd<0.15 和高红移 zhd≥0.5，"
        "先算各组 |bias| 均值 low、high。再限 SALT2 颜色参数 |color|≤0.05、伸展参数 |stretch|≤1（均按表中模型标度），"
        "报两组剩余行数 kept_low、kept_high 和各组 |bias| 均值 low_cut、high_cut。"
        "能否将校正量差异归结为颜色和伸展构成，进而声称超新星本征演化？讨论探测选择、巡天构成并设计证伪。",
        "结合筛选前后差异与保留行数评估两参数构成解释的充分性。",
        "说明流量限或发现效率可随红移改变入样分布及校正量。",
        "说明限区间不保证分布或巡天组成一致，模型校正量并非本征演化的独立测量。",
        "在匹配巡天中用无演化模拟做注入回收或等效检验，说明何种结果否定本征演化是必要解释。",
    )


if __name__ == "__main__":
    main()
