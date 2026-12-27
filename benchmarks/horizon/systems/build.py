"""Rebuild the Horizon civic systems panel from pinned government extracts."""

import argparse
import csv
import importlib.util
import json
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import date
from math import ceil
from pathlib import Path
from statistics import mean
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("panel", ROOT / "benchmarks/clarity/systems/build.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
OUT = base.OUT = ROOT / "build/horizon/systems"
RAW = OUT / "raw"
groups = base.groups

# Publisher, dataset, ordered columns, time filter, total sort, ceiling,
# expected byte count, SHA-256, rows. A changed extract is never silently substituted.
PINS = {
    "vxuj-8kew": (
        "data.ny.gov",
        "MTA Daily Ridership Data 2020–2025",
        "date,"
        "subways_total_estimated_ridership,"
        "subways_of_comparable_pre_pandemic_day,"
        "buses_total_estimated_ridersip,"
        "buses_of_comparable_pre_pandemic_day,"
        "lirr_total_estimated_ridership,"
        "metro_north_total_estimated_ridership,"
        "bridges_and_tunnels_total_traffic",
        "",
        "date",
        5000,
        152250,
        "44b6ec84d03fc370828ef6322a1605a4c566edc8edab029787a305125b0b08b4",
        1776,
    ),
    "65db-xm6k": (
        "data.seattle.gov",
        "Seattle Fremont Bridge Bicycle Counter",
        "date,fremont_bridge,fremont_bridge_nb,fremont_bridge_sb",
        "date >= '2013-01-01T00:00:00' AND date < '2020-01-01T00:00:00'",
        "date,fremont_bridge,fremont_bridge_nb,fremont_bridge_sb",
        70000,
        2511336,
        "e91a63d303854578ee6fcbd5ec8c612ae28b6ecebb19f9cf2b1991938e721d7e",
        61344,
    ),
    "ebb7-mvp5": (
        "data.cityofnewyork.us",
        "NYC DSNY Monthly Tonnage Data",
        "month,borough_id,communitydistrict,refusetonscollected,papertonscollected,mgptonscollected",
        "month < '2025'",
        "month,borough_id,communitydistrict",
        40000,
        1127076,
        "02838c3da2ef8f4e32d89102affbe9535916deaf9a3392f349811ad584098808",
        24057,
    ),
    "ia2d-e54m": (
        "data.cityofnewyork.us",
        "Water Consumption in the City of New York",
        "year,"
        "new_york_city_population,"
        "nyc_consumption_million_gallons_per_day,"
        "per_capita_gallons_per_person_per_day",
        "year <= '2024'",
        "year",
        100,
        2302,
        "7aaa6fa6c38bb3919b4c1843da09838f3dd4ad5b565a32acafbea8b54403a7fe",
        65,
    ),
    "5neh-572f": (
        "data.cityofchicago.org",
        "CTA Ridership L Station Entries Daily Totals",
        "date,station_id,daytype,rides",
        "date >= '2018-01-01T00:00:00' AND date < '2024-01-01T00:00:00'",
        "date,station_id",
        400000,
        13985613,
        "0681e9aa8ec17895a14e7a5d3981fed05160cec7864b1aa6c8bd31042814be84",
        313710,
    ),
    "g3qu-7q2u": (
        "data.lacity.org",
        "LAX Passenger Traffic by Terminal",
        "reportperiod,terminal,arrival_departure,domestic_international,passenger_count",
        "reportperiod < '2024-01-01T00:00:00'",
        "reportperiod,terminal,arrival_departure,domestic_international,passenger_count",
        30000,
        519035,
        "46a571259d82be722bcda6a75e59c27a14b9eaaf4e7d15978e77c8262dbb208c",
        7883,
    ),
    "97es-3tbw": (
        "data.cityofchicago.org",
        "Chicago Public Library 2021 Circulation by Location",
        "branch,"
        "january,"
        "february,"
        "march,"
        "april,"
        "may,"
        "june,"
        "july,"
        "august,"
        "september,"
        "october,"
        "november,"
        "december,"
        "ytd",
        "",
        "branch",
        200,
        8897,
        "685ff0e80294e8881bf2f17b4df0c284dafe088ca316ac6326196261b812b182",
        85,
    ),
    "tgsq-5m6e": (
        "data.austintexas.gov",
        "Austin Public Library Visitors",
        "month_date,location_acronym,gate_id,people_in,people_out",
        "month_date < '2026-01-01T00:00:00'",
        "month_date,location_acronym,gate_id,people_in,people_out",
        30000,
        60904,
        "dfe4350e06c955322794bf79588ebeec9c7c637040587a5b4730be5285638070",
        1183,
    ),
}


def query(code):
    host, _, cols, where, order, limit, *_ = PINS[code]
    url = f"https://{host}/resource/{code}.csv?$select={cols}"
    if where:
        url += "&$where=" + quote(where, safe="")
    return url + f"&$order={order}&$limit={limit}"


def fetch(code, offline):
    path = RAW / (code + ".csv")
    size, digest, count = PINS[code][-3:]
    if path.exists():
        data = path.read_bytes()
    elif offline:
        raise FileNotFoundError(path)
    else:
        data = subprocess.check_output(
            [
                "curl",
                "--disable",
                "--proto",
                "=https",
                "--fail",
                "--silent",
                "--show-error",
                "--retry",
                "2",
                "--max-time",
                "120",
                "--max-filesize",
                str(size),
                query(code),
            ]
        )
    if len(data) != size or base.sha(data) != digest or count >= PINS[code][5]:
        raise ValueError(f"Unexpected snapshot or pagination limit: {code}")
    if not path.exists():
        with path.open("xb") as f:
            f.write(data)


class Panel(base.Panel):
    """Use the same CSV delivery, independent SQLite check and scoring contract as Clarity."""

    def __init__(self, code, keys, intro, note):
        self.code = code
        host, name, _, _, _, _, size, digest, count = PINS[code]
        self.src = base.SOURCES[code + ".csv"] = dict(
            sourceId="socrata-" + code,
            domain="systems",
            sourceName=name,
            url=f"https://{host}/d/{code}",
            download=query(code),
            rows=count,
            bytes=size,
            sha256=digest,
            transformation=note,
            tables=[],
        )
        self.keys = keys.split()
        self.intro = intro
        self.rows = defaultdict(dict)

    def read(self):
        with (RAW / (self.code + ".csv")).open(encoding="utf-8-sig", newline="") as f:
            reader = csv.reader(f)
            if next(reader) != PINS[self.code][2].split(","):
                raise ValueError(self.code)
            n = 0
            for n, row in enumerate(reader, 1):
                yield row
            if n != self.src["rows"]:
                raise ValueError(self.code)

    def put(self, key, fields, values):
        for field, value in zip(fields.split(), values, strict=True):
            self.add(key, field, value)


def day(s):
    return int(s[:10].replace("-", ""))


def month(s):
    return int(s[:7].replace("-", ""))


def mta():
    p = Panel(
        "vxuj-8kew",
        "day dow",
        "纽约大都会交通署的逐日初估，day 为年月日，dow 从周一1到周日7。",
        "Parse service dates and ISO weekdays. Preserve daily estimates and published ratios.",
    )
    for d, *values in p.read():
        p.put(
            (day(d), date.fromisoformat(d[:10]).isoweekday()), "metro bus mr br lirr north road", values
        )
    if len(p.rows) != (date(2025, 1, 9) - date(2020, 3, 1)).days + 1:
        raise ValueError("calendar")
    r = p.table(1, "mr br", 20200501, 20250109)
    hits = [x.mr >= 0.6 and x.br >= 0.6 for x in r]
    ends = [r[i] for i in range(27, len(r)) if sum(hits[i - 27 : i + 1]) >= 21]
    p.check(
        "2020年5月起，mr、br 分别为地铁和公交相对疫情前各自可比日的客流比。两者同日均达0.60算达标。"
        "找首次达标日期 first，完整28日滚窗内至少21天达标的首个窗末 start、这种窗的总数 windows，"
        "以及 start 次日起28日的达标天数 future。用同一21天标准判断首个信号是否延续。"
        "评估独立重复性和基期风险，并设计对持续恢复的验证。",
        [
            "按后续非重叠窗的21天判据给出是否延续，区分单日跳升与持续性。",
            "说明相邻滚窗共享27天，窗口数会把一次持续事件算多次。",
            "指出可比日基准或比率舍入会改变临界达标，不代表绝对客流相等。",
            "用核定票务量按同一星期结构重建基准，检验后续独立月份，若频繁跌破则否定稳定恢复。",
        ],
        dict(
            first=next(x.day for x, h in zip(r, hits) if h),
            start=ends[0].day,
            windows=len(ends),
            future=sum(hits[r.index(ends[0]) + 1 : r.index(ends[0]) + 29]),
        ),
        """WITH a AS (SELECT day, mr>=.6 AND br>=.6 AS h FROM t),
        b AS (SELECT *,sum(h) OVER w s,count(*) OVER w n,
        sum(h) OVER (ORDER BY day ROWS BETWEEN 1 FOLLOWING AND 28 FOLLOWING) f FROM a
        WINDOW w AS (ORDER BY day ROWS 27 PRECEDING))
        SELECT (SELECT min(day) FROM a WHERE h), min(day), count(*),
        (SELECT f FROM b WHERE n=28 AND s>=21 ORDER BY day LIMIT 1) FROM b WHERE n=28 AND s>=21""",
    )

    r = p.table(2, "metro", 20231201, 20241231)
    errors = [
        (r[i].metro - r[i - 7].metro, r[i].metro - mean(r[i - j].metro for j in (7, 14, 21, 28)))
        for i in range(31, len(r))
    ]
    p.check(
        "metro 是地铁人次。对2024每一天仅用此前实测，A报7天前值，B报前7、14、21、28天四值均数。"
        "给两者日均绝对误差 mae_a、mae_b，及按低估每人次损失3、高估损失1计算的日均损失 loss_a、loss_b，"
        "B绝对误差严格更小的天数 wins。按损失选方案，解释与胜率或绝对误差的关系、异常如何传播，并设计上线前复核。",
        [
            "按不对称损失比较并说明与绝对误差排序是否一致。",
            "胜率忽略误差幅度且无偏好方向，给出对调度的含义。",
            "单次假日波动可被均值稀释却传给多个后续同星期日，说明权衡。",
            "用下一季独立闸机核定值冻结两法逐日前推，若推荐方案在同损失下更差则撤回。",
        ],
        dict(
            mae_a=mean(abs(a) for a, b in errors),
            mae_b=mean(abs(b) for a, b in errors),
            loss_a=mean(max(3 * a, -a) for a, b in errors),
            loss_b=mean(max(3 * b, -b) for a, b in errors),
            wins=sum(abs(b) < abs(a) for a, b in errors),
        ),
        """WITH e AS (SELECT day,metro-lag(metro,7) OVER w a,
        metro-(lag(metro,7) OVER w+lag(metro,14) OVER w+lag(metro,21) OVER w+
        lag(metro,28) OVER w)/4.0 b FROM t WINDOW w AS (ORDER BY day))
        SELECT avg(abs(a)),avg(abs(b)),avg(max(3*a,-a)),avg(max(3*b,-b)),
        sum(abs(b)<abs(a)) FROM e WHERE day>=20240101""",
    )

    r = p.table(3, "lirr north", 20210101, 20241231)
    shares, weights = {}, {}
    for year in (2021, 2024):
        cells = groups([x for x in r if x.day // 10000 == year], lambda x: x.dow > 5)
        v = [sum(x.lirr + x.north for x in cells[j]) for j in range(2)]
        weights[year] = [n / sum(v) for n in v]
        shares[year] = [sum(x.lirr for x in cells[j]) / v[j] for j in range(2)]

    def mix(a, b):
        return sum(w * s for w, s in zip(weights[a], shares[b]))

    old, new, fixed = mix(2021, 2021), mix(2024, 2024), mix(2021, 2024)
    p.check(
        "lirr 和 north 为两条通勤铁路系统人次。计算2021、2024全年 lirr 占两者合计的份额 old、new。"
        "按周一至五和周六日分层，以2021两层合计人次的构成加权2024各层份额得 fixed。"
        "报层内效应 inside=fixed−old、构成效应 mix=new−fixed。解释主要来源、交互分摊以及能否推出旅客改乘，设计验证。",
        [
            "比较两项的符号与绝对大小，明确谁主导总变化。",
            "指出先固定权重再换结构会把份额与权重的交互项归给构成，反序可能不同。",
            "不同线路服务区域或出行频次变化也能产生份额变化，不能由人次推出旅客改乘。",
            "另取匿名汇总的同起讫区出行调查，匹配班次和日型后若改乘率未升则不采纳转移解释。",
        ],
        dict(old=old, new=new, fixed=fixed, inside=fixed - old, mix=new - fixed),
        """WITH a AS (SELECT day/10000 y,dow>5 k,sum(lirr+north) n,sum(lirr) l
        FROM t GROUP BY y,k), b AS (SELECT 1.*sum(a.l)/sum(a.n) o,1.*sum(b.l)/sum(b.n) v,
        sum(1.*a.n*b.l/b.n)/sum(a.n) f FROM a JOIN a b USING(k) WHERE a.y=2021 AND b.y=2024)
        SELECT o,v,f,f-o,v-f FROM b""",
    )

    r = p.table(4, "road metro bus", 20220101, 20241231)
    train = groups([x for x in r if x.day < 20240101], lambda x: x.dow)
    hist = {k: (mean(x.road for x in a), mean(x.metro + x.bus for x in a)) for k, a in train.items()}
    held = [
        (x.road / hist[x.dow][0], (x.metro + x.bus) / hist[x.dow][1]) for x in r if x.day >= 20240101
    ]
    low = [b for a, b in held if a < 0.9]
    p.check(
        "road 为桥隧车次，metro、bus 为地铁、公交人次。用2022–23按 dow 分别估计车次与公共交通总人次的日均基准。"
        "2024各日实测分别除以对应基准，车次比低于0.90归低组。报低组天数 days、低组和其余日的公共交通比均值 low、rest、"
        "二者差 gap=low−rest、低组中公共交通比严格超1的比例 above。讨论是否支持车流改乘，指出混杂与单位限制，设计区分性复核。",
        [
            "结合组间差和低组超基准比例，区别组内高于基期和相对其余日增强。",
            "举出节假日或共同需求冲击同时影响两类出行，星期分层未完全消除。",
            "车次不等于人数且线路覆盖不同，不能守恒换算。",
            "另取车辆占用率和对应走廊客流，比较临时绕行与未受影响走廊，若客流无额外增加则反驳改乘。",
        ],
        dict(
            days=len(low),
            low=mean(low),
            rest=mean(b for a, b in held if a >= 0.9),
            gap=mean(low) - mean(b for a, b in held if a >= 0.9),
            above=mean(b > 1 for b in low),
        ),
        """WITH a AS (SELECT dow,avg(road) m,avg(metro+bus) v FROM t WHERE day<20240101 GROUP BY dow),
        b AS (SELECT road/m<.9 k,(metro+bus)/v z FROM t JOIN a USING(dow) WHERE day>=20240101),
        c AS (SELECT sum(k) n,avg(z) FILTER(WHERE k) x,avg(z) FILTER(WHERE NOT k) y,
        avg(z>1) FILTER(WHERE k) h FROM b) SELECT n,x,y,x-y,h FROM c""",
    )


def bridge():
    p = Panel(
        "65db-xm6k",
        "day dow hour",
        "西雅图弗里蒙特桥逐时自行车计数，day 为年月日，dow 周一1至周日7，hour 为当地小时起点。凡所用计数不足24个整点的日子整日剔除。",
        "Local date, ISO weekday, hour. Preserve missing readings.",
    )
    for d, *values in p.read():
        p.put(
            (day(d), date.fromisoformat(d[:10]).isoweekday(), int(d[11:13])),
            "total north south",
            values,
        )

    def days(n, cols, start, end):
        r = p.table(n, cols, start, end)
        return [
            a
            for a in groups(r, lambda x: x.day).values()
            if len(a) == 24 and all(None not in x for x in a)
        ]

    series = days(5, "total", 20130101, 20191231)

    def peak(a):
        return [sum(x.total for x in a[h : h + 3]) for h in range(22)]

    def load(a):
        return [sum(s) for s in zip(*map(peak, a))]

    def top(s):
        return s.index(max(s))

    fit = load([a for a in series if a[0].dow <= 5 and a[0].day < 20180101])
    test = [a for a in series if a[0].dow <= 5 and a[0].day >= 20180101]
    actual = load(test)
    oracle = sum(max(peak(a)) for a in test)
    p.check(
        "total 为双向合计。仅看周一至五，巡查覆盖固定连续3小时，不跨日。用2013–17总量 total 最大的窗口锁定起始小时 h，"
        "在2018–19评估其总覆盖 fixed、该期重新选固定窗的起点 best 和覆盖 tuned，及每天事后各选最佳窗的覆盖 oracle。"
        "并列选早。解释是否值得固定改班、两类差额的含义和排班可实现性，设计动态方案试验。",
        [
            "根据两期起点和固定覆盖差判断改班的历史收益。",
            "逐日最优减固定最优反映日间峰位异质性，区别于跨期漂移。",
            "逐日最优偷看当天全量，只是上界，不代表可排班。",
            "按独立人工计数，对随机匹配的工作日比较事前预测班与固定班，若无覆盖净增则放弃动态班。",
        ],
        dict(h=top(fit), fixed=actual[top(fit)], best=top(actual), tuned=max(actual), oracle=oracle),
        """WITH a AS (SELECT *,sum(total) OVER (PARTITION BY day ORDER BY hour ROWS BETWEEN CURRENT ROW AND 2 FOLLOWING) n,
        count(total) OVER (PARTITION BY day) c FROM t WHERE dow<=5),
        b AS (SELECT * FROM a WHERE c=24 AND hour<=21),
        d AS (SELECT hour,sum(n) FILTER(WHERE day<20180101) f,sum(n) FILTER(WHERE day>=20180101) g FROM b GROUP BY hour)
        SELECT hour,g,(SELECT hour FROM d ORDER BY g DESC,hour LIMIT 1),(SELECT max(g) FROM d),
        (SELECT sum(m) FROM (SELECT max(n) m FROM b WHERE day>=20180101 GROUP BY day))
        FROM d ORDER BY f DESC,hour LIMIT 1""",
    )

    series = days(6, "north south", 20150101, 20191231)
    from itertools import accumulate

    paths = [list(accumulate((x.north - x.south for x in a), initial=0)) for a in series]
    spans = [max(a) - min(a) for a in paths]
    p.check(
        "假想每次 north 向北岸库位存一辆、south 取一辆，只在整点结算，日初可自由设库存、日内不补。"
        "求每日满足不溢出且不缺车的最小容量，报告其均值 capacity、最大值 peak、最早达到最大值的日期 worst、"
        "当日最小容量下的初始库存 initial、各日只按末净流绝对值估算造成的平均低估 bias。解释边界、时间粒度和现实适用性，设计验证。",
        [
            "从含初始零点的累计净流极差及最低点推得容量和初始库存。",
            "结合低估解释日内抵消，小时内突发可使容量仍不足。",
            "过桥计数不等同实际还取车交易，库存可自由初始化也需条件。",
            "以独立分时还取日志逐笔回放对照整点方案，若出现缺车或满库则否定容量充足。",
        ],
        dict(
            capacity=mean(spans),
            peak=max(spans),
            worst=series[spans.index(max(spans))][0].day,
            initial=-min(paths[spans.index(max(spans))]),
            bias=mean(spans) - mean(abs(a[-1]) for a in paths),
        ),
        """WITH a AS (SELECT *,sum(north-south) OVER (PARTITION BY day ORDER BY hour) x FROM t),
        b AS (SELECT day,-min(0,min(x)) i,max(0,max(x))-min(0,min(x)) r,abs(sum(north-south)) z
        FROM a GROUP BY day HAVING count(x)=24 AND count(north-south)=24)
        SELECT (SELECT avg(r) FROM b),r,day,i,(SELECT avg(r-z) FROM b) FROM b ORDER BY r DESC,day LIMIT 1""",
    )

    series = days(7, "north south", 20130101, 20161231)

    def asym(a):
        return sum(x.north - x.south for x in a)

    def ratio(k):
        a = [d for d in series if (d[0].dow <= 5) == k]
        return sum(abs(asym(d)) for d in a) / sum(abs(asym([x])) for d in a for x in d)

    am = [asym(a[6:10]) for a in series]
    pm = [asym(a[16:20]) for a in series]
    p.check(
        "north、south 分别为北向和南向次数。方向净流为 north−south。周一至五、周末分别计算∑|日净流|/∑|小时净流| 得 work、weekend。"
        "再分两组报早6–9点与晚16–19点各自合计净流严格异号的日占比 flip_w、flip_e。"
        "判断日统计在哪组更掩盖方向冲突，检验通勤往返解释并指出竞争机制。",
        [
            "从比值较小的一组指出聚合抵消更严重，不能据此判流量小。",
            "以早晚反向比例交叉核查往返模式是否同向支持。",
            "不同骑行群体或休闲时段偏好亦可造成反向，缺少同人往返证据。",
            "通过独立自愿出行目的汇总对照工作日与周末，若早晚反向时通勤占比未升则削弱通勤解释。",
        ],
        dict(
            work=ratio(True),
            weekend=ratio(False),
            flip_w=mean(a * b < 0 for x, a, b in zip(series, am, pm) if x[0].dow <= 5),
            flip_e=mean(a * b < 0 for x, a, b in zip(series, am, pm) if x[0].dow > 5),
        ),
        """WITH a AS (SELECT dow<=5 w,abs(sum(north-south)) n,sum(abs(north-south)) d,
        sum(north-south) FILTER(WHERE hour BETWEEN 6 AND 9) *
        sum(north-south) FILTER(WHERE hour BETWEEN 16 AND 19)<0 f FROM t GROUP BY day HAVING count(north-south)=24)
        SELECT 1.*sum(n*w)/sum(d*w),1.*sum(n*(1-w))/sum(d*(1-w)),
        avg(f) FILTER(WHERE w),avg(f) FILTER(WHERE NOT w) FROM a""",
    )

    series = days(8, "total", 20170101, 20191231)

    def exceed(a):
        return sum(x.total >= 300 for x in a)

    bad = [a for a in series if exceed(a)]
    p.check(
        "total 为双向合计，以小时达300辆作为排查触发，连着多个小时仍逐小时计。"
        "报有效日 days、触发日 active、触发小时 hits、触发日中日均每小时不足150辆的比例 missed，"
        "及触发小时内计数占全部有效小时计数的比例 exposure。评价日均筛查是否满足漏报不超10%，"
        "区分流量暴露和拥堵，提出校准触发值的验证。",
        [
            "按漏报份额对照10%标准决定是否使用日均筛查。",
            "解释触发日频率与按通过量加权暴露的分母不同。",
            "流量高不必然表示低速或排队，拥堵甚至会压低通过量。",
            "独立抽样行程时间，同星期时段对照阈值上下，若未见延时增大则拒作拥堵阈值。",
        ],
        dict(
            days=len(series),
            active=len(bad),
            hits=sum(map(exceed, bad)),
            missed=mean(sum(x.total for x in a) < 3600 for a in bad),
            exposure=sum(x.total for a in bad for x in a if x.total >= 300)
            / sum(x.total for a in series for x in a),
        ),
        """WITH a AS (SELECT sum(total>=300) h,avg(total) m,sum(total) s,
        sum(total*(total>=300)) z FROM t GROUP BY day HAVING count(total)=24)
        SELECT count(*),sum(h>0),sum(h),avg(m<150) FILTER(WHERE h>0),1.*sum(z)/sum(s) FROM a""",
    )


def sanitation():
    p = Panel(
        "ebb7-mvp5",
        "ym district",
        "纽约环卫按社区区和年月记录的收集吨数，trash 为普通垃圾，paper 为纸，mgp 为金属玻璃塑料。",
        "Combine borough*100 + community district. Remove spaces and slash from year/month.",
    )
    for m, b, d, *values in p.read():
        p.put((int(m.replace(" / ", "")), 100 * int(b) + int(d)), "trash paper mgp", values)
    r = p.table(9, "trash paper mgp", 199001, 200512)
    ok = [x for x in r if None not in x]

    def diverted(a):
        return sum((x.paper or 0) + (x.mgp or 0) for x in a)

    def rate(a):
        return diverted(a) / (diverted(a) + sum(x.trash for x in a))

    # Scenario ceiling on each missing component, not an empirical confidence limit.
    cap = sum(x.trash * ((x.paper is None) + (x.mgp is None)) for x in r) * 0.25
    p.check(
        "三流分拣占比定义为纸和金玻塑总量除三流总量。报全字段完整行数 n、仅这些行占比 cc。"
        "对表内每个空单元，假设独立可取0至该行普通垃圾量的四分之一，求所有列示行合并占比下界 lo、上界 hi。"
        "判断能否稳健达到15%，说明取界机制、完整行选择风险和缺行限制，并设计核验。",
        [
            "按上下界相对15%区分必达、必不达或无法确定。",
            "普通量固定时分子与分母同步增且占比单调，说明端点可同时取。",
            "完整行可能集中于特定时期，界只覆盖表内单元且依赖上限，不涵盖整行缺失。",
            "分时期抽查独立过磅单并核对缺报区月，若单项超过假定上限则重建上界。",
        ],
        dict(
            n=len(ok),
            cc=rate(ok),
            lo=rate(r),
            hi=(diverted(r) + cap) / (sum(x.trash for x in r) + diverted(r) + cap),
        ),
        """WITH a AS (SELECT trash,paper+mgp s,coalesce(paper,0)+coalesce(mgp,0) v,
        .25*trash*((paper IS NULL)+(mgp IS NULL)) u FROM t)
        SELECT count(s),1.*sum(s)/sum(s+trash),1.*sum(v)/sum(v+trash),1.*sum(v+u)/sum(v+u+trash) FROM a""",
    )

    r = p.table(10, "trash paper mgp", 201401, 202412)

    def changes(r):
        return rate([x for x in r if x.ym >= 202001]) - rate([x for x in r if x.ym < 202001])

    per = groups(r, lambda x: x.district)
    vals = {k: changes([x for x in r if x.district != k]) for k in per}
    peak = max(vals, key=lambda k: abs(vals[k] - changes(r)))
    p.check(
        "纸和金玻塑占三流合计之比均先汇总再相除。以2020为后期首年，报全市后期减前期的占比差 delta。"
        "每次在两期同时删一个区重算差，报最小 low、最大 high、对 delta 绝对影响最大的区号 key（并列取小），"
        "另报各区独算后减前严格为正的区数 rising。评价方向对单区和区域异质性的稳健性，指出时间混杂并验证。",
        [
            "结合删一区上下限判断整体方向是否依赖单区。",
            "区数等权不同于吨位加权，解释各区趋势与全市变化可不一致。",
            "以2020切分混合了量、构成或收集制度变化，不能直接归因分拣意愿。",
            "用独立成分抽检匹配相同片区月份，若回收物分出率未同向改变则拒绝行为解释。",
        ],
        dict(
            delta=changes(r),
            low=min(vals.values()),
            high=max(vals.values()),
            key=peak,
            rising=sum(changes(a) > 0 for a in per.values()),
        ),
        """WITH a AS (SELECT district,ym>=202001 k,sum(paper+mgp) v,sum(trash+paper+mgp) s FROM t GROUP BY 1,2),
        b AS (SELECT *,sum(v) OVER (PARTITION BY k) n,sum(s) OVER (PARTITION BY k) d FROM a),
        c AS (SELECT district,sum((2*k-1.)*n/d) g,sum((2*k-1.)*(n-v)/(d-s)) z,
        sum((2*k-1.)*v/s)>0 u FROM b GROUP BY district)
        SELECT g,(SELECT min(z) FROM c),(SELECT max(z) FROM c),district,(SELECT sum(u) FROM c)
        FROM c ORDER BY abs(z-g) DESC,district LIMIT 1""",
    )

    r = p.table(11, "trash", 200501, 202412)
    series = groups(r, lambda x: x.ym)
    ton = {k: sum(x.trash for x in a) for k, a in series.items()}

    def lag(m):
        return m - 1 if m % 100 != 1 else m - 89

    ev = [m for m in ton if m >= 201001 and m - 100 in ton and lag(m) in ton]
    a = [abs(ton[m] - ton[m - 100]) for m in ev]
    b = [abs(ton[m] - ton[lag(m)]) for m in ev]
    p.check(
        "2010年起逐月以前一年同月或上一自然月的全市总量预测普通垃圾吨数，仅比较均有参照的月。"
        "给比较月数 n、两法绝对误差各自之和除同期实测总量 annual、recent、"
        "前法误差较小的月数 wins，以及前法比后法多出绝对误差最多的年月 risk（并列取早）。"
        "建议常态和突变期如何选，解释日历混杂，设计新策略检验。",
        [
            "以总误差和胜月数对照常态选择。",
            "解释同期可对齐季节但突变后会延用旧水平，用最差相对月份提示风险。",
            "月长、节日或收运班次改变月累计量，不能全归因于产生量。",
            "按独立作业日历换算每收运日量，在新年份前推对照原法，若还原总量误差不降则弃用。",
        ],
        dict(
            n=len(ev),
            annual=sum(a) / sum(ton[m] for m in ev),
            recent=sum(b) / sum(ton[m] for m in ev),
            wins=sum(x < y for x, y in zip(a, b)),
            risk=ev[max(range(len(ev)), key=lambda i: a[i] - b[i])],
        ),
        """WITH a AS (SELECT ym,sum(trash) v FROM t GROUP BY ym),
        b AS (SELECT a.ym,a.v,abs(a.v-b.v) e,abs(a.v-c.v) f FROM a JOIN a b ON a.ym=b.ym+100
        JOIN a c ON c.ym=a.ym-CASE WHEN a.ym%100=1 THEN 89 ELSE 1 END WHERE a.ym>=201001)
        SELECT count(*),sum(e)/sum(v),sum(f)/sum(v),sum(e<f),
        (SELECT ym FROM b ORDER BY e-f DESC,ym LIMIT 1) FROM b""",
    )

    r = p.table(12, "paper mgp", 200501, 202412)
    a = groups(r, lambda x: x.ym)
    b = groups(r, lambda x: x.district)
    peak = max(a, key=lambda k: diverted(a[k]))
    paper = max(sum(x.paper for x in v) for v in a.values())
    mgp = max(sum(x.mgp for x in v) for v in a.values())
    p.check(
        "假设两流可无损共用按月计的处理能力。求覆盖观测峰值所需的全市共享容量 shared、最早峰月 when，"
        "按流分别建全市设施所需容量之和 split、按区分别建两流合用设施的容量之和 local。"
        "另报地区汇集相对 local 节省比例 saving。解释两种汇集差异、工程边界和月尺度不足，提出投建前验证。",
        [
            "由 shared 分别对比 split 和 local 识别物流类别与地区错峰收益。",
            "指出月峰非瞬时吞吐峰，需缓存或日内余量。",
            "材料适配、跨区运输时延等具体约束可抵消共享收益。",
            "以独立逐车到达和处理时长重放两种路由，若共享出现超时积压或需更高成本则不按名义节省投建。",
        ],
        dict(
            shared=diverted(a[peak]),
            when=peak,
            split=paper + mgp,
            local=(loc := sum(max(x.paper + x.mgp for x in v) for v in b.values())),
            saving=1 - diverted(a[peak]) / loc,
        ),
        """WITH a AS (SELECT ym,sum(paper) p,sum(mgp) m FROM t GROUP BY ym),
        b AS (SELECT sum(v) s FROM (SELECT max(paper+mgp) v FROM t GROUP BY district))
        SELECT p+m,ym,(SELECT max(p)+max(m) FROM a),s,1-(p+m)/s FROM a,b ORDER BY p+m DESC,ym LIMIT 1""",
    )


def water():
    p = Panel(
        "ia2d-e54m",
        "yr",
        "纽约年度用水数据，pop 为人口，flow 为日均百万加仑。",
        "Keep reported daily totals, population and per-person series without backfilling.",
    )
    for y, *v in p.read():
        p.put((int(y),), "pop flow pc", v)
    r = p.table(13, "pop flow", 1960, 2024)
    q = max(r, key=lambda x: x.flow)
    z = r[-1]
    pi = (z.pop - q.pop) * (q.flow / q.pop + z.flow / z.pop) / 2
    p.check(
        "以 flow 最大的最早年为基年 base，至2024年总变动 net。视 flow 为百万人口乘人均日用水，"
        "对称分解，人口差乘两期平均强度为 scale，强度差乘两期平均人口为 intensity。"
        "报2024按基年强度的假设流量 frozen。解释两个驱动力、假设流量和节水归因，设计独立检验。",
        [
            "量化方向和主导项并验证两项之和。",
            "说明 frozen 固定基年强度，和对称分解对交互项的分摊不同。",
            "商业用水、漏损或人口统计口径可改变人均值，不能直接计作住户节水。",
            "独立追踪同类住户水表并校正入住人数，若人均量没有下降则拒绝住户节水为主的解释。",
        ],
        dict(
            base=q.yr,
            net=z.flow - q.flow,
            scale=pi,
            intensity=(z.flow / z.pop - q.flow / q.pop) * (q.pop + z.pop) / 2,
            frozen=q.flow * z.pop / q.pop,
        ),
        """WITH a AS (SELECT *,flow*1e6/pop u FROM t)
        SELECT a.yr,z.flow-a.flow,(z.pop-a.pop)*(a.u+z.u)/2e6,
        (z.u-a.u)*(z.pop+a.pop)/2e6,a.u*z.pop/1e6 FROM a,a z WHERE z.yr=2024 ORDER BY a.flow DESC,a.yr LIMIT 1""",
    )

    r = p.table(14, "pop flow pc", 1960, 2024)
    gaps = {x.yr: abs(x.flow * 1e6 / x.pop - x.pc) for x in r if x.pc is not None}
    p.check(
        "pc 为报告人均日加仑，以 flow×百万/pop 重算值为参照。报告缺失 pc 年数 blank，"
        "有值年份的最大绝对偏差 err 及其最早年份 yr_max，偏差大于0.005的年数 flag。"
        "再允许 flow 在列值上下0.05内浮动，pop 固定，报仍无法将偏差压至0.005以内（含）的年数 remain。"
        "能否用舍入解释偏差，是否应自动补值，如何核对？",
        [
            "比较两次计数并区分区间相容与已证实舍入。",
            "说明流量精度折算到人均后依赖人口，不能直接把两项容差相加。",
            "缺失可能对应早期口径不同，推算值应另标并保留原空值。",
            "取未舍入年报和当期人口版本复算；若偏差仍超精度则排除单纯舍入。",
        ],
        dict(
            blank=len(r) - len(gaps),
            err=max(gaps.values()),
            yr_max=max(gaps, key=gaps.get),
            flag=sum(v > 0.005 for v in gaps.values()),
            remain=sum(gaps[x.yr] > 0.005 + 50000 / x.pop for x in r if x.yr in gaps),
        ),
        """WITH a AS (SELECT *,abs(flow*1e6/pop-pc) d FROM t)
        SELECT count(*)-count(d),max(d),(SELECT yr FROM a ORDER BY d DESC,yr LIMIT 1),
        sum(d>.005),sum(d>.005+50000./pop) FROM a""",
    )

    r = p.table(15, "flow", 1960, 2024)
    old = [x.flow for x in r if x.yr <= 2014]
    test = [x.flow for x in r if x.yr > 2014]

    def sse(a):
        m = mean(a)
        return sum((x - m) ** 2 for x in a)

    n = min(range(10, len(old) - 9), key=lambda i: sse(old[:i]) + sse(old[i:]))
    p.check(
        "仅用1960–2014拟合两个连续时段各自的常数均值，每段至少10年，总残差平方和最小，并列选早切分。"
        "报第二段首年 split、前后段均值 left、right、相对训练期单均值的平方和下降比例 gain。"
        "将 right 和训练期末十年均值各自冻结外推2015–24，报年均绝对误差 regime、short。"
        "据此选择基线并评价结构突变证据，提出鉴别试验。",
        [
            "比较留出期误差选择基线，区分解释训练变化与外推适用性。",
            "切点搜索会乐观降低训练残差，不能直接用下降比例判显著。",
            "持续斜坡也能被两级常数近似，序列相关使独立年假设可疑。",
            "用独立计量档案对照分段常数和连续趋势在整块年份的预测，若趋势更优且无阶跃则撤回突变判断。",
        ],
        dict(
            split=r[n].yr,
            left=mean(old[:n]),
            right=mean(old[n:]),
            gain=1 - (sse(old[:n]) + sse(old[n:])) / sse(old),
            regime=mean(abs(x - mean(old[n:])) for x in test),
            short=mean(abs(x - mean(old[-10:])) for x in test),
        ),
        """WITH a AS (SELECT * FROM t WHERE yr<=2014),
        b AS (SELECT k.yr,avg(a.flow) FILTER(WHERE a.yr<k.yr) l,avg(a.flow) FILTER(WHERE a.yr>=k.yr) r,
        sum(a.flow*a.flow)-sum(a.flow)*avg(a.flow) d FROM a k,a WHERE k.yr BETWEEN 1970 AND 2005 GROUP BY k.yr),
        c AS (SELECT b.*,sum((a.flow-iif(a.yr<b.yr,l,r))*(a.flow-iif(a.yr<b.yr,l,r))) e
        FROM b,a GROUP BY b.yr ORDER BY e,b.yr LIMIT 1)
        SELECT c.yr,l,r,1-e/d,avg(abs(flow-r)),avg(abs(flow-(SELECT avg(flow) FROM a WHERE yr>=2005)))
        FROM c,t WHERE t.yr>2014""",
    )


def cta():
    p = Panel(
        "5neh-572f",
        "day station",
        "芝加哥轨道交通站点每日进站人次 rides，day 为年月日，零值保留。",
        "Parse operating date, retain station ID and published day type.",
    )
    for d, s, k, n in p.read():
        p.put((day(d), int(s)), "kind rides", (k, n))
    r = p.table(16, "rides", 20180101, 20231231)

    def hhi(a):
        loads = Counter()
        for x in a:
            loads[x.station] += x.rides
        return sum(v * v for v in loads.values()) / sum(loads.values()) ** 2

    counts = Counter(x.station for x in r)
    full = {s for s, n in counts.items() if n == 2191}

    def delta(a):
        return hhi(x for x in a if x.day >= 20230101) - hhi(x for x in a if x.day < 20190101)

    fixed = [x for x in r if x.station in full]
    p.check(
        "按各站当年进站份额平方和衡量集中度。完整站指2018–23全部2191天都有记录的站。报完整站数 sites，"
        "全站2018、2023集中度 old、new，完整站内重算两年集中度之差（2023减2018）fixed，"
        "全期非完整站进站量占比 excluded。判断方向是否由站点更替导致，解释完整样本偏差并验证。",
        [
            "对照全站和固定站差值，说明方向是否依赖非完整站。",
            "解释平方和对大站份额更敏感，并非全网规模指标。",
            "有记录可能停运记零，完整站还偏向长期留存站，不能视为同等服务。",
            "用独立运营日历仅保留班次稳定站及正常日，重估若方向翻转则放弃结构变化解读。",
        ],
        dict(
            sites=len(full),
            old=hhi(x for x in r if x.day < 20190101),
            new=hhi(x for x in r if x.day >= 20230101),
            fixed=delta(fixed),
            excluded=1 - sum(x.rides for x in fixed) / sum(x.rides for x in r),
        ),
        """WITH a AS (SELECT station,count(*)=2191 k,sum(rides) n,
        sum(rides*(day<20190101))*1. u,sum(rides*(day>=20230101))*1. v FROM t GROUP BY station)
        SELECT sum(k),sum(u*u)/sum(u)/sum(u),sum(v*v)/sum(v)/sum(v),
        sum(k*v*v)/sum(k*v)/sum(k*v)-sum(k*u*u)/sum(k*u)/sum(k*u),1.*sum(n*(1-k))/sum(n) FROM a""",
    )

    r = p.table(17, "kind rides", 20190101, 20231231)
    by = groups(r, lambda x: x.day)
    cells = groups(by, lambda d: (d // 10000, by[d][0].kind))
    mu = {k: sum(x.rides for d in a for x in by[d]) / len(a) for k, a in cells.items()}

    def avg(a, b):
        return sum(len(v) * mu[b, k] for (y, k), v in cells.items() if y == a) / 365

    p.check(
        "kind 分工作日 W、周六 A、周日及假期 U。先按日汇总全网。求2023对2019日均量之比 raw，"
        "另把2023各日型均值按2019各型天数占比加权，除2019日均量得 adjusted。"
        "报 W、A、U 分层日均量各自的2023对2019比 rw、ra、ru。"
        "判断日历组成能解释多少，讨论分层恢复与增班依据并设计复核。",
        [
            "比较两种比率的差与偏离1的幅度，判断日型权重影响。",
            "点出恢复比例最大和最小的日型，比例不代表绝对流量或拥挤程度。",
            "节假日混入U或班次供给变化使分层内部仍不同质。",
            "另取载客量及班次数，匹配线路与时段；若恢复最快日型满载率不高则不按比例优先增班。",
        ],
        dict(
            raw=avg(2023, 2023) / avg(2019, 2019),
            adjusted=avg(2019, 2023) / avg(2019, 2019),
            rw=mu[2023, "W"] / mu[2019, "W"],
            ra=mu[2023, "A"] / mu[2019, "A"],
            ru=mu[2023, "U"] / mu[2019, "U"],
        ),
        """WITH a AS (SELECT day/10000 y,kind,day,sum(rides) n FROM t GROUP BY day,kind),
        b AS (SELECT y,kind,count(*) d,avg(n) m FROM a GROUP BY y,kind)
        SELECT sum(z.m*z.d)/sum(z.d)*sum(b.d)/sum(b.d*b.m),sum(z.m*b.d)/sum(b.d*b.m),
        max(z.m/b.m) FILTER(WHERE b.kind='W'),max(z.m/b.m) FILTER(WHERE b.kind='A'),
        max(z.m/b.m) FILTER(WHERE b.kind='U') FROM b JOIN b z USING(kind) WHERE b.y=2019 AND z.y=2023""",
    )

    r = p.table(18, "rides", 20200101, 20231231)
    streaks = []
    for s, a in groups(r, lambda x: x.station).items():
        # Both implementations count adjacent rows as consecutive calendar days.
        first = date.fromisoformat(str(a[0].day)).toordinal()
        start = 0
        for i, x in enumerate(a):
            if date.fromisoformat(str(x.day)).toordinal() != first + i:
                raise ValueError(f"Discontinuous service dates for station {s}")
            if x.rides or i == len(a) - 1:
                n = i - start + (not x.rides)
                if n >= 7:
                    streaks.append((n, s, a[start].day))
                start = i + 1
    n, s, d = min(streaks, key=lambda v: (-v[0], v[1], v[2]))
    p.check(
        "将每站连续至少7个自然日进站数为零的最大连续段列为待查事件，碰到表边界按表内长度。"
        "求事件数 runs、涉及站数 sites、事件内站日占全部零站日比例 share，最长段长度 duration、站号 code、"
        "起日 start（同长取最小站号再取早）。决定优先查哪类记录，解释截断与误判，设计鉴别。",
        [
            "用零值集中度和最长段定位排查优先级。",
            "区分线路停运或绕行和闸机数据丢失两种机制。",
            "明确阈值会漏掉短停，边界外未知会截短或漏掉事件。",
            "核对独立停站日志及替代售票汇总，与正常日对照，若正常停靠且有进站则否决真实停运。",
        ],
        dict(
            runs=len(streaks),
            sites=len({v[1] for v in streaks}),
            share=sum(v[0] for v in streaks) / sum(x.rides == 0 for x in r),
            duration=n,
            code=s,
            start=d,
        ),
        """WITH a AS (SELECT *,sum(rides>0) OVER (PARTITION BY station ORDER BY day) g FROM t),
        b AS (SELECT station,min(day) d,count(*) n FROM a WHERE rides=0 GROUP BY station,g HAVING count(*)>=7)
        SELECT (SELECT count(*) FROM b),(SELECT count(DISTINCT station) FROM b),
        (SELECT 1.*sum(n) FROM b)/(SELECT count(*) FROM t WHERE rides=0),n,station,d FROM b ORDER BY n DESC,station,d LIMIT 1""",
    )

    r = p.table(19, "kind rides", 20210101, 20231231)
    a = groups((x for x in r if x.kind == "W"), lambda x: x.station)

    def rank(y):
        totals = {s: sum(x.rides for x in v if x.day // 10000 == y) for s, v in a.items()}
        return sorted(a, key=lambda s: (-totals[s], s))[:20], totals

    fit, _ = rank(2021)
    hold, t = rank(2023)
    p.check(
        "仅工作日 kind=W，按年度各站工作日进站总量降序选20个站部署调查员，并列站号小优先。"
        "将2021名单用在2023，报与当年重选名单重合数 overlap、旧名单覆盖当年进站比例 frozen、"
        "重选覆盖 oracle。旧名单只准换出一站换入一站，按2023事后最优的新增覆盖比例 gain（分母全网工作日量）。"
        "判断换一站能否追回一半损失，解释名单稳定性和抽样偏差并检验。",
        [
            "对照增益和两种覆盖差的一半给出明确判断。",
            "解释名单交集不量化进站量损失，且按全年重排含未来信息。",
            "大站进站抽样会漏掉低量站特有出行且频繁乘客权重大。",
            "下年用独立分层抽样对照新旧名单的目的构成；若偏差未减则拒绝以换站提高代表性。",
        ],
        dict(
            overlap=len(set(fit) & set(hold)),
            frozen=sum(t[s] for s in fit) / sum(t.values()),
            oracle=sum(t[s] for s in hold) / sum(t.values()),
            gain=(max(t[s] for s in set(a) - set(fit)) - min(t[s] for s in fit)) / sum(t.values()),
        ),
        """WITH a AS (SELECT station,sum(rides*(day<20220101)) f,sum(rides*(day>=20230101)) g
        FROM t WHERE kind='W' GROUP BY station), b AS (SELECT *,
        row_number() OVER (ORDER BY f DESC,station)<=20 i,row_number() OVER (ORDER BY g DESC,station)<=20 j FROM a)
        SELECT sum(i*j),1.*sum(g*i)/sum(g),1.*sum(g*j)/sum(g),
        1.*(max(g) FILTER(WHERE NOT i)-min(g) FILTER(WHERE i))/sum(g) FROM b""",
    )


def airport():
    p = Panel(
        "g3qu-7q2u",
        "ym terminal arr intl",
        "洛杉矶机场按年月、航站楼、方向（arr=1到达、0出发）、航段（intl=1国际、0国内）列旅客人次 pax。"
        "按记录汇总，未列组合对记录总量贡献为零，不能据此确认无运营。",
        "Encode month, direction and service type. Keep terminal labels, no synthetic rows.",
    )
    for d, t, a, i, n in p.read():
        p.add((month(d), t, int(a == "Arrival"), int(i == "International")), "pax", n)

    r = p.table(20, "pax", 201901, 202310)
    a = groups(r, lambda x: (x.ym, x.intl))
    # Both rolling windows require every service type in every calendar month.
    expected_months = {
        (year * 100 + m, j)
        for year in range(2019, 2024)
        for m in range(1, 13)
        if (year, m) <= (2023, 10)
        for j in (0, 1)
    }
    if a.keys() != expected_months:
        raise ValueError("Incomplete airport calendar by service type")
    ratio = {
        (k, j): sum(x.pax for x in v) / sum(x.pax for x in a[201900 + k % 100, j])
        for (k, j), v in a.items()
        if k >= 202001
    }

    def recovery(j):
        keys = sorted(k for k, i in ratio if i == j)
        return next(
            (
                keys[m]
                for m in range(2, len(keys))
                if min(ratio[k, j] for k in keys[m - 2 : m + 1]) >= 0.8
            ),
            0,
        )

    diff = {k: ratio[k, 0] - ratio[k, 1] for k, j in ratio if j == 0}
    p.check(
        "从2020年起，每类月人次除以2019同月同类总量。报国内、国际首次连续三个月均不低于0.80的末月"
        " domestic、international（无则0）。报国内比减国际比的最大差 peak、最早对应年月 date，"
        "及此差严格为负的月数 reversed。能否同步恢复两类服务，讨论基准与限制并设计验证。",
        [
            "结合首次持续达标的先后判断是否共用恢复节奏。",
            "用最大差和逆转月数检验领先关系是否普遍。",
            "单年同期基数异常或国际航班运力约束会扭曲需求恢复。",
            "独立核对座位量和客座率，匹配同航线同月份，若运力调整后差距消失则否定需求分化。",
        ],
        dict(
            domestic=recovery(0),
            international=recovery(1),
            peak=max(diff.values()),
            date=max(diff, key=diff.get),
            reversed=sum(x < 0 for x in diff.values()),
        ),
        """WITH a AS (SELECT ym,intl,sum(pax) n FROM t GROUP BY 1,2),
        b AS (SELECT a.ym,a.intl,1.*a.n/h.n x FROM a JOIN a h ON a.intl=h.intl AND h.ym=201900+a.ym%100
        WHERE a.ym>=202001), c AS (SELECT *,sum(x>=.8) OVER (PARTITION BY intl ORDER BY ym ROWS 2 PRECEDING) s FROM b),
        d AS (SELECT ym,sum((1-2*intl)*x) z FROM b GROUP BY ym)
        SELECT coalesce((SELECT min(ym) FROM c WHERE intl=0 AND s=3),0),
        coalesce((SELECT min(ym) FROM c WHERE intl=1 AND s=3),0),
        max(z),(SELECT ym FROM d ORDER BY z DESC,ym LIMIT 1),sum(z<0) FROM d""",
    )

    r = p.table(21, "pax", 200601, 202310)
    a = groups(r, lambda x: (x.ym, x.terminal, x.intl))
    both = [v for v in a.values() if len(v) == 2]

    def gap(v):
        return abs(sum((2 * x.arr - 1) * x.pax for x in v))

    p.check(
        "按年月×航站楼×航段组成格子，仅出现一个方向称单边。报单边格数 cells、其人次占比 volume。"
        "不平衡指数为各格到发差绝对值之和除所选格总人次，求全格 all_gap、双边格 paired。"
        "再不分楼与航段只按月分格，报全表指数 pooled。决定是否按全场数据排方向性服务，解释覆盖偏差并验证。",
        [
            "用全格与全场月指数对照识别跨楼或跨航段抵消导致的低估。",
            "比较单边格数和人次权重，解释剔除单边可能选择性去掉真实分工。",
            "旅客到发不必同月同楼，单边并不自动说明漏报。",
            "对独立航班清单抽查单边和双边格，若缺失方向确有载客航班则否决纯运营分工解释。",
        ],
        dict(
            cells=len(a) - len(both),
            volume=sum(v[0].pax for v in a.values() if len(v) == 1) / sum(x.pax for x in r),
            all_gap=sum(map(gap, a.values())) / sum(x.pax for x in r),
            paired=sum(map(gap, both)) / sum(x.pax for v in both for x in v),
            pooled=sum(map(gap, groups(r, lambda x: x.ym).values())) / sum(x.pax for x in r),
        ),
        """WITH a AS (SELECT ym,count(*) c,sum(pax) n,sum((2*arr-1)*pax) v FROM t GROUP BY ym,terminal,intl),
        b AS (SELECT abs(sum(v)) g FROM a GROUP BY ym)
        SELECT sum(c=1),1.*sum(n*(c=1))/sum(n),1.*sum(abs(v))/sum(n),
        1.*sum(abs(v)*(c=2))/sum(n*(c=2)),1.*(SELECT sum(g) FROM b)/sum(n) FROM a""",
    )

    r = p.table(22, "pax", 201801, 202310)

    def shares(year, merged):
        parts = Counter()
        for x in r:
            if x.ym // 100 == year and x.ym % 100 <= 10 and x.intl:
                parts["TBIT" if merged and x.terminal.startswith("TBIT") else x.terminal] += x.pax
        return Counter({t: v / sum(parts.values()) for t, v in parts.items()})

    def tv(year, merged):
        old = shares(year, merged)
        new = shares(2023, merged)
        return sum(abs(old[t] - new[t]) for t in sorted(old.keys() | new.keys())) / 2

    p.check(
        "限定国际且每年1–10月。以各楼占本年该时段人次的份额向量衡量布局。"
        "用份额差绝对值之和的一半比较2019与2023，报原标签距离 raw，将 TBIT West Gates 并入 TBIT 后的距离 merged，"
        "以及距离下降比例 drop。再报合并后2018与2023的距离 alt。评估改名或分区对调配推论的影响及基年敏感性，并验证。",
        [
            "比较两种基年的合并距离与标签合并造成的变化。",
            "说明合并会抵消内部份额转移，距离不会增加。",
            "标签变动与真实物理搬迁不可直接区分，按标签推算调配可能偏大。",
            "用独立登机口空间映射在统一步行服务区重算，若仍有大幅迁移则否定纯标签效应。",
        ],
        dict(
            raw=tv(2019, False),
            merged=tv(2019, True),
            drop=1 - tv(2019, True) / tv(2019, False),
            alt=tv(2018, True),
        ),
        """WITH a AS (SELECT *,pax*1./sum(pax) OVER (PARTITION BY ym/100) x FROM t WHERE intl AND ym%100<=10),
        b AS (SELECT terminal,sum(((ym/100=2023)-(ym/100=2019))*x) d,
        sum(((ym/100=2023)-(ym/100=2018))*x) e FROM a GROUP BY terminal),
        c AS (SELECT sum(d) u,sum(e) v FROM b GROUP BY iif(terminal='TBIT West Gates','TBIT',terminal)),
        z AS (SELECT (SELECT sum(abs(d))/2 FROM b) g,sum(abs(u))/2 m,sum(abs(v))/2 h FROM c)
        SELECT g,m,1-m/g,h FROM z""",
    )

    r = p.table(23, "pax", 200601, 201912)
    a = groups([x for x in r if not x.arr], lambda x: x.ym)

    def work(v):
        return sum((1 + x.intl) * x.pax for x in v)

    bymonth = groups([k for k in a if k < 201501], lambda k: k % 100)
    cap = {j: max(work(a[k]) for k in ks) for j, ks in bymonth.items()}
    hold = [k for k in a if k >= 201501]
    ratios = [work(a[k]) / cap[k % 100] for k in hold]
    p.check(
        "只看出发，假设国内每人1、国际2单位工时。以2006–14每个历月的最高月工作量制定对应月份容量，"
        "评估2015–19超容月数 hits、正缺口总和占评估总工作量比例 short、统一放大到全覆盖所需的最小倍数 factor，"
        "及能覆盖至少90%评估月的最小倍数 q90。说明历史极值规则的局限、服务目标差异及如何检验工时假设。",
        [
            "用超容频率及缺口占比判断按历史峰值是否够用，区分频率与量。",
            "比较两种放大倍数并说明按月份覆盖未限制尾部缺口或月内高峰。",
            "市场增长或航段结构变化可使历史同月极值失效，倍数是事后需求。",
            "用独立抽样服务工时按航段和时段匹配，若国际国内工时比系统偏离2则重新标定。",
        ],
        dict(
            hits=sum(v > 1 for v in ratios),
            short=sum(max(0, work(a[k]) - cap[k % 100]) for k in hold) / sum(work(a[k]) for k in hold),
            factor=max(ratios),
            q90=sorted(ratios)[ceil(len(ratios) * 0.9) - 1],
        ),
        """WITH a AS (SELECT ym,sum(pax*(1+intl)) v FROM t WHERE NOT arr GROUP BY ym),
        b AS (SELECT ym%100 j,max(v) m FROM a WHERE ym<201501 GROUP BY j),
        c AS (SELECT v,m,v*1./m r FROM a JOIN b ON ym%100=j WHERE ym>=201501)
        SELECT sum(v>m),1.*sum(max(0,v-m))/sum(v),max(r),(SELECT r FROM c ORDER BY r LIMIT 1 OFFSET (SELECT (9*count(*)-1)/10 FROM c)) FROM c""",
    )


def chicago():
    p = Panel(
        "97es-3tbw",
        "mo site",
        "芝加哥图书馆2021年月流通量 loans，mo 是月份，site 为行号。",
        "Unpivot months. Site IDs follow public extract order. Class 1 is renewals or downloads, 0 is a branch. YTD is repeated for comparison only.",
    )
    channels = {
        "Auto-Renewals",
        "Downloadable Media",
        "Patron Initiated renewals (automated phone)",
        "Patron Initiated renewals (online)",
    }
    for s, (name, *v, ytd) in enumerate(p.read(), 1):
        for m, n in enumerate(v, 1):
            p.put((m, s), "loans ytd channel", (n, ytd, int(name in channels)))

    def branch(k):
        return p.rows[k]["channel"] == 0

    r = p.table(24, "loans ytd", 1, 12, branch)
    a = groups(r, lambda x: x.site)
    dif = {s: sum(x.loans for x in v) - v[0].ytd for s, v in a.items()}
    p.check(
        "只列分馆，ytd 是同馆重复展示的全年报告数，只计一次。计算各馆月和减年报，"
        "给非零馆数 flagged、全市净差 net、各馆绝对差之和 gross、绝对差最大馆号 extreme（并列小号优先）。"
        "若仅允许把流通次数从一个馆转记另一馆来使月和与年报对齐，最少需转几次 moves（不可行报−1）。"
        "解释为何总量核对不足、转记能否证实，并设计查账。",
        [
            "说明净差和绝对差间的抵消及市级通过不代表馆级无误。",
            "由转记守恒、一次同时消去一正一负推导最小次数。",
            "数学可行不确定哪张表正确或实际错配路径，修订时点也可能不同。",
            "独立分馆账簿按同截止日核查差异馆与正常馆；若统一截止后差异消失则不做跨馆调整。",
        ],
        dict(
            flagged=sum(v != 0 for v in dif.values()),
            net=sum(dif.values()),
            gross=sum(map(abs, dif.values())),
            extreme=max(dif, key=lambda s: abs(dif[s])),
            moves=sum(max(0, v) for v in dif.values()) if not sum(dif.values()) else -1,
        ),
        """WITH a AS (SELECT site,sum(loans)-max(ytd) d FROM t GROUP BY site)
        SELECT sum(d<>0),sum(d),sum(abs(d)),(SELECT site FROM a ORDER BY abs(d) DESC,site LIMIT 1),
        CASE WHEN sum(d)=0 THEN sum(abs(d))/2 ELSE -1 END FROM a""",
    )

    r = p.table(25, "loans", 1, 12, branch)
    from statistics import median

    a = groups(r, lambda x: x.site)
    possible = {
        s: median(x.loans for x in v if x.loans > 0) for s, v in a.items() if any(x.loans for x in v)
    }
    extra = sum(possible[x.site] for x in r if x.site in possible and x.loans == 0)
    p.check(
        "只列分馆。假设正数月正常、各零月可能漏记，以本馆正数月中位数插补零月（偶数取中间两值均数），"
        "全年为零的馆保持零。报可插补馆月个数 filled、不能插补的零月数 unknown、全市增加量 extra、"
        "相对原总量增长率 change，及单馆最大增加占 extra 的比例 top。"
        "评估总量稳健能否推出局部稳健、插补方向与适用条件，设计识别。",
        [
            "对照总增幅和单馆贡献讨论局部敏感性。",
            "若零因闭馆则可能高估，正月份季节选择也可能带来偏差。",
            "全年零没有馆内参照，保留零不证明零需求，插补不是统计界限。",
            "独立开馆日历及借还台账对比零月与同季正月，若零月闭馆无业务则不按漏记修复。",
        ],
        dict(
            filled=sum(not x.loans and x.site in possible for x in r),
            unknown=sum(not x.loans and x.site not in possible for x in r),
            extra=extra,
            change=extra / sum(x.loans for x in r),
            top=max(m * sum(not x.loans for x in a[s]) for s, m in possible.items()) / extra,
        ),
        """WITH a AS (SELECT *,row_number() OVER (PARTITION BY site ORDER BY loans) i,
        count(*) OVER (PARTITION BY site) n FROM t WHERE loans>0),
        b AS (SELECT site,avg(loans) m FROM a WHERE i IN ((n+1)/2,(n+2)/2) GROUP BY site),
        c AS (SELECT t.site,sum(loans=0) z,m FROM t LEFT JOIN b USING(site) GROUP BY t.site)
        SELECT sum(z*(m IS NOT NULL)),sum(z*(m IS NULL)),sum(z*m),sum(z*m)/(SELECT sum(loans) FROM t),
        max(z*m)/sum(z*m) FROM c""",
    )

    r = p.table(26, "loans channel", 1, 12)
    a = groups(r, lambda x: x.mo)
    ch = [sum(x.loans for x in v if x.channel) for v in a.values()]
    br = [sum(x.loans for x in v if not x.channel) for v in a.values()]
    p.check(
        "channel=1 为续借或下载渠道，0 为分馆。逐月汇总。相邻月中，报全市总量与分馆总量变化严格反向次数 flips，"
        "渠道与分馆变化严格反向次数 opposing；分别报下半年较上半年流通量增量 branch、digital，"
        "以及下半年渠道占比较上半年变动 delta（按半年总量）。是否可用全市月变化指导馆内排班？解释替代机制并验证。",
        [
            "结合反向次数判断全市趋势会否误导分馆排班。",
            "用两类增量和份额解释绝对变化与构成变化不同。",
            "续借规则或渠道使用改变可在无人进馆时改变总量，不能据反向推出读者转移。",
            "用独立柜台服务分钟数对照总量与分馆量的预测误差，若总量误差不高则重新评估排除总量的建议。",
        ],
        dict(
            flips=sum((x - y) * (x - y + i - j) < 0 for x, y, i, j in zip(br[1:], br, ch[1:], ch)),
            opposing=sum((x - y) * (i - j) < 0 for x, y, i, j in zip(br[1:], br, ch[1:], ch)),
            branch=sum(br[6:]) - sum(br[:6]),
            digital=sum(ch[6:]) - sum(ch[:6]),
            delta=sum(ch[6:]) / sum(ch[6:] + br[6:]) - sum(ch[:6]) / sum(ch[:6] + br[:6]),
        ),
        """WITH a AS (SELECT mo,sum(loans*channel) c,sum(loans*(1-channel)) b FROM t GROUP BY mo),
        z AS (SELECT *,c-lag(c) OVER w u,b-lag(b) OVER w v,2*(mo>6)-1 k FROM a WINDOW w AS (ORDER BY mo))
        SELECT sum(v*(u+v)<0),sum(u*v<0),sum(k*b),sum(k*c),
        1.*sum(c*(k=1))/sum((c+b)*(k=1))-1.*sum(c*(k=-1))/sum((c+b)*(k=-1)) FROM z""",
    )


def austin():
    p = Panel(
        "tgsq-5m6e",
        "ym site record",
        "奥斯汀图书馆月门禁统计，ym 为年月，site 为地点标签，record 是行标识，不能跨月当作同一设备。",
        "Use gate_id as a row identifier only. Keep distinct site labels, zero counts and reporting multiplicity.",
    )
    for d, k, g, a, b in p.read():
        p.put((month(d), k, int(g)), "enter leave", (a, b))

    r = p.table(27, "enter leave", 202210, 202512)
    cells = groups(r, lambda x: (x.ym, x.site))
    iv = [sum(x.enter for x in a) for a in cells.values()]
    ov = [sum(x.leave for x in a) for a in cells.values()]
    p.check(
        "enter 为进入、leave 为离开次数。假设每个地点月真实进出严格相等且计数只漏不多。求全期真实进入次数最小值 lower、"
        "对应至少漏计的进出次数之和 missing。若错误地要求每条记录各自进出平衡，报对应真实进入下界 strict；"
        "若只要求全期全市平衡，报下界 loose。解释三个层级的约束、为何没有上界及如何检验误差模型。",
        [
            "由同地点月真实值至少是两向最大值说明下界及对应漏计。",
            "同馆不同门可分流，过细会抬高下界，过粗会允许跨时空抵消。",
            "两方向可同时漏且漏量不受限，差小不能保证准确。",
            "随机抽取平衡与失衡馆月做独立人工双向计数，若系统计数超过核定量则拒绝只漏不多。",
        ],
        dict(
            lower=sum(max(a, b) for a, b in zip(iv, ov)),
            missing=sum(abs(a - b) for a, b in zip(iv, ov)),
            strict=sum(max(x.enter, x.leave) for x in r),
            loose=max(sum(iv), sum(ov)),
        ),
        """WITH a AS (SELECT sum(enter) i,sum(leave) o FROM t GROUP BY ym,site)
        SELECT sum(max(i,o)),sum(abs(i-o)),(SELECT sum(max(enter,leave)) FROM t),max(sum(i),sum(o)) FROM a""",
    )

    r = p.table(28, "enter", 202301, 202512)
    a = groups(r, lambda x: x.site)
    exact = {k for k, v in a.items() if len({x.ym for x in v}) == 36}
    stable = {k for k in exact if max(Counter(Counter(x.ym for x in a[k]).values()).values()) >= 30}

    def growth(s):
        return (
            sum(x.enter for x in r if x.site in s and x.ym >= 202501)
            / sum(x.enter for x in r if x.site in s and x.ym < 202401)
            - 1
        )

    p.check(
        "按地点标签原样汇总进入次数 enter。完整点为36个月月月出现者，稳定点为完整点中至少30个月的记录条数相同者（入选后保留全部36个月）。"
        "报完整点数 all_months、稳定点数 stable，2025较2023年总进入次数增长率按全表 raw、完整点 common、稳定点 fixed 各算一次。"
        "判断趋势是否依赖纳入规则，解释代理变量和筛选局限，并设计核查。",
        [
            "对照三种增长率的方向和幅度，说明对报告范围的敏感性。",
            "记录数一致不代表同一门或同等有效时长。",
            "完整稳定筛选可能排除扩建、换名或停报地点，改变目标总体。",
            "独立核对门点清册及有效小时，在同门同时长比较，若增长方向翻转则撤回客流变化解释。",
        ],
        dict(
            all_months=len(exact),
            stable=len(stable),
            raw=growth(a),
            common=growth(exact),
            fixed=growth(stable),
        ),
        """WITH a AS (SELECT ym,site,count(*) n,sum(enter) v FROM t GROUP BY ym,site),
        d AS (SELECT *,count(*) OVER (PARTITION BY site,n) freq FROM a),
        b AS (SELECT site,count(*)=36 c,count(*)=36 AND max(freq)>=30 f,
        sum(v*(ym<202401)) u,sum(v*(ym>=202501)) z FROM d GROUP BY site)
        SELECT sum(c),sum(f),1.*sum(z)/sum(u)-1,1.*sum(z*c)/sum(u*c)-1,1.*sum(z*f)/sum(u*f)-1 FROM b""",
    )

    r = p.table(29, "enter leave", 202301, 202412)
    a = groups(r, lambda x: (x.site, x.ym))
    b = groups([(k, m, sum(x.enter - x.leave for x in v)) for (k, m), v in a.items()], lambda x: x[0])
    flags = [
        (
            sum(z > 0 for _, m, z in v if m < 202401) >= 10,
            sum(z > 0 for _, m, z in v if m >= 202401) >= 10,
        )
        for v in b.values()
        if len(v) == 24
    ]
    p.check(
        "enter 为进入、leave 为离开次数。限24个月均有记录的地点，各地点月先合计。"
        "一年中至少10个月进入严格多于离开则该年标记。用2023标记预测2024标记，"
        "报地点数 n、预测阳性数 alerts、命中数 tp（两年均标记）、精确率 precision、召回率 recall。"
        "评价按旧名单复查的效率与遗漏，解释持续偏差及非独立性，并验证。",
        [
            "对比精确率和2024基准阳性率判断复查是否富集。",
            "用召回率或漏掉的真阳性数讨论是否只查旧名单。",
            "门禁覆盖差异可导致同一地点长期同向，月份相关，不能当作独立抛币。",
            "用独立人工双向抽样，对比持续标记与未标记地点；若误差无差异则撤回按标记优先校准。",
        ],
        dict(
            n=len(flags),
            alerts=sum(i for i, j in flags),
            tp=(hits := sum(i and j for i, j in flags)),
            precision=hits / sum(i for i, j in flags),
            recall=hits / sum(j for i, j in flags),
        ),
        """WITH a AS (SELECT ym,site,sum(enter)>sum(leave) h FROM t GROUP BY ym,site),
        b AS (SELECT site,sum(h*(ym<202401))>=10 i,sum(h*(ym>=202401))>=10 j
        FROM a GROUP BY site HAVING count(*)=24)
        SELECT count(*),sum(i),sum(i*j),avg(j) FILTER(WHERE i),avg(i) FILTER(WHERE j) FROM b""",
    )

    r = p.table(30, "enter leave", 202401, 202512)
    a = groups(r, lambda x: (x.site, x.ym))
    # Distinct denominators: site-month, pooled traffic and flagged traffic.
    v = [
        (abs(sum(x.enter - x.leave for x in data)), sum(x.enter + x.leave for x in data))
        for data in a.values()
    ]
    z = [(d, n) for d, n in v if n > 0]
    p.check(
        "在每地点月，enter、leave 分别合计后，以进出差绝对值除进出和衡量失衡。剔除进出和为零的地点月。"
        "报剩余数 n、失衡的等权均值 macro、按进出和加权均值 micro。若按失衡严格超10%触发检修，"
        "报触发地点月占比 rate、被触发地点月的进出差绝对值之和占所有差绝对值总和的比例 capture。"
        "判断是否能用不超三成检修覆盖八成差额，解释分母效应及误差来源，设计验证。",
        [
            "分别对照工作量上限和差额覆盖目标得出能否同时达标。",
            "等权与流量加权差异指向规模效应，小分母可能放大少量差额。",
            "可观测进出差不等于实际误差总量，同向漏计可被漏诊。",
            "分流量层随机复计触发与未触发地点，对照真实漏计，若大部分落在未触发组则不按此规则检修。",
        ],
        dict(
            n=len(z),
            macro=mean(d / n for d, n in z),
            micro=sum(d for d, n in z) / sum(n for d, n in z),
            rate=mean(10 * d > n for d, n in z),
            capture=sum(d for d, n in z if 10 * d > n) / sum(d for d, n in z),
        ),
        """WITH a AS (SELECT abs(sum(enter)-sum(leave)) d,sum(enter+leave) n FROM t
        GROUP BY ym,site HAVING sum(enter+leave)>0)
        SELECT count(*),avg(1.*d/n),1.*sum(d)/sum(n),avg(d*10>n),
        1.*sum(d*(10*d>n))/sum(d) FROM a""",
    )


def audit():
    sources = base.SOURCES
    cases = base.ITEMS
    if (
        len(sources) != 8
        or [c["id"] for c in cases] != [f"s{i:02d}" for i in range(1, 31)]
        or any(not 1 <= len(s["tables"]) <= 5 for s in sources.values())
        or any(
            len({s[k] for s in sources.values()}) != 8
            for k in ("sha256", "sourceName", "sourceId", "url")
        )
        or any(len({c[k] for c in cases}) != 30 for k in ("csv", "sha256", "questionSha256"))
    ):
        raise ValueError("Invalid source or task coverage")
    sys.path.insert(0, str(ROOT / "benchmarks/frontier"))
    from check_split import read, verify
    from evaluate import load_cases

    names = (
        "science",
        "frontier",
        "confirmation",
        "replication",
        "fieldstudy",
        "prospective",
        "clarity",
        "stride",
    )
    old = [
        read(path.read_text(encoding="utf-8"))
        for name in names
        for path in sorted((ROOT / "build" / (name + "-acceptance")).glob("*-manifest.json"))
    ]
    if old:
        for batch in old:
            for case in batch:
                aliases = " ".join(case.get(k, "") for k in ("url", "sourceId", "sourceName")).lower()
                if any(code in aliases for code in PINS):
                    raise ValueError("Repeated data portal identifier")
        print(verify(cases, old))
    else:
        print("No prior manifests available. Cross-batch verification skipped.")
    for file, data in [("manifest", cases), ("provenance", sources)]:
        (OUT / (file + ".json")).write_text(
            json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
            encoding="utf-8",
            newline="\n",
        )
    load_cases(OUT / "manifest.json")
    print(
        len(sources),
        "sources,",
        sum(s["rows"] for s in sources.values()),
        "source rows,",
        len(cases),
        "tasks,",
        sum(len(c["expected"]) for c in cases),
        "metrics,",
        sum(c["rows"] for c in cases),
        "delivered rows",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Only use verified local extracts")
    args = parser.parse_args()
    RAW.mkdir(parents=True, exist_ok=True)
    for code in PINS:
        fetch(code, args.offline)
    for fn in (mta, bridge, sanitation, water, cta, airport, chicago, austin):
        fn()
    audit()


if __name__ == "__main__":
    main()
