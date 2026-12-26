#!/usr/bin/env python3
"""Build the natural science prospective set, checking each projection independently in SQLite."""

import argparse
import csv
import hashlib
import io
import json
import math
import sqlite3
import subprocess
from collections import Counter, defaultdict, namedtuple
from itertools import combinations, pairwise
from math import exp, log10, pi, radians, sin, sqrt
from operator import attrgetter
from pathlib import Path
from statistics import fmean as avg
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/prospective/nature"
CACHE = OUT / "cache"

SOURCES, CASES = {}, []
URL = {
    "sol.txt": "https://raw.githubusercontent.com/MobleyLab/FreeSolv/master/database.txt",
    "cmb.txt": "https://irsa.ipac.caltech.edu/data/Planck/release_3/ancillary-data/cosmoparams/COM_PowerSpect_CMB-TT-full_R3.01.txt",
    "mean.txt": "https://www.metoffice.gov.uk/hadobs/hadcet/data/meantemp_daily_totals.txt",
    "mintemp.txt": "https://www.metoffice.gov.uk/hadobs/hadcet/data/mintemp_daily_totals.txt",
    "maxtemp.txt": "https://www.metoffice.gov.uk/hadobs/hadcet/data/maxtemp_daily_totals.txt",
    "gey.csv": "https://vincentarelbundock.github.io/Rdatasets/csv/MASS/geyser.csv",
    "rock.csv": "https://vincentarelbundock.github.io/Rdatasets/csv/datasets/rock.csv",
    "sparc.zip": "https://astroweb.cwru.edu/SPARC/Rotmod_LTG.zip",
    "sparc.txt": "https://astroweb.cwru.edu/SPARC/SPARC_Lelli2016c.mrt",
    "Au.yml": "https://raw.githubusercontent.com/polyanskiy/refractiveindex.info-database/master/database/data/main/Au/nk/Johnson.yml",
    "Ag.yml": "https://raw.githubusercontent.com/polyanskiy/refractiveindex.info-database/master/database/data/main/Ag/nk/Johnson.yml",
    "Cu.yml": "https://raw.githubusercontent.com/polyanskiy/refractiveindex.info-database/master/database/data/main/Cu/nk/Johnson.yml",
    "cmb_te.txt": "https://irsa.ipac.caltech.edu/data/Planck/release_3/ancillary-data/cosmoparams/COM_PowerSpect_CMB-TE-full_R3.01.txt",
    "cmb_ee.txt": "https://irsa.ipac.caltech.edu/data/Planck/release_3/ancillary-data/cosmoparams/COM_PowerSpect_CMB-EE-full_R3.01.txt",
    "cmb_fit.txt": "https://irsa.ipac.caltech.edu/data/Planck/release_3/ancillary-data/cosmoparams/COM_PowerSpect_CMB-base-plikHM-TTTEEE-lowl-lowE-lensing-minimum-theory_R3.01.txt",
    "bottle.csv": "https://cchdo.ucsd.edu/data/38355/320620140320_hy1.csv",
}
HASH = {
    "sol.txt": "2d13f095713bc39b85f85dd7b4e5483fbb12fc694bf253bb1d92a4c4d484f260",
    "cmb.txt": "ccf3113604020536f6f13ccf51680a7316ad0f32da558eee7f625e613bdd5522",
    "mean.txt": "db3f0ffeb503b7c2b82dff1d9a0b83ab97072668e2eb46eec52182c8057ac8d7",
    "mintemp.txt": "09d80c67e4380c3f417c8dcdfda56b5d7c5ec89be161265bff0555db088b528d",
    "maxtemp.txt": "632492de7d3c54d90c8140a1a58cce09c8670589d7141c09415e7025f8cbbee5",
    "gey.csv": "691381248e0418ccbfc23cc5093e71220313ddb7ffb70e817e27a6dfb900fbcc",
    "rock.csv": "6dfbd52bc247177469e716fdc8395e43f0f776f5c08f88ad275d3993f25da2fd",
    "sparc.zip": "0a80cc90714828cc28b7dd57923576714d209f2490328c087c4a4ad607faf588",
    "sparc.txt": "5aa0501f6b0d881fa579030e315e7b5b6ef561a5bd3a07472f9929c7e5728243",
    "Au.yml": "9f4bdab6bd49f7c6a1c48b5fb5482c7448caf4b6de39594a34ecd66dcf592774",
    "Ag.yml": "8c79d5e2529e4d3a51e1502b42f2e96e63b3cb49e1036c66b86eb9dbdd0c65a5",
    "Cu.yml": "265ef243207866361daff0544b5d11fe7142bb2ec79681913546d4334f81a009",
    "cmb_te.txt": "8b2c97d8865ebfdfb2b23c3e6883a39820734b804ba6e353533657b3a2f71425",
    "cmb_ee.txt": "c865c56fe215e17e45eeed1069ddcd7d13365735f439fd63cc9c9325db97d67f",
    "cmb_fit.txt": "50eecd4422e22026070bdacf9fa8a7e7ef3badf4fa50fffea040df669715cf51",
    "bottle.csv": "1f19b044118ce2a28adf26620ae5d0c24dc4bdf5ba5c2191d9adb9fbc81949a6",
}
FULL = {
    "mean.txt": "e29dbbc7041d2cee692461ca63fc8f96b593f13ea1de8b5864879e2b32f9c518",
    "mintemp.txt": "fb3c898c2280a8bd819c3e54c8f03a7f131ccc788d67a093c2ecf6db329d6729",
    "maxtemp.txt": "8c689f401287621c7e31f40d11fadea61f3a5f765ffbb760021fd1db041818b1",
}


def extract(name, blob):
    if name in ("mintemp.txt", "maxtemp.txt", "mean.txt"):
        return b"".join(line + b"\n" for line in blob.splitlines() if b"1901-" <= line < b"2021-")
    return blob


def lines(f):
    return (CACHE / f).read_text(encoding="utf-8").splitlines()


def source(
    key,
    subject,
    name,
    creator,
    page,
    changes,
    files,
    license,
    terms,
):
    SOURCES[key] = dict(
        sourceId="prospective-nature-" + key,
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
        for f in ("sqrt", "log10", "exp", "sin", "radians"):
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
        + "只返回一个 JSON 对象，数值键为 "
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
    for generate in (sol, opt, rock, gey, cet, sea, cmb, rot):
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
        sum(len(c["expected"]) for c in CASES),
        "metrics",
    )


def sources():
    source(
        "sol",
        "溶液物理化学",
        "FreeSolv 0.52",
        "Mobley and Guthrie et al.",
        "https://github.com/MobleyLab/FreeSolv",
        "Keep energies and uncertainty estimates. Count C,O,N,halogen atoms and flag main reference. No structures or names exported.",
        ["sol.txt"],
        "CC BY 4.0 subject to upstream terms",
        "https://github.com/MobleyLab/FreeSolv/blob/master/LICENSE",
    )
    source(
        "opt",
        "光学",
        "Johnson & Christy noble metal optical constants",
        "Johnson and Christy, 1972 via M. Polyanskiy",
        "https://doi.org/10.1103/PhysRevB.6.4370",
        "Parse room-temperature n,k tables and convert micrometres to nanometres on a common grid.",
        ["Au.yml", "Ag.yml", "Cu.yml"],
        "CC0 1.0 database",
        "https://github.com/polyanskiy/refractiveindex.info-database",
    )
    source(
        "rock",
        "岩石物理",
        "Reservoir rock sections",
        "BP Research, Ronit Katz via R datasets and Rdatasets",
        "https://stat.ethz.ch/R-manual/R-devel/library/datasets/html/rock.html",
        "Number consecutive groups of four sections. Keep duplicate measurements. Pivot sections for voting, compute area/perimeter for rank comparisons.",
        ["rock.csv"],
        "R GPL-2 or GPL-3. No separate rights in original data assumed.",
        "https://www.r-project.org/Licenses/",
    )
    source(
        "gey",
        "地热物理",
        "Old Faithful, August 1985",
        "Azzalini & Bowman (1990) via MASS and Rdatasets",
        "https://stat.ethz.ch/R-manual/R-devel/library/MASS/html/geyser.html",
        "Preserve original ordering and coded values. Align future waiting times by sequence.",
        ["gey.csv"],
        "MASS GPL-2 or GPL-3. No separate rights in original data assumed.",
        "https://cran.r-project.org/package=MASS",
    )
    source(
        "cet",
        "区域气候",
        "HadCET v2.1.1.0",
        "Met Office Hadley Centre, Crown Copyright",
        "https://www.metoffice.gov.uk/hadobs/hadcet/data/download.html",
        "Keep 1901 through 2020 daily lines, LF. Join by date.",
        ["mean.txt", "mintemp.txt", "maxtemp.txt"],
        "Crown copyright, Open Government Licence v3.0. Met Office (2026), CEDA, 18 March 2026.",
        "https://doi.org/10.5285/31819552d6764b58871507bc20f6b198",
    )
    source(
        "sea",
        "海洋化学",
        "P16S 320620140320, 2023-07-15 bottle file",
        "US GO-SHIP, CCHDO, L. Talley, J. H. Swift, M. Warner, R. Feely, A. Dickson et al.",
        "https://cchdo.ucsd.edu/cruise/320620140320",
        "Select valid pressures, bottle flag 2 and WOCE flag 2 for the selected salinity, tracers or carbon system. CTDTMP and CTDPRS have no individual flag.",
        ["bottle.csv"],
        "CCHDO public data, CC0 by default. Cite contributing teams.",
        "https://cchdo.ucsd.edu/submit",
    )
    source(
        "cmb",
        "观测宇宙学",
        "Planck PR3.01 spectra and best fit",
        "ESA / Planck Collaboration, NASA IRSA",
        "https://irsa.ipac.caltech.edu/data/Planck/release_3/ancillary-data/cosmoparams/",
        "Join nominal TT, TE, EE spectra and best fit on multipole.",
        ["cmb.txt", "cmb_ee.txt", "cmb_te.txt", "cmb_fit.txt"],
        "Public release for research. No separate licence assumed.",
        "https://irsa.ipac.caltech.edu/onlinehelp/planck/planck/overview.html",
    )
    source(
        "rot",
        "星系动力学",
        "SPARC LTG mass models and galaxy sample",
        "Lelli, McGaugh and Schombert (2016)",
        "https://astroweb.cwru.edu/SPARC/",
        "Match rotation curve files to galaxy catalog by name. Require Q<=2, inclination >=30 degrees.",
        ["sparc.txt", "sparc.zip"],
        "Public research data. Cite the SPARC master paper.",
        "https://astroweb.cwru.edu/SPARC/",
    )


def rms(v):
    return sqrt(avg(x * x for x in v))


def sol():
    def decode(line):
        key, s, _, ex, u, calc, v, ref, *_ = map(str.strip, line.split(";"))
        s = s.replace("Cl", "X").replace("Br", "X")
        return (
            key,
            float(ex),
            float(calc),
            float(u),
            float(v),
            int(ref == "10.1021/ct050097l"),
            s.lower().count("c"),
            s.lower().count("o"),
            s.lower().count("n"),
            sum(s.count(i) for i in "XFI"),
        )

    d = rows("sid obs pred u v main nc no nn nx", map(decode, lines("sol.txt")[3:]))
    base = "中性小分子水合自由能，obs 为实验值，pred 为同一力场计算值，单位 kcal/mol，数值越负表示水合越有利。定义误差 e=pred−obs。"
    a, b = ([r for r in d if r.main == k] for k in (1, 0))
    bias = avg(r.pred - r.obs for r in a)

    def fix(r):
        return r.pred - bias - r.obs

    task(
        "sol",
        d,
        "sid obs pred main no",
        dict(
            offset=bias,
            train_after=rms(map(fix, a)),
            test_before=rms(r.pred - r.obs for r in b),
            test_after=rms(map(fix, b)),
            oxy=avg(fix(r) for r in b if r.no),
            other=avg(fix(r) for r in b if not r.no),
        ),
        """WITH a AS (SELECT pred-obs e,main,no FROM t), b AS(SELECT *,e-(SELECT avg(e) FROM a WHERE main=1) f FROM a)
        SELECT avg(e) filter(where main),sqrt(avg(f*f) filter(where main)),sqrt(avg(e*e) filter(where not main)),sqrt(avg(f*f) filter(where not main)),avg(f) filter(where not main and no>0),avg(f) filter(where not main and no=0) FROM b""",
        base
        + "用来源标记 main=1 的文献组训练，其余文献用于外部验证。训练平均 e 为 offset，从所有 pred 减去它。报修正后的训练集均方根误差 train_after、外部验证集修正前后的均方根误差 test_before、test_after，以及外验中含氧、不含氧分子修正后的平均有符号误差 oxy、other（no 为氧原子数）。只以外验均方根误差决定是否采用这一常数修正，并判断它能否代替局部相互作用的修订。讨论来源差异及可区分两类误差的实验。",
        "按外验前后均方根误差选择是否平移，并区别训练效果。",
        "结合两个氧分组的残余说明平移能否消除组间差。",
        "联系含氧基团的电荷或氢键等作用，指出文献间测量条件或化学构成也能改变偏差。",
        "给出统一条件的配对测量或等价检验，说明何种组间残差会否定统一偏移假设。",
    )

    def w(r):
        return 1 / (r.u**2 + r.v**2)

    def z(r):
        return (r.pred - r.obs) * sqrt(w(r))

    c = [r for r in d if r.u != 0.60]
    task(
        "sol",
        d,
        "sid obs pred u v",
        dict(
            weighted=sum(w(r) * (r.pred - r.obs) for r in d) / sum(map(w, d)),
            neff=sum(map(w, d)) ** 2 / sum(w(r) ** 2 for r in d),
            hit=avg(abs(z(r)) <= 2 for r in d),
            left=len(c),
            subhit=avg(abs(z(r)) <= 2 for r in c),
            scale=rms(map(z, c)),
        ),
        """WITH a AS(SELECT pred-obs e,1.0/(u*u+v*v) w,u FROM t)
        SELECT sum(w*e)/sum(w),sum(w)*sum(w)/sum(w*w),avg(e*e*w<=4),sum(u!=0.60),avg(e*e*w<=4) filter(where u!=0.60),sqrt(avg(w*e*e) filter(where u!=0.60)) FROM a""",
        base
        + "u、v 分别是实验和计算报出的不确定度（同单位），u 中有些取值可能是默认值0.60。暂按独立标准差取 w=1/(u²+v²)，z=e√w。算按 w 加权的平均 e 即 weighted、有效样本量 neff=(Σw)²/Σ(w²)，以及 |z|≤2 的未加权比例 hit。删除全部 u=0.60（仅作敏感性检验），报剩余数 left、同口径比例 subhit 和 z 均方根 scale。若两次比例都至少0.93才采用这套区间。评估权重和默认值的风险，如何区分随机误差低报与力场失配？",
        "对照两个覆盖率作出区间决策，结合标准化误差量级。",
        "解释有效样本量反映精密样本支配，并指出排除固定值可能改变样本构成。",
        "区分模拟的抽样误差和不会随轨迹延长消失的模型误差。",
        "提出重复实验与独立模拟或等效设计，说明何种重复散布与残差关系反驳仅随机误差低报。",
    )
    pairs = [
        (r, s)
        for g in groups(d, lambda r: (r.nc, r.no, r.nn, r.nx)).values()
        for r, s in combinations(g, 2)
        if abs(round(r.obs - s.obs, 6)) >= 1
    ]

    def ok(a, b):
        return (a.obs - b.obs) * (a.pred - b.pred) > 0

    clean = [(r, s) for r, s in pairs if r.main == s.main == 1]
    task(
        "sol",
        d,
        "sid nc no nn nx obs pred main",
        dict(
            pairs=len(pairs),
            match=avg(ok(*p) for p in pairs),
            ties=sum(r.pred == s.pred for r, s in pairs),
            gap=avg(abs((r.obs - s.obs) - (r.pred - s.pred)) for r, s in pairs),
            within=len(clean),
            rep=avg(ok(*p) for p in clean),
        ),
        """WITH a AS (SELECT x.obs-y.obs d,x.pred-y.pred p,x.main*y.main m FROM t x JOIN t y USING(nc,no,nn,nx) WHERE x.sid<y.sid AND round(abs(x.obs-y.obs),6)>=1)
         SELECT count(*),avg(d*p>0),sum(p=0),avg(abs(d-p)),sum(m),avg(d*p>0) filter(where m=1) FROM a""",
        base
        + "nc、no、nn、nx 是碳、氧、氮、总卤素原子数。四数全同且实验值相差至少1的不同分子组成无序对，每对等权。求对数 pairs、两法严格同序的比例 match（预测并列计失败）、预测并列对数 ties、平均 |e₁−e₂| 即 gap。再仅用均属同一指定文献 main=1 的对，报对数 within 及同序率 rep。两种同序率都达0.90才允许用于同组成候选排序。论证结构匹配和统计独立性局限，怎样检验可迁移性？",
        "按两种成功率下结论并用差值误差或并列说明排序与定量准确的区别。",
        "解释原子计数未控制官能团位置、氢键可及性或其他结构差异对水合的影响。",
        "指出分子重复入对导致依赖或大组在成对统计中占优。",
        "提出按骨架或分子整组留出等检验，说明怎样的结果推翻迁移判断。",
    )
    c = [r for r in d if r.no == r.nn == 0]
    g = groups(c, lambda r: r.nc)
    gaps = [
        avg(r.pred - r.obs for r in t if r.nx) - avg(r.pred - r.obs for r in t if not r.nx)
        for t in g.values()
        if min(sum(bool(r.nx) for r in t), sum(not r.nx for r in t)) >= 3
    ]
    task(
        "sol",
        c,
        "sid nc nx obs pred",
        dict(
            raw=avg(r.pred - r.obs for r in c if r.nx) - avg(r.pred - r.obs for r in c if not r.nx),
            strata=len(gaps),
            adjust=avg(gaps),
            positive=sum(x > 0 for x in gaps),
            floor=min((sum(gaps) - x) / (len(gaps) - 1) for x in gaps),
        ),
        """WITH a AS(SELECT nc,nx>0 h,pred-obs e FROM t), b AS(SELECT nc,avg(e) filter(where h)-avg(e) filter(where not h) d FROM a GROUP BY nc HAVING min(sum(h),sum(not h))>=3)
         SELECT (SELECT avg(e) filter(where h)-avg(e) filter(where not h) FROM a),count(*),avg(d),sum(d>0),(sum(d)-max(d))/(count(*)-1) FROM b""",
        base
        + "附件限无氧、无氮分子。nc 为碳数，nx 为卤素数。对比含卤减无卤的平均 e，先报整表差 raw。再按 nc 分层，仅保留两组各至少3行的层，报层数 strata、层内差的等权平均 adjust、差严格为正的层数 positive，每次剔除一个入选层后剩余层平均差的最小值 floor。仅当 floor>0 才把含卤组相对低估水合有利性列为稳健线索。能否定位到卤素参数？讨论分层支持度和有辨别力的对照。",
        "依据逐层剔除后的最小值和误差方向判定线索。",
        "比较分层前后及方向一致性，指出共同支持范围或层权重改变。",
        "说明卤素极化或色散等可能机制及碳数之外的替代解释。",
        "给出相同骨架替换系列或等效对照，并说明何种结果削弱卤素归因。",
    )


def opt():
    def metal(m):
        return [
            (round(float(x) * 1000, 1), float(n), float(k))
            for x, n, k in (s.split() for s in lines(m + ".yml")[13:])
        ]

    a, b, c = map(metal, ["Au", "Ag", "Cu"])
    d = rows(
        "nm na ka ns ks nc kc",
        [(*x, *y[1:], *z[1:]) for x, y, z in zip(a, b, c, strict=True) if x[0] == y[0] == z[0]],
    )
    if len(d) != 49:
        raise ValueError("unmatched wavelengths")
    base = "室温金属的复折射率 n+ik（k 为正），nm 列为真空波长，单位 nm。"
    vis = [r for r in d if 413.3 <= r.nm <= 704.5]

    def R(n, k):
        return ((n - 1) ** 2 + k * k) / ((n + 1) ** 2 + k * k)

    def two(m):
        return [(r.nm, R(getattr(r, "n" + m), getattr(r, "k" + m)) ** 2) for r in vis]

    def flux(v):
        return sum((y - x) * (p + q) / 2 for (x, p), (y, q) in pairwise(v)) / (v[-1][0] - v[0][0])

    ag, au, cu = map(two, "sac")
    task(
        "opt",
        d,
        "nm na ka ns ks nc kc",
        dict(
            gold=flux(au),
            silver=flux(ag),
            copper=flux(cu),
            worst=min(q for _, q in ag),
            naive=avg(q for _, q in au),
            wrong=flux([(x, sqrt(q)) for x, q in au]) ** 2,
        ),
        """WITH a AS (SELECT nm,1-4*na/((na+1)*(na+1)+ka*ka) g,1-4*ns/((ns+1)*(ns+1)+ks*ks) s,1-4*nc/((nc+1)*(nc+1)+kc*kc) c FROM t WHERE nm between 413.3 and 704.5),
         b AS (SELECT *, (coalesce(lead(nm) over(order by nm),nm)-coalesce(lag(nm) over(order by nm),nm))/2.0 w FROM a)
         SELECT sum(g*g*w)/sum(w),sum(s*s*w)/sum(w),sum(c*c*w)/sum(w),min(s*s),avg(g*g),power(sum(g*w)/sum(w),2) FROM b""",
        base
        + "后缀 a、s、c 分别为金、银、铜。空气正入射，光束依次由两个相同的半无限平面镜反射，不计镜间干涉。单次能量反射率 R=((n−1)²+k²)/((n+1)²+k²)。仅在413.3至704.5范围，光源等波长间隔内能量相同，用相邻网格点梯形积分除以波长跨度，算两次反射后能量保留率 gold、silver、copper。报银的网格最差保留率 worst，金的逐点双反射率算术均值 naive，以及金用同一梯形积分法所得单次反射率均值的平方 wrong。优先选择带平均保留率最高者。解释两种平均近似的偏差，并给出实镜验收设计。",
        "据三种带平均值选材，结合银最差点讨论平均性能与保底的区别。",
        "说明网格间距不等如何影响简单平均，结合金的数据判断方向。",
        "解释同一波长连续反射需先平方，先平均后平方漏掉谱内方差。",
        "提出实镜同光谱双反射或等效校验并指出粗糙度、表面层等导致何种结果会改变排序。",
    )

    def root(m, index):
        h = [
            (
                r.nm,
                getattr(r, "n" + m) ** 2 - getattr(r, "k" + m) ** 2,
                2 * getattr(r, "n" + m) * getattr(r, "k" + m),
            )
            for r in d
            if r.nm >= 330
        ]
        (x, u, p), (y, v, q) = next(
            (left, right) for left, right in pairwise(h) if left[1] >= -2 * index**2 > right[1]
        )
        t = (-2 * index**2 - u) / (v - u)
        return x + t * (y - x), p + t * (q - p)

    g1, g2, s1, s2 = (root(m, index) for m in "as" for index in (1.33, 1.50))
    task(
        "opt",
        d,
        "nm na ka ns ks",
        dict(
            au=g1[0],
            ag=s1[0],
            au_slope=(g2[0] - g1[0]) / 0.17,
            ag_slope=(s2[0] - s1[0]) / 0.17,
            au_loss=g1[1],
            ag_loss=s1[1],
        ),
        """WITH a AS(SELECT nm,1 g,na n,ka k FROM t UNION ALL SELECT nm,0,ns,ks FROM t),
         b AS(SELECT nm,g,n*n-k*k r,2*n*k i FROM a WHERE nm>=330),
         c AS(SELECT *,lead(r) over win v,lead(nm) over win x,lead(i) over win j FROM b WINDOW win AS(partition by g order by nm)),
         u(h) AS(values(1.33),(1.5)), z AS(SELECT *,(-2*h*h-r)/(v-r) q FROM c,u WHERE r>=-2*h*h AND v< -2*h*h),
         f AS(SELECT g,h,nm+(x-nm)*q w,i+(j-i)*q loss FROM z)
         SELECT max(w) filter(where g and h=1.33),max(w) filter(where not g and h=1.33),
         sum(iif(h=1.5,w,-w)) filter(where g)/0.17,sum(iif(h=1.5,w,-w)) filter(where not g)/0.17,
         max(loss) filter(where g and h=1.33),max(loss) filter(where not g and h=1.33) FROM f""",
        base
        + "后缀 a、s 为金和银。用小球准静态条件 Re ε=−2h² 估计介质折射率 h 下共振位置，ε=(n+ik)²。在波长≥330的表内点依次寻找实部首次向下穿越，先在节点算 ε，再分别把其实部和虚部对波长分段线性插值。报 h=1.33 的金银位置 au、ag 和该位置 Im ε 即 au_loss、ag_loss。再用 h=1.50 与1.33的波长差（高减低）除以0.17得 au_slope、ag_slope（nm/折射率单位）。若只看波长对介质折射率的灵敏度选哪种？解释谱移并比较耗散，能否据此断定哪种分辨极限更好，如何实测？",
        "按两种斜率选材并结合损耗值讨论取舍。",
        "说明介质改变极化响应或共振条件为何发生谱移。",
        "指出损耗和线宽的联系及仅凭虚部和斜率无法确定分辨极限的原因。",
        "在受控粒径与介质变化下测峰移和线宽或重复噪声等，指出何种结果推翻按斜率选材。",
    )

    def film(m):
        return [(r.nm, r.nm / (4 * pi * getattr(r, "k" + m))) for r in d if 400 <= r.nm <= 1400]

    f, h = map(film, "ac")
    x, p = max(f, key=lambda r: r[1])
    y, q = max(h, key=lambda r: r[1])
    task(
        "opt",
        d,
        "nm ka kc",
        dict(
            au_nm=x,
            cu_nm=y,
            au_min=p * math.log(100),
            cu_min=q * math.log(100),
            au_fail=sum(exp(-80 / v) > 0.01 for _, v in f),
            cu_fail=sum(exp(-80 / v) > 0.01 for _, v in h),
        ),
        """WITH a AS (SELECT nm, nm/(4*3.141592653589793*ka) a,nm/(4*3.141592653589793*kc) c FROM t WHERE nm between 400 and 1400)
         SELECT (SELECT nm FROM a order by a desc limit 1),(SELECT nm FROM a order by c desc limit 1),max(a)*4.605170185988092,max(c)*4.605170185988092,sum(exp(-80/a)>.01),sum(exp(-80/c)>.01) FROM a""",
        base
        + "ka、kc 为金、铜消光系数。比较两种均匀薄膜，仅要求400至1400内每个已测波长点的膜内前向波强度在穿过厚度 d 后至多为刚进入时的0.01。场振幅按 exp(−2πkd/λ) 衰减，d 与 λ 均用 nm。求各自约束最紧的波长 au_nm、cu_nm 和连续最小厚度 au_min、cu_min（nm），再算 d=80 时超限网格点数 au_fail、cu_fail。给定80 nm 上限选材，解释限制波长的成因。能否据此担保整段实测透射率？说明如何验证。",
        "区分场振幅与强度的衰减，结合最薄需求和超限数选择。",
        "从 k/λ 的色散说明限制波长并非必在最长波长端。",
        "指出离散网格空隙以及界面反射、干涉或薄膜结构等实物偏差。",
        "提出覆盖限制波长及间隙的实膜光谱测量，明确何种实测结果否定担保。",
    )

    def wave(n, k):
        eps = complex(n, k) ** 2
        mode = (eps / (eps + 1)) ** 0.5
        return mode.real / (4 * pi * mode.imag), mode.real

    modes = [(r.nm, *wave(r.ns, r.ks), *wave(r.nc, r.kc)) for r in d if 400 <= r.nm <= 1000]

    def best(i):
        return max((m[i], m[0]) for m in modes if m[i + 1] >= 1.04)

    p, x = best(1)
    q, y = best(3)
    task(
        "opt",
        d,
        "nm ns ks nc kc",
        dict(
            ag_n=sum(m[2] >= 1.04 for m in modes),
            cu_n=sum(m[4] >= 1.04 for m in modes),
            ag_nm=x,
            cu_nm=y,
            ag_cycles=p,
            cu_cycles=q,
        ),
        """WITH a AS(SELECT nm,1 g,ns n,ks k FROM t UNION ALL SELECT nm,0,nc,kc FROM t),
         b AS(SELECT *,1+n*n-k*k u,2*n*k v FROM a WHERE nm between 400 and 1000),
         c AS(SELECT *,1-u/(u*u+v*v) x,v/(u*u+v*v) y FROM b),
         f AS(SELECT *,sqrt(x*x+y*y)+x s FROM c),
         z AS(SELECT *,s/(4*3.141592653589793*y) kappa FROM f WHERE s>=2*1.04*1.04)
         SELECT sum(g),sum(not g),(SELECT nm FROM z WHERE g ORDER BY kappa desc limit 1),(SELECT nm FROM z WHERE not g ORDER BY kappa desc limit 1),max(kappa) filter(where g),max(kappa) filter(where not g) FROM z""",
        base
        + "银（后缀 s）、铜（后缀 c）与空气平界面上，取 ε=(n+ik)²、复有效折射率 z=√(ε/(1+ε))，取实部虚部均正的根。表面波沿 x 以 exp(i2πzx/λ) 传播。仅考虑400至1000的实测点，并要求 Re z≥1.04。报达标点数 ag_n、cu_n，各金属中强度衰减至1/e前传播的相位周期数（可非整数）最大值 ag_cycles、cu_cycles 及对应波长 ag_nm、cu_nm。若目标是约束下最多周期，应选哪个方案？解释约束的物理意义、真实传播偏差及证伪实验。",
        "按合格点内最佳周期数和波长给出材料及工作点。",
        "说明强度相对于振幅的衰减及周期数如何受复有效折射率两部分影响。",
        "解释实部阈值与空气光线或场约束的关系，指出理想界面外的损失。",
        "提出独立测相位波长与传播衰减的对照，说明什么结果改变选择。",
    )


def rock():
    d = rows(
        "slice core area peri shape perm",
        [
            (int(i), (int(i) - 1) // 4 + 1, int(a), float(p), float(s), float(k))
            for i, a, p, s, k in list(csv.reader(lines("rock.csv")))[1:]
        ],
    )
    g = groups(d, attrgetter("core"))
    if any(len(set(x.perm for x in v)) != 1 for v in g.values()):
        raise ValueError("core assignment")
    base = "每根岩心 core 有4张截面（slice 为图号），perm 是整根岩心渗透率，单位 mD。area 为256×256图像的孔隙像素数，peri 为孔隙周长（像素长度）。"

    def predict(r, whole):
        options = [s for s in d if s.slice != r.slice and (not whole or s.core != r.core)]
        return min(
            options,
            key=lambda s: (
                ((r.area - s.area) / 10000) ** 2 + ((r.peri - s.peri) / 4000) ** 2,
                s.slice,
            ),
        )

    row = [predict(r, False) for r in d]
    core = [predict(r, True) for r in d]

    def errors(p):
        return [abs(log10(x.perm / y.perm)) for x, y in zip(d, p, strict=True)]

    e, f = map(errors, (row, core))
    task(
        "rock",
        d,
        "slice core area peri perm",
        dict(
            shared=sum(x.core == y.core for x, y in zip(d, row, strict=True)),
            row_mae=avg(e),
            core_mae=avg(f),
            row_large=sum(x > 1 for x in e),
            core_large=sum(x > 1 for x in f),
            copies=sum(x.area == y.area and x.peri == y.peri for x, y in zip(d, core, strict=True)),
        ),
        """WITH a as (SELECT x.slice i,y.slice j,x.core=y.core s,power((x.area-y.area)/10000.,2)+power((x.peri-y.peri)/4000.,2) d,abs(log10(x.perm)-log10(y.perm)) e FROM t x JOIN t y ON x.slice!=y.slice),
         b as (SELECT *,row_number() over(partition by i order by d,j) r,row_number() over(partition by i order by s,d,j) c FROM a)
         SELECT sum(s) filter(where r=1),avg(e) filter(where r=1),avg(e) filter(where c=1),sum(e>1) filter(where r=1),sum(e>1) filter(where c=1),sum(d=0) filter(where c=1) FROM b""",
        base
        + "逐图预测 perm。按 (Δarea/10000)²+(Δperi/4000)² 最小找一张图，平局取图号小者，直接用其 perm。方案一只排除自身，方案二排除同根所有图。求方案一邻居同根的查询数 shared、两方案 |log10(预测/实测)| 的逐图均值 row_mae、core_mae 及严格大于1的图数 row_large、core_large，另报方案二最近距离为零的查询数 copies。新岩心应用要求上述平均绝对对数误差≤0.35，应以哪种验证决策？如何解释并核实零距离？",
        "按留整根验证的平均误差判断达标，比较两个方案及大误差尾部。",
        "由同根邻居和共享标签说明逐图留出为何不能验证新岩心。",
        "辨明零距离可能源于记录重复或相同摘要无法反映三维连通性，不能单凭此判定造假。",
        "提出原图与样本谱系核查和独立岩心复测等对照，说明推翻泛化判断的结果。",
    )
    proxies = {
        k: (avg(r.area / 65536 for r in v), avg(r.area / r.peri for r in v), log10(v[0].perm))
        for k, v in g.items()
    }

    def loo(i):
        out = []
        for k, row in proxies.items():
            points = [(p[i], p[2]) for j, p in proxies.items() if j != k]
            x, y = zip(*points)
            meanx, meany = avg(x), avg(y)
            beta = sum((u - meanx) * (v - meany) for u, v in points) / sum(
                (u - meanx) ** 2 for u in x
            )
            out.append(abs(meany + beta * (row[i] - meanx) - row[2]))
        return out

    a, b = map(loo, (0, 1))
    task(
        "rock",
        d,
        "core area peri perm",
        dict(
            phi_rmse=rms(a),
            radius_rmse=rms(b),
            wins=sum(u < v for u, v in zip(b, a)),
            worst=max(b),
            sample=list(g)[b.index(max(b))],
        ),
        """WITH a as (SELECT core,avg(area)/65536 p,avg(1.*area/peri) r,log10(max(perm)) y FROM t GROUP BY core),
         b AS(SELECT *,p x,1 m FROM a UNION ALL SELECT *,r,0 FROM a),
         c AS(SELECT u.core,u.m,abs(u.y-avg(v.y)-(u.x-avg(v.x))*(avg(v.x*v.y)-avg(v.x)*avg(v.y))/(avg(v.x*v.x)-avg(v.x)*avg(v.x))) e
         FROM b u JOIN b v ON u.m=v.m and u.core!=v.core GROUP BY u.core,u.m),
         d AS(SELECT core,max(e) filter(where m) p,max(e) filter(where not m) r FROM c group by core)
         SELECT sqrt(avg(p*p)),sqrt(avg(r*r)),sum(r<p),max(r),(SELECT core FROM d ORDER BY r DESC limit 1) FROM d""",
        "每根岩心 core 有4张截面，perm 是整根渗透率（mD）。area 为256×256图像的孔隙像素数，peri 为总孔隙周长（像素长度）。"
        "每根先分别取4个 area/65536 和4个 area/peri 的均值作为面孔隙率及长度代理。两者各做一个带截距的一元最小二乘，响应为 log10(perm)，每次留一整根、其余岩心等权重拟合。求两种留一预测的对数均方根误差 phi_rmse、radius_rmse，长度代理绝对误差严格更小的根数 wins，长度模型最大绝对误差 worst 及对应 core 编号 sample。按均方根误差选模型，解释为何一个代理可能更好却仍会失效，如何验证。",
        "依据留一误差和逐根胜场选择，并讨论最大偏离。",
        "指出面积周长比含孔隙特征尺度信息，解释其与流动阻力的关系。",
        "说明二维尺度或孔率未能刻画连通性、孔喉瓶颈或方向性。",
        "提出三维或受控岩心渗流验证，说明什么结果会否定优选代理的优势。",
    )

    def ratio(r):
        return r.area / r.peri

    def flag(r):
        return ratio(r) >= 3.2

    votes = {k: sum(map(flag, v)) for k, v in g.items()}
    hit = [k for k, v in g.items() if v[0].perm >= 500]

    def confusion(cut):
        return sum(votes[k] >= cut for k in hit), sum(
            v >= cut for k, v in votes.items() if k not in hit
        )

    tp, fp = confusion(1)
    tq, fq = confusion(3)
    wide = rows(
        "core perm a1 p1 a2 p2 a3 p3 a4 p4",
        [(k, v[0].perm, *(x for r in v for x in (r.area, r.peri))) for k, v in g.items()],
    )
    task(
        "rock",
        wide,
        "core perm a1 p1 a2 p2 a3 p3 a4 p4",
        dict(
            high=len(hit),
            discord=sum(0 < v < 4 for v in votes.values()),
            one_tp=tp,
            one_fp=fp,
            three_tp=tq,
            three_fp=fq,
            miss=avg(not (flag(x) or flag(y)) for k in hit for x, y in combinations(g[k], 2)),
        ),
        """WITH a as(SELECT core,(5*a1>=16*p1)+(5*a2>=16*p2)+(5*a3>=16*p3)+(5*a4>=16*p4) v,perm>=500 h FROM t)
        SELECT sum(h),sum(v between 1 and 3),sum(v>=1 and h),sum(v>=1 and not h),sum(v>=3 and h),sum(v>=3 and not h),avg((4-v)*(3-v)/12.) filter(where h) FROM a""",
        "每行一根岩心 core，perm 是渗透率（mD）。a1 到 a4 和 p1 到 p4 分别为四张截面图上孔隙面积（像素数）与周长（像素长度），同编号配对。对 perm≥500 的高渗岩心作预筛，单图 a/p≥3.2 算阳性。报高渗根数 high、同根内出现两类图的根数 discord。任一张阳性即入选，报真阳性与假阳性根数 one_tp、one_fp。至少3张才入选，报 three_tp、three_fp。从高渗岩心中等概率抽一根，再从四图中均匀无放回抽两图，任一阳性即入选，求精确漏判概率 miss。漏一根代价为误收一根的4倍，比较两种四图策略。讨论截面代表性、选片偏差和验证。",
        "结合高渗总数及两组混淆计数比较4比1损失并选择。",
        "用同根判定分歧或两图漏判率说明截面间非均一对筛选的影响。",
        "指出同根截面相关或取片倾向大孔带导致风险评估失真。",
        "提出独立岩心上随机或分层取片及实测验证，说明何种加权损失结果改变选择。",
    )
    per = {k: [ratio(r) for r in v] for k, v in g.items()}
    pairs = [(i, j) if g[i][0].perm > g[j][0].perm else (j, i) for i, j in combinations(g, 2)]
    clear = [(i, j) for i, j in pairs if min(per[i]) > max(per[j])]
    inversions = [(i, j) for i, j in pairs if max(per[i]) < min(per[j])]
    sections = rows("core length perm", [(r.core, ratio(r), r.perm) for r in d])
    task(
        "rock",
        sections,
        "core length perm",
        dict(
            total=len(pairs),
            ordered=sum(avg(per[i]) > avg(per[j]) for i, j in pairs),
            safe=len(clear),
            reverse=len(inversions),
            unresolved=len(pairs) - len(clear) - len(inversions),
            capture=len(clear) / (len(clear) + len(inversions)),
        ),
        """WITH a AS(SELECT core,max(perm) p,avg(length) m,min(length) l,max(length) u FROM t GROUP BY core),
         b AS(SELECT x.m>y.m o,x.l>y.u s,x.u<y.l r FROM a x JOIN a y ON x.p>y.p)
         SELECT count(*),sum(o),sum(s),sum(r),sum(not(s or r)),sum(s)*1./sum(s or r) FROM b""",
        "每根岩心 core 有4张截面，perm 为整根渗透率（mD）。用逐图孔隙面积与周长之比 length（像素长度）推断渗透率高低。"
        "枚举不同岩心且 perm 不等的无序对 total。比较两根的4图平均指标，报与 perm 严格同序对数 ordered。更保守地，只有两根各自指标的闭区间（最小至最大）不相交才排序，整段较大者判高。报保守判对数 safe、判反数 reverse、放弃数 unresolved、已判中的正确比例 capture。要求至少判断一半、已判正确率至少0.90，是否采用保守法？对比均值法，解释区间的局限并设计外验。",
        "同时检查覆盖和正确率门槛，与均值法在全体对上的表现做区别。",
        "解释孔喉尺度代理在异质或连通性不一时为何会错序。",
        "指出四张图的极差不是总体保证，或对共享岩心不能当独立重复。",
        "提出增加位置或方向的盲取片并独立测试渗透率等检验，说明何种结果改变决策。",
    )


def gey():
    d = rows(
        "seq wait dur",
        [(int(i), int(w), float(a)) for i, w, a in list(csv.reader(lines("gey.csv")))[1:]],
    )
    a = rows("seq wait dur future", [(r.seq, r.wait, r.dur, s.wait) for r, s in pairwise(d)])
    base = "老忠实间歇泉1985年8月连续喷发，seq 为时间序号，dur 为本次持续时间，wait 是上次到本次的等待时长，单位均为分钟。部分夜间定性时长编码成2、3或4。"
    future = "future 为下一行的 wait，附件末次没有下一行的记录已预先剔除。"

    def gap(data, field):
        return avg(getattr(r, field) for r in data if r.dur >= 3) - avg(
            getattr(r, field) for r in data if r.dur < 3
        )

    tr = [r for r in a if r.seq < 200]
    va = [r for r in a if r.seq >= 200]
    model = {k: avg(v) for k, v in groups(tr, lambda r: r.dur >= 3, attrgetter("future")).items()}
    y = avg(r.future for r in tr)
    task(
        "gey",
        a,
        "seq wait dur future",
        dict(
            before=gap(a, "wait"),
            after=gap(a, "future"),
            short=model[False],
            long=model[True],
            baseline=avg(abs(r.future - y) for r in va),
            split_mae=avg(abs(r.future - model[r.dur >= 3]) for r in va),
        ),
        """WITH a AS(SELECT *,dur>=3 h,avg(future) filter(where seq<200) over(partition by dur>=3) p,avg(future) filter(where seq<200) over() z FROM t)
         SELECT avg(wait) filter(where h)-avg(wait) filter(where not h),avg(future) filter(where h)-avg(future) filter(where not h),
         min(p) filter(where not h),min(p) filter(where h),avg(abs(future-z)) filter(where seq>=200),avg(abs(future-p)) filter(where seq>=200) FROM a""",
        base
        + future
        + "dur≥3 为长，其余为短。分别报全表 wait、future 的长组均值减短组均值 before、after。只用 seq<200 的记录估计短、长两组 future 均值 short、long。用它们逐次预测 seq≥200 的 future，报该段平均绝对误差 split_mae。同报以训练期全部 future 均值作常数预测的 baseline。应在哪个时间方向用持续时间做预报，分组是否改善？解释可能的储层恢复机制和前后关系，讨论混杂与可推翻机制的观测。",
        "结合时间定义、两方向差值及留后误差选择预报规则。",
        "解释较长喷发消耗较多热水或热量、再充填可能更久等机制。",
        "解释前一等待与后续恢复时间角色不同，考虑交替发生或共同储层状态等替代解释。",
        "给出连续独立监测储层状态或喷出量等检验，并说明何种结果反驳所述机制。",
    )

    def exact(r):
        return r.dur in (2, 3, 4)

    coded, other = ([r for r in a if exact(r) == k] for k in (1, 0))
    task(
        "gey",
        a,
        "seq dur future",
        dict(
            suspect=len(coded),
            all_gap=gap(a, "future"),
            subset_gap=gap(other, "future"),
            flag_gap=gap(coded, "future"),
            lag_pairs=sum(exact(x) and exact(y) for x, y in pairwise(a)),
            null_pairs=len(coded) * (len(coded) - 1) / len(a),
        ),
        """WITH a AS(SELECT *,dur in (2,3,4) m,dur>=3 h FROM t), b AS (SELECT *,lead(m) over(order by seq) n FROM a)
         SELECT sum(m),avg(future) filter(where h)-avg(future) filter(where not h),avg(future) filter(where h and not m)-avg(future) filter(where not h and not m),
         avg(future) filter(where h and m)-avg(future) filter(where not h and m),sum(m*n),1.0*sum(m)*(sum(m)-1)/count(*) FROM b""",
        "1985年8月老忠实间歇泉按 seq 顺序连续观测，dur 是本次喷发时长，future 是到下次喷发的等待时间，均为分钟，已去掉缺后续的末次。部分夜间时长把短中长写作2、3、4。标记 dur 恰为2、3或4的记录，报标记数 suspect、相邻两行都被标记的重叠式相邻对数 lag_pairs 和保持标记总数随机均匀排列时该对数期望 null_pairs（不首尾相接）。以 dur≥3 为长，余为短，算 future 的长减短均值差，分别对全体 all_gap、未标记 subset_gap、标记组 flag_gap。能否把这些可疑编码当作随机散落的误差？长短差是否完全由编码驱动？设计区分时段效应和观测误差的测试。",
        "比较相邻计数与随机基线，判断标记聚集性。",
        "对比剔除前后和标记组效应，判断是否必须由编码造成长短差。",
        "区分真实整分时长与编码，并说明昼夜补给或观测方式为何可能混杂。",
        "提出昼夜自动记录与人工分档并行等对照，并说明何种结果区分两种解释。",
    )
    seq = rows(
        "seq dur prev following", [(y.seq, y.dur, x.dur, z.dur) for x, y, z in zip(d, d[1:], d[2:])]
    )

    def conditional(high, remove):
        t = [
            r
            for r in seq
            if r.dur >= 3
            and (r.prev >= 3) == high
            and (not remove or 3 not in (r.dur, r.prev, r.following))
        ]
        return len(t), avg(r.following < 3 for r in t)

    n, p = conditional(False, False)
    m, q = conditional(True, False)
    task(
        "gey",
        seq,
        "seq prev dur following",
        dict(
            sl=n,
            ll=m,
            p_sl=p,
            p_ll=q,
            diff=p - q,
            clean=conditional(False, True)[1] - conditional(True, True)[1],
        ),
        """WITH a AS(SELECT prev<3 s,following<3 f,prev!=3 and dur!=3 and following!=3 k FROM t WHERE dur>=3),
         b AS (SELECT sum(s) u,sum(not s) v,avg(f) filter(where s) p,avg(f) filter(where not s) q,avg(f) filter(where s and k)-avg(f) filter(where not s and k) d FROM a)
         SELECT u,v,p,q,p-q,d FROM b""",
        "1985年8月间歇泉每行是一段相邻三次喷发，seq 为中间序号，prev、dur、following 分别为前次、本次、下次的时长（分钟）。部分夜间时长按2、3、4编码。以3分钟及以上为长 L，其余为短 S。只取本次为长的行，报前两次状态（前次、本次）为 SL、LL 的行数 sl、ll，以及两组下一次短喷发率 p_sl、p_ll。报 diff=p_sl−p_ll。再去掉任一时长恰为3的整行，重算该差 clean。若两差同号且绝对值均超过0.15，则将二阶记忆列为待测假说。是否入选？解释可能的跨次记忆机制。这是否证明地下存在两个储腔？设计检验。",
        "用原始和删边界两差检验阈值及方向，决定是否入选。",
        "解释储热或补水状态跨次残留如何改变下一次短喷发概率。",
        "指出时间窗重叠、离散化丢失持续时间信息或隐状态足以产生记忆，不能确定储腔数。",
        "提出独立时段比较控制连续时长后前次状态增益或等效检验，说明什么结果削弱记忆假说。",
    )

    def forecast(width):
        result = []
        history = defaultdict(list)
        for r in a:
            same = history[r.dur >= 3]
            if r.seq >= 200:
                result.append((r, abs(r.future - avg(same[-12:])) <= width))
            same.append(r.future)
        return result

    t = forecast(8)
    misses = [r.seq for r, hit in t if not hit]
    streaks = groups(enumerate(misses), lambda p: p[1] - p[0])
    task(
        "gey",
        d,
        "seq wait dur",
        dict(
            coverage=avg(hit for _, hit in t),
            short_hit=avg(hit for r, hit in t if r.dur < 3),
            long_hit=avg(hit for r, hit in t if r.dur >= 3),
            runs=len(streaks),
            longest=max(map(len, streaks.values())),
            persistent=avg(abs(r.future - r.wait) <= 8 for r in va),
        ),
        """WITH aligned AS (SELECT *,lead(wait) over(order by seq) future FROM t),
         a AS (SELECT *,dur<3 s,avg(future) over(partition by dur<3 order by seq rows between 12 preceding and 1 preceding) p FROM aligned),
         b AS(SELECT *,abs(future-p)<=8 h FROM a WHERE seq>=200 and future is not null),
         c AS(SELECT seq-row_number() over(order by seq) k FROM b WHERE not h),
         d AS(SELECT count(*) n FROM c GROUP BY k)
         SELECT avg(h),avg(h) filter(where s),avg(h) filter(where not s),(SELECT count(*) FROM d),(SELECT max(n) FROM d),avg(abs(future-wait)<=8) FROM b""",
        base
        + "定义本次的 future 为按 seq 排序后下一行的 wait，末行仅用于提供 wait，不作为预测起点。只能在下一次喷发预计时刻的前后各8分钟开机（含端点）。按 dur<3 为短、其余为长。逐次使用本次之前最近12次同组喷发的 future 均值为窗口中心（等待分钟数），含评价期已经发生的历史。假定有独立计时器连续提供 wait、dur，限时开机仅影响另一台仪器。只在 seq≥200 逐次评价，报总体命中率 coverage、短长组各自命中率 short_hit、long_hit，按 seq 连续漏测的极大段数 runs（单次也算）、最长漏测段长度 longest。再以当次 wait 为预测中心，报同一评价段总体命中率 persistent。只有分组法总体优于后者、两组分别至少0.80且最长连漏≤2才批准限时采集。判断并解释预报差异及采样偏差，如何验证？",
        "逐项核对总体相对增益、分组保障及连续漏测限制并决策。",
        "以喷发后补给或交替状态等物理机制解释两种时钟差异。",
        "说明不同状态漏测率或连续漏测如何扭曲仅靠窗口得到的喷发统计。",
        "提出连续记录为参照的独立时段回放或等效方案，说明改变限时决策的条件。",
    )


def cet():
    def series(name):
        return {line.split()[0]: float(line.split()[1]) for line in lines(name + ".txt")}

    t, low, high = map(series, ("mean", "mintemp", "maxtemp"))
    if not (list(t) == list(low) == list(high) and len(t) == 43830):
        raise ValueError("incomplete dates")
    d = rows(
        "dayid yr mo dy tm lo hi",
        [(i, *map(int, key.split("-")), t[key], low[key], high[key]) for i, key in enumerate(t, 1)],
    )
    base = "英格兰中部区域温度（°C），yr、mo、dy 为年月日，lo、hi 分别为日最低、最高温。"
    summer = [r for r in d if 6 <= r.mo <= 8 and (r.yr <= 1930 or r.yr >= 1991)]
    s = sorted(r.hi for r in summer if r.yr <= 1930)
    threshold = s[math.ceil(0.9 * len(s)) - 1]

    def spells(data):
        hit = [r.dayid for r in data if r.hi > threshold]
        run = groups(enumerate(hit), lambda x: x[1] - x[0])
        return (
            len(hit),
            sum(len(v) >= 3 for v in run.values()),
            sum(len(v) for v in run.values() if len(v) >= 3),
        )

    a, b, c = spells([r for r in summer if r.yr <= 1930])
    u, v, w = spells([r for r in summer if r.yr >= 1991])
    task(
        "cet",
        summer,
        "dayid yr mo dy hi",
        dict(
            cut=threshold,
            early_hot=a,
            late_hot=u,
            early_events=b,
            late_events=v,
            early_share=c / a,
            late_share=w / u,
        ),
        """WITH a AS (SELECT hi FROM t WHERE yr<=1930 ORDER BY hi LIMIT 1 OFFSET (SELECT (9*count(*)+9)/10-1 FROM t WHERE yr<=1930)),
         b AS (SELECT yr>=1991 z, dayid-row_number() over(order by dayid) g FROM t WHERE hi>(SELECT hi FROM a)),
         c AS(SELECT z,count(*) n FROM b GROUP BY z,g)
         SELECT (SELECT hi FROM a),sum(n) filter(where not z),sum(n) filter(where z),sum(n>=3) filter(where not z),sum(n>=3) filter(where z),1.*sum(iif(n>=3,n,0)) filter(where not z)/sum(n) filter(where not z),1.*sum(iif(n>=3,n,0)) filter(where z)/sum(n) filter(where z) FROM c""",
        "英格兰中部日最高气温 hi（°C），仅含1901–1930与1991–2020各年6–8月，yr、mo、dy 为年月日，dayid 为连续自然日号。以前期全部 hi 排序后第 ⌈0.9N⌉ 小（从1数）作 cut。严格高于 cut 为热日，连续至少3个自然日为一次事件（极大段，不跨夏季）。报两期热日数 early_hot、late_hot，事件数 early_events、late_events，落在事件内的热日占本期热日的比例 early_share、late_share。若后期比例更高，是否足以证明天气尺度持续性增强？解释潜在成因。判断是否应加强连续观测，并设计保持热日边际频率的反证检验。",
        "结合两期热日、事件及事件日占比决策连续观测需求。",
        "说明持续高压或地表反馈等可导致热日成串的物理机制。",
        "指出即使无时间依赖，固定阈值下热日变多也可能增加成串比例。",
        "给出保留边际热日数的置换或等效对照，说明何种结果削弱持续性增强解释。",
    )

    def mix(data):
        hot = [r for r in data if r.hi >= 25]
        return (
            len(hot) / len(data),
            avg(r.lo >= 15 for r in hot),
            avg(r.hi >= 25 and r.lo >= 15 for r in data),
        )

    a, b, c = mix([r for r in summer if r.yr <= 1930])
    x, y, z = mix([r for r in summer if r.yr >= 1991])
    task(
        "cet",
        summer,
        "yr mo dy lo hi",
        dict(early=c, late=z, p0=b, p1=y, freq=(x - a) * (y + b) / 2, cond=(y - b) * (x + a) / 2),
        """WITH a AS(SELECT yr>=1991 g,avg(hi>=25) f,avg(lo>=15) filter(where hi>=25) p,avg(lo>=15 and hi>=25) s FROM t GROUP BY g)
         SELECT a.s,b.s,a.p,b.p,(b.f-a.f)*(b.p+a.p)/2,(b.p-a.p)*(a.f+b.f)/2 FROM a JOIN a b ON a.g=0 AND b.g=1""",
        base
        + "附件为前期1901–1930和后期1991–2020各年6–8月。高温日 hi≥25，暖最低温日 lo≥15。按日等权，算同日双达标占两期各自全部天数的比例 early、late，记各期高温日占比 f、在高温日中同日 lo 达标的条件比例 p，报前后两期的 p0、p1。将复合率变化拆为 freq=(f1−f0)(p1+p0)/2 和 cond=(p1−p0)(f1+f0)/2。选绝对贡献大者为优先解释对象。能否据此主张日间加热导致随后夜间保温增强？给出时间对齐和物理控制方案。",
        "比较两个贡献的方向和量级，确定优先对象，联系总体差。",
        "说明同日极值不能保证最低温发生在最高温之后。",
        "解释云量、湿度、平流或热储存等对两个极值的共同影响。",
        "设计对齐午后与次夜且控制天气背景的检验，说明何种结果否定保温增强解释。",
    )
    winter = [r for r in d if r.mo in (12, 1, 2) and 1961 <= r.yr + (r.mo == 12) <= 2020]
    seasons = groups(winter, lambda r: r.yr + (r.mo == 12))

    def freeze(lo, hi):
        seasons_in = [v for k, v in seasons.items() if lo <= k <= hi]
        f = [sum(r.lo < 0 for r in v) for v in seasons_in]
        m = [sum(r.lo < 0 < r.hi for r in v) for v in seasons_in]
        return avg(f), avg(m), sum(m) / sum(f)

    a, b, c = freeze(1961, 1990)
    x, y, z = freeze(1991, 2020)
    task(
        "cet",
        winter,
        "dayid yr mo dy lo hi",
        dict(frost0=a, frost1=x, cross0=b, cross1=y, frac0=c, frac1=z),
        """WITH a AS(SELECT yr+(mo=12) w,sum(lo<0) f,sum(lo<0 and hi>0) c FROM t GROUP BY w)
         SELECT avg(f) filter(where w<=1990),avg(f) filter(where w>=1991),avg(c) filter(where w<=1990),avg(c) filter(where w>=1991),
         1.*sum(c) filter(where w<=1990)/sum(f) filter(where w<=1990),1.*sum(c) filter(where w>=1991)/sum(f) filter(where w>=1991) FROM a""",
        base
        + "表含完整冬季，dayid 为连续自然日号。上年12月与当年1、2月合为以当年命名的冬季，保留闰日。仅比较1961–1990和1991–2020冬季。霜日为 lo<0，跨零日为 lo<0 且 hi>0。报各期平均每冬霜日数 frost0、frost1，平均每冬跨零日数 cross0、cross1，及各期跨零日总数除以霜日总数 frac0、frac1。以每冬跨零日数为准，哪期更需关注地表冻融？为何比率可能误导？如何实测检验这种空气温度代理？",
        "依据每冬跨零天数选择时期，区分条件概率与绝对频次。",
        "结合霜日分母变化说明升温如何改变整日冰冻、跨零与无霜三者构成。",
        "说明土壤热惯性、含水量、积雪或日内多次过零等使极值计数偏离实际冻融。",
        "提出地表或浅层连续温湿度及相变对照等验证，并说明否定代理有效性的观测。",
    )
    buckets = groups(d, lambda r: (r.yr, r.mo))

    def degrees(period):
        full = coarse = 0
        for (yr, mo), v in buckets.items():
            if yr in period:
                full += sum(max(0, 15.5 - r.tm) for r in v)
                coarse += len(v) * max(0, 15.5 - avg(r.tm for r in v))
        return full / len(period), coarse / len(period)

    a, b = degrees(range(1901, 1931))
    x, y = degrees(range(1991, 2021))
    task(
        "cet",
        d,
        "yr mo dy tm",
        dict(
            d0=a,
            d1=x,
            m0=b,
            m1=y,
            loss0=(a - b) / a,
            loss1=(x - y) / x,
            distortion=(y - b) - (x - a),
        ),
        """WITH a AS(SELECT yr>=1991 p,yr,mo,sum(max(0,15.5-tm)) d,max(0,15.5*count(*)-sum(tm)) m FROM t WHERE yr<=1930 or yr>=1991 GROUP BY yr,mo),
         b AS(SELECT p,sum(d)/30 d,sum(m)/30 m FROM a GROUP BY p)
         SELECT a.d,b.d,a.m,b.m,1-a.m/a.d,1-b.m/b.d,b.m-a.m-b.d+a.d FROM b a JOIN b ON a.p=0 and b.p=1""",
        "英格兰中部区域日均温 tm（°C），yr、mo、dy 为年月日。只比较1901–1930和1991–2020。逐日累加 max(15.5−tm,0)，求两期年均采暖度日 d0、d1（°C·日）。再先按每个年月取 tm 均值再套同式并乘实际月天数，求两期年均 m0、m1。报各期损失率 loss0、loss1=(对应 d−m)/d，以及变化量扭曲 distortion=(m1−m0)−(d1−d0)。只有两期损失率都≤0.03且 |distortion|≤10 才采用月法。解释偏差方向及哪类月份影响大，提出验证此气温代理能否代表真实热负荷的方法。",
        "依据两项损失率和变化偏差判定月法适用性。",
        "说明阈值截断的凸性或冷热抵消使月均法不高于逐日法。",
        "指出跨越阈值的月份贡献偏差，并解释度日与真实热负荷间的物理差别。",
        "提出匹配建筑、使用情况等的实测热量对照及使代理失效的观察。",
    )
    by_year = groups(d, attrgetter("yr"))

    def trend(k, yr0, yr1):
        t = [(yr, avg(getattr(r, k) for r in v)) for yr, v in by_year.items() if yr0 <= yr <= yr1]
        center = (yr0 + yr1) / 2
        return 10 * sum((yr - center) * v for yr, v in t) / sum((yr - center) ** 2 for yr, v in t)

    def amp(i, j):
        return trend("hi", i, j) - trend("lo", i, j)

    task(
        "cet",
        d,
        "yr mo dy tm lo hi",
        dict(
            tmin=trend("lo", 1901, 2020),
            tmax=trend("hi", 1901, 2020),
            daily=trend("tm", 1901, 2020),
            range_all=amp(1901, 2020),
            range_first=amp(1901, 1960),
            range_last=amp(1961, 2020),
        ),
        """WITH a AS(SELECT yr,avg(lo) l,avg(hi) h,avg(tm) m,avg(hi-lo) d FROM t GROUP BY yr),b AS(SELECT *,yr-1960.5 x,yr-iif(yr<1961,1930.5,1990.5) z FROM a)
         SELECT 10*sum(x*l)/sum(x*x),10*sum(x*h)/sum(x*x),10*sum(x*m)/sum(x*x),10*sum(x*d)/sum(x*x),
         10*sum(z*d) filter(where yr<1961)/sum(z*z) filter(where yr<1961),10*sum(z*d) filter(where yr>=1961)/sum(z*z) filter(where yr>=1961) FROM b""",
        base
        + "tm 是已发布日均温，直接用表值。每年含闰日按日平均，再对年份作带截距最小二乘直线，各年等权。求1901–2020年 lo、hi、tm 和日较差 hi−lo 的趋势 tmin、tmax、daily、range_all（°C/十年）。日较差再分1901–1960、1961–2020各拟合一次，报 range_first、range_last。同向且两个分期斜率差的绝对值不超过0.02才把全期日较差趋势用于两段。判断平均升温能否代替昼夜差异信息，讨论站点构成和辐射过程，如何验证？",
        "检查两段方向和斜率差门槛，决定是否通用。",
        "结合温度极值斜率之差与日均温趋势区分整体变暖和日较差变化。",
        "说明云或辐射变化的昼夜作用及站点环境变化的替代解释。",
        "提出固定站网及辐射或云量记录的独立比对等设计，说明辨别两种解释的结果。",
    )


def sea():
    raw = list(
        csv.DictReader(
            [s for s in lines("bottle.csv") if not s.startswith(("#", "BOTTLE"))],
            skipinitialspace=True,
        )
    )[1:-1]

    def bottles(fields, names):
        return rows(
            "station lat p temp " + names,
            [
                (
                    int(r["STNNBR"]),
                    float(r["LATITUDE"]),
                    float(r["CTDPRS"]),
                    float(r["CTDTMP"]),
                    *(float(r[f]) for f in fields.split()),
                )
                for r in raw
                if r["BTLNBR_FLAG_W"] == "2"
                and float(r["CTDPRS"]) >= 0
                and all(r[f + "_FLAG_W"] == "2" for f in fields.split())
            ],
        )

    if len({(r["STNNBR"], r["CASTNO"]) for r in raw}) != len({r["STNNBR"] for r in raw}):
        raise ValueError("station and cast ambiguous")
    base = "2014年南太平洋 P16S 断面，同站 station 一次剖面，多行对应不同采水瓶。仅保留相关质控合格记录，p 为压力（dbar）。"
    d = bottles("CTDSAL SALNTY", "ctd salt")

    def residual(r):
        return round(r.ctd - r.salt, 5)

    a, b = ([r for r in d if (r.station <= 45) == part] for part in (True, False))
    trained = groups(a, attrgetter("station"), residual)
    offset = avg(map(avg, trained.values()))

    def good(row):
        return abs(residual(row) - offset) <= 0.002

    task(
        "sea",
        d,
        "station p ctd salt",
        dict(
            offset=offset,
            raw_rms=rms(map(residual, b)),
            new_rms=rms(residual(r) - offset for r in b),
            near=avg(good(r) for r in b if r.p < 500),
            deep=avg(good(r) for r in b if r.p >= 2000),
            failed=sum(
                any(not good(r) for r in v) for v in groups(b, attrgetter("station")).values()
            ),
        ),
        """WITH a AS(SELECT station,p,ctd-salt e FROM t), b AS(SELECT station,avg(e) s FROM a WHERE station<=45 GROUP BY station),c AS(SELECT avg(s) k FROM b),
         f AS(SELECT *,e-k d FROM a,c WHERE station>45)
         SELECT max(k),sqrt(avg(e*e)),sqrt(avg(d*d)),avg(abs(d)<=0.002) filter(where p<500),avg(abs(d)<=0.002) filter(where p>=2000),count(distinct station) filter(where abs(d)>0.002) FROM f""",
        base
        + "ctd 与 salt 分别为剖面仪和瓶样实验室实用盐度（PSS-78，无量纲）。以 station≤45 训练，逐站求 ctd−salt 的瓶均值，再站等权平均为 offset。用 station>45 验证，报逐瓶原始、从 ctd 减 offset 后的差值均方根 raw_rms、new_rms，校正后绝对差≤0.002 的浅层 p<500 与深层 p≥2000 各自瓶占比 near、deep，验证段任何压力有校正后超差的站数 failed。仅当均方根降低且两层达标率均≥0.90才推广。解释浅深差异、沿程漂移与水团变化如何区分。",
        "结合验证均方根和两层合格率判定修正，联系受影响站数。",
        "解释盐度梯度与采水位置、传感器响应不一致等如何引起层间差异。",
        "说明按站号划分时仪器随时间变化和地理水团变化相互混杂。",
        "提出同站重复剖面、标准海水或独立传感器对照，说明何种结果否定沿程漂移。",
    )
    d = bottles("SF6 CFC-12", "sf cfc")
    a = [r for r in d if 1000 <= r.p <= 3000]
    by_station = groups(a, attrgetter("station"))

    def trace(r):
        return r.sf >= 0.10, r.cfc >= 0.05

    both = [r for r in a if all(trace(r))]
    alone = [r for r in a if trace(r) == (True, False)]
    second = [r for r in a if trace(r) == (False, True)]
    task(
        "sea",
        d,
        "station lat p sf cfc",
        dict(
            n=len(a),
            dual=len(both),
            only_sf=len(alone),
            only_cfc=len(second),
            overlap=len(both) / (len(both) + len(alone) + len(second)),
            sites=sum(any(all(trace(r)) for r in v) for v in by_station.values()),
        ),
        """WITH a AS(SELECT station,sf>=0.10 x,cfc>=0.05 y FROM t WHERE p between 1000 and 3000)
         SELECT count(*),sum(x and y),sum(x and not y),sum(y and not x),1.*sum(x and y)/sum(x or y),count(distinct station) filter(where x and y) FROM a""",
        base
        + "lat 是北纬度数（负值为南），sf 为 SF₆（fmol/kg），cfc 为 CFC-12（pmol/kg），保留表中负值。限1000至3000 dbar，定义检出线分别为≥0.10、≥0.05（各自单位）。求瓶数 n、同瓶双检出 dual、仅前者 only_sf、仅后者 only_cfc、双检出数除以至少一项检出数 overlap，以及有双检出的站数 sites。仅当 overlap≥0.8 才允许两种筛选互换。二者能否单独给出唯一通风年龄？讨论入海历史与混合，如何复核不一致？",
        "依据重叠率和单独检出方向决定互换，区分瓶和站。",
        "说明大气输入史、溶解度或入海饱和度差异影响示踪信号。",
        "指出不同年龄水团混合或检出限造成单一浓度非唯一年龄。",
        "提出复样空白及第三示踪剂或等价检验，说明什么结果反驳对不一致的解释。",
    )
    d = bottles("SALNTY TCARBN ALKALI", "salt carbon alk")
    g = groups([r for r in d if r.p <= 100], attrgetter("station"))

    def contrast(fun):
        means = [(v[0].lat, avg(map(fun, v))) for v in g.values()]
        return avg(y for x, y in means if x <= -50) - avg(y for x, y in means if x >= -30)

    task(
        "sea",
        d,
        "station lat p salt carbon alk",
        dict(
            south=sum(v[0].lat <= -50 for v in g.values()),
            north=sum(v[0].lat >= -30 for v in g.values()),
            raw_c=contrast(attrgetter("carbon")),
            norm_c=contrast(lambda r: 35 * r.carbon / r.salt),
            raw_a=contrast(attrgetter("alk")),
            norm_a=contrast(lambda r: 35 * r.alk / r.salt),
        ),
        """WITH a AS(SELECT station,lat<=-50 s,avg(carbon) c,avg(alk) a,avg(carbon*35./salt) nc,avg(alk*35./salt) na FROM t WHERE p<=100 and (lat<=-50 or lat>=-30) GROUP BY station)
         SELECT sum(s),sum(not s),avg(c) filter(where s)-avg(c) filter(where not s),avg(nc) filter(where s)-avg(nc) filter(where not s),avg(a) filter(where s)-avg(a) filter(where not s),avg(na) filter(where s)-avg(na) filter(where not s) FROM a""",
        base
        + "限 p≤100，南组 lat≤−50、北组 lat≥−30（北纬度数）。carbon 为溶解无机碳，alk 为总碱度，均用 μmol/kg，salt 为实用盐度。各变量分别用原值和逐瓶乘35/salt的归一值计算，先站内平均再组内站等权。报两组站数 south、north，以及南减北的碳和碱度差，原值 raw_c、raw_a，归一后 norm_c、norm_a。只有两个归一差绝对值均≤10才接受简单淡水稀释足以解释差异。讨论归一假设、气体交换或水团混合，用何种观测区分？",
        "按两种归一残差判定，比较归一前后的方向或大小。",
        "说明按盐度归一隐含近零溶质淡水端元和近似保守混合等假设。",
        "说明气体交换对无机碳与总碱度作用不同，或不同水团端元如何留下偏差。",
        "给出独立端元、海气分压或水团示踪对照，并说明何种结果推翻选定解释。",
    )
    d = bottles("CTDSAL", "salt")
    g = groups([r for r in d if r.p <= 1500], attrgetter("station"))

    def section(v):
        levels = groups(v, attrgetter("p"))
        u = [
            group[0]._replace(temp=avg(r.temp for r in group))
            for _, group in sorted(levels.items())
        ]
        q = [r for r in u if 100 <= r.p <= 1000]
        if not q or u[0].p > 100 or u[-1].p < 1000:
            return None
        integrated = 0
        for a, b in pairwise(u):
            left, right = max(100, a.p), min(1000, b.p)
            if left >= right:
                continue
            slope = (b.temp - a.temp) / (b.p - a.p)
            integrated += (right - left) * (a.temp + ((left + right) / 2 - a.p) * slope)
        return integrated / 900, avg(r.temp for r in q)

    delta = {k: s[1] - s[0] for k, v in g.items() if (s := section(v))}
    worst = max(delta, key=lambda k: abs(delta[k]))
    task(
        "sea",
        d,
        "station p temp salt",
        dict(
            stations=len(delta),
            bias=avg(delta.values()),
            mae=avg(map(abs, delta.values())),
            above=sum(abs(x) > 0.5 for x in delta.values()),
            worst=worst,
            peak=delta[worst],
        ),
        """WITH levels AS(SELECT station,p,avg(temp) temp FROM t WHERE p<=1500 GROUP BY station,p),
         a AS(SELECT station,p x,temp u,lead(p) over win y,lead(temp) over win v FROM levels WINDOW win AS(partition by station order by p)),
         b AS(SELECT *,max(100,x) l,min(1000,y) r FROM a),
         c AS(SELECT station,avg(u) filter(where x between 100 and 1000) -
         sum((r-l)*(2*u+(l+r-2*x)*(v-u)/(y-x))) filter(where r>l)/1800 e
         FROM b GROUP BY station HAVING min(x)<=100 and max(x)>=1000 and sum(x between 100 and 1000)>0)
         SELECT count(*),avg(e),avg(abs(e)),sum(abs(e)>.5),(SELECT station FROM c ORDER BY abs(e) DESC limit 1),(SELECT e FROM c ORDER BY abs(e) DESC limit 1) FROM c""",
        base
        + "temp 为现场温度（°C），salt 为实用盐度。仅用 p≤1500 的点，同站同压力先将温度算术平均为一个点，各站须覆盖100与1000两边界且闭区间内有点。按 p 排序，温度沿 p 分段线性插值，在100至1000精确积分除以900为参考均温。站误差=区间内实测点温度算术平均−参考均温。报入选站数 stations、站等权误差均值 bias、绝对误差均值 mae、绝对误差>0.5 的站数 above、绝对误差最大站号 worst 和该站有符号误差 peak。若 mae≤0.3 则允许以点均值代替。解释采样与积分局限，并检验温跃层是否主导差异。",
        "结合整体绝对误差与最大站偏差作替代决策，区分有符号抵消。",
        "说明非均匀压力间距如何使密集采样层权重过大。",
        "指出温跃层内线性插值也可能偏离真实剖面，或压力均温不能直接等同热含量。",
        "用高分辨剖面完整积分并回采样等检验，说明怎样的结果反驳温跃层主导。",
    )
    d = bottles("PH_TOT", "ph")
    if any(r["PH_TMP"] != "20" for r in raw if r["PH_TOT_FLAG_W"] == "2"):
        raise ValueError("pH measurement temperature")
    g = groups(d, attrgetter("station"))

    def layer(v, lo, hi):
        ls = [r.ph for r in v if lo <= r.p <= hi]
        if not ls:
            return None
        return avg(ls), -log10(avg(10 ** (-x) for x in ls))

    pairs = [(a, b) for v in g.values() if (a := layer(v, 0, 150)) and (b := layer(v, 2000, 4000))]
    task(
        "sea",
        d,
        "station p temp ph",
        dict(
            pairs=len(pairs),
            direct=avg(b[0] - a[0] for a, b in pairs),
            pooled=avg(b[1] - a[1] for a, b in pairs),
            factor=avg(10 ** (a[1] - b[1]) for a, b in pairs),
            shallow=avg(a[0] - a[1] for a, b in pairs),
            deep=avg(b[0] - b[1] for a, b in pairs),
        ),
        """WITH a AS(SELECT station,p>=2000 z,avg(ph) m,-log10(avg(power(10,-ph))) h FROM t WHERE p between 0 and 150 OR p between 2000 and 4000 GROUP BY station,z)
         SELECT count(*),avg(b.m-a.m),avg(b.h-a.h),avg(power(10,a.h-b.h)),avg(a.m-a.h),avg(b.m-b.h) FROM a JOIN a b ON a.station=b.station WHERE a.z=0 and b.z=1""",
        base
        + "ph 为统一20°C测得的总标度 pH，temp 为现场温度（°C）。取0–150浅层和2000–4000深层都至少一瓶的站。每站每层算 M=平均 ph，H=平均 10^(−ph)，P=−log10(H)。求配对站数 pairs，M、P 各自深减浅差的站均值 direct、pooled，逐站 H深/H浅 的均值 factor，以及浅、深层 M−P 的站均值 shallow、deep。要表达平均氢离子浓度代理应选哪种汇总？能否等同原位垂向梯度或时间酸化趋势？提出验证。",
        "针对浓度均值选择汇总口径，结合深浅差和倍数解释方向。",
        "用对数非线性及层内离散解释两层汇总偏移。",
        "区分恒温测量与原位温压条件，指出断面不能独自证明时间趋势。",
        "提出同站重复原位或碳酸体系校正观测等设计，说明什么结果反驳推断的梯度或趋势。",
    )


def cmb():
    def table(filename):
        return {
            int(float(r[0])): list(map(float, r[1:]))
            for r in (s.split() for s in lines(filename + ".txt")[1:])
        }

    t, e, x, f = map(table, ("cmb", "cmb_ee", "cmb_te", "cmb_fit"))
    d = rows("ell tt low high model", [(i, *v, f[i][0]) for i, v in t.items()])
    base = "Planck 温度自功率谱，ell 为角多极，tt 为观测带功率 Dℓ=ℓ(ℓ+1)Cℓ/(2π)，model 为同批数据参与拟合的理论曲线，单位 μK²。"
    low = [r for r in d if 2 <= r.ell <= 29]

    def z(r):
        return (r.tt - r.model) / (r.high if r.tt < r.model else r.low)

    def s(r):
        return (r.tt - r.model) * 2 / (r.high + r.low)

    def weight(r):
        return (2 * r.ell + 1) / (2 * r.ell * (r.ell + 1))

    task(
        "cmb",
        d,
        "ell tt low high model",
        dict(
            asym=rms(map(z, low)),
            sym=rms(map(s, low)),
            neg=sum(z(r) < -2 for r in low),
            bias=avg(map(z, low)),
            power_ratio=sum(weight(r) * r.tt for r in low) / sum(weight(r) * r.model for r in low),
            excluded=sum(weight(r) * r.tt for r in low[1:])
            / sum(weight(r) * r.model for r in low[1:]),
        ),
        """WITH a AS(SELECT ell,(tt-model)/iif(tt<model,high,low) z,2*(tt-model)/(high+low) s,tt,model,(2.*ell+1)/(ell*(ell+1)) w FROM t WHERE ell<=29)
         SELECT sqrt(avg(z*z)),sqrt(avg(s*s)),sum(z< -2),avg(z),sum(w*tt)/sum(w*model),sum(w*tt) filter(where ell>2)/sum(w*model) filter(where ell>2) FROM a""",
        base
        + "low、high 为向下、向上单侧误差幅度（同单位）。只看2≤ell≤29，计算 z=(tt−model)/朝模型方向的单侧误差，s 则以两误差均值为分母。报两者均方根 asym、sym，z<−2 的点数 neg、平均 z 即 bias。设各多极温度方差贡献正比于 (2ℓ+1)Cℓ，求观测总方差与模型总方差比 power_ratio，再去掉 ℓ=2 重算 excluded。两比值都低于0.9才列为稳健功率不足线索。讨论误差不对称、宇宙方差与后验选择，如何检验异常？",
        "结合有无四极的比值判断是否触发，区分总功率与逐点异常。",
        "结合两种均方根解释方向误差或低多极非对称分布的影响。",
        "指出有限模式的宇宙方差及拟合或事后选区会限制异常显著性。",
        "用包含观测流程和选择规则的模型天空模拟或等价对照，说明何种结果削弱异常解释。",
    )

    def find_peak(a, b, field):
        def box(i):
            return avg(getattr(d[j - 2], field) for j in range(i - 15, i + 16))

        return max(range(a, b + 1), key=box)

    windows = [(150, 300), (450, 630), (710, 900)]
    one, two, three = [find_peak(a, b, "tt") for a, b in windows]
    u, v, w = [find_peak(a, b, "model") for a, b in windows]
    task(
        "cmb",
        d,
        "ell tt model",
        dict(
            first=one,
            second=two,
            third=three,
            spacing=(three - one) / 2,
            curvature=three - 2 * two + one,
            model_curve=w - 2 * v + u,
            drift=max(abs(one - u), abs(two - v), abs(three - w)),
        ),
        """WITH a AS(SELECT ell,avg(tt) over win p,avg(model) over win m FROM t WINDOW win AS(order by ell rows between 15 preceding and 15 following)),
         b AS(SELECT *,case when ell<350 then 1 when ell<650 then 2 else 3 end i FROM a WHERE ell between 150 and 300 or ell between 450 and 630 or ell between 710 and 900),
         c AS(SELECT *,row_number() over(partition by i order by p desc,ell) r,row_number() over(partition by i order by m desc,ell) s FROM b),
         d AS(SELECT i,max(ell) filter(where r=1) x,max(ell) filter(where s=1) y FROM c group by i)
         SELECT min(x),sum(x) filter(where i=2),max(x),(max(x)-min(x))/2.,sum(x*iif(i=2,-2,1)),sum(y*iif(i=2,-2,1)),max(abs(x-y)) FROM d""",
        base
        + "先在全表按 ell 对两条曲线各做居中31点等权滑动平均（左右各15点），再分别在150–300、450–630、710–900中找平滑值最大处（并列取小 ell）。报观测三峰位置 first、second、third、两段峰距平均 spacing、后一段峰距减前一段峰距 curvature，模型同法所得差 model_curve，及三个对应峰位置差绝对值的最大值 drift。|curvature|≤15 才把观测当等间距，drift≤25 才认为峰位与模型相符。两项是否等价？解释振荡过程与估峰偏差，如何验证？",
        "按两个独立门槛给出结论，联系模型自己的峰距差。",
        "指出声学振荡形成准周期峰，投影、相位或重子负载等可破坏严格等距。",
        "说明噪声、峰宽或平滑窗如何使峰值位置相对模板偏移。",
        "提出模板带噪模拟、变窗或独立频段复核，给出否定峰位偏差解释的结果。",
    )
    pol = rows(
        "ell te te_err te_fit ee ee_err ee_fit",
        [(i, x[i][0], x[i][1], f[i][1], e[i][0], e[i][1], f[i][2]) for i in x if i >= 30],
    )
    strong = [r for r in pol if abs(r.te_fit) >= 2 * r.te_err]

    def score(v):
        return avg(r.te_fit * r.te > 0 for r in v)

    def amp(v):
        return sum(r.te_fit * r.te / r.te_err**2 for r in v) / sum(
            (r.te_fit / r.te_err) ** 2 for r in v
        )

    task(
        "cmb",
        pol,
        "ell te te_err te_fit",
        dict(
            raw=score(pol),
            selected=len(strong),
            robust=score(strong),
            amplitude=amp(pol),
            front=amp([r for r in pol if r.ell < 1000]),
            tail=amp([r for r in pol if r.ell >= 1000]),
        ),
        """WITH a AS(SELECT *,te*te_fit>0 h,abs(te_fit)>=2*te_err s,te*te_fit/(te_err*te_err) n,power(te_fit/te_err,2) d FROM t)
         SELECT avg(h),sum(s),avg(h) filter(where s),sum(n)/sum(d),sum(n) filter(where ell<1000)/sum(d) filter(where ell<1000),sum(n) filter(where ell>=1000)/sum(d) filter(where ell>=1000) FROM a""",
        "Planck 温度与E模偏振互功率 Dℓ，ell=30至1996，te、te_err、te_fit 为测量值、误差幅度、含该数据拟合出的理论谱，单位 μK²。报观测与理论严格同号率 raw，限 |te_fit|≥2te_err 的点数 selected 和同号率 robust。用全表以 1/te_err² 加权做过原点最小二乘 te≈A·te_fit，报 amplitude。另对 ell<1000、ell≥1000 各自用该段全部点重拟合，报 front、tail。若 robust≥0.95 且两段 A 各距1不超过0.10，则保留同一标定。负互谱是否反常？讨论筛选与标定局限，设计复核。",
        "按同号率和两段拟合系数判定是否保留标定。",
        "解释温度与偏振的反相关或声学相位差允许负互功率。",
        "区分依据信号强度筛选的同号率与全体表现，或指出模板同源造成乐观。",
        "设计独立测量、交叉频段或含标定扰动模拟，说明何种结果提示标定偏差。",
    )
    tail = [r for r in pol if r.ell >= 1200]

    def power(v):
        return sum(r.ee / r.ee_err**2 for r in v) / sum(1 / r.ee_err**2 for r in v)

    nonneg = [r for r in tail if r.ee >= 0]
    bins = groups(tail, lambda r: (r.ell - 1200) // 40)
    task(
        "cmb",
        pol,
        "ell ee ee_err ee_fit",
        dict(
            negative=sum(r.ee < 0 for r in tail),
            full=power(tail),
            clipped=sum(max(r.ee, 0) / r.ee_err**2 for r in tail)
            / sum(1 / r.ee_err**2 for r in tail),
            dropped=power(nonneg),
            template=sum(r.ee_fit / r.ee_err**2 for r in tail) / sum(1 / r.ee_err**2 for r in tail),
            blocks=sum(power(v) < 0 for v in bins.values()),
        ),
        """WITH a AS(SELECT *,1./(ee_err*ee_err) w FROM t WHERE ell>=1200),
         b AS(SELECT sum(ee*w) n FROM a GROUP BY (ell-1200)/40)
         SELECT sum(ee<0),sum(ee*w)/sum(w),sum(max(0,ee)*w)/sum(w),sum(ee*w) filter(where ee>=0)/sum(w) filter(where ee>=0),sum(ee_fit*w)/sum(w),(SELECT sum(n<0) FROM b) FROM a""",
        "Planck E模偏振自功率 Dℓ，ell 为角多极，ee 是带噪估计，ee_err 是误差幅度，ee_fit 是包含该数据拟合的理论值，单位 μK²。只用1200≤ell≤1996，各均值按1/ee_err²加权。求负测量点数 negative、原样均值 full、负值置零后的均值 clipped、删除负值重新归一后的均值 dropped，以及原样本上的理论均值 template。从1200起每连续40个整数多极为一块，保留末尾不足40点的块，报原值块内加权均值为负的块数 blocks。估计平均功率应如何处理负值？解释物理约束和估计偏差，如何区分噪声与系统误差？",
        "根据原样、截零、删除和理论值比较作出处理选择。",
        "区分非负的真实自功率和带噪或扣噪后可为负的估计量。",
        "解释单边截断或删除会引入选择偏移，分块情况不能单独排除系统误差。",
        "提出独立数据分割、交叉谱或噪声注入检验，说明何种结果反对随机噪声解释。",
    )


def rot():
    catalog = rows(
        "gal inc di lum hi flat err q",
        [
            (
                r[0],
                float(r[5]),
                float(r[6]),
                float(r[7]),
                float(r[13]),
                float(r[15]),
                float(r[16]),
                int(r[17]),
            )
            for r in (x.split() for x in lines("sparc.txt")[98:])
            if int(r[17]) <= 2 and float(r[5]) >= 30
        ],
    )
    with ZipFile(CACHE / "sparc.zip") as z:
        d = rows(
            "gal q flat rad vel err gas disk bul",
            [
                (g.gal, g.q, g.flat, *map(float, r.split()[:6]))
                for g in catalog
                for r in z.read(g.gal + "_rotmod.dat").decode("ascii").splitlines()
                if r and not r.startswith("#")
            ],
        )
    base = "盘星系旋转曲线，gal 为星系，rad 为半径（kpc），vel 为已校正倾角的转速，gas、disk、bul 是气体、盘、核球的模型速度分量（全部速度单位 km/s）。"
    square = "取 B=gas·|gas|+0.5disk²+0.7bul² 为重子模型的速度平方。"

    def bary(r):
        return r.gas * abs(r.gas) + 0.5 * r.disk**2 + 0.7 * r.bul**2

    def split(v):
        return bary(v) / v.rad < 1000

    def gap(v):
        return log10(v.vel**2 / bary(v))

    valid = [r for r in d if bary(r) > 0]
    g = groups(valid, attrgetter("gal"))
    diffs = [
        avg(gap(r) for r in v if split(r)) - avg(gap(r) for r in v if not split(r))
        for v in g.values()
        if any(map(split, v)) and not all(map(split, v))
    ]
    task(
        "rot",
        d,
        "gal rad vel gas disk bul",
        dict(
            used=len(valid),
            weak=avg(gap(r) for r in valid if split(r)),
            strong=avg(gap(r) for r in valid if not split(r)),
            pairs=len(diffs),
            within=avg(diffs),
            positive=avg(x > 0 for x in diffs),
        ),
        """WITH a AS(SELECT *,gas*abs(gas)+.5*disk*disk+.7*bul*bul b FROM t),
         c AS(SELECT gal,b<1000*rad h,log10(vel*vel/b) d FROM a WHERE b>0),
         f AS(SELECT gal,avg(d) filter(where h)-avg(d) filter(where not h) x FROM c GROUP BY gal HAVING min(h)<max(h))
         SELECT count(*),avg(d) filter(where h),avg(d) filter(where not h),(SELECT count(*) FROM f),(SELECT avg(x) FROM f),(SELECT avg(x>0) FROM f) FROM c""",
        base
        + square
        + "仅取 B>0 的行，报 used。重子加速度代理 B/rad<1000 为弱组，余为强组（单位 (km/s)²/kpc）。算两组逐点 log10(vel²/B) 均值 weak、strong。再限两组都有的星系，每个星系先取两组均值差（弱减强），报配对星系数 pairs、差的星系等权平均 within 及差为正的星系比例 positive。仅当 within>0 且 positive≥0.75才排除‘只是不同星系混在一起’作为全部解释。是否足以确定额外引力来源？考虑共用 B 的偏差，如何检验？",
        "结合逐点差异、星系内比较和比例阈值作构成判断。",
        "解释低加速度或外盘可出现更大动力学与可见重子差异，但不能据此唯一锁定引力来源。",
        "指出 B 既用于分组又在分母，误差可产生或强化关联。",
        "提出独立重子质量估计、误差前向模拟或等效对照，说明什么结果削弱物理增强解释。",
    )
    flat = [r for r in catalog if r.flat > 0]

    def mass(r):
        return 0.5 * r.lum + 1.33 * r.hi

    def scaling(v):
        return log10(1e9 * mass(v)) - 4 * log10(v.flat)

    def slope(v):
        x = [log10(r.flat) for r in v]
        y = [log10(1e9 * mass(r)) for r in v]
        return sum((a - avg(x)) * (b - avg(y)) for a, b in zip(x, y)) / sum(
            (a - avg(x)) ** 2 for a in x
        )

    rich, poor = ([v for v in flat if (1.33 * v.hi >= 0.5 * v.lum) == k] for k in (True, False))
    zero = avg(map(scaling, poor))
    task(
        "rot",
        catalog,
        "gal lum hi flat",
        dict(
            valid=len(flat),
            gas_rich=len(rich),
            free=slope(flat),
            anchor=zero,
            bias=avg(scaling(r) - zero for r in rich),
            scatter=rms(scaling(r) - zero for r in rich),
            drop=avg(r.flat == 0 for r in catalog),
        ),
        """WITH a AS(SELECT gal,log10(flat) x,log10(1e9*(0.5*lum+1.33*hi)) y,1.33*hi>=.5*lum g FROM t WHERE flat>0),
         b AS(SELECT *,y-4*x z FROM a), c AS(SELECT avg(z) b0 FROM b WHERE not g)
         SELECT count(*),sum(g),(avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)),max(b0),avg(z-b0) filter(where g),sqrt(avg(power(z-b0,2)) filter(where g)),(SELECT avg(flat=0) FROM t) FROM b,c""",
        "每行一个盘星系，lum 为3.6 μm光度（10⁹太阳光度），hi 为中性氢质量（10⁹太阳质量），flat 为平坦转速（km/s），零表示缺失。报全表剔除零后的星系数 valid 与被剔除比例 drop。余下定义 x=log10(flat)、y=log10[10⁹(0.5lum+1.33hi)]。报 1.33hi≥0.5lum 的富气体数 gas_rich、全部有效样本带截距等权最小二乘 y 对 x 斜率 free。固定斜率4，仅用非富气体组等权拟合截距 anchor。报富气体组 y 减预测的均值 bias 与均方根 scatter（dex）。仅当 |bias|≤0.05 且 scatter≤0.20才转用。讨论质光比和丢样，怎样区分物理偏移与样本选择？",
        "按外组偏差和均方根门槛决策，区分自由斜率和固定斜率外验。",
        "说明恒定恒星质光比对不同气体比例样本的质量推断影响不同。",
        "解释平坦速度缺失可能与曲线形状、质量或覆盖半径相关。",
        "提出独立质量或更深速度测量下的匹配检验，说明什么结果削弱物理偏移解释。",
    )

    def sensitivity(r):
        lo = r.flat * sin(radians(r.inc)) / sin(radians(min(90, r.inc + r.di)))
        hi = r.flat * sin(radians(r.inc)) / sin(radians(r.inc - r.di))
        return (hi - r.flat) / r.flat, (r.flat - lo) / r.flat

    a, b = ([r for r in flat if (r.inc < 50) == k] for k in (True, False))

    def dominates(r):
        return max(sensitivity(r)) > r.err / r.flat

    task(
        "rot",
        flat,
        "gal inc di flat err",
        dict(
            low=len(a),
            high=len(b),
            low_up=avg(sensitivity(r)[0] for r in a),
            low_down=avg(sensitivity(r)[1] for r in a),
            low_share=avg(map(dominates, a)),
            high_share=avg(map(dominates, b)),
            capped=sum(r.inc + r.di > 90 for r in flat),
        ),
        """WITH a AS(SELECT *,sin(radians(inc))/sin(radians(inc-di))-1 u,1-sin(radians(inc))/sin(radians(min(90,inc+di))) d FROM t),
         b AS(SELECT *,max(u,d)*flat>err h FROM a)
         SELECT sum(inc<50),sum(inc>=50),avg(u) filter(where inc<50),avg(d) filter(where inc<50),avg(h) filter(where inc<50),avg(h) filter(where inc>=50),sum(inc+di>90) FROM b""",
        "盘星系平坦转速 flat 及其目录误差幅度 err（km/s）。倾角 inc 及其误差 di 均为度，0°为正面朝向。固定视向分量，改用倾角 i 后速度为 flat·sin(inc)/sin(i)。分别取 i=inc−di 和 i=min(90,inc+di)，计算相对上移 U=(较高速度−flat)/flat、相对下移 D=(flat−较低速度)/flat。低倾角 inc<50，其余为高。报两组数量 low、high，低组 U、D 均值 low_up、low_down，两组 max(U,D)>err/flat 的比例 low_share、high_share，另报全表 inc+di>90 数 capped。按超出比例优先在哪组复测？讨论非对称性和误差重叠，如何验证？",
        "根据两组超出比例确定复测优先级并考虑组大小。",
        "从投影的正弦反演解释低倾角放大及上下不对称。",
        "说明边界裁切或误差相关性，不能默认目录误差与倾角误差独立叠加。",
        "提出独立几何倾角或二维速度场复核，说明何种残差表现推翻优先级。",
    )
    by = groups(d, attrgetter("gal"))
    outer = [sorted(v, key=attrgetter("rad"))[-3:] for v in by.values() if v[0].flat > 0]

    def stable(v):
        return max(r.vel for r in v) - min(r.vel for r in v) <= 0.03 * avg(r.vel for r in v)

    def err(v):
        return avg(r.vel for r in v) / v[0].flat - 1

    selected = [v for v in outer if stable(v)]
    task(
        "rot",
        d,
        "gal rad vel flat q",
        dict(
            target=len(outer),
            kept=len(selected),
            raw=avg(abs(err(v)) for v in outer),
            filtered=avg(abs(err(v)) for v in selected),
            bias=avg(map(err, selected)),
            best=avg(stable(v) for v in outer if v[0].q == 1),
            mid=avg(stable(v) for v in outer if v[0].q == 2),
        ),
        """WITH a AS(SELECT *,row_number() over(partition by gal order by rad desc) j FROM t WHERE flat>0),
         b AS(SELECT gal,q,avg(vel)/max(flat)-1 e,(max(vel)-min(vel))*100<=sum(vel) h FROM a WHERE j<=3 GROUP BY gal)
         SELECT count(*),sum(h),avg(abs(e)),avg(abs(e)) filter(where h),avg(e) filter(where h),avg(h) filter(where q=1),avg(h) filter(where q=2) FROM b""",
        "以每个盘星系 gal 的最大三个不同半径 rad（kpc）处的实测转速 vel 算术平均作为外盘速度，目录平坦转速 flat 在同星系各行重复，速度单位 km/s，q=1、2 分别为高、中观测质量。只用 flat>0 的星系，报星系数 target。若三速度极差≤其均值的0.03则保留，报 kept。以外盘速度/flat−1 为误差，报全部与保留星系各自平均绝对误差 raw、filtered 和保留星系平均有符号误差 bias，以及高、中观测质量各自保留比例 best、mid。星系等权。保留率≥0.60且 filtered≤0.03才采用此筛法。能否对 flat 缺失星系保证同样准确？如何检验？",
        "核对总保留率和误差阈值并比较筛选前后。",
        "解释相邻外点变化小不保证已覆盖渐近平坦区。",
        "结合质量分组或目录可测性说明选择风险，并指出同曲线比较的局限。",
        "用缺失星系更远半径补测或等效独立检验，说明什么结果推翻可迁移性。",
    )
    neg = [r for r in d if r.gas < 0]

    def shift(r):
        return 2 * r.gas**2 / r.vel**2

    inner = [r for r in neg if r.rad <= 2]
    outer = [r for r in neg if r.rad > 2]
    task(
        "rot",
        d,
        "gal rad vel gas disk bul err",
        dict(
            negative=len(neg),
            galaxies=len(set(r.gal for r in neg)),
            invalid=sum(bary(r) <= 0 for r in neg),
            flips=sum(bary(r) < r.vel**2 <= bary(r) + 2 * r.gas**2 for r in neg),
            near=avg(map(shift, inner)),
            far=avg(map(shift, outer)),
            notable=sum(shift(r) > 2 * r.err / r.vel for r in neg),
        ),
        """WITH a AS(SELECT *,0.5*disk*disk+0.7*bul*bul s,gas*gas b,vel*vel y FROM t WHERE gas<0)
         SELECT count(*),count(distinct gal),sum(s<=b),sum(s-b<y and s+b>=y),avg(2.0*b/y) filter(where rad<=2),avg(2.0*b/y) filter(where rad>2),sum(b>vel*err) FROM a""",
        base
        + square
        + "gas 负值按径向力向外记，err 为 vel 的测量误差（km/s）。仅看 gas<0，报点数 negative、不同星系数 galaxies、B≤0 的点数 invalid。有人把 gas·|gas| 都换成 gas² 得 B′，报 B<vel²≤B′ 的点数 flips。算 Δ=(B′−B)/vel² 在 rad≤2 和 rad>2 各自逐点均值 near、far，以及全部负值点中 Δ>2err/vel 的点数 notable。以上不删除 B≤0。若存在翻转或超过一阶误差的点就否决改法。解释有符号项和非正 B 的含义，如何观测验证？",
        "结合翻转、测量误差和径向统计判定能否替换。",
        "解释气体环或中心空洞等分布能在内区产生向外的力，负号并非负质量。",
        "说明非正模型速度平方无法直接开方作圆周速度，需查分量模型而非直接改号。",
        "提出解析气体面密度并独立重建径向力等检验，说明何种观测反驳向外力解释。",
    )


if __name__ == "__main__":
    main()
