"""Build and cross-check the observational natural science set (Python 3.11)."""

import argparse
import csv
import hashlib
import io
import json
import math
import re
import sqlite3
import struct
import subprocess
from collections import Counter, defaultdict, namedtuple
from contextlib import closing
from datetime import date
from itertools import pairwise
from operator import attrgetter
from pathlib import Path
from statistics import fmean as avg
from tempfile import TemporaryDirectory

OUT = Path(__file__).resolve().parents[3] / "build/clarity/nature"
RAW = OUT / "raw"
URL = {
    "a2000.dat": "https://www.ncei.noaa.gov/data/oceans/woa/DATA_ANALYSIS/3M_HEAT_CONTENT/DATA/basin/yearly/h22-a0-2000m.dat",
    "a700.dat": "https://www.ncei.noaa.gov/data/oceans/woa/DATA_ANALYSIS/3M_HEAT_CONTENT/DATA/basin/yearly/h22-a0-700m.dat",
    "ame.txt": "https://www-nds.iaea.org/amdc/ame2020/mass_1.mas20.txt",
    "fermi.fit": "https://fermi.gsfc.nasa.gov/ssc/data/access/lat/12yr_catalog/gll_psc_v29.fit",
    "fl.txt": "https://swift.gsfc.nasa.gov/results/batgrbcat/summary_cflux/summary_T100/summary_pow_energy_fluence.txt",
    "gbl_free_all_66.csv": "https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/slr/slr_sla_gbl_free_all_66.csv",
    "gbl_free_ref_90.csv": "https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/slr/slr_sla_gbl_free_ref_90.csv",
    "gbl_keep_ref_90.csv": "https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/slr/slr_sla_gbl_keep_ref_90.csv",
    "grb.txt": "https://swift.gsfc.nasa.gov/results/batgrbcat/summary_cflux/summary_general_info/summary_general.txt",
    "i2000.dat": "https://www.ncei.noaa.gov/data/oceans/woa/DATA_ANALYSIS/3M_HEAT_CONTENT/DATA/basin/yearly/h22-i0-2000m.dat",
    "i700.dat": "https://www.ncei.noaa.gov/data/oceans/woa/DATA_ANALYSIS/3M_HEAT_CONTENT/DATA/basin/yearly/h22-i0-700m.dat",
    "nao.txt": "https://psl.noaa.gov/data/correlation/nao.data",
    "np_free_ref.csv": "https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/slr/slr_sla_np_free_ref.csv",
    "p2000.dat": "https://www.ncei.noaa.gov/data/oceans/woa/DATA_ANALYSIS/3M_HEAT_CONTENT/DATA/basin/yearly/h22-p0-2000m.dat",
    "p700.dat": "https://www.ncei.noaa.gov/data/oceans/woa/DATA_ANALYSIS/3M_HEAT_CONTENT/DATA/basin/yearly/h22-p0-700m.dat",
    "pac_free_ref_90.csv": "https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/slr/slr_sla_pac_free_ref_90.csv",
    "pl.txt": "https://swift.gsfc.nasa.gov/results/batgrbcat/summary_cflux/summary_T100/summary_pow_parameters.txt",
    "pna.txt": "https://psl.noaa.gov/data/correlation/pna.data",
    "rivers.txt": "https://waterservices.usgs.gov/nwis/dv/?format=rdb&sites=09380000,09402500&startDT=2000-01-01&endDT=2023-12-31&parameterCd=00060&siteStatus=all",
    "snow.month": "https://climate.rutgers.edu/snowcover/table_area.php?ui_set=1&ui_sort=0",
    "w2000.dat": "https://www.ncei.noaa.gov/data/oceans/woa/DATA_ANALYSIS/3M_HEAT_CONTENT/DATA/basin/yearly/h22-w0-2000m.dat",
    "w700.dat": "https://www.ncei.noaa.gov/data/oceans/woa/DATA_ANALYSIS/3M_HEAT_CONTENT/DATA/basin/yearly/h22-w0-700m.dat",
    "wp.txt": "https://psl.noaa.gov/data/correlation/wp.data",
}
SOURCES, CASES = {}, []


def extract(f, data):
    """Select stable records before hashing feeds whose ends or headers change."""
    if f in ("ame.txt", "fermi.fit"):
        return data
    lines = data.splitlines()
    if f == "snow.month":
        values = re.findall(rb'ui_year=(\d+)&ui_month=(\d+)&ui_set=1" target=_parent>([\d.]+)<', data)
        # One record per original cell, grouped by time and in original column order.
        lines = [b",".join(v) for v in values if b"1972" <= v[0] <= b"2024"]
    elif f == "rivers.txt":
        lines = [v for v in lines if v.startswith(b"USGS\t")]
    elif f in ("pl.txt", "grb.txt", "fl.txt"):
        lines = [v for v in lines if v.startswith(b"GRB") and b"04" <= v[3:5] <= b"24"]
    elif f.endswith(".txt"):
        lines = [v.strip() for v in lines if len(v.split()) == 13 and b"1950" <= v.split()[0] <= b"2024"]
    elif f.endswith(".dat"):
        lines = [lines[0]] + [v for v in lines[1:] if v[:4] <= b"2024"]
    elif f.endswith(".csv"):
        lines = [v for v in lines if v.startswith(b"year,") or b"1993" <= v[:4] <= b"2024"]
    else:
        raise ValueError(f)
    return b"\n".join(lines) + b"\n"


def sha(data):
    return hashlib.sha256(data).hexdigest()


HASH = {
    "a2000.dat": [
        "a873e03eb9783a358c79e2339652b1a13197d9f9296986e00c09ee6925bb1c50",
        "f5d63e577bbf15ee4e0247add1c6e364531a9c357a279b14c2edf5ec8d85ac20",
    ],
    "a700.dat": [
        "3bec2f5a225a1cd2fd4c8d517c9b1db0919f8c36d7c749e03d1d7df39dc2bd2d",
        "503b43dc8ba4c5dd9c64cc2abc58234ba33588d82ff5a773c0a80b085d85e845",
    ],
    "ame.txt": [
        "e8599c6d7f724fac91934e59f1b9de8fb8f63e820f4b39456b790665ed2a3307",
        "e8599c6d7f724fac91934e59f1b9de8fb8f63e820f4b39456b790665ed2a3307",
    ],
    "fermi.fit": [
        "3253708a770b10c9a81ed28deecf3ab7e220030f09babb8005cfc25fab702886",
        "3253708a770b10c9a81ed28deecf3ab7e220030f09babb8005cfc25fab702886",
    ],
    "fl.txt": [
        "361667225f76309a7146b49a2d8305dddf78edf9e86c9bb0923924a711204459",
        "fb9694f7dc29c26befcf2b908ec108fcc16358088940fd003399a41615a1c368",
    ],
    "gbl_free_all_66.csv": [
        "5158a989a58320564588848bf22037ab9ce773a31d6bb9fb12ff1f902ade425d",
        "473b580c6f4972b196fd439835a712e95a4ed4c23bca2f19b6a44807ebcfbe4b",
    ],
    "gbl_free_ref_90.csv": [
        "539ecde7a3e90e2a2f07c9a5a0a52e3ff34396fa57436d44375516a677c355a7",
        "64f47a2639bb55e7fefc37d5e2dae278d91140a47a647a6100168051f7d68f6c",
    ],
    "gbl_keep_ref_90.csv": [
        "003c08fcfe10187a237f6319116aaeaebac3c708be533ba82cc7ea9076b231a5",
        "6329cd5d306504aa4230831fab25d4500d5e53c40879449211183d1a2a422b07",
    ],
    "grb.txt": [
        "3c917732b05bfb8b28be658d3a43c8097f7717587c1d47e770c5bba724fd6230",
        "195bec78dc863d7914739d11015c63e3906b7520278b90285584df5db2211d0d",
    ],
    "i2000.dat": [
        "9d5089598c8da7614cbb1e30652ec79134f46577a6977996183f2730a8ecf233",
        "2370db7b26b3b6c93148f0d6e7fe84b0b27a3c9038dd3549d91583014f5588a8",
    ],
    "i700.dat": [
        "7a80952bd82d1077da21f55c525efca6b59414a0f948adae7f7f529d7d5ac04c",
        "98d9f863bde0daf7c4183e004ecdca88c4a76b7bdbc74e2a752686680ed03451",
    ],
    "nao.txt": [
        "011b716136ff74961e14cb3215a3a57295d4d41be46b9e42b327ba863601cb46",
        "1c5373f6789bc556f26f4155c8ad03f50333bbd69110449ad7d2885af6b3d9e9",
    ],
    "np_free_ref.csv": [
        "494558f767a3abb89f90497c93bbf85a4bdf52f10bd5b84274b169ee9587f003",
        "7c9eee61d5f6344014866c9622f1f1a40afa7bb1e08a1df0f68410fae66906a0",
    ],
    "p2000.dat": [
        "f8901c3255680ad6347a14af8a4dddb77ce88424763e3c108c0752f6266d8138",
        "ace8c46314383ef044ebd63a766832449f52e68df61c0f18b420154a6b7e9855",
    ],
    "p700.dat": [
        "b237b59ae7681fed8e2eb067b0584874d7294a0585cfb75b3aa3625d5c9c5424",
        "4ad8e5b405d0e9a0eba3e4b1a4d5860ade32203efc7cbaba5eb903816765414e",
    ],
    "pac_free_ref_90.csv": [
        "af3d34defa61f27755a04b7023e56110ae0690275d9c87ec9d3a1122ce8949a9",
        "e5721ddbfdc5264172324730b4b12fb8824e80f2a92aafb24ec510f9e39d2c19",
    ],
    "pl.txt": [
        "71bfc9bf7df3419f5bddaac52912b376b97087189781b80bbbcea052fb15dd7c",
        "763cc8c16ceba6b34b350f57ef9e95eee79c1474fc8739f1fbfbc5157a8837e1",
    ],
    "pna.txt": [
        "75e2f1e602d0d8cda0d60d4cde5462edae56286d49a9856d90149cd62f79e33f",
        "64c8cd614cde53af3b28813277ff494fa8e4537a72e6ee18dd11c394e7aa77ee",
    ],
    "rivers.txt": [
        "e397a1c1f0788393b711235346b296adf33ce8f4cd97dd11d5f2a8f6e265b69c",
        "fc332d981ecb50d265eb0071aef6f79bbccb3ac272a8da93128fddfea444d107",
    ],
    "snow.month": [
        "a8025de98c8e394bcf82342dd3fc27c11cedf966f1c4ba49851ebafcc308a7d9",
        "e122a5b802ee48ad6865d3c055187d50bb1e335580d66a87457282620fc4216b",
    ],
    "w2000.dat": [
        "5b0fabf106dc1473f0a658baaced5245bc19e33a39c6d86294a3cf074ac0f5b4",
        "9a0ea59d453ef017954c5b1de77a83112edd7993b43a1c7d0e8bb5023071ff6d",
    ],
    "w700.dat": [
        "29114e2df7b856f88876f97ca4f073b5a04786ca86c0d643565a9f035046489b",
        "987ae01fdefdcd0ca067990d9f4f62662043d25d9ac5141b3de3d3fab95ccd87",
    ],
    "wp.txt": [
        "caf4446a127dfeaf8d97614d6398ed65d37fc5276b7e3750e2fddcb96477f2bc",
        "8d7f5ca90fceccf12f726ea9f34333989b59f1b9432e6138cb1813eaf15687ea",
    ],
}


def fetch(offline):
    RAW.mkdir(parents=True, exist_ok=True)
    for f, url in URL.items():
        p = RAW / f
        if p.exists():
            b = p.read_bytes()
        elif offline:
            raise FileNotFoundError(p)
        else:
            # A retried transfer to a pipe could concatenate a partial attempt.
            # Give curl a seekable output file and cache only the verified projection.
            with TemporaryDirectory(dir=OUT) as folder:
                dest = Path(folder) / "download"
                subprocess.run(
                    [
                        "curl",
                        "-q",
                        "-fsSL",
                        "--proto",
                        "=https",
                        "--proto-redir",
                        "=https",
                        "--max-filesize",
                        "26000000",
                        "--retry",
                        "2",
                        "--max-time",
                        "180",
                        "--output",
                        str(dest),
                        url,
                    ],
                    check=True,
                )
                b = extract(f, dest.read_bytes())
        if sha(b) != HASH[f][1]:
            raise ValueError(f"source mismatch {f}: {sha(b)}")
        if not p.exists():
            with p.open("xb") as output:
                output.write(b)


def lines(f):
    return (RAW / f).read_text(encoding="utf-8").splitlines()


def source(key, domain, name, creator, page, changes, files, terms):
    SOURCES[key] = dict(
        sourceId="clarity-nature-" + key,
        sourceName=name,
        domain=domain,
        creator=creator,
        url=page,
        license=terms,
        licenseUrl=page,
        transformations=changes,
        files=[
            dict(file=f, url=URL[f], sha256=HASH[f][1], initialDownloadSha256=HASH[f][0]) for f in files
        ],
    )


def groups(rows, key, value=lambda x: x):
    result = defaultdict(list)
    for r in rows:
        result[key(r)].append(value(r))
    return result


def rms(values):
    return math.sqrt(avg(v * v for v in values))


def slope(xy):
    x, y = zip(*xy)
    mx, my = avg(x), avg(y)
    return sum((a - mx) * (b - my) for a, b in zip(x, y)) / sum((a - mx) ** 2 for a in x)


def convert(s):
    try:
        return int(s)
    except ValueError:
        try:
            return float(s)
        except ValueError:
            return s


class Table:
    def __init__(self, key, fields, rows):
        self.key = key
        self.names = fields.split()
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator="\n")
        w.writerow(self.names)
        w.writerows(rows)
        self.text = buf.getvalue()
        reader = csv.reader(io.StringIO(self.text))
        row = namedtuple("Row", next(reader))
        self.d = [row(*map(convert, v)) for v in reader]

    def verify(self, tid, expected, sql):
        with closing(sqlite3.connect(":memory:")) as db:
            db.create_function("sqrt", 1, math.sqrt)
            db.create_function("pow", 2, math.pow)
            db.execute("CREATE TABLE t(" + ",".join(x + " numeric" for x in self.names) + ")")
            reader = csv.reader(io.StringIO(self.text))
            next(reader)
            db.executemany("INSERT INTO t VALUES(" + ",".join("?" * len(self.names)) + ")", reader)
            (result,) = db.execute(sql).fetchall()
        for (k, x), y in zip(expected.items(), result, strict=True):
            if not (x == y if type(x) is int else math.isclose(x, y, rel_tol=1e-11, abs_tol=1e-8)):
                raise ValueError((tid, k, x, y))

    def ask(self, expected, sql, body, *rubric):
        tid = f"n{len(CASES) + 1:02d}"
        question = (
            "用附件整表。区间默认含两端，除另有说明外，均值和比例按所指对象等权，比例用小数。按表中十进制值判界，中间不舍入。题设门槛是本次决策规则，满足即执行，否则不执行。"
            + body
            + "只返回单个 JSON 对象。数值键为 "
            + "、".join(expected)
            + "，另含字符串键 diagnosis。实际计数和编号须精确，其余绝对误差≤0.000001。"
            "在 diagnosis 中用中文结合数值比较并说明取舍，回答题中机制及局限问题。针对所讨论的解释或决策，设计独立观测或实验检验，说明对照方法及什么结果会推翻判断。"
        )
        raw = self.text.encode()
        if not (
            4 <= len(expected) <= 7
            and len(set(rubric)) == len(rubric) == 4
            and all(k in body for k in expected)
            and len(question) <= 1500
            and len(raw) < 12 * 1024**2
            and 0 < len(self.d) <= 500000
            and csv.Sniffer().has_header(self.text[:8192])
        ):
            raise ValueError(tid)
        self.verify(tid, expected, sql)
        (OUT / (tid + ".csv")).write_bytes(raw)
        CASES.append(
            dict(
                id=tid,
                **{k: SOURCES[self.key][k] for k in ("sourceId", "sourceName", "domain", "url")},
                csv=tid + ".csv",
                rows=len(self.d),
                sha256=sha(raw),
                question=question,
                questionSha256=sha(question.encode()),
                expected=expected,
                tolerance={k: 0 if type(v) is int else 1e-6 for k, v in expected.items()},
                rubric=(*rubric[:3], rubric[3] + "同等可证伪的独立检验亦可。"),
            )
        )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--offline", action="store_true")
    fetch(p.parse_args().offline)
    SOURCES.clear()
    CASES.clear()
    for fn in (river, snow, heat, tele, alt, bursts, lat, mass):
        fn()
    counts = Counter(c["sourceId"] for c in CASES)
    if (
        len(CASES) != 35
        or len(counts) != len(SOURCES)
        or len(counts) < 8
        or max(counts.values()) > 5
        or any(len({c[k] for c in CASES}) != 35 for k in ("sha256", "questionSha256"))
        or sorted(URL) != sorted(f["file"] for s in SOURCES.values() for f in s["files"])
    ):
        raise ValueError("invalid corpus")
    for s in SOURCES.values():
        s["tables"] = [
            {k: c[k] for k in ("id", "csv", "rows", "sha256", "questionSha256")}
            for c in CASES
            if c["sourceId"] == s["sourceId"]
        ]
    for f, d in (("manifest", CASES), ("provenance", list(SOURCES.values()))):
        (OUT / (f + ".json")).write_bytes(
            (json.dumps(d, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode()
        )
    print(len(CASES), "tasks,", len(counts), "sources,", sum(len(c["expected"]) for c in CASES), "metrics")


def river():
    source(
        "canyon",
        "河流水文",
        "Colorado River at Lees Ferry and near Grand Canyon, daily discharge",
        "USGS National Water Information System, 09380000 and 09402500",
        "https://waterdata.usgs.gov/monitoring-location/USGS-09380000/",
        "配对2000–2023两站日均流量。保留审定记录，标出估算值，按题切片。",
        ["rivers.txt"],
        "USGS public data. Credit USGS and retain qualifiers.",
    )
    stations = defaultdict(dict)
    for s in lines("rivers.txt"):
        _, site, day, v, q = s.split()
        if q not in ("A", "A:e"):
            raise ValueError(q)
        stations[site][date.fromisoformat(day)] = (int(v), int(q == "A:e"))
    u, v = stations["09380000"], stations["09402500"]
    if u.keys() != v.keys() or len(u) != 8766 or any(b for _, b in v.values()):
        raise ValueError("day coverage")
    data = [(j, t.year, t.month, t.day, u[t][0], v[t][0], u[t][1]) for j, t in enumerate(sorted(u), 1)]
    base = "科罗拉多河上站 Lees Ferry 与下站 Grand Canyon 附近日均流量 u、v（ft³/s），含审定估算值，j 为逐日连续序号。"
    t = Table("canyon", "j u v", ((j, x, y) for j, _, _, _, x, y, _ in data))

    def residual(k):
        return [r.v - t.d[i - k].u for i, r in enumerate(t.d) if i >= 2]

    errors = [rms(residual(k)) for k in range(3)]
    win = min(range(3), key=errors.__getitem__)
    t.ask(
        dict(
            same=errors[0],
            one=errors[1],
            two=errors[2],
            lag=win,
            bias=avg(residual(win)),
            tail=avg(abs(x) > 2000 for x in residual(win)),
        ),
        """with r as(select j,v-u a,v-lag(u) over(order by j) b,v-lag(u,2) over(order by j) c from t),
        d as(select 0 k,a e from r where j>=3 union all select 1,b from r where j>=3 union all select 2,c from r where j>=3),
        m as(select k,sqrt(avg(e*e)) s,avg(e) z,avg(abs(e)>2000) h from d group by k)
        select (select s from m where k=0),(select s from m where k=1),(select s from m where k=2),k,z,h from m order by s,k limit 1""",
        base
        + "固定下站 j≥3，误差为 v(j)−u(j−k)。报 k=0、1、2 日的均方根误差 same、one、two，取最小者的 k 为 lag（并列取小）。给该方案平均误差 bias、绝对误差>2000 的比例 tail。相对同步方案均方根误差下降≥20%且 tail≤0.08 才切换。能把 lag 当水团旅行时间吗？讨论支流影响。",
        "用同步对照计算相对改善并结合尾部判定是否改用滞后。",
        "区分流量波传播与水体平移，日均离散搜索无法确定精确旅行时间。",
        "指出侧向入流可提高下站流量或改变洪峰对应关系。",
        "以独立示踪、水位波或支流监测检验对应机制，说明哪种观测与假设相反。",
    )

    t = Table("canyon", "j yr mo u v", ((j, y, m, x, z) for j, y, m, _, x, z, _ in data))
    blocks = groups(t.d, lambda r: (r.yr, 7 <= r.mo <= 9))
    ratios = {(y, a): sum(r.v for r in z) / sum(r.u for r in z) - 1 for (y, a), z in blocks.items()}
    pairs = [(ratios[y, True], ratios[y, False]) for y in range(2000, 2024)]
    t.ask(
        dict(
            summer=avg(x for x, y in pairs),
            other=avg(y for x, y in pairs),
            wins=sum(x > y for x, y in pairs),
            robust=avg(sorted(x - y for x, y in pairs)[1:-1]),
            volume=sum(r.v - r.u for r in t.d) * 86400 * 0.028316846592 / 1e9,
        ),
        """with a as(select yr,mo between 7 and 9 g,sum(v)*1.0/sum(u)-1 r from t group by yr,g),
        b as(select x.r s,y.r w,x.r-y.r d from a x join a y using(yr) where x.g=1 and y.g=0)
        select avg(s),avg(w),sum(d>0),(sum(d)-max(d)-min(d))/(count(*)-2),
        (select sum(v-u)*86400*0.028316846592/1e9 from t) from b""",
        base
        + "用同日口径。每个公历年 yr 分夏季（mo=7至9）及其余日期，分别算 Σv/Σu−1。报两类跨年均值 summer、other，夏大于其余的年数 wins，逐年夏减其余后各删一个最大值和最小值的均值 robust。另报全时段下减上的净体积 volume（km³，每日86400秒，1 ft³=0.028316846592 m³）。wins≥16 且 robust≥0.01 才优先夏季加测支流。解释季节性来水假说与同日水量平衡的局限。",
        "核对配对胜年数和截尾差两项门槛作季节选择。",
        "说明夏季降雨或径流汇集可增加区间来水。",
        "解释传播跨界、河道蓄泄或测量偏差为何使净量不等于支流汇入量。",
        "提出分季独立支流测流或蓄量校正检验，并指出何种对比否定夏季增益。",
    )

    t = Table("canyon", "j yr u v est", ((j, y, x, z, e) for j, y, _, _, x, z, e in data))
    events = [
        (r, t.d[i + 1]) for i, r in enumerate(t.d[:-1]) if i and r.u >= 13500 and t.d[i - 1].u < 13500
    ]
    hit = [(r, p) for r, p in events if p.v >= 14000]
    t.ask(
        dict(
            entries=len(events),
            same=avg(r.v >= 14000 for r, p in events),
            nextday=len(hit) / len(events),
            clean=avg(p.v >= 14000 for r, p in events if not r.est and not t.d[r.j - 2].est),
            miss=avg(r.u - p.v for r, p in events if p.v < 14000),
            years=len(set(r.yr for r, p in events)),
        ),
        """with a as(select *,lag(u) over(order by j) f,lag(est) over(order by j) g,lead(v) over(order by j) b from t)
        select count(*),avg(v>=14000),avg(b>=14000),avg(b>=14000) filter(where est+g=0),avg(u-b) filter(where b<14000),count(distinct yr) from a where f<13500 and u>=13500 and b is not null""",
        base
        + "上站 est=1 是估算值。上站前一天<13500、当天≥13500 且有次日的日期为入段日，可跨公历年 yr。报入段日数 entries、所涉不同年份数 years、下站同日和次日各自≥14000 的比例 same、nextday。仅排除上站入段日或其前日为估算的事件后重算次日比例 clean。对原事件中次日下站低于14000者报入段日 u 减次日 v 的均值 miss。次日比例高于同日且 clean≥0.75 才改在次日采样。讨论洪峰衰减与重复触发。",
        "按两天命中率及去估算后的阈值选择窗口。",
        "说明河道扩散或蓄泄如何压低下游日均峰值。",
        "指出同一水文过程可多次跨线，入段日非独立洪水样本。",
        "在独立洪水中用更密集双站过程线检验，明确足以反驳衰减或次日优势的结果。",
    )

    t = Table("canyon", "j mo u v", ((j, m, x, z) for j, _, m, _, x, z, _ in data if j <= 4383))
    delta = [(b.mo, b.v - a.u) for a, b in pairwise(t.d)]
    z = groups(delta, lambda p: p[0], lambda p: p[1])
    m = max(z, key=lambda k: rms(z[k]))
    extreme = sorted(delta, key=lambda p: abs(p[1]), reverse=True)
    t.ask(
        dict(
            worst=m,
            local=rms(z[m]),
            signed=avg(z[m]),
            top=sum(x * x for _, x in extreme[:20]) / sum(x * x for _, x in delta),
            trim=rms(x for _, x in extreme[20:]),
        ),
        """with a as(select j,mo,v-lag(u) over(order by j) e from t),
        b as(select *,row_number() over(order by abs(e) desc,j) p from a where e is not null),
        m as(select mo,sqrt(avg(e*e)) s,avg(e) z from b group by mo)
        select mo,s,z,(select 1.0*sum(e*e) filter(where p<=20)/sum(e*e) from b),
        (select sqrt(avg(e*e)) from b where p>20) from m order by s desc,mo limit 1""",
        base
        + "2000–2011年，误差 e=v(j)−u(j−1)，缺前日则跳过。按下站月份 mo 合并所有年，找 e 均方根最大的月份 worst（并列取早），报其均方根 local 和均值 signed。把全部有效日按 |e| 降序、j 升序，报前20日占总误差平方和的比例 top 及其余日均方根 trim。top≥0.30 则先追查个例，否则优先在 worst 月布连续观测。解释为何有符号均值和均方根会不同，能否归因于仪器漂移？",
        "根据平方和集中度选择个例或连续观测并指出重点月份。",
        "说明异号抵消与少数大残差对平方损失的放大。",
        "给出可产生跨站误差的真实水文过程及其如何混淆漂移判断。",
        "提出独立流速断面、备用测站或等效检验并说明哪种结果推翻漂移或水文解释。",
    )

    t = Table("canyon", "j yr u v", ((j, y, x, z) for j, y, _, _, x, z, _ in data))
    pairs = [(a.u, b.v) for a, b in pairwise(t.d) if b.yr <= 2011]
    k = slope(pairs)
    c = avg(y - k * x for x, y in pairs)
    test = [(a.u, b.v) for a, b in pairwise(t.d) if b.yr > 2011]
    t.ask(
        dict(
            gain=k,
            offset=c,
            identity=rms(y - x for x, y in test),
            cal=rms(y - c - k * x for x, y in test),
            high=avg(y - c - k * x for x, y in test if x >= 16000),
            count_hi=sum(x >= 16000 for x, y in test),
        ),
        """with a as(select yr,lag(u) over(order by j) x,v y from t),
        b as(select (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) k,avg(y) q,avg(x) p from a where x is not null and yr<=2011),
        c as(select *,q-k*p d,y-q-k*(x-p) e from a,b where yr>=2012)
        select max(k),max(d),sqrt(avg((y-x)*(y-x))),sqrt(avg(e*e)),avg(e) filter(where x>=16000),sum(x>=16000) from c""",
        base
        + "跨年也配对 x=u(j−1)、y=v(j)，缺前日跳过。以下站年份 yr 划分。2000–2011 年等权最小二乘拟合 y=gain·x+offset，报 gain、offset。2012–2023 年算直接用 x 和上述拟合预测 y 的均方根误差 identity、cal，报测试集中 x≥16000 的对数 count_hi 与这些对的 y 减拟合预测均值 high。cal 比 identity 至少低5%且 |high|≤300 才部署。斜率能当水量传递率吗？讨论流量依赖的时滞。",
        "比较外推期相对误差降幅和高流量偏差作决定。",
        "区分条件回归斜率与体积守恒，考虑截距或上站测量误差。",
        "说明流速随流量变化如何使固定一日配对在高流量失配。",
        "用新时期分流量估计传播时差并对照残差，说明何种结果反驳时滞解释。",
    )


def snow():
    source(
        "snow",
        "冰冻圈",
        "Northern Hemisphere monthly snow cover extent",
        "Rutgers University Global Snow Lab, NOAA satellite snow charts",
        URL["snow.month"],
        "截取1972–2024完整月份，按原表顺序提取四列百万平方千米面积，按年、月重排。",
        ["snow.month"],
        "Public observation table. Credit Rutgers Global Snow Lab. No blanket redistribution license assumed.",
    )
    values = defaultdict(list)
    for line in lines("snow.month"):
        y, m, x = line.split(",")
        values[int(y), int(m)].append(float(x))
    if len(values) != 53 * 12 or any(len(v) != 4 for v in values.values()):
        raise ValueError("snow coverage")
    data = [(y, m, *v) for (y, m), v in sorted(values.items())]
    base = "北半球陆地月均积雪覆盖面积（百万 km²），yr 为年，mo 为月。"
    t = Table("snow", "yr mo nh", ((y, m, n) for y, m, n, *_ in data if m in (3, 6, 9)))
    spring = [(y, *(r.nh for r in v)) for y, v in groups(t.d, attrgetter("yr")).items()]

    def rate(i):
        return 10 * slope((v[0], v[i]) for v in spring)

    t.ask(
        dict(
            march=rate(1),
            june=rate(2),
            sept=rate(3),
            retreat=rate(1) - rate(2),
            recent=avg(a - b for y, a, b, c in spring if y >= 2005),
            early=avg(a - b for y, a, b, c in spring if y <= 1991),
        ),
        """with a as(select yr,sum(nh) filter(where mo=3) p,sum(nh) filter(where mo=6) q,sum(nh) filter(where mo=9) r from t group by yr),
        b as(select *,yr-1998 x from a)
        select 10*sum(x*p)/sum(x*x),10*sum(x*q)/sum(x*x),10*sum(x*r)/sum(x*x),10*sum(x*(p-q))/sum(x*x),
        avg(p-q) filter(where yr>=2005),avg(p-q) filter(where yr<=1991) from b""",
        base
        + "分别对3、6、9月的 nh 及同年3月减6月的面积差做带截距最小二乘时间回归，报每十年变化 march、june、sept、retreat。报该差在2005–2024和1972–1991均值 recent、early。retreat>0 且 recent>early 才增加春末消融观测。用各月趋势解释差值变化，能否推断融水量增加？",
        "核对差值趋势和两个时段均值选观测方案。",
        "分解三月起点与六月残雪的贡献，区分九月趋势与春季差值。",
        "说明面积变化未给出雪深或密度，无法直接推算融水量。",
        "用独立雪水当量或径流观测控制新降雪等因素，明确否定融水增加的结果。",
    )

    t = Table("snow", "yr mo eu am", ((y, m, e, a) for y, m, _, e, a, g in data))
    clim = {
        (m, k): avg(getattr(r, k) for r in t.d if r.mo == m and r.yr <= 2001)
        for m in range(1, 13)
        for k in ("eu", "am")
    }
    z = [(r.eu - clim[r.mo, "eu"], r.am - clim[r.mo, "am"]) for r in t.d if r.yr > 2001]
    t.ask(
        dict(
            both=sum(x < 0 and y < 0 for x, y in z),
            one=sum((x < 0) != (y < 0) for x, y in z),
            gross=avg(abs(x) + abs(y) for x, y in z),
            net=avg(abs(x + y) for x, y in z),
            hidden=sum(abs(x + y) < 0.5 and max(abs(x), abs(y)) >= 1 for x, y in z),
        ),
        """with a as(select mo,avg(eu) p,avg(am) q from t where yr<=2001 group by mo),
        b as(select eu-p x,am-q y from t join a using(mo) where yr>2001)
        select sum(x<0 and y<0),sum((x<0)<>(y<0)),avg(abs(x)+abs(y)),avg(abs(x+y)),sum(abs(x+y)<0.5 and max(abs(x),abs(y))>=1) from b""",
        base
        + "eu 是欧亚，am 是含格陵兰的北美。分别减本区1972–2001同月平均得 x、y。在2002–2024逐月计两者都负的月数 both、恰一者负的月数 one、|x|+|y| 的均值 gross、|x+y| 的均值 net，以及 |x+y|<0.5 且 max(|x|,|y|)≥1 的月数 hidden。net/gross<0.8 或 hidden≥8 则保留分区报告。解释跨区抵消，能否据此认定遥相关？",
        "依据绝对异常的保留比例和漏显月数判断是否分区。",
        "指出反号异常在相加后相互抵消，同号异常没有这种抵消。",
        "说明符号交错也可能来自独立天气或制图误差，不能确定跨区耦合。",
        "用独立环流场与新时段检验遥相关，给出模式不复现等反证。",
    )

    t = Table("snow", "yr mo am land", ((y, m, a, g) for y, m, n, e, a, g in data if m in (2, 8)))
    pairs = [(a, b) for a, b in zip(t.d[::2], t.d[1::2])]
    ratios = [(b.am / a.am, b.land / a.land, b.am - b.land, a.am - a.land) for a, b in pairs]
    t.ask(
        dict(
            all_ratio=avg(x for x, y, g, f in ratios),
            ex_ratio=avg(y for x, y, g, f in ratios),
            change=avg(x - y for x, y, g, f in ratios),
            cross=sum(y < 0.1 <= x for x, y, g, f in ratios),
            summer=avg(g for x, y, g, f in ratios),
            winter=avg(f for x, y, g, f in ratios),
        ),
        """with a as(select b.am/f.am x,b.land/f.land y,b.am-b.land g,f.am-f.land h from t f join t b using(yr) where f.mo=2 and b.mo=8)
        select avg(x),avg(y),avg(x-y),sum(y<.1 and x>=.1),avg(g),avg(h) from a""",
        base
        + "北美含格陵兰为 am、不含为 land。逐年算8月/同年2月面积比 X、Y（分别用 am、land）。报 X、Y、X−Y 的跨年均值 all_ratio、ex_ratio、change，Y<0.10≤X 的年数 cross。另报8月、2月各自 am−land 的跨年均值 summer、winter。若 cross 超过总年数一半，主大陆夏季残雪指标就单列。为什么相近的常量加到分子分母也会影响比率？这是否表示雪从冬季存留至夏季？",
        "用跨线年份占比决定是否单列并指出偏移方向。",
        "说明加近似固定的正面积把小于一的夏冬比向一拉。",
        "区分覆盖面积和同一批雪的存留，新降雪或常年冰雪都会混淆。",
        "提出独立逐像元时序或雪层年代检验，说明否定存留解释的观测。",
    )

    t = Table("snow", "yr mo nh eu am", ((y, m, n, e, a) for y, m, n, e, a, g in data if m in (10, 11, 12)))
    z = [
        (b.nh - a.nh, c.nh - b.nh, b.eu - a.eu, b.am - a.am)
        for a, b, c in zip(t.d[::3], t.d[1::3], t.d[2::3])
    ]
    t.ask(
        dict(
            first=avg(x for x, y, e, a in z),
            second=avg(y for x, y, e, a in z),
            earlier=sum(x > y for x, y, e, a in z),
            e_share=sum(e for x, y, e, a in z) / sum(x for x, y, e, a in z),
            contrast=avg(e - a for x, y, e, a in z if x > y) - avg(e - a for x, y, e, a in z if x <= y),
        ),
        """with a as(select b.nh-o.nh x,d.nh-b.nh y,b.eu-o.eu-b.am+o.am z,b.eu-o.eu e
        from t o join t b using(yr) join t d using(yr) where o.mo=10 and b.mo=11 and d.mo=12)
        select avg(x),avg(y),sum(x>y),sum(e)/sum(x),avg(z) filter(where x>y)-avg(z) filter(where x<=y) from a""",
        base
        + "nh 是北半球，eu 是欧亚，am 是含格陵兰的北美。每年算 nh 的11月减10月 X、12月减11月 Y，以及 eu、am 各自11月减10月 E、A。报 X、Y 均值 first、second，X>Y 年数 earlier，ΣE/ΣX 为 e_share，E−A 在 X>Y 组的均值减其余组均值为 contrast。若 X>Y 的年份过半且 e_share>0.55 则优先欧亚10至11月加测。讨论积雪扩展的物理限制与用 X 分组的选择效应。",
        "核对年频数和欧亚累计贡献门槛，说明选择区域和月份。",
        "解释气温、降雪和剩余无雪陆地中至少一项如何限制后期扩展。",
        "说明 X 含 E 与 A 且共享11月信息，分组后的反差不能证明区域因果驱动。",
        "用独立雪线和气象资料控制可覆盖面积或气温，说明哪种结果反驳所述限制机制。",
    )


def heat():
    files = sorted(f for f in URL if f.endswith(".dat"))
    source(
        "ohc",
        "物理海洋学",
        "Global Ocean Heat and Salt Content, annual basin heat content",
        "NOAA NCEI Ocean Climate Laboratory",
        "https://www.ncei.noaa.gov/access/global-ocean-heat-content/basin_heat_data.html",
        "1955–2024年0–700 m和2005–2024年0–2000 m。保留热含量距平与标准误，年份取年中时间的整数部分。",
        files,
        "Public NOAA observational analysis. Credit NOAA NCEI and the original data contributors.",
    )
    a = {}
    for f in files:
        for s in lines(f)[1:]:
            y, *v = map(float, s.split())
            a[f[0], int(f[1:-4]), int(y)] = v
    base = "各列热含量均为年距平（10²² J），yr 为公历年。"
    t = Table(
        "ohc", "yr upper total", ((y, a["w", 700, y][0], a["w", 2000, y][0]) for y in range(2005, 2025))
    )
    x = slope((r.yr, r.upper) for r in t.d)
    y = slope((r.yr, r.total) for r in t.d)
    t.ask(
        dict(
            shallow=x,
            deep=y - x,
            share=(y - x) / y,
            flux=y * 1e22 / (365.25 * 86400 * 5.10e14),
            reverse=sum((s.upper - r.upper) * (s.total - r.total) < 0 for r, s in pairwise(t.d)),
            trimmed=slope((r.yr, r.total - r.upper) for r in t.d[1:-1]),
        ),
        """with a as(select *,yr-2014.5 z,total-upper d,lag(total) over(order by yr) f,lag(upper) over(order by yr) g from t),
        b as(select sum(z*upper)/sum(z*z) u,sum(z*d)/sum(z*z) l,sum(z*total)/sum(z*z) h,sum((total-f)*(upper-g)<0) k,
        sum(z*d) filter(where yr between 2006 and 2023)/sum(z*z) filter(where yr between 2006 and 2023) r from a)
        select u,l,l/h,h*1e22/365.25/86400/5.10e14,k,r from b""",
        base
        + "全球海洋 upper 为0–700 m，total 为0–2000 m。分别对 upper、total−upper 做带截距等权线性时间回归，报年斜率 shallow、deep 及 deep 占总斜率比例 share。总斜率按地球面积5.10×10¹⁴ m²、年长365.25×86400秒折算为 W/m² 报 flux。相邻年 upper 与 total 增量异号（乘积<0）对数 reverse，删首末年后重拟 deep 报 trimmed。share≥0.2 且 trimmed>0 才增加深层采样。讨论能量收支边界和分层相减误差。",
        "用深层斜率占比及删端点结果决定是否增加深层采样。",
        "指出面积归一化热储变化不涵盖更深海、陆地、冰或大气，不能直接等同整地球能量不平衡。",
        "指出两积分层共享上层及其观测误差，相减不应默认误差独立。",
        "以独立深层重复剖面等检验，说明何种变化反驳深层持续增热。",
    )

    t = Table(
        "ohc", "yr basin heat se", ((y, b, *a[b, 700, y][:2]) for b in "api" for y in range(1955, 2025))
    )
    z = groups(t.d, attrgetter("basin"))
    diff = {b: avg(r.heat for r in v[-10:]) - avg(r.heat for r in v[:10]) for b, v in z.items()}
    u = {b: math.sqrt(sum(r.se**2 for r in v[:10] + v[-10:])) / 10 for b, v in z.items()}
    t.ask(
        dict(
            atl=diff["a"],
            pac=diff["p"],
            ind=diff["i"],
            za=diff["a"] / u["a"],
            zp=diff["p"] / u["p"],
            zi=diff["i"] / u["i"],
        ),
        """with a as(select basin,sum(case when yr>=2015 then heat else -heat end)/10 d,sqrt(sum(se*se))/10 u from t
        where yr<=1964 or yr>=2015 group by basin)
        select max(d) filter(where basin='a'),max(d) filter(where basin='p'),max(d) filter(where basin='i'),
        max(d/u) filter(where basin='a'),max(d/u) filter(where basin='p'),max(d/u) filter(where basin='i') from a""",
        base
        + "0–700 m 各海盆 basin 的 heat 和年标准误 se 同单位。算2015–2024均值减1955–1964均值 D，报大西洋 a、太平洋 p、印度洋 i 的 atl、pac、ind。暂按年误差独立，取两段共20项 se 平方和开方除10为 U，按上述次序报 D/U 的 za、zp、zi。复测资源优先投给 D 最大者，另说明按 D/U 排首是否相同。解释两种排序的物理含义与独立假设风险。",
        "明确绝对变化优先的海盆，比较标准化后的首位。",
        "区分积分储热量与相对测量精度，海盆面积或体积影响前者。",
        "说明跨年同向系统误差或相关误差影响 U，D/U 不是完整的气候显著性检验。",
        "提出异源仪器或独立航次的海盆对比，并说明何种结果推翻排名。",
    )

    t = Table(
        "ohc", "yr north south", ((y, a["w", 700, y][2], a["w", 700, y][4]) for y in range(1955, 2025))
    )
    contrast = [(r.yr, r.south - r.north) for r in t.d]
    t.ask(
        dict(
            first=slope(contrast[:35]),
            last=slope(contrast[35:]),
            gap=avg(z for y, z in contrast[-10:]) - avg(z for y, z in contrast[:10]),
            opposed=sum((b.north - a.north) * (b.south - a.south) < 0 for a, b in pairwise(t.d)),
            ratio=sum(abs(b.north + b.south - a.north - a.south) for a, b in pairwise(t.d))
            / sum(abs(b.north - a.north) + abs(b.south - a.south) for a, b in pairwise(t.d)),
        ),
        """with a as(select *,south-north d,yr-case when yr<1990 then 1972 else 2007 end x,
        round(north-lag(north) over(order by yr),3) u,round(south-lag(south) over(order by yr),3) v from t)
        select sum(x*d) filter(where yr<1990)/sum(x*x) filter(where yr<1990),
        sum(x*d) filter(where yr>=1990)/sum(x*x) filter(where yr>=1990),
        avg(d) filter(where yr>=2015)-avg(d) filter(where yr<=1964),sum(u*v<0),sum(abs(u+v))/sum(abs(u)+abs(v)) from a""",
        base
        + "north、south 为0–700 m 的北、南半球海洋。对 south−north 分别在1955–1989和1990–2024带截距等权回归，报年斜率 first、last，另报该差的2015–2024均值减1955–1964均值 gap。全部相邻年以两半球增量为 u、v，报 uv<0 对数 opposed 和 Σ|u+v|/Σ(|u|+|v|) 为 ratio。ratio<0.85 则保留分半球监测。反向增量能说明跨赤道热输送吗？讨论时间尺度与其他过程。",
        "根据保留比决定是否分区，并区分年际抵消与分段长期变化。",
        "说明跨赤道热通量可使两侧储热变化相反，但需热量收支约束。",
        "指出区域表面热通量或穿过700米界面的交换也能导致反向变化。",
        "独立测量跨赤道输送与其他收支项，说明何种收支表现否定输送主导。",
    )

    t = Table(
        "ohc",
        "yr basin upper total",
        ((y, b, a[b, 700, y][0], a[b, 2000, y][0]) for b in "api" for y in range(2005, 2025)),
    )
    z = groups(t.d, attrgetter("basin"))

    # Test signs in integer units to keep exact zero changes.
    def deep(r):
        return round(r.total * 1000) - round(r.upper * 1000)

    gain = {b: [(deep(y) - deep(x)) / 1000 for x, y in pairwise(v)] for b, v in z.items()}
    joint = list(zip(*gain.values()))
    t.ask(
        dict(
            allpos=sum(min(v) > 0 for v in joint),
            netpos=sum(sum(round(x * 1000) for x in v) > 0 for v in joint),
            at=sum(gain["a"]),
            pa=sum(gain["p"]),
            io=sum(gain["i"]),
            cancel=avg(sum(map(abs, v)) - abs(sum(v)) for v in joint),
        ),
        """with a as(select yr,basin,round(1000*(total-upper-lag(total-upper) over(partition by basin order by yr))) d from t),
        b as(select yr,min(d)>0 h,sum(d)>0 k,max(d) filter(where basin='a') p,max(d) filter(where basin='p') q,
        max(d) filter(where basin='i') r,sum(abs(d))-abs(sum(d)) c from a where d is not null group by yr)
        select sum(h),sum(k),sum(p)/1000,sum(q)/1000,sum(r)/1000,avg(c)/1000 from b""",
        base
        + "大西洋 a、太平洋 p、印度洋 i 分别以 total（0–2000 m）减 upper（0–700 m）得深层序列。每年相对上年在各盆内作差，得增量三元组。报三项均严格为正的年数 allpos、三项和严格为正的年数 netpos，各盆增量累加 at、pa、io（按 a、p、i），以及逐年三项绝对值之和减三项和的绝对值的跨年均值 cancel。allpos/netpos≥0.7 才用合计增加指示三盆同步增加。讨论海盆再分配和采样误差。",
        "按合计增加时同步增加的条件比例选择是否采用。",
        "解释正负抵消和海盆间热再分配可在净增长下掩盖局部降温。",
        "说明稀疏剖面或插值误差如何影响年度差分的符号。",
        "用独立重复断面或通量闭合检验同步性，明确足以推翻选择或解释的结果。",
    )


def tele():
    files = ["nao.txt", "pna.txt", "wp.txt"]
    source(
        "cpc",
        "大气环流",
        "Northern Hemisphere monthly teleconnection indices, NAO / PNA / WP",
        "NOAA CPC via NOAA PSL",
        "https://www.cpc.ncep.noaa.gov/data/teledoc/teleindcalc.shtml",
        "保留1950–2024逐月指数，按公历年月合并。来自观测同化高度场的统计指数。",
        files,
        "Public NOAA monthly analyses. Credit CPC and PSL.",
    )
    a = defaultdict(list)
    for f in files:
        for s in lines(f):
            y, *v = s.split()
            for m, x in enumerate(v, 1):
                a[int(y), m].append(float(x))
    if len(a) != 900 or any(len(v) != 3 or min(v) < -9 for v in a.values()):
        raise ValueError("incomplete indices")
    data = [(y, m, *v) for (y, m), v in sorted(a.items())]
    base = "逐月标准化环流指数（无量纲），yr、mo 为公历年、月。"
    t = Table("cpc", "yr mo nao", ((y, m, n) for y, m, n, p, w in data if m in (1, 2, 12)))
    z = groups(t.d, lambda r: r.yr + (r.mo == 12), lambda r: round(100 * r.nao))
    full = [v for v in z.values() if len(v) == 3]
    high = [v for v in full if sum(v) >= 150]
    low = [v for v in full if sum(v) <= -150]
    t.ask(
        dict(
            complete=len(full),
            pos=len(high),
            neg=len(low),
            stable_p=avg(min(v) > 0 for v in high),
            stable_n=avg(max(v) < 0 for v in low),
            swing=avg((max(v) - min(v)) / 100 for v in full if abs(sum(v)) < 150),
        ),
        """with a as(select yr+(mo=12) w,sum(round(nao*100)) s,min(nao) l,max(nao) h from t group by w having count(*)=3)
        select count(*),sum(s>=150),sum(s<=-150),avg(l>0) filter(where s>=150),avg(h<0) filter(where s<=-150),
        avg(h-l) filter(where abs(s)<150) from a""",
        base
        + "北大西洋涛动 nao。冬季为上一年12月和本年1、2月，限完整冬季，报个数 complete。这三个月的均值≥0.5 为正冬、≤−0.5 为负冬，报各自个数 pos、neg。正冬三个月全严格正、负冬三个月全严格负的组内比例 stable_p、stable_n。报其余冬季逐冬极差的均值 swing。两比例均≥0.8 才用冬均符号代表这两类冬季的持续位相。讨论弱冬波动和风暴路径解释。",
        "按两组同号比例判断强冬能否用一个符号概括。",
        "说明弱冬均值可由相反月异常抵消，联系月内或月间变化。",
        "解释北大西洋压力或高度梯度变化如何影响西风或风暴路径，指出指数无法定位单次风暴。",
        "用独立风场或风暴轨迹检验分月持续性，明确什么表现反驳解释。",
    )

    t = Table("cpc", "yr mo pna wp", ((y, m, p, w) for y, m, n, p, w in data))
    cases = [(r, s) for r, s in pairwise(t.d) if abs(r.wp) >= 1]
    x = [(r, s) for r, s in cases if r.wp >= 1]
    y = [(r, s) for r, s in cases if r.wp <= -1]

    def spread(z):
        return avg(s.pna for r, s in z if r.wp > 0) - avg(s.pna for r, s in z if r.wp < 0)

    t.ask(
        dict(
            plus=len(x),
            minus=len(y),
            same=avg(r.pna for r, s in x) - avg(r.pna for r, s in y),
            lead=spread(cases),
            cold=spread([(r, s) for r, s in cases if r.mo in (11, 12, 1, 2, 3)]),
            warm=spread([(r, s) for r, s in cases if 4 <= r.mo <= 10]),
        ),
        """with a as(select *,lead(pna) over(order by yr,mo) p from t), b as(select *,mo between 4 and 10 w from a where abs(wp)>=1 and p is not null)
        select sum(wp>0),sum(wp<0),avg(pna) filter(where wp>0)-avg(pna) filter(where wp<0),
        avg(p) filter(where wp>0)-avg(p) filter(where wp<0),
        avg(p) filter(where wp>0 and not w)-avg(p) filter(where wp<0 and not w),
        avg(p) filter(where wp>0 and w)-avg(p) filter(where wp<0 and w) from b""",
        base
        + "西太平洋型 wp、太平洋北美型 pna。仅对有下月的当月，wp≥1 和 wp≤−1 分别入正负组（可跨年），报组大小 plus、minus。正组均值减负组均值，分别对当月 pna 和下月 pna 算 same、lead。按当月在11至次年3月或4至10月拆分，各重算下月差 cold、warm。两季差同号且均非零且 |lead|≥0.25 才保留跨季先导假说。解释大气波动联系以及同时相关的混淆。",
        "检验两季方向和先导差幅度，给出是否继续验证的选择。",
        "说明急流或行星波传播如何联系西太平洋与北美的环流。",
        "结合同时差与滞后差，指出持续性或共同强迫可制造表面领先。",
        "在独立年份控制当期 pna 或共同强迫后检验增量预测，明确反证。",
    )

    t = Table("cpc", "yr mo pna", ((y, m, p) for y, m, n, p, w in data))
    pairs = list(pairwise(t.d))
    train = [(r.pna, s.pna) for r, s in pairs if s.yr <= 1989]
    k = sum(x * y for x, y in train) / sum(x * x for x, y in train)
    test = [(r.pna, s.pna) for r, s in pairs if s.yr >= 1990]
    t.ask(
        dict(
            phi=k,
            zero=rms(y for x, y in test),
            persist=rms(y - x for x, y in test),
            model=rms(y - k * x for x, y in test),
            strong=avg(abs(y - k * x) for x, y in test if abs(x) >= 1.5),
            opposite=avg(x * y < 0 for x, y in test if abs(x) >= 1.5),
        ),
        """with a as(select yr,pna y,lag(pna) over(order by yr,mo) x from t),
        b as(select sum(x*y)/sum(x*x) k from a where yr<=1989),
        c as(select *,y-k*x e from a,b where yr>=1990)
        select max(k),sqrt(avg(y*y)),sqrt(avg((y-x)*(y-x))),sqrt(avg(e*e)),
        avg(abs(e)) filter(where abs(x)>=1.5),avg(x*y<0) filter(where abs(x)>=1.5) from c""",
        base
        + "太平洋北美型 pna，x 为上月值，y 为当月值，可跨年，全表首月跳过。用当月在1950–1989的数据拟合无截距 y=phi·x（等权最小二乘），报 phi。对当月在1990–2024的记录，报预报为0、x、phi·x 的均方根误差 zero、persist、model。测试期 |x|≥1.5 子集中报拟合预报平均绝对误差 strong 和 xy<0 比例 opposite。model 比另两者均至少低3%才采用。解释均值回归和强位相翻转，能否推出没有更短期记忆？",
        "以两个测试期基准分别核对降幅后取舍。",
        "结合系数说明异常衰减或均值回归与直接持续预报的区别。",
        "说明月均化可掩盖天气尺度持续性，强信号反向率不等于无短期记忆。",
        "用独立逐日高度场做多提前量验证，给出反驳记忆判断的误差或相关表现。",
    )

    t = Table("cpc", "yr mo nao pna wp", data)

    def classify(r):
        return sum(abs(x) >= 1.25 for x in r[2:])

    kinds = [classify(r) for r in t.d]
    p, q, r = [avg(abs(v[j]) >= 1.25 for v in t.d) for j in (2, 3, 4)]
    t.ask(
        dict(
            compound=sum(k >= 2 for k in kinds),
            triple=sum(k == 3 for k in kinds),
            independent=p * q + p * r + q * r - 2 * p * q * r,
            actual=avg(k >= 2 for k in kinds),
            runs=sum(b >= 2 and a < 2 for a, b in pairwise([0] + kinds)),
            winter=avg(k >= 2 for v, k in zip(t.d, kinds) if v.mo in (12, 1, 2)),
        ),
        """with a as(select *,abs(nao)>=1.25 x,abs(pna)>=1.25 y,abs(wp)>=1.25 z from t),
        b as(select *,x+y+z k,lag(x+y+z,1,0) over(order by yr,mo) f from a),
        c as(select avg(x) p,avg(y) q,avg(z) r from a)
        select sum(k>=2),sum(k=3),max(p*q+(p+q)*r-2*p*q*r),avg(k>=2),sum(k>=2 and f<2),avg(k>=2) filter(where mo in(12,1,2)) from b,c""",
        base
        + "北大西洋涛动 nao、太平洋北美型 pna、西太平洋型 wp，绝对值≥1.25 算强。至少两项强为复合月，报其月数 compound、全三强月数 triple。以全表各项强频率为三个独立伯努利概率，算至少两强概率 independent 和实测比例 actual。报跨年不断开的连续复合月段数 runs（单月也算）及12、1、2月合并后的复合比例 winter。actual/independent 在0.9至1.1才允许用独立近似估计全年频率。讨论季节性与聚集对解释的影响。",
        "按实测与独立概率之比决定是否近似全年频率，避免据接近就断言独立。",
        "结合冬季比例说明共同的季节背景或急流状态能改变复合频率。",
        "结合月数与段数解释相邻月相关会影响独立样本量。",
        "在独立时期按月份分层并保留时间相关性复核，指出何种差异反驳独立近似。",
    )


def alt():
    files = sorted(f for f in URL if f.endswith(".csv"))
    source(
        "lsa",
        "卫星测高",
        "Radar Altimeter Database System sea level anomaly time series",
        "Altimetry data are provided by NOAA Laboratory for Satellite Altimetry.",
        "https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/LSA_SLR_timeseries.php",
        "截取1993–2024，以十进制年、任务编号展开非空测高值，保留同历元的双任务记录。数据未经冰后均衡调整。",
        files,
        "Include the NOAA Laboratory for Satellite Altimetry acknowledgement in publications, presentations and web pages.",
    )

    def load(name):
        return {
            (float(time), j): float(x)
            for time, *v in csv.reader(lines(name + ".csv")[1:])
            for j, x in enumerate(v, 1)
            if x
        }

    free = load("gbl_free_ref_90")
    kept = load("gbl_keep_ref_90")
    cut = load("gbl_free_all_66")
    if not free.keys() == kept.keys() == cut.keys():
        raise ValueError("misaligned missions")
    base = "卫星海平面异常（mm，未做冰后均衡调整），time 是十进制年，sat 从1到5依次为 TOPEX/Poseidon、Jason-1、2、3 和 Sentinel-6MF。"
    t = Table("lsa", "time sat sla", ((k, j, v) for (k, j), v in free.items()))
    align = [
        sorted(v, key=attrgetter("sat")) for v in groups(t.d, attrgetter("time")).values() if len(v) == 2
    ]
    offsets = groups(align, lambda p: p[0].sat, lambda p: p[1].sla - p[0].sla)
    t.ask(
        dict(
            pairs=len(align),
            pair12=avg(offsets[1]),
            pair23=avg(offsets[2]),
            pair34=avg(offsets[3]),
            pair45=avg(offsets[4]),
            pooled=avg(b.sla - a.sla for a, b in align),
            balanced=avg(map(avg, offsets.values())),
        ),
        """with d as(select a.sat s,b.sla-a.sla x from t a join t b on a.time=b.time and a.sat<b.sat),
        m as(select s,avg(x) v from d group by s)
        select count(*),avg(x) filter(where s=1),avg(x) filter(where s=2),avg(x) filter(where s=3),avg(x) filter(where s=4),
        avg(x),(select avg(v) from m) from d""",
        base
        + "sla 是去年度信号的全球均值。仅取 time 完全相同的跨任务对，报对数 pairs。按新减旧算四次接续的均值 pair12、pair23、pair34、pair45，以及所有对等权均值 pooled、四个均值的等权平均 balanced。若四个接续均值的极差>1 mm 就分段复核，否则只核对共同偏移。解释两种加权与偏移的可能来源，能否认定仪器漂移？",
        "按四段极差确定复核方式并区分组内偏移方向。",
        "说明重叠对数不均使逐对平均和逐段平均权重不同。",
        "区分零点差和时间漂移，指出轨道或海况采样差异也可导致偏差。",
        "用独立交叉点、浮标或经垂向运动校正的验潮资料检验，明确漂移反证。",
    )
    t = Table("lsa", "time sat raw filt", ((k, j, kept[k, j], v) for (k, j), v in free.items()))
    z = groups(t.d, attrgetter("time"))
    h = [(s, avg(r.raw for r in v), avg(r.filt for r in v)) for s, v in z.items()]
    q = groups(h, lambda v: int((v[0] % 1) * 4) + 1, lambda v: v[1] - v[2])
    u = {k: avg(v) for k, v in q.items()}
    t.ask(
        dict(
            epochs=len(h),
            peak=max(u, key=u.get),
            span=max(u.values()) - min(u.values()),
            annual=rms(a - b for s, a, b in h),
            rawfit=slope((s, a) for s, a, b in h),
            cleanfit=slope((s, b) for s, a, b in h),
        ),
        """with a as(select time-2009 x,avg(raw) r,avg(filt) f,1+cast(4*(time-cast(time as int)) as int) q from t group by time),
        b as(select q,avg(r-f) g from a group by q)
        select count(*),(select q from b order by g desc,q limit 1),(select max(g)-min(g) from b),sqrt(avg((r-f)*(r-f))),
        (avg(x*r)-avg(x)*avg(r))/(avg(x*x)-avg(x)*avg(x)),(avg(x*f)-avg(x)*avg(f))/(avg(x*x)-avg(x)*avg(x)) from a""",
        base
        + "全球值 raw 保留、filt 去除年度信号。先将 time 相同的记录各列取均值，报历元数 epochs。用 time 小数部分乘4向下取整再加1分四段。报 raw−filt 段均值最高的段号 peak（并列取小）、四段均值极差 span 和全部历元差值均方根 annual。将两列分别对原 time 做带截距等权线性回归，报斜率 rawfit、cleanfit（mm/年）。两斜率差绝对值≤0.05 就允许以 raw 估计长期斜率。能否据此也忽略短期季节项？讨论采样不均。",
        "对比趋势差与门槛，分开作长期和短期判断。",
        "结合段差或均方根，说明储水、热膨胀等年度变化可在长期大致抵消。",
        "说明季节采样不均、缺测或截断可令年度信号混入趋势。",
        "用新时段完整季节观测及抽稀对照检验，给出推翻忽略年度项的偏差表现。",
    )

    t = Table("lsa", "time sat globe belt", ((k, j, v, cut[k, j]) for (k, j), v in free.items()))
    z = groups(t.d, lambda r: int(r.time), lambda r: r.belt - r.globe)
    series = [(y, avg(v)) for y, v in sorted(z.items())]
    peak = max(series, key=lambda p: abs(p[1]))
    t.ask(
        dict(
            early=avg(v for y, v in series[:16]),
            late=avg(v for y, v in series[16:]),
            trend=slope(series),
            largest=peak[0],
            signed=peak[1],
            spread=rms(v for y, v in series),
        ),
        """with a as(select cast(time as int) y,avg(belt-globe) d from t group by y)
        select avg(d) filter(where y<2009),avg(d) filter(where y>=2009),sum((y-2008.5)*d)/sum(pow(y-2008.5,2)),
        (select y from a order by abs(d) desc,y limit 1),(select d from a order by abs(d) desc,y limit 1),sqrt(avg(d*d)) from a""",
        base
        + "globe 是全球产品，belt 是限南北纬66°之间的产品，均去年度信号。按 time 整数部分分年，年内逐行等权（同一 time 的多行保留）平均 belt−globe 得 D。报1993–2008和2009–2024的年均 D 为 early、late，全年序列 D 对年份的带截距等权斜率 trend（mm/年）、|D| 最大的年份 largest（并列取早）、当年 D 为 signed，全部 D 均方根 spread。|trend|≤0.05 且 spread≤1 才允许替代。差能否当极区均值？讨论空间权重和仪器覆盖。",
        "以年差趋势和均方根共同决定是否替代。",
        "说明总平均含低纬部分，简单相减缺少面积权重与共同基准，不能恢复极区平均。",
        "说明轨道覆盖、海冰或反演有效率会使两产品采样集合不同。",
        "以独立高纬测高或共掩膜重算对照新资料，给出否定替代或空间解释的结果。",
    )

    t = Table(
        "lsa",
        "time sat zone sla",
        (
            (k, j, b, v)
            for b, name in (("N", "np_free_ref"), ("P", "pac_free_ref_90"))
            for (k, j), v in load(name).items()
        ),
    )
    a = groups(t.d, lambda r: (int(r.time), r.zone), lambda r: r.sla)
    pairs = [(avg(a[y, "N"]), avg(a[y, "P"])) for y in range(1993, 2025)]
    delta = [(x - a, y - b) for (a, b), (x, y) in pairwise(pairs)]
    k = slope(delta)
    c = avg(y - k * x for x, y in delta)
    t.ask(
        dict(
            gain=k,
            offset=c,
            rmse=rms(y - x for x, y in delta),
            model=rms(y - k * x - c for x, y in delta),
            reverse=sum(x * y < 0 for x, y in delta),
            scale=rms(x for x, y in delta) / rms(y for x, y in delta),
        ),
        """with a as(select cast(time as int) yr,avg(sla) filter(where zone='N') n,avg(sla) filter(where zone='P') p from t group by yr),
        b as(select n-lag(n) over(order by yr) x,p-lag(p) over(order by yr) y from a),
        c as(select (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) k,avg(x) u,avg(y) v from b)
        select max(k),max(v-k*u),sqrt(avg(pow(y-x,2))),sqrt(avg(pow(y-v-k*(x-u),2))),sum(x*y<0),sqrt(sum(x*x)/sum(y*y)) from b,c where x is not null""",
        base
        + "sla 已去年度信号。按 time 整数年份和 zone 分别取逐行等权年均（不合并同 time），再各自做本年减上年，北太平洋 N 的差为 x，整个太平洋 P 的差为 y，同年配对。等权最小二乘拟合 y=gain·x+offset，报 gain、offset。报 y−x 与拟合残差的均方根 rmse、model，xy<0 年数 reverse，x 均方根除 y 均方根 scale。model 较 rmse 至少降20%才进入后续验证。讨论海区嵌套和区域动力，能否立即用北部代理全盆？",
        "核对拟合相对改善，区分入选后续验证与直接部署。",
        "指出北太平洋是全盆一部分，共享测量或空间重叠造成相关。",
        "说明风应力、洋流再分配或热膨胀差异能使区域增量振幅或符号不同。",
        "用留出时期及独立南部观测等检验空间外推，明确推翻代理假说的结果。",
    )


def bursts():
    files = ["grb.txt", "pl.txt", "fl.txt"]
    source(
        "bat",
        "瞬变天文学",
        "Swift/BAT GRB Catalog, general and T100 spectra",
        "Swift Team, NASA GSFC. Lien et al. 2016, ApJ 829, 7",
        "https://swift.gsfc.nasa.gov/results/batgrbcat/index_tables.html",
        "按GRB名合并2004–2024事件。逐题保留所需有效记录，移除缺测或非有限值。能量注量使用T100单幂律拟合，要求归一化系数>0且所用三段注量均>10⁻¹¹ erg/cm²。谱指数上下限分析限区间严格包围估计值的记录。",
        files,
        "Public Swift catalog. Cite the Swift team and Lien et al., doi:10.3847/0004-637X/829/1/7.",
    )

    def unpack(f):
        records = [list(map(str.strip, line.split("|"))) for line in lines(f)]
        if len(records) != len({r[0] for r in records}):
            raise ValueError(f)
        return {r[0]: r for r in records}

    general, pl, fl = map(unpack, files)
    if not general.keys() == pl.keys() == fl.keys():
        raise ValueError("unmatched GRBs")

    def values(row, *idx):
        return tuple(float(row[i]) if row[i] != "N/A" else math.nan for i in idx)

    def valid(rows):
        return [r for r in rows if all(math.isfinite(v) and v > 0 for v in r[1:])]

    base = "每行一个 Swift/BAT 伽马暴。"
    t = Table("bat", "grb t90 err t50", valid((k, *values(g, 8, 9, 10)) for k, g in general.items()))
    a = [r for r in t.d if r.t90 <= 2]
    b = [r for r in t.d if r.t90 + r.err <= 2]
    t.ask(
        dict(
            nominal=len(a),
            firm=len(b),
            straddle=sum(r.t90 - r.err <= 2 < r.t90 + r.err for r in t.d),
            compact=avg(r.t50 / r.t90 for r in b),
            edge=avg(r.t50 / r.t90 for r in a if r not in b),
            cost=1 - len(b) / len(a),
        ),
        """select sum(t90<=2),sum(t90+err<=2),sum(t90-err<=2 and t90+err>2),
        avg(t50/t90) filter(where t90+err<=2),avg(t50/t90) filter(where t90<=2 and t90+err>2),
        avg(t90+err>2) filter(where t90<=2) from t""",
        base
        + "t90、t50 分别为累计信号5%至95%、25%至75%的时长，err 为 t90 误差幅度，单位秒。报名义短暴 t90≤2 的个数 nominal、稳健短暴 t90+err≤2 的个数 firm、全表满足 t90−err≤2<t90+err 的个数 straddle。报稳健组与名义中非稳健组 t50/t90 的各自均值 compact、edge，报名义组被稳健规则剔除的比例 cost。cost≤0.20 才只跟踪稳健组。解释核心和尾部结构，能否按此判前身星？",
        "结合损失比例和边界事件数量说明跟踪取舍。",
        "说明较小的时长比意味着中间一半信号相对集中或外部尾段较长，结合两组比较。",
        "指出观测能段、弱尾探测或红移可改变时长分类，不能据此唯一判源。",
        "用独立宽带时序或宿主及伴随辐射观测核验，给出反驳分类解释的结果。",
    )

    rows = []
    for k, g in general.items():
        (x,) = values(g, 8)
        a, lo, hi, p = values(pl[k], 2, 3, 4, 11)
        if x > 0 and lo < a < hi and 0 <= p <= 1:
            rows.append((k, x, a, lo, hi, p))
    t = Table("bat", "grb dur alpha lo hi prob", rows)
    x = [r for r in t.d if r.dur <= 2]
    y = [r for r in t.d if r.dur > 2]

    def rate(v):
        return avg(r.lo > -1.5 for r in v if r.prob >= 0.05)

    t.ask(
        dict(
            short=avg(r.alpha for r in x),
            long=avg(r.alpha for r in y),
            hard_s=rate(x),
            hard_l=rate(y),
            reject_s=avg(r.prob < 0.05 for r in x),
            reject_l=avg(r.prob < 0.05 for r in y),
            unsure=sum(r.prob >= 0.05 and r.lo <= -1.5 < r.hi for r in t.d),
        ),
        """select avg(alpha) filter(where dur<=2),avg(alpha) filter(where dur>2),
        avg(lo > -1.5) filter(where dur<=2 and prob>=.05),avg(lo > -1.5) filter(where dur>2 and prob>=.05),
        avg(prob<.05) filter(where dur<=2),avg(prob<.05) filter(where dur>2),sum(prob>=.05 and lo<=-1.5 and hi > -1.5) from t""",
        base
        + "dur 是 T90 秒，≤2 为短组，其余长组。全暴光子谱拟合 N(E)∝E^alpha，lo、hi 是指数90%区间，prob 是拟合优度检验 p 值。依短、长次序报未筛选 alpha 均值 short、long 及 prob<0.05 的拒绝比例 reject_s、reject_l。各组只在未拒绝者中报 lo>−1.5 的比例 hard_s、hard_l，另报全表未拒绝且 lo≤−1.5<hi 的个数 unsure。硬谱比例差（短减长）≥0.20 且短组拒绝率<0.15 才优先短组。解释谱硬度和拟合筛选偏差。",
        "按硬谱比例差和短组拒绝率选择目标。",
        "在题定符号下说明较大指数对应高能部分相对更强，解释为何用下限。",
        "指出弯曲谱、信噪或区间宽度影响拟合接受及硬谱通过率。",
        "以独立宽能段数据在匹配信噪等条件下重拟，给出推翻硬谱优势的结果。",
    )

    rows = []
    for k, g in general.items():
        a, norm, p = values(pl[k], 2, 5, 11)
        x, y, z = values(fl[k], 5, 8, 17)
        if 0 <= p <= 1 and norm > 0 and min(x, y, z) > 1e-11 and math.isfinite(a):
            rows.append((k, a, p, x, y, z))
    t = Table("bat", "grb alpha prob low high band", rows)

    def err(r):
        return (r.high / r.low) / 2 ** (r.alpha + 2) - 1

    a = [r for r in t.d if r.prob >= 0.05]
    b = [r for r in t.d if r.prob < 0.05]
    t.ask(
        dict(
            pass_n=len(a),
            bad_n=len(b),
            ok=avg(abs(err(r)) for r in a),
            bad=avg(abs(err(r)) for r in b),
            within=avg(abs(err(r)) < 0.0001 for r in b),
            weight=sum(r.band for r in b) / sum(r.band for r in t.d),
        ),
        """with a as(select *,abs(high/low/pow(2,alpha+2)-1) e from t)
        select sum(prob>=.05),sum(prob<.05),avg(e) filter(where prob>=.05),avg(e) filter(where prob<.05),
        avg(e<.0001) filter(where prob<.05),sum(band) filter(where prob<.05)/sum(band) from a""",
        base
        + "全暴单幂律拟合光子谱 ∝E^alpha，prob 为拟合检验 p 值。low、high、band 为同一幂律模型拟合所得25–50、50–100、15–150 keV 能量注量（erg/cm²）。对 e=(high/low)/2^(alpha+2)−1，报 prob≥0.05 组和其余组的个数 pass_n、bad_n 及 |e| 组均值 ok、bad。报其余组内 |e|<0.0001 比例 within、其余组 band 合计占全表 band 总和比例 weight。weight≥0.2 则优先给其余组做弯曲谱复核。推导指数中加2的来源，并判断比值自洽能否替代拟合检验。",
        "依据被拒绝组注量份额决策，区分事件数和注量权重。",
        "由能量加权及积分变量缩放说明相邻倍频能段比为2的 alpha+2 次方。",
        "结合拒绝组的自洽比例指出同模型导出量不独立，不能挽救不佳拟合。",
        "用独立能段计数与仪器响应比较模型，说明哪些系统残差或改善会否定单幂律。",
    )

    rows = []
    for k, g in general.items():
        pos, snr, dur = values(g, 6, 7, 8)
        if (
            g[15] in ("rate trigger", "image trigger")
            and g[16] in ("Yes", "No")
            and min(pos, snr, dur) > 0
            and all(map(math.isfinite, (pos, snr, dur)))
        ):
            rows.append((k, g[15].split()[0], snr, pos, dur, int(g[16] == "Yes")))
    t = Table("bat", "grb mode snr radius dur xrt", rows)
    stats = groups(t.d, attrgetter("mode"))

    def adjusted(v):
        return avg(avg(r.xrt for r in v if (r.snr >= 10) == b) for b in (True, False))

    x, y = stats["rate"], stats["image"]
    t.ask(
        dict(
            rate=avg(r.xrt for r in x),
            image=avg(r.xrt for r in y),
            r_std=adjusted(x),
            i_std=adjusted(y),
            long_r=avg(r.dur > 100 for r in x),
            long_i=avg(r.dur > 100 for r in y),
            wide=avg(r.radius > 2 for r in y),
        ),
        """with a as(select mode,snr>=10 h,avg(xrt) p from t group by mode,h)
        select avg(xrt) filter(where mode='rate'),avg(xrt) filter(where mode='image'),
        (select avg(p) from a where mode='rate'),(select avg(p) from a where mode='image'),
        avg(dur>100) filter(where mode='rate'),avg(dur>100) filter(where mode='image'),
        avg(radius>2) filter(where mode='image') from t""",
        base
        + "mode 为计数率触发 rate 或图像触发 image。snr 是图像信噪比，radius 是定位误差（角分），dur 为 T90 秒，xrt=1 表示目录标记 X 射线望远镜探测到、0 为未探测到。按上述次序报两组探测率 rate、image，将每组内 snr<10 和≥10 两层探测率各赋一半权重后报 r_std、i_std，另报两组 dur>100 的比例 long_r、long_i 和图像组 radius>2 比例 wide。若 i_std 比 r_std 低至少0.05 则优先审查图像触发的后续观测覆盖。讨论触发机制和未探测的歧义。",
        "按标准化差距判定后续观测审查，并与原始率比较。",
        "联系长暴占比解释积分图像与短时计数突增触发对时程的不同选择。",
        "说明定位、响应延迟或曝光差异使未探测不能直接等于没有余辉。",
        "用独立统一时延、深度和覆盖的跟踪比较，给出反驳覆盖解释的结果。",
    )


def catalog():
    """Read only the selected fixed-width fields from the pinned FITS BINTABLE."""
    blob = (RAW / "fermi.fit").read_bytes()
    hdr = {}
    for i in range(2880, len(blob), 80):
        card = blob[i : i + 80].decode("ascii")
        if card.startswith("END     "):
            start = (i + 80 + 2879) // 2880 * 2880
            break
        if card[8] == "=":
            hdr[card[:8].strip()] = card[10:].split("/")[0].strip().strip("'").strip()
    offset = 0
    columns = {}
    for idx in range(1, int(hdr["TFIELDS"]) + 1):
        count, tag = re.fullmatch(r"(\d*)([A-Z])", hdr[f"TFORM{idx}"]).groups()
        field = struct.Struct(">" + count + {"E": "f", "I": "h", "D": "d", "A": "s"}[tag])
        columns[hdr[f"TTYPE{idx}"]] = (offset, field)
        offset += field.size
    if offset != int(hdr["NAXIS1"]) or hdr["XTENSION"] != "BINTABLE":
        raise ValueError("FITS layout")
    need = "Source_Name GLAT Conf_95_SemiMajor Conf_95_SemiMinor Signif_Avg PL_Index Unc_PL_Index LP_SigCurv Variability_Index Frac_Variability Unc_Frac_Variability CLASS1 Flags".split()
    row = namedtuple("Source", "src glat major minor sig gamma err curv var frac unc kind flag")
    for j in range(int(hdr["NAXIS2"])):
        fields = []
        for name in need:
            pos, field = columns[name]
            (val,) = field.unpack_from(blob, start + j * offset + pos)
            if isinstance(val, bytes):
                val = val.decode("ascii").strip()
                if name == "CLASS1":
                    val = val.lower() or "blank"
            fields.append(val)
        yield row(*fields)


def lat():
    source(
        "4fgl",
        "高能天体物理",
        "Fermi LAT 4FGL-DR3 v29",
        "Fermi-LAT Collaboration, Abdollahi et al. 2022, ApJS 260, 53",
        "https://fermi.gsfc.nasa.gov/ssc/data/access/lat/12yr_catalog/",
        "取第一张二进制表。CLASS1 统一小写并将空值标为 blank。按题选有对应测量的源，保留浮点原值。",
        ["fermi.fit"],
        "Public Fermi Science Support Center catalog. Cite the Fermi-LAT Collaboration and the catalog paper.",
    )
    data = list(catalog())

    def table(fields, kinds=None):
        get = attrgetter(*fields.split())
        return Table(
            "4fgl",
            fields,
            (
                get(r)
                for r in data
                if (kinds is None or r.kind in kinds)
                and all(isinstance(v, str) or math.isfinite(v) for v in get(r))
            ),
        )

    base = "Fermi LAT 十二年目录，每行一个伽马射线源。"
    t = table("src major minor glat")

    def area(r):
        return math.pi * r.major * r.minor

    circle = sum(math.pi * r.major**2 for r in t.d)
    total = sum(map(area, t.d))
    t.ask(
        dict(
            ellipse=total,
            circle=circle,
            excess=circle / total - 1,
            large=sum(r.major >= 1.5 * r.minor for r in t.d),
            plane=avg(area(r) for r in t.d if abs(r.glat) < 10),
            outer=avg(area(r) for r in t.d if abs(r.glat) >= 10),
            false_delta=3 * (circle - total),
        ),
        """select 3.141592653589793*sum(major*minor),3.141592653589793*sum(major*major),sum(major*major)/sum(major*minor)-1,
        sum(major>=1.5*minor),3.141592653589793*avg(major*minor) filter(where abs(glat)<10),
        3.141592653589793*avg(major*minor) filter(where abs(glat)>=10),3*3.141592653589793*sum(major*(major-minor)) from t""",
        base
        + "95%定位椭圆半长轴 major、半短轴 minor 及银纬 glat 均为度。用平面近似，逐源相加不扣重叠。报椭圆总面积 ellipse、改成半径 major 的圆后总面积 circle（平方度），以及 circle/ellipse−1 为 excess。报长短轴比≥1.5 的源数 large，|glat|<10 与其余组平均椭圆面积 plane、outer。假设无关对象每平方度3个，报改圆后新增匹配对的期望个数 false_delta（保留小数）。excess>0.15 就保留椭圆。讨论定位置信度与银盘拥挤。",
        "按相对增幅决定搜索区形状，联系额外匹配负担。",
        "区分真源定位覆盖概率与圈内对象为真对应体的概率。",
        "结合两区面积差异说明银盘背景或对象密度不均使均匀假设失效。",
        "用独立高精度定位并配合局部错位对照等检验，说明哪种结果反驳预计的额外污染。",
    )

    t = table("src kind glat sig flag")

    def rates(v):
        return avg(r.kind == "blank" for r in v)

    a = [r for r in t.d if abs(r.glat) < 10]
    b = [r for r in t.d if abs(r.glat) >= 10]
    t.ask(
        dict(
            plane=rates(a),
            outer=rates(b),
            drop_p=avg(r.flag != 0 for r in a),
            drop_o=avg(r.flag != 0 for r in b),
            cut_p=rates([r for r in a if r.flag == 0 and r.sig >= 10]),
            cut_o=rates([r for r in b if r.flag == 0 and r.sig >= 10]),
        ),
        """select avg(kind='blank') filter(where abs(glat)<10),avg(kind='blank') filter(where abs(glat)>=10),
        avg(flag<>0) filter(where abs(glat)<10),avg(flag<>0) filter(where abs(glat)>=10),
        avg(kind='blank') filter(where abs(glat)<10 and flag=0 and sig>=10),
        avg(kind='blank') filter(where abs(glat)>=10 and flag=0 and sig>=10) from t""",
        base
        + "glat 是银纬（度），|glat|<10 是银盘组，其余外区。kind 为首类标签，blank 专指原字段为空。依银盘、外区次序，报各组 blank 比例 plane、outer，分析警告 flag 非零的比例 drop_p、drop_o。再限 flag=0 且探测显著性 sig≥10（σ），报各组内 blank 比例 cut_p、cut_o。若 cut_p−cut_o≥0.15 则把多波段补查优先给银盘。讨论背景和选择效应，能否把差值当新源族证据？",
        "依据过滤后的组间差选择补查区域，并比较过滤前后。",
        "指出银盘弥散背景或源混叠如何降低探测或关联完整度。",
        "结合警告剔除率或显著性门槛说明样本构成发生变化，标签空缺不确证新族。",
        "用独立更高角分辨率或更深巡天在匹配灵敏度后复核，说明何种结果反驳新族或选择解释。",
    )

    t = table("src kind gamma err", {"bll", "fsrq"})
    sets = groups(t.d, attrgetter("kind"))
    a, b = sets["bll"], sets["fsrq"]

    def weighted(v):
        return sum(r.gamma / r.err**2 for r in v) / sum(1 / r.err**2 for r in v)

    t.ask(
        dict(
            gap=avg(r.gamma for r in b) - avg(r.gamma for r in a),
            weighted=weighted(b) - weighted(a),
            hard=avg(r.gamma + r.err < 2.2 for r in a),
            soft=avg(r.gamma - r.err > 2.2 for r in b),
            overlap=avg(abs(r.gamma - 2.2) <= r.err for r in t.d),
            wrong=sum((r.gamma < 2.2) != (r.kind == "bll") for r in t.d),
        ),
        """with a as(select kind,avg(gamma) m,sum(gamma/(err*err))/sum(1/(err*err)) w from t group by kind)
        select (select sum(case kind when 'fsrq' then m else -m end) from a),
        (select sum(case kind when 'fsrq' then w else -w end) from a),avg(gamma+err<2.2) filter(where kind='bll'),
        avg(gamma-err>2.2) filter(where kind='fsrq'),avg(abs(gamma-2.2)<=err),sum((gamma<2.2)<>(kind='bll')) from t""",
        base
        + "kind 为 bll（蝎虎座 BL 天体）或 fsrq（平谱射电类星体）。幂律光子谱 ∝E^(−gamma)，err 是指数误差。报两类均值之差 fsrq 减 bll 的等权 gap 与分别用1/err²加权后的 weighted。报 bll 中 gamma+err<2.2 比例 hard，fsrq 中 gamma−err>2.2 比例 soft，全表闭区间 gamma±err 包含2.2的比例 overlap。以 gamma<2.2 判 bll，否则判 fsrq，报与目录不符数 wrong。hard 与 soft 均≥0.75 才单用指数初筛。解释谱硬度、加权偏差与单源分类限制。",
        "按两类保守通过率决定是否单指标初筛，并联系错误数或区间交叠。",
        "说明题定负号下较小指数更硬，结合两类差值方向判断。",
        "指出精度加权可偏重亮源，群体均值有差异仍不能保证逐源可分。",
        "用新样本光学光谱或等效独立分类盲验，说明否决门槛的观测表现。",
    )

    t = table("src kind var curv glat", {"bll", "fsrq", "psr", "msp", "blank"})

    def select(r):
        return r.curv >= 4 and r.var < 25

    p = [r for r in t.d if r.kind in ("psr", "msp")]
    b = [r for r in t.d if r.kind in ("bll", "fsrq")]
    u = [r for r in t.d if r.kind == "blank" and select(r)]
    tp, fp = sum(map(select, p)), sum(map(select, b))
    t.ask(
        dict(
            recall=tp / len(p),
            false_rate=fp / len(b),
            precision=tp / (tp + fp),
            candidates=len(u),
            near=avg(abs(r.glat) < 10 for r in u),
            base=avg(abs(r.glat) < 10 for r in t.d if r.kind == "blank"),
        ),
        """with a as(select *,curv>=4 and var<25 h,kind in ('psr','msp') y from t)
        select avg(h) filter(where y),avg(h) filter(where not y and kind<>'blank'),avg(y) filter(where h and kind<>'blank'),
        sum(h and kind='blank'),avg(abs(glat)<10) filter(where h and kind='blank'),avg(abs(glat)<10) filter(where kind='blank') from a""",
        base
        + "kind 中 psr 与 msp 为脉冲星正类，bll 与 fsrq 为耀变体负类，blank 是首类标签空缺。以对数抛物线谱曲率显著性 curv≥4（σ）且变异指数 var<25 选出。仅按正负两类报召回率 recall、负类误选率 false_rate 和选中者中正类比例 precision。报 blank 中选中数 candidates、其中 |glat|<10° 的比例 near 和所有 blank 中该银纬比例 base。recall≥0.8 且 false_rate<0.03 才安排候选脉冲搜索。结合辐射机制与银纬分布解释筛法的依据和 precision 的外推限制。",
        "按召回与误选门槛选择是否安排搜索，明确候选规模。",
        "说明脉冲星弯曲或截止谱与相对稳定辐射、耀变体喷流变异的关联。",
        "指出未知样本的类别基率或背景不同，结合银纬分布说明精度不保证迁移。",
        "在独立候选和匹配对照搜周期信号，说明何种确认率表现削弱筛法。",
    )

    t = table("src sig var frac unc")

    def usable(r):
        return r.unc < 10

    valid = [r for r in t.d if usable(r)]

    def detect(r):
        return r.frac > 2 * r.unc

    t.ask(
        dict(
            usable=len(valid),
            low=avg(not usable(r) for r in t.d if r.sig < 10),
            high=avg(not usable(r) for r in t.d if r.sig >= 10),
            conditional=avg(r.frac for r in valid),
            zero=avg(r.frac if usable(r) else 0 for r in t.d),
            both=sum(r.var >= 25 and detect(r) for r in valid),
            discord=avg((r.var >= 25) != detect(r) for r in valid),
        ),
        """select sum(unc<10),avg(unc>=10) filter(where sig<10),avg(unc>=10) filter(where sig>=10),
        avg(frac) filter(where unc<10),avg(case when unc<10 then frac else 0 end),
        sum(var>=25 and frac>2*unc and unc<10),avg((var>=25)<>(frac>2*unc)) filter(where unc<10) from t""",
        base
        + "sig 是探测显著性（σ），frac 是分数变幅估计，unc 是其误差，var 是变异指数。本次仅 unc<10 可用。报可用数 usable、sig<10 和≥10 两组各自不可用比例 low、high。报可用者 frac 均值 conditional 和给不可用者填0的全表均值 zero。只在可用者中，报 var≥25 和 frac>2unc 同时成立的数目 both、恰一项成立的比例 discord。若 |low−high|>0.10 或 discord>0.10，不允许零填充后用单指标概括。讨论噪声边界、零填充对均值的影响和两个指标含义。",
        "同时核对缺失率差与不一致率后决定是否允许简化。",
        "说明弱源噪声可压低扣噪后的本征变幅估计或使之不可用，不等于物理恒定。",
        "区分偏离恒定的统计证据与变化幅度及其误差，指出零填充对均值的影响。",
        "用独立更深时序按显著性分层重测，说明何种变幅或一致性结果反驳解释。",
    )


def mass():
    source(
        "ame",
        "原子核结构",
        "Atomic Mass Evaluation 2020, unrounded experimental entries",
        "W.J. Huang et al. and M. Wang et al., Chinese Physics C 45 (2021) 030002 and 030003",
        "https://www.anl.gov/phy/atomic-mass-data-resources",
        "按固定列宽读2021-03-03版，限4≤Z≤54，剔除质量或结合能区含#的外推条目。只使用实验约束的评价值。",
        ["ame.txt"],
        "Public scientific tables. Cite both original papers, doi:10.1088/1674-1137/abddb0 and doi:10.1088/1674-1137/abddaf. No blanket redistribution license assumed.",
    )
    data = []
    for s in lines("ame.txt")[36:]:
        n, z, a = int(s[4:9]), int(s[9:14]), int(s[14:19])
        if 4 <= z <= 54 and "#" not in s[28:78]:
            x, e, b, w = map(float, (s[28:42], s[42:54], s[54:67], s[68:78]))
            data.append((z, n, a, x, e, b, w))
    if len(data) != len({(z, n) for z, n, *_ in data}) or any(z + n != a for z, n, a, *_ in data):
        raise ValueError("nuclides")
    base = "原子质量评价中有实验约束的核素，z 为质子数，n 为中子数，x 为中性原子质量过剩（keV）。只在表内配对，不补缺。"
    t = Table("ame", "z n x", ((z, n, x) for z, n, a, x, e, b, w in data if 16 <= n <= 54 and n % 2 == 0))
    values = {(r.z, r.n): r.x for r in t.d}

    def gap(z, n):
        return values[z, n - 2] + values[z, n + 2] - 2 * values[z, n]

    g = defaultdict(list)
    for z, n in values:
        if n in (20, 28, 50) and all((z, k) in values for k in range(n - 4, n + 5, 2)):
            g[n].append(gap(z, n) - (gap(z, n - 2) + gap(z, n + 2)) / 2)
    t.ask(
        dict(
            c20=len(g[20]),
            c28=len(g[28]),
            c50=len(g[50]),
            d20=avg(g[20]),
            d28=avg(g[28]),
            d50=avg(g[50]),
            positive=avg(x > 0 for v in g.values() for x in v),
        ),
        """with a as(select c.z,c.n,l.x+r.x-2*c.x h from t c join t l on l.z=c.z and l.n=c.n-2 join t r on r.z=c.z and r.n=c.n+2),
        b as(select c.n,c.h-(l.h+r.h)/2.0 d from a c join a l on l.z=c.z and l.n=c.n-2 join a r on r.z=c.z and r.n=c.n+2)
        select sum(n=20),sum(n=28),sum(n=50),avg(d) filter(where n=20),avg(d) filter(where n=28),
        avg(d) filter(where n=50),avg(d>0) from b where n in (20,28,50)""",
        base
        + "固定 z 定义 G(n)=x(n−2)+x(n+2)−2x(n)，D(n)=G(n)−[G(n−2)+G(n+2)]/2。对 n=20、28、50 各限五点齐全者，按序报不同 z 的个数 c20、c28、c50 和 D 的均值 d20、d28、d50（keV）。另报合并所有合格中心的 D>0 比例 positive。平均 D 最大处优先做壳闭合复核。解释二阶差分与壳隙关系，讨论各中心可比性。",
        "依据邻域校正后的平均值选择中心，并考虑三组样本量。",
        "说明闭壳后新增中子结合减弱，双中子分离能下降对应正的质量曲率峰。",
        "指出不同中子数有不同可测质子范围，形变或关联能也可改变曲率。",
        "用独立激发能、跃迁强度或新质量测量检验，明确哪种信号削弱壳闭合解释。",
    )

    t = Table("ame", "z n x err", ((z, n, x, e) for z, n, a, x, e, b, w in data if 10 <= z <= 40))
    v = {(r.z, r.n): r for r in t.d}
    stats = []
    for (z, n), r in v.items():
        if (z, n - 1) in v and (z, n + 1) in v:
            left, right = v[z, n - 1], v[z, n + 1]
            d = (-1) ** n * (left.x + right.x - 2 * r.x) / 2
            u = math.sqrt(left.err**2 + right.err**2 + 4 * r.err**2) / 2
            stats.append((n % 2, d, u))
    t.ask(
        dict(
            triples=len(stats),
            even=avg(d for p, d, u in stats if not p),
            odd=avg(d for p, d, u in stats if p),
            nonpos=sum(d <= 0 for p, d, u in stats),
            strong=avg(d > 3 * u for p, d, u in stats),
            precise=avg(d for p, d, u in stats if u < 10),
        ),
        """with a as(select c.n%2 p,(1-2*(c.n%2))*(l.x+r.x-2*c.x)/2.0 d,sqrt(l.err*l.err+r.err*r.err+4*c.err*c.err)/2 u
        from t c join t l on l.z=c.z and l.n=c.n-1 join t r on r.z=c.z and r.n=c.n+1)
        select count(*),avg(d) filter(where p=0),avg(d) filter(where p=1),sum(d<=0),avg(d>3*u),avg(d) filter(where u<10) from a""",
        base
        + "err 为 x 标准不确定度。固定 z，以每个有 n±1 双邻居的核为中心，D=(−1)^n·[x(n−1)+x(n+1)−2x(n)]/2。独立误差近似下 U=√[err(n−1)²+err(n+1)²+4err(n)²]/2。报中心总数 triples、按中心 n 偶奇分组的 D 均值 even、odd，非正 D 数 nonpos、D>3U 比例 strong、U<10 keV 子集 D 均值 precise。strong≥0.9 才将此量用于首轮配对效应筛查。解释符号约定和共享数据的影响。",
        "按显著正值比例选择是否筛查，区分多数有效和所有中心有效。",
        "解释偶中子配对额外结合使质量降低，奇偶因子把交错曲率转为同向信号。",
        "指出重叠三元组共享质量，或评价质量本身相关，不能把全部中心视为独立证据。",
        "用独立高精度质量链或关联能观测检验，指出何种奇偶表现否定配对主导。",
    )

    t = Table("ame", "z n a x", ((z, n, a, x) for z, n, a, x, e, b, w in data if 1 <= abs(z - n) <= 2))
    v = {(r.z, r.n): r.x for r in t.d}
    pairs = defaultdict(list)
    for r in t.d:
        if r.n > r.z and (r.n, r.z) in v:
            pairs[r.n - r.z].append((r.a ** (2 / 3), (v[r.n, r.z] - r.x) / (r.n - r.z)))
    k = slope(pairs[1])
    c = avg(y - k * x for x, y in pairs[1])
    e = [y - k * x - c for x, y in pairs[2]]
    t.ask(
        dict(train=len(pairs[1]), test=len(e), slope=k, offset=c, bias=avg(e), rms=rms(e)),
        """with a as(select pow(t.a,2.0/3) q,(b.x-t.x)/(t.n-t.z) y,t.n-t.z h from t join t b on t.n=b.z and t.z=b.n where t.n>t.z),
        b as(select (avg(q*y)-avg(q)*avg(y))/(avg(q*q)-avg(q)*avg(q)) k,avg(q) p,avg(y) v from a where h=1),
        d as(select *,y-v-k*(q-p) e from a,b where h=2)
        select (select count(*) from a where h=1),count(*),max(k),max(v-k*p),avg(e),sqrt(avg(e*e)) from d""",
        base
        + "a=z+n。每对镜像核只取 n>z 一侧作索引，h=n−z，Y=[x(z′=n,n′=z)−x(z,n)]/h。以 h=1 的镜像对等权最小二乘拟合 Y=slope·a^(2/3)+offset，报系数 slope、offset 和对数 train。对 h=2 报对数 test、Y 减预测的均值 bias 和均方根 rms（keV）。|bias|≤100 且 rms≤250 才跨组使用。用尺度分析解释幂次，讨论偏差的物理来源。",
        "按留出组偏差和均方根双门槛决定是否跨组。",
        "指出库仑能近似随质子数平方除半径变化，镜像差除 h 后约随 a/a^(1/3) 变化。",
        "指出电荷半径差异、壳结构、同位旋破缺或电子效应可使简单尺度偏离。",
        "用新镜像质量或独立电荷半径测量复核，给出否定尺度律或替代解释的结果。",
    )

    t = Table("ame", "a z x err", ((a, z, x, e) for z, n, a, x, e, b, w in data if 20 <= a <= 110))
    g = groups(t.d, attrgetter("a"))
    pairs = [sorted(v, key=lambda r: (r.x, r.z))[:2] for v in g.values() if len(v) >= 5]

    def sep(p):
        r, s = p
        return s.x - r.x

    t.ask(
        dict(
            chains=len(pairs),
            close=sum(sep(p) < 300 for p in pairs),
            resolved=sum(s.x - r.x > 3 * math.hypot(r.err, s.err) for r, s in pairs),
            even=avg(abs(r.z - s.z) > 1 for r, s in pairs if r.a % 2 == 0),
            odd=avg(abs(r.z - s.z) > 1 for r, s in pairs if r.a % 2 == 1),
            min_a=min(pairs, key=lambda p: (sep(p), p[0].a))[0].a,
        ),
        """with a as(select *,row_number() over(partition by a order by x,z) j,count(*) over(partition by a) k from t),
        b as(select p.a,q.x-p.x d,sqrt(q.err*q.err+p.err*p.err) u,abs(q.z-p.z) g from a p join a q using(a) where p.j=1 and q.j=2 and p.k>=5)
        select count(*),sum(d<300),sum(d>3*u),avg(g>1) filter(where a%2=0),avg(g>1) filter(where a%2=1),
        (select a from b order by d,a limit 1) from b""",
        "原子质量评价的实验约束记录。a 为质量数，z 为质子数，x 为中性原子质量过剩，err 为标准不确定度（均 keV）。同 a 构成一链，只保留至少5种核的链。按 x 升序、再按 z 升序取前两种，D 为第二减第一的 x。报链数 chains，D<300 的链数 close，D>3√(err₁²+err₂²) 的链数 resolved，偶 a 与奇 a 两组内 |z₁−z₂|>1 的比例 even、odd。报 D 最小的 a 为 min_a（并列取小），优先复测该链。解释配对和误差如何影响排序，表内最低能否证明绝对稳定？",
        "选择最小间距链，并区分间距小和相对于不确定度难分辨。",
        "解释偶质量链偶偶核相对奇奇核有配对优势，前两名可能不相邻，并对照奇质量链。",
        "说明遗漏同量异位素或其他衰变通道使表内最低不足以证明绝对稳定。",
        "用独立质量差、未测成员补测等检验，指出推翻当前排序的观测。",
    )

    t = Table("ame", "z n bind unc", ((z, n, b, w) for z, n, a, x, e, b, w in data if 10 <= z <= 48))
    winners = [max(v, key=lambda r: (r.bind, -r.n)) for v in groups(t.d, attrgetter("z")).values()]
    best = max(winners, key=attrgetter("bind"))
    top = [r for r in t.d if best.bind - r.bind <= 20]
    t.ask(
        dict(
            peak_z=best.z,
            peak_n=best.n,
            band=len(top),
            elements=len({r.z for r in top}),
            max_unc=max(r.unc for r in top),
            neutron=avg((r.n - r.z) / (r.n + r.z) for r in winners),
            even=avg(r.n % 2 == 0 for r in winners),
        ),
        """with a as(select *,row_number() over(partition by z order by bind desc,n) j from t),
        b as(select * from a order by bind desc,z,n limit 1),
        c as(select * from t where bind>=(select bind from b)-20)
        select (select z from b),(select n from b),(select count(*) from c),(select count(distinct z) from c),(select max(unc) from c),
        avg((n-z)*1.0/(n+z)),avg(n%2=0) from a where j=1""",
        "实验约束核素的每核子结合能 bind 与其标准不确定度 unc（keV/核子），z、n 为质子和中子数。全表 bind 最高者报 peak_z、peak_n（依次为 z、n，并列按 z 再按 n 升序）。距峰不超过20 keV/核子的全体含峰自身报数目 band、元素数 elements 和其中最大标准不确定度 max_unc。另按每个 z 独立取 bind 最大者（并列取小 n），报这些优胜者的 (n−z)/(n+z) 均值 neutron 和 n 偶数比例 even。若 elements≥3 则跨元素复核峰带。解释为何存在宽峰和奇偶偏好，能把20的窗口当置信区间吗？",
        "按峰带涵盖元素数决定复核范围，区分逐元素优胜与全表峰带。",
        "用表面项减弱与库仑排斥增强等竞争解释中等质量数附近的宽峰。",
        "解释中子配对对偶数偏好，指出固定能窗没有由 unc 或协方差确定置信水平。",
        "用独立质量测量或新同位素链复核，说明会推翻峰带或奇偶解释的结果。",
    )


if __name__ == "__main__":
    main()
