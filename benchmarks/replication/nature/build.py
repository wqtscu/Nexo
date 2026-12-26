#!/usr/bin/env python3
"""Build the natural science replication set, checking each projection independently in SQLite."""

import argparse
import csv
import hashlib
import io
import json
import math
import sqlite3
import subprocess
from collections import Counter, defaultdict, namedtuple
from datetime import date
from operator import attrgetter
from pathlib import Path
from statistics import fmean as avg
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/replication/nature"
CACHE = OUT / "cache"
NOAA = "https://library.noaa.gov/blogs/news-research-highlights/question-of-the-quarter-noaacopyright"
SOURCES, CASES = {}, []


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
        sourceId="replication-nature-" + key,
        domain=subject,
        sourceName=name,
        creator=creator,
        url=page,
        license=license,
        licenseUrl=terms,
        transformations=changes,
        files=[
            dict(file=f, url=URL[f], sha256=HASH[f], initialDownloadSha256=FULL.get(f, HASH[f])) for f in files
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
        for f in ("exp", "log"):
            db.create_function(f, 1, getattr(math, f))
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
    for generate in (kepler, earthquakes, ice, climate, glacier, gw, tide, fireball):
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


URL = {
    "USW00012839.csv": "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/USW00012839.csv",
    "USW00013874.csv": "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/USW00013874.csv",
    "USW00013967.csv": "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/USW00013967.csv",
    "USW00014922.csv": "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/USW00014922.csv",
    "USW00023062.csv": "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/USW00023062.csv",
    "USW00023174.csv": "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/USW00023174.csv",
    "USW00023234.csv": "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/USW00023234.csv",
    "USW00024233.csv": "https://www.ncei.noaa.gov/data/normals-daily/1991-2020/access/USW00024233.csv",
    "brest.txt": "https://psmsl.org/data/obtaining/rlr.monthly.data/1.rlrdata",
    "fire.json": "https://ssd-api.jpl.nasa.gov/fireball.api?date-min=1995-01-01&date-max=2020-01-01",
    "glacier.zip": "https://wgms.ch/downloads/DOI-WGMS-FoG-2024-01.zip",
    "gwtc.json": "https://gwosc.org/eventapi/json/GWTC-3-confident/",
    "ice.csv": "https://noaadata.apps.nsidc.org/NOAA/G02135/north/daily/data/N_seaice_extent_daily_v4.0.csv",
    "koi.csv": "https://exoplanetarchive.ipac.caltech.edu/TAP/sync?query=select+*+from+q1_q17_dr25_koi+order+by+kepoi_name&format=csv",
    "quake.csv": "https://earthquake.usgs.gov/fdsnws/event/1/query?format=csv&starttime=2000-01-01&endtime=2020-01-01&minmagnitude=6&eventtype=earthquake&orderby=time-asc",
    "sea.csv": "https://noaadata.apps.nsidc.org/NOAA/G02135/south/daily/data/S_seaice_extent_daily_v4.0.csv",
}
HASH = {
    "USW00012839.csv": "e2c27cbbec4bcf0ae5ad764c5f7ab8cf155d28b59c6b542d15dad58366d3b0a1",
    "USW00013874.csv": "a33b00be5c3e8ebec2233d53b951e31d1d2ccb26ff9f21676e6eda33c985e68d",
    "USW00013967.csv": "488562d55938472dca4524af7744c72b9a68bdb7118bbaf93009bfdbb5c77132",
    "USW00014922.csv": "d0ac538d7fcf4d3da3b363f9ecd6c116fde165f480625c97b0a58a697b4ace37",
    "USW00023062.csv": "1fd291df9343cb11112f02670dabe79047d418bfa8acc23a5b06bf5e0dc33bde",
    "USW00023174.csv": "837942b50673525739357766d012d3182e5ae38a84d9873fabf0ffe65d190bfd",
    "USW00023234.csv": "25b9a52152dc01368d24d7685e0cfcb0589e7fa1a534f5f61bc05d488e504e0a",
    "USW00024233.csv": "814471d5e7b1365158d6c527ae5311f4dc6c699e1eb6fca7a654a2126c7fd87a",
    "brest.txt": "b6851c26bd831e05b8a0db57e9e74244787b5cb5496cbfd4a195a91313d08ddb",
    "fire.json": "2fe28ea75885fbcba43c5339a1a05ff8a61dc0346403a985ca4f53532a4786b9",
    "glacier.zip": "9bfd141a39e2e7e62a951105c854d02bc5fab436bef8d19c0a35c35b5a65e409",
    "gwtc.json": "e892790dd548e4b41248c771bbe658f9edc8b41cedbfbe0c0ebea7a55f3ccdb7",
    "ice.csv": "fcc258ac734ccb8d0befbbb16d12ffad6596e36983977f65015efe62ebf3525d",
    "koi.csv": "2af2962dd8ea0557002e2c5dfa06729382dae36c30deceac553bde9a30c4fa16",
    "quake.csv": "da9f2b2db654e3046e97802c467b230fb721a2711d0ee32f9175ed5c98e5bc5d",
    "sea.csv": "b7ceb63f37e6920bbe06e2cdb0133551b451cf6e21b402bd97969f1b4379d99a",
}
FULL = {
    "fire.json": "3ad2826d04062e4e353833ce8a31ee4490262d698a33e32849ce5dfeab347e8c",
    "brest.txt": "ac740112080dfcc00ff090ec7005e0a477b0a7c6cfa4171db8d446f3ebfa2b30",
    "ice.csv": "53aab81e09d899e7a49e9a8aa54c511285422bbf0dddd119b68273f13a3af815",
    "sea.csv": "e5f2f036dc1cfedbcb337e0ed40b021cb7edd14218b84c589a0609a39434c37c",
}


def extract(name, b):
    if name in ("ice.csv", "sea.csv"):
        return b"".join(line for line in b.splitlines(True) if b"1990" <= line[:4] <= b"2019")
    if name == "brest.txt":
        return b"".join(line for line in b.splitlines(True) if b"1850" <= line.strip()[:4] <= b"2019")
    if name == "fire.json":
        return json.dumps(json.loads(b), sort_keys=True, separators=(",", ":")).encode()
    return b


def sources():
    by = "CC BY 4.0"
    source(
        "koi",
        "行星科学",
        "Kepler DR25 KOI Q1–Q17",
        "NASA Kepler Mission / NASA Exoplanet Archive at Caltech-IPAC",
        "https://exoplanetarchive.ipac.caltech.edu/docs/Kepler_KOI_docs.html",
        "Separate pipeline dispositions; project transit fits, host IDs, flags and signed errors.",
        ["koi.csv"],
        "Public NASA mission data; cite archive and team",
        "https://exoplanetarchive.ipac.caltech.edu/docs/acknowledge.html",
    )
    source(
        "eq",
        "地震学",
        "ComCat 2000–2019",
        "USGS Earthquake Hazards Program and contributing networks",
        "https://earthquake.usgs.gov/data/comcat/",
        "Worldwide earthquakes M≥6; UTC date and selected catalog fields.",
        ["quake.csv"],
        terms="https://www.usgs.gov/data-management/data-licensing",
    )
    source(
        "ice",
        "极地科学",
        "Sea Ice Index v4 G02135",
        "Fetterer, Knowles, Meier, Savoie, Windnagel & Stafford / NSIDC",
        "https://nsidc.org/data/g02135/versions/4",
        "Raw daily lines 1990–2019; join hemispheres by day.",
        ["ice.csv", "sea.csv"],
        "Open NSIDC data; acknowledge contributors",
        "https://nsidc.org/data/data-policies",
    )
    source(
        "normal",
        "气候学",
        "U.S. Climate Normals 1991–2020",
        "NOAA NCEI",
        "https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals",
        "Eight stations; drop 29 February and select temperature and precipitation normals.",
        [k for k in URL if k.startswith("USW")],
    )
    source(
        "wgms",
        "冰川学",
        "Fluctuations of Glaciers 2024-01",
        "World Glacier Monitoring Service / contributing observers",
        "https://doi.org/10.5904/wgms-fog-2024-01",
        "Whole glacier annual records 1990–2019, seasonal and area subsets.",
        ["glacier.zip"],
        by,
        "https://wgms.ch/data_policy/",
    )
    source(
        "gw",
        "引力波天文学",
        "GWTC-3-confident",
        "LIGO Scientific Collaboration, Virgo Collaboration & KAGRA Collaboration / GWOSC",
        "https://gwosc.org/GWTC-3/",
        "Project event medians, signed limits and pipeline statistics.",
        ["gwtc.json"],
        by,
        "https://gwosc.org/GWTC-3/",
    )
    source(
        "rlr",
        "海洋学",
        "PSMSL RLR Brest #1",
        "Permanent Service for Mean Sea Level / SHOM, SONEL",
        "https://psmsl.org/data/obtaining/stations/1.php",
        "Raw lines 1850–2019; omit -99999, reconstruct calendar month.",
        ["brest.txt"],
        "PSMSL open data; acknowledge PSMSL and providers",
        "https://psmsl.org/data/obtaining/reference.php",
    )
    source(
        "bol",
        "流星物理",
        "CNEOS Fireball Data",
        "U.S. Government sensors via NASA/JPL-Caltech CNEOS",
        "https://cneos.jpl.nasa.gov/fireballs/",
        "1995–2019, omit trajectories, coordinates and precise times; project selected measurements.",
        ["fire.json"],
        "Public U.S. Government sensor measurements, credit NASA/JPL-Caltech",
        "https://cneos.jpl.nasa.gov/fireballs/",
    )


def num(x):
    return float(x) if x else None


def kepler():
    d = rows(
        "host period cand depth ratio impact radius plus minus snr score nt ss co ec",
        (
            (
                int(r["kepid"]),
                float(r["koi_period"]),
                int(r["koi_pdisposition"] == "CANDIDATE"),
                *(
                    num(r["koi_" + k])
                    for k in "depth ror impact prad prad_err1 prad_err2 model_snr score fpflag_nt fpflag_ss fpflag_co fpflag_ec".split()
                ),
            )
            for r in csv.DictReader((CACHE / "koi.csv").read_text().splitlines())
        ),
    )
    c = [r for r in d if r.cand]
    pairs = []
    for star, ps in groups(c, attrgetter("host"), attrgetter("period")).items():
        ps.sort()
        pairs.extend((star, b / a) for a, b in zip(ps, ps[1:]))
    p = [s for s, x in pairs if 1.96 <= x <= 2.04]
    task(
        "koi",
        c,
        "host period",
        dict(
            pairs=len(pairs),
            nearTwo=len(p),
            systems=len(set(p)),
            inner=sum(x < 2 and x >= 1.96 for s, x in pairs),
            nearThree=sum(1.47 <= x <= 1.53 for s, x in pairs),
        ),
        """with x as (select host, period/lag(period) over(partition by host order by period) v from t)
    select count(v),sum(v between 1.96 and 2.04),count(distinct case when v between 1.96 and 2.04 then host end),sum(v>=1.96 and v<2),sum(v between 1.47 and 1.53) from x""",
        "Kepler管线候选按宿主host及公转周期period(天)研究轨道结构。每星按周期升序只取相邻对，报总对数pairs。外/内周期比各在2和1.5的相对±2%闭区间内的对数nearTwo、nearThree，前一窗口涉及宿主数systems及比值严格低于2的对数inner。比较两窗口与2两侧，能否认定动力学共振？说明一种可造假峰的探测效应、如何构造保留选择效应的对照及独立动力学检验的支持与否决依据。",
        "正确比较窗口计数和2两侧并区分对与宿主",
        "近整数比本身不足以确认动力学锁定，指出缺失的动力学信息",
        "具体探测偏差及保留该偏差的对照",
        "明确动力学观测或模拟，给出可区分锁定和偶合的结果",
    )
    a = [r for r in c if None not in (r.radius, r.plus, r.minus)]
    t = [r for r in a if 1 <= r.radius <= 2]
    task(
        "koi",
        a,
        "host radius plus minus",
        dict(
            nominal=len(t),
            secure=sum(r.radius + r.minus >= 1 and r.radius + r.plus <= 2 for r in t),
            touch=sum(r.radius + r.minus <= 2 and r.radius + r.plus >= 1 for r in a),
            hosts=len(set(r.host for r in t)),
        ),
        """select sum(radius between 1 and 2),sum(radius+minus>=1 and radius+plus<=2),sum(radius+minus<=2 and radius+plus>=1),count(distinct case when radius between 1 and 2 then host end) from t""",
        "在Kepler候选中拟按半径一刀切选小型系外行星（目标为1至2个地球半径，含边界）。radius为点估计，区间为加上有符号minus和plus。报点在内的候选数nominal及其不同host数hosts，全区间在内和与目标有交集的候选数secure、touch。若要求名义名单至少八成区间完全在内，是否采用？阐释同星误差联动机制、区间筛选的统计局限，并设计独立定标及重选条件。",
        "按八成线评价且识别边界外也有潜在候选",
        "解释共享恒星量如何联动推断半径",
        "区间计数不能当成员概率或真实丰度并给原因",
        "给出独立定标量、如何更新及重选依据",
    )
    a = [r for r in c if r.ratio and r.depth and r.impact is not None and r.depth > 0]

    def e(r):
        return r.depth / 1e6 / r.ratio**2

    lo = [e(r) for r in a if r.impact <= 0.5]
    hi = [e(r) for r in a if r.impact >= 0.85]
    task(
        "koi",
        a,
        "impact ratio depth",
        dict(center=avg(lo), edge=avg(hi), nEdge=len(hi), off=sum(abs(x - 1) > 0.2 for x in hi)),
        """with x as (select impact,depth/(1000000*ratio*ratio) v from t) select avg(case when impact<=.5 then v end),avg(case when impact>=.85 then v end),sum(impact>=.85),sum(impact>=.85 and abs(v-1)>.2) from x""",
        "凌星快算法假定深度等于星体半径比ratio的平方。Kepler候选的depth单位ppm，impact为投影冲击参数。对每行求实际深度分数除以快算法预测。报impact≤0.5与≥0.85两组该倍数均值center、edge，后组行数nEdge和倍数偏离1严格超过0.2的行数off。若边缘超差率须≤10%能否上线？从恒星表面亮度或遮挡几何解释差异，指出同一光变拟合参数互验的局限，设计独立注入测试与否决条件。",
        "按超差占比作判断且比较两组方向",
        "把临边昏暗或部分遮挡与倍数变化方向相连",
        "指出同模型反推量的依赖及其验证局限",
        "独立注入指定真值、几何覆盖和可否决结果",
    )
    a = [r for r in d if r.score is not None]
    b = [r for r in a if r.score >= 0.9]
    task(
        "koi",
        a,
        "host period cand score",
        dict(
            chosen=len(b),
            discord=sum(1 - r.cand for r in b),
            miss=sum(r.cand for r in a if r.score < 0.9),
            short=avg(r.score >= 0.9 for r in a if r.cand and r.period < 100),
            long=avg(r.score >= 0.9 for r in a if r.cand and r.period >= 100),
        ),
        """select sum(score>=.9),sum(score>=.9 and cand=0),sum(score<.9 and cand=1),avg(case when cand=1 and period<100 then score>=.9 end),avg(case when cand=1 and period>=100 then score>=.9 end) from t""",
        "Kepler中cand=1是管线候选、0为排除，score为扰动判别流程时成为候选的比例。想用score≥0.9替代原标签。报新入选总数chosen、其中cand=0数discord、原候选被漏数miss；原候选内部按period天<100与≥100报保留比例short、long。若两组保留率差绝对值须≤0.05是否通过？解释周期依赖机制和以cand作真值的风险，设计独立验证真阳性和污染的分组试验，说明什么会推翻替代方案。",
        "正确比较保留率与门槛并解释错分方向",
        "结合观测窗口或信噪解释周期差异",
        "指出流程依赖，不把分数或标签直接当真实行星概率",
        "按周期用独立正负参照评估漏检、污染并说明否决条件",
    )
    a = [r for r in d if not r.cand and None not in (r.nt, r.ss, r.co, r.ec)]
    t = [r for r in a if r.co]
    task(
        "koi",
        a,
        "host nt ss co ec",
        dict(
            flag=len(t),
            only=sum(not (r.nt + r.ss + r.ec) for r in t),
            multi=sum(r.co + r.nt + r.ss + r.ec >= 2 for r in a),
            none=sum(not (r.nt + r.ss + r.ec + r.co) for r in a),
            stars=len({r.host for r in t}),
        ),
        """select sum(co),sum(co=1 and nt+ss+ec=0),sum(co+nt+ss+ec>=2),sum(co+nt+ss+ec=0),count(distinct case when co=1 then host end) from t""",
        "Kepler被排除信号的四个二元警示nt非凌星、ss伴星、co光心偏移、ec星历匹配。报co阳性行数flag和相应不同host数stars，只有co阳性的行数only，全表多重警示行数multi与零警示行数none。按至少一警示即拦截的静态规则，删除co会新增放行多少，能否据此推断实际污染增量？解释一种同时触发两个警示的天体情形，给出独立复核样本、对照和保留co的实证条件。",
        "指出新增放行是仅co数并区别原已放行的零警示",
        "指出静态重放不能识别真实污染及原因",
        "具体情形能解释两个具名警示如何共同出现",
        "独立观测比较相关分组，给出保留依据",
    )


def earthquakes():
    d = rows(
        "yr mo day lat lon dep mag kind unc",
        (
            (
                int(r["time"][:4]),
                int(r["time"][5:7]),
                date.fromisoformat(r["time"][:10]).toordinal(),
                float(r["latitude"]),
                float(r["longitude"]),
                float(r["depth"]),
                float(r["mag"]),
                r["magType"],
                num(r["depthError"]),
            )
            for r in csv.DictReader((CACHE / "quake.csv").read_text().splitlines())
        ),
    )
    a = groups(d, attrgetter("yr"))

    def w(r):
        return 10 ** (1.5 * (r.mag - 6))

    sums = {y: sum(map(w, g)) for y, g in a.items()}
    y = max(sums, key=sums.get)
    task(
        "eq",
        d,
        "yr mo mag kind",
        dict(
            busiest=max(a, key=lambda k: len(a[k])),
            peak=y,
            share=sums[y] / sum(sums.values()),
            dominance=max(map(w, a[y])) / sums[y],
            revised=max(sums, key=lambda k: sums[k] - max(map(w, a[k]))),
        ),
        """with x as (select yr,count(*) n,sum(power(10,1.5*(mag-6))) s,max(power(10,1.5*(mag-6))) m from t group by yr)
    select (select yr from x order by n desc,yr limit 1),yr,s/(select sum(s) from x),m/s,(select yr from x order by s-m desc,yr limit 1) from x order by s desc,yr limit 1""",
        "全球地震目录M≥6，yr、mo为UTC年、月。按事件数与按年释放代理量分别选极端年，各震用10^(1.5×(mag−6))相加，暂混用震级类型kind。报事件最多年busiest、代理量最高年peak、后者占全期代理量比例share、该年单个最大事件占该年比例dominance；每年各去一个最大事件后代理量最高年revised。并列取早。哪一种排名适合描述频次？解释极端值杠杆、混用震级的具体影响，提出独立重标和判断排名能否维持的检验。",
        "区分频次及释放代理的冠军与用途",
        "结合最大项占比及去极端后排名说明杠杆",
        "指出震级标度差异如何影响非线性权重",
        "给出独立统一标度或能量观测与排名稳定性判据",
    )
    months = Counter((r.yr, r.mo) for r in d)
    assert len(months) == 240
    i = max(months, key=months.get)

    def fano(x):
        return avg((v - avg(x)) ** 2 for v in x) / avg(x)

    task(
        "eq",
        d,
        "yr mo mag lat",
        dict(
            average=avg(months.values()),
            fano=fano(months.values()),
            top=months[i],
            ym=100 * i[0] + i[1],
            trim=fano([v for k, v in months.items() if k != i]),
        ),
        """with x as (select yr*100+mo k,count(*) n from t group by k),y as(select *,row_number() over(order by n desc,k) j from x)
    select avg(n),avg(n*n)/avg(n)-avg(n),max(n),max(case when j=1 then k end),(select avg(n*n)/avg(n)-avg(n) from y where j>1) from y""",
        "2000–2019完整UTC月份内全球目录M≥6地震数拟按固定月均值的独立泊松过程模拟。报月均average、总体月方差除以月均fano、最高月事件数top及其YYYYMM整数ym（并列取早）、去该月后的同口径比值trim。以0.8到1.2为工程容许区间，评价原案和修剪案。解释一种物理成簇及一种非成簇的过度离散成因，设计能区分它们的独立时空验证并给出拒绝固定率模型的条件。",
        "对照两比值与容许带判断能否靠单月修剪解决",
        "说明物理事件关联如何产生过度离散",
        "解释非成簇的率或暴露差异如何增加离散",
        "独立时空检验控制替代成因并说明可否决结果",
    )
    q = [r for r in d if r.dep <= 70]
    h = [r for r in q if r.dep == 10]
    task(
        "eq",
        d,
        "dep mag unc yr",
        dict(
            shallow=len(q),
            heap=len(h),
            adjacent=sum(9 <= r.dep < 11 and r.dep != 10 for r in q),
            known=avg(r.unc is not None for r in h),
            raw=avg(r.dep <= 15 for r in q),
            clean=avg(r.dep <= 15 for r in q if r.dep != 10),
        ),
        """select count(*),sum(dep=10),sum(dep>=9 and dep<11 and dep<>10),avg(case when dep=10 then unc is not null end),avg(dep<=15),avg(case when dep<>10 then dep<=15 end) from t where dep<=70""",
        "地震目录深度dep与深度误差unc均为km，空值即未报。取dep≤70的shallow行，报恰10的heap行、[9,11)中非10的adjacent行、恰10中报误差的比例known。再报dep≤15所占比例raw，剔除恰10并重算分母后的clean。若变化超过0.05须暂停按固定浅层占比制图，是否触发？区分定位默认值和真实集中层，讨论删值偏差，设计重定位对照及可推翻默认值解释的观测。",
        "比较比例差与门槛，联系整数尖峰和误差报告情况",
        "提出定位约束不足等如何制造恰10堆积，未凭此断言全是假值",
        "说明删值对真实地震或特定地区的选择影响",
        "给出独立重定位、邻近或等价对照及反对默认值解释的现象",
    )
    a = [r for r in d if r.mag >= 7]
    b = [r for r in d if r.mag < 7]

    def near(r, m):
        return any(
            0 < r.day - s.day <= 7
            and abs(r.lat - s.lat) <= m
            and min(abs(r.lon - s.lon), 360 - abs(r.lon - s.lon)) <= m
            for s in a
        )

    task(
        "eq",
        d,
        "day lat lon mag",
        dict(
            large=len(a),
            small=len(b),
            tight=sum(near(r, 1) for r in b),
            wide=sum(near(r, 3) for r in b),
            far=sum(not near(r, 3) and r.mag >= 6.5 for r in b),
        ),
        """with x as (select r.mag,min(max(abs(r.lat-s.lat),min(abs(r.lon-s.lon),360-abs(r.lon-s.lon)))) v from t r left join t s on s.mag>=7 and r.day-s.day between 1 and 7 where r.mag<7 group by r.rowid)
    select (select count(*) from t where mag>=7),count(*),sum(v<=1),sum(v<=3),sum((v>3 or v is null) and mag>=6.5) from x""",
        "以mag≥7事件为锚，筛全球目录内较小地震的潜在关联。day为UTC连续日序号，lat/lon为度。若较小事件在任一锚后1至7个日序号且纬差及跨日期线取短弧的经差绝对值都≤阈值，只计该事件一次。报锚数large、其余事件数small，阈值1°、3°的关联数tight、wide，3°仍未关联且mag≥6.5的较小事件数far。能否直接拿宽窗新增数当触发数？解释几何偏差和背景巧合，设计保留背景聚集的零对照及支持触发的条件。",
        "明确宽窗增量及不能等同触发",
        "说明按度数匹配的纬度或断层几何偏差",
        "解释空间背景率与巧合如何影响关联",
        "对照保持背景空间结构、改变触发时间关系，给出支持条件",
    )
    a = [r for r in d if r.yr < 2010]
    b = [r for r in d if r.yr >= 2010]

    def ratio(g):
        return -math.log10(avg(r.mag >= 7 for r in g))

    task(
        "eq",
        d,
        "yr kind mag",
        dict(
            first=ratio(a),
            last=ratio(b),
            momentFirst=ratio([r for r in a if r.kind.startswith("mw")]),
            momentLast=ratio([r for r in b if r.kind.startswith("mw")]),
            excluded=sum(not r.kind.startswith("mw") for r in d),
        ),
        """with x as (select *,kind like 'mw%' w from t)
    select -log(avg(case when yr<2010 then mag>=7 end))/log(10),-log(avg(case when yr>=2010 then mag>=7 end))/log(10),-log(avg(case when yr<2010 and w then mag>=7 end))/log(10),-log(avg(case when yr>=2010 and w then mag>=7 end))/log(10),sum(not w) from x""",
        "全球M≥6目录按2000–09及2010–19年分段。用−log10(段内mag≥7的比例)估一档频度斜率，报两段first、last；只保留kind以mw起头再报momentFirst、momentLast及全期剔除总行数excluded。两种方法下后减前是否都超过0.05？讨论斜率对应的大震相对占比、目录完备性变化可能造成的方向及地震序列相关；设计兼顾区域构成与相关性的外部验证，给出支持真正改变的条件。",
        "判断两种口径是否越线，正确解释斜率和大震占比的反向关系",
        "指出检出或震级迁移如何改变分子分母并说明方向",
        "指出序列相关对不确定性或组成的影响",
        "独立验证兼顾区域构成、成簇依赖及确认改变的判据",
    )


def ice():
    def read(name):
        return {
            date(int(y), int(m), int(d)): float(e)
            for y, m, d, e, *_ in csv.reader(extract(name, (CACHE / name).read_bytes()).decode().splitlines())
        }

    n, s = map(read, ("ice.csv", "sea.csv"))
    assert n.keys() == s.keys() and len(n) == 10957 and min(n.values()) > 0 and min(s.values()) > 0
    d = rows(
        "yr mo dy doy north south",
        ((k.year, k.month, k.day, k.timetuple().tm_yday, n[k], s[k]) for k in sorted(n)),
    )
    a = groups(d, attrgetter("yr"))

    def annual(f):
        return [f(g) for g in a.values()]

    x = annual(lambda g: min(r.north + r.south for r in g))
    y = annual(lambda g: min(r.north for r in g) + min(r.south for r in g))
    gap = [i - j for i, j in zip(x, y)]
    task(
        "ice",
        d,
        "yr doy north south",
        dict(
            actual=avg(x),
            synthetic=avg(y),
            worst=max(gap),
            year=1990 + gap.index(max(gap)),
            above=sum(v > 5 for v in gap),
        ),
        """with x as (select yr,min(north+south) a,min(north)+min(south) b from t group by yr)
    select avg(a),avg(b),max(a-b),(select yr from x order by a-b desc,yr limit 1),sum(a-b>5) from x""",
        "全球海冰范围最低值能否从两个年度摘要重建？每日north、south为两半球海冰范围，单位百万km²，doy自元旦起为1。每年求同日合计的最小值及两边分别取最小再相加，分别报跨年等权均值actual、synthetic。报年内前者减后者的最大差worst、对应最早年year和差>5的年数above。解释偏差为何有固定符号、何时为零、物理季节机制；给出能区分时间错位和传感器误差的独立检验及判据。",
        "用差值量级评价重建适用性",
        "明确最小值不等式和等号所需的共同最小日",
        "关联南北季节反相与年内极值时间",
        "用独立资料分离配时效应与测量误差并说明预期",
    )

    def smooth(g):
        z = [sum(round(r.north * 1000) for r in g[i - 3 : i + 4]) for i in range(3, len(g) - 3)]
        return min(z) / 7000, z.index(min(z)) + 4, min(g, key=attrgetter("north")).doy

    m = annual(smooth)
    task(
        "ice",
        d,
        "yr doy north",
        dict(
            raw=avg(min(r.north for r in g) for g in a.values()),
            smooth=avg(r[0] for r in m),
            moved=sum(abs(i - j) >= 5 for _, i, j in m),
            lag=avg(i - j for _, i, j in m),
            maxMove=max(abs(i - j) for _, i, j in m),
        ),
        """with w as (select *,sum(round(north*1000)) over(partition by yr order by doy rows between 3 preceding and 3 following) s,
    count(*) over(partition by yr order by doy rows between 3 preceding and 3 following) n from t),
    x as(select *,row_number() over(partition by yr order by north,doy) i,row_number() over(partition by yr order by n desc,s,doy) j from w),
    y as (select yr,min(north) p,min(case when j=1 then s end) q,sum((j=1)*doy-(i=1)*doy) l from x group by yr)
    select avg(p),avg(q)/7000,sum(abs(l)>=5),avg(l),max(abs(l)) from y""",
        "北半球海冰范围north（百万km²，表值精确至0.001）逐年取日最低和居中7日算术均值最低，限完整同年窗口。日期用中心日doy，元旦为1；并列用最早，按原十进制精度判断。报两种最低值的跨年均值raw、smooth，日期移动绝对值≥5天的年数moved，有符号移动均值lag（平滑减原始，天）及最大绝对移动maxMove。若至少九成年份移动<5天能否直接替换？解释lag可能误导的原因和短时物理过程，设计独立资料裁定哪种日期定义更好及判据。",
        "按年比例判断能否替换并辨明最低值变化方向",
        "解释有符号平均可掩盖反向偏移",
        "具体短时过程及平滑如何改变极值日期",
        "独立参照的时间分辨率合理且有比较标准",
    )
    x = annual(lambda g: [r.doy for r in g if r.mo >= 9 and r.north >= 6])

    def stable(g):
        return next(k for k in g if k + 6 in g and g.index(k + 6) - g.index(k) == 6)

    delays = [stable(g) - g[0] for g in x]
    task(
        "ice",
        d,
        "yr mo doy north",
        dict(
            first=avg(g[0] for g in x),
            stable=avg(map(stable, x)),
            early=sum(i > 0 for i in delays),
            delay=max(delays),
            year=1990 + delays.index(max(delays)),
        ),
        """with z as(select *,min(north) over(partition by yr order by doy rows between current row and 6 following) v,
    count(*) over(partition by yr order by doy rows between current row and 6 following) n from t where mo>=9),
    x as(select yr,min(case when north>=6 then doy end) p,min(case when v>=6 and n=7 then doy end) q from z group by yr)
    select avg(p),avg(q),sum(q>p),max(q-p),(select yr from x order by q-p desc,yr limit 1) from x""",
        "拟用北半球海冰范围north（百万km²）指示秋季恢复。各年只看9月至年底，取首次≥6日和首段连续7天均≥6的起始日。报对应年内日序doy（元旦1）的均值first、stable，首次规则提前的年数early，最大提前天数delay及其最早年份year。若提前超过2天的年份不能存在，应选哪条规则？说明持续规则实时确认的代价、范围与新结冰的区别；设计能区分风驱重排与热力冻结的验证并说明如何否决结冰解释。",
        "按最坏提前量判断，辨识样本内是否违约",
        "明确连续起始日与可实时确认日的差别",
        "解释动力重排如何改变范围而非新增冰量",
        "给出可区分动力和热力过程的独立证据及否决条件",
    )
    v = annual(lambda g: (min(r.north for r in g), min(r.north for r in g[::7])))
    b = [y - x for x, y in v]
    task(
        "ice",
        d,
        "yr mo dy doy north",
        dict(
            delta=avg(b),
            worst=max(b),
            miss=sum(x < 5 <= y for x, y in v),
            trueYears=sum(x < 5 for x, y in v),
            early=avg(b[:15]),
            late=avg(b[15:]),
        ),
        """with x as (select yr,min(north) a,min(case when (doy-1)%7=0 then north end) b from t group by yr)
    select avg(b-a),max(b-a),sum(a<5 and b>=5),sum(a<5),avg(case when yr<=2004 then b-a end),avg(case when yr>=2005 then b-a end) from x""",
        "若档案每年仅保存元旦起每隔7天的北半球海冰范围north（百万km²；doy为1、8、15…），报稀疏年最小减完整年最小的跨年均值delta及最大worst；完整年最小严格小于5的年数trueYears及稀疏规则漏报年数miss；1990–2004、2005–2019各段平均差early、late。零漏报且两段平均差相差≤0.02才接受。解释偏差方向、极小值形态如何改变跨期比较，设计打破采样相位巧合的独立压力测试和拒绝标准。",
        "按两个门槛分别判断及综合决策",
        "子集取最小解释偏差符号与漏报方向",
        "明确谷宽或短波动如何导致跨期差异",
        "有独立时段或独立资料、改变采样相位及否决标准",
    )
    x = annual(lambda g: (avg(r.north for r in g if r.mo == 9), avg(r.south for r in g if r.mo == 9)))

    def var(v):
        return avg((a - avg(v)) ** 2 for a in v)

    u, v = zip(*x)
    z = var([a + b for a, b in x])
    task(
        "ice",
        d,
        "yr mo dy north south",
        dict(
            northVar=var(u),
            southVar=var(v),
            combined=z,
            covariance=(z - var(u) - var(v)) / 2,
            ratio=z / (var(u) + var(v)),
        ),
        """with x as(select yr,avg(north) a,avg(south) b from t where mo=9 group by yr),
    y as (select avg(a*a)-avg(a)*avg(a) u,avg(b*b)-avg(b)*avg(b) v,avg(a*b)-avg(a)*avg(b) c from x)
    select u,v,u+v+2*c,c,1+2*c/(u+v) from y""",
        "评估9月全球海冰范围年际波动。north、south是两半球日范围（百万km²），先逐年各自平均9月，再等权跨年求总体方差northVar、southVar、二者相加序列的总体方差combined、南北总体协方差covariance与combined除以两单项方差之和ratio。独立近似若ratio在[0.9,1.1]才可用。解释协方差贡献、共同趋势与遥相关为何不能混为一谈；设计保留时间依赖的独立复核并给出支持或拒绝遥相关的条件。",
        "根据ratio做门槛决策且解释协方差贡献方向和倍数",
        "说明趋势可影响原始协方差，不能直接解读为遥相关",
        "明确去除或对照低频趋势且保留时间依赖的方法",
        "独立验证资料或时段及可检验遥相关条件",
    )


def climate():
    d = rows(
        "station mo dy doy hi lo temp sdHi sdLo sdRange warm wet heavy",
        (
            (
                int(r["STATION"][3:]),
                int(r["month"]),
                int(r["day"]),
                date(2001, int(r["month"]), int(r["day"])).timetuple().tm_yday,
                *(
                    float(r["DLY-" + k])
                    for k in "TMAX-NORMAL TMIN-NORMAL TAVG-NORMAL TMAX-STDDEV TMIN-STDDEV DUTR-STDDEV HTDD-NORMAL PRCP-PCTALL-GE001HI PRCP-PCTALL-GE100HI".split()
                ),
            )
            for k in URL
            if k.startswith("USW")
            for r in csv.DictReader((CACHE / k).read_text().splitlines())
            if r["DATE"] != "02-29"
        ),
    )
    assert len(d) == 8 * 365 and min(min(r[4:]) for r in d) >= 0
    g = groups(d, attrgetter("station"))
    f = {k: sum(r.wet for r in a) / 100 for k, a in g.items()}
    h = {k: sum(r.heavy for r in a) / 100 for k, a in g.items()}
    i, j = max(f, key=f.get), max(h, key=h.get)
    task(
        "normal",
        d,
        "station mo dy wet heavy",
        dict(
            wetSite=i,
            wetDays=f[i],
            stormSite=j,
            stormDays=h[j],
            fractionWet=h[i] / f[i],
            fractionStorm=h[j] / f[j],
        ),
        """with x as(select station,sum(wet)/100.0 a,sum(heavy)/100.0 b from t group by station),
    y as(select * from x order by a desc,station limit 1),z as(select * from x order by b desc,station limit 1)
    select y.station,y.a,z.station,z.b,y.b/y.a,z.b/z.a from y,z""",
        "8站1991–2020逐日气候常值（平年）。wet和heavy分别是当天降水≥0.01及≥1英寸的概率百分数。报年期望湿日最多的站号wetSite和天数wetDays、年期望强降水日最多的站号stormSite和天数stormDays（并列站号小优先），两站分别报强降水期望日数/湿日期望日数fractionWet、fractionStorm。采集强降水日样本该选哪站？解释与湿日数排名的差异、为何可相加但不能直接推独立过程数，设计逐时资料的异期验证与换站条件。",
        "比较两站并根据强降水日数选择",
        "用两站条件占比解释频次与强度差异",
        "解释期望线性与跨日过程相关对独立样本数的影响",
        "异期逐时检验包含事件划分、两站可比性及换站依据",
    )

    def degree(a):
        return sum(r.warm for r in a), sum(max(65 - r.temp, 0) for r in a)

    gaps = {k: x - y for k, v in g.items() for x, y in [degree(v)]}
    i = max(gaps, key=gaps.get)
    x, y = degree(g[i])
    task(
        "normal",
        d,
        "station doy temp warm",
        dict(site=i, official=x, shortcut=y, gap=x - y, sites=sum(v > 200 for v in gaps.values())),
        """with x as(select station,sum(warm) a,sum(max(65-temp,0)) b from t group by station)
    select station,a,b,a-b,(select count(*) from x where a-b>200) from x order by a-b desc,station limit 1""",
        "逐日常值中temp为日均温气候均值°F，warm为基于65°F下方温差的官方日采暖度日常值(°F·日)。拟用max(65−temp,0)代替warm。8站各按平年累加，报官方减简式最大站site（并列取小号）、该站官方总量official、简式shortcut、差gap及差严格>200的站数sites。能否满足各站绝对误差上限200？从阈值与平均次序推导偏差及其出现的温度条件，指出资料加工的混杂，给出同源原始观测和异期验证的否决条件。",
        "用最大差和超限站数判断全网准入",
        "说明截断凸性或等价推导，指出跨阈波动时的偏差方向",
        "说明常值平滑或有效年份差异等可破坏直接比较",
        "等样本逐日重构、独立时期验证与拒绝条件",
    )

    def corr(r):
        return (r.sdHi**2 + r.sdLo**2 - r.sdRange**2) / (2 * r.sdHi * r.sdLo)

    u = {k: avg(map(corr, v)) for k, v in g.items()}
    k = min(u, key=u.get)
    task(
        "normal",
        d,
        "station mo dy sdHi sdLo sdRange",
        dict(
            minimum=u[k],
            site=k,
            maximum=max(u.values()),
            impossible=sum(abs(corr(r)) > 1 for r in d),
            excess=avg(r.sdHi**2 + r.sdLo**2 - r.sdRange**2 for r in d),
        ),
        """with x as(select station,sdHi*sdHi+sdLo*sdLo-sdRange*sdRange v,sdHi*sdLo*2 b from t),
    y as(select station,avg(v/b) q from x group by station)
    select q,station,(select max(q) from y),(select sum(abs(v)>b) from x),(select avg(v) from x) from y order by q,station limit 1""",
        "8站平年各日期的日最高、日最低及两者之差的跨年标准差sdHi、sdLo、sdRange（°F）。假设同样本，通过差的方差恒等式逐行反推相关，不裁剪。报逐站等日平均的最小值minimum、相应站site（并列取小）和最大值maximum，全表超出[-1,1]行数impossible、假设独立所得日较差方差减表中日较差方差的逐行差均值excess（°F²）。独立假设会怎样影响波动？解释物理共变、常值一致性局限，设计独立复核及否决独立性的判据。",
        "结合excess方向与站范围判断方差影响",
        "解释同一天最高最低气温的共变机制",
        "指出加工或样本差异导致反推并非实测相关，界内也不足以证明一致",
        "独立样本配对、控制季节及可否决独立性的判据",
    )

    def peak(a):
        v = [sum(round(r.hi * 10) for r in a[i : i + 31]) for i in range(335)]
        return v.index(max(v)) + 16, max(v) / 310

    p = {k: peak(a) for k, a in g.items()}
    x = min(p, key=lambda k: (p[k][0], k))
    y = min(p, key=lambda k: (-p[k][0], k))
    task(
        "normal",
        d,
        "station doy hi lo",
        dict(
            earlySite=x,
            lateSite=y,
            first=p[x][0],
            last=p[y][0],
            spread=p[y][0] - p[x][0],
            contrast=p[y][1] - p[x][1],
        ),
        """with x as(select *,sum(round(10*hi)) over(partition by station order by doy rows between 15 preceding and 15 following) a from t),
    y as(select *,row_number() over(partition by station order by a desc,doy) j from x where doy between 16 and 350),
    e as(select * from y where j=1 order by doy,station limit 1),l as(select * from y where j=1 order by doy desc,station limit 1)
    select e.station,l.station,e.doy,l.doy,l.doy-e.doy,(l.a-e.a)/310 from e,l""",
        "为8站统一安排年度最暖窗口观测。hi和lo为逐日最高、最低温常值°F，doy=1…365。逐站求hi的完整31日滑动平均最高窗口中心日，年内不循环，按表中一位小数精确比较，同值取早。报中心日最早和最迟的站earlySite、lateSite（并列站号小优先）、两日序first、last、跨度spread及两站各自峰值均温之差contrast（迟减早）。若同一中心日距各站峰中心须≤10天是否可行？提出滞后物理假说、平台峰不确定性及对照检验和推翻条件。",
        "把允许双侧偏差转换为总跨度约束并判断",
        "提出物理相位机制而不单凭站号认定环境",
        "说明平坦峰、舍入或窗口设定如何动摇最优日期",
        "对照检验涉及独立温度或环境资料及能否决机理的结果",
    )


def glacier():
    with ZipFile(CACHE / "glacier.zip") as z:
        d = rows(
            "gid yr country bal winter summer area unc",
            (
                (
                    int(r["WGMS_ID"]),
                    int(r["YEAR"]),
                    r["POLITICAL_UNIT"],
                    *(
                        num(r[k])
                        for k in "ANNUAL_BALANCE WINTER_BALANCE SUMMER_BALANCE AREA ANNUAL_BALANCE_UNC".split()
                    ),
                )
                for r in csv.DictReader(io.TextIOWrapper(z.open("data/mass_balance.csv"), encoding="utf8"))
                if r["LOWER_BOUND"] == r["UPPER_BOUND"] == "9999"
                and r["ANNUAL_BALANCE"]
                and "1990" <= r["YEAR"] <= "2019"
            ),
        )
    assert len({(r.gid, r.yr) for r in d}) == len(d)
    g = groups(d, attrgetter("gid"))
    full = [r for r in d if len(g[r.gid]) == 30]

    def trend(a):
        return avg(r.bal for r in a if r.yr >= 2010) - avg(r.bal for r in a if r.yr < 2000)

    task(
        "wgms",
        d,
        "gid yr country bal",
        dict(
            sites=len(g),
            complete=len(full) // 30,
            pooled=trend(d),
            panel=trend(full),
            decline=sum(trend(v) < 0 for v in g.values() if len(v) == 30),
        ),
        """with x as(select *,count(*) over(partition by gid) n from t),z as(select gid,avg(case when yr>=2010 then bal end)-avg(case when yr<2000 then bal end) v from x where n=30 group by gid)
    select count(distinct gid),(select count(*) from z),avg(case when yr>=2010 then bal end)-avg(case when yr<2000 then bal end),(select avg(v) from z),(select sum(v<0) from z) from t""",
        "1990–2019逐冰川gid逐年全冰川比物质平衡bal（mm水当量，正为增）。报冰川数sites和30年无缺冰川数complete。2010年代行均值减1990年代行均值，报全表pooled和仅无缺冰川panel，再报无缺冰川中其自身上述差<0的个数decline。方向是否对站点进出稳健，是否代表全球冰川？讨论退出机制和空间代表性，设计独立区域验证与否决外推的依据。",
        "对比方向和幅度并结合逐冰川一致性",
        "举出与平衡相关的进入或退出机制及潜在影响",
        "说明完整面板仍受空间或尺度代表性限制",
        "独立区域参照、匹配时间或尺度及反对外推的结果",
    )
    a = [r for r in d if r.area]

    def w(a):
        return sum(r.bal * r.area for r in a) / sum(r.area for r in a)

    h = groups(a, attrgetter("gid"))
    k = max(h, key=lambda k: sum(r.area for r in h[k]))
    task(
        "wgms",
        a,
        "gid yr bal area",
        dict(
            simple=avg(r.bal for r in a),
            weighted=w(a),
            largest=k,
            share=sum(r.area for r in h[k]) / sum(r.area for r in a),
            without=w([r for r in a if r.gid != k]),
        ),
        """with x as(select gid,sum(area) s from t group by gid order by s desc,gid limit 1)
    select avg(bal),sum(area*bal)/sum(area),(select gid from x),(select s from x)/sum(area),
    sum(case when gid<>(select gid from x) then area*bal end)/sum(case when gid<>(select gid from x) then area end) from t""",
        "只含报告正面积area(km²)的冰川年，bal为全冰川比平衡mm水当量。报所有行等权均值simple、按当年面积跨全部行加权的weighted、累计面积年最大冰川gid即largest（并列取小）、其累计权重占比share、整条冰川剔除后重算加权均值without。若剔除后绝对改变量>100须暂停发布单一指标，是否触发？辨析两估计对象、面积随退缩改变的影响，设计固定边界独立核验及失效条件。",
        "量化删除影响并按绝对门槛判断",
        "区别典型记录与面积年，注意重复观测年数",
        "具体解释边界退缩如何改变权重或暴露区域",
        "给出固定边界的独立参照、可比处理与否决条件",
    )
    a = [r for r in d if None not in (r.winter, r.summer)]
    e = [r.bal - r.winter - r.summer for r in a]
    task(
        "wgms",
        a,
        "gid yr winter summer bal",
        dict(
            records=len(e),
            bias=avg(e),
            mae=avg(map(abs, e)),
            large=sum(abs(v) > 50 for v in e),
            flip=sum((r.bal < 0) != (r.winter + r.summer < 0) for r in a),
        ),
        """with x as(select *,bal-winter-summer e from t) select count(*),avg(e),avg(abs(e)),sum(abs(e)>50),sum((bal<0)<>(winter+summer<0)) from x""",
        "冰川年平衡bal能否统一由冬季winter加夏季summer代填？三列均为有符号mm水当量，表仅保留齐报行。报行数records，残差bal减季节之和的均值bias、平均绝对值mae、绝对值>50行数large、以严格负为净损失时两方案分类不同行数flip。须超差占比≤1%且零分类变化。解释正负抵消、观测季节边界及齐报选择问题，设计对真实缺报情形有效的独立复核及拒绝条件。",
        "对两门槛分别判断，明确能否代填",
        "区分偏差抵消与绝对误差，并解释季节口径如何影响加和",
        "指出齐报行与待插补行可能系统不同",
        "验证覆盖缺报机制或类似样本，使用独立年平衡依据和明确否决线",
    )
    a = [r for r in d if r.unc]
    h = [r for r in a if r.bal < 0]
    task(
        "wgms",
        d,
        "gid yr bal unc",
        dict(
            reported=len(a),
            rate=avg(r.bal < 0 for r in a),
            missing=avg(r.bal < 0 for r in d if not r.unc),
            robust=sum(r.bal + 2 * r.unc < 0 for r in h),
            fraction=avg(r.bal + 2 * r.unc < 0 for r in h),
        ),
        """select count(unc),avg(case when unc is not null then bal<0 end),avg(case when unc is null then bal<0 end),sum(bal+2*unc<0),avg(case when unc is not null and bal<0 then bal+2*unc<0 end) from t""",
        "冰川年平衡bal及所报不确定度unc同为mm水当量，空白未知。报有unc的行数reported、有报和未报两组bal<0比例rate、missing，有报组即使上调2×unc仍严格负的行数robust及占有报负值行比例fraction。若要求有报净损失至少九成稳健，结果如何？能否解释为95%置信及用于未报组？讨论组间可比性与系统误差，提出复测抽样、参照及否决该倍数规则的证据。",
        "结合稳健比例判门槛且未对未报值补零",
        "解释二倍不确定度不自动对应95%及系统误差问题",
        "对照两组比例并说明可能选择因素",
        "跨报告状态的独立复测设计、参照与可否决结果",
    )


def gw():
    d = rows(
        "event primaryMass secondaryMass total remnant chirp z spin low high far astro snr",
        (
            (
                r["commonName"],
                *(
                    r[k]
                    for k in "mass_1_source mass_2_source total_mass_source final_mass_source chirp_mass_source redshift chi_eff chi_eff_lower chi_eff_upper far p_astro network_matched_filter_snr".split()
                ),
            )
            for r in json.loads((CACHE / "gwtc.json").read_bytes())["events"].values()
        ),
    )
    loss = [1 - r.remnant / r.total for r in d]
    task(
        "gw",
        d,
        "event primaryMass secondaryMass total remnant",
        dict(
            meanLoss=avg(loss),
            pooled=1 - sum(r.remnant for r in d) / sum(r.total for r in d),
            zero=sum(x == 0 for x in loss),
            nonadd=sum(abs(r.primaryMass + r.secondaryMass - r.total) > 1 for r in d),
            worst=max(abs(r.primaryMass + r.secondaryMass - r.total) for r in d),
        ),
        """select avg(1-1.0*remnant/total),1-1.0*sum(remnant)/sum(total),sum(remnant=total),sum(abs(primaryMass+secondaryMass-total)>1),max(abs(primaryMass+secondaryMass-total)) from t""",
        "GWTC-3并合事件，primaryMass、secondaryMass、total、remnant为源系两个分量质量、初始总质量、遗迹质量的边缘后验中位数（太阳质量）。报1−remnant/total的事件均值meanLoss、先各求和再取损失比例pooled、表观零损失数zero。报分量之和与total绝对差>1的事件数nonadd和最大绝对差worst。可否据此宣布有零辐射事件或守恒失效？解释加权和统计摘要的区别，设计使用联合样本和独立波形信息的闭合复核及异常判据。",
        "区别典型事件与按总质量加权的表观损失",
        "结合零值及非加性说明不能凭表推断守恒失效或零辐射",
        "解释边缘中位数非线性组合或舍入影响",
        "用联合样本和独立波形信息比较质量差与辐射并设异常条件",
    )
    e = [
        (r.primaryMass * r.secondaryMass) ** 0.6 / (r.primaryMass + r.secondaryMass) ** 0.2 / r.chirp - 1
        for r in d
    ]
    task(
        "gw",
        d,
        "event primaryMass secondaryMass chirp snr",
        dict(
            mae=avg(map(abs, e)),
            peak=max(map(abs, e)),
            failed=sum(abs(v) > 0.03 for v in e),
            weak=avg(abs(v) for v, r in zip(e, d) if r.snr < 10),
            strong=avg(abs(v) for v, r in zip(e, d) if r.snr >= 10),
        ),
        """with x as(select snr,abs(power(primaryMass*secondaryMass,.6)/power(primaryMass+secondaryMass,.2)/chirp-1) v from t)
    select avg(v),max(v),sum(v>.03),avg(case when snr<10 then v end),avg(case when snr>=10 then v end) from x""",
        "GWTC-3源系分量质量m=primaryMass、n=secondaryMass及啁啾质量chirp均为边缘后验中位数，单位太阳质量。拟用(mn)^0.6/(m+n)^0.2替代chirp。逐事件算绝对相对差|替代值/chirp−1|，报均值mae、最大peak、严格>3%数failed和网络信噪比snr<10与≥10组均值weak、strong。须每例均达标。解释联合质量退化与啁啾相位测量为何可能导致差异，不把两组差直接归因于信噪；设计可隔离信噪效应的验证及否决条件。",
        "按最大差或超限数决定替代并比较信噪分组",
        "联系相位约束和分量质量退化，说明代入中位数的风险",
        "列出能混淆信噪比较的具体事件差异及影响",
        "控制内禀参数改变信噪的独立检验及失败判据",
    )
    task(
        "gw",
        d,
        "event chirp z snr",
        dict(
            source=sum(r.chirp >= 30 for r in d),
            detector=sum(r.chirp * (1 + r.z) >= 30 for r in d),
            moved=sum(r.chirp < 30 <= r.chirp * (1 + r.z) for r in d),
            meanShift=avg(r.z * r.chirp for r in d),
            meanZ=avg(r.z for r in d if r.chirp < 30 <= r.chirp * (1 + r.z)),
        ),
        """with x as (select *,chirp*(1+z) c from t) select sum(chirp>=30),sum(c>=30),sum(chirp<30 and c>=30),avg(chirp*z),avg(case when chirp<30 and c>=30 then z end) from x""",
        "GWTC-3拟用探测器系啁啾质量≥30（太阳质量）定义本征大质量源。用源系chirp与红移z的点估计，探测器系近似为chirp×(1+z)。报两个系分别过线数source和detector、仅后者过线数moved、全部事件探测器减源系质量均差meanShift、仅后者过线组的平均红移meanZ。评价替代定义，解释物理红移效应与目录选择效应的区别，提出利用独立距离约束及探测效率的验证和拒绝条件。",
        "结合越界方向和数量判断定义不等价",
        "说明时间或频率红移与推断质量的联系",
        "区分变换本身和随质量距离变化的检出效率",
        "独立距离或红移参照，兼顾检出效率及否决条件",
    )
    p = [r for r in d if r.astro >= 0.99]
    q = [r for r in d if r.far <= 0.01]
    task(
        "gw",
        d,
        "event astro far spin low high",
        dict(
            byProb=len(p),
            byRate=len(q),
            overlap=len(set(p) & set(q)),
            nominal=sum(r.spin > 0 for r in p),
            positive=sum(r.spin + r.low > 0 for r in p),
            negative=sum(r.spin + r.high < 0 for r in p),
        ),
        """select sum(astro>=.99),sum(far<=.01),sum(astro>=.99 and far<=.01),sum(astro>=.99 and spin>0),sum(astro>=.99 and spin+low>0),sum(astro>=.99 and spin+high<0) from t""",
        "GWTC-3以天体起源概率astro≥0.99或误警率far≤0.01/年两种独立规则筛选。分别报入选数byProb、byRate、交集overlap。仅在概率入选组内，报有效自旋spin点估计>0数nominal，区间[spin+low,spin+high]整体严格正、严格负数positive、negative。两筛法能否互换？能否宣称母体多数有正自旋？阐明统计量差异和选择机制，设计校正验证并给出支持母体多数的证据门槛。",
        "用交集判断名单等价性并辨别概率与单位时间误警率",
        "结合点值和区间计数限制总体结论",
        "说明具体检出或推断偏差如何影响自旋构成",
        "独立样本或注入校正兼顾个体不确定性并设多数判据",
    )


def tide():
    d = rows(
        "yr mo level gap",
        (
            (int(float(t)), int((float(t) % 1) * 12) + 1, int(h), int(g))
            for t, h, g, _ in csv.reader(
                extract("brest.txt", (CACHE / "brest.txt").read_bytes()).decode().splitlines(), delimiter=";"
            )
            if int(h) != -99999
        ),
    )
    assert len(d) == len({(r.yr, r.mo) for r in d})
    a = {y: avg(r.level for r in v) for y, v in groups(d, attrgetter("yr")).items() if len(v) == 12}

    def slope(v):
        x = avg(v)
        y = avg(v.values())
        return sum((i - x) * (z - y) for i, z in v.items()) / sum((i - x) ** 2 for i in v)

    b = {y: x for y, x in a.items() if y < 1935}
    c = {y: x for y, x in a.items() if y >= 1935}
    task(
        "rlr",
        d,
        "yr mo level",
        dict(
            before=len(b),
            after=len(c),
            early=slope(b),
            late=slope(c),
            contrast=slope(c) - slope(b),
            whole=slope(a),
        ),
        """with x as(select yr-1935 i,avg(level) z from t group by yr having count(*)=12),
    y as(select i,z,(i>=0) j from x union all select i,z,2 from x),
    s as(select j,count(*) n,(sum(i*z)-sum(i)*avg(z))/(sum(i*i)-sum(i)*avg(i)) b from y group by j)
    select p.n,q.n,p.b,q.b,q.b-p.b,w.b from s p,s q,s w where p.j=0 and q.j=1 and w.j=2""",
        "布雷斯特潮位站1850–2019年逐月相对海平面level（mm，RLR基准，缺月无行）。只用满12个月年份，月等权为年均，按实际公历年带截距等年权最小二乘。以1935为后段首年，报前后段纳入年数before、after，斜率early、late（mm/年），后减前contrast和全期斜率whole。约定增量>0.5才启动加速复核，是否触发？说明两段斜率差为何不能独证海洋加速，设计检验区分垂直地动和海平面变化并给出可否决加速的条件。",
        "按斜率差门槛决策，区分筛查与加速估计",
        "说明分段或缺年、低频变化如何影响斜率对比",
        "说明相对潮位中陆地运动的方向及如何独立约束",
        "加速复核包含独立参照和可推翻的结果",
    )
    old = [r for r in d if r.yr < 1900]
    new = [r for r in d if r.yr >= 1970]

    def delta(x, y):
        return avg(r.level for r in y) - avg(r.level for r in x)

    dif = [delta([r for r in old if r.mo == m], [r for r in new if r.mo == m]) for m in range(1, 13)]
    task(
        "rlr",
        old + new,
        "yr mo level",
        dict(
            raw=delta(old, new),
            standard=avg(dif),
            largest=max(dif),
            smallest=min(dif),
            peakMonth=dif.index(max(dif)) + 1,
        ),
        """with x as(select mo,avg(case when yr>=1970 then level end)-avg(case when yr<1900 then level end) v from t group by mo)
    select (select avg(level) from t where yr>=1970)-(select avg(level) from t where yr<1900),avg(v),max(v),min(v),(select mo from x order by v desc,mo limit 1) from x""",
        "布雷斯特相对海平面月均level（mm），缺月无行。比1970–2019与1850–1899，均后期减早期。报直接按月记录均值相减raw；按同一日历月跨年取均值再作差，报12个差的等权均值standard、最大largest、最小smallest和最大对应月份peakMonth（并列取早）。若用统一standard修正每个月，最大绝对残差须≤10，能否接受？说明缺月标准化能与不能消除的偏差、季节机制，设计独立检验和否决统一修正的证据。",
        "用两端偏离判断统一修正，区别整体与逐月",
        "解释月份频率标准化并举出月内跨年选择残留偏差",
        "给出可改变相对海平面季节幅度的物理过程",
        "独立时期或站点逐月对照和否决条件",
    )
    train = {k: v for k, v in a.items() if k < 1980}
    test = {k: v for k, v in a.items() if k >= 1980}

    def errors(t):
        return [v - avg(t.values()) - (y - avg(t)) * slope(t) for y, v in test.items()]

    u = errors(train)
    v = errors({k: z for k, z in train.items() if k >= 1950})
    task(
        "rlr",
        d,
        "mo yr level",
        dict(
            years=len(u),
            longBias=avg(u),
            shortBias=avg(v),
            longMae=avg(map(abs, u)),
            shortMae=avg(map(abs, v)),
            wins=sum(abs(i) < abs(j) for i, j in zip(v, u)),
        ),
        """with x as(select yr-1980 i,avg(level) z from t group by yr having count(*)=12),
    y as(select *,0 k from x where i<0 union all select *,1 from x where i between -30 and -1),
    s as(select k,avg(i) m,avg(z) n,(avg(i*z)-avg(i)*avg(z))/(avg(i*i)-avg(i)*avg(i)) b from y group by k),
    e as(select i,max(case when k=0 then z-n-(i-m)*b end) p,max(case when k=1 then z-n-(i-m)*b end) q from x,s where i>=0 group by i)
    select count(*),avg(p),avg(q),avg(abs(p)),avg(abs(q)),sum(abs(q)<abs(p)) from e""",
        "布雷斯特月均相对海平面level（mm），仅满12个月的年份取等月权年均。用1850–1979长窗和1950–1979短窗分别对实际年份拟合带截距普通线性回归，固定外推1980–2019。报验证年数years，实测减预测的平均误差longBias、shortBias，平均绝对误差longMae、shortMae及短窗绝对误差严格较小年数wins。短窗须MAE更低且过半胜才替换。解释时间窗偏差方差权衡、验证年依赖，设计避免未来泄漏的重复检验及放弃替换条件。",
        "按双门槛选择并解释误差符号",
        "说明长短窗在趋势漂移和估计噪声间的权衡",
        "说明相邻验证年误差可能相关及其对胜数解读的影响",
        "多起点前向验证防止泄漏并有否决条件",
    )
    months = groups([r for r in d if 1950 <= r.yr < 1980], attrgetter("mo"), attrgetter("level"))
    a = [r for r in d if r.yr >= 1980]
    keys = [r.yr * 12 + r.mo for r in a if r.level > avg(months[r.mo]) + 100]
    runs = Counter(k - i for i, k in enumerate(sorted(keys)))
    task(
        "rlr",
        [r for r in d if r.yr >= 1950],
        "yr mo level gap",
        dict(
            exceed=len(keys),
            spells=len(runs),
            longest=max(runs.values()),
            multi=sum(i >= 2 for i in runs.values()),
            recent=sum(k > 2010 * 12 for k in keys),
        ),
        """with x as(select mo,avg(level) b from t where yr<1980 group by mo),
    y as(select yr*12+mo i from t join x using(mo) where yr>=1980 and level>b+100),
    z as(select i,i-row_number() over(order by i) k from y),s as(select k,count(*) n from z group by k)
    select sum(n),count(*),max(n),sum(n>=2),(select count(*) from y where i>24120) from s""",
        "布雷斯特1950–2019月均相对海平面level（mm），保留所有已报月值，忽略缺日字段gap。用1950–1979各日历月可用均值作固定基线。1980年起严格高于当月基线100 mm以上算超限，缺月断开。报超限月数exceed、极大连续超限段数spells（单月也算）、最长月数longest、至少两月的段数multi、2010年起超限月数recent。能否将超限月数解释为独立风暴次数？讨论基线漂移、月平均效应，设计独立风暴匹配和可推翻归因的结果。",
        "用月数与段数区分持续及独立事件",
        "固定基线叠加长期变化可改变后期超限率",
        "说明月平均对短峰衰减或多事件合并问题",
        "以独立高频海况或气象记录做时间匹配并给出可推翻结果",
    )


def fireball():
    data = json.loads((CACHE / "fire.json").read_bytes())
    d = rows(
        "yr mo light inferred alt speed",
        ((int(t[:4]), int(t[5:7]), float(x), float(y), num(a), num(v)) for t, x, y, *_, a, v in data["data"]),
    )
    x = [math.log(r.light) for r in d]
    y = [math.log(r.inferred) for r in d]
    b = sum((i - avg(x)) * (j - avg(y)) for i, j in zip(x, y)) / sum((i - avg(x)) ** 2 for i in x)
    a = math.exp(avg(y) - b * avg(x))
    e = [abs(a * r.light**b / r.inferred - 1) for r in d]
    task(
        "bol",
        d,
        "yr light inferred",
        dict(scale=a, exponent=b, mae=avg(e), maximum=max(e), over=sum(v > 0.05 for v in e)),
        """with x as (select *,log(light) p,log(inferred) q from t),
    y as(select avg(q) m,avg(p) n,(avg(p*q)-avg(p)*avg(q))/(avg(p*p)-avg(p)*avg(p)) b from x),
    z as(select exp(m-n*b) a,b from y), w as(select a,b,abs(a*power(light,b)/inferred-1) v from t,z)
    select max(a),max(b),avg(v),max(v),sum(v>.05) from w""",
        "火流星目录中light是总光学辐射能（10¹⁰ J），inferred是估算入射能（千吨当量）。在表单位下自然对数空间带截距最小二乘拟合inferred=scale×light^exponent，报scale与exponent，原尺度绝对相对误差|拟合/目录−1|的均值mae、最大maximum及严格>5%事件数over。若均差≤1%能否用来重现目录？是否验证了物理转换定律？说明估算依赖、舍入和损失函数差异，并设计独立观测验证与推翻条件。",
        "按平均误差门槛判断且不忽略最差样本",
        "说明目录估算可能源于同一光学量造成循环验证",
        "说明舍入或精度影响及对数最小二乘与原尺度指标不同",
        "有独立入射能参照、比较方案及否决标准",
    )
    a = [r for r in d if r.yr < 2007]
    b = [r for r in d if r.yr >= 2007]
    task(
        "bol",
        d,
        "yr mo light alt speed",
        dict(
            before=avg(r.speed is not None for r in a),
            after=avg(r.speed is not None for r in b),
            bright=avg(r.speed is not None for r in d if r.light >= 10),
            faint=avg(r.speed is not None for r in d if r.light < 10),
            joint=sum(bool(r.alt and r.speed) for r in d),
            share=avg(r.light >= 10 for r in d if r.alt and r.speed),
        ),
        """select avg(case when yr<2007 then speed is not null end),avg(case when yr>=2007 then speed is not null end),
    avg(case when light>=10 then speed is not null end),avg(case when light<10 then speed is not null end),
    sum(alt is not null and speed is not null),avg(case when alt is not null and speed is not null then light>=10 end) from t""",
        "火流星目录1995–2019，speed速度(km/s)及alt峰值亮度高度(km)空白为未报。light为总光辐射能（10¹⁰ J）。分别报2007年前、从2007年起的速度报告率before、after；另在全期按light≥10、<10报速度报告率bright、faint。两测量均有的行数joint及其中light≥10比例share。两种分组下组间率差绝对值都≤0.1才准直接用齐全子集。解释为何边际差可能混杂、选择能如何扭曲速度分布，设计独立补测及否决代表性的证据。",
        "按两个分组差分别判断及综合准入",
        "说明时期与亮度构成如何混杂并提出可比处理",
        "说明测量成功与物性相关如何选择速度样本",
        "独立补测覆盖缺失或同类对象、参照和拒绝条件",
    )
    a = [r for r in d if r.speed and r.alt]

    def diff(g):
        return avg(r.alt for r in g if r.speed >= 20) - avg(r.alt for r in g if r.speed < 20)

    p = diff([r for r in a if r.light < 10])
    q = diff([r for r in a if r.light >= 10])
    task(
        "bol",
        a,
        "light alt speed",
        dict(fast=sum(r.speed >= 20 for r in a), pooled=diff(a), faint=p, bright=q, equal=(p + q) / 2),
        """with x as(select *,speed>=20 k from t),
    z as(select light>=10 j,avg(case when k then alt end)-avg(case when not k then alt end) v from x group by j)
    select sum(k),avg(case when k then alt end)-avg(case when not k then alt end),(select v from z where j=0),(select v from z where j=1),(select avg(v) from z) from x""",
        "火流星齐报子集。speed速度≥20 km/s为快组，alt为峰值亮度高度km，light为总光辐射能（10¹⁰ J）。报快组数fast，快减慢的alt均值差pooled，light<10和≥10层内差faint、bright及两层差等权均值equal。两个层内均高出3 km以上才支持稳定的高度差。解释大气烧蚀机制，说明按光能分层为什么可能引入偏差；设计独立观测区分速度效应与物性或入射角影响并给出否决条件。",
        "比较两个层内差及合并结果，按门槛判断",
        "指出速度影响加热烧蚀和发光高度的具体机制",
        "解释光能可能受速度和其他物性共同影响而引入选择",
        "独立高度速度观测结合物性或角度控制与可推翻结果",
    )
    x = groups(d, attrgetter("yr"), attrgetter("light"))
    s = {y: sum(v) for y, v in x.items()}
    y = max(s, key=s.get)
    task(
        "bol",
        d,
        "mo yr light",
        dict(
            peak=y,
            share=s[y] / sum(s.values()),
            single=max(x[y]) / s[y],
            countRatio=sum(len(x[k]) for k in range(2010, 2020)) / sum(len(x[k]) for k in range(1995, 2005)),
            energyRatio=sum(s[k] for k in range(2010, 2020)) / sum(s[k] for k in range(1995, 2005)),
            trim=(sum(s[k] for k in range(2010, 2020)) - max(max(x[k]) for k in range(2010, 2020)))
            / (sum(s[k] for k in range(1995, 2005)) - max(max(x[k]) for k in range(1995, 2005))),
        ),
        """with x as(select yr,sum(light) a,max(light) b from t group by yr),
    z as(select yr>=2010 j,count(*) n,sum(light) v,sum(light)-max(light) w from t where yr>=2010 or yr<2005 group by j)
    select yr,a/(select sum(a) from x),b/a,1.0*q.n/p.n,q.v/p.v,q.w/p.w from x,z p,z q where p.j=0 and q.j=1 order by a desc,yr limit 1""",
        "火流星目录1995–2019每事件光辐射能light（10¹⁰ J）。找年合计最大年peak（同值取早）、该年占全期份额share及该年最大事件占当年份额single。另比较2010–2019相对1995–2004的事件数比countRatio和总光能比energyRatio，两段各仅删除一个段内最大事件后重算总光能比trim。若要宣称典型年度活动增强，三比值同向是否充分？区分频度与尾部贡献，讨论探测暴露变化，设计跨仪器检验及否决条件。",
        "比较计数与两种能量比的实际方向并限制典型年推断",
        "结合两种集中度说明尾部如何改变总量",
        "说明探测阈值或覆盖变化如何影响时期比较",
        "跨仪器匹配有效暴露与典型年指标，提出否决条件",
    )


if __name__ == "__main__":
    main()
