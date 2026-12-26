"""Rebuild the prospective benchmark for applied systems from pinned public releases."""

import argparse
import csv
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
from statistics import median
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/prospective/systems"
RAW = OUT / "raw"
ITEMS = []
SOURCES = {}
UK = ("Open Government Licence v3.0", "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def source(file, domain, name, author, url, download, license_info, length, pin, projection):
    if license_info == UK:
        author += ". Contains public sector information licensed under the Open Government Licence v3.0."
    SOURCES[file] = dict(
        domain=domain,
        sourceId="prospective-systems-" + file.split(".")[0],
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


def fetch(file, offline, metadata=None):
    if metadata is None:
        metadata = SOURCES[file]
    path = RAW / file
    if path.is_file():
        raw = path.read_bytes()
    elif offline:
        raise FileNotFoundError(path)
    else:
        url = metadata["download"]
        limit = metadata["bytes"]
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
        tid = f"s{number:02d}"
        path = OUT / (tid + ".csv")
        names = fields.split()
        rows = self.rows if years is None else [r for r in self.rows if r.year in years]
        if len(set(names)) != len(names) or not all(re.fullmatch("[a-zA-Z][a-zA-Z0-9]+", k) for k in names):
            raise ValueError(tid)
        with path.open("w", encoding="utf-8", newline="") as f:
            w = csv.writer(f, lineterminator="\n")
            w.writerow(names)
            w.writerows([getattr(r, k) for k in names] for r in rows)
        size = path.stat().st_size
        if not (0 < size < 12 * 1024**2 and 0 < len(rows) <= 500000):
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
            if db.execute("SELECT count(*) FROM t").fetchone()[0] != len(rows):
                raise ValueError(tid)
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
        criteria[-1] += "需有独立参照、对照操作和否决结果，其他能检验同一主张的等效设计亦可。"
        question = (
            "按附件全表筛选计算，不抽样，中间不舍入。比例均报小数。区间含端点，空白为缺失。"
            + self.context
            + prompt
            + "请在诊断中提出验证设计，说明独立参照、对照操作及何种结果会否决建议或解释。"
            + f"只返回一个 JSON 对象，数值键为 {'、'.join(gold)}，另给字符串键 diagnosis，用中文说明判断、证据、局限和验证方案。计数用整数，其余数值至少保留六位小数或给出原值。"
        )
        if len(question) > 1500 or len(criteria) != 4 or len(set(criteria)) != 4 or not 4 <= len(gold) <= 7:
            raise ValueError(tid)
        item = {k: self.src[k] for k in ("domain", "sourceId", "sourceName", "url")}
        item.update(
            id=tid,
            csv=path.name,
            rows=len(rows),
            sha256=digest(path.read_bytes()),
            question=question,
            questionSha256=digest(question.encode()),
            expected={k: round(v, 10) for k, v in gold.items()},
            tolerance={k: 0 if type(v) is int else 1e-6 for k, v in gold.items()},
            rubric=criteria,
        )
        self.src["tables"].append(
            dict(id=tid, columns=names, years=years, rows=len(rows), bytes=size, sha256=item["sha256"])
        )
        ITEMS.append(item)
        print(tid, "verified", len(rows), flush=True)


CAN = ("Statistics Canada Open Licence", "https://www.statcan.gc.ca/en/terms-conditions/open-licence")
CAA = (
    "CAA Statistics, attribution required, no resale",
    "https://www.caa.co.uk/data-and-analysis/uk-aviation-market/flight-punctuality/statistics-guide/",
)
MEDIA = "https://assets.publishing.service.gov.uk/media/"
GOV = "https://www.gov.uk/government/statistical-data-sets/"
DFT = "UK Department for Transport"


def canadian(cube, domain, name, length, pin, transform):
    source(
        cube + ".zip",
        domain,
        name,
        f"Adapted from Statistics Canada, {name}, October 2026 edition. "
        "This does not constitute an endorsement by Statistics Canada of this product.",
        "https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=" + cube + "01",
        f"https://www150.statcan.gc.ca/n1/tbl/csv/{cube}-eng.zip",
        CAN,
        length,
        pin,
        transform,
    )


canadian(
    "23100216",
    "铁路货运",
    "Railway carloadings statistics, by total tonnage transported, monthly · 23-10-0216-01",
    1940985,
    "68c362dfc7f2debb74fbeabe8c35ac44d3645a2234a55526a41faa25f0245550",
    "2019–2025 East/West container-on-flat-car, iron ore, coal and cement. Pivot physical measures.",
)
canadian(
    "20100085",
    "汽车流通",
    "New motor vehicle sales, monthly · 20-10-0085-01",
    2275454,
    "fc182819d47e5f5f2775efc4cf503940147cbf7fe07a381f011fe40a149c1528",
    "2017–2025 all fuels, all origins, unadjusted, excluding Canada and vehicle totals. Pair units and CAD thousands.",
)
canadian(
    "16100047",
    "制造业运营",
    "Manufacturers' sales, inventories, orders and inventory to sales ratios, by industry · 16-10-0047-01",
    25862989,
    "1710edec7c3ced9583786982c75e5fe85634b8a7de3a1d3fe5270ca800cd264a",
    "2015–2025 unadjusted national NAICS 331–337, thousand CAD. Keep only sectors with all monthly input values.",
)
source(
    "dukes.zip",
    "能源平衡",
    "DUKES 2024 · Commodity balances, table 3.2",
    "UK Department for Energy Security and Net Zero",
    "https://www.gov.uk/government/statistics/digest-of-uk-energy-statistics-dukes-2024",
    MEDIA + "66aa2186ce1fd0da7b5930bb/DUKES_2024_Flat_Files_commodity_balances.zip",
    UK,
    611012,
    "432007ce4cc6e7e2bc81425f3d0ee527f7915fbf91961228ec7a6604df88affc",
    "Pivot annual balances for six named petroleum products. Retain published signs and kt.",
)
source(
    "lt253.ods",
    "住房建设",
    "Housing supply · Live Table 253, 2026 Q3",
    "UK Ministry of Housing, Communities and Local Government",
    GOV + "live-tables-on-house-building",
    MEDIA + "6b229c31fb80a545f4290f66/LiveTable253.ods",
    UK,
    1238028,
    "c2a45b46889e482ebd0fa41ee325b3293917a24a2506258dc19ad31b134592e8",
    "FY ending March 2016–2026. England E06–E09 district-level authorities only. Use published totals.",
)
source(
    "rdcLA.ods",
    "道路养护",
    "RDC0321 · Maintenance treatment by local authority, FYE 2026",
    DFT,
    GOV + "road-condition-statistics-data-tables-rdc",
    MEDIA + "6acd14f0ec9d3aba1e013c82/rdc0321.ods",
    UK,
    26616,
    "202b566e2f7f28286746213349e050b5956e687cc446f01d4473046b013e2b95",
    "Pair local A and other roads by authority, converting percentage points to proportions.",
)
source(
    "july.csv",
    "民航运营",
    "UK CAA punctuality · July 2023 arrival/departure analysis",
    "UK Civil Aviation Authority (CAA Statistics)",
    "https://www.caa.co.uk/data-and-analysis/uk-aviation-market/flight-punctuality/uk-flight-punctuality-statistics/2023/",
    "https://www.caa.co.uk/Documents/Download/10303/ffbf3cdf-a6ff-4501-a1e0-d91d8e39be59/1553",
    CAA,
    1045446,
    "a536c2f98b5c70e33a253db19cea7afdd709bbdf1d4af070c9ce79db45eaf207",
    "Scheduled movements only. Route and airline pairs coded jointly within airport. Preserve missing mean delays.",
)
source(
    "lt1.ods",
    "城市轨道",
    "DfT Light rail and tram statistics · LRT0101 and LRT0105, FYE 2026",
    DFT,
    GOV + "light-rail-and-tram-statistics-lrt",
    MEDIA + "6ab68985997a4b2950ccef5d/lrt0101.ods",
    UK,
    12407,
    "dfcb828398cbeca96d2b55c6dbfb252949c82530800e8b891d9ac895a09dab79",
    "Join two tables within one survey by system and year ending March for England’s eight light rail or tram systems, 2010–2026.",
)
SOURCES["lt1.ods"]["companion"] = dict(
    file="lt2.ods",
    download=MEDIA + "6ab6899f997a4b2950ccef5e/lrt0105.ods",
    bytes=12001,
    sha256="eae603df40456de826df4996f72faffec4f4616700a8e0348c016ffeb6941746",
)


def cube_rows(file, start):
    with ZipFile(RAW / file) as z, z.open(file.replace(".zip", ".csv")) as stream:
        rows = csv.reader(io.TextIOWrapper(stream, encoding="utf-8-sig"))
        i = next(rows).index("VALUE")
        for row in rows:
            year = int(row[0][:4])
            if start <= year <= 2025 and row[i] and row[i].lstrip("-").isdigit():
                yield year, int(row[0][-2:]), row, int(row[i])


def pivot(file, cols, data, context):
    return Table(
        file,
        cols,
        (key + tuple(vals[c] for c in cols.split()[len(key) :]) for key, vals in sorted(data.items())),
        context,
    )


def pair(rows, key, value):
    return {k: tuple(sorted(v, key=value)) for k, v in by(rows, key).items()}


def years(a, b):
    return list(range(a, b + 1))


def ratio(rows, a, b):
    return sum(a(r) for r in rows) / sum(b(r) for r in rows)


def rail():
    raw = "23100216.zip"
    data = defaultdict(dict)
    goods = {"Iron ores and concentrates": "ore", "Coal": "coal", "Cement": "cement"}
    boxes = {"Tonnes": "tons", "Units": "units", "Twenty feet equivalent units": "teu"}
    for y, m, r, v in cube_rows(raw, 2019):
        if r[1] == "Canada":
            continue
        rec = data[y, m, r[1][0]]
        if r[3] == "Container-on-flat-car":
            rec[boxes[r[4]]] = v
        elif r[3] in goods and (r[4] == "Number of rail cars" or r[3] == "Cement"):
            rec[goods[r[3]] + ("T" if r[4] == "Tonnes" else "N")] = v
    t = pivot(
        raw,
        "year month zone tons units teu oreN coalN cementT cementN",
        data,
        "加拿大铁路月装载，zone 为东 E、西 W 分区。",
    )
    if len(t.rows) != 168:
        raise ValueError(raw)
    a, b = [[r for r in t.rows if r.year == y] for y in (2019, 2025)]
    x, z = [ratio(g, lambda r: r.tons, lambda r: r.units) for g in (a, b)]
    base_factors, end_factors = [
        (sum(r.teu for r in g) / sum(r.units for r in g), sum(r.tons for r in g) / sum(r.teu for r in g))
        for g in (a, b)
    ]
    geom = (end_factors[0] - base_factors[0]) * (end_factors[1] + base_factors[1]) / 2
    t.task(
        1,
        "year month zone tons units teu",
        "平车集装箱 tons 吨、units 箱、teu 标准箱。两区合并，分别报2019、2025全年吨/箱 base、end。"
        "将后减前拆成箱型贡献 sizeEffect 与单位标准箱载重贡献 densityEffect（吨/箱）。将吨/箱写成标准箱/箱乘吨/标准箱，"
        "每项用本因子变化乘另一因子两年算术均值。若前者绝对值更大先核查箱型适配，否则先核查配载。先说明实测贡献方向，再解释两因素在什么货类条件下可能反向变化、分区混合偏差并设计场站核验。",
        [
            "按两项绝对贡献决定核查顺序，说明贡献方向。",
            "解释大箱占比与每标准箱货重可因货物体积密度而分离或等效机制。",
            "说明东、西流量重分配可改变合并值而无需区内效率变化。",
            "用场站箱号规格和独立称重等做同货类对照。",
        ],
        dict(base=x, end=z, sizeEffect=geom, densityEffect=z - x - geom),
        """WITH g AS (SELECT year,sum(tons)*1./sum(units) p,sum(teu)*1./sum(units) q,sum(tons)*1./sum(teu) d FROM t GROUP BY year)
           SELECT a.p,b.p,(b.q-a.q)*(a.d+b.d)/2,(b.d-a.d)*(a.q+b.q)/2 FROM g a,g b WHERE a.year=2019 AND b.year=2025""",
        [2019, 2025],
    )

    caps = {k: sorted(r.teu for r in g if r.year <= 2022)[35] for k, g in by(t.rows, lambda r: r.zone).items()}
    months = pair([r for r in t.rows if r.year >= 2023], lambda r: (r.year, r.month), lambda r: r.zone)
    gap = [(e.teu - caps["E"], w.teu - caps["W"]) for e, w in months.values()]
    sep = sum(max(0, i) + max(0, j) for i, j in gap)
    pool = sum(max(0, i + j) for i, j in gap)
    limit = sum(max(0, i + j, i - 8000, j - 8000) for i, j in gap)
    t.task(
        2,
        "year month zone teu",
        "以2019–2022各区48个月平车集装箱量 teu（标准箱）升序第36个值作每月固定处理能力。回放2023–2025，未处理量不结转。"
        "报东、西能力 east、west，及各月未处理量之和 isolated（分区独立）、pooled（完全共享）、limited（每月最多将8000标准箱超额转给另一区的闲置能力，尽量处理）。"
        "若有限共享能拿到完全共享较独立方案节省量的八成及以上，建议先试有限共享。解释削峰条件与月度数据的乐观偏差，以真实转运检验。",
        [
            "计算或说明有限共享实现的节省比例并按八成门槛决策。",
            "解释超载与异区余量同时存在才可削峰，双超载时受限。",
            "说明月内错峰、转运时延等使可用余量低于账面。",
            "用独立日班到发及转运时间记录对照现状，检验节省能否实现。",
        ],
        dict(east=caps["E"], west=caps["W"], isolated=sep, pooled=pool, limited=limit),
        """WITH g AS (SELECT year,month,max(iif(zone='E',teu,NULL)) e,max(iif(zone='W',teu,NULL)) w FROM t GROUP BY year,month),
           s AS (SELECT *,row_number() OVER(ORDER BY e) ne,row_number() OVER(ORDER BY w) nw FROM g WHERE year<=2022),
           h AS (SELECT max(iif(ne=36,e,NULL)) a,max(iif(nw=36,w,NULL)) b FROM s),
           d AS (SELECT *,e-a x,w-b y FROM g,h WHERE year>=2023)
           SELECT a,b,sum(max(0,x)+max(0,y)),sum(max(0,x+y)),
           sum(max(0,x-min(8000,max(0,-y)))+max(0,y-min(8000,max(0,-x)))) FROM d""",
    )

    g = pair(t.rows, lambda r: (r.year, r.month), lambda r: r.zone)
    ab = [(sum(r.oreN for r in v), sum(r.coalN for r in v)) for v in g.values()]
    r0, s0 = max(i for i, j in ab), max(j for i, j in ab)
    best = max(i + j for i, j in ab)
    q = sorted(i + j for i, j in ab)[math.ceil(0.95 * len(ab)) - 1]
    t.task(
        3,
        "year month zone oreN coalN",
        "2019–2025，两区先按月相加，oreN、coalN 为铁矿和煤的装车车次。共用装车班组，每车等工时。报分别按两种货物历史峰值配置的合计 dedicated、"
        "共享且不溢出的最小月能力 shared、至少覆盖95%月份的最小月能力 flex，以及按 flex 超量的月数 months 和累计超量 extra（车次）。"
        "仅当 extra 严格小于全期两货种总车次的0.5%才以 flex 加临时班代替 shared。说明你的选择，解释峰值差、等工时假设偏差，设计工时验证。",
        [
            "据累计占比与门槛选择固定或弹性方案。",
            "说明分货峰值不同时出现时共享能力可小于峰值和。",
            "指出装卸速度、换线或地域等如何扭曲按车次推算的人时。",
            "用独立作业日志在可比班次对照两套排班的加班或积压。",
        ],
        dict(
            dedicated=r0 + s0,
            shared=best,
            flex=q,
            months=sum(i + j > q for i, j in ab),
            extra=sum(max(0, i + j - q) for i, j in ab),
        ),
        """WITH g AS (SELECT year,month,sum(oreN) a,sum(coalN) b FROM t GROUP BY year,month),
           h AS (SELECT *,a+b c,cume_dist() OVER(ORDER BY a+b) f FROM g),
           k AS (SELECT min(c) q FROM h WHERE f>=.95)
           SELECT max(a)+max(b),max(c),q,sum(c>q),sum(max(c-q,0)) FROM h,k""",
    )

    base = {
        k: ratio(g, lambda r: r.cementT, lambda r: r.cementN)
        for k, g in by([r for r in t.rows if r.year <= 2021], lambda r: (r.zone, r.month)).items()
    }
    hold = [r for r in t.rows if r.year >= 2022]
    err = [math.ceil(r.cementT / base[r.zone, r.month]) - r.cementN for r in hold]
    buffer = max(0, sorted(-e for e in err)[math.ceil(0.90 * len(err)) - 1])
    t.task(
        4,
        "year month zone cementT cementN",
        "水泥运输 cementT 吨、cementN 装车车次。2019–2021按分区和日历月以三年合计吨数/合计车次标定单车载重。"
        "对2022–2025每个区月用实际吨数除相应标定值向上取整估算车次。报估计减实际的均值 bias、绝对误差均值 mae、"
        "低估区月数 misses、为使至少90%回测区月不低估所需最小统一非负整数加量 pad、加量后仍缺车次之和 shortfall。"
        "若加量超过回测区月实际车次均值的5%则改按区校准，否则先试统一加量。结合剩余缺口解释载重变化、回测信息优势并给出前瞻试验。",
        [
            "按加量相对实际均值判断并联系剩余缺口。",
            "解释车型、限重或装载率如何改变同吨数所需车次。",
            "指出已知实际吨数或同一回测集选加量可能高估将来表现。",
            "在独立后续月份冻结加量，按事前订单与实际调车比较校准方案。",
        ],
        dict(
            bias=mean(err),
            mae=mean(map(abs, err)),
            misses=sum(e < 0 for e in err),
            pad=buffer,
            shortfall=sum(max(0, -e - buffer) for e in err),
        ),
        """WITH g AS (SELECT zone,month,sum(cementT) a,sum(cementN) b FROM t WHERE year<=2021 GROUP BY zone,month),
           h AS (SELECT (cementT*b+a-1)/a-cementN d FROM t JOIN g USING(zone,month) WHERE year>=2022),
           k AS (SELECT d,cume_dist() OVER(ORDER BY -d) f FROM h), q AS (SELECT max(0,min(-d)) p FROM k WHERE f>=.9)
           SELECT avg(d),avg(abs(d)),sum(d<0),p,sum(max(0,-d-p)) FROM k,q""",
    )


def vehicles():
    raw = "20100085.zip"
    data = defaultdict(dict)
    for y, m, r, v in cube_rows(raw, 2017):
        if (
            r[1] != "Canada"
            and r[3] in ("Passenger cars", "Trucks")
            and r[4] == "All fuel types"
            and r[5] == "Total, country of manufacture"
            and r[7] == "Unadjusted"
        ):
            col = ("car" if r[3] == "Passenger cars" else "truck") + ("N" if r[6] == "Units" else "V")
            data[y, m, r[1]][col] = v
    t = pivot(
        raw,
        "year month area carN carV truckN truckV",
        data,
        "加拿大新车月销量，area 为销售地区，car 乘用轿车、truck 为统计表卡车大类。列名后缀N为辆数，V为销售额（千加元），未季调。",
    )
    if len(t.rows) != 1080:
        raise ValueError(raw)

    def annual(y):
        out = {}
        for k, g in by([r for r in t.rows if r.year == y], lambda r: r.area).items():
            for prefix in ("car", "truck"):
                out[k, prefix] = tuple(sum(getattr(r, prefix + f) for r in g) for f in ("N", "V"))
        return out

    a, b = annual(2019), annual(2025)

    def basket(d, p):
        return sum(n * p[k][1] / p[k][0] for k, (n, v) in d.items()) / sum(n for n, v in d.values())

    aa, ab, bb, ba = basket(a, a), basket(a, b), basket(b, b), basket(b, a)
    t.task(
        5,
        "year month area carN carV truckN truckV",
        "比较2019和2025，每个地区×车型先求全年单价（销售额合计/销量合计），变化均为2025减2019。报全市场每车均价 old、newPrice（千加元）及固定2019销量权重套2025单价的 fixed，"
        "再报固定2025权重套2019价的 reverse。用两种固定权重下的单价变化均值作 pricePart，剩余变化作 mixPart。"
        "若结构项绝对值超过单价项，先改备货组合，否则先查同类采购价格。说明构成与类内变化机制、平均成交额当作同款价格的局限，并设计核查。",
        [
            "比较两种贡献的绝对值并给出优先动作。",
            "说明销量向高或低单价地区或品类转移怎样影响总体。",
            "指出类内配置、车型升级或折扣结构也会改变单价。",
            "独立发票同配置或固定车型篮子与原均价对照。",
        ],
        dict(
            old=aa,
            newPrice=bb,
            fixed=ab,
            reverse=ba,
            pricePart=(ab - aa + bb - ba) / 2,
            mixPart=(ba - aa + bb - ab) / 2,
        ),
        """WITH u AS (SELECT area,year,1 m,carN n,carV v FROM t UNION ALL SELECT area,year,2,truckN,truckV FROM t),
           g AS (SELECT area,year,m,sum(n) n,sum(v)*1./sum(n) p FROM u GROUP BY area,year,m),
           h AS (SELECT sum(a.p*a.n)/sum(a.n) x,sum(b.p*b.n)/sum(b.n) y,sum(b.p*a.n)/sum(a.n) z,sum(a.p*b.n)/sum(b.n) w
           FROM g a JOIN g b USING(area,m) WHERE a.year=2019 AND b.year=2025)
           SELECT x,y,z,w,(z-x+y-w)/2,(w-x+y-z)/2 FROM h""",
        [2019, 2025],
    )

    obs = [r for r in t.rows if r.year >= 2023]
    baseline = by([r for r in t.rows if 2017 <= r.year <= 2019], lambda r: (r.area, r.month))
    shifts = [
        r.truckN / (r.truckN + r.carN)
        - ratio(baseline[r.area, r.month], lambda v: v.truckN, lambda v: v.carN + v.truckN)
        for r in obs
    ]
    weights = [r.carN + r.truckN for r in obs]
    exc = [d * n for d, n in zip(shifts, weights)]
    t.task(
        6,
        "year month area carN truckN",
        "对2023–2025每个地区月，按2017–2019同地区同日历月合并销量算卡车占比基准（分母均为两类合计）。"
        "求实际占比减基准的简单均值 equal、按本期地区月总辆数加权均值 weighted、差值严格超过0.1的地区月数 high、"
        "按本期总辆数不变推得的卡车净增量合计 excess（可非整数）。若 high 至少占本期地区月八成则全面调整展示位，否则分区试点。解释权重差与供给混杂，设计验证。",
        [
            "以高增地区月覆盖率选全面或试点。",
            "结合地区销售规模和差值解释两种均值的相对大小。",
            "说明车型到货不足或可选范围改变可能让份额偏离偏好。",
            "同供货条件用独立订单或询价资料对照陈列试点。",
        ],
        dict(
            equal=mean(shifts), weighted=sum(exc) / sum(weights), high=sum(d > 0.1 for d in shifts), excess=sum(exc)
        ),
        """WITH g AS (SELECT area,month,sum(truckN)*1./sum(carN+truckN) p FROM t WHERE year<2020 GROUP BY area,month),
           h AS (SELECT truckN*1./(carN+truckN)-p d,carN+truckN n FROM t JOIN g USING(area,month) WHERE year>=2023)
           SELECT avg(d),sum(d*n)/sum(n),sum(d>.1),sum(d*n) FROM h""",
        years(2017, 2019) + years(2023, 2025),
    )

    annuals = [annual(y) for y in (2019, 2020, 2021)]
    changes = []
    for k in a:
        x, y, z = [v[k][0] for v in annuals]
        if x > y:
            changes.append((x - y, z - y, min(x - y, max(0, z - y)), k[1]))
    losses = sum(r[0] for r in changes)
    t.task(
        7,
        "year month area carN truckN",
        "按地区×车型年度销量，仅考察2020比2019下降的组。报组数 groups、合计降量 lost、2021减2020增量合计除 lost 得 net。"
        "将每组增量先截在0和该组降量之间，报截后合计/lost 为 capped，另分别按轿车、卡车各自降量计算截后恢复率 cars、trucks。"
        "若两类均至少恢复一半才恢复全部原有展示规模，否则说明哪类应更谨慎。解释截断的作用与仅看一年恢复情况的偏差，提出门店验证。",
        [
            "按两类恢复率决定是否全面恢复并识别相对弱项。",
            "解释截断防止跨组超额恢复抵消缺口，也舍弃继续损失。",
            "说明仅看一年可能混入短期回补、持续缺货或均值回归等影响。",
            "用独立门店成交和访客记录比较分阶段恢复与维持规模。",
        ],
        dict(
            groups=len(changes),
            lost=losses,
            net=sum(v[1] for v in changes) / losses,
            capped=sum(v[2] for v in changes) / losses,
            cars=ratio([v for v in changes if v[3] == "car"], lambda v: v[2], lambda v: v[0]),
            trucks=ratio([v for v in changes if v[3] == "truck"], lambda v: v[2], lambda v: v[0]),
        ),
        """WITH u AS (SELECT area,year,1 m,carN n FROM t UNION ALL SELECT area,year,2,truckN FROM t),
           h AS (SELECT m,area,sum(CASE year WHEN 2019 THEN n WHEN 2020 THEN -n ELSE 0 END) l,
           sum(CASE year WHEN 2021 THEN n WHEN 2020 THEN -n ELSE 0 END) d FROM u GROUP BY area,m),
           k AS (SELECT m,l,d,max(0,min(l,d)) c FROM h WHERE l>0)
           SELECT count(*),sum(l),sum(d)*1./sum(l),sum(c)*1./sum(l),
           sum(c*(m=1))*1./sum(l*(m=1)),sum(c*(m=2))*1./sum(l*(m=2)) FROM k""",
        [2019, 2020, 2021],
    )

    monthly = pair([r for r in t.rows if r.year >= 2022], lambda r: r.area, lambda r: (r.year, r.month))
    d = [
        (r.truckN * (r.truckV / r.truckN - p.truckV / p.truckN), r.truckV, r.truckN, p.truckN)
        for g in monthly.values()
        for p, r in zip(g, g[12:])
    ]
    d = [v for v in d if v[2] > v[3]]
    t.task(
        8,
        "area year month truckN truckV",
        "针对2023–2025与上年同月同区配对，仅留卡车销量严格增长的本期地区月。按本期销量和上年同期地区单价估算基准金额。"
        "报配对数 pairs、实际减基准合计 gap、正差额合计 gross、负差额绝对值合计 relief（均千加元），及 gross 除这些配对本期实际金额合计得 reserve。"
        "节余不得跨地区月挪用。按上述总额口径，准备金率0.04够吗？解释为何只看净额有误判风险、只看增长月的选择影响，提出资金验证。",
        [
            "按正差额占比判断准备金够否。",
            "说明不可调剂时净差额如何被节余压低。",
            "说明增量月份的折扣、供应恢复等令所见单价变化未必代表全部月份。",
            "独立核查下一期合同单价及分区付款记录，比较实际超支与准备金。",
        ],
        dict(
            pairs=len(d),
            gap=sum(x[0] for x in d),
            gross=sum(max(0, x[0]) for x in d),
            relief=sum(max(0, -x[0]) for x in d),
            reserve=sum(max(0, x[0]) for x in d) / sum(x[1] for x in d),
        ),
        """WITH d AS (SELECT a.truckV v,a.truckV-a.truckN*1.*b.truckV/b.truckN e FROM t a JOIN t b USING(area,month)
           WHERE a.year=b.year+1 AND a.truckN>b.truckN)
           SELECT count(*),sum(e),sum(max(0,e)),sum(max(0,-e)),sum(max(0,e))/sum(v) FROM d""",
        years(2022, 2025),
    )


def factories():
    raw = "16100047.zip"
    data = defaultdict(dict)
    fields = {
        "Sales": "sales",
        "Total": "inv",
        "Raw": "raw",
        "Goods": "wip",
        "Finished": "ready",
        "Unfilled": "book",
    }
    for y, m, r, v in cube_rows(raw, 2015):
        tag = re.search(r"\[(33[1-7])\]", r[5])
        field = fields.get(r[3].split()[0])
        if tag and field and r[4] == "Unadjusted":
            data[y, m, int(tag[1])][field] = v
    t = pivot(
        raw,
        "year month sector sales inv raw wip ready book",
        data,
        "加拿大制造业七个子行业 sector，未季调月数据。金额均为千加元，sales 表示月销售额，其余金额为月末余额。",
    )
    if len(t.rows) != 924:
        raise ValueError(raw)
    timeline = pair(t.rows, lambda r: r.sector, lambda r: (r.year, r.month))
    events = [(r, s) for g in timeline.values() for r, s in zip(g, g[1:]) if r.year >= 2019]
    alert = [(r, s) for r, s in events if r.ready / r.sales > 0.7]
    weak = lambda q: q[1].sales < 0.9 * q[0].sales
    p = sum(map(weak, alert))
    z = sum(map(weak, events))
    t.task(
        9,
        "sector year month sales ready",
        "对2019年1月至2025年11月每个行业月，用成品库存 ready/sales 严格大于0.7预警下月销售较当月下跌超过10%。"
        "报预警数 alerts、命中数 hits、精确率 precision、召回率 recall。漏报损失算4，误报算1，其余0。报规则总损失 loss 与一律不报的损失 silent。"
        "是否采用此规则替代不报？解释当月销售同时作库存比和下月增长率分母造成的机械关系和季节偏差，设计前瞻检验。",
        [
            "根据两种损失作选择并说明误漏报取舍。",
            "解释当期销售低会抬高库存比且使再跌一成更困难，或对称解释。",
            "说明例行停工或旺季备货等季节性如何影响判断。",
            "冻结规则，以后续独立订单或出货核验，按同季或基准预警比较损失。",
        ],
        dict(
            alerts=len(alert),
            hits=p,
            precision=p / len(alert),
            recall=p / z,
            loss=len(alert) - p + 4 * (z - p),
            silent=4 * z,
        ),
        """WITH s AS (SELECT ready*10>7*sales a,lead(sales) OVER(PARTITION BY sector ORDER BY year,month)*10<9*sales b FROM t)
           SELECT sum(a),sum(a*b),sum(a*b)*1./sum(a),sum(a*b)*1./sum(b),sum(a*(1-b)+4*b*(1-a)),sum(4*b) FROM s WHERE b IS NOT NULL""",
        years(2019, 2025),
    )

    def dec(y):
        return {r.sector: r for r in t.rows if r.year == y and r.month == 12}

    a, b = dec(2019), dec(2023)
    changes = {
        key: sum(getattr(b[k], key) - getattr(a[k], key) for k in a) for key in ["inv", "raw", "wip", "ready"]
    }
    delta = changes["inv"]
    t.task(
        10,
        "year month sector inv raw wip ready",
        "仅取2019与2023年12月，七行业合计。报后减前总库存 inv 增量 total，原料 raw、在制 wip、成品 ready 的增量各占 total 的比例 materials、process、finished，"
        "以及 total 减三项增量和的残差 residual。逐一去掉一个行业重算原料占比并报最小值 floorShare。"
        "仅当每次剔除后的结果都超过1/3才将原料仓列作优先扩容调查对象。解释残差可能来源、金额与占容差别，提出仓储验证。",
        [
            "按最小占比与门槛给出稳健性判断。",
            "解释分项独立估算、取整或汇总口径如何产生残差或使其抵消。",
            "说明材料涨价或密度组合会让金额变化偏离库容。",
            "将独立盘点的体积或托位与台账分项对照，检验扩容需求。",
        ],
        dict(
            total=delta,
            materials=changes["raw"] / delta,
            process=changes["wip"] / delta,
            finished=changes["ready"] / delta,
            residual=delta - changes["raw"] - changes["wip"] - changes["ready"],
            floorShare=min((changes["raw"] - b[k].raw + a[k].raw) / (delta - b[k].inv + a[k].inv) for k in a),
        ),
        """WITH d AS (SELECT b.inv-a.inv x,b.raw-a.raw y,b.wip-a.wip z,b.ready-a.ready w FROM t a JOIN t b USING(sector)
           WHERE a.year=2019 AND b.year=2023 AND a.month=12 AND b.month=12),
           g AS (SELECT sum(x) p,sum(y) q,sum(z) r,sum(w) s FROM d)
           SELECT p,q*1./p,r*1./p,s*1./p,p-q-r-s,min((q-y)*1./(p-x)) FROM g,d""",
        [2019, 2023],
    )

    def signals(g):
        return [(r, r.book / (sum(x.sales for x in g[i - 2 : i + 1]) / 3)) for i, r in enumerate(g) if i >= 2]

    sig = [(r, v) for g in timeline.values() for r, v in signals(g)]
    cut = {k: median(v for r, v in rr if r.year <= 2019) for k, rr in by(sig, lambda x: x[0].sector).items()}
    run = []
    for k, g in timeline.items():
        high = 0
        for r, v in signals(g):
            if r.year >= 2020:
                high = high + 1 if v > 1.2 * cut[k] else 0
                run.append((k, high))
    t.task(
        11,
        "sector year month sales book",
        "book 是未交订单余额。用 book 除本月及前两个月 sales 的均值作积压月数。按行业用2015年3月至2019年12月的中位数作基线（偶数取中间两数均值）。"
        "2020年1月起重新记连续月数，严格超过各自基线1.2倍记高。报2020年1月至2025年12月高于门槛的行业月数 high、连续高达到第3个月的次数 starts、"
        "第3个月起含后续连续高的行业月数 active、最长连续高月数 longest、出现过三连高的行业数 sectors。"
        "若至少四行业出现三连高则启动跨行业交付调查，否则定向跟查。区分事件次数与持续月份，说明平滑滞后与长单偏差，设计验证。",
        [
            "按涉及行业数决定调查范围，区分事件和持续月份。",
            "解释移动均值在销售突降或回升时的滞后及对积压月数的作用。",
            "说明长交期合同可以扩大余额而无逾期。",
            "用独立合同到期日和实际交付记录对照触发与未触发时期的延误。",
        ],
        dict(
            high=sum(h > 0 for k, h in run),
            starts=sum(h == 3 for k, h in run),
            active=sum(h >= 3 for k, h in run),
            longest=max(h for k, h in run),
            sectors=len({k for k, h in run if h >= 3}),
        ),
        """WITH v AS (SELECT sector,year*12+month i,book/avg(sales) OVER(PARTITION BY sector ORDER BY year,month ROWS 2 PRECEDING) d FROM t),
           a AS (SELECT *,row_number() OVER(PARTITION BY sector ORDER BY d) n FROM v WHERE i BETWEEN 2015*12+3 AND 2020*12),
           b AS (SELECT sector,avg(d) m FROM a WHERE n IN (29,30) GROUP BY sector),
           c AS (SELECT sector,i-row_number() OVER(PARTITION BY sector ORDER BY i) g FROM v JOIN b USING(sector) WHERE i>2020*12 AND d>1.2*m),
           e AS (SELECT sector,g,count(*) n FROM c GROUP BY sector,g)
           SELECT sum(n),sum(n>=3),sum(max(0,n-2)),max(n),count(DISTINCT iif(n>=3,sector,NULL)) FROM e""",
    )

    changes = [(a, b) for g in timeline.values() for a, b in zip(g, g[12:]) if b.year >= 2021 and b.sales > a.sales]
    high = [(a, b) for a, b in changes if b.wip * a.sales > a.wip * b.sales]
    transfer = sum(b.wip - a.wip * b.sales / a.sales for a, b in high)
    t.task(
        12,
        "sector year month sales wip ready",
        "在2021–2025销售同比严格增长的行业月中，以同业去年同月的在制金额销售比 wip/sales 为正常值。"
        "报增长行业月数 growth、比率严格高于正常值的次数 pressure、这些高压月实际在制额超出按本月销售推算正常金额的总和 overhang。"
        "还要报以全部高压行业月为分母，报其中成品比 ready/sales 同比下降的占比 offset，和其中 (wip+ready)/sales 同比上升的占比 combined。"
        "若 combined 低于0.7先查工序间转移，否则先查总滞留。解释为何两比例可共存以及重复加总余额的局限，给出工序验证。",
        [
            "按 combined 决定核查对象并联系 offset。",
            "解释成品比下降而在制比增加更多时合计仍上升。",
            "指出同一批在制品可跨月重复计入，累计超额不能当作一次性释放资金。",
            "用独立批次流转时间与同产品正常月份对照，定位持续滞留。",
        ],
        dict(
            growth=len(changes),
            pressure=len(high),
            overhang=transfer,
            offset=mean(b.ready * a.sales < a.ready * b.sales for a, b in high),
            combined=mean((b.wip + b.ready) * a.sales > (a.wip + a.ready) * b.sales for a, b in high),
        ),
        """WITH p AS (SELECT b.wip-a.wip*1.*b.sales/a.sales x,b.ready-a.ready*1.*b.sales/a.sales y
           FROM t a JOIN t b USING(sector,month) WHERE b.year=a.year+1 AND b.sales>a.sales)
           SELECT count(*),sum(x>0),sum(max(0,x)),avg(iif(x>0,y<0,NULL)),avg(iif(x>0,x+y>0,NULL)) FROM p""",
        years(2020, 2025),
    )


def products():
    raw = "dukes.zip"
    cols = "prod other intake outflow marine stock transfer supply diff demand".split()
    fuels = {"Bitumen", "Burning oil", "Lubricants", "Fuel oils", "Motor spirit", "Propane"}
    data = defaultdict(dict)
    with ZipFile(RAW / raw) as z, z.open("DUKES 3.2 flat.csv") as binary:
        for r in csv.DictReader(io.TextIOWrapper(binary, encoding="cp1252")):
            pos = int(r["Row"]) - 5
            if r["Fuel"] in fuels and 0 <= pos < len(cols):
                if r["Unit"] != "kt":
                    raise ValueError(r)
                data[int(r["Year"]), r["Fuel"]][cols[pos]] = float(r["Energy"])
    t = pivot(raw, "year fuel " + " ".join(cols), data, "英国六种油品年度平衡，fuel 为品种，均为千吨。")
    if len(t.rows) != 156:
        raise ValueError(raw)
    err = [
        r.prod + r.other + r.intake + r.outflow + r.marine + r.stock + r.transfer - r.demand - r.diff
        for r in t.rows
    ]
    gap = [x - r.transfer for x, r in zip(err, t.rows)]
    t.task(
        13,
        "year fuel prod other intake outflow marine stock transfer diff demand",
        "1998–2023。逐品种年将生产 prod、其他来源 other、进口 intake、出口 outflow、船用 marine、库存变动 stock、转移 transfer 按原符号相加，"
        "减需求 demand 再减已报统计差 diff 得核算余差。报余差绝对值最大值 peak、均值（绝对值的均值）mae，"
        "漏记 transfer 后绝对余差均值 omitted 与绝对余差超过0.015的记录数 flags，再报原本不超0.015却因漏记而超0.015的新增数 newFlags。"
        "若 newFlags 超过全部记录的10%，则禁止省略。说明转移与统计差的区别、平账为何不能证明实物流无误，给出审计方案。",
        [
            "比较新增超限占比与门槛，决定是否保留。",
            "说明品类间流量重分类与供需两侧统计不一致的概念区别。",
            "指出共享来源误差、抵消或差额项吸收偏差可能造成假闭合。",
            "以独立出入库计量和转移单逐批复核，比较含转移和省略两种核算。",
        ],
        dict(
            peak=max(map(abs, err)),
            mae=mean(map(abs, err)),
            omitted=mean(map(abs, gap)),
            flags=sum(abs(x) > 0.015 for x in gap),
            newFlags=sum(abs(x) <= 0.015 < abs(y) for x, y in zip(err, gap)),
        ),
        """WITH g AS (SELECT prod+other+intake+outflow+marine+stock-demand-diff x,transfer y FROM t)
           SELECT max(abs(x+y)),avg(abs(x+y)),avg(abs(x)),sum(abs(x)>.015),sum(abs(x)>.015 AND abs(x+y)<=.015) FROM g""",
    )

    g = by(t.rows, lambda r: r.year)
    loss = {y: [0.25 * r.intake for r in v] for y, v in g.items()}
    own = {y: sum(max(0, 0.25 * r.intake + 0.1 * r.outflow) for r in v) for y, v in g.items()}
    pooled = {y: max(0, sum(loss[y]) + 0.1 * sum(r.outflow for r in v)) for y, v in g.items()}
    t.task(
        14,
        "year fuel intake outflow",
        "回放1998–2023，假定每年各品种进口 intake 减少25%，最多将当年本品出口量（outflow 的相反数）的10%改内销补缺，不能跨年。"
        "报全期进口损失 lost、分品种补缺后总缺口 own、若六品种可等吨互换的总缺口 pooled、后者低估的缺口占 own 比例 bias，"
        "以及分品补缺后总缺口最大年份 worstYear（并列取早）。若低估达到20%则拒绝合并估算。解释不可互换性、出口可回流假设的风险，设计验证。",
        [
            "据低估比例对合并估算表态。",
            "指出用途、规格或加工限制为何令盈余不能按吨抵缺。",
            "说明合同、质量或物流约束可能降低可改销份额。",
            "按品种用独立订单和实际接收记录对照合并与分品可兑现量。",
        ],
        dict(
            lost=sum(sum(v) for v in loss.values()),
            own=sum(own.values()),
            pooled=sum(pooled.values()),
            bias=1 - sum(pooled.values()) / sum(own.values()),
            worstYear=max(own, key=own.get),
        ),
        """WITH g AS (SELECT year,sum(intake/4.) a,sum(max(0,intake/4.+outflow/10.)) b,max(0,sum(intake/4.+outflow/10.)) c FROM t GROUP BY year)
           SELECT sum(a),sum(b),sum(c),sum(b-c)/sum(b),(SELECT year FROM g ORDER BY b DESC,year LIMIT 1) FROM g""",
    )

    stocks = pair(t.rows, lambda r: r.fuel, lambda r: r.year)

    def simulate(rates):
        short, spill, end = 0.0, 0.0, 0.0
        for f, v in stocks.items():
            cap = rates * mean(r.demand for r in v[:5])
            level = cap / 2
            for r in v[5:]:
                before = level - r.stock
                short += max(0, -before)
                spill += max(0, before - cap)
                level = min(cap, max(0, before))
            end += level
        return short, spill, end

    x, y = simulate(0.10), simulate(0.20)
    t.task(
        15,
        "year fuel demand stock",
        "以1998–2002各品种年需求 demand 均值的10%或20%分别定独立库容。两方案2003年初各半满。2003–2023逐年只模拟表中库存动作，"
        "stock 正为提货、负为入库。每步扣 stock，低于0的缺提量和超过容量的溢出量当年记损，余额截到可行范围再转下年。"
        "报两方案累计缺提量 shortA、shortB，累计溢出 spillA、spillB，2023年末余额合计 endA、endB，A 为10%。"
        "若 B 相对 A 累计缺提至少减半，建议进入扩库论证。比较溢出情况，解释初始库存混杂和年度净额偏差，设计验证。",
        [
            "依据缺提改善及溢出情况判断是否论证。",
            "解释半满时大库自带更多初始库存，改善不能全归于空间。",
            "指出年度净变动会掩盖年内提货和入库峰值。",
            "以独立高频库存流水在相同初始吨数下回放两种容量并比较缺提。",
        ],
        dict(shortA=x[0], shortB=y[0], spillA=x[1], spillB=y[1], endA=x[2], endB=y[2]),
        """WITH RECURSIVE cap AS (SELECT fuel,avg(demand)*.1 c FROM t WHERE year<=2002 GROUP BY fuel),
           run(fuel,y,a,b,c,s,u,v,w) AS (
           SELECT fuel,2002,c/2,c,c,0,0,0,0 FROM cap UNION ALL
           SELECT fuel,year,min(c,max(0,a-stock)),min(2*c,max(0,b-stock)),c,
           max(0,stock-a),max(0,stock-b),max(0,a-stock-c),max(0,b-stock-2*c) FROM run JOIN t USING(fuel) WHERE year=y+1)
           SELECT sum(s),sum(u),sum(v),sum(w),sum(a*(y=2023)),sum(b*(y=2023)) FROM run""",
    )

    delta = [
        (r.fuel, r.year, abs(r.demand - v[i - 1].demand), abs(r.demand - mean(x.demand for x in v[i - 3 : i])))
        for v in stocks.values()
        for i, r in enumerate(v)
        if r.year >= 2010
    ]
    wins = sum(sum(r[3] - r[2] for r in v) < 0 for v in by(delta, lambda r: r[0]).values())
    t.task(
        16,
        "fuel year demand prod",
        "做2010–2023逐品种往前滚动的需求 demand 年度预测，每次只用此前已知年份。比较沿用上一年和前三年算术均值。"
        "报两者跨全部品种年合计绝对误差 last、smooth，三年法合计绝对误差严格更低的品种数 wins，"
        "及只从计分中剔除2020、2021后两者合计绝对误差 cleanLast、cleanSmooth（训练仍保留这两年）。"
        "仅当两套总分均更低且至少四品种获益才换成三年法。解释平滑的利弊、为何把当年产量 prod 作为模型输入会影响事前预测能力的验证，设计独立检验。",
        [
            "按总误差、剔除期和品种覆盖三个条件决定是否更换。",
            "说明平滑能降噪但会滞后于趋势或转折。",
            "指出当期产量在预测时未知或随需求调整，会带来信息泄漏或内生性。",
            "冻结模型，用独立未见年份订单或消耗量滚动对照两法。",
        ],
        dict(
            last=sum(r[2] for r in delta),
            smooth=sum(r[3] for r in delta),
            wins=wins,
            cleanLast=sum(r[2] for r in delta if r[1] not in (2020, 2021)),
            cleanSmooth=sum(r[3] for r in delta if r[1] not in (2020, 2021)),
        ),
        """WITH g AS (SELECT fuel,year,abs(demand-lag(demand) OVER w) a,
           abs(demand-avg(demand) OVER(PARTITION BY fuel ORDER BY year ROWS BETWEEN 3 PRECEDING AND 1 PRECEDING)) b FROM t WINDOW w AS (PARTITION BY fuel ORDER BY year)),
           h AS (SELECT fuel,sum(a) x,sum(b) y,sum(a*(year NOT IN (2020,2021))) u,sum(b*(year NOT IN (2020,2021))) v FROM g WHERE year>=2010 GROUP BY fuel)
           SELECT sum(x),sum(y),sum(y<x),sum(u),sum(v) FROM h""",
        years(2007, 2023),
    )


def housing():
    raw = "lt253.ods"
    items = []
    for sheet, r in ods(raw):
        if re.fullmatch("FY_20[0-9]{2}_[0-9]{2}", sheet) and re.fullmatch("E0[6789][0-9]{6}", r[2]):
            y = int(sheet[3:7]) + 1
            if 2016 <= y <= 2026:
                items.append((y, r[2], *map(int, r[4:12])))
    t = Table(
        raw,
        "year area privateS assocS publicS starts privateC assocC publicC done",
        items,
        "英格兰分区住宅套数，财年以结束年记（截至3月），area 地区代码。列名 starts 表示全部开工，done 表示全部竣工（按题使用），公布值有取整。",
    )
    timeline = pair(t.rows, lambda r: r.area, lambda r: r.year)
    if not all(len(g) == len({r.year for r in g}) for g in timeline.values()):
        raise ValueError(raw)
    stable = [v for v in timeline.values() if len(v) == 11]
    first = [r for r in t.rows if r.year == 2016]
    last = [r for r in t.rows if r.year == 2026]
    totals = lambda g: sum(r.done for r in g)
    before, after = totals(first), totals(last)
    x, y = totals([g[0] for g in stable]), totals([g[-1] for g in stable])
    t.task(
        17,
        "year area done",
        "比较2016与2026财年。报全体竣工总数变化率 allRate（后/前−1）、2016–2026每年都在的代码数 stable、"
        "这些固定地区按总数计算的变化率 sameRate，以及它们在两年分别覆盖全体竣工量的比例 coverOld、coverNew。"
        "报其余地区对全体变化率的贡献 outside（非固定地区竣工增量/全体期初总数）。若两变化率相差超过0.02或任一期覆盖低于0.9，暂停将固定地区走势直接外推。"
        "决定是否暂停，解释行政合并造成的选择偏差及代码稳定的局限，设计验证。",
        [
            "按变化率差和两期覆盖决定能否外推。",
            "指出合并拆分地区会退出固定样本且可能有不同建设轨迹。",
            "说明代码延续也可能发生边界或统计覆盖调整。",
            "用独立地址或边界对照表统一地理范围再比较两种增长估计。",
        ],
        dict(
            allRate=after / before - 1,
            stable=len(stable),
            sameRate=y / x - 1,
            coverOld=x / before,
            coverNew=y / after,
            outside=(after - y - before + x) / before,
        ),
        """WITH g AS (SELECT area,count(*)=11 k,sum(done*(year=2016)) a,sum(done*(year=2026)) b FROM t GROUP BY area),
           h AS (SELECT sum(k) n,sum(a)*1. x,sum(b)*1. y,sum(a*k) s,sum(b*k) e FROM g)
           SELECT y/x-1,n,e*1./s-1,s/x,e/y,(y-x-e+s)/x FROM h""",
    )

    def score(rows, weight):
        return sum(abs(y - weight * a - (1 - weight) * b) for y, a, b in rows)

    train = [(v[i].done, v[i - 1].starts, v[i - 2].starts) for v in stable for i in range(2, 7)]
    hold = [(v[i].done, v[i - 1].starts, v[i - 2].starts) for v in stable for i in range(7, 11)]
    k = min(range(11), key=lambda i: (score(train, i / 10), -i))
    n = sum(
        score([(v[i].done, v[i - 1].starts, v[i - 2].starts) for i in range(7, 11)], k / 10)
        < sum(abs(v[i].done - v[i - 1].starts) for i in range(7, 11))
        for v in stable
    )
    t.task(
        18,
        "year area starts done",
        "仅用2016–2026逐年都在表中的代码。预测本年竣工量=w×上年开工+(1−w)×前年开工。候选 w 是0至1步长0.1。"
        "选使2018–2022全部地区年绝对误差之和最小的统一 w（平局取大）。报 weight、训练绝对误差和 train、"
        "2023–2026测试绝对误差和 test、测试期只用上年开工的绝对误差和 naive，及测试四年绝对误差和严格改善的地区数 improved。"
        "总测试误差至少降10%且改善地区过半才替换。解释跨年施工机制、把权重当作真实交付比例的风险，设计验证。",
        [
            "按测试改善幅度和地区覆盖决定是否替换。",
            "说明不同工期使多个开工批次共同贡献某年竣工。",
            "说明未追踪项目、跨期更长或取消等使最佳预测权重不识别真实完工率。",
            "独立核对逐项目开竣工日期并用后续批次对照两种预测。",
        ],
        dict(weight=k / 10, train=score(train, k / 10), test=score(hold, k / 10), naive=score(hold, 1), improved=n),
        """WITH RECURSIVE grid(w) AS (VALUES(0) UNION ALL SELECT w+1 FROM grid WHERE w<10),
           d AS (SELECT area,year,done,lag(starts) OVER z a,lag(starts,2) OVER z b,count(*) OVER(PARTITION BY area) n FROM t
           WINDOW z AS (PARTITION BY area ORDER BY year)),
           e AS (SELECT area,year,w,abs(10*done-w*a-(10-w)*b) err,abs(done-a) base FROM d,grid WHERE n=11 AND year>=2018),
           h AS (SELECT w,sum(err) k FROM e WHERE year<=2022 GROUP BY w ORDER BY k,w DESC LIMIT 1),
           g AS (SELECT area,w,k,sum(err) m,sum(base) s FROM e JOIN h USING(w) WHERE year>=2023 GROUP BY area,w,k)
           SELECT w/10.,k/10.,sum(m)/10.,sum(s),sum(m<10*s) FROM g""",
    )

    recent = [v[-4:] for v in timeline.values() if [r.year for r in v[-4:]] == years(2023, 2026)]
    deg = [(a, b, c, d) for a, b, c, d in recent if c.privateS + d.privateS < a.privateS + b.privateS]

    def shift(g, what):
        return sum(getattr(r, what) for r in g[2:]) - sum(getattr(r, what) for r in g[:2])

    changes = [(-shift(g, "privateS"), shift(g, "assocS") + shift(g, "publicS"), shift(g, "starts")) for g in deg]
    lost = sum(i for i, j, k in changes)
    t.task(
        19,
        "area year privateS assocS publicS starts",
        "取2023–2026四年齐全地区，以2025–2026两年合计减2023–2024两年合计。仅留私人开工 privateS 下降地区。"
        "报地区数 areas、私人减少套数合计 lost、住房协会 assocS 加地方政府 publicS 开工净增合计/lost 得 netOffset、"
        "逐地区将两者合计增量限制在0至当地私人减量后求和/lost 得 localOffset。"
        "再报各区公布总开工变化减三分项变化和的绝对值之和 discrepancy。若当地有效抵补不足0.25，建议先调查缺口地区。"
        "解释跨区净额与本地抵补差异、取整及非因果局限，提出验证。",
        [
            "按本地抵补率决定是否调查，区分净增和本地覆盖。",
            "解释跨区超额增长或负增长及截断的作用。",
            "说明取整可能产生残差，且两类同步变化不能证明政策替代。",
            "用独立按项目的批准与开工记录，对照相似地区核验本地抵补。",
        ],
        dict(
            areas=len(deg),
            lost=lost,
            netOffset=sum(j for i, j, k in changes) / lost,
            localOffset=sum(min(i, max(j, 0)) for i, j, k in changes) / lost,
            discrepancy=sum(abs(k + i - j) for i, j, k in changes),
        ),
        """WITH g AS (SELECT *,iif(year>=2025,1,-1) d FROM t),
           h AS (SELECT area,-sum(d*privateS) x,sum(d*(assocS+publicS)) y,sum(d*starts) z FROM g GROUP BY area HAVING count(*)=4)
           SELECT count(*),sum(x),sum(y)*1./sum(x),sum(max(0,min(x,y)))*1./sum(x),sum(abs(z+x-y)) FROM h WHERE x>0""",
        years(2023, 2026),
    )

    recent = [v[-3:] for v in timeline.values() if [r.year for r in v[-3:]] == years(2024, 2026)]
    risk = sorted(
        [(a.starts - a.done + b.starts - b.done, a.area, c.done, c.starts) for a, b, c in recent],
        key=lambda r: (-r[0], r[1]),
    )
    target = risk[:30]
    demand = sorted([r[2] for r in risk], reverse=True)
    t.task(
        20,
        "area year done starts",
        "取2024–2026三年齐全地区。拟优先派竣工服务队到2024–2025开工减竣工两年累计差最大30区（保留正负，平局按代码升序）。"
        "用2026竣工套数作实际服务需求。报入围最低累计差 cutoff、入围区实际需求合计 captured、占全部合格地区实际需求的比例 share、"
        "事后最优30区能覆盖的套数 oracle、入围区中2026竣工超过开工的区数 drawing。"
        "若 captured 达 oracle 的75%才继续用此排序。解释流量差与存量的关系、事后标杆的局限，设计前瞻对照。",
        [
            "计算排序相对上限的表现并决定是否沿用。",
            "说明期初在建量、停工或跨期施工会影响累计差对待交付存量的刻画。",
            "指出事后最优使用了未来信息，只能作为上界。",
            "下一期冻结排序，用实际独立验收工单与可行替代排序作比较。",
        ],
        dict(
            cutoff=target[-1][0],
            captured=sum(r[2] for r in target),
            share=sum(r[2] for r in target) / sum(demand),
            oracle=sum(demand[:30]),
            drawing=sum(r[2] > r[3] for r in target),
        ),
        """WITH g AS (SELECT area,sum((starts-done)*(year<2026)) d,sum(done*(year=2026)) c,sum(starts*(year=2026)) s
           FROM t GROUP BY area HAVING count(*)=3),h AS (SELECT *,row_number() OVER(ORDER BY d DESC,area) p,row_number() OVER(ORDER BY c DESC) q FROM g)
           SELECT min(iif(p<=30,d,NULL)),sum(c*(p<=30)),sum(c*(p<=30))*1./sum(c),sum(c*(q<=30)),sum((c>s)*(p<=30)) FROM h""",
        years(2024, 2026),
    )


def roads():
    raw = "rdcLA.ods"
    data = defaultdict(dict)
    for sheet, r in ods(raw):
        if sheet.startswith("RDC0321_") and re.fullmatch("E(?:06|08|09|10)[0-9]{6}", r[0]):
            prefix = "a" if sheet == "RDC0321_A_Road" else "b"
            rec = data[r[0], r[1]]
            rec[prefix + "Km"] = int(r[3])
            for c, v in zip(["Build", "Pave", "Keep", "All"], r[4:8]):
                rec[prefix + c] = round(float(v) / 100, 3)
    t = pivot(
        raw,
        "area region aKm aBuild aPave aKeep aAll bKm bBuild bPave bKeep bAll",
        data,
        "英格兰截至2026年3月财年，area 为地方主管区，region 大区。a 为地方A类道路，b 为B、C及未分级道路合并。"
        "Km 路网长度（公里），其他数值均为相应路网长度占比，All 任一养护，Build 加固，Pave 重铺，Keep 预防性养护。",
    )
    if len(t.rows) != 152:
        raise ValueError(raw)
    full = t.rows
    wa = ratio(full, lambda r: r.aKm * r.aAll, lambda r: r.aKm)
    wb = ratio(full, lambda r: r.bKm * r.bAll, lambda r: r.bKm)
    std = ratio(full, lambda r: r.bKm * r.aAll, lambda r: r.bKm)
    t.task(
        21,
        "area region aKm bKm aAll bAll",
        "求按各自公里加权的两类养护率 rateA、rateB。将各区A类率改按当地 bKm 加权得 aligned。"
        "定义区内差 within=aligned−rateB、权重差 mix=rateA−aligned。"
        "每次去掉一个大区重新算 within，报最小值 minGap。若最小值超过0.02，建议逐区调查类别差异。解释权重差含义、为何覆盖率差不足以证明投入歧视，并设计调查。",
        [
            "按逐一排除大区后的最小差与门槛作出调查决定。",
            "说明区际A类里程构成怎样改变总体与重标结果。",
            "指出路况需求、宽度或施工深度可令长度覆盖与实际投入不同。",
            "以独立路况和工程量记录匹配同需求道路比较投入。",
        ],
        dict(
            rateA=wa,
            rateB=wb,
            aligned=std,
            within=std - wb,
            mix=wa - std,
            minGap=min(
                ratio([r for r in full if r.region != k], lambda r: r.bKm * (r.aAll - r.bAll), lambda r: r.bKm)
                for k in {r.region for r in full}
            ),
        ),
        """WITH g AS (SELECT sum(aKm*aAll)/sum(aKm*1.) x,sum(bKm*bAll)/sum(bKm*1.) y,sum(bKm*aAll)/sum(bKm*1.) z FROM t),
           h AS (SELECT p.region,sum((aAll-bAll)*bKm)/sum(bKm*1.) v FROM t CROSS JOIN (SELECT DISTINCT region FROM t) p WHERE t.region<>p.region GROUP BY p.region)
           SELECT x,y,z,z-y,x-z,min(v) FROM g,h""",
    )

    rates = [(r.aKm, round(1000 * r.aAll)) for r in full] + [(r.bKm, round(1000 * r.bAll)) for r in full]
    gaps = [km * max(0, 40 - permille) for km, permille in rates]
    lower = sum(km * max(0, 79 - 2 * p) for km, p in rates) / 2000
    upper = sum(km * max(0, 80 - max(0, 2 * p - 1)) for km, p in rates) / 2000
    t.task(
        22,
        "area aKm aAll bKm bAll",
        "假想每个主管区每一类都应达到0.04覆盖，类间和区间均不能抵扣。All 按0.001取整，真值允许在公布值上下0.0005闭区间内独立变化，最低为0。"
        "求按公布值尚缺总公里 point，真值不确定下总缺口最小 lower 和最大 upper（公里），"
        "真值必然不足的区类对数 sure、可能不足的区类对数 possible（均严格小于目标）。"
        "按 point 再多配1%里程能否保证达标？解释截断造成的不对称、为何该范围不能当抽样置信区间，提出核验。",
        [
            "比较计划量与最坏缺口判定总里程是否足够。",
            "说明非负率下限或超过目标不再抵扣如何导致偏离不对称。",
            "区分取整可行范围与含随机抽样假设的置信区间。",
            "调取独立未取整施工里程与路网台账，按区类逐一对照。",
        ],
        dict(
            point=sum(gaps) / 1000,
            lower=lower,
            upper=upper,
            sure=sum(2 * p + 1 < 80 for km, p in rates),
            possible=sum(2 * p - 1 < 80 for km, p in rates),
        ),
        """WITH g AS (SELECT aKm n,aAll p FROM t UNION ALL SELECT bKm,bAll FROM t)
           SELECT sum(n*max(0,.04-p)),sum(n*max(0,.0395-p)),sum(n*max(0,.04-max(0,p-.0005))),
           sum(p+.0005<.04),sum(p-.0005<.04) FROM g""",
    )

    cost = [
        (
            r.area,
            r.region,
            r.aKm * (9 * round(r.aBuild * 1000) + 4 * round(r.aPave * 1000) + round(r.aKeep * 1000))
            + r.bKm * (9 * round(r.bBuild * 1000) + 4 * round(r.bPave * 1000) + round(r.bKeep * 1000)),
        )
        for r in full
    ]
    ranked = sorted(cost, key=lambda v: (-v[2], v[0]))
    chosen = []
    for rec in ranked:
        if sum(x[1] == rec[1] for x in chosen) < 3 and len(chosen) < 15:
            chosen.append(rec)
    gross = sum(x[2] for x in ranked)
    top = sum(x[2] for x in ranked[:15])
    cap = sum(x[2] for x in chosen)
    t.task(
        23,
        "area region aKm bKm aBuild bBuild aPave bPave aKeep bKeep",
        "假定每公里加固、重铺、预防性养护分别消耗9、4、1个资源单位。两类合计估算各主管区资源量。"
        "可审计15区，目标最大化覆盖资源量。报全部资源 total、不限大区时最大覆盖 rawTop、每大区最多3区时最大覆盖 cappedTop、"
        "两名单重合主管区数 overlap 及受限名单涉及大区数 regions。资源相同优先代码升序。"
        "若相对不限方案损失不超过5%，采纳上限。解释为何该选择能最优、资源代理的偏差及核验方案。",
        [
            "按相对覆盖损失判断大区约束是否可取。",
            "说明按资源降序跳过已满大区或各区先取前三再全局取前十五的最优理由。",
            "说明单位造价随路宽、施工深度或现场条件变化，估算并非真实账单。",
            "用独立结算工单比较两名单的实际资源覆盖及地区代表性。",
        ],
        dict(
            total=gross / 1000,
            rawTop=top / 1000,
            cappedTop=cap / 1000,
            overlap=len({x[0] for x in ranked[:15]} & {x[0] for x in chosen}),
            regions=len({x[1] for x in chosen}),
        ),
        """WITH g AS (SELECT area,region,round(aKm*(9*aBuild+4*aPave+aKeep)+bKm*(9*bBuild+4*bPave+bKeep),3) v FROM t),
           h AS (SELECT *,row_number() OVER(ORDER BY v DESC,area) i,row_number() OVER(PARTITION BY region ORDER BY v DESC,area) j FROM g),
           k AS (SELECT * FROM h WHERE j<=3 ORDER BY v DESC,area LIMIT 15)
           SELECT (SELECT sum(v) FROM g),(SELECT sum(v) FROM h WHERE i<=15),sum(v),sum(i<=15),count(DISTINCT region) FROM k""",
    )

    def classify(r):
        keep = r.aKm * round(1000 * r.aKeep) + r.bKm * round(1000 * r.bKeep)
        paved = r.aKm * round(1000 * r.aPave) + r.bKm * round(1000 * r.bPave)
        return keep, paved

    treatments = [classify(r) for r in full]
    t.task(
        24,
        "area aKm bKm aKeep bKeep aPave bPave",
        "按各类路长推算两种处理的公里数，再在主管区内相加。设将每区预防性养护里程的四分之一等长改为重铺，"
        "但新增重铺量不得超过该区当前重铺里程的一半，区间不可转移。报全体期望转换公里 desired、实际可转 actual、"
        "因上限未足额区数 blocked、零重铺基础且有预防量的区数 cold、假如只用全表总重铺的一半作上限能比 actual 多转的公里 gain。"
        "若实际可转不足期望的80%，先做能力培训。解释局部约束、路段可替代假设偏差，设计验证。",
        [
            "比较实际与期望转换比例判断是否先培训。",
            "解释有余量的区与能力不足区并存使总上限偏乐观。",
            "说明预防性处理路段在技术需求或施工条件上未必适合重铺。",
            "独立查验路面与工班工时，在可比路段试铺并对照目标转化量。",
        ],
        dict(
            desired=sum(a for a, b in treatments) / 4000,
            actual=sum(min(a, 2 * b) for a, b in treatments) / 4000,
            blocked=sum(a > 2 * b for a, b in treatments),
            cold=sum(b == 0 and a > 0 for a, b in treatments),
            gain=(
                min(sum(a for a, b in treatments), sum(2 * b for a, b in treatments))
                - sum(min(a, 2 * b) for a, b in treatments)
            )
            / 4000,
        ),
        """WITH h AS (SELECT round((aKm*aKeep+bKm*bKeep)*1000)/4000 x,round((aKm*aPave+bKm*bPave)*1000)/2000 y FROM t)
           SELECT sum(x),sum(min(x,y)),sum(x>y),sum(y=0 AND x>0),min(sum(x),sum(y))-sum(min(x,y)) FROM h""",
    )


def flights():
    raw = "july.csv"
    data = []
    ids = {}
    with (RAW / raw).open(encoding="cp1252", newline="") as handle:
        rows = csv.reader(handle)
        next(rows)
        for r in rows:
            if r[7] == "S":
                if r[1] != "202307" or (bool(r[22]) != (int(r[8]) > 0)) or (bool(r[25]) != (int(r[23]) > 0)):
                    raise ValueError(raw)
                key = tuple(r[2:6])
                data.append(
                    (
                        r[2],
                        ids.setdefault(key, len(ids) + 1),
                        r[6],
                        int(r[8]),
                        int(r[10]),
                        int(r[22]) if r[22] else None,
                        int(r[23]),
                        int(r[25]) if r[25] else None,
                    )
                )
    t = Table(
        raw,
        "airport link side matched cancel delay prior oldDelay",
        data,
        "英国民航局2023年7月定期航班，airport 报告机场，link 唯一标识报告机场×对端×航司，side 为到达A或出发D。"
        "matched 为匹配班次，delay 为其公布平均延误分钟，视作给定值，不将空白当零。",
    )
    if len({(r.link, r.side) for r in t.rows}) != len(t.rows):
        raise ValueError(raw)
    ab = pair(t.rows, lambda r: r.link, lambda r: r.side)
    keep = [(a, b) for v in ab.values() if len(v) == 2 for a, b in [v] if min(a.matched, b.matched) >= 20]
    stats = [(b.delay - a.delay, min(a.matched, b.matched), a.airport) for a, b in keep]
    grouped = by(stats, lambda r: r[2])
    calc = lambda g: ratio(g, lambda r: r[0] * r[1], lambda r: r[1])
    gaps = [calc(v) for v in grouped.values()]
    t.task(
        25,
        "airport link side matched delay",
        "仅保留同一 link 到达与出发各至少20匹配班次的配对。以双向较小班次作权，算出发均延误减到达均延误。"
        "报配对数 pairs、配对权重和 weight、全体加权差 pooled、各机场内部加权差再按机场等权均值 equal、"
        "内部加权差为正的机场占至少有一对合格记录机场的比例 positive。若 pooled 超5分钟且 positive 超0.75，先试验缩短地面周转。"
        "解释匹配与权重的作用、为何不能据此认定地服导致延误，设计验证。",
        [
            "按合并差和机场覆盖双门槛决定是否试验。",
            "说明匹配控制航点航司组合、较小班量避免不平衡方向占过大权重或解释等权差异。",
            "指出缺少同机连接链、时段或调度条件等使均值差不能归因地服。",
            "用独立逐机周转时间和可比班次对照地面流程试验。",
        ],
        dict(
            pairs=len(stats),
            weight=sum(n for _, n, _ in stats),
            pooled=calc(stats),
            equal=mean(gaps),
            positive=mean(x > 0 for x in gaps),
        ),
        """WITH g AS (SELECT a.airport,min(a.matched,b.matched) n,b.delay-a.delay d FROM t a JOIN t b USING(link)
           WHERE a.side='A' AND b.side='D' AND min(a.matched,b.matched)>=20),
           h AS (SELECT airport,count(*) k,sum(n) m,sum(d*n) s FROM g GROUP BY airport)
           SELECT sum(k),sum(m),sum(s)*1./sum(m),avg(s*1./m),avg(s>0) FROM h""",
    )

    def risk(airport):
        g = [r for r in t.rows if r.side == "D" and r.airport == airport]
        n = sum(r.matched + r.cancel for r in g)
        return sum(r.matched * r.delay for r in g if r.matched) / n, sum(r.cancel for r in g) / n

    x, a = risk("HEATHROW")
    y, b = risk("STANSTED")
    t.task(
        26,
        "airport link side matched cancel delay",
        "比较 HEATHROW 与 STANSTED 的出发保障负担。cancel 为取消班次。各机场合并所有出发记录，"
        "每班负担=（匹配班次总延误分钟+每次取消代价 K×取消班次）/（匹配+取消班次），无匹配班次的行仍计取消。"
        "报两机场取消占比 rateH、rateS（均以匹配+取消为分母）、负担相同的 K 值 crossing（分钟），及 K=30、240 时 H 减 S 的负担差 lowGap、highGap。"
        "在哪些情景优先给哪个机场增派每班相同的支援？以单位负担较高者优先。解释排序敏感性、班次与旅客负担的偏差，设计验证。",
        [
            "依据两个差值和交叉点分别给出两情景支援优先级。",
            "说明基础延误和取消占比作为截距和斜率怎样改变排序。",
            "指出载客量、改签等待或衔接损失差异使班次负担偏离旅客负担。",
            "独立核对旅客行程或改签耗时，与班次模型下的两机场排序对照。",
        ],
        dict(
            rateH=a, rateS=b, crossing=(y - x) / (a - b), lowGap=x - y + 30 * (a - b), highGap=x - y + 240 * (a - b)
        ),
        """WITH g AS (SELECT airport,sum(cancel)*1./sum(matched+cancel) p,sum(matched*delay)*1./sum(matched+cancel) q FROM t
           WHERE side='D' GROUP BY airport) SELECT h.p,s.p,(s.q-h.q)/(h.p-s.p),h.q+30*h.p-s.q-30*s.p,h.q+240*h.p-s.q-240*s.p
           FROM g h,g s WHERE h.airport='HEATHROW' AND s.airport='STANSTED'""",
    )

    dep = [r for r in t.rows if r.side == "D"]
    common = [r for r in dep if r.prior and r.matched]

    def delay(g, now):
        if now:
            return sum(r.delay * r.matched for r in g if r.matched) / sum(r.matched for r in g)
        return sum(r.oldDelay * r.prior for r in g if r.prior) / sum(r.prior for r in g)

    allgap = delay(dep, True) - delay(dep, False)
    shared = delay(common, True) - delay(common, False)
    fixed = ratio(common, lambda r: (r.delay - r.oldDelay) * r.prior, lambda r: r.prior)
    t.task(
        27,
        "airport link side matched delay prior oldDelay",
        "仅用出发记录，prior、oldDelay 是2022年7月匹配班次与均延误。各年分别用当年匹配班次加权，报全部记录均延误的2023减2022变化 allGap，"
        "以及只保留两年匹配均为正的 link 后同法得到的 commonGap。对这些共同 link 改用2022权重固定两年，报变化 fixed，"
        "共同组内重配项 mix=commonGap−fixed、进出项 turnover=allGap−commonGap，及共同组占2023全部出发匹配量的比例 coverage。"
        "仅当 fixed 与 allGap 都下降至少2分钟才认可持续航线与全网同步达标。解释重配项、进出项和匹配选择，设计独立验证。",
        [
            "按共同固定结构与全网实际差是否均达标判断。",
            "区分共同航线航量重配和仅某年有匹配记录的影响。",
            "指出零匹配可能来自取消或未匹配，进出项未必是实际开停航。",
            "用独立时刻表和逐班运行记录复核相同航线及全网的延误。",
        ],
        dict(
            allGap=allgap,
            commonGap=shared,
            fixed=fixed,
            mix=shared - fixed,
            turnover=allgap - shared,
            coverage=sum(r.matched for r in common) / sum(r.matched for r in dep),
        ),
        """WITH h AS (SELECT sum(matched*delay)*1./sum(matched)-sum(prior*oldDelay)*1./sum(prior) a,sum(matched) n
           FROM t WHERE side='D'),g AS (SELECT sum(matched*delay)*1./sum(matched)-sum(prior*oldDelay)*1./sum(prior) b,
           sum(prior*(delay-oldDelay))*1./sum(prior) c,sum(matched) m FROM t WHERE side='D' AND prior>0 AND matched>0)
           SELECT a,b,c,b-c,a-b,m*1./n FROM h,g""",
    )


def transit():
    data = defaultdict(dict)
    columns = []
    for raw, field in [("lt1.ods", "trips"), ("lt2.ods", "vkm")]:
        for sheet, r in ods(raw):
            if sheet.startswith("LRT"):
                if r[0].startswith("Year ending"):
                    columns.append(r[1:9])
                elif re.match("20[12][0-9]", r[0]):
                    for i, x in enumerate(r[1:9], 1):
                        data[int(r[0][:4]), i][field] = float(x)
    if len(columns) != 2 or columns[0] != columns[1] or len(data) != 136:
        raise ValueError("unpaired system or year")
    t = pivot(
        "lt1.ods",
        "year line trips vkm",
        data,
        "英格兰8个轻轨或有轨电车系统 line，财年以结束年记（截至3月）。trips 百万人次，vkm 百万车辆公里。使用表中原值。",
    )
    lines = pair(t.rows, lambda r: r.line, lambda r: r.year)

    def baseline(g):
        return (mean(r.trips for r in g), mean(r.vkm for r in g))

    stats = []
    for g in lines.values():
        p, k = baseline(g[7:10])
        q, l = baseline(g[-3:])
        stats.append((q - p, (l - k) * p / k, (q / l - p / k) * l, l - k))
    t.task(
        28,
        "line year trips vkm",
        "分别对2017–2019和2024–2026两个三年期按系统取年均 trips 与年均 vkm，再用二者比值得客流强度。"
        "报全系统合计年均人次后减前 delta，按各系统前期强度乘本系统年均车辆公里增量再求和的服务量项 service，"
        "后期年均车辆公里乘强度变化再求和的强度项 intensity（以上皆百万人次）。"
        "另报车辆公里增长但人次下降的系统数 mismatch、去掉绝对强度项最大系统后其余强度项合计 rest。"
        "若强度项绝对值更大且去掉该系统后强度项不变号，先查客流需求，否则先查供给。解释分解顺序影响和强度指标局限，以独立客流验证。",
        [
            "依据两项大小和去掉最大绝对强度贡献系统后的方向确定调查重点。",
            "指出先后顺序影响强度与车辆公里交互项的归属。",
            "说明人次每车公里受乘距、编组或容量影响，不能直接解释为满载率。",
            "用独立逐班乘降或载客断面数据匹配服务规模对照。",
        ],
        dict(
            delta=sum(d for d, a, b, k in stats),
            service=sum(a for d, a, b, k in stats),
            intensity=sum(b for d, a, b, k in stats),
            mismatch=sum(d < 0 and k > 0 for d, a, b, k in stats),
            rest=sum(b for d, a, b, k in stats) - max(stats, key=lambda x: abs(x[2]))[2],
        ),
        """WITH g AS (SELECT line,year<2020 old,avg(trips) p,avg(vkm) k FROM t GROUP BY line,old),
           h AS (SELECT b.p-a.p d,b.k*a.p/a.k-a.p x,b.p-b.k*a.p/a.k y,b.k>a.k AND b.p<a.p m
           FROM g a JOIN g b USING(line) WHERE a.old=1 AND b.old=0)
           SELECT sum(d),sum(x),sum(y),sum(m),sum(y)-(SELECT y FROM h ORDER BY abs(y) DESC LIMIT 1) FROM h""",
        years(2017, 2019) + years(2024, 2026),
    )

    def slope(obs, mode):
        groups = by(obs, lambda r: r.line)
        periods = by(obs, lambda r: r.year)

        def demean(name):
            overall = mean(getattr(r, name) for r in obs)

            def center(g):
                return {k: mean(getattr(r, name) for r in v) for k, v in g.items()}

            l, y = center(groups), center(periods)
            if mode == "pooled":
                return [getattr(r, name) - overall for r in obs]
            return [getattr(r, name) - l[r.line] - y[r.year] + overall for r in obs]

        x, y = demean("vkm"), demean("trips")
        return sum(a * b for a, b in zip(x, y)) / sum(a * a for a in x)

    stage = [r for r in t.rows if r.year < 2020]
    results = [slope([r for r in stage if r.line != k], "both") for k in lines]
    t.task(
        29,
        "year line vkm trips",
        "仅用2010–2019，估计每增加一车辆公里关联的人次变化。报所有系统年合在一起、带截距的 trips 对 vkm 最小二乘斜率 pooled。"
        "再将两个变量分别减系统均值、减同年均值、加全体均值，用残差对残差作无截距回归，报斜率 adjusted。"
        "每次去掉一个系统，从头重算后者，报最小值 low、最大值 high 和严格正值个数 positive。"
        "仅当每次剔除后的斜率均大于1才将扩班纳入试点。评价斜率对剔除系统的敏感性，解释两类控制排除了什么、为何仍有反向因果，给出现场检验。",
        [
            "按逐一剔除后的斜率下界决定是否试点并说明敏感性。",
            "说明系统固定差异与共同年度冲击的作用及双向去均值含义。",
            "指出运营方会随预期需求调班，回归斜率不能当客流因果增量。",
            "对可比线路实行独立时段或分期增班，用客流计数和未增班对照检验。",
        ],
        dict(
            pooled=slope(stage, "pooled"),
            adjusted=slope(stage, "both"),
            low=min(results),
            high=max(results),
            positive=sum(v > 0 for v in results),
        ),
        """WITH d AS (SELECT 0 k UNION SELECT DISTINCT line FROM t),
           h AS (SELECT k,trips y,vkm x,vkm-avg(vkm) OVER l-avg(vkm) OVER a+avg(vkm) OVER z u,
           trips-avg(trips) OVER l-avg(trips) OVER a+avg(trips) OVER z v FROM d,t WHERE line<>k
           WINDOW l AS (PARTITION BY k,line),a AS (PARTITION BY k,year),z AS (PARTITION BY k)),
           g AS (SELECT k,(avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) p,sum(u*v)/sum(u*u) s FROM h GROUP BY k)
           SELECT (SELECT p FROM g WHERE k=0),(SELECT s FROM g WHERE k=0),min(s),max(s),sum(s>0) FROM g WHERE k>0""",
        years(2010, 2019),
    )

    eligible = []
    for k, g in lines.items():
        p, _ = baseline(g[7:10])
        q, l = g[-1].trips, g[-1].vkm
        if p > q:
            eligible.append((q / l, min(0.1 * l, (p - q) * l / q), k, p - q))
    left = 1.0
    alloc = []
    for rate, cap, k, deficit in sorted(eligible, reverse=True):
        give = min(left, cap)
        alloc.append((k, give, give * rate))
        left -= give
    total = sum(r[3] for r in eligible)
    covered = sum(v for k, amount, v in alloc)
    t.task(
        30,
        "year line trips vkm",
        "各系统以2017–2019年均人次为目标，以2026实际为起点。假定每新增车辆公里带来本系统2026年平均每车辆公里的人次。"
        "有100万车辆公里新增预算可连续分配，每系统新增车辆公里不超过该系统2026年车辆公里的10%，只补正的人次缺口，不超补。"
        "以补足总人次最多为目标，报原始正缺口合计 lost、最优补足量 gain、剩余正缺口 residual（百万人次）、"
        "获分配系统数 active、以及给系统1的百万车辆公里 first。若能补足至少两成，建议试点。"
        "说明分配顺序最优的理由、边际收益假设偏差，并设计验证。",
        [
            "按可弥补比例决定试点。",
            "说明线性收益下按单位增益降序分配且受两重上限约束的最优性。",
            "解释平峰增班、已有乘客换乘等会令边际人次低于平均或其他合理方向。",
            "用独立刷卡或客流记录在可比区段对照增班效果，检验新增而非转移客流。",
        ],
        dict(
            lost=total,
            gain=covered,
            residual=total - covered,
            active=sum(a > 0 for k, a, v in alloc),
            first=next(a for k, a, v in alloc if k == 1),
        ),
        """WITH g AS (SELECT line,avg(iif(year<2020,trips,NULL))-sum(trips*(year=2026)) gap,
           sum(trips*(year=2026))/sum(vkm*(year=2026)) p,sum(vkm*(year=2026))*.1 x FROM t GROUP BY line),
           h AS (SELECT *,min(x,gap/p) c FROM g WHERE gap>0),
           k AS (SELECT *,min(c,max(0,1+c-sum(c) OVER(ORDER BY p DESC))) a FROM h)
           SELECT sum(gap),sum(a*p),sum(gap-a*p),sum(a>0),sum(a*(line=1)) FROM k""",
        [2017, 2018, 2019, 2026],
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Use only pinned local raw files")
    args = parser.parse_args()
    RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda name: fetch(name, args.offline), SOURCES))
    companion = SOURCES["lt1.ods"]["companion"]
    fetch(companion["file"], args.offline, companion)
    for group in (rail, vehicles, factories, products, housing, roads, flights, transit):
        group()
    if (
        [q["id"] for q in ITEMS] != [f"s{i:02d}" for i in range(1, 31)]
        or len(SOURCES) < 8
        or any(not 1 <= len(src["tables"]) <= 5 for src in SOURCES.values())
        or any(len({q[k] for q in ITEMS}) != 30 for k in ("sha256", "questionSha256"))
    ):
        raise ValueError("Coverage or uniqueness check failed")
    for name, data in [("provenance", SOURCES), ("manifest", ITEMS)]:
        (OUT / (name + ".json")).write_text(
            json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n"
        )
    print(
        len(SOURCES),
        "sources,",
        len(ITEMS),
        "tasks,",
        sum(q["rows"] for q in ITEMS),
        "projected rows,",
        sum(len(q["expected"]) for q in ITEMS),
        "metrics",
    )


if __name__ == "__main__":
    main()
