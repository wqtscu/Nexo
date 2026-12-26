"""Confirmatory systems benchmark. Python reference calculations plus independent SQL checks."""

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
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/confirmation/systems"
RAW = OUT / "raw"


def sha(data):
    return hashlib.sha256(data).hexdigest()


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
    "bds.csv",
    "企业动态",
    "Business Dynamics Statistics · 2020 state by sector",
    "US Census Bureau",
    "https://www2.census.gov/programs-surveys/bds/tables/time-series/2020/",
    "https://www2.census.gov/programs-surveys/bds/tables/time-series/2020/bds2020_st_sec.csv",
    CENSUS,
    5811556,
    "07b676588867d8fca275bd1c849d8ebef432644014ac8afa1009f454059f4417",
    "1978–2020 state-sector panel. Keep all cells, replace nonnumeric disclosure flags with blanks. Sectors use the first two digits of the NAICS range. No protected counts reconstructed.",
)
source(
    "seds.zip",
    "交通能源",
    "State Energy Data System · 2018 final",
    "US Energy Information Administration",
    "https://www.eia.gov/state/seds/archive/",
    "https://www.eia.gov/state/seds/archive/complete_seds_2018.zip",
    EIA,
    7046079,
    "e238db4fdf56dbcf0c3dec7205389ace9605b519a5eb18f5cd53a92694c76c05",
    "complete_seds_2018.csv. 1970–2018, exclude US. Sort state codes and enumerate from 1. Pivot MGACB, DFACB, TEACB, MGACD, TPOPP, MGACP by year and jurisdiction.",
)
source(
    "population.csv",
    "区域公共服务",
    "County Population Estimates · Vintage 2020",
    "US Census Bureau",
    "https://www.census.gov/programs-surveys/popest/technical-documentation/research/evaluation-estimates/2020-evaluation-estimates/2010s-counties-total.html",
    "https://www2.census.gov/programs-surveys/popest/datasets/2010-2020/counties/totals/co-est2020-alldata.csv",
    CENSUS,
    4012355,
    "983708e1b68c8e7c4ecbef4d45137bea34ee286abe07662ccc0d6dfc6411fe83",
    "SUMLEV 050 only. Stack July population estimates and annual net migration and residuals for periods ending July 2011 to July 2020. Include preceding July count.",
)
source(
    "qcew.csv",
    "就业与经营",
    "Quarterly Census of Employment and Wages · 2023 Q1",
    "US Bureau of Labor Statistics",
    "https://www.bls.gov/cew/additional-resources/open-data/",
    "https://data.bls.gov/cew/data/api/2023/1/industry/10.csv",
    ("US government public domain", "https://www.bls.gov/opub/copyright-information.htm"),
    3840517,
    "f10b29de877cf0512394d83d139b2a88fd58bddaf4f9a3748561293bef0a5717",
    "Industry 10, agglvl 70, 50 states plus DC. Exclude county 999, suppressed cells. Use employment, establishments, average weekly wage and published year-over-year changes.",
)
source(
    "epa.xlsx",
    "车辆试验",
    "Fuel Economy Test Car List · model year 2024, May 2025 release",
    "US Environmental Protection Agency",
    "https://www.epa.gov/compliance-and-fuel-economy-data/data-cars-used-testing-fuel-economy",
    "https://www.epa.gov/system/files/documents/2025-05/24-testcar-2025-05.xlsx",
    ("EPA Standard Open Data License", "https://edg.epa.gov/epa_data_license.html"),
    1533005,
    "e3a5378fa5e6820861d705e36fd2f2046234be8d050026bcfde29f0b8e63a6f9",
    "First worksheet. Keep FTP/HWY with AJ=61, AC=No, BK=N, AU=MPG, positive CO2 and MPG. Recode manufacturer, test vehicle, configuration, fuel, weight tuple to a sequential key. No vehicle identifiers.",
)
source(
    "school.txt",
    "基础教育财政",
    "Annual Survey of School System Finances · FY 2021",
    "US Census Bureau",
    "https://www.census.gov/data/tables/2021/econ/school-finances/secondary-education-finance.html",
    "https://www2.census.gov/programs-surveys/school-finances/tables/2021/secondary-education-finance/elsec21.txt",
    CENSUS,
    7917055,
    "6716cf04e6c97e920c7fd70a416f04fecd74c0b6b1fdf75cd5d93a6c16672a38",
    "elsec21 individual units. V33 > 0 and positive total revenue and current expenditure. Use enrollment, instruction, current spending, capital outlay and revenue components. Omit district names.",
)
source(
    "ipeds.zip",
    "高等教育成本",
    "IPEDS Institutional Characteristics · Academic year charges 2021–22",
    "National Center for Education Statistics, US Department of Education",
    "https://nces.ed.gov/ipeds/datacenter/DataFiles.aspx?gotoReportId=7&rtid=1&year=-1",
    "https://nces.ed.gov/ipeds/datacenter/data/IC2021_AY.zip",
    (
        "US government public-use statistics, 17 USC 105",
        "https://www.govinfo.gov/content/pkg/USCODE-2024-title17/html/USCODE-2024-title17-chap1-sec105.htm",
    ),
    313169,
    "5bf330f7b0b91e39166f6d69894d5cb380861278947de179fdf41322d13ac824",
    "ic2021_ay.csv. Published first-time full-time undergraduate charges only, retain R flags, others blank. CHG2AY0–3, CHG2AT2–3, CHG2AF2–3, CHG5–8AY3. Anonymous institution sequence.",
)
source(
    "local.zip",
    "市政运营",
    "State and Local Government Finances · FY 2022 individual unit files",
    "US Census Bureau",
    "https://www2.census.gov/programs-surveys/gov-finances/tables/2022/",
    "https://www2.census.gov/programs-surveys/gov-finances/tables/2022/2022_Individual_Unit_File.zip",
    CENSUS,
    9719280,
    "c8de889f6b3320d3be347e3880607346d6440eda82705b26db2fa410fe6e83a5",
    "2022FinEstDAT_07152026modp.txt. Government type 2 only. Preserve positive pairs of property and general sales taxes, water revenue and current operation, sewer charges and current operation. R=reported. No town names.",
)
source(
    "gaz.zip",
    "空间资源",
    "2020 Gazetteer Files · Places",
    "US Census Bureau",
    "https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.2020.html",
    "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2020_Gazetteer/2020_Gaz_place_national.zip",
    CENSUS,
    1206088,
    "6e5745b3e1adf7a1e024a988301d484697e2a0f25b3cf10114eef676f09d5c18",
    "2020_Gaz_place_national.txt. State FIPS through 56 with positive land. Square metres, published square miles, internal latitude, anonymous sequential key. No street addresses.",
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
        db.create_function("cosine", 1, math.cos)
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
            expected={k: round(v, 9) if type(v) is float else v for k, v in gold.items()},
            tolerance={k: 0 if type(v) is int else 1e-6 for k, v in gold.items()},
            rubric=rubric,
        )
        ITEMS.append(item)
        self.src["tables"].append(
            dict(id=tid, columns=names, rows=len(self.rows), bytes=size, sha256=item["sha256"])
        )

        print(tid, "verified", len(self.rows), "rows", flush=True)


def table(name, header, rows):
    record = namedtuple("Row", header)
    return Table(name, header, [record(*row) for row in rows])


def read(name, member=None, sep=","):
    if member:
        with ZipFile(RAW / name) as z, z.open(member) as f:
            yield from csv.DictReader(io.TextIOWrapper(f, encoding="latin-1", newline=""), delimiter=sep)
    else:
        with (RAW / name).open(encoding="latin-1", newline="") as f:
            yield from csv.DictReader(f)


def business():
    cols = "emp denom estabs estabs_entry estabs_exit job_creation job_destruction".split()
    t = table(
        "bds.csv",
        "year state sector jobs base sites enter leave gains losses",
        (
            (
                int(r["year"]),
                int(r["st"]),
                int(r["sector"][:2]),
                *(int(r[k]) if r[k].isdigit() else None for k in cols),
            )
            for r in read("bds.csv")
        ),
    )
    rows = t.rows
    panel = groups(rows, lambda r: (r.state, r.sector))
    intro = "美国企业动态统计，每年每州每行业一行，空白不可用，行业代码为分类区间首码。"
    a = [
        r
        for r in rows
        if 2008 <= r.year <= 2010
        and r.base
        and r.gains is not None
        and r.losses is not None
        and 200 * abs(r.gains - r.losses) <= r.base
    ]
    b = [r for r in a if 20 * (r.gains + r.losses) >= 3 * r.base]
    t.task(
        1,
        "year state sector base gains losses",
        intro
        + "拟用净变动很小来豁免岗位调整调查。2008—2010 年在基数 base 正且数据完整的行中，筛出新增 gains 和削减 losses 岗位数之差绝对值≤基数0.5%的行，报行数 quiet。"
        "其中两者之和≥基数15%定义为高流动，报行数 hidden、占这些小净变动行总基数的比例 exposure（0到1）、高流动行每单位基数平均涉及的增减岗位总量 gross（合计比）。"
        "若 exposure 达到四分之一就否决豁免。说明筛查判断、净额漏报的算术原因、与个人转换工作的区别，并给可检验漏报的独立资料及比较方式。",
        [
            "按四分之一门槛据实判断豁免。",
            "解释新增与削减抵消，二者之和仍可能很高。",
            "说明岗位流量无法识别同一个人的实际工作转换。",
            "给出独立信息及用它检验漏报的具体比较。",
        ],
        dict(
            quiet=len(a),
            hidden=len(b),
            exposure=sum(r.base for r in b) / sum(r.base for r in a),
            gross=sum(r.gains + r.losses for r in b) / sum(r.base for r in b),
        ),
        """WITH a AS (SELECT *, (gains+losses)*20>=base*3 flag FROM t WHERE year BETWEEN 2008 AND 2010 AND base>0 AND ABS(gains-losses)*200<=base)
        SELECT COUNT(*),SUM(flag),1.0*SUM(base*flag)/SUM(base),1.0*SUM((gains+losses)*flag)/SUM(base*flag) FROM a""",
    )

    paths = [{r.year: r.sites for r in p if 2007 <= r.year <= 2016 and r.sites is not None} for p in panel.values()]
    hit = []
    for v in paths:
        if len(v) == 10 and v[2007] > v[2009]:
            one = [y for y in range(2010, 2017) if v[y] >= v[2007]]
            two = [y for y in one if y - 1 in one]
            hit.append((one, two, v))
    t.task(
        2,
        "year state sector sites",
        intro
        + "逐州行业考察营业场所数 sites 从衰退中恢复。仅纳入2007至2016十年无缺且2009低于2007的组合，报组数 exposed。"
        "2010—2016至少一年回到或超过2007水平的组数 touched；其中曾连续两年达标的组数 confirmed；曾达标但2016又低于基准的组数 backslide。"
        "仅对连续达标组，求首次形成连续达标的第二年减首次单年达标年份的等权平均 delay（年）。"
        "若反复率 backslide/touched 大于5%才改用两年触发退出扶助。判断是否改、说明延迟成本、指出即便连续达标仍不能证明哪种恢复，并设计后续年份回测指标。",
        [
            "按反复率判断是否更改触发条件。",
            "结合 delay 说明多等一年或更久给退出安排带来的成本。",
            "指出场所数量恢复仍不保证的实质结果或持续性，给出原因。",
            "用更晚年份提出可比较两条规则的明确指标。",
        ],
        dict(
            exposed=len(hit),
            touched=sum(bool(x) for x, _, _ in hit),
            confirmed=sum(bool(y) for _, y, _ in hit),
            backslide=sum(bool(x) and v[2016] < v[2007] for x, _, v in hit),
            delay=avg(y[0] - x[0] for x, y, _ in hit if y),
        ),
        """WITH p AS (SELECT state,sector,MAX(CASE WHEN year=2007 THEN sites END) v FROM t WHERE year BETWEEN 2007 AND 2016
        GROUP BY state,sector HAVING COUNT(sites)=10 AND MAX(CASE WHEN year=2009 THEN sites END)<v),
        a AS (SELECT *,sites>=v ok,LAG(sites) OVER(PARTITION BY state,sector ORDER BY year) prev FROM p JOIN t USING(state,sector) WHERE year BETWEEN 2010 AND 2016),
        g AS (SELECT state,sector,MIN(CASE WHEN ok THEN year END) f,MIN(CASE WHEN ok AND prev>=v THEN year END) s,
        MAX(year=2016 AND NOT ok) bad FROM a GROUP BY state,sector)
        SELECT COUNT(*),COUNT(f),COUNT(s),SUM(bad AND f IS NOT NULL),AVG(s-f) FROM g""",
    )

    sectors = (23, 31, 44, 72)
    states = groups(
        [r for r in rows if r.year in (2007, 2010) and r.sector in sectors and r.jobs], lambda r: r.state
    )
    mat = [{(r.year, r.sector): r.jobs for r in p} for p in states.values() if len(p) == 8]
    factors = {k: sum(m[2010, k] for m in mat) / sum(m[2007, k] for m in mat) for k in sectors}
    changes = []
    for m in mat:
        n = sum(m[2007, k] for k in sectors)
        obs = sum(m[2010, k] for k in sectors)
        pred = math.fsum(m[2007, k] * factors[k] for k in sectors)
        changes.append((n, obs, pred))
    t.task(
        3,
        "year state sector jobs",
        intro + "区域复盘只考虑建筑23、制造31、零售44和住宿餐饮72，保留2007与2010四行业岗位数 jobs 均为正的州。"
        "按行业算所有入选州2010总岗位与2007总岗位比，乘各州对应行业2007岗位再加总得各州2010结构预测。"
        "报州数 states、四行业合并实测岗位减少的州数 declines、减少但实测仍高于结构预测的州数 beaten、各州|实测−预测|之和除以各州2007总岗位之和 error、最差州的(实测−预测)/该州2007岗位 residual（均用小数）。"
        "若 beaten 占 declines 三成以上就放弃仅凭绝对减少评为表现差。给出判断。解释结构校正控制什么、为什么剩余项不能都归于地方治理，并给出一种减弱本州影响参照系的验证设计。",
        [
            "依据三成规则判断是否放弃原评级。",
            "说明固定基年行业构成，按行业共同变化作参照。",
            "指出具体未控制的因素怎样影响剩余项，避免因果解读。",
            "验证明确降低本州对参照的影响，例如逐州排除再比较。",
        ],
        dict(
            states=len(mat),
            declines=sum(o < n for n, o, p in changes),
            beaten=sum(p < o < n for n, o, p in changes),
            error=math.fsum(abs(o - p) for n, o, p in changes) / sum(n for n, o, p in changes),
            residual=min((o - p) / n for n, o, p in changes),
        ),
        """WITH g AS (SELECT state,sector,SUM((year=2007)*jobs) n,SUM((year=2010)*jobs) o FROM t
        WHERE year IN (2007,2010) AND sector IN (23,31,44,72) AND jobs>0 GROUP BY state,sector HAVING COUNT(*)=2),
        a AS (SELECT *,COUNT(*) OVER(PARTITION BY state) k FROM g),
        b AS (SELECT *,1.0*n*SUM(o) OVER(PARTITION BY sector)/SUM(n) OVER(PARTITION BY sector) p FROM a WHERE k=4),
        c AS (SELECT state,SUM(n) n,SUM(o) o,SUM(p) p FROM b GROUP BY state)
        SELECT COUNT(*),SUM(o<n),SUM(o<n AND o>p),SUM(ABS(o-p))/SUM(n),MIN((o-p)/n) FROM c""",
    )

    flags = []
    for p in panel.values():
        by = {r.year: r for r in p}
        for y in range(2011, 2019):
            now = by[y]
            future = [by[y + 1], by[y + 2]]
            if (
                now.enter is not None
                and now.leave is not None
                and all(r.gains is not None and r.losses is not None for r in future)
            ):
                flags.append((now.enter < now.leave, all(r.gains < r.losses for r in future)))
    tp = flags.count((True, True))
    fp = flags.count((True, False))
    fn = flags.count((False, True))
    t.task(
        4,
        "year state sector enter leave gains losses",
        intro
        + "想把营业场所净退出作为技能服务预警。逐州行业逐起点年（2011—2018）独立计例，当年新开场所数 enter 小于退出数 leave 就报警。"
        "阳性定义为随后两年各自都出现新增岗位 gains 少于削减岗位 losses。仅要求当年两个场所数和随后两年四个岗位数齐全。"
        "报例数 n、真阳性 tp、阳性预测值 precision、召回率 recall，以及每次漏报损失4点、误报1点、正确0点时，相对从不报警节省的总点数 saving。"
        "按总损失选此规则或不报，解释精度与召回的业务差别、重叠窗口怎样影响不确定性，并提出避免时间泄漏的前瞻复核划分。",
        [
            "按节省点数正负选择规则或不报。",
            "区分报警可信度与覆盖真正风险的程度。",
            "指出相邻标签共享后续年份、不可当独立样本推断精度。",
            "提出按时间复核，训练标签截止与新预测时点明确隔开。",
        ],
        dict(n=len(flags), tp=tp, precision=tp / (tp + fp), recall=tp / (tp + fn), saving=4 * tp - fp),
        """WITH a AS (SELECT x.enter<x.leave alert,y.gains<y.losses AND z.gains<z.losses pos FROM t x
        JOIN t y ON y.state=x.state AND y.sector=x.sector AND y.year=x.year+1
        JOIN t z ON z.state=x.state AND z.sector=x.sector AND z.year=x.year+2
        WHERE x.year BETWEEN 2011 AND 2018 AND x.enter+x.leave+y.gains+y.losses+z.gains+z.losses IS NOT NULL)
        SELECT COUNT(*),SUM(alert*pos),AVG(CASE WHEN alert THEN pos END),AVG(CASE WHEN pos THEN alert END),SUM(alert*(5*pos-1)) FROM a""",
    )


def energy():
    keys = "MGACB DFACB TEACB MGACD TPOPP MGACP".split()
    cells = defaultdict(dict)
    for r in read("seds.zip", "complete_seds_2018.csv"):
        if r["MSN"] in keys and r["StateCode"] != "US" and int(r["Year"]) >= 1970:
            cells[r["StateCode"], int(r["Year"])][r["MSN"]] = r["Data"]
    ids = {k: i for i, k in enumerate(sorted({s for s, y in cells}), 1)}
    t = table(
        "seds.zip",
        "state year gas distillate transport price people barrels",
        (
            (ids[s], y, *(float(v[k]) if k == "MGACD" else int(v[k]) for k in keys))
            for (s, y), v in sorted(cells.items())
        ),
    )
    p = {(r.state, r.year): r for r in t.rows}
    states = ids.values()
    assert len(p) == 51 * 49
    intro = "美国各州及特区1970—2018年交通能源面板，每州每年一行，能量单位十亿英热单位。"
    pair = [(p[s, 2005], p[s, 2018]) for s in states]
    pop = math.fsum((b.people - a.people) * (a.gas / a.people + b.gas / b.people) / 2 for a, b in pair)
    delta = sum(b.gas - a.gas for a, b in pair)
    t.task(
        5,
        "state year gas people",
        intro
        + "汽油能量 gas 的变化是人均下降还是人口变化主导？按州对2005到2018做对称分解，people 为千人，强度=gas/people。"
        "人口项是人口增量乘两期强度均值，强度项是强度增量乘两期人口均值。跨州合计报变化量 change、人口项 scale、强度项 intensity；再报人均下降而总量上升的州数 offset、这些州合计增加量 added。"
        "按绝对贡献判断哪项主导，说明两项为何能相加还原总变动、人均变化为何不等同于车效变化，设计一项可区分车效与出行量的核验。",
        [
            "根据两项绝对值明确主导项。",
            "说明中点对称分解如何分摊交互项或展开后交叉抵消。",
            "指出能影响人均用能的车效之外的实际因素。",
            "提出可分别量化出行量和单位行程用能的核验。",
        ],
        dict(
            change=delta,
            scale=pop,
            intensity=delta - pop,
            offset=sum(b.gas > a.gas and b.gas * a.people < a.gas * b.people for a, b in pair),
            added=sum(b.gas - a.gas for a, b in pair if b.gas > a.gas and b.gas * a.people < a.gas * b.people),
        ),
        """WITH d AS (SELECT b.gas-a.gas v,1.0*b.gas/b.people-1.0*a.gas/a.people di,b.people+a.people n
        FROM t a JOIN t b USING(state) WHERE a.year=2005 AND b.year=2018)
        SELECT SUM(v),SUM(v-di*n/2),SUM(di*n/2),SUM(v>0 AND di<0),SUM(v*(v>0 AND di<0)) FROM d""",
    )

    train = [r for r in t.rows if r.year <= 1999]
    test = [r for r in t.rows if r.year >= 2010]
    factor = sum(r.gas for r in train) / sum(r.barrels for r in train)
    errors = [factor * r.barrels / r.gas - 1 for r in test]
    t.task(
        6,
        "state year gas barrels",
        intro
        + "旧系统只存汽油体积 barrels（千桶），想用常数换算汽油能量 gas。用1970—1999全体合计能量除以合计体积拟合系数 factor，冻结后仅评估2010—2018。"
        "报评估期合计预测减合计实测再除以合计实测 bias、逐行绝对相对误差的均值 mape（两者用小数）、绝对相对误差严格超过3.5%的行数 failed、这些超限行涉及州数 affected。"
        "若 |bias|≤1% 且超限行不超十分之一才沿用。说明两项是否通过，解释为何总量与逐行口径可能分歧、提出一种可能造成换算漂移的物理原因和不污染评估期的再校准验证。",
        [
            "逐项比较偏差和超限占比，给出沿用判断。",
            "说明总量按能量隐式加权或带符号误差会抵消，逐行绝对误差不同。",
            "给出影响每桶热值的合理物理机制。",
            "再校准与独立检验分时段，不用同一批误差既调参又验收。",
        ],
        dict(
            factor=factor,
            bias=factor * sum(r.barrels for r in test) / sum(r.gas for r in test) - 1,
            mape=avg(map(abs, errors)),
            failed=sum(abs(x) > 0.035 for x in errors),
            affected=len({r.state for r, x in zip(test, errors) if abs(x) > 0.035}),
        ),
        """WITH p AS (SELECT SUM(gas)*1./SUM(barrels) f FROM t WHERE year<2000),
        v AS (SELECT *,barrels*f-gas e FROM t,p WHERE year>=2010)
        SELECT MAX(f),SUM(e)/SUM(gas),AVG(ABS(e)/gas),SUM(ABS(e)>.035*gas),COUNT(DISTINCT CASE WHEN ABS(e)>.035*gas THEN state END) FROM v""",
    )

    events = []
    for s in states:
        for y in range(1990, 2017):
            a, b, c = p[s, y - 1], p[s, y], p[s, y + 2]
            if 5 * round(100 * b.price) >= 6 * round(100 * a.price):
                events.append(
                    (y, b.gas / b.people / (a.gas / a.people) - 1, c.gas / c.people / (a.gas / a.people) - 1)
                )
                break
    t.task(
        7,
        "state year price gas people",
        intro
        + "用汽油名义价格 price（美元/百万英热单位）识别涨价事件。每州只取1990—2016范围内首个比上年上涨至少20%的年份，基期为前一年，未触发的州不纳入。"
        "以 gas/people（汽油能量/千人）衡量需求强度，报事件数 n、涉及不同事件年数 years、事件年和两年后各自相对基期变化率的跨事件算术均值 now 和 later（小数），以及当期强度下降、两年后至少回到基期的事件数 rebound。"
        "若两个均值都为负才把‘持续收缩’作为后续研究假设。给出判断，讨论事件时间聚集、价格内生性各有什么影响，提出带对照的进一步验证。",
        [
            "按两个均值判断是否保留假设，不当成已证因果。",
            "说明相同年份可能受共同冲击，限制独立证据量。",
            "解释需求反馈或同时影响价格和需求的因素。",
            "提出清楚的比较对象及比较时段或其他有理据的对照设计。",
        ],
        dict(
            n=len(events),
            years=len(set(y for y, x, z in events)),
            now=avg(x for y, x, z in events),
            later=avg(z for y, x, z in events),
            rebound=sum(x < 0 <= z for y, x, z in events),
        ),
        """WITH v AS (SELECT *,1.0*gas/people i FROM t),
        a AS (SELECT *,LAG(i) OVER w base,LAG(price) OVER w p,LEAD(i,2) OVER w aft FROM v WINDOW w AS (PARTITION BY state ORDER BY year)),
        e AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY state ORDER BY year) j FROM a WHERE year BETWEEN 1990 AND 2016 AND ROUND(price*100)*5>=ROUND(p*100)*6)
        SELECT COUNT(*),COUNT(DISTINCT year),AVG(i/base)-1,AVG(aft/base)-1,SUM(i<base AND aft>=base) FROM e WHERE j=1""",
    )

    obs = [(p[s, 2018], p[s, 2000]) for s in states]

    def extra(r):
        return r.transport - r.gas - r.distillate

    inc = sum(b.transport - a.transport for b, a in obs)
    rest = sum(extra(b) - extra(a) for b, a in obs)
    t.task(
        8,
        "state year transport gas distillate",
        intro
        + "交通总能量 transport，汽油 gas，馏分燃料油 distillate。两燃料合计作为监测代理，考察2000至2018的变化。"
        "报2018两燃料合计/交通总量 share、全体交通增量 net、未覆盖能量(总量减两燃料)的合计增量 other、州内总量增量和代理增量严格异号的州数 wrong、所有州未覆盖增量的绝对值之和/所有州总量增量的绝对值之和 risk（比例用小数）。"
        "代理合格需 share≥0.7 且 risk≤0.2。判断并解释存量覆盖与增量跟踪的差别、为什么不能把未覆盖部分全算成一种具体燃料，给出能检验遗漏来源的分项核对方法。",
        [
            "两门槛逐项比较并判断代理是否合格。",
            "指出覆盖大不保证遗漏部分的变化小。",
            "说明差额可含多种能源或统计调整，无法唯一归类。",
            "说明取得哪些分项并如何核对差额或变化。",
        ],
        dict(
            share=sum(b.gas + b.distillate for b, a in obs) / sum(b.transport for b, a in obs),
            net=inc,
            other=rest,
            wrong=sum(
                (b.transport - a.transport) * (b.gas + b.distillate - a.gas - a.distillate) < 0 for b, a in obs
            ),
            risk=sum(abs(extra(b) - extra(a)) for b, a in obs)
            / sum(abs(b.transport - a.transport) for b, a in obs),
        ),
        """WITH a AS (SELECT state,SUM(CASE year WHEN 2018 THEN transport ELSE -transport END) n,
        SUM((gas+distillate)*CASE year WHEN 2018 THEN 1 ELSE -1 END) p,MAX((year=2018)*transport) v,MAX((year=2018)*(gas+distillate)) f
        FROM t WHERE year IN (2000,2018) GROUP BY state)
        SELECT 1.0*SUM(f)/SUM(v),SUM(n),SUM(n-p),SUM(n*p<0),SUM(ABS(n-p))*1.0/SUM(ABS(n)) FROM a""",
    )


def counties():
    t = table(
        "population.csv",
        "state county year prior pop domestic migration residual",
        (
            (
                int(r["STATE"]),
                int(r["STATE"] + r["COUNTY"]),
                y,
                int(r[f"POPESTIMATE{y-1}"]),
                *(int(r[k + str(y)]) for k in ("POPESTIMATE", "DOMESTICMIG", "NETMIG", "RESIDUAL")),
            )
            for r in read("population.csv")
            if r["SUMLEV"] == "050"
            for y in range(2011, 2021)
        ),
    )
    rows = t.rows
    regions = groups(rows, lambda r: r.county)
    assert all(len(g) == 10 and all(b.prior == a.pop for a, b in zip(g, g[1:])) for g in regions.values())
    intro = "美国县级年度人口估计，每县每年一行，county 全表唯一标识县，prior 为上年7月、pop 为本年7月人数。"
    rates = sorted((r.pop - r.prior) / r.prior for r in rows if r.year <= 2017)
    q = rates[math.ceil(0.95 * len(rates)) - 1]
    gaps = [(r.year, max(0, r.pop - r.prior * (1 + q))) for r in rows if r.year > 2017]
    t.task(
        9,
        "county year prior pop",
        intro
        + "公共服务预留按上年人数乘以固定增长率。先在2011—2017全部县年合并，按增长率(pop−prior)/prior从小到大取第 ceil(0.95×样本数) 项（从1起）为预留率 rate。"
        "2018—2020 每行容量=prior×(1+rate)，不取整，计算过程中不舍入。报不足行数 misses、覆盖行比例 coverage（容量≥人数）、最差单年覆盖行比例 worst、各行正缺口人数之和 shortfall（人次，比例均用小数）。"
        "只有每年覆盖都≥95%才达标。给判断，解释合并训练分位点为何不保证逐年覆盖、覆盖行比例为何不能代表服务人数，设计针对小县波动的分层验证。",
        [
            "根据最差单年覆盖率判断达标。",
            "指出跨年分布可能改变或混合分位不约束每个年度。",
            "说明各县行等权与人口权重或短缺程度有别。",
            "验证明确区分县规模并比较覆盖或缺口。",
        ],
        dict(
            rate=q,
            misses=sum(x > 0 for _, x in gaps),
            coverage=avg(x == 0 for _, x in gaps),
            worst=min(avg(x == 0 for _, x in g) for g in groups(gaps, lambda p: p[0]).values()),
            shortfall=math.fsum(x for _, x in gaps),
        ),
        """WITH a AS (SELECT 1.0*pop/prior-1 v FROM t WHERE year<=2017),
        q AS (SELECT v FROM a ORDER BY v LIMIT 1 OFFSET (SELECT (COUNT(*)*95+99)/100-1 FROM a)),
        b AS (SELECT year,MAX(0,pop-prior*(1+q.v)) d FROM t,q WHERE year>=2018),
        c AS (SELECT year,AVG(d=0) ok FROM b GROUP BY year)
        SELECT (SELECT v FROM q),SUM(d>0),AVG(d=0),(SELECT MIN(ok) FROM c),SUM(d) FROM b""",
    )

    gross = lambda vals: sum(abs(x) for x in vals)
    groups_y = groups(rows, lambda r: (r.state, r.year))
    state_totals = [sum(r.domestic for r in v) for v in groups_y.values()]
    county_total = gross(r.domestic for r in rows)
    t.task(
        10,
        "state county year domestic",
        "美国2011—2020年每县每年一行，domestic 是年度国内净迁移人数，正值代表净流入。评估州级汇总是否低估服务重新布点需求。"
        "用全表各县年净迁移绝对值之和 local 作基准。先在州年内求代数和再取绝对值、最后全表加总得 regional；两者相差占 local 的比例为 cancelled（小数）。"
        "报州年净和为负但县内为正的县年数 opposite 及这些行净流入人数合计 inflow。"
        "若抵消比例超过三成就要求保留县级图层。判断并说明绝对值与求和次序的作用、为何这并非实际搬迁总人数，给出能验证布点偏差的独立业务记录和比较指标。",
        [
            "按抵消比例判断是否保留县级图层。",
            "解释州内正负净流相抵造成信息损失。",
            "指出净额看不到县内流入流出对冲或同一搬迁可涉及两端。",
            "用具体独立服务数据和指标检验布点误差。",
        ],
        dict(
            local=county_total,
            regional=gross(state_totals),
            cancelled=1 - gross(state_totals) / county_total,
            opposite=sum(r.domestic > 0 and n < 0 for n, g in zip(state_totals, groups_y.values()) for r in g),
            inflow=sum(max(r.domestic, 0) for n, g in zip(state_totals, groups_y.values()) if n < 0 for r in g),
        ),
        """WITH g AS (SELECT state,year,SUM(ABS(domestic)) a,SUM(domestic) b,SUM(domestic>0) c,SUM(MAX(domestic,0)) d FROM t GROUP BY state,year)
        SELECT SUM(a),SUM(ABS(b)),1-1.*SUM(ABS(b))/SUM(a),SUM((b<0)*c),SUM((b<0)*d) FROM g""",
    )

    def marginal(r):
        return 200 * (r.pop - r.prior) - r.prior

    flips = [r for r in rows if (marginal(r) >= 0) != (marginal(r) >= 200 * r.residual)]
    t.task(
        11,
        "county year prior pop residual",
        intro
        + "在2011—2020审计扩容触发对人口估计平衡项 residual（人，带符号）的敏感性。正式口径令增量为 pop−prior，敏感口径只在该增量上减去当年 residual，不递推。"
        "增量≥prior的0.5%即触发。报正式触发行数 selected、改口径后由触发变不触发的行数 lost、反向行数 gained、发生任一变化的不同县数 places、所有变化行的 prior 合计占全表 prior 合计的比例 weight（小数）。"
        "变化行占比与 weight 任一超过0.1%就加设人工复核。说明判断、残差符号怎样影响触发方向、为何不能认定所有变化都是误报，并提出针对临界县的复核办法。",
        [
            "逐项判断变化行比例与人口权重，依规则决定复核。",
            "说明减去正值降低触发机会、减去负值提高触发机会。",
            "说明两种都是估计或未获得真实服务需求的独立标签。",
            "给出针对临界县及其独立资料或修订版本的具体复核步骤。",
        ],
        dict(
            selected=sum(marginal(r) >= 0 for r in rows),
            lost=sum(marginal(r) >= 0 for r in flips),
            gained=sum(marginal(r) < 0 for r in flips),
            places=len({r.county for r in flips}),
            weight=sum(r.prior for r in flips) / sum(r.prior for r in rows),
        ),
        """WITH a AS (SELECT *,pop*200>=201*prior x,(pop-residual)*200>=201*prior y FROM t)
        SELECT SUM(x),SUM(x AND NOT y),SUM(y AND NOT x),COUNT(DISTINCT CASE WHEN x<>y THEN county END),SUM(prior*(x<>y))*1./SUM(prior) FROM a""",
    )

    changes = [(g[0].state, g[-1].pop - g[0].prior, sum(r.migration for r in g)) for g in regions.values()]
    a = [
        (sum(max(0, x) for _, x, m in g), sum(max(-x, 0) for _, x, m in g))
        for g in groups(changes, lambda r: r[0]).values()
    ]
    need = sum(n for n, v in a)
    free = sum(min(n, v) for n, v in a)
    t.task(
        12,
        "state county year prior pop migration",
        intro
        + "从2011年的 prior 取2010年7月人数。当时按每人一份配置可搬迁服务设备，到2020年7月一次重配，不考虑过渡期。migration 是止于当年7月的全年净迁移人数。"
        "报禁止跨县重配时新增需求 gross（逐县十年净增量正部之和）、仅允许州内调拨时最多可复用的设备数 reused、允许全国调拨相对仅州内可再省的新增数 extra。"
        "另报十年累计净迁移≤0但人口增加的县数 exceptions 及其新增需求占 gross 比例 share（小数）。"
        "若州内调拨能消化 gross 至少一成就启动物流可行性研究。判断、解释为何按州配对供需、净迁移为何不足以单独预测需求，并给一个实地检验最大复用量是否可实现的方案。",
        [
            "按州内复用占比作决策。",
            "说明州内可复用量同时受州内闲置和新增需求约束。",
            "解释净迁移之外的人口变化来源。",
            "说明一种现实调拨约束和实际核查或试点测量方法。",
        ],
        dict(
            gross=need,
            reused=free,
            extra=min(need, sum(v for n, v in a)) - free,
            exceptions=sum(m <= 0 < x for _, x, m in changes),
            share=sum(x for _, x, m in changes if m <= 0 < x) / need,
        ),
        """WITH d AS (SELECT state,county,SUM(pop-prior) v,SUM(migration) m FROM t GROUP BY state,county),
        a AS (SELECT state,SUM(MAX(v,0)) n,MAX(SUM(v),0) k,SUM(m<=0 AND v>0) c,SUM((m<=0)*MAX(v,0)) x,SUM(v) v FROM d GROUP BY state)
        SELECT SUM(n),SUM(n-k),SUM(k)-MAX(SUM(v),0),SUM(c),SUM(x)*1./SUM(n) FROM a""",
    )


def qcew():
    fields = ["month1_emplvl", "month2_emplvl", "month3_emplvl", "qtrly_estabs", "avg_wkly_wage"]
    t = table(
        "qcew.csv",
        "state county jan feb mar sites pay dj df dm ds dp",
        (
            (
                int(r["area_fips"][:2]),
                int(r["area_fips"]),
                *(int(r[k]) for k in fields),
                *(int(r["oty_" + k + "_chg"]) for k in fields),
            )
            for r in read("qcew.csv")
            if r["agglvl_code"] == "70"
            and int(r["area_fips"][:2]) <= 56
            and not r["area_fips"].endswith("999")
            and not r["disclosure_code"]
            and not r["oty_disclosure_code"]
        ),
    )
    rows = t.rows
    intro = "美国2023年一季度全行业，每县一行，d开头是相应本期值减去年同期值。"
    picks = [r for r in rows if 100 * r.dm >= 3 * (r.mar - r.dm)]

    def qualifies(r):
        return 100 * r.dj >= 3 * (r.jan - r.dj) and 100 * r.df >= 3 * (r.feb - r.df)

    false = [r for r in picks if not qualifies(r)]
    t.task(
        13,
        "county jan feb mar dj df dm",
        intro
        + "jan、feb、mar 为1至3月岗位数，dj、df、dm 为对应同比增量。简易扩班名单只要求3月同比增长率≥3%，稳健名单要求三个月各自均达此线。"
        "报简易名单县数 quick、稳健名单县数 steady、只上简易名单且至少一个月岗位同比减少的县数 reverse、只上简易名单的县所占简易名单3月岗位比例 weight、两名单所覆盖的3月同比新增岗位合计差额 lost（简易减稳健）。"
        "若 weight 大于0.2就停止只看3月。说明是否停止、为何看同比而非环比、为何三个月仍不足以确认长期需求，并设计下一季度独立复核标准。",
        [
            "按岗位权重作出决定。",
            "说明与上年同期比较可以减弱规律性季节差异。",
            "说明三个月可能受暂时冲击等短期影响。",
            "给出下季度再检验名单的具体量化标准。",
        ],
        dict(
            quick=len(picks),
            steady=len(picks) - len(false),
            reverse=sum(min(r.dj, r.df) < 0 for r in false),
            weight=sum(r.mar for r in false) / sum(r.mar for r in picks),
            lost=sum(r.dm for r in false),
        ),
        """WITH x AS (SELECT *,MIN(103*dj-3*jan,103*df-3*feb)<0 bad FROM t WHERE 103*dm>=3*mar)
        SELECT COUNT(*),SUM(NOT bad),SUM(bad AND MIN(dj,df)<0),SUM(bad*mar)*1./SUM(mar),SUM(bad*dm) FROM x""",
    )

    margin = [(100 * r.pay - 105 * (r.pay - r.dp), r) for r in rows]
    uncertain = [r for m, r in margin if -102.5 <= m < 102.5]
    t.task(
        14,
        "county pay dp mar",
        intro + "pay 是平均周薪（美元整数），dp 是公布的美元增量，令去年基数=pay−dp。按今年周薪≥去年1.05倍标记。"
        "做情景审计，允许今年与去年周薪各独立落在对应整数上下0.50美元的闭区间，mar 是3月岗位数。"
        "报整数点估计达标县数 point、所有组合都达标的县数 certain、至少一种组合能达标的县数 possible、可翻转县中点估计已达标数 included、全部可翻转县占全表岗位比例 exposure（小数）。"
        "若 exposure 超过0.01就先索取高精度数据。判断、说明最不利组合如何取、为什么这是边界而非概率区间，并说明拿到未舍入数据后怎样验证。",
        [
            "按翻转县岗位占比作出决定。",
            "解释本期取下界且基期取上界是最不利情形。",
            "说明没有假设或估计误差概率分布，属于情景界。",
            "给出用未舍入值重算并检查翻转或界限的具体方法。",
        ],
        dict(
            point=sum(m >= 0 for m, r in margin),
            certain=sum(m >= 102.5 for m, r in margin),
            possible=sum(m >= -102.5 for m, r in margin),
            included=sum(r.dp * 105 >= 5 * r.pay for r in uncertain),
            exposure=sum(r.mar for r in uncertain) / sum(r.mar for r in rows),
        ),
        """WITH a AS (SELECT *,pay*20>=(pay-dp)*21 p,(2*pay-1)*20>=(2*(pay-dp)+1)*21 lo,
        (2*pay+1)*20>=(2*(pay-dp)-1)*21 hi FROM t)
        SELECT SUM(p),SUM(lo),SUM(hi),SUM(p AND lo<>hi),1.*SUM((lo<>hi)*mar)/SUM(mar) FROM a""",
    )

    both = [r for r in rows if r.ds > 0 and r.dm > 0]
    shrinking = [r for r in both if r.dm * r.sites < r.ds * r.mar]
    t.task(
        15,
        "state county mar sites dm ds",
        intro
        + "sites 是本季经营场所数，mar 是3月岗位数，ds 与 dm 为相应同比增量。检验‘两者齐增意味着每场所岗位也增加’。"
        "两者都严格增加的县作样本，报县数 n、其中每场所岗位数严格下降的县数 thinner、出现这种反例的不同州数 spread。"
        "逐县固定去年每场所岗位数乘以今年场所数得预测值。报样本预测合计减实测合计 gap、仅对反例县将预测减实测求和 deficit，单位岗位不取整。"
        "若反例占样本至少1/4则放弃齐增作为普遍扩编信号。说明判断、解释场所和岗位相对增速如何导致反例、为何这不等于既有场所裁员，给出直接验证既有场所扩编所需的追踪设计。",
        [
            "按县数比例判断是否放弃。",
            "指出场所增长率高于岗位增长率会拉低比值。",
            "解释场所进入退出或构成变化不等于存续单位裁员。",
            "提出跨期匹配同一批存续场所，比较岗位变化。",
        ],
        dict(
            n=len(both),
            thinner=len(shrinking),
            spread=len({r.state for r in shrinking}),
            gap=math.fsum(r.sites * (r.mar - r.dm) / (r.sites - r.ds) - r.mar for r in both),
            deficit=math.fsum(r.sites * (r.mar - r.dm) / (r.sites - r.ds) - r.mar for r in shrinking),
        ),
        """WITH a AS (SELECT state,1.0*(ds*mar-dm*sites)/(sites-ds) x FROM t WHERE ds>0 AND dm>0)
        SELECT COUNT(*),SUM(x>0),COUNT(DISTINCT CASE WHEN x>0 THEN state END),SUM(x),SUM(MAX(0,x)) FROM a""",
    )


def tests():
    with ZipFile(RAW / "epa.xlsx") as x:
        shared = ["".join(a.itertext()).strip() for a in ET.fromstring(x.read("xl/sharedStrings.xml"))]
        ids = {}
        with x.open("xl/worksheets/sheet1.xml") as sheet:
            for _, row in ET.iterparse(sheet):
                if not row.tag.endswith("}row"):
                    continue
                r = {}
                for cell in row:
                    v = cell.findtext("{*}v")
                    if v:
                        r[re.match("[A-Z]+", cell.get("r"))[0]] = shared[int(v)] if cell.get("t") == "s" else v
                row.clear()
                if r.get("AL") not in ("FTP", "HWY") or (r["AJ"], r["AC"], r["BK"], r["AU"]) != (
                    "61",
                    "No",
                    "N",
                    "MPG",
                ):
                    continue
                if float(r.get("AO", 0)) <= 0 or float(r.get("AT", 0)) <= 0:
                    continue
                key = tuple(r[c] for c in "C F G AJ V".split())
                yield (
                    ids.setdefault(key, len(ids) + 1),
                    int(r["AL"] == "HWY"),
                    int(r["V"]),
                    float(r["AO"]),
                    float(r["AT"]),
                )


def cars():
    t = table("epa.xlsx", "config highway weight co2 mpg", tests())
    strata = groups(t.rows, lambda r: (r.config, r.highway))
    intro = "美国EPA 2024车型Tier 2标准汽油试验，config 为试验车配置键（含等效试验重量），highway=0 是FTP、1 是HWY。同键同工况可有多次试验。"
    pairs = [
        (avg(r.mpg for r in g), avg(r.mpg for r in strata[c, 1]))
        for (c, h), g in strata.items()
        if h == 0 and (c, 1) in strata
    ]
    costs = [(60 / x + 40 / y, 100 / (0.6 * x + 0.4 * y)) for x, y in pairs]
    t.task(
        16,
        "config highway mpg",
        intro + "mpg 为英里/美制加仑。只保留两工况齐全的配置，先分别取配置在各工况的 mpg 算术均值。"
        "每配置行驶100英里，其中FTP对应60英里、HWY对应40英里。方案一逐段算加仑再加，方案二先按里程权重平均两工况 mpg，再用100除以它。"
        "报配置数 pairs、配置等权平均耗油分段法 proper 与先平均法 shortcut（加仑）、两法相差占分段法的比例 bias（分段法减先平均法，差额除以分段法均值，用小数）、先平均法少报超过0.1加仑的配置数 large。"
        "相对偏差绝对值大于1%即停用方案二。判断、解释偏差方向和原因、指出为何不能直接外推市场车队，并说明怎样用行驶日志验证。",
        [
            "按1%阈值判断。",
            "解释耗油取里程除以效率，倒数非线性使先平均效率偏低估耗油。",
            "说明试验配置等权与真实行驶里程或车型占比存在差别。",
            "日志验证包含实测耗油和相同路程或工况条件下的预测比较。",
        ],
        dict(
            pairs=len(pairs),
            proper=avg(x for x, y in costs),
            shortcut=avg(y for x, y in costs),
            bias=1 - math.fsum(y for x, y in costs) / math.fsum(x for x, y in costs),
            large=sum(x - y > 0.1 for x, y in costs),
        ),
        """WITH a AS (SELECT config,highway,AVG(mpg) v FROM t GROUP BY config,highway),
        b AS (SELECT config,SUM((60-20*highway)/v) x,10000./SUM((60-20*highway)*v) y FROM a GROUP BY config HAVING COUNT(*)=2)
        SELECT COUNT(*),AVG(x),AVG(y),SUM(x-y)/SUM(x),SUM(x-y>0.1) FROM b""",
    )

    reps = [[r.co2 for r in g] for g in strata.values() if len(g) > 1]
    df = sum(len(g) - 1 for g in reps)
    sd = math.sqrt(math.fsum(math.fsum((x - avg(g)) ** 2 for x in g) for g in reps) / df)
    t.task(
        17,
        "config highway co2",
        intro
        + "co2 为二氧化碳克/英里。检验‘单次测定可区分相差10克/英里的配置’的精度前提。按配置×工况分组，仅取至少两条记录的组。"
        "报组数 cells、组内自由度合计 df（各组样本量减一再加总）、合并组内标准差 pooled（各组离均差平方和合并除 df 再开方）、近似重复性限 limit=1.96×√2×pooled、组内极差超过10的组数 wide。"
        "只有 limit≤10 才通过精度门槛。给判断，说明根号2由来、合并重复性限的一个分布或方差假设、重复组选择偏差怎样影响推广，并设计补测。",
        [
            "按重复性限判断精度前提。",
            "说明独立同方差测量之差的方差相加。",
            "说明采用近似正态或各组方差可合并等必要假设。",
            "解释选择重复组的偏差并给出能覆盖其他配置的补测。",
        ],
        dict(
            cells=len(reps),
            df=df,
            pooled=sd,
            limit=1.96 * math.sqrt(2) * sd,
            wide=sum(max(g) - min(g) > 10 for g in reps),
        ),
        """WITH x AS (SELECT config,highway,COUNT(*) n,SUM(co2*co2)-SUM(co2)*AVG(co2) q,MAX(co2)-MIN(co2) w
        FROM t GROUP BY config,highway HAVING COUNT(*)>1),s AS (SELECT COUNT(*) k,SUM(n-1) d,root(SUM(q)/SUM(n-1)) v,SUM(w>10) a FROM x)
        SELECT k,d,v,1.96*root(2)*v,a FROM s""",
    )

    slopes = [(g[0].weight, avg(r.co2 * r.mpg for r in g)) for g in strata.values()]
    light = [x for w, x in slopes if w < 4500]
    heavy = [x for w, x in slopes if w >= 4500]
    k = avg(light)
    t.task(
        18,
        "config highway weight co2 mpg",
        intro
        + "要从燃效 mpg（英里/美制加仑）估算 co2（克/英里）。逐行用两者乘积作隐含排放因子，再按配置×工况取均值，以这些组为等权单位。"
        "weight 是等效试验重量（磅）。用低于4500磅的组均值之算术平均估计固定系数 factor（克/加仑），仅在其余组验证。"
        "报验证组数 n、验证组因子比 factor 高出的平均值 delta（可负）、组级预测误差 factor−组因子的均方根 rmse、误差绝对值>100克/加仑的验证组比例 tail（小数）。"
        "若 rmse≤100 且 tail≤0.05 则接受迁移。给出判断和量纲推导，说明同次测试两指标共享计算信息的风险，并设计独立验证系数的测量方案。",
        [
            "按两个阈值对迁移作判断。",
            "说明克/英里与英里/加仑相乘消去里程。",
            "指出两项可能共享原始测量或换算，吻合未必是独立证据。",
            "说明如何独立测量燃油量与排放量或等效独立验证。",
        ],
        dict(
            factor=k,
            n=len(heavy),
            delta=avg(heavy) - k,
            rmse=math.sqrt(avg((x - k) ** 2 for x in heavy)),
            tail=avg(abs(x - k) > 100 for x in heavy),
        ),
        """WITH a AS (SELECT config,highway,MAX(weight) w,AVG(co2*mpg) v FROM t GROUP BY config,highway),
        p AS (SELECT AVG(v) k FROM a WHERE w<4500)
        SELECT MAX(k),COUNT(*),AVG(v-k),root(AVG((v-k)*(v-k))),AVG(ABS(v-k)>100) FROM p,a WHERE w>=4500""",
    )


def schools():
    keys = "V33 TOTALREV TFEDREV TCURELSC TCURINST TCAPOUT".split()
    t = table(
        "school.txt",
        "district state students revenue federal current teaching capital",
        (
            (i, int(r["STATE"]), *(int(r[k]) for k in keys))
            for i, r in enumerate(read("school.txt"), 1)
            if min(int(r[k]) for k in ("V33", "TOTALREV", "TCURELSC")) > 0
        ),
    )
    rows = t.rows
    intro = "美国2021财年学区截面，每区一行，students 为学生数，表内经费单位千美元。"
    n = z = 0
    budget = 10_000_000
    for r in sorted(rows, key=lambda r: r.current / r.students):
        if (z + budget) * r.students <= n * r.current:
            break
        z += r.current
        n += r.students
    floor = (z + budget) * 1000 / n
    top = [r for r in rows if r.students * 12000 > 1000 * r.current]
    t.task(
        19,
        "district students current",
        intro
        + "current 是经常支出。新增100亿美元不可削减原支出，允许连续金额，目标是使全体学区最低生均经常支出最大，补助可按区自由分配。"
        "报可达到的最高统一底线 floor（美元/生）、为达到该线必须获补的区数 districts 及所覆盖学生数 students；另报若改保底12000美元/生的总补助 need（千美元）和不足部分 gap（相对现有新增预算，千美元，最小0）。"
        "判断预算能否保12000，解释如何证明最高底线可行且不可再抬高、为何相同生均金额未必对应同等服务，并提出验证实际服务差距的指标及比较设计。",
        [
            "据预算与需求判断12000目标。",
            "说明低于底线的差额补齐恰用完预算，再抬高就超支。",
            "给出具体成本或需求差异解释。",
            "列出服务结果指标及可执行的学区间或跨期比较。",
        ],
        dict(
            floor=floor,
            districts=len([r for r in rows if r.current * 1000 < floor * r.students]),
            students=n,
            need=sum(12 * r.students - r.current for r in top),
            gap=max(0, sum(12 * r.students - r.current for r in top) - budget),
        ),
        """WITH v AS (SELECT *,1.0*current/students p FROM t),
        a AS (SELECT (10000000.+SUM(current) OVER w)/SUM(students) OVER w u FROM v WINDOW w AS (ORDER BY p)),
        m AS (SELECT MIN(u) b FROM a)
        SELECT 1000*MAX(b),SUM(p<b),SUM(students*(p<b)),SUM(MAX(0,students*12-current)),MAX(0,SUM(MAX(0,students*12-current))-10000000) FROM v,m""",
    )

    def gap(r):
        return 4 * (r.current - r.revenue) + r.federal

    balanced = [r for r in rows if r.revenue >= r.current]
    cross = [r for r in balanced if gap(r) > 0]
    t.task(
        20,
        "district revenue federal current capital",
        intro
        + "收入 revenue 已含联邦收入 federal，经常支出 current，不含资本开支 capital。只纳入 revenue≥current 的学区。在联邦收入下调25%且其他收入不变时评估经常支出保障。"
        "报纳入区数 n、变为收入严格低于经常支出的区数 exposed、这些区合计不足额 shortfall；"
        "若政策另拟按每区当年资本开支的10%设该区外部补助上限，区间不能挪用，报给足所需且不超上限后的合计剩余缺口 residual 和仍有缺口区数 openCount。"
        "金额都用千美元。若剩余不超过原不足额一半才进入试点。判断，解释为什么先合并上限会乐观、为什么这里不等于可动用现金，并提出执行前的凭证核查。",
        [
            "按剩余相对原缺口作出试点判断。",
            "说明不同区的多余上限不能抵补他区不足。",
            "指出收入支出统计不体现可用现金的具体原因，如款项受限或到账时点。",
            "提出可检查实际可用性或补助依据的凭证及核查内容。",
        ],
        dict(
            n=len(balanced),
            exposed=len(cross),
            shortfall=sum(gap(r) for r in cross) / 4,
            residual=sum(max(0, 5 * gap(r) - 2 * r.capital) for r in cross) / 20,
            openCount=sum(5 * gap(r) > 2 * r.capital for r in cross),
        ),
        """WITH a AS (SELECT current-revenue+federal/4.0 v,capital/10.0 c FROM t WHERE current<=revenue)
        SELECT COUNT(*),SUM(v>0),SUM(MAX(v,0)),SUM(MAX(v-c,0)),SUM(v>c) FROM a""",
    )

    pairs = [(r.teaching / r.current, r.current) for r in rows]
    state = groups(rows, lambda r: r.state)
    naive = avg(p for p, x in pairs)
    obs = sum(r.teaching for r in rows) / sum(r.current for r in rows)
    equal = avg(sum(r.teaching for r in g) / sum(r.current for r in g) for g in state.values())
    t.task(
        21,
        "state district teaching current",
        intro + "教学支出 teaching 是经常支出 current 的一部分。董事会想用‘典型学区’的教学份额代替全体经费流向。"
        "报各区教学份额算术均值 districtMean、全表教学合计/经常合计 pooled、先按州求合计比再州等权平均 stateMean（均用小数）。"
        "进一步将 pooled−districtMean 写成每区份额与经常支出额的总体协方差 cov 除以平均经常支出额，报 cov（分母区数，单位千美元）和上述差值的百分点数 gapPP。"
        "若 |gapPP|≥0.5 则要求分别披露。给判断，说明协方差符号的意义及哪种口径回答每一美元流向、为何这不能衡量教学质量，提出质量验证。",
        [
            "按百分点门槛判断。",
            "解释协方差方向对应大额学区的教学份额倾向，并指出 pooled 衡量每美元。",
            "指出支出比例和教学质量之间的具体缺口。",
            "提出现实教学结果指标及比较办法。",
        ],
        dict(
            districtMean=naive,
            pooled=obs,
            stateMean=equal,
            cov=avg((p - naive) * x for p, x in pairs),
            gapPP=100 * (obs - naive),
        ),
        """WITH a AS (SELECT *,1.*teaching/current p FROM t), b AS (SELECT state,1.*SUM(teaching)/SUM(current) p FROM t GROUP BY state)
        SELECT AVG(p),AVG(teaching)/AVG(current),(SELECT AVG(p) FROM b),AVG(teaching)-AVG(p)*AVG(current),100*(AVG(teaching)/AVG(current)-AVG(p)) FROM a""",
    )


def college():
    keys = "CHG2AY0 CHG2AY1 CHG2AY2 CHG2AY3 CHG2AT2 CHG2AT3 CHG2AF2 CHG2AF3 CHG5AY3 CHG6AY3 CHG7AY3 CHG8AY3".split()
    t = table(
        "ipeds.zip",
        "campus y18 y19 y20 y21 tuition20 tuition21 fees20 fees21 dorm dormOther rent rentOther",
        (
            (i, *(int(r[k]) if r["X" + k] == "R" else None for k in keys))
            for i, r in enumerate(read("ipeds.zip", "ic2021_ay.csv"), 1)
        ),
    )
    intro = "美国高校公布的首次全日制本科生年度费用（美元），一校一行，空白不补，只保留所列金额齐全的学校。"
    frozen = [r for r in t.rows if None not in r[5:9] and r.tuition20 == r.tuition21]
    diffs = [r.fees21 - r.fees20 for r in frozen]
    t.task(
        22,
        "campus tuition20 tuition21 fees20 fees21",
        intro
        + "核对‘学费冻结即可保证校内收费不涨’。tuition 是州内学费，fees 是州内必缴杂费，20与21代表2020和2021秋季开始的学年。只看学费完全相等的学校。"
        "报校数 frozen、学杂合计上涨校数 raised、上涨超过上一学年学杂合计2%的校数 above、每校假定一人时只补涨价不回收降价的总补偿 budget、允许校际涨跌互抵的总净变化 net（有符号）。"
        "判断保证是否成立、为何两项预算口径不同、为何不能据此断定学校主动转移收费，并列出可检验转移意图的额外记录及核对方式。",
        [
            "以反例数判断保证是否成立。",
            "解释只补正差额与可抵消降价的净变化不同。",
            "指出其他可导致杂费变化的原因或缺少因果证据。",
            "给出可核实定价动因的记录及核对方式。",
        ],
        dict(
            frozen=len(frozen),
            raised=sum(x > 0 for x in diffs),
            above=sum(50 * x > r.tuition20 + r.fees20 for x, r in zip(diffs, frozen)),
            budget=sum(max(0, x) for x in diffs),
            net=sum(diffs),
        ),
        """WITH a AS (SELECT tuition20+fees20 a,tuition21+fees21 b FROM t WHERE tuition20=tuition21 AND fees20+fees21 IS NOT NULL)
        SELECT COUNT(*),SUM(b>a),SUM(50*b>51*a),SUM(MAX(0,b-a)),SUM(b-a) FROM a""",
    )

    pairs = [(r.rent - r.dorm, r.rentOther - r.dormOther) for r in t.rows if None not in r[9:]]
    both = sorted(x + y for x, y in pairs)
    t.task(
        23,
        "campus dorm dormOther rent rentOther",
        intro + "2021—22学年校内食宿 dorm、校外不与家人同住的食宿 rent，各自其他开销 dormOther、rentOther。"
        "住宿建议的比较单位是同一所学校，差额统一为校外减校内。报配对学校数 n、食宿差额均值 roomGap、加上其他开销后总差额的中位数 median（偶数取中间两数均值）、食宿单项校外较低但加其他开销后校外严格较高的校数 reversed、总差额≤−500的校数 saved。"
        "若 saved 占配对学校过半才普遍建议校外住宿。判断、解释两种费用排序为何会反转、说明配对完整性对推广的限制，并给出实际成本验证。",
        [
            "按至少节省500美元的校数是否过半判断。",
            "解释校外其他开销差可超过食宿节省。",
            "指出配对排除学校的潜在系统差异。",
            "给出可比较校内外实际花费的资料和方法。",
        ],
        dict(
            n=len(pairs),
            roomGap=avg(x for x, y in pairs),
            median=(both[(len(both) - 1) // 2] + both[len(both) // 2]) / 2,
            reversed=sum(x < 0 < x + y for x, y in pairs),
            saved=sum(x <= -500 for x in both),
        ),
        """WITH a AS (SELECT rent-dorm x,rent+rentOther-dorm-dormOther v FROM t WHERE dorm+dormOther+rent+rentOther IS NOT NULL),
        b AS (SELECT *,ROW_NUMBER() OVER(ORDER BY v) i,COUNT(*) OVER() n FROM a)
        SELECT COUNT(*),AVG(x),AVG(CASE WHEN ABS(2*i-n-1)<=1 THEN v END),SUM(x<0 AND v>0),SUM(v<=-500) FROM b""",
    )

    panels = [r[1:5] for r in t.rows if None not in r[1:5]]
    capped = [v for v in panels if 100**3 * v[-1] <= 103**3 * v[0]]
    within = [v for v in capped if all(100 * y <= 103 * x for x, y in zip(v, v[1:]))]
    excess = [max(0, 100 * y - 103 * x) for v in capped for x, y in zip(v, v[1:])]
    t.task(
        24,
        "campus y18 y19 y20 y21",
        intro
        + "y18到y21为2018到2021秋季开始的四学年州内学杂费合计。比较两种限涨承诺，甲只要求末年不超过首年×1.03³，乙要求每年都不超过上年实价×1.03。"
        "报完整学校数 n、满足甲和满足乙的校数 terminal 和 annual；仅在满足甲学校中，报超过乙年度线的校年数 breaches、逐校逐年超额正部之和 compensation（一校一年一人，不因补偿调整以后基数）。"
        "若甲合格校中有超过5%不符合乙，就不接受甲替代乙。判断、解释两规则的单向蕴含及反向为何可能失效、说明报价与个人净支付的区别，提出核查真实续读负担的设计。",
        [
            "按不符合乙的校数占甲比例作替代判断。",
            "说明年年合格连乘必过终点，终点允许年度涨跌互抵。",
            "说明资助、费率锁定等使公布价与净支付可能不同。",
            "提出跟踪同一批续读者或等效的实际负担比较设计。",
        ],
        dict(
            n=len(panels),
            terminal=len(capped),
            annual=len(within),
            breaches=sum(x > 0 for x in excess),
            compensation=sum(excess) / 100,
        ),
        """WITH a AS (SELECT *,y21*1000000<=y18*1092727 ok FROM t WHERE y18+y19+y20+y21 IS NOT NULL),
        b AS (SELECT campus,ok,100*y19-103*y18 x FROM a UNION ALL SELECT campus,ok,100*y20-103*y19 FROM a UNION ALL SELECT campus,ok,100*y21-103*y20 FROM a),
        c AS (SELECT campus,ok,MAX(x)<=0 good,SUM(x>0) k,SUM(MAX(0,x)) v FROM b GROUP BY campus,ok)
        SELECT COUNT(*),SUM(ok),SUM(good),SUM(k*ok),SUM(v*ok)/100. FROM c""",
    )


def municipal():
    values = defaultdict(dict)
    with ZipFile(RAW / "local.zip") as z:
        for line in z.open("2022_Individual_Unit_files/2022FinEstDAT_07152026modp.txt"):
            item = line[12:15].decode()
            if line[2:3] == b"2" and item in ("T01", "T09", "A91", "E91", "A80", "E80"):
                assert item not in values[line[:12]]
                values[line[:12]][item] = int(line[15:27]), int(line[31:32] == b"R")

    def sample(columns, names):
        return table(
            "local.zip",
            "town " + names,
            (
                (i, *(v[k][0] for k in columns), int(all(v[k][1] for k in columns)))
                for i, v in enumerate(values.values(), 1)
                if all(k in v and v[k][0] > 0 for k in columns)
            ),
        )

    t = sample(["T01", "T09"], "property sales reported")
    intro = "美国2022财年市镇，金额千美元，一镇一行，所列金额均为正，reported=1 表示全部所列金额直接报告。"
    rows = [r for r in t.rows if r.reported]

    def losses(r):
        return 2 * r.property + 12 * r.sales, 6 * r.property + 3 * r.sales

    x, y = zip(*(losses(r) for r in rows))
    pool = max(sum(x), sum(y))
    own = sum(max(a, b) for a, b in zip(x, y))
    t.task(
        25,
        "town property sales reported",
        intro
        + "仅用 reported=1。property 为财产税，sales 为一般销售税。考虑两个互斥且所有镇同步的税收减少情景，甲分别损失2%和12%，乙分别损失6%和3%。"
        "报甲损失严格更大的镇数 towns、全体甲乙合计损失 shockA 和 shockB、各镇各自预留较大损失再相加的金额 local、一个可无成本即时跨镇调拨的统一准备金按足够覆盖任一情景的最低金额配置，相对 local 的节约额 savings。"
        "按金额选更节约的办法，说明为什么逐镇取大与总体取大不同、若各镇冲击组合不受限制会怎样，以及怎样用历史资料检验同步情景假设。",
        [
            "按金额判断统筹或本地方案。",
            "说明不同税源比重使各镇最坏情景可以不同。",
            "说明若任意组合，各镇最坏可同时发生，统筹节约可能消失。",
            "用分镇同期历史变动说明如何检验同步情景。",
        ],
        dict(
            towns=sum(a > b for a, b in zip(x, y)),
            shockA=sum(x) / 100,
            shockB=sum(y) / 100,
            local=own / 100,
            savings=(own - pool) / 100,
        ),
        """WITH a AS (SELECT 2*property+12*sales x,6*property+3*sales y FROM t WHERE reported=1)
        SELECT SUM(x>y),SUM(x)/100.,SUM(y)/100.,SUM(MAX(x,y))/100.,(SUM(MAX(x,y))-MAX(SUM(x),SUM(y)))/100. FROM a""",
    )

    t = sample(["A91", "E91"], "income cost reported")
    r = [x for x in t.rows if x.reported]
    u = [x for x in t.rows if not x.reported]
    deficit = sum(x.cost > x.income for x in r)
    t.task(
        26,
        "town income cost reported",
        intro
        + "income 为供水公用事业收入，cost 为当期运营支出，收入严格低于支出算未覆盖。对 reported=0 的镇只信成员资格，不信账面是否覆盖。"
        "报全表按账面未覆盖的镇比例 observed、仅直接报告镇中的比例 direct、放开其他镇状态后的全表未覆盖比例最小值 lower 和最大值 upper，均用小数。"
        "再报要让全表真实比例严格超过25%，至少需多少非直接报告镇未覆盖 required（已超取0，不可能取−1）。"
        "判断能否确认已超过25%，解释上下界怎样取得、直接报告组为何未必能代表其他镇，设计能缩窄区间的抽查。",
        [
            "依据上下界说明是否能确认超过四分之一。",
            "明确两端对应所有非直接报告镇全部覆盖或全部不覆盖。",
            "提出可能使报告状态与覆盖状态相关的原因。",
            "给出核查非直接报告镇及用核实结果收缩不确定性的做法。",
        ],
        dict(
            observed=avg(x.income < x.cost for x in t.rows),
            direct=deficit / len(r),
            lower=deficit / len(t.rows),
            upper=(deficit + len(u)) / len(t.rows),
            required=max(0, len(t.rows) // 4 + 1 - deficit) if len(t.rows) // 4 + 1 <= deficit + len(u) else -1,
        ),
        """WITH g AS (SELECT COUNT(*) n, SUM(income<cost) a,SUM(reported) d,SUM(reported*(income<cost)) m FROM t)
        SELECT a*1./n,m*1./d,m*1./n,1.-(d-m)*1./n,CASE WHEN 4*(m+n-d)<=n THEN -1 ELSE MAX(0,(n-4*m+4)/4) END FROM g""",
    )

    t = sample(["A91", "E91", "A80", "E80"], "water waterCost sewer sewerCost reported")
    pairs = [(r.water - r.waterCost, r.sewer - r.sewerCost) for r in t.rows if r.reported]
    hidden = [(a, b) for a, b in pairs if a + b >= 0 and min(a, b) < 0]
    t.task(
        27,
        "town water waterCost sewer sewerCost reported",
        intro
        + "仅看 reported=1，water 为供水收入，sewer 为排污收费，对应 Cost 后缀列为各自当期运营支出。逐项收入减运营支出为余额。"
        "报两项余额之和非负的镇数 merged、其中恰有一项余额为负的镇数 masked，并在这些被遮蔽镇中报排污项为负的镇数 sewerOnly、所有负余额绝对值合计 transfer、逐镇负余额绝对值占另一项正余额比例的最大值 peak（小数）。"
        "判断合并过线能否保证分项都过线，解释 peak 代表的调剂压力、为何即使分项都过线也不能保证长期可持续，并给一个核查调剂是否可行的具体步骤。",
        [
            "以被遮蔽镇判断合并条件是否充分。",
            "说明 peak 为最吃紧镇所需动用另一项结余的比例。",
            "指出未计资本、偿债、更新或其他影响持续性的成本风险。",
            "核查能否跨业务挪用的约束、资金可得性或其他实际条件。",
        ],
        dict(
            merged=sum(a + b >= 0 for a, b in pairs),
            masked=len(hidden),
            sewerOnly=sum(b < 0 for a, b in hidden),
            transfer=sum(-min(a, b) for a, b in hidden),
            peak=max(-min(a, b) / max(a, b) for a, b in hidden),
        ),
        """WITH a AS (SELECT water-waterCost w,sewer-sewerCost s FROM t WHERE reported=1 AND water+sewer>=waterCost+sewerCost)
        SELECT COUNT(*),SUM(w<0 OR s<0),SUM(s<0),SUM(ABS(MIN(0,w,s))),MAX(CASE WHEN w*s<0 THEN -1.0*MIN(w,s)/MAX(w,s) END) FROM a""",
    )


def geography():
    t = table(
        "gaz.zip",
        "state place land water latitude waterMi",
        (
            (
                int(r["GEOID"][:2]),
                i,
                int(r["ALAND"]),
                int(r["AWATER"]),
                float(r["INTPTLAT"]),
                float(r["AWATER_SQMI"]),
            )
            for i, r in enumerate(read("gaz.zip", "2020_Gaz_place_national.txt", "\t"), 1)
            if int(r["GEOID"][:2]) <= 56 and int(r["ALAND"]) > 0
        ),
    )
    intro = "美国2020年地名录，每个地方一行，逐行覆盖面积直接相加，不做空间去重。"
    rows = t.rows

    def factor(r):
        return 1 / math.cos(math.radians(r.latitude)) ** 2

    total = sum(r.land for r in rows)
    pixels = math.fsum(r.land * factor(r) for r in rows)
    polar = math.fsum(r.land * factor(r) for r in rows if r.latitude >= 60)
    t.task(
        28,
        "place land latitude",
        intro
        + "估算固定地图分辨率下的球面墨卡托制图工作量。land 为陆地平方米，latitude 是内部代表点纬度（度）。按每行陆地面积乘以 sec²(纬度)，即除以纬度余弦的平方，近似投影面积。"
        "报投影面积合计 proj（平方公里）、投影合计/原面积合计 ratio、各行倍数的算术均值 mean、高纬行（≥60度）所占原面积比例 rawShare 和投影面积比例 projectedShare（小数）。"
        "若以 mean 乘原面积合计会低估工作量，就否决这种简算法。判断，解释高纬权重为何变化、代表点近似何时失准，并给制图验证办法。",
        [
            "对比两种倍数判断是否低估并作决定。",
            "说明高纬余弦更小、面积倍率更大使其权重上升。",
            "指出单点近似忽略内部纬度跨度等具体偏差。",
            "给出用真实边界或实际瓦片工作量比较的验证。",
        ],
        dict(
            proj=pixels / 1e6,
            ratio=pixels / total,
            mean=avg(factor(r) for r in rows),
            rawShare=sum(r.land for r in rows if r.latitude >= 60) / total,
            projectedShare=polar / pixels,
        ),
        """WITH a AS (SELECT *,cosine(latitude*3.141592653589793/180) c FROM t), b AS (SELECT *,land/(c*c) v FROM a)
        SELECT SUM(v)/1000000,SUM(v)/SUM(land),AVG(v/land),SUM((latitude>=60)*land)*1./SUM(land),SUM((latitude>=60)*v)/SUM(v) FROM b""",
    )

    states = groups(rows, lambda r: r.state)
    restricted = [
        r for g in states.values() for r in sorted(g, key=lambda r: (-r.water, r.place))[: (len(g) + 49) // 50]
    ]
    top = sorted(rows, key=lambda r: (-r.water, r.place))[: len(restricted)]
    common = {r.place for r in top} & {r.place for r in restricted}
    gain = sum(r.water for r in top)
    with_quota = sum(r.water for r in restricted)
    t.task(
        29,
        "state place water",
        intro
        + "water 为水域面积平方米。测绘预算按对象等成本。方案甲每州选本州行数的2%向上取整（含零水域行确定名额），州内按 water 从大到小取满。方案乙相同总名额改成全国统一从大到小选。两者同面积均按 place 数字升序打破平局。"
        "报名额数 n、重叠对象数 overlap、乙未选中任何对象的州数 absent、两法覆盖的水域总平方公里 quota 和 globalArea（分别甲乙）、甲相对乙的面积机会成本 loss（少覆盖面积/乙覆盖面积，小数）。"
        "若必须每州有样本，选择符合条件且覆盖面积最大的方案。结合结果说明这种约束的代价、为何优选大水域不能代表所有对象，并建议怎样验证小水域制图质量。",
        [
            "按每州至少一个的约束选择合格方案。",
            "用面积差或比例说明地域约束的机会成本。",
            "解释优先大面积造成选择偏差，缺少小水域代表性。",
            "提出检验小水域精度的抽取方案和对照资料或指标。",
        ],
        dict(
            n=len(top),
            overlap=len(common),
            absent=len(states) - len({r.state for r in top}),
            quota=with_quota / 1e6,
            globalArea=gain / 1e6,
            loss=1 - with_quota / gain,
        ),
        """WITH x AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY state ORDER BY water DESC,place) i,COUNT(*) OVER(PARTITION BY state) n,
        ROW_NUMBER() OVER(ORDER BY water DESC,place) j FROM t),
        a AS (SELECT *,i<=(n+49)/50 yes FROM x),b AS (SELECT *,j<=SUM(yes) OVER() win FROM a)
        SELECT SUM(yes),SUM(yes AND win),COUNT(DISTINCT state)-COUNT(DISTINCT CASE WHEN win THEN state END),
        SUM(yes*water)/1e6,SUM(win*water)/1e6,1.-SUM(yes*water)*1./SUM(win*water) FROM b""",
    )

    def score(r):
        return r.waterMi * 2589988.110336

    true = sum(r.water >= 3000 for r in rows)
    misses = [r for r in rows if score(r) < 3000 <= r.water]
    unclear = [r for r in rows if score(r) - 1294.994055168 < 3000 <= score(r) + 1294.994055168]
    t.task(
        30,
        "place water waterMi",
        intro
        + "water 为水域平方米基准，waterMi 为保留三位小数的平方英里。档案筛选需识别水域≥3000平方米的对象。按1平方英里=2589988.110336平方米，将 waterMi 换算后直接和门槛比。"
        "报基准达标数 actual、换算法漏报数 missed、误报数 falsePos、漏报面积合计 lost（平方米）。另考虑 waterMi 上下各0.0005平方英里的闭区间（下限不低于零），报区间内既可能达标也可能不达标的行数 check、只对这些行改用基准后的误分类总数 remain。"
        "在要求本表零错误时选择直接换算或区间复查，解释误差如何出现、区间法依赖怎样的舍入假设，并给出迁移到新版前的验收检查。",
        [
            "根据本表错误数选择满足零错误的办法。",
            "说明粗单位量化可使门槛附近的值跨线。",
            "说明要求原值落在半个末位单位的误差界内，截断等情况可能失效。",
            "提出对新版用参考面积核查误差界或残留误分类的可执行检查。",
        ],
        dict(
            actual=true,
            missed=len(misses),
            falsePos=sum(r.water < 3000 <= score(r) for r in rows),
            lost=sum(r.water for r in misses),
            check=len(unclear),
            remain=sum(
                (score(r) >= 3000) != (r.water >= 3000)
                and not score(r) - 1294.994055168 < 3000 <= score(r) + 1294.994055168
                for r in rows
            ),
        ),
        """WITH a AS (SELECT water,water>=3000 ok,3000/2589988.110336-waterMi d FROM t),
        b AS (SELECT *,d>-.0005 AND d<=.0005 flag FROM a)
        SELECT SUM(ok),SUM(ok AND d>0),SUM(NOT ok AND d<=0),SUM(water*(ok AND d>0)),SUM(flag),SUM(NOT flag AND ok<>(d<=0)) FROM b""",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--offline", action="store_true", help="Require cached inputs in build/confirmation/systems/raw/"
    )
    args = parser.parse_args()
    RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda name: fetch(name, args.offline), SOURCES))
    for group in (business, energy, counties, qcew, cars, schools, college, municipal, geography):
        group()
    assert [q["id"] for q in ITEMS] == [f"s{i:02d}" for i in range(1, 31)]
    assert all(1 <= len(src["tables"]) <= 5 for src in SOURCES.values())
    for name, data in (("provenance", SOURCES), ("manifest", ITEMS)):
        (OUT / (name + ".json")).write_text(
            json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
    print(len(SOURCES), "sources,", len(ITEMS), "tasks,", sum(q["rows"] for q in ITEMS), "projected rows")


if __name__ == "__main__":
    main()
