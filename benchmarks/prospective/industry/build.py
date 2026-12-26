"""Independent prospective engineering tasks. Python direct calculations with SQL cross-checks."""
import argparse
from collections import Counter, defaultdict
import csv
from fractions import Fraction
from hashlib import sha256
import io
import json
from math import ceil, isclose, isfinite, sqrt, log, exp
from pathlib import Path
import sqlite3
from statistics import fmean, median, stdev, variance
from itertools import combinations
from datetime import datetime
from xml.etree import ElementTree
import ssl
from time import sleep
import tempfile
from urllib.request import Request, urlopen
from zipfile import ZipFile

OUT = Path(__file__).resolve().parents[3]/'build/prospective/industry'
RAW = OUT/'raw'
NIST = 'https://www.itl.nist.gov/div898/handbook/datasets'
UCI = 'https://archive.ics.uci.edu/static/public/'
SOURCES = {
    '294': ('combined+cycle+power+plant', 'Combined Cycle Power Plant',
            'Pınar Tüfekci, Heysem Kaya', 'C5002N', 3674852,
            'cc7b2a4977c0a44e8221c91d9a7e5746b3c68186cff7e5c61c70af6432b98c7a'),
    '864': ('room+occupancy+estimation', 'Room Occupancy Estimation',
            'Adarsh Pal Singh, Sachin Chaudhari', 'C5P605', 114333,
            'a0db79ee96ea297c22458ac77a28fba20d41246e75d24b2655ca3ab624cc08fd'),
    'BOXSPRIN': ('', 'Spring crack factorial experiment',
            'Box & Bisgaard, Quality Progress, June 1987, p. 56', '', 1275,
            'b78aba910f7045670f7dc68f81ebe809a60d6ab328838d2154e236a0a1ff1b01'),
    'IMPROVE-5_5_3_2_2': ('', 'Tire tread component experiment',
            'Derringer & Suich (1980), Journal of Quality Technology 12(4), 214–219', '', 2164,
            '86335622213506894d0374a89e8ac7683fc535c007e1b75fb7a5afd47302a7da'),
    'HAHN1': ('', 'Copper thermal expansion study',
            'T. Hahn, NIST', '', 4544,
            '8be597779666a8f2601dbf28086990c7f42ff7e97c69177a8affa3c57d5afc60'),
    'INN': ('', 'Sonoluminescent light intensity',
            'Eva Wilcox, Ken Inn', '', 2207,
            '1ae4064cf6fcf7774498b06737f62a8368a9cd17be34c1dfad06f1269bad1db2'),
    'ZARR13': ('', 'Heat flow meter calibration F29',
            'Bob Zarr, NIST', '', 2500,
            'b25688bcdda05f96974296d166e1fef20a87e4d3ecdc62e9f5197b9029996ed2'),
    'MORALES': ('', 'Mass spectrometry of a reference sample',
            'Pedro Morales, K-508', '', 4736,
            'c22cbd3782efadbaac1789bbc2d7cc5bbb2a54a181cccc91be209d391af7dbe5'),
    'F_SERIES': ('', 'Batch chemical process yields',
            'Box and Jenkins (1970), Time Series Analysis: Forecasting and Control', '', 754,
            '74cc73a31c9cbfaadfaedda41b2e39c434d64b6fe607eb9b43b34dcce4b17b7b'),
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def download(url, size):
    """Fetch a bounded response with TLS verification and no third-party packages."""
    context=ssl.create_default_context()
    system_bundle=Path('/etc/ssl/cert.pem')
    if system_bundle.is_file():
        context.load_verify_locations(cafile=system_bundle)
    request=Request(url,headers={'User-Agent':'Nexo-Research/1.0 (public dataset replication)'})
    for attempt in range(3):
        try:
            with urlopen(request,timeout=90,context=context) as stream:
                require(stream.url.startswith('https://'),'Insecure redirect')
                return stream.read(size+1)
        except OSError:
            if attempt==2:
                raise
            sleep(2**attempt)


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
            temp.write_bytes(download(url,size))
            require(temp.stat().st_size==size and digest(temp)==expected,'Upstream changed: '+file)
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
    skip=25
    text=(RAW/(key+'.DAT')).read_text(encoding='ascii')
    return [tuple(map(parse,line.split())) for line in text.splitlines()[skip:] if line.strip()]


def parse(v):
    return float(v) if '.' in v or 'e' in v.lower() else int(v)


def nearest(items, fraction):
    return sorted(items)[ceil(len(items)*fraction)-1]


class Corpus:
    """Keep only source metadata in provenance and verify every scalar with a second implementation."""
    def __init__(self, sources):
        self.sources=sources
        self.tasks=[]
        self.audit=[]

    def table(self, uid, members, columns, rows, change):
        tag=f'i{len(self.tasks)+1:02d}'
        self.path=OUT/(tag+'.csv')
        names=columns.split()
        require(len(set(map(str.lower,names)))==len(names) and
                all(n.isascii() and n.isalpha() for n in names),tag+' labels')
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
        for name,fn in [('sqrt',sqrt),('ln',log),('exp',exp)]:
            db.create_function(name,1,fn)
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
                    f'{tag} {key} independent verification failed')
        q=('对附件整表计算，不抽样。'+question+'只返回一个 JSON 对象，数值键为 '+'、'.join(expected)+
           '，另给字符串键 diagnosis，用中文按题意说明决策证据、机制、局限及可证伪的验证设计。比例按小数表达，不乘100，计数用整数，其余数值至少保留六位小数或给出原值。')
        require(len(q)<1500,tag+' length')
        src=meta['source']
        self.tasks.append(dict(id=tag,domain='industry',sourceId=src['sourceId'],sourceName=src['sourceName'],
                               url=src['url'],csv=self.path.name,rows=meta['rows'],sha256=meta['sha256'],
                               question=q,questionSha256=sha256(q.encode()).hexdigest(),expected=expected,
                               tolerance={k:0 if type(v) is int else 0.00001 for k,v in expected.items()},
                               rubric=(*rubric[:3],rubric[3]+'接受判别力相当的其他验证方案。')))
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


def source(key):
    return key,[key+'.DAT']


def springs(c):
    src=source('BOXSPRIN')
    rows=[(1525+75*x,6+y,95+25*z,a) for a,x,y,z in nist(src[0])]
    pre='弹簧无裂纹率按百分数记录，炉温 oven 与淬浴温度 bath 单位均为°F。'
    r=c.table(*src,'oven carbon bath good',rows,'Decode temperatures to °F and carbon to tenths of a percent.')
    def lift(o,b):
        return next(g for t,a,h,g in r if (t,a,h)==(o,b,120))-next(g for t,a,h,g in r if (t,a,h)==(o,b,70))
    a,b,d,e=[lift(t,k) for t in (1450,1600) for k in (5,7)]
    c.add(dict(cold=(a+b)/2,hot=(d+e)/2,interaction=(d+e-a-b)/2,third=(e-b)-(d-a),pooled=fmean([a,b,d,e])),
          '''with a as(select oven,carbon,sum(iif(bath=120,good,-good)) y from t group by oven,carbon)
          select avg(iif(oven=1450,y,null)),avg(iif(oven=1600,y,null)),
          sum(iif(oven=1600,y,-y))/2.,sum(iif((oven=1600)=(carbon=7),y,-y)),avg(y) from a''',
          pre+'carbon 为碳含量百分数×10，good 为无裂纹率。在每个炉温与碳含量组合内算浴温120减70的无裂纹率提升。两种碳含量等权，报低炉温和高炉温下提升 cold、hot 及 hot−cold 的 interaction。再按每种碳含量分别计算高炉温提升减低炉温提升，报这项差的 carbon=7 组减 carbon=5 组结果 third。报四个原始提升等权均值 pooled，均用百分点。只在两种成分下均提高至少5个百分点的炉温试用高浴温。指出可试用范围、总体均值的风险、解释冷却机理假说并设计验证。',
          '逐炉温核对两种成分的最小提升并限定试用范围。','结合分层提升的方向说明跨炉温均值可能掩盖反向效应。',
          '将热应力或组织转变等可行机制与冷却路径联系，未把机制当实测。','同成分分炉重复交叉浴温，记录冷却或组织及裂纹，给出能推翻建议或机制的结果。')

    r=c.table(*src,'carbon bath good',[(a,h,g) for t,a,h,g in rows if t==1600],
              '1600 °F oven only. Carbon in tenths of a percent, bath in °F.')
    off,on=[sum(g*(.35 if a==5 else .65) for a,h,g in r if h==b) for b in (70,120)]
    gains=[sum(g*(1 if h==120 else -1) for z,h,g in r if z==a) for a in (5,7)]
    c.add(dict(base=off,candidate=on,margin=(on-off)*80-920,threshold=(11.5-gains[0])/(gains[1]-gains[0]),
               worst=min(gains)*80-920),
          '''with x as(select carbon,max(iif(bath=70,good,null)) a,max(iif(bath=120,good,null)) b from t group by carbon),
          y as(select *,b-a d,iif(carbon=7,.65,.35) w from x)
          select sum(a*w),sum(b*w),sum(d*w)*80-920,
          (11.5-max(iif(carbon=5,d,null)))/sum(iif(carbon=7,d,-d)),min(d)*80-920 from y''',
          '炉温固定1600°F。carbon=5、7 分别表示0.5%、0.7%碳，bath 是浴温°F，good 是弹簧无裂纹率百分数。每千件从70改到120增加成本920元，每多一件无裂纹净贡献8元，其他不变。两方案进料中 carbon=7 占比均为 p。报 p=0.65 时两方案无裂纹率 base、candidate（依次为70、120，沿用 good 的0至100刻度）及增量净收益 margin（元/千件）。再报净收益为零的 threshold 即 p 值、p 在[0,1]时最小净收益 worst。按预期正收益可试验，全区间均非负才签固定合同。判断两项，解释构成敏感方向、估计风险与验证。',
          '依照预期和最差净收益分别作试验及签约决策。','据两成分增益差判断 p 在平衡点哪侧获益。','指出分母件数或独立批间波动未知，点估计的最差情形没有覆盖抽样不确定性。','两成分分别随机分批比较并核算实际边际成本或件数，用可检验的收益条件重审合同。')

    r=c.table(*src,'lot heat alloy bath pct',[(i,x,y,z,a) for i,(a,x,y,z) in enumerate(nist(src[0]),1)],
              'Full coded design, one-based cell id.')
    mean=fmean(x[-1] for x in r)
    slopes=[fmean(x[k]*x[-1] for x in r) for k in (1,2,3)]
    miss=[(a-mean-sum(u*v for u,v in zip(row,slopes)),row[0]*row[2]) for i,*row,a in r]
    beta=fmean(e*p for e,p in miss)
    base=sum(e**2 for e,p in miss)
    ext=sum((e-beta*p)**2 for e,p in miss)
    c.add(dict(simple=base,cross=beta,extended=ext,share=1-ext/base,peak=max(abs(e-beta*p) for e,p in miss)),
          '''with u as(select avg(pct) m,avg(pct*heat) x,avg(pct*alloy) y,avg(pct*bath) z,avg(pct*heat*bath) b from t),
          d as(select pct-m-x*heat-y*alloy-z*bath e,b,heat*bath p from t,u),
          k as(select sum(e*e) s,b,sum((e-b*p)*(e-b*p)) v,max(abs(e-b*p)) q from d)
          select s,b,v,1-v/s,q from k''',
          '弹簧热处理全因子表，lot 是工况号，heat 炉温、alloy 碳含量和 bath 浴温按低−1高+1编码，pct 为无裂纹率百分数。等权最小二乘拟合带截距和三个主效应的模型（pct 作响应），再仅追加 heat×bath 一列重拟合。报原残差平方和 simple、新交互列系数 cross（非效应差）、新残差平方和 extended、平方和相对下降 share 以及新模型最大绝对残差 peak（百分点）。下降≥80%且 peak≤2 才选扩展模型进入复测。说明交互系数如何影响浴温斜率、残差可否估算纯误差，怎样检验泛化。',
          '按两项拟合门槛决定是否进入复测。','指出浴温编码斜率随炉温从低到高变化两倍交互系数或给等价解释。','各格只有单个汇总率，残差含遗漏交互且不能单独识别纯误差。','独立重复各工况并留批检验固定模型的预测误差，给撤回条件。')


def tread(c):
    src=source('IMPROVE-5_5_3_2_2')
    data=nist(src[0])
    pre='胎面胶试验中 id 为试次，A 是耐磨指数，M 是200%定伸应力（原刻度），L 是断裂伸长率百分数，H 是硬度读数。'
    r=c.table(*src,'id A M L H',[(i,*v[3:]) for i,*v in data],'All responses in source units.')
    margins=[(min((a-120)/20,(m-1000)/300,(100-abs(l-500))/100,(7.5-abs(h-67.5))/7.5),i)
             for i,a,m,l,h in r]
    top=sorted(margins,key=lambda x:(-x[0],x[1]))
    c.add(dict(passes=sum(u>0 for u,i in top),best=top[0][1],score=top[0][0],second=top[1][1],
               gap=top[0][0]-top[1][0],center=sum(i>=15 and u>0 for u,i in top)/6),
          '''with q as(select id,min((A-120)/20.,(M-1000)/300.,1-abs(L-500)/100.,1-abs(H-67.5)/7.5) v from t),
          d as(select *,row_number() over(order by v desc,id) k from q)
          select sum(v>0),sum(id*(k=1)),max(v),sum(id*(k=2)),sum(v*((k=1)-(k=2))),sum(id>=15 and v>0)/6. from d''',
          pre+'按每次最小余量排序，四个余量为 (A−120)/20、(M−1000)/300、1−|L−500|/100、1−|H−67.5|/7.5。最小余量大者优先，同分取小 id。报四项余量都严格为正的试次数 passes、前两名 id 即 best 和 second、第一名最小余量 score、第一减第二的分差 gap、同配方中心重复（id≥15）的全正比例 center。只有最佳试次所属配方至少三次重复且全正比例≥0.8 才进入放大，其余试次各属不同配方。判定并分析第一名短板、单次排序风险及验证。',
          '按最佳试次所属配方的重复数及通过比例判断放大。','指出第一名限制余量对应的性能及方向。','说明取最佳重复的选择偏差或中心重复的波动。','在独立批上固定配方复验四项联合通过率并给反证标准。')

    r=c.table(*src,'silica agent sulfur modulus',[(x,y,z,m) for i,x,y,z,a,m,l,h in data[:8]],
              'Coded factorial corners, modulus.')
    d=[fmean(2*m*x for x,y,z,m in r if y==b and z==s) for b in (-1,1) for s in (-1,1)]
    c.add(dict(mean=fmean(d),low=d[2]-d[0],high=d[3]-d[1],triple=d[3]-d[1]-d[2]+d[0],
               worst=min(d),reverse=sum(v<0 for v in d)),
          '''with a as(select agent y,sulfur z,sum(silica*modulus) d from t group by y,z)
          select avg(d),sum(iif(z<0,y*d,0)),sum(iif(z>0,y*d,0)),sum(y*z*d),min(d),sum(d<0) from a''',
          '胎面胶二水平角点，silica 是水合二氧化硅、agent 是偶联剂、sulfur 是硫用量，编码±1，modulus 为200%定伸应力原刻度。算四种固定 agent 和 sulfur 下的 silica 高减低效应，报等权平均 mean、最小 worst、负效应数 reverse。按 sulfur 低、高分别报 agent 高组的效应减低组的效应 low、high 和 high−low 的 triple。若四个分层效应都≥100 才普遍增加填料。解释是否存在条件依赖、界面与交联的可能联系，并设计区分实验。',
          '按最小分层效应判断能否普遍提高填料。','以分硫用量的交互差或反向效应指出平均值局限。','给出填料分散或界面作用与硫化网络共同改变应力的可检验假说。','控制混炼与硫化条件，分层重复角点并测界面或交联指标，说明否定机理的结果。')

    r=c.table(*src,'axis sign elong',[(1+(i-9)//2,1 if i%2==0 else -1,l) if i<15 else (0,0,l)
                       for i,x,y,z,a,m,l,h in data[8:]],'Axial and center runs. Sign encodes ±1.63, origin zero.')
    base=[l for x,s,l in r if not x]
    m=fmean(base)
    delta=[fmean(l for a,b,l in r if a==x)-m for x in (1,2,3)]
    scale=stdev(base)*sqrt(1/2+1/6)
    c.add(dict(origin=m,scatter=stdev(base),silica=delta[0],agent=delta[1],sulfur=delta[2],
               maxRatio=max(map(abs,delta))/scale),
          '''with x as(select avg(elong) v,sqrt((sum(elong*elong)-6*avg(elong)*avg(elong))/5.) s from t where axis=0),
          y as(select axis k,avg(elong)-v d from t,x where axis>0 group by axis)
          select v,s,sum(d*(k=1)),sum(d*(k=2)),sum(d*(k=3)),max(abs(d))/s*sqrt(1.5) from x,y''',
          '胎面胶单轴试验，axis=0 为中心重复，1、2、3 分别仅改变硅填料、偶联剂、硫，偏移为 sign×1.63 编码单位。elong 为断裂伸长率百分数。报中心均值 origin 及样本标准差 scatter，报各轴两端等权均值减中心均值 silica、agent、sulfur（百分点）。报三个差的绝对值各除以 scatter×√(1/2+1/6) 后的最大值 maxRatio。逐轴判断，绝对差除该分母的比值>2 的轴优先加测中间点。说明选择、对称设计为何可查曲率、该判据假设与验证。',
          '按各轴的比值而非只看最大值列出优先方向。','说明对称取均值抵消线性项而保留偶次效应。','解释共用中心方差需近似等方差或多轴筛选的误报风险。','随机重复中心、轴端及中间点，对照线性预测给否定曲率的结果。')

    r=c.table(*src,'id abrasion stress stretch',[(i,a,m,l) for i,x,y,z,a,m,l,h in data],
              'All runs, three responses.')
    def frontier(th):
        eligible=[row for row in r if th<=row[-1]<=600]
        return [i for i,a,m,l in eligible if not any(u>=a and v>=m and (u>a or v>m) for j,u,v,w in eligible)]
    a,b=frontier(400),frontier(380)
    c.add(dict(strict=len(a),checksum=sum(a),relaxed=len(b),retained=len(set(a)&set(b)),new=sum(set(b)-set(a))),
          '''with h(k) as(values(400),(380)),q as(select * from t,h where stretch between k and 600),
          f as(select * from q a where not exists(select 1 from q b where a.k=b.k and b.abrasion>=a.abrasion
          and b.stress>=a.stress and (b.abrasion>a.abrasion or b.stress>a.stress))),
          p as(select id,sum(k=400) a,sum(k=380) b from f group by id)
          select sum(a),sum(a*id),sum(b),sum(a*b),sum((b-a*b)*id) from p''',
          '胎面胶按试次 id 单独比较，stretch 是断裂伸长率百分数。保留 stretch 在[400,600]的试次，同时最大化耐磨指数 abrasion 与定伸应力 stress（原刻度）。若另一合格点两项均不低且至少一项更高就淘汰。保留下来的未淘汰点构成前沿。报前沿试次数 strict、其 id 和 checksum。改为[380,600]后报新前沿大小 relaxed、两前沿交集大小 retained、新增前沿成员 id 和 new。原前沿保留率低于一半则重审推荐。说明判断、为何放宽也会挤出旧点、性能冲突与复核。',
          '按交集除以原前沿大小判断重审。','结合实际试次说明放宽后引入的点可支配原成员。','指出伸长约束放宽的材料代价或不同前沿点的耐磨与应力取舍。','多批复测并按重复表现检验可行性与支配，给出推翻推荐的条件。')


def line_fit(pairs):
    x,y=map(fmean,zip(*pairs))
    b=sum((u-x)*(v-y) for u,v in pairs)/sum((u-x)**2 for u,v in pairs)
    return b,y-b*x


def copper(c):
    src=source('HAHN1')
    data=nist(src[0])
    require(len(data)==236 and data[0]==(24.41,.591),'Copper column order')
    note='As confirmed against StRD Hahn1, first data column K, second expansion coefficient.'
    pre='铜热膨胀试验中 T 为温度（K），本题将线膨胀系数 alpha 的单位约定为10⁻⁶/K。'
    r=c.table(*src,'T alpha',data,note)
    def unique(rows):
        return sorted((x,fmean(a for _,a in g)) for x,g in groups(rows,lambda v:v[0]).items())
    def linear(x,a,b):
        return a[1]+(b[1]-a[1])*(x-a[0])/(b[0]-a[0])
    knots=unique(r)
    def at(x):
        return next(linear(x,a,b) for a,b in zip(knots,knots[1:]) if a[0]<=x<=b[0])
    path=[(77,at(77))]+[(x,y) for x,y in knots if 77<x<300]+[(300,at(300))]
    area=sum((b-a)*(x+y)/2 for (a,x),(b,y) in zip(path,path[1:]))
    room=at(300)*223
    c.add(dict(cold=at(77),warm=at(300),strain=area,travel=.5*area,excess=.5*(room-area),relative=room/area-1),
          '''with k as(select T x,avg(alpha) y from t group by T),
          s as(select x,y,lead(x) over w u,lead(y) over w v from k window w as(order by x)),
          d as(select max(x,77) l,min(u,300) h,y,x,(v-y)/(u-x) b from s where x<300 and u>77),
          a as(select sum(y*(h-l)+b*((h-x)*(h-x)-(l-x)*(l-x))/2.) p,
          max(iif(l=77,y+(l-x)*b,null)) c,max(iif(h=300,y+(h-x)*b,null)) r from d)
          select c,r,p,p/2,(223*r-p)/2,223*r/p-1 from a''',
          pre+'测温重复取 alpha 均值，按 T 排序后分段线性插值。报77及300 K 的系数 cold、warm。500 mm 自由铜杆从77升至300 K，按小应变近似，报区间积分 strain（微应变）和伸长 travel（μm）。若全程用 warm 常数，报其伸长减积分伸长 excess（μm）及差除以积分伸长 relative。相对误差绝对值≤0.05 才用常数。说明选择、温度依赖机制、离散采样的限制及如何实测复核。',
          '依据相对偏差判断常数近似并解释偏差方向。','给出如低温晶格振动或热容随温度改变、非谐性产生膨胀等合理物理解释。','说明非均匀温点下算术平均缺乏区间权重，或指出宽间隔的曲率误差。','在同类自由试样上直接测端点长度变化并控制温度均匀性等，提出推翻近似选择的观察。')

    r=c.table(*src,'T alpha',[(x,y) for x,y in data if x<=350],note+' Up to 350 K.')
    u=unique(r)
    err=[(x,v-linear(x,a,b),b[0]-a[0]) for a,(x,v),b in zip(u,u[1:],u[2:])]
    def rms(errors):
        return sqrt(fmean(e*e for x,e,g in errors))
    peak=max(err,key=lambda v:(abs(v[1]),-v[0]))
    c.add(dict(cases=len(err),overall=rms(err),wide=rms([v for v in err if v[2]>10]),
               tight=rms([v for v in err if v[2]<=10]),peakT=peak[0],signed=peak[1]),
          '''with k as(select T x,avg(alpha) y from t group by T),v as(select x,y,
          lag(x) over w l,lag(y) over w a,lead(x) over w h,lead(y) over w b from k window w as(order by x)),
          e as(select x,h-l g,y-((h-x)*a+(x-l)*b)/(h-l) d from v where l is not null and h is not null),
          s as(select count(*) n,sqrt(avg(d*d)) u,sqrt(avg(iif(g>10,d*d,null))) z,sqrt(avg(iif(g<=10,d*d,null))) f from e)
          select n,u,z,f,x,d from s,e order by abs(d) desc,x limit 1''',
          pre+'同一 T 先取均值。按 T 升序对每个内部温度点单独留出，用原序列左右相邻两点线性插值，残差取实测减预测。报评估点数 cases、总均方根误差 overall、左右两邻点温差>10 K 和≤10 K 时各自的均方根误差 wide、tight，最大绝对误差对应温度 peakT 及带符号残差 signed（并列取低温）。若 wide>1.25×tight 才优先缩小大间距。解释是否足以归因于间距、同温整组留出的意义及验证实验。',
          '按两类误差比判定采样加密优先级。','指出间距与曲率、温域或读数噪声可能混杂。','说明留一行可能仍保留同温参照，过分乐观。','同温域内嵌套粗细网格，独立测中间点，给出能推翻加密价值的结果。')

    r=c.table(*src,'kelvin alpha',[(x,y) for x,y in data if x>=200],note+' From 200 K.')
    fits=[line_fit([(x,y) for x,y in r if start<=x<600]) for start in (200,400)]
    test=[(x,y) for x,y in r if x>=600]
    a,b=[[y-u*x-v for x,y in test] for u,v in fits]
    c.add(dict(globalSlope=fits[0][0]*100,localSlope=fits[1][0]*100,
               globalBias=fmean(a),localBias=fmean(b),globalMae=fmean(map(abs,a)),
               localMae=fmean(map(abs,b)),wins=sum(abs(u)<abs(v) for u,v in zip(b,a))),
          '''with h(k) as(values(200),(400)),a as(select k,avg(kelvin) x,avg(alpha) y,
          (avg(kelvin*alpha)-avg(kelvin)*avg(alpha))/(avg(kelvin*kelvin)-avg(kelvin)*avg(kelvin)) b
          from t,h where kelvin>=k and kelvin<600 group by k),
          e as(select p.b b,q.b d,alpha-p.y-p.b*(kelvin-p.x) v,alpha-q.y-q.b*(kelvin-q.x) w
          from t,a p,a q where p.k=200 and q.k=400 and kelvin>=600)
          select b*100,d*100,avg(v),avg(w),avg(abs(v)),avg(abs(w)),sum(abs(w)<abs(v)) from e''',
          '铜线膨胀系数 alpha 按10⁻⁶/K计，温度 kelvin 单位K。以每行等权，对[200,600)和[400,600)两个温域各做带截距直线回归，用温度预测 alpha。报每升100 K 的系数增量 globalSlope、localSlope。在≥600 K 的全部行上，报实测减预测的平均残差 globalBias、localBias，平均绝对误差 globalMae、localMae，以及局部模型绝对误差严格更小的行数 wins。仅当局部模型均绝对误差下降≥20%且绝对均偏≤0.1 才替换。说明截短训练域的利弊、外推误差原因并设计独立检查。',
          '按降幅和有符号均偏的绝对值综合判定。','说明局部训练可能更接近边界斜率，也因温域变窄或样本减少而不稳。','将偏差方向与曲率、热膨胀变温特性或温区间系统差联系，避免断言原因。','新增高温段独立样品及温度基准，锁定模型检验，给出失败条件。')

    r=c.table(*src,'T alpha',[(x,y) for x,y in data if 20<=x<=300],note+' 20–300 K inclusive.')
    u=unique(r)
    score=[]
    for center in u[1:-1]:
        mis=[a-linear(x,*((u[0],center) if x<=center[0] else (center,u[-1]))) for x,a in u]
        score.append((max(map(abs,mis)),center[0],sqrt(fmean(e*e for e in mis))))
    peak,knot,rmse=min(score)
    flat=max(abs(y-linear(x,u[0],u[-1])) for x,y in u)
    c.add(dict(knot=knot,peak=peak,rmse=rmse,single=flat,reduction=1-peak/flat),
          '''with a as(select T x,avg(alpha) y from t group by T),
          b as(select x l,y v from a order by x limit 1),d as(select x h,y w from a order by x desc limit 1),
          e as(select p.x k,z.y-v-(w-v)*(z.x-l)/(h-l) u,
          z.y-p.y-(z.x-p.x)*iif(z.x<=p.x,(p.y-v)/(p.x-l),(w-p.y)/(h-p.x)) m from a p,a z,b,d where p.x>l and p.x<h),
          f as(select k,max(abs(m)) j,sqrt(avg(m*m)) r,max(abs(u)) g from e group by k)
          select k,j,r,g,1-j/g from f order by j,k limit 1''',
          pre+'制作三节点查表器。同温先平均，首尾固定为表内最低与最高温观测点，第三节点遍历各内部观测点，折线必须经过三点。令全部去重温点的最大绝对误差最小，并列取低温。报内部节点温度 knot、最优最大误差 peak、对应均方根误差 rmse、仅连首尾时的最大绝对误差 single 及最大误差相对降幅 reduction。peak≤2 且降幅≥0.65 才做样机。说明最坏误差目标与均方目标的取舍、选点风险及验证设计。',
          '按最坏误差及相对降幅决定是否制作样机。','说明最坏误差优先限制极端偏离，未必最小化平均损失。','指出同表选优再评估或未观测区间可能低估真实峰值。','固定节点后在独立温点加密验证含高误差区段，明确超差否决条件。')


def light(c):
    src=source('INN')
    data=[(i,*(int(v) for v in xs),y) for i,(y,*xs) in enumerate(nist(src[0]),1)]
    pre='声致发光试验，Y 为光强原刻度，各因素用±1编码。'
    note='Fractional factorial columns in original coding. '
    r=c.table(*src,'A B C D E F G Y',[v[1:] for v in data],note+'All factors and response.')
    target=[x[0]*x[2] for x in r]
    matches=[10*i+j for i,j in combinations(range(1,8),2)
             if (i,j)!=(1,3) and [v[i-1]*v[j-1] for v in r]==target]
    plus,minus=[fmean(v[-1] for v,w in zip(r,target) if w==s) for s in (1,-1)]
    c.add(dict(plus=plus,minus=minus,effect=plus-minus,aliases=len(matches),code=sum(matches)),
          '''with a as(select rowid k,A*C p,Y from t),
          b as(select rowid k,1 i,A x from t union all select rowid,2,B from t union all select rowid,3,C from t
          union all select rowid,4,D from t union all select rowid,5,E from t union all select rowid,6,F from t
          union all select rowid,7,G from t),
          v as(select l.i*10+r.i id from b l join b r using(k) join a using(k)
          where l.i<r.i and not (l.i=1 and r.i=3) group by id having min(l.x*r.x=p)=1),
          d as(select avg(iif(p=1,Y,null)) u,avg(iif(p=-1,Y,null)) w from a)
          select u,w,u-w,count(*),sum(id) from d,v''',
          pre+'A至G依次为浓度、溶质类型、pH、气体类型、液深、声杆深度、夹紧状态。考察 A×C。报该乘积为+1和−1组的光强均值 plus、minus 及 plus−minus 的 effect。枚举除 A×C 外的无序两因素乘积，报逐行与它完全相同的列数 aliases，并把每对按字母序号 i<j 编成10i+j后求和为 code。仅当 |effect|≥30且无同列时才将该对单列为机理候选。列出实际同列、解释可辨性，设计能隔离目标交互的追加试验与反证。',
          '按对比强度与同列数决定能否单列目标。','明确列出同列的因子对，并说明相同设计列无法分摊贡献。','给出与目标或替代因子有关的合理声场、空化或光学机制。','通过独立交叉 A、C 固定其他因素或等价增广打破目标混杂，说明何种复测否定它。')

    r=c.table(*src,'solute gas Y',[(v[2],v[4],v[-1]) for v in data],note+'Solute type and gas type.')
    def diff(g):
        return fmean(y for x,d,y in g if x==1)-fmean(y for x,d,y in g if x==-1)
    effects=[diff([v for v in r if v[1]==g]) for g in (-1,1)]
    logs=exp(diff([(x,d,log(y)) for x,d,y in r]))
    robust=median(y for x,d,y in r if x==1)-median(y for x,d,y in r if x==-1)
    c.add(dict(raw=diff(r),ratio=logs,robust=robust,helium=effects[0],air=effects[1],
               capped=diff([(x,d,min(150,y)) for x,d,y in r])),
          '''with p as(select *,row_number() over(partition by solute order by Y) n from t)
          select avg(2*solute*Y),exp(avg(2*solute*ln(Y))),sum(iif(n in(4,5),solute*Y,0))/2,
          avg(iif(gas=-1,2*solute*Y,null)),avg(iif(gas=1,2*solute*Y,null)),avg(2*solute*min(150,Y)) from p''',
          pre+'solute 为糖−1、甘油+1，gas 为氦−1、空气+1，其余试验因素未展示。按甘油减糖报组均值差 raw、组中位数差 robust、各气体内组均值差 helium 和 air、把各 Y 在150处封顶后的组均值差 capped。另报原 Y 的几何均值比 ratio（甘油除糖）。只有同一溶质在每种气体下原始均值优势都≥30且整体中位数优势≥10 才优先采购对应溶质。说明选择、不同统计量反映的差别及如何排查高光强来源。',
          '按两气体和中位数的同向门槛判定采购对象或暂缓。','结合封顶或几何均值解释少数高光强对均值与典型值的不同影响。','指出未展示工况交互、实际发光突峰或探测器异常等竞争解释。','控制浓度及声学条件等，独立重复并校核探测器响应，给出判别结果。')

    r=c.table(*src,'A B C gas Y',[(x,y,z,d,a) for i,x,y,z,d,e,f,g,a in data],
              note+'Concentration, solute, pH and gas.')
    train=[v for v in r if v[3]==-1]
    test=[v for v in r if v[3]==1]
    coef=[fmean(v[-1]*v[j] for v in train) for j in range(3)]
    mu=fmean(v[-1] for v in train)
    errors=[(a-mu-sum(j*k for j,k in zip(v,coef)),a-next(t[-1] for t in train if list(t[:3])==v))
            for *v,d,a in test]
    c.add(dict(simple=sqrt(fmean(x*x for x,y in errors)),lookup=sqrt(fmean(y*y for x,y in errors)),
               wins=sum(abs(y)<abs(x) for x,y in errors),bias=fmean(y for x,y in errors),
               worst=max(abs(y) for x,y in errors)),
          '''with a as(select avg(Y) v,avg(A*Y) p,avg(B*Y) q,avg(C*Y) r from t where gas=-1),
          e as(select u.Y-v-u.A*p-u.B*q-u.C*r x,u.Y-z.Y w from t u join t z using(A,B,C),a
          where u.gas=1 and z.gas=-1)
          select sqrt(avg(x*x)),sqrt(avg(w*w)),sum(abs(w)<abs(x)),avg(w),max(abs(w)) from e''',
          pre+'A 浓度、B 溶质、C 酸碱度，gas 从氦−1切换为空气+1，同时还有未列的几何设置可能改变。仅用氦组拟合 Y 对 A、B、C 的带截距普通最小二乘主效应模型。另用同 A、B、C 氦组实测值直接查表。仅在空气组测试，报两法均方根误差 simple、lookup，查表绝对误差严格较小的次数 wins、查表的实际减预测平均偏差 bias 及最大绝对误差 worst。均方根下降至少一半且 worst≤50 才采纳查表。解释泛化、归因局限和验证。',
          '据均方根误差降幅和峰值误差判断。','说明查表可保留训练组合内的交互但亦会记住单次噪声。','指出跨组残差可能来自气体与几何变化，不能纯归因气体。','固定几何独立切换气体并重复，冻结两方法验证，说明推翻选择的条件。')

    r=c.table(*src,'run depth horn clamp Y',[(i,e,f,g,a) for i,x,y,z,d,e,f,g,a in data],
              note+'Index, water depth, horn depth and clamp.')
    def contrast(g):
        return fmean(v[-1] for v in g if v[3]>0)-fmean(v[-1] for v in g if v[3]<0)
    jack=[contrast(r[:j]+r[j+1:]) for j in range(len(r))]
    paired=[contrast([v for v in r if v[1:3]==key]) for key in sorted(set(v[1:3] for v in r))]
    c.add(dict(base=contrast(r),low=min(jack),high=max(jack),maxChange=max(abs(v-contrast(r)) for v in jack),
               support=sum(v<0 for v in paired),counter=max(paired)),
          '''with u as(select a.run,avg(iif(b.clamp=1,b.Y,null))-avg(iif(b.clamp=-1,b.Y,null)) d from t a,t b
          where a.run<>b.run group by a.run),v as(select avg(2*Y*clamp) h from t),
          w as(select avg(2*Y*clamp) k from t group by depth,horn)
          select h,min(d),max(d),max(abs(d-h)),(select sum(k<0) from w),(select max(k) from w) from u,v''',
          pre+'depth 液深、horn 声杆深度、clamp 夹紧与否（+1夹紧），run 为试次，其他因素未列。差值均为夹紧减未夹紧的 Y 均值。报全表差 base，依次仅删一行后重算两组均值差，报各次差最小 low、最大 high、与 base 之差的最大绝对值 maxChange（光强原单位）。再按 depth×horn 的四种组合分层，报层内差为负的层数 support 和最大层内差 counter。所有删一差均<−20 且各层都为负才建议取消夹紧。解释两种稳健性检查及如何区分机械与工况效应。',
          '同时应用删一与四个分层条件判定。','说明逐行删除只检查单点影响，无法保证跨工况方向一致。','阐明夹紧可能改变振动传递或驻波，且层内其他设置仍可混杂。','在相同液深、声杆深度及其他条件下交叉夹紧并测振动或光强，给出反证。')


def ratios(c):
    src=source('MORALES')
    rows=[]
    for i,(a,b,d,g) in enumerate(nist(src[0])):
        rows.append((g,1+i%10,round(a*1e5),round(b*1e6),round(d*1e7)))
    require([v[0] for v in rows]==[i//10+1 for i in range(90)],'Spectrometer groups')
    note='Mass spectrometry groups. '
    pre='同一参考样的质谱重复测量，batch 是测量组编号。'
    r=c.table(*src,'batch signal',[(g,a) for g,j,a,b,d in rows],note+'107/109 × 100000.')
    x=[v for g,v in r]
    parts=[[v for h,v in r if h==g] for g in range(1,10)]
    within=fmean(map(variance,parts))
    means=variance(map(fmean,parts))
    between=max(0,means-within/10)
    c.add(dict(within=sqrt(within),between=sqrt(between),icc=between/(between+within),
               naive=stdev(x)/sqrt(90),grouped=sqrt(means/9),ratio=sqrt(10*means/variance(x))),
          '''with a as(select avg(signal) m from t group by batch),v as(select
          (select sum((signal-x)*(signal-x))/81. from t join (select batch,avg(signal) x from t group by batch) using(batch)) w,
          (sum(m*m)-9*avg(m)*avg(m))/8. b,(select (sum(1.*signal*signal)-90*avg(signal)*avg(signal))/89. from t) s from a),
          d as(select *,max(b-w/10.,0) j from v)
          select sqrt(w),sqrt(j),j/(j+w),sqrt(s/90),sqrt(b/9),sqrt(10*b/s) from d''',
          pre+'signal 为107/109比值×10⁵，报告用表内尺度。各方差均用样本方差。W 为九组组内方差等权均值，V 为九个组均值的方差，B=max(0,V−W/10)。报标准差 within=√W、between=√B，组内相关 icc=B/(B+W)。报总均值标准误的两种估计 naive（全体标准差除√90）、grouped（九个组均值的标准差除√9）与后者除前者的 ratio。ratio>1.3 则优先增加独立测量组。解释方差分解、独立性风险及验证。',
          '按标准误比决定增加独立组的优先级。','说明组均值方差含组内重复噪声，扣除 W/10 的原理。','指出同组共用调谐或背景造成依赖，且组间也未必独立。','独立重置或跨日再分组复测，比较增加组数和组内重复的精度并给出反证。')

    r=c.table(*src,'batch weak',[(g,d) for g,j,a,b,d in rows],note+'111/109 × 10000000 including negative readings.')
    parts=[[v for h,v in r if h==g] for g in range(1,10)]
    base=fmean(v for g,v in r)
    positive=fmean(v for g,v in r if v>0)
    equal=fmean(fmean(v for v in group if v>0) for group in parts)
    clipped=fmean(max(v,0) for g,v in r)
    c.add(dict(nonpositive=sum(v<=0 for g,v in r),raw=base,clip=clipped,drop=positive,balanced=equal,
               relative=positive/base-1,peak=max(fmean(max(v,0) for v in p)-fmean(p) for p in parts)),
          '''with a as(select avg(weak) u,avg(max(weak,0)) z,avg(iif(weak>0,weak,null)) d,sum(weak<=0) n from t),
          b as(select avg(iif(weak>0,weak,null)) p,avg(max(-weak,0)) y from t group by batch)
          select n,u,z,d,avg(p),d/u-1,max(y) from a,b''',
          pre+'弱通道 weak 为111/109读数×10⁷。用表内刻度，报非正行数 nonpositive、全部行均值 raw、非正置零后均值 clip、删非正后按行均值 drop、删后先各组取均值再等权平均 balanced，及 drop/raw−1 的 relative。逐组算置零均值减原均值，报其中最大 peak。若 |relative|>0.03 则暂停直接删值流程。解释删值与置零偏差、组权差异，提出针对负信号来源的验证。',
          '依据删值相对影响决定是否暂停。','阐明置零抬高负值而删除还改变分母，二者均可能偏高。','说明按剩余行合并会降低受影响组的权重。','提出背景扣除或噪声等可检验解释，以空白和弱标准等检查并给反证，未将负值直接认定为物理负丰度。')

    r=c.table(*src,'batch X Y',[(g,a,b) for g,j,a,b,d in rows],note+'107/109 × 100000, 108/109 × 1000000.')
    def corr(x,y):
        u,v=fmean(x),fmean(y)
        return sum((a-u)*(b-v) for a,b in zip(x,y))/((len(x)-1)*stdev(x)*stdev(y))
    x,y=[list(v) for v in list(zip(*r))[1:]]
    means=[(fmean(x[k:k+10]),fmean(y[k:k+10])) for k in range(0,90,10)]
    dx=[a-means[g-1][0] for g,a,b in r]
    dy=[b-means[g-1][1] for g,a,b in r]
    cv=lambda seq:stdev(seq)/fmean(seq)*1e6
    c.add(dict(allRows=corr(x,y),inside=corr(dx,dy),across=corr(*zip(*means)),
               first=cv(x),quotient=cv([a/b for a,b in zip(x,y)])),
          '''with a as(select batch,avg(X) u,avg(Y) v from t group by batch),
          s as(select 1 k,X p,Y q from t union all select 2,X-u,Y-v from t join a using(batch)
          union all select 3,u,v from a),z as(select k,p-avg(p) over(partition by k) l,q-avg(q) over(partition by k) h from s),
          d as(select k,sum(l*h)/sqrt(sum(l*l)*sum(h*h)) r from z group by k),
          e as(select X,1.*X/Y w from t),j as(select avg(X) xbar,avg(w) wbar from e),
          f as(select 1e6*sqrt(sum((X-xbar)*(X-xbar))/89.)/xbar xcv,
          1e6*sqrt(sum((w-wbar)*(w-wbar))/89.)/wbar wcv from e,j)
          select sum(r*(k=1)),sum(r*(k=2)),sum(r*(k=3)),xcv,wcv from d,f''',
          pre+'X=107/109比值×10⁵，Y=108/109比值×10⁶，共用109通道。报 X 与 Y 的皮尔逊相关 allRows、两列分别减去各自所在组均值后汇总全部残差的相关 inside、九对组均值的相关 across。报全部行 X 和逐行 X/Y 的相对标准差 first、quotient（样本标准差除均值再乘10⁶，ppm）。仅 inside>0.5 且 quotient<first 才用商值监测共同分母噪声的抵消效果。解释三个层次的差异、消除分母的代价与验证。',
          '按组内相关与相对散布双条件判定。','结合实测相关说明汇总关系可能混合组内噪声和组间漂移。','指出取商可代数消除共同分母，同时引入 Y 分子噪声且改变测量对象。','独立记录通道强度或使用稳定参考对照检验共同分母假说，给明确反证。')

    r=c.table(*src,'batch rep X',[(g,j,a) for g,j,a,b,d in rows],
              note+'107/109 × 100000. Replicate index in source order within group.')
    target=fmean(a for g,j,a in r if g<=4)
    groups_=[([v for h,j,v in r if h==g and j<=3],[v for h,j,v in r if h==g and j>3]) for g in range(5,10)]
    raw=[v-target for a,b in groups_ for v in b]
    cal=[v-fmean(a) for a,b in groups_ for v in b]
    mae=lambda x:fmean(map(abs,x))
    c.add(dict(target=target,raw=mae(raw),adjusted=mae(cal),wins=sum(mae(cal[i:i+7])<mae(raw[i:i+7])
               for i in range(0,35,7)),worst=max(abs(fmean(cal[i:i+7])) for i in range(0,35,7)),drift=fmean(cal)),
          '''with h as(select avg(X) t0 from t where batch<=4),
          a as(select batch,avg(X) x0 from t where batch>4 and rep<=3 group by batch),
          b as(select batch,t0,avg(abs(X-t0)) u,avg(abs(X-x0)) v,avg(X-x0) d from t join a using(batch),h
          where rep>3 group by batch) select t0,avg(u),avg(v),sum(v<u),max(abs(d)),avg(d) from b''',
          pre+'X 为107/109读数×10⁵，rep 是组内原记录序号。按表内单位，用组1至4所有行均值作内部基准 target。在组5至9内分别用 rep≤3 的均值减 target 得零偏，从该组 rep>3 读数减去该零偏。仅对后五组 rep>3 报校正前后相对 target 的平均绝对误差 raw、adjusted，组内均绝对误差严格下降的组数 wins，校正后各组均偏的绝对值最大值 worst、全体均偏 drift（均偏按读数减基准）。至少4组改善且总体均绝对误差下降≥20%才试用。说明估计代价、能否证明准确度及外部验证。',
          '按组数及总体降幅联合判断是否试用。','指出用前三次估计零偏引入抽样噪声，且需组内偏差稳定。','说明同一内部样品和经验基准不能证明对未知样品的绝对准确度。','独立有证标准或多个不同水平盲样上锁定校正流程，说明撤销条件。')


def thermal(c):
    src=source('ZARR13')
    data=[(j,round(x*1e6)-9_000_000) for j,(x,) in enumerate(nist(src[0]),1)]
    pre='热流计连续标定，i 为原采集序号，x 为标定因子减9再乘10⁶，结果用表内刻度。'
    note='Acquisition order, calibration factor centered at 9 and multiplied by 1000000. '
    r=c.table(*src,'i x',data,note+'Full series.')
    dev=[]
    for m in (1,3,5,13,15,39):
        y=[fmean(v for j,v in r[k:k+m]) for k in range(0,len(r),m)]
        dev.append((sqrt(.5*fmean((a-b)**2 for a,b in zip(y,y[1:]))),m,len(y)))
    allowed=sorted(v for v in dev if v[2]>=10)
    best,m,n=allowed[0]
    c.add(dict(single=dev[0][0],winner=m,blocks=n,minimum=best,longest=dev[-1][0],
               relative=best*sqrt(m)/dev[0][0]),
          '''with h(m) as(values(1),(3),(5),(13),(15),(39)),a as(select m,(i-1)/m k,avg(x) y from t,h group by m,k),
          b as(select m,y-lag(y) over(partition by m order by k) d from a),
          z as(select m,count(*) n,sqrt(avg(d*d)/2) s from b group by m),
          u as(select s v from z where m=1),p as(select s w from z where m=39)
          select v,m,n,s,w,s*sqrt(m)/v from z,u,p where n>=10 order by s,m limit 1''',
          pre+'对 m=1,3,5,13,15,39 从首行起每 m 点拆成不重叠块，求各块均值。稳定度指标为对所有相邻块均值之差平方取平均，除2再开平方。报 m=1 指标 single，完整块数≥10 中指标最小的 m 即 winner（同值取小）、对应块数 blocks、指标 minimum，并报 m=39 指标 longest。报 minimum 除以白噪声预期 single/√winner 的 relative。relative≤1.2 才接受该窗口的白噪声近似用于初估。解释限制块数的原因、偏离机制与验证。',
          '按最优可用窗口与白噪声比例作有条件决策。','说明长窗口减少相邻差数，指标估计易波动。','结合偏离方向讨论相关噪声、缓慢漂移或反相关等可能机制。','独立长序列或稳定参照下检验多窗口缩放关系，给出推翻近似的观察。')

    r=c.table(*src,'i x',data[15:],note+'Indices 16–195.')
    init=[v for i,v in r if i<=75]
    mu,s=fmean(init),stdev(init)
    def scan(direction):
        h=0
        track=[]
        for i,x in r:
            if i>75:
                h=max(0,h+direction*(x-mu)/s-.35)
                track.append((i,h))
        return max(v for j,v in track),next((j for j,v in track if v>=4),0)
    a,b=scan(1)
    d,e=scan(-1)
    c.add(dict(center=mu,scale=s,up=a,down=d,firstUp=b,firstDown=e),
          '''with recursive h as(select avg(x) m,sqrt((sum(1.*x*x)-60*avg(x)*avg(x))/59.) s from t where i<=75),
          u(k,a,b) as(values(75,0.,0.) union all select i,max(0,a+(x-m)/s-.35),max(0,b+(m-x)/s-.35)
          from u join t on t.i=u.k+1,h)
          select m,s,max(a),max(b),coalesce(min(iif(a>=4,k,null)),0),coalesce(min(iif(b>=4,k,null)),0) from u,h''',
          pre+'用 i=16至75 冻结均值 center 和样本标准差 scale。i=75 时令 U=D=0。自76起逐行算 z=(x−center)/scale，再用前一状态更新 U=max(0,U+z−0.35)、D=max(0,D−z−0.35)，达线后不另行复位。报全监测期 U、D 峰值 up、down 及各首次达到或超过4的原序号 firstUp、firstDown（未达填0）。任一触发则按先触发的方向排查。解释为何连续小偏差会触发、误报因素，并提出独立核验。',
          '根据是否触发及先后确定排查方向。','解释累加超过参考漂移量的偏差且反向可衰减或清零。','指出基线估计不稳、自相关或反复监测可能提高误报。','以独立恒定参考运行及已知偏移测试评估误报和检出，给否定漂移解释或阈值的结果。')

    r=c.table(*src,'i x',data[:180],note+'First 180 readings.')
    x=[v for j,v in r]
    diffs=[]
    for phase in range(5):
        a=x[phase::5]
        err=[fmean(a[j:j+6])-fmean(x[j*5:j*5+30]) for j in range(0,36,6)]
        diffs.append((max(map(abs,err)),phase+1,fmean(err)))
    best,k,u=min(diffs)
    c.add(dict(phase=k,worst=best,bias=u,anyPhase=max(e for e,j,b in diffs),
               spread=max(b for e,j,b in diffs)-min(b for e,j,b in diffs)),
          '''with a as(select (i-1)/30 k,(i-1)%5+1 p,x-avg(x) over(partition by (i-1)/30) d from t),
          q as(select k,p,avg(d) z from a group by k,p),
          e as(select p,max(abs(z)) u,avg(z) v from q group by p)
          select p,u,v,max(u) over(),max(v) over()-min(v) over() from e order by u,p limit 1''',
          pre+'为减小存储，每5点留1点，保留相位 p=1至5 对应 i=p+5k，k 从0起。首行起每30点一段，在每段算所留点均值减该段全点均值。报使跨段最大绝对误差最小的 phase（并列取小）、该最大误差 worst 及其跨段平均有符号偏差 bias。再报所有相位和段中的最大绝对误差 anyPhase、五个相位平均偏差的极差 spread。固定相位时 worst≤12000 可试行，启动相位不可控时要求 anyPhase≤12000。分别判断并解释相位敏感性、同表选优风险与验证。',
          '区分固定和不可控启动相位并分别按要求判定。','说明周期性波动与定步长采样可能混叠或漏掉短时峰值。','指出同记录选最优相位后估计偏乐观，无法保证新采集条件。','独立记录随机化启动相位，以全速参考或低通后抽取对照并给出否决条件。')

    r=c.table(*src,'i x',data[30:],note+'Indices 31–195.')
    options=[]
    for m in (5,15,25,45):
        err=[x-fmean(q for t,q in r[j-m:j]) for j,(i,x) in enumerate(r) if i>=76]
        train=err[:60]
        test=err[60:]
        options.append((fmean(map(abs,train)),m,fmean(map(abs,test)),nearest(list(map(abs,test)),.95),fmean(test)))
    a,b,d,e,f=min(options)
    c.add(dict(width=b,development=a,holdout=d,pTail=e,bias=f,regret=d-min(v[2] for v in options)),
          '''with h(m) as(values(5),(15),(25),(45)),a as(select m,u.i k,u.x-avg(p.x) e from t u,h
          join t p on p.i>=u.i-m and p.i<u.i where u.i>=76 group by m,u.i),
          b as(select *,row_number() over(partition by m,k>135 order by abs(e)) z from a),v as(select m,
          avg(iif(k<=135,abs(e),null)) l,avg(iif(k>135,abs(e),null)) s,
          max(iif(k>135 and z=57,abs(e),null)) w,avg(iif(k>135,e,null)) u from b group by m)
          select m,l,s,w,u,s-min(s) over() from v order by l,m limit 1''',
          pre+'用严格在当前点之前最近 m 个实测值均值预测当前点，每步加入刚观测的真值。候选 m=5,15,25,45。按 i=76至135 的均绝对误差最小选 width（同分取短），报该误差 development。冻结宽度后在136至195 报均绝对误差 holdout、绝对误差从小到大第⌈0.95n⌉项 pTail、实测减预测均偏 bias，以及 holdout 减去同四种宽度中事后最小测试均绝对误差 regret。若 pTail≤40000 且 regret≤1000 则采用。说明取舍、事后比较的用途与验证。',
          '按尾部和事后损失限制判断采用。','说明长窗口平滑噪声但可能滞后漂移或短窗口易追噪。','说明测试期最优只能作为事后参照，直接改选会引入偏差。','用新时段固定窗口逐点前推复查尾差和基准表现，说明失败条件。')


def yields(c):
    src=source('F_SERIES')
    rows=[(i,y) for i,(y,) in enumerate(nist(src[0]),1)]
    note='Consecutive process yields, original units and one-based order. '
    pre='连续化工批次 i 的收率读数 y 沿用原刻度。'
    r=c.table(*src,'i y',rows,note+'70 batches.')
    y=[a for i,a in r]
    a,b,d=y[1:41],y[:40],y[2:42]
    def cov(x,y):
        return fmean(u*v for u,v in zip(x,y))-fmean(x)*fmean(y)
    xx,zz,xz,xy,zy=cov(a,a),cov(b,b),cov(a,b),cov(a,d),cov(b,d)
    p=(xy*zz-zy*xz)/(xx*zz-xz*xz)
    q=(zy*xx-xy*xz)/(xx*zz-xz*xz)
    h=fmean(d)-p*fmean(a)-q*fmean(b)
    e=[y[j]-p*y[j-1]-q*y[j-2]-h for j in range(42,70)]
    lag=[y[j]-p*(p*y[j-2]+q*y[j-3]+h)-q*y[j-2]-h for j in range(42,70)]
    c.add(dict(first=p,second=q,offset=h,one=fmean(map(abs,e)),two=fmean(map(abs,lag)),
               flat=fmean(abs(v-fmean(y[:42])) for v in y[42:])),
          '''with a as(select i,y,lag(y) over w x,lag(y,2) over w z,lag(y,3) over w u from t window w as(order by i)),
          b as(select y-avg(y) over() d,x-avg(x) over() f,z-avg(z) over() g from a where i between 3 and 42),
          s as(select sum(f*f) l,sum(g*g) r,sum(f*g) m,sum(d*f) v,sum(d*g) w from b),
          k as(select (r*v-m*w)/(l*r-m*m) p,(l*w-m*v)/(l*r-m*m) q from s),
          u0 as(select p,q,avg(y-p*x-q*z) h,(select avg(y) from t where i<=42) mu from k,a where i between 3 and 42)
          select p,q,h,avg(abs(y-h-p*x-q*z)),avg(abs(y-h-p*(h+p*z+q*u)-q*z)),avg(abs(y-mu)) from u0,a where i>=43''',
          pre+'仅用目标 i=3至42，以普通最小二乘联合拟合 y(i)=offset+first×y(i−1)+second×y(i−2)。报 first、second、offset。固定系数，对每个 i=43至70 做一步和两步前推，一步可见截至 i−1 的实测，两步只可见截至 i−2 的实测、递推两次。报两类均绝对误差 one、two 和恒用1至42批均值预测的均绝对误差 flat。各提前量仅当比 flat 至少下降5%才采用。解释两步检验的信息约束、滞后符号的工艺解释和独立验证。',
          '分别核对一步和两步相对基准的降幅并决策。','说明两步不能代入倒数第一批真值，递推会传递预测误差。','结合滞后系数方向提出补偿控制、残留或交替投料等可检验机制，避免当作因果。','冻结系数在新连续批上按相同提前量测试并记录控制或工况，给出失败条件。')

    r=c.table(*src,'i y',rows[:60],note+'First 60 batches.')
    x=[v for i,v in r]
    pair=lambda k:[(x[j]+x[j+1])/2 for j in range(k,59,2)]
    loss=lambda a:max(0,45-a)
    allpairs=[(a+b)/2 for a,b in combinations(x,2)]
    c.add(dict(unpaired=fmean(map(loss,x)),paired=fmean(map(loss,pair(0))),offset=fmean(map(loss,pair(1))),
               random=fmean(map(loss,allpairs)),hidden=sum(min(a,b)<40 and a+b>=90 for a,b in zip(x[::2],x[1::2])),
               ratio=variance(pair(0))/variance(x)),
          '''with b as(select a.i j,z.i k,a.y x,z.y v,(a.y+z.y)/2. u from t a join t z on a.i<z.i),
          q as(select *,iif(k=j+1 and j%2=1,u,null) w from b)
          select (select avg(max(45-y,0)) from t),avg(max(45-w,0)),avg(iif(k=j+1 and j%2=0,max(45-u,0),null)),
          avg(max(45-u,0)),sum(w is not null and min(x,v)<40 and u>=45),
          (sum(w*w)-30*avg(w)*avg(w))/29./(select (sum(y*y)-60*avg(y)*avg(y))/59. from t) from q''',
          pre+'考察两批等量合计考核。每个考核值 v 的缺口为 max(45−v,0)。报单批平均缺口 unpaired、按(1,2),(3,4)…连续配对后以对内均值考核的平均缺口 paired、改为(2,3),(4,5)…只计完整对的 offset、所有不同批号的无序二元组合等权的平均缺口 random。报原配对中均值≥45却含 y<40 的对数 hidden，及原配对的30个对内均值的样本方差除以单批样本方差 ratio。仅当两种连续配对缺口均比 random 低且 hidden=0 才取消单批复核。解释顺序作用、掩盖风险与检验方案。',
          '结合两相位缺口和隐匿低值对数决定是否保留单批复核。','解释组合均值本身可减小散布，连续与任意配对的差别还可能受相邻相关影响。','指出平均达标可掩盖单批低值，评价指标不等同批次改善。','新批次中预设配对并保留单批盲检，对照随机配对，给出推翻决策的结果。')

    r=c.table(*src,'i y',rows[10:],note+'Indices 11–70.')
    x=[v for i,v in r]
    def statistic(a):
        return max((Fraction((60*sum(a[:k])-k*sum(a))**2,k*(60-k)),-k) for k in range(12,49))
    peak,n=statistic(x)
    d=[statistic(x[j:]+x[:j])[0] for j in range(60)]
    count=sum(v>=peak for v in d)
    c.add(dict(split=10-n,change=fmean(x[-n:])-fmean(x[:-n]),score=float(peak),atLeast=count,fraction=count/60),
          '''with recursive h(s) as(values(0) union all select s+1 from h where s<59),
          a as(select s,(i-11-s+60)%60+1 k,y from t,h),
          b as(select s,k,60*sum(y) over(partition by s order by k)-k*sum(y) over(partition by s) u from a),
          d as(select s,k,1.*u*u/(k*(60-k)) q,-1.*u/(k*(60-k)) v from b where k between 12 and 48),
          z as(select * from d where s=0 order by q desc,k limit 1),m as(select max(q) w from d group by s)
          select 10+k,v,q,sum(w>=q),avg(w>=q) from z,m''',
          pre+'按表中60批排序，对每个整数 k=12至48，记前 k 项和为 P，全段和为 S，算 (60P−kS)²/[k(60−k)]。报使其最大的 k 所对应前段末批原 i 即 split（并列取小）、后段均值减前段均值 change 和最大值 score。把序列循环左移0至59位，各自重新扫描 k，报最大值≥原 score 的位移数 atLeast 和占比 fraction（含零位移，按精确分数比较）。仅 fraction≤0.1 且 |change|≥5 才追查突变。说明为何重扫、循环参照局限与外部验证。',
          '按参照占比和变化幅度决定是否追查突变。','解释每次重扫保留择优搜索机会，固定切点比较易夸大证据。','指出循环首尾拼接、非平稳或非独立位移使此占比不能无条件视作显著性。','以独立批序列或同步工艺日志核验同向水平变化并说明反证。')


def power_rows():
    with ZipFile(RAW/'294.zip') as f, ZipFile(io.BytesIO(f.read('CCPP/Folds5x2_pp.xlsx'))) as book:
        labels=[u.text for u in ElementTree.fromstring(book.read('xl/sharedStrings.xml')).findall('.//{*}t')]
        sheet=ElementTree.fromstring(book.read('xl/worksheets/sheet1.xml'))
        rows=[[cell.find('{*}v').text for cell in row] for row in sheet.findall('.//{*}row')]
    require([labels[int(j)] for j in rows[0]]==['AT','V','AP','RH','PE'] and len(rows)==9569,'Power sheet')
    data=[]
    for row in rows[1:]:
        require(len(row)==5 and all(abs(float(x)-round(float(x),2))<1e-10 for x in row),'Power precision')
        data.append(tuple(round(float(x),2) for x in row))
    return data


def occupancy_rows():
    with ZipFile(RAW/'864.zip') as f:
        table=csv.reader(io.StringIO(f.read('Occupancy_Estimation.csv').decode('ascii')))
        header=next(table)
        require(len(header)==19 and header[14]=='S5_CO2' and header[-1]=='Room_Occupancy_Count','Sensor fields')
        origin=datetime(2017,12,22)
        out=[]
        for row in table:
            stamp=datetime.strptime(row[0]+row[1],'%Y/%m/%d%H:%M:%S')
            t=int((stamp-origin).total_seconds())
            out.append((t,*map(parse,row[2:])))
    require(len(out)==10129 and all(x[0]<y[0] for x,y in zip(out,out[1:])),'Sensor series')
    return out


def power(c):
    src='294',['CCPP/Folds5x2_pp.xlsx','xl/worksheets/sheet1.xml']
    rows=power_rows()
    note='One shuffled sheet only, rounded to source precision (0.01). '
    pre='联合循环电厂满负荷小时记录已打乱，保留重复行。T 为气温°C，P 为净功率MW，'
    r=c.table(*src,'T air RH P',[(x,z,w,y) for x,v,z,w,y in rows],
              note+'Ambient temperature, pressure and relative humidity with net power.')
    def parts(g):
        return [[y for t,a,w,y in g if (a>=1015)==b] for b in (False,True)]
    def delta(g):
        l,h=parts(g)
        return fmean(h)-fmean(l)
    strata=groups(r,lambda v:(int(v[0]//2),int(v[2]//10)))
    keep=[g for g in strata.values() if min(map(len,parts(g)))>=10]
    pool=[x for g in keep for x in g]
    c.add(dict(raw=delta(r),cells=len(keep),coverage=len(pool)/len(r),restricted=delta(pool),
               adjusted=sum(len(g)*delta(g) for g in keep)/len(pool),
               favorable=sum(delta(g)>0 for g in keep)),
          '''with u as(select rowid j,cast(T/2 as integer) k,cast(RH/10 as integer) q,air>=1015 z,P from t),
          s as(select k,q,avg(iif(z,P,null))-avg(iif(not z,P,null)) d,count(*) n from u group by k,q
          having sum(z)>=10 and sum(not z)>=10),a as(select avg(iif(z,P,null))-avg(iif(not z,P,null)) p from u),
          b as(select avg(iif(z,P,null))-avg(iif(not z,P,null)) p from u join s using(k,q))
          select a.p,count(*),sum(n)*1./(select count(*) from t),b.p,sum(d*n)/sum(n),sum(d>0) from s,a,b''',
          pre+'air 为气压mbar，RH 为相对湿度百分数。比较 air≥1015 与其余行，差值均为高压组减低压组平均 P。报全表差 raw。按 (floor(T/2),floor(RH/10)) 分格，只保留两组各≥10行的格，报格数 cells、保留行占比 coverage、保留行不分格重新比较的差 restricted、按保留格各自总行数加权的格内差均值 adjusted、格内差严格为正的格数 favorable。若 adjusted≥1 MW 且 coverage≥0.7 则引入气压修正候选。解释范围变化与格内比较的区别、机理及验证。',
          '按标准化差和覆盖率判断是否纳入候选。','区分 raw 到 restricted 的样本支持变化与 restricted 到 adjusted 的构成调整。','说明气压可通过进气密度影响质量流量，但格内温湿差或机组状态仍可能混杂。','独立时段匹配温湿及运行条件验证修正增益，说明何时移除该项。')

    r=c.table(*src,'T V P',[(x,v,y) for x,v,z,w,y in rows if 10<=x<30],note+'10≤AT<30 °C, vacuum and power.')
    naive=line_fit([(v,y) for x,v,y in r])[0]
    bins=groups(r,lambda v:int(v[0]))
    within=[]
    for g in bins.values():
        x,v,y=map(fmean,zip(*g))
        within.append((sum((b-v)*(d-y) for t,b,d in g),sum((b-v)**2 for t,b,d in g)))
    pooled=sum(p for p,q in within)/sum(q for p,q in within)
    loo=[sum(p for k,(p,q) in enumerate(within) if k!=j)/sum(q for k,(p,q) in enumerate(within) if k!=j)
         for j in range(len(within))]
    c.add(dict(simple=naive,within=pooled,equal=fmean(p/q for p,q in within),
               low=min(loo),high=max(loo),negative=sum(p<0 for p,q in within)),
          '''with a as(select cast(T as int) k,P,V,V-avg(V) over w x,P-avg(P) over w y from t
          window w as(partition by cast(T as int))),
          b as(select k,sum(x*y) d,sum(x*x) s from a group by k),
          q as(select *,sum(d) over() u,sum(s) over() z from b),
          j as(select (avg(V*P)-avg(V)*avg(P))/(avg(V*V)-avg(V)*avg(V)) f from t)
          select f,u/z,avg(d/s),min((u-d)/(z-s)),max((u-d)/(z-s)),sum(d<0) from q,j''',
          pre+'V 为排气真空读数cmHg。报 P 对 V 带截距普通最小二乘斜率 simple。按 floor(T) 分层，层内分别去掉 P 和 V 的层均值，合并残差做过原点回归得斜率 within。再报各层独立带截距斜率的等权均值 equal、每次整层删除一层后重算 within 的最小 low、最大 high，以及独立层斜率<0 的层数 negative。斜率单位 MW/cmHg。仅 high<−0.1 且≥16层斜率负才将 V 列为稳定负向信号。解释权重、稳定性及为何不能由此直接调机，给出验证设计。',
          '根据删层上界及负向层数判断。','说明共同斜率给层内 V 离差平方和大的层更高权重，与层等权不同。','指出真空读数与冷端工况、温度或负荷共变，观测斜率不能直接解释为调节收益。','固定或匹配运行状态并核验仪表定义，在独立条件下测试负斜率，提出反证。')

    r=c.table(*src,'T air P',[(x,z,y) for x,v,z,w,y in rows],note+'Temperature, ambient pressure and power.')
    fits=[]
    for feature in (lambda x,z:x,lambda x,z:z/(273.15+x)):
        b,a=line_fit([(feature(x,z),y) for x,z,y in r if 10<=x<25])
        err=[y-a-b*feature(x,z) for x,z,y in r if x>=25]
        fits.append((b,fmean(map(abs,err)),fmean(err),nearest(list(map(abs,err)),.95)))
    u,v=fits
    c.add(dict(tempSlope=u[0],indexSlope=v[0],tempMae=u[1],indexMae=v[1],tempBias=u[2],indexBias=v[2],
               indexTail=v[3]),
          '''with h(k) as(values(0),(1)),a as(select k,T,P,iif(k=0,T,air/(273.15+T)) x from t,h where T>=10),
          b as(select k,avg(x) m,avg(P) n,(avg(x*P)-avg(x)*avg(P))/(avg(x*x)-avg(x)*avg(x)) s
          from a where T<25 group by k),e as(select k,s,P-n-(x-m)*s d from a join b using(k) where T>=25),
          f as(select *,row_number() over(partition by k order by abs(d)) j,count(*) over(partition by k) z from e),
          g as(select k,s,avg(abs(d)) v,avg(d) w,min(iif(j*100>=95*z,abs(d),null)) m from f group by k)
          select a.s,b.s,a.v,b.v,a.w,b.w,b.m from g a,g b where a.k=0 and b.k=1''',
          pre+'air 为气压mbar。只取10≤T<25 训练两个带截距普通最小二乘模型，分别仅用 T 或密度代理 I=air/(273.15+T) 预测 P。报各自斜率 tempSlope（MW/°C）、indexSlope（MW·K/mbar）。冻结后只在 T≥25 评估，报两法均绝对误差 tempMae、indexMae 和实测减预测均偏 tempBias、indexBias，另报代理模型绝对误差的升序第⌈0.95n⌉项 indexTail，误差用MW。代理仅在均绝对误差更小且 |indexBias|≤3 时替换。解释物理依据、外推局限和验证。',
          '结合两种模型的误差及代理均偏门槛决定替换。','说明绝对温度下压力温度比近似理想气体密度，可能关联进气量。','说明湿度、真空或高温工况响应非线性会限制代理和线性外推。','冻结两模型，在独立高温工况按湿度等分层对比并给拒用条件。')

    r=c.table(*src,'idx T centi',[(i,x,round(100*y)) for i,(x,v,z,w,y) in enumerate(rows,1)],
              note+'First-sheet row order, temperature and power in hundredths of MW.')
    bands=groups(r,lambda v:min(int(v[1]//10),3))
    forecasts={k:nearest([y for i,x,y in g if i<=6000],.20) for k,g in bands.items()}
    base=nearest([y for i,x,y in r if i<=6000],.20)
    pairs=[(forecasts[k],y) for k,g in bands.items() for i,x,y in g if i>6000]
    loss=lambda a,b:max(b-a,0)+4*max(a-b,0)
    flat=fmean(loss(base,y)/100 for q,y in pairs)
    model=fmean(loss(q,y)/100 for q,y in pairs)
    c.add(dict(fixed=base/100,cool=forecasts[0]/100,hot=forecasts[3]/100,
               flat=flat,banded=model,shortfall=sum(q>y for q,y in pairs)/len(pairs),gain=1-model/flat),
          '''with d as(select idx,centi y,min(3,cast(T/10 as int)) k from t),
          a as(select * from d where idx<=6000 union all select idx,y,-1 from d where idx<=6000),
          b as(select *,row_number() over(partition by k order by y) j,count(*) over(partition by k) n from a),
          f as(select k,min(y) q from b where j*5>=n group by k),
          e as(select d.k,y,f.q,u.q w from d join f using(k),f u where idx>6000 and u.k=-1),
          z as(select w,max(iif(k=0,q,null)) c,max(iif(k=3,q,null)) h,
          avg(max(y-w,4*(w-y))) a,avg(max(y-q,4*(q-y))) b,avg(y<q) r from e)
          select w/100.,c/100.,h/100.,a/100,b/100,r,1-b/a from z''',
          '联合循环电厂满负荷小时行，idx 是打乱后的序号，重复照计。T 为气温°C，centi 为实测净功率×100（还原为MW）。只用 idx≤6000 训练，取升序第⌈0.2n⌉项为承诺功率。基准全局取值 fixed，分档方案按 T<10、[10,20)、[20,30)、≥30 分别取值，报首档 cool 和末档 hot（均用MW）。仅在 idx>6000 测试，实测低于承诺时损失是差额绝对值的4倍，否则为差额绝对值，均按MW计。报两方案逐行损失均值 flat、banded，分档方案严格短缺行占比 shortfall、损失相对降幅 gain。降幅≥30%且短缺率≤0.23 才试用。解释分位数选择和乱序验证局限并设计复核。',
          '据损失降幅与严格短缺率判断。','解释高估代价是低估的四倍，故目标靠近下侧约五分位而非均值。','指出乱序或重复记录不能模拟真实向前预测，已知实测温度也可能乐观。','按时间或工况分组隔离测试，使用届时可得的温度预报，说明停用条件。')

    r=c.table(*src,'idx T V air RH P',[(i,*v) for i,v in enumerate(rows,1)],
              note+'One-based shuffled index, full operating signature and power.')
    clusters=groups(r,lambda v:v[1:])
    common=[g for g in clusters.values() if g[0][0]<=5000<g[-1][0]]
    leaked=[v for g in common for v in g if v[0]>5000]
    test=[v[-1] for v in r if v[0]>5000]
    mean=fmean(v[-1] for v in leaked)
    clean=[v[-1] for g in clusters.values() if g[0][0]>5000 for v in g]
    c.add(dict(distinct=len(clusters),repeated=sum(len(g)>1 for g in clusters.values()),shared=len(common),
               exposed=len(leaked),leakRate=len(leaked)/len(test),overlapMean=mean,shift=fmean(clean)-fmean(test)),
          '''with q as(select *,min(idx) over w l,max(idx) over w h,count(*) over w n from t window w as(partition by T,V,air,RH,P))
          select sum(idx=l),sum(idx=l and n>1),sum(idx=l and l<=5000 and h>5000),
          sum(idx>5000 and l<=5000),sum(idx>5000 and l<=5000)*1./sum(idx>5000),
          avg(iif(idx>5000 and l<=5000,P,null)),avg(iif(l>5000,P,null))-avg(iif(idx>5000,P,null)) from q''',
          pre+'V 为排气真空cmHg，air 为气压mbar，RH 为相对湿度百分数，idx 为乱序号。按 T、V、air、RH、P 五列值完全相同定义重复签名。idx≤5000 为训练，其余为测试。报全表不同签名数 distinct、出现至少两次的签名数 repeated、跨两侧签名数 shared、属于跨侧签名的测试行数 exposed、占原测试行比例 leakRate、这些行的平均 P 即 overlapMean。删除这些行后报测试 P 行均值减原测试均值 shift。若 shared>0 就重做防重叠划分。说明重合是否证明同一小时、用 P 分组的局限及验证方式。',
          '按跨侧签名判定是否重新划分。','有限精度可能使不同小时相同，缺时间标识不能确证同一观测。','指出签名含响应，只能事后查重，或可能漏掉输入相同而响应不同的记录。','提出按可追溯原始时段或仅输入分组隔离，重测泛化差异并提出否定原评估可靠性的结果。')


def sensors(c):
    src='864',['Occupancy_Estimation.csv']
    rows=occupancy_rows()
    note='Time in seconds since 2017-12-22 00:00:00 on the recorded clock. '
    pre='无暖通运行的房间记录，t 从2017年12月22日零时起按秒计，n 为人工记录人数。'
    r=c.table(*src,'t leftPir rightPir n',[(v[0],*v[15:18]) for v in rows],
              note+'Binary PIR sensors S6, S7 and manual count.')
    def policy(g,h):
        last=None
        fp=fn=pos=neg=0
        for j,(t,x,y,n) in enumerate(g):
            if j and t-g[j-1][0]>90:
                last=None
            if x or y:
                last=t
            on=last is not None and t-last<=h
            dt=g[j+1][0]-t if j+1<len(g) else 0
            if dt>90:
                continue
            if n:
                pos+=dt
                if not on:
                    fn+=dt
            else:
                neg+=dt
                if on:
                    fp+=dt
        return 5*fn+fp,fn,fp,fn/pos,fp/neg
    a=[v for v in r if v[0]<864000]
    b=[v for v in r if v[0]>=864000]
    cost,h=min((policy(a,h)[0],h) for h in (0,60,180,300))
    val,fn,fp,miss,false=policy(b,h)
    c.add(dict(hold=h,training=cost,missed=fn,wasted=fp,missRate=miss,falseRate=false,
               gain=1-val/policy(b,0)[0]),
          '''with h(j) as(values(0),(60),(180),(300)),a as(select t,leftPir or rightPir y,n,t>=864000 g,
          lag(t) over w l,lead(t) over w u from t window w as(partition by t>=864000 order by t)),
          b as(select *,sum(iif(l is null or t-l>90,1,0)) over(order by t) k from a),
          d as(select *,t-max(iif(y,t,null)) over(partition by k order by t) v from b),
          e as(select g,j,sum(iif(n>0 and coalesce(v>j,1),u-t,0)) m,sum(iif(n=0 and v<=j,u-t,0)) z,
          sum((n>0)*(u-t)) p,sum((n=0)*(u-t)) q from d,h where u-t<=90 group by g,j),
          f as(select j,5*m+z c from e where g=0 order by c,j limit 1)
          select j,c,m,z,1.*m/p,1.*z/q,1-(5*m+z)*1./(select 5*m+z from e where j=0 and g=1)
          from f join e using(j) where g=1''',
          pre+'两路 Pir 红外运动信号任一为1即触发。t<864000 和其余为训练、测试两段，各自从关闭开始，相邻间隔>90秒则清除最近触发记录并复位为关闭。每行先处理当前触发，再判断距最近触发≤h 秒则开灯，否则关闭。灯态和人数均视为维持到本段下一行，末行或到下一行间隔>90秒时本行不计时。候选 h=0,60,180,300。以5倍有人关灯秒数加空房亮灯秒数为代价，报使代价最小的延时秒数 hold（同分取短）及训练总代价 training。锁定后报测试有人关灯秒数 missed、空房亮灯秒数 wasted、两者分别除测试有效有人及空房秒数 missRate、falseRate、测试代价相对 h=0 的降幅 gain。若 missRate≤0.1 且 gain>0 才试用。解释延时取舍、间断偏差与验证。',
          '按测试漏照时长比例和代价降幅判断。','说明延时可弥补静止时运动漏检，也会在人离开后延长耗电。','说明缺测期无法确定真实占用或灯态，剔除与复位可能影响时长比例。','在独立连续场次固定延时，配合人工真值或功耗记录检验并给出否决条件。')

    r=c.table(*src,'t ppm n',[(v[0],v[13],v[-1]) for v in rows],note+'CO2 and occupancy.')
    transitions=[]
    for j,(t,x,n) in enumerate(r):
        if not j or n or not r[j-1][2] or t-r[j-1][0]>300:
            continue
        k=j+1
        while k<len(r) and not r[k][2] and r[k][0]-r[k-1][0]<=90 and r[k][0]-t<=660:
            if r[k][0]-t>=600:
                dt=r[k][0]-t
                y=r[k][1]
                transitions.append((x,y,dt))
                break
            k+=1
    rates=[3600*log((x-340)/(y-340))/dt for x,y,dt in transitions if min(x,y)>340]
    c.add(dict(pairs=len(transitions),drop=fmean(x-y for x,y,dt in transitions),retained=sum(y>=600 for x,y,dt in transitions),
               minimum=min(rates),middle=median(rates),maximum=max(rates)),
          '''with a as(select t,ppm,n,lag(n) over w m,t-lag(t) over w d from t window w as(order by t)),
          b as(select *,sum(iif(n>0 or d>90,1,0)) over(order by t) k from a),
          f as(select u.t j,v.t-u.t dt,u.ppm x,v.ppm y,row_number() over(partition by u.t order by v.t) s
          from b u join b v using(k) where u.n=0 and u.m>0 and u.d<=300 and v.n=0 and v.t-u.t between 600 and 660),
          e as(select *,3600*ln((x-340.)/(y-340.))/dt h from f where s=1 and min(x,y)>340),
          q as(select h,row_number() over(order by h) j,count(*) over() z from e)
          select count(*),avg(x-y),sum(y>=600),(select min(h) from q),
          (select avg(h) from q where j in((z+1)/2,(z+2)/2)),(select max(h) from q) from f where s=1''',
          pre+'ppm 为CO₂读数。若前一行有人、当前空房且间隔≤300秒，把当前行作为起点。其后须始终空房且从起点起相邻间隔均≤90秒，取距起点600至660秒内首行作终点，无合格终点则弃。报有效对数 pairs、起点减终点的平均浓度差 drop（ppm）、终点≥600 ppm 的对数 retained。设背景340 ppm，对两端均>340的对按 k=3600 ln[(起点−340)/(终点−340)]/实际秒差 求表观衰减常数（每小时），报最小 minimum、中位 middle、最大 maximum。若 retained>0 则否决“≥600 ppm 即有人”的单传感器照明逻辑。解释物理滞后、模型假设与验证。',
          '依据十分钟左右确认空房仍超阈的证据判断。','解释离开后残余气体因混合或换气有限而滞留。','说明固定背景、充分混合、无新源等假设限制，表观衰减不一定等于真实换气率。','独立空房衰减试验，记录背景或多点浓度和实际出入，并说明何种结果反证。')

    r=c.table(*src,'t A B C D n',[(v[0],*v[5:9],v[-1]) for v in rows],
              note+'Lux readings S1–S4 and count.')
    def evaluate(g,k,h):
        fn=sum(v[k]<h and v[-1]>0 for v in g)
        fp=sum(v[k]>=h and v[-1]==0 for v in g)
        pos=sum(v[-1]>0 for v in g)
        return (fn/pos+fp/(len(g)-pos))/2,fn,fp,pos
    first,second,test=[[v for v in r if v[0]//86400==day] for day in (0,1,19)]
    options=[]
    for k in range(1,5):
        for h in range(10,151,10):
            a,b=(evaluate(g,k,h)[0] for g in (first,second))
            options.append((max(a,b),k,h))
    loss,k,h=min(options)
    bal,fn,fp,pos=evaluate(test,k,h)
    c.add(dict(sensor=k,threshold=h,training=loss,test=bal,missed=fn,falseCalls=fp,
               sensitivity=1-fn/pos),
          '''with recursive l(h) as(values(10) union all select h+10 from l where h<150),
          v as(select t,n,1 k,A z from t union all select t,n,2,B from t union all select t,n,3,C from t
          union all select t,n,4,D from t),a as(select t/86400 d,k,h,sum(z<h and n>0) f,sum(z>=h and n=0) b,
          sum(n>0) p,sum(n=0) q from v,l where t/86400 in(0,1,19) group by d,k,h),
          x as(select *,0.5*(1.*f/p+1.*b/q) e from a),
          s as(select k,h,max(e) w from x where d in(0,1) group by k,h order by w,k,h limit 1)
          select k,h,w,e,f,b,1-1.*f/p from x join s using(k,h) where d=19''',
          pre+'A至D 为四路照度（lux），编码1至4。仅用 day=floor(t/86400) 为0和1的两日选型，仅在 day=19 测试，其他日不用。单一通道照度≥阈值预测有人，候选阈值10到150每10一档。每天按行算平衡错误率，等于有人行中漏判比例与空房行中误报比例的算术平均。选训练两日较大错误率最小的组合，同分依次取通道编号小、阈值小。报 sensor、threshold、该较大错误率 training 和锁定组合测试日平衡错误率 test、漏判行数 missed、误报行数 falseCalls、有人召回率 sensitivity。若 test≤0.05 且 sensitivity≥0.95 才跨日试用。解释损失选择、照明混杂与外部验证。',
          '按测试平衡错误和召回双条件判断。','指出平衡错误避免多数空房行掩盖漏判，最大日错误保护较差日期。','说明灯控状态、日照或传感器位置可形成占用代理而非稳定直接测量。','独立改变照明与占用或跨房间分层验证，给出失效条件。')

    r=c.table(*src,'t A B C D n',[(v[0],*(round(z*100) for z in v[1:5]),v[-1]) for v in rows],
              note+'Temperatures S1–S4 in centi-degrees Celsius and count.')
    residuals=[(t,b-median([a,d,e]),n) for t,a,b,d,e,n in r]
    offset=median(v for t,v,n in residuals if n==0 and t<864000)
    check=[(t,v-offset,n) for t,v,n in residuals if t>=864000]
    busy=[v for t,v,n in check if n>0]
    idle=[v for t,v,n in check if n==0]
    runs=[]
    previous=None
    for t,v,n in check:
        if v>=50:
            if previous is None or t-previous>90:
                runs.append(0)
            runs[-1]+=1
            previous=t
        else:
            previous=None
    c.add(dict(offset=offset/100,busy=fmean(busy)/100,idle=fmean(idle)/100,shift=(fmean(busy)-fmean(idle))/100,
               count=sum(runs),runs=len(runs),longest=max(runs,default=0)),
          '''with x as(select t,n,B-(A+C+D-min(A,C,D)-max(A,C,D)) r from t),
          a as(select r,row_number() over(order by r) k,count(*) over() z from x where t<864000 and n=0),
          h as(select avg(r) u from a where k in((z+1)/2,(z+2)/2)),
          v as(select t,n,r-u d from x,h where t>=864000),b as(select *,t-lag(t) over(order by t) dt from v),
          q as(select *,sum(iif(dt>90 or d<50,1,0)) over(order by t) j from b),
          w as(select count(*) s from q where d>=50 group by j),
          f as(select avg(iif(n>0,d,null)) l,avg(iif(n=0,d,null)) r from v)
          select u/100.,l/100.,r/100.,(l-r)/100.,coalesce(sum(s),0),count(s),coalesce(max(s),0) from h cross join f left join w on 1''',
          pre+'四路温度 A至D 为°C×100。逐行计算 B 减另外三路中位数。仅在 t<864000 且空房的行取该差的中位数作固定偏置 offset（偶数取中央两数平均）。在 t≥864000 的行上从差中扣除偏置，报有人、空房的校正差均值 busy、idle 和 busy−idle 的 shift，以上均还原为°C。测试期校正差≥0.5°C 记异常，须行相邻且间隔≤90秒才连段。报异常行数 count、异常段数 runs、最长段行数 longest（无则0）。若 longest≥5 且 |shift|≥0.25°C 则安排换位排查。解释中位参照、局部热源和仪表偏差的区别，给能区分两者的试验。',
          '按连续异常与状态差门槛决定是否换位排查。','解释排除 B 避免自参照，其他三路中位对单个极端值较稳健但无绝对真值。','指出占用相关局部热源或位置温差可模拟传感器漂移。','交换位置或同址比对并控制占用，说明异常随设备或随位置各支持何种解释。')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline',action='store_true',help='Use only the pinned local cache.')
    args=parser.parse_args()
    RAW.mkdir(parents=True,exist_ok=True)
    corpus=Corpus({key:prepare(key,args.offline) for key in SOURCES})
    for build in (springs,tread,copper,light,ratios,thermal,yields,power,sensors):
        build(corpus)
    corpus.finish()


if __name__=='__main__':
    main()
