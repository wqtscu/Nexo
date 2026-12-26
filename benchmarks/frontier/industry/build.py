"""Replay 35 independent industrial decisions on pinned measurements, using Python and SQLite."""
import argparse
from collections import Counter, defaultdict
import csv
from datetime import datetime
from hashlib import sha256
import io
import json
from math import ceil, fsum, isclose, isfinite, sqrt
from pathlib import Path
import shutil
import sqlite3
from statistics import fmean, median, stdev, variance
import subprocess
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT/'build/frontier/industry'
RAW = OUT/'raw'
UCI = 'https://archive.ics.uci.edu/static/public/'
NIST = 'https://www.itl.nist.gov/div898/handbook/datasets/'
SOURCES = {
    # filename, dataset, attribution, UCI DOI or handbook file, archive bytes, SHA-256
    '179': ('179.zip', 'SECOM', 'M. McCann, A. Johnston', 'C54305', 1964989,
            'eea568baf3c2229096d7d294cf0b096b5502bd96d92c0b80a65b84714059be8e'),
    '447': ('447.zip', 'Condition monitoring of hydraulic systems', 'N. Helwig, E. Pignanelli, A. Schütze', 'C5CW21',
            76601704, '24128aad2ee45eea7e6b63ebbd9992cdf25d0483a2cebefbfc13bc69079af1f2'),
    '791': ('791.zip', 'MetroPT-3 Dataset', 'N. Davari, B. Veloso, R. Ribeiro, J. Gama', 'C5VW3R',
            218381995, 'aab991a970e58210de853bb8078ce0e63abb4d9412fdc5c79792dae3d8e1721a'),
    '597': ('597.zip', 'Productivity Prediction of Garment Employees', 'UCI Machine Learning Repository', 'C51S6D',
            95095, '446026846b37d73800d1fd01b852ceaf95f086f15a626802d784154f63885bc2'),
    '138': ('138.zip', 'Robot Execution Failures', 'L. Seabra Lopes, L. Camarinha-Matos', 'C5M89N',
            59365, 'cdfbe0b260f4a21c5249fe0da4b1baf4041959663a9182253885ee1f41a4568e'),
    '194': ('194.zip', 'Wall-Following Robot Navigation Data', 'A. Freire, M. Veloso, G. Barreto', 'C57C8W',
            954168, '7c1a3838be678585570fa7fa675217ee626b3aa277bb187dde627418b5e95ed2'),
    '42': ('42.zip', 'Glass Identification', 'B. German', 'C5WW2P',
           6380, '499c07a17115bf63100bb19cc1fdefad7f464bf5dc2b168930fa2071fd6b6e65'),
    'JAHANMI2': ('JAHANMI2.DAT', 'Ceramic strength', 'S. Jahanmir, NIST', '', 33593,
                 '8a3a15006e83a7e13023bf5c1ef1304326c0bc81bac601c73cd6e1eb858e9875'),
    'LITHOGRA': ('LITHOGRA.DAT', 'Lithography process', 'J. Prins, SEMATECH', '', 25353,
                 '777cd68453b8ff18b89d02f312259cdfdbd7980215b75687b156d248d7d0f1fc'),
    'MPC61': ('MPC61.DAT', 'Resistivity gauge study', 'C. Croakin, NIST', '', 22807,
              '2ab7c750254435982b166a7005c767d1c509ae7e220221302e3b82f5c0d40bb9'),
    'FURNACE': ('FURNACE.DAT', 'Oxide film thickness', 'B. Hembree, AMD', '', 6019,
                'e2725a7b153956077258a1af3c192f3bddf9322cac8ff10be6b1a6e17efe34cd'),
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    h = sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024*1024), b''):
            h.update(block)
    return h.hexdigest()


def prepare(uid, offline):
    file, name, attribution, doi, size, expected = SOURCES[uid]
    path = RAW/file
    if doi:
        slug = name.lower().replace('-', '+').replace(' ', '+')
        url = f'{UCI}{uid}/{slug}.zip'
        license_name = 'CC BY 4.0'
        terms = 'https://creativecommons.org/licenses/by/4.0/'
        page = 'https://doi.org/10.24432/'+doi
    else:
        url = NIST+file
        license_name = 'NIST public information, subject to individual notices'
        terms = 'https://www.nist.gov/copyrights-disclaimers'
        page = NIST[:-1]+'.htm'
    if not offline and not path.exists():
        with tempfile.TemporaryDirectory(dir=RAW) as temp:
            tmp = Path(temp)/file
            if shutil.which('curl'):
                subprocess.run(['curl','--disable','--proto','=https','--fail','--location','--silent',
                                '--show-error','--retry','3','--retry-all-errors','--max-time','240',
                                '--max-filesize',str(size),'--output',str(tmp),url],check=True)
            else:
                with urllib.request.urlopen(url,timeout=240) as src, tmp.open('wb') as f:
                    while True:
                        block = src.read(1024*1024)
                        if not block:
                            break
                        f.write(block)
                        require(f.tell()<=size, f'Oversized {file}')
            require(digest(tmp)==expected, f'Snapshot changed for {file}')
            tmp.replace(path)
    require(path.is_file() and path.stat().st_size==size and digest(path)==expected, f'Missing or changed {file}')
    return dict(sourceId=('uci-' if doi else 'nist-')+uid.lower(), sourceName=name, url=url,
                author=attribution, sourcePage=page, license=license_name, licenseUrl=terms,
                archive=file, bytes=size, sha256=expected)


def cast(x):
    if not x:
        return None
    try:
        return int(x)
    except ValueError:
        try:
            return float(x)
        except ValueError:
            return x


def group(rows, key):
    d = defaultdict(list)
    for r in rows:
        d[key(r)].append(r)
    return d


def rms(v):
    return sqrt(fmean(x*x for x in v))


def quantile(v, p):
    return sorted(v)[ceil(len(v)*p)-1]


def fit(x,y):
    xm,ym = fmean(x),fmean(y)
    b = fsum((i-xm)*(j-ym) for i,j in zip(x,y))/fsum((i-xm)**2 for i in x)
    return ym-b*xm,b


class Corpus:
    def __init__(self, sources):
        self.sources = sources
        self.tasks = []
        self.history = []

    def table(self, uid, members, rule, fields, records):
        """Write the projection first. Return parsed rows for the direct implementation."""
        self.src = self.sources[uid]
        self.ident = f'i{len(self.tasks)+1:02d}'
        self.path = OUT/(self.ident+'.csv')
        self.fields = fields.split()
        require(len(set(self.fields))==len(self.fields) and all(x.isascii() and x.isalpha() for x in self.fields),
                self.ident+' invalid column labels')
        self.notes = dict(members=members.split(), projection=rule, columns=self.fields)
        with self.path.open('w',encoding='utf-8',newline='') as f:
            writer = csv.writer(f,lineterminator='\n')
            writer.writerow(self.fields)
            for r in records:
                require(len(r)==len(self.fields),self.ident+' width')
                writer.writerow(r)
        require(self.path.stat().st_size<12*1024**2,self.ident+' bytes')
        with self.path.open(encoding='utf-8',newline='') as f:
            require(csv.Sniffer().has_header(f.read(8192)),self.ident+' ambiguous header')
            f.seek(0)
            rows = csv.reader(f)
            next(rows)
            data = [tuple(map(cast,r)) for r in rows]
        self.n = len(data)
        require(0 < self.n <= 600000,self.ident+' rows')
        return data

    def add(self, expected, sql, question, *rubric):
        """Reopen CSV independently, check every Python result with a separate SQL query."""
        label = self.ident
        require(4<=len(expected)<=7 and len(set(rubric))==4,label+' dimensions')
        db = sqlite3.connect(':memory:')
        db.create_function('sqrt',1,sqrt)
        db.create_function('ceil',1,ceil)
        db.execute('pragma temp_store=memory')
        try:
            with self.path.open(encoding='utf-8',newline='') as f:
                rows = csv.reader(f)
                names = next(rows)
                db.execute('create table t ('+','.join(f'"{n}" numeric' for n in names)+')')
                db.executemany('insert into t values ('+','.join('?'*len(names))+')',
                               ([x if x else None for x in r] for r in rows))
            check = db.execute(sql).fetchall()
        finally:
            db.close()
        require(len(check)==1 and len(check[0])==len(expected), label+' SQL shape')
        for (k,v),a in zip(expected.items(),check[0]):
            require(a is not None and isfinite(v) and (v==a if type(v) is int else isclose(v,a,abs_tol=1e-7,rel_tol=1e-10)),
                    f'{label} {k}: direct {v}, SQL {a}')
        q = ('对附件整表计算，不抽样。'+question+'只返回一个 JSON 对象，数值键为 '+'、'.join(expected)+
             '，另给字符串键 diagnosis，用中文说明判断、证据、局限和验证方案。计数用整数，其余数值至少保留六位小数或给出原值。')
        require(len(q)<1500,label+' question length')
        h = digest(self.path)
        self.tasks.append(dict(id=label,domain='industry',sourceId=self.src['sourceId'],sourceName=self.src['sourceName'],
                               url=self.src['url'],csv=self.path.name,rows=self.n,sha256=h,question=q,
                               questionSha256=sha256(q.encode()).hexdigest(),expected=expected,
                               tolerance={k:0 if type(v) is int else 0.00001 for k,v in expected.items()},rubric=rubric))
        self.history.append(dict(id=label,source=self.src,**self.notes,rows=self.n,bytes=self.path.stat().st_size,sha256=h))
        print('Verified',label,self.n,flush=True)

    def save(self):
        counts = Counter(t['sourceId'] for t in self.tasks)
        require(len(self.tasks)==35 and len(counts)==11 and max(counts.values())<=5,'incomplete corpus')
        require(len(set(t['questionSha256'] for t in self.tasks))==35,'repeated question')
        require(len(set(t['sha256'] for t in self.tasks))==35,'repeated projection')
        for name, obj in [('provenance', self.history), ('manifest', self.tasks)]:
            temp = OUT/(name+'.tmp')
            temp.write_text(json.dumps(obj,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8')
            temp.replace(OUT/(name+'.json'))
        print(len(counts),'sources',sum(t['rows'] for t in self.tasks),'rows',sum(len(t['expected']) for t in self.tasks),'scalars')


def secom(c):
    with zipfile.ZipFile(RAW/'179.zip') as z:
        signals = z.read('secom.data').decode().splitlines()
        labels = z.read('secom_labels.data').decode().splitlines()
    require(len(signals)==len(labels)==1567,'SECOM records')
    base = []
    for j,(line,label) in enumerate(zip(signals,labels),1):
        v = line.split()
        code, stamp = label.split(' ',1)
        date = datetime.strptime(stamp.strip('"'),'%d/%m/%Y %H:%M:%S')
        require(len(v)==590 and code in ('1','-1'),'SECOM encoding')
        base.append((j,date.month*100+date.day,int(code=='1'),[None if x=='NaN' else x for x in v]))
    def table(fields, data):
        return c.table('179','secom.data secom_labels.data','Join by original row. One-based signal IDs. NaN to blank, failure to 1, 2008 dates to MMDD.',fields,data)

    r = table('sample day fail signal',((j,d,y,v[59]) for j,d,y,v in base))
    def cost(rows,k):
        flags = [(x is None or x>=k,y) for _,_,y,x in rows]
        miss = sum(not f and y for f,y in flags)
        return sum(f for f,_ in flags)+12*miss,miss
    train = [row for row in r if row[1]<901]
    test = [row for row in r if row[1]>=901]
    loss,k = min((cost(train,k)[0],k) for k in (2,4,8,16,32))
    v,m = cost(test,k)
    c.add(dict(cut=k,trainCost=loss,testCost=v,missed=m,reviewed=v-12*m,skipCost=12*sum(a[2] for a in test)),
          '''with ks(k) as(values(2),(4),(8),(16),(32)), x as
          (select k,day,fail,signal is null or signal>=k flag from ks cross join t),
          best as (select k,sum(case when flag then 1 else 12*fail end) cost from x where day<901
          group by k order by cost,k limit 1)
          select k,cost,sum(flag+12*fail*(1-flag)),sum(fail*(1-flag)),sum(flag),sum(12*fail)
          from x join best using(k) where day>=901 group by k,cost''',
          '芯片线每行一件，day 为同年 MMDD，fail=1 表示终检失败。信号 signal 为匿名原始单位。空白或信号不小于门槛均复检。每复检一件成本1，未复检的失败件另损失12。只用9月前记录在 2、4、8、16、32 中选总成本最低门槛 cut，同分取较小值，给训练成本 trainCost。冻结后在9月起计算成本 testCost、漏检件数 missed、复检数 reviewed 与全部跳过的成本 skipCost。若需降本且复检不超过验证件数的25%，是否达标？说明代价比与时间迁移的风险，设计上线前检验。',
          '用验证成本和复检占比同时判定双门槛。','解释漏检代价增大会提高复检价值。','指出后期失效率或信号漂移会改变门槛表现。','提出保持门槛冻结，在新时段盲测且复核跳过件。')

    r = table('sample month missing fail',((j,d//100,int(v[72] is None),y) for j,d,y,v in base))
    def gap(rows):
        return fmean(f for _,_,m,f in rows if m)-fmean(f for _,_,m,f in rows if not m)
    months = group(r,lambda a:a[1])
    gaps = [gap(rows) for rows in months.values()]
    c.add(dict(raw=gap(r),equal=fmean(gaps),standard=sum(len(rs)*gap(rs) for rs in months.values())/len(r),
               negative=sum(g<0 for g in gaps),worst=min(gaps),best=max(gaps)),
          '''with monthly as (select month,count(*) n,avg(case when missing then fail end)-
          avg(case when not missing then fail end) d from t group by month)
          select (select avg(fail) from t where missing)-(select avg(fail) from t where not missing),
          avg(d),sum(n*d)/sum(n),sum(d<0),min(d),max(d) from monthly''',
          '芯片厂拟将某测点缺测当作稳定的低风险标记。每行一件，missing=1 表示该测点缺测，fail=1 表示终检失败，month 为月号。算缺测组减完整组的失败比例差 raw，各月分别算同向差，求月差等权均值 equal、按各月全体件数加权均值 standard、严格为负的月份数 negative、最小月差 worst 和最大月差 best。均用比例而非百分数。各月是否一律较低？解释为何月份构成会影响差值、缺测是否能保护产品，以及如何查证缺测机制。',
          '依据月差极值或负月数判断是否一律为负。','说明原始两组月份权重可能不同，标准化使用共同权重。','不能把选择性缺测解释为保护作用。','建议查传感器日志或随机补测，与批次或终检结果对照。')

    r = table('sample day fail',((j,d,y) for j,d,y,v in base))
    days = group(r,lambda a:a[1])
    n,p,m = len(r),fmean(a[2] for a in r),len(days)
    naive = sqrt(p*(1-p)/n)
    cluster = sqrt(m/(m-1)*sum((sum(z[2] for z in v)-p*len(v))**2 for v in days.values()))/n
    c.add(dict(days=m,rate=p,independent=naive,cluster=cluster,inflation=cluster/naive,upper=p+1.96*cluster),
          '''with stats as(select count(*) n,avg(fail) p from t),
          d as(select sum(fail) s,count(*) k from t group by day),
          u as(select count(*) m,p,sqrt(p*(1-p)/n) a,sqrt(1.0*count(*)/(count(*)-1)*
          sum((s-k*p)*(s-k*p)))/n b from d cross join stats)
          select m,p,a,b,b/a,p+1.96*b from u''',
          '同年芯片终检每行一件，fail 为0或1失败标记，day 为 MMDD。整表件数 N，不同日期数 days=D，按件失败率 rate=p。求假设各件独立的标准误 independent=√[p(1−p)/N]。允许同日相关，每日失败数 f 和件数 n，求 cluster=√[D/(D−1)×Σ日(f−np)²]/N、比值 inflation=cluster/independent 和近似上端 upper=p+1.96×cluster。工艺审查要求 upper 不超过0.08，是否通过？解释差异、独立日期假设及复核方法。',
          '据 upper 与0.08判定。','用标准误比值解释同日相关对精度的影响。','指出连续日期可能因批次或设备而相关。','提出按周或相邻日期整块重抽并比较结论。')

    r = table('sample signal fail',((j,v[4],y) for j,d,y,v in base))
    vals = [x for j,x,y in r if x is not None]
    center = median(vals)
    mad = median(abs(x-center) for x in vals)
    unusual = [(x,y) for j,x,y in r if x is not None and abs(x-center)>6*mad]
    c.add(dict(center=center,mad=mad,flags=len(unusual),failed=sum(y for x,y in unusual),
               raw=fmean(vals),retained=fmean(x for x in vals if abs(x-center)<=6*mad)),
          '''with a as(select *,row_number() over(order by signal) i,count(*) over() n from t where signal is not null),
          b as(select avg(signal) c from a where 2*i between n and n+2),
          d as(select *,abs(signal-c) v,row_number() over(order by abs(signal-c)) j from a cross join b),
          m as(select avg(v) s from d where 2*j between n and n+2)
          select c,s,sum(v>6*s),sum((v>6*s)*fail),avg(signal),avg(case when v<=6*s then signal end) from d cross join m''',
          '测点审计每行一件。signal 为匿名仪器原始单位，fail=1 表示终检失败。排除空白，以中位数 center 为中心，绝对离差的中位数为 mad，不乘修正系数，偶数时中间两项取平均。严格超出中心±6mad 的件数为 flags，其中失败数为 failed。求全部有效信号均值 raw 和其余件均值 retained。若删点后均值相对原均值改变量绝对值超过10%就要暂停自动清洗，是否触发？解释重尾、删点风险和核查办法。',
          '用相对变化绝对值与10%比较。','说明少数极大值对均值和中位数的影响不同。','指出阈外不必然是测量错误，结合失败件讨论选择风险。','提出检查仪器量程或单位并对极端件独立复测。')


def hydraulics(c):
    with zipfile.ZipFile(RAW/'447.zip') as z:
        profile = [tuple(map(int,line.split())) for line in z.read('profile.txt').splitlines()]
        require(len(profile)==2205,'cycles')
        def sensor(key, width=60):
            v = [list(map(float,line.split())) for line in z.read(key+'.txt').splitlines()]
            require(len(v)==len(profile) and all(len(row)==width for row in v),key)
            return v
        ts,vs,flow,ce,t2 = sensor('TS1'),sensor('VS1'),sensor('FS1',600),sensor('CE'),sensor('TS2')

    r = c.table('447','TS1.txt profile.txt','All 60 TS1 values per cycle. Flag 1 means potentially unsettled.',
                'cycle unsettled second temp',((i,p[-1],s,x) for i,(p,v) in enumerate(zip(profile,ts),1) for s,x in enumerate(v)))
    cycles = group(r,lambda a:a[0])
    shifts = [(v[0][1],round(fmean(a[3] for a in v[-10:])-fmean(a[3] for a in v[:10]),5)) for v in cycles.values()]
    def run_mean(g):
        return fmean(v for k,v in shifts if k==g)
    pos = [(k,v) for k,v in shifts if v>0.4]
    c.add(dict(stable=run_mean(0),unsettled=run_mean(1),flags=len(pos),trueFlags=sum(k for k,v in pos),
               missed=sum(k for k,v in shifts if v<=0.4),precision=fmean(k for k,v in pos)),
          '''with a as (select cycle,unsettled k,round(avg(case when second>=50 then temp end)-
          avg(case when second<10 then temp end),5) d from t group by cycle,unsettled)
          select avg(case when k=0 then d end),avg(case when k=1 then d end),sum(d>0.4),sum(k and d>0.4),
          sum(k and d<=0.4),avg(case when d>0.4 then k end) from a''',
          '液压试验台每周期60秒，second 从0计，温度 temp 单位℃，unsettled=1 为台架标注可能未稳态。每周期末10秒均温减首10秒均温，先四舍五入到小数点后五位。求两类的周期温差均值 stable（0类）、unsettled（1类）。温差严格大于0.4的周期数 flags、其中1类数 trueFlags、未入选的1类数 missed 和阳性预测值 precision。若精度至少0.7且召回率至少0.5才能代替原标记，是否可行？分析热惯性、观测单位并设计检验。',
          '同时检验精度和召回门槛。','能说明温度响应滞后或其他部件变化使温差代理有限。','按周期判断，不能把秒级采样视为独立试验。','提出独立启停批次复测并配合外部稳态参照。')

    v = c.table('447','VS1.txt profile.txt','One arithmetic mean of 60 VS1 values per cycle, six decimal places.',
                'cycle cooler valve leak pressure unsettled vibration',
                ((i,*p,round(fmean(x),6)) for i,(p,x) in enumerate(zip(profile,vs),1)))
    selected = [z for z in v if not z[5] and z[3]!=1]
    buckets = group(selected,lambda z:(z[1],z[2],z[4]))
    def gap(g):
        return fmean(z[6] for z in g if z[3]==2)-fmean(z[6] for z in g if z[3]==0)
    diffs = [gap(g) for g in buckets.values() if len(set(z[3] for z in g))==2]
    c.add(dict(raw=gap(selected),common=len(diffs),adjusted=fmean(diffs),opposite=sum(x<0 for x in diffs),
               low=min(diffs),high=max(diffs)),
          '''with s as(select * from t where unsettled=0 and leak in(0,2)),d as
          (select avg(case when leak=2 then vibration end)-avg(case when leak=0 then vibration end) diff
          from s group by cooler,valve,pressure)
          select (select avg(vibration) from s where leak=2)-(select avg(vibration) from s where leak=0),
          count(diff),avg(diff),sum(diff<0),min(diff),max(diff) from d''',
          '每个液压周期的 vibration 是振动均值（mm/s）。只用 unsettled=0 且泵泄漏等级 leak 为0或2的周期。算重度2减无泄漏0的振动均值差 raw。按冷却器和阀状态码 cooler、valve 及蓄能器压力 pressure（bar）三列交叉，只对两组都有的层算同向差。求共同层数 common、层差等权均值 adjusted、严格为负的层数 opposite、最小与最大层差 low、high。能否认定重度泄漏在全部共同工况都增振？解释混杂、遗漏工况和补充试验。',
          '由最小层差判断是否所有共同工况均严格增振。','说明其他组件状态会影响振动，区分总体与分层差。','不外推至未稳态、轻度或无共同支持的工况。','在相同组件设置下重复切换泄漏等级并独立复测。')

    r = c.table('447','FS1.txt','Complete first 360 cycles, 10 Hz, positions numbered 0 to 599.',
                'cycle tick flow',((i,j,x) for i,row in enumerate(flow[:360],1) for j,x in enumerate(row)))
    errors = []
    for v in group(r,lambda z:z[0]).values():
        xs = [row[2] for row in v]
        errors.append((fmean(xs),fmean(xs[::10])-fmean(xs),fmean(xs[9::10])-fmean(xs)))
    c.add(dict(volume=fmean(x for x,a,b in errors),biasFirst=fmean(a for x,a,b in errors),biasLast=fmean(b for x,a,b in errors),
               maeFirst=fmean(abs(a) for x,a,b in errors),maeLast=fmean(abs(b) for x,a,b in errors),
               maxError=max(abs(a) for x,a,b in errors)),
          '''with d as (select cycle,sum(flow)/600.0 v,sum(case when tick%10=0 then flow else 0 end)/60.0 a,
          sum(case when tick%10=9 then flow else 0 end)/60.0 b from t group by cycle)
          select avg(v),avg(a-v),avg(b-v),avg(abs(a-v)),avg(abs(b-v)),max(abs(a-v)) from d''',
          '流量 flow 为升/分，每周期60秒，tick 从0计，每秒10点。用矩形法得每周期体积（升）=600个读数之和除600。降到1Hz，分别只取 tick 除10余0或余9的每秒读数，各自之和除60估体积。求原体积跨周期平均 volume，两种相位相对原值的平均有符号误差 biasFirst、biasLast 和平均绝对误差 maeFirst、maeLast，以及余0方案最大绝对误差 maxError。若仅考虑两相位中 MAE 较低者且要求 MAE≤0.05升，是否值得试行？解释相位、外推及复核。',
          '比较两种 MAE 并检验0.05升门槛。','指出固定相位采样可能错过周期内流量变化。','说明同一台架前段周期不能代表所有工况。','建议在独立工况遍历十种相位或与窗内均值比较。')

    r = c.table('447','TS1.txt CE.txt profile.txt','Cycle means of temperature and virtual cooling efficiency, rounded to six decimals.',
                'cycle state temp efficiency',((i,p[0],round(fmean(a),6),round(fmean(b),6))
                for i,(p,a,b) in enumerate(zip(profile,ts,ce),1)))
    tr = [(x,y) for _,s,x,y in r if s!=20]
    te = [(x,y) for _,s,x,y in r if s==20]
    x,y = zip(*tr)
    a,b = fit(x,y)
    e = [a+b*u-v for u,v in te]
    lo,hi = min(x),max(x)
    c.add(dict(slope=b,bias=fmean(e),rmse=rms(e),baseline=rms(fmean(y)-v for u,v in te),
               outside=sum(not lo<=u<=hi for u,v in te)),
          '''with p as(select avg(temp) x,avg(efficiency) y,(avg(temp*efficiency)-avg(temp)*avg(efficiency))/
          (avg(temp*temp)-avg(temp)*avg(temp)) b,min(temp) lo,max(temp) hi from t where state!=20),
          e as(select b,b*(temp-x)+y-efficiency d,y-efficiency z,temp not between lo and hi outlier from t,p where state=20)
          select b,avg(d),sqrt(avg(d*d)),sqrt(avg(z*z)),sum(outlier) from e''',
          '冷却器 state 只有3、20、100三种状态码。每周期 temp 为平均温度（℃），efficiency 是虚拟传感器给出的平均效率（%）。只用两端状态3和100，以 temp 拟合带截距一元最小二乘直线预测 efficiency。对状态20全部周期验证，求训练斜率 slope、平均偏差 bias（预测减观测，百分点）、RMSE rmse、恒用训练效率均值的验证 RMSE baseline 和温度在训练闭区间外的验证数 outside。若须优于基线且偏差绝对值≤2个百分点，是否足以试用？解释插值与状态迁移、虚拟参照风险和复核。',
          '比较两项误差并检验偏差门槛。','结合 outside 区分温度插值与新状态迁移。','指出虚拟传感器可能复用输入，非独立真值。','建议以独立校准参照检测多个中间工况。')

    r = c.table('447','TS2.txt profile.txt','TS2 for all settled cycles, with original cycle index and cooler state.',
                'cycle state second temp',((i,p[0],j,x) for i,(p,row) in enumerate(zip(profile,t2),1) if not p[4] for j,x in enumerate(row)))
    blocks = [[a[3] for a in g] for g in group(r,lambda z:z[0]).values()]
    between = 60*variance(fmean(g) for g in blocks)
    within = fmean(variance(g) for g in blocks)
    rho = (between-within)/(between+59*within)
    c.add(dict(cycles=len(blocks),between=between,within=within,rho=rho,design=1+59*rho,effective=len(r)/(1+59*rho)),
          '''with a as(select cycle,avg(temp) x,sum(temp*temp)-sum(temp)*avg(temp) e from t group by cycle),
          b as(select count(*) n,60*(sum(x*x)-sum(x)*avg(x))/(count(*)-1) b,avg(e)/59 w from a),
          d as(select *,(b-w)/(b+59*w) p from b) select n,b,w,p,1+59*p,60*n/(1+59*p) from d''',
          '液压台架稳态周期 cycle 各有60个温度 temp（℃），state 为冷却器状态码。估算把所有秒当独立样本的代价。求周期数 cycles，周期均温的样本方差乘60为 between，各周期内样本方差的均值为 within，样本方差均用 n−1。设 rho=(between−within)/(between+59×within)，设计效应 design=1+59rho，近似有效量 effective=总行数/design。相对独立行假设，有效量是否至少减半？解释共享状态为何影响 rho、近似公式依赖及复核。',
          '比较有效量与原行数一半。','指出共同冷却器状态会放大周期间差异。','说明近似依赖周期相互独立或组内相关同质。','按状态分层重估或对连续周期分块复核。')


def compressor(c):
    def months():
        with zipfile.ZipFile(RAW/'791.zip') as z, z.open('MetroPT3(AirCompressor).csv') as f:
            reader = csv.reader(io.TextIOWrapper(f,encoding='utf-8'))
            require(next(reader)[6:9]==['Reservoirs','Oil_temperature','Motor_current'],'compressor columns')
            month, data = 0,[]
            for row in reader:
                m = int(row[1][5:7])
                if m not in (2,4,6,8):
                    continue
                if m!=month:
                    if data:
                        yield month,data
                    month, data = m,[]
                    origin = datetime(2020,m,1)
                elapsed = int((datetime.fromisoformat(row[1])-origin).total_seconds())
                require(not data or elapsed>data[-1][0],'timestamps')
                data.append((elapsed, round(float(row[8])*10000),round(float(row[3])*1000),
                             round(float(row[6])*1000),round(float(row[7])*1000)))
            yield month,data
    it = months()

    def table(month,n,fields,cols):
        m,data = next(it)
        require(m==month and len(data)==n,'compressor month')
        return c.table('791','MetroPT3(AirCompressor).csv',
                       f'All records for 2020-{m:02}. Elapsed seconds since month start. Round to 0.1 mA, mbar and millidegrees C.',
                       fields,(tuple(row[j] for j in cols) for row in data))

    r = table(2,214850,'elapsed current',(0,1))
    gaps = [(b-a,i) for (a,i),(b,_) in zip(r,r[1:])]
    covered = sum(dt for dt,i in gaps if dt<=30)
    high = sum(dt for dt,i in gaps if dt<=30 and i>=50000)
    span = r[-1][0]-r[0][0]
    c.add(dict(sample=fmean(i>=50000 for t,i in r),covered=covered,longGaps=sum(dt>30 for dt,i in gaps),
               duty=high/covered,lower=high/span,upper=(high+span-covered)/span),
          '''with p as (select current>=50000 f,lead(elapsed) over(order by elapsed)-elapsed dt from t),
          s as (select avg(f) a,sum(dt) n,sum(dt>30) g,sum(case when dt<=30 then dt end) k,
          sum(case when dt<=30 then dt*f end) h from p)
          select a,k,g,1.0*h/k,1.0*h/n,1.0-(k-h)*1.0/n from s''',
          '空压机2月遥测 elapsed 为月内经过秒，current 单位0.1mA。定义读数≥50000为高电流，求全行比例 sample。按时间相邻两行间隔≤30秒才用左端状态代表该段。求可用总秒数 covered、其内高电流时长占比 duty 和大于30秒的间隔数 longGaps。以首末时间差为分母，把长缺口全算低或全算高，求全时段占比 lower、upper。能否保证高电流占比低于10%？说明按行权重和保持假设，并设计补测。',
          '依据上下界判断能否保证低于10%。','区分不等间隔下的时长与样本占比。','指出短间隔左端保持也可能漏掉状态变换。','建议用连续独立记录或更高频采样验证缺口和转换。')

    r = table(4,198734,'elapsed panel tank',(0,2,3))
    diffs = [x-y for t,x,y in r]
    bias,s = fmean(diffs),stdev(diffs)
    by = group(r,lambda z:z[0]//86400)
    c.add(dict(bias=bias,sd=s,lower=bias-1.96*s,upper=bias+1.96*s,
               beyond=sum(abs(d)>20 for d in diffs),worstDay=max(abs(fmean(x-y for t,x,y in v)) for v in by.values())),
          '''with d as(select panel-tank v,cast(elapsed/86400 as int) k from t),
          g as(select avg(v) a,sqrt((sum(v*v)-avg(v)*sum(v))/(count(*)-1)) s,sum(abs(v)>20) n from d)
          select a,s,a-1.96*s,a+1.96*s,n,(select max(abs(x)) from (select avg(v) x from d group by k)) from g''',
          '4月空压机两处同期压力 panel 与 tank 均用毫巴，elapsed 为月内经过秒。差为前者减后者。求平均差 bias、样本标准差 sd（分母 n−1）、描述性一致性限 lower 和 upper=bias±1.96sd、绝对差严格大于20的记录数 beyond，以及按 floor(elapsed/86400) 分自然日后每日均差绝对值的最大值 worstDay。若要求两限均在±20内且越界率≤0.1%，是否适合进一步评估互换？解释两位置压差来源、相邻相关性及验证。',
          '按两个界限和实际越界比例判定。','说明两位置可能存在真实的动态压差。','说明相关读数或重尾使描述性限不能保证独立样本覆盖。','建议同压源校准并在不同流量或工作状态下比较。')

    r = table(6,216514,'elapsed current',(0,1))
    spans = []
    for i,(t,x) in enumerate(r):
        if x>=50000:
            if i==0 or r[i-1][1]<50000 or t-r[i-1][0]>30:
                spans.append([i,i])
            spans[-1][1] = i
    complete = [r[j][0]-r[i][0] for i,j in spans if i and j+1<len(r) and
                r[i][0]-r[i-1][0]<=30 and r[j+1][0]-r[j][0]<=30]
    c.add(dict(runs=len(spans),complete=len(complete),singles=complete.count(0),p90=quantile(complete,0.9),
               over=sum(x>120 for x in complete),maximum=max(complete)),
          '''with a as(select elapsed t,current>=50000 f,elapsed-lag(elapsed) over(order by elapsed) l,
          lead(elapsed) over(order by elapsed)-elapsed r from t), b as
          (select *,sum(case when f=0 or l>30 then 1 else 0 end) over(order by t) k from a),
          d as(select k,max(t)-min(t) v,max(coalesce(l,31))<=30 and max(coalesce(r,31))<=30 ok from b where f=1 group by k),
          z as(select v,row_number() over(order by v) j,count(*) over() n from d where ok)
          select (select count(*) from d),count(*),sum(v=0),max(case when j=ceil(0.90*n) then v end),sum(v>120),max(v) from z''',
          '6月空压机 current 单位0.1mA，elapsed 为月内经过秒。连续≥50000且相邻间隔≤30秒的记录构成一个最大高电流段，单点也算。求总段数 runs。只有前后紧邻记录都存在、均低于门槛且分别距段端点≤30秒才算完整段。求完整段数 complete、其中单点数 singles。持续量按段内末秒减首秒，求完整段从小到大第 ceil(0.9×complete) 个值 p90、严格超过120秒的段数 over 与最长秒数 maximum。若超过120秒的完整段占比>10%就复查，是否触发？解释删失和时间分辨率，设计复核。',
          '用 over/complete 判定复查。','说明单点段持续量0不等于实际持续时间为零。','说明删除缺口邻段可能产生选择偏倚。','建议更密集连续记录或按边界区间做敏感性分析。')

    r = table(8,220434,'elapsed oil',(0,4))
    errors = []
    for (a,x),(b,y),(d,z) in zip(r,r[1:],r[2:]):
        if 9<=b-a<=11 and 9<=d-b<=11:
            numerator = (y-z)*(b-a)+(y-x)*(d-b)
            errors.append((y-z,numerator/(b-a),abs(numerator)<abs((y-z)*(b-a))))
    c.add(dict(windows=len(errors),hold=rms(i for i,j,w in errors),trend=rms(j for i,j,w in errors),
               wins=sum(w for i,j,w in errors),bias=fmean(j for i,j,w in errors)),
          '''with w as(select elapsed t,oil y,lag(elapsed) over(order by elapsed) a,lag(oil) over(order by elapsed) x,
          lead(elapsed) over(order by elapsed) b,lead(oil) over(order by elapsed) z from t),
          d as(select y-z e,(y-z)*(t-a)+(y-x)*(b-t) u,t-a v from w where t-a between 9 and 11 and b-t between 9 and 11)
          select count(*),sqrt(avg(e*e)),sqrt(avg(1.0*u*u/(v*v))),sum(abs(u)<abs(e*v)),avg(1.0*u/v) from d''',
          '8月空压机油温 oil 单位毫摄氏度，elapsed 单位秒。按时间取所有可重叠连续三行 (a,x),(b,y),(d,z)，两间隔均在9至11秒闭区间才纳入。假设已知下一采样时刻 d，用 y 及 y+(y−x)(d−b)/(b−a) 分别预测 z。求窗口数 windows、两种逐窗口 RMSE hold 与 trend、趋势绝对误差严格更小的次数 wins（相等不计）、趋势平均偏差 bias（预测减实际）。趋势模型须降低 RMSE 至少5%才试用，是否值得？解释噪声、窗口依赖和预报时点假设，提出外部验证。',
          '核对趋势 RMSE 是否至多为保持值法的95%。','指出外推差分可能放大温度噪声。','说明重叠窗口不独立且下一采样时刻可能未知。','建议在独立月份按可知的固定预报步长验证。')


def garments(c):
    member = 'garments_worker_productivity.csv'
    with zipfile.ZipFile(RAW/'597.zip') as z:
        raw = list(csv.reader(io.TextIOWrapper(z.open(member))))[1:]
    base = []
    for r in raw:
        day = datetime.strptime(r[0],'%m/%d/%Y').strftime('%Y%m%d')
        stage = 'sewing' if r[2]=='sweing' else r[2].strip()
        base.append((day,stage,r[4],r[5],r[-1],r[13],r[12],r[7]))
    require(len(base)==len({r[:3] for r in base})==1197,'line data')
    def table(fields,indices):
        return c.table('597',member,'Aggregate team-day records only. Standardize stage spelling and date. Keep missing WIP blank.',
                       fields,(tuple(row[i] for i in indices) for row in base))

    r = table('day stage line goal actual size',(0,1,2,3,4,5))
    def effect(g):
        return sum(v[5]*(v[4]-v[3]) for v in g)/sum(v[5] for v in g)
    a,b = ([x for x in r if x[1]==s] for s in ('sewing','finishing'))
    days = group(r,lambda z:z[0])
    deltas = [effect([x for x in v if x[1]=='sewing'])-effect([x for x in v if x[1]=='finishing'])
              for v in days.values() if len({x[1] for x in v})==2]
    c.add(dict(raw=fmean(x[4]-x[3] for x in a)-fmean(x[4]-x[3] for x in b),weighted=effect(a)-effect(b),
               days=len(deltas),daily=fmean(deltas),nonPositive=sum(x<=0 for x in deltas)),
          '''with d as(select day,stage,sum(size*(actual-goal)) s,sum(size) n from t group by day,stage),
          g as(select stage,sum(s)/sum(n) v from d group by stage),
          e as(select a.s/a.n-b.s/b.n x from d a join d b using(day) where a.stage='sewing' and b.stage='finishing')
          select (select avg(actual-goal) from t where stage='sewing')-(select avg(actual-goal) from t where stage='finishing'),
          (select sum(case when stage='sewing' then v else -v end) from g),count(*),avg(x),sum(x<=0) from e''',
          '制衣厂每行一个工段 stage 的班组 line 一日记录。actual 和 goal 为无量纲生产率及目标，size 为原表组员数权重，可含小数。计算达标余量 actual−goal，方向为缝制 sewing 减后整 finishing。求行等权均值差 raw、各工段内用 size 作权重的均值差 weighted。仅在两工段都有的日期先按同法加权，求这些日期数 days、日差等权均值 daily 和日差非正天数 nonPositive。若 daily>0 且正差占比至少70%才称缝制稳定领先，判断是否成立。说明权重、目标差异及复核。',
          '用平均差和正差日占比判定。','区分按组日、人员规模和日期等权的对象。','说明目标松紧或产品组合差异可能影响余量。','提出匹配相同产品与目标难度，跨日期复查。')

    r = table('day stage line goal actual changes',(0,1,2,3,4,6))
    events = []
    for v in group([a for a in r if a[1]=='sewing'],lambda a:a[2]).values():
        v.sort()
        for t,u,w in zip(v,v[1:],v[2:]):
            if t[5]==0 and u[5]>0:
                p,q,m = (z[4]-z[3] for z in (t,u,w))
                events.append((u[2],q-(p+m)/2,m-p))
    by = [fmean(z[1] for z in v) for v in group(events,lambda a:a[0]).values()]
    c.add(dict(events=len(events),lines=len(by),dip=fmean(z[1] for z in events),equalLine=fmean(by),
               lower=sum(z[1]<0 for z in events),after=fmean(z[2] for z in events)),
          '''with s as(select line,changes k,actual-goal g,lag(changes) over w a,lead(changes) over w b,
          lag(actual-goal) over w x,lead(actual-goal) over w y from t where stage='sewing' window w as(partition by line order by day)),
          v as(select line,g-(x+y)/2 d,y-x h from s where k>0 and a=0 and b is not null)
          select count(*),count(distinct line),avg(d),(select avg(u) from (select avg(d) u from v group by line)),
          sum(d<0),avg(h) from v''',
          '只看缝制 sewing，按班组 line 内 day 升序，changes 为当日款式变更次数。换款起始日指 changes>0、紧邻的上一条观测为0且有下一条观测，下一条可继续换款，不要求相邻自然日。取无量纲余量 g=actual−goal。事件差为当日 g 减前后两条 g 的平均。求事件数 events、涉及组数 lines、事件平均差 dip、各组先求事件均差再等权的 equalLine、负差事件数 lower、后一天观测 g 减前一天观测 g 的事件平均 after。若两种平均差均低于−0.03就安排换款流程复盘，判断是否满足。说明趋势、重叠和验证办法。',
          '按两种均差判断复盘条件。','结合 after 指出邻近对照可能含趋势。','说明邻接观测可能跨日期缺口或仍在换款。','提出以可比未换款组作同期对照并控制款式难度。')

    r = table('day stage line wip actual',(0,1,2,7,4))
    known = [a for a in r if a[3] is not None]
    hi = sum(a[3]>=1000 for a in known)
    miss = len(r)-len(known)
    gap = fmean(a[4] for a in known)-fmean(a[4] for a in r)
    c.add(dict(missing=miss,knownRate=hi/len(known),lower=hi/len(r),upper=(hi+miss)/len(r),
               stages=len({z[1] for z in known}),shift=gap),
          '''select count(*)-count(wip),avg(wip>=1000),avg(coalesce(wip>=1000,0)),avg(coalesce(wip>=1000,1)),
          count(distinct case when wip is not null then stage end),avg(case when wip is not null then actual end)-avg(actual) from t''',
          '制衣厂每行一班组日。wip 是在制件数，空白未知，actual 是无量纲生产率。暂假设每行 wip 都有定义，求缺测行数 missing、已知行中 wip≥1000 的比例 knownRate、缺测全部未达到或都达到时全表比例下上界 lower、upper。求有非缺测行的工段 stage 数 stages、删除缺测后 actual 均值减全表均值 shift。能否断言全厂高在制品占比超过30%？检查缺测与工段重合，说明若字段不适用应如何更改分母并核验。',
          '按上下界检验30%是否必然超过。','识别工段结构性缺失，不把空白当作零。','说明若某工段不适用应限定可定义总体。','建议核对工艺口径并抽检缺测工段的在制品台账。')

    r = table('day stage line goal actual',(0,1,2,3,4))
    pred = {}
    for key,g in group([v for v in r if v[0]<20150301],lambda a:a[1:3]).items():
        pred[key]=median(z[4]-z[3] for z in g)
    errors=[(a[3]-a[4],a[3]+pred[a[1:3]]-a[4]) for a in r if a[0]>=20150301 and a[1:3] in pred]
    def penalty(e):
        return 3*e if e>0 else -e
    c.add(dict(n=len(errors),baseMae=fmean(abs(x) for x,y in errors),adjustedMae=fmean(abs(y) for x,y in errors),
               baseLoss=fmean(penalty(x) for x,y in errors),adjustedLoss=fmean(penalty(y) for x,y in errors)),
          '''with a as(select stage,line,actual-goal e,row_number() over(partition by stage,line order by actual-goal) j,
          count(*) over(partition by stage,line) n from t where day<20150301),
          b as(select stage,line,avg(e) m from a where 2*j between n and n+2 group by stage,line),
          d as(select goal-actual x,goal+m-actual y from t join b using(stage,line) where day>=20150301)
          select count(*),avg(abs(x)),avg(abs(y)),avg(max(3*x,-x)),avg(max(3*y,-y)) from d''',
          '每行一班组日。以3月前 day<20150301 的数据，按工段 stage 和班组 line 组合拟合无量纲余量 actual−goal 的中位数（偶数取中间两项平均）。3月起仅验证有训练历史的组合。用 goal 预测 actual 作基准，改法为 goal 加冻结的中位余量，不截断。误差 e=预测减实际，每行损失 max(3e,−e)。求验证行数 n、两法平均绝对误差 baseMae、adjustedMae 和平均损失 baseLoss、adjustedLoss。若要求改法在两指标均严格改善，能否采用？解释损失权重、时间迁移和验证。',
          '按两个指标逐一判断改进。','说明高估成本较高，优化绝对误差不必优化加权损失。','单月或已知组合结论不能保证新班组表现。','提出按月滚动冻结评估，单列新组合。')


def robot(c):
    events = []
    members = [f'lp{i}.data' for i in range(1,6)]
    with zipfile.ZipFile(RAW/'138.zip') as z:
        for stage,name in enumerate(members,1):
            items = iter(x.strip() for x in z.read(name).decode().splitlines() if x.strip())
            for key in items:
                event = len(events)+1
                records = [tuple(map(int,next(items).split())) for _ in range(15)]
                require(all(len(row)==6 for row in records),'robot event width')
                events.append((stage,event,key,records))
    require(len(events)==463,'robot events')
    def table(stages,fields,cols):
        return c.table('138',' '.join(members[j-1] for j in stages),
                       'Preserve 15 samples per event. Global event index in LP file order. Exclude any binary members.',
                       'stage event label tick '+fields,
                       ((s,k,y,j,*(v[i] for i in cols)) for s,k,y,seq in events if s in stages for j,v in enumerate(seq,1)))

    r = table([1,2,4,5],'fx fy fz',[0,1,2])
    peaks = []
    for seq in group(r,lambda z:z[1]).values():
        flags = [x*x+y*y+z*z>=10000 for *_,x,y,z in seq]
        peaks.append((seq[0][2]!='normal',any(flags),sum(flags)>=3,any(flags[:5])))
    c.add(dict(events=len(peaks),abnormal=sum(v[0] for v in peaks),anyHits=sum(a and b for a,b,d,e in peaks),
               repeatedHits=sum(a and d for a,b,d,e in peaks),anyFalse=sum(not a and b for a,b,d,e in peaks),
               repeatedFalse=sum(not a and d for a,b,d,e in peaks),late=sum(b and not e for a,b,d,e in peaks)),
          '''with x as(select *,fx*fx+fy*fy+fz*fz>=10000 f from t),
          d as(select event,label!='normal' a,sum(f) k,min(case when f then tick end) j from x group by event,label)
          select count(*),sum(a),sum(a and k>0),sum(a and k>=3),sum(not a and k>0),sum(not a and k>=3),sum(j>5) from d''',
          '机械臂事后日志含工序1、2、4、5。每个事件 event 有15帧，tick 从1计，三轴力 fx、fy、fz 为同尺度原始读数。标签不是 normal 就算异常。若三轴平方和≥10000即为峰。求事件数 events、异常事件数 abnormal、至少1峰及至少3峰（无需连续）分别命中的异常事件数 anyHits、repeatedHits 和误报的正常事件数 anyFalse、repeatedFalse。另求所有有峰事件中首峰晚于第5帧的事件数 late。若3峰规则须减少误报且保留原异常命中的90%以上，是否满足？说明孤峰、事后采样局限和独立复验。',
          '同时核算误报变化与命中保留比例。','解释抑制孤峰也可能删除短时有效响应。','事后信号不能证明可提前发现异常。','按整事件或新工况独立留出，避免跨帧泄漏。')

    r = table([1,4],'fz tz',[2,5])
    data = []
    for seq in group(r,lambda z:z[1]).values():
        f = [z[4] for z in seq]
        data.append((seq[0][0],seq[0][2]!='normal',max(f)-min(f)))
    def auc(stage):
        g = [v for v in data if v[0]==stage or stage is None]
        y = [z for s,label,z in g if label]
        x = [z for s,label,z in g if not label]
        return fmean((a>b)+0.5*(a==b) for a in y for b in x)
    a,b = auc(1),auc(4)
    c.add(dict(approach=a,release=b,macro=(a+b)/2,pooled=auc(None),gap=abs(a-b)),
          '''with h as(select event,stage,label,max(fz)-min(fz) d from t group by event,stage,label),
          e as(select a.stage i,b.stage j,case when a.d>b.d then 1 when a.d=b.d then 0.5 else 0 end w
          from h a cross join h b where a.label!='normal' and b.label='normal'),
          p as(select avg(case when i=1 and j=1 then w end) a,avg(case when i=4 and j=4 then w end) b,avg(w) u from e)
          select a,b,(a+b)/2,u,abs(a-b) from p''',
          '审查机械臂事后信号的跨工序排序效力。工序 stage=1 为接近抓取，4为接近释放。每事件 event 的分数是轴向力 fz 的极差（原始单位），不用扭矩 tz。label 非 normal 为异常。AUC 定义为所有异常与正常事件两两配对，异常分数较大得1、相等得0.5、否则0，再求平均。求两工序 AUC approach、release，二者等权均值 macro，合并事件不分工序的 pooled 和工序 AUC 绝对差 gap。若两工序均≥0.75且 gap≤0.10才推荐共同指标，判断并解释跨工序配对、阈值局限与复验。',
          '按分工序 AUC 与 gap 判断。','解释 pooled 还包含不同工序间的异常正常比较。','指出排序能力不能决定实际阈值的误报率。','在新整批事件上按工序分别估计 AUC 和门槛表现。')

    r = table([1,2,3,4,5],'tx ty tz',[3,4,5])
    data = []
    for v in group(r,lambda z:z[1]).values():
        axis = [q[4:] for q in v]
        dist = [sum((a-b)**2 for a,b in zip(u,w)) for u,w in zip(axis,axis[1:])]
        data.append((v[0][0],v[0][2] in ('ok','normal'),sqrt(fmean(dist))))
    def med_gap(v):
        return median(x for _,ok,x in v if not ok)-median(x for _,ok,x in v if ok)
    gap = [med_gap(v) for v in group(data,lambda z:z[0]).values()]
    c.add(dict(pooled=med_gap(data),positive=sum(x>0 for x in gap),meanGap=fmean(gap),minimum=min(gap),maximum=max(gap)),
          '''with a as(select stage,event,label in ('normal','ok') g,tx-lag(tx) over w x,ty-lag(ty) over w y,
          tz-lag(tz) over w z from t window w as(partition by event order by tick)),
          p as(select stage,event,g,sqrt(avg(x*x+y*y+z*z)) u from a group by stage,event,g),
          b as(select * from p union all select 0,event,g,u from p),
          q as(select *,row_number() over(partition by stage,g order by u) j,count(*) over(partition by stage,g) n from b),
          d as(select stage,avg(case when not g then u end)-avg(case when g then u end) diff from q where 2*j between n and n+2 group by stage)
          select (select diff from d where stage=0),sum(diff>0),avg(diff),min(diff),max(diff) from d where stage>0''',
          '离线比较机械臂五类任务 stage 中的扭矩波动。每个事件 event 按 tick 排序，对三轴原始扭矩 tx、ty、tz 算相邻差向量；先求每对差向量的三轴平方和，再对14个值取平均后开平方，得事件波动分。normal 或 ok 为参考类，其余为偏离类。取偏离减参考的中位分差（偶数中位数取中间两数均值）。求全事件合并差 pooled、各任务差为正的任务数 positive、五个任务差的等权平均 meanGap、最小值 minimum 和最大值 maximum。能否称每类任务都更波动？解释差分的影响、标签差异和核验。',
          '依据最小差或正差任务数判断全称断言。','说明差分消除恒定偏置但会放大快速噪声。','不同任务的偏离标签可能代表不同现象。','建议同一任务内独立重复并检查扭矩噪声基线。')


def navigation(c):
    with zipfile.ZipFile(RAW/'194.zip') as z:
        data = []
        for n in (4,24):
            raw = [line.decode().split(',') for line in z.read(f'sensor_readings_{n}.data').splitlines()]
            data.append([tuple(round(float(x)*1000) for x in r[:-1])+(r[-1],) for r in raw])
    small,full = data
    require(len(small)==len(full)==5456 and all(a[-1]==b[-1] for a,b in zip(small,full)),'sensor alignment')

    r = c.table('194','sensor_readings_4.data','Four simplified distances as integer thousandths of source unit.',
                'sample front lside rside back label',((i,*row) for i,row in enumerate(small,1)))
    def collisions(n):
        g = group(r,lambda a:tuple(x//100 for x in a[1:1+n]))
        minority = [len(v)-max(Counter(row[-1] for row in v).values()) for v in g.values()]
        return len(g),sum(v>0 for v in minority),sum(minority)
    a,b,d = collisions(2)
    e,f,h = collisions(4)
    c.add(dict(keysTwo=a,mixedTwo=b,errorsTwo=d,keysFour=e,mixedFour=f,errorsFour=h),
          '''with b as(select front/100 a,lside/100 b,rside/100 c,back/100 d,label from t),
          v as(select 2 k,a,b,0 c,0 d,label from b union all select 4,* from b),
          n as(select k,a,b,c,d,label,count(*) m from v group by k,a,b,c,d,label),
          e as(select k,sum(m)-max(m) x from n group by k,a,b,c,d),
          r as(select k,count(*) g,sum(x>0) z,sum(x) h from e group by k)
          select p.g,p.z,p.h,q.g,q.z,q.h from r p,r q where p.k=2 and q.k=4''',
          '仅作历史日志压缩审计。四个超声距离是原始单位的千分之一计数。每列除100向下取整。两列键为 front 与 lside，四列键再加 rside 与 back。每个键只能保存一个历史标签 label，选该键内最常见标签，平局任取一个。分别求不同键数 keysTwo、keysFour，包含多种标签的键数 mixedTwo、mixedFour，以及重建全表标签的最少错误行数 errorsTwo、errorsFour。若四列方案错误数至少减半且键数不超过两列的4倍，是否选择？解释信息损失、样本内乐观偏差及验证。',
          '按键数与错误数两个约束判断。','解释同键多标签导致确定性重建下限。','样本内众数拟合会高估新记录表现。','建议独立轨迹留出并单列未见键。')

    r = c.table('194','sensor_readings_4.data','Original sequence and label; front channel scaled by 1000.',
                'sample front label',((i,row[0],row[-1]) for i,row in enumerate(small,1)))
    labels = [x[-1] for x in r]
    starts = [i for i,y in enumerate(labels) if not i or y!=labels[i-1]]
    lengths = [j-i for i,j in zip(starts,starts[1:]+[len(labels)])]
    c.add(dict(runs=len(lengths),p95=quantile(lengths,0.95),longest=max(lengths),
               longFraction=sum(x for x in lengths if x>=9)/len(r),
               sameOne=fmean(a==b for a,b in zip(labels,labels[1:])),sameNine=fmean(a==b for a,b in zip(labels,labels[9:]))),
          '''with a as(select sample,label,lag(label) over w v,lag(label,9) over w u from t window w as(order by sample)),
          b as(select sum(label is not v) over(order by sample) k from a),
          d as(select count(*) n from b group by k),
          q as(select n,row_number() over(order by n) j,count(*) over() m from d)
          select count(*),max(case when j=ceil(m*0.95) then n end),max(n),sum(case when n>=9 then 1.0*n else 0 end)/sum(n),
          (select avg(label=v) from a),(select avg(label=u) from a) from q''',
          '移动机器人历史日志按 sample 排序，采样率约9帧/秒。标签 label 连续相同的最大区段算一段，首末也计。求段数 runs、段长升序第 ceil(0.95×runs) 个值 p95、最长段帧数 longest、属于至少9帧长段的帧占比 longFraction，以及间隔1帧和9帧的所有可比帧对同标签比例 sameOne、sameNine。若只为无损压缩标签，每段固定耗4字节，逐帧耗1字节，能否节省至少90%？解释为何长段会影响随机逐帧验证，并设计独立复核。',
          '按4倍段数与原帧数核算节省比例。','说明长段内相邻帧相似并举出滞后或段长证据。','随机拆帧可能把同段放进训练和验证。','按完整独立运行或连续区间留出并设置间隔。')

    r = c.table('194','sensor_readings_24.data','All 24 channels, long form, thousandths of source unit.',
                'sample channel distance',((i,k,x) for i,row in enumerate(full,1) for k,x in enumerate(row[:-1],1)))
    channels = Counter(k for i,k,x in r if x==5000)
    points = Counter(i for i,k,x in r if x==5000)
    worst = min(channels,key=lambda j:(-channels[j],j))
    c.add(dict(hits=sum(channels.values()),peakChannel=worst,peakRate=channels[worst]/len(full),
               affected=len(points),multiple=sum(n>=4 for n in points.values()),largest=max(points.values())),
          '''with a as(select channel,count(*) n,avg(distance=5000) p from t group by channel order by p desc,channel limit 1),
          d as(select sample,sum(distance=5000) x from t group by sample)
          select sum(x),(select channel from a),(select p from a),sum(x>0),sum(x>=4),max(x) from d''',
          '机器人24路超声记录，每个 sample 为一次同时采集，distance 是原单位的千分之一计数。只审计恰为5000的堆积，不能先假定是坏值。求这种读数总数 hits、各通道发生比例最高的通道号 peakChannel（并列取小）和比例 peakRate。求至少一路命中的采样次数 affected、至少四路命中的采样次数 multiple 以及同次最多命中路数 largest。若单路最高比例≥0.20或至少四路同时命中占全部采样次数≥10%即查编码，是否触发？解释量程、相关性与核实。',
          '按单路最高比例或同帧多路比例判断触发。','提出量程饱和、默认码或真实距离等可检验解释。','同帧通道共享场景，不能把各次命中当作独立故障。','建议核对编码文档并以已知距离台架复测。')


def handbook(name,count,skip):
    rows = [tuple(map(float,s.split())) for s in (RAW/(name+'.DAT')).read_text(encoding='ascii').splitlines()[skip:] if s.strip()]
    require(len(rows)==count,name+' count')
    return rows


def ceramics(c):
    data = handbook('JAHANMI2',480,50)
    def table(fields,indices):
        return c.table('JAHANMI2','JAHANMI2.DAT','All longitudinal results. Keep coded levels. Batch from column 14.',
                       fields,(tuple(row[j] if j==4 else int(row[j]) for j in indices) for row in data))
    r = table('lab speed feed grit strength',(1,5,6,7,4))
    def effect(rows):
        return fmean(y for _,s,_,_,y in rows if s==1)-fmean(y for _,s,_,_,y in rows if s==-1)
    effects = [effect(g) for g in group(r,lambda a:a[2:4]).values()]
    by = group(r,lambda a:a[0])
    pairs = [v for v in by.values() if len({a[1] for a in v})==2]
    exact = sum(len({z[1] for z in g})==2 for g in group(r,lambda a:(a[0],*a[2:4])).values())
    c.add(dict(raw=effect(r),cells=len(effects),minimum=min(effects),maximum=max(effects),
               crossLabs=len(pairs),within=fmean(effect(g) for g in pairs),matched=exact),
          '''with x as(select * from t where speed=1),y as(select * from t where speed=-1),
          a as(select x.feed,x.grit,avg(x.strength-y.strength) d from x join y using(feed,grit) group by x.feed,x.grit),
          b as(select x.lab,avg(x.strength-y.strength) v from x join y using(lab) group by x.lab),
          g as(select lab,feed,grit from t group by lab,feed,grit having min(speed)!=max(speed))
          select (select avg(strength) from x)-(select avg(strength) from y),count(*),min(d),max(d),
          (select count(*) from b),(select avg(v) from b),(select count(*) from g) from a''',
          '陶瓷纵向强度 strength 保留原表单位。台速 speed、进给 feed、磨粒 grit 均为±1水平码。以台速+1减−1算强度均值差 raw，再按 feed 与 grit 组合分层，求两台速都有的层数 cells、层内差最小 minimum 和最大 maximum。另按实验室 lab 单独分层，求两台速都有的实验室数 crossLabs 和这些实验室内差的等权均值 within。最后按 lab、feed、grit 同时分层，求两台速都有的层数 matched。若要求每个进给与磨粒组合都至少有一个同实验室内对照，当前设计能识别纯台速效应吗？解释层间差、混杂及如何补试。',
          '根据 matched 与各组合覆盖判定设计门槛。','结合极差或符号说明跨组合效应是否一致。','指出只分实验室或只分工艺仍可能混入其他因素。','建议各实验室固定进给与磨粒、随机交替两台速。')

    r = table('lab treatment batch strength',(1,9,13,4))
    def delta(g):
        return fmean(y for _,_,b,y in g if b==2)-fmean(y for _,_,b,y in g if b==1)
    blocks = group(r,lambda a:a[:2])
    contrasts = [delta(a) for a in blocks.values() if len({z[2] for z in a})==2]
    labs = sorted({v[0] for v in r})
    leave = [fmean(delta(v) for (l,t),v in blocks.items() if l!=i) for i in labs]
    c.add(dict(cells=len(contrasts),equal=fmean(contrasts),negative=sum(x<0 for x in contrasts),
               leaveMin=min(leave),leaveMax=max(leave),sensitive=labs[max(range(len(labs)),key=lambda j:abs(leave[j]-fmean(contrasts)))]),
          '''with d as(select lab,treatment,avg(case when batch=2 then strength end)-
          avg(case when batch=1 then strength end) v from t group by lab,treatment having count(distinct batch)=2),
          a as(select k.lab,avg(d.v) e from (select distinct lab from d) k join d on k.lab!=d.lab group by k.lab),
          x as(select count(*) n,avg(v) m,sum(v<0) q from d)
          select n,m,q,(select min(e) from a),(select max(e) from a),
          (select a.lab from a cross join x order by abs(e-x.m) desc,a.lab limit 1) from x''',
          '纵向陶瓷强度 strength 用原表单位。以 lab 和处理号 treatment 成块，只保留两个原料批 batch 都有的块。每块取批2减批1的强度均值差。求块数 cells、等权均差 equal、负差块数 negative。每次剔除一个实验室的全部块后再等权平均，求删一均差的最小 leaveMin、最大 leaveMax、使其相对 equal 绝对变动最大的被删实验室号 sensitive（并列取小）。若删任一室后仍严格同号才算方向稳健，是否稳健？说明极端块影响、两个批次的限制和复验。',
          '根据删一范围和原均差判断方向稳健。','结合 sensitive 或负差块数说明影响集中性。','两个原料批次不足以推出所有未来批次表现。','提出新批次跨实验室重复相同处理。')

    r = table('lab treatment bar strength',(1,9,2,4))
    cells = {k:fmean(a[3] for a in g) for k,g in group(r,lambda a:a[:2]).items()}
    scores = {}
    for t in sorted({a[1] for a in r}):
        y = [v for (lab,k),v in cells.items() if k==t]
        scores[t]=(fmean(y),min(y),max(y)-min(y),len(y))
    best = max(scores,key=lambda t:(scores[t][0],-t))
    robust = max(scores,key=lambda t:(scores[t][1],-t))
    c.add(dict(byMean=best,byFloor=robust,bestFloor=scores[best][1],robustFloor=scores[robust][1],
               penalty=scores[best][0]-scores[robust][0],spread=scores[robust][2],labs=scores[robust][3]),
          '''with a as(select treatment,lab,avg(strength) x from t group by treatment,lab),
          b as(select treatment,avg(x) m,min(x) d,max(x)-min(x) w,count(*) n from a group by treatment),
          p as(select * from b order by m desc,treatment limit 1),q as(select * from b order by d desc,treatment limit 1)
          select p.treatment,q.treatment,p.d,q.d,p.m-q.m,q.w,q.n from p,q''',
          '陶瓷纵向强度 strength 按原表单位。按处理号 treatment 与实验室 lab 求均值，bar 是室内试条号。每个处理以各室均值的等权平均和最小值作为均分和保底分。分别选均分最高 byMean 和保底分最高 byFloor 的处理号，同分取小。求两者保底分 bestFloor、robustFloor，前者均分减后者均分 penalty，以及后者室均值极差 spread 和实验室数 labs。只有保底分严格提高且均分损失≤20才改选，是否满足？说明保底准则为何可能受实验室分配影响，提出确认试验。',
          '核对保底改善和均分损失两项条件。','说明最小值偏重表现最弱的受试实验室。','指出处理可能由不同实验室执行或样本覆盖有限。','建议两候选在同批次、相同的新实验室配对验证。')


def lithography(c):
    rows = handbook('LITHOGRA',450,25)
    def table(fields,indices):
        return c.table('LITHOGRA','LITHOGRA.DAT','All sites. Columns 4 and 6 are source and reprocessed widths in micrometres.',
                       fields,(tuple(r[j] if j in (3,5) else int(r[j]) for j in indices) for r in rows))
    r = table('cassette wafer site width',(0,1,2,3))
    wafers = group(r,lambda a:a[:2])
    def out(x):
        return not 1.5<=x<=3.5
    issues = []
    for key,g in wafers.items():
        center = next(y for ca,w,j,y in g if j==3)
        issues.append((key[0],out(center),any(out(v[3]) for v in g),max(v[3] for v in g)-min(v[3] for v in g)))
    c.add(dict(wafers=len(issues),full=sum(v[2] for v in issues),center=sum(v[1] for v in issues),
               missed=sum(b and not a for _,a,b,_ in issues),affected=len({k for k,a,b,d in issues if b and not a}),
               worst=max(d for k,a,b,d in issues if b and not a)),
          '''with a as(select cassette,wafer,min(width)<1.5 or max(width)>3.5 f,
          max(site=3 and width not between 1.5 and 3.5) u,max(width)-min(width) d from t group by cassette,wafer)
          select count(*),sum(f),sum(u),sum(f and not u),count(distinct case when f and not u then cassette end),
          max(case when f and not u then d end) from a''',
          '光刻线宽 width 单位微米。晶圆由片盒 cassette 与盒内编号 wafer 共同标识，site=3 为中心，另外四点为边缘。研究带为闭区间[1.5,3.5]，任一点出带则该片标记。求晶圆数 wafers、五点标记片数 full、只看中心标记片数 center、后者漏片数 missed、有漏片的盒数 affected 和漏片内五点极差的最大值 worst。若中心方案须保留至少95%的原标记片才继续评估，是否满足？解释空间非均匀性、五点参照局限和复验。',
          '从 center/full 判断检出保留率。','说明边缘偏差可能被中心单点遗漏。','五点仍非全片真值或同片点不独立。','提出在独立片盒加密空间扫描复核漏片。')

    r = table('seq width adjusted',(4,3,5))
    seq,x,y = zip(*r)
    d = [a-b for a,b in zip(x,y)]
    offset,slope = fit(seq,d)
    e = [z-offset-slope*i for i,z in zip(seq,d)]
    c.add(dict(intercept=offset,slope=slope,maxResidual=max(map(abs,e)),rawTrend=fit(seq,x)[1],
               adjustedTrend=fit(seq,y)[1],shift=fmean(d)),
          '''with d as(select seq i,width x,adjusted y,width-adjusted z from t),
          s as(select avg(i) m,avg(z) u,(avg(i*z)-avg(i)*avg(z))/(avg(i*i)-avg(i)*avg(i)) b,
          (avg(i*x)-avg(i)*avg(x))/(avg(i*i)-avg(i)*avg(i)) v,(avg(i*y)-avg(i)*avg(y))/(avg(i*i)-avg(i)*avg(i)) w from d)
          select u-b*m,b,max(abs(z-u-b*(i-m))),v,w,u from d,s''',
          '同一组光刻点有原线宽 width 与处理值 adjusted（微米），seq 是顺序号。对差值 width−adjusted 以 seq 作带截距普通最小二乘回归，求截距 intercept、斜率 slope 和最大绝对残差 maxResidual。再给出原值及处理值分别对 seq 回归的斜率 rawTrend、adjustedTrend 和平均差 shift。若 maxResidual≤0.00001 微米，可否用线性处理描述两版本差异？这能否证明仪器实际漂移？说明顺序混杂和独立核验方式。',
          '比较最大残差与容差。','解释两版本趋势之差与差值斜率的关系。','不能把数据处理直接当作仪器漂移，顺序可能与批次耦合。','建议查处理日志并随机穿插标准片复测。')

    r = table('cassette wafer width',(0,1,3))
    grand = fmean(a[2] for a in r)
    boxes = group(r,lambda x:x[0])
    wafers = group(r,lambda x:x[:2])
    means = {k:fmean(a[2] for a in v) for k,v in boxes.items()}
    local = {k:fmean(a[2] for a in v) for k,v in wafers.items()}
    box = 15*fsum((v-grand)**2 for v in means.values())
    wafer = 5*fsum((v-means[k[0]])**2 for k,v in local.items())
    residual = fsum((v-local[a,b])**2 for a,b,v in r)
    total = fsum((v-grand)**2 for a,b,v in r)
    c.add(dict(total=total,box=box,wafer=wafer,residual=residual,fraction=box/total,ratio=(box/29)/(wafer/60)),
          '''with p as(select sum(width*width) x,sum(width)*avg(width) y from t),
          b as(select sum(u) s from(select sum(width)*avg(width) u from t group by cassette)),
          w as(select sum(v) q from(select sum(width)*avg(width) v from t group by cassette,wafer))
          select x-y,s-y,q-s,x-q,(s-y)/(x-y),60*(s-y)/(29*(q-s)) from p,b,w''',
          '光刻线宽 width 单位微米，30盒 cassette，每盒3片 wafer，每片5点。令总均值 g、盒均值 b、片均值 w（片号在各盒内重复）。按行求和，total=Σ(width−g)²，box=Σ(b−g)²，wafer=Σ(w−b)²，residual=Σ(width−w)²。求 fraction=box/total 和均方比 ratio=(box/29)/(wafer/60)。若盒间占比>0.5且均方比>2，优先查盒间差，判断是否达到。说明分解是否闭合、方差因果局限与确认设计。',
          '核对盒间占比和均方比两个触发条件。','说明三个分量相加是否还原总平方和。','分解只定位变异层次，不能证明片盒本身致因。','建议随机化片盒加工次序并记录设备或批次。')


def gauges(c):
    raw = handbook('MPC61',300,50)
    r = c.table('MPC61','MPC61.DAT','One row per source summary. No operator identifiers retained.',
                'run wafer probe value',((int(t[0]),int(t[1]),int(t[2]),t[7]) for t in raw))
    cells = group(r,lambda z:z[:3])
    means = {k:fmean(q[3] for q in v) for k,v in cells.items()}
    diffs = [(run,w,x-means[run,w,2362]) for (run,w,p),x in means.items() if p==281]
    offset = fmean(d for run,w,d in diffs if run==1)
    test = [d for run,w,d in diffs if run==2]
    c.add(dict(offset=offset,rawBias=fmean(test),rawRmse=rms(test),
               correctedRmse=rms(d-offset for d in test),worst=max(abs(d-offset) for d in test),
               improved=sum(abs(d-offset)<abs(d) for d in test)),
          '''with z as(select run,wafer,avg(case when probe=281 then value end)-
          avg(case when probe=2362 then value end) d from t group by run,wafer),
          m as(select avg(d) k from z where run=1)
          select k,avg(d),sqrt(avg(d*d)),sqrt(avg((d-k)*(d-k))),max(abs(d-k)),sum(abs(d-k)<abs(d)) from z,m where run=2''',
          '四探针电阻率 value（Ω·cm），比较 probe 281 与 2362。先在每轮 run、晶圆 wafer、探针内平均多次记录。每片取281减2362的均值差。用第1轮各片等权平均差 offset 校正，冻结后在第2轮每片原差减 offset。求第2轮原差均值 rawBias、原差和校正差对零的均方根 rawRmse、correctedRmse、校正后最大绝对差 worst 以及绝对差严格改善片数 improved。若同时降低均方根且 worst≤0.03 Ω·cm 才继续评估，判断并解释配对、参照局限及独立验证。',
          '根据两种均方根和最坏差判定。','同片配对控制片间电阻率差异。','2362不是无误差真值，探针间一致不等于准确。','建议用独立可溯源标准片及新轮次核验。')

    r = c.table('MPC61','MPC61.DAT','Keep run, wafer, probe and reported within-session SD. No operator field.',
                'run wafer probe spread',((int(t[0]),int(t[1]),int(t[2]),t[8]) for t in raw))
    cells = group(r,lambda z:z[1:3])
    ratios = []
    for g in cells.values():
        a,b = (rms(x[3] for x in g if x[0]==i) for i in (1,2))
        ratios.append(b/a)
    first,second = (rms(v[3] for v in r if v[0]==i) for i in (1,2))
    c.add(dict(first=first,second=second,pooledRatio=second/first,medianRatio=median(ratios),
               worse=sum(v>1.1 for v in ratios),largest=max(ratios)),
          '''with s as(select wafer,probe,avg(case when run=1 then spread*spread end) a,
          avg(case when run=2 then spread*spread end) b from t group by wafer,probe),
          d as(select *,sqrt(b/a) q,row_number() over(order by b/a) j from s)
          select sqrt(avg(a)),sqrt(avg(b)),sqrt(avg(b)/avg(a)),max(case when j=13 then q end),
          sum(q>1.1),max(q) from d''',
          '探针量测每行 spread 是一次会话内电阻率标准差（Ω·cm），不含会话均值。每个 run 的整体重复性指标定义为行等权均方根，求两轮 first、second 和后者除前者 pooledRatio。对25个 wafer 与 probe 组合分别按同法取轮次比，求比值中位数 medianRatio、严格大于1.1的组合数 worse 与最大比值 largest。若整体比≤1.1且恶化组合不超过5个才通过，是否满足？解释聚合与局部差异、重复性和准确性区别并给复查设计。',
          '同时检验整体比和恶化组合上限。','说明大标准差会在平方汇总中获得更大影响或指出局部差异。','指出会话内标准差不能判断系统偏差。','提出固定同片同探针跨日重复并检查异常组合。')


def furnace(c):
    raw = [tuple(map(int,row)) for row in handbook('FURNACE',168,25)]
    r = c.table('FURNACE','FURNACE.DAT','Full nested design, all runs, two wafers per zone.',
                'run zone wafer film',raw)
    blocks = group(r,lambda v:v[:2])
    y = {k:fmean(a[3] for a in g) for k,g in blocks.items()}
    d = [v-y[run,4] for (run,zone),v in y.items() if zone==2]
    se = stdev(d)/sqrt(len(d))
    unpaired = sqrt(sum(variance(v for (run,z),v in y.items() if z==i) for i in (2,4))/len(d))
    c.add(dict(pairs=len(d),delta=fmean(d),se=se,independent=unpaired,lower=fmean(d)-2.086*se,positive=sum(v>0 for v in d)),
          '''with a as(select run,avg(case when zone=2 then film end) x,avg(case when zone=4 then film end) y
          from t group by run), b as(select *,x-y d from a), q as(select count(*) n,avg(d) m,
          sqrt((avg(d*d)-avg(d)*avg(d))/(count(*)-1)) e,sqrt((avg(x*x)-avg(x)*avg(x)+avg(y*y)-avg(y)*avg(y))/
          (count(*)-1)) u,sum(d>0) k from b) select n,m,e,u,m-2.086*e,k from q''',
          '氧化炉每炉次 run 在各区 zone 测两片 wafer，film 单位 Å。各炉内先按区求均厚，再取2区减4区。求炉次数 pairs=N、平均炉内差 delta、配对标准误 se=差值样本标准差/√N、忽略配对时 independent=√[(2区炉均值样本方差+4区炉均值样本方差)/N]。样本方差均除 N−1。求近似下端 lower=delta−2.086se 及正差炉数 positive。若 lower>3 Å 才建议查区位效应，判断并说明配对价值、统计假设和复验。',
          '比较下端与3 Å 判定。','结合标准误解释配对抵消共同炉次波动。','指出需炉次独立及差值近似正态或检查异常炉次。','提出随机分派晶圆到两区并在新炉次配对复验。')

    r = c.table('FURNACE','FURNACE.DAT','All thicknesses. Zone is nested within run for the subgroup SD estimate.',
                'run zone film',((a,b,d) for a,b,_,d in raw))
    within = sqrt(fmean(variance(z[2] for z in v) for v in group(r,lambda a:a[:2]).values()))
    x = [q[2] for q in r]
    mu,s = fmean(x),stdev(x)
    margin = min(mu-510,615-mu)
    c.add(dict(mean=mu,shortSd=within,overallSd=s,shortIndex=margin/(3*within),overallIndex=margin/(3*s),
               outside=sum(v<510 or v>615 for v in x)),
          '''with g as(select run,zone,max(film)-min(film) d from t group by run,zone),
          v as(select sqrt(avg(0.5*d*d)) w from g), q as(select avg(film) m,
          sqrt((sum(film*film)-sum(film)*avg(film))/(count(*)-1)) s,sum(film not between 510 and 615) n from t)
          select m,w,s,min(m-510,615-m)/(3*w),min(m-510,615-m)/(3*s),n from q,v''',
          '膜厚 film（Å）的研究规格为[510,615]。算全部读数均值 mean、全部样本标准差 overallSd、各 run 炉次和 zone 区位组合内两片的样本方差等权平均后开根 shortSd（方差分母 n−1）。定义能力指标 min(mean−510,615−mean)/(3×标准差)。求组内与全体版本 shortIndex、overallIndex，及出界片数 outside。若两个指标都至少1且零出界才进入稳定性验证，能否进入？说明组内估计遗漏的变异、能力指标限制和后续核验。',
          '结合两指标和出界片数检验准入条件。','组内估计可能遗漏区位与炉次之间变异。','指出能力指标本身不保证过程稳定或尾部达标。','提出跨炉次时序监测或分区控制图复验。')


def glass(c):
    with zipfile.ZipFile(RAW/'42.zip') as z:
        raw = list(csv.reader(io.TextIOWrapper(z.open('glass.data'))))
    require(len(raw)==214,'glass count')
    r = c.table('42','glass.data','All eight oxide weight percentages in original column order, original specimen identifier.',
                'sample Na Mg Al Si K Ca Ba Fe',((v[0],*v[2:10]) for v in raw))
    totals = [fsum(x[1:]) for x in r]
    corrected = [100*x[4]/s for x,s in zip(r,totals)]
    c.add(dict(minimum=min(totals),maximum=max(totals),outliers=sum(abs(round(s,2)-100)>0.5 for s in totals),
               before=sum(x[4]>=73 for x in r),after=sum(v>=73 for v in corrected),
               switched=sum((x[4]>=73)!=(v>=73) for x,v in zip(r,corrected))),
          '''with a as(select round(Na+Mg+Al+Si+K+Ca+Ba+Fe,2) s,Si x from t)
          select min(s),max(s),sum(abs(s-100)>0.5),sum(x>=73),sum(100*x>=73*s),sum((x>=73)!=(100*x>=73*s)) from a''',
          '玻璃表中八个元素符号列是各自氧化物的质量百分数。逐片求和 S，给出最小 minimum、最大 maximum 和 |S−100|>0.5 个百分点的片数 outliers。用 Si 列表示硅氧化物，归一后取100×Si/S，不先舍入。求归一前后达到73%的片数 before、after，以及状态改变片数 switched。若改变比例超过5%就暂停统一归一化，是否触发？指出为何总和偏离100、简单闭合的假设和实验复核。',
          '用改变片数与全部样本数判断5%门槛。','提出舍入误差或遗漏组分等来源。','说明归一化假定缺口可按现有组成等比例分摊。','建议以标准玻璃复测并检查未报告组分。')

    r = c.table('42','glass.data','Only building-window classes 1 and 2. Retain RI and calcium oxide weight percent.',
                'sample kind calcium ri',((v[0],v[10],v[7],v[1]) for v in raw if v[10] in ('1','2')))
    train = [(x,y) for i,k,x,y in r if k==1]
    test = [(x,y) for i,k,x,y in r if k==2]
    x,y = zip(*train)
    a,b = fit(x,y)
    lo,hi = min(x),max(x)
    residual = [(a+b*u-v,lo<=u<=hi) for u,v in test]
    c.add(dict(slope=b,bias=fmean(e for e,k in residual),mae=fmean(abs(e) for e,k in residual),
               outside=sum(not k for e,k in residual),inRange=fmean(abs(e) for e,k in residual if k),
               over=sum(abs(e)>0.002 for e,k in residual)),
          '''with a as(select avg(calcium) u,avg(ri) v,min(calcium) lo,max(calcium) hi,
          (avg(calcium*ri)-avg(calcium)*avg(ri))/(avg(calcium*calcium)-avg(calcium)*avg(calcium)) b from t where kind=1),
          d as(select b,v+b*(calcium-u)-ri e,calcium between lo and hi k from t,a where kind=2)
          select b,avg(e),avg(abs(e)),sum(not k),avg(case when k then abs(e) end),sum(abs(e)>0.002) from d''',
          '建筑窗玻璃 kind=1 为浮法、2为非浮法。calcium 是氧化钙质量百分数（以百分点输入），ri 是无量纲折射率。仅在浮法样本训练带截距的一元普通最小二乘直线，以 calcium 估算 ri。冻结后在全部非浮法样本上验证。求训练斜率 slope、验证平均偏差 bias（预测减实测）、平均绝对误差 mae、验证 calcium 超出训练闭区间的行数 outside、区间内验证平均绝对误差 inRange，以及全部验证绝对误差>0.002的行数 over。若 mae≤0.001 且 over 占验证行比例≤10%才继续试用，是否满足？说明外推、工艺混杂和复核。',
          '按两个数值条件共同判断。','结合 outside 或 inRange 区分浓度覆盖与工艺迁移。','其他氧化物和工艺可能同时变化，不能归因为钙。','在匹配组成的新生产批次中独立实测折射率。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline',action='store_true',help='use verified local source archives only')
    args = parser.parse_args()
    RAW.mkdir(parents=True,exist_ok=True)
    corpus = Corpus({uid:prepare(uid,args.offline) for uid in SOURCES})
    for build in (secom, hydraulics, compressor, garments, robot, navigation, ceramics, lithography, gauges, furnace, glass):
        build(corpus)
    corpus.save()


if __name__=='__main__':
    main()
