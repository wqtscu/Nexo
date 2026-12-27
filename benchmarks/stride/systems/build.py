"""Rebuild and independently cross-check 30 public-data systems cases."""

import argparse
import calendar
import importlib.util
import json
from concurrent.futures import ThreadPoolExecutor
from itertools import combinations, product
from pathlib import Path
from statistics import mean, median

# Reuse the Canadian open-table reader, pivot and Python-vs-SQL checker in a
# private module instance. Never point the old CLI at the new output directory.
ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("statcan", ROOT / "benchmarks/clarity/systems/build.py")
can = importlib.util.module_from_spec(spec)
spec.loader.exec_module(can)
OUT = can.OUT = ROOT / "build/stride/systems"
can.RAW = OUT / "raw"
can.PINS = {
    "23100055": (2734, 30500, "175578ad8509fdcec4934fc8bbb55935c3c088df4037d0942e88bf554b102621", "干线运力"),
    "23100033": (2713, 9946, "39a7df58bac9e7eaea8cb579e73f75e5c5f8706558bbd1e9cf988eaed1c83588", "运输结构"),
    "24100044": (1902, 6905, "ba68e9330a0b62ed4ac6933e65f913875e3c46abf81df7c26bc0d4b571a040f6", "旅游网络"),
    "16100017": (2134, 577983, "04aec5236e0b8a9e319692e97f70de6ca142ffee8596a2b4b7ff68568300e81c", "锯材调度"),
    "32100352": (3404, 72615, "dabb5b24a9ab0ae6f83f19cb3cfbde23fcf21ea58ca82554f6c1da3d70eef88f", "油料加工"),
    "38100272": (5149, 68729, "8120fafa8ee6afe776004f37a2f02aea2be4574aea1852f04e54a627e53ecbaf", "供水负荷"),
    "38100239": (5145, 11658, "091e7a474b254b2487e859ae6550be70698387f9192418741265db6373db31cb", "灌溉规划"),
    "25100041": (2150, 1564762, "c17a4fc98bc99485810b6fddaf65706baccb05f6e9b7a7cb8eb256c53d4e386b", "炼厂物料"),
}


def panel(cube, keys, columns, extract, note, intro, flag=None):
    """Pivot values without rounding or imputing missing cells."""
    rows = can.read(cube, note)
    result = None
    for coord, date, row in rows:
        if result is None:
            result = can.Panel(cube, keys, intro)
            result.src["sourceId"] = "stride-systems-" + cube
        key, member = extract(*coord)
        if key is not None and member in columns:
            result.add((date, *key), columns[member], row["VALUE"])
            if member == flag:
                result.add((date, *key), "caution", int(row["STATUS"] == "E") if row["VALUE"] else "")
    return result


def ratio(rows, a, b):
    return sum(getattr(r, a) for r in rows) / sum(getattr(r, b) for r in rows)


def rail():
    t = panel(
        "23100055",
        "yr co",
        {9: "train", 6: "mass", 19: "loaded", 20: "empty", 32: "hours", 3: "cars", 13: "loco"},
        lambda g, c, k: ((c,), k),
        "Mainline aggregate and individual rail carriers; metric units except gross tonne-km in thousands.",
        "加拿大铁路年表，co=1为干线合计，2和3为两家货运企业，4为另一企业。train为货运列车公里，mass为货车含载荷和守车的千总吨公里。",
    )
    r = t.table(1, "train mass loaded empty", 1990, 2009)
    by = can.groups([x for x in r if x.co in (2, 3)], lambda x: x.co)
    a, b = by.values()

    def e(x):
        return x.empty / (x.loaded + x.empty)

    d = [e(x) - e(y) for x, y in zip(a, b)]
    s = [mean(d[:i]) - mean(d[i:]) for i in range(5, 16)]
    i = max(range(len(s)), key=lambda i: abs(s[i]))
    t.check(
        "loaded和empty为重、空货车公里。只比2、3两企业，逐年算空车公里占两者公里之和的份额，差d=企业2份额减企业3份额。"
        "两侧各至少5年，取使前段d均值减后段d均值的绝对值最大的一刀，同值取早。报后段首年 start、带符号均值差 shift、后段d为负的年数 wins、两企业后段合并空车份额 pooled（先加总公里数再算份额）。"
        "若后段d全负且|shift|>0.01，试点借鉴企业2方案。讨论为何择点影响证据力度、为何不能直接照搬调车政策。",
        [
            "据年数与差幅两项条件决定是否试点。",
            "择最显著切点会放大差异，常规单点检验偏乐观。",
            "空车率也受路网、货流单向性等影响，不能直接归功于调车能力。",
            "用新线路调度日志，匹配货流方向设对照，若无法减少空车则否决。",
        ],
        dict(
            start=a[i + 5].yr,
            shift=s[i],
            wins=sum(x < 0 for x in d[i + 5 :]),
            pooled=sum(x.empty for x in a[i + 5 :] + b[i + 5 :])
            / sum(x.loaded + x.empty for x in a[i + 5 :] + b[i + 5 :]),
        ),
        """WITH d AS (SELECT yr,sum((5-2*co)*1.*empty/(empty+loaded)) x,sum(empty) e,sum(empty+loaded) l FROM t WHERE co IN(2,3) GROUP BY yr),
      f AS (SELECT a.yr y,avg(iif(b.yr<a.yr,x,null))-avg(iif(b.yr>=a.yr,x,null)) v,
      sum(b.yr>=a.yr AND x<0) n,sum((b.yr>=a.yr)*e)*1./sum((b.yr>=a.yr)*l) p FROM (SELECT yr FROM d WHERE yr BETWEEN 1995 AND 2005) a CROSS JOIN d b GROUP BY a.yr)
      SELECT * FROM f ORDER BY abs(v) DESC,y LIMIT 1""",
    )

    r = t.table(2, "train mass hours loco", 1990, 2016, lambda k: k[1] == 1)
    v = [x.train / x.hours for x in r]
    q = [x.mass * 1000 / x.train for x in r]
    j = max(range(1, len(r)), key=lambda i: q[i] / q[i - 1])
    t.check(
        "hours为货运列车小时，loco为牵引货列机车公里。仅干线合计。定义载重代理Q=1000×mass/train，速度V=train/hours。"
        "按Q相对上年的增长率选最大年（同值早年），报该年 year、Q增长率 gain、V增长率 speed、每列车小时总吨公里的增长率 output、每列车公里牵引机车公里的增长率 traction。"
        "各增长均为比值减1。若output高于gain且traction不升，推进提速扩载论证。说明分解关系、为何Q提高不必代表有效载货增加。",
        [
            "根据两门槛作决策。",
            "给出总吨公里每小时随速度与Q相乘变化，增长率含交互项或等价说明。",
            "总重含自重等，编组变化亦可带来Q增加，净货重不明。",
            "匹配路段同类货物，核对独立净货磅单和工时，若净吨每小时不升则驳回。",
        ],
        dict(
            year=r[j].yr,
            gain=q[j] / q[j - 1] - 1,
            speed=v[j] / v[j - 1] - 1,
            output=q[j] * v[j] / q[j - 1] / v[j - 1] - 1,
            traction=r[j].loco / r[j].train * r[j - 1].train / r[j - 1].loco - 1,
        ),
        """SELECT a.yr,1.*a.mass*b.train/b.mass/a.train-1,1.*a.train*b.hours/b.train/a.hours-1,
        1.*a.mass*b.hours/b.mass/a.hours-1,1.*a.loco*b.train/b.loco/a.train-1 FROM t a JOIN t b ON a.yr=b.yr+1 ORDER BY 2 DESC,1 LIMIT 1""",
    )

    r = t.table(3, "mass cars hours", 1986, 2024, lambda k: k[1] == 1)

    def error(x):
        return abs(x.mass / x.cars / ratio([y for y in r if x.yr - 5 <= y.yr < x.yr], "mass", "cars") - 1)

    a = [error(x) for x in r if 2000 <= x.yr <= 2016]
    b = [error(x) for x in r if x.yr >= 2017]
    t.check(
        "cars为全部货车公里。用前5年mass之和除以前5年cars之和作系数，乘当年已知的cars估当年mass。"
        "误差为实际mass除以估值减1的绝对值。以2000—2016误差从小到大第16项为界，滚动到2017—2024，每年仍使用该年前5年实绩。"
        "报界值 limit、后段严格超界次数 alerts、后段最大误差 peak、发生首年 year、后段平均误差 mae。若超界超过1次则暂停。为什么界值未必保证后段覆盖，能否直接用于年初预测？",
        [
            "依超界次数判暂停。",
            "说明时间相依、窗口重叠或口径漂移使历史覆盖无法保证。",
            "同期货车公里尚未知，不能直接作为年初预测。",
            "用独立新年度运量记录，以年初可用数据对照当前方案，若超界频繁则停用。",
        ],
        dict(
            limit=sorted(a)[15],
            alerts=sum(v > sorted(a)[15] for v in b),
            peak=max(b),
            year=2017 + b.index(max(b)),
            mae=mean(b),
        ),
        """WITH a AS (SELECT yr,abs(mass*1./cars*sum(cars) OVER w/sum(mass) OVER w-1) x FROM t WINDOW w AS(ORDER BY yr ROWS BETWEEN 5 PRECEDING AND 1 PRECEDING)),
        b AS (SELECT x z FROM a WHERE yr BETWEEN 2000 AND 2016 ORDER BY x LIMIT 1 OFFSET 15)
        SELECT z,sum(x>z),max(x),yr,avg(x) FROM a CROSS JOIN b WHERE yr>=2017""",
    )
    r = t.table(4, "train mass loaded empty loco", 1998, 2009, lambda k: k[1] in (2, 3))
    g = can.groups(r, lambda x: x.yr)

    def rank(x, y):
        return (x.mass / x.train - y.mass / y.train) * (x.mass / x.loco - y.mass / y.loco) < 0

    u = [x.yr for x, y in g.values() if rank(x, y)]
    m = max(r, key=lambda x: x.loco / x.train)
    t.check(
        "loco为牵引货列机车公里。只比2、3企业。分别按mass/train、mass/loco从高到低排，每年两指标的企业先后顺序相反才算反转。"
        "报反转年数 flips、首次反转年 first（无则0），及所有企业年中loco/train最大值 multiple、对应企业 company、年份 year（并列按早年小码）。"
        "若有反转，拒绝用单一排名确定牵引投资优先级。解释反转或一致的数学条件，辨析机车公里可否衡量能耗。",
        [
            "根据反转情况作出取舍。",
            "说明每列车公里机车投入比足以抵消列车强度差会导致反转，或给等价关系。",
            "机车公里缺少功率、坡度、燃耗等信息，不能直接代表实际能耗。",
            "用独立燃料表匹配相同任务验证，若能耗排序不同则不用里程代理。",
        ],
        dict(flips=len(u), first=min(u, default=0), multiple=m.loco / m.train, company=m.co, year=m.yr),
        """WITH a AS(SELECT yr,sum((5-2*co)*1.*mass/train)*sum((5-2*co)*1.*mass/loco)<0 x FROM t GROUP BY yr)
        SELECT sum(x),coalesce(min(iif(x,yr,NULL)),0),v,co,y FROM a CROSS JOIN(SELECT loco*1./train v,co,yr y FROM t ORDER BY v DESC,y,co LIMIT 1)""",
    )


def air():
    t = panel(
        "23100033",
        "yr svc tier",
        {2: "people", 3: "goods", 4: "pkm", 6: "freight", 7: "traffic", 8: "hours"},
        lambda g, s, c, k: ((s, c), k),
        "Service and carrier-level totals retained alongside disaggregated rows. Units in thousands.",
        "加拿大年表。svc=1,2,3依次是全部、定期、包机。tier=1,2,3依次为全部、等级I和II合并、等级III。people千人次，pkm千人公里。",
    )
    r = t.table(5, "people pkm hours", 2012, 2024)
    detail = [x for x in r if x.svc != 1 and x.tier != 1]
    a, b = ([x for x in detail if x.yr == y] for y in (2019, 2024))
    p0 = ratio(a, "pkm", "people")
    p1 = ratio(b, "pkm", "people")
    within = sum(
        (x.people / sum(i.people for i in a) + y.people / sum(i.people for i in b))
        / 2
        * (y.pkm / y.people - x.pkm / x.people)
        for x, y in zip(a, b)
    )
    t.check(
        "仅用非合计的四个交叉组，比较2019和2024。各年合并平均航程D=总pkm/总people。用两年组人次权重的算术平均，乘各组平均航程的变化再求和为组内项W。以对称方式算构成项C使W+C等于D变化。"
        "报两年D即 before、after，W即 within、C即 mix，以及四组中平均航程严格增加的组数 groupsUp。"
        "若W为正且大于|C|，做远程机型需求调研。说明为什么用全表会重复计量，并判断W能否归因于同一航线变长。",
        [
            "用组内项的符号和相对幅度判断是否调研。",
            "两套边际与合计重复覆盖交叉组，不能直接加总。",
            "组内航线或旅客构成也会变，W不能识别同一航线的变化。",
            "取独立逐航段出票数据，固定相同航线和客源结构，若增长消失则驳回原解释。",
        ],
        dict(
            before=p0,
            after=p1,
            within=within,
            mix=p1 - p0 - within,
            groupsUp=sum(x.pkm / x.people < y.pkm / y.people for x, y in zip(a, b)),
        ),
        """WITH v AS(SELECT yr,svc,tier,pkm*1./people d,people*1./sum(people) OVER(PARTITION BY yr) w FROM t WHERE tier>1 AND svc>1)
        SELECT sum(a.d*a.w),sum(b.d*b.w),sum((b.d-a.d)*(b.w+a.w)/2),sum((b.w-a.w)*(a.d+b.d)/2),sum(a.d<b.d)
        FROM v a JOIN v b USING(svc,tier) WHERE a.yr=2019 AND b.yr=2024""",
    )

    r = t.table(6, "traffic freight goods", 2012, 2024, lambda k: k[2] == 1)
    allrows = [x for x in r if x.svc == 1]
    detail = [x for x in r if x.svc != 1 and x.freight is not None]

    def f(x):
        return ratio(x, "freight", "traffic")

    matched = [x for x in allrows if x.yr in {y.yr for y in detail}]
    t.check(
        "traffic为千总吨公里，freight为千货物吨公里。仅tier=1。考察全期累计货运占比（先汇总再相除）。"
        "报完整合计行占比 direct、仅按freight非缺失的两类服务明细行估算的占比 available、将缺失明细freight当作0且保留对应traffic时的占比 zero。"
        "再只取两类明细freight都完整的年份，报年数 years 及这些年份合计行累计占比 common。若|available−direct|<0.003则允许明细替代。"
        "分析用common怎样区分年份选择与加总不闭合，以及置零的偏差方向。",
        [
            "比较可用明细与全期基准差距作决策。",
            "common和direct体现年份选择，common与available可检查同期加总差异。",
            "有正的未列出货运量时补零只扩充分母，会压低占比。",
            "用独立货运单重建漏年分项，与可用期比较，误差超限则不替代。",
        ],
        dict(
            direct=f(allrows),
            available=f(detail),
            zero=sum(x.freight for x in detail) / sum(x.traffic for x in r if x.svc != 1),
            years=len(matched),
            common=f(matched),
        ),
        """WITH a AS(SELECT yr,sum(iif(svc=1,freight,0)) f,sum(iif(svc=1,traffic,0)) v,
        sum(iif(svc>1,freight,0)) k,sum(iif(svc>1 AND freight IS NOT NULL,traffic,0)) l,sum(iif(svc>1,traffic,0)) m,
        count(freight)=3 ok FROM t GROUP BY yr)
        SELECT 1.*sum(f)/sum(v),1.*sum(k)/sum(l),1.*sum(k)/sum(m),sum(ok),1.*sum(ok*f)/sum(ok*v) FROM a""",
    )

    r = t.table(7, "people pkm traffic hours", 2016, 2024, lambda k: k[1] != 1 and k[2] != 1)
    g = can.groups(r, lambda x: (x.svc, x.tier))

    def recover(rows, key):
        series = {x.yr: getattr(x, key) for x in rows}
        return next(
            (i for i in range(2020, 2024) if min(series[i], series[i + 1]) >= 0.95 * series[2019]), 2025
        )

    h = [(recover(x, "people"), recover(x, "pkm")) for x in g.values()]
    a, b = zip(*h)
    t.check(
        "每个非合计交叉组各自以2019为基准。从2020年起连续两年都达到本组2019的95%，以首对的第一年记恢复年。到2024仍不满足则编码2025。分别算people与pkm。"
        "报两项都恢复的组数 both、只有pkm恢复的组数 distanceOnly、两项均恢复组中pkm比people严格早的组数 earlier，以及四组按编码值计算的people恢复年均值 pMean、pkm恢复年均值 dMean。"
        "若两项编码四组均一致才可互替。解释两种信号为何可能分歧及均值局限。",
        [
            "根据组间编码是否一致判可否替代。",
            "人公里也受平均航程影响，恢复可能不同步。",
            "2025是右删失的代号，不能把编码均值当实际恢复年份均值。",
            "扩展到独立后续航季逐航段记录，若两信号系统错位则不用互替。",
        ],
        dict(
            both=sum(max(x, y) < 2025 for x, y in h),
            distanceOnly=sum(y < 2025 == x for x, y in h),
            earlier=sum(y < x < 2025 for x, y in h),
            pMean=mean(a),
            dMean=mean(b),
        ),
        """WITH a AS(SELECT b.svc,b.tier,min(iif(100*min(v.people,w.people)>=95*b.people,v.yr,2025)) p,
        min(iif(100*min(v.pkm,w.pkm)>=95*b.pkm,v.yr,2025)) d FROM t b JOIN t v USING(svc,tier) JOIN t w USING(svc,tier)
        WHERE b.yr=2019 AND v.yr>=2020 AND w.yr=v.yr+1 GROUP BY 1,2)
        SELECT sum(max(p,d)<2025),sum(p=2025 AND d<2025),sum(d<p AND p<2025),avg(p),avg(d) FROM a""",
    )
    r = t.table(8, "hours traffic goods people", 2012, 2024, lambda k: k[1] != 1 and k[2] == 1)
    sched, charter = can.groups(r, lambda x: x.svc).values()

    def productivity(x):
        return x.traffic / x.hours

    def plans():
        for s in range(60, 96):

            def replay(x, y):
                return (
                    (s * productivity(x) + (100 - s) * productivity(y))
                    / 100
                    / max(productivity(x), productivity(y))
                )

            v = [replay(x, y) for x, y in zip(sched, charter)]
            yield s, min(v[:8]), min(v[8:]), mean(v[8:]), 2020 + v[8:].index(min(v[8:]))

    s, f, w, m, y = max(plans(), key=lambda x: (x[1], -x[0]))
    t.check(
        "hours为千飞行小时，traffic为千总吨公里。按2012—2019定一份排班方案。定期服务分得总小时百分数s（60到95的整数），余下包机。"
        "年效率为两类各自traffic/hours按方案小时份额加权，再除以当年两类单项效率的较大者。使训练各年最低效率最高，并列s小优先。"
        "报 s、训练最低 train、2020—2024最低 worst 及其最早年份 year、后五年等年均值 testMean。若worst≥0.90则进入试运。指出线性反事实假设和归一化基准的可行性。",
        [
            "以留出期最差值判定试运。",
            "调配小时可能改变航线、边际需求和单小时产出，历史均值不必固定。",
            "除数对应单类全配的理想参照，可能违反方案约束。",
            "独立匹配航线试调小时，若实测单位小时收益未达下限则停止。",
        ],
        dict(s=s, train=f, worst=w, year=y, testMean=m),
        """WITH RECURSIVE c(s) AS(SELECT 60 UNION ALL SELECT s+1 FROM c WHERE s<95),
        a AS(SELECT s,yr,sum((CASE svc WHEN 2 THEN s ELSE 100-s END)*0.01*traffic/hours)/max(traffic*1./hours) v FROM c CROSS JOIN t GROUP BY s,yr),
        b AS(SELECT s,min(v) f FROM a WHERE yr<2020 GROUP BY s ORDER BY f DESC,s LIMIT 1)
        SELECT s,f,min(v),yr,avg(v) FROM a JOIN b USING(s) WHERE yr>=2020""",
    )


def tourism():
    t = panel(
        "24100044",
        "yr orig dest",
        {0: "spend"},
        lambda i, j: ((i, j), 0),
        "Directed spending from the residence to the visited province or territory; millions of dollars; exclude diagonal.",
        "省际旅游支出表，orig为居民所在地，dest为消费地，均为同一套地区码，spend为百万加元。没有区内流。",
    )
    r = t.table(9, "spend", 2014, 2022)
    allreg = range(1, 14)

    def balance(rows, k):
        return sum(((x.dest == k) - (x.orig == k)) * x.spend for x in rows)

    by = can.groups(r, lambda x: x.yr)
    v = {k: [balance(a, k) for a in by.values()] for k in allreg}
    best = max(allreg, key=lambda k: (min(v[k]), -k))
    loss = max(sum(x.spend for x in by[2022] if x.dest == best and x.orig == j) for j in allreg)
    t.check(
        "对每地逐年算净流入=作为消费地总额减作为来源地总额。选各年净流入最小值最大的地区，并列取小码。"
        "报地区 region、其最低净流入 floor、2022净流入 latest、该年去掉最大单一来源的来访支出且其他流不变后的净流入 stress、各年始终严格净流入的地区数 stable。"
        "仅floor和stress均正才推荐示范。解释全网净额与局部盈余关系、压力测试为什么不等于经济收益预测。",
        [
            "核对双门槛后决定是否推荐。",
            "一笔流同时为两地的流出与流入，全网净额为零。",
            "压力测试未计替代或反馈，净消费也不等于地方增加值或净利。",
            "用外部支付与增加值记录对比类似地区客源波动，若来源受损时净额转负则否决。",
        ],
        dict(
            region=best,
            floor=min(v[best]),
            latest=v[best][-1],
            stress=v[best][-1] - loss,
            stable=sum(min(z) > 0 for z in v.values()),
        ),
        """WITH a AS(SELECT yr,dest k,spend d FROM t UNION ALL SELECT yr,orig,-spend FROM t),
        b AS(SELECT yr,k,sum(d) v,max(d) m FROM a GROUP BY yr,k)
        SELECT k,min(v),sum((yr=2022)*v),sum((yr=2022)*(v-m)),sum(min(v)>0) OVER() FROM b GROUP BY k ORDER BY 2 DESC,1 LIMIT 1""",
    )

    r = t.table(10, "spend", 2017, 2022, lambda k: k[1] <= 10 and k[2] <= 10)

    def flows(rows):
        return {(x.orig, x.dest): x.spend for x in rows}

    def reciprocity(m):
        return sum(min(x, m[j, i]) for (i, j), x in m.items()) / sum(m.values())

    a, b, c = [flows(g) for g in can.groups(r, lambda x: x.yr).values()]
    drops = [(abs(a[i, j] - a[j, i]) - abs(c[i, j] - c[j, i]), i, j) for i, j in combinations(range(1, 11), 2)]
    h, i, j = max(drops, key=lambda v: (v[0], -v[1], -v[2]))
    t.check(
        "十省内部网络的双向匹配率R=各无序省对双向金额较小者之和的2倍除以总支出。报2017、2019、2022的R即 r17、r19、r22。"
        "再逐无序省对算两向差的绝对值从2017到2022减少了多少，报最大减少量 drop 及对应两省代码 lo、hi（小码在前，平局取字典序小）。"
        "若R逐期严格升才推广双向均衡营销。说明为何局部差额下降不保证全局指标改善、匹配额能否视为互访人次。",
        [
            "据三期R走向作营销决策。",
            "全局还受其他省对差额及支出总量或权重影响。",
            "金额受价格和客单支出等影响，不能识别人数或互访配对。",
            "用独立出行调查，对照未推广省对的双向人次变化，若实物互访未增则否决。",
        ],
        dict(r17=reciprocity(a), r19=reciprocity(b), r22=reciprocity(c), drop=h, lo=i, hi=j),
        """WITH a AS(SELECT yr,orig i,dest j,abs(u.spend-v.spend) d,u.spend+v.spend n FROM t u JOIN
        (SELECT yr,dest orig,orig dest,spend FROM t) v USING(yr,orig,dest) WHERE orig<dest),
        b AS(SELECT yr,1.-sum(d)*1./sum(n) r FROM a GROUP BY yr),
        c AS(SELECT sum(CASE yr WHEN 2017 THEN d WHEN 2022 THEN -d ELSE 0 END) h,i,j FROM a GROUP BY i,j ORDER BY 1 DESC,i,j LIMIT 1)
        SELECT sum((yr=2017)*r),sum((yr=2019)*r),sum((yr=2022)*r),h,i,j FROM b CROSS JOIN c""",
    )

    r = t.table(11, "spend", 2019, 2022)
    a, b = [flows(g) for g in can.groups(r, lambda x: x.yr).values()]

    def destinations(m, i):
        total = sum(v for (k, _), v in m.items() if k == i)
        return [m.get((i, j), 0) / total for j in allreg]

    def twostep(m, i):
        return [
            sum(p * q for p, q in zip(destinations(m, i), col))
            for col in zip(*(destinations(m, k) for k in allreg))
        ]

    u = twostep(a, 6)
    v = twostep(b, 6)
    w = destinations(b, 6)
    j = v.index(max(v))
    t.check(
        "每年建立行随机矩阵P，即各orig支出按dest归一化，对角为0。一个假设是资金到某地后按该地居民外出消费比例再次分配。"
        "从地区6出发，报2019、2022两步后回到6的份额 old、back，2022两步后份额最大地区 top（并列小码优先）及份额 weight。"
        "报2022一步和两步分布之间总变差 tv（各项绝对差之和的一半）。若tv≤0.15，则一步可代替两步。说明回流怎样出现、为何P平方未必是真实资金乘数。",
        [
            "用总变差判能否近似。",
            "虽无自环仍可沿双向边两步回流。",
            "模型假定到达后按居民分布再消费且无流失，实际可能储蓄、留存或分配不同。",
            "用独立支付流汇总对照二轮去向，若回流或分布显著不符则否定再分配假设。",
        ],
        dict(old=u[5], back=v[5], top=j + 1, weight=v[j], tv=sum(abs(x - y) for x, y in zip(w, v)) / 2),
        """WITH p AS(SELECT yr,orig i,dest j,spend*1./sum(spend) OVER(PARTITION BY yr,orig) x FROM t),
        a AS(SELECT v.yr y,w.j k,sum(v.x*w.x) z FROM p v JOIN p w ON v.yr=w.yr AND v.j=w.i WHERE v.i=6 GROUP BY v.yr,w.j),
        b AS(SELECT y,k,z,coalesce(x,0) x FROM a LEFT JOIN p ON y=yr AND i=6 AND k=j)
        SELECT (SELECT z FROM b WHERE y=2019 AND k=6),(SELECT z FROM b WHERE y=2022 AND k=6),
        k,z,sum(abs(x-z)) OVER()/2 FROM b WHERE y=2022 ORDER BY z DESC,k LIMIT 1""",
    )

    r = t.table(12, "spend", 2014, 2022, lambda k: k[1] <= 8 and k[2] <= 8)
    g = [flows(g) for g in can.groups(r, lambda x: x.yr).values()]
    pairs = list(combinations(range(1, 9), 2))

    def value(p, m):
        return sum(min(m[i, j], m[j, i]) for i, j in p)

    plans = [p for p in combinations(pairs, 3) if len(set(i for e in p for i in e)) == 6]

    def criterion(p):
        return min(value(p, m) for m in g[:3])

    win = min(plans, key=lambda p: (-criterion(p), p))
    n = value(win, g[-1])
    h = max(value(p, g[-1]) for p in plans)
    t.check(
        "八地区中挑三个互不共用地区的无序配对，年得分为三个配对各自双向较小金额之和。用2022前所有观测选固定方案使最差年度得分最大。"
        "平局将每对小码在前、三对排序，取字典序最小的列表。报可行方案数 count、所选方案训练最差得分 floor、三个配对按上述顺序拼成的六位整数 code、2022得分 replay、2022事后最大得分 best。"
        "若replay≥0.9×best则保留。阐明如何保证最优、为什么事后得分不能当预测。",
        [
            "按相对事后上限的比例判断保留。",
            "用不交配对完整枚举或等价精确算法，按最差年度选，不逐边贪心。",
            "事后最优已知评价年流量，存在前视优势，不能当时点预测。",
            "决策前冻结配对，用新年独立账本对照可执行的替代布点，若落后超过容限则更换。",
        ],
        dict(
            count=len(plans),
            floor=criterion(win),
            code=int("".join(str(x) for pair in win for x in pair)),
            replay=n,
            best=h,
        ),
        """WITH a AS(SELECT yr,min(orig,dest) i,max(orig,dest) j,min(spend) z FROM t GROUP BY yr,2,3),
        b AS(SELECT yr,i*10+j k,(1<<i)+(1<<j) mask,z FROM a),
        c AS(SELECT u.yr y,u.k*10000+v.k*100+w.k code,u.z+v.z+w.z s FROM b u JOIN b v USING(yr) JOIN b w USING(yr)
        WHERE u.k<v.k AND v.k<w.k AND (u.mask&v.mask)=0 AND ((u.mask|v.mask)&w.mask)=0),
        d AS(SELECT code,min(iif(y<2022,s,NULL)) f,max(iif(y=2022,s,NULL)) r FROM c GROUP BY code)
        SELECT count(*) OVER(),f,code,r,max(r) OVER() FROM d ORDER BY f DESC,code LIMIT 1""",
    )


def timber():
    t = panel(
        "16100017",
        "ym reg",
        {1: "make", 10: "ship", 19: "stock", 3: "soft", 4: "spf", 12: "sent", 21: "store"},
        lambda i, k: ((i,), k),
        "2019 forward, after the survey redesign. All species and selected softwoods in thousands of cubic metres.",
        "加拿大锯材月表，ym为YYYYMM，千立方米。reg=13为内陆合计，14与15为北、南内陆，合计不得与子区相加。",
    )
    r = t.table(13, "make ship stock", 201901, 202512, lambda k: k[1] in (13, 14, 15))
    by = can.groups(r, lambda x: x.reg)

    def errors(a):
        return [y.stock - x.stock - y.make + y.ship for x, y in zip(a, a[1:])]

    north, south = errors(by[14]), errors(by[15])
    combined = errors(by[13])
    j = max(range(len(combined)), key=lambda i: abs(combined[i]))
    t.check(
        "make、ship、stock依次为当月产量、发货、期末库存。自第二月逐区算未解释项U=期末减上期末减产量加发货。"
        "报合计累计U即 drift、合计各月|U|之和 gross、合计|U|最大月份 month（平局最早）及该月有符号U即 peak。"
        "报两子区U异号的月数 offset，及抵消率 cancel=1−Σ|北U+南U|/Σ(|北U|+|南U|)。若cancel>0.1则改为分区核查。解释累计量与绝对量差别，U能否直接计作损耗。",
        [
            "按抵消率决定是否分区核查。",
            "说明符号跨月相抵，净累计可能低估逐月偏离。",
            "U可能含跨区调拨、盘点时点或统计误差，不能直接识别损耗。",
            "独立抽盘对照调拨和出货凭证，若更正时点后差额消失则否定真实损耗。",
        ],
        dict(
            drift=sum(combined),
            gross=sum(map(abs, combined)),
            month=by[13][j + 1].ym,
            peak=combined[j],
            offset=sum(x * y < 0 for x, y in zip(north, south)),
            cancel=1 - sum(abs(x + y) for x, y in zip(north, south)) / sum(map(abs, north + south)),
        ),
        """WITH a AS(SELECT ym,reg,round(stock*10)-lag(round(stock*10)) OVER(PARTITION BY reg ORDER BY ym)-round(make*10)+round(ship*10) u FROM t),
        b AS(SELECT ym,sum((reg=13)*u) v,sum((reg=14)*u) n,sum((reg=15)*u) s FROM a GROUP BY ym HAVING count(u)=3)
        SELECT sum(v)/10,sum(abs(v))/10,ym,v/10,sum(n*s<0),1-sum(abs(n+s))/sum(abs(n)+abs(s)) FROM b HAVING max(abs(v))>0""",
    )

    r = t.table(14, "make ship stock", 201912, 202512, lambda k: k[1] in (14, 15))
    by = can.groups(r, lambda x: x.reg)

    def replay(a):
        opening = sum(x.stock for x in a[0]) / 2
        unmet = []
        for batch in a[1:]:
            opening += sum(x.make - x.ship for x in batch)
            unmet.append(max(0, -opening))
            opening = max(opening, 0)
        return sum(unmet), sum(x > 0 for x in unmet), opening

    p, n, h = replay(list(zip(*by.values())))
    z = [replay([[x] for x in rows]) for rows in by.values()]
    t.check(
        "用南北两区模拟削减备货。各区以2019年12月期末库存stock的一半起步，从2020年1月开始，每月先入产量make，再满足发货需求ship，不足计缺交并放弃，余货无限结转，后续stock不用。"
        "报两区单独仓累计缺交之和 separate、共同仓（每月先合并两区供需）累计缺交 pooled、共同仓缺交月数 months、共同仓最终库存 ending、两独立仓最终库存之和 local。"
        "若共仓减少缺交>50，研究扩建。给出库存及缺交差的守恒核对，并说明合池效果为何可能偏乐观。",
        [
            "依累计缺交减少量判断扩建研究。",
            "同初值、流量下，独立仓多出的期末库存应等于多出的缺交。",
            "忽略调运时间或品种不匹配会高估合池效果。",
            "用独立逐单交货和运输记录限制时效回放，若改善不达标则不建。",
        ],
        dict(separate=sum(x[0] for x in z), pooled=p, months=n, ending=float(h), local=sum(x[2] for x in z)),
        """WITH a AS(SELECT * FROM t UNION ALL SELECT ym,0,sum(make),sum(ship),sum(stock) FROM t GROUP BY ym),
        b AS(SELECT ym,reg,sum(iif(ym=201912,round(10*stock),2*round(10*make)-2*round(10*ship))) OVER(PARTITION BY reg ORDER BY ym) v FROM a),
        c AS(SELECT ym,reg,v,max(max(-v,0)) OVER(PARTITION BY reg ORDER BY ym) z FROM b),
        d AS(SELECT *,z-lag(z) OVER(PARTITION BY reg ORDER BY ym) delta FROM c)
        SELECT sum((reg>0 AND ym=202512)*z)/20,max((reg=0)*z)/20,sum(reg=0 AND delta>0),sum((reg=0 AND ym=202512)*(z+v))/20,
        sum((reg>0 AND ym=202512)*(z+v))/20 FROM d""",
    )

    r = t.table(15, "soft sent store", 201901, 202512, lambda k: k[1] in (1, 6, 10, 11))
    z = can.groups(r, lambda x: x.reg)

    def misses(rows):
        result = []
        for i in range(12, len(rows)):
            x = rows[i]
            result.append(
                (abs(rows[i - 12].sent - x.sent), abs(mean(x.sent for x in rows[i - 3 : i]) - x.sent))
            )
        return result

    a = misses(z[1])
    by = [misses(z[k]) for k in (6, 10, 11)]

    def skill(pairs):
        return 1 - sum(u for u, v in pairs) / sum(v for u, v in pairs)

    t.check(
        "sent为针叶材月发货量。reg=1为全国，6、10、11为三个省。自2020年起逐月逐地预测，甲用上年同月，乙用此前3个月实际数的算术均值。"
        "定义技能=1−甲绝对误差总和/乙绝对误差总和。报全国技能 national、只合并三个省所有省月误差的技能 regional、三个省中技能严格为正的省数 wins、全国甲误差严格较小的月数 months、"
        "全国逐年单算技能的最差值 worst。若全国和各省技能全正才统一采用甲。说明全国和省级结论能否互推，如何避免选择预测规则后的乐观偏差。",
        [
            "依全国和三个省的技能共同判定。",
            "全国含更多地区且先合计会产生误差抵消或权重改变，不能简单互推。",
            "同批数据选规则再报告优势会偏乐观，应冻结后另测。",
            "用独立的新月度出货账回放两法，若任一地区技能转负则拒绝统一。",
        ],
        dict(
            national=skill(a),
            regional=skill(sum(by, [])),
            wins=sum(skill(x) > 0 for x in by),
            months=sum(u < v for u, v in a),
            worst=min(skill(a[i : i + 12]) for i in range(0, len(a), 12)),
        ),
        """WITH a AS(SELECT ym,reg,abs(round(sent*10)-lag(round(sent*10),12) OVER w)*3 u,
        abs(round(sent*10)*3-sum(round(sent*10)) OVER(PARTITION BY reg ORDER BY ym ROWS BETWEEN 3 PRECEDING AND 1 PRECEDING)) v
        FROM t WINDOW w AS(PARTITION BY reg ORDER BY ym)),b AS(SELECT * FROM a WHERE u IS NOT NULL),
        c AS(SELECT reg,sum(u) su,sum(v) sv FROM b GROUP BY reg)
        SELECT (SELECT 1-su/sv FROM c WHERE reg=1),1-sum(su)/sum(sv),sum(su<sv),(SELECT sum(u<v) FROM b WHERE reg=1),
        (SELECT min(s) FROM(SELECT 1-sum(u)/sum(v) s FROM b WHERE reg=1 GROUP BY ym/100)) FROM c WHERE reg>1""",
    )

    r = t.table(16, "soft spf store", 201901, 202512, lambda k: 2 <= k[1] <= 11)
    g = can.groups(r, lambda x: x.reg)
    ok = [x for x in r if x.soft is not None and x.spf is not None]
    match = [
        x
        for a in g.values()
        if len(a) == 84 and all(x.soft is not None and x.spf is not None for x in a)
        for x in a
    ]
    present = sum(x.soft for x in r if x.soft is not None)
    observed = sum(x.spf for x in ok)
    lower = observed / present
    upper = lower + 1 - sum(x.soft for x in ok) / present
    t.check(
        "十省soft为针叶材产量，spf为其中云杉松冷杉组合。目标仅为soft有值的省月集合中Σspf/Σsoft，缺报spf只假定处于[0,soft]。"
        "报可识别下界 low、上界 high、两项都有值的省月汇总比率 available，再仅保留两项84个月全有值的省，报其省数 count、汇总比率 balanced。"
        "若下界≥0.8则按单一树种组合配置专线。讨论为何完整省与完整省月可能都偏，以及若把目标扩到全部省月，上下界是否还适用。",
        [
            "按下界而非点估计判断是否支持专线。",
            "两种完整样本的选择可能与规模或品种构成相关，不能保证无偏。",
            "缺少soft的省月连权重都未知，原边界未覆盖该集合。",
            "用独立分层抽样过磅检验缺报与可见组，若扩展后的比率不足阈值则停建。",
        ],
        dict(
            low=lower,
            high=upper,
            available=ratio(ok, "spf", "soft"),
            count=len(match) // 84,
            balanced=ratio(match, "spf", "soft"),
        ),
        """WITH a AS(SELECT *,count(iif(soft IS NOT NULL,spf,NULL)) OVER(PARTITION BY reg) n FROM t)
        SELECT sum(spf)*1./sum(soft),sum(coalesce(spf,soft))*1./sum(soft),sum(spf)*1./sum(iif(spf IS NOT NULL,soft,NULL)),
        count(distinct iif(n=84,reg,NULL)),sum(iif(n=84,spf,NULL))*1./sum(iif(n=84,soft,NULL)) FROM a WHERE soft IS NOT NULL""",
    )


def oilseeds():
    t = panel(
        "32100352",
        "ym",
        {1: "seed", 2: "oil", 3: "meal", 4: "oilStock", 5: "mealStock", 6: "seedStock"},
        lambda i, k, c: (() if c == 6 else None, k),
        "Canola only. Monthly tonnes of seed crushed, oil and meal produced and selected inventory series.",
        "加拿大全国油菜籽月表，ym为YYYYMM，seed为压榨原料、oil为产油、meal为产粕，单位吨。",
    )
    r = t.table(17, "seed oil meal", 200001, 202512)
    # Sensitivity to the assumed relative precision, with no estimates of actual instrument variance.
    d = [x.oil + x.meal - x.seed for x in r]
    weights = [x.seed * x.seed / (x.seed * x.seed + x.oil * x.oil + x.meal * x.meal) for x in r]
    unweighted = [abs(x) / 3 for x in d]
    weighted = [abs(x) * w for x, w in zip(d, weights)]
    t.check(
        "暂设每月原料等于两产品之和。允许每个数加有符号修正量使等式成立。方案甲最小化三项修正量平方和，乙最小化三项修正量各除以本项原值后的平方和。"
        "每月独立求解。报原始两产品和超原料的月数 over、乙修正后原料相对原料的最大绝对改幅 peak、对应最早月份 month、全期两方案的原料修正绝对量之和分别为 equal 和 relative。"
        "若peak>0.01，暂停自动平差。解释两种解为何不同，强制闭合可能消掉什么真实过程。",
        [
            "依最大相对改幅判断是否暂停。",
            "说明等权分摊和相对误差准则按原值平方分配残差的不同，或给等价推导。",
            "水分、在制品等实际出入可能造成差额，硬约束会抹去这些变化。",
            "独立分批称重并核对含水或跨期在制量，若存在系统未计流则否定三项闭合。",
        ],
        dict(
            over=sum(x > 0 for x in d),
            peak=max(x / y.seed for x, y in zip(weighted, r)),
            month=max(zip(weighted, r), key=lambda p: p[0] / p[1].seed)[1].ym,
            equal=sum(unweighted),
            relative=sum(weighted),
        ),
        """WITH a AS(SELECT ym,seed,oil+meal-seed d,seed*1./(meal*meal+oil*oil+seed*seed) k FROM t)
        SELECT sum(d>0),max(abs(d)*k),ym,sum(abs(d))/3.,sum(abs(d)*k*seed) FROM a""",
    )

    r = t.table(18, "seed oil meal", 198001, 202512)

    def slope(x, y):
        avg = mean(x)
        return sum((a - avg) * b for a, b in zip(x, y)) / sum((a - avg) ** 2 for a in x)

    s = [x.seed / 100000 for x in r]
    y = [100 * x.oil / x.seed for x in r]

    def shift(series, key):
        g = can.groups(range(len(r)), key)
        avg = {k: mean(series[i] for i in entries) for k, entries in g.items()}
        return [v - avg[key(i)] for i, v in enumerate(series)]

    def within(series):
        return shift(shift(series, lambda i: r[i].ym // 100), lambda i: r[i].ym % 100)

    fixed = slope(within(s), within(y))
    g = can.groups(range(len(r)), lambda i: r[i].ym // 100)
    annual = [slope([s[i] for i in a], [y[i] for i in a]) for a in g.values()]
    t.check(
        "X=seed/100000，Y=100×oil/seed（百分点）。按月等权带截距最小二乘。报全样本Y对X斜率 pooled，"
        "加年和日历月份两组固定效应后的X斜率 adjusted。再每年各自只带截距回归，报这些斜率的中位数 median（偶数取中间平均）、严格为正的年数 positive、总年数 years。"
        "若adjusted>0且至少三分之二年度斜率正，立项扩产增收率试验。解释调整前后差异与分母耦合风险。",
        [
            "按调整斜率与逐年一致性判定立项。",
            "固定效应去除共同的年份和月份差异，与跨年混合关系可能不同。",
            "原料量同时进入自变量和比值分母，原料测量误差等可造成人为关联。",
            "在独立批次随机切换处理量并独立计量投入，若出油率不升则推翻扩产增率。",
        ],
        dict(
            pooled=slope(s, y),
            adjusted=fixed,
            median=median(annual),
            positive=sum(x > 0 for x in annual),
            years=len(annual),
        ),
        """WITH a AS(SELECT ym/100 yr,ym%100 m,seed/100000. x,100.*oil/seed y FROM t),
        b AS(SELECT x-avg(x) OVER(PARTITION BY yr)-avg(x) OVER(PARTITION BY m)+avg(x) OVER() u,
        y-avg(y) OVER(PARTITION BY yr)-avg(y) OVER(PARTITION BY m)+avg(y) OVER() v,x,y FROM a),
        c AS(SELECT (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)) z FROM a GROUP BY yr),
        d AS(SELECT z,row_number() OVER(ORDER BY z) j FROM c)
        SELECT (avg(x*y)-avg(x)*avg(y))/(avg(x*x)-avg(x)*avg(x)),sum(u*v)/sum(u*u),
        (SELECT avg(z) FROM d WHERE j IN(23,24)),(SELECT sum(z>0) FROM d),(SELECT count(*) FROM d) FROM b""",
    )

    r = t.table(19, "seed oil meal", 200501, 202512)

    def estimates(y):
        train = [x for x in r if y - 5 <= x.ym // 100 < y]
        test = [x for x in r if x.ym // 100 == y]
        f = ratio(train, "oil", "seed")
        monthly = can.groups(train, lambda x: x.ym % 100)
        a = sum(abs(x.oil - f * x.seed) for x in test)
        b = sum(abs(x.oil - ratio(monthly[x.ym % 100], "oil", "seed") * x.seed) for x in test)
        return a, b

    vals = [estimates(y) for y in range(2010, 2026)]
    a, b = zip(*vals)
    d = [x - y for x, y in vals]
    contrib = max(d)
    t.check(
        "自2010年起每年年初用此前完整5年估油率。甲取五年油量和除以原料和，乙仅用五年中同一日历月估12个油率。"
        "两法都用当月实际seed乘冻结油率估oil。按月绝对误差逐年求和，定义年收益=甲年误差减乙年误差。"
        "报评价期绝对误差总和 base、seasonal，年收益为正年数 wins，收益最大年份 year（先者优先），去掉该年后的累计收益 rest。"
        "若rest正且至少10年收益为正，启用乙。为什么按年检查？这个检验能否证明跨月物料追踪正确？",
        [
            "据去极端年收益及获胜年数共同决策。",
            "按年能检查收益是否集中在同一年度冲击，月样本可能相关。",
            "按同期进料估算可能忽略库存、在制时滞等，误差小不能证实批次流向。",
            "用独立带批次和跨月出入记录回放，若季节优势在正确对齐后消失则否决。",
        ],
        dict(
            base=sum(a),
            seasonal=sum(b),
            wins=sum(v > 0 for v in d),
            year=2010 + d.index(contrib),
            rest=sum(d) - contrib,
        ),
        """WITH a AS(SELECT x.ym,y.ym%100 m,sum(y.oil) o,sum(y.seed) s,x.seed,x.oil FROM t x JOIN t y ON x.ym/100-y.ym/100 BETWEEN 1 AND 5
        WHERE x.ym>=201001 GROUP BY x.ym,m),
        b AS(SELECT ym/100 yr,abs(oil-1.*seed*sum(o)/sum(s)) v,abs(oil-1.*seed*sum((ym%100=m)*o)/sum((ym%100=m)*s)) w FROM a GROUP BY ym),
        c AS(SELECT yr,sum(v) n,sum(w) k FROM b GROUP BY yr)
        SELECT sum(n),sum(k),sum(n>k),yr,sum(n-k)-max(n-k) FROM c""",
    )

    r = t.table(20, "oil meal oilStock mealStock", 201512, 202512)
    g = can.groups(list(zip(r, r[1:])), lambda z: z[1].ym // 100)

    def demand(z):
        return z[1].oil + z[0].oilStock - z[1].oilStock

    def source(z):
        return z[1].oil

    def requirement(a):
        net = 0
        peak = 0
        for z in a:
            net += demand(z) - source(z)
            peak = max(peak, net)
        return peak

    h = {y: requirement(a) for y, a in g.items()}
    level = sorted(list(h.values())[:6])[4]
    t.check(
        "oilStock、mealStock分别为油和粕库存，按月末处理。仅看油，定义月表观出库=当月产油+上月末库存−本月末库存。"
        "对2016—2025逐年重置，允许当月产出先入库，无损耗。求保持该年逐月表观出库且库存从不为负所需的最小非负年初库存。"
        "以2016—2021这6个需求值升序第5个为固定储备。报储备 reserve、后4年储备不足的年数 shortYears、这4年各自非负缺口之和 unmet、全期最大年初需求 peak、对应最早年份 year。"
        "若后期不足最多1年则维持。说明如何求最小量及为何本回放不能独立证实真实需求。",
        [
            "依留出年不足次数判断维持与否。",
            "指出最小量由最大累计净出库决定，等价于期初至最低库存的下降并截零。",
            "表观出库本就由库存变化反推，含调整且缺少未实现订单，非独立需求。",
            "用独立订单与发运日志替代表观出库，若回放更频繁短缺则提升储备。",
        ],
        dict(
            reserve=level,
            shortYears=sum(x > level for x in list(h.values())[6:]),
            unmet=sum(max(x - level, 0) for x in list(h.values())[6:]),
            peak=max(h.values()),
            year=max(h, key=h.get),
        ),
        """WITH a AS(SELECT x.ym/100 yr,max(0,b.oilStock-min(x.oilStock)) s FROM t x JOIN t b ON b.ym=(x.ym/100-1)*100+12 GROUP BY yr),
        c AS(SELECT s l FROM a WHERE yr<2022 ORDER BY s LIMIT 1 OFFSET 4)
        SELECT l,sum(yr>=2022 AND s>l),sum((yr>=2022)*max(0,s-l)),max(s),yr FROM a CROSS JOIN c""",
    )


def water():
    t = panel(
        "38100272",
        "yr reg mon",
        {1: "volume"},
        lambda i, k: ((i, k - 1) if 2 <= i <= 11 and 2 <= k <= 13 else None, 1),
        "Ten provinces. Convert month member IDs 2–13 to calendar months 1–12. Do not use the table’s all-months totals.",
        "加拿大十省历次供水调查，yr为调查参考年，reg为省码，mon为月份1—12，volume为该月处理量（百万立方米）。",
    )
    r = t.table(21, "volume", 2005, 2017)
    a = can.groups(r, lambda x: (x.reg, x.yr))
    # Summer share is not corrected for month length in the design-change diagnostic.
    shares = {
        (i, j): sum(x.volume for x in g if x.mon in (6, 7, 8)) / sum(x.volume for x in g)
        for (i, j), g in a.items()
    }

    def change(i, y, z):
        return mean(shares[i, k] for k in z) - mean(shares[i, k] for k in y)

    def diff(i, years):
        other = [k for k in range(2, 12) if i != k]
        return change(i, *years) - mean(change(k, *years) for k in other)

    main = ([2007, 2011], [2013, 2015])
    effects = [diff(i, main) for i in range(2, 12)]
    main6 = change(6, *main)
    t.check(
        "省6自2013改调查采集方式。考察6—8月合计占全年处理量的份额S。前期取2007、2011，后期2013、2015。"
        "各省分别算等年平均S的后减前，报省6变化 delta 和它减其余9省等权平均变化的差分 effect。"
        "轮流以每省为目标，其余九省为对照，报差分绝对值至少与省6一样大的省数 extreme（含自身）。"
        "再以2005、2006为前，2007、2011为后报省6同法差分 placebo。若extreme=1且|effect|>2×|placebo|，优先审查口径。"
        "指出差分的关键反事实假设和省际轮换的推断限制。",
        [
            "根据极端性与伪处理期结果决定审查优先级。",
            "需假设没有改口径时走势平行，天气或省级特有冲击可破坏。",
            "省6并非随机选择，轮换缺少可交换性，计数不可直接解释为因果显著性。",
            "同批厂站新旧采集双轨对照独立底表，若口径间无系统差则推翻采集解释。",
        ],
        dict(
            delta=main6,
            effect=effects[4],
            extreme=sum(abs(z) >= abs(effects[4]) for z in effects),
            placebo=diff(6, ([2005, 2006], [2007, 2011])),
        ),
        """WITH a AS(SELECT yr,reg,1.*sum((mon BETWEEN 6 AND 8)*volume)/sum(volume) s FROM t WHERE yr<2017 GROUP BY yr,reg),
        b AS(SELECT reg,sum(CASE WHEN yr<2007 THEN 0 WHEN yr<2013 THEN -s ELSE s END)/2 d,
        sum(CASE WHEN yr<2007 THEN -s WHEN yr<2013 THEN s ELSE 0 END)/2 p FROM a GROUP BY reg),
        c AS(SELECT reg,d,(10*d-sum(d) OVER())/9 e,(10*p-sum(p) OVER())/9 q FROM b)
        SELECT d,e,(SELECT count(*) FROM c x WHERE abs(x.e)>=abs(c.e)),q FROM c WHERE reg=6""",
    )
    r = t.table(22, "volume", 2015, 2024)
    a = can.groups(r, lambda x: (x.reg, x.yr))

    def days(x):
        return calendar.monthrange(x.yr, x.mon)[1]

    def certificate(g):
        pm = max(g, key=lambda x: (round(x.volume * 10), -x.mon))
        pd = max(g, key=lambda x: (round(x.volume * 10) / days(x), -x.mon))
        lower = (round(pd.volume * 20) - 1) / days(pd)
        upper = max((round(x.volume * 20) + 1) / days(x) for x in g if x != pd)
        return pm.mon != pd.mon, lower > upper, lower / 20 - upper / 20, pd.mon

    vals = [certificate(g) for g in a.values()]
    t.check(
        "按公历实际天数（含闰年）将月量换为日均量，每省年各选月量峰月和日均峰月，平局取早。假定各月真实月量在表值±0.05闭区间独立变动。"
        "定义余量为名义日均峰月的日均下界减其他月份日均上界最大值。报省年数 groups、两种名义峰月份不同的省年数 changed、余量严格正的省年数 certain、最小余量 margin、日均峰为7月的省年数 july。"
        "若严格正占比≥0.9，允许固定标注名义日均峰月。说明为何边界相等不能确认唯一峰值、这些区间没有覆盖什么误差。",
        [
            "按可确认份额决定是否固定标注。",
            "闭区间相接时可能并列，不能保证唯一。",
            "区间仅处理给定舍入或扰动，不能排除调查抽样、测量等更大误差。",
            "独立未舍入的逐日总表重算峰月，若一致率低于要求则停用。",
        ],
        dict(
            groups=len(vals),
            changed=sum(v[0] for v in vals),
            certain=sum(v[1] for v in vals),
            margin=min(v[2] for v in vals),
            july=sum(v[3] == 7 for v in vals),
        ),
        """WITH a AS(SELECT yr,reg,mon,round(20*volume) x,
        CAST(strftime('%d',printf('%04d-%02d-01',yr,mon),'+1 month','-1 day') AS INT) d FROM t),
        b AS(SELECT *,row_number() OVER(PARTITION BY yr,reg ORDER BY x/d DESC,mon) i,
        row_number() OVER(PARTITION BY yr,reg ORDER BY x DESC,mon) j FROM a),
        c AS(SELECT yr,reg,sum((i=1)*mon) m,sum((j=1)*mon) n,sum((i=1)*(x-1)/d)-max((i>1)*(x+1)/d) gap FROM b GROUP BY yr,reg)
        SELECT count(*),sum(m<>n),sum(gap>0),min(gap)/20,sum(m=7) FROM c""",
    )

    r = t.table(23, "volume", 2013, 2024)
    a = can.groups(r, lambda x: (x.reg, x.yr))
    b = can.groups(r, lambda x: (x.yr, x.mon))

    def daily(x):
        return x.volume / calendar.monthrange(x.yr, x.mon)[1]

    def discount(y, omit=-1):
        local = sum(max(map(daily, rows)) for (i, j), rows in a.items() if i != omit and j == y)
        pool = max(sum(daily(x) for x in rows if x.reg != omit) for (j, m), rows in b.items() if j == y)
        return 1 - pool / local

    years = sorted({x.yr for x in r})
    discounts = [discount(y) for y in years]
    low, i = min((mean(discount(y, k) for y in years), k) for k in range(2, 12))
    t.check(
        "按每月公历实际天数算各省日均量。对每个调查年定义错峰折减率=1−各省日均量逐月求和后的峰值/各省各自日均峰值之和。"
        "报完整十省各年折减率算术均值 average、最小值 worst、该最小值最早年份 year。每次整段去掉一个省重算，报留九省时各年算术均值的最小值 omitted 和所去省码 region（平局小码）。"
        "仅当worst和omitted均≥0.005才将错峰折减用于统一规划。解释为何折减率在0至1之间，以及物理互联和时间分辨率对实际适用性的影响。",
        [
            "同时核对最差年与删省均值作规划决策。",
            "对非负流量合计峰不超过各自峰之和，故比率在0到1之间。",
            "错峰量不等于可转移量，需互联条件。月均还会掩盖日内尖峰。",
            "用独立高频联合流量与联通限额回放，若可利用折减不足门槛则撤销。",
        ],
        dict(
            average=mean(discounts),
            worst=min(discounts),
            year=years[discounts.index(min(discounts))],
            omitted=low,
            region=i,
        ),
        """WITH u AS(SELECT DISTINCT reg k FROM t UNION ALL SELECT 0),a AS(
        SELECT k,reg,yr,mon,1.*volume/(CASE mon WHEN 2 THEN 28+(yr%4=0) WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30 ELSE 31 END) d
        FROM t CROSS JOIN u WHERE reg<>k),
        b AS(SELECT k,yr,max(v) m FROM(SELECT k,yr,mon,sum(d) v FROM a GROUP BY k,yr,mon) GROUP BY k,yr),
        c AS(SELECT k,yr,1-m/sum(v) z FROM(SELECT k,yr,reg,max(d) v FROM a GROUP BY k,yr,reg) JOIN b USING(k,yr) GROUP BY k,yr),
        e AS(SELECT avg(z) f,k FROM c WHERE k>0 GROUP BY k ORDER BY f,k LIMIT 1)
        SELECT avg(z),min(z),yr,f,e.k FROM c CROSS JOIN e WHERE c.k=0""",
    )

    r = t.table(24, "volume", 2011, 2024)
    a = can.groups(r, lambda x: (x.reg, x.yr))

    def window(g, m):
        return sum(round(x.volume * 10) for x in g if (x.mon - m) % 12 < 3) / sum(
            round(x.volume * 10) for x in g
        )

    train = [g for (k, y), g in a.items() if y <= 2019]
    test = [g for (k, y), g in a.items() if y > 2019]

    def regret(g, m):
        return window(g, m) - min(window(g, j) for j in range(1, 13))

    risk = [max(regret(g, m) for g in train) for m in range(1, 13)]
    m = risk.index(min(risk)) + 1
    held = [regret(g, m) for g in test]
    t.check(
        "拟为各地选同一个连续3个月的低处理量检修季。每个省年按12个月循环（12月后回到同年1月）。"
        "给定首月，代价为窗口内处理量占该省当年12个月处理量之和的比例，遗憾为代价减该省年12种代价的最小值。"
        "用2011—2019的所有省年选最大遗憾最小的首月，精确并列取小月。报首月 start、训练最大遗憾 train、2021和2024合在一起的最大遗憾 worst、平均遗憾 average 和超过0.02的省年数 misses。"
        "若worst≤0.03则接受统一方案。解释最坏情形准则的代价、循环窗口为何可能偏离真实跨年任务。",
        [
            "据留出期最大遗憾决定是否统一。",
            "最小化最大遗憾保护极端省年，可能牺牲平均表现。",
            "年内循环把不同真实时点拼接，不保证跨年窗口同样低负荷。",
            "用连续实历年独立月表比较固定与地方窗口，若实测最大遗憾超限则废止。",
        ],
        dict(start=m, train=min(risk), worst=max(held), average=mean(held), misses=sum(z > 0.02 for z in held)),
        """WITH u AS(SELECT DISTINCT mon k FROM t),a AS(
        SELECT yr,reg,k,sum(iif((mon+12-k)%12<3,round(volume*10),0)) v,sum(round(volume*10)) n FROM t CROSS JOIN u GROUP BY yr,reg,k),
        b AS(SELECT yr,k,(v-min(v) OVER(PARTITION BY yr,reg))/n z FROM a),
        c AS(SELECT k,max(z) p FROM b WHERE yr<=2019 GROUP BY k ORDER BY p,k LIMIT 1)
        SELECT k,p,max(z),avg(z),sum(z>0.02) FROM b JOIN c USING(k) WHERE yr>2019""",
    )


def irrigation():
    t = panel(
        "38100239",
        "yr reg",
        {1: "total", 2: "aprMay", 3: "jun", 4: "jul", 5: "aug", 6: "sepOct"},
        lambda i, k: ((i,), k),
        "Annual and seasonal estimates, thousands of cubic metres. Caution coded 1 for E on annual totals, 0 for unflagged values, blank for unavailable totals.",
        "加拿大灌溉调查量，千立方米，yr为调查年，reg为地区代码，total为全年量。",
        flag=1,
    )
    r = t.table(25, "total caution", 2010, 2024, lambda k: 4 <= k[1] <= 8)

    def high(x, d):
        return x.total * (1 + d * (0.3 if x.caution else 0.05))

    def growth(rows, d):
        return (
            sum(high(x, d) for x in rows if x.yr >= 2020) / sum(high(x, -d) for x in rows if x.yr <= 2014) - 1
        )

    g = can.groups(r, lambda x: x.reg)
    win = max(g, key=lambda k: growth(g[k], 0))
    other = max((growth(rows, 1), -k) for k, rows in g.items() if k != win)
    t.check(
        "五省，全年caution=1表示原表标注E需谨慎。前期2010、2012、2014，后期2020、2022、2024。增长率为后期总量/前期总量−1。"
        "做独立扰动压力试验，每个E年可在原数±30%内、其他年±5%内变化。报名义增幅最大省码 leader、其名义值 gain 和最小可能值 lower，"
        "其他各省最大可能值中的最大者 rival 及对应省码 competitor（同值小码）。仅lower>rival才把监测资源集中给名义首位。"
        "说明为何这样求极值、以及独立扰动区间可否解释为实际的置信区间。",
        [
            "按最小可能领先幅度判断集中资源与否。",
            "增长率随分子升而增、随分母升而减，可将前后期推向相反端点。",
            "扰动幅度为情景假设，缺少抽样分布、相关性或覆盖率校准，不能称置信区间。",
            "用独立渠道计量样本对照首位与竞争者，若增长次序反转则拒绝集中。",
        ],
        dict(
            leader=win, gain=growth(g[win], 0), lower=growth(g[win], -1), rival=other[0], competitor=-other[1]
        ),
        """WITH a AS(SELECT reg,yr,total v,total*(5+25*caution)/100. p FROM t),
        b AS(SELECT reg,sum((yr>=2020)*v)*1./sum((yr<=2014)*v)-1 x,sum((yr>=2020)*(v-p))/sum((yr<=2014)*(v+p))-1 l,
        sum((yr>=2020)*(v+p))/sum((yr<=2014)*(v-p))-1 h FROM a GROUP BY reg),c AS(SELECT * FROM b ORDER BY x DESC,reg LIMIT 1)
        SELECT c.reg,c.x,c.l,b.h,b.reg FROM c JOIN b ON c.reg!=b.reg ORDER BY b.h DESC,b.reg LIMIT 1""",
    )

    r = t.table(26, "total jul aug", 2010, 2024, lambda k: 2 <= k[1] <= 8)
    a = can.groups([x for x in r if None not in (x.total, x.jul, x.aug)], lambda x: x.reg)

    def slopes(rows):
        return [
            ((y.jul + y.aug) / y.total - (x.jul + x.aug) / x.total) / (y.yr - x.yr)
            for x, y in combinations(rows, 2)
        ]

    selected = {k: rows for k, rows in a.items() if len(rows) >= 6}
    medians = [median(slopes(rows)) for rows in selected.values()]
    pooled = sum((slopes(rows) for rows in selected.values()), [])
    omit = [
        median([median(slopes([x for x in rows if x.yr != y])) for rows in selected.values()])
        for y in range(2010, 2025, 2)
    ]
    t.check(
        "省区表，jul、aug为7月和8月量。仅保留total、jul、aug三者齐全的行，在此基础上选至少6个调查年的地区。"
        "逐地定义盛夏比例=(jul+aug)/total，求所有年份对斜率（比例之差除以实际相隔年数）的中位数。报入选地区数 count、地区中位斜率的中位数 typical、所有入选地的地内成对斜率合并后的中位数 pooled。"
        "再固定入选地集合，每次全体去掉同一个调查年重算typical，报最小值 low 和最大值 high。偶数中位数取中间均值。"
        "仅删年结果均负才认定下降方向稳健。讨论两种中位数为何有别、删年是否排除了缺报偏差。",
        [
            "依据完整删年范围判断稳健下降。",
            "典型地区各占一份，汇总斜率会给有效年多、年对多的地区更大权重。",
            "删年只检验可见年份的影响，未排除选择性缺报。",
            "用独立分区水表覆盖缺报年份，比较夏季份额，若补入后趋势不再为负则驳回。",
        ],
        dict(
            count=len(selected), typical=median(medians), pooled=median(pooled), low=min(omit), high=max(omit)
        ),
        """WITH a AS(SELECT reg,yr,(jul+aug)*1./total s,count(*) OVER(PARTITION BY reg) n FROM t WHERE jul+aug+total IS NOT NULL),
        u AS(SELECT DISTINCT yr k FROM t UNION ALL SELECT 0),
        b AS(SELECT x.reg,k,(y.s-x.s)/(y.yr-x.yr) d FROM a x JOIN a y ON x.reg=y.reg AND x.yr<y.yr CROSS JOIN u WHERE x.n>=6 AND k<>x.yr AND k<>y.yr),
        c AS(SELECT *,row_number() OVER w i,count(*) OVER(PARTITION BY reg,k) m FROM b WINDOW w AS(PARTITION BY reg,k ORDER BY d)),
        d AS(SELECT reg,k,avg(d) z FROM c WHERE abs(i*2-m-1)<=1 GROUP BY reg,k),
        f AS(SELECT k,z,row_number() OVER(PARTITION BY k ORDER BY z) i,count(*) OVER(PARTITION BY k) m FROM d),
        g AS(SELECT k,m,avg(z) v FROM f WHERE abs(i*2-m-1)<=1 GROUP BY k,m),
        h AS(SELECT d,row_number() OVER(ORDER BY d) i,count(*) OVER() m FROM b WHERE k=0)
        SELECT m,(SELECT v FROM g WHERE k=0),(SELECT avg(d) FROM h WHERE abs(2*i-m-1)<=1),min(v),max(v) FROM g WHERE k<>0""",
    )

    r = t.table(27, "total caution", 2010, 2024, lambda k: k[1] >= 10)
    g = can.groups(r, lambda x: x.reg)
    complete = {k: v for k, v in g.items() if all(x.total is not None for x in v)}

    def paired(v):
        return mean(x.total for x in v[4:]) - mean(x.total for x in v[:4])

    deltas = [paired(v) for v in complete.values()]
    noflag = [paired(v) for v in complete.values() if not any(x.caution for x in v)]

    def tail(a):
        return sum(
            abs(sum(x * y for x, y in zip(a, s))) >= abs(sum(a)) for s in product((-1, 1), repeat=len(a))
        ) / (2 ** len(a))

    t.check(
        "仅流域，全年caution=1表示标注E需谨慎。仅保留八期total都有值的流域，等权算各流域后四期均值减前四期均值d。"
        "报流域数 n、平均d即 change、正d流域数 higher。以流域为单位独立翻转各d符号，穷举全部符号向量，报|平均d|至少与实测一样大的向量比例 tail（含原向量）。"
        "再剔除有过E的整个流域，报剩余流域数 clean 和其平均d即 strict（无则按约定填0）。"
        "若tail<0.05且两种均值都正则扩大调查。说明为何不按单个观测翻转，流域之间什么依赖会削弱解读。",
        [
            "按双侧尾率与两种均值判扩大调查。",
            "逐期翻转会破坏同一流域的时间相关或成对结构。",
            "共同天气或水系关联使不同流域的符号不一定独立可换。",
            "用独立流量观测按天气区成块对照，若分块后证据消失则不再据此扩查。",
        ],
        dict(
            n=len(deltas),
            change=mean(deltas),
            higher=sum(x > 0 for x in deltas),
            tail=tail(deltas),
            clean=len(noflag),
            strict=mean(noflag) if noflag else 0,
        ),
        """WITH RECURSIVE a AS(SELECT reg,sum(iif(yr<2018,-total,total)) z,sum(caution) e,row_number() OVER(ORDER BY reg) k
        FROM t GROUP BY reg HAVING count(total)=8),
        b AS(SELECT -1 v UNION ALL SELECT 1),d(i,v) AS(SELECT 0,0 UNION ALL SELECT i+1,d.v+z*b.v FROM d JOIN a ON i+1=a.k CROSS JOIN b),
        h AS(SELECT avg(abs(v)>=(SELECT abs(sum(z)) FROM a)) p FROM d WHERE i=(SELECT count(*) FROM a))
        SELECT count(*),avg(z)/4,sum(z>0),p,sum(e=0),coalesce(avg(iif(e=0,z,NULL))/4,0) FROM a CROSS JOIN h""",
    )


def refinery():
    t = panel(
        "25100041",
        "ym origin",
        {0: "amount"},
        lambda i, k: ((k,) if i == 1 and (5 <= k <= 33 or k == 48) else None, 0),
        "Canadian refinery crude receipts, cubic metres; source country codes 5–33 and 48, code 33 is Other countries.",
        "加拿大炼厂原油及等价物进口月表，ym为YYYYMM，origin为来源国码（33为其他国家合计），amount单位立方米。",
    )
    r = t.table(28, "amount", 200001, 201812)

    def hhi(rows):
        d = can.groups(rows, lambda x: x.origin)
        total = sum(x.amount for x in rows)
        z = [(sum(x.amount for x in a) / total) ** 2 for a in d.values()]
        return sum(z) - 0.9 * (sum(x.amount for x in d[33]) / total) ** 2, sum(z)

    q = {y: hhi(rows) for y, rows in can.groups(r, lambda x: x.ym // 100).items()}
    sure = [y for y in sorted(q) if y > 2000 and q[y][0] > q[y - 1][1]]
    change, y = max((q[y][0] - q[y - 1][1], -y) for y in q if y > 2000)
    t.check(
        "仅按表中列出的来源逐年累加（不另补其他项）。集中度定义为各国当年份额的平方和。假定33实际包含1—10个不同国家，不与具名来源重叠，每年可任意拆分为非负实数。"
        "报2018年度集中度最小值 low、最大值 high。逐年比较当年下界减上年上界，报严格为正的年数 robust、最大差值 gap 及对应年份 year（平局最早）。"
        "若gap>0.05则重审多元采购。说明极值如何达到、按国分散为何未必分散供应冲击。",
        [
            "按最大保守差值判断是否复审采购。",
            "固定总份额时均分至十国给最小平方和，集中在一国给最大。",
            "来源可能共用承运商、区域或价格驱动，国家标签未保证独立风险。",
            "用独立报关与履约记录按共同冲击分组，对比中断损失，若多国组合仍同跌则否定分散效果。",
        ],
        dict(low=q[2018][0], high=q[2018][1], robust=len(sure), gap=change, year=-y),
        """WITH a AS(SELECT ym/100 yr,origin,sum(amount) v FROM t GROUP BY yr,origin),
        b AS(SELECT yr,sum(iif(origin=33,0.1,1.)*v*v)/sum(v)/sum(v) l,sum(1.*v*v)/sum(v)/sum(v) h FROM a GROUP BY yr),
        c AS(SELECT *,l-lag(h) OVER(ORDER BY yr) d FROM b)
        SELECT sum((yr=2018)*l),sum((yr=2018)*h),sum(d>0),max(d),yr FROM c""",
    )

    # Further views of the same archive must stay in the same provenance cluster.
    t = receipts()
    r = t.table(29, "charged conventional synthetic bitumen", 200001, 201812)

    def delta(y):
        left = ratio([x for x in r if y - 3 <= x.ym // 100 < y], "synthetic", "charged")
        right = ratio([x for x in r if y <= x.ym // 100 < y + 3], "synthetic", "charged")
        return right - left

    y = max(range(2003, 2017), key=delta)
    a = [x for x in r if y - 3 <= x.ym // 100 < y]
    b = [x for x in r if y <= x.ym // 100 < y + 3]

    def shift(col):
        return sum(getattr(x, col) for x in b) - sum(getattr(x, col) for x in a)

    wins = sum(
        ratio([x for x in b if x.ym % 100 == m], "synthetic", "charged")
        > ratio([x for x in a if x.ym % 100 == m], "synthetic", "charged")
        for m in range(1, 13)
    )
    t.check(
        "charged为总进料，synthetic为轻质合成原油、conventional为轻质常规原油，bitumen为原油沥青进料。"
        "对2003到2016每个整数年y，比y起三整年与此前三整年，合成份额均取Σsynthetic/Σcharged。找份额增加最多的y（同值取早），"
        "报 year、份额差 gain、该窗口内按同一日历月分别比较上述合并份额的12次中严格增加的次数 wins。"
        "报窗口前三年到后三年合成进料累计量变化 dSyn、轻质常规累计量变化 dConv、总进料变化 dTotal（均后减前）。若wins≥10且dSyn>0且dConv<0则调查替代。"
        "说明同月比较控制了什么，为什么不能断言一对一替代。",
        [
            "综合月份一致性与两种绝对量方向判断是否调查。",
            "同月对比减弱固定季节型差异，未控制趋势或同期冲击。",
            "总进料或其他原料可变，且汇总掩盖厂间调整，不能归结为同厂等量替代。",
            "用独立分厂进料单在产量可比工况下对照，若增加并不伴随同厂等量减少则否定。",
        ],
        dict(
            year=y,
            gain=delta(y),
            wins=wins,
            dSyn=shift("synthetic"),
            dConv=shift("conventional"),
            dTotal=shift("charged"),
        ),
        """WITH a AS(SELECT DISTINCT ym/100 y FROM t WHERE ym/100 BETWEEN 2003 AND 2016),
        b AS(SELECT y,ym%100 m,iif(ym/100>=y,1,-1) s,sum(synthetic) q,sum(charged) n,sum(conventional) v FROM a JOIN t ON ym/100 BETWEEN y-3 AND y+2 GROUP BY y,m,s),
        c AS(SELECT y,sum(iif(s=1,q,0))*1./sum(iif(s=1,n,0))-sum(iif(s=-1,q,0))*1./sum(iif(s=-1,n,0)) d,
        sum(q*s) ds,sum(v*s) dv,sum(n*s) dt FROM b GROUP BY y),
        e AS(SELECT y,sum(g>0) w FROM(SELECT y,m,sum(s*1.*q/n) g FROM b GROUP BY y,m) GROUP BY y)
        SELECT y,d,w,ds,dv,dt FROM c JOIN e USING(y) ORDER BY d DESC,y LIMIT 1""",
    )
    r = t.table(30, "domestic imports total pipe other", 200401, 201812)

    def limits(rows):
        base = sum(x.imports for x in rows)
        return max(0, base - sum(x.other for x in rows)) / base, min(base, sum(x.pipe for x in rows)) / base

    coarse_low, coarse_high = limits(r)
    n = sum(x.imports for x in r)
    low = sum(max(0, x.imports - x.other) for x in r) / n
    high = sum(min(x.pipe, x.imports) for x in r) / n
    t.check(
        "domestic和imports为国内、进口接收量，pipe和other为管道、其他运输接收量，两种口径合计都为total。各月只有这两组边际，月内任何符合边际的非负交叉分配都可能。"
        "目标为全期累计进口接收量中走管道的比例。报逐月约束下的最小值 low、最大值 high，先合并全期边际仅约束总数的最小值 coarseLow、最大值 coarseHigh，"
        "以及逐月约束下必有进口走管道的月份数 forced。若low>0.5才认定进口以管道为主。说明先合并为何可能放宽范围，独立性点估计有何风险。",
        [
            "用逐月下界判断能否认定多数。",
            "合并后允许不同月份边际互补，原逐月可行集映射到汇总可行集的子集。",
            "产地与运输渠道可能有关联，独立分配只是假设而非可识别事实。",
            "以独立交接单交叉统计产地和方式，对照独立分配估值，若联合份额明显偏离则否定。",
        ],
        dict(
            low=low,
            high=high,
            coarseLow=coarse_low,
            coarseHigh=coarse_high,
            forced=sum(x.imports > x.other for x in r),
        ),
        """SELECT sum(max(0,pipe-domestic))*1./sum(imports),sum(min(imports,pipe))*1./sum(imports),
        max(0,sum(imports+pipe-total))*1./sum(imports),min(sum(imports),sum(pipe))*1./sum(imports),sum(pipe>domestic) FROM t""",
    )


def receipts():
    file = "25100041.zip"
    previous = can.SOURCES[file]
    t = panel(
        "25100041",
        "ym",
        {
            3: "domestic",
            4: "imports",
            34: "total",
            35: "pipe",
            36: "other",
            42: "charged",
            43: "conventional",
            45: "synthetic",
            46: "bitumen",
        },
        lambda i, k: (() if i == 1 else None, k),
        previous["transformation"]
        + " Other views use national receipts by mode and origin, and crude charged by type.",
        "加拿大炼厂原油及等价物月表，ym为YYYYMM，单位立方米。",
    )
    t.src["tables"].extend(previous["tables"])
    return t


def audit():
    can.audit()
    if {v["survey"] for v in can.SOURCES.values()} != {pin[0] for pin in can.PINS.values()}:
        raise ValueError("Unexpected survey")
    if any(len(set(x["rubric"])) != 4 for x in can.ITEMS):
        raise ValueError("Duplicate criterion")
    if any(
        t["id"] not in {x["id"] for x in can.ITEMS if x["sourceId"] == s["sourceId"]}
        for s in can.SOURCES.values()
        for t in s["tables"]
    ):
        raise ValueError("Table to source mismatch")
    # Separate numerical checks from the optional local historical comparison.
    batches = ("science", "frontier", "confirmation", "replication", "fieldstudy", "prospective", "clarity")
    history = sorted(p for b in batches for p in (ROOT / "build" / (b + "-acceptance")).glob("*-manifest.json"))
    if history:
        import sys

        sys.path.insert(0, str(ROOT / "benchmarks/frontier"))
        from check_split import read, verify

        old = [read(p.read_text(encoding="utf-8")) for p in history]
        print("Local split check:", verify(can.ITEMS, old))
        for row in (x for batch in old for x in batch):
            if any(
                cube in row["url"] or cube in row.get("sourceName", "").replace("-", "") for cube in can.PINS
            ):
                raise ValueError("Reused Statistics Canada table")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--offline", action="store_true", help="Use only cached byte-pinned Statistics Canada archives"
    )
    args = parser.parse_args()
    can.RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda cube: can.fetch(cube, args.offline), can.PINS))
    for fn in rail, air, tourism, timber, oilseeds, water, irrigation, refinery:
        fn()
    audit()
    for name, data in (("manifest", can.ITEMS), ("provenance", can.SOURCES)):
        (OUT / (name + ".json")).write_text(
            json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
            encoding="utf-8",
            newline="\n",
        )
    print(
        len(can.ITEMS),
        "tasks,",
        sum(len(t["expected"]) for t in can.ITEMS),
        "metrics,",
        sum(t["rows"] for t in can.ITEMS),
        "rows,",
        len(can.SOURCES),
        "sources",
    )


if __name__ == "__main__":
    main()
