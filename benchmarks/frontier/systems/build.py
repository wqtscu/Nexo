"""Public systems benchmark. Python reference calculations plus independent SQL checks."""

import argparse
import csv
import datetime as dt
import gzip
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
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/frontier/systems"
RAW = OUT / "raw"


def sha(data):
    return hashlib.sha256(data).hexdigest()


CC = ("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/")
EIA = ("US government public domain", "https://www.eia.gov/about/copyrights_reuse.php")
CENSUS = ("US Census Bureau public-use data", "https://www.census.gov/about/policies/citation.html")
SOURCES = {}
ITEMS = []


def source(name, domain, title, author, page, link, terms, length, digest, projection):
    SOURCES[name] = dict(
        domain=domain,
        sourceId="systems-" + name.split(".")[0],
        sourceName=title,
        attribution=author,
        url=page,
        download=link,
        license=terms[0],
        licenseUrl=terms[1],
        bytes=length,
        sha256=digest,
        transformation=projection,
        tables=[],
    )


source(
    "metro.zip",
    "公路运营",
    "Metro Interstate Traffic Volume · UCI 492",
    "John Hogue, UCI Machine Learning Repository, doi:10.24432/C5X60B",
    "https://archive.ics.uci.edu/dataset/492/metro+interstate+traffic+volume",
    "https://archive.ics.uci.edu/static/public/492/metro+interstate+traffic+volume.zip",
    CC,
    405547,
    "b99aeabcbd6cc86f642da3a79d90883425798f58abd3b3302da2fa19dda73768",
    "Metro_Interstate_Traffic_Volume.csv.gz. Preserve all rows. Encode nominal local "
    "clock hours since 2012-01-01, without time-zone conversion. Volume is westbound only.",
)
source(
    "seoul.zip",
    "共享出行",
    "Seoul Bike Sharing Demand · UCI 560",
    "Sathishkumar Veerappampalayam Easwaramoorthy, UCI Machine Learning Repository, doi:10.24432/C5F62R",
    "https://archive.ics.uci.edu/dataset/560/seoul+bike+sharing+demand",
    "https://archive.ics.uci.edu/static/public/560/seoul+bike+sharing+demand.zip",
    CC,
    604298,
    "139e9908f0a3544bb222386855c9ce107e96467306bb8e4ce936aab59e7baac4",
    "SeoulBikeData.csv, all hours. Convert dd/mm/yyyy to YYYYMM and ISO weekday. "
    "Functioning Day=Yes is 1. Hour index starts at 0 on 2017-12-01.",
)
source(
    "gb.csv",
    "电力调度",
    "Historic Demand Data 2019 · Great Britain",
    "National Energy System Operator. Supported by National Energy SO Open Data",
    "https://www.neso.energy/data-portal/historic-demand-data/historic_demand_data_2019",
    "https://api.neso.energy/dataset/8f2fe0af-871c-488d-8bad-960426f24601/resource/"
    "dd9de980-d724-415a-b344-d8ae11321432/download/demanddata_2019.csv",
    ("NESO Open Data Licence v1.0", "https://www.neso.energy/data-portal/neso-open-licence"),
    1554786,
    "0084d546dcdba0af21b7414f1a1b0ab308a9de8460884aa8e550fd0e858b38da",
    "All settlement periods, dates replaced with consecutive day codes in file order. "
    "ND, embedded solar, pumping and six named interconnector flows in MW.",
)
source(
    "bts.zip",
    "航空服务",
    "Reporting Carrier On-Time Performance · January 2019",
    "US DOT Bureau of Transportation Statistics, TranStats",
    "https://www.transtats.bts.gov/PREZIP/",
    "https://www.transtats.bts.gov/PREZIP/On_Time_Reporting_Carrier_On_Time_Performance_1987_present_2019_1.zip",
    ("US government public data", "https://catalog.data.gov/dataset/bts-flight-data"),
    29527308,
    "e0d43e9fca6a298a0f67886e15ad3c2a6641fd0e064e7c93a826e827190ace2d",
    "January 2019 CSV. All departures from CA, TX, NY, FL and IL. Scheduled departure "
    "hour, airport IDs, cancellation, diversion, signed delays and elapsed times. No tail numbers.",
)
source(
    "eia923.zip",
    "发电与资源",
    "EIA-923 · 2019 final revision",
    "US Energy Information Administration",
    "https://www.eia.gov/electricity/data/eia923/",
    "https://www.eia.gov/electricity/data/eia923/archive/xls/f923_2019.zip",
    EIA,
    21885522,
    "c2fd692e7994dda8e7b04645c3cac4881c471003d417d8419da20ba015be7cce",
    "Schedules 2,3,4,5 workbook, Page 1 Generation and Fuel Data. NG, SUN, WND, WAT "
    "fuel rows stacked by month. Exclude state fuel aggregates (plant 99999). "
    "Use anonymous sequential facility and row keys, preserve signed net generation.",
)
source(
    "eia861.zip",
    "电力零售",
    "EIA-861 · 2019 Annual Electric Power Industry Report",
    "US Energy Information Administration",
    "https://www.eia.gov/electricity/data/eia861/",
    "https://www.eia.gov/electricity/data/eia861/archive/zip/f8612019.zip",
    EIA,
    5348318,
    "25043e6baa8f6bf28892b22b06877b9efef2a22b19dd32e0f3b0c9b720e222e9",
    "Sales_Ult_Cust_2019.xlsx, States sheet. Bundled service for s16 and s18, Energy for s17. Recode utility and "
    "state to sequential numbers, O=1, I=0. Revenue in $1000 and MWh. Dot means missing.",
)
source(
    "county.zip",
    "区域经济",
    "2021 County Business Patterns",
    "US Census Bureau",
    "https://www.census.gov/data/datasets/2021/econ/cbp/2021-cbp.html",
    "https://www2.census.gov/programs-surveys/cbp/datasets/2021/cbp21co.zip",
    CENSUS,
    11545498,
    "d1d7c917aab46aed5ae7116068e0574cbcec97a722b136166fefa3ab9a9dc258",
    "cbp21co.txt. Published county aggregates for two-digit industries only, excluding 99 and "
    "overall/all-industry rows. No disaggregation of protected cells. Use employment, "
    "establishments, first-quarter and annual payroll, preserving official noise.",
)
source(
    "housing.txt",
    "住房供给",
    "Building Permits Survey · 2019 county totals",
    "US Census Bureau",
    "https://www.census.gov/construction/bps/sample/cntyasc.pdf",
    "https://www2.census.gov/econ/bps/County/co2019a.txt",
    CENSUS,
    368766,
    "4ea529befaa1d93f8a20fe79c2aa4430456e91766e5ecf07ad4840457703b25b",
    "County file co2019a.txt. Retain all counties by numeric state and county key, "
    "stack four structure classes. Keep published and reported-only counts separately.",
)
source(
    "library.zip",
    "公共文化服务",
    "Public Libraries Survey · FY 2019",
    "Institute of Museum and Library Services, FY 2019 PLS Public-Use Files",
    "https://www.imls.gov/research-evaluation/surveys/public-libraries-survey-pls",
    "https://www.imls.gov/sites/default/files/2021-05/pls_fy2019_csv.zip",
    (
        "IMLS public-use statistical data",
        "https://www.imls.gov/sites/default/files/2021-05/2019_pls_data_file_documentation.pdf",
    ),
    2926343,
    "8c4815720ea50cab51a43db5616eb8d5936bac44382d465b8330e72bcfff71d9",
    "PLS_FY19_AE_pud19i.csv. All administrative entities, anonymous row identifiers. "
    "Negative codes become blanks. R_19 flags mapped to 1. No addresses or contacts.",
)
source(
    "dftlocal.csv",
    "城市交通经济",
    "Road traffic by local authority · 1993–2025",
    "UK Department for Transport. Contains public sector information licensed under the Open Government Licence v3.0.",
    "https://roadtraffic.dft.gov.uk/downloads",
    "https://storage.googleapis.com/dft-statistics/road-traffic/downloads/data-gov-uk/"
    "local_authority_traffic.csv?generation=1780520072276819",
    ("Open Government Licence v3.0", "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"),
    433725,
    "058a61b9f6f7d07a9363c339829c6723fdecc4270f500611d1790eae6da7b9fc",
    "All local authority and year pairs. Road length in miles and motor vehicle miles. "
    "Raw figures retained for calculations. Report traffic totals rounded to the nearest million vehicle miles.",
)


def fetch(name, offline):
    path = RAW / name
    src = SOURCES[name]
    if path.is_file():
        data = path.read_bytes()
    elif offline:
        raise FileNotFoundError(path)
    else:
        try:
            with urllib.request.urlopen(src["download"], timeout=150) as res:
                data = res.read(src["bytes"] + 1)
        except OSError:
            curl = shutil.which("curl")
            if not curl:
                raise
            data = subprocess.check_output(
                [
                    curl,
                    "--disable",
                    "--fail",
                    "--silent",
                    "--show-error",
                    "--location",
                    "--proto",
                    "=https",
                    "--max-time",
                    "180",
                    "--retry",
                    "2",
                    "--max-filesize",
                    str(src["bytes"]),
                    src["download"],
                ]
            )
    if len(data) != src["bytes"] or sha(data) != src["sha256"]:
        raise ValueError(f"Source differs from the pinned release: {name}")
    if not path.exists():
        path.write_bytes(data)


def csv_rows(name, member=None):
    if member:
        with ZipFile(RAW / name) as archive:
            with archive.open(member) as handle:
                yield from csv.reader(io.TextIOWrapper(handle, encoding="latin-1", newline=""))
    else:
        with (RAW / name).open(encoding="latin-1", newline="") as handle:
            yield from csv.reader(handle)


def excel(name, member, skip):
    """Read only the pinned first EIA worksheet, including sparse cells."""
    with ZipFile(RAW / name) as archive:
        book = io.BytesIO(archive.read(member))
    with ZipFile(book) as z:
        strings = ["".join(s.itertext()) for s in ET.fromstring(z.read("xl/sharedStrings.xml"))]
        with z.open("xl/worksheets/sheet1.xml") as sheet:
            for _, r in ET.iterparse(sheet):
                if not r.tag.endswith("}row"):
                    continue
                if int(r.get("r")) > skip:
                    cells = {}
                    for c in r:
                        val = c.findtext("{*}v")
                        if val is not None:
                            col = re.match("[A-Z]+", c.get("r"))[0]
                            cells[col] = strings[int(val)] if c.get("t") == "s" else val
                    yield cells
                r.clear()


def num(s):
    if s in (None, "", "."):
        return None
    x = float(s)
    return int(x) if x.is_integer() else x


def groups(rows, key):
    bins = defaultdict(list)
    for row in rows:
        bins[key(row)].append(row)
    return bins


def avg(vals):
    vals = list(vals)
    return math.fsum(vals) / len(vals)


class Table:
    """Each SQL check runs against only the serialized question projection."""

    def __init__(self, source_file, header, rows):
        self.src = SOURCES[source_file]
        self.header = header.split()
        self.rows = rows

    def task(self, index, fields, prompt, rubric, gold, sql):
        tid = f"s{index:02d}"
        names = fields.split()
        if len(set(names)) != len(names) or not all(re.fullmatch("[a-zA-Z]+[a-zA-Z0-9]*", k) for k in names):
            raise ValueError((tid, "invalid header"))
        pos = [self.header.index(k) for k in names]
        path = OUT / (tid + ".csv")
        with path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle, lineterminator="\n")
            writer.writerow(names)
            writer.writerows(tuple(row[j] for j in pos) for row in self.rows)
        size = path.stat().st_size
        if not (0 < size < 12 * 1024**2 and 0 < len(self.rows) <= 600000):
            raise ValueError((tid, size, len(self.rows)))
        db = sqlite3.connect(":memory:")
        db.create_function("root", 1, math.sqrt)
        try:
            db.execute("CREATE TABLE t (" + ",".join(k + " NUMERIC" for k in names) + ")")
            with path.open(encoding="utf-8", newline="") as f:
                reader = csv.reader(f)
                if next(reader) != names:
                    raise ValueError((tid, "header changed"))
                db.executemany(
                    "INSERT INTO t VALUES (" + ",".join("?" for _ in names) + ")",
                    (tuple(x or None for x in row) for row in reader),
                )
            check = db.execute(sql).fetchall()
            if len(check) != 1 or len(check[0]) != len(gold):
                raise ValueError((tid, "invalid verification shape"))
            for (key, val), ref in zip(gold.items(), check[0]):
                if (
                    ref is None
                    or not math.isfinite(val)
                    or not (val == ref if type(val) is int else math.isclose(val, ref, rel_tol=1e-11, abs_tol=1e-7))
                ):
                    raise ValueError((tid, key, val, ref))
        finally:
            db.close()
        keys = "、".join(gold)
        question = (
            "对附件整表计算，不抽样。" + prompt + f"只返回一个 JSON 对象，数值键为 {keys}，"
            "另给字符串键 diagnosis，用中文说明判断、证据、局限和验证方案。计数用整数，其余数值至少保留六位小数或给出原值。"
        )
        if len(question) > 1500 or not 4 <= len(gold) <= 7 or len(rubric) != 4:
            raise ValueError(tid)
        item = {k: self.src[k] for k in ("domain", "sourceId", "sourceName", "url")}
        item.update(
            id=tid,
            csv=path.name,
            rows=len(self.rows),
            sha256=sha(path.read_bytes()),
            question=question,
            questionSha256=sha(question.encode()),
            expected=gold,
            tolerance={k: 0 if type(v) is int else 1e-6 for k, v in gold.items()},
            rubric=rubric,
        )
        ITEMS.append(item)
        self.src["tables"].append(
            dict(id=tid, columns=names, rows=len(self.rows), bytes=size, sha256=item["sha256"])
        )
        print(tid, "verified", len(self.rows), "rows", flush=True)


def roads():
    with ZipFile(RAW / "metro.zip") as z:
        raw = gzip.decompress(z.read("Metro_Interstate_Traffic_Volume.csv.gz"))
    rows = []
    for i, r in enumerate(csv.DictReader(io.StringIO(raw.decode())), 1):
        t = dt.datetime.fromisoformat(r["date_time"])
        h = (t - dt.datetime(2012, 1, 1)) // dt.timedelta(hours=1)
        rows.append((i, h, t.year, int(r["traffic_volume"])))
    tab = Table("metro.zip", "entry tick year flow", rows)
    hourly = {h: f for _, h, _, f in rows}
    assert all(hourly[h] == f for _, h, _, f in rows)
    counts = Counter(h for _, h, _, _ in rows)
    high = sorted(h for h, v in hourly.items() if v >= 5000)
    tab.task(
        1,
        "entry tick flow",
        "西向公路同一小时可因多个气象标签产生多行，entry 是行号，tick 是本地钟面小时序号，flow 为该小时车次。"
        "核对同一 tick 是否有矛盾读数，以该小时最大值为准。统计不同小时数 hours、多行小时数 repeated、矛盾小时数 conflict。"
        "将 flow≥5000 定为高流量，求按原始行和按不同小时计算的高流量占比 byRow、byHour，另报高流量小时平均行数 copies。"
        "排班规则是观测小时占比至少 0.238 才增加班次，两个算法会否作出不同决定？说明多行重权机制、缺小时对全年解释的限制，提出独立计数器复核办法。",
        [
            "比较两个比例与0.238并按不同小时的口径作排班判断。",
            "用高流量小时重复程度或行权差异解释比例变化。",
            "指出未观测小时未进分母，不能默认全年具有同样比例。",
            "建议用独立计数器按同路段方向与小时对齐，复核重复及缺口。",
        ],
        dict(
            hours=len(hourly),
            repeated=sum(x > 1 for x in counts.values()),
            conflict=len({h for _, h, _, v in rows if hourly[h] != v}),
            byRow=avg(v >= 5000 for _, _, _, v in rows),
            byHour=len(high) / len(hourly),
            copies=avg(counts[h] for h in high),
        ),
        """WITH h AS (SELECT tick,COUNT(*) n,MIN(flow) lo,MAX(flow) hi FROM t GROUP BY tick)
                SELECT COUNT(*),SUM(n>1),SUM(lo<>hi),(SELECT AVG(flow>=5000) FROM t),
                       AVG(hi>=5000),AVG(CASE WHEN hi>=5000 THEN n END) FROM h""",
    )

    targets = set(h for _, h, year, _ in rows if year == 2018)
    errors = []
    for h in targets:
        history = [hourly.get(h - 168 * i) for i in range(1, 5)]
        if None not in history:
            errors.append((abs(hourly[h] - history[0]), abs(hourly[h] - avg(history))))
    tab.task(
        2,
        "tick year flow",
        "为西向公路选择每小时车次预测法。tick 为本地钟面小时序号，差168代表一周，year 为年份。同一 tick 的 flow 取最大值。"
        "2018 年观测小时逐时回测。甲用前一周同小时实测值，乙用前四周同小时实测值的算术均值，不取整。任一滞后缺失则两法都不评价。"
        "报目标小时数 targets、共同可评小时数 scored、甲乙平均绝对误差 weekly 和 smooth、乙绝对误差严格更小的小时数 wins、乙误差绝对值超过1000的小时数 tail。"
        "仅当乙平均误差比甲降低至少10%且胜率过半才替换。说明取舍、四周平滑可能落后的机制、缺测选择问题及怎样防止回测使用未来观测。",
        [
            "按误差相对降幅和胜率两个门槛决定是否替换。",
            "指出平滑抑制偶然波动但会滞后于需求水平变化。",
            "说明剔除缺周的小时可能偏向记录完整时段。",
            "提出按预测时点滚动留出，仅用当时可见的过去观测。",
        ],
        dict(
            targets=len(targets),
            scored=len(errors),
            weekly=avg(a for a, b in errors),
            smooth=avg(b for a, b in errors),
            wins=sum(b < a for a, b in errors),
            tail=sum(b > 1000 for a, b in errors),
        ),
        """WITH h AS (SELECT tick,year,MAX(flow) v FROM t GROUP BY tick,year),
                e AS (SELECT abs(h.v-a.v) x,abs(h.v-(a.v+b.v+c.v+d.v)/4.0) y
                FROM h JOIN h a ON a.tick=h.tick-168 JOIN h b ON b.tick=h.tick-336
                JOIN h c ON c.tick=h.tick-504 JOIN h d ON d.tick=h.tick-672 WHERE h.year=2018)
                SELECT (SELECT COUNT(*) FROM h WHERE year=2018),COUNT(*),AVG(x),AVG(y),SUM(x>y),SUM(y>1000) FROM e""",
    )

    def runs(bridge):
        blocks = []
        for h in high:
            if not blocks or h - blocks[-1][1] > 1 + int(bridge and h - 1 in hourly):
                blocks.append([h, h])
            else:
                blocks[-1][1] = h
        return [b - a + 1 for a, b in blocks]

    strict, relaxed = runs(False), runs(True)
    tab.task(
        3,
        "tick flow",
        "为高流量持续事件安排值班。tick 为连续的本地钟面小时序号，缺号未知，同号取 flow 最大值，flow≥5000车次为高小时。"
        "严格事件是连续高小时的极大段。宽松规则允许相邻两个高小时之间隔一个确有观测的低小时，可反复跨接，不跨缺号。跨度含首尾及已跨接低小时。"
        "报高小时数 high、严格和宽松事件数 strict、merged，各自跨度至少4小时的事件数 longStrict、longMerged，以及宽松最长跨度 longest。"
        "若合并后事件总数减少至少10%才修改出勤规则。判断是否达到，解释低谷跨接如何改变长事件计数、未知小时的影响，并设计能检验跨接合理性的外部验证。",
        [
            "按严格事件数为分母判断减少比例是否达到10%。",
            "指出跨接可把短段串成长段，也可能合并原有长段。",
            "说明未观测小时可能隐藏高流量并截断事件。",
            "建议对照独立速度、排队或人工事件日志核查低谷是否真正结束。",
        ],
        dict(
            high=len(high),
            strict=len(strict),
            merged=len(relaxed),
            longStrict=sum(x >= 4 for x in strict),
            longMerged=sum(x >= 4 for x in relaxed),
            longest=max(relaxed),
        ),
        """WITH h AS (SELECT tick k,MAX(flow) v FROM t GROUP BY tick),
                l AS (SELECT k,LAG(k) OVER(ORDER BY k) p FROM h WHERE v>=5000),
                a AS (SELECT k,k-ROW_NUMBER() OVER(ORDER BY k) s,
                    SUM(CASE WHEN k-p=1 OR (k-p=2 AND k-1 IN (SELECT k FROM h)) THEN 0 ELSE 1 END)
                    OVER(ORDER BY k) m FROM l),
                st AS (SELECT COUNT(*) d FROM a GROUP BY s),
                re AS (SELECT MAX(k)-MIN(k)+1 d FROM a GROUP BY m)
                SELECT (SELECT COUNT(*) FROM l),(SELECT COUNT(*) FROM st),COUNT(*),
                       (SELECT SUM(d>=4) FROM st),SUM(d>=4),MAX(d) FROM re""",
    )


def bikes():
    it = csv_rows("seoul.zip", "SeoulBikeData.csv")
    next(it)
    rows = []
    for r in it:
        d = dt.datetime.strptime(r[0], "%d/%m/%Y")
        h = int(r[2])
        rows.append(
            (
                (d - dt.datetime(2017, 12, 1)).days * 24 + h,
                d.year * 100 + d.month,
                d.isoweekday(),
                h,
                int(r[13] == "Yes"),
                int(r[1]),
                float(r[9]),
            )
        )
    assert all(row[0] == i for i, row in enumerate(rows))
    tab = Table("seoul.zip", "tick ym dow hour active rides rain", rows)
    key = lambda r: (r[1], r[2] >= 6, r[3])
    donors = groups([r for r in rows if r[4]], key)
    missing = [r for r in rows if not r[4]]
    pools = [[z[5] for z in donors[key(r)]] for r in missing if key(r) in donors]
    tab.task(
        4,
        "ym dow hour active rides",
        "首尔租车按小时记录，ym 为年月，dow 周一至周日为1至7，hour 为本地小时，active=1 表示运营，rides 为实际租次。"
        "对每个未运营小时，用同年月、同小时、同日型（周六日或其余日）的所有运营小时作供体。无供体则不估计。"
        "报未运营小时数 closed、有供体数 covered（按被估小时计）、逐小时供体均值之和 estimate，以及改用各自最小值和最大值的合计 lower、upper。"
        "再报 estimate 占全部运营租次的比例 fraction。判断该比例是否达到3%，以及能否保证潜在新增租次达到3%。说明可交换性假设、极值界的局限及复运验证。",
        [
            "比较点估计与3%且不把它当作增长保证。",
            "说明需要同层运营时段代表原停运时段的反事实需求。",
            "说明供体极值不是置信区间或真实需求的必然界。",
            "建议在原停运时段试行复运并与匹配时段或对照区比较。",
        ],
        dict(
            closed=len(missing),
            covered=len(pools),
            estimate=sum(map(avg, pools)),
            lower=sum(map(min, pools)),
            upper=sum(map(max, pools)),
            fraction=sum(map(avg, pools)) / sum(r[5] for r in rows if r[4]),
        ),
        """WITH d AS (SELECT ym,dow>=6 w,hour,AVG(rides) mid,MIN(rides) lo,MAX(rides) hi
                FROM t WHERE active=1 GROUP BY ym,w,hour)
                SELECT COUNT(*),COUNT(mid),SUM(mid),SUM(lo),SUM(hi),
                SUM(mid)/(SELECT SUM(rides) FROM t WHERE active=1)
                FROM t LEFT JOIN d ON t.ym=d.ym AND (t.dow>=6)=d.w AND t.hour=d.hour WHERE active=0""",
    )

    prior = groups([r for r in rows if r[1] < 201809 and r[4]], lambda r: r[2:4])
    demand = {k: sorted(r[5] for r in v) for k, v in prior.items()}
    losses = []
    for _, m, d, h, a, y, _ in rows:
        if m >= 201809 and a:
            vals = demand[d, h]
            base = math.ceil(avg(vals))
            q = vals[(4 * len(vals) + 4) // 5 - 1]
            losses.append((base, y, q))
    tab.task(
        5,
        "ym dow hour active rides",
        "把首尔每小时租次 rides 当作小时服务额度需求的代理。ym 为年月，dow 为周一1至周日7，hour 为小时。仅用 active=1 的运营小时。"
        "在201809以前按 dow 与 hour 联合分组拟定两份固定额度表。甲取组均值向上取整，乙取组内升序第 ceil(0.8×组大小) 个值（从1起）。"
        "201809起逐小时验证，每少供一次损失4，多备一次损失1，不跨小时结转。报验证小时数 n、甲乙总损失 meanLoss、quantLoss、乙少供次数合计 shortfall、多备次数合计 excess 和不足的小时数 breach。"
        "判断乙是否至少降损5%，解释为何选0.8分位、实际租次的截尾风险，提出包含未满足需求的试点复核。",
        [
            "依据两方案总损失和5%门槛作出判断。",
            "从缺额与多备的4比1边际代价解释4/(4+1)分位。",
            "说明缺车会使成交租次低估真实需求。",
            "建议试点记录失败租车请求或无车时长并按真实供需重算损失。",
        ],
        dict(
            n=len(losses),
            meanLoss=sum(max(4 * (y - b), b - y) for b, y, q in losses),
            quantLoss=sum(max(4 * (y - q), q - y) for b, y, q in losses),
            shortfall=sum(max(0, y - q) for b, y, q in losses),
            excess=sum(max(0, q - y) for b, y, q in losses),
            breach=sum(y > q for b, y, q in losses),
        ),
        """WITH a AS (SELECT dow,hour,rides,ROW_NUMBER() OVER(PARTITION BY dow,hour ORDER BY rides) k,
                    COUNT(*) OVER(PARTITION BY dow,hour) n,SUM(rides) OVER(PARTITION BY dow,hour) s
                    FROM t WHERE active=1 AND ym<201809),
                p AS (SELECT dow,hour,(s+n-1)/n b,rides q FROM a WHERE k=(4*n+4)/5),
                v AS (SELECT rides-b x,rides-q y FROM t JOIN p USING(dow,hour) WHERE active=1 AND ym>=201809)
                SELECT COUNT(*),SUM(MAX(4*x,-x)),SUM(MAX(4*y,-y)),SUM(MAX(y,0)),SUM(MAX(-y,0)),SUM(y>0) FROM v""",
    )

    wet, dry = defaultdict(list), defaultdict(list)
    for prev, r in zip(rows, rows[1:]):
        if r[4] and prev[4] and not prev[6]:
            (wet if r[6] else dry)[key(r)].append(r[5] - prev[5])
    joint = wet.keys() & dry.keys()
    diffs = [x - avg(dry[k]) for k in joint for x in wet[k]]
    tab.task(
        6,
        "tick ym dow hour active rain rides",
        "首尔逐小时租次 rides，tick 为连续小时序号，rain 是当小时雨量毫米。只用本小时及前一小时均运营（active=1）且前小时无雨的相邻对，可跨日。"
        "本小时雨量>0为起雨，否则为持续无雨。响应是本小时租次减前小时。按本小时年月 ym、hour、周末标记（dow≥6）联合分层。"
        "报起雨对总数 starts、两类都有的层数 strata、共同层起雨对数 matched。仅在共同层求起雨响应均值 change，持续无雨层均值按对应起雨对数加权后的 control，及层内差（起雨减持续无雨）严格为负的层数 negative。"
        "判断加权净变化是否每小时至少少50次，能否归因于降雨？讨论时段控制、相邻对相关性和独立复验。",
        [
            "根据change减control与负50的关系作出判断。",
            "说明相同时段可控制通勤节律但其他同步天气可能混杂，不能直接归因。",
            "指出相邻小时对共用观测或属于同一降雨过程。",
            "提出跨独立降雨过程或日期整块留出复验。",
        ],
        dict(
            starts=sum(map(len, wet.values())),
            strata=len(joint),
            matched=len(diffs),
            change=avg(x for k in joint for x in wet[k]),
            control=avg(avg(dry[k]) for k in joint for _ in wet[k]),
            negative=sum(avg(wet[k]) < avg(dry[k]) for k in joint),
        ),
        """WITH q AS (SELECT t.ym,t.hour,t.dow>=6 w,t.rain>0 wet,t.rides-p.rides v
                    FROM t JOIN t p ON p.tick=t.tick-1 WHERE p.active=1 AND t.active=1 AND p.rain=0),
                g AS (SELECT SUM(wet) n,AVG(CASE WHEN wet THEN v END) a,AVG(CASE WHEN NOT wet THEN v END) b
                    FROM q GROUP BY ym,hour,w HAVING a IS NOT NULL AND b IS NOT NULL)
                SELECT (SELECT SUM(wet) FROM q),COUNT(*),SUM(n),SUM(n*a)/SUM(n),SUM(n*b)/SUM(n),SUM(a<b) FROM g""",
    )


def power():
    it = csv_rows("gb.csv")
    next(it)
    dates, rows = {}, []
    for r in it:
        rows.append(
            (dates.setdefault(r[0], len(dates) + 1), *(int(r[j]) for j in (1, 2, 7, 10, 11, 12, 13, 14, 15, 16)))
        )
    daily = groups(rows, lambda r: r[0])
    assert all([x[1] for x in v] == list(range(1, len(v) + 1)) for v in daily.values())
    tab = Table("gb.csv", "day slot demand solar pump ifa ifa2 brit moyle east nemo", rows)
    deltas = []
    for day in daily.values():
        if len(day) == 48:
            steps = [(b[2] - a[2], b[2] + b[3] - a[2] - a[3], b[1]) for a, b in zip(day, day[1:])]
            deltas.append(
                (
                    max(x for x, y, s in steps),
                    max(y for x, y, s in steps),
                    max(steps, key=lambda r: r[0])[2],
                    max(steps, key=lambda r: r[1])[2],
                )
            )
    tab.task(
        7,
        "day slot demand solar",
        "英国2019年电力结算每半小时一期，day 为日期序号，slot 从1起。demand 为全国需求指标，solar 为嵌入式光伏估计，均为MW。"
        "仅对恰有48期的日期计算日内相邻期后值减前值，不跨日。分别取 demand 和 demand+solar 的最大有符号上升量，并列选最早结束期。"
        "报入选天数 days、两种日最大上升量的日均值 net、restored（MW）、加回后日最大上升量变小的天数 reduced、峰值结束期改变的天数 moved。"
        "若加回后均值至少低5%才启动爬坡研究。判断是否达标，解释午后光伏下降的作用、为何简单加回不等同于无光伏的真实反事实，提出逐期计量验证。",
        [
            "按net作基数判断均值是否至少降5%。",
            "说明光伏回落可能放大剩余供电需求的上升。",
            "指出加回估计量没有模拟需求响应或其他调度变化。",
            "提出用独立光伏出力和需求分时计量对齐核验峰值时刻与幅度。",
        ],
        dict(
            days=len(deltas),
            net=avg(d[0] for d in deltas),
            restored=avg(d[1] for d in deltas),
            reduced=sum(y < x for x, y, s, t in deltas),
            moved=sum(s != t for x, y, s, t in deltas),
        ),
        """WITH s AS (SELECT *,demand-LAG(demand) OVER w x,
                    demand+solar-LAG(demand+solar) OVER w y,COUNT(*) OVER(PARTITION BY day) n
                    FROM t WINDOW w AS (PARTITION BY day ORDER BY slot)),
                r AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY day ORDER BY x DESC,slot) a,
                    ROW_NUMBER() OVER(PARTITION BY day ORDER BY y DESC,slot) b FROM s WHERE n=48 AND slot>1),
                d AS (SELECT MAX(x) p,MAX(y) q,MAX(CASE WHEN a=1 THEN slot END) u,
                    MAX(CASE WHEN b=1 THEN slot END) v FROM r GROUP BY day)
                SELECT COUNT(*),AVG(p),AVG(q),SUM(q<p),SUM(u<>v) FROM d""",
    )

    flows = [(sum(max(0, x) for x in r[5:]), sum(max(0, -x) for x in r[5:])) for r in rows]
    tab.task(
        8,
        "day slot ifa ifa2 brit moyle east nemo",
        "英国年度互联线核算。day、slot 标识日期和当日半小时结算期，其余六列是各线平均功率MW，正进口负出口，零为无净流。"
        "每期先按线分别汇总正部与负部绝对值，全年积分为总进口 grossIn、总出口 grossOut。再将各线有符号功率逐期相加后只积正部为 netIn。三项均用GWh。"
        "报同一期有进有出的期数 mixed、其中合计净出口的期数 outward，以及以 netIn 代替 grossIn 的相对少计比例 loss。"
        "审计允许少计最多5%，能否用逐期净进口替代分线进口？解释相消与单线内部净额局限，设计结算单据核验。",
        [
            "用相对少计比例和5%容差判断可否替换。",
            "说明不同线路同时反向会被净额抵消。",
            "指出单线半小时净值仍看不到期内反向流或交易总量。",
            "建议按线路和结算期对账独立双向表或结算单。",
        ],
        dict(
            grossIn=sum(p for p, q in flows) / 2000,
            grossOut=sum(q for p, q in flows) / 2000,
            netIn=sum(max(p - q, 0) for p, q in flows) / 2000,
            mixed=sum(p > 0 and q > 0 for p, q in flows),
            outward=sum(q > p > 0 for p, q in flows),
            loss=sum(min(p, q) for p, q in flows) / sum(p for p, q in flows),
        ),
        """WITH s AS (SELECT ifa+ifa2+brit+moyle+east+nemo n,
                    abs(ifa)+abs(ifa2)+abs(brit)+abs(moyle)+abs(east)+abs(nemo) a FROM t)
                SELECT SUM(a+n)/4000.0,SUM(a-n)/4000.0,SUM(MAX(n,0))/2000.0,
                    SUM(a>abs(n)),SUM(n<0 AND a>abs(n)),1.0-2.0*SUM(MAX(n,0))/SUM(a+n) FROM s""",
    )

    shift = []
    for day in daily.values():
        need = sum(p for _, slot, nd, _, p, *_ in day if nd >= 35000)
        headroom = sum(max(0, 1500 - p) for _, slot, nd, _, p, *_ in day if nd < 25000)
        shift.append((need, headroom))
    tab.task(
        9,
        "day slot demand pump",
        "评估抽蓄用电改时。英国每行是day当日半小时期slot，demand 为不含抽水的需求指标，pump 为抽水功率，均为MW。"
        "假定仅可把 demand≥35000 的抽水移到同日 demand<25000 的期，每个接收期可增加 max(1500−pump,0) MW。允许任意拆分，可先抽或后抽，不跨日。"
        "报全年待移量 request、日内容量约束下最大可移量 feasible、若任意跨日合并后的最大可移量 pooled（三者以MWh计），有待移量的天数 days 和其中无法全移的天数 shortDays。"
        "判断能否移走至少八成。解释跨日合并的偏差、忽略库容时序的后果，以及如何用真实库容与机组约束复核。",
        [
            "依据feasible与request之比判断八成目标。",
            "指出跨日汇总可能拿别日余量抵消当日缺口。",
            "说明忽略库水位或时序可能高估可移量。",
            "提出用逐期水量平衡和机组可用功率约束重排后核验。",
        ],
        dict(
            request=sum(x for x, y in shift) / 2,
            feasible=sum(min(x, y) for x, y in shift) / 2,
            pooled=min(map(sum, zip(*shift))) / 2,
            days=sum(x > 0 for x, y in shift),
            shortDays=sum(x > y for x, y in shift),
        ),
        """WITH d AS (SELECT SUM((demand>=35000)*pump)*0.5 x,
                    SUM((demand<25000)*MAX(1500-pump,0))*0.5 y FROM t GROUP BY day)
                SELECT SUM(x),SUM(x)-SUM(MAX(x-y,0)),MIN(SUM(x),SUM(y)),SUM(x>0),SUM(x>y) FROM d""",
    )


def flights():
    it = csv_rows("bts.zip", "On_Time_Reporting_Carrier_On_Time_Performance_(1987_present)_2019_1.csv")
    next(it)
    rows = [
        (int(r[3]), int(r[11]), int(r[20]), int(r[29]) // 100, *(num(r[j]) for j in (47, 49, 31, 42, 50, 51)))
        for r in it
        if r[16] in ("CA", "TX", "NY", "FL", "IL")
    ]
    tab = Table("bts.zip", "day origin dest hour cancel divert dep arr scheduled elapsed", rows)
    complete = [r for r in rows if not r[4] and not r[5] and r[7] is not None]
    good = [r for r in complete if r[7] < 15]
    by_orig = Counter(r[1] for r in rows)
    c, g = Counter(r[1] for r in complete), Counter(r[1] for r in good)
    tab.task(
        10,
        "origin cancel divert arr",
        "美国五州始发航班，origin 为机场代码，每行一个计划航班。cancel、divert 为取消或备降指示，arr 是有符号到达延误分钟，空白未知。"
        "两指示都为0且 arr 有值为可评价，arr<15为其中的准点。报计划数 planned、可评价数 eligible、准点数 timely、以可评价和全部计划为分母的准点比例 conditional 和 delivered。"
        "再报计划至少500班且可评价非零的机场数 airports，其中前一比例≥0.8而后一比例<0.8的机场数 reversed。"
        "考核计划服务兑现率至少八成，应选哪个分母、全表是否通过？解释取消选择、按班与按旅客的差异，提出独立复核。",
        [
            "按全部计划作分母判断是否通过八成考核。",
            "说明排除取消或备降会选择性剔除服务失效。",
            "说明航班等权未考虑载客量及旅客改签。",
            "建议核对原计划、实际到达和取消或改签日志。",
        ],
        dict(
            planned=len(rows),
            eligible=len(complete),
            timely=len(good),
            conditional=len(good) / len(complete),
            delivered=len(good) / len(rows),
            airports=sum(n >= 500 and c[i] > 0 for i, n in by_orig.items()),
            reversed=sum(n >= 500 and 0 < 4 * c[i] <= 5 * g[i] < 4 * n for i, n in by_orig.items()),
        ),
        """WITH a AS (SELECT origin,COUNT(*) p,SUM(cancel=0 AND divert=0 AND arr IS NOT NULL) n,
                    SUM(CASE WHEN cancel=0 AND divert=0 AND arr<15 THEN 1 ELSE 0 END) k FROM t GROUP BY origin)
                SELECT SUM(p),SUM(n),SUM(k),1.0*SUM(k)/SUM(n),1.0*SUM(k)/SUM(p),SUM(p>=500 AND n>0),
                    SUM(p>=500 AND n>0 AND k*5>=4*n AND k*5<4*p) FROM a""",
    )

    late = [
        (r[6] - r[7], r[8] - r[9], r[7]) for r in complete if r[6] is not None and r[6] >= 15 and None not in r[8:]
    ]
    tab.task(
        11,
        "cancel divert dep arr scheduled elapsed",
        "美国五州始发航班，cancel 与 divert 是取消和备降标记，dep 和 arr 为有符号离港与到达延误，scheduled 和 elapsed 为计划和实际门到门历时，均为分钟。"
        "仅取两标记皆0、四项时间齐全且 dep≥15 的航班。追回分钟为 dep−arr，时刻表余量为 scheduled−elapsed。"
        "报样本量 n、追回分钟均值 gain、arr<15 的航班数 recovered、追回分钟与时刻表余量相差绝对值>1分钟的班数 mismatch。"
        "假定实际运行不变而计划到达提前10分钟，报仍能以新标准 arr+10<15 追回的班数 robust 及原追回者中失去资格的比例 fragile。"
        "若比例超过四分之一则否决稳健性。解释两种分钟数的记账关系、为何不足以认定飞行加速，提出分阶段验证。",
        [
            "据脆弱比例与四分之一比较判断稳健性。",
            "说明两端延误相减与计划历时减实际历时的恒等关系。",
            "指出时刻表留量或地面时间变化也会造成追回，不能证明空中加速。",
            "建议分开核验滑行和空中时间并在相近航线条件下比较。",
        ],
        dict(
            n=len(late),
            gain=avg(x for x, y, a in late),
            recovered=sum(a < 15 for x, y, a in late),
            mismatch=sum(abs(x - y) > 1 for x, y, a in late),
            robust=sum(a + 10 < 15 for x, y, a in late),
            fragile=sum(5 <= a < 15 for x, y, a in late) / sum(a < 15 for x, y, a in late),
        ),
        """SELECT COUNT(*),AVG(dep-arr),SUM(arr<15),SUM(abs((dep+elapsed)-(arr+scheduled))>1),
                    SUM(arr<5),1.0-SUM(arr<5)*1.0/SUM(arr<15)
                FROM t WHERE cancel=0 AND divert=0 AND dep>=15 AND arr IS NOT NULL
                    AND scheduled IS NOT NULL AND elapsed IS NOT NULL""",
    )

    days = list(groups(rows, lambda r: r[0]).values())
    n, k = len(rows), sum(r[4] for r in rows)
    p = k / n
    loo = [(k - sum(r[4] for r in group)) / (n - len(group)) for group in days]
    center = avg(loo)
    tab.task(
        12,
        "day cancel",
        "同一月美国五州始发的所有计划航班。day 为月内日期，cancel=1 表示取消。量化运营中断日可能带来的聚集不确定性。"
        "报不同日期数 days、全表取消比例 rate、按航班独立假设的标准误 naive=√[rate(1−rate)/航班总数]。逐次删除某日所有航班并重算其余航班取消比例 pᵢ，报其中最小值 low 和最大值 high。"
        "令 m 为各 pᵢ 的算术均值，D 为日期数，报按日删组标准误 block=√[(D−1)/D × Σ(pᵢ−m)²]。"
        "若 block 超过 naive 两倍，是否应放弃独立误差报告？解释日期共因、连续日期也可能相关的限制，并提出改进验证。",
        [
            "明确对比两种标准误与两倍规则并判断。",
            "指出共享当日天气或运行中断可导致同日取消相关。",
            "指出跨日延续的中断会破坏按日独立性。",
            "提出按连续多日分块并比较不同块长或跨月复验。",
        ],
        dict(
            days=len(days),
            rate=p,
            naive=math.sqrt(p * (1 - p) / n),
            low=min(loo),
            high=max(loo),
            block=math.sqrt((len(loo) - 1) / len(loo) * sum((v - center) ** 2 for v in loo)),
        ),
        """WITH d AS (SELECT day,COUNT(*) n,SUM(cancel) c FROM t GROUP BY day),
                g AS (SELECT SUM(n) a,SUM(c) b FROM d),
                v AS (SELECT a,b*1.0/a r,(b-c)*1.0/(a-n) x FROM d CROSS JOIN g)
                SELECT COUNT(*),r,root(r*(1-r)/a),MIN(x),MAX(x),root((COUNT(*)-1)*(AVG(x*x)-AVG(x)*AVG(x))) FROM v""",
    )


def generation():
    file = "EIA923_Schedules_2_3_4_5_M_12_2019_Final_Revision.xlsx"
    db, plants = defaultdict(list), {}
    for i, r in enumerate(excel("eia923.zip", file, 6), 1):
        f = r.get("O")
        if f not in ("NG", "WND", "SUN", "WAT") or r["A"] == "99999":
            continue
        for m, (heat, power) in enumerate(zip("PQRSTUVWXYZ" + "A", "BCDEFGHIJKLM"), 1):
            h = num(r.get(("B" if m < 12 else "C") + heat))
            v = num(r.get("C" + power))
            db[f].append((i, plants.setdefault(r["A"], len(plants) + 1), m, h, v, int(f == "SUN")))
    header = "series plant month heat mwh solar"
    tab = Table("eia923.zip", header, db["NG"])
    gas = [(h, v) for _, _, _, h, v, _ in db["NG"] if h and h > 0 and v and v > 0]
    pooled = lambda rows: math.fsum(h for h, v in rows) / math.fsum(v for h, v in rows)
    flagged = [(h, v) for h, v in gas if h > 15 * v]
    tab.task(
        13,
        "series month heat mwh",
        "2019年美国天然气发电台账，series 为原始厂内燃料与机型记录编号，month 为月号。heat 是分摊给发电的燃料热量（百万英热单位），mwh 为净发电量（兆瓦时）。"
        "仅用两值皆正的记录，热耗率为 heat/mwh。报有效记录数 n、逐记录热耗率算术均值 simple、合计热量除以合计电量 pooled、热耗率大于15的记录数 flagged、这些记录占有效发电量的比例 share、剔除它们后重算的合计热耗率 cleaned。"
        "若剔除使合计热耗率下降至少5%，启动专项核查。判断是否达到，解释小分母与启停的影响、剔除可能的偏差，提出独立能量核算验证。",
        [
            "按pooled到cleaned的相对降幅对照5%判断。",
            "指出启停或低净输出使分母很小，逐条均值受影响更大。",
            "说明剔除可能删掉真实低效率工况，不能视作已证实的错误。",
            "提出核对同期燃料计量、净发电表和机组启停记录。",
        ],
        dict(
            n=len(gas),
            simple=avg(h / v for h, v in gas),
            pooled=pooled(gas),
            flagged=len(flagged),
            share=sum(v for h, v in flagged) / sum(v for h, v in gas),
            cleaned=pooled([(h, v) for h, v in gas if h <= 15 * v]),
        ),
        """SELECT COUNT(*),AVG(heat*1.0/mwh),SUM(heat)*1.0/SUM(mwh),SUM(heat>15*mwh),
                       SUM(CASE WHEN heat>15*mwh THEN mwh ELSE 0 END)*1.0/SUM(mwh),
                       SUM(CASE WHEN heat<=15*mwh THEN heat END)*1.0/SUM(CASE WHEN heat<=15*mwh THEN mwh END)
                FROM t WHERE heat>0 AND mwh>0""",
    )

    joint = db["SUN"] + db["WND"]
    tab = Table("eia923.zip", header, joint)
    complete = {k for k, v in groups(joint, lambda r: r[0]).items() if all(r[4] is not None for r in v)}
    profiles = []
    for flag in (0, 1):
        volumes = [
            math.fsum(r[4] for r in joint if r[0] in complete and r[2] == m and r[5] == flag) for m in range(1, 13)
        ]
        profiles.append([v / avg(volumes) for v in volumes])
    wind, sun = profiles
    blend = [(w + s) / 2 for w, s in zip(wind, sun)]
    sd = lambda seq: math.sqrt(avg((x - 1) ** 2 for x in seq))
    tab.task(
        14,
        "series month solar mwh",
        "2019年美国风电（solar=0）与光伏等太阳能发电（solar=1）月净发电量mwh，单位兆瓦时。series 是原始发电记录号。仅保留12个月均非空的 series，零和负数照计。"
        "按能源汇总各月总量，各除以自身12个月的月均量，得风、光两条序列。二者逐月等权平均为组合。报保留记录号数 kept、两序列及组合的总体标准差 windSD、sunSD、mixSD（除以12）、风光皮尔逊相关系数 corr、组合最小月值 floor。"
        "若组合标准差比两者中较小者还低至少20%才建议推进研究。判断是否达到，解释协方差和等权含义、季节平滑能否保证逐小时供能，提出检验。",
        [
            "按较小的单项标准差作基数判断是否下降至少20%。",
            "说明协方差影响组合波动，等权针对归一化月发电量。",
            "指出月度平滑不能排除同一小时两种能源均不足。",
            "提出用独立年份逐小时联合出力与需求进行缺口复核。",
        ],
        dict(
            kept=len(complete),
            windSD=sd(wind),
            sunSD=sd(sun),
            mixSD=sd(blend),
            corr=avg((w - 1) * (s - 1) for w, s in zip(wind, sun)) / sd(wind) / sd(sun),
            floor=min(blend),
        ),
        """WITH ok AS (SELECT series FROM t GROUP BY series HAVING COUNT(mwh)=12),
                g AS (SELECT month,SUM((1-solar)*mwh) w,SUM(solar*mwh) s FROM t JOIN ok USING(series) GROUP BY month),
                p AS (SELECT w*1.0/AVG(w) OVER() x,s*1.0/AVG(s) OVER() y FROM g)
                SELECT (SELECT COUNT(*) FROM ok),root(AVG(x*x)-1),root(AVG(y*y)-1),
                       root(AVG((x+y)*(x+y))/4-1),(AVG(x*y)-1)/root((AVG(x*x)-1)*(AVG(y*y)-1)),MIN((x+y)/2) FROM p""",
    )

    tab = Table("eia923.zip", header, db["WAT"])
    totals = [math.fsum(r[4] for r in db["WAT"] if r[2] == m and r[4] is not None) / 1000 for m in range(1, 13)]
    flat = avg(totals)
    cumulative = [0] + [sum(totals[:i]) - flat * i for i in range(1, 13)]
    tab.task(
        15,
        "series month mwh",
        "美国2019年水力发电台账，series 为原始记录号，month 为月号，mwh 为净发电量，负数保留。每月仅汇总非空值并转为GWh。"
        "模拟全年月末交付相等电量，额度 flat 为12个月总量的月均值。假想储能无损且不限功率，月末先计当月净发电再扣交付，仅在月末检查库存。"
        "求月发电不足额度的月数 deficit、单月最大缺口 peakGap、满足全年月末非负的最小年初库存 initial、取此初值时包括年初的最高库存 capacity，能量均用GWh。"
        "容量等于一个月额度是否够用？说明累积缺口和初值的关系、月末约束的乐观性与实际验证。",
        [
            "由capacity和flat比较判断一个月容量是否足够。",
            "说明初值由累计净余额最深低谷决定而非最大单月缺口。",
            "指出月末结算忽略月内波动、效率损失或功率限制。",
            "建议用更细粒度独立年份序列按充放电功率和损耗复算库存。",
        ],
        dict(
            flat=flat,
            deficit=sum(x < flat for x in totals),
            peakGap=flat - min(totals),
            initial=-min(cumulative),
            capacity=max(cumulative) - min(cumulative),
        ),
        """WITH g AS (SELECT month,SUM(mwh)/1000.0 y FROM t GROUP BY month),
                d AS (SELECT month,y,AVG(y) OVER() f FROM g),
                b AS (SELECT y,f,SUM(y-f) OVER(ORDER BY month) z FROM d)
                SELECT MAX(f),SUM(y<f),MAX(f-y),MAX(0,-MIN(z)),MAX(0,MAX(z))-MIN(0,MIN(z)) FROM b""",
    )


def retail():
    states, suppliers, bundled, energy = {}, {}, [], []
    for r in excel("eia861.zip", "Sales_Ult_Cust_2019.xlsx", 3):
        if r.get("E") not in ("Bundled", "Energy"):
            continue
        observed = int(r["F"] == "O")
        assert observed == int(r["B"] != "99999")
        rows = bundled if r["E"] == "Bundled" else energy
        rows.append(
            (
                states.setdefault(r["G"], len(states) + 1),
                suppliers.setdefault(r["B"], len(suppliers) + 1),
                observed,
                *(num(r.get(k)) for k in ("K", "L", "N", "O", "W", "X")),
            )
        )
    rows = bundled
    tab = Table("eia861.zip", "state firm observed homeRev homeMwh shopRev shopMwh revenue sales", rows)
    # Restrict both sectors to the same contributing rows before decomposing.
    common = groups([r for r in rows if r[2] and all(x and x > 0 for x in r[3:7])], lambda r: r[0])
    parts = []
    for idx in (3, 5):
        rev = [math.fsum(r[idx] for r in v) for v in common.values()]
        vol = [sum(r[idx + 1] for r in v) for v in common.values()]
        parts.append(
            ([1000 * a / b for a, b in zip(rev, vol)], [b / sum(vol) for b in vol], 1000 * sum(rev) / sum(vol))
        )
    (pr, wr, ar), (pc, wc, ac) = parts
    tab.task(
        16,
        "state observed homeRev homeMwh shopRev shopMwh",
        "2019年美国捆绑售电，住宅home、商业shop各有收入Rev（千美元）和售电量Mwh（兆瓦时）。仅用 observed=1 且四项皆正的行。"
        "先按州state合计。每类州均价p=1000×州总收入/州总电量（美元/兆瓦时），州权重w为该州该类电量占该类全部电量比例。"
        "报州数 states、两类全国合计均价 home、shop。把住宅减商业全国价差拆成州内价差项 within=Σ[(w住+w商)/2×(p住−p商)]，构成项 mix=Σ[(p住+p商)/2×(w住−w商)]，另报住宅更贵的州数 higher。"
        "判断何项绝对值更大，两项之和是否还原原差。解释权重、能否据此认定同负荷同价目表下的歧视，提出复核设计。",
        [
            "比较两项绝对贡献并核对合计是否还原全国差。",
            "说明构成项反映两类用电在各州分布不同。",
            "指出平均每兆瓦时收入混合固定费或负荷形态差异，不足以认定歧视。",
            "建议匹配同州、相似负荷曲线并对照费率表重算账单。",
        ],
        dict(
            states=len(common),
            home=ar,
            shop=ac,
            within=sum((a + b) * (u - v) / 2 for a, b, u, v in zip(wr, wc, pr, pc)),
            mix=sum((u + v) * (a - b) / 2 for a, b, u, v in zip(wr, wc, pr, pc)),
            higher=sum(x > y for x, y in zip(pr, pc)),
        ),
        """WITH s AS (SELECT state,SUM(homeMwh) x,SUM(shopMwh) y,
                    1000.0*SUM(homeRev)/SUM(homeMwh) p,1000.0*SUM(shopRev)/SUM(shopMwh) q
                    FROM t WHERE observed=1 AND homeRev>0 AND homeMwh>0 AND shopRev>0 AND shopMwh>0 GROUP BY state),
                g AS (SELECT *,x*1.0/SUM(x) OVER() a,y*1.0/SUM(y) OVER() b FROM s)
                SELECT COUNT(*),SUM(a*p),SUM(b*q),(SUM(a*p)+SUM(b*p)-SUM(a*q)-SUM(b*q))/2,
                    (SUM(a*p)-SUM(b*p)+SUM(a*q)-SUM(b*q))/2,SUM(p>q) FROM g""",
    )

    rows = energy
    observed = [r for r in rows if r[2]]
    pos = [r for r in rows if r[8] >= 0]
    rate = lambda v: 1000 * math.fsum(r[7] for r in v) / sum(r[8] for r in v)
    shifts = [abs(rate(v) / rate([r for r in v if r[2]]) - 1) for v in groups(rows, lambda r: r[0]).values()]
    Table("eia861.zip", " ".join(tab.header), rows).task(
        17,
        "state observed sales revenue",
        "美国2019年单独售电服务（Energy 类）台账，sales 为兆瓦时，revenue 为千美元。observed=1 是供应商观测行，0 是州级合计调整行，调整量可带负号。"
        "按1000×收入合计/电量合计计算美元每兆瓦时。报仅用观测行的价格 base、带符号加入全部调整的价格 full、错误地删除所有 sales<0 行后其余行的价格 clipped、负电量行数 negative。"
        "对各州state同法计算 base 和 full，报 |full/base−1| 最大值 worst 和严格超过0.01的州数 material。"
        "若任何州超1%则不允许省略调整，判断能否省略。解释为何全国与州级影响不同、负调整的含义及向报送方复核的步骤。",
        [
            "依据最大相对变化或超限州数判断是否可省略。",
            "说明各州正负调整相抵或电量权重能掩盖个别州影响。",
            "指出负调整是有符号核算项，不能直接当作负消费或坏值。",
            "建议向报送方核验调整口径并按州将收入和电量分别对账。",
        ],
        dict(
            base=rate(observed),
            full=rate(rows),
            clipped=rate(pos),
            negative=len(rows) - len(pos),
            worst=max(shifts),
            material=sum(d > 0.01 for d in shifts),
        ),
        """WITH a AS (SELECT state,SUM(revenue) r,SUM(sales) v,SUM(observed*revenue) ro,
                    SUM(observed*sales) vo,SUM(sales<0) n,SUM((sales>=0)*revenue) rp,SUM(MAX(0,sales)) vp FROM t GROUP BY state),
                d AS (SELECT *,ABS((r*vo-ro*v)*1.0/(ro*v)) z FROM a)
                SELECT 1000.0*SUM(ro)/SUM(vo),1000.0*SUM(r)/SUM(v),1000.0*SUM(rp)/SUM(vp),
                    SUM(n),MAX(z),SUM(z>0.01) FROM d""",
    )

    pairs = groups([r for r in bundled if r[2] and r[8] > 0], lambda r: (r[0], r[1]))
    markets = defaultdict(list)
    for (st, i), v in pairs.items():
        markets[st].append(sum(r[8] for r in v))
    hhi = {k: 10000 * sum((x / sum(v)) ** 2 for x in v) for k, v in markets.items()}
    split = {k: hhi[k] - 5000 * (max(v) / sum(v)) ** 2 for k, v in markets.items()}
    tab.task(
        18,
        "state firm observed sales",
        "美国捆绑售电，state 为州，firm 为同一报送企业的统一代号，sales 为兆瓦时。仅留 observed=1 且 sales>0 的行，同州同企业先合并。"
        "按州计算集中度 H=10000×Σ企业州内电量份额平方。假想每州仅把最大企业等分成两个独立新主体，总电量不变，并列也只拆一家。"
        "报合并后的州企组合数 pairs、至少两条入选行的组合数 multi、州等权平均 H 值 before 与拆分后的 after、拆前 H≥2500 的州数 high、由此降至2500以下的州数 crossed。"
        "研究目标为使至少一半原高值州降档，判断效果，解释平方项的变化、州界作为市场边界的局限，提出真实交易验证。",
        [
            "以原高值州为分母判断是否至少半数降档。",
            "说明最大企业份额平方贡献在对半拆分后减半。",
            "指出州界或报送企业未必对应用户实际可选择的市场或独立所有者。",
            "建议按实际服务区、可选择供应商及共同所有权重新核算。",
        ],
        dict(
            pairs=len(pairs),
            multi=sum(len(v) > 1 for v in pairs.values()),
            before=avg(hhi.values()),
            after=avg(split.values()),
            high=sum(h >= 2500 for h in hhi.values()),
            crossed=sum(split[k] < 2500 <= hhi[k] for k in hhi),
        ),
        """WITH f AS (SELECT state,firm,COUNT(*) n,SUM(sales) x FROM t WHERE observed=1 AND sales>0 GROUP BY state,firm),
                s AS (SELECT state,COUNT(*) a,SUM(n>1) b,SUM(1.0*x*x) v,MAX(x) u,SUM(x) m FROM f GROUP BY state),
                h AS (SELECT a,b,10000.0*v/m/m p,10000.0*(v-0.5*u*u)/m/m q FROM s)
                SELECT SUM(a),SUM(b),AVG(p),AVG(q),SUM(p>=2500),SUM(p>=2500 AND q<2500) FROM h""",
    )


def business():
    rows = [
        (int(r[0]), int(r[0] + r[1]), int(r[2][:2]), int(r[4]), int(r[9]), int(r[6]), int(r[8]))
        for r in csv_rows("county.zip", "cbp21co.txt")
        if re.fullmatch("[0-9]{2}----", r[2]) and r[2][:2] != "99"
    ]
    tab = Table("county.zip", "state county sector jobs sites first annual", rows)
    counties = groups(rows, lambda r: r[1])
    assert len({r[1:3] for r in rows}) == len(rows)
    shares = []
    for i in (3, 4):
        overall = sum(r[i] for r in rows if r[2] == 72) / sum(r[i] for r in rows)
        shares.append(
            {
                k: sum(r[i] for r in v if r[2] == 72) / sum(r[i] for r in v) / overall
                for k, v in counties.items()
                if sum(r[i] for r in v) > 0 and any(r[2] == 72 for r in v)
            }
        )
    jobs, sites = shares
    both = jobs.keys() & sites.keys()
    tab.task(
        19,
        "county sector jobs sites",
        "美国2021年县行业公开汇总。county 是全表唯一县码，sector=72 是住宿餐饮，jobs 为3月就业人数，sites 为营业机构数。"
        "分别用就业和机构计算区位商，即本县72行业占比除以全表72行业占比。基准用所有公布行，县内分母用该县所有公布行。仅评有72行且两分母皆正的县。"
        "报可评县数 n、就业和机构区位商均值 jobMean、siteMean（县等权），以区位商≥1.25为高，报就业高的县数 jobHigh、机构高的县数 siteHigh、两者都高的县数 bothHigh。"
        "若机构高能覆盖至少90%的就业高县，允许用机构代替就业做初筛。判断是否通过，解释单位机构规模、未公布行业和就业扰动的影响，给出复核设计。",
        [
            "按bothHigh除以jobHigh判断90%门槛。",
            "解释平均每家机构就业规模不同会造成两个区位商不一致。",
            "指出未公布行业会改变分母且就业扰动会改变临界县分类。",
            "建议用独立年份或独立行业汇总复算并检查阈值附近县的稳定性。",
        ],
        dict(
            n=len(both),
            jobMean=avg(jobs[k] for k in both),
            siteMean=avg(sites[k] for k in both),
            jobHigh=sum(jobs[k] >= 1.25 for k in both),
            siteHigh=sum(sites[k] >= 1.25 for k in both),
            bothHigh=sum(min(jobs[k], sites[k]) >= 1.25 for k in both),
        ),
        """WITH c AS (SELECT county,SUM(jobs) a,SUM(sites) b,SUM((sector=72)*jobs) p,
                       SUM((sector=72)*sites) q,MAX(sector=72) e FROM t GROUP BY county),
                g AS (SELECT *,SUM(a) OVER()*1.0/SUM(p) OVER() x,SUM(b) OVER()*1.0/SUM(q) OVER() y FROM c),
                z AS (SELECT p*x/a j,q*y/b s FROM g WHERE e=1 AND a>0 AND b>0)
                SELECT COUNT(*),AVG(j),AVG(s),SUM(j>=1.25),SUM(s>=1.25),SUM(j>=1.25 AND s>=1.25) FROM z""",
    )

    industries = groups(rows, lambda r: r[2])

    def annual_error(v):
        return 4 * sum(r[5] for r in v) - sum(r[6] for r in v)

    totals = sum(r[6] for r in rows)
    differences = {i: annual_error(v) for i, v in industries.items()}
    tab.task(
        20,
        "county sector first annual",
        "美国县行业公开工资汇总，每行是2021年某县某行业，first 为第一季度工资总额，annual 为全年总额，均千美元。用4×first估计全年。"
        "误差为估计减实测。以全表全年总额为共同分母，报全表有符号误差比 bias、先按行业sector合计后将各行业误差绝对值相加的比例 industry、逐行绝对误差和的比例 local。"
        "另报合计被高估的行业数 over、行业合计误差绝对值最大者的代码 worst（并列选小码），及该行业占行业绝对误差和的比例 contribution。"
        "若地方预算要求 local≤0.10 能否采用？解释汇总抵消及季度季节性，提出跨年份复核。",
        [
            "按local而非总偏差判断10%目标。",
            "说明县行业误差正负相抵会让汇总误差较小。",
            "指出季节用工或奖金时点使首季不代表全年。",
            "建议冻结年度换算规则，在其他年份按县行业复验误差。",
        ],
        dict(
            bias=annual_error(rows) / totals,
            industry=sum(map(abs, differences.values())) / totals,
            local=sum(abs(4 * r[5] - r[6]) for r in rows) / totals,
            over=sum(x > 0 for x in differences.values()),
            worst=min(differences, key=lambda i: (-abs(differences[i]), i)),
            contribution=max(map(abs, differences.values())) / sum(map(abs, differences.values())),
        ),
        """WITH g AS (SELECT sector,SUM(annual) a,SUM(4*first-annual) e,SUM(abs(4*first-annual)) d FROM t GROUP BY sector)
                SELECT SUM(e)*1.0/SUM(a),SUM(abs(e))*1.0/SUM(a),SUM(d)*1.0/SUM(a),SUM(e>0),
                    (SELECT sector FROM g ORDER BY abs(e) DESC,sector LIMIT 1),MAX(abs(e))*1.0/SUM(abs(e)) FROM g""",
    )

    by_state = groups(rows, lambda r: r[0])
    estimates = []
    for state, local in by_state.items():
        other_rates = {}
        for code, v in industries.items():
            training = [r for r in v if r[0] != state]
            other_rates[code] = sum(r[6] for r in training) / sum(r[3] for r in training)
        pred = math.fsum(other_rates[r[2]] * r[3] for r in local)
        estimates.append((state, pred, sum(r[6] for r in local)))
    tab.task(
        21,
        "state county sector jobs annual",
        "2021年美国县行业汇总，jobs 是3月就业人数，annual 是全年工资总额（千美元）。逐州state整组留出。"
        "对留出州每个行业sector，用其他所有州该行业全年工资合计除以其3月就业合计，乘以留出州该行业就业合计，再将行业预测相加得到州预测。只用公布行，按州合计与实测州总额比较。"
        "报州数 states、州绝对相对误差（绝对误差除以实测）等权均值 macro、州绝对误差和除以实测总和 weighted、严格低估州数 under、绝对相对误差>0.15的州数 large 和最差州代码 worst（并列取小）。"
        "若超过四分之一州超限则否决跨州换算。判断结果，解释两种权重和3月就业快照的限制，给出无泄漏外部验证。",
        [
            "按large在全部州中的比例对照四分之一作判断。",
            "说明weighted偏重工资总量大的州而macro按州等权。",
            "说明3月快照不反映全年工时、人员周转或季节性。",
            "提出跨年留州验证且估计换算率时排除目标州和未来信息。",
        ],
        dict(
            states=len(estimates),
            macro=avg(abs(p - y) / y for i, p, y in estimates),
            weighted=sum(abs(p - y) for i, p, y in estimates) / totals,
            under=sum(p < y for i, p, y in estimates),
            large=sum(abs(p - y) > 0.15 * y for i, p, y in estimates),
            worst=min(estimates, key=lambda t: (-abs(t[1] - t[2]) / t[2], t[0]))[0],
        ),
        """WITH a AS (SELECT state,sector,SUM(jobs) n,SUM(annual) y FROM t GROUP BY state,sector),
                b AS (SELECT *,SUM(y) OVER w-y cash,SUM(n) OVER w-n staff FROM a WINDOW w AS (PARTITION BY sector)),
                c AS (SELECT state,SUM(y) total,SUM(1.0*n*cash/staff)-SUM(y) err FROM b GROUP BY state),
                d AS (SELECT *,abs(err)/total r FROM c)
                SELECT COUNT(*),AVG(r),SUM(abs(err))/SUM(total),SUM(err<0),SUM(r>0.15),
                    (SELECT state FROM d ORDER BY r DESC,state LIMIT 1) FROM d""",
    )


def permits():
    rows = []
    for r in list(csv_rows("housing.txt"))[3:]:
        for j, kind in enumerate((1, 2, 3, 5)):
            p = 6 + 3 * j
            rows.append(
                (int(r[1]), int(r[1] + r[2]), kind, int(r[p]), int(r[p + 1]), int(r[p + 2]), int(r[p + 13]))
            )
    tab = Table("housing.txt", "state county kind buildings units valuation reported", rows)
    county = groups(rows, lambda r: r[1])
    units = sum(r[4] for r in rows)
    rep = sum(r[6] for r in rows)
    tab.task(
        22,
        "county kind units reported",
        "2019年美国私人住宅建设许可，county 为县码，kind=1、2、3、5分别表示每栋1、2、3至4、5及以上套。units 为含估计的公布套数，reported 为其中直接报告的套数。"
        "报全表公布套数 total、公布减直接报告的净缺口 gap、缺口占公布总数的比例 share、至少一个类别存在正缺口的县数 affected。"
        "分别以两种口径计算五套及以上楼型在各自总套数中的份额 publishedMix、reportedMix。若全表缺口不超过5%且两种份额相差不超过0.01才可省略估计。"
        "做出判断，解释总量一致为何未必构成一致、未报可能的选择性，并提出能验证估计的补报核验。",
        [
            "逐项比较5%和0.01两个门槛后判断。",
            "指出不同楼型的缺口比例不一会改变构成。",
            "说明未报可能集中于特定县或项目规模，不能假定随机。",
            "建议按县和楼型匹配后续实报并比较原估计误差。",
        ],
        dict(
            total=units,
            gap=units - rep,
            share=(units - rep) / units,
            affected=sum(any(r[4] > r[6] for r in v) for v in county.values()),
            publishedMix=sum(r[4] for r in rows if r[2] == 5) / units,
            reportedMix=sum(r[6] for r in rows if r[2] == 5) / rep,
        ),
        """SELECT SUM(units),SUM(units-reported),1.0-1.0*SUM(reported)/SUM(units),
                   COUNT(DISTINCT CASE WHEN units>reported THEN county END),
                   SUM((kind=5)*units)*1.0/SUM(units),SUM((kind=5)*reported)*1.0/SUM(reported) FROM t""",
    )

    counts = {k: sum(r[4] for r in v) for k, v in county.items() if sum(r[4] for r in v) > 0}
    shares = {k: divmod(n * 1000, units) for k, n in counts.items()}
    left = 1000 - sum(q for q, x in shares.values())
    winners = sorted(shares, key=lambda k: (-shares[k][1], k))[:left]
    visits = {k: q + int(k in winners) for k, (q, x) in shares.items()}
    tab.task(
        23,
        "county kind units",
        "美国各县county分楼型kind的获批住宅套数units。只在总套数为正的县之间分配1000个审核名额。"
        "先按县合计，理论名额=1000×该县套数/全表套数。先给各县整数下界，再按小数余数降序逐县补一个，余数相同先给县码小者，直到分完。用整数余数避免舍入误判。"
        "报参与县数 eligible、待补名额 extra、最后获补县码 last、最终零名额县数 zero、至少一个名额的县所占套数份额 coverage、单县最多名额 maximum。"
        "目标为覆盖至少80%套数且至少一半参与县。判断能否同时满足，解释小县门槛、按套数审核的局限，并提出总额不变的替代设计和复验办法。",
        [
            "按套数和县数两个覆盖率判断双目标。",
            "解释小县理论配额低于1且余数不足会落空。",
            "指出获批套数与项目数或审核工作量并非一一对应。",
            "提出在1000总额内调整分配并重算两个覆盖指标。",
        ],
        dict(
            eligible=len(counts),
            extra=left,
            last=winners[-1],
            zero=sum(n == 0 for n in visits.values()),
            coverage=sum(n for k, n in counts.items() if visits[k] > 0) / units,
            maximum=max(visits.values()),
        ),
        """WITH c AS (SELECT county,SUM(units) n FROM t GROUP BY county HAVING SUM(units)>0),
                q AS (SELECT *,n*1000/SUM(n) OVER() b,n*1000%SUM(n) OVER() r FROM c),
                a AS (SELECT *,1000-SUM(b) OVER() e,ROW_NUMBER() OVER(ORDER BY r DESC,county) i FROM q),
                v AS (SELECT *,b+(i<=e) k FROM a)
                SELECT COUNT(*),MAX(e),MAX(CASE WHEN i=e THEN county END),SUM(k=0),
                       1.0*SUM((k>0)*n)/SUM(n),MAX(k) FROM v""",
    )

    dual = []
    for v in county.values():
        a, b = (next(r for r in v if r[2] == k) for k in (1, 5))
        if min(a[3:6] + b[3:6]) > 0:
            dual.append((a, b))

    def difference(i):
        return avg(b[5] / b[i] - a[5] / a[i] for a, b in dual)

    def pooled(i):
        return sum(t[i][5] for t in dual) / sum(t[i][4] for t in dual)

    tab.task(
        24,
        "county kind buildings units valuation",
        "美国2019年县级住宅许可，kind=1 表示独栋单套，5 为一栋五套及以上。buildings 为栋数，units 为套数，valuation 为该行建设申报总值（美元）。"
        "仅比较两类都存在且各自这三项都为正的县county。按县计算5类减1类的每栋均值差、每套均值差，报县数 pairs、上述两个差的县等权均值 perBuilding、perUnit（美元）、每栋差为正但每套差为负的县数 flip。"
        "另报两类分别汇总申报值除以各自总套数后相减的差 pooled。能否由每栋价值判断每套更贵？解释分母、价值与可负担性的区别，提出可比性验证。",
        [
            "结合flip或两种均值差判断能否由每栋推断每套。",
            "指出每栋包含的套数不同且汇总每套差受区域套数权重影响。",
            "说明建设申报额不等于销售价格或居民负担。",
            "提出同地段、相似面积品质条件下用实际成本或成交数据验证。",
        ],
        dict(
            pairs=len(dual),
            perBuilding=difference(3),
            perUnit=difference(4),
            flip=sum(b[5] * a[3] > a[5] * b[3] and b[5] * a[4] < a[5] * b[4] for a, b in dual),
            pooled=pooled(1) - pooled(0),
        ),
        """SELECT COUNT(*),AVG(1.0*b.valuation/b.buildings-1.0*a.valuation/a.buildings),
                AVG(1.0*b.valuation/b.units-1.0*a.valuation/a.units),
                SUM(b.valuation*a.buildings>a.valuation*b.buildings AND b.valuation*a.units<a.valuation*b.units),
                1.0*SUM(b.valuation)/SUM(b.units)-1.0*SUM(a.valuation)/SUM(a.units)
                FROM t a JOIN t b USING(county) WHERE a.kind=1 AND b.kind=5
                AND MIN(a.units,b.units,a.buildings,b.buildings,a.valuation,b.valuation)>0""",
    )


def libraries():
    it = csv_rows("library.zip", "PLS_FY19_AE_pud19i.csv")
    keys = next(it)
    rows, states = [], {}

    def clean(x):
        return int(x) if int(x) >= 0 else None

    for i, vals in enumerate(it, 1):
        r = dict(zip(keys, vals))
        rows.append(
            (
                i,
                states.setdefault(r["STABR"], len(states) + 1),
                clean(r["TOTPRO"]),
                clean(r["TOTATTEN"]),
                int(r["F_TOTPRO"] == r["F_TOTATT"] == "R_19"),
                clean(r["GPTERMS"]),
                clean(r["PITUSR"]),
                int(r["F_GPTERM"] == r["F_PITUSR"] == "R_19"),
                clean(r["TOTCIR"]),
                clean(r["PHYSCIR"]),
                clean(r["ELMATCIR"]),
            )
        )
    tab = Table(
        "library.zip",
        "system state events attendance eventReport terminals sessions pcReport loans physical digital",
        rows,
    )
    active = [r for r in rows if r[2] and r[3] is not None]
    reported = [r for r in active if r[4]]
    ratio = lambda a: sum(r[3] for r in a) / sum(r[2] for r in a)
    tab.task(
        25,
        "system events attendance eventReport",
        "美国公共图书馆2019财年，每行一个图书馆系统。events 是全年活动场次，attendance 是参加人次，可重复参加。eventReport=1 指两项均标为当年直接报告。"
        "仅纳入场次为正且人次非空的系统。报系统数 n、全体场均人次 pooled、各系统场均人次的算术均值 typical、各系统场均至少20人次的系统占比 passRate、这些系统占入选活动场次的比例 volume、另仅在直接报告子集计算全体场均人次 reported。"
        "若典型系统目标为至少六成系统达到20，判断是否达标。解释系统与场次加权差异、人次和独立参与者的区别，并提出对非直接报告项的验证。",
        [
            "比较passRate与六成，不能用全体场均替代。",
            "说明场次多的系统在pooled中权重更高。",
            "指出重复参加使人次不等于独立受众规模。",
            "建议抽取非直接报告系统，以原始活动场次和签到汇总复核。",
        ],
        dict(
            n=len(active),
            pooled=ratio(active),
            typical=avg(r[3] / r[2] for r in active),
            passRate=avg(r[3] >= 20 * r[2] for r in active),
            volume=sum(r[2] for r in active if r[3] >= 20 * r[2]) / sum(r[2] for r in active),
            reported=ratio(reported),
        ),
        """SELECT COUNT(*),SUM(attendance)*1.0/SUM(events),AVG(1.0*attendance/events),
                AVG(attendance>=20*events),SUM((attendance>=20*events)*events)*1.0/SUM(events),
                SUM(eventReport*attendance)*1.0/SUM(eventReport*events)
                FROM t WHERE events>0 AND attendance IS NOT NULL""",
    )

    pcs = [r for r in rows if r[7] and r[5] and r[6] is not None]
    zones = groups(pcs, lambda r: r[1])

    def gap(r):
        return max(1, (r[6] + 749) // 750) - r[5]

    deficits = [sum(max(0, gap(r)) for r in g) for g in zones.values()]
    spare = [sum(max(0, -gap(r)) for r in g) for g in zones.values()]
    tab.task(
        26,
        "system state terminals sessions pcReport",
        "图书馆终端调配。每个system属于一个state。仅用 pcReport=1（两项直接报告）、可上网公共终端数terminals>0且全年会话数sessions非空的系统。"
        "规划每台每年最多750次会话，每系统至少一台，需求台数=max(1,向上取整(sessions/750))。只允许同州系统间转移超出需求的台数，每台至多转移一次。"
        "报入选系统数 n、缺机系统数 short、转移前缺机合计 gross、州内最大有用转移台数 moved、转后仍需采购台数 purchase、若不限州界的最小采购台数 national。"
        "同州调配能否把采购量压到10000台以内？解释跨州假设的偏差、会话数对拥堵的局限及如何验证实际调配。",
        [
            "按州内调配后的采购量与10000台比较。",
            "指出全国合并会用不可跨州调拨的富余抵消缺口。",
            "说明会话数未体现时长、峰值或被拒服务。",
            "建议试点调配并比较各系统高峰占用或排队和拒绝请求。",
        ],
        dict(
            n=len(pcs),
            short=sum(gap(r) > 0 for r in pcs),
            gross=sum(deficits),
            moved=sum(min(a, b) for a, b in zip(deficits, spare)),
            purchase=sum(max(0, a - b) for a, b in zip(deficits, spare)),
            national=max(0, sum(deficits) - sum(spare)),
        ),
        """WITH a AS (SELECT state,MAX(1,(sessions+749)/750)-terminals d
                    FROM t WHERE terminals>0 AND pcReport=1 AND sessions IS NOT NULL),
                s AS (SELECT state,COUNT(*) n,SUM(d>0) k,SUM(MAX(0,d)) u,SUM(d) v FROM a GROUP BY state)
                SELECT SUM(n),SUM(k),SUM(u),SUM(u-MAX(0,v)),SUM(MAX(0,v)),MAX(0,SUM(v)) FROM s""",
    )

    loans = [(r[8], r[9], r[10]) for r in rows if r[8] and None not in r[9:] and r[8] == r[9] + r[10]]
    losses = [max(0, 0.20 * d - 0.05 * p) for n, p, d in loans]
    tab.task(
        27,
        "system loans physical digital",
        "公共图书馆电子资源续约压力测试。system为系统编号，loans是全年借阅总次，physical和digital为实物及电子借阅次。只用三项齐全、总次为正且总次等于两项之和的系统。"
        "假定电子借阅减少20%，每个系统最多以自身原实物借阅的5%增量吸收损失，不跨系统，情景量不取整。"
        "报有效系统数 eligible、原电子占比 share（按借阅总次汇总）、能完全吸收损失的系统数 protected、剩余流失总次 lost、流失占原总次比例 risk、若可跨系统合并吸收能力时的流失总次 pooled。"
        "若真实约束下的情景流失超过原总次1%则保留现有方案。判断结果，解释为何合并可能失真、替代假设的局限并提出检验。",
        [
            "根据risk与1%判断情景下是否保留方案。",
            "说明跨系统合并把一地闲余能力用于另一地的缺口。",
            "指出电子与实物的读者偏好或馆藏可达性不同，替代并无保证。",
            "建议通过分阶段续约或对照试点追踪两种借阅与总流失。",
        ],
        dict(
            eligible=len(loans),
            share=sum(d for n, p, d in loans) / sum(n for n, p, d in loans),
            protected=sum(4 * d <= p for n, p, d in loans),
            lost=math.fsum(losses),
            risk=math.fsum(losses) / sum(n for n, p, d in loans),
            pooled=max(0.0, sum(4 * d - p for n, p, d in loans) / 20),
        ),
        """WITH a AS (SELECT loans,digital,4*digital-physical z FROM t WHERE loans>0 AND physical+digital=loans)
                SELECT COUNT(*),1.0*SUM(digital)/SUM(loans),SUM(z<=0),SUM(MAX(z,0))/20.0,
                    SUM(MAX(z,0))/20.0/SUM(loans),MAX(0,SUM(z))/20.0 FROM a""",
    )


def districts():
    it = csv_rows("dftlocal.csv")
    next(it)
    rows = [tuple(num(r[i]) for i in (0, 3, 5, 6, 7)) for r in it]
    tab = Table("dftlocal.csv", "area year miles cars traffic", rows)
    assert len(set(r[:2] for r in rows)) == len(rows)
    series = {k: {r[1]: r[2:] for r in v} for k, v in groups(rows, lambda r: r[0]).items()}

    pairs = [(s[2010], s[2019]) for s in series.values() if 2010 in s and 2019 in s]
    base = sum(r[2] for r, b in pairs)
    length = [(b[0] - a[0]) * (a[2] / a[0] + b[2] / b[0]) / 2 for a, b in pairs]
    use = [(b[2] / b[0] - a[2] / a[0]) * (a[0] + b[0]) / 2 for a, b in pairs]
    tab.task(
        28,
        "area year miles traffic",
        "英国地方辖区area年度数据，miles为道路长度（英里），traffic为年度机动车行驶量（车英里）。只选2010和2019都有记录的辖区。设长度L，强度I=traffic/L，变化均为2019减2010。"
        "报辖区数 n、合计行驶量增长率 growth、长度贡献 length、强度贡献 intensity。两贡献分别把各区 ΔL×两年I均值、ΔI×两年L均值 各自求和后除以共同样本2010年行驶总量。"
        "另报道路变长但强度降低的辖区数 tradeoff。判断增长是否主要来自长度贡献（长度项为正且大于强度项），核对可加性，说明为何不能推出修路诱发交通及怎样复验。",
        [
            "比较贡献大小和方向，核对两项和与growth一致。",
            "解释长度扩张时单位道路里程使用强度可以下降。",
            "指出道路扩张可能响应已有需求，分解本身不能证明诱发效应。",
            "提出利用实际通车时点和趋势相似未扩建辖区作前后对照。",
        ],
        dict(
            n=len(pairs),
            growth=sum(r[2] for a, r in pairs) / base - 1,
            length=math.fsum(length) / base,
            intensity=math.fsum(use) / base,
            tradeoff=sum(b[0] > a[0] and b[2] * a[0] < a[2] * b[0] for a, b in pairs),
        ),
        """WITH d AS (SELECT a.miles u,b.miles v,a.traffic x,b.traffic y FROM t a JOIN t b USING(area)
                WHERE a.year=2010 AND b.year=2019)
                SELECT COUNT(*),1.0*SUM(y-x)/SUM(x),SUM((v-u)*(1.0*x/u+1.0*y/v))*0.5/SUM(x),
                    SUM((v+u)*(1.0*y/v-1.0*x/u))*0.5/SUM(x),SUM(v>u AND y*u<x*v) FROM d""",
    )

    cohort = [s for s in series.values() if all(y in s for y in range(2019, 2026)) and s[2020][2] < s[2019][2]]
    recovered = []
    for s in cohort:
        above = [y for y in range(2021, 2026) if s[y][2] >= s[2019][2]]
        recovered.append((above, next((y for y in above if y - 1 in above), None), s[2019][2]))
    tab.task(
        29,
        "area year traffic",
        "英国辖区area年度机动车行驶量traffic（车英里）。仅保留2019至2025每年齐全且2020低于2019的地区。"
        "以各区2019水平为门槛，2021至2025任一年达到门槛算触达，连续两年达到才确认恢复，确认年为首个合格两年对的第二年。"
        "报入选数 cohort、曾触达数 reached、确认恢复数 sustained、触达但未确认数 pending、已确认者平均等待年数 wait（确认年减2020）、已确认者占入选区2019行驶量的比例 coverage。"
        "目标为至少半数辖区和至少半数基准里程均确认恢复。判断是否满足，解释触达与持续的区别、观察期末截尾和区划变动，提出后续核查。",
        [
            "同时比较确认辖区比例和基准里程占比与半数门槛。",
            "说明单年反弹不能保证下一年维持。",
            "指出末年首次达到者被右截尾且区划变化会影响样本可比性。",
            "建议延长年度跟踪并按可比区划复算首次确认。",
        ],
        dict(
            cohort=len(cohort),
            reached=sum(bool(a) for a, b, v in recovered),
            sustained=sum(b is not None for a, b, v in recovered),
            pending=sum(bool(a) and b is None for a, b, v in recovered),
            wait=avg(b - 2020 for a, b, v in recovered if b),
            coverage=sum(v for a, b, v in recovered if b) / sum(v for a, b, v in recovered),
        ),
        """WITH a AS (SELECT area,MAX(CASE WHEN year=2019 THEN traffic END) x,
                    MAX(CASE WHEN year=2020 THEN traffic END) y FROM t WHERE year BETWEEN 2019 AND 2025
                    GROUP BY area HAVING COUNT(*)=7 AND y<x),
                z AS (SELECT area,x,year,traffic>=x hit,LAG(traffic) OVER(PARTITION BY area ORDER BY year)>=x prev
                    FROM t JOIN a USING(area) WHERE year BETWEEN 2021 AND 2025),
                g AS (SELECT area,x,MAX(hit) h,MIN(CASE WHEN hit AND prev THEN year END) k FROM z GROUP BY area,x)
                SELECT COUNT(*),SUM(h),COUNT(k),SUM(h)-COUNT(k),AVG(k-2020),SUM((k IS NOT NULL)*x)*1.0/SUM(x) FROM g""",
    )

    panel = {k: v for k, v in series.items() if all(y in v for y in (2014, 2019, 2024))}
    change = lambda r: r[2] - r[1]
    early = {k: change(v[2019]) - change(v[2014]) for k, v in panel.items()}
    late = {k: change(v[2024]) - change(v[2019]) for k, v in panel.items()}
    rank = lambda x: set(sorted(x, key=lambda k: (-x[k], k))[:20])
    chosen, oracle = rank(early), rank(late)
    denom = sum(max(0, x) for x in late.values())
    capture = lambda selection: sum(max(0, late[k]) for k in selection) / denom
    tab.task(
        30,
        "area year cars traffic",
        "英国辖区area只有20个加密监测名额。cars为小汽车和出租车的年车英里，traffic为所有机动车年车英里。两者相减定义其他机动车行驶量（traffic−cars）。"
        "只用2014、2019、2024都有记录的辖区。按2014到2019其他机动车行驶量的绝对增量（后减前，可负）从大到小选20区并冻结。再按2019到2024的同一增量选出事后最佳20区。并列先取小区码。"
        "报可评区数 n、名单交集数 overlap、冻结名单后期增量非正数 misses、两名单对后期全部正增量的覆盖率 forward、oracle（分子分母均只累计正增量）。"
        "若冻结覆盖不到事后最佳的七成，否决直接续用。判断结果，解释时变机制、事后名单的局限及可执行的前瞻复核。",
        [
            "按forward与oracle的比值判断七成门槛。",
            "提出需求结构、出行习惯或道路条件变化导致排名改变的机制。",
            "指出事后名单使用了未来观测，不能作为可部署策略。",
            "提出按多组时间窗提前冻结名单再检验下一阶段的正增量覆盖。",
        ],
        dict(
            n=len(panel),
            overlap=len(chosen & oracle),
            misses=sum(late[k] <= 0 for k in chosen),
            forward=capture(chosen),
            oracle=capture(oracle),
        ),
        """WITH a AS (SELECT area,year,traffic-cars x FROM t WHERE year IN (2014,2019,2024)),
                b AS (SELECT area,SUM(CASE year WHEN 2019 THEN x WHEN 2014 THEN -x ELSE 0 END) e,
                    SUM(CASE year WHEN 2024 THEN x WHEN 2019 THEN -x ELSE 0 END) l FROM a GROUP BY area HAVING COUNT(*)=3),
                g AS (SELECT ROW_NUMBER() OVER(ORDER BY e DESC,area) i,ROW_NUMBER() OVER(ORDER BY l DESC,area) j,l FROM b)
                SELECT COUNT(*),SUM(i<=20 AND j<=20),SUM(i<=20 AND l<=0),
                    SUM((i<=20)*MAX(l,0))*1.0/SUM(MAX(l,0)),SUM((j<=20)*MAX(l,0))*1.0/SUM(MAX(l,0)) FROM g""",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--offline", action="store_true", help="require the ten original files in build/frontier/systems/raw/"
    )
    args = parser.parse_args()
    RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda name: fetch(name, args.offline), SOURCES))
    for group in (roads, bikes, power, flights, generation, retail, business, permits, libraries, districts):
        group()
    assert [q["id"] for q in ITEMS] == [f"s{i:02d}" for i in range(1, 31)]
    assert all(len(src["tables"]) == 3 for src in SOURCES.values())
    for name, data in (("provenance", SOURCES), ("manifest", ITEMS)):
        (OUT / (name + ".json")).write_text(
            json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
    print(len(SOURCES), "sources,", len(ITEMS), "tasks,", sum(q["rows"] for q in ITEMS), "projected rows")


if __name__ == "__main__":
    main()
