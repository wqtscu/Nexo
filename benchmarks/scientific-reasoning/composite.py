"""Three public blind tasks. Python 3.9+ and SQLite 3.25+ via the standard library.

Run python3 -B composite.py to fetch fixed archives, recreate CSVs and verify answers.
Use --offline to verify the supplied CSVs without downloading anything.
Use --raw DIR to rebuild from 291.zip, 182.zip and 374.zip in that directory.
Only pass the CSV and question to the system under test.

All three data sources are UCI Machine Learning Repository snapshots, CC BY 4.0
https://creativecommons.org/licenses/by/4.0/
q07 Brooks, T., Pope, D. & Marcolini, M. (1989), Airfoil Self-Noise,
https://doi.org/10.24432/C5VW2C. Header added, tabs changed to commas.
q08 Yeh, I. (2007), Concrete Slump Test, https://doi.org/10.24432/C5FG7D.
Columns renamed. Slump and flow omitted, all ingredient quantities retained.
q09 Candanedo, L. (2017), Appliances Energy Prediction,
https://doi.org/10.24432/C5VC8G. Projected onto timestamp and appliance Wh.
All rows are in source order. Leading and trailing field whitespace removed.
Questions, contrasts and criteria were designed after inspecting the datasets.
"""
import argparse
import csv
from collections import defaultdict
from datetime import datetime, timedelta
import hashlib
import io
import json
import math
from pathlib import Path
import sqlite3
import statistics
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2] / 'build' / 'science' / 'second'
DATA = {
    'q07': ('291/airfoil+self+noise', 'airfoil_self_noise.dat',
            '5c7767ba53ad827d3f48ba1eb9434117f4892df8f10bc4c99e118a9e8a7ae07c',
            'hz angle chord speed thickness db', 1503, 'a96fdcdb51aad750772e3eec511cb90f6abf23914fc20f0f7e144799783d94b0'),
    'q08': ('182/concrete+slump+test', 'slump_test.data',
            '68d6a6813261bf8ecf79d8d7cc82b665bd5e9e6800c7705a16e671688c78e491',
            'id cement slag ash water sp coarse fine strength', 103, 'b6550960ab3bfd217cbaa9892bc479751063fd98bcce593b58cc6bdfb86147ca'),
    'q09': ('374/appliances+energy+prediction', 'energydata_complete.csv',
            '2fccf354445d886e7917620b0195db1f3e3e34d5a067a93b844694a4c561255a',
            'stamp wh', 19735, '40541b3230f878852ef27029382b629418b3c847634e611c5e4ab47b0c3f99a2'),
}
TASKS = {
    'q07': (
        '风洞团队断言，从 39.6 提速至 55.5 m/s 后，每种翼型工况的噪声指标都会升高，且结论不受分贝汇总方式影响。'
        '只取这两个 speed，以弦长 chord（米）和攻角 angle（度）的组合为工况。每个工况仅保留两个速度都有的频率 hz，'
        '不要求各工况频带相同，不用 thickness 匹配。每个工况计算两种高减低的差。第一种是 db 算术均值之差，'
        '第二种先在每个速度内求 10×log10(mean(10^(db/10))) 再作差。第二种只作等权谱点指标。'
        '给出工况数 settings、匹配频点对总数 pairs、按工况等权的两种差值均值 direct 和 energy、'
        '第二种差值小于等于零的工况数 exceptions，以及两种差值严格异号的工况数 flips。'
        '检验上述断言，若有异号请点名对应的弦长和攻角。解释两种汇总的物理差异与可比性，提出排查频带影响的方法。',
        [
            '依据平均差和逐工况反例否定全称断言，并正确定位异号工况为弦长 0.1524 米、攻角 0 度。',
            '解释先在线性量上平均会给高声级谱点更大影响，直接平均分贝对应线性量的几何平均，避免把谱点指标当作全频声功率。',
            '指出不同工况的共同频带不同，提出统一频带或带宽加权的敏感性检查，说明何种结果会削弱原结论。'
        ]),
    'q08': (
        '工程师认为，只要水胶比在训练范围内，含矿渣混凝土的强度模型就可以直接用于无矿渣配方。'
        '配料为每立方米千克数，取水胶比 x = water/(cement + slag + ash)，响应为 28 天抗压强度 strength（MPa）。'
        '仅用 slag 大于零的配方拟合带截距的一元普通最小二乘直线，冻结后预测所有 slag 等于零的配方。'
        '给出训练斜率 slope、全部验证配方的均方根误差 rmse 和固定预测训练强度均值的验证均方根误差 baseline。'
        '再给出验证集中 x 严格超出训练最小值至最大值闭区间的数量 outside。仅在区间内的验证配方上，'
        '给出平均偏差 biasIn（预测减实测）及低估至少 5 MPa 的配方数 severe。每配方等权，中间不舍入。'
        '以区间内绝对误差最大的配方 id 和误差量级检验原主张，讨论如何区分组分变化与水胶比作用，提出验证方案。',
        [
            '比较两种全验证误差，同时指出区间内仍系统性偏低，给出 id 49 的低估约 15 MPa 这一反例。',
            '区分水胶比单变量范围重叠和材料组成域变化，不把偏差直接归因于矿渣的独立因果作用。',
            '提出固定水胶比、总胶凝材料量和养护条件等的替代比例对照，说明如何用独立批次和预设误差标准检验迁移能力。'
        ]),
    'q09': (
        '一栋住宅每十分钟记录一次家电耗电量 wh（Wh），stamp 是文件时标。要提前一小时预报各时段，'
        '方法 H 直接预测为目标行前第 6 行的实测值，方法 D 用前第 144 行的实测值。按原始顺序滚动，'
        '允许使用此前已到达的实测值。仅用 2016-04-01 00:00:00 之前的全部记录，'
        '从小到大排序后取第 ceil(0.95×训练行数) 个 wh 为固定阈值 threshold，首项为 1，不插值。'
        '验证目标为 2016-04-01 00:00:00（含）至 2016-05-27 00:00:00（不含）。'
        '在全部验证目标上分别计算均方根误差 hourRMSE、dayRMSE。'
        '定义尖峰起点为目标 wh 达到或超过阈值，且紧邻的此前六行均严格低于阈值。'
        '给出验证期起点数 starts 及两种预测在这些起点达到或超过阈值的次数 hourHits、dayHits。'
        '判断整体误差优势是否足以支持尖峰预警，检查起点定义与预测规则是否存在结构性关系，提出能证伪预警价值的评测。',
        [
            '正确比较全时段 RMSE 与起点命中数，明确均方误差优势不能保证预警优势。',
            '指出起点定义本身强制第 6 个滞后值低于阈值，零命中由逻辑约束导致，不能据此否定所有短时预测方法。',
            '说明只有起点命中数未计误报，提出按预报时点可见信息、固定误报预算或代价，在后续时段滚动比较预警效用的方案。'
        ])
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def generate(key, url, raw):
    slug, member, fingerprint, header, _, _ = DATA[key]
    if raw:
        archive = (raw / (slug.split('/')[0] + '.zip')).read_bytes()
    else:
        with urlopen(url, timeout=60) as response:
            archive = response.read(16_000_001)
    require(sha(archive) == fingerprint, 'Source archive fingerprint mismatch')
    with ZipFile(io.BytesIO(archive)) as z:
        source = z.read(member).decode('ascii')
    rows = csv.reader(io.StringIO(source), delimiter='\t' if key == 'q07' else ',')
    if key != 'q07':
        next(rows)
    out = io.StringIO(newline='')
    writer = csv.writer(out, lineterminator='\n')
    writer.writerow(header.split())
    for r in rows:
        if key == 'q08':
            r = r[:8] + r[-1:]
        elif key == 'q09':
            r = r[:2]
        writer.writerow([x.strip() for x in r])
    return out.getvalue().encode('utf-8')


def sound(data, db):
    # Python aligns frequency dictionaries and averages over matched settings.
    sweeps = defaultdict(dict)
    for f, a, c, v, _, level in data:
        require(f not in sweeps[c,a,v], 'Repeated spectral key')
        sweeps[c,a,v][f] = level
    deltas, powers, reversals = [], [], []
    n = 0
    for c,a,v in sweeps:
        if v != 39.6 or (c,a,55.5) not in sweeps:
            continue
        lo, hi = sweeps[c,a,v], sweeps[c,a,55.5]
        common = sorted(lo.keys() & hi.keys())
        if not common:
            continue
        n += len(common)
        d = statistics.fmean(hi[f]-lo[f] for f in common)
        def level(values):
            return 10*math.log10(statistics.fmean(10**(values[f]/10) for f in common))
        p = level(hi)-level(lo)
        deltas.append(d)
        powers.append(p)
        if d*p < 0:
            reversals.append((c,a))
    require(reversals == [(0.1524,0)], 'Check rubric counterexample')
    result = dict(settings=len(deltas), pairs=n, direct=statistics.fmean(deltas),
                  energy=statistics.fmean(powers), exceptions=sum(p <= 0 for p in powers), flips=len(reversals))
    # Independent self join and log ratio of linear sums.
    db.create_function('lin', 1, lambda x: math.exp(x*math.log(10)/10))
    db.create_function('dbscale', 1, lambda x: 10*math.log(x)/math.log(10))
    check = db.execute("""WITH paired AS (
      SELECT l.chord,l.angle,count(*) n,avg(h.db)-avg(l.db) d,
             dbscale(sum(lin(h.db))/sum(lin(l.db))) p
      FROM observations l JOIN observations h USING(chord,angle,hz)
      WHERE l.speed=39.6 AND h.speed=55.5 GROUP BY l.chord,l.angle)
      SELECT count(*),sum(n),avg(d),avg(p),sum(p<=0),sum(d*p<0) FROM paired""").fetchone()
    return result, check


def concrete(data, db):
    require(len(set(r[0] for r in data)) == len(data), 'Repeated recipe id')
    train, test = [], []
    for i,c,s,a,w,_,_,_,y in data:
        require(s >= 0 and c+s+a > 0, 'Invalid mixture')
        (train if s > 0 else test).append((w/(c+s+a),y,i))
    X,Y,_ = zip(*train)
    mx,my = statistics.fmean(X),statistics.fmean(Y)
    slope = math.fsum((x-mx)*(y-my) for x,y,_ in train)/math.fsum((x-mx)**2 for x in X)
    errors = [(my+slope*(x-mx)-y,i) for x,y,i in test]
    inside = [e for e,row in zip(errors,test) if min(X) <= row[0] <= max(X)]
    worst, key = max(inside,key=lambda e:abs(e[0]))
    require(key == 49 and abs(worst+15)<0.001, 'Check rubric error')
    result = dict(slope=slope, rmse=math.sqrt(statistics.fmean(e*e for e,_ in errors)),
                  baseline=math.sqrt(statistics.fmean((y-my)**2 for _,y,_ in test)),
                  outside=len(test)-len(inside), biasIn=statistics.fmean(e for e,_ in inside),
                  severe=sum(e <= -5 for e,_ in inside))
    # Independent uncentered normal equations, validation domain mask and residuals.
    check = db.execute("""WITH allx AS (
        SELECT water*1.0/(cement+slag+ash) x, strength y, slag FROM observations),
        fit AS (SELECT (count(*)*sum(x*y)-sum(x)*sum(y))/(count(*)*sum(x*x)-sum(x)*sum(x)) m,
               avg(x) u, avg(y) v, min(x) lo, max(x) hi FROM allx WHERE slag>0),
        scores AS (SELECT m,x BETWEEN lo AND hi inrange, m*x+(v-m*u)-y e, v-y b FROM allx,fit WHERE slag=0)
        SELECT max(m), sqroot(avg(e*e)), sqroot(avg(b*b)), sum(NOT inrange),
               avg(CASE WHEN inrange THEN e END),sum(inrange AND e<=-5) FROM scores""").fetchone()
    return result, check


def electricity(data, db):
    times = [datetime.fromisoformat(t) for t,_ in data]
    require(all(b-a == timedelta(minutes=10) for a,b in zip(times,times[1:])), 'Unexpected gap')
    values = [int(v) for _,v in data]
    start = times.index(datetime(2016,4,1))
    end = times.index(datetime(2016,5,27))
    threshold = sorted(values[:start])[(95*start+99)//100-1]
    starts = [i for i in range(start,end) if values[i]>=threshold>max(values[i-6:i])]
    def rmse(k):
        return math.sqrt(statistics.fmean((values[i]-values[i-k])**2 for i in range(start,end)))
    result = dict(threshold=threshold, hourRMSE=rmse(6), dayRMSE=rmse(144), starts=len(starts),
                  hourHits=sum(values[i-6] >= threshold for i in starts),
                  dayHits=sum(values[i-144] >= threshold for i in starts))
    # Independent empirical CDF, time offsets and trailing window.
    check = db.execute("""WITH ranks AS (
         SELECT wh,cume_dist() OVER (ORDER BY wh) rank FROM observations WHERE stamp<'2016-04-01'),
       threshold AS (SELECT min(wh) q FROM ranks WHERE rank>=0.95),
       lagged AS (SELECT stamp,wh,max(wh) OVER (ORDER BY stamp ROWS BETWEEN 6 PRECEDING AND 1 PRECEDING) prior
                  FROM observations),
       scores AS (SELECT q, t.wh actual,h.wh hour,d.wh day, t.wh>=q AND t.prior<q onset
         FROM lagged t JOIN observations h ON h.stamp=datetime(t.stamp,'-1 hour')
         JOIN observations d ON d.stamp=datetime(t.stamp,'-1 day') CROSS JOIN threshold
         WHERE t.stamp>='2016-04-01' AND t.stamp<'2016-05-27')
       SELECT max(q),sqroot(avg((actual-hour)*(actual-hour))),sqroot(avg((actual-day)*(actual-day))),
         sum(onset),sum(onset AND hour>=q),sum(onset AND day>=q) FROM scores""").fetchone()
    return result, check


def verify(key, blob):
    _,_,_,header,n,digest = DATA[key]
    require(len(blob) < 15_000_000 and sha(blob)==digest, 'CSV fingerprint mismatch: '+key)
    rows = csv.reader(io.StringIO(blob.decode('utf-8')))
    require(next(rows) == header.split(), 'Column mismatch')
    data = [(r[0],int(r[1])) if key == 'q09' else tuple(map(float,r)) for r in rows]
    require(len(data)==n and all(len(r)==len(header.split()) for r in data), 'Bad table shape')
    db = sqlite3.connect(':memory:')
    try:
        db.create_function('sqroot',1,math.sqrt)
        db.execute('CREATE TABLE observations ('+', '.join(header.split())+')')
        db.executemany('INSERT INTO observations VALUES ('+','.join('?'*len(data[0]))+')',data)
        expected, check = {'q07':sound,'q08':concrete,'q09':electricity}[key](data,db)
    finally:
        db.close()
    require(len(expected)==len(check)==6,'Missing answer')
    for (name,value), independent in zip(expected.items(),check):
        require(independent is not None and math.isfinite(value) and
                abs(value-independent)<=(0 if type(value) is int else 1e-7),key+' '+name+' verification failed')
    return expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--offline',action='store_true')
    source.add_argument('--raw',type=Path)
    args = parser.parse_args()
    ROOT.mkdir(parents=True, exist_ok=True)
    tasks, tables = [], {}
    for key,(slug,_,_,_,count,_) in DATA.items():
        url = 'https://archive.ics.uci.edu/static/public/'+slug+'.zip'
        path = ROOT/(key+'.csv')
        blob = path.read_bytes() if args.offline else generate(key,url,args.raw)
        expected = verify(key,blob)
        tables[path] = blob
        body,rubric = TASKS[key]
        q = ('对附件整表计算，不抽样。' + body +
             '只返回一个 JSON 对象，数值键为 ' + '、'.join(expected) +
             '，再加一个字符串键 diagnosis，用简短中文说明判断、依据与下一步。'
             '计数用整数，其他数值至少保留六位小数或给出原值。不要输出其他键、代码块或对象外的内容。')
        tasks.append(dict(id=key,split='science',csv=path.name,question=q,expected=expected,
                          tolerance={k:0 if type(v) is int else 0.0001 for k,v in expected.items()},
                          url=url,rows=count,bytes=len(blob),sha256=sha(blob),questionSha256=sha(q.encode()),rubric=rubric))
    manifest = json.dumps(tasks,ensure_ascii=False,indent=2,allow_nan=False)+'\n'
    if args.offline:
        require(json.loads((ROOT/'manifest.json').read_text(encoding='utf-8'))==tasks, 'Manifest mismatch')
    else:
        for path,blob in tables.items():
            path.write_bytes(blob)
        (ROOT/'manifest.json').write_bytes(manifest.encode())
    print('Verified',len(tasks),'tasks,',sum(row['rows'] for row in tasks),'rows.')


if __name__ == '__main__':
    main()
