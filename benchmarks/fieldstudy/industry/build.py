"""Independent engineering fieldstudy tasks. Python direct calculations with SQL cross-checks."""
import argparse
from collections import Counter, defaultdict
import csv
from hashlib import sha256
import io
import json
from math import ceil, isclose, isfinite, sqrt
from pathlib import Path
import sqlite3
from statistics import fmean, median, pvariance
import subprocess
import tempfile
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3]/'build/fieldstudy/industry'
RAW = OUT/'raw'
NIST = 'https://www.itl.nist.gov/div898/handbook/datasets'
UCI = 'https://archive.ics.uci.edu/static/public/'
SOURCES = {
    '846': ('accelerometer', 'Accelerometer',
            'G. Scalabrini Sampaio, A. Rabello de Aguiar Vallim Filho, L. Santos de Silva, L. Augusto da Silva', 'C5Q61V', 770989,
            '00557d031124defb8cebc6ae62cb1833e4cadde546c6c2b1997a8925d92816b0'),
    '235': ('individual+household+electric+power+consumption', 'Individual Household Electric Power Consumption',
            'G. Hebrail, A. Berard', 'C58K54', 20640916,
            '9f84b46ade8a2d8e1286ec4b2b6c2987a45a755c59f263be3b3b3d10dfbda3ff'),
    'BERGER1': ('', 'Alaska pipeline ultrasonic calibration',
            'Berger, NIST', '', 2938,
            'a87e31e81c2c91c83e26b75bf8bd5c9a448c4eaf6f4bf3fc20ee899254d6fb30'),
    'SHEESLE2': ('', 'Light bulb lead wire welding',
            'J. Sheesley, General Electric (Experiments in Industry, pp. 54–57)', '', 1922,
            '574a59a016baee0388f854d8ce57653562bcf4274ea1a1e417f2ab0d54819186'),
    'SPLETT3': ('', 'Boulder eddy current probe sensitivity',
            'NIST/SEMATECH e-Handbook', '', 1299,
            'db8e6340ef1ef81039b5e26d18b21ad5a794bd39eb0b3774e3e49ad00a52cb16'),
    'UGIANSKY': ('', 'ASTM stress corrosion study',
            'G. Ugiansky, NIST', '', 1994,
            '04f3c055d0d58e6c5e740c80542f3329688f8699e627cf20f1eef89d8575f438'),
    'SPLETT2': ('', 'Charpy V-notch testing',
            'J. Splett, NIST', '', 2231,
            'f64ec8e7ab03a09d17075ec17ca263e66994c20c464aed498698d3ecf6dfb647'),
    'PONTIUS': ('', 'Load cell deflection calibration',
            'P. Pontius, NIST', '', 1778,
            '7854389f4b3058fc1d1f03250843d2c2ef00e09162939339769e9cb9ab1e8d8c'),
    'CHWIRUT2': ('', 'Ultrasonic attenuation calibration',
            'D. Chwirut, NIST', '', 1808,
            '9e6654466ffdaf2b1a3760652000b5a08fb6fc3eaab6fb3a8ae735a2aa6e32e5'),
    'GAS_FURNACE': ('', 'Gas furnace input and carbon dioxide',
            'NIST/SEMATECH e-Handbook, Box–Jenkins gas furnace series', '', 4945,
            'c05adf2cf1c38eb0f20159a26ea5a9da9fe43d74c8551ac84d69727d201fc691'),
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


def nist(key):
    skip=1 if key=='GAS_FURNACE' else 25
    text=(RAW/(key+'.DAT')).read_text(encoding='ascii')
    return [tuple(map(parse,line.split())) for line in text.splitlines()[skip:] if line.strip()]


def archive_rows(key, member, delimiter=','):
    with ZipFile(RAW/(key+'.zip')) as z, z.open(member) as raw:
        rows=csv.reader(io.TextIOWrapper(raw,encoding='ascii'),delimiter=delimiter)
        next(rows)
        yield from rows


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
        require(0<len(data)<=500000 and all(isfinite(v) for row in data for v in row),tag+' rows')
        self.audit.append(dict(id=tag,source=self.sources[uid],members=members,columns=names,
                               projection=change,bytes=size,sha256=digest(self.path),rows=len(data)))
        return data

    def add(self, expected, query, question, *rubric):
        meta=self.audit[-1]
        tag=meta['id']
        require(len(self.tasks)+1==len(self.audit) and 4<=len(expected)<=7 and
                len(rubric)==len(set(rubric))==4 and all(x.strip() for x in rubric),tag+' task')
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
           '，另给字符串键 diagnosis，用中文按题意说明决策证据、机制、局限及可证伪的验证设计。比例按小数表达，不乘100，计数用整数，其余数值至少保留六位小数或给出原值。')
        require(len(q)<1500,tag+' length')
        src=meta['source']
        self.tasks.append(dict(id=tag,domain='industry',sourceId=src['sourceId'],sourceName=src['sourceName'],
                               url=src['url'],csv=self.path.name,rows=meta['rows'],sha256=meta['sha256'],
                               question=q,questionSha256=sha256(q.encode()).hexdigest(),expected=expected,
                               tolerance={k:0 if type(v) is int else 0.00001 for k,v in expected.items()},rubric=rubric))
        print('verified',tag,meta['rows'],flush=True)

    def finish(self):
        counts=Counter(t['sourceId'] for t in self.tasks)
        require(len(self.tasks)==len(self.audit)==35 and 8<=len(counts)==len(self.sources)
                and max(counts.values())<=5,'incomplete')
        require(all(len({t[k] for t in self.tasks})==35 for k in ('sha256','questionSha256')),'duplicates')
        for name,obj in [('manifest',self.tasks),('provenance',self.audit)]:
            path=OUT/(name+'.tmp')
            path.write_text(json.dumps(obj,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')
            path.replace(OUT/(name+'.json'))
        print(len(counts),'sources',sum(t['rows'] for t in self.tasks),'rows',sum(len(t['expected']) for t in self.tasks),'scalars')


def fan(c):
    src='846',['accelerometer (1).csv']
    raw=[]
    ticks=Counter()
    for a,b,*v in archive_rows(src[0],src[1][0]):
        ticks[a,b]+=1
        raw.append((int(a),int(b),ticks[a,b],*(round(float(x)*1000) for x in v)))
    require(len(ticks)==51 and set(ticks.values())=={3000},'fan runs')
    prefix='风扇两块配重的布置 mode 为1相邻、2垂直、3对置，pct 为转速设定百分数。表中每种 mode 和 pct 组合为一个工况。加速度读数为原刻度×1000。'
    note='Accelerometer readings ×1000. '
    r=c.table(*src,'mode pct x y z',((m,p,x,y,z) for m,p,t,x,y,z in raw),note+'All configurations.')
    rms={k:sqrt(sum(pvariance(a) for a in list(zip(*v))[2:])) for k,v in groups(r,lambda x:x[:2]).items()}
    ratio={p:rms[3,p]/v for (m,p),v in rms.items() if m==1}
    c.add(dict(wins=sum(x<1 for x in ratio.values()),worst=max(ratio.values()),best=min(ratio.values()),
               high=fmean(x for p,x in ratio.items() if p>=70),peak=max(ratio,key=ratio.get)),
          '''with a as (select mode,pct,sqrt(avg(x*x+y*y+z*z)-avg(x)*avg(x)-avg(y)*avg(y)-avg(z)*avg(z)) v
          from t group by mode,pct), b as(select a.pct, a.v/q.v r from a join a q using(pct)
          where a.mode=3 and q.mode=1)
          select sum(r<1),max(r),min(r),avg(case when pct>=70 then r end),
          (select pct from b order by r desc,pct limit 1) from b''',
          prefix+'每个布置和转速组合的振动量为三轴各自总体方差之和开方。逐转速算对置与相邻的振动量比，报比值小于1的转速数 wins、最大比值 worst、最小比值 best、pct≥70的各转速比值等权均值 high、最大比值对应 pct 值 peak（并列取低）。高速均比低于0.3可试用，对全速推广另要求最大比不超1。解释配重几何如何影响激励、低速比值为何会偏离理想推断，设计能推翻配重解释的对照。',
          '结合高速均比与最坏比区分高速试用和全速推广。','说明对置配重的离心力矢量可部分抵消，相邻更易叠加。',
          '解释低速信号接近底噪、安装偏心或结构响应等会干扰比值。','同速重复换位并测同步振动，指出何种对照结果削弱配重解释。')

    r=c.table(*src,'mode pct tick x y z',(v for v in raw if v[1]>=70),note+'pct >= 70, tick within run from 1.')
    def rail(v):
        return min(v[-3:])<=-8000 or max(v[-3:])>=7996
    seg=groups(r,lambda v:v[:2])
    f={k:fmean(map(rail,g)) for k,g in seg.items()}
    c.add(dict(hits=sum(map(rail,r)),both=sum(sum(a in (-8000,7996) for a in v[-3:])>=2 for v in r),
               reject=sum(x>.005 for x in f.values()),maximum=max(f.values()),
               onset=min(p for (m,p),x in f.items() if x>.005),
               adjacent=sum(rail(u) and rail(v) and u[:2]==v[:2] for u,v in zip(r,r[1:]))),
          '''with a as(select *, (x in(-8000,7996))+(y in(-8000,7996))+(z in(-8000,7996)) n from t),
          b as(select *,lag(n) over(partition by mode,pct order by tick) prev from a),
          d as(select pct,avg(n>0) h from a group by mode,pct)
          select sum(n>0),sum(n>=2),(select sum(h>0.005) from d),(select max(h) from d),
          (select min(pct) from d where h>0.005),sum(n>0 and prev>0) from b''',
          prefix+'各 mode×pct 内 tick 每20毫秒递增1。任一轴等于−8000或7996记疑似触顶，给触顶点数 hits、同点至少两轴触顶的点数 both、触顶率严格高于0.5%的工况数 reject、工况触顶率最大值 maximum、超标工况最低 pct 值 onset、同工况连续两个点均触顶的重叠点对总数 adjacent。超标工况暂停用于峰值排序，请指出要暂停哪些布置和转速。说明削顶对峰值和频谱的影响、边界命中为何不足以定性，设计复测并给解除暂停的证据。',
          '据触顶率和起始转速明确暂停范围，按工况筛选。','说明削顶压低峰值且波形失真可引入谐波。',
          '边界码也可能因量化等真实命中，不能直接认定过量程。','用同步宽量程参考等复核，说明峰形或幅值一致及触顶率达标等解除依据。')

    r=c.table(*src,'mode pct tick yReading',((m,p,t,y) for m,p,t,x,y,z in raw),note+'Y-axis, tick within run.')
    blocks=groups(r,lambda v:(*v[:2],(v[2]-1)//500))
    std={k:sqrt(pvariance(x[3] for x in v)) for k,v in blocks.items()}
    cuts={p:1.5*max(std[3,p,i] for i in range(3)) for p in range(20,101,5)}
    test=[(m,p,s>cuts[p]) for (m,p,i),s in std.items() if i>=3]
    c.add(dict(falseAlarm=sum(a for m,p,a in test if m==3),miss=sum(not a for m,p,a in test if m!=3),
               slow=sum(not a for m,p,a in test if m!=3 and p<50),
               weak=fmean(a for m,p,a in test if m==2),limit=max(cuts.values())),
          '''with a as(select mode,pct,(tick-1)/500 j,sqrt(avg(yReading*yReading)-avg(yReading)*avg(yReading)) s
          from t group by mode,pct,j), b as(select pct,max(s)*1.5 h from a where mode=3 and j<3 group by pct)
          select sum(mode=3 and s>h),sum(mode<>3 and s<=h),sum(mode<>3 and pct<50 and s<=h),
          avg(case when mode=2 then s>h end),max(h) from a join b using(pct) where j>=3''',
          prefix+'以对置为阴性，另两种为阳性。各工况按 tick 从1起每500点切非重叠块，取 yReading 的总体标准差。同 pct 对置前3块中最大标准差的1.5倍作阈值，该转速各布置只评后3块，严格超过报阳性。报误报块数 falseAlarm、漏报块数 miss、其中 pct<50 的漏报块数 slow、垂直布置阳性块的检出比例 weak 及全转速最大阈值 limit。漏报不超5且误报不超2才保留。解释速度依赖和切块验证的乐观偏差，给出部署前独立复核及失败条件。',
          '按误报漏报两限判断并指出低速漏报贡献。','解释低速不平衡激励较弱或背景相对较强会使类别难分。',
          '同一运行的前后块共享安装或设备状态，不等价独立泛化。','按新设备或重装运行隔离训练与测试，以分速误漏水平检验是否失败。')

    r=c.table(*src,'pct x y z',((p,x,y,z) for m,p,t,x,y,z in raw if m==3),note+'Opposite weights only.')
    shares={}
    for p,g in groups(r,lambda v:v[0]).items():
        e=list(map(pvariance,list(zip(*g))[1:]))
        shares[p]=[a/sum(e) for a in e]
    floor=[min(v) for v in zip(*shares.values())]
    c.add(dict(xmin=floor[0],ymin=floor[1],zmin=floor[2],
               flips=sum(v[1]<max(v) for v in shares.values()),pair=min(1-v[2] for v in shares.values()),
               cost=max(v[2] for p,v in shares.items() if p>=80)),
          '''with a as(select pct,avg(x*x)-avg(x)*avg(x) i,avg(y*y)-avg(y)*avg(y) j,avg(z*z)-avg(z)*avg(z) k
          from t group by pct),b as(select *,i+j+k s from a)
          select min(i/s),min(j/s),min(k/s),sum(j<max(i,j,k)),min((i+j)/s),
          max(case when pct>=80 then k/s end) from b''',
          '对置配重风扇拟精简加速度通道。三轴均为加速度原读数×1000，pct 为转速百分数。逐转速求每轴总体方差占三轴方差和的比例。报三轴各自最小占比 xmin、ymin、zmin，y 轴占比严格小于该转速最大占比的转速数 flips，x 和 y 的占比之和的最小值 pair，以及 pct≥80 时删 z 轴损失占比的最大值 cost。比较三种单轴、xy 双轴和全轴，保留比例在每个速度均至少70%才合格，选最少通道。解释方向变化的物理可能性、能量代理对诊断的盲点，设计反证。',
          '用最差占比给出满足约束的最简方案。','说明结构振型变化或传感器安装方向等可使能量在轴间转移。',
          '指出低能量通道也可能含关键故障特征，方差占比不等于检出率。','在独立已知故障上并行比较删轴与全轴检出，给出否定删轴的条件。')

    r=c.table(*src,'mode pct tick xReading',((m,p,t,x) for m,p,t,x,y,z in raw if m!=3),note+'Modes 1, 2 and X-axis.')
    g=groups(r,lambda v:v[:2])
    pairs={k:[v[-1]-u[-1] for u,v in zip(a,a[1:])] for k,a in g.items()}
    q={k:fmean(y*y for y in v)/pvariance(a[-1] for a in g[k]) for k,v in pairs.items()}
    c.add(dict(fold=sum(p*19>1500 for m,p in q),lowest=min(p for m,p in q if p*19>1500),
               apparent=50-1900/60,below=fmean(v for (m,p),v in q.items() if p<=75),
               above=fmean(v for (m,p),v in q.items() if p>75),maximum=max(q.values())),
          '''with a as(select *,lag(xReading) over(partition by mode,pct order by tick) b from t),
          d as(select pct,avg((xReading-b)*(xReading-b))/(avg(xReading*xReading)-avg(xReading)*avg(xReading)) r
          from a group by mode,pct)
          select sum(pct*19>1500),min(case when pct*19>1500 then pct end),50-1900/60.0,
          avg(case when pct<=75 then r end),avg(case when pct>75 then r end),max(r) from d''',
          prefix+'取表中已有的两种布置，每工况 tick 间隔20 ms，假定转速为1900×pct/100 rpm。求一倍转频严格超过奈奎斯特频率的工况数 fold、其中最低 pct 数值 lowest、100%时一倍频折回到0至25 Hz范围的频率 apparent（Hz）。各工况取相邻 xReading 差值的均方除以原序列总体方差，给 pct≤75、>75 两组各自工况等权均值 below、above 和全局最大值 maximum。判断能否仅据差分指标变化判定一倍频迁移，说明歧义及对照验证。',
          '结合折叠范围和指标比较，拒绝仅据此唯一识别一倍频。','说明不同真实频率可采出相同低频，指出折回机制。',
          '说明差分量受谐波、其他频率、噪声或设定转速与实速不符等影响。','用转速同步和高采样率参考复核，说明何种谱线对比推翻迁移解释。')


def metering(c):
    src='235',['household_power_consumption.txt']
    raw=[]
    for d,t,p,q,u,i,a,b,z in archive_rows(src[0],src[1][0],';'):
        if d.endswith('/2008'):
            break
        if not d.endswith('/2007') or any(v in ('','?') for v in (p,u,i,a,b,z)):
            continue
        day,month,year=map(int,d.split('/'))
        minute=int(t[:2])*60+int(t[3:5])
        raw.append((month*100+day,minute,round(float(p)*1000),round(float(u)*100),round(float(i)*10),
                    round(float(a)),round(float(b)),round(float(z))))
    require(len({v[:2] for v in raw})==len(raw),'nonunique timestamps')
    note='One metering site in 2007, complete minutes only, date = 100*month+day, minute of day from zero. '
    pre='单户用电记录回放，dateCode=100×月+日，minute 从每日0点起计，缺测分钟已删，powerW 是该分钟平均有功功率。'
    r=c.table(*src,'dateCode minute powerW kitchenWh laundryWh thermalWh',
              ((d,t,p,a,b,z) for d,t,p,u,i,a,b,z in raw if d<701),note+'Jan–Jun. kW to W, submeter Wh.')
    err=[p-60*(a+b+z) for d,t,p,a,b,z in r]
    byhour=groups(r,lambda v:(v[0],v[1]//60))
    e=[sum(p-60*(a+b+z) for d,t,p,a,b,z in h) for h in byhour.values() if len(h)==60]
    c.add(dict(negative=sum(x<0 for x in err),minimum=min(err)/60,excess=-sum(x for x in err if x<0)/60,
               net=sum(err)/60000,hours=len(e),persistent=sum(x<0 for x in e)),
          '''with a as(select *,powerW-60*(kitchenWh+laundryWh+thermalWh) v from t),
          b as(select sum(v) s from a group by dateCode,minute/60 having count(*)=60)
          select sum(v<0),min(v)/60.,sum(max(0,-v))/60.,sum(v)/60000.,(select count(*) from b),
          (select sum(s<0) from b) from a''',
          pre+'厨房、洗衣间和温控三分表给每分钟电量 Wh。用总表电量减三分表和。报负残差分钟数 negative、最小残差 minimum（Wh）、逐分钟负值清零额外增加的电量 excess（Wh）、全表未截断净残差 net（kWh）。再按每日整点起算的60分钟分组，报完整小时数 hours 和其中未截断合计仍为负的小时数 persistent。仅当完整小时存在负值才触发系统偏差排查。说明截断后果，区分短时错位和比例误差，设计鉴别试验。',
          '据完整小时负值数决定是否触发，同时承认分钟异常。','解释截断只抬高未分表电量估计并破坏总量平衡。',
          '说明时钟错位或量化可部分抵消，增益偏差可能持续且会被未计负载掩盖。','同步独立计量已知阶跃及稳定负载，用边沿或稳态残差模式区分错位和增益。')

    r=c.table(*src,'dateCode minute powerW thermalWh',((d,t,p,z) for d,t,p,u,i,a,b,z in raw if 301<=d<1201),
              note+'Mar–Nov. Third circuit Wh with whole-site W.')
    q=[(sum(p for d,t,p,z in g),sum(z*60 for d,t,p,z in g))
       for g in groups(r,lambda v:(v[0],v[1]//15)).values() if len(g)==15]
    peak=max(p for p,z in q)
    c.add(dict(periods=len(q),peak=peak/15,after=max(p-z for p,z in q)/15,
               relief=min(z for p,z in q if p==peak)/15,high=sum(p>60000 for p,z in q),
               remain=sum(p-z>60000 for p,z in q),removed=sum(z for p,z in q)/60000),
          '''with a as(select sum(powerW) p,sum(60*thermalWh) z from t
          group by dateCode,minute/15 having count(*)=15)
          select count(*),max(p)/15.,max(p-z)/15.,(select min(z)/15. from a where p=(select max(p) from a)),
          sum(p>60000),sum(p-z>60000),sum(z)/60000. from a''',
          pre+'以每天0点对齐、互不重叠的15分钟均功率计需量，仅用完整窗。假设无回补地扣去温控支路 thermalWh 的全部电量。报窗数 periods、扣前与扣后的全期最大需量 peak、after（W）、原峰值窗自身降幅 relief（W，并列取最小降幅）、扣前与扣后严格超过4000 W的窗数 high、remain 以及完整窗扣除总电量 removed（kWh）。判断能否单靠该支路满足4000 W上限。解释峰值迁移和实际负载限制，给出可检验的调度验证。',
          '用扣后最大值和超限数判定在乐观假设下是否达标。','解释原峰窗口降幅和全期降幅可因其他窗口接替而不同。',
          '指出温控服务约束或负荷回补使无代价全扣不现实。','同类日对照实测调度，覆盖恢复期并以新峰或服务越界为失败条件。')

    r=c.table(*src,'dateCode minute powerW centiV deciA',
              ((d,t,p,u,i) for d,t,p,u,i,a,b,z in raw if 301<=d<1101 and i>0),
              note+'Mar–Oct with positive current. W, 0.01 V and 0.1 A.')
    vals=[(1000*p,u*i,i) for d,t,p,u,i in r]
    high=[p/s for p,s,i in vals if i>=100]
    c.add(dict(exceed=sum(p>s for p,s,i in vals),margin=sum(p>1.02*s for p,s,i in vals),
               light=fmean(p/s for p,s,i in vals if i<20),heavy=fmean(high),
               aggregate=sum(p for p,s,i in vals)/sum(s for p,s,i in vals),
               bad=sum(p>1.02*s and i>=100 for p,s,i in vals)),
          '''with a as(select powerW*1000 p,centiV*deciA s,deciA i from t)
          select sum(p>s),sum(100*p>102*s),avg(case when i<20 then p*1./s end),
          avg(case when i>=100 then p*1./s end),sum(p)*1./sum(s),sum(100*p>102*s and i>=100) from a''',
          pre+'centiV 和 deciA 分别以0.01 V和0.1 A记录分钟平均电压和电流，限正电流。以有功功率除以两均值相乘所得 VA 估计功率因数，不截断。阈值用精确十进制比较，可按整数交叉相乘。报比值严格超过1和1.02的分钟数 exceed、margin，电流<2 A和≥10 A两组比值均值 light、heavy，全表有功功率和除以 VA 和的 aggregate，以及≥10 A组比值>1.02的分钟数 bad。仅重载组出现>1.02才升级复核。解释越界来源、加权差异和复现实验。',
          '以重载越界数决定升级，并结合轻重载结果。','说明独立平均再相乘与同步瞬时或同窗真实测量有差异，或轻载量化放大比值误差。',
          '说明总比值按视在功率代理加权，不能当作逐分钟等权值或直接证明能效。','用同步功率分析仪在不同负荷对照，给出区分测量误差与计算伪差的条件。')

    r=c.table(*src,'dateCode minute centiV deciA',
              ((d,t,u,i) for d,t,p,u,i,a,b,z in raw if d<=831),
              note+'Jan–Aug voltage and current ×100 and ×10.')
    edges=[((j-i)/10,(u-v)/100) for (d,t,u,i),(e,h,v,j) in zip(r,r[1:]) if d==e and h==t+1 and abs(j-i)>=80]
    up=[v/i for i,v in edges if i>0]
    down=[v/i for i,v in edges if i<0]
    c.add(dict(rises=len(up),falls=len(down),rise=fmean(up),fall=fmean(down),
               pooled=sum(i*v for i,v in edges)/sum(i*i for i,v in edges),
               opposite=sum(v*i<=0 for i,v in edges)),
          '''with a as(select minute-lag(minute) over w g,deciA-lag(deciA) over w i,
          lag(centiV) over w-centiV v from t window w as(partition by dateCode order by minute))
          select sum(i>0),sum(i<0),avg(case when i>0 then v*0.1/i end),avg(case when i<0 then v*0.1/i end),
          sum(v*i)*0.1/sum(i*i),sum(v*i<=0) from a where g=1 and abs(i)>=80''',
          '单户供电记录中 dateCode 为日期代码，minute 为当日分钟，centiV 单位0.01 V，deciA 单位0.1 A。只用同日相邻且时间差正好1分钟、电流变化绝对值至少8 A（表中相差至少80）的点对。令 I 为后减前的电流变化(A)，V 为前减后的电压降(V)。报升降电流点对数 rises、falls，各自 V/I 均值 rise、fall（Ω），合并过原点斜率 pooled=ΣIV/ΣI² 及 IV≤0点对数 opposite。两方向均值相差不超0.03 Ω且 pooled 为正才试用此线性压降代理。讨论为何不能直接认定为线阻，给出可证伪验证。',
          '按方向差与斜率双条件判断。','说明负载变化与源阻抗可引起反向电压变化。',
          '指出上游电压波动、无功、分钟平均错位等会污染线阻解释。','以同步上下游测量和受控负载阶跃复核，说明何种残差或方向差推翻代理。')

    r=c.table(*src,'dateCode minute kitchenWh laundryWh powerW',
              ((d,t,a,b,p) for d,t,p,u,i,a,b,z in raw if d>=501),
              note+'May–Dec with first two branches, minute Wh and total W.')
    joint=[(p,a,b) for d,t,a,b,p in r if a>=15 and b>=15]
    day=groups(r,lambda v:v[0])
    expected=sum(sum(x[2]>=15 for x in g)*sum(x[3]>=15 for x in g)/len(g) for g in day.values())
    c.add(dict(overlap=len(joint),expected=expected,ratio=len(joint)/expected,
               peaks=sum(p>5000 for d,t,a,b,p in r),covered=sum(p>5000 for p,a,b in joint),
               avoid=sum(p>5000>=p-60*b for p,a,b in joint)),
          '''with a as(select dateCode,sum(kitchenWh>=15)*1.*sum(laundryWh>=15)/count(*) s from t group by dateCode),
          b as(select powerW p,laundryWh*60 w,(kitchenWh>=15 and laundryWh>=15) j from t)
          select sum(j),(select sum(s) from a),sum(j)/(select sum(s) from a),sum(p>5000),
          sum(j and p>5000),sum(j and p>5000 and p-w<=5000) from b''',
          pre+'厨房及洗衣间分表每分钟≥15 Wh各记活跃。报同时活跃分钟数 overlap、每日固定两路各自活跃分钟数且在当日有效分钟中独立均匀重排时重合总数期望 expected、实测除以期望 ratio。报全表>5000 W分钟数 peaks、其中同时活跃数 covered、仅同时活跃时扣掉整个洗衣间用电后能从>5000降至≤5000 W的分钟数 avoid。若至少消除一半超限才优先错峰。解释独立基线的偏差、分表可移性局限，给出替代检验与决策否证。',
          '据可消除数占全部超限的比例判断，区分覆盖和消除。','指出共同作息或连续运行会破坏单日均匀独立假设，重合不证明联动。',
          '洗衣间多设备或回补约束使全量扣除不代表可移负荷。','提出分时或保留连续段的比较，或随机调度对照，以实际削峰不足等结果否证。')


def defects(c):
    src='BERGER1',['BERGER1.DAT']
    raw=nist(src[0])
    pre='管道超声缺陷尺寸按原刻度，field 为现场值，lab 为实验室参照，重复行保留。'
    r=c.table(*src,'field lab batch',raw,'Paired sizes and batch as recorded.')
    train=[(x,y) for x,y,b in r if b<=4]
    mx,my=map(fmean,zip(*train))
    slope=sum((x-mx)*(y-my) for x,y in train)/sum((x-mx)**2 for x,y in train)
    intercept=my-slope*mx
    err=[(abs(y-x),abs(y-slope*x-intercept),y-slope*x-intercept) for x,y,b in r if b>=5]
    c.add(dict(slope=slope,intercept=intercept,raw=fmean(a for a,b,v in err),
               fitted=fmean(b for a,b,v in err),worse=sum(a<b for a,b,v in err),
               under=max(v for a,b,v in err)),
          '''with m as(select count(*) n,sum(field) x,sum(lab) y,sum(lab*field) xy,sum(field*field) xx
          from t where batch<=4),a as(select *, (n*xy-x*y)/(n*xx-x*x) s from m),
          d as(select s,(y-s*x)/n h,lab-field r,lab-field*s-(y-s*x)/n e from t,a where batch>4)
          select s,h,avg(abs(r)),avg(abs(e)),sum(abs(e)>abs(r)),max(e) from d''',
          pre+'仅批次1至4用带截距最小二乘拟合 lab 对 field 的直线，报 slope、intercept。仅批次5、6合并逐行评估，报原现场值和校正值相对参照的平均绝对误差 raw、fitted，校正后绝对误差严格增大的记录数 worse 及最大低估 under（lab 减校正值的最大值）。平均绝对误差下降且 under≤20 才转入试用。解释把反向回归求逆是否等价、跨批次失效原因并设计可否定校正的试验。',
          '按留出批平均误差与最坏低估双限判断。','说明直接预测参照与把反向最小二乘直线求逆损失方向不同。',
          '指出批间尺寸范围、现场条件或系统偏差变化会影响校正迁移。','用独立批次盲测覆盖关键尺寸，对比未校正和校正并给拒用条件。')

    r=c.table(*src,'field lab testSet',((x,y,int(b>=5)) for x,y,b in raw),'Batch 1–4 train, 5–6 test.')
    def risk(cut,test):
        miss=sum(x<cut and y>=60 for x,y,b in r if b==test)
        false=sum(x>=cut and y<60 for x,y,b in r if b==test)
        return 5*miss+false,miss,false
    cut=min(range(20,61,5),key=lambda t:(risk(t,0)[0],-t))
    cost,miss,false=risk(cut,1)
    c.add(dict(cut=cut,train=risk(cut,0)[0],miss=miss,falseAlarm=false,test=cost,baseline=risk(45,1)[0]),
          '''with recursive k(z) as(values(20) union all select z+5 from k where z<60),
          a as(select z,testSet,sum(field<z and lab>=60) m,sum(field>=z and lab<60) f from t,k group by z,testSet),
          b as(select *,m*5+f s from a),d as(select z,s from b where testSet=0 order by s,z desc limit 1)
          select d.z,d.s,m,f,b.s,(select s from b where testSet=1 and z=45) from b join d using(z) where testSet=1''',
          pre+'lab≥60为目标，field≥阈值转复检，每次漏检损失5，每次误报1，正确无损失。只在 testSet=0 的批次中从20到60步长5挑总损失最低的阈值 cut，同分取大，报训练总损失 train。在 testSet=1 报选定阈值的漏检数 miss、误报数 falseAlarm、总损失 test 及阈值45的总损失 baseline。只有测试损失严格下降且零漏检才替代45。解释两类代价和测试集局限，设计面向稀有缺陷的验证。',
          '用留出损失和漏检约束判断替代决定。','说明升高阈值可能以漏检换低误报，损失权重不等于零漏约束。',
          '指出留出目标数量少或分布有限，难据此精确估计长期漏检。','独立批次富集临界或严重缺陷并保留代表性阴性，明确否决依据。')

    r=c.table(*src,'batch lab field',((b,y,x) for x,y,b in raw if y<25 or y>=50),
              'Low <25 and high >=50 laboratory sizes.')
    paired=[]
    for b,g in groups(r,lambda t:t[0]).items():
        paired.append((fmean(y-x for b,y,x in g if y<25),fmean(y-x for b,y,x in g if y>=50)))
    d=[h-l for l,h in paired]
    c.add(dict(low=fmean(l for l,h in paired),high=fmean(h for l,h in paired),
               positive=sum(x>0 for x in d),spread=max(d)-min(d),minimum=min(d),
               leave=min(fmean(d[:i]+d[i+1:]) for i in range(len(d)))),
          '''with a as(select batch,avg(case when lab<25 then lab-field end) l,
          avg(case when lab>=50 then lab-field end) h from t group by batch),
          b as(select *,h-l d from a)
          select avg(l),avg(h),sum(d>0),max(d)-min(d),min(d),(sum(d)-max(d))/(count(*)-1) from b''',
          pre+'仅保留 lab<25 和 lab≥50。每批按低、高组分别平均低估量 lab−field，算批内高减低的差。报各批低组和高组的跨批等权均值 low、high，批内差为正的批数 positive，批内差极差 spread、最小值 minimum，以及每次去掉一批后其余批内差均值中的最小值 leave。若 leave>5 就放弃简单固定偏移方案。解释这项对比可排除和不能排除的误差机制，设计验证。',
          '按删一批的最差均差判定并讨论批间方向或差距。','说明批内作差抵消共同加性批偏移，固定偏移也不改变该差。',
          '参照值参与分组和误差计算，参照噪声可引入假趋势，或不同尺寸缺陷形状等混杂。','同批随机复测已知尺寸标准件，控制形状或参照误差，说明何种结果否定尺度效应。')

    r=c.table(*src,'field lab',((x,y) for x,y,b in raw),'All pairs pooled, no batch identifiers.')
    tab=groups(r,lambda v:v[0])
    s={x:(len(g),sum(y>=50 for a,y in g)) for x,g in tab.items()}
    mixed={x:n for x,(n,k) in s.items() if 0<k<n}
    c.add(dict(ambiguous=len(mixed),referrals=sum(mixed.values()),
               unavoidable=sum(min(k,n-k) for n,k in s.values()),
               noMiss=sum(n-k for n,k in s.values() if k),
               monotone=sum(y<50 and x>=min(a for a,b in r if b>=50) for x,y in r)),
          '''with a as(select field,sum(lab>=50) p,sum(lab<50) n from t group by field),
          b as(select *,min(case when p>0 then field end) over() cut from a)
          select sum(p*n>0),sum((p+n)*(p*n>0)),sum(min(p,n)),sum(n*(p>0)),sum(n*(field>=cut)) from b''',
          pre+'lab≥50为阳性。仅按 field 精确取值决策，同值必须同判。报同时含阴性阳性的不同取值数 ambiguous、将这些取值全部转人工的记录数 referrals。不转人工且用全样本事后优化任意二分类映射，给最少总错数 unavoidable。若强制零漏，给任意映射的最少误报数 noMiss 及只允许 field≥单一阈值判阳时的最少误报数 monotone。若人工容量15条，能否覆盖所有混合组？解释两种零漏误报下界为何不同以及能否用作部署保证，设计复核。',
          '据混合组涉及行数回答容量问题。','解释同值冲突及单调约束迫使较高现场值一并报阳。','说明事后最优为样本内结果，新批可能出新冲突或未见值。',
          '以未参与映射的新批盲测含冲突和未见尺寸，检查漏检或人工复检超量等失败信号。')


def welding(c):
    src='SHEESLE2',['SHEESLE2.DAT']
    raw=[(w,p,s,h,round(y*10)) for y,w,p,s,h,tag in nist(src[0])]
    note='Defective leads/hour averaged over four replicates, multiplied by ten. '
    pre='灯泡引线焊接试验。rate 是四次重复的平均缺陷件数/小时再乘10，所有缺陷指标还原为件/小时。'
    r=c.table(*src,'method plant speed shift rate',raw,note+'All factors.')
    cells=groups(r,lambda x:x[1:4])
    gain={k:sum((3-2*t[0])*t[-1] for t in g)/10 for k,g in cells.items()}
    c.add(dict(mean=fmean(gain.values()),median=median(gain.values()),wins=sum(x>0 for x in gain.values()),
               worst=min(gain.values()),pruned=(sum(gain.values())-max(gain.values()))/(len(gain)-1),
               gap=fmean(v for k,v in gain.items() if k[0]==2)-fmean(v for k,v in gain.items() if k[0]==1)),
          '''with a as(select plant,speed,shift,(max(case when method=1 then rate end)-
          max(case when method=2 then rate end))/10. g from t group by plant,speed,shift),
          b as(select *,row_number() over(order by g) j from a)
          select avg(g),avg(case when j in(6,7) then g end),sum(g>0),min(g),(sum(g)-max(g))/11.,
          avg(case when plant=2 then g end)-avg(case when plant=1 then g end) from b''',
          pre+'同厂 plant、速度档 speed、班次 shift 内以方法1减方法2为收益。报各单元等权收益均值 mean、中位数 median、正收益数 wins、最小收益 worst、只去掉一个最大收益后的均值 pruned 和厂2减厂1的平均收益差 gap。若 pruned≥4 且每个单元收益均不低于−2，才全线更换。判断平均值能否代表现场，解释质量和产量的竞争解释，设计确认试验。',
          '按删极值均值和最差单元决定是否全面更换。','结合中位数、单元或厂间差异说明均值的代表性边界。',
          '缺陷件数每小时还受产出速度影响，无法直接推出单位产品缺陷率。','同条件交替或随机比较焊法，记录总件数和缺陷，给出否定改进的指标。')

    data=groups(raw,lambda v:v[1:4])
    r=c.table(*src,'plant speed shift rateA rateB',((*k,*[v[-1] for v in sorted(g)]) for k,g in data.items()),
              note+'Methods 1, 2 as A, B in paired columns.')
    by=groups(r,lambda v:v[:2])
    mean={k:fmean(a-b for p,s,h,a,b in g)/10 for k,g in by.items()}
    limited={k:min(a-b for p,s,h,a,b in g)/10 for k,g in by.items()}
    cap=max(limited,key=lambda k:(limited[k],-k[0],-k[1]))
    c.add(dict(peak=max(mean.values()),stable=limited[cap],plant=cap[0],speed=cap[1],
               sacrificed=max(mean.values())-mean[cap],eligible=sum(v>=0 for v in limited.values())),
          '''with a as(select plant,speed,avg(rateA-rateB)/10. u,min(rateA-rateB)/10. w from t group by plant,speed),
          b as(select *,max(u) over() p,sum(w>=0) over() n from a)
          select p,w,plant,speed,p-u,n from b order by w desc,plant,speed limit 1''',
          '引线焊接方法A、B各有四次重复，rateA、rateB 为各自每小时平均缺陷件数×10。还原后以A减B为收益。每个厂 plant 和速度档 speed 组合取三班 shift 等权均值与最差班收益。试点仅选一个组合，使最差班收益最大，若同分先取小厂号再小档号。报所有组合中最大均值 peak、入选组合的最差班收益 stable、厂号 plant、档号 speed、相对 peak 牺牲的均值 sacrificed、三班收益均非负的组合数 eligible。解释稳健试点的代价、班次差异机制及为何无法给长期保底，设计复验。',
          '选址档位符合最差班准则并指出均值代价。','给出可解释班次差异的操作、设备热态或物料假设。',
          '每班只有重复均值，缺少重复分散度或独立时段，观察最小值不能保底。','在同厂同档跨日交替两法并分班核查，指出推翻最差班优势的观察。')

    r=c.table(*src,'method plant speed shift rate',(v for v in raw if v[1]==2),note+'Second plant only.')
    gain={(s,h):sum((3-2*v[0])*v[-1] for v in g)/10 for (s,h),g in groups(r,lambda v:v[2:4]).items()}
    choices=[(a,b,d) for a in (1,2) for b in (1,2) for d in (1,2)]
    def benefit(seq):
        return sum(sum(gain[s,h] for s in (1,2))*4 for h,m in enumerate(seq,1) if m==2)
    def net(seq):
        return benefit(seq)-5*sum(x!=y for x,y in zip(seq,seq[1:]))
    opt=min(choices,key=lambda v:(-net(v),v))
    c.add(dict(sequence=int(''.join(map(str,opt))),gross=benefit(opt),net=net(opt),
               uniform=benefit((2,2,2)),ideal=max(benefit(v) for v in choices),
               threshold=(benefit((2,1,2))-benefit((2,2,2)))/2),
          '''with a as(select shift,4*sum(case method when 1 then rate else -rate end)/10. g from t group by shift),
          b as(select distinct method m from t), d as(select x.m*100+y.m*10+z.m k,
          (x.m<>y.m)+(y.m<>z.m) n,(x.m=2)*(select g from a where shift=1)+
          (y.m=2)*(select g from a where shift=2)+(z.m=2)*(select g from a where shift=3) w from b x,b y,b z),
          e as(select *,max(w) over() p,(select w from d where k=222) j from d)
          select k,w,w-5*n,j,p,(p-j)/2 from e order by w-5*n desc,k limit 1''',
          '引线焊接厂2按 shift 1、2、3依次运行，每班两速度档 speed 各4小时，班内只用一种 method。rate 为四次重复的平均缺陷件数/小时×10。毛收益为相对三班全用1减少的期望缺陷件数，净收益每次相邻班换方法再扣5件等价成本，不计首尾。报净收益最高的三位方法编码 sequence（并列取小）、其毛收益 gross、净收益 net，全用2毛收益 uniform、忽略成本的最高毛收益 ideal、方案212与222净收益相等时每次换法成本 threshold。推荐安排，说明成本敏感性、线性外推风险并设计试运行。',
          '按最大净收益推荐班次顺序。','用212对222的临界成本解释换法决定。','识别切换后的暂态、班时产率或长期工况变化可能破坏线性累加。',
          '跨日对照排班并计启动报废或停机等实际切换损失，说明何时推翻推荐。')


def probe(c):
    src='SPLETT3',['SPLETT3.DAT']
    raw=[(90 if n<0 else 180,38 if d<0 else 114,40 if w<0 else 48,t,round(y*100))
         for y,n,d,w,t in nist(src[0])]
    note='Decoded factor levels. Winding length in 0.01 inches, response in 0.01 ohms. '
    pre='涡流探头试验，turns 为匝数，span 为绕线距离（0.01英寸），awg 为线规，dz 为阻抗变化（0.01 Ω）。以下响应均换算为 Ω。'
    r=c.table(*src,'turns span awg dz',((n,d,w,y) for n,d,w,t,y in raw),note+'Factor grid.')
    effect={(n,d):sum((1 if w==48 else -1)*y for nn,dd,w,y in r if n==nn and d==dd)/100
            for n,d in groups(r,lambda v:v[:2])}
    lo=effect[90,114]-effect[90,38]
    hi=effect[180,114]-effect[180,38]
    c.add(dict(overall=fmean(effect.values()),minimum=min(effect.values()),maximum=max(effect.values()),
               fewTurns=lo,manyTurns=hi,triple=hi-lo),
          '''with a as(select turns,span,sum(case when awg=48 then dz else -dz end)/100. e from t group by turns,span),
          b as(select *,sum(case when span=114 then e else -e end) over(partition by turns) d from a)
          select avg(e),min(e),max(e),max(case when turns=90 then d end),max(case when turns=180 then d end),
          max(case when turns=180 then d end)-max(case when turns=90 then d end) from b''',
          pre+'在相同匝数、距离内取48减40线规的响应差。报四差等权均值 overall、最小 minimum 和最大 maximum。对各匝数再取长距离减短距离的差中差，分别报90匝 fewTurns、180匝 manyTurns，最后报 manyTurns 减 fewTurns 的 triple。若最小差≥0且 |triple|≤0.2 才统一改48。阐明边际和条件效应的矛盾、可能的电磁原因及此试验的统计边界，给复核办法。',
          '按最差差值和三重差判断，一致性不能只看总均值。','给出线规改变电阻或耦合并与几何条件相互作用等合理假设。',
          '指出单格一次观测，无法独立估纯误差或断言交互已显著。','独立绕制重复、随机测量并控制频率和间隙等，说明何种差中差否定交互解释。')

    r=c.table(*src,'turns span thinDz thickDz',
              ((*k,*[v[-1] for v in sorted(g,reverse=True)]) for k,g in groups(raw,lambda v:v[:2]).items()),
              note+'Paired 48 AWG and 40 AWG responses, respectively.')
    best=[max(v[j] for v in r) for j in (2,3)]
    reg={v[:2]:max(a-b for a,b in zip(best,v[2:]))/100 for v in r}
    win=min(reg,key=lambda k:(reg[k],k))
    c.add(dict(turns=win[0],span=win[1],regret=reg[win],runner=sorted(reg.values())[1],
               floor=min(min(v[2:]) for v in r if v[:2]==win)/100,
               lowCost=min(v for k,v in reg.items() if k[0]==90)),
          '''with a as(select *,max(thinDz) over()-thinDz x,max(thickDz) over()-thickDz y from t),
          b as(select *,max(x,y)/100. r from a),d as(select *,lead(r) over(order by r,turns,span) second,
          min(case when turns=90 then r end) over() low from b)
          select turns,span,r,second,min(thinDz,thickDz)/100.,low from d order by r,turns,span limit 1''',
          '涡流线圈要在供货前锁定匝数 turns 和绕线距离 span（0.01英寸），到货可能是48或40 AWG。thinDz、thickDz 分别为两者的阻抗变化（0.01 Ω，越大越好）。每种线规的损失为该列最大值减设计响应，取两者较大为设计损失。按损失、匝数、距离升序排名。报第一名 turns、span 原列值及损失 regret、第二名损失 runner、第一名的最小响应 floor、限定90匝的最小损失 lowCost，响应和损失换成 Ω。降本版损失不超0.5才换90匝。解释最坏损失准则、为何高响应不保证检出及怎样否证推荐。',
          '同时说明首选几何和90匝替代是否过线。','解释两线规各以自身最优为基准，最坏损失规避未知供货分布风险。',
          '阻抗响应未计噪声、温漂或提离等干扰，不能直接代表检出能力。','用盲标缺陷和无缺陷样本在两线规下比较检出或虚警，给出否决条件。')

    r=c.table(*src,'turns span awg run dz',raw,note+'Run order retained.')
    def contrast(j,high,col):
        return fmean(v[col] for v in r if v[j]==high)-fmean(v[col] for v in r if v[j]!=high)
    ef=[contrast(i,a,-1)/100 for i,a in enumerate((180,114,48))]
    order=[contrast(i,a,3) for i,a in enumerate((180,114,48))]
    c.add(dict(turn=ef[0],distance=ef[1],wire=ef[2],imbalance=order[2],
               minimum=ef[2]-.1*abs(order[2]),limit=ef[2]/order[2]),
          '''with a as(select sum(iif(turns=180,dz,-dz))/400. u,sum(iif(span=114,dz,-dz))/400. v,
          sum(iif(awg=48,dz,-dz))/400. w,sum(iif(awg=48,run,-run))/4. h from t)
          select u,v,w,h,w-.1*abs(h),w/h from a''',
          pre+'run 为试验次序。报匝数、距离、线规分别取高水平减低水平的响应组均值差 turn、distance、wire，及线规高减低水平的 run 均值差 imbalance。若观测响应含加性漂移 b×run，报 |b|≤0.10 Ω/次时校正后线规差最小值 minimum，以及使校正后线规差为零的 b 值 limit。判断线规正效应对该范围是否稳健。解释均衡试验仍可能受次序影响的原因、能否从这8点识别漂移，给可验证的改进设计。',
          '根据最小校正效应判断符号稳定性。','指出因子组合均衡不保证线规两组平均测试次序相同。',
          '允许任意因子交互时单轮无重复，漂移可与处理效应混杂。','插入固定参照或反序独立重复，说明斜率或校正差何种结果推翻判断。')


def corrosion(c):
    src='UGIANSKY',['UGIANSKY.DAT']
    data=[(j,round(a*10),round(b*10)) for a,b,j in nist(src[0])]
    note='Published log(days to failure) ×10, base unspecified. '
    pre='应力腐蚀实验以记录的失效天数对数衡量寿命，底数未给。a、b 是材料A、B的对数值乘10，lab 是实验室。结果报还原后的对数单位。'
    r=c.table(*src,'lab a b',data,note+'Material A and B in original rows.')
    delta={k:fmean(b-a for j,a,b in g)/10 for k,g in groups(r,lambda x:x[0]).items()}
    omit={k:fmean(v for j,v in delta.items() if j!=k) for k in delta}
    c.add(dict(overall=fmean(delta.values()),median=median(delta.values()),
               wins=sum(v>0 for v in delta.values()),minimum=min(omit.values()),maximum=max(omit.values()),
               influence=min(omit,key=omit.get)),
          '''with a as(select lab,avg(b-a)/10. d from t group by lab),
          b as(select *,row_number() over(order by d) j,(sum(d) over()-d)/6. o from a)
          select avg(d),max(case when j=4 then d end),sum(d>0),min(o),max(o),
          (select lab from b order by o,lab limit 1) from b''',
          pre+'每个实验室取B均值减A均值，再报实验室等权总均差 overall、差的中位数 median 和正差室数 wins。每次去掉一室再算等权均差，报最小 minimum、最大 maximum 及达到最小值时删除的室号 influence（并列取小）。只有 overall 和 minimum 均为正才改选B。解释均值与方向票数、对数尺度的限制，并设计区分材料和实验室效应的复核。',
          '按总均差和留一室最差值决策。','解释少数实验室大反差可支配均值，结合室号或方向数说明。',
          '说明对数均值差不能当作算术平均天数之差，未知底数限制反变换。','同批样件盲分多室并控制应力或环境，给出推翻普遍材料优势的结果。')

    r=c.table(*src,'lab material logScaled',((j,m,v) for j,a,b in data for m,v in enumerate((a,b),1)),
              note+'Stacked, material 1 and 2.')
    dist=groups(r,lambda x:x[:2])
    def score(x,y):
        return ((y>x)+(y>=x))/2
    prob={j:fmean(score(x[2],y[2]) for x in dist[j,1] for y in dist[j,2]) for j in range(1,8)}
    pooled=fmean(score(x[2],y[2]) for x in r if x[1]==1 for y in r if y[1]==2)
    c.add(dict(within=fmean(prob.values()),pooled=pooled,least=min(prob.values()),best=max(prob.values()),
               strong=sum(v>=.6 for v in prob.values()),ties=sum(x[2]==y[2] for x in r if x[1]==1
                                                              for y in dist[x[0],2])),
          '''with a as(select x.lab i,y.lab j,((y.logScaled>x.logScaled)+0.5*(y.logScaled=x.logScaled)) w from t x,t y
          where x.material=1 and y.material=2),b as(select i,avg(w) p,sum(w=.5) h from a where i=j group by i)
          select avg(p),(select avg(w) from a),min(p),max(p),sum(p>=0.6),sum(h) from b''',
          '应力腐蚀试验，logScaled 为失效天数对数原值×10，越高越好。各实验室 lab 内把材料2每条与材料1每条全交叉比较，材料2胜得1，平得0.5，负得0，取室内均分。报室均分等权平均 within，忽略实验室直接全交叉的均分 pooled，最低和最高室均分 least、best，均分≥0.6的室数 strong，室内所有比较中平局总数 ties。若至少5室达0.6才采用材料2。说明两种比较目标、伪重复风险及独立复验方式。',
          '据达标实验室数决定。','指出 pooled 混合跨室条件，within 在同一实验室比较，可消去共同加性偏移或减轻实验室条件混杂。',
          '同一试件多次入对，不能把比较对视作独立样本。','用独立室或批次复测，按室或试件聚类评估，说明什么结果否定稳定优势。')

    r=c.table(*src,'lab a b',((j,a,b) for j,a,b in data if j in (1,3,4,5,6)),
              note+'Five specified laboratories for contrast screening.')
    stats={}
    for j,g in groups(r,lambda v:v[0]).items():
        a,b=[fmean(x)/10 for x in list(zip(*g))[1:]]
        stats[j]=((a+b)/2,b-a)
    mid=median(v[0] for v in stats.values())
    disp={j:abs(u-mid) for j,(u,d) in stats.items()}
    diff={j:abs(d) for j,(u,d) in stats.items()}
    c.add(dict(center=mid,common=max(disp,key=disp.get),offset=max(disp.values()),
               special=max(diff,key=diff.get),contrast=max(diff.values()),
               both=sum(disp[j]>1 and diff[j]>1 for j in disp)),
          '''with a as(select lab,avg(a+b)/20. m,abs(avg(b-a)/10.) h from t group by lab),
          b as(select *,abs(m-(select m from a order by m limit 1 offset 2)) d from a)
          select (select m from a order by m limit 1 offset 2),(select lab from b order by d desc,lab limit 1),max(d),
          (select lab from b order by h desc,lab limit 1),max(h),sum(d>1 and h>1) from b''',
          pre+'仅在给定五室中排查。令各室两材料均值的中点为共同水平，其跨室中位数为 center。报共同水平偏离 center 绝对值最大室号 common 和幅度 offset，室内两材料均值差绝对值最大室号 special 和幅度 contrast，两幅度都严格大于1的室数 both（室号并列取小）。两处各先查一种机制，区分共同条件和材料特异效应。说明筛查为何不能直接剔除数据，并设计交叉反证。',
          '据两幅度和室号区分共同偏离与材料反差，说明是否重叠。','分别提出共同环境或载荷变化和材料选择性响应或样品问题的解释。',
          '中心来自少量实验室，异常可能是真实交互或室内混合，筛查不证明错误。','盲交换材料批次和试验条件，说明异常随样件或实验室迁移将推翻何种解释。')


def impact(c):
    src='SPLETT2',['SPLETT2.DAT']
    data=[(j,round(v*10)) for v,j in nist(src[0])]
    note='Charpy energy in tenths of a foot-pound. '
    pre='夏比缺口冲击试验，machine 为设备组，energy 为吸收能量（0.1 ft·lb）。能量结果还原到 ft·lb。'
    r=c.table(*src,'machine energy',data,note+'Four machine groups.')
    by=groups(r,lambda v:v[0])
    avg=fmean(v for j,v in r)
    ssb=sum(len(g)*(fmean(v for j,v in g)-avg)**2 for g in by.values())/100
    ssw=sum(pvariance(v for j,v in g)*len(g) for g in by.values())/100
    avgs=[fmean(x[1] for x in g)/10 for g in by.values()]
    c.add(dict(between=ssb,within=ssw,fstat=ssb/3/(ssw/(len(r)-4)),
               share=ssb/(ssb+ssw),span=max(avgs)-min(avgs),balanced=fmean(avgs)),
          '''with a as(select machine,count(*) n,avg(energy) m,sum(energy*energy) q from t group by machine),
          b as(select sum(n*m*m)/100.-(select count(*)*avg(energy)*avg(energy)/100. from t) u,
          sum(q-n*m*m)/100. v,sum(n) k,max(m)-min(m) h,avg(m) z from a)
          select u,v,u*(k-4)/3/v,u/(u+v),h/10.,z/10. from b''',
          pre+'做单因素分解，组间平方和 between 以行加权总均值为中心，组内平方和 within 用各自组均值，单位均为(ft·lb)²。报组间均方除以组内均方 fstat、组间占总平方和比例 share、组均值极差 span 和组均值等权平均 balanced。若 share>0.25 且 span>3 则暂缓合并。说明工程门槛与显著性的差别、设备和材料混杂，给出能实施的破坏性比对。',
          '按方差份额和能量跨度判断是否暂缓。','说明份额和极差反映工程差异，显著性还依赖独立性、模型或样本量。',
          '不同批次、取向或温度可混淆设备差异。','采用同批匹配的不同试样随机分配设备，控制温度等并说明何种结果推翻设备解释。')

    r=c.table(*src,'machine energy',((j,v) for j,v in data if j in (1,3)),note+'Groups 1 and 3 only.')
    by=groups(r,lambda v:v[0])
    means={k:fmean(v for j,v in g) for k,g in by.items()}
    shift=means[3]-means[1]
    a=[v for j,v in by[3]]
    b=[v for j,v in by[1]]
    c.add(dict(shift=shift/10,passA=fmean(v>=700 for v in b),passB=fmean(v>=700 for v in a),
               adjusted=fmean(v-shift>=700 for v in a),flips=sum(v>=700>v-shift for v in a),
               tail=(nearest(a,.1)-shift-nearest(b,.1))/10),
          '''with a as(select *,row_number() over(partition by machine order by energy) j,
          count(*) over(partition by machine) k from t),b as(select avg(case when machine=3 then energy end)-
          avg(case when machine=1 then energy end) s from a)
          select s/10.,avg(case when machine=1 then energy>=700 end),avg(case when machine=3 then energy>=700 end),
          avg(case when machine=3 then energy-s>=700 end),sum(machine=3 and energy>=700 and energy-s<700),
          (max(case when machine=3 and j=(k+9)/10 then energy end)-s-
          max(case when machine=1 and j=(k+9)/10 then energy end))/10. from a,b''',
          pre+'以组1为A、组3为B。报B减A组均值差 shift，B每个值减去该差作校正。70 ft·lb及以上通过。报A和B原通过比例 passA、passB，B校正后通过比例 adjusted、B通过转不通过数 flips 和校正后B减A的10%分位差 tail（组内升序从1数，取0.1×组大小上取整位）。校正后通过比例差绝对值≤0.1且 |tail|≤1 才候选。解释均值对齐为何不够及同样本校正的偏差，设计验证。',
          '按调整后通过率和低尾双条件判断。','指出平移不改变离散度和形状，均值对齐仍可能有尾部风险。',
          '拟合与评估复用样本或把A当无偏真值会误导。','在独立匹配材料上冻结校正量核对低尾和判级，给拒绝标准。')

    r=c.table(*src,'machine energy',((j,v) for j,v in data if j!=3),note+'Groups 1, 2 and 4.')
    by=groups(r,lambda v:v[0])
    def coincidence(g):
        return sum(n*(n-1) for n in Counter(v for j,v in g).values())/(len(g)*(len(g)-1))
    rates={k:coincidence(v) for k,v in by.items()}
    win=max(rates,key=rates.get)
    vals=[v for j,v in by[win]]
    c.add(dict(one=rates[1],two=rates[2],four=rates[4],priority=win,distinct=len(set(vals)),
               rounded=fmean(x%5==0 for x in vals)),
          '''with a as(select machine,energy,count(*) n from t group by machine,energy),
          b as(select machine,sum(n*(n-1))*1./sum(n)/(sum(n)-1) p,count(*) k,
          sum(n*(energy%5=0))*1./sum(n) q from a group by machine),
          d as(select *,max(case when machine=1 then p end) over() u,max(case when machine=2 then p end) over() v,
          max(case when machine=4 then p end) over() w from b)
          select u,v,w,machine,k,q from d order by p desc,machine limit 1''',
          pre+'对组1、2、4，分别算组内随机无放回抽两条记录能量恰好相同的概率 one、two、four。优先排查概率最高的组，报其编号 priority（并列取小）、读数去重后的种数 distinct、该组记录中恰落在0.5 ft·lb整数倍的比例 rounded。说明重复集中与读数分辨率、试样均一性的竞争解释，能否据此删除重复并如何验证。',
          '结合碰撞概率和读数结构选出优先组。','解释量化或刻度转换能产生相同值或非半整数网格。',
          '试样真实集中也会增加碰撞，读数相同不能证明重复录入。','查样本编号及高分辨率原始记录或参考信号，说明能否排除量化或重复录入。')


def load_cell(c):
    src='PONTIUS',['PONTIUS.DAT']
    raw=[(i//20+1,x,round(y*100000)) for i,(y,x) in enumerate(nist(src[0]))]
    note='Two ascending runs, deflection ×100000. '
    pre='载荷传感器两轮递增加载，load 为原载荷单位，挠度为原值×100000，下述误差均按表中刻度。'
    r=c.table(*src,'run load deflection',raw,note+'Original loads.')
    train={x:y for i,x,y in r if i==1}
    def invert(y,l,h):
        return l+(y-train[l])*(h-l)/(train[h]-train[l])
    lo,mid,hi=150000,1500000,3000000
    errs=[]
    for j,x,y in r:
        if j==2:
            linear=invert(y,lo,hi)
            local=invert(y,lo,mid) if y<=train[mid] else invert(y,mid,hi)
            errs.append((abs(linear-x),abs(local-x)))
    c.add(dict(linear=fmean(a for a,b in errs),split=fmean(b for a,b in errs),
               peak=max(b for a,b in errs),worse=sum(b>a for a,b in errs),
               violations=sum(b>2500 for a,b in errs)),
          '''with a as(select min(deflection) l,max(deflection) h,
          max(case when load=1500000 then deflection end) m from t where run=1),
          b as(select abs(150000+2850000.*(deflection-l)/(h-l)-load) u,
          abs(iif(deflection<=m,150000+1350000.*(deflection-l)/(m-l),
          1500000+1500000.*(deflection-m)/(h-m))-load) v from t,a where run=2)
          select avg(u),avg(v),max(v),sum(v>u),sum(v>2500) from b''',
          pre+'只在 run=1 用端点150000、3000000作挠度到载荷的直线反算，另加1500000作两段直线，按观测挠度和1500000对应挠度比较选段，超范围按边段外推。仅对 run=2 报两法载荷绝对误差均值 linear、split，分段最大绝对误差 peak、分段绝对误差严格更大的点数 worse、分段绝对误差>2500的点数 violations。均误差至少减半且无越限才上分段。说明改进原因、校准点噪声风险和验证方法。',
          '按均误差降幅和最大误差决定。','解释增加中点能追随非线性挠度响应，减小弦线近似偏差。',
          '单次中间锚点误差会传递到两段，局部误差可变大。','冻结曲线，用独立加载及非锚点验证，说明何种最坏误差或平均表现推翻采用。')

    pairs=groups(raw,lambda v:v[1])
    r=c.table(*src,'load first second',((k,v[0][-1],v[1][-1]) for k,v in pairs.items()),
              note+'Paired by load.')
    d=[b-a for x,a,b in r]
    common=fmean(d)
    centered=[abs(v-common) for v in d]
    c.add(dict(common=common,repeat=sqrt(fmean(v*v for v in d)/2),
               centered=sqrt(sum(v*v for v in centered)/(2*(len(d)-1))),
               low=fmean(b-a for x,a,b in r if x<=1500000),high=fmean(b-a for x,a,b in r if x>1500000),
               exceed=sum(v>40 for v in centered)),
          '''with a as(select load,second-first d from t),b as(select *,d-avg(d) over() e from a)
          select avg(d),sqrt(avg(d*d)*.5),sqrt(.5*sum(e*e)/(count(*)-1)),
          avg(case when load<=1500000 then d end),avg(case when load>1500000 then d end),sum(abs(e)>40) from b''',
          pre+'按同载荷第二轮 second 减首轮 first 得差 d，报均差 common、sqrt(Σd²/(2n)) 的 repeat、sqrt(Σ(d−common)²/(2(n−1))) 的 centered，以及 load≤1500000 与更高载荷两区均差 low、high、|d−common|>40 的点数 exceed，n 为载荷档数。若 exceed=0 且两区均差之差绝对值≤10 才只做零移修正。解释分母中的2、独立误差假设与顺序混杂，设计反证。',
          '按校正后超差数和两区差判断。','说明独立同方差的两次读数相减会叠加两个方差。',
          '递增载荷与时间同向，热漂或蠕变会模拟载荷依赖，相关误差也会扭曲估计。','穿插参照、反向或随机加载，说明何种残差模式推翻固定零移。')

    r=c.table(*src,'run level deflection',((j,x//150000,y) for j,x,y in raw),
              note+'Load divided by 150000.')
    by=groups(r,lambda v:v[1])
    m=fmean(y for j,x,y in r)
    slope=sum((x-10.5)*(y-m) for j,x,y in r)/sum((x-10.5)**2 for j,x,y in r)
    avg={k:fmean(v[-1] for v in g) for k,g in by.items()}
    pure=sum((y-avg[x])**2 for j,x,y in r)
    lack=2*sum((v-m-(k-10.5)*slope)**2 for k,v in avg.items())
    c.add(dict(slope=slope,pure=pure,lack=lack,ratio=(lack/18)/(pure/20),
               bow=avg[10]-(avg[1]*10+avg[20]*9)/19),
          '''with a as(select *,avg(deflection) over(partition by level) z from t),
          b as(select *,avg(deflection) over() y,avg(level) over() x from a),
          d as(select *,sum((level-x)*deflection) over()/sum((level-x)*(level-x)) over() s from b),
          e as(select s,sum((deflection-z)*(deflection-z)) p,
          sum((z-y-(level-x)*s)*(z-y-(level-x)*s)) l,
          max(iif(level=10,z,null))-(10*min(z)+9*max(z))/19. h from d)
          select s,p,l,20*l/(18*p),h from e''',
          '载荷传感器两轮 run 均按 level 从1升到20，每档150000原载荷单位，deflection 是挠度×100000。用全表拟合带截距的挠度对档号直线，报斜率 slope。用表中刻度求各点到同档均值的残差平方和 pure、每档均值到直线的残差平方和乘2得 lack，报 ratio=(lack/18)/(pure/20)，以及第10档均值相对第1、20档均值连线在该档的有符号偏差 bow（实际减连线）。ratio>5 时淘汰直线。解释失拟与纯误差的区别、弯曲机制与时间混杂，给验证设计。',
          '按均方比判断是否淘汰直线，结合弓形偏差方向。','区分同载荷重复散布与档均值相对直线的系统残差。','给出非线性刚度等解释并识别递增加载下漂移或历史效应。',
          '改换加载顺序、重复或交替参照，说明何种曲率变化会削弱结构非线性解释。')


def ultrasound(c):
    src='CHWIRUT2',['CHWIRUT2.DAT']
    data=[(x,y) for y,x,tag in nist(src[0])]
    note='Metal distance and ultrasonic response in supplied units. '
    r=c.table(*src,'distance response',data,note+'Repeated paths retained.')
    avg={k:fmean(b for a,b in g) for k,g in groups(r,lambda v:v[0]).items()}
    levels=sorted(avg)
    delta=[(avg[y]-avg[x],y) for x,y in zip(levels,levels[1:])]
    trials=[(a,b) for x,a in r for y,b in r if x<y]
    c.add(dict(levels=len(levels),rises=sum(a>0 for a,y in delta),largest=max(delta)[0],
               endpoint=max(delta)[1],pairs=len(trials),inversion=fmean(b>a for a,b in trials)),
          '''with a as(select distance,avg(response) m from t group by distance),
          b as(select distance,m-lag(m) over(order by distance) h from a),
          d as(select count(*) n,avg(v.response>u.response) p from t u join t v on u.distance<v.distance)
          select count(*),sum(h>0),max(h),(select distance from b order by h desc,distance limit 1),n,p from b,d''',
          '超声试块的金属传播距离 distance、响应 response 均为原刻度。将同距离响应先取均值，报不同距离数 levels，按距离递增相邻均值严格上升数 rises、最大上升量 largest 和该段右端距离 endpoint（并列取短）。再按原始记录枚举所有距离不同的无序行对，报对数 pairs 和远端响应严格高于近端的比例 inversion。若有均值上升且 inversion>0.01，暂停以单次响应唯一反推距离。解释两种排序指标为何可不一致、局部异常的机制及复测。',
          '结合均值反转与单次逆序率决定是否暂停。','均值指标只看相邻距离，行对跨全部距离且受重复数加权。',
          '给出衰减背景下耦合或反射等解释，不凭局部上升认定传播增益。','独立重新耦合并对异常区加密参照距离，说明何种复测结果区分随机散布和系统反转。')

    r=c.table(*src,'distance response',((x,y) for x,y in data if x>=1),
              note+'Distances >=1, unsmoothed.')
    by=groups(r,lambda x:x[0])
    cls=[(k,fmean(y for x,y in g),len(g)) for k,g in by.items()]
    err=[(k,abs(v-40/k),n) for k,v,n in cls]
    c.add(dict(equal=fmean(e for k,e,n in err),weighted=sum(n*e for k,e,n in err)/len(r),
               repeated=fmean(e for k,e,n in err if n>=2),worst=max(e for k,e,n in err),
               far=max(e for k,e,n in err if k>=3),relative=max(e*k/40 for k,e,n in err if k>=3)),
          '''with a as(select distance x,count(*) n,abs(avg(response)-40./distance) e from t group by distance)
          select avg(e),sum(n*e)/sum(n),avg(iif(n>1,e,null)),max(e),
          max(iif(x>=3,e,null)),max(iif(x>=3,e*x/40.,null)) from a''',
          '超声试块金属距离 distance 和响应 response 用原刻度。待验几何扩散模型预测值为40/distance。逐距离先对响应取均值，再取均值与预测的绝对偏差。报各距离等权平均偏差 equal、按重复数加权的平均偏差 weighted、只保留至少两次测量的距离后等权平均 repeated、最大偏差 worst、距离≥3的最大偏差 far 及该远区最大相对偏差 relative（各点绝对偏差除以该点预测）。若 far≤4 且 relative≤0.4 则仅在远区试用。解释权重、潜在遗漏物理项与分离干扰的验证。',
          '按远区两项限制决策，区分全域偏差。','说明重复次数不均改变各距离权重，且单次距离的均值噪声可能更大。',
          '除几何项外还可能有材料吸收、近场或耦合等距离相关影响。','固定或独立测耦合、跨距离独立重复并比较含吸收等模型在留出点误差，给出否定条件。')


def furnace(c):
    src='GAS_FURNACE',['GAS_FURNACE.DAT']
    data=[(j,x,y) for j,(x,y) in enumerate(nist(src[0]),1)]
    note='Signed gas input as supplied, outlet carbon dioxide in percent, one-based sample index. '
    pre='燃气炉记录中 gas 是带符号的输入信号（沿用原表刻度），carbon 是出口CO₂百分数，时间按 tick 递增。'
    r=c.table(*src,'tick gas carbon',data,note+'Full sequence.')
    def corr(start,lag):
        x=[r[i-lag][1] for i in range(start+8,start+148)]
        y=[r[i][2] for i in range(start+8,start+148)]
        u,v=fmean(x),fmean(y)
        return fmean((a-u)*(b-v) for a,b in zip(x,y))/sqrt(pvariance(x)*pvariance(y))
    training=[corr(0,k) for k in range(9)]
    lag=training.index(min(training))
    c.add(dict(lag=lag,training=training[lag],gap=sorted(training)[1]-training[lag],
               holdout=corr(148,lag),instant=corr(148,0),seconds=lag*9),
          '''with recursive a(k) as(values(0) union all select k+1 from a where k<8),
          b as(select k,t.tick>148 stage,v.gas x,t.carbon y from t,a join t v on v.tick=t.tick-k
          where t.tick between 9 and 148 or t.tick between 157 and 296),
          d as(select stage,k,(avg(x*y)-avg(x)*avg(y))/sqrt((avg(x*x)-avg(x)*avg(x))*(avg(y*y)-avg(y)*avg(y))) h
          from b group by stage,k),e as(select k,h,lead(h) over(order by h,k) s from d
          where stage=0 order by h,k limit 1)
          select e.k,e.h,e.s-e.h,d.h,(select h from d where stage=1 and k=0),9*e.k from e join d using(k) where d.stage=1''',
          pre+'采样间隔9秒，比较 gas(t−k) 与 carbon(t) 的皮尔逊相关。训练时对 k=0至8 的整数都只用 t=9至148，取相关最小的 lag（并列取小）。报最小相关 training、第二小减最小的 gap，及 t=157至296 上同一 lag 和零滞后的相关 holdout、instant，另报 lag 对应秒数 seconds。若 holdout≤−0.8 且 instant−holdout≥0.2 才保留这个滞后特征。它能否代表精确物理延迟？结合相邻候选和自相关设计辨别试验。',
          '按留出负相关及相对零滞后改善判定。','说明滞后关联可混合输运、仪表响应或过程惯性，不能锁定纯延迟。',
          '结合候选相关差距或自相关解释峰位不稳定和有效样本不足。','用独立激励及同步参考或预白化后在独立时段复核，说明何种结果推翻延迟解释。')

    r=c.table(*src,'tick gas carbon',data[:240],note+'First 240 samples.')
    pairs=[(y,r[t-6][1],r[t-6][2]) for t,x,y in r if t>5]
    a=pairs[:115]
    x=fmean(v[1] for v in a)
    y=fmean(v[0] for v in a)
    slope=fmean((u-y)*(v-x) for u,v,w in a)/pvariance(v for u,v,w in a)
    bias=y-slope*x
    err=[(abs(u-bias-slope*v),abs(u-w),u-bias-slope*v) for u,v,w in pairs[115:]]
    c.add(dict(slope=slope,bias=bias,model=fmean(v[0] for v in err),persist=fmean(v[1] for v in err),
               worse=sum(m>p for m,p,z in err),drift=fmean(v[2] for v in err)),
          '''with a as(select tick,carbon y,lag(gas,5) over w x,lag(carbon,5) over w p from t window w as(order by tick)),
          b as(select (sum(x*y)-sum(x)*avg(y))/(sum(x*x)-sum(x)*avg(x)) s,avg(x) g,avg(y) v from a
          where tick between 6 and 120),d as(select s,v-s*g h,y-v-s*(x-g) e,y-p u from a,b where tick>120)
          select s,h,avg(abs(e)),avg(abs(u)),sum(abs(e)>abs(u)),avg(e) from d''',
          pre+'仅用目标时刻 t=6至120，以带截距最小二乘估计 carbon(t)=bias+slope×gas(t−5)。报 slope、bias。固定该式在 t=121至240 逐点评估，与直接使用 carbon(t−5) 的持续法比较，报两法平均绝对误差 model、persist，模型绝对误差更大的时点数 worse、模型实际减预测的平均残差 drift，误差用百分点。仅均绝对误差下降至少25%且 |drift|≤0.5 才采用。说明这种基线为何公平、均偏的竞争解释及怎样检验。',
          '按测试误差降幅和有符号偏差双条件判断。','说明两法在同样提前量下只用当时可见信息，持续法利用输出惯性。',
          '均偏可能来自工况变化、遗漏动态或仪表漂移，残差本身无法区分。','固定模型对独立阶段做前向检验，辅以工况匹配或仪表参照，说明如何否定所提解释。')

    r=c.table(*src,'tick gas carbon',data[48:],note+'Samples 49 through 296.')
    warn=[t for (j,a,u),(t,b,v) in zip(r,r[1:]) if a> -1>=b and t<=290]
    rise=[t for (j,a,u),(t,b,v) in zip(r,r[1:]) if u<57<=v and 56<=t<=293]
    links=[(i,j) for i in warn for j in rise if 3<=j-i<=6]
    c.add(dict(warnings=len(warn),episodes=len(rise),hits=len({a for a,b in links}),
               detected=len({b for a,b in links}),earliest=min(b-a for a,b in links),
               falseRate=1-len({a for a,b in links})/len(warn)),
          '''with a as(select *,lag(gas) over w x,lag(carbon) over w y from t window w as(order by tick)),
          b as(select tick i from a where x>-1 and gas<=-1 and tick<=290),
          d as(select tick j from a where y<57 and carbon>=57 and tick between 56 and 293),
          e as(select * from b,d where j-i between 3 and 6)
          select (select count(*) from b),(select count(*) from d),count(distinct i),count(distinct j),min(j-i),
          1-count(distinct i)*1./(select count(*) from b) from e''',
          pre+'只有前一点在表中才判越界。预警为 gas 从>−1到≤−1 且本点 tick≤290，事件为 carbon 从<57到≥57 且本点 tick 在56至293。仅用上述合格集合，事件晚于预警3至6步（含端点）就关联，允许多对多。报预警数 warnings、事件数 episodes、至少关联一次的预警数 hits、被关联事件数 detected、关联中的最短提前步数 earliest、未关联预警占全部预警比例 falseRate。事件覆盖至少80%且 falseRate≤0.2 才试用。解释两个分母和窗口边缘的偏差，并给复核设计。',
          '据事件覆盖和预警未命中比例双门槛判断。','区分一次预警是否命中和一次事件是否覆盖，多对多下不能直接数关联对。',
          '指出两集合时间边缘或固定窗口会将真实滞后响应排除，导致漏计或误报率偏移。','用带缓冲区的独立连续序列预先固定窗口并核验分段覆盖和误警，说明失败条件。')

    r=c.table(*src,'stage inputMilli outputTenth',
              ((1 if t<=148 else 2,round(1000*data[t-6][1]),round(y*10)) for t,x,y in data
               if 6<=t<=148 or t>=154),note+'Two halves, align input five samples earlier within each half. Scales 1000, 10.')
    def diff(g):
        return (fmean(y for a,x,y in g if a==2)-fmean(y for a,x,y in g if a==1))/10
    bins=groups(r,lambda v:0 if v[1]<-500 else 1 if v[1]<500 else 2)
    effects=[diff(bins[j]) for j in range(3)]
    std=sum(diff(g)*sum(a==1 for a,x,y in g) for g in bins.values())/sum(a==1 for a,x,y in r)
    c.add(dict(raw=diff(r),low=effects[0],middle=effects[1],high=effects[2],
               adjusted=std,composition=diff(r)-std),
          '''with a as(select *,case when inputMilli< -500 then 0 when inputMilli<500 then 1 else 2 end h from t),
          b as(select h,avg(iif(stage=1,outputTenth,null)) x,avg(iif(stage=2,outputTenth,null)) y,
          sum(stage=1) n,sum(stage=2) m from a group by h),
          d as(select (sum(y*m)/sum(m)-sum(x*n)/sum(n))/10. u,sum(n*(y-x))/sum(n)/10. v,
          max(iif(h=0,y-x,null))/10. l,max(iif(h=1,y-x,null))/10. q,max(iif(h=2,y-x,null))/10. r from b)
          select u,l,q,r,v,u-v from d''',
          '燃气炉两阶段 stage 为1、2，outputTenth 是出口CO₂百分数×10，inputMilli 是提前5步对齐的输入信号原刻度×1000。用 inputMilli 的表中值分低(<−500)、中(−500至<500)、高(≥500)。报输出均值第2阶段减第1阶段的整体差 raw、各档差 low、middle、high，按第1阶段各档行占比加权档差 adjusted，以及 raw−adjusted 的 composition，均以百分点计。若 |adjusted|>0.5 则启动过程漂移排查。解释构成效应、为何分档后仍不能证明漂移，并给区分方案。',
          '依据标准化后差值启动或暂缓排查。','说明固定首期输入档权重剥离了粗分档构成变化，结合原始与调整差解释。',
          '同档内输入仍可能不同，动态历史、未测变量或仪表变化也能解释残差。','独立时段匹配更细输入轨迹并核验仪表或施加相同参考序列，给否定过程漂移的结果。')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline',action='store_true',help='Only use the pinned archives in the local cache.')
    args=parser.parse_args()
    RAW.mkdir(parents=True,exist_ok=True)
    c=Corpus({key:prepare(key,args.offline) for key in SOURCES})
    for build in (fan,metering,defects,welding,probe,corrosion,impact,load_cell,ultrasound,furnace):
        build(c)
    c.finish()


if __name__=='__main__':
    main()
