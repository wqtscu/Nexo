"""Confirmation study: rebuild 35 industrial decision tasks. Cross-check exported tables in SQLite."""
import argparse
from collections import Counter, defaultdict
import csv
from datetime import date
from hashlib import sha256
import io
import json
from math import ceil, floor, fsum, isclose, isfinite, sqrt
from pathlib import Path
import shutil
import sqlite3
from statistics import fmean, median, variance
import subprocess
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT/'build/confirmation/industry'
RAW = OUT/'raw'
UCI = 'https://archive.ics.uci.edu/static/public/'
NIST = 'https://www.itl.nist.gov/div898/handbook/datasets/'
SOURCES = {
    # archive, title, credit, UCI DOI suffix, bytes, SHA-256
    '440': ('440.zip', 'SGEMM GPU kernel performance', 'E. Paredes, R. Ballester-Ripoll', 'C5MK70', 3186088,
            '8d3ee0d82708df11b54debc6a4fbade77c604a047f019fa7940413032eb7b096'),
    '449': ('449.zip', 'Optical Interconnection Network', 'M. Akay', 'C5J60X', 52812,
            'e9f45052ecb47c406d1f201d6c7e0aac7fe8a02568266a1f1d93002f7d2907af'),
    '692': ('692.zip', '2D elastodynamic metamaterials', 'A. Ogren, Z. Chen, L. Brinson, M. Bastawrous, C. Rudin, C. Daraio', 'C5ZS5D', 734980,
            'fb2def776309fa5a17b1f173c9be17ea41d4bbe9391f7eab7318affdbef11b1f'),
    '325': ('325.zip', 'Dataset for Sensorless Drive Diagnosis', 'M. Bator', 'C5VP5F', 25620028,
            'fbce04b326362156f007838cec6b12ab462113a467e7cc529f43471065460c77'),
    '243': ('243.zip', 'Yacht Hydrodynamics', 'J. Gerritsma, R. Onnink, A. Versluis', 'C5XG7R', 11633,
            'aa52b68f88c4bb552187a53ef4c5753fa178f6a36035a3771c5bc04e078487ac'),
    '29': ('29.zip', 'Computer Hardware', 'J. Feldmesser', 'C5830D', 4482,
            '5043f19d06e6dbfd4b9640596c92eb26d6fdecabeefab98437fb07a27d748b70'),
    'DZIUBA1': ('DZIUBA1.DAT', 'Standard resistor measurements', 'R. Dziuba, NIST', '', 21069,
            'effbafc52e46b49d08f944737fce2ca08f164c27eca0da6dbfc2329c3a4a274c'),
    'MASS': ('MASS.DAT', 'Mass calibration check standard', 'C. Croarkin, NIST', '', 10781,
            'a6af3a1bcc44ef189dcd184ccef3d36c2d0bdfc5b5a44e6d02ce31f27e0260d5'),
    'GEAR': ('GEAR.DAT', 'Gear diameter measurements', 'NIST/SEMATECH e-Handbook', '', 2839,
            'a9f4b5a3eadc736de9f9cbcb6a1443cd8c57533782245535c8dac6a11180cb93'),
    'LEW': ('LEW.DAT', 'Steel-concrete beam deflection', 'H. S. Lew, NBS', '', 2198,
            '7adc58d36c7415bb47416703ddd431a855b668e5cbc3505f1db7e98dc53979e3'),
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
        db.create_function('floor',1,floor)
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
        require(len(self.tasks)==35 and len(counts)==10 and max(counts.values())<=5,'incomplete corpus')
        require(len(set(t['questionSha256'] for t in self.tasks))==35,'repeated question')
        require(len(set(t['sha256'] for t in self.tasks))==35,'repeated projection')
        for name, obj in [('provenance', self.history), ('manifest', self.tasks)]:
            temp = OUT/(name+'.tmp')
            temp.write_text(json.dumps(obj,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8')
            temp.replace(OUT/(name+'.json'))
        print(len(counts),'sources',sum(t['rows'] for t in self.tasks),'rows',sum(len(t['expected']) for t in self.tasks),'scalars')


def lines(uid, name):
    with zipfile.ZipFile(RAW/(uid+'.zip')) as archive, archive.open(name) as member:
        for line in io.TextIOWrapper(member,encoding='ascii'):
            if line.strip():
                yield line.strip()


def decimal_units(value, scale):
    scaled = float(value)*scale
    require(abs(scaled-round(scaled))<1e-6,'precision in source')
    return round(scaled)


def gpu(c):
    src = '440','sgemm_product.csv'
    data = lines(*src)
    next(data)
    base = []
    keys = {}
    for i,line in enumerate(data,1):
        v = line.split(',')
        m,n,k,*rest,a,b = map(int,v[:14])
        group_id = keys.setdefault(tuple(v[:12]),len(keys)+1)
        base.append((i,group_id,m,n,k,a,b,*(decimal_units(x,100) for x in v[14:])))
    require(len(keys)*4==len(base)==241600,'cache factorial')
    r = c.table(*src,'One-based source configuration ID and all replicate times in hundredths of ms.',
                'config one two three four',((v[0],*v[-4:]) for v in base))
    train = sorted((a+b,i) for i,a,b,_,_ in r)
    test = sorted((x+y,i) for i,_,_,x,y in r)
    ranks = {i:j for j,(_,i) in enumerate(test,1)}
    pick = train[0][1]
    change = [(test[ranks[i]-1][0]-t)/200 for t,i in train[:100]]
    c.add(dict(winner=pick,rank=ranks[pick],regret=test[ranks[pick]-1][0]/test[0][0]-1,
               overlap=sum(ranks[i]<=100 for _,i in train[:100]),shift=fmean(change),slower=sum(v>0 for v in change)),
          '''with z as (select config,(one+two) x,(three+four) y,
          row_number() over(order by one+two,config) p,row_number() over(order by three+four,config) q,
          min(three+four) over() best from t)
          select max(case when p=1 then config end),max(case when p=1 then q end),
          max(case when p=1 then y*1./best-1 end),sum(q<=100),avg(y-x)/200,sum(y>x) from z where p<=100''',
          '同一显卡执行固定规模单精度矩阵乘法。config 为配置号，one 至 four 是四次耗时（每格0.01毫秒）。分别用前两次均值选型，后两次均值复验，各自按耗时升序、并列按配置号小者优先，从1排名。报选型第一的配置号 winner、它在复验的名次 rank、其复验耗时除以复验第一耗时再减1的 regret。报两个前100名单交集数 overlap，并在选型前100中求复验减选型耗时的均差 shift（毫秒）及正差数 slower。若 regret≤0.03 且 overlap≥80 才采用短测选型。判断并解释择优偏差、跨负载局限，设计独立计时复验。',
          '结合相对损失及名单重合判断。','说明从大量候选挑最短易选中偶然偏低的测量。','指出相同卡和固定规模的重测无法保证其他负载表现。','提出在额外负载或独立时段冻结策略重测，并与可比候选对照。')

    r = c.table(*src,'Block by all non-cache choices. Preserve manual caching flags and the four-run sum in hundredths of ms.',
                'block cacheA cacheB total',((v[1],v[5],v[6],sum(v[-4:])) for v in base))
    grid = defaultdict(dict)
    for i,a,b,y in r:
        grid[i][a,b]=y
    d = [(p[1,0]-p[0,0],p[1,1]-p[0,1],p[1,1]-p[0,0]) for p in grid.values() if len(p)==4]
    c.add(dict(blocks=len(d),alone=fmean(a for a,b,h in d)/400,withB=fmean(b for a,b,h in d)/400,
               interaction=fmean(b-a for a,b,h in d)/400,reversed=sum(a*b<0 for a,b,h in d),
               bothFaster=sum(h<0 for a,b,h in d)),
          '''with q as (select block,sum((2*cacheA-1)*(1-cacheB)*total) x,sum((2*cacheA-1)*cacheB*total) y,
          sum((cacheA+cacheB-1)*total) z from t group by block having count(distinct 2*cacheA+cacheB)=4)
          select count(*),avg(x)/400,avg(y)/400,avg(y-x)/400,sum(x*y<0),sum(z<0) from q''',
          '矩阵乘法缓存开关 cacheA 和 cacheB（1为开）。block 固定其他参数。total 是四次耗时之和，单位0.01毫秒。只用四组合齐全的块，按每次平均耗时（毫秒）比较。块内定义 X 为 B 关时 A 开减关，Y 为 B 开时 A 开减关。报块数 blocks、块等权的 X、Y、Y−X 均值 alone、withB、interaction，XY<0 的块数 reversed，以及双开严格快于双关的块数 bothFaster。若反向率超过10%就拒绝把 A 的效果视为方向固定。说明交互含义、均值掩盖现象和控制运行次序的复验办法。',
          '以完整块为分母判断反向率。','把交互解释成改变 B 后 A 的增量变化。','指出不同块可反向或相互抵消，平均效果不保证个别配置。','提出固定其他参数，随机或交错顺序对照开关组合复测。')

    r = c.table(*src,'Tile dimensions; retain four replicates in 0.01 ms.',
                'tileM tileN depth one two three four',((*v[2:5],*v[-4:]) for v in base))
    by = group(r,lambda v:v[:3])
    shares=[]
    for rows in by.values():
        shares.append((sum(min(v[3:])<=2000 for v in rows),sum(max(v[3:])<=2000 for v in rows),len(rows)))
    c.add(dict(cells=len(by),possible=sum(a for a,b,n in shares),reliable=sum(b for a,b,n in shares),
               weighted=sum(b for a,b,n in shares)/len(r),balanced=fmean(b/n for a,b,n in shares),
               empty=sum(a>0 and b==0 for a,b,n in shares)),
          '''with s as(select count(*) n,sum(min(one,two,three,four)<=2000) a,sum(max(one,two,three,four)<=2000) b
          from t group by tileM,tileN,depth) select count(*),sum(a),sum(b),sum(b)*1./sum(n),avg(b*1./n),sum(a>0 and b=0) from s''',
          '单精度矩阵乘法一次配置一行，one至four为相同配置四次耗时（每格0.01毫秒）。tileM、tileN、depth 三元组定义瓦片族，其他参数可能不同。限时20毫秒，等于算通过。报族数 cells，至少一次达标的配置数 possible、四次全达标数 reliable。对全达标率报配置等权 weighted、先按族算比例再族等权 balanced，及有候选至少一次达标却没有任何全达标配置的族数 empty。若单次最优放行者中未全达标者超过5%就否决最优次放行。说明两种抽取目标、四次通过的保证边界和上线前的尾部测试。',
          '以至少一次达标数为分母判断误放比例。','解释配置等权偏向配置较多的族，族等权对应先均匀抽族。','说明四次全过不保证未来每次都满足限时。','提出额外重复运行并统计超时比例或高分位数。')

    r = c.table(*src,'Orientations of rectangular tiles, first two kernel timings in hundredths of ms.',
                'tileM tileN first second',((v[2],v[3],v[7],v[8]) for v in base if v[2]!=v[3]))
    pairs = group(r,lambda v:v[:2])
    times = {k: fmean(a+b for _,_,a,b in z)/200 for k,z in pairs.items()}
    ratios = [v/times[n,m] for (m,n),v in times.items() if m>n]
    c.add(dict(pairs=len(ratios),faster=sum(x<1 for x in ratios),worst=max(ratios),
               equalRatio=fmean(ratios),totalRatio=sum(a+b for m,n,a,b in r if m>n)/sum(a+b for m,n,a,b in r if m<n)),
          '''with q as(select tileM m,tileN n,avg(first+second) x,sum(first+second) s from t group by m,n)
          select count(*),sum(a.x<b.x),max(a.x/b.x),avg(a.x/b.x),sum(a.s)*1./sum(b.s)
          from q a join q b on a.m=b.n and a.n=b.m where a.m>a.n''',
          '比较矩阵乘法长方形瓦片方向，tileM≠tileN，每行一种实现，first 和 second 是两次耗时（每格0.01毫秒）。对每个有序尺寸求全部实现全部次数的平均耗时，将互换尺寸的两个方向配对，取 R 为 M>N 方向均值除以 M<N 方向均值。报尺寸对数 pairs、R<1 数 faster、最大 R 值 worst、R 等权均值 equalRatio，另求两个方向总耗时之比 totalRatio（分子仍为 M>N）。若所有 R≤1.1 才允许只搜索 M>N。判断并解释总体比值与逐对平均不同的原因、未配对参数的影响及验证。',
          '用最坏尺寸对判断门槛。','说明总体比值受各尺寸的实现数或耗时规模影响。','指出其他参数组合不同会妨碍把差异归因于方向。','提出匹配其他实现参数或等价的受控转置复测。')

def optical(c):
    src = '449','optical_interconnection_network.csv'
    data = lines(*src)
    next(data)
    base = []
    for line in data:
        n,w,s,t,r,*v = line.replace(',','.').rstrip(';').split(';')
        base.append((n,w,s,int(t=='Asynchronous'),decimal_units(r,10),*v))
    p = 'nodes threads pattern async ratio '
    r = c.table(*src,'Normalize decimal separator. Asynchronous=1; ratio in tenths. Do not correct source anomalies.',
                p+'response busy',((*v[:5],*v[8:]) for v in base))
    bad = [v for v in r if not 0<=v[6]<=1 and 0<=v[5]<=1]
    fix = [b if not 0<=b<=1 and 0<=y<=1 else y for *_,y,b in r]
    c.add(dict(suspect=len(bad),profiles=len(set(v[:4] for v in bad)),raw=fmean(v[5] for v in r),
               exchanged=fmean(fix),excluded=fmean(v[5] for v in r if v not in bad),
               changed=sum((v[5]>1000)!=(x>1000) for v,x in zip(r,fix))),
          '''with a as(select *,busy not between 0 and 1 and response between 0 and 1 flag from t)
          select sum(flag),(select count(*) from (select distinct nodes,threads,pattern,async from a where flag)),
          avg(response),avg(case when flag then busy else response end),avg(case when not flag then response end),
          sum(flag and busy>1000) from a''',
          '光互连仿真表，response 为响应时间（周期），busy 为通道利用率（比例），nodes、threads、pattern、async 合定剖面，ratio 是传输与运行时间比的十倍。对 busy 不在[0,1]且 response 在[0,1]的行，仅作两列可能错位的敏感性分析。报可疑行数 suspect、涉及剖面数 profiles。报原样、仅可疑行对调两列、剔除可疑行三种情况下逐行平均响应时间 raw、exchanged、excluded，以及对调导致 response>1000 状态变化行数 changed。若任一方案比原均值相对偏离超过0.5%就暂停发布。说明聚集性、对调假设的不确定性和溯源办法。',
          '以原均值为基准按任一替代口径判断。','说明可疑行是否集中于特定剖面。','指出超出取值域不能单独证明列错位。','建议核查仿真日志、导出映射或复跑对应剖面。')

    r = c.table(*src,'Preserve all queue times in clock cycles; asynchronous=1; ratio in tenths.',
                p+'channel inlet',(v[:5]+v[6:8] for v in base))
    shifts=[]
    for rows in group(r,lambda v:v[:4]).values():
        wins=[i for *_,i,x,y in rows if x>=y]
        if wins:
            shifts.append((min(wins),any(i>min(wins) and x<y for *_,i,x,y in rows)))
    c.add(dict(total=len(set(v[:4] for v in r)),crossed=len(shifts),first=fmean(x for x,_ in shifts)/10,
               reversed=sum(z for _,z in shifts),early=sum(x<=5 for x,_ in shifts)),
          '''with a as(select *,min(case when channel>=inlet then ratio end) over
          (partition by nodes,threads,pattern,async) k from t),b as(select k,
          max(case when ratio>k and channel<inlet then 1 else 0 end) z from a group by nodes,threads,pattern,async)
          select count(*),count(k),avg(k)/10,sum(z),sum(k<=5) from b''',
          '光互连仿真，按 nodes、threads、pattern、async 分剖面，按传输/运行时间比 R=ratio/10 从小到大检查。channel、inlet 是通道和输入平均等待周期数。首次 channel≥inlet 视为转折，不插值。报总剖面数 total、有转折的剖面数 crossed、这些剖面的首次 R 均值 first、首次 R≤0.5 的剖面数 early、转折后任一更高 R 出现 channel<inlet 的剖面数 reversed。若 crossed/total≥0.9 且 reversed=0 才采用单一方向切换假设。解释队列竞争、未转折剖面的含义和加密仿真复核。',
          '同时检查转折覆盖率与反转。','提出传输变慢时通道积压或处理器到达负载改变的机制。','说明网格上未见转折不等于任何条件下都不会转折。','建议在临界区加密比值网格并复核两队列次序。')

    r = c.table(*src,'Processor utilization as a fraction, both queue times. Asynchronous=1; ratio in tenths.',
                p+'cpu channel inlet',(v[:8] for v in base))
    groups = group(r,lambda v:(v[0],*v[2:5]))
    front = []
    for rows in groups.values():
        front.append([w for _,w,*_,u,a,b in rows
                      if not any(v>=u and x+y<=a+b and (v>u or x+y<a+b) for *_,v,x,y in rows)])
    c.add(dict(cases=len(front),single=sum(len(z)==1 for z in front),size=fmean(map(len,front)),
               low=sum(4 in z for z in front),high=sum(10 in z for z in front),both=sum(4 in z and 10 in z for z in front)),
          '''with a as (select *,channel+inlet wait from t),b as(select count(*) n,max(threads=4) l,max(threads=10) h
          from a x where not exists(select 1 from a y where y.nodes=x.nodes and y.pattern=x.pattern and y.async=x.async
          and y.ratio=x.ratio and y.cpu>=x.cpu and y.wait<=x.wait and (y.cpu>x.cpu or y.wait<x.wait))
          group by nodes,pattern,async,ratio) select count(*),sum(n=1),avg(n),sum(l),sum(h),sum(l*h) from b''',
          '光互连仿真。固定 nodes、pattern、async、ratio 后选择线程数 threads。目标是 cpu 利用率越高越好，等待代价 channel+inlet（两类平均等待周期数之和）越小越好。若存在另一个线程数两项均不差且至少一项更优，剔除被支配者。报场景数 cases、只剩一个选项的场景数 single、平均保留个数 size、保留4线程、保留10线程及两者都保留的场景数 low、high、both。若10线程被剔除的场景不足5%可作为首个试验点。判断，解释为何未被支配不等于最优、等待之和不等于端到端延迟，给出实测设计。',
          '用10线程未保留的场景占比判断。','说明非支配解间仍需指定代价或约束。','指出等待之和可能遗漏传输、处理或请求路径差异。','提出固定工作负载对比线程设置的利用率与实际延迟。')

    r = c.table(*src,'Retain channel and input waiting time. Exclude neither workload. Asynchronous=1; ratio in tenths.',
                p+'inlet channel',((*v[:5],v[7],v[6]) for v in base))
    table = defaultdict(dict)
    for n,w,s,t,k,a,b in r:
        table[n,w,s,k][t]=a+b
    delta = defaultdict(list)
    for (n,w,s,k),v in table.items():
        delta[k].append(v[1]-v[0])
    cumulative=[fmean(delta[k]) for k in sorted(delta)]
    c.add(dict(pairs=len(table),uniform=fmean(cumulative),heavy=fmean(cumulative[-3:]),
               peak=max(cumulative),peakCode=cumulative.index(max(cumulative))+1,
               slower=sum(v[1]>v[0] for v in table.values())),
          '''with a as(select ratio,sum((2*async-1)*(channel+inlet)) d from t group by nodes,threads,pattern,ratio),
          b as(select ratio,avg(d) e from a group by ratio)
          select (select count(*) from a),avg(e),avg(case when ratio>=8 then e end),max(e),
          (select ratio from b order by e desc,ratio limit 1),(select sum(d>0) from a) from b''',
          '光互连工作负载仿真。async=1 为异步，0 为客户服务器。固定节点数 nodes、线程数 threads、空间模式 pattern 和比值编码 ratio（1至10，越高表示传输耗时相对越高）配对。代价为 inlet+channel 两类平均等待周期之和，差取异步减客户服务器。按编码先求配对均差，报配对总数 pairs、10个编码均差的等权均值 uniform、仅编码8至10的等权均值 heavy、编码均差最大值 peak 及对应编码 peakCode（并列取小）、所有配对中差为正的对数 slower。若两种权重下代价均不增加才推荐异步。判断并说明工作负载混合、相关性和真实流量验证。',
          '根据两种加权均差的正负判断。','说明不同传输比值的出现频率会影响总体结果。','指出同组配置的成对或重复仿真不宜当独立部署。','提出在相同实际流量或可比轨迹上对照重放两种模式。')

def bands(c):
    src = '692','data.csv'
    lineset = lines(*src)
    next(lineset)
    base = [x.split(',') for x in lineset]
    codes = {}
    r = c.table(*src,'Map exact printed geometry tokens to integer IDs. Flag scientific notation, keep all records.',
                'token exponent center width',((codes.setdefault(a,len(codes)+1),int('E' in a),b,d) for a,b,d in base))
    groups = group(r,lambda z:z[0])
    spans = [max(v[2] for v in vs)-min(v[2] for v in vs) for vs in groups.values()]
    c.add(dict(tokens=len(groups),exponential=sum(v[1] for v in r),mixed=sum(len(set(v[2:] for v in vs))>1 for vs in groups.values()),
               span=max(spans),rowsAffected=sum(len(vs) for vs,d in zip(groups.values(),spans) if d>100)),
          '''with s as(select token,count(*) n,sum(exponent) e,max(center)-min(center) d,max(width)-min(width) w
          from t group by token) select count(*),sum(e),sum(d>0 or w>0),max(d),sum(case when d>100 then n else 0 end) from s''',
          '二维超材料首带隙表。token 是按原几何字段的打印字符串精确分组的代号，exponent=1 表示原字段以科学计数法表示。center 和 width 为中心频率及宽度（Hz）。报不同代号数 tokens、科学计数行数 exponential、对应多个不同(center,width)组合的代号数 mixed、同代号内中心极差最大值 span，以及极差>100 Hz 的代号覆盖行数 rowsAffected。若 mixed>0 就否决直接用代号做唯一几何到响应映射。说明冲突可能原因、对按行拆训练集的影响，提出复核。',
          '依据代号冲突判断唯一映射。','提出有限精度导出合并了不同编码或其他合理冲突原因。','指出按行划分可能让相关或相同设计跨集合。','建议追溯完整精度的原始几何编码或单元图，逐一核对响应。')

    r = c.table(*src,'Number records by file order; frequency and width in Hz.',
                'record center width',((i,b,w) for i,(_,b,w) in enumerate(base,1)))
    margins = [(w/2-abs(b-1500)-50,i) for i,b,w in r]
    gap,i=max(margins,key=lambda v:(v[0],-v[1]))
    c.add(dict(nominal=sum(d>=0 for d,i in margins),robust=sum(d>=25 for d,i in margins),
               missed=sum(w>=100 and w/2<abs(b-1500)+50 for _,b,w in r),best=i,margin=gap),

          '''with a as(select record,width,min(1450-center+width/2.,center+width/2.-1550) m from t)
          select sum(m>=0),sum(m>=25),sum(width>=100 and m<0),(select record from a order by m desc,record limit 1),max(m) from a''',
          '每行一个弹性超材料候选，带隙视为 center±width/2 闭区间（Hz）。目标覆盖[1450,1550]。裕量为目标下界减带隙下界与带隙上界减目标上界中的较小者。报标称完整覆盖行数 nominal、中心可能任意漂移±25 Hz且宽不变时始终完整覆盖的行数 robust、仅看 width≥100 的误入行数 missed、最大标称裕量 margin 及其 record 编号 best（并列取小）。若稳健覆盖保留至少八成标称通过者才沿用标称筛选。判断并解释两侧约束、漂移假设局限及样件验证。',
          '比较稳健数与标称数的比例。','说明带宽达标仍可能因中心偏移漏掉目标一端。','指出真实制程也可能改变宽度或漂移超范围。','建议对不同实物样件测量带隙边缘或扫频核对全区间。')

    r = c.table(*src,'No deduplication. Printed band edges are not added: retain widths and central frequencies.',
                'width center',((w,b) for _,b,w in base))
    unique = set(r)
    wide = lambda t: 5*t[0]>=t[1]
    c.add(dict(records=len(r),distinct=len(unique),repeated=sum(k>1 for k in Counter(r).values()),
               raw=fmean(map(wide,r)),collapsed=fmean(map(wide,unique)),relative=fmean(w/b for w,b in unique),
               ratio=fsum(w for w,b in unique)/fsum(b for w,b in unique)),
          '''with a as(select width,center,count(*) n from t group by width,center)
          select sum(n),count(*),sum(n>1),sum(n*(width*5>=center))*1./sum(n),avg(width*5>=center),
          avg(width*1./center),sum(width)*1./sum(center) from a''',
          '弹性超材料表中 width 是首带隙宽度，center 是其中心，均 Hz。相对宽度为前者除以后者，≥0.2 算宽带。按两列数值完全相同归并做敏感性分析。报原行数 records、不同组合数 distinct、出现多次的组合数 repeated、原样及每组合只留一次的宽带比例 raw、collapsed。对归并表求相对宽度算术均值 relative 和宽度总和除以中心总和 ratio。两比例绝对差超过0.01即暂停按行估算设计命中率。解释两种权重、相同响应是否足以去重及怎样核实。',
          '用两宽带率的绝对差判断。','说明总和之比更偏重中心频率高的记录。','指出不同几何也可能给出相同响应，不能直接判重复。','建议结合真实设计标识或原模拟记录核对重复关系。')

    r = c.table(*src,'File row ID, first gap boundaries in Hz computed from original columns.',
                'record lower upper',((i,round(float(b)-float(w)/2,9),round(float(b)+float(w)/2,9)) for i,(_,b,w) in enumerate(base,1)))
    spans = sorted((max(500,a),min(3300,b)) for _,a,b in r if b>=500 and a<=3300 and b-a>=300)
    union = []
    for a,b in spans:
        if not union or a>union[-1][1]:
            union.append([a,b])
        else:
            union[-1][1]=max(union[-1][1],b)
    c.add(dict(kept=len(spans),segments=len(union),covered=fsum(b-a for a,b in union),
               longest=float(max(b-a for a,b in union)),summed=fsum(b-a for a,b in spans)),
          '''with a as(select max(lower,500) l,min(upper,3300) h,record from t where upper-lower>=300 and upper>=500 and lower<=3300),
          b as(select *,max(h) over(order by l,h,record rows between unbounded preceding and 1 preceding) prev from a),
          d as(select *,sum(prev is null or l>prev) over(order by l,h,record) g from b),
          u as(select max(h)-min(l) w from d group by g)
          select (select count(*) from a),count(*),sum(w),max(w),(select sum(h-l) from a) from u''',
          '弹性超材料首带隙 [lower,upper]（Hz）。仅用原宽度≥300且与[500,3300]相交的记录，再裁剪到该窗口。将有重叠或相接的区间合并，允许多重嵌套。报入选行数 kept、并集段数 segments、并集总宽 covered、最长连续段宽 longest、裁剪后不消重宽度之和 summed。若并集覆盖窗口至少90%才试做分频段选材目录。判断并解释重复覆盖、能否保证单个设计覆盖全窗口，提出目录验证。',
          '以窗口宽度为分母判断。','说明直接相加会重复计入重叠频段。','指出不同材料可分段覆盖不保证同一设计宽带。','提出分段核对候选并通过实验或独立计算复验带隙。')

def motor(c):
    src = '325','Sensorless_drive_diagnosis.txt'
    base=[]
    counts=Counter()
    for line in lines(*src):
        x=line.split()
        g=int(x[-1])
        counts[g]+=1
        base.append((g,counts[g],*(x[j-1] for j in (7,8,9,19,22,25,37,40,43,46))))
    r = c.table(*src,'Current feature columns 43 and 46 scaled to exact integers in ten-thousandths; keep original labels.',
                'label alpha beta',((v[0],decimal_units(v[-2],10000),decimal_units(v[-1],10000)) for v in base))
    cells=group(r,lambda v:v[1:])
    freq=[Counter(v[0] for v in z) for z in cells.values()]
    c.add(dict(keys=len(cells),ambiguous=sum(len(x)>1 for x in freq),exposed=sum(sum(x.values()) for x in freq if len(x)>1),
               worst=max(map(len,freq)),ceiling=sum(max(x.values()) for x in freq)/len(r),errors=sum(sum(x.values())-max(x.values()) for x in freq)),
          '''with a as(select alpha,beta,label,count(*) n from t group by alpha,beta,label),
          b as(select count(*) k,max(n) m,sum(n) s from a group by alpha,beta)
          select count(*),sum(k>1),sum((k>1)*s),max(k),sum(m)*1./sum(s),sum(s-m) from b''',
          '电机状态识别，label 是类别。alpha、beta 为两个原始电流特征各乘10000后的整数。只以这两个数值作查表键，每键固定输出一个类别。报键数 keys、多类别键数 ambiguous、这些多类别键覆盖行数 exposed、单键类别数最大值 worst。若已看全表标签，在本表上能达到的最大逐行正确率 ceiling 和最少错行数 errors 是多少？若上限不足0.90即否决此键方案。解释最优标签选择、上限能否外推和独立验证单位。',
          '根据正确率上限判断。','说明每键选最频繁类别使本表正确数最大。','指出使用本表标签的上限非独立预测能力。','建议冻结查表规则，用新电机、独立运行或未见工况组验证。')

    r=c.table(*src,'Class-local source order. Current feature 25 with no physical reinterpretation.',
              'label position score',((v[0],v[1],v[7]) for v in base))
    by=group(r,lambda t:t[0])
    cut={k:sorted(abs(x) for _,j,x in z if j<=3000)[2969] for k,z in by.items()}
    rates={k:fmean(abs(x)>cut[k] for _,j,x in z if j>3000) for k,z in by.items()}
    c.add(dict(low=min(cut.values()),high=max(cut.values()),rate=fmean(rates.values()),peak=max(rates.values()),
               worst=min(rates,key=lambda k:(-rates[k],k)),above=sum(v>.02 for v in rates.values())),
          '''with a as(select label,abs(score) x,row_number() over(partition by label order by abs(score)) j
          from t where position<=3000),b as(select t.label,x,avg(abs(score)>x) r from t join a using(label)
          where j=2970 and position>3000 group by t.label)
          select min(x),max(x),avg(r),max(r),(select label from b order by r desc,label limit 1),sum(r>0.02) from b''',
          '电机电流特征 score 采用原始数值尺度，position 为各 label 状态内原文件序号，从1开始，不保证是时间。对已知状态的记录质控，按状态用前3000条 |score| 从小到大第2970个作界限。锁定后对该状态余下记录统计严格超界比例。报最小和最大界限 low、high，状态等权超界率 rate、最大率 peak、对应状态 worst（并列取小号）及超2%的状态数 above。若任一状态超过2%就拒绝统一采用这套质控。说明序号切分局限、超界是否等于故障以及复验办法。',
          '以最大率或超限状态数判断。','指出原顺序切分无法单独证明时间漂移。','说明界外仅表示特征异常，不能直接断定故障。','提出在独立运行中按已知状态检查超界比例。')

    r=c.table(*src,'Current features 37 and 40, retained at published precision.',
              'label leftScore rightScore',((v[0],v[8],v[9]) for v in base))
    data=[(g,a>10,b>10) for g,a,b in r]
    flags=[a or b for g,a,b in data]
    rates=Counter(g for g,a,b in data if a or b)
    c.add(dict(left=sum(a for g,a,b in data),right=sum(b for g,a,b in data),joint=sum(a and b for g,a,b in data),
               union=sum(flags),expected=sum(a for g,a,b in data)*sum(b for g,a,b in data)/len(r),
               peakShare=max(rates.values())/sum(flags)),
          '''with s as(select label,sum(leftScore>10) a,sum(rightScore>10) b,sum(min(leftScore,rightScore)>10) z,
          count(*) n from t group by label)
          select sum(a),sum(b),sum(z),sum(a+b-z),sum(a)*1.*sum(b)/sum(n),max(a+b-z)*1./sum(a+b-z) from s''',
          '电机离线复核以同一信号片段的两个特征 leftScore、rightScore 各自严格大于10（原始尺度）为标记。按行报各自命中数 left、right，同时命中 joint、任一命中 union、假设两标记独立按总体边际率推得的同时命中期望数 expected，及任一命中行中最大单一状态 label 所占比例 peakShare。若 joint 超过 expected 两倍则否决独立近似。解释总体依赖能否证明状态内依赖、双标记规则的代价，并给出分层验证。',
          '对照同时命中数与独立期望的两倍。','说明各状态边际率不同可造成总体相关。','解释要求同时命中会排除仅一项命中的记录，可能漏掉真实异常。','提出按状态分别比较实际与独立预期共现或等价分层检验。')

    r=c.table(*src,'Original current features 7–9, scaled by 1e6 and rounded to nearest integer, ties to even.',
              'label a b c',((v[0],*(round(float(z)*1e6) for z in v[2:5])) for v in base))
    gaps=[(k,max(a,b,d)-min(a,b,d),abs(2*a-b-d)) for k,a,b,d in r]
    big=Counter(k for k,t,e in gaps if e>60)
    c.add(dict(rangeMean=fmean(t for k,t,e in gaps),large=sum(t>60 for k,t,e in gaps),
               mae=fmean(e for k,t,e in gaps)/3,fail=sum(big.values()),peak=max(big.values()),
               pctl=sorted(e for k,t,e in gaps)[ceil(.99*len(gaps))-1]/3),
          '''with g as(select label,max(a,b,c)-min(a,b,c) s,abs(3*a-(a+b+c)) e from t),
          q as(select *,row_number() over(order by e) j from g)
          select avg(s),sum(s>60),avg(e)/3,sum(e>60),(select max(x) from (select sum(e>60) x from g group by label)),
          (select e/3. from q where j=(99*(select count(*) from t)+99)/100) from q''',
          '为压缩电机测量记录，考虑用特征 a 代替三特征 a、b、c 的行均值。输入已按原尺度乘百万取整，以下均在表内尺度计算。报行内极差的平均 rangeMean、极差>60 的行数 large。对 a 与行均值的绝对差求均值 mae、>20的行数 fail、单个状态 label 内最多的这种行数 peak，以及全体绝对差升序第 ceil(0.99×总行数) 个 pctl。若 pctl≤20 才试行压缩。说明极差与代替误差的区别、为何不保证下游识别质量及如何验证。',
          '用绝对差高分位数判断。','说明极差取决于两端，a 可能靠近均值，故两种超限不等价。','指出小的数值偏移也可能使临界预测变类或破坏有用差异。','建议在独立记录上比较替代前后的识别结果或识别误差。')

def hulls(c):
    src='243','yacht_hydrodynamics.data'
    ids={}
    base=[]
    for line in lines(*src):
        *dims,x,y=line.split()
        h=ids.setdefault(tuple(map(float,dims)),len(ids)+1)
        base.append((h,decimal_units(x,1000),decimal_units(y,100),*dims))
    r=c.table(*src,'Map five hull coefficients to a key. Froude number times 1000, resistance times 100.',
              'hull speed resistance', (v[:3] for v in base))
    lookup={(h,x):y for h,x,y in r}
    err=[(h,x,lookup[h,x-25]+lookup[h,x+25]-2*y) for h,x,y in r if x%50==0 and x<450]
    c.add(dict(held=len(err),bias=fmean(e for h,x,e in err)/200,mae=fmean(abs(e) for h,x,e in err)/200,
               fast=fmean(abs(e) for h,x,e in err if x>=350)/200,over=sum(abs(e)>200 for h,x,e in err),
               affected=len({h for h,x,e in err if abs(e)>200})),
          '''with a as(select hull,speed,(lag(resistance) over w+lead(resistance) over w)/2.-resistance e
          from t window w as (partition by hull order by speed))
          select count(*),avg(e)/100,avg(abs(e))/100,avg(case when speed>=350 then abs(e) end)/100,
          sum(abs(e)>100),count(distinct case when abs(e)>100 then hull end) from a where speed%50=0 and speed<450''',
          '帆船试验。hull 标记船形，speed 为弗劳德数乘1000，resistance 为无量纲剩余阻力指标乘100。拟省去 speed 为150、200、250、300、350、400 的试验，同船形用左右相距25的两实测点线性插值。误差取插值减实测，换回原阻力单位。报省测点数 held、误差均值 bias、平均绝对误差 mae、省测点中 speed≥350 的平均绝对误差 fast、绝对误差>1的点数 over 及所涉船形数 affected。若 mae≤0.5 且 over≤5 才批准。说明曲率影响、同船形相关和独立复验。',
          '结合两项条件判断。','说明向上凸起或下凹等非线性导致弦线偏离实测。','指出同一船形不同测点非独立船形样本。','建议在新增船形或独立试验中保留完整速度网格检验插值。')

    r=c.table(*src,'Number geometry in original order. Unscaled Froude and resistance.',
              'hull froude drag',((h,x/1000,y/100) for h,x,y,*_ in base))
    groups=group(r,lambda v:v[0])
    areas={}
    for h,z in groups.items():
        q=sorted(z)
        areas[h]=sum((b-a)*(y+x)/2 for (_,a,x),(_,b,y) in zip(q,q[1:]))
    best=min(areas,key=lambda h:(areas[h],h))
    top=min((y,h) for h,x,y in r if x==.45)[1]
    c.add(dict(choice=best,integral=areas[best],fastestChoice=top,penalty=areas[top]/areas[best]-1,
               wins=sum(y==min(v for _,f,v in r if f==x) for h,x,y in r if h==best)),
          '''with a as(select hull,froude,drag,lag(froude) over w x,lag(drag) over w y,
          min(drag) over(partition by froude) low from t window w as (partition by hull order by froude)),
          b as(select hull,sum((drag+y)*(froude-x)/2.) val,sum(drag=low) wins,max(case when froude=.45 then drag end) peak
          from a group by hull), j as(select * from b order by val,hull limit 1),k as(select * from b order by peak,hull limit 1)
          select j.hull,j.val,k.hull,k.val/j.val-1,j.wins from j,k''',
          '帆船试验 hull 为船形，froude 为弗劳德数，drag 为无量纲剩余阻力指标。每船形在全区间用相邻点梯形法对 drag 按 froude 积分。报积分最小船形 choice、其积分 integral、在最高 froude 时 drag 最小船形 fastestChoice（选船并列均取小号），后者积分相对前者的增量比例 penalty，以及 choice 在各速度点中并列或独占最低阻力的点数 wins。若 penalty≤0.01 允许只按最高速度点选船。解释积分的工况权重、是否等于实际能耗和验证设计。',
          '按积分相对损失判断单点选型。','说明积分按速度区间宽度加权，未考虑实际运行时长分布。','指出阻力积分还缺速度与功率转换或推进效率等，不能直接代表能耗。','建议按实际工况谱比较候选阻力、功率或能耗。')

    r=c.table(*src,'Two Froude settings. Equal-weight hull comparison, drag on original scale.',
              'hull speed drag',((h,x,y/100) for h,x,y,*_ in base if x in [325,450]))
    vals={(h,x):y for h,x,y in r}
    groups=sorted({h for h,_,_ in r})
    checks=[(vals[i,325]-vals[j,325],vals[i,450]-vals[j,450]) for i in groups for j in groups if i<j]
    good=sum(a*b>0 for a,b in checks)
    bad=sum(a*b<0 for a,b in checks)
    c.add(dict(total=len(checks),ties=len(checks)-good-bad,aligned=good,inversions=bad,
               concordance=(good-bad)/(good+bad),clear=sum(a*b<0 and round(abs(a),2)>0.50 for a,b in checks)),
          '''with a as(select hull,sum(case when speed=325 then drag end) x,sum(case when speed=450 then drag end) y
          from t group by hull),b as(select round(l.x-r.x,2) d,round(l.y-r.y,2) e from a l join a r on l.hull<r.hull)
          select count(*),sum(d*e=0),sum(d*e>0),sum(d*e<0),avg(case when d*e>0 then 1 when d*e<0 then -1 end),
          sum(d*e<0 and abs(d)>0.5) from b''',
          '按帆船船形 hull 比较 speed=325 和450（弗劳德数的千倍）的无量纲剩余阻力 drag。对每个不同船形无序对，按两速度下阻力差是否同号判序。报总对数 total、任一速度并列的对数 ties，去掉并列后的同序数 aligned、反序数 inversions、(同序数减反序数)除以两者之和 concordance，以及反序中325时差的绝对值严格大于0.50的对数 clear。若反序在非并列对中超过10%就拒绝中速替代高速排序。判断，说明接近并列时的风险、配对依赖和复验。',
          '用非并列对为分母判断。','指出小差距易受测量误差或舍入影响而翻转。','说明不同对可能共享船形并非独立。','建议独立重复测量两速度点，复核排序稳定性或误差影响。')

    r=c.table(*src,'Keep exact matched contrasts in buoyancy position including all four remaining geometry coefficients.',
              'position prism length beam aspect speed drag',((*v[3:],v[1],v[2]/100) for v in base if float(v[3]) in (0,-5)))
    pairs=group(r,lambda v:v[1:5])
    stats=[]
    for z in pairs.values():
        table={(p,x):y for p,*_,x,y in z}
        ds=[table[-5,x]-table[0,x] for x in range(125,451,25) if (0,x) in table and (-5,x) in table]
        if len(ds)==14:
            stats.append(ds)
    c.add(dict(matches=len(stats),points=sum(map(len,stats)),mean=fmean(fmean(x) for x in stats),
               low=fmean(fmean(x[:4]) for x in stats),high=fmean(fmean(x[-4:]) for x in stats),
               mixed=sum(min(x)<0<max(x) for x in stats)),
          '''with z as(select a.prism,a.length,a.beam,a.aspect,a.speed,a.drag-b.drag d from t a join t b
          using(prism,length,beam,aspect,speed) where a.position=-5 and b.position=0),
          s as(select count(*) n,avg(d) m,avg(case when speed<=200 then d end) l,avg(case when speed>=375 then d end) h,
          min(d)<0 and max(d)>0 mix from z group by prism,length,beam,aspect having count(distinct speed)=14)
          select count(*),sum(n),avg(m),avg(l),avg(h),sum(mix) from s''',
          '帆船浮心位置系数 position 取−5与0。其余几何系数 prism、length、beam、aspect 完全匹配才成一对，且两船形都须有 speed=125至450步长25的全14点（弗劳德数乘1000）。同速无量纲阻力 drag 作−5减0。报完整船形对数 matches、成对速度点数 points、全部差值均值 mean、speed≤200和≥375时的差值均值 low、high，同一船形对中兼有严格正与负差的对数 mixed。只要 mixed>0 就不声称调整浮心始终同向。解释速度效应、可外推的几何范围和验证方案。',
          '以同对内正负并存判断。','解释同几何下位置效应可能随速度改变。','说明只覆盖完全匹配的有限几何组合。','建议控制其余几何系数，在新增组合下跨速度对照测量。')

def processors(c):
    src='29','machine.data'
    vendors={}
    base=[]
    for i,line in enumerate(lines(*src),1):
        brand,name,*v=line.split(',')
        base.append((i,vendors.setdefault(brand,len(vendors)+1),*map(int,v)))
    r=c.table(*src,'Code vendors by first appearance. Published and article-estimated relative CPU scores.',
              'brand measured estimate',((v[1],*v[-2:]) for v in base))
    dist=group(r,lambda v:v[2])
    cut={e:median(v[1] for v in z) for e,z in dist.items()}
    c.add(dict(levels=len(dist),reused=sum(len(v)>1 for v in dist.values()),
               conflicted=sum(len(set(y for _,y,_ in z))>1 for z in dist.values()),
               spread=max(max(v[1] for v in z)-min(v[1] for v in z) for z in dist.values()),
               raw=fmean(abs(e-y) for _,y,e in r),floorError=fmean(abs(cut[e]-y) for _,y,e in r)),
          '''with q as(select *,row_number() over(partition by estimate order by measured) i,
          count(*) over(partition by estimate) n from t),
          a as(select estimate,count(*) k,max(measured)-min(measured) d,
          avg(case when i between (n+1)/2 and (n+2)/2 then measured end) m from q group by estimate)
          select count(*),sum(k>1),sum(d>0),max(d),(select avg(abs(estimate-measured)) from t),
          (select avg(abs(m-measured)) from t join a using(estimate)) from a''',
          '旧处理器表中 measured 为公布相对性能分、estimate 为文献给出的估计分，brand 为厂商。报估计分不同取值数 levels、对应多行的取值数 reused、对应多个不同公布分的取值数 conflicted，同估计分内公布分最大极差 spread。求原估计逐行平均绝对误差 raw。允许看全表后按估计分各自重定一个常数，求能实现的最小逐行平均绝对误差 floorError。若下界仍超过10分就否决仅用估计分校准。解释绝对损失下的常数选择、样本内偏差及跨厂商验证。',
          '据可达误差下界判断。','说明条件中位数或等价最优位置使绝对偏差和最小。','指出同表拟合和评估可能乐观。','建议整厂商留出并仅用训练厂商拟合校准规则。')

    r=c.table(*src,'Maximum memory in kilobytes and CPU cycle time in nanoseconds; performance by computer model.',
              'model cycle memory score',((v[0],v[2],v[4],v[-2]) for v in base))
    count=[]
    for i,a,b,s in r:
        comps=[(t,j) for j,x,y,t in r if x<=a and y>=b and (x<a or y>b)]
        count.append((i,len(comps),sum(t<s for t,_ in comps),max([0]+[s-t for t,_ in comps])))
    c.add(dict(pairs=sum(v[1] for v in count),exceptions=sum(v[2] for v in count),
               models=sum(v[2]>0 for v in count),worst=max(v[3] for v in count),
               victim=min(v[0] for v in count if v[3]==max(x[3] for x in count))),
          '''with d as(select b.model m,b.score-a.score e from t a join t b on a.cycle<=b.cycle and a.memory>=b.memory
          and (a.cycle<b.cycle or a.memory>b.memory)) select count(*),sum(e>0),count(distinct case when e>0 then m end),
          max(e),(select m from d order by e desc,m limit 1) from d''',
          '处理器预筛，model 是型号编号，cycle 是机器周期（纳秒），memory 为最大内存（KB），score 为公布相对性能分。若 A 的周期不长于 B、内存不小于 B 且至少一项严格更好，就认为 B 可被 A 替换。报符合条件的有序对数 pairs、其中 A 得分严格更低的反例数 exceptions、涉及不同 B 数 models、反例中 B 分减 A 分的最大值 worst 及相应 B 编号 victim（并列取小）。若反例比例超过2%或最大损失超过100分就否决。解释硬件混杂、成对统计依赖和替换复核。',
          '按反例率或最大损失任一越界判断。','举出周期与内存之外影响得分的因素，如缓存或架构。','指出同型号可参与多对，比较并非独立。','建议固定相同实际工作负载对候选型号复测。')

    r=c.table(*src,'First-appearance vendor key, published performance and article estimate.',
              'model brand measured estimate',((i,b,y,e) for i,b,*_,y,e in base))
    by=group(r,lambda v:v[1])
    choices=[min(z,key=lambda v:(-v[3],v[0])) for z in by.values() if len(z)>=3]
    loss=[(max(v[2] for v in by[b]),y) for i,b,y,e in choices]
    c.add(dict(vendors=len(loss),hits=sum(a==b for a,b in loss),tied=sum(sum(v[3]==e for v in by[b])>1 for i,b,y,e in choices),
               meanLoss=fmean(1-b/a for a,b in loss),pooledLoss=1-sum(b for a,b in loss)/sum(a for a,b in loss),
               worst=max(1-b/a for a,b in loss)),
          '''with q as(select *,count(*) over(partition by brand) n,max(measured) over(partition by brand) y,
          count(*) over(partition by brand,estimate) k,row_number() over(partition by brand order by estimate desc,model) j from t)
          select count(*),sum(measured=y),sum(k>1),avg(1-measured*1./y),1-sum(measured)*1./sum(y),
          max(1-measured*1./y) from q where n>=3 and j=1''',
          '厂商 brand 内至少有3款型号 model 才入选。每厂商选文献估计分 estimate 最大者（并列取最小型号编号），选择损失为1减入选型号公布相对性能分 measured 除以本厂商最高公布分。报厂商数 vendors、损失为0的厂商数 hits、最高估计分并列的厂商数 tied、厂商等权损失 meanLoss、1减各入选分之和除以各厂商最高分之和 pooledLoss、最大损失 worst。若均损≤0.05且最坏≤0.20才允许用估计分选型（均损指厂商等权）。判断，解释并列风险、两种汇总的差别和未来机型验证。',
          '联合厂商均损和最坏损失判断。','指出并列估计下按编号选择可能错失最高实分。','说明合计之比给最高公布分大的厂商更大权重。','建议预先锁定规则，在新机型全量基准测试中复核入选与最优分。')

def nist(key):
    text=(RAW/(key+'.DAT')).read_text(encoding='ascii')
    return [z.split() for z in text.splitlines()[25:] if z.strip()]


def resistor(c):
    src='DZIUBA1','DZIUBA1.DAT'
    base=[]
    for m,d,y,v in nist(src[0]):
        stamp=date(1900+int(y),int(m),int(d))
        base.append(((stamp-date(1980,1,1)).days,stamp.year,stamp.month,decimal_units(v,10000)))
    r=c.table(*src,'Elapsed calendar day from 1980-01-01 and reading times 10000.',
              'day reading',((t,x) for t,_,_,x in base))
    series=group(r,lambda v:v[0])
    daily={d:fmean(x for _,x in z) for d,z in series.items()}
    df=len(r)-len(daily)
    within=sqrt(fsum((x-daily[d])**2 for d,x in r)/df)
    steps=[daily[d+1]-v for d,v in daily.items() if d+1 in daily]
    c.add(dict(days=len(daily),multiple=sum(len(z)>1 for z in series.values()),df=df,within=within,
               pairs=len(steps),across=sqrt(fmean(x*x for x in steps)/2)),
          '''with s as(select day,avg(reading) m,count(*) n,sum(1.*reading*reading) q from t group by day),
          a as(select count(*) k,sqrt(avg((b.m-a.m)*(b.m-a.m))/2) y from s a join s b on b.day=a.day+1)
          select count(*),sum(n>1),sum(n-1),sqrt(sum(q-n*m*m)/sum(n-1)),(select k from a),(select y from a) from s''',
          '标准电阻读数 reading 为原表数值乘10000，以下保留此尺度，day 为日历日序号。先按日求均值。报独立日期数 days、有多次读数的日期数 multiple、日内合并自由度 df=Σ(n日−1)，以及日内标准差 within=根号下(所有原读数与其日均值偏差的平方和/df)。仅相差一个日历日的两日均值求差，报对数 pairs、差的平方均值除以2后开根的 across。若 across/within 在[0.9,1.1]外就拒绝两者互换。说明因子2的前提、日均和单次读数区别及复验。',
          '比较两种尺度之比与区间。','解释独立同方差读数之差方差为单次的两倍。','说明每日重复次数不一或日均削弱随机波动。','建议在重复次数一致、日期可比的条件下独立复测。')

    r=c.table(*src,'Calendar order reconstructed from date. Keep duplicates with file-order ID. Reading times 10000.',
              'rowidSource day reading',((j,t,x) for j,(t,_,_,x) in enumerate(base,1)))
    dates=sorted(group(r,lambda v:v[1]).items())
    means=[(d,fmean(v[2] for v in z)) for d,z in dates]
    gaps=[(e-d,(x+y)/2) for (d,x),(e,y) in zip(means,means[1:])]
    c.add(dict(rangeDays=means[-1][0]-means[0][0],longest=max(d for d,_ in gaps),
               daily=fmean(x for d,x in means),calendar=fsum(d*x for d,x in gaps)/sum(d for d,x in gaps),
               distant=sum(d for d,x in gaps if d>7),shortOnly=fsum(d*x for d,x in gaps if d<=7)/sum(d for d,x in gaps if d<=7)),
          '''with d as(select day,avg(reading) x from t group by day),
          g as(select x,lead(day) over(order by day)-day h,lead(x) over(order by day) y from d)
          select sum(h),max(h),avg(x),sum((x+y)*h)/2/sum(h),sum(case when h>7 then h else 0 end),
          sum(case when h<=7 then h*(x+y) end)/2/sum(case when h<=7 then h end) from g''',
          '标准电阻 reading 为原表值乘10000，沿用该尺度。rowidSource 仅为文件序号。按日历日 day 求日均值后排序。报首末相隔天数 rangeDays、相邻观测最大间隔 longest、观测日均值的算术平均 daily。用相邻日均点按时间线性插值，报梯形积分除以首末时间跨度的 calendar、间隔超过7天的各段完整时长之和 distant，另报只保留间隔≤7天的原相邻段后积分和除以保留时长的 shortOnly。若 |daily−calendar|>50 就不以观测日均值代表时间均值。解释观测频率偏差、删长段的局限及复核。',
          '按两均值之差的绝对值判断。','说明观测日等权偏向采样更密时期。','说明删长段改变覆盖时段，不能证明缺测期间的真实水平。','建议等间隔加密测量、独立连续记录或保留完整区间验证。')

    r=c.table(*src,'Calendar year and month extracted, reading times 10000.',
              'year month reading',((y,m,x) for t,y,m,x in base))
    years=group(r,lambda v:v[:2])
    monthly={k:fmean(v[-1] for v in rows) for k,rows in years.items()}
    step=fmean(monthly[1984,m]-monthly[1983,m] for m in range(1,13))
    residuals=[monthly[1984,m]-v for (y,m),v in monthly.items() if y==1985]
    c.add(dict(months=len(residuals),adjustment=step,baseline=fmean(map(abs,residuals)),
               corrected=fmean(abs(v+step) for v in residuals),bias=fmean(residuals)+step,
               wins=sum(abs(x+step)<abs(x) for x in residuals)),
          '''with a as(select year,month,avg(reading) x from t group by year,month),
          d as(select avg(b.x-a.x) s from a join a b using(month) where a.year=1983 and b.year=1984),
          v as(select a.x-b.x e,s from a join a b using(month) cross join d where a.year=1984 and b.year=1985)
          select count(*),avg(s),avg(abs(e)),avg(abs(e+s)),avg(e+s),sum(abs(e+s)<abs(e)) from v''',
          '标准电阻历史读数 reading 已乘10000，不再换算。按 year、month 直接对原行求月均值。只用1984年与1983年相同月份的均值差（新减旧）等权平均作年度调整量 adjustment。对1985年每个有记录月份预测月均值，基线为上年同月均值，修正法为基线加 adjustment。报验证月数 months，两法逐月平均绝对误差 baseline、corrected，修正法预测减实际的均差 bias 及其绝对误差严格更小的月数 wins。若修正法平均绝对误差至少降低一半则继续跟踪。解释同月配对、缺月或不完整月份局限，提出不泄漏的后续验证。',
          '按相对误差改善判断。','指出同月比较有助于控制可重复的季节变化。','说明观测月份或月内采样不完整限制全年外推。','提出仅用过去数据定规则、留出后续月份或年份再验证。')

def mass(c):
    src='MASS','MASS.DAT'
    base=[(j,float(t),decimal_units(y,100000)+1950000,decimal_units(s,100000))
          for j,(t,_,y,_,s,_) in enumerate(nist(src[0]),1)]
    r=c.table(*src,'Offset check value by +19.5; scale value and residual SD by 100000.',
              'run offset sigma',((i,y,s) for i,t,y,s in base))
    weights=[1/s**2 for i,y,s in r]
    w=fsum(weights)
    j=weights.index(max(weights))
    c.add(dict(plain=fmean(y for i,y,s in r),adjusted=fsum(y/s**2 for i,y,s in r)/w,
               effective=w*w/fsum(v*v for v in weights),leader=r[j][0],share=weights[j]/w,
               removed=fsum(y/s**2 for k,(i,y,s) in enumerate(r) if k!=j)/(w-weights[j])),
          '''with z as(select *,1./(sigma*sigma) w,row_number() over(order by sigma,run) p from t)
          select avg(offset),sum(w*offset)/sum(w),sum(w)*sum(w)/sum(w*w),max(case when p=1 then run end),
          max(w)/sum(w),sum(case when p>1 then w*offset end)/sum(case when p>1 then w end) from z''',
          '同一质量核查标准的记录，offset=(核查值+19.5)×100000，sigma 为残差标准差乘100000，每次仅3个自由度。以下沿用表内尺度。报 offset 算术均值 plain、按 w=1/sigma² 加权均值 adjusted、权重有效样本数 effective=(Σw)²/Σw²、最大权重 run 号 leader（并列取小）、它的权重占比 share，及去掉这一行的加权均值 removed。若 effective 不到行数一半则暂缓采用权重方案。解释权重集中、残差方差的假设及如何验证。',
          '按有效数占行数比例判断。','指出极小的标准差会取得很大权重。','说明残差方差不一定代表核查值误差方差，或小自由度估计不稳定。','建议独立重复校准核实方差或对照权重方案的样本外误差。')

    r=c.table(*src,'Fractional year index. Shift check values by +19.5 and scale both measurements by 100000.',
              'year offset sigma',((t,y,s) for _,t,y,s in base))
    train=[y for t,y,s in r if t<85]
    mu=fmean(train)
    sd=sqrt(variance(train))
    pooled=sqrt(fmean(s*s for t,y,s in r if t<85))
    later=[(abs(y-mu)>2*sd,abs(y-mu)>2*pooled) for t,y,s in r if t>=85]
    c.add(dict(reference=mu,spread=sd,pooled=pooled,checks=len(later),
               between=sum(a for a,b in later),within=sum(b for a,b in later),changed=sum(a!=b for a,b in later)),
          '''with a as(select avg(offset) u,sqrt((sum(offset*offset)-sum(offset)*avg(offset))/(count(*)-1)) x,
          sqrt(avg(sigma*sigma)) y from t where year<85),
          b as(select *,abs(offset-u)>2*x p,abs(offset-u)>2*y q from t,a where year>=85)
          select min(u),min(x),min(y),count(*),sum(p),sum(q),sum(p!=q) from b''',
          '同一标准件质量核查。year 是小数年代码，offset 为核查值平移后放大10万倍，sigma 为同倍放大的单次残差标准差，以下均用表内尺度。仅用 year<85 建基准，报 offset 均值 reference、样本标准差 spread（分母n−1）、sigma 平方均值开根 pooled。对 year≥85，若偏离基准均值的绝对值严格超过两倍所用标准差即标记。报验证行数 checks、用 spread 与 pooled 时各自的标记数 between、within 和两规则不一致数 changed。若分歧超过验证行10%则不可互换。解释变异来源、无真值的局限和复验。',
          '按验证分歧比例判断。','区分跨次核查波动与单次内部残差。','指出标记更多不能证明检出更准或全部为真异常。','建议用独立核查或有已知状态的对照比较两种规则。')

    r=c.table(*src,'Scalar year code and original run order. Shift and scale check value as in i27.',
              'run year offset',((i,t,y) for i,t,y,s in base))
    mu=fmean(y for i,t,y in r if t<85)
    seq=[(i,y) for i,t,y in r if t>=85]
    err=0.
    smoothed=[]
    for i,y in seq:
        err=.2*(y-mu)+.8*err
        smoothed.append((i,err))
    alert=[i for i,z in smoothed if z>4000]
    c.add(dict(center=mu,first=min(alert) if alert else -1,alarms=len(alert),peak=max(z for i,z in smoothed),
               endValue=smoothed[-1][1],raw=sum(y-mu>4000 for i,y in seq)),
          '''with recursive a as(select avg(offset) m from t where year<85),
          b as(select run,offset-m d,m from t,a where year>=85),
          f(i,z) as(select min(run)-1,0. from b union all select run,(4*z+d)/5. from f join b on run=i+1)
          select min(m),coalesce(min(case when z>4000 then run end),-1),sum(z>4000),max(z),
          (select z from f order by i desc limit 1),sum(d>4000) from f join b on run=i''',
          '质量核查过程。offset 为平移放大后的核查值，沿用表内尺度。用 year<85 的 offset 均值作 center，之后仅处理 year≥85 的行。按 run 递增、同小数年也逐行处理。起始 Z=0，每次更新为0.8×上次Z+0.2×(offset−center)。更新后 Z>4000 即标记，不重置。报首次标记的原 run 编号 first（无则−1）、标记总次数 alarms、验证期更新后最大值 peak 与末值 endValue，以及只看 offset−center>4000 的次数 raw。若平滑后标记至少10次则安排漂移复查。解释平滑的时间特性、连续标记与独立事件区别，提出核查。',
          '按平滑后标记数判断。','说明历史记忆会抑制单点波动或导致跟踪滞后。','指出相邻平滑值共享历史，连续标记可能来自同一偏移。','提出用独立标准件、复测或设备记录核查偏移。')

def gears(c):
    src='GEAR','GEAR.DAT'
    base=[(i,int(float(b)),decimal_units(x,1000)-1000) for i,(x,b) in enumerate(nist(src[0]),1)]
    r=c.table(*src,'Diameter deviation relative to 1, multiplied by 1000, grouped by batch.',
              'batch deviation',((b,y) for i,b,y in base))
    batches=group(r,lambda z:z[0])
    means={b:fmean(y for _,y in z) for b,z in batches.items()}
    require(set(map(len,batches.values()))=={10},'balanced ANOVA')
    msb=10*variance(means.values())
    msw=fmean(variance(y for b,y in z) for z in batches.values())
    rho=(msb-msw)/(msb+9*msw)
    c.add(dict(between=msb,within=msw,rho=rho,factor=1+9*rho,effective=len(r)/(1+9*rho)),
          '''with a as(select batch,sum(deviation) s,sum(deviation*deviation) q from t group by batch),
          b as(select (avg(s*s)-avg(s)*avg(s))/9. x,sum(q-s*s/10.)/90. y from a)
          select x,y,(x-y)/(x+9*y),10*x/(x+9*y),10*(x+9*y)/x from b''',
          '齿轮偏差 deviation=(直径−1)×1000，同 batch 同批，每批10件。按单因素平衡方差分析求批间均方 between（10倍批均值的样本方差）、批内均方 within（批内样本方差的均值）。估计组内相关 rho=(between−within)/(between+9×within)，不截断。报均值方差膨胀因子 factor=1+9rho 及近似有效件数 effective=总数/factor。若 factor>1.25 就不沿用逐件独立的误差估计。说明共享因素、模型假设和相同样本量下的改进抽样。',
          '依据膨胀因子作判断。','提出同批共同工况、原料或设备等共享波动来源。','指出估算依赖批间独立、可交换相关或共同方差等假设之一。','建议固定总量增加独立批次，每批抽更少件。')

    r=c.table(*src,'Batch and item key. Absolute deviations in thousandths from the nominal diameter 1.',
              'piece batch distance',((i,b,abs(y)) for i,b,y in base))
    counts=Counter(b for i,b,d in r if d>10)
    risks=[]
    for b in sorted({b for _,b,_ in r}):
        q=10-counts[b]
        risks.append(q*(q-1)*(q-2)/720)
    c.add(dict(defective=sum(counts.values()),badBatches=len(counts),accepted=sum(risks),
               escapes=sum(risks)-(len(risks)-len(counts)),missRate=(sum(risks)-len(risks)+len(counts))/len(counts),
               worst=max(q for q in risks if q<1)),
          '''with a as(select batch,sum(distance<=10) k from t group by batch),
          p as(select x.batch,avg(x.distance<=10 and y.distance<=10 and z.distance<=10) r from t x
          join t y on x.batch=y.batch and x.piece<y.piece join t z on z.batch=y.batch and y.piece<z.piece group by x.batch)
          select sum(10-k),sum(k<10),sum(r),sum((k<10)*r),avg(case when k<10 then r end),
          max(case when k<10 then r end) from a join p using(batch)''',
          '把每批10件视为完整小批，distance 为相对标称的绝对偏差（千分之一单位），>10为不合格。每个 batch 独立、等可能无放回抽3件，三件均合格就接收整批。piece 为件号。报不合格件数 defective、至少有一件不合格的批数 badBatches。用精确概率求预计接收批数 accepted、预计接收坏批数 escapes、坏批等权平均和最大漏放概率 missRate、worst。若 missRate≤0.20 才采用。说明有限总体概率、坏件分布影响及如何验证大批场景。',
          '依据平均坏批漏放率判断。','给出超几何、逐次条件概率或等概率枚举的解释。','说明坏件少的坏批更易漏检或集中分布会影响漏放。','建议按真实批量及缺陷数复算、仿真或与全检对照。')

    r=c.table(*src,'Original order, batch, and diameter in thousandths.',
              'piece batch diameter',((i,b,1000+y) for i,b,y in base))
    bounds=group(r,lambda z:z[1])
    vals=[]
    for batch in bounds.values():
        nums=[sum(990<=d-k<=1010 for _,_,d in batch) for k in range(-3,4)]
        vals.append((nums[3],min(nums),max(nums),sum(993<=d<=1007 for _,_,d in batch)))
    c.add(dict(nominal=sum(x for x,y,z,w in vals),worst=sum(y for x,y,z,w in vals),
               best=sum(z for x,y,z,w in vals),guaranteed=sum(w for x,y,z,w in vals),
               stable=sum(y==z for x,y,z,w in vals),atRisk=sum(x>=9 and y<9 for x,y,z,w in vals)),
          '''with offsets(k) as(values(-3),(-2),(-1),(0),(1),(2),(3)),
          a as(select batch,k,sum(diameter between 990+k and 1010+k) n,sum(diameter between 993 and 1007) p
          from t cross join offsets group by batch,k),
          b as(select batch,max(case when k=0 then n end) x,min(n) y,max(n) z,max(p) w from a group by batch)
          select sum(x),sum(y),sum(z),sum(w),sum(y=z),sum(x>=9 and y<9) from b''',
          '齿轮直径 diameter 单位为原始长度的千分之一。每个 batch 有各自未知的整批共同偏差 k∈{−3,…,3}，真值=diameter−k，在[990,1010]内合格。报 k 全零的合格件数 nominal，各批可独立选 k 时全体最少与最多合格件数 worst、best。另报不论 k 如何自身都合格的件数 guaranteed、合格数量恒定的批数 stable、标称合格数≥9但某个允许 k 下不足9的批数 atRisk。若 atRisk>0 暂停仅凭标称值放行。解释个体保证和整批最坏值的区别、为什么偏差范围需要证据及校准验证。',
          '据存在跌破9件的风险批与否判断。','指出同批个体最不利偏差方向可能不同，不能逐件任意指定。','说明±3是情景假设，表中尺寸本身不能确定偏差。','建议用校准标准、独立计量或复测估计批内共同偏差。')

def deflection(c):
    src='LEW','LEW.DAT'
    x=[int(a) for a, in nist(src[0])]
    r=c.table(*src,'One-based original observation order and signed deflection in published units.',
              'sample reading',enumerate(x,1))
    x=[y for _,y in r]
    rms=lambda a:sqrt(fmean(t*t for t in a))
    ref=rms(x)
    byphase=[x[j::5] for j in range(5)]
    ratios=[rms(z)/ref for z in byphase]
    c.add(dict(full=ref,minimum=min(ratios),maximum=max(ratios),
               worst=max(abs(z-1) for z in ratios),passed=sum(.95<=z<=1.05 for z in ratios),
               missed=sum(min(z)>-500 for z in byphase)),
          '''with a as(select (sample-1)%5 p,avg(reading*reading) q,min(reading) v from t group by p),
          b as(select sqrt(avg(q) over()) s,sqrt(q/avg(q) over()) y,v from a)
          select max(s),min(y),max(y),max(abs(y-1)),sum(y between .95 and 1.05),sum(v> -500) from b''',
          '钢混梁挠度序列 reading 用原记录单位，sample 从1起。评估每5点保留1点：逐一取 (sample−1) 除5的余数0至4，形成五种相位方案。报全序列均方根 full（不去均值），五种方案均方根与 full 之比的最小 minimum、最大 maximum、比值偏离1的绝对值最大值 worst，偏离不超过5%的方案数 passed，以及完全漏掉 reading≤−500 点的方案数 missed。仅当五种方案全过且无完全漏检才允许该抽取。解释相位偏差、均方根与极值的差别，提出验证。',
          '结合五相位均方根和漏检共同判断。','解释周期性或局部结构与固定步长可能重合。','说明整体能量相近不保证捕捉短时极值。','建议用其他完整采样试验或不同步长相位与高频原记录对照。')

    r=c.table(*src,'One-based order, original response. First 120 observations marked for fitting.',
              'sample deflection train',((i,v,int(i<=120)) for i,v in enumerate(x,1)))
    x=[y for i,y,_ in r]
    def mse(lag,start,end):
        return fmean((x[k]-x[k-lag])**2 for k in range(start,end))
    k=min(range(1,21),key=lambda j:mse(j,20,120))
    train=sqrt(mse(k,20,120))
    val=sqrt(mse(k,120,200))
    baseline=sqrt(mse(1,120,200))
    c.add(dict(lag=k,training=train,test=val,naive=baseline,improvement=1-val/baseline,
               wins=sum(abs(x[i]-x[i-k])<abs(x[i]-x[i-1]) for i in range(120,200))),
          '''with recursive l(k) as(values(1) union all select k+1 from l where k<20),
          d as(select k,a.sample,a.train,(a.deflection-b.deflection)*(a.deflection-b.deflection) e
          from l join t a join t b on a.sample=b.sample+k where a.sample>=21),
          best as(select k,sqrt(avg(e)) s from d where train=1 group by k order by s,k limit 1),
          v as(select a.k,s,a.e e,b.e f from d a join best using(k) join d b on a.sample=b.sample and b.k=1 where a.train=0)
          select min(k),min(s),sqrt(avg(e)),sqrt(avg(f)),1-sqrt(avg(e)/avg(f)),sum(e<f) from v''',
          '钢混梁挠度 deflection 为原记录单位。按 sample 递增，以第 t−k 个实测值预测第 t 点。仅用 train=1 内共同目标点21至120，选均方根误差最小的整数 k∈[1,20]，并列取小。报 lag 和训练均方根误差 training。冻结 k，在121至200逐点验证，允许使用预测时已观测的先前值。报所选法与 k=1 基线的验证均方根误差 test、naive，改善比例 improvement=1−test/naive，以及所选法绝对误差严格更小的点数 wins。若改善≥30%就继续研究。解释这种验证与一次性预测未来的区别、周期变化风险及复验。',
          '按样本外改善比例判断。','说明滚动预测可用新实测的历史，一次性预测时未来历史未知。','指出主导周期或激励变化可使固定滞后失效。','建议锁定滞后在其他连续记录或独立试验上与基线比较。')

    r=c.table(*src,'Reverse sign to report downward displacement, preserve file order.',
              'sample downward',((i,-y) for i,y in enumerate(x,1)))
    hits=[i for i,y in r if y>=400]
    merged=[]
    for i in hits:
        if not merged or i-merged[-1][-1]>4:
            merged.append([])
        merged[-1].append(i)
    c.add(dict(hits=len(hits),runs=1+sum(b>a+1 for a,b in zip(hits,hits[1:])),
               events=len(merged),longest=max(g[-1]-g[0]+1 for g in merged),
               occupied=sum(g[-1]-g[0]+1 for g in merged),single=sum(len(g)==1 for g in merged)),
          '''with a as(select sample i,sample-lag(sample) over(order by sample) d from t where downward>=400),
          b as(select *,sum(d is null or d>4) over(order by i) g from a),
          s as(select count(*) k,max(i)-min(i)+1 n,sum(d is null or d>1) m from b group by g)
          select sum(k),sum(m),count(*),max(n),sum(n),sum(k=1) from s''',
          '钢混梁序列 downward 为挠度取反，沿用原尺度。sample 连续递增，downward≥400 为命中。原事件按连续命中段计。新办法将相邻命中点之间不超过3个未命中点的间隙全部桥接，可传递合并。报命中点数 hits、原段数 runs、新事件数 events、新事件最大跨度 longest 与跨度合计 occupied（各按末次命中序号减首次加1，含桥接点）、只含一次命中的新事件数 single。若新事件数下降至少一半则考虑用于回放索引。解释桥接对时长统计、事件独立性的影响及如何核对是否误并。',
          '比较原段与新事件数量的降幅判断。','说明桥接跨度包含未达阈值点，不能充当真实超限时长。','指出规则划出的事件不必对应独立物理激励。','建议对照原波形、独立激励记录或人工标注复核合并边界。')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline',action='store_true',help='require local source snapshots')
    args=parser.parse_args()
    RAW.mkdir(parents=True,exist_ok=True)
    corpus=Corpus({uid:prepare(uid,args.offline) for uid in SOURCES})
    for build in (gpu,optical,bands,motor,hulls,processors,resistor,mass,gears,deflection):
        build(corpus)
    corpus.save()


if __name__=='__main__':
    main()
