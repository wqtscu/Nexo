"""Rebuild industrial science challenges from public measurements. Standard library only."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing
import csv
from datetime import datetime
from hashlib import sha256
from io import StringIO
from itertools import combinations
from decimal import Decimal
import json
from math import isclose, isfinite, sqrt
from pathlib import Path
import sqlite3
import ssl
from statistics import fmean as mean, median, stdev
from tempfile import TemporaryDirectory
from time import sleep
from urllib.request import Request, urlopen

OUT = Path(__file__).resolve().parents[3] / "build/horizon/industry"
CACHE = OUT / "raw"
NIST = "https://www.itl.nist.gov/div898/software/dataplot/"
POWER = "https://data.open-power-system-data.org/household_data/2020-04-15/"
POWER_FILE = "household_data_60min_singleindex.csv"
# Name, credit, column aliases in source order, parsed rows, bytes, SHA-256.
SOURCES = {
    "TAAM": (
        "Wafer thickness maps",
        "Winsom Taam, Oakland University (1998)",
        "z u v wafer",
        5220,
        219974,
        "4f5ae0426bbbcac5f913ac00c6ba2fd5fac07ea11cea75155665d04960f64ea2",
    ),
    "SINHA": (
        "Resistance vs temperature for derivative smoothing",
        "Dipen Sinha, Los Alamos",
        "r t",
        291,
        7793,
        "81299f5f2be6e6259b53511a5c466ed63025836dfa17b8bf2b543a94fef1c8ac",
    ),
    "BOETTING": (
        "Solderability meniscus",
        "Bill Boettinger, June 1995",
        "xr yr xl yl ux uy vx vy",
        40,
        3864,
        "1326e2a9d216b2ba42ce17d0d539e64f1aecc1aa9f68335aa166828456efc4fb",
    ),
    "LINEWID": (
        "Photomask optical imaging reference standards",
        "Carroll Croarkin, NIST e-Handbook mpc371",
        "day level x y",
        18,
        1196,
        "e54a0b4763af35d2f046bd8c453ed15e72e22a5e4203e3c695bb38348eb54c50",
    ),
    "HICHO1": (
        "Ultra low carbon steel yield strength vs magnetic sensing",
        "George Hicho & Stefan Leigh, January 1995",
        "y x",
        22,
        1328,
        "09eb2881dce813d77b23010bd0de893ba9fd772380e8023b557c90c4b147dfc5",
    ),
    "EBERHARD": (
        "Plywood deformation",
        "Keith Eberhardt, NIST",
        "v d wood thick side",
        128,
        6692,
        "a94d54dc73cb5c2f03a75d162aa3af04e645ea394862e5f0f259e95d5e00d3a2",
    ),
    "NATR154": (
        "Capacity of batteries, independent measurements",
        "Mary G. Natrella, Experimental Statistics, NBS Handbook 91 (1963), p. 15-4",
        "a b",
        10,
        1090,
        "e35ffbf25452c4cacd59a035cff88f7b9621c6a204ccd1cd2fca8e582d93db2a",
    ),
    "KIRBY2": (
        "Electron microscope line width standards",
        "NIST Dataplot, KIRBY2",
        "y x",
        151,
        3347,
        "663680af98a99ddce101457b663fbfe9a49c0554ad8a9b6557d3af978b26c33c",
    ),
    "OPSD": (
        "Industrial meters in Household Data, hourly single index",
        "Open Power System Data, version 2020-04-15",
        "",
        38454,
        15654559,
        "15956440b27465686eae2abf5895cbc3dab80f934a891bcb2f4f944428e97d60",
    ),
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
    cert = Path("/etc/ssl/cert.pem")
    if cert.is_file():
        context.load_verify_locations(str(cert))
    for i in range(3):
        try:
            req = Request(url, headers={"User-Agent": "Nexo-research/1.0"})
            with urlopen(req, timeout=45, context=context) as response:
                require(response.url.startswith("https://"), "unsafe redirect")
                return response.read(size + 1)
        except OSError:
            if i == 2:
                raise
            sleep(2**i)


def load(key, offline):
    title, author, fields, count, size, pin = SOURCES[key]
    columns = fields.split()
    if key == "OPSD":
        path = CACHE / POWER_FILE
        info = dict(
            sourceId="opsd-household-20200415",
            sourcePage=POWER,
            url=POWER + POWER_FILE,
            license="Creative Commons Attribution",
            licenseUrl=POWER,
            mapping="Industrial cumulative kWh channels only. Retain UTC time and interpolation flags.",
        )
    else:
        path = CACHE / (key + ".DAT")
        info = dict(
            sourceId="nist-" + key.lower(),
            sourcePage=NIST + "datasets.htm",
            url=NIST + "data/" + path.name,
            license="NIST public information, subject to individual notices",
            licenseUrl="https://www.nist.gov/copyrights-disclaimers",
            headerLines=25,
        )
    if not path.exists() and not offline:
        blob = download(info["url"], size)
        require(len(blob) == size and digest(blob) == pin, "source changed: " + key)
        with TemporaryDirectory(dir=CACHE) as temp:
            part = Path(temp) / path.name
            part.write_bytes(blob)
            part.replace(path)
    require(path.is_file() and path.stat().st_size == size, "missing or incomplete cache: " + key)
    blob = path.read_bytes()
    require(digest(blob) == pin, "cache hash mismatch: " + key)
    if key == "OPSD":
        reader = csv.DictReader(StringIO(blob.decode("utf8")))
        columns = [
            name
            for name in reader.fieldnames
            if name.startswith("DE_KN_industrial") or name in ("utc_timestamp", "interpolated")
        ]
        data = [{k: r[k] for k in columns} for r in reader]
    else:
        lines = blob.decode("ascii").splitlines()[info["headerLines"] :]
        data = []
        for line in lines:
            fields = line.split()
            if not fields:
                continue
            if key == "LINEWID":
                fields[1] = "LMU".index(fields[1]) + 1
            row = dict(zip(columns, map(num, fields), strict=True))
            row["idx"] = len(data) + 1
            data.append(row)
    require(len(data) == count, "unexpected observations: " + key)
    info.update(
        sourceName=title,
        author=author,
        archive=path.name,
        bytes=size,
        sha256=pin,
        sourceColumns=columns,
        rows=count,
    )
    return info, data


def group(data, key):
    groups = defaultdict(list)
    for row in data:
        groups[key(row)].append(row)
    return groups


def check_sql(path, sql, expected):
    # Independent reference path. Read the exact CSV again instead of using Python summaries.
    with closing(sqlite3.connect(":memory:")) as db, path.open(encoding="ascii", newline="") as f:
        db.execute("pragma temp_store=memory")
        db.create_function("sqrt", 1, sqrt)
        reader = csv.reader(f)
        columns = next(reader)
        db.execute("create table x (" + ", ".join('"' + n + '" numeric' for n in columns) + ")")
        db.executemany("insert into x values (" + ",".join("?" * len(columns)) + ")", reader)
        rows = db.execute(sql).fetchall()
    require(len(rows) == 1, path.name + " SQL result count")
    for (name, val), other in zip(expected.items(), rows[0], strict=True):
        require(
            other is not None
            and isfinite(val)
            and (other == val if type(val) is int else isclose(other, val, rel_tol=0, abs_tol=1e-7)),
            f"{path.name} {name}: Python {val} vs SQL {other}",
        )


class Suite:
    def __init__(self, offline):
        self.data = {k: load(k, offline) for k in SOURCES}
        self.cases, self.audit = [], []

    def table(self, source, columns, transform=None, note=""):
        meta, raw = self.data[source]
        ident = f"i{len(self.cases) + 1:02d}"
        self.path = OUT / (ident + ".csv")
        fields = columns.split()
        require(len(set(fields)) == len(fields) and all(n.isalpha() and n.isascii() for n in fields), ident)
        if transform is None:
            rows = ([r[f] for f in fields] for r in raw)
        else:
            require(note, "expected transformation note")
            rows = transform(raw)
        with self.path.open("w", encoding="ascii", newline="") as f:
            writer = csv.writer(f, lineterminator="\n")
            writer.writerow(fields)
            writer.writerows(rows)
        with self.path.open("r", encoding="ascii", newline="") as f:
            reader = csv.reader(f)
            require(next(reader) == fields, "wrong header")
            table = [tuple(map(num, r)) for r in reader]
        require(
            0 < len(table) <= 500000 and all(len(r) == len(fields) and all(map(isfinite, r)) for r in table),
            ident,
        )
        blob = self.path.read_bytes()
        require(len(blob) <= 12 * 1024**2, "oversized " + ident)
        self.audit.append(
            dict(
                id=ident,
                source=meta,
                members=[meta["archive"]],
                columns=fields,
                rows=len(table),
                projection=note or (
                    "Keep source row order. Export columns in the listed order. "
                    "idx is the 1-based source row index when present."
                ),
                bytes=len(blob),
                sha256=digest(blob),
            )
        )
        return table

    def add(self, expected, query, prompt, decision, mechanism, limit, validation):
        meta = self.audit[-1]
        source = meta["source"]
        require(len(self.cases) + 1 == len(self.audit) and 4 <= len(expected) <= 7, meta["id"])
        require(all(k in prompt for k in expected), "missing result label: " + meta["id"])
        check_sql(self.path, query, expected)
        question = (
            "用附件整表计算，不抽样。"
            + prompt
            + "只返回一个 JSON 对象。数值键为 "
            + "、".join(expected)
            + "，字符串键为 diagnosis。"
            "计数及编号填整数，比例用小数，其他数值给原值或至少六位小数，中间不舍入。"
            "diagnosis 用中文结合计算作判断，解释物理或统计机制及证据边界，设计能独立复核的对照与观测并指出会怎样改判。"
        )
        self.cases.append(
            dict(
                id=meta["id"],
                domain="industry",
                sourceId=source["sourceId"],
                url=source["url"],
                sourceName=source["sourceName"],
                csv=self.path.name,
                rows=meta["rows"],
                sha256=meta["sha256"],
                question=question,
                questionSha256=digest(question.encode()),
                expected=expected,
                tolerance={k: 0 if type(v) is int else 1e-5 for k, v in expected.items()},
                rubric=[decision, mechanism, limit, validation + "接受同等判别力的方案。"],
            )
        )

    def finish(self):
        counts = Counter(t["sourceId"] for t in self.cases)
        require(
            len(self.cases) == len(self.audit) == 35
            and len(counts) == len(SOURCES)
            and max(counts.values()) <= 5
            and len(counts) >= 8,
            "incomplete group",
        )
        require(
            all(len({t[k] for t in self.cases}) == 35 for k in ("id", "sha256", "questionSha256")), "duplicate"
        )
        for name, records in [("manifest", self.cases), ("provenance", self.audit)]:
            path = OUT / (name + ".tmp")
            path.write_text(
                json.dumps(records, allow_nan=False, ensure_ascii=False, indent=2) + "\n", encoding="utf8"
            )
            path.replace(OUT / (name + ".json"))
        print(
            len(counts),
            "sources,",
            len(self.cases),
            "cases,",
            sum(t["rows"] for t in self.cases),
            "rows,",
            sum(len(t["expected"]) for t in self.cases),
            "checked numerical targets",
        )


def wafers(c):
    source = "TAAM"
    pre = "晶圆 wafer 各位置实测厚度 z。"
    clean = "凡含零读数的整片均隔离。"
    pairs = c.table(source, "wafer u v z")
    maps = group(pairs, lambda r: r[0])
    good = [r for r in maps.values() if all(q[-1] for q in r)]

    def contrast(data):
        return mean(z for w, u, v, z in data if u * u + v * v >= 0.9) - mean(
            z for w, u, v, z in data if u * u + v * v <= 0.25
        )

    effects = [contrast(r) for r in good]
    c.add(
        dict(
            zero=sum(not r[-1] for r in pairs),
            complete=len(good),
            naive=contrast(pairs),
            radial=mean(effects),
            error=stdev(effects) / sqrt(len(good)),
        ),
        """with a as (select wafer, min(z) low,
          avg(case when u*u+v*v>=.9 then z end)-avg(case when u*u+v*v<=.25 then z end) d from x group by wafer)
          select (select count(*) from x where z=0), count(*),(select avg(d) from a),avg(d),
          sqrt((avg(d*d)-avg(d)*avg(d))/(count(*)-1)) from a where low>0""",
        pre + "位置坐标 u,v。以 u²+v²≥0.9 为外环、≤0.25 为内区。报零读数总行数 zero，"
        "原表含零值的外环均值减内区均值 naive。"
        + clean
        + "报余下片数 complete、各片外减内差值的均值 radial 及片间样本标准差除以片数平方根 error。"
        "评估边缘偏薄的证据和零值处理。",
        "隔离后仍见外环较薄，比较原始与隔离后差值的方向和量级。",
        "零值在同片聚集，疑为整片采集或编码异常，解释其拉动均值的方式。",
        "同片测点有关联，标准误依赖片间独立，表内无法确认缺失机制。",
        "追查失效片记录并复测多片内外环，说明若复测径向差消失或反转如何调整判断。",
    )

    d = c.table(
        source,
        "wafer horiz vert z",
        lambda rows: ((r["wafer"], round(r["u"] * 100), round(r["v"] * 100), r["z"]) for r in rows),
        "Coordinates in hundredths of original units.",
    )
    gaps = []
    for s in group(d, lambda q: q[0]).values():
        grid = {(x, y): z for _, x, y, z in s}
        if 0 not in grid.values():
            gaps.append([z - grid[-x, y] for (x, y), z in grid.items() if x > 0 and (-x, y) in grid])
    c.add(
        dict(
            matches=sum(map(len, gaps)),
            negative=sum(mean(g) < 0 for g in gaps),
            shift=mean(map(mean, gaps)),
            local=mean(abs(x) for g in gaps for x in g),
        ),
        """with p as (select a.wafer,a.z-b.z d from x a join x b on a.wafer=b.wafer and a.vert=b.vert
          and a.horiz=-b.horiz where a.horiz>0 and a.wafer not in(select wafer from x where z=0)),
          m as (select avg(d) k from p group by wafer)
          select (select count(*) from p),sum(k<0),avg(k),(select avg(abs(d))from p) from m""",
        pre
        + clean
        + "在每片内按纵坐标 vert 相同、横坐标 horiz 互为相反数且非零配对，每对只取一次，算正侧减负侧。"
        "报配对总数 matches、片均差为负的片数 negative、各片均差的平均 shift 和所有配对差的绝对值均值 local。"
        "能否归因为固定设备方向的偏置？设计换向检验。",
        "各有效片平均方向一致，区分净差与局部绝对差，不能锁定设备原因。",
        "镜像相减抵消同半径的轴对称项，保留左右非对称分量。",
        "仪器扫描方向和晶圆本身的横向梯度混杂，无换向重复。",
        "同片旋转半周复测并配准，给出差异锁定仪器或随样品翻转时不同归因。",
    )

    d = c.table(
        source,
        "wafer axis z",
        lambda rows: ((r["wafer"], int(r["u"] * r["v"] == 0), r["z"]) for r in rows),
        "axis=1 on either coordinate axis, including origin.",
    )
    spans = []
    for s in group(d, lambda q: q[0]).values():
        full = [z for w, a, z in s]
        if 0 not in full:
            cross = [z for w, a, z in s if a]
            spans.append((s[0][0], max(full) - min(full), max(cross) - min(cross)))
    c.add(
        dict(
            alarms=sum(f > 500 for w, f, a in spans),
            missed=sum(f > 500 >= a for w, f, a in spans),
            loss=mean(f - a for w, f, a in spans),
            worst=max(f - a for w, f, a in spans),
            waferId=max(spans, key=lambda q: q[1] - q[2])[0],
        ),
        """with t as (select wafer,max(z)-min(z) f,
          max(case when axis then z end)-min(case when axis then z end) a from x group by wafer having min(z)>0)
          select sum(f>500),sum(f>500 and a<=500),avg(f-a),max(f-a),
          (select wafer from t order by f-a desc,wafer limit 1) from t""",
        pre + clean + "评估将全图改为仅测两坐标轴上的点 axis=1。片内极差严格超过500才报警。"
        "报全图报警片数 alarms、改法漏报片数 missed、全图减轴线极差的片均值 loss、最大损失 worst 和对应片号 waferId（并列取小）。"
        "若要求本批零漏报，是否可替代全图？如何确认最坏点？",
        "实际有漏报，达不到给定要求，指出极端个例对平均损失的影响。",
        "子集极差不增，偏轴局部极值可能被跳过，按同一阈值不会新增报警。",
        "一次全图极值对噪声敏感，无法确定是真实局部缺陷。",
        "最坏片复测极值及邻域，用独立批次与全图盲比，给出何时允许稀疏筛查。",
    )

    sites = {k: i for i, k in enumerate(sorted({(u, v) for w, u, v, z in pairs}), 1)}
    d = c.table(
        source,
        "wafer site z",
        lambda rows: ((r["wafer"], sites[r["u"], r["v"]], r["z"]) for r in rows),
        "site=1-based spatial location sorted by u then v, common to all wafers.",
    )

    centered = {}
    for w, s in group(d, lambda r: r[0]).items():
        if all(z for _, i, z in s):
            offset = mean(z for _, i, z in s)
            centered[w] = {i: z - offset for _, i, z in s}
    errors = {}
    for w, m in centered.items():
        errors[w] = [v - mean(other[i] for k, other in centered.items() if k != w) for i, v in m.items()]
    c.add(
        dict(
            base=sqrt(mean(z * z for m in centered.values() for z in m.values())),
            held=sqrt(mean(z * z for m in errors.values() for z in m)),
            better=sum(
                sum(z * z for z in errors[w]) < sum(z * z for z in m.values()) for w, m in centered.items()
            ),
            worstId=max(errors, key=lambda w: sum(z * z for z in errors[w])),
        ),
        """with a as (select wafer,site,z-avg(z)over(partition by wafer) d from x
          where wafer not in(select wafer from x where z=0)),
          b as (select wafer,d,d-(sum(d)over(partition by site)-d)/(count(*)over(partition by site)-1) e from a),
          g as (select wafer,avg(d*d) p,avg(e*e) q from b group by wafer)
          select sqrt(avg(p)),sqrt(avg(q)),sum(p>q),(select wafer from g order by q desc,wafer limit 1) from g""",
        pre + clean + "site 为各片共享的测点编号。每片厚度减去本片均值后，目标为预测空间残差。"
        "计算全点零预测的均方根误差 base，以及每次留整片、用其余片同点残差均值预测时的全点均方根误差 held。"
        "报片内均方误差严格下降的片数 better、留片误差最大片号 worstId。判断能否据此免测新片平均厚度。",
        "区分空间残差预测的改善与未知新片绝对厚度的预测。",
        "同点均值学习跨片共有图样，去片均值同时消除了片间整体偏移。",
        "留片避免同片进入模板，目标本身仍使用本片均值，不能证明绝对厚度可预测。",
        "新批次盲测，另测少数锚点估计均值并与全图绝对误差比较，指出何种结果允许减少测点。",
    )


def resistance(c):
    source = "SINHA"
    pre = "电阻 r 随温度 t 升序扫描，沿用表中单位。"
    d = c.table(source, "t r")

    def peak(k):
        return max(((b - a) / (y - x), (x + y) / 2) for (x, a), (y, b) in zip(d, d[k:]))

    fine, wide = peak(1), peak(10)
    c.add(
        dict(fine=fine[0], fineT=fine[1], wide=wide[0], wideT=wide[1], attenuation=1 - wide[0] / fine[0]),
        """with a as (select t,r,lead(r)over w u, lead(t)over w v,lead(r,10)over w p,lead(t,10)over w q
          from x window w as (order by t)),b as(select (u-r)/(v-t) g,(t+v)/2. s,(p-r)/(q-t) h,(t+q)/2. k from a)
          select max(g),(select s from b order by g desc limit 1),max(h),
          (select k from b order by h desc limit 1),1-max(h)/max(g) from b""",
        pre + "求相隔1个采样步和10步的所有割线 Δr/Δt，各自最大斜率 fine、wide 与该段两端温度中点 fineT、wideT，"
        "另报衰减率 attenuation=1−wide/fine。平滑是否足以定位唯一物理临界温度？",
        "比较两种温度位置和峰高差，判断峰位有窗口依赖。",
        "长窗平均局部变化，短窗差分会放大噪声，步长数相同也不保证温宽相同。",
        "单次扫描无独立噪声或热滞后估计，峰形不足以确认临界机制。",
        "加密重复升降温并改变扫速或固定温宽重估，说明峰位收敛或漂移对判读的影响。",
    )

    d = c.table(source, "idx r t")

    def crossing(h):
        j = next(i for i, (_, r, t) in enumerate(d) if r >= h)
        _, a, x = d[j - 1]
        _, b, y = d[j]
        return x + (h - a) * (y - x) / (b - a), y

    lo, hi = crossing(5), crossing(35)
    c.add(
        dict(
            start=lo[0],
            endT=hi[0],
            width=hi[0] - lo[0],
            raw=hi[1] - lo[1],
            relative=(hi[1] - lo[1]) / (hi[0] - lo[0]) - 1,
        ),
        """with a as(select t,r,lag(t)over w u,lag(r)over w v from x window w as(order by idx)),
          b as(select min(case when r>=5 then t end) f,min(case when r>=35 then t end) l,
          min(case when r>=5 and v<5 then u+(5.-v)*(t-u)/(r-v) end) p,
          min(case when r>=35 and v<35 then u+(35.-v)*(t-u)/(r-v) end) q from a)
          select p,q,q-p,l-f,(l-f)/(q-p)-1 from b""",
        pre + "idx 为原顺序。用电阻首次达到5和35的采样点与前点线性插值，报交点温度 start、endT 和间宽 width。"
        "直接取首次达标样点温度得到的宽度 raw 及相对偏差 relative=raw/width−1 各多少？"
        "若与插值宽度相差不超过1%才可省去插值，应如何选？",
        "以相对偏差的绝对值对照1%作选择，交代未插值偏差的方向。",
        "两次首次达标都可能滞后，宽度误差取决于两端滞后之差。",
        "线性插值是假设区间内近似线性，两个阈值是操作定义，无法标定真实转变宽度。",
        "两端加密测量并改变采样相位，以高密度交点作参照，给出误差何时改变选择。",
    )

    d = c.table(
        source,
        "t r",
        lambda rows: ((row["t"], row["r"]) for row in rows if 80 <= row["t"] <= 110),
        "All observations from the 80–110 temperature band.",
    )
    span = d[-1][0] - d[0][0]
    area = sum((b - a) * (u + v) / 2 for (a, u), (b, v) in zip(d, d[1:]))
    c.add(
        dict(
            span=span,
            points=mean(r for _, r in d),
            area=area,
            uniform=area / span,
            difference=mean(r for _, r in d) - area / span,
        ),
        """with a as(select t,r,lag(t)over w u,lag(r)over w v from x window w as(order by t)),
          b as(select max(t)-min(t) s,avg(r) p,sum((r+v)*(t-u)/2.) k from a)
          select s,p,k,k/s,p-k/s from b""",
        pre + "附件覆盖80到110区间内全部实测点。估计在实测端点间按温度均匀抽取时的期望电阻。"
        "报实际温度跨度 span、逐点算术平均 points、对温度梯形积分 area、积分除跨度 uniform 及 points−uniform 为 difference。"
        "讨论能否把它解释为时间平均。",
        "选积分除跨度来估计均匀温度目标，说明逐点均值偏移方向。",
        "不等温距导致逐点平均过度加权密集温区，梯形按温差积分。",
        "缺少时间记录或等速假设，不能由温度均匀直接推得时间均匀。",
        "记录同步时间戳并比较匀速和变速扫描的时间积分均值，交代何时可互换。",
    )

    d = c.table(
        source,
        "t r",
        lambda rows: ((r["t"], r["r"]) for r in rows if r["t"] >= 95),
        "High temperature tail, all t >= 95.",
    )

    def fit(p):
        a, b = map(mean, zip(*p))
        slope = sum((x - a) * (y - b) for x, y in p) / sum((x - a) ** 2 for x, y in p)
        return slope, b - a * slope

    early = fit([(x, y) for x, y in d if x < 105])
    late = fit([(x, y) for x, y in d if x >= 105])
    e = [y - early[0] * x - early[1] for x, y in d if x >= 105]
    c.add(
        dict(
            early=early[0],
            late=late[0],
            offset=mean(e),
            rmse=sqrt(mean(q * q for q in e)),
            peak=max(map(abs, e)),
        ),
        """with b as(select t>=105 band, avg(t) u,avg(r) v,(avg(r*t)-avg(r)*avg(t))/(avg(t*t)-avg(t)*avg(t)) s
          from x group by band),a as(select r-v-s*(t-u) e from x,b where t>=105 and not band)
          select (select s from b where not band),(select s from b where band),avg(e),sqrt(avg(e*e)),max(abs(e)) from a""",
        pre
        + "只用附件的 t≥95 尾段。按 t<105 和 t≥105 分段，分别以带截距最小二乘拟合 r 对 t，报斜率 early、late。"
        "前段直线外推后段，报实测减预测的均值 offset、均方根误差 rmse 和绝对误差最大值 peak。"
        "若每点容差为1，能否直接沿用前段校准？",
        "依最大绝对误差与1比较作决定，指出平均高估或低估方向。",
        "前后斜率的差异会在外推中累积成系统误差，均值与逐点容差不同。",
        "分段趋势不能区分材料曲率与扫描中的仪器漂移。",
        "用稳定参考电阻穿插复测并反向扫描，依参考漂移及矫正后留段误差决定是否改用分段拟合。",
    )


def solder(c):
    source = "BOETTING"
    pre = "焊料弯月面，同一轮廓旋转前后坐标均按原单位。"
    fields = "右侧原始 xr,yr 和旋转后 ux,uy，左侧原始 xl,yl 和旋转后 vx,vy。"
    d = c.table(source, "xr yr xl yl ux uy vx vy")

    def integral(i):
        return sum((b[i] - a[i]) * (a[i + 1] + b[i + 1]) / 2 for a, b in zip(d, d[1:]))

    r, left, u, v = map(integral, range(0, 8, 2))
    c.add(
        dict(beforeR=r, beforeL=left, afterR=u, afterL=v, delta=(u - v) - (r - left)),
        """with a as(select *,lag(xr)over w a,lag(yr)over w b,lag(xl)over w c,lag(yl)over w d,
          lag(ux)over w e,lag(uy)over w f,lag(vx)over w g,lag(vy)over w h from x window w as(order by xr)),
          m as(select sum((xr-a)*(yr+b))/2 r,sum((xl-c)*(yl+d))/2 l,
          sum((ux-e)*(uy+f))/2 u,sum((vx-g)*(vy+h))/2 v from a) select r,l,u,v,u-v-r+l from m""",
        pre + fields + "以各自横轴为零，在各自实测全跨度做梯形有符号面积，报 beforeR、beforeL、afterR、afterL，"
        "再算右减左面积差在旋转后减旋转前的变化量 delta。能否按面积差确定哪侧实际润湿更多？",
        "发现左右面积排序翻转，拒绝据此直接断定实际润湿顺序。",
        "纵轴零点和投影跨度改变会改变开曲线相对横轴的积分，负高度应带符号。",
        "左右覆盖不同，二维截面不足以给出三维焊料量或润湿优劣。",
        "用独立基线标定和相同支撑范围复测多截面，说明何时承认稳定的左右差异。",
    )

    d = c.table(source, "idx xr yr ux uy xl yl vx vy")

    def lengths(i):
        return [sqrt((a[i] - b[i]) ** 2 + (a[i + 1] - b[i + 1]) ** 2) for a, b in zip(d, d[1:])]

    r, u, left, v = map(lengths, (1, 3, 5, 7))
    c.add(
        dict(
            lengthR=sum(r),
            lengthL=sum(left),
            changeR=sum(u) - sum(r),
            changeL=sum(v) - sum(left),
            bound=max(abs(y - x) for x, y in zip(r + left, u + v)),
        ),
        """with a as(select xr-lag(xr)over w a,yr-lag(yr)over w b,xl-lag(xl)over w c,yl-lag(yl)over w d,
          ux-lag(ux)over w e,uy-lag(uy)over w f,vx-lag(vx)over w g,vy-lag(vy)over w h from x window w as(order by idx)),
          m as(select sqrt(a*a+b*b) r,sqrt(c*c+d*d) l,sqrt(e*e+f*f) u,sqrt(g*g+h*h) v from a where a is not null)
          select sum(r),sum(l),sum(u-r),sum(v-l),max(max(abs(u-r),abs(v-l))) from m""",
        pre + fields + "每侧沿 idx 相邻点计算欧氏弦长，报原右、左总长 lengthR、lengthL，"
        "旋转后减原总长 changeR、changeL，及两侧所有对应单段弦长差绝对值的最大值 bound。"
        "若各原坐标末位0.001四舍五入，能否据此否决刚性变换？给出量化误差尺度。",
        "单段偏差小于原始两端坐标舍入容许的弦长误差上界，证据不足以否定刚性。",
        "理想刚性保距，两端误差叠加使坐标差各约可偏0.001，欧氏界约0.001414或等价估计。",
        "局部弦长近似保持不保证整条曲线唯一刚性配准，可能有角度改变。",
        "获取未取整坐标拟合全局旋转平移，若跨段距离或配准残差系统超出精度界则改判。",
    )

    d = c.table(source, "ux uy vx vy")

    def interp(i, x):
        a, b = next((a, b) for a, b in zip(d, d[1:]) if a[i] <= x <= b[i])
        return a[i + 1] + (x - a[i]) * (b[i + 1] - a[i + 1]) / (b[i] - a[i])

    gaps = [interp(0, k / 10) - interp(2, k / 10) for k in range(61)]
    c.add(
        dict(
            rowBias=mean(y - z for _, y, _, z in d),
            gridBias=mean(gaps),
            gridAbs=mean(map(abs, gaps)),
            maximum=max(map(abs, gaps)),
            positive=sum(g > 0 for g in gaps),
        ),
        """with recursive p(i) as(values(0) union all select i+1 from p where i<60),
          seg as(select *,lead(ux)over w a,lead(uy)over w b,lead(vx)over w c,lead(vy)over w d
          from x window w as(order by ux)), q as(select i/10. t from p),
          g as(select r.uy+(t-r.ux)*(r.b-r.uy)/(r.a-r.ux)-l.vy-(t-l.vx)*(l.d-l.vy)/(l.c-l.vx) z
          from q join seg r on t>=r.ux and t<r.a join seg l on t>=l.vx and t<l.c)
          select (select avg(uy-vy) from x),avg(z),avg(abs(z)),max(abs(z)),sum(z>0) from g""",
        "旋转后焊料弯月面，两侧均从起点向外量横坐标。右 ux,uy，左 vx,vy。"
        "报直接逐行右高减左高的均值 rowBias。再各自分段线性插值到0至6含端点、步长0.1的网格，"
        "对同横坐标右减左求均值 gridBias、绝对值均值 gridAbs、绝对最大值 maximum、严格为正点数 positive。"
        "哪种比较适合检验同距离高度差，能否认定一侧处处更高？",
        "采用共网格，结合正差计数否定单侧处处更高。",
        "原行横坐标不一致且密度不均，沿陡坡的错位会表现为高度偏置。",
        "插值点共享原始区段，不可当作独立重复或保证点间真实轮廓。",
        "在共同物理横坐标直接密测并独立重复轮廓，说明差值同号或消失时如何改判。",
    )

    d = c.table(source, "idx ux uy")

    def slope(n):
        x, y = map(mean, zip(*[(u, v) for _, u, v in d[:n]]))
        return sum((u - x) * (v - y) for _, u, v in d[:n]) / sum((u - x) ** 2 for _, u, v in d[:n])

    a, b = slope(4), slope(12)
    c.add(
        dict(
            short=a,
            long=b,
            shift=b - a,
            residual=d[0][2] - (mean(y for _, x, y in d[:12]) - b * mean(x for _, x, y in d[:12])),
        ),
        """with g as(select 4 n union all select 12),m as(select n,avg(ux) u,avg(uy) v,
          (avg(ux*uy)-avg(ux)*avg(uy))/(avg(ux*ux)-avg(ux)*avg(ux)) s from x,g where idx<=n group by n)
          select a.s,b.s,b.s-a.s,(select uy from x where idx=1)-b.v+b.s*b.u from m a,m b where a.n=4 and b.n=12""",
        "旋转后焊料弯月面右侧 ux,uy，idx 从1开始。为估计起点切线，分别取前4和前12点，以带截距最小二乘拟合 uy 对 ux。"
        "报斜率 short、long，后减前 shift，首点相对长窗拟合的实测减预测 residual。"
        "若斜率差绝对值超过0.25就暂缓报告切线，是否触发？",
        "按两斜率差绝对值与0.25比较作决定，并指出哪个窗更陡。",
        "曲率使宽窗割线偏离局部切线，而缩窗会增加对像素定位误差的敏感性。",
        "首点参与拟合，残差不是独立误差验证，缺乏接触点和基准面标定。",
        "标定基准并提高起点分辨率，重复缩窗，按斜率收敛和阈值决定是否恢复报告。",
    )


def optical(c):
    source = "LINEWID"
    pre = "光掩模线宽标样按日 day 测量，取 x 为参考、y 为读数。"
    d = c.table(source, "day x y")
    groups = group(d, lambda row: row[0])
    middle = {}
    for day, ((_, x, a), (_, y, b), (_, z, f)) in groups.items():
        middle[day] = b - (a + (y - x) * (f - a) / (z - x))
    err = list(middle.values())
    c.add(
        dict(
            bias=mean(err),
            mae=mean(map(abs, err)),
            worst=max(map(abs, err)),
            dayId=max(middle, key=lambda day: abs(middle[day])),
            fail=sum(abs(e) > 0.1 for e in err),
        ),
        """with p as(select b.day,b.y-a.y-(b.x-a.x)*(f.y-a.y)/(f.x-a.x) e from x a
          join x b on a.day=b.day and a.x<b.x join x f on f.day=b.day and b.x<f.x)
          select avg(e),avg(abs(e)),max(abs(e)),(select day from p order by abs(e) desc limit 1),sum(abs(e)>.1) from p""",
        pre + "每天过最小、最大 x 两点连线预测中间标样的 y。对实测减预测报均值 bias、平均绝对误差 mae、"
        "最大绝对误差 worst 及对应 dayId，绝对误差大于0.1的天数 fail。是否每天都满足中点容差？",
        "依超差天数和最差日判断逐日不达标，指出平均偏差可能掩盖抵消。",
        "两端校正在两端必然吻合，中点偏离可来自曲率或两端误差传递。",
        "单日各水平仅一次，无法分离曲率、标准件异常和重复性噪声。",
        "增加独立内部标样并乱序重复三水平，依据超差是否跨天重现决定调整曲线或排查个别日。",
    )

    d = c.table(source, "day level x y", note="L,M,U encoded as levels 1,2,3.")
    biases = [[y - x for day, lev, x, y in s] for s in group(d, lambda row: row[0]).values()]
    corrected = [v - b[0] for b in biases for v in b[1:]]
    c.add(
        dict(
            raw=sqrt(mean(v * v for b in biases for v in b[1:])),
            aligned=sqrt(mean(v * v for v in corrected)),
            middle=mean(b[1] - b[0] for b in biases),
            upper=mean(b[2] - b[0] for b in biases),
            worse=sum(sum((v - b[0]) ** 2 for v in b[1:]) > sum(v * v for v in b[1:]) for b in biases),
        ),
        """with p as(select a.day,a.level,a.y-a.x z,a.y-a.x-b.y+b.x e from x a
          join x b on a.day=b.day and b.level=1 where a.level>1),
          m as(select day,sum(z*z) r,sum(e*e) q from p group by day)
          select sqrt(avg(z*z)),sqrt(avg(e*e)),avg(case when level=2 then e end),avg(case when level=3 then e end),
          (select sum(q>r) from m) from p""",
        pre + "level=1,2,3依次为低、中、高标样。计划每天从读数中减去当日低标的 y−x。"
        "仅以中高标等权评价，求校正前后相对参考的均方根误差 raw、aligned，校正后中、高标各自的平均有符号误差 middle、upper，"
        "以及两点平方误差之和严格上升的天数 worse。是否有理由把它视为通用零漂修正？",
        "依据总体均方根变化及有无变差日，区分总体改善与逐日保障。",
        "低标对齐可消除共同偏移，但将低标读数误差同时带入中高标，无法修正增益。",
        "分水平剩余偏差和少数日观测不足以保证以后每个量程有效。",
        "独立低标重复估计零漂并在新日期盲验中高标，明确依据何种改进或恶化采用或撤回。",
    )

    d = c.table(
        source,
        "day level deviation",
        lambda rows: ((r["day"], r["level"], round((r["y"] - r["x"]) * 100)) for r in rows),
        "deviation=(reading-reference) in hundredths. L,M,U=1,2,3.",
    )
    days = group(d, lambda q: q[0])
    levels = group(d, lambda q: q[1])
    grand = mean(v for i, j, v in d)
    sd = 3 * sum((mean(v for i, j, v in s) - grand) ** 2 for s in days.values())
    sl = 6 * sum((mean(v for i, j, v in s) - grand) ** 2 for s in levels.values())
    total = sum((v - grand) ** 2 for i, j, v in d)
    c.add(
        dict(daySS=sd, levelSS=sl, residual=total - sd - sl, fraction=(total - sd - sl) / total),
        """with a as(select *,avg(deviation)over(partition by day) d,avg(deviation)over(partition by level) l,
          avg(deviation)over() g from x),b as(select d-g m,l-g n,deviation-d-l+g r,deviation-g z from a)
          select sum(m*m),sum(n*n),sum(r*r),sum(r*r)/sum(z*z) from b""",
        "光掩模三档标样 level 逐日 day 的读数减参考值已放大100倍为 deviation，保留放大单位。"
        "分解平衡表总离差平方和。报日期、档位主效应平方和 daySS、levelSS 和加性模型残差平方和 residual，"
        "以及 residual 占总离差平方和比例 fraction。能否将残差直接当成纯重复测量方差来设控制限？",
        "比较两个主效应与剩余变异的大小，拒绝将剩余量直接当纯重复性。",
        "加性模型只消除日期和水平平均偏移，日内增益变化会留下交互项。",
        "每个日期档位仅一值，交互和测量噪声不可分，平方和也未按自由度换算。",
        "各日每档安排独立重复，分解格内和交互变异，说明何时可用格内估计或应分档控制。",
    )

    d = c.table(
        source,
        "day x deviation",
        lambda rows: ((r["day"], r["x"], round(r["y"] - r["x"], 2)) for r in rows),
        "deviation=y-x in original units.",
    )
    daily = group(d, lambda q: q[0])
    e = []
    for k in daily:
        for _, x, v in daily[k]:
            others = [q for day, u, q in d if x == u and day != k]
            e.append((v - mean(others), v - median(others)))
    c.add(
        dict(
            average=mean(abs(a) for a, b in e),
            robust=mean(abs(b) for a, b in e),
            maxMean=max(abs(a) for a, b in e),
            maxMedian=max(abs(b) for a, b in e),
        ),
        """with a as(select x.day,x.x,x.deviation v,y.deviation u,
          row_number()over(partition by x.day,x.x order by y.deviation) j from x join x y on x.x=y.x and x.day<>y.day),
          b as(select abs(v-avg(u)) d,abs(v-max(case when j=3 then u end)) m from a group by day,x)
          select avg(d),avg(m),max(d),max(m) from b""",
        "光掩模标样 x 的测量偏差 deviation 按日 day 记录。每次留整日，用其余日期同标样的偏差均值或中位数预测当天偏差。"
        "合并留出点，分别求两法的平均绝对误差 average、robust 及最大绝对误差 maxMean、maxMedian。"
        "若按平均误差选和按最坏误差选会怎样？能否直接解释成未来预测精度？",
        "分开给出平均绝对风险与最坏绝对风险准则下的推荐。",
        "均值对极端日敏感，中位数靠排序抗污染，但可能离极端日更远。",
        "留日法可能使用未来日，非严格前瞻验证，且留出折重叠。",
        "固定历史窗口做跨批次顺序前推，说明风险排序变化时如何更换预估方法。",
    )


def steel(c):
    source = "HICHO1"
    pre = "超低碳钢的磁传感器读数 x 和标准屈服强度 y。各记录均保留，含同值重复。"
    d = c.table(source, "x y")
    mx, my = map(mean, zip(*d))
    ols = sum((x - mx) * (y - my) for x, y in d) / sum((x - mx) ** 2 for x, y in d)
    slopes = [(y - v) / (x - u) for (x, y), (u, v) in combinations(d, 2) if x != u]
    sen = median(slopes)
    c.add(
        dict(
            pairs=len(slopes),
            ols=ols,
            sen=sen,
            olsHigh=my + (4.5 - mx) * ols,
            senHigh=4.5 * sen + median(y - sen * x for x, y in d),
        ),
        """with g as(select (a.y-b.y)/(a.x-b.x) s from x a join x b on a.x>b.x),
          h as(select avg(s) k from(select s,row_number()over(order by s) i,count(*)over() m from g)
          where i between (m+1)/2 and (m+2)/2),
          m as(select avg(x) u,avg(y) v,(avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) b from x),
          a as(select y-k*x r,row_number()over(order by y-k*x) i from x,h)
          select (select count(*) from g),b,k,v+b*(4.5-u),k*4.5+(select avg(r) from a where i in(11,12)) from m,h""",
        pre
        + "分别以带截距最小二乘和所有 x 不同的无序记录对斜率的中位数作为斜率拟合 y 对 x。后者截距为 y−斜率×x 的中位数。"
        "报可用对数 pairs、两种斜率 ols、sen 和 x=4.5 时预测 olsHigh、senHigh。高端估值对方法是否敏感？",
        "定量比较两种高端估值及斜率方向，指出方法依赖性。",
        "端部高杠杆记录可拉动最小二乘，成对斜率的中位数对少数极端记录较稳健。",
        "成对斜率共享样本，配对数不等于独立样本数，小样本不能确定高端曲率。",
        "独立增补高端钢样并盲测标准值，依据外部偏差或误差排序选择预测法。",
    )

    d = c.table(source, "idx x y")

    def fit(p):
        a, b = map(mean, zip(*[(x, y) for i, x, y in p]))
        k = sum((x - a) * (y - b) for i, x, y in p) / sum((x - a) ** 2 for i, x, y in p)
        return b + (4.5 - a) * k

    full = fit(d)
    forecasts = {i: fit([r for r in d if r[0] != i]) for i, x, y in d}
    selected = max(forecasts, key=lambda i: abs(forecasts[i] - full))
    c.add(
        dict(
            full=full,
            minimum=min(forecasts.values()),
            maximum=max(forecasts.values()),
            rowId=selected,
            impact=forecasts[selected] - full,
        ),
        """with g as(select 0 j union all select idx from x),m as(select j,avg(y)+(4.5-avg(x))*
          (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) z from g join x on idx<>j group by j),
          a as(select j,z,(select z from m where j=0) f from m where j>0)
          select f,min(z)over(),max(z)over(),j,z-f from a order by abs(z-f) desc,j limit 1""",
        pre
        + "idx 为行号。用带截距最小二乘拟合 y 对 x 并预测 x=4.5。先报全样本预测 full，再逐次仅删一行重拟，报预测的 minimum、maximum。"
        "找出预测改变绝对值最大的行号 rowId，报删后减全表预测 impact。该行是否应直接作为坏点剔除？",
        "依据变动范围识别高影响观测，不能因影响大便判错剔除。",
        "删去高端样本既会改变斜率，也可能让指定预测点从插值变成外推。",
        "高影响不区分合法极值、非线性与配对或仪器错误。",
        "查溯样本编号与原始记录并重测相邻水平，说明何时保留极值、改模型或纠错。",
    )

    d = c.table(
        source,
        "x passFlag",
        lambda rows: ((r["x"], int(r["y"] >= 160)) for r in rows),
        "passFlag=1 when measured yield strength >=160, otherwise zero.",
    )
    tests = []
    for t in sorted({x for x, y in d}):
        falsepos = sum(x >= t and not y for x, y in d)
        falseneg = sum(x < t and y == 1 for x, y in d)
        tests.append((3 * falsepos + falseneg, t, falsepos, falseneg))
    loss, threshold, a, b = min(tests)
    ties = [t for risk, t, i, j in tests if risk == loss]
    c.add(
        dict(loss=loss, ties=len(ties), lower=threshold, upper=max(ties), fp=a, fn=b),
        """with a as(select t,sum(x>=t and not passFlag) p,sum(x<t and passFlag) n from x
          cross join (select distinct x t from x) group by t),g as(select *,3*p+n k from a)
          select k,count(*)over(),t,max(t)over(),p,n from g where k=(select min(k)from g) order by t limit 1""",
        "超低碳钢磁读数 x，标准屈服强度≥160 记 passFlag=1。以 x≥阈值判达标，候选阈值限本表不同 x。"
        "错判达标每件损失3、错判未达标每件损失1。报最小总损失 loss、并列最优阈值个数 ties 和其中最小 lower、最大 upper，"
        "另报 lower 下错判达标数 fp 和错判未达标数 fn。若错判达标代价再升高，应偏向哪端？",
        "解释最优并列及两类错分取舍，若错判达标更贵应偏大阈值。",
        "增大阈值只会减少或维持误放，同时增加或维持误拒，权重变化会打破并列。",
        "同表选择并评估存在乐观偏差，成本权重及新批次构成影响外推。",
        "在独立批次盲测两个候选的混淆计数，按实际加权损失判断何时反向调整。",
    )

    d = c.table(
        source,
        "x y",
        lambda rows: ((r["x"], r["y"]) for r in rows if 2 <= r["x"] <= 4),
        "Prespecified operating interval 2 <= x <= 4.",
    )
    pairs = [(x - u, y - v) for (x, y), (u, v) in combinations(d, 2) if x != u and y != v]
    inv = [abs(b) for a, b in pairs if a * b < 0]
    c.add(
        dict(
            eligible=len(pairs),
            reversedPairs=len(inv),
            rate=len(inv) / len(pairs),
            largest=max(inv),
            distant=sum(a * b < 0 and abs(a) > 0.5 for a, b in pairs),
        ),
        """select count(*),sum(a.y<b.y),avg(a.y<b.y),max(b.y-a.y),sum(a.y<b.y and a.x-b.x>.5)
          from x a join x b on a.x>b.x and a.y<>b.y""",
        pre + "附件限定工作区间2≤x≤4。对无序记录对，任一变量打平即略去该对。"
        "报可比对数 eligible、排序反转数 reversedPairs、其占可比对的比例 rate、反转对中最大绝对强度差 largest，"
        "以及反转且传感器绝对差严格大于0.5的对数 distant。能否仅按读数给钢样排序？",
        "存在反序且提供幅度，不能保证逐件强度排序正确。",
        "近读数差易被噪声淹没，结合远距反转说明单一固定误差解释是否充分。",
        "共享记录的对不独立，反序比例受工作区间和样本密度影响。",
        "对反序样和匹配对照做双测量盲重复，按反序是否跨重复保持决定分层或保留复核区。",
    )


def plywood(c):
    source = "EBERHARD"
    pre = "胶合板材料 wood、厚度档 thick、测试面 side 与挠度 d。"
    data = c.table(source, "wood thick side d")
    cells = group(data, lambda q: q[:3])
    m = {k: mean(q[-1] for q in s) for k, s in cells.items()}
    effects = [mean(m[1, t, a] - m[0, t, a] for a in (1, 2)) for t in (1, 2, 3)]
    c.add(
        dict(
            first=effects[0],
            second=effects[1],
            third=effects[2],
            interaction=effects[2] - effects[0],
            overall=mean(effects),
        ),
        """with a as(select wood,thick,side,avg(d) u from x group by wood,thick,side),
          b as(select l.thick t,avg(r.u-l.u) gap from a l join a r using(thick,side)
          where l.wood=0 and r.wood=1 group by l.thick),
          g as(select max(case when t=1 then gap end) p,max(case when t=2 then gap end) q,
          max(case when t=3 then gap end) r from b) select p,q,r,r-p,(p+q+r)/3 from g""",
        pre + "每个厚度档分别计算两面的等权材料差，即先在各面取 wood=1 减0的组均值差再平均。"
        "按档1至3报 first、second、third，另报第三减第一 interaction 和三档等权均差 overall。"
        "以较小挠度为优，能否不分档统一推荐一种材料？",
        "前两档与第三档的方向相反，不能按总平均统一推荐。",
        "材料效应随厚度档改变，按面等权可避免格子样本量影响目标权重。",
        "档号未提供实际厚度或加载条件，不能推成连续厚度因果律。",
        "匹配厚度实值和加载条件，随机化面向并独立重复，说明何时继续分档或可以合并。",
    )

    d = c.table(source, "v d wood thick side")

    def covariance(s):
        a, b = map(mean, zip(*[(q[0], q[1]) for q in s]))
        return sum((x - a) * (y - b) for x, y, *_ in s), sum((x - a) ** 2 for x, y, *_ in s)

    g = group(d, lambda q: q[2:])

    def slope(groups):
        a, b = map(sum, zip(*(covariance(s) for s in groups)))
        return a / b

    estimates = [slope([s for k, s in g.items() if k != u]) for u in g]
    c.add(
        dict(raw=slope([d]), within=slope(g.values()), minimum=min(estimates), maximum=max(estimates)),
        """with a as(select *,dense_rank()over(order by wood,thick,side) k from x),
          b as(select k,v-avg(v)over w p,d-avg(d)over w q from a window w as(partition by k)),
          m as(select j,sum(p*q)/sum(p*p) s from b join (select 0 j union select k from b) on k<>j group by j)
          select (select (avg(v*d)-avg(v)*avg(d))/(avg(v*v)-avg(v)*avg(v)) from x),
          (select s from m where j=0),min(s),max(s) from m where j>0""",
        pre + "另有试验速度 v。报带截距拟合 d 对 v 的总表最小二乘斜率 raw。按材料×档×面分格，"
        "各格分别将 d 和 v 减本格均值，再合并做过原点最小二乘，报共同斜率 within。逐次删除整格重做后者，"
        "报斜率 minimum、maximum。如何判断速度关联是否由组间差异或单一格驱动？",
        "用总表和格内斜率比较组间影响，按删格范围是否跨零判断方向稳定性。",
        "格内中心化消除各格固定截距，合并斜率按格内速度离差平方和加权。",
        "格内仍可能混杂，公共斜率模型没有证明每格响应相同或因果性。",
        "各格独立随机设置相同速度水平重复，若格间斜率显著不同应采用分格响应。",
    )

    d = c.table(
        source,
        "wood thick side v d",
        lambda rows: ((r["wood"], r["thick"], r["side"], r["v"], r["d"]) for r in rows if r["thick"] == 2),
        "All tests in thickness class 2.",
    )
    pairs = [(a - b, abs(u - v)) for w, t, i, u, a in d for z, h, j, v, b in d if w == z and i == 2 and j == 1]
    tight = [p for p, h in pairs if h <= 2]
    exact = [p for p, h in pairs if h == 0]
    c.add(
        dict(
            total=len(pairs),
            matched=len(tight),
            shift=mean(tight),
            exactCount=len(exact),
            exactShift=mean(exact),
        ),
        """select count(*),sum(abs(a.v-b.v)<=2),avg(case when abs(a.v-b.v)<=2 then a.d-b.d end),
          sum(a.v=b.v),avg(case when a.v=b.v then a.d-b.d end) from x a join x b using(wood)
          where a.side=2 and b.side=1""",
        pre + "附件为厚度档2全体，v 为速度。同材料跨面构造所有记录对，允许一行多次入对。"
        "报总对数 total、速度差绝对值≤2的对数 matched 和这些对中面2减面1挠度差的平均 shift。"
        "缩到速度完全相等时，报 exactCount 和 exactShift。能否以配对数量判断哪种证据更精确？",
        "比较收紧条件后的覆盖和平均差变化，不能据对数直接推断精度。",
        "放宽卡尺引入速度残差，严格匹配会更依赖少数重复速度和特定材料。",
        "同观测反复入对产生相关性，合成对不是独立同板配对。",
        "按板分组取匹配试件，随机面向并固定速度，若独立配对差消失或变号则撤回方向性判断。",
    )

    d = c.table(
        source,
        "thick side wood d",
        lambda rows: ((r["thick"], r["side"], r["wood"], r["d"]) for r in rows if r["wood"] == 0),
        "All material 0 tests.",
    )
    s = group(d, lambda q: q[:2])
    variances = {k: stdev(v for *_, v in r) ** 2 for k, r in s.items()}
    ss = sum((len(s[k]) - 1) * q for k, q in variances.items())
    c.add(
        dict(
            pooled=ss / (len(d) - len(s)),
            average=mean(variances.values()),
            ratio=max(variances.values()) / min(variances.values()),
            contribution=max((len(s[k]) - 1) * q for k, q in variances.items()) / ss,
        ),
        """with a as(select count(*)-1 n,sum(d*d)-sum(d)*avg(d) s from x group by thick,side)
          select sum(s)/sum(n),avg(s/n),max(s/n)/min(s/n),max(s)/sum(s) from a""",
        pre + "仅限材料0。按厚度档×面分格，用格内样本方差评估离散性。报按自由度合并的方差 pooled、"
        "各格方差等权平均 average、最大与最小方差之比 ratio 及单格格内离差平方和占全部格内平方和的最大比例 contribution。"
        "能否用统一重复性指标替代分格报告？",
        "结合方差比和贡献集中度说明统一值可能掩盖不均，区分两个加权目标。",
        "合并方差按自由度加权，格内平方和由观测数和离散度共同决定。",
        "格内包含不同试件和速度影响，样本方差无法单独识别仪器重复性。",
        "使用稳定标样重复读数并另取同批试件控制速度，依分层方差是否趋同决定合并。",
    )


def battery(c):
    source = "NATR154"
    pre = "两型号电池 A、B 的独立容量样本，同一行不代表匹配。"
    d = c.table(source, "a b")
    a, b = map(list, zip(*d))
    delta = sum(a) - sum(b)
    total = sum(a + b)
    extreme = sum(abs(2 * sum(sample) - total) >= abs(delta) for sample in combinations(a + b, len(a)))
    count = sum(1 for sample in combinations(a + b, len(a)))
    c.add(
        dict(gap=mean(a) - mean(b), assignments=count, extreme=extreme, pvalue=extreme / count),
        """with recursive samples(i,z) as(select rowid,a from x union all select rowid+10,b from x),
          subsets(k,i,s) as(values(0,0,0) union all select k+1,samples.i,s+z from subsets
          join samples on samples.i>subsets.i and samples.i<=11+k where k<10),
          g as(select sum(a)-sum(b) d,sum(a+b) t from x)
          select d/10.,count(*),sum(abs(2*s-t)>=abs(d)),avg(abs(2*s-t)>=abs(d)) from g,subsets where k=10""",
        pre + "报均值差 gap=A−B。合并后枚举等组大小的全部标签分配，同容量不同个体分开计数。"
        "报分配数 assignments、均差绝对值至少与观察值一样大的分配数 extreme 及其比例 pvalue。"
        "在0.05水平作双侧置换检验，解释容量离散性和能否据此认定等效。",
        "不能拒绝可交换零假设，不能由此宣称两型号等效。",
        "总和为奇数且容量为整数，观测均差绝对值已达最小可取值，因此所有分配都计入。",
        "精确置换依赖零假设下标签可交换，仅均值相等而分布不同未必成立。",
        "按工程要求预设等效界并独立扩样，若差值区间整体落在界内才支持等效。",
    )

    d = c.table(
        source,
        "kind capacity",
        lambda rows: ((k, r[name]) for k, name in enumerate(("a", "b"), 1) for r in rows),
        "Stack columns A,B. kind=1,2 respectively.",
    )

    def risk(k):
        z = [v for j, v in d if j == k]
        return mean(max(140 - v, 0) for v in z), mean(max(v - 140, 0) for v in z)

    low, high = risk(1)
    below, above = risk(2)
    c.add(
        dict(
            shortA=low,
            shortB=below,
            lossA=3 * low + high,
            lossB=3 * below + above,
            switch=(above - high) / (low - below),
        ),
        """with g as(select kind,avg(max(0,140-capacity)) s,avg(max(0,capacity-140)) u from x group by kind)
          select a.s,b.s,3*a.s+a.u,3*b.s+b.u,(b.u-a.u)/(a.s-b.s)from g a,g b where a.kind=1 and b.kind=2""",
        "独立电池容量 capacity，kind=1 是 A，2 是 B。目标140，低于目标每单位损失 w，高于每单位损失1。"
        "报每型号以所有样品为分母的平均短缺量 shortA、shortB，w=3 时平均损失 lossA、lossB 和两型号平均损失相等的实数 w 为 switch。"
        "在 w≥0 的工程范围能否反转选择？",
        "w=3 选择损失较低者，结合交点符号判断非负权重范围是否会反转。",
        "正负偏差分别计损，均值接近仍允许尾部代价明显不同。",
        "每型号样本有限，极端值可能使损失估计不稳，经验排序不保证跨批成立。",
        "在新批次预先固定目标和代价并比较两侧损失，说明何时更换型号。",
    )

    d = c.table(source, "idx a b")
    gaps = [v - w for i, v, _ in d for j, _, w in d]
    c.add(
        dict(
            win=sum(z > 0 for z in gaps),
            tie=sum(z == 0 for z in gaps),
            probability=mean((z > 0) + 0.5 * (z == 0) for z in gaps),
            typical=median(gaps),
            rowScore=mean((v > w) + 0.5 * (v == w) for i, v, w in d),
        ),
        """with g as(select p.a-q.b d,p.idx=q.idx aligned from x p,x q),
          a as(select *,row_number()over(order by d) k from g)
          select sum(d>0),sum(d=0),avg((d>0)+.5*(d=0)),avg(case when k in(50,51) then d end),
          avg(case when aligned then (d>0)+.5*(d=0) end) from a""",
        pre
        + "idx 为行号。对 A 与 B 所有跨型号组合报 A 严格胜出数 win、平局数 tie、平局算半胜的 A 胜率 probability、"
        "所有 A−B 的中位数 typical。另报仅用同行组合时的半平胜率 rowScore。应选哪个估计独立各抽一只时的半平胜率？",
        "选全交叉经验胜率，指出与逐行分数的数值差别或一致性。",
        "全交叉对应两个经验分布的乘积，行对齐取决于任意排列。",
        "重复使用个体使组合非独立，不能直接按组合数估计二项精度。",
        "按型号独立重抽原样本或新批独立抽对，依据区间相对0.5的位置判断是否有稳定优势。",
    )


def microscopy(c):
    source = "KIRBY2"
    pre = "电镜线宽标准的标定数据，取 x 为输入、y 为响应，沿用记录单位。"
    d = c.table(source, "idx x y")
    grid = group(d, lambda r: r[1])
    m = sorted((k, mean(y for i, x, y in s)) for k, s in grid.items())
    residuals = [(b, y - u - (b - a) * (w - u) / (f - a)) for (a, u), (b, y), (f, w) in zip(m, m[1:], m[2:])]
    c.add(
        dict(
            nodes=len(m),
            interior=len(residuals),
            mae=mean(abs(e) for b, e in residuals),
            worst=max(abs(e) for b, e in residuals),
            coordinate=max(residuals, key=lambda p: abs(p[1]))[0],
        ),
        """with a as(select x,avg(y) z from x group by x),
          g as(select x,z,lag(x)over w l,lead(x)over w r,lag(z)over w u,lead(z)over w v from a window w as(order by x)),
          b as(select x,abs(z-u-(v-u)*(x-l)/(r-l)) e from g where r is not null and l is not null)
          select (select count(*) from a),count(*),avg(e),max(e),(select x from b order by e desc limit 1) from b""",
        pre + "idx 为原序。相同 x 先平均 y。逐次留出一个非端点 x，用剩余最近的左右点线性插值。"
        "报不同输入数 nodes、可留出数 interior、留出平均绝对误差 mae、最大绝对误差 worst 和对应 x 为 coordinate。"
        "若每处误差须≤0.05，能否批准全区间线性查表？",
        "区分平均误差与局部最坏误差，按逐点容差拒绝直接批准。",
        "留整个输入避免重复 x 泄漏，插值误差可能随局部曲率和跨度变化。",
        "留点加大间隔且仅评估内部点，未直接检验原网格之间未知真值或外推。",
        "最坏位置及邻段加密盲测标准件，按新网格独立最大误差决定是否启用或继续细分。",
    )

    d = c.table(source, "x y")
    grid = group(d, lambda r: r[0])
    m = sorted((k, mean(y for x, y in s)) for k, s in grid.items())

    def inverse(y):
        return next(a + (y - u) * (b - a) / (v - u) for (a, u), (b, v) in zip(m, m[1:]) if u <= y <= v)

    widths = [inverse(y + 0.2) - inverse(y - 0.2) for y in (1, 40, 90)]
    c.add(
        dict(low=widths[0], middle=widths[1], high=widths[2], amplification=max(widths) / min(widths)),
        """with a as(select x,avg(y) z from x group by x),
          b as(select x,z,lead(x)over w u,lead(z)over w v from a window w as(order by x)),
          h(k) as(values(1),(40),(90)),s(j)as(values(-.2),(.2)),
          g as(select k,x+(k+j-z)*(u-x)/(v-z) p from b,h,s where k+j>=z and k+j<v),
          t as(select k,max(p)-min(p) w from g group by k)
          select (select w from t where k=1),(select w from t where k=40),(select w from t where k=90),
          max(w)/min(w) from t""",
        pre + "相同 x 取 y 均值后，以相邻点间直线反求 x。仪器响应 y 的容差恒为±0.2。"
        "中心 y=1、40、90 时，将上下容差界分别反算，报对应 x 区间全宽 low、middle、high 和最宽除最窄 amplification。"
        "如何分配额外重复测量，能否保证全量程同样的 x 精度？",
        "识别反算最宽区优先核查，固定响应容差不能保证等输入精度。",
        "平坦段的逆斜率大，相同响应偏差会扩成更大的输入区间。",
        "容差传播未包括标准值与插值模型不确定度，不是统计置信区间。",
        "各段测独立已知标准并增加平坦段重复，若系统偏差主导则改校准而非只增加重复。",
    )

    d = c.table(
        source,
        "x y",
        lambda rows: ((r["x"], r["y"]) for r in rows if 120 <= r["x"] <= 240),
        "All standards in the 120–240 input band.",
    )
    xbar, ybar = map(mean, zip(*d))
    slope = sum((x - xbar) * (y - ybar) for x, y in d) / sum((x - xbar) ** 2 for x, y in d)
    rss = sum((y - ybar - slope * (x - xbar)) ** 2 for x, y in d)
    repeats = group(d, lambda q: q[0])
    pure = sum((y - mean(v for _, v in s)) ** 2 for s in repeats.values() for x, y in s)
    resid = len(d) - len(repeats)
    lack = len(repeats) - 2
    c.add(
        dict(rss=rss, pure=pure, pureDF=resid, lackDF=lack, ratio=((rss - pure) / lack) / (pure / resid)),
        """with a as(select x,y,y-avg(y)over(partition by x) e from x),
          b as(select count(*) n,count(distinct x) k,sum(e*e) p,
          sum(y*y)-sum(y)*avg(y)-(sum(x*y)-sum(x)*avg(y))*(sum(x*y)-sum(x)*avg(y))/(sum(x*x)-sum(x)*avg(x)) r
          from a) select r,p,n-k,k-2,(r-p)*(n-k)/((k-2)*p) from b""",
        pre + "附件为120≤x≤240全记录。逐行等权拟合带截距最小二乘直线，报残差平方和 rss。"
        "以同 x 组内离差平方和估计纯误差平方和 pure。报纯误差自由度 pureDF、失拟自由度 lackDF 及失拟均方除纯误差均方 ratio。"
        "这能否充分验证整段的误差模型？",
        "均方比提示直线失拟值得排查，但纯误差自由度过少，不足验证整段误差模型。",
        "重复输入内的变异用于剥离随机误差，剩余反映各水平均值偏离直线。",
        "纯误差高度依赖单一重复水平，记录舍入、独立性与等方差无法充分核实。",
        "在多处标称输入独立重复，检验分段方差和曲率，说明何时改用非线性或加权模型。",
    )


def intervals(rows, channels):
    previous = None
    keys = ["DE_KN_industrial" + k for k in channels.split()]
    for r in rows:
        t = datetime.strptime(r["utc_timestamp"], "%Y-%m-%dT%H:%M:%SZ")
        flags = set(r["interpolated"].split(" | "))
        flagged = bool(flags.intersection(keys))
        readings = [Decimal(r[k]) * 1000 for k in keys if r[k]]
        if len(readings) != len(keys):
            previous = None
            continue
        if previous is not None:
            old, values, flag = previous
            if (t - old).total_seconds() == 3600:
                delta = [a - b for a, b in zip(readings, values, strict=True)]
                require(all(x >= 0 and x == int(x) for x in delta), "invalid meter increment")
                yield int(t.strftime("%Y%m%d")), t.hour, int(flag or flagged), *map(int, delta)
        previous = t, readings, flagged


def meters(c):
    def table(keys, columns):
        note = (
            "All adjacent UTC endpoint pairs one hour apart with complete readings in DE_KN_industrial channels "
            + keys
            + ". Date and hour of later timestamp, flag=1 if any selected channel marked interpolated "
            "at either endpoint. Cumulative kWh differenced as exact Wh."
        )
        return c.table("OPSD", "day hour flag " + columns, lambda rows: intervals(rows, keys), note)

    pre = "工业分表每行是相邻整点累计表差值，单位 Wh。day、hour 取后端 UTC 日期与小时。flag=1 表示所选通道中有端点被标记插补。"
    clean = "只用 flag=0。"
    d = table("1_pv_1 1_pv_2", "panelA panelB")
    daily = group([r for r in d if not r[2]], lambda r: r[0])
    complete = [
        (sum(a for i, h, f, a, b in s), sum(b for i, h, f, a, b in s)) for s in daily.values() if len(s) == 24
    ]
    valid = [(a, b) for a, b in complete if a + b > 0]
    c.add(
        dict(
            full=len(complete),
            active=len(valid),
            pooled=sum(a for a, b in valid) / sum(a + b for a, b in valid),
            daily=mean(a / (a + b) for a, b in valid),
            reverse=sum(b > a for a, b in valid),
        ),
        """with g as(select day,sum(panelA) a,sum(panelB) b from x where not flag group by day having count(*)=24)
          select (select count(*) from g),count(*),1.*sum(a)/sum(a+b),avg(1.*a/(a+b)),sum(b>a) from g where a+b>0""",
        pre + clean + "同场地光伏 panelA、panelB。报齐备24小时的日数 full，其中合计发电量为正的日数 active。"
        "仅在后一集合，报 A 总量占两路总量的比例 pooled、逐日 A 份额的等权平均 daily、B 日发电量严格更高的日数 reverse。"
        "能否由份额高低断定组件效率差？",
        "区分典型日权重与总能量占比，结合反转日数说明优势是否逐日成立。",
        "总量比给高发电日更高权重，低发电日的极端份额对日均份额影响更大。",
        "面积、装机容量、辐照或朝向未归一，且排除插补日可能有选择效应。",
        "同步量测面内辐照和温度，按面积或容量归一并交换计量通道，说明效率排序何时可信。",
    )

    d = table("2_storage_charge 2_storage_decharge", "charge discharge")
    cleanpairs = [(a, b) for i, h, f, a, b in d if not f]
    incoming, outgoing = map(sum, zip(*cleanpairs))
    c.add(
        dict(
            inWh=incoming,
            outWh=outgoing,
            ratio=outgoing / incoming,
            mixed=sum(a * b > 0 for a, b in cleanpairs),
            hidden=sum(min(a, b) for a, b in cleanpairs),
            netRatio=sum(max(0, b - a) for a, b in cleanpairs) / sum(max(0, a - b) for a, b in cleanpairs),
        ),
        """select sum(charge),sum(discharge),1.*sum(discharge)/sum(charge),sum(charge>0 and discharge>0),
          sum(min(charge,discharge)),1.*sum(max(0,discharge-charge))/sum(max(0,charge-discharge)) from x where not flag""",
        pre + clean + "同一储能系统 charge、discharge 分别是充放电。"
        "报总充 inWh、总放 outWh、总放/总充 ratio、两路同时为正的小时数 mixed。"
        "若先逐小时相抵，报被抵消的单方向能量之和 hidden，以及剩余总放除剩余总充 netRatio。能否据此测得往返效率和瞬时重叠？",
        "比较分向累计与净额比，不能把任一比值直接当作闭合循环效率。",
        "逐小时相抵会同时低估两个方向吞吐，同小时正读数可来自先后切换。",
        "未知窗口首尾荷电状态及缺段能量，小时数据也不能证实瞬时同时充放。",
        "用更高频率同步功率和荷电状态做等首尾闭环测量，指出何种证据改变效率或重叠判断。",
    )

    d = table("1_grid_import 2_grid_import 3_grid_import", "siteA siteB siteC")
    values = [(a, b, z) for i, h, f, a, b, z in d if not f]
    separate = sum(map(max, zip(*values)))
    joint = max(map(sum, values))
    c.add(
        dict(
            hours=len(values),
            individual=separate,
            coincident=joint,
            factor=joint / separate,
            allHours=max(a + b + z for i, h, f, a, b, z in d),
        ),
        """select count(*),max(siteA)+max(siteB)+max(siteC),max(siteA+siteB+siteC),
          1.*max(siteA+siteB+siteC)/(max(siteA)+max(siteB)+max(siteC)),
          (select max(siteA+siteB+siteC) from x) from x where not flag""",
        pre
        + "siteA、siteB、siteC 为三处购电。先仅用 flag=0 的同步小时，报小时数 hours，各站最大值相加 individual，"
        "逐小时合计后最大值 coincident 及 coincident/individual 为 factor。再报含插补的同步总量最大值 allHours。"
        "若合并观察三站，是否能直接把三个分站峰值相加当实测峰值？",
        "对比分站峰和同步峰，结合插补前后最大值说明峰值对筛选的敏感性。",
        "分站最大值可能异时发生，最大值之和是同步和的最大值上界。",
        "一小时电能遮蔽更短时间尖峰，共同覆盖时段无法保证未来峰值或实际同一馈线关系。",
        "用更细同步间隔及独立高负荷时段复算，同时系数接近1或明显变化时调整合并估计。",
    )

    d = table("3_cooling_aggregate 3_cooling_pumps", "unit pump")
    good = [(a, b) for i, h, f, a, b in d if not f]
    idle = [b for a, b in good if a <= 100]
    c.add(
        dict(
            idleHours=len(idle),
            idleWh=sum(idle),
            fraction=sum(idle) / sum(b for a, b in good),
            idleMean=mean(idle),
            activeMean=mean(b for a, b in good if a > 100),
        ),
        """select sum(unit<=100),sum(case when unit<=100 then pump end),
          1.*sum(case when unit<=100 then pump end)/sum(pump),avg(case when unit<=100 then pump end),
          avg(case when unit>100 then pump end) from x where not flag""",
        pre + clean + "同厂制冷机组 unit 与冷却泵 pump。把机组每小时≤100 Wh 定为低负荷。"
        "报低负荷小时数 idleHours、期间泵耗 idleWh、其占全部有效泵耗的比例 fraction、低负荷及其余小时的平均泵耗 idleMean、activeMean。"
        "能否把低负荷时段泵耗全列为可节约量？",
        "区分低负荷期间的泵耗与可消除的冗余能耗，比较两类小时平均值。",
        "制冷停歇时仍可能需要循环、输冷或余热移除，小时聚合也隐去启停次序。",
        "阈值仅作分组，缺少流量、热负荷、温度及所服务设备的信息。",
        "对照相似生产负荷的分时流量和温差或热量记录，指出哪些冗余证据才会提高节能估计。",
    )

    d = table("2_pv", "pv")
    day = group([r for r in d if not r[2]], lambda r: r[0])
    complete = [r[-1] for rows in day.values() if len(rows) == 24 for r in rows]
    ranked = sorted((r[-1] for rows in day.values() for r in rows), reverse=True)
    gap = ranked[0] - ranked[1]
    c.add(
        dict(
            peak=ranked[0],
            second=ranked[1],
            fullPeak=max(complete),
            ratio=ranked[0] / ranked[1],
            drop=gap / sum(ranked),
        ),
        """with a as(select day,pv,count(*)over(partition by day) n,row_number()over(order by pv desc) k
          from x where not flag), b as(select max(pv) p,max(case when k=2 then pv end) s,
          max(case when n=24 then pv end) f,sum(pv) t from a) select p,s,f,1.*p/s,1.*(p-s)/t from b""",
        pre
        + clean
        + "pv 为一处光伏发电。报小时电量最高 peak、次高 second（排序含并列），仅取过滤后剩满24小时的 day 时小时最高 fullPeak。"
        "再基于全部未标记小时报 peak/second 为 ratio，及只将最大值替换为次大值导致总量下降的比例 drop。"
        "完整日筛选有何影响？这项敏感性分析能否证明最高小时应被改写？",
        "量化极端小时对总量及峰值的不同影响，说明完整日筛选隐藏极值，区分条件试算与改写依据。",
        "累计读数跳变或延迟补记会被差分集中到单个时段，峰值显著不等于记录必错。",
        "无插补标记不能排除其他异常，缺装机容量或独立发电计量无法确认物理上界。",
        "对照逆变器和原始表连续读数，若为补记应追溯时段重分配，若独立一致则保留。",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Require the pinned local raw cache.")
    CACHE.mkdir(parents=True, exist_ok=True)
    suite = Suite(parser.parse_args().offline)
    for section in (wafers, resistance, solder, optical, steel, plywood, battery, microscopy, meters):
        section(suite)
    suite.finish()
