"""Rebuild the replication benchmark for applied systems from pinned public releases."""

import argparse
import csv
import datetime as dt
import hashlib
import io
import json
import math
import re
import shutil
import sqlite3
import subprocess
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict, namedtuple
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/replication/systems"
RAW = OUT / "raw"
ITEMS = []
SOURCES = {}
CENSUS = ("US Census Bureau public-use statistics", "https://www.census.gov/about/policies/citation.html")
EIA = ("US government public domain", "https://www.eia.gov/about/copyrights_reuse.php")
UK = ("Open Government Licence v3.0", "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def source(file, domain, name, author, url, download, license_info, length, pin, projection):
    if license_info == UK:
        author += ". Contains public sector information licensed under the Open Government Licence v3.0."
    SOURCES[file] = dict(
        domain=domain,
        sourceId="systems-" + file.split(".")[0],
        sourceName=name,
        attribution=author,
        url=url,
        download=download,
        license=license_info[0],
        licenseUrl=license_info[1],
        bytes=length,
        sha256=pin,
        transformation=projection,
        tables=[],
    )


def fetch(file, offline):
    metadata = SOURCES[file]
    path = RAW / file
    if path.is_file():
        raw = path.read_bytes()
    elif offline:
        raise FileNotFoundError(path)
    else:
        url = metadata['download']
        limit = metadata['bytes']
        try:
            with urllib.request.urlopen(url, timeout=160) as f:
                raw = f.read(limit + 1)
        except OSError:
            curl = shutil.which("curl")
            if not curl:
                raise
            raw = subprocess.check_output(
                [
                    curl,
                    "--disable",
                    "--proto",
                    "=https",
                    "--fail",
                    "--silent",
                    "--show-error",
                    "--retry",
                    "2",
                    "--max-time",
                    "200",
                    "--location",
                    "--max-filesize",
                    str(limit),
                    url,
                ]
            )
    if len(raw) != metadata["bytes"] or digest(raw) != metadata["sha256"]:
        raise ValueError(f"Release mismatch: {file}")
    if not path.exists():
        path.write_bytes(raw)


def xlsx(file, index, member=None):
    if member:
        with ZipFile(RAW / file) as z:
            path = io.BytesIO(z.read(member))
    else:
        path = RAW / file
    with ZipFile(path) as z:
        strings = ["".join(v.itertext()).strip() for v in ET.fromstring(z.read("xl/sharedStrings.xml"))]
        with z.open(f"xl/worksheets/sheet{index}.xml") as sheet:
            for _, r in ET.iterparse(sheet):
                if r.tag.endswith("}row"):
                    vals = {}
                    for c in r:
                        v = c.findtext("{*}v")
                        if v:
                            vals[re.match("[A-Z]+", c.get("r"))[0]] = strings[int(v)] if c.get("t") == "s" else v
                    yield vals
                    r.clear()


def ods(file):
    # Repeat counts are compressed in ODF. Ignore trailing empty columns beyond the projection.
    with ZipFile(RAW / file) as z:
        ns = "{urn:oasis:names:tc:opendocument:xmlns:table:1.0}"
        office = "{urn:oasis:names:tc:opendocument:xmlns:office:1.0}"
        for t in ET.fromstring(z.read("content.xml")).iter(ns + "table"):
            for r in t.iter(ns + "table-row"):
                cells = []
                for c in r:
                    cells.extend(
                        [c.get(office + "value", "".join(c.itertext()).strip())]
                        * min(150, int(c.get(ns + "number-columns-repeated", 1)))
                    )
                yield t.get(ns + "name"), cells


def csvfile(file, member=None):
    if member:
        with ZipFile(RAW / file) as z, z.open(member) as f:
            yield from csv.DictReader(io.TextIOWrapper(f, encoding='latin1', newline=""))
    else:
        with (RAW / file).open(encoding='latin1', newline='') as f:
            yield from csv.DictReader(f)


def mean(xs):
    xs = list(xs)
    return math.fsum(xs) / len(xs)


def by(data, key):
    grouped = defaultdict(list)
    for r in data:
        grouped[key(r)].append(r)
    return grouped


class Table:
    def __init__(self, file, header, data, context):
        self.src = SOURCES[file]
        self.context = context
        self.header = header.split()
        rec = namedtuple("Row", self.header)
        self.rows = [rec(*r) for r in data]

    def task(self, number, fields, prompt, criteria, gold, sql, years=None):
        tid = f's{number:02d}'
        path = OUT / (tid + '.csv')
        names = fields.split()
        rows = self.rows if years is None else [r for r in self.rows if r.year in years]
        if not all(re.fullmatch("[a-zA-Z][a-zA-Z0-9]+", k) for k in names):
            raise ValueError(tid)
        with path.open("w", encoding="utf-8", newline="") as f:
            w = csv.writer(f, lineterminator="\n")
            w.writerow(names)
            w.writerows([getattr(r, k) for k in names] for r in rows)
        size = path.stat().st_size
        if not (0 < size < 12 * 1024**2 and 0 < len(rows) <= 600000):
            raise ValueError((tid, size))
        db = sqlite3.connect(":memory:")
        try:
            db.execute("CREATE TABLE t (" + ",".join(k + " NUMERIC" for k in names) + ")")
            with path.open(encoding="utf-8", newline="") as f:
                reader = csv.reader(f)
                if next(reader) != names:
                    raise ValueError(tid)
                db.executemany(
                    "INSERT INTO t VALUES (" + ",".join("?" for _ in names) + ")",
                    (tuple(v or None for v in r) for r in reader),
                )
            checked = db.execute(sql).fetchall()
            if len(checked) != 1 or len(checked[0]) != len(gold):
                raise ValueError(tid)
            for (key, v), ref in zip(gold.items(), checked[0]):
                if (
                    ref is None
                    or not math.isfinite(v)
                    or not (v == ref if type(v) is int else abs(v - ref) <= 1e-6)
                ):
                    raise ValueError((tid, key, v, ref))
        finally:
            db.close()
        criteria[-1] += "验证须包含独立参照、对照操作及可否决建议或解释的结果。"
        question = (
            "对附件整表计算，不抽样，中间不舍入。比例均报小数。附件仅列本题涉及的字段。"
            + self.context
            + prompt
            + "验证设计需说明独立参照、对照操作及何种结果会否决建议或解释。"
            + f"只返回一个 JSON 对象，数值键为 {'、'.join(gold)}，另给字符串键 diagnosis，用中文说明判断、证据、局限和验证方案。计数用整数，其余数值至少保留六位小数或给出原值。"
        )
        if len(question) > 1500 or len(criteria) != 4 or not 4 <= len(gold) <= 7:
            raise ValueError(tid)
        item = {k: self.src[k] for k in ("domain", "sourceId", "sourceName", "url")}
        item.update(
            id=tid,
            csv=path.name,
            rows=len(rows),
            sha256=digest(path.read_bytes()),
            question=question,
            questionSha256=digest(question.encode()),
            expected={k: round(v, 9) for k, v in gold.items()},
            tolerance={k: 0 if type(v) is int else 1e-6 for k, v in gold.items()},
            rubric=criteria,
        )
        self.src["tables"].append(
            dict(id=tid, columns=names, years=years, rows=len(rows), bytes=size, sha256=item["sha256"])
        )
        ITEMS.append(item)
        print(tid, "verified", len(rows), flush=True)


source(
    "cfs.zip",
    "货运规划",
    "Commodity Flow Survey 2017 · Public Use File",
    "US Census Bureau and Bureau of Transportation Statistics",
    "https://www.census.gov/data/datasets/2017/econ/cfs/historical-datasets.html",
    "https://www2.census.gov/programs-surveys/cfs/datasets/2017/cfs-2017-puf-csv.zip",
    CENSUS,
    121629613,
    "306020f6fa2f0237e2ed86b251e985c07e703f96ee9d8f6b267d8298ae9bc346",
    "All domestic non-hazardous wood products (SCTG 26) via truck modes 04 and 05. Retain original disclosure protection and numeric rounding. Tabulation factor ×10. No IDs or locations.",
)
source(
    "veh2.csv",
    "车队转型",
    "VEH0270 · UK first registrations 2015–2025",
    "UK Department for Transport",
    "https://www.gov.uk/government/statistical-data-sets/vehicle-licensing-statistics-data-files",
    "https://assets.publishing.service.gov.uk/media/69ef3ecf9ca985145673b9ec/df_VEH0270.csv",
    UK,
    9687894,
    "f01052526011cdf21fc78001c5a34e58924950664e5789f767842b277f78014a",
    "Cars only. Sum all model rows by make, fuel group and registration year. Make keys in order of first appearance.",
)
source(
    "eia860.zip",
    "光伏装备",
    "EIA-860 · 2021 solar technology",
    "US Energy Information Administration",
    "https://www.eia.gov/electricity/data/eia860/",
    "https://www.eia.gov/electricity/data/eia860/archive/xls/eia8602021.zip",
    EIA,
    20114180,
    "ac35e582335ed5f82c1177361d6e8e82cff083ae85a5ec668815d21e0aef3ee5",
    "3_3_Solar_Y2021.xlsx operable tab. PV rows with positive M,N,O,AD. Convert MW to kW. No plant names, locations or operator IDs.",
)
source(
    "nes.zip",
    "地方经营",
    "Nonemployer Statistics 2018 · county statistics",
    "US Census Bureau",
    "https://www.census.gov/data/datasets/2018/econ/nonemployer-statistics/2018-ns.html",
    "https://www2.census.gov/programs-surveys/nonemployer-statistics/datasets/2018/historical-datasets/nonemp18co.zip",
    CENSUS,
    3572174,
    "6ba2043951c9e3b59be6e7f1aceb810cfbb79d06a06ef84675418508fdb40620",
    "nonemp18co.txt. Published two-character sector codes only excluding 00, positive establishments. Keep noise flags. No imputations.",
)
source(
    "energy.xlsx",
    "居民用电",
    "Subnational electricity consumption 2005–2025",
    "UK Department for Energy Security and Net Zero",
    "https://www.gov.uk/government/statistics/regional-and-local-authority-electricity-consumption-statistics",
    "https://assets.publishing.service.gov.uk/media/6b223eb9e5a4867a05ed26e2/Subnational_electricity_consumption_statistics_2005-2025.xlsx",
    UK,
    2224473,
    "48799beaa093d1bb6ba16fe8b0a124303548ee565eaa2f10d252e257ee99dab2",
    "2015–2025 local-authority rows only. Retain positive Standard and Economy 7 residential meter counts and consumption. Convert thousands to meters and GWh to nearest MWh.",
)
source(
    "bus.ods",
    "公共交通",
    "BUS01 · local bus journeys, year ending March 2026 release",
    "UK Department for Transport",
    "https://www.gov.uk/government/statistical-data-sets/bus-statistics-data-tables",
    "https://assets.publishing.service.gov.uk/media/6b0057695c66964971d168f5/bus01.ods",
    UK,
    155935,
    "3faa47b6c1be93bbdf9bcfc6f6f52b9b79d5f4d293f4f89ecae7de1354ee5db4",
    "BUS01e, f. Authorities marked Yes for LTA breakdown with positive paired estimates for 2010–2026. Convert millions of journeys to nearest journey and per-person estimates to six decimals.",
)
source(
    "farm.ods",
    "土地利用",
    "June Survey of Agriculture · local authorities 2010–2025",
    "UK Department for Environment, Food and Rural Affairs",
    "https://www.gov.uk/government/statistical-data-sets/structure-of-the-agricultural-industry-in-england-and-the-uk-at-june",
    "https://assets.publishing.service.gov.uk/media/69e0b21120b52e41448688cd/structure-england-june-local-authority-16apr26.ods",
    UK,
    665545,
    "6acbe4430e5531b98f00ffcd67c4385b60c9d64008415e86a2916df3b6e927d3",
    "Commercial holdings, England. Local rows of 2010, 2013, 2016, 2021, 2024, 2025. Project published area figures to 0.01 ha. Leave suppressed cells blank.",
)
source(
    "planning.csv",
    "项目管理",
    "Renewable Energy Planning Database · Q3 2026",
    "UK Department for Energy Security and Net Zero",
    "https://www.gov.uk/government/publications/renewable-energy-planning-database-monthly-extract",
    "https://assets.publishing.service.gov.uk/media/6af42ff0a4004bdbe54e54a5/REPD_Publication_Q3_2026.csv",
    UK,
    5219160,
    "48e76c49f33a1090e78108d1ea9bfe689b35963ea3be1bb4f6516d038a5ff862",
    "Onshore wind and solar PV, positive listed capacity rounded to kW, dated submissions in 2010–2024. Use elapsed days, no applicant, site, location or original ID.",
)


def cargo():
    with ZipFile(RAW / 'cfs.zip') as z, z.open('CSV.csv') as f:
        for line in f:
            row = line.split(b',')
            if row[9] == b'26' and row[10] in (b'04', b'05') and row[16] == row[18] == b'N':
                yield (*(int(row[i]) for i in (8, 10, 11, 12, 13, 14)), round(10 * float(row[19])))


def registrations():
    makes = {}
    counts = defaultdict(int)
    for r in csvfile("veh2.csv"):
        if r['BodyType'] != 'Cars':
            continue
        make = makes.setdefault(r["Make"], len(makes) + 1)
        fuel = r["Fuel"]
        g = 1 if fuel == "BATTERY ELECTRIC" else 2 if fuel.startswith("PLUG-IN") else 3 if fuel == "DIESEL" else 4
        for y in range(2015, 2026):
            counts[make, y, g] += int(r[str(y)])
    for m in makes.values():
        for y in range(2015, 2026):
            yield m, y, *(counts[m, y, k] for k in (1, 2, 3, 4))


def solar():
    for r in xlsx("eia860.zip", 1, "3_3_Solar_Y2021.xlsx"):
        if r.get('J') != 'PV':
            continue
        vals = [round(float(r[k] or 0) * 1000) for k in ['M', 'N', 'O', 'AD']]
        if min(vals) > 0:
            yield int(r["Q"]), int(r["S"] == "Y"), int(r["U"] == "Y"), int(r["AE"] == "Y"), int(
                r["AF"] == "Y"
            ), *vals


def commerce():
    for r in csvfile("nes.zip", "nonemp18co.txt"):
        if len(r["NAICS"]) == 2 and r["NAICS"] != '00' and r['ESTAB'].isdigit() and int(r['ESTAB']) > 0:
            yield int(r["ST"]), int(r["ST"] + r["CTY"]), int(r["NAICS"]), int(r["ESTAB"]), int(r["RCPTOT"]), {
                "G": 1,
                "H": 2,
                "J": 3,
            }[r["RCPTOT_N_F"]]


def power():
    ids = {}
    for year in range(2015, 2026):
        for r in xlsx("energy.xlsx", year - 2003):
            code = r.get('A', '')
            if not re.fullmatch('[ESW][0-9]{8}', code) or r.get('C') == 'All local authorities':
                continue
            vals = [round(1000 * float(r[k])) for k in "DEIJ"]
            if min(vals) > 0:
                yield ids.setdefault(code, len(ids) + 1), year, *vals


def buses():
    series = {}
    for k, r in ods('bus.ods'):
        if k in ('BUS01e', 'BUS01f') and r[2] == "Yes":
            series[k, r[0]] = r[3:20]
    for i, code in enumerate(sorted({c for k, c in series}), 1):
        a, b = series['BUS01e', code], series['BUS01f', code]
        if all(v.replace('.', '').isdigit() and float(v) > 0 for v in a + b):
            for y, (x, z) in enumerate(zip(a, b), 2010):
                yield i, y, round(float(x) * 1e6), round(float(z), 6)


def land():
    ids = {}
    regions = {
        'north west and merseyside',
        'yorkshire and the humberside',
        'eastern',
        'south east (incl. london)',
        'south east (incl.london)',
        'north east',
        'north west',
        'yorkshire and the humber',
        'east midlands',
        'west midlands',
        'east',
        'east of england',
        'south east and london',
        'south east',
        'london',
        'south west',
        'england',
    }
    for k, r in ods('farm.ods'):
        name = r[0].strip().lower()
        if (
            k not in ('2010', '2013', '2016', '2021', '2024', '2025')
            or name in regions
            or not r[1].isdigit()
            or not r[3].replace('.', '').isdigit()
        ):
            continue
        yield ids.setdefault(name, len(ids) + 1), int(k), int(r[1]), *(
            round(float(x) * 100) if x.replace('.', '').isdigit() else None for x in r[3:8]
        )


def permits():
    def parse(d):
        try:
            return dt.datetime.strptime(d.strip(), "%d/%m/%Y").date()
        except ValueError:
            return None

    for r in csvfile("planning.csv"):
        kind = r["Technology Type"]
        if kind not in ("Solar Photovoltaics", "Wind Onshore"):
            continue
        filed = parse(r["Planning Application Submitted"])
        kw = round(float(r["Installed Capacity (MWelec)"].strip() or 0) * 1000)
        if not filed or not 2010 <= filed.year <= 2024 or kw <= 0:
            continue

        def days(k):
            d = parse(r[k])
            return (d - filed).days if d else None

        yield int(kind == "Wind Onshore"), filed.year, kw, days("Planning Permission  Granted"), days(
            "Planning Permission Refused"
        ), days("Operational"), days("Appeal Granted")


def freight():
    t = Table(
        "cfs.zip",
        "quarter mode dollars pounds direct road factor",
        cargo(),
        "2017年美国木制品国内非危险品货运公开抽样，每行一票。mode 4为外雇车、5为自有车，factor 是发布扩展权重的十倍。里程单位英里。",
    )
    a = t.rows
    work = lambda r: r.factor * r.pounds * r.road
    mass = lambda r: r.factor * r.pounds
    t.task(
        1,
        "direct road pounds factor",
        "拟用大圆距离 direct 代替路径距离 road 做周转量预算。用货重 pounds（磅）乘距离，再乘实际扩展权重，按2000磅一短吨，报路径及直线总周转量 routed、straight（百万短吨英里）。"
        "报直线法少计比例 loss（路径作分母），以及 direct<50 的行数 local 和这些行对总少计量的净贡献比例 contribution（差值保留符号）。少计超过一成就弃用。解释短途相对绕行的机制及为什么按票里程偏差可能误导运力判断，设计验证。",
        [
            "按路径基准判断。",
            "说明短程固定绕行来源怎样放大相对误差。",
            "说明按票忽略货重或抽样权重，且联系周转量决策。",
            "针对路径代理偏差。",
        ],
        dict(
            routed=sum(map(work, a)) / 2e10,
            straight=sum(mass(r) * r.direct for r in a) / 2e10,
            loss=1 - sum(mass(r) * r.direct for r in a) / sum(map(work, a)),
            local=sum(r.direct < 50 for r in a),
            contribution=sum(mass(r) * (r.road - r.direct) for r in a if r.direct < 50)
            / sum(mass(r) * (r.road - r.direct) for r in a),
        ),
        """WITH x AS (SELECT direct,road*1.*factor*pounds u,(road-direct)*1.*factor*pounds d FROM t)
        SELECT SUM(u)/2e10,SUM(u-d)/2e10,SUM(d)/SUM(u),SUM(direct<50),SUM(d*(direct<50))/SUM(d) FROM x""",
    )

    own = [r for r in a if r.mode == 5]
    ratio = lambda f: sum(map(f, own)) / sum(map(f, a))
    t.task(
        2,
        "mode pounds road factor",
        "外包决策有两套考核口径。报自有车占样本行比例 sample、按扩展权重还原的自有票数份额 orders、货重份额 tons（pounds 为磅）、重量乘路径里程 road 的周转量份额 workload。"
        "报外雇车货重加权平均运距减自有车对应值 gap（同样用扩展权重）。以票数和周转量分别判断自有车是否过半。解释份额变化与运距的联系、什么情况下周转量仍会误判实际车辆工时，设计验证。",
        [
            "分别按扩展票数和周转量给出是否过半。",
            "用运距差方向解释重量与周转量份额的变化。",
            "说明一个能改变工时排序的未观测机制。",
            "检验实际车辆工时判断。",
        ],
        dict(
            sample=len(own) / len(a),
            orders=ratio(lambda r: r.factor),
            tons=ratio(mass),
            workload=ratio(work),
            gap=sum(work(r) for r in a if r.mode == 4) / sum(mass(r) for r in a if r.mode == 4)
            - sum(map(work, own)) / sum(map(mass, own)),
        ),
        """WITH x AS (SELECT mode=5 b,factor f,1.*pounds*factor w,1.*pounds*factor*road y FROM t)
        SELECT AVG(b),SUM(f*b)*1./SUM(f),SUM(w*b)/SUM(w),SUM(y*b)/SUM(y),
        SUM(y*(1-b))/SUM(w*(1-b))-SUM(y*b)/SUM(w*b) FROM x""",
    )

    q = by(a, lambda r: r.quarter)
    ton = {k: sum(map(work, g)) for k, g in q.items()}
    cash = {k: sum(r.factor * r.dollars for r in g) for k, g in q.items()}
    peak = max(ton, key=ton.get)
    t.task(
        3,
        "quarter dollars pounds road factor",
        "四季运力按当季货值份额分配。按 quarter 汇总扩展货值 dollars 和扩展周转量（pounds 磅乘路径里程 road），均用扩展权重。"
        "报周转量最高季度 peak、该季全年周转量份额 demand 与货值份额 allocation、周转量份额大于货值份额的季数 short、把分配改至恰好匹配周转量所需移动的最小全年运力份额 moved（总量固定，可无限分割）。"
        "移动超过2%则重排。说明为何这是最小移动量、季度满足仍会缺车的一种情况，设计验证。",
        [
            "据移动份额决定。",
            "说明每个短缺都需补且全部余量可填平，避免双计。",
            "解释季内或线路错配如何在季度达标时仍短缺。",
            "检验调度缺口。",
        ],
        dict(
            peak=peak,
            demand=ton[peak] / sum(ton.values()),
            allocation=cash[peak] / sum(cash.values()),
            short=sum(ton[k] * sum(cash.values()) > cash[k] * sum(ton.values()) for k in q),
            moved=math.fsum(abs(ton[k] / sum(ton.values()) - cash[k] / sum(cash.values())) for k in q) / 2,
        ),
        """WITH g AS (SELECT quarter,SUM(1.*factor*pounds*road) w,SUM(1.*factor*dollars) v FROM t GROUP BY quarter),
        x AS (SELECT quarter,w/SUM(w) OVER() d,v/SUM(v) OVER() a FROM g)
        SELECT quarter,d,a,SUM(d>a) OVER(),SUM(MAX(d-a,0)) OVER() FROM x ORDER BY d DESC,quarter LIMIT 1""",
    )

    use = [r for r in a if r.pounds >= 10000]
    cap = lambda r: min(10000, r.factor)
    t.task(
        4,
        "pounds factor",
        "评估重票（pounds≥10000磅）需求对扩展权重的敏感性。报全表原权重有效量 effective（权重和的平方除以权重平方和），实际权重超过1000的样本行数 large、这些票占原扩展总票数比例 influence。"
        "分别报原权重和实际权重封顶1000后重票占相应扩展总票数比例 original、capped。相差超过2个百分点就暂停按原份额备车。解释极端权重的作用、封顶为什么可能反而偏，设计验证。",
        [
            "按绝对百分点差判断。",
            "解释少数大权重对份额和有效量的作用。",
            "具体说明权重与重票关联时封顶会改变代表性。",
            "验证重票总体份额。",
        ],
        dict(
            effective=sum(r.factor for r in a) ** 2 / sum(r.factor**2 for r in a),
            large=sum(r.factor > 10000 for r in a),
            influence=sum(r.factor for r in a if r.factor > 10000) / sum(r.factor for r in a),
            original=sum(r.factor for r in use) / sum(r.factor for r in a),
            capped=sum(map(cap, use)) / sum(map(cap, a)),
        ),
        """WITH a AS (SELECT factor*.1 w,MIN(factor,10000) c,pounds>=10000 h FROM t)
        SELECT SUM(w)*SUM(w)/SUM(w*w),SUM(w>1000),SUM(w*(w>1000))/SUM(w),SUM(w*h)/SUM(w),1.*SUM(c*h)/SUM(c) FROM a""",
    )


def cars():
    t = Table(
        "veh2.csv",
        "brand year bev plug diesel other",
        registrations(),
        "英国乘用车首次登记，按品牌 brand 和年 year 汇总，bev 为纯电、plug 为插混、diesel 为普通柴油、other 为其余（辆）。",
    )
    a = t.rows
    panel = by(a, lambda r: r.brand)
    total = lambda r: sum(r[2:])

    def h(y, k):
        v = [r.bev + (r.plug if k else 0) for r in a if r.year == y]
        return sum(x * x for x in v) / sum(v) ** 2

    t.task(
        5,
        "brand year bev plug",
        "品牌集中度定义为品牌份额平方和，份额作小数。报2020和2025纯电集中度 early、late，两年纯电与插混合并后的集中度 wideEarly、wideLate，以及2025纯电等效等份品牌数 equivalent（集中度倒数）。"
        "只有两口径集中度均下降才称竞争分散。指出合并口径可能怎样掩盖纯电集中，为何多品牌仍可能受制于同一供货方，设计验证。",
        [
            "分口径比较并判断。",
            "解释两类车型品牌份额差异如何影响合并集中度。",
            "给出多品牌共用上游导致集中风险的机制。",
            "核查真实供应集中。",
        ],
        dict(
            early=h(2020, 0), late=h(2025, 0), wideEarly=h(2020, 1), wideLate=h(2025, 1), equivalent=1 / h(2025, 0)
        ),
        """WITH a AS (SELECT year,1.*bev/SUM(bev) OVER w x,1.*(bev+plug)/SUM(bev+plug) OVER w y FROM t WINDOW w AS (PARTITION BY year)),
        b AS (SELECT year,SUM(x*x) s,SUM(y*y) v FROM a GROUP BY year)
        SELECT a.s,b.s,a.v,b.v,1./b.s FROM b a,b WHERE a.year=2020 AND b.year=2025""",
    )

    p = [(g[5], g[-1]) for g in panel.values()]
    new = sum(y.bev for x, y in p if not x.bev)
    old = sum(x.bev for x, y in p if not y.bev)
    increase = sum(y.bev - x.bev for x, y in p)
    t.task(
        6,
        "brand year bev",
        "分解2020到2025纯电登记净增量 growth。报仅末年有正数品牌的末年量 entering、仅首年有正数品牌的首年量 exiting、两年都有正数品牌的净增量 retained，以及两年都有正数且下降的品牌数 declining。"
        "判断 entering 减 exiting 是否贡献过半净增，核对分解。说明端点无登记为何不代表真正进入或退出、哪种品牌编码变化能扭曲结论，设计验证。",
        [
            "按净进出贡献判断并核对增长恒等式。",
            "给出零登记但未退出或并非新进入的实际情形。",
            "说明改名、分拆等使品牌间转移被误算的方向。",
            "复核品牌变动贡献。",
        ],
        dict(
            growth=increase,
            entering=new,
            exiting=old,
            retained=sum(y.bev - x.bev for x, y in p if min(x.bev, y.bev) > 0),
            declining=sum(x.bev > y.bev > 0 for x, y in p),
        ),
        """WITH d AS (SELECT brand,SUM((year=2020)*bev) x,SUM((year=2025)*bev) y FROM t GROUP BY brand)
        SELECT SUM(y-x),SUM((x=0)*y),SUM((y=0)*x),SUM((x*y>0)*(y-x)),SUM(x>y AND y>0) FROM d""",
        years=[2020, 2025],
    )

    both = [(x, y) for x, y in p if min(total(x), total(y)) >= 1000]
    diff = [(y.bev - x.bev, x.diesel - y.diesel) for x, y in both]
    match = sum(max(0, min(x, y)) for x, y in diff)
    t.task(
        7,
        "brand year bev diesel plug other",
        "只取2020及2025两年各自四类合计均≥1000辆的品牌。对每品牌取纯电增量和柴油减少量（均为2020到2025变化的相应方向，负值截零）。"
        "报入选品牌数 n、两量分别合计 electric、decline、仅同品牌内一增配一减的最大配对数 withinBrand、跨品牌自由配对能新增的对数 extra。"
        "同品牌可配对量占纯电增量≥一半才优先研究品牌内替代。判断，说明配对上限为何不是实际换购率、给出可能制造伪替代的需求冲击和验证设计。",
        [
            "按同品牌配对份额判断。",
            "说明汇总流量未识别同一购买者的前后车型。",
            "说明一种冲击怎样同时增加纯电、减少柴油却无直接换购。",
            "核验真正替代。",
        ],
        dict(
            n=len(both),
            electric=sum(max(0, x) for x, y in diff),
            decline=sum(max(0, y) for x, y in diff),
            withinBrand=match,
            extra=min(sum(max(0, x) for x, y in diff), sum(max(0, y) for x, y in diff)) - match,
        ),
        """WITH a AS (SELECT brand,MAX(0,SUM(bev*CASE year WHEN 2020 THEN -1 ELSE 1 END)) x,
        MAX(0,SUM(diesel*CASE year WHEN 2020 THEN 1 ELSE -1 END)) y FROM t WHERE year IN (2020,2025)
        GROUP BY brand HAVING MIN(bev+plug+diesel+other)>=1000)
        SELECT COUNT(*),SUM(x),SUM(y),SUM(MIN(x,y)),MIN(SUM(x),SUM(y))-SUM(MIN(x,y)) FROM a""",
    )

    paths = [[r.year for r in g if r.bev >= 500] for g in panel.values()]
    hits = [p for p in paths if p and p[0] <= 2023]
    t.task(
        8,
        "brand year bev",
        "评估纯电售后网点签约触发。每品牌以观察窗内首次年登记≥500辆为起点，只研究起点不晚于2023者。报品牌数 n、首年后紧接两年都达标的品牌数 stable、次年失守但第二年恢复的数量 rebound、这两年相对每年500的缺口正部之和 gap（逐品牌逐年，不抵消）。"
        "若持续达标不足八成就要求推迟签约。解释为何截去晚起点、样本左端截断又会怎样偏置持续率、登记量为何可能错估服务需求，设计验证。",
        [
            "比较持续率并判断。",
            "解释后续观察期不足及早期已达标的存续品牌可能带来选择偏差。",
            "给出登记量与实际维修需求错位的机制。",
            "验证签约触发效果。",
        ],
        dict(
            n=len(hits),
            stable=sum(h[1:3] == [h[0] + 1, h[0] + 2] for h in hits),
            rebound=sum(h[1:2] == [h[0] + 2] for h in hits),
            gap=sum(
                max(0, 500 - r.bev)
                for g in panel.values()
                if any(r.bev >= 500 and r.year <= 2023 for r in g)
                for r in g
                if r.year - min(z.year for z in g if z.bev >= 500) in (1, 2)
            ),
        ),
        """WITH a AS (SELECT brand,MIN(year) y FROM t WHERE bev>=500 GROUP BY brand HAVING MIN(year)<=2023)
        SELECT COUNT(*),SUM(b.bev>=500 AND c.bev>=500),SUM(b.bev<500 AND c.bev>=500),SUM(MAX(0,500-b.bev)+MAX(0,500-c.bev))
        FROM a JOIN t b ON b.brand=a.brand AND b.year=y+1 JOIN t c ON c.brand=a.brand AND c.year=y+2""",
    )


def panels():
    t = Table(
        "eia860.zip",
        "year tracking fixed crystal film ac summer winter dc",
        solar(),
        "美国2021年在册可运行光伏机组，每行一台，容量均kW。ac 铭牌交流容量，dc 直流净容量，summer、winter 为夏冬季容量。",
    )
    a = t.rows
    target = sum(r.ac for r in a)

    def excess(r, limit):
        return max(0, limit * r.dc - 100 * r.ac)

    t.task(
        9,
        "ac dc",
        "用出力同时达到 dc 的85%做理想化压力情景，输出逐台封顶 ac，不计其他损耗。报严格触顶（潜在值大于上限）台数 clipped、潜在总功率 potential、逐台封顶后合计 delivered、改为合计后按总 ac 封顶会高估多少 over。"
        "若高估占 delivered 超2%就拒绝集中封顶近似。说明高估的物理约束、此情景为何不能直接换算年损失，设计验证。",
        [
            "按交付量基准判断。",
            "解释低载机组余量不能转给他机。",
            "联系辐照时序或实际变流效率说明年损失限制。",
            "复核削顶功率。",
        ],
        dict(
            clipped=sum(excess(r, 85) > 0 for r in a),
            potential=sum(85 * r.dc for r in a) / 100,
            delivered=sum(min(85 * r.dc, 100 * r.ac) for r in a) / 100,
            over=sum(excess(r, 85) for r in a) / 100 - max(0, sum(85 * r.dc for r in a) / 100 - target),
        ),
        """WITH x AS (SELECT ac,dc*85 d,MIN(ac*100,85*dc) y FROM t)
        SELECT SUM(d>100*ac),SUM(d)/100.,SUM(y)/100.,(MIN(SUM(d),100*SUM(ac))-SUM(y))/100. FROM x""",
    )

    fixed = sum(min(r.summer, r.winter) for r in a)
    pooled = min(sum(r.summer for r in a), sum(r.winter for r in a))
    t.task(
        10,
        "summer winter",
        "考察两季交付承诺。逐台承诺量不随季节变化且两季均可满足时，报合计最大值 locked；若允许按季在机组间重分配而两季总承诺相同，报理论最大值 pooled。"
        "报夏强于冬和冬强于夏台数 hot、cold，及重分配相对增量 gain（以 locked 为分母，小数）。增量至少0.5%才研究联营。解释增益来源、什么样的同时失效会使两种估计都过高，设计验证。",
        [
            "按增量门槛判断。",
            "解释季节互补允许机组间替代。",
            "说明共因冲击如何让登记容量高于同时可用容量。",
            "核验季节可交付量。",
        ],
        dict(
            locked=fixed,
            pooled=pooled,
            hot=sum(r.summer > r.winter for r in a),
            cold=sum(r.summer < r.winter for r in a),
            gain=pooled / fixed - 1,
        ),
        """WITH s AS (SELECT (SUM(summer+winter)-SUM(ABS(summer-winter)))/2 l,MIN(SUM(summer),SUM(winter)) p,
        SUM(summer>winter) h,SUM(summer<winter) c FROM t) SELECT l,p,h,c,1.*p/l-1 FROM s""",
    )

    g = [r for r in a if r.tracking != r.fixed]
    yearly = by(g, lambda r: r.year)

    def ratio(data, k):
        group = [r for r in data if r.tracking == k]
        return sum(r.dc for r in group) / sum(r.ac for r in group)

    d = {
        y: ratio(v, 1) - ratio(v, 0)
        for y, v in yearly.items()
        if min(sum(x.tracking == k for x in v) for k in (0, 1)) >= 20
    }
    t.task(
        11,
        "year tracking fixed dc ac",
        "tracking 和 fixed 为单轴跟踪与固定倾角的肯定标记。仅保留恰有一个1的机组，按投运年 year 比较。组容配比为组内 dc 合计除以 ac 合计，差一律跟踪减固定。"
        "报全样本差 raw，另仅用两组各≥20台的年份报年数 years、年差等权均值 annual、最小年差 minimum 和年差为正的年数 positive。"
        "判断能否声称合格年份均为正，解释汇总权重与投运年构成、举一种能反转差值方向的选址混杂并设计验证。",
        [
            "据年差判定是否普遍为正。",
            "区分按交流容量隐式加权和按年等权，联系组间年份构成。",
            "描述选址因素如何关联技术选择和容配比并可能反转方向。",
            "核查技术差异。",
        ],
        dict(
            raw=ratio(g, 1) - ratio(g, 0),
            years=len(d),
            annual=mean(d.values()),
            minimum=min(d.values()),
            positive=sum(v > 0 for v in d.values()),
        ),
        """WITH x AS (SELECT * FROM t WHERE tracking+fixed=1),v AS (SELECT year,SUM(tracking*dc)*1./SUM(tracking*ac)-SUM(fixed*dc)*1./SUM(fixed*ac) d FROM x
        GROUP BY year HAVING MIN(SUM(tracking),SUM(fixed))>=20)
        SELECT (SELECT SUM(dc)*1./SUM(ac) FROM x WHERE tracking)-(SELECT SUM(dc)*1./SUM(ac) FROM x WHERE fixed),COUNT(*),AVG(d),MIN(d),SUM(d>0) FROM v""",
    )

    split = [sum(r.dc for r in a if r.crystal == i and r.film == j) for i, j in ((1, 0), (0, 1), (1, 1), (0, 0))]
    t.task(
        12,
        "crystal film dc",
        "crystal、film 分别表示晶硅、碲化镉薄膜的肯定标记。采购情景限定单标机组全量归其标记，双标容量可任意拆给两者，均未标全归其他。"
        "报双标和无标机组直流容量总和（分报 both、neither）、晶硅份额下上界 low、high（全体 dc 作分母，比例用小数）及两标各自独立求和再合计超出至少一标总容量的 excess。"
        "判断能否在全部分配下保证晶硅份额超七成，说明重复统计和未标记误读的影响、容量为何不能代替材料采购量，设计验证。",
        [
            "按下上界判断七成保证。",
            "解释双标重复及无肯定标志未必代表完全不含材料。",
            "说明容量至采购量还需材料强度或等价信息。",
            "复核材料构成。",
        ],
        dict(
            both=split[2],
            neither=split[3],
            low=split[0] / sum(split),
            high=(split[0] + split[2]) / sum(split),
            excess=split[2],
        ),
        """SELECT SUM(dc*crystal*film),SUM(dc*(1-MAX(crystal,film))),1.*SUM(dc*(crystal-film=1))/SUM(dc),1.*SUM(dc*crystal)/SUM(dc),SUM(dc*(crystal+film-MAX(crystal,film))) FROM t""",
    )


def enterprise():
    t = Table(
        "nes.zip",
        "state county sector units receipts flag",
        commerce(),
        "美国2018无雇员经营统计，一行一个县 county 与行业 sector 的公开单元。units 为经营单位数，receipts 为营业收入千美元。仅限表内所列行业。",
    )
    a = t.rows
    counties = by(a, lambda r: r.county)
    full = [g for g in counties.values() if len(g) == 15]

    def leader(g, k):
        return max(g, key=lambda r: (getattr(r, k), -r.sector))

    t.task(
        13,
        "county sector units receipts",
        "只取15个行业齐全的县。每县只能服务一个行业，甲选经营单位数最多者，乙选营业收入最高者，并列均取行业码小者。"
        "报县数 n、两者选中不同行业的县数 changed，甲、乙各自触达的收入合计 demandA、demandB（百万美元），以及改用乙少触达的经营单位总数 lost。"
        "若收入增益相对甲超25%才改用乙。解释两目标何以冲突、齐全县限定可能造成的方向性选择偏差，并设计验证。",
        [
            "按相对甲增益判断。",
            "用单户收入差异解释规模排序与金额排序。",
            "说明齐全县有何系统差异及可能如何改变增益。",
            "检验真实服务收益。",
        ],
        dict(
            n=len(full),
            changed=sum(leader(g, 'units') != leader(g, 'receipts') for g in full),
            demandA=sum(leader(g, 'units').receipts for g in full) / 1000,
            demandB=sum(leader(g, 'receipts').receipts for g in full) / 1000,
            lost=sum(leader(g, 'units').units - leader(g, 'receipts').units for g in full),
        ),
        """WITH x AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY county ORDER BY units DESC,sector) i,ROW_NUMBER() OVER(PARTITION BY county ORDER BY receipts DESC,sector) j,COUNT(*) OVER(PARTITION BY county) n FROM t)
        SELECT SUM(i=1),SUM(i=1 AND j>1),SUM((i=1)*receipts)/1000.,SUM((j=1)*receipts)/1000.,SUM(units*((i=1)-(j=1))) FROM x WHERE n=15""",
    )

    def intensity(g):
        return sum(r.receipts for r in g) / sum(r.units for r in g)

    pairs = [
        (intensity(g), intensity([r for r in g if r.flag == 1]))
        for g in counties.values()
        if any(r.flag == 1 for r in g)
    ]
    t.task(
        14,
        "county sector units receipts flag",
        "flag 是收入发布扰动标志，1为G，2为H，3为J。审计只用G的影响。保留至少有一个G的县，每县以收入合计/单位数合计为强度。"
        "报县数 n、全标志及仅G时的县等权平均强度 allMean、cleanMean、只用G使强度从不足50变为≥50的县数 up 和反向县数 down。"
        "若跨线县超过入选县的1%就不自动筛除非G。解释为何删行业不是复原未扰动收入、给出改变跨线方向的构成机制及验证。",
        [
            "据双向跨线合计判断。",
            "说明G仍是公开统计且删除改变行业覆盖。",
            "联系被删行业单户收入高低说明跨线方向。",
            "检验筛除引起的偏差。",
        ],
        dict(
            n=len(pairs),
            allMean=mean(x for x, y in pairs),
            cleanMean=mean(y for x, y in pairs),
            up=sum(x < 50 <= y for x, y in pairs),
            down=sum(y < 50 <= x for x, y in pairs),
        ),
        """WITH a AS (SELECT county,1.*SUM(receipts)/SUM(units) x,1.*SUM(receipts*(flag=1))/SUM(units*(flag=1)) y FROM t GROUP BY county)
        SELECT COUNT(*),AVG(x),AVG(y),SUM(x<50 AND y>=50),SUM(y<50 AND x>=50) FROM a WHERE y IS NOT NULL""",
    )

    def benchmark(r, peers):
        return r.receipts * sum(z.units for z in peers) >= 2 * r.units * sum(z.receipts for z in peers)

    groups = by(a, lambda r: (r.state, r.sector))
    x = [
        (benchmark(r, g), benchmark(r, [z for z in g if z != r]), r)
        for g in groups.values()
        if len(g) >= 5
        for r in g
    ]
    t.task(
        15,
        "state county sector receipts units",
        "在至少有5个县的州 state ×行业组筛查。若某县收入/单位数≥组内总收入/总单位数的两倍就复核。分别把本县包含在组内和从参照组剔除。"
        "报合格县行业行数 n、两规则触发行数 inclusive、exclusive、仅剔除后新触发行数 extra 及这些行合计单位数 exposed。"
        "判断纳入自身能否制造额外触发，解释加权方向及大县的影响、为什么触发不等于统计出错，设计验证。",
        [
            "按触发集合判断包含自身是否新增。",
            "说明纳入自身把参照拉向本县且大县影响更强。",
            "给出正常高强度的业务解释。",
            "检验触发真实性。",
        ],
        dict(
            n=len(x),
            inclusive=sum(i for i, j, r in x),
            exclusive=sum(j for i, j, r in x),
            extra=sum(j and not i for i, j, r in x),
            exposed=sum(r.units for i, j, r in x if j and not i),
        ),
        """WITH g AS (SELECT *,SUM(receipts) OVER w v,SUM(units) OVER w u,COUNT(*) OVER w n FROM t WINDOW w AS (PARTITION BY state,sector)),
        a AS (SELECT units,receipts*u>=2*v*units i,receipts*(u-units)>=2*(v-receipts)*units j FROM g WHERE n>=5)
        SELECT COUNT(*),SUM(i),SUM(j),SUM(j AND NOT i),SUM(units*(j AND NOT i)) FROM a""",
    )


def electricity():
    fields = "area year basic dual regular special"
    t = Table(
        "energy.xlsx",
        fields,
        power(),
        "英国大不列颠地方区 area 年度居民电表，basic、dual 分别为标准和 Economy 7 电表数量，regular、special 为对应全年用电（取整MWh）。",
    )
    panel = by(t.rows, lambda r: r.area)
    assert all([r.year for r in g] == list(range(2015, 2026)) for g in panel.values())
    a = [g[-1] for g in panel.values()]
    gap = lambda r: r.special / r.dual - r.regular / r.basic
    t.task(
        16,
        fields,
        "2025年以标准电表为参照估算 Economy 7 每表用电差。报全区合并的差 raw、把各区各自标准表均耗按该区 dual 数加权作新参照所得差 adjusted（均为后类减前类，kWh/表）。"
        "报区内差为负的区数 lower，及所有区内正差乘本区 dual 后的合计 excess（MWh）。判断地域校正是否使差扩大，解释构成作用、为何不能把 excess 当可节电量，设计验证。",
        [
            "按两差比较判断。",
            "说明两类电表地域分布不同怎样影响参照。",
            "举出家庭选择或设备负荷差异使可节电量偏离的机制。",
            "验证实际可节电量。",
        ],
        dict(
            raw=1000
            * (
                sum(r.special for r in a) / sum(r.dual for r in a)
                - sum(r.regular for r in a) / sum(r.basic for r in a)
            ),
            adjusted=1000 * math.fsum(r.dual * gap(r) for r in a) / sum(r.dual for r in a),
            lower=sum(gap(r) < 0 for r in a),
            excess=math.fsum(max(0, r.dual * gap(r)) for r in a),
        ),
        """WITH x AS (SELECT *,special-1.*dual*regular/basic v FROM t WHERE year=2025)
        SELECT SUM(special)*1000./SUM(dual)-SUM(regular)*1000./SUM(basic),1000.*SUM(v)/SUM(dual),SUM(v<0),SUM(MAX(v,0)) FROM x""",
        years=[2025],
    )

    d = [(g[0], g[-1]) for g in panel.values()]
    decline = sum(x.dual - y.dual for x, y in d)
    potential = sum(min(max(x.dual - y.dual, 0), max(y.basic - x.basic, 0)) for x, y in d)
    t.task(
        17,
        "area year basic dual",
        "审核2015到2025电表变动。逐区考虑一个简化账本，只允许双时段表 dual 转标准表 basic、标准表新增、双时段表退出。"
        "报全体区 dual 净减少量 net、满足账本方向约束的区数 feasible、只取这些区时最多可归为转表的数量 switches、达到该上限后至少需新增的标准表 additions 与退出的双时段表 exits。"
        "判断账本能否覆盖所有区，解释为何转表数不可由存量唯一识别、举出破坏该账本的现实过程，设计验证。",
        [
            "按双方向约束判断全区可行性。",
            "说明转表与新增加退出可产生相同存量。",
            "给出一种违反允许流向的具体过程。",
            "验证转表轨迹。",
        ],
        dict(
            net=decline,
            feasible=sum(x.dual >= y.dual and x.basic <= y.basic for x, y in d),
            switches=potential,
            additions=sum(y.basic - x.basic for x, y in d if x.dual >= y.dual and x.basic <= y.basic) - potential,
            exits=sum(x.dual - y.dual for x, y in d if x.dual >= y.dual and x.basic <= y.basic) - potential,
        ),
        """WITH x AS (SELECT a.dual-b.dual d,b.basic-a.basic c FROM t a JOIN t b USING(area) WHERE a.year=2015 AND b.year=2025),
        y AS (SELECT * FROM x WHERE MIN(d,c)>=0)
        SELECT (SELECT SUM(d) FROM x),COUNT(*),SUM(MIN(c,d)),SUM(MAX(0,c-d)),SUM(MAX(0,d-c)) FROM y""",
    )

    use = lambda r: (r.regular + r.special) / (r.basic + r.dual)
    gaps = [(g[-1], mean(use(r) for r in g[-4:-1]), use(g[-2])) for g in panel.values()]

    def error(r, v):
        return abs((r.basic + r.dual) * v - r.regular - r.special)

    t.task(
        18,
        fields,
        "规划方已知2025年各区电表总数，拟预测合计居民电量。用当区2022—2024各年总电量/总表数的算术均值，或只用2024年该比值，分别乘2025表数。"
        "报两法各区绝对误差之和 smooth、recent（按上文顺序），均值法预测合计减实测合计 bias（均MWh），均值法区内绝对误差更小的区数 wins。只有 smooth 更小且过半区胜出才采用。"
        "判断，解释均值法的降噪与趋势风险、已知表数使验证对真实预测有什么限制，设计验证。",
        [
            "同时检查总误差与胜率。",
            "解释平滑随机年度波动和存在趋势时的滞后。",
            "说明事前可能不知道当年表数，实际还需评估数量预测误差。",
            "检验事前预测。",
        ],
        dict(
            smooth=math.fsum(error(r, u) for r, u, v in gaps),
            recent=math.fsum(error(r, v) for r, u, v in gaps),
            bias=math.fsum((r.basic + r.dual) * u - r.regular - r.special for r, u, v in gaps),
            wins=sum(error(r, u) < error(r, v) for r, u, v in gaps),
        ),
        """WITH x AS (SELECT *,AVG(1.*(regular+special)/(basic+dual)) OVER w u,LAG(1.*(regular+special)/(basic+dual)) OVER w v
        FROM t WHERE year>=2022 WINDOW w AS (PARTITION BY area ORDER BY year ROWS BETWEEN 3 PRECEDING AND 1 PRECEDING)),
        a AS (SELECT u*(basic+dual)-regular-special d,v*(basic+dual)-regular-special e FROM x WHERE year=2025)
        SELECT SUM(ABS(d)),SUM(ABS(e)),SUM(d),SUM(ABS(d)<ABS(e)) FROM a""",
        years=[2022, 2023, 2024, 2025],
    )

    lows = [(min(g, key=use), g[-1]) for g in panel.values()]
    t.task(
        19,
        fields,
        "能否用历史最低单耗作为2025普遍可达的用电目标？对每区用年度两类用电合计除以表数合计，2015—2025全窗取最低年，并列取最早。"
        "报最低年为2025的区数 current、最低年为2023的区数 prior、2025相对本区最低单耗高出的比例严格大于5%的区数 missed；逐区把单耗压到历史最低，报按2025表数合计的理论降幅 saving（MWh）。"
        "若 missed 过半就否决目标普遍可达。说明判断、选最小值的偏差、一个使单耗不可比的用户结构变化和验证办法。",
        [
            "以未达区数判断。",
            "说明多次择低容易选中偶然低值。",
            "举出具体的用户构成变化及对单耗的作用方向。",
            "验证目标可达性。",
        ],
        dict(
            current=sum(x.year == 2025 for x, y in lows),
            prior=sum(x.year == 2023 for x, y in lows),
            missed=sum(use(y) > 1.05 * use(x) for x, y in lows),
            saving=math.fsum((use(y) - use(x)) * (y.basic + y.dual) for x, y in lows),
        ),
        """WITH a AS (SELECT *,1.*(regular+special)/(basic+dual) v FROM t), b AS (SELECT *,FIRST_VALUE(year) OVER w y,MIN(v) OVER w z FROM a WINDOW w AS (PARTITION BY area ORDER BY v,year))
        SELECT SUM(y=2025),SUM(y=2023),SUM(v>1.05*z),SUM((v-z)*(basic+dual)) FROM b WHERE year=2025""",
    )


def transit():
    t = Table(
        "bus.ods",
        "area year trips perHead",
        buses(),
        "英格兰地方公交，area 为表内交通区编号，year 为截至该年3月的年度，trips 为估算客运人次，perHead 为人均次数。只评表内完整区。",
    )
    g = by(t.rows, lambda r: r.area)
    p = [(v[9], v[-1]) for v in g.values()]
    t.task(
        20,
        "area year trips perHead",
        "以2019为基期评估2026恢复，达到或超过基期即恢复。报按总人次恢复的区数 volume、按人均恢复的区数 intensity、总人次恢复但人均未恢复的区数 divergence。"
        "由人次/人均次数推算各区规模，报全表两年规模合计的相对变化 growth（2026减2019除以2019，小数），以及2026规模乘2019人均次数后全区合计超过2026实绩的人次 gap（有符号）。"
        "判断总量恢复是否保证人均恢复，解释规模效应和人口口径变化如何误导客流归因，设计验证。",
        [
            "据同区反例判断。",
            "说明人口增长可掩盖人均出行下降。",
            "给出具体分母变化如何制造表观恢复或下降。",
            "检验人均出行变化。",
        ],
        dict(
            volume=sum(y.trips >= x.trips for x, y in p),
            intensity=sum(y.perHead >= x.perHead for x, y in p),
            divergence=sum(y.trips >= x.trips and y.perHead < x.perHead for x, y in p),
            growth=math.fsum(y.trips / y.perHead for x, y in p) / math.fsum(x.trips / x.perHead for x, y in p) - 1,
            gap=math.fsum(y.trips * (x.perHead / y.perHead - 1) for x, y in p),
        ),
        """SELECT SUM(b.trips>=a.trips),SUM(b.perHead>=a.perHead),SUM(b.trips>=a.trips AND b.perHead<a.perHead),
        SUM(b.trips/b.perHead)/SUM(a.trips/a.perHead)-1,SUM(b.trips/b.perHead*a.perHead)-SUM(b.trips) FROM t a JOIN t b USING(area)
        WHERE a.year=2019 AND b.year=2026""",
    )

    series = [v[9:] for v in g.values()]
    deficits = [sum(max(0, v[0].trips - r.trips) for r in v[2:]) for v in series]
    t.task(
        21,
        "area year trips",
        "评估2021—2026累计客流缺口。每区把2019年度人次当该区每年基线，缺口按区年取基线减当年实绩的正部，再合计 gross；容许区年盈余抵扣后报有符号净缺口 net。"
        "把各区六年正部合计降序排列，报覆盖 gross 至少一半所需最少区数 top，及2021年度贡献占 gross 的比例 share。判断只支持五区能否覆盖一半历史缺口，解释抵扣局限和既有趋势如何翻转优先顺序，设计验证。",
        [
            "依据最小区数判断五区能力。",
            "解释跨区或跨年盈余无法抵补的业务原因。",
            "说明基期前趋势若持续会如何改变反事实及地区排序。",
            "检验优先顺序。",
        ],
        dict(
            gross=sum(deficits),
            net=sum(v[0].trips - r.trips for v in series for r in v[2:]),
            top=next(
                k for k in range(1, len(g) + 1) if 2 * sum(sorted(deficits, reverse=True)[:k]) >= sum(deficits)
            ),
            share=sum(max(v[0].trips - v[2].trips, 0) for v in series) / sum(deficits),
        ),
        """WITH x AS (SELECT b.area,b.year,a.trips-b.trips d FROM t a JOIN t b USING(area) WHERE a.year=2019 AND b.year>=2021),
        s AS (SELECT area,SUM(MAX(0,d)) v,SUM(d) n,SUM((year=2021)*MAX(0,d)) q FROM x GROUP BY area),
        z AS (SELECT *,SUM(v) OVER(ORDER BY v DESC,area) c,SUM(v) OVER() p FROM s)
        SELECT SUM(v),SUM(n),SUM(c*2<p)+1,1.*SUM(q)/SUM(v) FROM z""",
        years=[2019, 2021, 2022, 2023, 2024, 2025, 2026],
    )

    def trend(v):
        return (v[9].perHead - v[4].perHead) / 5

    dev = [(v[-1].perHead, v[9].perHead, v[9].perHead + 7 * trend(v)) for v in g.values()]
    t.task(
        22,
        "area year perHead",
        "2019年末冻结两种2026人均预测。甲保持2019，乙从2019按2014到2019每年平均绝对量变化（终值减初值除5，保留方向）外推7年，不设下限。"
        "报乙预测为负的区数 invalid；全区等权平均绝对误差 flat 和 trend（甲乙），乙绝对误差严格较小的区数 wins，及乙预测减实绩的均差 bias。"
        "乙需要全非负且平均误差更低才替换。判断、解释负值或趋势失效机制、为何不能用同批数据事后修正又验证，设计复核。",
        [
            "同时检查可行性与误差。",
            "说明线性趋势如何受结构断点或实际下界影响。",
            "说明同一验证期调参与评分带来乐观选择。",
            "另作时间外验证。",
        ],
        dict(
            invalid=sum(y < 0 for a, x, y in dev),
            flat=mean(abs(x - a) for a, x, y in dev),
            trend=mean(abs(y - a) for a, x, y in dev),
            wins=sum(abs(y - a) < abs(x - a) for a, x, y in dev),
            bias=mean(y - a for a, x, y in dev),
        ),
        """WITH x AS (SELECT b.perHead-a.perHead f,2.4*b.perHead-1.4*c.perHead v,a.perHead obs FROM t a JOIN t b USING(area)
        JOIN t c USING(area) WHERE a.year=2026 AND b.year=2019 AND c.year=2014)
        SELECT SUM(v<0),AVG(ABS(f)),AVG(ABS(v-obs)),SUM(ABS(v-obs)<ABS(f)),AVG(v-obs) FROM x""",
    )

    before = [(r.area, r.year, r.trips - v[i - 1].trips) for v in g.values() for i, r in enumerate(v) if i]
    annual = by(before, lambda p: p[1])
    counts = {y: sum(x < 0 for _, _, x in v) for y, v in annual.items()}
    worst = max(counts, key=lambda y: (counts[y], -y))
    t.task(
        23,
        "area year trips",
        "从2011年起逐区比上年，下降区数最多的年度为冲击年（并列取早）。报该年 yearHit、下降区数 countDown、该年全区人次合计净变动 net（新减旧），以及该年下降区中次年回升但仍低于冲击前一年水平的区数 partial、次年恢复至冲击前水平或更高的区数 full。"
        "判断次年有回升是否足以判恢复，说明低基数对百分比反弹的作用与各区同步下滑为何不能作独立重复，设计验证。",
        [
            "按回升未恢复区数判断。",
            "解释百分比反弹时低基数的作用。",
            "提出共同冲击并解释为何区间相关。",
            "核验是否真实恢复。",
        ],
        dict(
            yearHit=worst,
            countDown=counts[worst],
            net=sum(x for _, _, x in annual[worst]),
            partial=sum(x < 0 < y < -x for (_, _, x), (_, _, y) in zip(annual[worst], annual[worst + 1])),
            full=sum(x < 0 and y >= -x for (_, _, x), (_, _, y) in zip(annual[worst], annual[worst + 1])),
        ),
        """WITH x AS (SELECT year,trips,LAG(trips) OVER w p,LEAD(trips) OVER w n FROM t WINDOW w AS (PARTITION BY area ORDER BY year))
        SELECT year,SUM(p>trips),SUM(trips-p),SUM(p>n AND n>trips),SUM(p>trips AND n>=p) FROM x WHERE p IS NOT NULL
        GROUP BY year ORDER BY 2 DESC,1 LIMIT 1""",
    )


def farms():
    t = Table(
        "farm.ods",
        "area year holdings total cereal arable produce grass",
        land(),
        "英格兰地方商业农场统计，area 按地区名归并，year 为调查年。total 总面积和作物面积单位均为0.01公顷。空白不可用，不能当零。",
    )
    a = t.rows
    active = [r for r in a if r.year == 2025 and r.total]
    complete = [r for r in active if r.produce is not None]
    covered = sum(r.total for r in complete)
    t.task(
        24,
        "area year total produce",
        "2025年评估果蔬面积 produce 份额。限总面积正的地区。报有果蔬读数区数 n、这些区覆盖的总面积比例 coverage、其果蔬合计/其总面积合计 observed。"
        "将所有区总面积作分母，若未公布地区果蔬占本区面积分别假设统一为0和10%，报全体份额 zero、ten，另报全体份额达到1.5%所需的未公布地区合计果蔬/合计总面积比例 required（已达到取0，所有比例用小数）。"
        "判断1.5%结论对两情景是否稳健。解释非随机缺报会怎样扭曲完整区比例、为何情景区间不是统计保证，设计不披露单区值的验证。",
        [
            "逐一比较两情景与1.5%并判断稳健性。",
            "给出缺报与种植结构有关的机制及偏差方向。",
            "说明假设比例未获概率校准或硬界证据。",
            "仅以汇总方式核查。",
        ],
        dict(
            n=len(complete),
            coverage=covered / sum(r.total for r in active),
            observed=sum(r.produce for r in complete) / covered,
            zero=sum(r.produce for r in complete) / sum(r.total for r in active),
            ten=(sum(r.produce for r in complete) + 0.1 * (sum(r.total for r in active) - covered))
            / sum(r.total for r in active),
            required=max(
                0.0,
                (0.015 * sum(r.total for r in active) - sum(r.produce for r in complete))
                / (sum(r.total for r in active) - covered),
            ),
        ),
        """WITH g AS (SELECT COUNT(produce) n,1.*SUM(total) x,SUM((produce IS NULL)*total) u,SUM(produce) y FROM t
        WHERE year=2025 AND total>0) SELECT n,1-u/x,y/(x-u),y/x,(y+.1*u)/x,MAX(0.,(.015*x-y)/u) FROM g""",
    )

    def low(r):
        return min(10000, r.total)

    def high(r):
        return min(10000 * r.holdings, r.total)

    t.task(
        25,
        "area year holdings total",
        "按农场面积的首100公顷提供测绘服务（每场单独封顶100）。2025年只看农场数 holdings 正的地区。假设面积可在区内各场间任意非负连续分配，无其他条件。"
        "报总农场数 farms、按区内各场均分土地的可服务面积 equal、所有允许分配下全体最小和最大可服务面积 low、high（面积均报公顷），以及无论如何分配、可服务面积都相同的地区数 certain。"
        "假设测绘按服务面积定价，按防止超支判断均分法作为预算是否保守，证明两端能达到，解释边界情景与真实农场分布的差别，设计验证。",
        [
            "明确均分预算位于上界，按防超支口径解释。",
            "说明单场集中可达下界，均分可达按总额和场数封顶的上界。",
            "给出限制现实极端分配的具体条件。",
            "核验逐场封顶后合计。",
        ],
        dict(
            farms=sum(r.holdings for r in active),
            equal=math.fsum(r.holdings * min(100, r.total / (100 * r.holdings)) for r in active),
            low=sum(map(low, active)) / 100,
            high=sum(map(high, active)) / 100,
            certain=sum(low(r) == high(r) for r in active),
        ),
        """WITH v AS (SELECT holdings n,total x,MIN(total,10000) a,MIN(total,10000*holdings) b FROM t WHERE year=2025 AND holdings>0)
        SELECT SUM(n),SUM(b)/100.,SUM(a)/100.,SUM(b)/100.,SUM(a=b) FROM v""",
    )

    cells = by([r for r in a if r.year in (2024, 2025) and r.cereal is not None and r.total], lambda r: r.area)
    pairs = [(x, y) for v in cells.values() if len(v) == 2 for x, y in [sorted(v, key=lambda r: r.year)]]
    delta = sum(y.cereal - x.cereal for x, y in pairs)
    early = math.fsum((y.total - x.total) * x.cereal / x.total for x, y in pairs)
    late = math.fsum((y.total - x.total) * y.cereal / y.total for x, y in pairs)
    t.task(
        26,
        "area year total cereal",
        "研究2024至2025谷物 cereal 面积净变化。仅取两年总面积均正且谷物读数齐全的同名地区。设区内谷物面积为总面积乘谷物占比。"
        "报配对地区数 pairs、全体谷物变化 net（末减初）。逐区分别按初年、末年占比不变计算仅由总面积变动产生的谷物面积变化，再各自合计 base、end。"
        "取这两数均值作为规模贡献 scale，其余为结构贡献 mix（面积均公顷）。若按两种固定占比拆分时，剩余项绝对值均大于对应规模项，才称结构主导。"
        "判断；说明两种拆分为何可能不同、举一种能造成表观结构变化却并无地块改种的调查变化，设计验证。",
        [
            "按两端拆分分别比较绝对贡献并判断。",
            "解释总面积与占比同时变化的交互项由不同部分承担。",
            "说明覆盖或边界改变如何改变作物占比。",
            "复核固定覆盖下的结构变化。",
        ],
        dict(
            pairs=len(pairs),
            net=delta / 100,
            base=early / 100,
            end=late / 100,
            scale=(early + late) / 200,
            mix=(2 * delta - early - late) / 200,
        ),
        """WITH p AS (SELECT a.total x,b.total y,a.cereal u,b.cereal v FROM t a JOIN t b USING(area)
        WHERE a.year=2024 AND b.year=2025 AND a.total>0 AND b.total>0 AND a.cereal+b.cereal IS NOT NULL),
        g AS (SELECT *,1.*u/x f,1.*v/y h FROM p) SELECT COUNT(*),SUM(v-u)/100.,SUM(y*f-u)/100.,
        SUM(v-x*h)/100.,SUM((f+h)*(y-x))/200.,SUM((x+y)*(h-f))/200. FROM g""",
    )


def pipeline():
    t = Table(
        "planning.csv",
        "wind year kw grantDays rejection online appeal",
        permits(),
        "英国可再生能源规划库2026年三季度快照，2010—2024年提交的光伏和陆上风电项目，一行一条申请记录。wind 为1表陆上风电、0表光伏，year 提交年，kw 列示容量千瓦。"
        "grantDays、rejection、online、appeal 依次是批准、拒绝、投运、申诉获准距提交的天数；空白和负数在本题均视为无有效记录。",
    )
    a = t.rows
    first = [
        min([d for d in (r.grantDays, r.rejection) if d is not None and d >= 0], default=None)
        for r in a
        if 2018 <= r.year <= 2022
    ]
    early = sum(d is not None and d <= 180 for d in first)
    unknown = first.count(None)
    t.task(
        27,
        "year grantDays rejection",
        "2018—2022年提交项目首次有决定的时效目标为至少60%在180天内（含）。每行取有效批准或拒绝中较早的天数；都无则未知。"
        "报总数 n、未知数 missing、有效记录中达标数 fast 和达标比例 observed。假定有效首日准确，报把未知全算迟和全算早时整批达标比例 lower、upper。"
        "判断能否承诺达标，解释只看有决定者可能怎样偏、为何较早的已记日期仍可能不等于首次决定。设计核查。",
        [
            "按两界相对60%的位置判断承诺。",
            "给出未知与速度相关的具体过程及偏差方向。",
            "说明事件遗漏或覆盖如何改变首日。",
            "核对真实首个决定日及未知组。",
        ],
        dict(
            n=len(first),
            missing=unknown,
            fast=early,
            observed=early / (len(first) - unknown),
            lower=early / len(first),
            upper=(early + unknown) / len(first),
        ),
        """WITH a AS (SELECT CASE WHEN grantDays>=0 THEN grantDays END g, CASE WHEN rejection>=0 THEN rejection END r
        FROM t WHERE year BETWEEN 2018 AND 2022), b AS (SELECT (g IS NULL AND r IS NULL) u,
        (IFNULL(g,181)<=180 OR IFNULL(r,181)<=180) f FROM a)
        SELECT COUNT(*), SUM(u),SUM(f),1.*SUM(f)/(COUNT(*)-SUM(u)),AVG(f),AVG(f+u) FROM b""",
    )

    denied = [r for r in a if r.rejection is not None and r.rejection >= 0]
    won = [r for r in denied if r.appeal is not None and r.appeal >= r.rejection]
    delivered = [r for r in won if r.online is not None and r.online >= r.appeal]
    t.task(
        28,
        "kw rejection appeal online",
        "项目观察名单拟在首次发现拒绝记录时永久移除该行。全表中报有有效拒绝日的记录数 refused，其中申诉获准日不早于拒绝日的记录数 reversed、后者从拒绝到申诉获准的平均天数 wait。"
        "在 reversed 组内再要求投运日不早于申诉获准日，报剩余记录数 built、容量和 capacity、该容量占所有 refused 列示容量的比例 share。"
        "按不能漏掉任何上述完整路径的要求判断移除规则。解释为何 reversed/refused 不能当申诉成功率，以及时间先后不足以证明是申诉使其投运，设计核查。",
        [
            "用完整路径反例判断永久移除。",
            "说明拒绝者未必申诉且缺少完整申诉分母。",
            "提出影响获准与投运的共同因素或其他可替代路径。",
            "核查拒绝、申诉与投运是否属于同一项目链。",
        ],
        dict(
            refused=len(denied),
            reversed=len(won),
            wait=mean(r.appeal - r.rejection for r in won),
            built=len(delivered),
            capacity=sum(r.kw for r in delivered),
            share=sum(r.kw for r in delivered) / sum(r.kw for r in denied),
        ),
        """WITH a AS (SELECT kw, CASE WHEN appeal>=rejection THEN appeal-rejection END d, online-appeal e
        FROM t WHERE rejection>=0), b AS (SELECT *, CASE WHEN d IS NOT NULL AND e>=0 THEN kw END x FROM a)
        SELECT COUNT(*),COUNT(d),AVG(d),COUNT(x),SUM(x),1.*SUM(x)/SUM(kw) FROM b""",
    )

    paths = [
        r
        for r in a
        if r.year <= 2018 and r.grantDays is not None and r.online is not None and 0 <= r.grantDays <= r.online
    ]
    delta = [(r.online - r.grantDays) - r.grantDays for r in paths]
    t.task(
        29,
        "year kw grantDays online",
        "2010—2018年提交且0≤批准日≤投运日的完整路径，按批准日分前段（提交至批准）和后段（批准至投运），日差不加一。"
        "报路径数 n、后段严格更长的条数 longer、前后段各自的简单平均天数 pre、post、以 kw 加权的后段减前段平均天数差 weighted。"
        "若过半路径后段更长且按项目和按容量两种平均差均正，就优先排查后段。判断是否执行；区分历时和可压缩时间，说明只看投运者如何可能反转全体项目的排查顺序。设计验证。",
        [
            "结合条数及两种平均差逐项判定。",
            "用具体工序或约束说明长历时不等于可节省天数。",
            "举出未投运路径如何使两段相对重要性反转。",
            "检验哪一段可节省更多时间。",
        ],
        dict(
            n=len(paths),
            longer=sum(x > 0 for x in delta),
            pre=mean(r.grantDays for r in paths),
            post=mean(r.online - r.grantDays for r in paths),
            weighted=sum(r.kw * x for r, x in zip(paths, delta)) / sum(r.kw for r in paths),
        ),
        """SELECT COUNT(*),SUM(online>2*grantDays), AVG(grantDays),AVG(online)-AVG(grantDays),
        1.*(SUM(kw*online)-2*SUM(kw*grantDays))/SUM(kw) FROM t WHERE year<=2018 AND grantDays BETWEEN 0 AND online""",
    )

    def rates(wind):
        rows = [r for r in a if r.year <= 2016 and r.wind == wind]
        return [
            sum(r.kw for r in rows if r.online is not None and 0 <= r.online <= d) / sum(r.kw for r in rows)
            for d in (730, 1825)
        ]

    x, y = rates(0), rates(1)
    t.task(
        30,
        "year wind kw online",
        "能否用短期投运率替代长期指标筛选技术？只看2010—2016年提交记录。各技术分母为本技术全部列示容量，分子为有有效投运记录且天数不超过指定窗口的容量。"
        "报光伏在730天和1825天窗口的比例 pvShort、pvLong、风电对应的 windShort、windLong。再报两技术各自长窗投运容量中短窗未捕获的份额 pvMiss、windMiss。"
        "若两者均至多漏掉20%，才接受替代。判断并解释技术间差异的一种工程机制、能使差异失真的一种非技术因素和方向，提出验证。",
        [
            "逐一对照20%判断替代。",
            "具体工程环节怎样改变短长窗捕获差。",
            "说明记录或项目构成等非技术差异及方向。",
            "在独立批次检验替代效果。",
        ],
        dict(
            pvShort=x[0],
            pvLong=x[1],
            windShort=y[0],
            windLong=y[1],
            pvMiss=1 - x[0] / x[1],
            windMiss=1 - y[0] / y[1],
        ),
        """WITH g AS (SELECT wind,1.*SUM(kw) n,SUM(CASE WHEN online BETWEEN 0 AND 730 THEN kw ELSE 0 END) s,
        SUM(CASE WHEN online BETWEEN 731 AND 1825 THEN kw ELSE 0 END) m FROM t WHERE year<=2016 GROUP BY wind)
        SELECT a.s/a.n,(a.s+a.m)/a.n,b.s/b.n,(b.s+b.m)/b.n,1.*a.m/(a.s+a.m),1.*b.m/(b.s+b.m)
        FROM g a, g b WHERE a.wind=0 AND b.wind=1""",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Require the pinned files in raw/")
    args = parser.parse_args()
    RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda name: fetch(name, args.offline), SOURCES))
    for group in (freight, cars, panels, enterprise, electricity, transit, farms, pipeline):
        group()
    if [q["id"] for q in ITEMS] != [f"s{i:02d}" for i in range(1, 31)] or not all(
        1 <= len(src["tables"]) <= 5 for src in SOURCES.values()
    ):
        raise ValueError("Unexpected coverage")
    for name, data in (("provenance", SOURCES), ("manifest", ITEMS)):
        (OUT / (name + ".json")).write_text(
            json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n"
        )
    print(len(SOURCES), "sources,", len(ITEMS), "tasks,", sum(q["rows"] for q in ITEMS), "projected rows")


if __name__ == "__main__":
    main()
