"""Rebuild the fieldstudy benchmark for applied systems from pinned public releases."""

import argparse
import csv
import datetime as dt
import hashlib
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

OUT = Path(__file__).resolve().parents[3] / "build/fieldstudy/systems"
RAW = OUT / "raw"
ITEMS = []
SOURCES = {}
EPA = ("EPA Standard Open Data License", "https://edg.epa.gov/epa_data_license.html")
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


def xlsx(file, index):
    with ZipFile(RAW / file) as z:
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
        if not all(re.fullmatch("[a-zA-Z][a-zA-Z0-9]+", k) for k in names):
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
            if "hour" in names:
                db.execute("CREATE UNIQUE INDEX area_time ON t(area,hour)")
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
        criteria[-1] += "给出独立参照、对照操作和能推翻建议或解释的结果，等效设计亦可。"
        question = (
            "按附件全表筛选计算，不抽样，中间不舍入。比例均报小数。区间含端点，空白为缺失。仅用本题所需字段。"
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
            expected={k: round(v, 10) for k, v in gold.items()},
            tolerance={k: 0 if type(v) is int else 1e-6 for k, v in gold.items()},
            rubric=criteria,
        )
        self.src["tables"].append(
            dict(id=tid, columns=names, years=years, rows=len(rows), bytes=size, sha256=item["sha256"])
        )
        ITEMS.append(item)
        print(tid, "verified", len(rows), flush=True)


US = "U.S. Energy Information Administration"
DFT = "UK Department for Transport"
MEDIA = "https://assets.publishing.service.gov.uk/media/"
GOV = "https://www.gov.uk/government/"
source(
    "eia930.csv",
    "电力调度",
    "EIA-930 · Hourly Electric Grid Monitor, Jan–Jun 2022",
    US,
    "https://www.eia.gov/electricity/930-content/about.html",
    "https://www.eia.gov/electricity/gridmonitor/sixMonthFiles/EIA930_BALANCE_2022_Jan_Jun.csv",
    EIA,
    42567904,
    "d3d315a0c29d9527a1c64cf6ddcdcc5c0b7281fddd99199bd70f06d242e503d5",
    "Hourly balancing authority rows with positive adjusted demand and nonmissing adjusted generation and interchange. Hour is UTC hours since 2022-01-01 00:00. Keep missing forecast and fuel outputs blank.",
)
source(
    "grid.xlsx",
    "发电与排放",
    "eGRID2022 · plant emissions and generation, metric",
    "U.S. Environmental Protection Agency",
    "https://www.epa.gov/egrid/historical-egrid-data",
    "https://www.epa.gov/system/files/documents/2024-01/egrid2022_data_metric.xlsx",
    EPA,
    15492010,
    "52d9a7f0a36107290525850e66524dfc7a5521dcc3ace64c37bc5c248e57ef40",
    "PLNT22. Primary fuel category GAS or COAL. Require positive annual net MWh, MW and combustion GJ, complete annual CO2, NOx and SO2 and ozone season MWh and NOx. CHP indicator from CHPFLAG.",
)
source(
    "recs.csv",
    "住宅能耗",
    "Residential Energy Consumption Survey 2020 · v7",
    US,
    "https://www.eia.gov/consumption/residential/data/2020/index.php?view=microdata",
    "https://www.eia.gov/consumption/residential/data/2020/csv/recs2020_public_v7.csv",
    EIA,
    56044261,
    "8d5f6d3120d2cbc2535151c7d455e7a536ca9768f773e15edd45932ec38b3592",
    "All public-use records. NWEIGHT is the full sample weight. Calibrated end-use estimates and 65 F degree days. Keep main heating equipment and fuel codes as published.",
)
source(
    "cbecs.csv",
    "商业建筑运行",
    "Commercial Buildings Energy Consumption Survey 2018 · final microdata",
    US,
    "https://www.eia.gov/consumption/commercial/data/2018/index.php?view=microdata",
    "https://www.eia.gov/consumption/commercial/data/2018/xls/cbecs2018_final_public.csv",
    EIA,
    19851402,
    "3e37c81aab2938e63fae47bec837270ba696699aceef904d1326dd25970e7247",
    "Offices, food sales, food service and education buildings (PBA 2, 6, 15, 14) with complete projected energy fields, positive annual electricity, at least one operating hour a week and twelve months of use. Retain missing LEDP as blank. FINALWT is the building weight.",
)
source(
    "ports.ods",
    "海运物流",
    "PORT0203 · UK major ports, unitised main freight 2010–2025",
    DFT,
    GOV + "statistical-data-sets/port-and-domestic-waterborne-freight-statistics-port",
    MEDIA + "6a62206b2dc18ebe4c3b2b07/port0203.ods",
    UK,
    591842,
    "cf78fcffd14c3854cacfb5d2ae4b572d41c57e6d5e5cdda84d251ca448d71c4f",
    "Data sheet, directional records only. Keep individual cargo codes. Thousand units, thousand loaded units, thousand tonnes and thousand TEU as published.",
)
source(
    "rail.ods",
    "铁路枢纽",
    "ORR Table 1415 · Station usage through March 2026",
    "Office of Rail and Road",
    "https://dataportal.orr.gov.uk/statistics/usage/estimates-of-station-usage/table-1415-time-series-of-passenger-entries-and-exits-and-interchanges-by-station/",
    "https://dataportal.orr.gov.uk/media/1908/table-1415-time-series-of-passenger-entries-and-exits-and-interchanges-by-station.ods",
    UK,
    1567543,
    "2ac7e845865890d1d0081e94a3036b3c38009754b43588941d4854e7c8bb8e8e",
    "1415a and 1415b joined by station name and three-letter code. Numeric entries and exits with valid station codes from April 2010. Start year labels the financial year. Non-numeric interchanges become blank. Station estimates have a methodology break between 2022/23 and 2023/24.",
)
source(
    "ev.ods",
    "充电设施",
    "Public EV charging infrastructure · October 2025",
    DFT + " (aggregated statistics based on Zapmap data)",
    GOV + "statistics/electric-vehicle-public-charging-infrastructure-statistics-october-2025",
    MEDIA + "6900f9b584b816d72cb9aab6/electric-vehicle-public-charging-infrastructure-statistics-october-2025.ods",
    UK,
    711049,
    "03d8098e2dd83c8f635d266a020bbd94102fdb0ba86e955987f7b33ff46193d4",
    "Sheets 1a, 1b, 2a. Matched English lower-tier and single-tier local authority codes E06 to E09. Quarterly devices, higher-power devices and all-speed rate per 100,000 residents. Higher-power boundary moved from 25 kW to 50 kW in October 2023.",
)
source(
    "waste.ods",
    "资源循环",
    "ENV18 · England local authority collected waste 2023/24",
    "Department for Environment, Food & Rural Affairs",
    GOV + "statistical-data-sets/env18-local-authority-collected-waste-annual-results-tables",
    MEDIA + "69c3ce2b93cc6e8b87a6f62c/LA_and_Regional_Spreadsheet_2023-24.ods",
    UK,
    1997389,
    "38b932d149f880801a59def8eb982d4422dd89209ffe056b510554db85114828",
    "Table_1, unitary authorities with valid ONS code and numeric household fields only. Financial years begin in April. Household streams in tonnes, rounding retained. Rejects are already excluded from sent tonnage.",
)


def numbers(file, fields):
    with (RAW / file).open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            yield [
                (int(row[k]) if row[k].lstrip("-").isdigit() else float(row[k]))
                if row[k] not in ("", ".")
                else None
                for k in fields.split()
            ]


def ratio(rows, num, den):
    return math.fsum(num(r) for r in rows) / math.fsum(den(r) for r in rows)


def unique(rows, key):
    lookup = {key(r): r for r in rows}
    if len(lookup) != len(rows):
        raise ValueError("Duplicate key")
    return lookup


def dispatch():
    def rows():
        with (RAW / "eia930.csv").open(newline="", encoding="utf-8") as f:
            reader = csv.reader(f)
            next(reader)
            hours = {}
            for r in reader:
                if not (r[13] and int(r[13]) > 0 and r[14] and r[15]):
                    continue
                if r[4] not in hours:
                    end = dt.datetime.strptime(r[4], "%m/%d/%Y %I:%M:%S %p")
                    hours[r[4]] = int((end - dt.datetime(2022, 1, 1)).total_seconds() // 3600)
                yield (r[0], hours[r[4]], *(int(r[i]) if r[i] else None for i in (5, 13, 14, 15, 35, 39, 40)))

    t = Table(
        "eia930.csv",
        "area hour forecast demand net flow gas solar wind",
        rows(),
        "美国2022上半年有正需求的平衡区area小时表，hour为自元旦零时起的UTC小时末序号。功率均为MW，除预测外用发布的调整值。",
    )
    forecast = [r for r in t.rows if r.forecast is not None and r.forecast > 0]
    sums = [
        (
            sum(r.demand - r.forecast for r in v),
            sum(abs(r.demand - r.forecast) for r in v),
            sum(r.demand for r in v),
        )
        for v in by(forecast, lambda r: r.hour).values()
        if len(v) >= 45
    ]
    pooled = sum(abs(a) for a, b, c in sums)
    local = sum(b for a, b, c in sums)
    load = sum(c for a, b, c in sums)
    t.task(
        1,
        "area hour demand forecast",
        "只保留预测forecast为正且该小时有至少45个合格区的记录。区误差为需求demand减预测。求小时数hours、区误差绝对值之和除总需求localRate、先逐小时跨区求和再取绝对值累加除总需求poolRate、用localRate减poolRate再除localRate的抵消率cancel、小时有符号误差之和大于该小时总需求2%的小时数short。抵消率达40%则研究共享备用。判断并解释抵消如何产生，分析使可调度收益低于此值的物理限制，设计对照验证。",
        [
            "以两种口径的误差和抵消门槛决定是否研究。",
            "解释同小时相反误差抵消及同向缺口为何残留。",
            "指出联络线、响应时间等如何阻断账面互补。",
            "检验共享与分区备用在缺口时段的实供能力。",
        ],
        dict(
            hours=len(sums),
            localRate=local / load,
            poolRate=pooled / load,
            cancel=1 - pooled / local,
            short=sum(a * 50 > c for a, b, c in sums),
        ),
        """WITH g AS (SELECT hour,sum(demand-forecast) e,sum(abs(demand-forecast)) a,sum(demand) d FROM t WHERE forecast>0 GROUP BY hour HAVING count(*)>=45)
        SELECT count(*),1.*sum(a)/sum(d),1.*sum(abs(e))/sum(d),1.-1.*sum(abs(e))/sum(a),sum(e*50>d) FROM g""",
    )

    idx = unique(t.rows, lambda r: (r.area, r.hour))
    ramps = []
    for r in t.rows:
        p = idx.get((r.area, r.hour - 3))
        if not p or None in (r.solar, r.wind, r.gas, p.solar, p.wind, p.gas):
            continue
        d = r.demand - p.demand
        v = p.solar + p.wind - r.solar - r.wind
        if d + v >= 3000:
            ramps.append((d, v, r.gas - p.gas))
    total = sum(d + v for d, v, g in ramps)
    t.task(
        2,
        "area hour demand solar wind gas",
        "按区匹配相隔恰好3小时、两端全有值的记录，允许重叠。净负荷为需求demand减光伏solar及风电wind。只看净负荷上升至少3000的窗。求窗数events、净增量合计ramp、需求增量之和占ramp的demandPart、风光出力减少量之和占ramp的vrePart、气电gas增量之和占ramp的gasPart，均保留方向。若风光贡献超过一半则优先研究平滑出力。按分解判断，解释气电跟随与调度因果的区别，分析重叠窗偏差并设计验证。",
        [
            "用净增量分解和半数门槛判断。",
            "说明气电增量可能响应共同负荷或其他机组变化，不能单独认定由风光驱动。",
            "说明长爬坡被多次计入如何改变代表性。",
            "在独立爬坡事件对比平滑前后净负荷或调峰需要。",
        ],
        dict(
            events=len(ramps),
            ramp=total,
            demandPart=sum(d for d, v, g in ramps) / total,
            vrePart=sum(v for d, v, g in ramps) / total,
            gasPart=sum(g for d, v, g in ramps) / total,
        ),
        """WITH g AS (SELECT a.demand-b.demand d,b.solar+b.wind-a.solar-a.wind v,a.gas-b.gas c FROM t a JOIN t b ON a.area=b.area AND b.hour=a.hour-3 WHERE a.gas IS NOT NULL AND b.gas IS NOT NULL)
        SELECT count(*),sum(d+v),1.*sum(d)/sum(d+v),1.*sum(v)/sum(d+v),1.*sum(c)/sum(d+v) FROM g WHERE d+v>=3000""",
    )

    imports = [r for r in t.rows if -5 * r.flow >= r.demand]

    def bad(r):
        return abs(r.net - r.flow - r.demand) > 0.02 * r.demand

    discrep = [r for r in imports if bad(r)]
    t.task(
        3,
        "area hour demand net flow",
        "需求demand、净发电net和净外送flow若闭合应满足net−flow=demand。净进口至少为需求20%的区时为高依赖，三者闭合残差绝对值超过需求2%为异常。求高依赖区时数high、其中异常数flags、其余区时异常率baseRate、高依赖异常率highRate、高依赖中落在异常行的净进口量占该组全部净进口量之比exposed。优先核对异常率较高的一组，同时用exposed说明风险，解释高进口为何未必缺电、何种计量错位会误报及如何验证。",
        [
            "对照两率提出核表顺序并用进口暴露量说明影响。",
            "进口可来自经济调度等，未必有本地供给缺口。",
            "说明计时或边界不一致如何造成残差。",
            "基于独立关口或负荷计量对齐后再检验异常。",
        ],
        dict(
            high=len(imports),
            flags=len(discrep),
            baseRate=(sum(map(bad, t.rows)) - len(discrep)) / (len(t.rows) - len(imports)),
            highRate=len(discrep) / len(imports),
            exposed=sum(r.flow for r in discrep) / sum(r.flow for r in imports),
        ),
        """WITH g AS (SELECT -flow imp,-flow*5>=demand h,abs(net-flow-demand)*50>demand b FROM t)
        SELECT sum(h),sum(h*b),avg(CASE WHEN NOT h THEN b END),avg(CASE WHEN h THEN b END),1.*sum(h*b*imp)/sum(h*imp) FROM g""",
    )
    peaks = []
    for group in by([r for r in t.rows if r.solar is not None], lambda r: (r.area, (r.hour - 1) // 24)).values():
        if len(group) != 24:
            continue
        p = max(group, key=lambda r: (r.solar, -r.hour))
        if p.solar < 500:
            continue
        q = max(group, key=lambda r: (r.demand - r.solar, -r.hour))
        peaks.append((q.hour - p.hour, q.demand - q.solar))
    valid = [w for lag, w in peaks if 1 <= lag <= 6]
    t.task(
        4,
        "area hour demand solar",
        "按区和UTC日（hour减1后整除24）分组，要求24小时光伏solar全有值且最大值至少500。求合格区日数days，逐区日取需求demand减光伏的峰时减光伏峰时得有符号lag，并列都取最早。求lag非正区日数early、lag在1至6的区日占比reach、以各区日的（需求减光伏）的峰值为权的同一占比weighted、区日等权平均lag即meanLag。若两占比都达60%则试点光伏峰后六小时内移峰。解释先后顺序的作用、UTC截断对结论的影响及验证。",
        [
            "按两个门槛判断并区分区日和峰值加权。",
            "说明先充后放的时间约束及窗口命中并不保证能量足够。",
            "举例说明UTC切日会拆开同一本地日的峰。",
            "用本地连续运行记录对照实际削峰效果。",
        ],
        dict(
            days=len(peaks),
            early=sum(lag <= 0 for lag, w in peaks),
            reach=len(valid) / len(peaks),
            weighted=sum(valid) / sum(w for lag, w in peaks),
            meanLag=mean(lag for lag, w in peaks),
        ),
        """WITH g AS (SELECT area,(hour-1)/24 d,hour,solar,demand-solar n,
        row_number() OVER(PARTITION BY area,(hour-1)/24 ORDER BY solar DESC,hour) a,
        row_number() OVER(PARTITION BY area,(hour-1)/24 ORDER BY demand-solar DESC,hour) b FROM t WHERE solar IS NOT NULL),
        z AS (SELECT max(CASE WHEN b=1 THEN hour END)-max(CASE WHEN a=1 THEN hour END) l,max(n) w FROM g GROUP BY area,d HAVING count(*)=24 AND max(solar)>=500)
        SELECT count(*),sum(l<=0),avg(l BETWEEN 1 AND 6),1.*sum(w*(l BETWEEN 1 AND 6))/sum(w),avg(l) FROM z""",
    )


def plants():
    def records():
        rows = xlsx("grid.xlsx", 4)
        next(rows)
        cols = {v: k for k, v in next(rows).items()}
        for r in rows:
            fuel = r.get(cols["PLFUELCT"])
            fields = "NAMEPCAP PLNGENAN PLHTIAN PLCO2AN PLNOXAN PLSO2AN PLNGENOZ PLNOXOZ".split()
            if fuel not in ("COAL", "GAS") or any(not r.get(cols[k]) for k in fields):
                continue
            x = [float(r[cols[k]]) for k in fields]
            if min(x[:3]) > 0:
                yield (r[cols["PSTATABB"]], fuel, int(r.get(cols["CHPFLAG"]) == "Yes"), *x)

    t = Table(
        "grid.xlsx",
        "state fuel chp mw mwh heatGJ co2T noxT so2T ozoneMWh ozoneNoxT",
        records(),
        "美国2022年煤或气为主燃料的电厂完整记录子集，每行一厂。mwh为年度净发电量（MWh），mw为装机容量（MW）。排放量以公吨计，分组强度均先求和再相除。",
    )
    coal, gas = ([r for r in t.rows if r.fuel == f and r.chp == 0] for f in ["COAL", "GAS"])

    def factors(rows):
        return (
            ratio(rows, lambda r: r.heatGJ, lambda r: r.mwh),
            ratio(rows, lambda r: 1000 * r.co2T, lambda r: r.heatGJ),
        )

    a, b = factors(coal)
    c, d = factors(gas)
    t.task(
        5,
        "fuel chp mwh heatGJ co2T",
        "排除标记热电联产chp=1。按COAL和GAS求燃烧热输入heatGJ除发电量（coalHeat、gasHeat），以及每GJ对应CO₂千克数（coalCarbon、gasCarbon）。以煤减气的kg/MWh差为对象，先仅把煤热耗换成气热耗，求降幅绝对量heatCut，再按气的单位热量排放替换，求第二步降幅carbonCut。判断哪一步贡献大，解释物理机制、替换顺序为何会影响分摊，并设计验证。",
        [
            "用两步减量比较贡献大小。",
            "区分热能转电损耗与单位热量含碳差异的作用。",
            "说明交叉项随先换的因子而归属不同步骤。",
            "独立燃料分析与热平衡对照分离两种贡献。",
        ],
        dict(coalHeat=a, gasHeat=c, coalCarbon=b, gasCarbon=d, heatCut=(a - c) * b, carbonCut=c * (b - d)),
        """WITH g AS (SELECT fuel,1.*sum(heatGJ)/sum(mwh) h,1000.*sum(co2T)/sum(heatGJ) b FROM t WHERE chp=0 GROUP BY fuel)
        SELECT a.h,c.h,a.b,c.b,a.b*a.h-a.b*c.h,a.b*c.h-c.b*c.h FROM g a,g c WHERE a.fuel='COAL' AND c.fuel='GAS'""",
    )

    g = [r for r in t.rows if r.ozoneMWh > 0 and r.mwh > r.ozoneMWh]

    def nox(rows, season):
        return ratio(
            rows,
            lambda r: 1000 * (r.ozoneNoxT if season else r.noxT - r.ozoneNoxT),
            lambda r: r.ozoneMWh if season else r.mwh - r.ozoneMWh,
        )

    t.task(
        6,
        "fuel mwh noxT ozoneMWh ozoneNoxT",
        "臭氧季发电和NOx排放列带ozone前缀，其余季由全年扣除。只保留两季发电均正的厂，求厂数sites、两季NOx强度kg/MWh（臭氧季summer、其余rest）、臭氧季强度严格较低的厂占比better，以及按其余季煤、气各自的发电量份额重加权臭氧季分燃料强度所得fixed。若固定结构后仍降低则启动季节控制调查。结合better解释结构变化与厂内改善如何区分，指出同燃料内残余混杂及验证。",
        [
            "用固定结构值和其余季值决定是否调查。",
            "比较重加权方向和逐厂改善比例，区分燃料结构变化与单厂现象。",
            "指出同燃料厂间调度或负荷改变如何影响强度。",
            "按厂及工况配对独立排放监测并对比控制状态。",
        ],
        dict(
            sites=len(g),
            summer=nox(g, True),
            rest=nox(g, False),
            better=mean(r.ozoneNoxT * r.mwh < r.noxT * r.ozoneMWh for r in g),
            fixed=sum(nox(v, True) * sum(r.mwh - r.ozoneMWh for r in v) for v in by(g, lambda r: r.fuel).values())
            / sum(r.mwh - r.ozoneMWh for r in g),
        ),
        """WITH g AS (SELECT fuel,count(*) n,sum(ozoneMWh) a,sum(mwh-ozoneMWh) b,sum(ozoneNoxT) x,sum(noxT-ozoneNoxT) y,sum(ozoneNoxT*mwh<noxT*ozoneMWh) z FROM t WHERE ozoneMWh>0 AND mwh>ozoneMWh GROUP BY fuel)
        SELECT sum(n),1000.*sum(x)/sum(a),1000.*sum(y)/sum(b),1.*sum(z)/sum(n),1000.*sum(1.*x*b/a)/sum(b) FROM g""",
    )

    states = [v for v in by(t.rows, lambda r: r.state).values() if len(set(r.fuel for r in v)) == 2]

    def cut(v):
        parts = by(v, lambda r: r.fuel)
        a, b = parts["COAL"], parts["GAS"]
        shift = min(0.1 * sum(r.mwh for r in a), sum(max(0, 0.6 * 8760 * r.mw - r.mwh) for r in b))

        def saving(k):
            return shift * (ratio(a, k, lambda r: r.mwh) - ratio(b, k, lambda r: r.mwh))

        return shift, saving(lambda r: r.co2T), saving(lambda r: r.so2T)

    moves = list(map(cut, states))
    t.task(
        7,
        "state fuel mw mwh co2T so2T",
        "仅在同时有COAL和GAS的州做替代情景。各州目标是煤电量的10%，可转移量取目标与本州气电厂逐厂max(0,0.6×8760×装机mw−mwh)之和的较小者。按各州当年分燃料平均强度计算。求州数states、总转移量shift（MWh）、净少排的co2Cut和so2Cut、两种减排均为正的州数wins。能否宣称各州双赢？说明余量模型的运行含义、用平均排放强度代替边际强度的偏差和验证方案。",
        [
            "按双赢州数与总州数判断，区分总收益。",
            "说明利用率上限给出年度发电空间，并非同时可用容量。",
            "说明边际机组效率或净化差异如何改变减排方向或大小。",
            "用独立逐时调度与排放信息检验替代情景。",
        ],
        dict(
            states=len(moves),
            shift=sum(x for x, y, z in moves),
            co2Cut=sum(y for x, y, z in moves),
            so2Cut=sum(z for x, y, z in moves),
            wins=sum(y > 0 and z > 0 for x, y, z in moves),
        ),
        """WITH g AS (SELECT state,fuel,sum(mwh) e,sum(max(0,5256.*mw-mwh)) h,1.*sum(co2T)/sum(mwh) c,1.*sum(so2T)/sum(mwh) s FROM t GROUP BY state,fuel),
        z AS (SELECT min(a.e*.1,b.h) x,a.c-b.c y,a.s-b.s z FROM g a JOIN g b USING(state) WHERE a.fuel='COAL' AND b.fuel='GAS')
        SELECT count(*),sum(x),sum(x*y),sum(x*z),sum(x*y>0 AND x*z>0) FROM z""",
    )

    group = [r for r in t.rows if r.fuel == "GAS"]
    low = [r for r in group if r.mwh < 0.1 * 8760 * r.mw]
    high = [r for r in group if r.mwh >= 0.5 * 8760 * r.mw]
    t.task(
        8,
        "fuel mw mwh noxT",
        "仅看GAS。年度利用率为mwh/(8760×装机mw)，低组低于10%，高组至少50%。求低组厂数low、低组占全部气厂的装机份额capacityShare和NOx份额massShare、低高组NOx强度kg/MWh即lowRate和highRate。若低组强度更高且排放份额达20%，优先改造低组。判断并解释启停机制，说明年度利用率为何可能误导及验证。",
        [
            "同时应用强度与排放份额条件，区分单位产出和总量。",
            "说明启停或低负荷如何改变燃烧或脱硝效率。",
            "指出年利用率无法区分频繁启停和长时间停备等具体运行路径。",
            "独立追踪相同机型启停与稳态排放并检验。",
        ],
        dict(
            low=len(low),
            capacityShare=sum(r.mw for r in low) / sum(r.mw for r in group),
            massShare=sum(r.noxT for r in low) / sum(r.noxT for r in group),
            lowRate=ratio(low, lambda r: 1000 * r.noxT, lambda r: r.mwh),
            highRate=ratio(high, lambda r: 1000 * r.noxT, lambda r: r.mwh),
        ),
        """WITH g AS (SELECT *,mwh<876*mw l,mwh>=4380*mw h FROM t WHERE fuel='GAS')
        SELECT sum(l),1.*sum(l*mw)/sum(mw),1.*sum(l*noxT)/sum(noxT),1000.*sum(l*noxT)/sum(l*mwh),1000.*sum(h*noxT)/sum(h*mwh) FROM g""",
    )


def weighted(rows, key, denominator=lambda r: 1):
    return ratio(rows, lambda r: r.weight * key(r), lambda r: r.weight * denominator(r))


def homes():
    t = Table(
        "recs.csv",
        "weight area hdd cdd kind equip fuel kwh cooling heating fridges fridgeKwh secondKwh gasHeat",
        numbers(
            "recs.csv",
            "NWEIGHT TOTSQFT_EN HDD65 CDD65 TYPEHUQ EQUIPM FUELHEAT KWH KWHCOL KWHSPH NUMFRIG KWHRFG KWHRFG2 BTUNGSPH",
        ),
        "美国2020住宅样本。weight为户权重，除样本计数外均按weight加权，强度用加权总量之比。分项为校准估计，电量单位kWh/年，area为用能面积平方英尺，hdd和cdd分别为65°F基准采暖和制冷度日。",
    )
    a, b = ([r for r in t.rows if r.kind == 2 and r.equip == e and r.fuel == 5 and r.hdd >= 3000] for e in (4, 5))

    def intensity(v):
        return weighted(v, lambda r: r.heating * 1e6, lambda r: r.hdd * r.area)

    t.task(
        9,
        "weight area hdd kind equip fuel heating",
        "限独栋kind=2、主采暖用电fuel=5且hdd至少3000。比较中央热泵equip=4与内置电阻供暖equip=5。求两组样本数hp、res，户均采暖用电heating即hpUse、resUse，以及每百万平方英尺·度日用电hpNorm、resNorm。若标准化后热泵低至少20%（以电阻组为基准）则试点。解释传热机制、一个仍可能造成组差的住宅条件和验证。",
        [
            "按标准化强度和20%条件判断，区分户均量。",
            "解释移热与电阻转换的能耗区别。",
            "说明保温、设定温度等如何造成同面积度日下负荷差。",
            "配对住宅在相同供热服务下独立计量验证。",
        ],
        dict(
            hp=len(a),
            res=len(b),
            hpUse=weighted(a, lambda r: r.heating),
            resUse=weighted(b, lambda r: r.heating),
            hpNorm=intensity(a),
            resNorm=intensity(b),
        ),
        """WITH g AS (SELECT equip,count(*) n,sum(weight*heating)/sum(weight) m,1e6*sum(weight*heating)/sum(weight*hdd*area) v FROM t WHERE kind=2 AND fuel=5 AND hdd>=3000 GROUP BY equip)
        SELECT a.n,b.n,a.m,b.m,a.v,b.v FROM g a,g b WHERE a.equip=4 AND b.equip=5""",
    )
    v = [r for r in t.rows if r.cdd >= 1500 and r.cooling > 0]
    c = [r for r in v if 4 * r.cooling >= r.kwh]
    t.task(
        10,
        "weight cdd cooling kwh",
        "在cdd至少1500且制冷用电cooling为正的住宅中，对cooling占年总电量kwh至少25%的户改造。若入选户在同等制冷服务下耗电降低30%，但节余中20%因延长使用而回补，其余用电不变。求入选样本数n、入选户占比share、覆盖的制冷电量占比capture、折算至全部合格户的户均节电save、占合格户总电量比例cut。若cut达到5%则试点。解释回补机制、年量对削峰判断的限制及验证。",
        [
            "依据净节电率判断并区分覆盖户和覆盖电量。",
            "解释效率改善如何经使用行为削弱节电。",
            "说明负荷不同步会使年节电与峰时收益脱钩。",
            "按气象匹配对照组，用独立分时计量核验净节电。",
        ],
        dict(
            n=len(c),
            share=weighted(v, lambda r: 4 * r.cooling >= r.kwh),
            capture=sum(r.weight * r.cooling for r in c) / sum(r.weight * r.cooling for r in v),
            save=0.24 * sum(r.weight * r.cooling for r in c) / sum(r.weight for r in v),
            cut=0.24 * sum(r.weight * r.cooling for r in c) / sum(r.weight * r.kwh for r in v),
        ),
        """WITH g AS (SELECT *,CASE WHEN 4*cooling>=kwh THEN 1 ELSE 0 END c FROM t WHERE cdd>=1500 AND cooling>0)
        SELECT sum(c),sum(c*weight)/sum(weight),sum(c*weight*cooling)/sum(weight*cooling),.24*sum(c*weight*cooling)/sum(weight),.24*sum(c*weight*cooling)/sum(weight*kwh) FROM g""",
    )
    one, two = ([r for r in t.rows if r.fridges == j] for j in [1, 2])
    x, y = (weighted(v, lambda r: r.fridgeKwh) for v in [one, two])
    z = weighted(two, lambda r: r.secondKwh)
    t.task(
        11,
        "weight fridges fridgeKwh secondKwh",
        "仅看冰箱数fridges恰为1或2的户。求两组户均全部冰箱用电fridgeKwh即one和two、双机户第二台secondKwh户均值extra、双机减单机的户均差扣除extra后的余量residual。若停用第二台但其耗电有15%转移至首台，求双机户户均净节电net。能否用组差代替净节电（相对net误差不超过10%）？解释负荷转移、组差偏误和验证方法。",
        [
            "用相对误差决定能否替代。",
            "解释首台新增开门、降温等负荷为何回补。",
            "结合余量说明两组首台耗电不同及可能原因。",
            "独立插座计量，交叉停用并维持相同冷藏需求。",
        ],
        dict(one=x, two=y, extra=z, residual=y - x - z, net=0.85 * z),
        """WITH g AS (SELECT fridges,sum(weight*fridgeKwh)/sum(weight) x,sum(weight*secondKwh)/sum(weight) z FROM t GROUP BY fridges)
        SELECT a.x,b.x,b.z,b.x-a.x-b.z,.85*b.z FROM g a,g b WHERE a.fridges=1 AND b.fridges=2""",
    )
    v = [r for r in t.rows if r.fuel == 1 and r.gasHeat > 0]

    def need(r):
        return r.gasHeat * 0.85 / 3.412 / (2 if r.hdd >= 5000 else 3)

    t.task(
        12,
        "weight fuel gasHeat hdd kwh",
        "只看主供暖为天然气fuel=1且采暖燃气gasHeat正的户。gasHeat单位千Btu/年，现有效率0.85。用热泵等量供热，1kWh=3.412千Btu，hdd至少5000为冷区、性能系数2，其余为3。年总用电kwh原有部分不变。求样本数n、户均新增用电add、冷区占新增用电份额cold、总用电相对原值增幅rise、若统一用性能系数3会少算的户均电量miss。判断统一系数能否用于预算（相对分区新增量误差≤10%），分析低温机制、分区失效情形与验证。",
        [
            "按分区新增量做分母判定预算可用性。",
            "解释温差、除霜等降低低温性能的机制。",
            "说明度日合计相同仍可能有不同极端低温或辅助热源负担。",
            "独立监测输入电与有用热，分气候对照模型。",
        ],
        dict(
            n=len(v),
            add=weighted(v, need),
            cold=weighted(v, lambda r: need(r) if r.hdd >= 5000 else 0, need),
            rise=weighted(v, need, lambda r: r.kwh),
            miss=weighted(v, lambda r: need(r) - r.gasHeat * 0.85 / 3.412 / 3),
        ),
        """WITH g AS (SELECT *,weight*gasHeat*.85/3.412 h,hdd>=5000 c FROM t WHERE fuel=1 AND gasHeat>0), z AS (SELECT *,h/(3-c) e FROM g)
        SELECT count(*),sum(e)/sum(weight),sum(c*e)/sum(e),sum(e)/sum(weight*kwh),sum(e-h/3)/sum(weight) FROM z""",
    )


def buildings():
    data = numbers(
        "cbecs.csv",
        "FINALWT PBA SQFT WKHRS LEDP ELBTU ELLTBTU ELCLBTU ELVNBTU ELRFBTU MFBTU MFHTBTU MFCLBTU MONUSE",
    )
    t = Table(
        "cbecs.csv",
        "weight kind area hours led electric light cool vent cold energy heating cooling",
        (
            r[:-1]
            for r in data
            if r[1] in (2, 6, 14, 15) and r[-1] == 12 and None not in r[5:] and r[5] > 0 and r[3] > 0
        ),
        "美国2018全年运营商业建筑用电样本。weight是建筑权重，除样本计数外按权重计算，比值以加权总量相除。能耗单位千Btu/年，分项为模型估计。area为平方英尺，hours为每周开放小时。",
    )
    offices = [r for r in t.rows if r.kind == 2]
    lo, hi = (
        [r for r in offices if r.led is not None and test(r.led)]
        for test in [lambda x: x <= 20, lambda x: x >= 80]
    )
    t.task(
        13,
        "kind weight area hours led light",
        "取办公室kind=2。LED照明占比led用百分数，低组至多20，高组至少80，排除缺失。求两组样本数lo、hi，年照明用电light按单位面积算为loArea、hiArea，再按每千平方英尺·开放小时算为loTime、hiTime（年开放小时=52×hours）。若两种口径下高组都更省则试点。解释光效机制，指出按开放时间标准化的局限并验证。",
        [
            "同时对照两种强度判断。",
            "在相同照度需求下解释光效与功率差异。",
            "说明开放时间和实际亮灯时间可能系统性不同及偏差。",
            "独立分表并匹配照度与实际开灯时长验证。",
        ],
        dict(
            lo=len(lo),
            hi=len(hi),
            loArea=weighted(lo, lambda r: r.light, lambda r: r.area),
            hiArea=weighted(hi, lambda r: r.light, lambda r: r.area),
            loTime=weighted(lo, lambda r: 1000 * r.light, lambda r: 52 * r.area * r.hours),
            hiTime=weighted(hi, lambda r: 1000 * r.light, lambda r: 52 * r.area * r.hours),
        ),
        """WITH g AS (SELECT led>=80 h,count(*) n,sum(weight*light)/sum(weight*area) a,1000.*sum(weight*light)/sum(weight*area*hours*52) b FROM t WHERE kind=2 AND (led<=20 OR led>=80) GROUP BY h)
        SELECT a.n,b.n,a.a,b.a,a.b,b.b FROM g a,g b WHERE a.h=0 AND b.h=1""",
    )
    a = [r for r in offices if r.hours >= 80]
    b = [r for r in offices if r.hours < 80]

    def benefit(v):
        return weighted(v, lambda r: 0.2 * r.vent + 0.05 * r.cool, lambda r: r.electric)

    t.task(
        14,
        "kind weight hours vent cool electric",
        "比较办公室kind=2每周开放至少80小时的长组和其余短组。方案使通风用电vent下降20%、制冷用电cool下降5%，其他不变。求两组节电占各自总用电electric比例longCut、shortCut，长组占全办公室节电份额capture、两组每栋平均节电量之比（长除短）gain。若长组平均收益更大且覆盖至少一半节电则优先长组。解释风机与冷负荷耦合、模型高估情形并验证。",
        [
            "结合单栋节电比和总覆盖率判断。",
            "解释风量或风机发热变化如何影响制冷。",
            "指出具体运行约束如何削弱预设两项节电。",
            "保持同等服务，独立计量两回路比较试点与对照。",
        ],
        dict(
            longCut=benefit(a),
            shortCut=benefit(b),
            capture=sum(r.weight * (4 * r.vent + r.cool) for r in a)
            / sum(r.weight * (4 * r.vent + r.cool) for r in offices),
            gain=weighted(a, lambda r: 4 * r.vent + r.cool) / weighted(b, lambda r: 4 * r.vent + r.cool),
        ),
        """WITH g AS (SELECT hours>=80 h,sum(weight*(.2*vent+.05*cool)) s,sum(weight*electric) e,sum(weight) n FROM t WHERE kind=2 GROUP BY h)
        SELECT a.s/a.e,b.s/b.e,a.s/(a.s+b.s),a.s*b.n/(b.s*a.n) FROM g a,g b WHERE a.h=1 AND b.h=0""",
    )
    a, b = ([r for r in t.rows if r.kind == k] for k in (6, 15))
    t.task(
        15,
        "weight kind area cold electric",
        "食品零售kind=6和餐饮kind=15中，求冷藏冷冻用电cold占本类总用电electric比重retailPart、foodPart，单位面积cold为retailRate、foodRate，零售在两类合计cold中的份额retailShare。改造可同比例降低cold。按单位面积收益和按全业态总收益分别选优，解释差异来源、以建筑面积代理冷柜规模的偏差及如何验证。",
        [
            "用面积强度及总量份额分别选优。",
            "联系冷藏需求和其他电负荷解释份额差别。",
            "说明陈列密度等因素如何使建筑面积标准化失真。",
            "用独立冷柜能耗及有效容积等对照同类设备。",
        ],
        dict(
            retailPart=weighted(a, lambda r: r.cold, lambda r: r.electric),
            foodPart=weighted(b, lambda r: r.cold, lambda r: r.electric),
            retailRate=weighted(a, lambda r: r.cold, lambda r: r.area),
            foodRate=weighted(b, lambda r: r.cold, lambda r: r.area),
            retailShare=sum(r.weight * r.cold for r in a) / sum(r.weight * r.cold for r in a + b),
        ),
        """WITH g AS (SELECT kind,sum(weight*cold) c,sum(weight*electric) e,sum(weight*area) a FROM t GROUP BY kind)
        SELECT x.c/x.e,y.c/y.e,x.c/x.a,y.c/y.a,x.c/(x.c+y.c) FROM g x,g y WHERE x.kind=6 AND y.kind=15""",
    )
    v = [r for r in t.rows if r.kind in (2, 14)]

    def cut(r):
        return 0.12 * r.heating - 0.04 * r.cooling

    t.task(
        16,
        "weight kind heating cooling energy",
        "只看办公室kind=2和教育建筑kind=14。改造使主要能源的采暖消耗heating降12%，制冷消耗cooling增4%。按主要能源年总量energy，求两类各自净节能率off、edu、合计净节能率overall、净节能严格为负的建筑样本数losers、这些建筑占合计energy份额risk。若overall为正且risk不足10%则建议全面试点。按规则判断，解释保温的季节权衡、统一增减率失效条件及验证。",
        [
            "同时核对总净节能率和负效应覆盖份额。",
            "解释减少热损失与阻碍散热为何可同时发生。",
            "指出气候或内部得热如何改变统一参数适用性。",
            "对照独立采暖季与制冷季计量检验总收益和负效应。",
        ],
        dict(
            off=weighted(offices, cut, lambda r: r.energy),
            edu=weighted([r for r in v if r.kind == 14], cut, lambda r: r.energy),
            overall=weighted(v, cut, lambda r: r.energy),
            losers=sum(3 * r.heating < r.cooling for r in v),
            risk=weighted(v, lambda r: r.energy * (3 * r.heating < r.cooling), lambda r: r.energy),
        ),
        """WITH g AS (SELECT kind,weight*energy e,.04*weight*(3*heating-cooling) s FROM t WHERE kind IN (2,14))
        SELECT sum(s*(kind=2))/sum(e*(kind=2)),sum(s*(kind=14))/sum(e*(kind=14)),sum(s)/sum(e),sum(s<0),sum(e*(s<0))/sum(e) FROM g""",
    )


def ports():
    def records():
        for sheet, r in ods("ports.ods"):
            if sheet == "Data" and r[0].isdigit() and r[4] in ("Inwards", "Outwards"):
                yield (
                    int(r[0]),
                    r[2],
                    int(r[4] == "Inwards"),
                    int(r[5]),
                    *(float(r[i]) if r[i] else None for i in (9, 11, 12, 10, 13)),
                )

    t = Table(
        "ports.ods",
        "year port inbound cargo units loaded tonnes teu loadedTeu",
        records(),
        "英国主要港口年度货运，inbound为1进港、0出港。cargo为货类，31至34是集装箱。units和loaded分别为总件和重件（千件），tonnes为千吨，teu和loadedTeu分别为总量和重箱量（千标准箱）。",
    )
    containers = [r for r in t.rows if r.cargo in (31, 32, 33, 34)]
    g = by([r for r in containers if r.year == 2025], lambda r: r.port)

    def net(v):
        return sum(r.loadedTeu * (1 if r.inbound else -1) for r in v)

    gaps = [net(v) for v in g.values() if len(set(r.inbound for r in v)) == 2]
    gross = sum(map(abs, gaps))
    t.task(
        17,
        "year port inbound cargo loadedTeu",
        "限2025年集装箱且进出方向都有记录的港口。逐港以loadedTeu进减出定义缺口。求港数ports、正缺口之和surplus、负缺口绝对值之和deficit、全体缺口绝对值之和gross、跨港完全互补后剩余缺口绝对值占gross比例residual。若可抵消至少三成则试点跨港调空。解释重箱差和空箱调运的关系、令互补上限失效的约束及验证。",
        [
            "按可抵消份额判断，区分净缺口和各港绝对量。",
            "说明进口重箱卸空后可供出口装货的路径和库存假设。",
            "说明箱型、地点或到达时序如何限制跨港匹配。",
            "独立箱流跟踪，比较调空试点和原方案的缺箱或空驶。",
        ],
        dict(
            ports=len(gaps),
            surplus=sum(max(0, d) for d in gaps),
            deficit=sum(max(0, -d) for d in gaps),
            gross=gross,
            residual=abs(sum(gaps)) / gross,
        ),
        """WITH g AS (SELECT port,sum((2*inbound-1)*loadedTeu) d FROM t WHERE year=2025 AND cargo BETWEEN 31 AND 34 GROUP BY port HAVING count(DISTINCT inbound)=2)
        SELECT count(*),sum(max(d,0)),sum(max(-d,0)),sum(abs(d)),abs(sum(d))/sum(abs(d)) FROM g""",
    )

    def changes(y):
        v = [r for r in containers if r.year == y and r.inbound]
        return tuple(sum(getattr(r, k) for r in v) for k in ("units", "loaded", "tonnes"))

    u, loaded, m = changes(2019)
    a, b, c = changes(2025)
    t.task(
        18,
        "year port inbound cargo units loaded tonnes",
        "仅看进港集装箱。将总吨位写成总件数×重件占比×每重件吨数，各量按全年合计求。以2019为基准、2025为终点，按上述顺序逐项替换，求两期吨位start、end和每一步相对上一步的有符号千吨增量volume、fill、payload。按绝对贡献最大的环节确定优先复核对象，说明件数和吨位对哪两类港口资源施压、箱型混合如何干扰解释并验证。",
        [
            "按三项绝对贡献排序选出首要复核因素，方向正确。",
            "把吊装动作等与件数、承重或疏运等与吨位相联系。",
            "解释箱型比例变动如何改变平均重件吨数而无需同型加重。",
            "按箱型用独立称重与装卸日志核验分解解释。",
        ],
        dict(
            start=m,
            end=c,
            volume=(a - u) * m / u,
            fill=a * (b / a - loaded / u) * m / loaded,
            payload=b * (c / b - m / loaded),
        ),
        """WITH g AS (SELECT year,sum(units) u,sum(loaded) l,sum(tonnes) m FROM t WHERE inbound=1 AND cargo BETWEEN 31 AND 34 GROUP BY year)
        SELECT x.m,y.m,y.u*x.m/x.u-x.m,y.l*x.m/x.l-y.u*x.m/x.u,y.m-y.l*x.m/x.l FROM g x,g y WHERE x.year=2019 AND y.year=2025""",
    )

    # Match exposure to a fixed port cohort before looking for substitution.
    v = [r for r in t.rows if r.year in (2019, 2025) and r.cargo in (51, 61)]
    deltas = []
    for group in by(v, lambda r: r.port).values():
        d = {k: sum(r.tonnes for r in subset) for k, subset in by(group, lambda r: (r.year, r.cargo)).items()}
        if len(d) == 4 and min(d.values()) > 0:
            deltas.append((d[2025, 51] - d[2019, 51], d[2025, 61] - d[2019, 61]))
    selected = [(x, y) for x, y in deltas if x < 0 < y]
    t.task(
        19,
        "year port inbound cargo tonnes",
        "公路货车51和无随车司机的挂车61可能互相替代。先跨方向合计吨位，仅留2019和2025年两类各自均正的港。以2025减2019，求港数ports、两类总变化truckDelta和trailerDelta、51降且61升的港数switches、在这些港按两变化绝对值之小者逐港相加得到替代上限bound（千吨）。判断总变化能否证明替代，解释运营机制、另一种能产生反向变化的原因并验证。",
        [
            "结合总变化、同港方向与上限界定替代证据。",
            "说明无司机挂车怎样改变司机或码头周转。",
            "举出航线或货物构成变化等能产生反向变化的具体过程。",
            "匹配独立货主、起讫地或运单检测同一需求是否改换方式。",
        ],
        dict(
            ports=len(deltas),
            truckDelta=sum(x for x, y in deltas),
            trailerDelta=sum(y for x, y in deltas),
            switches=len(selected),
            bound=sum(min(-x, y) for x, y in selected),
        ),
        """WITH g AS (SELECT port,cargo,year,sum(tonnes) m FROM t WHERE cargo IN (51,61) AND year IN (2019,2025) GROUP BY port,cargo,year),
        z AS (SELECT port,sum(iif(cargo=51,1,0)*iif(year=2019,-m,m)) x,sum(iif(cargo=61,1,0)*iif(year=2019,-m,m)) y FROM g GROUP BY port HAVING count(*)=4 AND min(m)>0)
        SELECT count(*),sum(x),sum(y),sum(x<0 AND y>0),sum(max(0,min(-x,y))) FROM z""",
    )
    years = [2015, 2019, 2021, 2025]

    def conc(year):
        v = [r for r in containers if r.year == year]
        vals = sorted([sum(r.teu for r in g) for g in by(v, lambda r: r.port).values()], reverse=True)
        return sum(vals[:3]) / sum(vals), sum((v / sum(vals)) ** 2 for v in vals)

    p, q = conc(2019)
    x, y = conc(2025)
    t.task(
        20,
        "year port inbound cargo teu",
        "按年汇总各港进出两个方向的集装箱teu，份额以当年所有港合计为分母。求2019、2025前3港合计份额top19、top25及各港份额平方和hhi19、hhi25，再求表内四个年份中平方和的最大值worst。若两个端点指标均上升则追加分流测试。结合期间极值判断，说明集中与冲击传递机制、这些指标不能覆盖的替代能力和验证。",
        [
            "对照首尾两个指标决定是否追加并用窗口最大值校核端点。",
            "解释集中如何放大单港中断的即期暴露。",
            "说明剩余泊位、航线或接驳能力为何无法从份额推得。",
            "用独立停运事件或可用容量对照分流表现。",
        ],
        dict(top19=p, top25=x, hhi19=q, hhi25=y, worst=max(conc(j)[1] for j in years)),
        """WITH g AS (SELECT year,port,sum(teu) v FROM t WHERE cargo BETWEEN 31 AND 34 GROUP BY year,port),
        z AS (SELECT year,row_number() OVER(PARTITION BY year ORDER BY v DESC) r,v/sum(v) OVER(PARTITION BY year) s FROM g),
        f AS (SELECT year,sum((r<=3)*s) a,sum(s*s) b FROM z GROUP BY year)
        SELECT max(iif(year=2019,a,NULL)),max(iif(year=2025,a,NULL)),max(iif(year=2019,b,NULL)),max(iif(year=2025,b,NULL)),max(b) FROM f""",
        years,
    )


def paired(rows, key, periods, valid=lambda r: True):
    keep = set(periods)
    for group in by(rows, key).values():
        d = unique([r for r in group if r.year in keep and valid(r)], lambda r: r.year)
        if d.keys() == keep:
            yield tuple(d[y] for y in periods)


def station():
    def records():
        traffic = {}
        for sheet, r in ods("rail.ods"):
            if sheet.startswith("1415") and r[0].isdigit() and re.fullmatch("[A-Z]{3}", r[2]):
                traffic.setdefault((r[1], r[2]), {})[sheet[4]] = r

        def value(s):
            return float(s) if re.fullmatch(r"[0-9.]+", s) else None

        for (_, station), lines in traffic.items():
            a, b = lines["a"], lines["b"]
            for i in range(19, 35):
                if (gate := value(a[i])) is not None:
                    yield station, 1991 + i, gate, value(b[i])

    t = Table(
        "rail.ods",
        "station year gates changes",
        records(),
        "英国铁路站点估计人次，year是4月起算的财年起始年。gates为进出站合计，changes为站内换乘。2023财年起改进了进出站估计方法，跨断点需审慎。",
    )

    def key(r):
        return r.station

    v = list(paired(t.rows, key, [2019, 2020, 2022], lambda r: r.gates > 0))
    shock = [(x, y, z) for x, y, z in v if 2 * y.gates <= x.gates]
    t.task(
        21,
        "station year gates",
        "取2019、2020、2022均有正进出量的站，其中2020不超过2019一半为受冲击站。求合格站数eligible、受冲击站数shocked、受冲击站2022达到2019的90%的站点比例recovered、同一判据以各站2019进出量加权的比例weighted、受冲击站2022总量除2019总量ratio。若两种恢复比例都过半则评估全面恢复原班次的可行性。解释两种权重、班次与需求的双向影响及验证方案。",
        [
            "对照两种恢复比例决定是否评估，同时区分总量比。",
            "说明大小站恢复差异怎样影响加权判断。",
            "说明削班能压低观测客流而需求减弱也会引发削班。",
            "用外生或试点班次变化和对照站独立检验需求响应。",
        ],
        dict(
            eligible=len(v),
            shocked=len(shock),
            recovered=mean(10 * z.gates >= 9 * x.gates for x, y, z in shock),
            weighted=sum(x.gates for x, y, z in shock if 10 * z.gates >= 9 * x.gates)
            / sum(x.gates for x, y, z in shock),
            ratio=sum(z.gates for x, y, z in shock) / sum(x.gates for x, y, z in shock),
        ),
        """WITH g AS (SELECT station,max(iif(year=2019,gates,NULL)) a,max(iif(year=2020,gates,NULL)) b,max(iif(year=2022,gates,NULL)) c FROM t WHERE gates>0 AND year IN (2019,2020,2022) GROUP BY station HAVING count(*)=3)
        SELECT (SELECT count(*) FROM g),count(*),avg(10*c>=9*a),1.*sum(a*(10*c>=9*a))/sum(a),1.*sum(c)/sum(a) FROM g WHERE b*2<=a""",
        list(range(2010, 2023)),
    )

    v = [r for r in t.rows if r.year == 2025 and r.changes is not None and r.gates > 0]
    a = sorted(v, key=lambda r: (-r.gates, r.station))[:50]
    b = sorted(v, key=lambda r: (-r.changes, r.station))[:50]
    sa, sb = (sum(r.changes for r in x) for x in (a, b))
    total = sum(r.changes for r in v)
    t.task(
        22,
        "station year gates changes",
        "在2025进出量正、换乘有记录的站中，为换乘导向改造选50站。A按进出量、B按换乘量从高到低，均以站码字母升序破同分。求合格站数n、两名单交集大小overlap、分别覆盖合格换乘总量的比例aShare、bShare、A比B少覆盖人次loss。若损失不超过B所覆盖人次的10%，可复用A。判断并解释换乘与闸机负担差异、以年量推断拥堵的风险与验证。",
        [
            "用B覆盖量作分母判断能否复用，并联系交集。",
            "说明站内换乘可能只消耗通道或站台资源。",
            "指出时段集中或通道容量差异如何改变拥堵排序。",
            "用独立高峰通道计数和排队指标对照两名单的改造价值。",
        ],
        dict(n=len(v), overlap=len(set(a) & set(b)), aShare=sa / total, bShare=sb / total, loss=sb - sa),
        """WITH g AS (SELECT *,row_number() OVER(ORDER BY gates DESC,station) i,row_number() OVER(ORDER BY changes DESC,station) j FROM t WHERE year=2025 AND gates>0 AND changes IS NOT NULL)
        SELECT count(*),sum(i<=50 AND j<=50),1.*sum(changes*(i<=50))/sum(changes),1.*sum(changes*(j<=50))/sum(changes),sum(changes*((j<=50)-(i<=50))) FROM g""",
        [2025],
    )
    v = list(paired(t.rows, key, [2021, 2022, 2023, 2024], lambda r: r.gates > 0))
    totals = [sum(r.gates for r in rr) for rr in zip(*v)]
    p, q, z = [a / b - 1 for a, b in zip(totals[1:], totals)]
    t.task(
        23,
        "station year gates",
        "只留2021至2024各年均有正进出量的同一批站。求站数sites及进出总量2022、2023、2024较各自上年增长率pre、cross、post，求跨断点增长率减两侧增长率算术平均excess，以及各站分别按相同公式算得正超额的站点占比positive。判断有无总量和多数站一致的向上突变证据。解释方法变化及真实客流复苏如何混淆、相邻年基准何时失效并设计验证。",
        [
            "同时检验超额为正与站点占比过半，界定证据。",
            "说明估计方法改变可在实际客流不变时造成跳变。",
            "解释恢复速度非线性如何破坏相邻年度平均反事实。",
            "用独立闸机计数或同年新旧法并算区分真实变化和统计变化。",
        ],
        dict(
            sites=len(v),
            pre=p,
            cross=q,
            post=z,
            excess=q - (p + z) / 2,
            positive=mean(2 * c.gates / b.gates > b.gates / a.gates + d.gates / c.gates for a, b, c, d in v),
        ),
        """WITH g AS (SELECT station,max(iif(year=2021,gates,NULL)) a,max(iif(year=2022,gates,NULL)) b,max(iif(year=2023,gates,NULL)) c,max(iif(year=2024,gates,NULL)) d FROM t WHERE gates>0 GROUP BY station HAVING count(*)=4),
        z AS (SELECT count(*) n,1.*sum(b)/sum(a)-1 p,1.*sum(c)/sum(b)-1 q,1.*sum(d)/sum(c)-1 r,avg(2.*c/b>1.*b/a+1.*d/c) t FROM g)
        SELECT n,p,q,r,q-(p+r)/2,t FROM z""",
        [2021, 2022, 2023, 2024],
    )

    v = list(
        paired(t.rows, key, [2023, 2024, 2025], lambda r: r.gates > 0 and r.changes is not None and r.changes > 0)
    )
    strong = [(a, b, c) for a, b, c in v if b.changes > a.changes and c.changes > b.changes]
    t.task(
        24,
        "station year changes gates",
        "限2023至2025每年进出和换乘均正的站。以换乘连续两年严格增长为候选。求合格站数n、候选数rising、候选中2025进出量低于2023的站数diverge、候选的换乘总量与进出总量之比分别在2023和2025为before和after。若比值上升则试点强化换乘通道。解释怎样的线路调整会产生背离、按增长选站的偏差并验证。",
        [
            "依据总量比变化作判断并结合背离数量。",
            "说明线路衔接改变如何增加站内换乘且进出站需求可能下降。",
            "说明按换乘增长事后选站会抬高观测趋势或引发均值回归。",
            "独立留出后续时期并与未入选可比站对照通道压力。",
        ],
        dict(
            n=len(v),
            rising=len(strong),
            diverge=sum(c.gates < a.gates for a, b, c in strong),
            before=sum(a.changes for a, b, c in strong) / sum(a.gates for a, b, c in strong),
            after=sum(c.changes for a, b, c in strong) / sum(c.gates for a, b, c in strong),
        ),
        """WITH g AS (SELECT station,year,changes c,gates h,lag(changes) OVER w p,lag(changes,2) OVER w q,lag(gates,2) OVER w a FROM t WHERE gates>0 AND changes>0 WINDOW w AS (PARTITION BY station ORDER BY year))
        SELECT (SELECT count(*) FROM g WHERE q IS NOT NULL),count(*),sum(h<a),1.*sum(q)/sum(a),1.*sum(c)/sum(h) FROM g WHERE c>p AND p>q""",
        [2023, 2024, 2025],
    )


def devices():
    def records():
        data = {}
        for sheet, r in ods("ev.ods"):
            if sheet in ("1a", "1b", "2a") and re.fullmatch("E0[6-9][0-9]{6}", r[0]):
                data.setdefault(r[0], {})[sheet] = r
        for area, v in data.items():
            for j in range(2, 27):
                vals = [v[s][j] for s in ("1a", "1b", "2a")]
                if all(re.fullmatch(r"[0-9.]+", x) for x in vals):
                    year, month = divmod(9 + 3 * (j - 2), 12)
                    yield area, (2019 + year) * 100 + month + 1, int(vals[0]), int(vals[1]), float(vals[2])

    t = Table(
        "ev.ods",
        "area year units fast rate",
        records(),
        "英格兰地方辖区area公共充电设备季初快照，year按YYYYMM编码。units为总设备数，fast按最快接口分档，202310前至少25kW，自该月起至少50kW。rate为每十万人总设备数。",
    )

    def key(r):
        return r.area

    v = list(paired(t.rows, key, [202304, 202307, 202310, 202401]))
    a, b, c, d = (sum(r.fast for r in sub) for sub in zip(*v))
    t.task(
        25,
        "area year units fast",
        "只留202304、202307、202310、202401均有记录的辖区。按这四期顺序，求辖区数n、fast合计的三次相邻期增量（后减前，单位为台）pre、transition、post，及中间一次fast下降而units未降的辖区数discord。以相邻两次增量均值减中间增量作分类缺口代理gap。能否把gap当作退役量？解释门槛机制、相邻季假设的偏差和验证。",
        [
            "用三次增量和背离数量判断，不直接将代理量等同退役。",
            "说明门槛上调如何在设备不变时使fast下降。",
            "说明季节性投运、补报或升级怎样使两侧均值偏离反事实。",
            "用独立设备台账跟踪实体并按固定门槛重算。",
        ],
        dict(
            n=len(v),
            pre=b - a,
            transition=c - b,
            post=d - c,
            discord=sum(y.fast > z.fast and y.units <= z.units for x, y, z, w in v),
            gap=(b - a + d - c) / 2 - (c - b),
        ),
        """WITH g AS (SELECT area,sum((year=202304)*fast) a,sum((year=202307)*fast) b,sum((year=202310)*fast) c,sum((year=202401)*fast) d,sum(((year=202310)-(year=202307))*units) z FROM t WHERE year IN (202304,202307,202310,202401) GROUP BY area HAVING count(*)=4)
        SELECT count(*),sum(b-a),sum(c-b),sum(d-c),sum(c<b AND z>=0),avg(b-a+d-c)*count(*)/2-sum(c-b) FROM g""",
    )

    v = list(paired(t.rows, key, [202310, 202510], lambda r: r.units > 0))
    low = [(a, b) for a, b in v if a.rate < 50]
    high = [(a, b) for a, b in v if a.rate >= 50]

    def diff(rows):
        return mean(y.rate - x.rate for x, y in rows)

    t.task(
        26,
        "area year units rate",
        "只留202310和202510设备总数均正的辖区。按首期rate低于50为低组，其余为高组。求低组辖区数n、以辖区等权的两组rate平均增量lo、hi、低组末期达50的比例cross、低组设备净增量之和占所有合格辖区净增量之和的份额share。若lo大于hi且cross过半，则认为出现追赶。解释两种口径差异、人均供给指标可能遗漏的服务短板并验证。",
        [
            "根据两组绝对增量和越线比例判断追赶。",
            "解释等辖区与净增设备计量如何受人口规模影响。",
            "指出地理集中或实际可用时长等怎样导致人均数掩盖服务缺口。",
            "以独立可达性或等待时间比较基线相近辖区的改善。",
        ],
        dict(
            n=len(low),
            lo=diff(low),
            hi=diff(high),
            cross=mean(b.rate >= 50 for a, b in low),
            share=sum(b.units - a.units for a, b in low) / sum(b.units - a.units for a, b in v),
        ),
        """WITH g AS (SELECT a.rate<50 l,b.rate-a.rate d,b.rate>=50 c,b.units-a.units x FROM t a JOIN t b USING(area) WHERE a.year=202310 AND b.year=202510 AND a.units>0 AND b.units>0)
        SELECT sum(l),avg(iif(l,d,NULL)),avg(iif(l,NULL,d)),1.*sum(c*l)/sum(l),1.*sum(l*x)/sum(x) FROM g""",
        [202310, 202410, 202510],
    )

    v = list(paired(t.rows, key, [202410, 202510]))

    # Deliberately stress relative power assumptions without asserting measured throughput.
    def change(a, b, k):
        return b.units - a.units + (k - 1) * (b.fast - a.fast)

    t.task(
        27,
        "area year units fast",
        "比较202410与202510都有记录的辖区。设普通设备服务能力为1，快档为k，代理总能力=units+(k−1)×fast。求辖区数n、合计能力相对首期增幅（k=3为gain3，k=6为gain6）、总设备数严格增加但能力严格下降的辖区数（分别为loss3、loss6）。若两情景均无背离则沿用设备数筛查。解释功率与服务吞吐的关系、使倍率失效的因素和验证方案。",
        [
            "根据两种倍率的背离数量判断，并区分总能力变化。",
            "说明功率如何经充电时间影响单位时间服务量。",
            "指出车辆限流、功率共享或占位等如何改变有效倍率。",
            "用独立会话与排队记录对照快慢设备的真实吞吐。",
        ],
        dict(
            n=len(v),
            gain3=sum(change(a, b, 3) for a, b in v) / sum(a.units + 2 * a.fast for a, b in v),
            gain6=sum(change(a, b, 6) for a, b in v) / sum(a.units + 5 * a.fast for a, b in v),
            loss3=sum(b.units > a.units and change(a, b, 3) < 0 for a, b in v),
            loss6=sum(b.units > a.units and change(a, b, 6) < 0 for a, b in v),
        ),
        """WITH g AS (SELECT a.units u,a.fast f,b.units-a.units x,b.fast-a.fast y FROM t a JOIN t b USING(area) WHERE a.year=202410 AND b.year=202510)
        SELECT count(*),1.*sum(x+2*y)/sum(u+2*f),1.*sum(x+5*y)/sum(u+5*f),sum(x>0 AND x+2*y<0),sum(x>0 AND x+5*y<0) FROM g""",
        [202410, 202501, 202504, 202507, 202510],
    )


def waste():
    def records():
        for sheet, r in ods("waste.ods"):
            if sheet == "Table_1" and r[5] == "Unitary" and re.fullmatch("E[0-9]{8}", r[2]):
                values = [r[i] for i in (7, 8, 9, 10, 11, 15)]
                if all(re.fullmatch("-?[0-9]+", x) for x in values):
                    yield (r[2], int(r[0][:4]), *map(int, values))

    t = Table(
        "waste.ods",
        "area year total sent dry green residual rejects",
        records(),
        "英格兰单一层级地方政府辖区的家庭废物，单位吨，year为4月开始财年的起始年。total为总量，sent为送去回收、堆肥或再利用的量，分干类dry和绿色类green。residual为未送去的量。发布值独立取整。",
    )

    def key(r):
        return r.area

    v = list(paired(t.rows, key, [2018, 2023]))

    def total(field, i):
        return sum(getattr(p[i], field) for p in v)

    a, b = (total("total", i) for i in (0, 1))
    d, e = (total("sent", i) for i in (0, 1))
    t.task(
        28,
        "area year total sent residual",
        "取2018和2023均出现的辖区。按合计量计算送出率sent/total，求辖区数n、两期送出率before和after。先保持2018送出率只换总量，再换送出率，求对未送出理论量total−sent的有符号增量volume、sorting，以及表列residual合计实际增量actual。判断哪项主导，解释实际与理论值为何可不同、送出率不能证明何种下游成效及验证。",
        [
            "以两个增量的绝对值及符号判断主导因素和方向。",
            "说明批次或地区发布值取整如何积累为实际与理论差值。",
            "说明后端损耗等可使送出提升无法等量转化为再生品。",
            "独立过磅并跟踪处理产出，对照上下游物料平衡。",
        ],
        dict(
            n=len(v),
            before=d / a,
            after=e / b,
            volume=(b - a) * (1 - d / a),
            sorting=b * (d / a - e / b),
            actual=total("residual", 1) - total("residual", 0),
        ),
        """WITH g AS (SELECT count(*) n,sum(a.total) x,sum(b.total) y,sum(a.sent) d,sum(b.sent) e,sum(b.residual-a.residual) r FROM t a JOIN t b USING(area) WHERE a.year=2018 AND b.year=2023)
        SELECT n,1.*d/x,1.*e/y,(y-x)*(x-d)*1./x,d*1.*y/x-e,r FROM g""",
    )
    v = [r for r in t.rows if r.year == 2023]
    s = sum(r.sent for r in v)
    m = sum(r.total for r in v)
    pos = sum(max(0, r.rejects) for r in v)
    t.task(
        29,
        "area year total sent rejects",
        "限2023。rejects为从未送出量倒推的拒收估计，可能含从其他物流拣回的抵扣，已排除在sent之外。求负值辖区数negative、带符号总和net、逐区负值归零后的和gross、基线合计送出率base。设正拒收量中四分之一可改送，total不变，求新合计送出率trial，及若错误改用net计算会低估的送出率差bias（小数）。若提高至少1个百分点则试点。判断并解释负值、可挽回量为何可能高估及验证。",
        [
            "以新旧率差对照0.01判断并说明净额替代影响。",
            "说明倒算及回拣抵扣如何产生负数，避免从sent重复扣除。",
            "指出污染、销路等为什么可令假定可改送比例偏高。",
            "对独立批次做分拣与去向核对，对照拒收和可接受产出。",
        ],
        dict(
            negative=sum(r.rejects < 0 for r in v),
            net=sum(r.rejects for r in v),
            gross=pos,
            base=s / m,
            trial=(s + 0.25 * pos) / m,
            bias=(pos - sum(r.rejects for r in v)) * 0.25 / m,
        ),
        """SELECT sum(rejects<0),sum(rejects),sum(max(0,rejects)),sum(sent)*1./sum(total),sum(sent+.25*max(0,rejects))/sum(total),-.25*sum(min(0,rejects))/sum(total) FROM t WHERE year=2023""",
        [2019, 2020, 2021, 2022, 2023],
    )
    v = list(paired(t.rows, key, [2019, 2020, 2021]))
    positive = [(a, b, c) for a, b, c in v if b.sent > a.sent]

    def spike(k):
        return sum(getattr(b, k) - getattr(a, k) for a, b, c in positive)

    t.task(
        30,
        "area year sent dry green",
        "匹配2019至2021连续三年都有数据的辖区，只看2020的sent严格高于2019的辖区。求入选数n、这批辖区2020减2019合计增量（sent为jump、dry为dryJump、green为greenJump），以及2021相对2019的sent合计增量除jump的留存率persistence。若留存率至少0.8，按首年贡献更大的类别做长期扩容论证。判断是否论证并指出贡献更大的类别，解释两类物流的处理瓶颈差异、按首年增长选样的偏差及验证。",
        [
            "依留存率判断并按两类贡献指出优先复核物流。",
            "说明干类分选与绿色类处理对设备或时间要求不同的具体环节。",
            "解释选取增长辖区如何混入短期冲击、产生均值回归。",
            "利用独立后续年度和可比对照辖区检验分类处理负荷能否持续。",
        ],
        dict(
            n=len(positive),
            jump=spike("sent"),
            dryJump=spike("dry"),
            greenJump=spike("green"),
            persistence=sum(c.sent - a.sent for a, b, c in positive) / spike("sent"),
        ),
        """WITH g AS (SELECT area,year,sent,dry,green,lag(sent) OVER w a,lag(dry) OVER w d,lag(green) OVER w e,lead(sent) OVER w b FROM t WINDOW w AS (PARTITION BY area ORDER BY year))
        SELECT count(*),sum(sent-a),sum(dry-d),sum(green-e),sum(b-a)*1./sum(sent-a) FROM g WHERE year=2020 AND sent>a AND b IS NOT NULL""",
        [2019, 2020, 2021],
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Use only pinned local raw files")
    args = parser.parse_args()
    RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda name: fetch(name, args.offline), SOURCES))
    for group in (dispatch, plants, homes, buildings, ports, station, devices, waste):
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
