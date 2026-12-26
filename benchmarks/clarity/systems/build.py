"""Rebuild the clarity applied-systems holdout. No third-party modules required."""

import argparse
import calendar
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
from collections import defaultdict, namedtuple
from concurrent.futures import ThreadPoolExecutor
from itertools import accumulate, combinations
from pathlib import Path
from statistics import mean, median
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3] / "build/clarity/systems"
RAW = OUT / "raw"
ITEMS, SOURCES = [], {}
PINS = {
    # Cube, survey, release archive size, SHA-256, domain. Codes identify independent surveys.
    "25100016": (
        2151,
        270424,
        "6143fa9f4e0d3f068c529bb3a672ac62c31ef51eb73dadac0a3ef803fda84998",
        "区域电力平衡",
    ),
    "25100057": (5210, 69403, "d14dc6def1d4963318e3fab7ab5972712a40278a6852d793dde20e5586d9e125", "储气调度"),
    "16100042": (2140, 18565, "ec2a062a1b023e2a17e0aa04adaa52d1b8f07896e34d7bb4cbbdf2856595d4e0", "建材供应链"),
    "23100253": (2701, 864398, "e1ec751bc1b2453a17f71063959c38b40435f928180323d048d882af9c838327", "机场运营"),
    "23100307": (2745, 14061, "8c24a08b08988a59964d30c30dbbc3af317aa49137b1ad99c99c9ce07f65750c", "城市客运"),
    "20100056": (
        2406,
        1257585,
        "0712efb763d9fb18ab8b5e9a2de9be3f5b32fbb4a0783c4eb5b9a09efeafa1dd",
        "零售与物流",
    ),
    "38100037": (5120, 7261, "a98c4a9fc1241c2246d5ef973ce4347ac4f0e46c4efaf0063ef3538f30c22518", "制造业用水"),
    "38100179": (2009, 94313, "3419de13bb21ab7916d6f1be85cceaef11f9f849b2831cc9de0e17d068e33148", "废物分流"),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fetch(cube, offline):
    _, size, pin, _ = PINS[cube]
    path = RAW / (cube + ".zip")
    url = f"https://www150.statcan.gc.ca/n1/tbl/csv/{cube}-eng.zip"
    if path.exists():
        data = path.read_bytes()
    elif offline:
        raise FileNotFoundError(path)
    else:
        try:
            with urllib.request.urlopen(url, timeout=90) as stream:
                data = stream.read(size + 1)
        except OSError:
            if not shutil.which("curl"):
                raise
            data = subprocess.check_output(
                [
                    "curl",
                    "--disable",
                    "--proto",
                    "=https",
                    "--fail",
                    "--silent",
                    "--show-error",
                    "--location",
                    "--max-time",
                    "150",
                    "--max-filesize",
                    str(size),
                    "--retry",
                    "2",
                    url,
                ]
            )
    if len(data) != size or sha(data) != pin:
        raise ValueError(f"Archive changed or damaged: {cube}")
    if not path.exists():
        path.write_bytes(data)


def read(cube, note):
    survey, size, pin, domain = PINS[cube]
    file = cube + ".zip"
    with ZipFile(RAW / file) as z:
        meta = z.read(cube + "_MetaData.csv").decode("utf-8-sig")
        metadata = list(csv.reader(meta.splitlines()[:2]))[1]
        title, key, former, url = metadata[:4]
        period = " to ".join(metadata[7:9])
        if key != cube or not re.search(rf'(?m)^"?{survey}"?,', meta):
            raise ValueError(cube)
        edition = "-".join(f"{n:02d}" for n in z.getinfo(cube + ".csv").date_time[:3])
        name = f"{title} · {cube[:2]}-10-{cube[4:]}-01"
        src = dict(
            domain=domain,
            sourceName=name,
            sourceId="clarity-systems-" + cube,
            survey=survey,
            formerCansim=former,
            archiveDate=edition,
            referencePeriod=period,
            url=url,
            download=f"https://www150.statcan.gc.ca/n1/tbl/csv/{cube}-eng.zip",
            license="Statistics Canada Open Licence",
            licenseUrl="https://www.statcan.gc.ca/en/terms-conditions/open-licence",
            attribution=f"Adapted from Statistics Canada, {name}, {period}. "
            "This does not constitute an endorsement by Statistics Canada of this product.",
            bytes=size,
            sha256=pin,
            transformation=note,
            tables=[],
        )
        SOURCES[file] = src
        with io.TextIOWrapper(z.open(cube + ".csv"), encoding="utf-8-sig") as stream:
            for r in csv.DictReader(stream):
                yield tuple(map(int, r["COORDINATE"].split("."))), int(r["REF_DATE"].replace("-", "")), r


def groups(rows, key):
    ans = defaultdict(list)
    for r in rows:
        ans[key(r)].append(r)
    return ans


def number(x):
    if not x:
        return None
    if re.fullmatch(r"-?\d+", x):
        return int(x)
    return float(x) if re.fullmatch(r"-?\d+\.\d+", x) else x


class Panel:
    """Rows keyed by original member coordinates. Absent observations remain blank."""

    def __init__(self, cube, keys, intro):
        self.src = SOURCES[cube + ".zip"]
        self.keys = keys.split()
        self.intro = intro
        self.rows = defaultdict(dict)

    def add(self, key, field, value):
        row = self.rows[key]
        if field in row:
            raise ValueError((key, field))
        row[field] = value

    def table(self, n, cols, lo, hi, keep=lambda k: True):
        self.tid = f"s{n:02d}"
        self.path = OUT / (self.tid + ".csv")
        self.columns = self.keys + cols.split()
        self.span = [lo, hi]
        row = namedtuple("Observation", self.columns)
        with self.path.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, lineterminator="\n")
            writer.writerow(self.columns)
            for key, data in sorted(self.rows.items()):
                if lo <= key[0] <= hi and keep(key):
                    writer.writerow([*key, *(data.get(c) for c in cols.split())])
        with self.path.open(encoding="utf-8", newline="") as stream:
            reader = csv.reader(stream)
            if next(reader) != self.columns:
                raise ValueError(self.tid)
            self.records = [row(*map(number, line)) for line in reader]
        return self.records

    def check(self, prompt, rules, ref, sql):
        """Re-read the delivered CSV into a separate SQLite implementation."""
        db = sqlite3.connect(":memory:")
        try:
            db.execute("CREATE TABLE t (" + ",".join(c + " NUMERIC" for c in self.columns) + ")")
            with self.path.open(encoding="utf-8", newline="") as stream:
                data = csv.reader(stream)
                next(data)
                db.executemany(
                    "INSERT INTO t VALUES (" + ",".join("?" for _ in self.columns) + ")",
                    (tuple(x or None for x in r) for r in data),
                )
            result = db.execute(sql).fetchall()
            if len(result) != 1 or len(result[0]) != len(ref):
                raise ValueError(self.tid)
            for (key, p), q in zip(ref.items(), result[0]):
                if (
                    q is None
                    or not math.isfinite(p)
                    or abs(p - q) > (0 if type(p) is int else 5e-7)
                    or key not in prompt
                ):
                    raise ValueError((self.tid, key, p, q))
        finally:
            db.close()
        text = (
            "按附件整表计算，区间含端点，空格或空单元格为缺失，比例报小数，中间不舍入。"
            + self.intro
            + prompt
            + "请在诊断中结合数值论证决策并回答上述问题。验证需"
            "明确独立参照、对照操作和能推翻关键假设的具体结果。"
            + "仅返回一个 JSON 对象，数值键为"
            + "、".join(ref)
            + "，另给字符串键 diagnosis，用中文写诊断。计数和代码给整数，其他值至少保留六位小数或给出精确值。"
        )
        rules[-1] = "需独立参照、对照操作和明确否决条件。例如" + rules[-1] + "检验同一主张的等效方案亦可。"
        data = self.path.read_bytes()
        if (
            not 0 < len(data) <= 12 * 1024**2
            or not 0 < len(self.records) <= 500000
            or not 4 <= len(ref) <= 7
            or len(rules) != 4
            or len(set(rules)) != 4
            or len(text) > 1500
        ):
            raise ValueError(self.tid)
        item = {k: self.src[k] for k in ("domain", "sourceId", "sourceName", "url")}
        item.update(
            id=self.tid,
            csv=self.path.name,
            rows=len(self.records),
            sha256=sha(data),
            question=text,
            questionSha256=sha(text.encode()),
            rubric=rules,
            expected=ref,
            tolerance={k: 0 if type(x) is int else 1e-6 for k, x in ref.items()},
        )
        self.src["tables"].append(
            dict(
                id=self.tid,
                rows=item["rows"],
                columns=self.columns,
                span=self.span,
                bytes=len(data),
                sha256=item["sha256"],
            )
        )
        ITEMS.append(item)


def power():
    cube = "25100016"
    data = list(
        read(cube, "Ten provinces, 2017–25. Pivot components 1,2,6,17 by original province coordinate.")
    )
    t = Panel(
        cube,
        "ym reg",
        "加拿大十省月表，ym为年月YYYYMM，reg为省码，单位MWh。gen为发电量（如列出），avail为区内可用电量。",
    )
    for (reg, k), ym, r in data:
        if 2 <= reg <= 11 and k in (1, 2, 6, 17):
            t.add((ym, reg), {1: "gen", 2: "recv", 6: "sent", 17: "avail"}[k], r["VALUE"])

    rows = t.table(1, "gen recv sent avail", 201701, 202512)
    gap = [(r.avail - r.gen - r.recv + r.sent, r.reg, r.ym) for r in rows]
    largest, reg, ym = min(gap, key=lambda x: (-abs(x[0]), x[1], x[2]))
    t.check(
        "recv为总受电、sent为总外送。要不要自动将每月avail替换为发电加受电减外送？"
        "定义残差为原avail减替换值。报绝对残差超过2的省月数 flags、全部残差代数和 net、绝对值之和 gross，"
        "绝对值最大一行的省码 region、年月 stamp 和有符号残差 peak，并列取省码小再年月早。"
        "若任一省月绝对残差超该行avail的0.1%，暂停自动替换，优先查最大行。结合本次是否发生正负抵消，解释总账抵消风险和仅凭闭合差能否锁定错误字段，给出一种可能的核算口径差异。"
        "验证方案请针对自动替换后可用量的准确性。",
        [
            "按逐行相对容差作出暂停与否的决定并定位最大绝对差所在省月。",
            "指出本表未出现异号抵消，但一般而言代数和可隐藏正负差错，不能只看合计。",
            "说明一个恒等式无法分辨受电、外送或可用量等哪项有误，给出一种合理口径差。",
            "对照独立边界计量和发电结算记录重建该省月的可用量，检验替换值。",
        ],
        dict(
            flags=sum(abs(d) > 2 for d, _, _ in gap),
            net=sum(d for d, _, _ in gap),
            gross=sum(abs(d) for d, _, _ in gap),
            region=reg,
            stamp=ym,
            peak=largest,
        ),
        """WITH a AS (SELECT reg,ym,avail-(gen+recv-sent) d FROM t),
           b AS (SELECT * FROM a ORDER BY abs(d) DESC,reg,ym LIMIT 1)
           SELECT sum(abs(a.d)>2),sum(a.d),sum(abs(a.d)),b.reg,b.ym,b.d FROM a,b""",
    )

    rows = t.table(2, "gen avail", 202301, 202512)
    deficits = {
        (r.ym, r.reg): max(0, r.avail - r.gen) / (24 * calendar.monthrange(r.ym // 100, r.ym % 100)[1])
        for r in rows
    }
    solo = sum(max(deficits[r.ym, g] for r in a) for g, a in groups(rows, lambda r: r.reg).items())
    same = {m: sum(deficits[m, r.reg] for r in a) for m, a in groups(rows, lambda r: r.ym).items()}
    m = max(same, key=same.get)
    t.check(
        "筹建可共享的外购备用池。以各省每月max(avail−gen,0)除以该公历月天数再除24作月均缺口功率，"
        "省间不以负缺口抵正缺口。报各省各自最大功率之和 separate、各月十省缺口功率之和的最大值 shared（MW）、"
        "后者最早发生年月 stamp、节省率 saving=1−shared/separate，以及峰月缺口最大省占当月总缺口的比例 top。"
        "节省率至少20%且top不超过0.55才立项。解释两种求峰顺序为何不同，以及为何月均估计不能承诺逐时保供。"
        "验证方案请针对按月均缺口确定的共享备用是否充足。",
        [
            "结合节省率和集中度两个门槛给出立项判断。",
            "指出先逐省取峰相当于叠加不同月份的峰值，共享利用错峰，后者不超过前者。",
            "说明正负小时差额或尖峰会被月内平均掩盖，月均缺口不能代表逐时需求。",
            "用独立逐时负荷及实发数据分别回放分省和共享方案，检验共享余量或集中风险。",
        ],
        dict(
            separate=solo,
            shared=same[m],
            stamp=m,
            saving=1 - same[m] / solo,
            top=max(v for (ym, _), v in deficits.items() if ym == m) / same[m],
        ),
        """WITH a AS (SELECT ym,reg,max(0,avail-gen)/24.0/
           cast(strftime('%d',date(printf('%04d-%02d-01',ym/100,ym%100),'+1 month','-1 day')) AS int) p FROM t),
           b AS (SELECT sum(x) s FROM (SELECT max(p) x FROM a GROUP BY reg)),
           c AS (SELECT ym,sum(p) z,max(p) w FROM a GROUP BY ym ORDER BY z DESC,ym LIMIT 1)
           SELECT s,z,ym,1-z/s,w/z FROM b,c""",
    )

    rows = t.table(3, "recv sent avail", 201901, 202512)
    loss = [max(0, 0.25 * r.recv - 0.15 * r.sent) for r in rows]
    w = max(zip(rows, loss), key=lambda x: x[1] / x[0].avail)
    t.check(
        "recv为受电量、sent为外送量。每个省月受电同时削减25%，发电与其他余额不变。"
        "可取消本省当月外送的至多15%，只抵自身当月损失，多余不跨期、不调给别省。"
        "报完全不取消时的总损失 base、尽量抵补后的损失总量 left、假设可跨省但不可跨月合并抵补时的剩余总损失 pool。"
        "另报各自抵补后损失占原avail的最大比例 worst 和该行省码 region，并列取小码。"
        "若各自抵补能挽回总损失至少一半且worst≤0.15，采用分省预案。解释合并估计的方向及同时减送可能引发的反馈。"
        "验证方案请针对取消外送能实际挽回多少受电损失。",
        [
            "结合挽回率和最大相对损失决定是否采用分省预案。",
            "说明先合并可让别省用掉本地多余抵补额，故合并剩余不高于各自剩余。",
            "指出一地外送可能就是另一地受电，独立削减和自由取消可能重复计算或转移短缺。",
            "用独立联络线记录或合同配对两端，比较允许和禁止取消的联动回放，检验挽回或最坏缺口。",
        ],
        dict(
            base=sum(r.recv for r in rows) * 0.25,
            left=sum(loss),
            pool=sum(
                max(0, sum(0.25 * r.recv - 0.15 * r.sent for r in a))
                for a in groups(rows, lambda r: r.ym).values()
            ),
            worst=w[1] / w[0].avail,
            region=w[0].reg,
        ),
        """WITH a AS (SELECT *,max(0,5*recv-3*sent) d FROM t),
           b AS (SELECT sum(max(0,x))/20.0 p FROM (SELECT sum(5*recv-3*sent) x FROM t GROUP BY ym)),
           c AS (SELECT d/20.0/avail q,reg k FROM a ORDER BY q DESC,k LIMIT 1)
           SELECT sum(recv)/4.0,sum(d)/20.0,p,q,k FROM a,b,c""",
    )

    rows = t.table(4, "gen avail", 201701, 202512)
    training = groups([r for r in rows if r.ym < 202301], lambda r: (r.reg, r.ym % 100))
    quota = {k: sorted(max(0, r.avail - r.gen) for r in g)[4] for k, g in training.items()}
    test = [(r, max(0, r.avail - r.gen), quota[r.reg, r.ym % 100]) for r in rows if r.ym >= 202301]

    def cost(k):
        return sum(k * q + 5 * max(0, 5 * d - k * q) for r, d, q in test) / 5

    t.check(
        "为各省预订外购电量，需求代理为max(avail−gen,0)。逐省逐日历月以2017–2022六个需求中从小到大第5个定为标准额度。"
        "固定后回测2023–2025全体省月，不跨期调剂。订额每MWh收费1，超额每MWh另收5，闲置无退款。"
        "报标准方案超额省月数 misses、超额电量之和 shortfall、总费 normal，所有额度乘1.2时的总费 raised，"
        "以及加码后全期总费严格下降的省数 winners。只在总费下降且至少五省获益时统一加码。"
        "说明为何六年排序未必给出稳定保障率，提出加码仍难处理的一类需求。"
        "验证方案请针对加码对订购成本和受益面的影响。",
        [
            "按全体费用与获益面两个条件判断是否统一加码。",
            "指出分组后仅六点，单个异常或结构变化就会影响第5个值的未来覆盖率。",
            "指出历史额度为零时倍增仍为零或突变幅度超出固定倍数等具体失效情形。",
            "冻结两种额度，在新时期以独立购电结算记录做配对回放，对比费用及受益省数。",
        ],
        dict(
            misses=sum(d > q for r, d, q in test),
            shortfall=sum(max(0, d - q) for r, d, q in test),
            normal=cost(5),
            raised=cost(6),
            winners=sum(
                sum(6 * q + 5 * max(0, 5 * d - 6 * q) - 5 * q - 25 * max(0, d - q) for _, d, q in a) < 0
                for a in groups(test, lambda v: v[0].reg).values()
            ),
        ),
        """WITH a AS (SELECT ym,reg,max(0,avail-gen) d FROM t),
           b AS (SELECT *,row_number() OVER(PARTITION BY reg,ym%100 ORDER BY d) n FROM a WHERE ym<202301),
           c AS (SELECT a.reg k,a.d v,b.d q FROM a JOIN b ON a.reg=b.reg AND a.ym%100=b.ym%100
           WHERE a.ym>=202301 AND b.n=5),
           x AS (SELECT k,sum(v>q) n,sum(max(0,v-q)) s,sum(q+5*max(0,v-q)) z,
           sum(6*q+5*max(0,5*v-6*q)) h FROM c GROUP BY k)
           SELECT sum(n),sum(s),sum(z),sum(h)/5.0,sum(h<5*z) FROM x""",
    )


def gas():
    cube = "25100057"
    data = list(
        read(
            cube,
            "Five reporting provinces, volume and energy columns keyed by original storage and unit members.",
        )
    )
    t = Panel(cube, "ym reg", "加拿大储气月表，ym为年月YYYYMM，reg为省码。体积以千立方米计，能量以千GJ计。")
    for (reg, k, unit), ym, r in data:
        if reg != 1:
            key = ["start", "endvol", "change", "inj", "draw", "adj"][k - 1]
            t.add((ym, reg), key + ("E" if unit == 2 else ""), r["VALUE"])

    rows = t.table(5, "start inj draw adj", 201610, 202503)
    winters = groups(
        [r for r in rows if r.ym % 100 not in range(4, 10)], lambda r: (r.reg, r.ym // 100 + (r.ym % 100 >= 10))
    )
    extra, dips = {}, []
    for k, g in winters.items():
        opening = g[0].start
        path = list(accumulate((0.9 * r.inj - 1.2 * r.draw + r.adj for r in g), initial=opening))
        extra[k] = max(0, 0.25 * opening - min(path))
        dips.extend((0.25 * opening - x, r.ym, r.reg) for r, x in zip(g, path[1:]))
    peak, m, region = max(dips, key=lambda x: (x[0], -x[1], -x[2]))
    t.check(
        "start为月初库存，inj注入，draw提取，adj有符号调整，均为体积。只用各年10月至次年3月完整冬季，逐省逐冬以10月初库存为起点，"
        "逐月加0.9倍注入、减1.2倍提取、加原调整，不重置或截断。每月底至少保有原10月初库存的25%。"
        "允许每省每冬仅在10月初额外补一次气。报需补的省冬数 count、各自最小补气量合计 sumvol、其中最大值 peak，"
        "及未补时最大缺口发生年月 stamp、省码 region，同缺口取年月早再省码小。"
        "若最大单省冬补量超过500000，启动专项储备论证。说明为何只查3月底可能低估，以及这一库存测试为何不保证可提取。"
        "验证方案请针对按最低补气量入库能否满足后续库存与提取要求。",
        [
            "按最大单省冬补量与门槛判断是否启动论证。",
            "说明最小补量由路径最深跌破决定，季末前的回注或调整能遮蔽早期低点。",
            "说明低库存压力、垫底气或提取速率约束如何造成有库存仍不能按时供气。",
            "以独立逐日库压和流量记录对照补气前后路径，检验月底库存和可提取能力。",
        ],
        dict(
            count=sum(x > 0 for x in extra.values()),
            sumvol=sum(extra.values()),
            peak=peak,
            stamp=m,
            region=region,
        ),
        """WITH w AS (SELECT *,ym/100+(ym%100>=10) y FROM t WHERE ym%100 NOT BETWEEN 4 AND 9),
           a AS (SELECT ym,reg,y,sum(12*draw-9*inj-10*adj) OVER l/10.0-.75*first_value(start) OVER l d
           FROM w WINDOW l AS (PARTITION BY reg,y ORDER BY ym)),
           b AS (SELECT max(0,max(d)) q FROM a GROUP BY reg,y),
           c AS (SELECT ym,reg FROM a ORDER BY d DESC,ym,reg LIMIT 1)
           SELECT sum(q>0),sum(q),max(q),ym,reg FROM b,c""",
    )

    rows = t.table(6, "inj draw adj adjE", 201601, 202512)
    discord = [r for r in rows if r.adj * r.adjE < 0]
    high = [r for r in rows if r.inj + r.draw >= 10000 and abs(r.adj) > 0.02 * (r.inj + r.draw)]
    t.check(
        "inj、draw分别为注入和提取体积，adj为体积调整，adjE为能量调整。"
        "政策甲将所有adj与adjE严格异号的省月列入复核。乙用体积周转量inj+draw至少10000且|adj|严格超过周转量2%筛查。"
        "报甲、乙各自入选数 opposite、large，交集数 both、仅乙入选行的绝对体积调整之和 missed，"
        "及仅乙入选的绝对体积调整占乙全部绝对体积调整的比例 portion。"
        "若该比例超过0.40，甲不得单独使用。解释两种单位下异号的一种账务机制，说明调整量能否直接定性为泄漏。"
        "验证方案请针对单用甲是否漏掉重要的真实计量异常。",
        [
            "根据乙中甲漏掉的调整量占比判断是否允许单用甲。",
            "说明库存跨月衔接及热值变化、换算或舍入可能让两本账的平衡调整异号。",
            "指出计量偏差或其他账务调整与真实损耗不可仅由调整项区分，不直接断言泄漏。",
            "用独立校准或复测数据比较两种筛选中真实计量异常的漏报，检验单用甲。",
        ],
        dict(
            opposite=len(discord),
            large=len(high),
            both=len(set(high) & set(discord)),
            missed=sum(abs(r.adj) for r in high if r not in discord),
            portion=sum(abs(r.adj) for r in high if r not in discord) / sum(abs(r.adj) for r in high),
        ),
        """WITH a AS (SELECT adj*adjE<0 x,inj+draw>=10000 AND 50*abs(adj)>inj+draw y,abs(adj) z FROM t)
           SELECT sum(x),sum(y),sum(x*y),sum(z*y*(1-x)),1.0*sum(z*y*(1-x))/sum(z*y) FROM a""",
    )

    rows = t.table(7, "draw drawE", 201601, 202512)
    fit = [r for r in rows if r.ym < 202101 and r.draw > 0]
    test = [r for r in rows if r.ym >= 202101 and r.draw > 0]
    factors = {
        k: sum(x.drawE for x in g) / sum(x.draw for x in g) for k, g in groups(fit, lambda r: r.reg).items()
    }
    common = sum(r.drawE for r in fit) / sum(r.draw for r in fit)

    def err(g, split):
        return sum(abs(r.draw * (factors[r.reg] if split else common) - r.drawE) for r in g)

    actual = sum(r.drawE for r in test)
    t.check(
        "draw为提取体积，drawE为提取能量，排除draw≤0的行。"
        "用2016–2020年总提取能量除总提取体积得统一系数 rate（GJ/立方米），再按同法逐省各拟一系数。"
        "固定系数，以实际提取体积乘系数估2021–2025各省月能量。以下仅在这五年评价，报统一与分省方案全体省月绝对误差之和除以实测能量总和 pooled、local，"
        "以及分省方案全期绝对误差之和更低的省数 better、分省方案的全期总估计减实测总量 bias（千GJ）。"
        "分省方案相对降误至少10%且至少四省受益才替换统一系数。解释系数隐含的权重及相对逐月等权的好处，并说明为何省内系数也可能漂移。"
        "验证方案请针对分省系数的误差改善能否持续。",
        [
            "按相对降误和受益省数判断是否更换换算方式。",
            "说明总能量除总体积等于体积加权单位热值，避免微量提取月等权放大舍入噪声。",
            "说明气源配比、组分或计量基准变动能改变同省单位体积热值。",
            "用新时期独立热值检测及流量计记录对照两种固定系数，检验误差改善和获益面。",
        ],
        dict(
            rate=common,
            pooled=err(test, False) / actual,
            local=err(test, True) / actual,
            better=sum(err(g, True) < err(g, False) for g in groups(test, lambda r: r.reg).values()),
            bias=sum(r.draw * factors[r.reg] for r in test) - actual,
        ),
        """WITH a AS (SELECT * FROM t WHERE draw>0 AND ym<202101),
           b AS (SELECT reg,sum(drawE)*1.0/sum(draw) q FROM a GROUP BY reg),
           c AS (SELECT sum(drawE)*1.0/sum(draw) x FROM a),
           d AS (SELECT reg,x,sum(abs(draw*x-drawE)) p,sum(abs(draw*q-drawE)) u,
           sum(drawE) v,sum(draw*q-drawE) h FROM t JOIN b USING(reg),c WHERE ym>=202101 AND draw>0 GROUP BY reg)
           SELECT x,sum(p)/sum(v),sum(u)/sum(v),sum(u<p),sum(h) FROM d""",
    )

    rows = t.table(8, "endvol draw", 202101, 202512)
    base = {k: (0.65 * g[-1].endvol, max(r.draw for r in g)) for k, g in groups(rows, lambda r: r.reg).items()}
    # Bisection independently of the breakpoint formula used in SQL.
    lo, hi = 0, max((a + 1000000) / b for a, b in base.values())
    for _ in range(100):
        mid = (lo + hi) / 2
        if sum(max(0, mid * b - a) for a, b in base.values()) > 1000000:
            hi = mid
        else:
            lo = mid
    grant = {k: max(0, lo * b - a) for k, (a, b) in base.items()}
    t.check(
        "endvol为月末库存体积，draw为月提取体积。定义各省可动用量为2025年12月末库存的65%，"
        "覆盖月数为可动用量除以本省全表最大月提取量。新增1000000千立方米全部可动用，可连续无损分配，无省级上限。"
        "最大化分配后五省覆盖月数的最小值。报分配前最小值 before、最优最小值 after、严格获正分配的省数 active，"
        "以及最大一笔分配 amount 和对应省码 region（并列取小码）。"
        "若after达到2个月才只靠本次分配。请给出最优性理由并解释为何这一目标与最大化总供气量不同。"
        "验证方案请针对所选分配能否改善实际最低保障月数。",
        [
            "用最优最低覆盖与两月要求判断分配是否足够。",
            "说明达到任一共同下限所需的最小资源是各省正缺口之和，最优下限处预算恰耗尽。",
            "指出新增总量固定，最小覆盖改善依靠向库存相对不足的省倾斜，不能据此宣称总量增加更多。",
            "用独立后续提取或合同需求对照最小覆盖分配与均分，检验最低实际可供月数。",
        ],
        dict(
            before=min(a / b for a, b in base.values()),
            after=lo,
            active=sum(x > 0 for x in grant.values()),
            amount=max(grant.values()),
            region=max(grant, key=grant.get),
        ),
        """WITH a AS (SELECT reg,sum((ym=202512)*endvol)*.65 s,max(draw) d FROM t GROUP BY reg),
           b AS (SELECT (1000000+sum(s) OVER w)/sum(d) OVER w h FROM a WINDOW w AS (ORDER BY s/d)),
           c AS (SELECT min(h) y FROM b),e AS (SELECT reg,s/d v,y,max(0,d*y-s) g FROM a,c)
           SELECT min(v),y,sum(g>0),max(g),(SELECT reg FROM e ORDER BY g DESC,reg LIMIT 1) FROM e""",
    )


def cement():
    cube = "16100042"
    data = list(
        read(
            cube,
            "Canada, finished cement only. Original product members 1 total, 2 Portland, 3 masonry and other.",
        )
    )
    t = Panel(
        cube,
        "ym kind",
        "加拿大水泥月表，ym为年月YYYYMM，kind为产品码（1合计，2硅酸盐，3砌筑及其他），"
        "数量为吨。ship指自产发运。",
    )
    for (_, k, kind), ym, r in data:
        if kind != 4:
            t.add((ym, kind), ["made", "ship", "opening", "closing"][k - 1], r["VALUE"])

    rows = t.table(9, "opening made ship closing", 200401, 201703, lambda k: k[1] == 1)
    within = [r.closing - r.opening - r.made + r.ship for r in rows]
    seam = [r.opening - p.closing for p, r in zip(rows, rows[1:])]
    t.check(
        "合计表中opening、closing为月初、月末库存，made为产量。按月计算内部差额=月末−月初−产量+自产发运，"
        "从第二月算衔接差额=本月初−上月末。报内部差额之和 flow、衔接差额之和 bridge、"
        "忽略两项差额仅从首月初累加产量减发运得到的末月末库存减真实值 drift，"
        "两类差额各自的绝对值之和 aFlow、aBridge，以及内部差额绝对值大于2吨的月份数 flags。"
        "说明drift的方向，优先审计绝对值之和较大的一类。若每个原始数量仅有至多0.5吨舍入误差，解释能否全归为舍入，"
        "并指出一种不能靠简单进销存式分辨的账外流向。"
        "验证方案请针对候选账外流向能否解释首查差额。",
        [
            "依据两类差额绝对值之和选择首查对象，指出累计偏差方向。",
            "说明四个原始量合成的单月舍入误差至多2吨，与超限月份相对照。",
            "提出内部领用、跨边界调拨或报表覆盖差等可能，未直接把差额当损耗。",
            "从独立过磅、调拨或实盘记录重建存量变化，核对纳入额外流向前后的差额。",
        ],
        dict(
            flow=sum(within),
            bridge=sum(seam),
            drift=rows[0].opening + sum(r.made - r.ship for r in rows) - rows[-1].closing,
            aFlow=sum(map(abs, within)),
            aBridge=sum(map(abs, seam)),
            flags=sum(abs(x) > 2 for x in within),
        ),
        """WITH a AS (SELECT closing+ship-(opening+made) d,opening-lag(closing) OVER(ORDER BY ym) b FROM t)
           SELECT sum(d),sum(b),-sum(d)-sum(b),sum(abs(d)),sum(abs(b)),sum(abs(d)>2) FROM a""",
    )

    rows = t.table(10, "made ship closing", 200501, 201612, lambda k: k[1] == 2)
    risks = {}
    for m in range(1, 12):
        loss = []
        for g in groups(rows, lambda r: r.ym // 100).values():
            a, b = g[m - 1 : m + 1]
            loss.append(
                max(
                    0,
                    0.45 * a.made + 0.2 * a.ship - a.closing,
                    0.45 * (a.made + b.made) + 0.2 * b.ship - b.closing,
                )
            )
        risks[m] = (max(loss), mean(loss), m)
    hi, avg, month = min(risks.values())
    t.check(
        "硅酸盐生产线检修要在每年相同的连续两个月进行，起月可选1到11月。逐年独立回放，"
        "检修两月各损失当月made产量的45%，原closing月末库存减去截至该月的累计损失后仍要达到当月ship的20%。"
        "只在检修起点一次性补入，求各年满足两个检修月底要求的最小补入吨数，最少为零。"
        "选跨年最大补入量最小的起月，平局取跨年均值低再月份早。报起月 month、该方案最大值 peak 和均值 typical、"
        "固定7月起的最大值 july、胜出方案相对7月方案的最大值降幅 saving=1−peak/july。"
        "降幅达到30%才改期。解释累计损失如何影响第二月，以及全国库存能否直接作为现场可用量。"
        "验证方案请针对检修改期能否降低最坏补入需求。",
        [
            "按最坏补入降幅判断是否从7月改期，并给出选定起月。",
            "指出首月减产会留存到次月，单次补入须覆盖两个时点中更大的正缺口。",
            "说明产地、库存所有权、可调运输能力等至少一种限制会使全国量高估现场可得量。",
            "以独立厂库台账及实际运输约束对照候选与7月检修，核验最坏补入降幅。",
        ],
        dict(month=month, peak=hi, typical=avg, july=risks[7][0], saving=1 - hi / risks[7][0]),
        """WITH d AS (SELECT a.ym%100 m,max(0,9*a.made+4*a.ship-20*a.closing,
           9*(a.made+b.made)+4*b.ship-20*b.closing) x FROM t a JOIN t b ON b.ym=a.ym+1),
           z AS (SELECT m,max(x) h,avg(x) p FROM d GROUP BY m),
           k AS (SELECT * FROM z ORDER BY h,p,m LIMIT 1)
           SELECT k.m,k.h/20.0,k.p/20,z.h/20.0,1-1.0*k.h/z.h FROM k,z WHERE z.m=7""",
    )

    rows = t.table(11, "ship", 200401, 201612, lambda k: k[1] == 1)
    losses = []
    for j, r in enumerate(rows[60:], 60):
        history = sorted(rows[j - 12 * i].ship for i in range(1, 6))

        def cost(q):
            return 3 * max(0, r.ship - q) + max(0, q - r.ship)

        losses.append((r.ym // 100, cost(history[2]), cost(history[3]), r.ship > history[3]))
    t.check(
        "根据合计发运记录预订月度承运量，视ship为需求。逐月滚动回测2009–2016年，"
        "仅取预测月之前五年相同日历月的实绩，甲订其中位数，乙订从小到大第4个值。"
        "每吨短订罚3，过订罚1，不跨月。报两方案总罚金 mid、upper，乙短订月数 shortMonths，"
        "乙全年罚金严格更少的年数 wins，和单年乙相对甲的最大额外罚金 worst（各年乙减甲取最大，保留符号）。"
        "仅当乙总罚金少且至少5年获胜才改用乙。用边际代价解释非对称罚金为何支持高分位，并指出把发运当需求的偏差方向和条件。"
        "验证方案请针对考虑未满足需求后两种预订规则的相对代价。",
        [
            "按总罚金与年度胜数建议是否换用乙。",
            "说明增订一吨在短订时省3、过订时亏1，对应约75%分位或等价的边际平衡。",
            "指出运能或产能不足时未发出的订单不被记录，可能系统性低估真实需求。",
            "用独立订单及拒运记录回放两种逐月预订规则，比较含未满足需求的总罚金与胜年。",
        ],
        dict(
            mid=sum(x for _, x, y, _ in losses),
            upper=sum(y for _, x, y, _ in losses),
            shortMonths=sum(z for _, _, _, z in losses),
            wins=sum(sum(y - x for _, x, y, _ in g) < 0 for g in groups(losses, lambda a: a[0]).values()),
            worst=max(sum(y - x for _, x, y, _ in g) for g in groups(losses, lambda a: a[0]).values()),
        ),
        """WITH a AS (SELECT t.ym,t.ship d,h.ship q,row_number() OVER(PARTITION BY t.ym ORDER BY h.ship) k
           FROM t JOIN t h ON h.ym%100=t.ym%100 AND t.ym-h.ym BETWEEN 100 AND 500 WHERE t.ym>=200901),
           b AS (SELECT ym/100 y,sum((k=3)*max(3*(d-q),q-d)) p,sum((k=4)*max(3*(d-q),q-d)) u,
           sum(k=4 AND d>q) s FROM a GROUP BY y)
           SELECT sum(p),sum(u),sum(s),sum(u<p),max(u-p) FROM b""",
    )

    rows = t.table(12, "ship opening", 200401, 201612, lambda k: k[1] in (2, 3))
    values = []
    for k in range(11):
        loss = [
            max(0, (0.5 if r.kind == 2 else 1) * r.ship - r.opening - 20000 * (k if r.kind == 2 else 10 - k))
            for r in rows
        ]
        values.append((sum(loss), max(loss), k, sum(x > 0 for x in loss)))
    total, worst, k, hits = min(values)
    t.check(
        "两类产品专用库位不可互换。计划新建10个库位，每个提供20000吨可用期初备货，每月独立补满。"
        "固定分给产品2其中k个、产品3余下库位，k从0至10取整数。每个产品月缺口为当月ship乘目标比例（产品2为50%，产品3为100%）减原期初库存opening"
        "再减其新增备货，负值截为0。最小化全期两类缺口之和，平局取最大单个产品月缺口小，再取k小。"
        "报最优 slots（k）、总缺口 total、最大单个产品月缺口 peak、仍有缺口的产品月数 hits，"
        "和相对各分5个所减少的总缺口 gain（吨）。若gain超过50000吨，改变均分方案。"
        "解释为何不能先合计两类库存，并说明一个使历史最优配置不再最优的补货条件。"
        "验证方案请针对真实补货约束下新分配能否优于均分。",
        [
            "依据相对均分的总缺口改善及门槛决定是否采用最优整数分配。",
            "说明专用库位或产品不通用，先汇总会用另一产品富余掩盖短缺。",
            "指出连续紧张月无法及时补满或两类补货周期不同，会改变新增库位实际贡献。",
            "按独立入库和发运流水带入补货时滞，对照最优与均分方案，检验缺口改善。",
        ],
        dict(slots=k, total=total, peak=worst, hits=hits, gain=values[5][0] - total),
        """WITH RECURSIVE a(k) AS (SELECT 0 UNION ALL SELECT k+1 FROM a WHERE k<10),
           b AS (SELECT k,max(0,iif(kind=2,ship,2*ship)-2*opening-40000*iif(kind=2,k,10-k)) d FROM a,t),
           c AS (SELECT k,sum(d) s,max(d) h,sum(d>0) n FROM b GROUP BY k)
           SELECT k,s/2.0,h/2.0,n,((SELECT s FROM c WHERE k=5)-s)/2.0 FROM c ORDER BY s,h,k LIMIT 1""",
    )


def airports():
    cube = "23100253"
    data = list(
        read(
            cube,
            "Airport rows without aggregate DGUID. Site is source geography member ID. "
            "Keep unreported and suppressed traffic cells blank.",
        )
    )
    t = Panel(cube, "yr site", "加拿大机场年表，yr为年份，site为机场代码，空白或整年缺行都不可作零。")
    for (site, k), yr, r in data:
        if not r["DGUID"] and k != 4:
            field = {1: "pax", 2: "board", 3: "land", 5: "dom", 6: "border", 7: "other", 8: "flights"}[k]
            t.add((yr, site), field, r["VALUE"])

    rows = t.table(13, "pax flights", 2019, 2025)
    paired = groups([r for r in rows if r.yr in (2019, 2025) and r.pax and r.flights], lambda r: r.site)
    pairs = [g for g in paired.values() if len(g) == 2]
    freq = sum((b.flights - a.flights) * (0.5 * a.pax / a.flights + 0.5 * b.pax / b.flights) for a, b in pairs)
    intensity = sum((b.pax / b.flights - a.pax / a.flights) * (a.flights + b.flights) / 2 for a, b in pairs)
    t.check(
        "只匹配2019与2025两端pax上下机合计人次和flights客运航班数四值均正的机场，中间年不限。"
        "各机场每班人次为pax/flights。以2025减2019为变化，按对称分解计算航班项=航班数变化乘两端每班人次算术均值，"
        "强度项=每班人次变化乘两端航班数算术均值。报匹配机场数 sites、总人次净变化 change、两项跨机场总和 freq、intensity（人次），"
        "以及航班下降而人次上升的机场数 counter。若强度项为正且超过负航班项绝对值的一半（航班项非负时只需强度项为正），"
        "先评估单班地服扩容。解释两项为何无交叉残差，和每班人次为何不能直接表示客座率。"
        "验证方案请针对班均人次所反映的地服扩容需求。",
        [
            "结合两项的符号与相对大小决定是否先评估单班扩容。",
            "解释两端平均把乘积交叉变化平分给两项，或作等价展开证明恢复人次差。",
            "指出航班座位数未知，机型或航线结构变化即可改变每班人次，无从直接确定客座率。",
            "对照独立逐班座位、登机人数与地服排队记录，在可比班次检验单班负荷和扩容收益。",
        ],
        dict(
            sites=len(pairs),
            change=sum(b.pax - a.pax for a, b in pairs),
            freq=freq,
            intensity=intensity,
            counter=sum(a.flights > b.flights and a.pax < b.pax for a, b in pairs),
        ),
        """WITH a AS (SELECT t.flights f,q.flights g,t.pax x,q.pax y FROM t JOIN t q USING(site)
           WHERE t.yr=2019 AND q.yr=2025 AND min(t.flights,t.pax,q.flights,q.pax)>0)
           SELECT count(*),sum(y-x),sum((g-f)*(1.0*x/f+1.0*y/g))/2,
           sum((f+g)*(1.0*y/g-1.0*x/f))/2,sum(g<f AND y>x) FROM a""",
    )

    rows = t.table(14, "board land", 2022, 2025)
    complete = [
        g
        for g in groups(
            [r for r in rows if r.board is not None and r.land is not None], lambda r: r.site
        ).values()
        if len(g) == 4
    ]
    net = {g[0].site: [r.land - r.board for r in g] for g in complete}
    pick = [k for k, a in net.items() if min(a) > 0 or max(a) < 0]
    chosen = sorted(pick, key=lambda k: (-abs(sum(net[k])), k))[:3]
    hits = sum(abs(sum(net[k])) for k in chosen)
    total = sum(abs(x) for a in net.values() for x in a)
    t.check(
        "board为上机、land为下机人次。保留四年两项均非缺失的机场。以每年下机减上机为净流入，"
        "候选机场须每年净流入均严格正或均严格负。按四年净流入之和的绝对值降序（同值小码优先）取候选前3名部署单向接驳试点。"
        "报完整机场数 panel、候选数 stable、排名首位机场码 leader 及其四年有符号净流入 net，"
        "前三名的四年净流入之和的绝对值逐机场相加得 covered，以及covered除以全体完整机场逐机场逐年绝对净流入总和 share。"
        "share≥0.5才试点。说明share采用的分母，判断首位机场按该代理应优先机场到市区还是反向，并分析中转客对推断的影响。"
        "验证方案请针对地面接驳的方向与集中程度。",
        [
            "根据覆盖份额判断试点，并区分候选机场与完整机场的分母。",
            "由首位净流入符号给出相符方向，正值对应机场出发、负值对应前往机场。",
            "说明中转客可能重复计入上下机却不进市区，使机场流量与地面接驳不一一对应。",
            "用独立接驳刷卡或出入口方向计数，在入选与可比未入选机场检验持续方向和集中度。",
        ],
        dict(
            panel=len(net),
            stable=len(pick),
            leader=chosen[0],
            net=sum(net[chosen[0]]),
            covered=hits,
            share=hits / total,
        ),
        """WITH a AS (SELECT site,sum(land-board) n,sum(abs(land-board)) d,
           min(land-board)>0 OR max(land-board)<0 ok FROM t GROUP BY site HAVING count(land-board)=4),
           b AS (SELECT *,row_number() OVER(ORDER BY abs(n) DESC,site) k FROM a WHERE ok)
           SELECT (SELECT count(*) FROM a),count(*),sum((k=1)*site),sum((k=1)*n),sum((k<=3)*abs(n)),
           1.0*sum((k<=3)*abs(n))/(SELECT sum(d) FROM a) FROM b""",
    )

    rows = t.table(15, "pax dom border other", 2023, 2025)
    city = [r for r in rows if r.yr == 2025 and r.pax and r.pax >= 500000]
    traffic = sum(r.pax for r in city)
    low = sum(
        r.border if r.border is not None else r.pax - r.dom - r.other if None not in (r.dom, r.other) else 0
        for r in city
    )
    high = sum(r.border if r.border is not None else r.pax - (r.dom or 0) - (r.other or 0) for r in city)
    t.check(
        "只看2025年已公布上下机总人次pax≥500000的机场。国内航线dom、跨美加边境border、其他国际other为互斥且合计等于pax的非负分项。"
        "不借用别年或别场比例，求这批机场合计border人次的最紧下界 low、上界 high 及分别除以入选机场总pax的比例 floorShare、ceilShare，"
        "另报入选数 sites 和其中border缺失的机场数 gaps。若真实占比至少0.21才建专用柜台，判断现有资料支持必建、必不建或尚不能定。"
        "解释边界为何可达，以及只看完整机场的选择风险。"
        "验证方案请针对目标机场群的实际跨境份额能否达到建设门槛。",
        [
            "用上下界相对于阈值判断建、不建或暂缓，不能以区间中点替代。",
            "说明用已知分项扣余后在未知类之间作极端分配，守住非负和总和，因此边界可达。",
            "说明未披露路线构成的机场可能在规模或航线结构上不同，完整案例比例未必代表全体。",
            "由独立航线清单及客流记录抽核未披露机场，对照边界与完整机场估计，检验是否跨建柜阈值。",
        ],
        dict(
            low=low,
            high=high,
            floorShare=low / traffic,
            ceilShare=high / traffic,
            sites=len(city),
            gaps=sum(r.border is None for r in city),
        ),
        """WITH a AS (SELECT pax,coalesce(border,pax-dom-other,0) l,
           coalesce(border,pax-ifnull(dom,0)-ifnull(other,0)) u,border IS NULL b
           FROM t WHERE yr=2025 AND pax>=500000)
           SELECT sum(l),sum(u),1.0*sum(l)/sum(pax),1.0*sum(u)/sum(pax),count(*),sum(b) FROM a""",
    )

    rows = t.table(16, "pax", 2014, 2025)
    g = groups([r for r in rows if r.pax and not 2020 <= r.yr <= 2022], lambda r: r.site)
    trend = {}
    for k, a in g.items():
        if len(a) == 9:
            early, base, late = [sum(x.pax for x in a[j : j + 3]) for j in (0, 3, 6)]
            trend[k] = (base / early, max(0, late - base), late / base)
    historic = sorted(trend, key=lambda k: (-trend[k][0], k))[:5]
    ideal = sorted(trend, key=lambda k: (-trend[k][1], k))[:5]
    gain = sum(trend[k][1] for k in historic)
    oracle = sum(trend[k][1] for k in ideal)
    t.check(
        "pax为上下机合计人次。只用2014–2016、2017–2019、2023–2025这三段九年pax逐年均正的机场，各段用三年总人次。"
        "五个扩容名额按中段除早段的比值降序分配。实际新增压力为末段减中段的正部，事后最优按新增压力降序取五场。两次同值均小码优先。"
        "报完整机场数 sites、历史规则覆盖压力 prior、事后最优覆盖压力 oracle、两名单交集数 overlap，"
        "历史规则覆盖与事后最优之比 capture 及历史五场中末段低于中段的机场数 declines。"
        "若capture低于0.6则弃用原规则。解释相对增速与绝对扩容需求的错配及事后参照能否视作可部署策略。"
        "验证方案请针对历史规则对未来新增客流的覆盖能力。",
        [
            "按规则覆盖比与门槛判断是否弃用。",
            "指出低基数机场可因相对增速高占据名额，绝对新增人次却少。",
            "说明事后最优看到了目标期客流，只给同组上限，不能当可执行预测。",
            "在独立后续窗口提前冻结历史增速和绝对增量等可行规则，用实际客流对照覆盖。",
        ],
        dict(
            sites=len(trend),
            prior=gain,
            oracle=oracle,
            overlap=len(set(historic) & set(ideal)),
            capture=gain / oracle,
            declines=sum(trend[k][2] < 1 for k in historic),
        ),
        """WITH a AS (SELECT site,sum(pax*(yr<2017)) x,sum(pax*(yr BETWEEN 2017 AND 2019)) y,
           sum(pax*(yr>=2023)) z FROM t WHERE yr NOT BETWEEN 2020 AND 2022 AND pax>0 GROUP BY site HAVING count(*)=9),
           b AS (SELECT *,row_number() OVER(ORDER BY 1.0*y/x DESC,site) u,
           row_number() OVER(ORDER BY max(0,z-y) DESC,site) v,max(0,z-y) d FROM a)
           SELECT count(*),sum(d*(u<=5)),sum(d*(v<=5)),sum(u<=5 AND v<=5),
           sum(d*(u<=5))*1.0/sum(d*(v<=5)),sum(u<=5 AND z<y) FROM b""",
    )


def transit():
    cube = "23100307"
    data = list(
        read(
            cube,
            "Transit agency IDs as in original cube. Passenger trips and non-subsidy revenue, in thousands.",
        )
    )
    t = Panel(
        cube,
        "ym op",
        "加拿大城市客运月表，ym为年月YYYYMM，op为机构码，trips为千人次，"
        "rev为不含补贴的总收入（千加元，如列出）。缺行也作缺失。",
    )
    for (_, op, _, k), ym, r in data:
        t.add((ym, op), "trips" if k == 2 else "rev", r["VALUE"])

    rows = t.table(17, "trips", 202501, 202610)
    windows = groups(
        [r for r in rows if r.trips is not None and r.ym % 100 <= 10], lambda r: (r.op, r.ym // 100)
    )
    levels = {k: sum(r.trips for r in g) for k, g in windows.items() if len(g) == 10}
    x, y = [{op for op, yr in levels if yr == a} for a in (2025, 2026)]

    def total(ops, yr):
        return sum(levels[k, yr] for k in ops)

    same = x & y
    t.check(
        "比较2025和2026年各1–10月。机构须当年窗口内十个月trips均有值才计入当年。"
        "两项增长率均为后期合计除前期合计再减1。报两年都合格的机构数 common、两年各用当年合格机构汇总的增长率 openRate、限定共同机构汇总的增长率 fixedRate，"
        "以及全样本总人次差拆成的三项，分别为共同机构后期减前期 organic、仅后期入选的后期合计 entry、仅前期入选的前期合计 exit（正量，均为千人次）。"
        "只有fixedRate至少0.03才扩大既有机构服务预算。解释两种增速差异并给出三项与总变化的关系，判断新入选是否必为新开业。"
        "验证方案请针对既有机构客流增长是否达到预算门槛。",
        [
            "依据共同机构增长率与门槛判断既有机构是否扩预算。",
            "说明开放口径的人次差等于共同变化加进入减退出，样本进出如何影响本次增速。",
            "指出披露授权或月报完整性改变即可导致进出，并不能证明新开业或停运。",
            "与独立机构名录及售票记录核对进入退出和共同机构的真实增量，检验扩预算门槛。",
        ],
        dict(
            common=len(same),
            openRate=total(y, 2026) / total(x, 2025) - 1,
            fixedRate=total(same, 2026) / total(same, 2025) - 1,
            organic=total(same, 2026) - total(same, 2025),
            entry=total(y - x, 2026),
            exit=total(x - y, 2025),
        ),
        """WITH a AS (SELECT op,ym/100 y,sum(trips) s FROM t WHERE ym%100<=10
           GROUP BY op,y HAVING count(trips)=10),
           b AS (SELECT op,max(iif(y=2025,s,NULL)) p,max(iif(y=2026,s,NULL)) q FROM a GROUP BY op)
           SELECT count(q-p),1.0*sum(q)/sum(p)-1,1.0*sum(q*(p>0))/sum(p*(q>0))-1,sum(q-p),
           sum(q*(p IS NULL)),sum(p*(q IS NULL)) FROM b""",
    )

    rows = t.table(18, "trips rev", 202301, 202512)
    complete = {
        k: g
        for k, g in groups([r for r in rows if r.rev is not None and r.trips], lambda r: r.op).items()
        if len(g) == 36
    }
    volatility = {}
    for k, g in complete.items():
        rev = sum(r.rev for r in g)
        rate = rev / sum(r.trips for r in g)
        errors = [r.rev - r.trips * rate for r in g]
        volatility[k] = (
            sum(map(abs, errors)) / rev,
            sum(abs(sum(errors[i : i + 3])) for i in range(0, 36, 3)) / rev,
        )
    worst = max(volatility, key=lambda k: volatility[k][0])
    t.check(
        "只取36个月rev均可得且trips逐月为正的机构。逐机构以三年总收入除总人次定固定单价，"
        "月偏差=实收减固定单价乘当月人次。月错配率为逐月偏差绝对值之和除以三年总收入，季错配率先在每个自然季度内把偏差"
        "有符号相加再取绝对值，跨季加总后除以同一分母。报机构数 eligible、各机构月错配率的中位数 monthly、"
        "季错配率的中位数 quarterly（偶数取中间两数均值）、月错配率最高机构码 leader（同值取小码）和该机构月错配率减季错配率 drop。"
        "若monthly减quarterly至少0.01，建议季度考核。解释个体季错配率的方向，及预付通票集中入账对判断的影响。"
        "验证方案请针对入账时点能否解释改用季度考核的收益。",
        [
            "依据两个中位数之差与阈值选择是否改为季度考核。",
            "说明同季正负偏差可抵消，按三角不等式每个机构季度口径不会更高。",
            "说明一次性确认多月通票收入会在入账月抬高、服务月压低每人次收入，未必反映效率变化。",
            "与独立通票合同及乘车核销记录比对，分摊前后重算月季差，检验季度考核依据。",
        ],
        dict(
            eligible=len(complete),
            monthly=median(v[0] for v in volatility.values()),
            quarterly=median(v[1] for v in volatility.values()),
            leader=worst,
            drop=volatility[worst][0] - volatility[worst][1],
        ),
        """WITH a AS (SELECT op,sum(rev) v,1.0*sum(rev)/sum(trips) p FROM t WHERE trips>0
           GROUP BY op HAVING count(rev)=36),
           b AS (SELECT op,v,sum(abs(rev-p*trips)) m,abs(sum(rev)-p*sum(trips)) q
           FROM t JOIN a USING(op) GROUP BY op,ym/100,(ym%100-1)/3),
           c AS (SELECT op,sum(m)/v x,sum(q)/v y FROM b GROUP BY op),
           d AS (SELECT *,count(*) OVER() n,row_number() OVER(ORDER BY x) u,row_number() OVER(ORDER BY y) w
           FROM c)
           SELECT count(*),avg(iif(abs(2*u-n-1)<=1,x,NULL)),avg(iif(abs(2*w-n-1)<=1,y,NULL)),
           (SELECT op FROM c ORDER BY x DESC,op LIMIT 1),(SELECT x-y FROM c ORDER BY x DESC,op LIMIT 1) FROM d""",
    )

    rows = t.table(19, "rev trips", 202501, 202512)
    annual = {
        k: (sum(r.rev for r in g), sum(r.trips for r in g))
        for k, g in groups([r for r in rows if r.rev is not None and r.trips], lambda r: r.op).items()
        if len(g) == 12
    }

    def delta(rev, trips, elasticity):
        return rev * (0.9 * (1 + 0.1 * elasticity) - 1) - 0.5 * trips * 0.1 * elasticity

    rsum = sum(v[0] for v in annual.values())
    qsum = sum(v[1] for v in annual.values())
    critical = 0.1 * rsum / (0.09 * rsum - 0.05 * qsum)
    t.check(
        "仅取十二个月rev均有值且trips均正的机构，假设调整后全年收入等于原收入乘票价倍数再乘人次倍数。"
        "统一降价10%，每机构人次乘1+0.1e（e为共同非负响应参数），每新增人次增成本0.5加元，无其他变化。"
        "报全体合计恰能保持原贡献额（收入减新增成本）的e值 critical，在e=1.5时总新增千人次 extra、"
        "总贡献额变化（新减原） net（千加元）、自身贡献额下降的机构数 losses，及不让任何机构受损所需的逐家正缺口合计 aid（千加元，不抵消）。"
        "若全体净增为正且所需补偿≤5000千加元，建议试点。说明保本方程及收入代理或响应一致性假设为何可能偏离实际。"
        "验证方案请针对票价试点的实际响应和净贡献变化。",
        [
            "依据净贡献和补偿门槛两项作出试点建议。",
            "写出等价的保本关系，降价后量价乘积扣原收入与新增成本为零。",
            "指出通票、非票收入或客群弹性差异如何影响保本或补偿估计。",
            "以独立票务与成本记录对照可比线路有无降价的结果，检验响应和净贡献。",
        ],
        dict(
            critical=critical,
            extra=0.15 * qsum,
            net=delta(rsum, qsum, 1.5),
            losses=sum(delta(r, q, 1.5) < 0 for r, q in annual.values()),
            aid=sum(max(0, -delta(r, q, 1.5)) for r, q in annual.values()),
        ),
        """WITH a AS (SELECT op,sum(rev) r,sum(trips) q FROM t WHERE trips>0 GROUP BY op HAVING count(rev)=12),
           b AS (SELECT *,35*r-75*q v FROM a)
           SELECT 10.0*sum(r)/(9*sum(r)-5*sum(q)),.15*sum(q),sum(v)/1000.0,sum(v<0),sum(max(0,-v))/1000.0 FROM b""",
    )

    rows = t.table(20, "trips", 202301, 202512)
    panel = [
        g for g in groups([r for r in rows if r.trips is not None], lambda r: r.op).values() if len(g) == 36
    ]
    proposals = []
    for u, v in combinations(range(1, 13), 2):
        if min(v - u, 12 + u - v) < 4:
            continue
        x = [
            sum(r.trips for r in g[y : y + 12] if r.ym % 100 in (u, v)) / sum(r.trips for r in g[y : y + 12])
            for g in panel
            for y in [0, 12, 24]
        ]
        proposals.append((max(x), mean(x), u, v))
    risk, avg, m1, m2 = min(proposals)
    baseline = next(x for x, _, i, j in proposals if i == 1 and j == 7)
    t.check(
        "选两个固定月份集中检修全网，要求沿12个月圆环两月间的最短距离至少4个月（相邻为1）。"
        "只用36个月trips完整的机构。每个机构年暴露率为所选两月人次之和除该机构当年人次。"
        "选使所有机构年中最大暴露率最低的月份对，并列依次取机构年算术均值小、较小月码小、较大月码小。"
        "报最优月份 early、late（从小到大），最优时最大率 peak 和均值 avg，原1月及7月的最大率 base。"
        "若最大率绝对下降至少0.01，建议改期。说明为何以全网总量选择可能牺牲小机构，以及人次暴露和实际损失的差别。"
        "验证方案请针对最优月份组合对最不利机构出行损失的影响。",
        [
            "依据最大率的绝对降幅判断是否把检修改至所选月份。",
            "说明总量目标受大机构主导，小机构某年客流占比极高也可能未引起重视。",
            "说明替代线路、部分停运或乘客改期等会使暴露人次与真正损失不等。",
            "用独立刷卡、替代出行或停运记录在相似机构对照两种时段，检验最差机构的实际损失。",
        ],
        dict(early=m1, late=m2, peak=risk, avg=avg, base=baseline),
        """WITH p AS (SELECT op FROM t GROUP BY op HAVING count(trips)=36),
           a AS (SELECT ym%100 m,op,ym/100 y,trips x,sum(trips) OVER(PARTITION BY op,ym/100) s FROM t JOIN p USING(op)),
           b AS (SELECT a.m i,b.m j,max(1.0*(a.x+b.x)/a.s) h,avg(1.0*(a.x+b.x)/a.s) v
           FROM a JOIN a b USING(op,y) WHERE b.m-a.m BETWEEN 4 AND 8 GROUP BY a.m,b.m)
           SELECT i,j,h,v,(SELECT h FROM b WHERE i=1 AND j=7) FROM b ORDER BY h,v,i,j LIMIT 1""",
    )


def retail():
    cube = "20100056"
    data = list(
        read(
            cube,
            "Retail trade total, e-commerce and selected non-overlapping sectors. "
            "Retail, adjustment and region coordinates retained in projection rules. Current CAD thousands.",
        )
    )
    t = Panel(
        cube,
        "ym geo",
        "加拿大零售月表，ym为年月YYYYMM，geo为地域码，销售额为当期千加元。sales为未季调零售总额（如有）。",
    )
    regions = {2, 3, 4, 5, 6, 10, 13, 15, 16, 19}
    sectors = {8: "build", 9: "food", 15: "home", 20: "general", 22: "fuel", 23: "wear"}
    for (geo, k, channel, adj), ym, r in data:
        if k == 1:
            name = {(1, 1): "sales", (1, 2): "sa", (2, 1): "online", (2, 2): "websa"}[channel, adj]
            t.add((ym, geo), name, r["VALUE"])
        elif k in sectors and channel == 1 and adj == 1 and geo in regions:
            t.add((ym, geo), sectors[k], r["VALUE"])

    rows = t.table(21, "sales online sa websa", 201701, 202512, lambda k: k[1] == 1)
    yearly = groups(rows, lambda r: r.ym // 100)

    def burden(g, smooth=False):
        return sum((r.websa if smooth else r.online) for r in g if r.ym % 100 >= 11) / sum(
            (r.websa if smooth else r.online) for r in g
        )

    ref = [g for y, g in yearly.items() if y < 2020]
    now = [g for y, g in yearly.items() if y >= 2023]
    old = mean(map(burden, ref))
    new = mean(map(burden, now))
    diff = mean(burden(g, True) for g in now) - mean(burden(g, True) for g in ref)
    t.check(
        "全国表online为未季调的境内零售商线上销售额（已含在sales内），sa、websa分别是两列的季调值。"
        "将2017–2019作为早段、2023–2025作为近段。逐年计算未季调线上11和12月合计占全年线上总额的比例，"
        "报两段内该比例的年度算术均值 old、recent，改用季调线上额后的近段均值减早段均值 smoothDiff。"
        "另报近段六个年末月合计线上占合计零售比例 holiday、近段其余月同口径比例 regular，均用原始额。"
        "若recent≥0.20且holiday−regular≥0.01，保留两个月增配分拣班次。解释应以哪种季调口径排实际班次，及金额代理包裹量的局限。"
        "验证方案请针对年末增班的实际作业收益。",
        [
            "核对集中度和年末渗透率差两项，决定是否保留增班。",
            "指出未季调金额保留真实重复季节峰，季调差适合看剔除季节后的变化，不能替代当期排班需求。",
            "说明客单价、拆并包或到店提货等变化会使金额与实际分拣件数脱钩。",
            "以独立仓库扫描件数和排班记录对照年末和平月，比较增班与常规班次积压或利用率。",
        ],
        dict(
            old=old,
            recent=new,
            smoothDiff=diff,
            holiday=sum(r.online for g in now for r in g[-2:]) / sum(r.sales for g in now for r in g[-2:]),
            regular=sum(r.online for g in now for r in g[:-2]) / sum(r.sales for g in now for r in g[:-2]),
        ),
        """WITH a AS (SELECT ym/100 y,1.0*sum(online*(ym%100>10))/sum(online) h,
           1.0*sum(websa*(ym%100>10))/sum(websa) s FROM t GROUP BY y),
           b AS (SELECT avg(iif(y<2020,h,NULL)) p,avg(iif(y>=2023,h,NULL)) q,
           avg(iif(y>=2023,s,NULL))-avg(iif(y<2020,s,NULL)) d FROM a)
           SELECT p,q,d,1.0*sum(online*(ym%100>10))/sum(sales*(ym%100>10)),
           1.0*sum(online*(ym%100<=10))/sum(sales*(ym%100<=10)) FROM b,t WHERE ym>=202301""",
    )

    rows = t.table(22, "sales sa", 201701, 202512, lambda k: k[1] in regions)
    indicators = []
    for g in groups(rows, lambda r: r.geo).values():
        for j in range(5, len(g) - 3):
            if g[j].ym < 201901:
                continue
            raw = g[j].sales < g[j - 1].sales < g[j - 2].sales
            signal = g[j].sa < g[j - 1].sa < g[j - 2].sa
            drop = sum(x.sa for x in g[j + 1 : j + 4]) < 0.99 * sum(x.sa for x in g[j - 2 : j + 1])
            indicators.append((raw, signal, drop))

    def risk(j):
        return sum(4 * (not x[j] and x[2]) + (x[j] and not x[2]) for x in indicators)

    t.check(
        "十省表sa为季调总额。逐省在2019年1月至2025年9月逐月发出库存预警，"
        "甲以当月sales及之前两月连续两次严格环比下降为条件，乙在sa上作同样判断。"
        "若下三个月sa合计严格低于截至当月三个月sa合计的99%，认定事件发生。每个省月独立计分，漏报罚4，误报罚1，其余为0。"
        "报事件数 events、甲乙预警总次数 raw、adjusted、各自总罚分 costA、costB，及两者均漏的事件数 blind。"
        "选损失较低者（同分保留甲）。解释重叠窗口对证据独立性的影响，并说明若季调序列经事后修订，如何避免回测偏乐观。"
        "验证方案请针对所选预警规则的后续相对成本。",
        [
            "按两种成本及误漏报权重选规则，不能只比较预警数。",
            "指出连续月份共用过去或未来观测，同一波下行可能贡献多个事件，不能当独立重复。",
            "说明应使用预警时可得的历史版本或前瞻冻结输入，避免季调修订吸收未来信息。",
            "用独立后续时期实时预警日志及后续销售或库存台账配对比较成本，判断原选择是否反转。",
        ],
        dict(
            events=sum(x[2] for x in indicators),
            raw=sum(x[0] for x in indicators),
            adjusted=sum(x[1] for x in indicators),
            costA=risk(0),
            costB=risk(1),
            blind=sum(c and not a and not b for a, b, c in indicators),
        ),
        """WITH a AS (SELECT ym,sales<lag(sales) OVER w AND lag(sales) OVER w<lag(sales,2) OVER w x,
           sa<lag(sa) OVER w AND lag(sa) OVER w<lag(sa,2) OVER w y,
           100*sum(sa) OVER(w ROWS BETWEEN 1 FOLLOWING AND 3 FOLLOWING)<
           99*sum(sa) OVER(w ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) z
           FROM t WINDOW w AS (PARTITION BY geo ORDER BY ym))
           SELECT sum(z),sum(x),sum(y),sum(iif(z,4*(1-x),x)),sum(iif(z,4*(1-y),y)),sum(z AND NOT x AND NOT y)
           FROM a WHERE ym BETWEEN 201901 AND 202509""",
    )

    pairs = {6: 7, 10: 11, 19: 20}
    rows = t.table(23, "sales", 201701, 202512, lambda k: k[1] in pairs or k[1] in pairs.values())
    totals = {k: sum(x.sales for x in g) for k, g in groups(rows, lambda r: (r.geo, r.ym // 100)).items()}
    pooled = [sum(totals[k, y] for k in pairs) for y in [2019, 2025]]
    city = [sum(totals[k, y] for k in pairs.values()) for y in [2019, 2025]]
    rural = [p - q for p, q in zip(pooled, city)]
    relative = {
        k: totals[v, 2025] / totals[k, 2025] - totals[v, 2019] / totals[k, 2019] for k, v in pairs.items()
    }
    t.check(
        "地域码6、10、19为三省，题设按统计嵌套关系各自包含都市区7、11、20（按顺序一一对应）。仅比较2019与2025全年销售总额。"
        "报三都市区合计增长率 metro、三省扣除各自都市区后合计增长率 rest（均为后/前−1）、"
        "三都市区合计增量占三省合计增量的比例 contribution，逐省都市区占本省销售额份额变化（2025减2019）"
        "的最小值 worst、对应省码 region（平局取小码），以及份额严格下降省数 fallen。"
        "若rest>metro且至少两省份额下降，优先在都市区外试设仓。说明如何避免地域重复计算，并从余量地域构成及销售地与收货地关系解释为何余量不等于农村需求。"
        "验证方案请针对都市区外设仓的实际配送收益。",
        [
            "结合增长率与份额下降省数决定是否优先都市区外试仓。",
            "说明都市区已在相应省内，需从省额扣除后再汇总余量，不能把两层相加。",
            "指出余量包括其他城市或小城镇，且销售地不必是终端收货地，不能直接等同农村需求。",
            "由独立配送地址和运单确认都市区内外需求，对照备选仓位的履约成本或交期。",
        ],
        dict(
            metro=city[1] / city[0] - 1,
            rest=rural[1] / rural[0] - 1,
            contribution=(city[1] - city[0]) / (pooled[1] - pooled[0]),
            worst=min(relative.values()),
            region=min(relative, key=relative.get),
            fallen=sum(x < 0 for x in relative.values()),
        ),
        """WITH a AS (SELECT p.geo k,sum(p.sales*(p.ym<202001)) u,sum(p.sales*(p.ym>202500)) v,
           sum(c.sales*(p.ym<202001)) x,sum(c.sales*(p.ym>202500)) y
           FROM t p JOIN t c ON p.ym=c.ym AND c.geo=p.geo+1
           WHERE p.ym/100 IN (2019,2025) GROUP BY p.geo),
           b AS (SELECT *,1.0*y/v-1.0*x/u d FROM a)
           SELECT 1.0*sum(y)/sum(x)-1,1.0*sum(v-y)/sum(u-x)-1,1.0*sum(y-x)/sum(v-u),
           min(d),(SELECT k FROM b ORDER BY d,k LIMIT 1),sum(d<0) FROM b""",
    )

    rows = t.table(24, "build food home general fuel wear", 201901, 202512, lambda k: k[1] in regions)
    cohorts = {k: g for k, g in groups(rows, lambda r: r.geo).items() if all(None not in r for r in g)}

    def comparison(g):
        v = [[sum(r[j] for r in period) for j in range(2, 8)] for period in [g[:12], g[-12:]]]
        return sum(abs(x / sum(v[0]) - y / sum(v[1])) for x, y in zip(*v)) / 2

    distance = {k: comparison(g) for k, g in cohorts.items()}
    top = max(distance, key=distance.get)
    base = sum(r.food for g in cohorts.values() for r in g[:12])
    total = sum(sum(r[2:]) for g in cohorts.values() for r in g[:12])
    now = sum(r.food for g in cohorts.values() for r in g[-12:])
    end = sum(sum(r[2:]) for g in cohorts.values() for r in g[-12:])
    t.check(
        "十省未季调六类销售额，build建材园艺、food食品饮料、home家居电子、general综合百货、fuel燃料、wear服饰等。"
        "只留全表84个月六类均有值的省。逐省分别按2019与2025全年六类合计为分母构成六项销售份额，"
        "迁移量定义为两年份额向量对应项差的绝对值之和的一半。报入选省数 eligible、最大迁移量 peak、"
        "对应省码 region（同值取小码）、各入选省迁移量算术均值 avg，以及把入选省金额先合并后food份额的2025减2019之差 foodShift。"
        "若peak超过0.04，优先在该省重配货架。说明为何除以二，及用名义销售结构做实物配置的一个偏差机制。"
        "验证方案请针对按销售额重配货架的实际效果。",
        [
            "根据最大迁移量和门槛决定是否优先在指定省重配。",
            "说明总份额固定，上升项之和等于下降项绝对和，除二消除转移的双计。",
            "说明品类相对价格或包装体积变化如何让金额份额变化偏离所需货架空间。",
            "用独立实物销量和缺货记录对照调整及未调整门店，检验重配收益。",
        ],
        dict(
            eligible=len(cohorts),
            peak=distance[top],
            region=top,
            avg=mean(distance.values()),
            foodShift=now / end - base / total,
        ),
        """WITH a AS (SELECT geo FROM t GROUP BY geo HAVING count(build+food+home+general+fuel+wear)=84),
           b AS (SELECT geo,ym/100 y,sum(build) x,sum(food) f,sum(home) h,sum(general) g,sum(fuel) u,sum(wear) w,
           sum(build+food+home+general+fuel+wear)*1.0 s FROM t JOIN a USING(geo) GROUP BY geo,y),
           c AS (SELECT geo,p.f i,p.s j,q.f k,q.s l,(abs(p.x/p.s-q.x/q.s)+abs(p.f/p.s-q.f/q.s)+
           abs(p.h/p.s-q.h/q.s)+abs(p.g/p.s-q.g/q.s)+abs(p.u/p.s-q.u/q.s)+abs(p.w/p.s-q.w/q.s))/2 d
           FROM b p JOIN b q USING(geo) WHERE p.y=2019 AND q.y=2025)
           SELECT count(*),max(d),(SELECT geo FROM c ORDER BY d DESC,geo LIMIT 1),avg(d),
           sum(k)/sum(l)-sum(i)/sum(j) FROM c""",
    )


def water():
    cube = "38100037"
    data = list(
        read(
            cube,
            "Pivot intake, recirculation, discharge and their STATUS quality codes. "
            "Millions of cubic metres. Sector IDs are cube coordinates, not NAICS.",
        )
    )
    t = Panel(
        cube,
        "yr sector",
        "加拿大制造业用水调查，yr为调查年份，sector为行业码（1为全行业）。"
        "取水 intake、循环水量 reuse、排水 drain 均为百万立方米，视各列是否列出。"
        "以q开头的列为对应估计质量标记，A至D依次降低，E须谨慎，缺失不视作零。",
    )
    for (_, j, k), yr, r in data:
        field = ["intake", "reuse", "drain"][j - 1]
        t.add((yr, k), field, r["VALUE"])
        t.add((yr, k), "q" + field, r["STATUS"])

    rows = t.table(25, "intake reuse qintake qreuse", 2017, 2024)
    full = {r.yr: r for r in rows if r.sector == 1}
    samples = groups(
        [
            r
            for r in rows
            if r.sector > 1 and r.intake is not None and r.reuse is not None and r.yr in (2021, 2024)
        ],
        lambda r: r.sector,
    )
    pairs = [g for g in samples.values() if len(g) == 2]
    volume = sum(b.reuse - a.reuse for a, b in pairs)
    total = full[2024].reuse - full[2021].reuse

    def ratio(g):
        return sum(x.reuse for x in g) / sum(x.intake + x.reuse for x in g)

    t.check(
        "只比较2021和2024。以全行业行计算循环水量变化 total（后减前），另取两年取水与循环量均有数值的同一批非合计行业。"
        "报配对行业数 pairs、配对合计循环量变化 matched、total减matched的余项 residual、"
        "2024配对循环量合计占全行业该量的比例 coverage，以及配对组循环占比的后减前差 shift，"
        "每年占比用组内循环合计除取水与循环之和的合计。"
        "若total与matched同为正且coverage至少0.8，才用作普遍升级循环系统的初步证据。解释余项可能包含什么，并结合全行业的质量标记说明解释限度，"
        "说明能否由循环增量推出等量节水。"
        "验证方案请针对升级循环系统能否降低同等产出的取水量。",
        [
            "同时核对总量与配对变化的方向和覆盖门槛，判断能否作为普遍升级的初证。",
            "说明余项涉及未配对行业，也可能含汇总估计差，且末年全行业估计标记提示谨慎，不能简单归为某个行业。",
            "指出处理规模、重复循环次数变化会改变循环量，等量替代外部取水需要额外条件。",
            "用独立厂级水表和产量记录在可比工况对照改造与未改造组，检验单位产出取水变化。",
        ],
        dict(
            total=total,
            pairs=len(pairs),
            matched=volume,
            residual=total - volume,
            coverage=sum(g[-1].reuse for g in pairs) / full[2024].reuse,
            shift=ratio([g[1] for g in pairs]) - ratio([g[0] for g in pairs]),
        ),
        """WITH a AS (SELECT p.sector k,p.intake i,p.reuse x,q.intake j,q.reuse y
           FROM t p JOIN t q USING(sector) WHERE p.yr=2021 AND q.yr=2024
           AND p.reuse+q.reuse+p.intake+q.intake IS NOT NULL),
           b AS (SELECT y-x d,y z FROM a WHERE k=1)
           SELECT d,count(*),sum(y)-sum(x),d-sum(y)+sum(x),1.0*sum(y)/z,
           1.0*sum(y)/sum(j+y)-1.0*sum(x)/sum(i+x) FROM a,b WHERE k<>1""",
    )

    rows = t.table(26, "intake drain qintake qdrain", 2007, 2024, lambda k: k[1] != 1)
    valid = [r for r in rows if r.drain is not None and r.intake is not None]
    over = [(round(10 * r.drain) - round(10 * r.intake), r) for r in valid]
    alarms = [(x, r) for x, r in over if x > 1]
    _, r = max(alarms, key=lambda z: z[0])
    t.check(
        "非合计行业中逐行业年仅保留取排两量均有数值的行。两量各自最多存在0.05的纯舍入误差。"
        "要排查即使只考虑舍入仍能断言排水严格大于取水的行。报有效行数 valid、符合排查条件的行数 flags、"
        "其中两标记均在A至C的行数 solid、所有排查行逐行最小可能正超量之和 lower，"
        "以及最大原始超量对应的行业码 sector 和年份 year（同值取早年再小码）。"
        "若solid至少1且lower超过20，开展边界复核。推导最坏舍入界，给出一种不违反守恒的可能机制，说明估计误差是否也已排除。"
        "验证方案请针对统一核算边界后排取差额是否仍超限。",
        [
            "结合高质量超限行和超量下界两条件，判断是否复核并定位最大行。",
            "推导一项向下另一项向上可消去0.10，严格超出才留正量，舍入界未覆盖抽样或计量误差。",
            "说明调用期初存水、厂界另有来水等如何使当期排水超过当期取水，未断言守恒失效。",
            "以独立进出口表计、库存或其他来水记录对照不同核算边界，检验超量是否持续。",
        ],
        dict(
            valid=len(valid),
            flags=len(alarms),
            solid=sum(r.qintake in ("A", "B", "C") and r.qdrain in ("A", "B", "C") for x, r in alarms),
            lower=sum(x - 1 for x, _ in alarms) / 10,
            sector=r.sector,
            year=r.yr,
        ),
        """WITH a AS (SELECT *,round(10*(drain-intake)) d FROM t WHERE drain+intake IS NOT NULL),
           b AS (SELECT sector,yr FROM a ORDER BY d DESC,yr,sector LIMIT 1)
           SELECT count(*),sum(d>1),sum(d>1 AND qintake IN ('A','B','C') AND qdrain IN ('A','B','C')),
           sum(max(d-1,0))/10.0,b.sector,b.yr FROM a,b""",
    )

    rows = t.table(27, "intake reuse drain qintake qreuse qdrain", 2007, 2024, lambda k: k[1] != 1)
    # A conservative water recovery potential is evaluated independently at each end.
    g = groups([r for r in rows if r.yr in [2020, 2024] and None not in r[2:5]], lambda r: r.sector)
    projects = {
        k: [min(0.15 * r.drain, max(0, 0.90 * r.intake - r.reuse)) for r in a]
        for k, a in g.items()
        if len(a) == 2
    }
    options = {}
    for i, j in combinations(sorted(projects), 2):
        a, b = [projects[i][k] + projects[j][k] for k in [0, 1]]
        options[i, j] = (min(a, b), b, a)
    chosen = max(options, key=options.get)
    secure, new, old = options[chosen]
    t.check(
        "只取2020与2024两年三项水量均有值的非合计行业，质量标记仅作解释。固定选两个不同行业试点。"
        "每个行业年可新增循环量取当年排水量的15%与max(0,0.90×取水量−已有循环量)两者较小值。"
        "逐年把两行业潜力相加，选使两年合计潜力中较小者最大的组合，并列先看2024合计大，再按排序后的行业码对字典序小。"
        "报行业码 first、second（升序）、该组合2020合计 old、2024合计 recent、两者较小值 secure，"
        "及同一候选集中只优化2024时的最大潜力减recent所得 regret。若secure至少225才推进。"
        "解释为何先合计再取较小值，结合入选两行业的质量标记，分析统计精度和工程可回收比例对落地的限制。"
        "验证方案请针对两个行业合计最低循环潜力能否兑现。",
        [
            "按稳健潜力门槛判断是否推动对应的两个试点。",
            "说明两个行业共享同一调查年份情景，各行业最低值可能不同年，逐项取低再加会过于保守。",
            "结合入选数据质量标记及水质或处理约束说明估计和回收比例都非工程保证。",
            "用独立回用试验与分表计量在两个行业对照可回收率和新增循环量，检验最低总潜力。",
        ],
        dict(
            first=chosen[0],
            second=chosen[1],
            old=old,
            recent=new,
            secure=secure,
            regret=max(v[1] for v in options.values()) - new,
        ),
        """WITH a AS (SELECT yr,sector,min(15*drain,max(0,90*intake-100*reuse))/100.0 p
           FROM t WHERE yr IN (2020,2024) AND intake+reuse+drain IS NOT NULL),
           b AS (SELECT x.sector i,y.sector j,sum((x.yr=2020)*(x.p+y.p)) u,sum((x.yr=2024)*(x.p+y.p)) v
           FROM a x JOIN a y USING(yr) WHERE x.sector<y.sector GROUP BY i,j HAVING count(*)=2)
           SELECT i,j,u,v,min(u,v),max(v) OVER()-v FROM b ORDER BY min(u,v) DESC,v DESC,i,j LIMIT 1""",
    )


def waste():
    cube = "38100179"
    data = list(
        read(
            cube,
            "Canada or ten provinces. Non-overlapping dry material member codes "
            "2–7, 9–11, 13. All-source counts and source splits are independent published columns.",
        )
    )
    t = Panel(
        cube,
        "yr reg mat",
        "加拿大废物分流表，吨，yr为统计年，reg为地区码（1为全国、2至11为各省），"
        "mat为材料码（2纸纤维、3玻璃、4黑色金属、5铜铝、6混合金属、7大型家电、9塑料、10屋顶盒及无菌容器、11纺织品、13建筑拆改物）。"
        "allT为全部来源，home为住宅来源，other为非住宅来源，视列是否提供，空白不可填零。",
    )
    for (reg, mat, k), yr, r in data:
        if reg <= 11 and mat in (2, 3, 4, 5, 6, 7, 9, 10, 11, 13):
            t.add((yr, reg, mat), ["allT", "home", "other"][k - 1], r["VALUE"])

    rows = t.table(28, "home other", 2018, 2024, lambda k: k[1] == 1)
    section = {y: [r for r in rows if r.yr == y] for y in (2018, 2024)}

    def aggregate(g):
        return sum(r.home + r.other for r in g)

    a, b = section.values()
    before = sum(r.home for r in a) / aggregate(a)
    after = sum(r.home for r in b) / aggregate(b)
    weighted = {
        q.mat: (p.home + p.other) / aggregate(a) * (q.home / (q.home + q.other) - p.home / (p.home + p.other))
        for p, q in zip(a, b)
    }
    within = sum(weighted.values())
    t.check(
        "全国十类材料，仅对比2018与2024。每类总量按home+other定义。"
        "报两年住宅总量占十类总量的比例 base、last。固定2018各材料总量占十类总量的权重，乘各类住宅比例的2024减2018之差，"
        "得到各类内部贡献。报其和 within、剩余结构项 mix=last−base−within、绝对内部贡献最大材料码 material"
        "（并列取小码）和该项有符号贡献 effect。若|within|>|mix|，优先核查该材料的来源构成，否则优先核查材料组合。"
        "指出该材料内部贡献的方向，解释结构项用哪一年的类内比例加权才能复原，并说明住宅份额变化能否证明居民参与率同向变化。"
        "验证方案请针对主导材料的来源构成或居民参与率解释。",
        [
            "根据两项绝对规模选择核查方向，并说明主导材料贡献的方向。",
            "指出固定早期权重算类内项后，结构项应取份额权重变化乘末期类内比例求和。",
            "说明非住宅分流量或人均分流量变化也能改变住宅份额，缺少参与户数和基数。",
            "用独立称重分类及参与户记录在同材料、同服务区对照两期，检验来源构成或参与率解释。",
        ],
        dict(
            base=before,
            last=after,
            within=within,
            mix=after - before - within,
            material=max(weighted, key=lambda k: abs(weighted[k])),
            effect=max(weighted.values(), key=abs),
        ),
        """WITH a AS (SELECT mat,yr,(home+other)*1.0 n,1.0*home/(home+other) f,
           1.0*(home+other)/sum(home+other) OVER(PARTITION BY yr) w FROM t WHERE yr IN (2018,2024)),
           b AS (SELECT mat,x.f p,y.f q,x.w u,y.w v,x.w*(y.f-x.f) d FROM a x JOIN a y USING(mat)
           WHERE x.yr=2018 AND y.yr=2024),
           c AS (SELECT mat k,d z FROM b ORDER BY abs(d) DESC,mat LIMIT 1)
           SELECT sum(p*u),sum(q*v),sum(d),sum(q*(v-u)),k,z FROM b,c""",
    )

    rows = t.table(29, "allT home other", 2018, 2024, lambda k: k[1] > 1)
    valid = [r for r in rows if r.allT and r.home is not None and r.other is not None and r.home + r.other > 0]

    def allocate(r):
        return r.allT * r.home / (r.home + r.other)

    totals = {k: sum(allocate(r) - r.home for r in g) for k, g in groups(valid, lambda r: r.reg).items()}
    worst = max(totals, key=lambda k: abs(totals[k]))
    t.check(
        "十省数据，筛选allT正、home与other同时有值且和为正的省年材料行。按住宅吨数每吨补贴80加元。"
        "甲直接用home，乙把每行allT按该行home与other的比例重新分摊，取其中住宅量。"
        "报入选行数 rows、因两分项之和不等于allT而需调账的入选行数 changed，乙减甲总补贴差 net、"
        "逐行补贴差绝对值之和 gross，按省先汇总有符号差后绝对值最大省码 region（同值取小码）和该省有符号差 delta，金额报加元。"
        "若gross超过5000加元，暂缓自动调账。说明最大影响省补贴增减方向、为何不能仅凭net判断，及比例调账对合计和分项相对比例可信度的假设。"
        "验证方案请针对比例调账对住宅量估计的影响。",
        [
            "依据逐行绝对调整额的门槛判断是否暂缓，并说明最大影响省增加还是减少。",
            "说明正负补贴差能跨地区或年份抵消，净差无法代表个别受款方受影响程度。",
            "指出乙信任合计绝对量及两个分项的相对比例，若错误集中在一项则可能错分。",
            "用独立来源标签与磅单对照甲乙对住宅量或应发补贴的误差，检验按比例调整。",
        ],
        dict(
            rows=len(valid),
            changed=sum(r.home + r.other != r.allT for r in valid),
            net=80 * sum(totals.values()),
            gross=80 * sum(abs(allocate(r) - r.home) for r in valid),
            region=worst,
            delta=80 * totals[worst],
        ),
        """WITH a AS (SELECT reg,allT-home-other d,80.0*home*(allT-home-other)/(home+other) x
           FROM t WHERE allT>0 AND home+other>0),
           b AS (SELECT reg,sum(x) z FROM a GROUP BY reg ORDER BY abs(z) DESC,reg LIMIT 1)
           SELECT count(*),sum(d<>0),sum(x),sum(abs(x)),b.reg,b.z FROM a,b""",
    )

    rows = t.table(30, "allT", 2016, 2024, lambda k: k[1] > 1 and k[2] == 9)
    sites = groups([r for r in rows if r.allT is not None], lambda r: r.reg)
    packages = {}
    for k, g in sites.items():
        if len(g) == 6:
            scale = median([r.allT for r in g[:4]])
            cost = 1 + math.ceil(scale / 20000)
            packages[k] = (cost, min(scale, 50000), sum(min(r.allT, 50000) for r in g[4:]))
    plans = []
    for size in range(1, len(packages) + 1):
        for keys in combinations(sorted(packages), size):
            c, a, b = map(sum, zip(*(packages[k] for k in keys)))
            if c <= 12:
                plans.append((-a, c, keys, b))
    minus, c, keys, actual = min(plans)
    best = max(p[-1] for p in plans)
    t.check(
        "十省塑料，候选限2016、2018、2020、2022、2023、2024六年allT均有数值的省。各候选省可建一站，"
        "用前四期allT中位数M（中间两值均值）定成本点数1+向上取整(M/20000)，预计年处理量min(M,50000)。"
        "预算12点，在此候选集中最大化所选省预计年处理量之和，平局取成本低再按省码升序列表字典序小。"
        "报站数 count、所用点数 cost、预计年处理合计 planned。"
        "以各站每年min(当年allT,50000)回放2023和2024，报方案两年处理合计 served、同一候选集和成本预算下事后选固定一组站的最大两年处理合计 best。"
        "若served≥0.95×best，保留方案。说明如何保证整数最优、按单位收益贪心是否必然最优，以及按六年完整性预筛对回测外推的风险。"
        "验证方案请针对选定布点对未来实际分流量的覆盖能力。",
        [
            "以回放处理量相对事后上限的比例判断是否保留。",
            "说明枚举可行子集或使用0/1背包等保证完整性，固定成本和上限下简单贪心未必最优。",
            "指出用评价年份的可得性预筛引入事后选择，结果仅适用于此完整子集。",
            "以决策时可用名册冻结站点，对照新时期独立磅单记录下的替代布点与容量约束，检验覆盖。",
        ],
        dict(count=len(keys), cost=c, planned=-minus, served=actual, best=best),
        """WITH RECURSIVE a AS (SELECT reg,yr,allT x,row_number() OVER(PARTITION BY reg,yr>2022 ORDER BY allT) j
           FROM t WHERE allT IS NOT NULL),b AS (SELECT reg,avg(iif(yr<=2022 AND j IN (2,3),x,NULL)) m,
           sum(iif(yr>2022,min(x,50000),0)) v FROM a GROUP BY reg HAVING count(*)=6),
           z(k,n,c,u,v,path) AS (SELECT 0,0,0,0,0,'' UNION ALL
           SELECT reg,n+1,c+1+cast((2*m+39999)/40000 AS int),u+min(m,50000),z.v+b.v,path||printf('%02d',reg)
           FROM z JOIN b ON reg>k WHERE c<=12)
           SELECT n,c,u,v,max(v) OVER() FROM z WHERE c<=12 ORDER BY u DESC,c,path LIMIT 1""",
    )


def audit():
    if (
        [item["id"] for item in ITEMS] != [f"s{n:02d}" for n in range(1, 31)]
        or len(SOURCES) != 8
        or any(not 1 <= len(v["tables"]) <= 5 for v in SOURCES.values())
        or any(
            len({v[k] for v in SOURCES.values()}) != 8
            for k in ("url", "sha256", "sourceName", "sourceId", "survey")
        )
        or any(len({q[k] for q in ITEMS}) != len(ITEMS) for k in ("sha256", "questionSha256", "csv"))
    ):
        raise ValueError("Coverage or uniqueness check failed")
    # Historical Canadian cubes, including any alternate table views on the same cube.
    for code in ("23100216", "20100085", "16100047"):
        if code in PINS:
            raise ValueError(f"Reused data cube {code}")
    history = OUT.parent / "control" / "used.json"
    if history.exists():
        previous = json.loads(history.read_text(encoding="utf-8"))
        for cube in PINS:
            src = SOURCES[cube + ".zip"]
            aliases = [cube, src["sourceName"].split(" · ")[0], src["sourceId"], src["url"]]
            if src["formerCansim"]:
                aliases.append(src["formerCansim"])
            for old in previous:
                values = [str(v).casefold() for v in old.values() if v]
                if any(alias.casefold() in value for value in values for alias in aliases) or any(
                    cube in re.sub(r"[- ]", "", v) for v in values
                ):
                    raise ValueError(f"Historical source overlap: {cube}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Use only cached byte-pinned archives")
    args = parser.parse_args()
    RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda code: fetch(code, args.offline), PINS))
    for fn in (power, gas, cement, airports, transit, retail, water, waste):
        fn()
    audit()
    for file, data in [("manifest", ITEMS), ("provenance", SOURCES)]:
        (OUT / (file + ".json")).write_text(
            json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
            encoding="utf-8",
            newline="\n",
        )
    print(
        len(SOURCES),
        "sources,",
        len(ITEMS),
        "tasks,",
        sum(len(q["expected"]) for q in ITEMS),
        "metrics,",
        sum(q["rows"] for q in ITEMS),
        "rows",
    )


if __name__ == "__main__":
    main()
