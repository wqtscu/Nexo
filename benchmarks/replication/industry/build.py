"""Independent engineering replication tasks. Python direct calculations with SQL cross-checks."""
import argparse
from collections import Counter, defaultdict
import csv
from hashlib import sha256
import io
import json
from math import ceil, comb, fsum, isclose, isfinite, sqrt
from pathlib import Path
import sqlite3
from statistics import fmean, median, variance
import subprocess
import tempfile
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3]/'build/replication/industry'
RAW = OUT/'raw'
NIST = 'https://www.itl.nist.gov/div898/handbook/datasets'
UCI = 'https://archive.ics.uci.edu/static/public/'
SOURCES = {
    '994': ('micro+gas+turbine+electrical+energy+prediction', 'Micro Gas Turbine Electrical Energy Prediction',
            'P. Bielski, D. Kottonau', 'C58S4T', 908821,
            '9a5b3fa76e24076c914b73378467539a550641e280015f5e2e88510b493f530f'),
    '1081': ('gas+sensor+array+low-concentration', 'Gas sensor array low-concentration',
            'F. Tian, L. Zhao, S. Deng', 'C5CK6F', 610209,
            '813ebb7d00ed9172114b68d27ab3213170d6c220b8b23907dce91e9838cd48ab'),
    '859': ('image+recognition+task+execution+times+in+mobile+edge+computing', 'Image Recognition Task Execution Times in Mobile Edge Computing',
            'I. Alghamdi, C. Anagnostopoulos, D. Pezaros', 'C5N617', 80831,
            '23716d6985bdcf24c74b9c8f0d8887bbcb56a110796af78a0778e30f08628527'),
    '494': ('wave+energy+converters', 'Wave Energy Converters',
            'M. Neshat, M. Wagner, B. Alexander', 'C5831S', 58633205,
            'b2c50eff48c11da423703221dbc5724c077fd5767d2e11d4291a2bfae0f61067'),
    '607': ('synchronous+machine+data+set', 'Synchronous Machine',
            'UCI Machine Learning Repository', 'C5W32R', 14713,
            'e34f66b956cd086facbdaabb5587a6d26f513e9eacaf73ff5611710464f05580'),
    '496': ('alcohol+qcm+sensor+dataset', 'Alcohol QCM Sensor',
            'M. Adak, P. Lieberzeit, P. Jarujamrus, N. Yumusak', 'C5KC7M', 5704,
            '70232d29cf0a8c52b1f128b24cccd631dae0eee5d894a9dcb183fea5df245fd7'),
    'HSU12': ('', 'Acoustic microscopy',
            'N. Hsu, D. Xiang, NIST', '', 26404,
            '4233bd7596faafbaed8d297145333f10ce3c0a21900c429fb7ff2eba9378c96d'),
    'MACHINE': ('', 'Diameter measurements on three machines',
            'B. Hembree, AMD', '', 11047,
            '5bc4c56a6609f48109cc13a85841ab0c7ee81931749229043b0a4d9566779c4d'),
    'BIRNSAUN': ('', 'Fatigue life of aluminum sheets',
            'Z. W. Birnbaum, S. C. Saunders (1958)', '', 1378,
            '7814c533818517d8b824c56213abac2b4076786a13a66d85a8481a32bbccf127'),
    'FLICKER': ('', 'Flicker noise',
            'NIST/SEMATECH e-Handbook', '', 12307,
            '0eb540a0324752aac7e81743130592f7a6ce57ab4282024bda10cea314dab5aa'),
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def prepare(key, offline):
    slug,name,by,doi,size,expected = SOURCES[key]
    if doi:
        file=key+'.zip'
        url=f'{UCI}{key}/{slug}.zip'
        page='https://doi.org/10.24432/'+doi
        terms,link='CC BY 4.0','https://creativecommons.org/licenses/by/4.0/'
    else:
        file=key+'.DAT'
        url=NIST+'/'+file
        page=NIST+'.htm'
        terms,link='NIST public information subject to individual notices','https://www.nist.gov/copyrights-disclaimers'
    path=RAW/file
    if not offline and not path.exists():
        with tempfile.TemporaryDirectory(dir=RAW) as folder:
            temp=Path(folder)/file
            subprocess.run(['curl','--disable','--proto','=https','--fail','--silent','--show-error','--location',
                            '--max-time','300','--retry','3','--retry-all-errors','--max-filesize',str(size),
                            '--output',str(temp),url],check=True)
            require(digest(temp)==expected,'Upstream changed: '+file)
            temp.replace(path)
    require(path.is_file() and path.stat().st_size==size and digest(path)==expected,'Missing or changed: '+file)
    return dict(sourceId=('uci-' if doi else 'nist-')+key.lower(),sourceName=name,author=by,sourcePage=page,url=url,
                archive=file,bytes=size,sha256=expected,license=terms,licenseUrl=link)


def groups(items, key):
    out=defaultdict(list)
    for item in items:
        out[key(item)].append(item)
    return out


def lines(key, name, nested=None):
    archive=RAW/(key+'.zip')
    if nested:
        with ZipFile(archive) as z:
            archive=io.BytesIO(z.read(nested))
    with ZipFile(archive) as z, z.open(name) as member:
        for line in io.TextIOWrapper(member,encoding='ascii'):
            if line.strip():
                yield line.strip()


def nist(key):
    return [s.split() for s in (RAW/(key+'.DAT')).read_text().splitlines()[25:] if s.strip()]


def parse(v):
    return float(v) if '.' in v or 'e' in v.lower() else int(v)


def nearest(items, fraction):
    return sorted(items)[ceil(len(items)*fraction)-1]


class Corpus:
    def __init__(self, sources):
        self.sources=sources
        self.tasks=[]
        self.audit=[]

    def table(self, uid, members, columns, rows, change):
        tag=f'i{len(self.tasks)+1:02d}'
        self.path=OUT/(tag+'.csv')
        names=columns.split()
        require(len(set(names))==len(names) and all(n.isascii() and n.isalpha() for n in names),tag+' labels')
        with self.path.open('w',encoding='utf8',newline='') as f:
            w=csv.writer(f,lineterminator='\n')
            w.writerow(names)
            for row in rows:
                require(len(row)==len(names),tag+' shape')
                w.writerow(row)
        size=self.path.stat().st_size
        require(size<12*1024**2,tag+' oversize')
        with self.path.open(encoding='utf8',newline='') as f:
            sample=f.read(8192)
            require(csv.Sniffer().sniff(sample,delimiters=",").delimiter=="," and csv.Sniffer().has_header(sample),tag+' header')
            f.seek(0)
            reader=csv.reader(f)
            next(reader)
            data=[tuple(map(parse,row)) for row in reader]
        require(0<len(data)<=600000,tag+' rows')
        self.audit.append(dict(id=tag,source=self.sources[uid],members=members,columns=names,
                               projection=change,bytes=size,sha256=digest(self.path),rows=len(data)))
        return data

    def add(self, expected, query, question, *rubric):
        meta=self.audit[-1]
        tag=meta['id']
        require(len(self.tasks)+1==len(self.audit) and 4<=len(expected)<=7 and len(set(rubric))==4,tag+' task')
        db=sqlite3.connect(':memory:')
        db.create_function('sqrt',1,sqrt)
        db.execute('pragma temp_store=memory')
        try:
            with self.path.open(encoding='utf8',newline='') as f:
                rows=csv.reader(f)
                fields=next(rows)
                db.execute('create table t ('+', '.join(f'"{n}" numeric' for n in fields)+')')
                db.executemany('insert into t values ('+','.join('?'*len(fields))+')',rows)
            result=db.execute(query).fetchall()
        finally:
            db.close()
        require(len(result)==1 and len(result[0])==len(expected),tag+' SQL shape')
        for (key,v),check in zip(expected.items(),result[0]):
            require(key in question and check is not None and isfinite(v) and
                    (check==v if type(v) is int else isclose(check,v,abs_tol=1e-7,rel_tol=1e-10)),
                    f'{tag} {key} direct={v}, sql={check}')
        q=('对附件整表计算，不抽样。'+question+'只返回一个 JSON 对象，数值键为 '+'、'.join(expected)+
           '，另给字符串键 diagnosis，用中文说明判断、证据、局限和验证方案。计数用整数，其余数值至少保留六位小数或给出原值。')
        require(len(q)<1500,tag+' length')
        src=meta['source']
        self.tasks.append(dict(id=tag,domain='industry',sourceId=src['sourceId'],sourceName=src['sourceName'],
                               url=src['url'],csv=self.path.name,rows=meta['rows'],sha256=meta['sha256'],
                               question=q,questionSha256=sha256(q.encode()).hexdigest(),expected=expected,
                               tolerance={k:0 if type(v) is int else 0.00001 for k,v in expected.items()},rubric=rubric))
        print('verified',tag,meta['rows'],flush=True)

    def finish(self):
        counts=Counter(t['sourceId'] for t in self.tasks)
        require(len(self.tasks)==35 and len(counts)==len(self.sources) and max(counts.values())<=5,'incomplete')
        require(all(len({t[k] for t in self.tasks})==35 for k in ('sha256','questionSha256')),'duplicates')
        for name,obj in [('manifest',self.tasks),('provenance',self.audit)]:
            path=OUT/(name+'.tmp')
            path.write_text(json.dumps(obj,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')
            path.replace(OUT/(name+'.json'))
        print(len(counts),'sources',sum(t['rows'] for t in self.tasks),'rows',sum(len(t['expected']) for t in self.tasks),'scalars')


def turbine(c):
    base=[]
    members=[]
    for split,runs in [('train',[1,9,20,21,23,24]),('test',[4,22])]:
        for run in runs:
            name=f'{split}/ex_{run}.csv'
            members.append(name)
            stream=lines('994',name,split+'.zip')
            next(stream)
            for j,line in enumerate(stream,1):
                t,v,y=map(float,line.split(','))
                base.append((run,j,t,v,y,int(split=='test')))
    src='994',members
    r=c.table(*src,'run stamp power',((i,t,y) for i,j,t,v,y,k in base),'Raw seconds and electrical power in watts.')
    metrics=[]
    for z in groups(r,lambda v:v[0]).values():
        z.sort()
        area=fsum((b[1]-a[1])*(a[2]+b[2])/2 for a,b in zip(z,z[1:]))/3600000
        nominal=fsum(u[2] for u in z[:-1])/3600000
        metrics.append((area,nominal,nominal/area-1,z[0][0]))
    x,y,e,i=zip(*metrics)
    c.add(dict(actual=fsum(x),nominal=fsum(y),relative=fsum(y)/fsum(x)-1,bad=sum(abs(k)>.02 for k in e),
               worst=max(abs(k) for k in e),run=i[max(range(len(e)),key=lambda j:(abs(e[j]),-i[j]))]),
          '''with d as(select run,power,lead(stamp) over w-stamp dt,lead(power) over w y from t
          window w as (partition by run order by stamp)),a as(select run,sum(dt*(power+y)/2.) x,sum(power) z from d
          where dt>0 group by run),b as(select *,abs(z/x-1) e from a)
          select sum(x)/3600000.,sum(z)/3600000.,sum(z)/sum(x)-1,sum(e>.02),max(e),
          (select run from b order by e desc,run limit 1) from b''',
          '微型燃机电能核算，run 为独立试验编号，stamp 为秒，power 为瓦。只在试验内按时间排序，按相邻点实际间隔作梯形积分；另用每段左端功率且一律当作1秒。报两法合计千瓦时 actual、nominal，后者相对前者的偏差 relative（后/前−1）、单次试验绝对相对偏差>2%的次数 bad、最大绝对相对偏差 worst 及编号 run（并列取小）。若任一试验超限则拒绝固定步长。解释时距不均的影响、为何梯形法也会失准，给出独立计量与否决标准。',
          '按单次试验超限判断。','说明固定步长对较长或较短间隔赋时错误，影响能量。','举出点间非线性变化或长缺口等梯形法失效情形。','提出同一时段独立电能参照及明确的误差否决条件。')

    r=c.table(*src,'run point volts power',((i,j,v,y) for i,j,t,v,y,k in base if i in [1,4,20,21]),
              'Original order within four rectangular input sequences, volts and watts.')
    steps=[]
    for z in groups(r,lambda v:v[0]).values():
        blocks=[]
        for _,j,v,y in z:
            if not blocks or blocks[-1][0]!=v:
                blocks.append((v,[]))
            blocks[-1][1].append(y)
        for (v,p),(w,q) in zip(blocks,blocks[1:]):
            if min(len(p),len(q))>=120:
                x,y=fmean(p[-60:]),fmean(q[-60:])
                if abs(y-x)>=100:
                    crossing=next((k for k in range(len(q)-4) if all((u-(x+y)/2)*(y-x)>=0 for u in q[k:k+5])),len(q))
                    steps.append((w>v,crossing,abs(y-x)))
    c.add(dict(steps=len(steps),rise=fmean(k for up,k,d in steps if up),fall=fmean(k for up,k,d in steps if not up),
               slow=sum(k>30 for up,k,d in steps),maximum=max(k for up,k,d in steps)),
          '''with a as(select *,volts is not lag(volts) over(partition by run order by point) f from t),
          b as(select *,sum(f) over(partition by run order by point) g from a),
          d as(select *,row_number() over(partition by run,g order by point desc) j from b),
          e as(select run,g,volts v,count(*) n,avg(case when j<=60 then power end) y,min(point) s from d group by run,g),
          p as(select *,lag(n) over w m,lag(v) over w u,lag(y) over w x from e window w as(partition by run order by g)),
          h as(select run,g,v>u up,point-s k,n,min((2*power-x-y)*(y-x)) over(partition by run,g order by point
          rows between current row and 4 following) a from d join p using(run,g) where n>=120 and m>=120 and abs(y-x)>=100),
          z as(select up,min(case when a>=0 and k+5<=n then k else n end) k from h group by run,g)
          select count(*),avg(case when up then k end),avg(case when not up then k end),sum(k>30),max(k) from z''',
          '微型燃机按 run 内 point 升序把连续相同电压 volts 分为平台，功率 power 单位瓦。相邻两平台均至少120点，各取末60点均值 X、Y，且 |Y−X|≥100 才算一次阶跃。新平台首点编号0，从该平台找首次连续5点都抵达或越过(X+Y)/2且朝Y侧的起始编号作延迟，未找到记新平台长度。报阶跃数 steps、按电压上升和下降分组的平均延迟 rise、fall（点）、延迟>30的次数 slow、最大延迟 maximum。超30者占比>10%就不按瞬时响应处理。解释连续判据、样点与秒的差别，给独立复验与否决标准。',
          '用延迟超限比例判定。','说明连续越线降低噪声单点误触发。','指出采样不等间隔时点数不等于物理延迟秒数。','提出新阶跃试验同步记录输入输出，给出拒绝瞬时近似的结果条件。')

    r=c.table(*src,'run point volts power held',((i,j,v,y,k) for i,j,t,v,y,k in base),
              'Archive split retained, position within experiment, input V and output W.')
    by=groups(r,lambda v:v[2])
    estimates={v:fmean(q[3] for q in z if not q[4]) for v,z in by.items() if any(not q[4] for q in z)}
    test=[(i,estimates[v]-y) for i,j,v,y,k in r if k and v in estimates]
    c.add(dict(total=sum(z[-1] for z in r),matched=len(test),levels=len(set(v[2] for v in r if v[4])&set(estimates)),
               bias=fmean(e for i,e in test),mae=fmean(abs(e) for i,e in test),
               balanced=fmean(fmean(abs(e) for i,e in z) for z in groups(test,lambda q:q[0]).values())),
          '''with a as(select volts,avg(power) p from t where held=0 group by volts),
          b as(select run,volts,p-power e from t join a using(volts) where held=1)
          select (select sum(held) from t),count(*),count(distinct volts),avg(e),avg(abs(e)),
          (select avg(m) from (select avg(abs(e)) m from b group by run)) from b''',
          '燃机功率查表，run 为试验号，point 为组内点号，volts 单位伏，power 单位瓦。以 held=0 训练，每个精确电压对应所有训练点功率均值。只在 held=1 验证且不插值。报验证总点数 total、匹配点数 matched、匹配电压数 levels。对匹配点报预测减实测均差 bias、平均绝对差 mae、先每试验求平均绝对差再试验等权的 balanced。若匹配比例≥90%且 balanced≤100瓦才接受。判断并解释未匹配偏差、同电压下历史影响，设计无泄漏的对照及否决条件。',
          '逐项比较匹配比例与试验等权误差并判断。','说明未覆盖电压可能系统不同，匹配误差不能直接外推。','解释前期状态或动态滞后使同一电压下功率不同。','提出整试验留出与可比基线或实测对照，并给拒绝标准。')

    r=c.table(*src,'run stamp power volts',((i,t,y,v) for i,j,t,v,y,k in base),
              'Seconds, output watts and control volts for eight experiments.')
    h=[]
    for z in groups(r,lambda q:q[0]).values():
        for (_,t,y,v),(i,u,x,w) in zip(z,z[1:]):
            a,b=y-2500,x-2500
            l=1 if min(a,b)>=0 else 0 if max(a,b)<=0 else max(a,b)/abs(a-b)
            h.append((u-t,l,a>=0,a*b<0))
    c.add(dict(time=fsum(t for t,*_ in h),linear=fsum(t*l for t,l,_,_ in h),
               left=fsum(t for t,l,k,_ in h if k),crossings=sum(c for t,l,k,c in h),
               disagreement=fsum(t*abs(l-k) for t,l,k,_ in h)),
          '''with a as(select power-2500 x,lead(power) over w-2500 y,lead(stamp) over w-stamp d from t
          window w as (partition by run order by stamp)),s as(select *,case when x>=0 and y>=0 then d
          when x<=0 and y<=0 then 0 when x>0 then d*x/(x-y) else d*y/(y-x) end t from a where d>0)
          select sum(d),sum(t),sum(d*(x>=0)),sum(x*y<0),sum(abs(t-d*(x>=0))) from s''',
          '燃机高负荷记录，按 run 试验内 stamp（秒）排序。相邻点间比较线性插值和左端保持两种方法，以 power≥2500瓦记高负荷。报总观测跨度 time（各试验跨度相加）、两法高负荷时长 linear、left（秒），两端功率严格分居阈值两侧的段数 crossings，两法在同一时刻判定不同的总秒数 disagreement。若分歧时长超过总跨度的1%就暂停左端保持。解释为何不能只比较时长净差、哪种未观测形态可使两法都错，给复核数据与判据。',
          '按分歧时长比例判断。','解释上穿与下穿导致相反偏差可在总量中抵消。','给出点间短脉冲或其他两法都捕捉不到的变化。','提出高频同步记录或等效参照，说明如何以实测时段否决近似。')


def sensors(c):
    src='1081',['gsalc.csv']
    rows=[]
    labels={}
    for trial,line in enumerate(lines('1081','gsalc.csv'),1):
        a,b,*signal=line.split(',')
        for j in range(10):
            v=[round(float(x)*10000) for x in signal[900*j:900*(j+1)]]
            rows.append((trial,labels.setdefault(a,len(labels)+1),int(b[:-3]),j+1,v))
    r=c.table(*src,'trial tick reading',((i,k,x) for i,a,b,j,v in rows if j==1 for k,x in enumerate(v[:300],1)),
              'First channel, first 300 baseline readings, scaled by 10000.')
    d=[(sum(q[2] for q in z[::2])-sum(q[2] for q in z[1::2]))/300 for z in groups(r,lambda q:q[0]).values()]
    c.add(dict(signed=fmean(d),absolute=fmean(map(abs,d)),worst=max(map(abs,d)),bad=sum(abs(x)>25 for x in d)),
          '''with a as(select sum((2*(tick%2)-1)*reading)/300.0 d from t group by trial)
          select avg(d),avg(abs(d)),max(abs(d)),sum(abs(d)>25) from a''',
          '传感阵列第一通道各 trial 的基线为 tick 1至300，每秒一次，reading 为原值的万倍，沿用表内单位。拟降采样一半，只保留奇数秒。每次试验算奇数秒均值减全基线均值，报跨试验平均偏差 signed、平均绝对偏差 absolute、最大绝对偏差 worst 和绝对偏差超过25的试验数 bad。有一次超标即不能直接降采样。说明起始相位风险、为何不能把秒当独立重复，并设计等码率替代方案及验收对照。',
          '用逐试验容差作决定。','解释交替波动与取样相位锁定会偏置均值。','说明同试验共享状态或存在时序相关，重复单位应至少为试验。','提出成对平均等抗混叠方案，另取试验与全速基线对照并按容差验收。')
    r=c.table(*src,'trial family dose channel baseline late',
              ((i,a,b,j,sum(v[240:300]),sum(v[-60:])) for i,a,b,j,v in rows),
              'Labels coded in order, ppb dose, sums of 60 ticks before injection and at end in scaled units.')
    cells=groups(r,lambda q:q[1:4])
    means={k:sum(t-s for *_,s,t in v)/len(v) for k,v in cells.items()}
    dissent=[sum((x[-1]-x[-2])*means[k]<0 for x in v) for k,v in cells.items()]
    c.add(dict(cells=len(cells),zero=sum(m==0 for m in means.values()),discordant=sum(dissent),
               affected=sum(d>0 for d in dissent),maximum=max(dissent)),
          '''with a as(select late-baseline d, sum(late-baseline) over(partition by family,dose,channel) s,
          family,dose,channel from t), b as(select s,sum(d*s<0) n from a group by family,dose,channel)
          select count(*),sum(s=0),sum(n),sum(n>0),max(n) from b''',
          '阵列方向标签审核。每个 trial 一次试验，按类别 family、剂量 dose（ppb）、通道 channel 分格，baseline 和 late 是刺激前及末尾各60点信号和，同一标度。以 late 减 baseline 为响应。报格数 cells、平均响应为零的格数 zero，单次响应与格均值严格反号的记录数 discordant、涉及格数 affected、单格最多反号数 maximum。若反号涉及超过5%的格，不用格均值符号作固定标签。说明把本次纳入格均值的偏差及通道间相关，设计不泄漏的复核划分与否决条件。',
          '按受影响格占比判断标签。','说明响应自身参与均值让符号更容易一致。','说明同次多通道共享环境或激励。','按整次或更高层拆分，用独立记录与训练确定的符号比较且有否决条件。')
    r=c.table(*src,'trial channel initial pre final',
              ((i,j,sum(v[:60]),sum(v[240:300]),sum(v[-60:])) for i,a,b,j,v in rows),
              'First, pre-injection and last 60-point sums in original units times 10000.')
    # Compare raw and linearly drift-corrected signs, including exact ties.
    a=[(t-s,(s-b)*600/240) for i,j,b,s,t in r]
    flipped=[v*w>0 and abs(v)<=abs(w) for v,w in a]
    c.add(dict(positive=sum(v>0 for v,w in a),corrected=sum(v>w for v,w in a),lost=sum(flipped),
               trials=len({z[0] for z,f in zip(r,flipped) if f}),strict=sum(v*(v-w)<0 for v,w in a)),
          '''with a as(select trial,final-pre d,5*(pre-initial) w from t)
          select sum(d>0),sum(2*d>w),sum(d!=0 and d*(2*d-w)<=0),count(distinct case when d!=0 and d*(2*d-w)<=0 then trial end),
          sum(d*(2*d-w)<0) from a''',
          '评估零点漂移敏感性。每 trial 每 channel 的 initial、pre、final 为等长窗口信号和，中心相对时刻为0、240、840秒，前两窗在刺激前。原变化为 final 减 pre，修正变化再扣除由前两窗线性趋势外推的这600秒背景增量。报原、修正严格正数记录数 positive、corrected，原非零修正后反号或归零数 lost，涉及的试验数 trials，以及其中严格反号记录数 strict。判断能否宣称所有记录方向稳健，解释为何正数总量不足、外推何时会误扣，设计空白对照以判别是否采用修正。',
          '按逐行反号或归零判断全称断言。','说明两方向切换可抵消。','解释基线趋稳或其他非线性会使长距外推误扣。','提出同流程无刺激对照，用末窗实测残差比较并给采用条件。')
    r=c.table(*src,'trial family dose channel change',
              ((i,a,b,j,sum(v[-60:])-sum(v[240:300])) for i,a,b,j,v in rows),
              'Paired 60-point sum change in scaled units, nominal dose in ppb.')
    m={k:fmean(abs(x[-1]) for x in vals) for k,vals in groups(r,lambda t:t[1:4]).items()}
    paths=groups(sorted(m),lambda k:(k[0],k[2]))
    triples=[[m[k] for k in path] for path in paths.values()]
    c.add(dict(curves=len(paths),gain=sum(h>l for l,b,h in triples),ordered=sum(l<b<h for l,b,h in triples),
               hidden=sum(h>l and not l<b<h for l,b,h in triples),drop=max(max(l-b,b-h) for l,b,h in triples)),
          '''with a as(select family,channel,dose,avg(abs(change)) v from t group by family,channel,dose),
          b as(select max(case dose when 50 then v end) l,max(case dose when 100 then v end) m,
          max(case dose when 200 then v end) h from a group by family,channel)
          select count(*),sum(h>l),sum(l<m and m<h),sum(h>l and (l>=m or m>=h)),max(max(l-m,m-h)) from b''',
          '阵列能否按响应幅度单调反推剂量？每 trial 的 change 为末窗减基准窗信号和，单位按表。对每个 family 类别和 channel 通道，在各 dose（50、100、200 ppb）先取单次绝对值再求均值。报曲线数 curves、高端大于低端数 gain、三点严格递增数 ordered、首尾通过但三点不通过数 hidden、所有相邻段中最大的前值减后值 drop。任一不递增即驳回通用曲线。指出绝对值的物理局限、可能伪造梯度的顺序效应，提出区分该效应与真实剂量响应的复测和判断标准。',
          '按三点顺序而非首尾作通用性决定。','指出幅度丢失极性或受零点噪声抬升。','具体说明残留、慢恢复等随序改变的影响。','采用乱序或平衡顺序并比较相同剂量或梯度复现性，有推翻标准。')


def edge(c):
    members=['TATDescriptionDataset/'+n+'.csv' for n in ('MacBookPro1','MacBookPro2','RasberryPi','VM')]
    src='859',members
    raw=[]
    for i,name in enumerate(members,1):
        stream=lines('859',name,'TATDescriptionDataset.zip')
        next(stream)
        raw.append([round(float(l.split(',')[1])*1e6) for l in stream])
    r=c.table('859',[members[1]],'request service',enumerate(raw[1],1),'Server two, original order, nearest microsecond.')
    wait=0
    delays=[]
    for i,v in r:
        delays.append(wait+v)
        wait=max(0,wait+v-400000)
    c.add(dict(load=fmean(raw[1])/400000,direct=sum(v>600000 for _,v in r),late=sum(d>600000 for d in delays),
               tail=nearest(delays,.95),backlog=max(d-v for d,(_,v) in zip(delays,r))),
          '''with a as(select *,sum(service) over(order by request)-400000*request s from t),
          b as(select *,s+400000-min(s+400000-service) over(order by request) d from a),
          z as(select *,row_number() over(order by d) n from b)
          select avg(service)/400000,sum(service>600000),sum(d>600000),max(case n when 950 then d end),max(d-service) from z''',
          '图像任务按 request 排序。假设 service（微秒，实测端到端耗时）为独占单服务台时间，每400000微秒到达一件，空队启动，先来先服务，无丢弃。报平均服务时间与到达间隔比 load，仅服务时间超过600000的件数 direct，等待加服务超过600000的件数 late，该总耗时的第95百分位 tail（升序第⌈0.95n⌉件）与最长纯等待 backlog，均用微秒。逾期率≤5%才通过。解释平均负荷、长任务传播及把端到端时间作独占时间的偏差，给重放验证与否决条件。',
          '按排队后逾期率决策。','说明负荷小于1也会因连续或单次长任务拖延后件。','指出网络等可重叠部分或原有等待可能使独占假定失真。','按相同节奏向实机送件并以实测端到端逾期率验证或否决。')
    r=c.table('859',[members[3]],'sequence duration',enumerate(raw[3],1),'VM durations in integer microseconds.')
    z=[t for _,t in r]
    limit=500000
    excess=sum(max(0,t-limit) for t in z)
    c.add(dict(timeouts=sum(t>limit for t in z),complete=fmean(t for t in z if t<=limit),
               capped=fmean(min(t,limit) for t in z),trueMean=fmean(z),share=(max(z)-limit)/excess),
          '''select sum(duration>500000),avg(case when duration<=500000 then duration end),avg(min(duration,500000)),
          avg(duration),1.0*max(duration-500000)/sum(max(0,duration-500000)) from t''',
          '虚拟机请求 sequence 实测完整耗时 duration（微秒），拟只记500000以内的完成时间，超时只记超时标志。报严格超时次数 timeouts、仅按时完成的均值 complete、超时按上限替代后全样本均值 capped、完整均值 trueMean、最慢一件占所有超限部分总时长的比例 share。若要求估计原始均值的相对误差≤2%，分别判断这两种简化方法。解释仅保留超时标志后的可识别边界、极端件影响与复核方案。',
          '按完整均值相对误差分别判断两种简化。','说明时间右删失使替代均值仅为下界，缺上界时原均值不唯一。','说明少数长尾如何左右均值或简化偏差。','提出随机延迟截断或并行完整记录等无偏向复查，并与完整均值比较。')
    r=c.table('859',members[1::2],'node localIndex elapsed',((k,j,x) for k in (2,4) for j,x in enumerate(raw[k-1],1)),
              'Separate node runs, not time paired. Durations rounded to microseconds.')
    p,q=[fmean(x>500000 for x in samples) for samples in raw[1::2]]
    c.add(dict(nodeTwo=p,nodeFour=q,optimistic=max(0.,p+q-1),pessimistic=min(p,q),independent=p*q),
          '''with a as(select avg(case node when 2 then elapsed>500000 end) p,
          avg(case node when 4 then elapsed>500000 end) q from t) select p,q,max(0,p+q-1),min(p,q),p*q from a''',
          '两个节点分别跑过图像请求，localIndex 只在各自 node 内有效，elapsed 为微秒。拟双发取先返回者，以严格超过500000为超时。假设两边际超时率在双发后不变，用实测比例 nodeTwo、nodeFour 代入，求所有可能联合分布下双发超时率下界 optimistic、上界 pessimistic、独立时 independent。目标≤0.001。分别判断独立时及不假设相关性时能否保证，说明为何不能按序号配对、双发如何破坏假设，设计能否决方案的联合实测。',
          '分别按独立点估计与最坏界限判定。','指出独立记录的局部序号不代表同步同请求。','说明共享排队或带宽争用如何造成正相关或改变边际。','同一请求真正双发，按联合超时比例与目标检验。')
    r=c.table(*src,'node position duration',((i,j,x) for i,s in enumerate(raw,1) for j,x in enumerate(s,1)),
              'Four separate benchmark runs, local request index and microseconds.')
    b=[]
    for i,seq in groups(r,lambda x:x[0]).items():
        means=[fmean(x[2] for x in seq[j:j+50]) for j in range(0,len(seq),50)]
        b.append((max(means)/median(means),i,means.index(max(means))+1,max(means),max(x[2] for x in seq if (x[1]-1)//50==means.index(max(means)))))
    ratio,node,block,m,peak=max(b)
    c.add(dict(node=node,block=block,ratio=ratio,maximum=m,trimmed=(50*m-peak)/49,unstable=sum(x[0]>1.2 for x in b)),
          '''with a as(select node,(position-1)/50+1 b,avg(duration) m,(sum(duration)-max(duration))/49.0 z from t group by node,b),
          y as(select *,row_number() over(partition by node order by m) k from a),
          x as(select *,m/avg(case when k in(10,11) then m end) over(partition by node) r from y)
          select node,b,r,m,z,(select count(distinct node) from x where r>1.2) from x order by r desc,node,b limit 1''',
          '四个 node 分时测量 duration（微秒）。各自按 position 从1起每50件分连续不交叠块，计算块均值。稳定性比为最大块均值除块均值中位数（偶数取中间两项平均）。报比值最高的 node、其最慢块号 block（从1起，并列均取小编号）、比值 ratio、该块均值 maximum、仅删其最慢一件后的块均值 trimmed、原比值超过1.2的节点数 unstable。判断最差节点的最慢块删一件后是否仍超原中位数1.2倍，区分偶发阻塞和持续退化，讨论按件分块风险并设计定位试验。',
          '与固定原中位数比较并给删一件后的判断。','联系修剪前后证据说明孤立长尾或持续变慢，避免断定根因。','指出等件数块不等时长，或分时测试环境混杂。','给出分阶段打点或可控对照并说明何种观察支持或推翻定位。')


def wave(c):
    def member(site):
        return 'WECs_DataSet/'+site+'_Data.csv'

    def configs(site,limit=100000):
        for i,row in enumerate(lines('494',member(site)),1):
            if i>limit:
                break
            a=list(map(float,row.split(',')))
            yield i,a[:16],a[16:32],a[32:48],a[-1],row

    r=c.table('494',[member('Adelaide')],'design device power',
              ((i,j,p) for i,x,y,ps,t,l in configs('Adelaide',20000) for j,p in enumerate(ps,1)),
              'Adelaide first 20000 simulated configurations, individual powers in original units.')
    agg={i:[round(x[-1]*10000) for x in z] for i,z in groups(r,lambda t:t[0]).items()}
    tot={i:sum(z)/10000 for i,z in agg.items()}
    net={i:(sum(z)-max(z))/10000 for i,z in agg.items()}
    a,b=max(tot,key=tot.get),max(net,key=net.get)
    c.add(dict(nominal=a,robust=b,normalCost=tot[a]-tot[b],advantage=net[b]-net[a],
               worst=net[b],near=sum(y>=.999*net[b] for y in net.values())),
          '''with a as(select design,sum(round(power*10000)) p,sum(round(power*10000))-max(round(power*10000)) n
          from t group by design),x as(select * from a order by p desc,design limit 1),
          y as(select * from a order by n desc,design limit 1)
          select x.design,y.design,(x.p-y.p)/10000,(y.n-x.n)/10000,y.n/10000,
          (select count(*) from a where n*1000>=y.n*999) from x,y''',
          'Adelaide 波能模拟，每个 design 有16个 device，power 为单机功率（原表单位）。先假设任一台停机只失去其自身功率。以单机求和，每种布局内再单独计算最差停机情况。报正常最大总功率方案号 nominal、最坏单台停机后总功率最高的方案号 robust（并列取小号），换后正常功率损失 normalCost、最坏情形增益 advantage、换后最坏功率 worst，最坏功率达到该最优值99.9%以上的方案数 near。仅当增益大于损失且为正才换。说明近优数量对唯一性含义，解释为何停机简化可能改变排名，给独立验证和撤销条件。',
          '用增益和代价按规则判断是否换。','结合近优数区分精确最优与工程近似等价。','说明停机改变辐射或遮蔽等水动力耦合使余机功率变化。','在新海况或独立求解中逐台模拟真实停机并有撤销判据。')
    r=c.table('494',[member('Perth')],'layout unit east north output',
              ((i,j,a,b,p) for i,x,y,ps,t,l in configs('Perth',12000) for j,(a,b,p) in enumerate(zip(x,y,ps),1)),
              'Perth first 12000 configurations, coordinates and corresponding unit powers.')
    options=[]
    for i,z in groups(r,lambda q:q[0]).items():
        spans=[max(v)-min(v) for v in list(zip(*z))[2:4]]
        options.append((fsum(v[4] for v in z),-i,spans[0]*spans[1],max(spans)))
    feasible=[o for o in options if o[2]<=280000 and o[3]<=550]
    p,i,area,m=max(feasible)
    c.add(dict(byArea=sum(o[2]<=280000 for o in options),feasible=len(feasible),chosen=-i,power=p,area=area,
               lost=1-p/max(options)[0]),
          '''with z as(select layout,sum(output) p,max(east)-min(east) x,max(north)-min(north) y from t group by layout),
          a as(select *,x*y area from z where x*y<=280000),b as(select * from a where max(x,y)<=550)
          select (select count(*) from a),(select count(*) from b),layout,p,area,1-p/(select max(p) from z)
          from b order by p desc,layout limit 1''',
          'Perth 波能场选址。layout 中各 unit 的 east、north 为米，output 为模拟单机功率原值。场地计为与坐标轴平行且包住所有中心的最小矩形，面积上限280000平方米，任一边不超过550米。报只看面积通过的方案数 byArea、双限均过数 feasible，其中总功率最大的编号 chosen（并列取小）、总功率 power、面积 area，相对无约束最大总功率的损失比例 lost。损失不超过2%才进入勘察。说明面积单限风险、中心矩形对实际用海的偏差以及如何现场核查否决。',
          '按相对无约束最优的损失决定勘察。','说明面积合格仍可能单边越界并联系筛选差异。','指出锚系或漂移等导致实际边界超出中心。','用实测地形或独立工程布设复核实际包络，明确越界等否决条件。')
    seen={}
    r=c.table('494',[member('Sydney')],'record exactConfig total',
              ((i,seen.setdefault(l,i),t) for i,x,y,ps,t,l in configs('Sydney')),
              'All Sydney rows. Exact full-row matches share first occurrence code. Total as published.')
    z=groups(r,lambda q:q[1])
    unique=[v[0][2] for v in z.values()]
    c.add(dict(designs=len(z),largest=max(map(len,z.values())),raw=fmean(t>=1500000 for i,k,t in r),
               distinctRate=fmean(t>=1500000 for t in unique),shift=fmean(t for i,k,t in r)-fmean(unique)),
          '''with a as(select exactConfig,count(*) n,min(total) p from t group by exactConfig)
          select count(*),max(n),1.0*sum(n*(p>=1500000))/sum(n),avg(p>=1500000),1.0*sum(n*p)/sum(n)-avg(p) from a''',
          'Sydney 优化器模拟记录 record，原始完整记录逐字相同的共享 exactConfig，total 为总功率原值。候选库每个不同编码只占一票。报库大小 designs、同码最多行数 largest，功率至少1500000的行比例 raw 与候选库比例 distinctRate，以及按行均值减候选库均值 shift。若两比例相差超过1个百分点则禁止用行比例替代。说明重复如何改变目标总体、按码去重为何仍不足以推断随机布置成功率，并提出独立估计后者的设计与比较标准。',
          '按比例绝对差与0.01比较后决策。','说明按行相当于按搜索访问次数加权。','说明优化器偏好或近似重复使去重后仍非随机空间样本。','定义可行空间的抽样规则并独立模拟，对照通过率给可检验比较标准。')
    r=c.table('494',[member('Tasmania')],'layout device output',
              ((i,j,p) for i,x,y,ps,t,l in configs('Tasmania',18000) for j,p in enumerate(ps,1)),
              'Tasmania first 18000 configurations, individual simulated powers.')
    l={}
    for i,z in groups(r,lambda q:q[0]).items():
        x=[round(q[2]*10000) for q in z]
        l[i]=(sum(x)/10000,sum(min(t,2400000000) for t in x)/10000,sum(t>2400000000 for t in x))
    a=max(l,key=lambda i:l[i][0])
    b=max(l,key=lambda i:l[i][1])
    c.add(dict(before=a,after=b,penalty=l[a][0]-l[a][1],recovered=l[b][1]-l[a][1],
               clipped=l[b][2],optimism=min(l[b][0],16*240000)-l[b][1]),
          '''with z as(select layout,sum(output) p,sum(min(240000,output)) q,sum(output>240000) n from t group by layout),
          a as(select * from z order by p desc,layout limit 1),b as(select * from z order by q desc,layout limit 1)
          select a.layout,b.layout,a.p-a.q,b.q-a.q,b.n,min(b.p,3840000)-b.q from a,b''',
          'Tasmania 模拟阵列每 layout 含16个 device，output 为单机工况功率（原表单位）。考察每台独立限幅240000。报不限幅及限幅后总功率最高的布局编号 before、after（并列取小号），旧最优被削减的功率 penalty，限幅条件下改选后收回的功率 recovered，新最优原值严格超限的单机数 clipped，以及对新最优改用总线限幅3840000比独立限幅多算多少 optimism。改选成本折合1000功率单位，判断是否值得。解释容量能否共用、为何该工况比较不能替代年能量，设计验证并给停止改选条件。',
          '以削顶后的改选增益和成本比较。','解释局部饱和与其他机组闲置容量不可互济。','指出海况时间分布或平均功率与瞬时削顶不交换。','给出独立工况序列或实测逐机限幅对照并以净收益作否决依据。')


def motor(c):
    src='607',['synchronous machine.csv']
    stream=lines(src[0],src[1][0])
    next(stream)
    raw=[tuple(round(1000*float(v)) for v in s.replace(',','.').split(';')) for s in stream]
    r=c.table(*src,'load pf error delta field',raw,'Original five columns multiplied by 1000.')
    train=[q for q in r if q[0]<=4500]
    valid=[q for q in r if q[0]>4500]
    offset=fmean(q[4]-q[3] for q in train)
    centre=fmean(q[4] for q in train)
    c.add(dict(training=len(train),offset=offset,complement=max(abs(p+e-1000) for i,p,e,d,y in r),
               mae=fmean(abs(y-d-offset) for i,p,e,d,y in valid),constant=fmean(abs(q[-1]-centre) for q in valid)),
          '''with a as(select count(*) n,avg(field-delta) d,avg(field) m from t where load<=4500)
          select n,d,(select max(abs(pf+error-1000)) from t),avg(abs(field-delta-d)),avg(abs(field-m))
          from t,a where load>4500''',
          '同步机静态表五列均为原值×1000。需在设定前用已知负载 load 与功率因数 pf 预报励磁 field。拟额外引入误差 error 和励磁变化 delta，其生成时间未知。只用 load≤4500 求训练数 training、field 减 delta 的均值 offset 和 field 均值。全表报 |pf+error−1000| 最大值 complement。在其余行报 delta 加 offset 预测的平均绝对误差 mae，及固定训练 field 均值的同指标 constant。判断能否据此认定提前预测成功，分别解释额外两列的信息及风险，设计可驳回上线的前瞻验证。',
          '不以低误差直接认定设定前可预测。','指出 error 是 pf 的确定性冗余。','指出 delta 与目标平移关系及潜在事后泄漏，区分关系和生成时点。','使用设定前可获得的冻结输入，独立批次与基线比较并给否决条件。')
    r=c.table(*src,'load factor excitation',((i,p,y) for i,p,e,d,y in raw),'Load, power factor and excitation times 1000.')
    neighbors=[]
    for z in groups(r,lambda q:q[0]).values():
        z.sort()
        for a,b,d in zip(z,z[1:],z[2:]):
            est=a[2]+(d[2]-a[2])*(b[1]-a[1])/(d[1]-a[1])
            neighbors.append((abs(est-b[2]),abs(a[2]-b[2]),b[0]))
    c.add(dict(tests=len(neighbors),linear=fmean(a for a,b,i in neighbors),hold=fmean(b for a,b,i in neighbors),
               worst=max(a for a,b,i in neighbors),loads=len({i for a,b,i in neighbors if a>50})),
          '''with a as(select *,lag(excitation) over w l,lead(excitation) over w h,
          lag(factor) over w u, lead(factor) over w v from t window w as(partition by load order by factor)),
          b as(select load,abs(excitation-(l*(v-factor)+h*(factor-u))*1.0/(v-u)) e,abs(excitation-l) f from a where v>u)
          select count(*),avg(e),avg(f),max(e),count(distinct case when e>50 then load end) from b''',
          '同步机查表压缩，load 负载、factor 功率因数和 excitation 励磁均按原值千倍。每个负载内按 factor 排序，每个内点单独取出一次，仅用最近左右两点按 factor 线性插值，与直接取左点比较。报测试点数 tests、插值与取左的平均绝对误差 linear、hold，插值最大绝对误差 worst 和存在插值误差绝对值超过50的负载数 loads。均误差更低且最大值≤50才用插值。解释局部失效、单点留出与真实删表差异，并给压缩后独立检验方案及容差条件。',
          '同时按均误差与极值门槛决策。','说明局部突变或曲率为何会被直线抹平。','指出同时删除多个点可改变可用邻点与跨度。','固定实际保留网格后用独立中间点复核最大误差并依容差否决。')
    r=c.table(*src,'load pf field',
              ((i,p,y) for i,p,e,d,y in raw if p>=800),'High power factor subset, all fields times 1000.')
    pairs=[]
    for z in groups(r,lambda t:t[0]).values():
        z.sort()
        pairs.extend((x[0],y[2]-x[2]) for x,y in zip(z,z[1:]))
    c.add(dict(steps=len(pairs),rise=sum(d>0 for i,d in pairs),flat=sum(d==0 for i,d in pairs),
               worst=max(d for i,d in pairs),reversals=len({i for i,d in pairs if d>5})),
          '''with a as(select load,field-lag(field) over(partition by load order by pf) d from t)
          select count(d),sum(d>0),sum(d=0),max(d),count(distinct case when d>5 then load end) from a''',
          '功率因数较高区域能否强制使用非增的励磁曲线？load、pf、field 依次为负载、功率因数、励磁，均放大1000。每个 load 内按 pf 升序取相邻差（后减前），报步数 steps、上升数 rise、平台数 flat、最大上升量 worst、存在上升量超过5的负载数 reversals。允许每个观测值调整至多±2.5，判断数据中是否已有足以排除非增拟合的证据，论证容差边界、平台对反查的影响，设计能区分仪表分辨率与真实局部上升的复核。',
          '用超过5的反例判断能否排除非增拟合。','解释两端向内各移2.5合计最多消去5的上升。','指出平台使反查功率因数可能多解。','更高分辨参照并在固定负载重复扫描，说明什么结果确认或驳回局部上升。')


def crystal(c):
    members=[]
    data=[]
    for sensor in (3,6,7,10,12):
        name=f'QCM Sensor Alcohol Dataset/QCM{sensor}.csv'
        members.append(name)
        stream=lines('496',name)
        next(stream)
        for j,line in enumerate(stream,1):
            v=list(map(float,line.split(';')))
            for k in range(5):
                data.append((sensor,j,v[10:].index(1)+1,k+1,*[-round(x*100) for x in v[2*k:2*k+2]]))
    src='496',members
    r=c.table(*src,'sensor trial family level first second',data,
              'Column pairs in order, class from one-hot, both signals negated and multiplied by 100.')
    diffs=[b-a for i,j,f,k,a,b in r]
    offsets=groups(r,lambda t:t[0])
    bias=[fmean(v[5]-v[4] for v in z) for z in offsets.values()]
    c.add(dict(overall=fmean(diffs),absolute=fmean(map(abs,diffs)),low=min(bias),high=max(bias),
               inconsistent=sum(abs(v)>300 for v in bias),outliers=sum(abs(d)>1000 for d in diffs)),
          '''with a as(select sensor,avg(second-first) d from t group by sensor)
          select avg(second-first),avg(abs(second-first)),(select min(d) from a),(select max(d) from a),
          (select sum(abs(d)>300) from a),sum(abs(second-first)>1000) from t''',
          '石英晶体微天平（QCM）成对读出 first、second 为原值×−100。每个 sensor 文件内 trial 一次试验，family 为类别，level 为档位。用第二减第一，报全体平均差 overall、平均绝对差 absolute，各 sensor 平均差的最小 low 和最大 high、绝对均差超过300的 sensor 数 inconsistent、单对绝对差超过1000的记录数 outliers。要求每个文件及每个单对都不过限才互换。讨论混合偏差、同一试验重复档位的影响，设计区分器件差异与读出偏差的交叉复核。',
          '同时用传感器与单对限值决定。','说明相反偏差混合可掩盖不一致。','指出同试验多档共享条件，不能视作独立试验。','交换读出路径或同源参照，说明偏差跟随器件或路径的判别结果。')
    r=c.table(*src,'sensor trial family level response',
              ((i,j,f,k,a+b) for i,j,f,k,a,b in data),'Sum of negated scaled pair at each nominal level.')
    d=[]
    for z in groups(r,lambda q:q[:2]).values():
        v=[t[-1] for t in sorted(z)]
        d.append([x-v[0]-k*(v[-1]-v[0])/4 for k,x in enumerate(v[1:-1],1)])
    c.add(dict(checks=3*len(d),bias=fmean(x for u in d for x in u),worst=max(abs(x) for u in d for x in u),
               fail=sum(max(map(abs,u))>1000 for u in d),middle=sum(u[1]<0 for u in d)),
          '''with a as(select *,first_value(response) over w l,last_value(response) over w h from t
          window w as(partition by sensor,trial order by level rows between unbounded preceding and unbounded following)),
          b as(select *,response-((5-level)*l+(level-1)*h)/4.0 d from a where level between 2 and 4)
          select count(*),avg(d),max(abs(d)),count(distinct case when abs(d)>1000 then 100*sensor+trial end),
          sum(level=3 and d<0) from b''',
          'QCM 五档校准拟只测首尾。每个 sensor 与 trial 组合是一条曲线，family 为类别，response 是两路读数之和×−100。按名义档位 level 1至5等距，以两端直线预测内三档，取观测减预测。报残差数 checks、平均 bias、最大绝对值 worst、至少一档绝对值超过1000的曲线数 fail、第3档低于预测的曲线数 middle。超差曲线比例≤10%才简化。解释端点误差的传播、档位间隔与真实刺激差异如何影响结论，提出保留哪些独立标准以验证并决定是否回退。',
          '按超差曲线比例决定，分母为曲线。','说明同一端点偏移使多档残差共同偏移或相关。','指出标称等距未必物理等距，会产生表观曲率。','使用独立核定的中间标准复核，明确超差回退。')
    r=c.table(*src,'sensor trial family level reading',
              ((i,j,f,k,a) for i,j,f,k,a,b in data if k in (4,5)),'First signal at final two nominal levels, times -100.')
    changes=[(i,f,v[1][-1]-v[0][-1]) for (i,j,f),v in groups(r,lambda q:q[:3]).items()]
    cells=groups(changes,lambda v:v[:2])
    good=[min(v[-1] for v in z)>1500 for z in cells.values()]
    c.add(dict(groups=len(cells),strong=sum(fmean(v[-1] for v in z)>1500 for z in cells.values()),reliable=sum(good),
               reversed=sum(x<=0 for i,f,x in changes),minimum=min(x for i,f,x in changes)),
          '''with a as(select sensor,family,trial,sum(case level when 5 then reading else -reading end) d from t group by sensor,family,trial),
          b as(select min(d) m,avg(d) a,sum(d<=0) n from a group by sensor,family)
          select count(*),sum(a>1500),sum(m>1500),sum(n),min(m) from b''',
          'QCM 末两档分辨率审查。reading 是第一路原值×−100。在每个 sensor 文件中按 trial 配对，求 level 5减4。按 sensor 与类别 family 分组。报组数 groups、平均差严格大于1500的组数 strong、组内每次差都大于1500的组数 reliable、所有试验中差非正的试验数 reversed、全局最小差 minimum。若要求所有组每次差均大于1500，判断用平均差筛选是否可靠。解释为何配对、何种机制可能压缩末段增益，并设计区分该机制与噪声的对照及否决条件。',
          '比较两种组数并判断平均筛选能否保证单次裕量。','说明配对消除同试验共同偏移。','具体给出饱和等缩小增益的机制。','在新重复中加入可区别机制与随机波动的参照或档位，并给拒绝标准。')


def microscope(c):
    src='HSU12',['HSU12.DAT']
    raw=[(int(b),round(float(x)*10),round(float(t)*1000)) for t,x,b in nist('HSU12')]
    r=c.table(*src,'batch distance delay',raw,'Distance times 10 and elapsed time times 1000.')
    a=[t for i,x,t in r if i<=10]
    b=[t for i,x,t in r if i>10]
    points=groups(r,lambda q:q[1])
    diffs=[fmean(t for i,x,t in z if i>10)-fmean(t for i,x,t in z if i<=10)
           for z in points.values() if min(q[0] for q in z)<=10<max(q[0] for q in z)]
    c.add(dict(naive=fmean(b)-fmean(a),common=len(diffs),adjusted=fmean(diffs),negative=sum(v<0 for v in diffs),
               worst=max(map(abs,diffs)),missing=len(points)-len(diffs)),
          '''with a as(select distance,avg(case when batch>10 then delay end)-avg(case when batch<=10 then delay end) d
          from t group by distance)
          select (select avg(case when batch>10 then delay end)-avg(case when batch<=10 then delay end) from t),
          count(d),avg(d),sum(d<0),max(abs(d)),sum(d is null) from a''',
          '声学显微镜延迟审计，distance 为距离原值×10，delay 为时间原值×1000，结果沿用表内单位。比较 batch 11至15 与1至10（前者减后者）。报不调距离的全行均差 naive、共同距离数 common、每个共同距离分别求两组均差后等权平均 adjusted、其中负差距离数 negative、最大绝对均差 worst、只在一侧有的距离数 missing。仅共同域平均差绝对值>10才启动全局零点调查。解释距离构成如何影响决策和哪些局部问题仍未排除，设计复查以区分距离效应和设备漂移。',
          '以共同域调整后均差判定。','说明两组短距离覆盖不平衡以及延迟随距离变化如何影响粗差。','指出局部差或缺乏共同支持区域不能由平均排除。','跨独立批次用相同距离标准复测，说明同距偏差如何证伪纯构成解释。')
    r=c.table(*src,'batch rangeCode transit',((i,x,t) for i,x,t in raw if x>=16),
              'Common grid only. Range times 10, time times 1000.')
    # Use forward regression, then invert on independent batches.
    fit=[(x,y) for i,x,y in r if i<=10]
    mx,my=map(fmean,zip(*fit))
    slope=fsum((x-mx)*(y-my) for x,y in fit)/fsum((x-mx)**2 for x,y in fit)
    zero=my-mx*slope
    resid=[((y-zero)/slope-x,i) for i,x,y in r if i>10]
    c.add(dict(slope=slope,zero=zero,bias=fmean(e for e,i in resid),rmse=sqrt(fmean(e*e for e,i in resid)),
               maximum=max(abs(e) for e,i in resid),failed=len({i for e,i in resid if abs(e)>1})),
          '''with a as(select avg(rangeCode) x,avg(transit) y,
          (count(*)*sum(rangeCode*transit)-sum(rangeCode)*sum(transit))*1.0/
          (count(*)*sum(rangeCode*rangeCode)-sum(rangeCode)*sum(rangeCode)) k from t where batch<=10),
          b as(select batch,k,y-x*k z,x+(transit-y)/k-rangeCode e from t,a where batch>10)
          select k,z,avg(e),sqrt(avg(e*e)),max(abs(e)),count(distinct case when abs(e)>1 then batch end) from b''',
          '显微测距。rangeCode 是距离×10，transit 是时间×1000，按表内尺度。只用 batch 1至10 全部点做带截距最小二乘，时间为响应，报斜率 slope、截距 zero；固定此直线，仅在其余批次输入实测时间代数反解距离。报距离误差（估计减实测）均值 bias、均方根 rmse、最大绝对值 maximum、至少一处绝对误差>1的批次数 failed。有一批超差即不接受通用标定。解释为何反向重拟合通常会改变结果、为何不能逐行切分，并给区分零点和增益变化的独立实验及判法。',
          '依据整批验证最大误差或失败批数判定。','指出两个拟合最小化的残差方向不同或解释同等数学原因。','指出同批共享偏差，逐行划分会混用批次。','在独立批次用至少两个距离标准复查，并通过偏差是否随距离改变区分。')
    r=c.table(*src,'batch distance timeCode',((i,x,t) for i,x,t in raw if x>=16 and i>10),
              'Batches 11 through 15. Distance times 10, time times 1000.')
    samples=[]
    for i,z in groups(r,lambda t:t[0]).items():
        ref={x:y for _,x,y in z}
        for x,y in ref.items():
            if 16<x<110:
                residual=y-ref[16]-(ref[110]-ref[16])*(x-16)/94
                samples.append((i,x,residual))
    c.add(dict(checks=len(samples),average=fmean(t[2] for t in samples),peak=max(abs(t[2]) for t in samples),
               positive=sum(t[2]>0 for t in samples),consistent=sum(all(q[2]>0 for q in z)
               for z in groups(samples,lambda t:t[1]).values())),
          '''with z as(select *,max(case when distance=16 then timeCode end) over(partition by batch) a,
          max(case when distance=110 then timeCode end) over(partition by batch) b from t),
          d as(select distance,94*timeCode-(110-distance)*a-(distance-16)*b e from z where distance between 17 and 109)
          select count(*),avg(e)/94,max(abs(e))/94.0,sum(e>0),(select count(*) from
          (select distance from d group by distance having min(e)>0)) from d''',
          '各 batch 单独以 distance 16、110 两端连接直线校准声学延迟 timeCode（距离×10、时间×1000）。仅在内点求时间观测减直线预测，结果用表内单位。报点数 checks、平均残差 average、绝对峰值 peak、正残差点数 positive，以及每批残差均严格为正的内点距离数 consistent。绝对残差不得超过8，判断两点校准能否通过。说明跨批同向偏离能否唯一证明曲率，举能产生类似现象的参照问题，设计针对性复核并给区分依据。',
          '依据峰值与8比较决策。','结合跨批同向情况，区分系统迹象与曲率证明。','提出端点参考偏差或其他能引起同向残差的具体原因。','使用独立端点和内点标准等对照，说明何种结果支持或排除参考偏差。')
    r=c.table(*src,'batch position elapsed',((i,x,t) for i,x,t in raw if x>=16 and i<=10),
              'Common grid in training batches. Position times 10 and elapsed time times 1000.')
    g=groups(r,lambda q:q[1])
    mse=fmean(variance(y for _,x,y in v) for v in g.values())
    wide=[(max(y for _,x,y in v)-min(y for _,x,y in v),x) for x,v in g.items()]
    changes=[v[1][2]-v[0][2] for v in groups(sorted(r),lambda q:q[1]).values()]
    c.add(dict(repeat=sqrt(mse),span=max(wide)[0],worst=min(x for d,x in wide if d==max(wide)[0]),
               broad=sum(d>40 for d,x in wide),paired=fmean(changes)),
          '''with a as(select position,(sum(elapsed*elapsed)-sum(elapsed)*avg(elapsed))/(count(*)-1) s,
          max(elapsed)-min(elapsed) d,max(case batch when 2 then elapsed end)-max(case batch when 1 then elapsed end) e
          from t group by position)
          select sqrt(avg(s)),max(d),min(case when d=(select max(d) from a) then position end),sum(d>40),avg(e) from a''',
          '声学量具复现性。每个 position（距离×10）上以不同 batch 的 elapsed（时间×1000）计算样本方差，等权平均后开方为 repeat。报各位置跨批极差的最大值 span、对应位置 worst（并列取小）、极差超过40的位置数 broad，以及批2减批1在相同位置上的时间差均值 paired。任一极差超40即否决用这两批近似全批一致性。解释单对均差为何不等于复现性、现有设计无法拆开什么误差，建议可拆分的实验及验证指标。',
          '按全批极差给判断。','解释单对平均反映选定两批位置偏差而非批间散布。','指出每批每位置仅一次，不能拆分批与位置交互和单次测量噪声。','安排批内同位置重复和跨批复测，并比较相应波动或方差分量。')


def machining(c):
    src='MACHINE',['MACHINE.DAT']
    raw=[(int(i),int(d),int(h),int(j),round(float(y)*10000)) for i,d,h,j,y in nist('MACHINE')]
    r=c.table(*src,'machine day shift part diameter',raw,'Diameter times 10000. Shift 1 AM, 2 PM.')
    means={i:fmean(t[-1] for t in z if t[1]<3) for i,z in groups(r,lambda q:q[0]).items()}
    hold=[(y-1240,y-means[i],i) for i,d,h,j,y in r if d==3]
    c.add(dict(before=sum(abs(a)>15 for a,b,i in hold),after=sum(abs(b)>15 for a,b,i in hold),
               fixed=sum(abs(a)>15>=abs(b) for a,b,i in hold),broken=sum(abs(b)>15>=abs(a) for a,b,i in hold),
               rmse=sqrt(fmean(b*b for a,b,i in hold)),worst=max(sum(abs(t[1])>15 for t in z)
               for z in groups(hold,lambda q:q[2]).values())),
          '''with a as(select machine,avg(diameter) m from t where day<3 group by machine),
          b as(select machine,abs(diameter-1240) x,abs(diameter-m) y from t join a using(machine) where day=3)
          select sum(x>15),sum(y>15),sum(x>15 and y<=15),sum(y>15 and x<=15),sqrt(avg(y*y)),
          (select max(f) from (select sum(y>15) f from b group by machine)) from b''',
          '加工直径 diameter 为原值×10000。按 machine 从 day 1、2 的全部工件求均值，固定补偿为1240减该均值。假定可等量平移，不取整，只在第3天逐件离线回放。规格为闭区间[1225,1255]。报补偿前后超差数 before、after，转好数 fixed、转坏数 broken，补偿后围绕1240的均方根误差 rmse 和最差单机补偿后超差数 worst。总数下降且每机超差不超过4才试用。解释中心修正与散布、回放的因果局限，设计实机对照并给否决标准。',
          '用总量和最差机双门槛决策。','说明平移不改变机内散布且可能使另一侧工件转坏。','指出回放假定实际调节按固定量生效，可能受过程漂移或非线性影响。','在新批次按机对照实调与未调并给超差否决条件。')
    r=c.table(*src,'machine day shift diameter',((i,d,h,y) for i,d,h,j,y in raw),
              'Individual part diameters times 10000, nested in machine/day/shift.')
    avg=fmean(t[-1] for t in r)
    total=fsum((q[-1]-avg)**2 for q in r)
    def residual(n):
        return fsum((len(z)-1)*variance(t[-1] for t in z) for z in groups(r,lambda q:q[:n]).values())
    m,s=residual(1),residual(3)
    bymachine={i:fmean(variance(t[-1] for t in v) for v in groups(z,lambda t:t[1:3]).values())
               for i,z in groups(r,lambda t:t[0]).items()}
    c.add(dict(machine=(total-m)/total,cells=(m-s)/total,within=s/total,
               ratio=max(bymachine.values())/min(bymachine.values()),priority=max(bymachine,key=bymachine.get)),
          '''with z as(select *,avg(diameter) over() g,avg(diameter) over(partition by machine) m,
          avg(diameter) over(partition by machine,day,shift) s from t),
          a as(select machine,sum((diameter-g)*(diameter-g)) tot,sum((m-g)*(m-g)) x,
          sum((s-m)*(s-m)) y,sum((diameter-s)*(diameter-s)) w from z group by machine)
          select sum(x)/sum(tot),sum(y)/sum(tot),sum(w)/sum(tot),max(w)/min(w),
          (select machine from a order by w desc limit 1) from a''',
          '直径 diameter 为原值×10000。将围绕总均值的离差平方和按嵌套层级分解。报机器均值相对总均值的份额 machine，机器内各 day×shift 单元均值相对该机均值的份额 cells，单元内工件相对单元均值的份额 within。每个均值差按所含件数加权，均以总平方和为分母。每台另对各单元样本方差等权平均，报最大与最小比 ratio 和最大者机号 priority。判断消去机间均值差能否去掉过半总平方和，并对单元内波动提出检查重点、归因局限及区分量具与工艺的验证方案。',
          '按机间份额与一半比较判断。','结合机号与方差比提出波动排查重点。','指出观测分解不直接证明机器因果效应，如量具或材料差异。','用同件独立重复量测与不同件比较，说明如何按结果区分。')
    r=c.table(*src,'machine day shift part deviation',((i,d,h,j,y-1240) for i,d,h,j,y in raw),
              'Diameter times 10000 minus nominal target 1240.')
    counts=[sum(abs(q[-1])>15 for q in z) for z in groups(r,lambda t:t[:3]).values()]
    pooled=comb(len(r)-sum(counts),2)/comb(len(r),2)
    clustered=fmean(comb(10-f,2)/comb(10,2) for f in counts)
    c.add(dict(defects=sum(counts),clean=sum(n==0 for n in counts),pooled=pooled,clustered=clustered,
               ratio=clustered/pooled,maxDefects=max(counts)),
          '''with a as(select machine,day,shift,sum(abs(deviation)>15) f from t group by machine,day,shift),
          b as(select sum(f) n,sum(f=0) c,max(f) m,avg((10-f)*(9-f)/90.0) z from a),
          d as(select *,(180-n)*(179-n)/32220.0 p from b) select n,c,p,z,z/p,m from d''',
          '整张加工记录视为固定有限批，deviation 为直径×10000减1240，绝对值大于15算缺陷。machine×day×shift 为单元。报缺陷件数 defects、无缺陷单元数 clean、单元最大缺陷件数 maxDefects。两种抽检均不放回，抽到缺陷即查出本批。报从全批均匀抽两件都漏检的概率 pooled、先均匀选一单元再从中均匀抽两件都漏检的概率 clustered、后者除前者 ratio。若同单元方案增加漏检风险超过1个百分点就不代用。解释聚集效应、为何本概率不能直接用于未来生产，并设计有真值的复核。',
          '以两概率之差判断可否代用。','说明缺陷在单元间分布不均使抽到低风险单元易连续漏检。','指出概率以既有固定批为条件，未来构成或过程可能变化。','在新批实施两种抽样并以全检或独立充分检测为参照，比较漏检差。')


def fatigue(c):
    src='BIRNSAUN',['BIRNSAUN.DAT']
    raw=[int(q[0]) for q in nist(src[0])]
    desc='6061-T6 铝片固定载荷试验，最大应力21000 psi，寿命单位千循环。'
    r=c.table(*src,'specimen life',enumerate(raw,1),'Original rupture life in thousands of cycles.')
    t=[v for i,v in r]
    c.add(dict(failed=sum(x<=1500 for x in t),observed=fmean(x for x in t if x<=1500),
               restricted=fmean(min(x,1500) for x in t),complete=fmean(t),
               saved=1-fsum(min(x,1500) for x in t)/sum(t),remaining=fmean(x-1500 for x in t if x>1500)),
          '''select sum(life<=1500),avg(case when life<=1500 then life end),
          avg(min(life,1500)),avg(life),1.0*sum(max(life-1500,0))/sum(life),avg(case when life>1500 then life-1500 end) from t''',
          desc+'life 为完整断裂寿命。拟每片最多跑1500，恰在上限断裂仍算观察到。报观察到断裂的片数 failed 和仅这些片的平均寿命 observed、每片平均实际占机循环 restricted、原完整均值 complete、总循环节省比例 saved、仍未断片按原寿命平均尚余的循环 remaining。只有节省≥10%且用占机均值代替完整均值的低估比例≤5%才批准。说明两门槛能否共存、两个简化均值估计对象有何差异、未断尾部为何难恢复，给节约预算下可验证的补测办法。',
          '指出节省比例等于占机均值低估比例，因此门槛不能同时满足。','区分已断条件均值与限时平均占机量。','指出停测数据不能确定上限后的持续时间或完整均值。','对未断件随机延长随访等，说明如何结合抽样或对照验证尾部。')
    r=c.table(*src,'specimen cycles',((i,t*1000) for i,t in enumerate(raw,1)),'Life converted to individual cycles.')
    v=sorted(x for i,x in r)
    n=len(v)
    # Invert an order-statistic confidence statement using exact binomial tails.
    def confidence(k):
        return sum(comb(n,x)*9**(n-x) for x in range(k,n+1))/10**n
    k=max(i for i in range(1,n+1) if confidence(i)>=.95)
    c.add(dict(rank=k,bound=v[k-1],coverage=confidence(k),nextCoverage=confidence(k+1),
               empirical=v[ceil(.1*n)-1],ties=n-len(set(v))),
          '''with recursive a(j,m) as(select 0,1.0 union all select j+1,m*(101-j)/(9.0*(j+1)) from a where j<101),
          b as(select j,sum(m) over(order by j desc)/sum(m) over() p from a),
          d as(select j,p,lead(p) over(order by j) q from b),z as(select cycles,row_number() over(order by cycles) r from t)
          select j,cycles,p,q,(select cycles from z where r=11),(select count(*)-count(distinct cycles) from t)
          from d join z on j=r where p>=0.95 order by j desc limit 1''',
          '6061-T6 铝片在最大应力21000 psi 下，cycles 为断裂循环次数。为复现实验计划，暂按独立同分布连续寿命，用第 k 小值作总体第10百分位的单侧95%置信下限。覆盖率取二项分布 Bin(n,0.1) 至少 k 次成功的概率，选择仍达95%的最大 k。报 rank、下限 bound、对应覆盖率 coverage、k+1 的 nextCoverage、经验分位 empirical（第⌈0.1n⌉小）、总数减不同寿命数 ties。判断能否按该方法支持分位数≥850000。解释覆盖率含义、重复数值对假设的提示及如何跨材料批复核并否决。',
          '按置信下限而非经验分位数决策。','解释覆盖概率针对重复抽样下界不超过真分位数，不能理解为单片寿命概率。','指出并列可能源于取整或离散记录，连续精确覆盖解释有条件。','采用独立材料批及明确批次抽样或分批核验，对下限设否决规则。')
    r=c.table(*src,'specimen passedScreen followup rupture',
              ((j,int(t>1000),max(0,min(500,t-1000)),int(t<=1500)) for j,t in enumerate(raw,1)),
              'Screen at 1000, restricted additional follow-up to 1500, cumulative rupture indicator.')
    passed=[v for v in r if v[1]]
    loss=sum(v[3] for v in passed)
    c.add(dict(entered=len(passed),events=loss,conditional=loss/len(passed),naive=loss/len(r),
               exposure=sum(x[2] for x in passed),density=loss/sum(x[2] for x in passed)*100),
          '''with a as(select sum(passedScreen) n,sum(passedScreen*rupture) d,count(*) z,sum(followup) f from t)
          select n,d,d*1.0/n,d*1.0/z,f,d*100.0/f from a''',
          desc+'通过1000时点仍未断的试片 passedScreen=1，followup 为1000后到断裂或1500为止的实测追加循环（未通过者为0），rupture=1 表示截至1500已断。计划给通过者追加试验。报进入片数 entered、期间新断数 events、条件断裂比例 conditional、以原全体作分母的区间新断比例 naive、追加总暴露量 exposure、每100千循环的断裂事件密度 density。若针对通过者预计新断比例≥50%才追加，判断是否达标。解释选择效应、事件密度不能直接当比例的原因及如何前瞻复核该门槛。',
          '按进入者条件比例与50%比较。','说明已断件不再有风险，全体分母会稀释通过者风险。','指出密度有暴露时间单位且记录实际随访长度，比例按进入片数。','独立新片复制筛选并跟踪全部通过者至断裂或截止，按相同门槛检验。')


def noise(c):
    src='FLICKER',['FLICKER.DAT']
    raw=[round(float(x[0])*1e6) for x in nist('FLICKER')]
    r=c.table(*src,'tick noise',enumerate(raw,1),'Original sequence, noise scaled by one million.')
    def allan(k):
        means=[fmean(t[1] for t in r[j:j+k]) for j in range(0,len(r),k)]
        return sqrt(fmean((u-v)**2 for u,v in zip(means,means[1:]))/2)
    widths=[1,2,5,10,20,25,50,100]
    opt=min(widths,key=allan)
    c.add(dict(single=allan(1),width=opt,minimum=allan(opt),long=allan(100),
               penalty=allan(100)/allan(opt)-1,pairs=len(r)//100-1),
          '''with widths(k) as(values(1),(2),(5),(10),(20),(25),(50),(100)),
          a as(select k,(tick-1)/k b,avg(noise) m from t,widths group by k,b),
          z as(select k,m-lag(m) over(partition by k order by b) d from a),
          g as(select k,sqrt(sum(d*d)/(2*count(d))) v,count(d) n from z group by k)
          select (select v from g where k=1),k,v,(select v from g where k=100),
          (select v from g where k=100)/v-1,(select n from g where k=100) from g order by v,k limit 1''',
          '闪烁噪声 noise 为原值×10⁶，按 tick 等间隔。为选积分时长，从首点起分不重叠等长块，候选宽度1、2、5、10、20、25、50、100点。各宽度的稳定性指标为相邻块均值之差的平方取平均后除2再开方（Allan 偏差）。报单点指标 single、指标最小的宽度 width（并列取小）、最小值 minimum、100点指标 long、后者相对最小值增加比例 penalty、100点的相邻差数 pairs。若增加≤5%才允许默认100点。解释长时平均为何可能变差、相邻差的独立性，设计不因选宽而乐观的确认试验和否决标准。',
          '按相对增加与5%比较决定。','说明低频漂移或相关噪声不会按白噪声规律持续下降。','指出相邻差共用中间块，长宽度有效证据有限。','冻结选宽，在独立长序列上对照100点方案并给否决条件。')
    r=c.table(*src,'tick reading magnitude',((i,x,abs(x)) for i,x in enumerate(raw,1)),
              'Original scaled series with absolute magnitude.')
    runs=[]
    n=0
    for i,x,y in r:
        if y>10000:
            n+=1
        elif n:
            runs.append(n)
            n=0
    if n:
        runs.append(n)
    p=sum(runs)/len(r)
    c.add(dict(points=sum(runs),episodes=len(runs),longest=max(runs),alerts=sum(j>=3 for j in runs),
               windows=sum(max(0,j-2) for j in runs),iid=(len(r)-2)*p**3),
          '''with a as(select tick,tick-row_number() over(order by tick) g from t where magnitude>10000),
          b as(select count(*) l from a group by g),s as(select count(*) n,avg(magnitude>10000) p from t)
          select sum(l),count(*),max(l),sum(l>=3),sum(max(l-2,0)),(n-2)*p*p*p from b,s''',
          '用闪烁噪声回放误报。reading 是原值×10⁶，magnitude 是其绝对值。按 tick 将 magnitude 严格超过10000的连续点合为一段，符号不影响，遇到未超即断。连续三点才报警，每段只报一次。报超点数 points、段数 episodes、最长段点数 longest、报警次数 alerts、所有连续三点全超的滑窗数 windows，以及假定各点独立、边际取实测超点率时全超三点窗数期望 iid。若实际窗数大于期望两倍则拒用独立模型做容量估算。解释窗与事件差别、拒用判据的统计局限，提出能保留时序特征的复核。',
          '以滑窗数量对独立期望两倍判定。','说明长段贡献多个重叠窗但只报一次。','说明两倍是工程阈值，窗口重叠或边际估计等影响显著性。','使用独立连续记录或保留相关的块重采样并核查报警或窗数分布。')
    r=c.table(*src,'segment offsetInBlock value',
              ((i//50+1,i%50+1,v) for i,v in enumerate(raw)),'Original order mapped to 50-point blocks, values scaled by 1e6.')
    blocks=groups(r,lambda q:q[0])
    means={j:fmean(v[-1] for v in z) for j,z in blocks.items()}
    frozen=fmean(means[j] for j in range(1,6))
    errors=[(j,abs(means[j]-frozen),abs(means[j]-means[j-1])) for j in range(6,21)]
    c.add(dict(reference=frozen,static=fmean(b for j,b,a in errors),adaptive=fmean(a for j,b,a in errors),
               better=sum(a<b for j,b,a in errors),largest=max(a for j,b,a in errors),
               excess=max(a-b for j,b,a in errors)),
          '''with a as(select segment,avg(value) m from t group by segment),
          b as(select *,lag(m) over(order by segment) p,avg(case when segment<=5 then m end) over() g from a),
          z as(select g,abs(g-m) u,abs(p-m) v from b where segment>5)
          select g,avg(u),avg(v),sum(v<u),max(v),max(v-u) from z''',
          '零点补偿回放，value 为闪烁噪声原值×10⁶，每个 segment 是连续50点。固定法用前5块全部值的均值 reference 作零点，跟踪法只用紧邻上一整块均值。对第6块起逐块求本块均值减各法零点的绝对值。报固定与跟踪的平均绝对偏差 static、adaptive，跟踪严格优于固定的块数 better，跟踪最大绝对偏差 largest，以及逐块跟踪绝对偏差减固定绝对偏差的最大值 excess。均误差至少降20%且额外损失不超过2500才切换。说明使用本块估零的评估问题、跟踪对真实慢信号的风险，设计有参照的信号保真验证与否决条件。',
          '按平均降幅和最坏额外损失双门槛判断。','指出本块均值作本块零点会泄漏未来信息或机械消除评分残差。','解释真实低频变化也可能被当作零漂减去。','用已知慢变输入或独立参照验证恢复效果，给幅值偏差等否决条件。')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline',action='store_true',help='Require the ten pinned archives in the local cache.')
    args=parser.parse_args()
    RAW.mkdir(parents=True,exist_ok=True)
    c=Corpus({key:prepare(key,args.offline) for key in SOURCES})
    for build in (turbine,sensors,edge,wave,motor,crystal,microscope,machining,fatigue,noise):
        build(c)
    c.finish()


if __name__=='__main__':
    main()
