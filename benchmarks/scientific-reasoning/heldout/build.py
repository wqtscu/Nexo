"""Create and verify the publicly reproducible scientific holdout."""
import argparse
import csv
import json
import math
from pathlib import Path

from reference import bounds, contrast, joint, paired, screen, transfer, verify
from sources import ROOT, LOCK, archive, load, sha

COUNTS = {182:103,198:1941,291:1503,464:21197,551:36733,851:35040,275:17379,186:6497,849:52416,501:210240}


def task(kind, args, context, discussion, first, second, third):
    if kind is contrast:
        y,g,v,levels = args
        fields = [y,g,*levels]
        q = (f'以 {g}≥{v} 组减去其余组，计算 {y} 总体均值差 raw。按 {" 和 ".join(levels)} 的取值组合分层，'
             '给出两组都有的层数 common、只有一组的层数 absent、共同层内均值差的等权平均 balanced，'
             '以及共同层中差值严格为负和严格为正的层数 negative、positive。')
    elif kind is transfer:
        x,y,s,v = args
        fields = [x,y,s]
        q = (f'只用 {s}<{v} 行拟合以 {x} 预测 {y} 的带截距一元普通最小二乘直线。'
             f'冻结参数，在 {s}≥{v} 的全部行检验。给出验证行数 n、训练斜率 slope、验证 RMSE rmse、'
             f'恒预测训练响应均值的验证 RMSE baseline、直线验证平均偏差 bias（预测减实测）'
             f'及验证中 {x} 严格越过训练最小到最大闭区间的行数 outside。按行等权。')
    elif kind is screen:
        x,v,y,t = args
        fields = [x,y]
        q = (f'把 {x}≥{v} 作为筛查阳性，把 {y}≥{t} 定为目标事件。'
             '求真阳性数 tp、误报数 fp、漏报数 fn、阳性预测值 precision 和召回率 recall（比例均用 0 至 1）。')
    elif kind is paired:
        y,u,p,c,a,b = args
        fields = [u,p,c,y]
        q = (f'按 {u} 和 {p} 同时相同配对，计算 {c}={b} 减 {c}={a} 的 {y} 差。'
             '空白缺测，不填补。求完整配对数 pairs、两条件恰有一侧可用的键数 single、完整对平均差 delta、'
             f'先在各 {u} 内求配对平均差再对有完整对的 {u} 等权平均的 balanced，及差值不大于零的完整对数 nonPositive。')
    elif kind is joint:
        y,t,u,s,k = args
        fields = [u,'day',s,y]
        q = (f'空白缺测。求有效 {y} 记录数 valid、其中 {y}≥{t} 的记录数 hits。'
             f'按 day 与 {s} 组合识别场次，求至少一处达标的场次数 slots、至少 {k} 个不同 {u} 同场达标的场次数 joint、'
             '以及出现后一种场次的不同日期数 days。')
    elif kind is bounds:
        y,t = args
        fields = ['station','day','hour',y]
        q = (f'空白缺测，以 {y}≥{t} 为事件。求缺测行数 missing、有效行事件占比 observed、'
             '若缺测行均未发生或均发生事件时整表事件比例的下界 low 和上界 high。比例用 0 至 1。')
    return kind,args,fields,context+q+discussion,[first,second,third]


def grid(uid):
    if uid == 182:
        yield task(contrast,('strength','water',190,['binder','admix']),
            '混凝土配比试验中，water 是单位用水量，strength 是28天抗压强度。binder 按水泥、矿渣和粉煤灰总量以400和500为切点分箱，admix 表示减水剂用量是否至少为8。分箱含下界。',
            '评估多加水是否在各配方层都降低强度，说明用水量与水胶比的区别，设计验证。',
            '按正负层数判断是否普遍降低，指出单侧层不能比较。','说明水胶比还取决于胶凝材料总量，粗分箱不能完全匹配。',
            '提出固定胶凝体系与养护、改变加水量并复测强度的对照。')
        yield task(screen,('flow',60,'slump',20),
            '实验室想仅用扩展度 flow 代替坍落度 slump，二者单位都是厘米。',
            '若任何漏检均不能接受，能否直接替代？解释误报的代价和如何验证新门槛。',
            '以漏检数或召回率判断零漏检要求。','说明误报会让实际未达到坍落度门槛的样品通过。',
            '建议独立配方或批次复测两种指标，并在独立数据验证门槛。')
        yield task(transfer,('cement','strength','slag',1),
            '希望将近乎无矿渣配方的水泥用量 cement 与28天强度 strength 标定移用于含矿渣配方，slag 为矿渣量。',
            '评价跨配方误差和偏向，区分水泥用量覆盖与配方覆盖，提出改进。',
            '比较两项 RMSE 并按偏差符号说明高估或低估。','指出水泥用量重叠无法保证矿渣替代比例相同。',
            '建议在不同替代比例下独立制样检验或分层重标定。')
    if uid == 198:
        yield task(contrast,('scratch','grade',1,['thickness','edgeBand']),
            '钢板缺陷库只收录有缺陷的图像。grade 为1指A400、0指A300，scratch 是 K_Scatch 类标签的0/1指示。edgeBand 是边缘指数以0.2为界的分组，thickness 是钢板厚度。',
            '说明缺陷构成与生产发生率的区别，评估分层支持，并说明还缺什么分母。',
            '依据共同层和单侧层说明比较能否覆盖所有组合。','解释均值差是已检出缺陷中该类型占比差。',
            '指出要估计生产风险需按钢种计入无缺陷板材数量或受检面积。')
        yield task(screen,('area',1000,'scratch',1),
            '复检工位计划用缺陷像素面积 area 筛出 K_Scatch 类划痕，scratch=1 即该类。',
            '复检能力仅覆盖本表20%的图像，本表共1941张。判断工作量是否允许并评价漏检，提出验证时的分组原则。',
            '用 tp 加 fp 与总量的20%比较。','依据 fn 或 recall 说明仍会漏掉多少目标。',
            '建议按原卷或生产批次留出，以免相近缺陷跨集合。')
        yield task(transfer,('brightness','edge','grade',1),
            '对缺陷图像，用亮度指数 brightness 估算边缘指数 edge。grade=0 为A300，1为A400。',
            '能否支持跨钢种定位？分析亮度标定混杂并给出工位复核方案。',
            '按基线改进与偏差给出有条件的迁移判断。','指出光照或相机标定可能随钢种或工位改变。',
            '建议在相同标定的不同钢种、独立卷材上对照验证。')
    if uid == 291:
        yield task(paired,('db','geometry','speed','hz',1000,2000),
            '翼型风洞测试中 geometry 为弦长和迎角组合，speed 为来流速度。db 是各频带的标度声压级，hz 为频率。',
            '频率翻倍是否总增加声压级？解释两种平均的对象，以及为何不能把 dB 算术平均直接称为声能平均。',
            '结合非正配对数判断逐对断言。','说明按几何等权避免测得速度更多的构型获得更大权重。',
            '指出分贝为对数尺度，平均能量需要先转线性尺度。')
        yield task(contrast,('db','angle',5,['speed','chord','band']),
            '风洞组考察迎角 angle 对声压级 db 的影响。speed 为风速，chord 为弦长，band 按频率在1000与4000 Hz处分箱。',
            '能否将高迎角与噪声的关系推广到所有构型和频段？如何排除同一次扫频的重复性影响？',
            '根据正负层和单侧层判断外推边界。','同一风洞设置下不同频点可能相关。',
            '提出按完整扫频或独立试验批次分组复验。')
        yield task(transfer,('displacement','db','speed',70),
            '用吸力面位移厚度 displacement 解释声压级 db，尝试从低速工况迁移到高速风洞。speed 单位为米每秒。',
            '判别高速迁移与厚度外推是否等价，评价误差并提出构型层面的验证。',
            '比较验证 RMSE 与基线。','结合 outside 区分厚度越界和工况改变。',
            '建议固定速度分层后留出整种翼型构型或独立风洞测试。')
    if uid == 464:
        yield task(contrast,('tc','valence',3,['elements','span']),
            '超导样本中 valence 为组成加权平均价态，tc 为临界温度。elements 是元素数，span 为原子半径极差以100和200分箱。',
            '检验高价态关联方向是否一致，解释改变价态与改变材料族的区别，提出后续检验。',
            '依据层内正负数及总体方向判断异质性。','说明同元素数和粗半径跨度不能排除材料族或结构差异。',
            '建议同结构系列内控制组成或制备条件比较。')
        yield task(screen,('thermal',100,'tc',77),
            '材料初筛用组成元素热导率的算术均值 thermal 选取临界温度 tc 至少77的样本。',
            '若只测入选者会漏掉多大比例目标？说明代理特征含义和如何验证未入选者。',
            '用1减召回率或 fn 与目标总数报告漏检比例。','区分元素热导率均值与化合物实测热导率。',
            '建议盲测或随机抽取未入选者测临界温度。')
        yield task(transfer,('radius','tc','elements',5),
            '材料筛选团队希望用组成原子半径极差 radius 预测临界温度 tc，从少元素体系迁移到元素数 elements 较多的体系。',
            '结合误差和偏差判断能否直接筛选，提出比随机行切分更可信的验证。',
            '比较 RMSE 且解释预测偏差方向。','说明元素数迁移和半径特征范围不同。',
            '提出按化学族、结构原型或母体化合物分组留出。')
    if uid == 551:
        yield task(contrast,('nox','humidity',75,['year','powerBand']),
            '燃机排放记录中 humidity 为相对湿度，nox 为氮氧化物读数。powerBand 以发电输出120和150分箱，year 为年份。',
            '评估高湿是否在各年度负荷层都伴随较低排放，解释季节性与机组状态，给出验证设计。',
            '用实际层内方向判断一致性。','说明湿度可能与季节或进气温度共同变化。',
            '建议同期相似机组负荷和进气温度下比较或受控试验。')
        yield task(transfer,('inlet','co','year',2015),
            '燃机排放软件利用涡轮入口温度 inlet 估算一氧化碳 co，year 是年份。',
            '判断最后一年能否稳定受益，说明为何总体误差不能保证捕获异常排放，设计尾部评价。',
            '按基线及偏差判读，指出单年验证有限。','说明总体均方误差可能遮蔽少数高排放时段。',
            '提出在预先定义的高排放区间计算漏检或分位误差。')
        yield task(screen,('filterdrop',5,'co',5),
            '将空气过滤器压降 filterdrop 作为高一氧化碳排放 co 报警的候选。门槛仅用于本次研究。',
            '哪个数量反映无效告警，哪个反映漏检？能否据此认定更换过滤器有效？如何验证？',
            '区分并以 fp 和 fn 说明两类代价。','不把报警的预测关系当成更换过滤器的因果效果。',
            '提出按负荷匹配、记录更换时间的前后对照或有对照组试验。')
    if uid == 851:
        yield task(paired,('reactive','month','day','slot',900,1800),
            '钢厂每十五分钟记录滞后无功电量 reactive。day 为日期，month 为月号，slot 为原表HHMM整数字段。',
            '判断傍晚是否稳定高于早上，说明月份覆盖与生产班次如何影响解释，提出补测。',
            '结合平均差和非正次数判断稳定性。','对比单日权重和各月权重，解释不同月天数影响。',
            '提出同步采集设备投运、负荷或补偿装置状态做匹配。')
        yield task(contrast,('kwh','factor',90,['load','month']),
            '钢厂月度节能审计中 factor 是滞后功率因数百分值，kwh 为每十五分钟有功电量。load 是源表负荷类别。',
            '能否由功率因数高低推荐补偿装置来降低有功电量？分析分层结论并设计检验。',
            '结合共同支持和方向讨论异质性。','指出有功耗电与无功补偿不同且共同受设备负荷影响。',
            '提出相同产线和产量下切换补偿并分测有功无功。')
        yield task(transfer,('reactive','kwh','month',10),
            '钢厂拟以同一十五分钟滞后无功电量 reactive 补估缺失的有功电量 kwh。month 为月号。',
            '评价第四季度留出结果能否代表实际掉表时的插补，说明可用性和另一个检验。',
            '比较误差与常数基线并说明偏差。','说明仪表故障可能让两个读数同时不可用或缺测非随机。',
            '建议模拟连续掉表或按故障模式遮蔽真实片段再验证。')
    if uid == 275:
        yield task(contrast,('trips','work',1,['hour','year']),
            '共享单车每小时总租借量 trips，work=1 是工作日、0 是其余日期，hour 是时点，year 是年份。',
            '是否所有时点都应向工作日增加同等运力？说明需求结构以及还需哪类空间数据。',
            '用正负层数判断各时点和年份的一致性。','指出通勤与休闲出行可能在不同时点集中。',
            '指出全网租量不能定位缺车，应补站点库存、起终点或未满足需求。')
        yield task(paired,('casual','month','day','hour',8,17),
            '共享单车网关注非注册用户小时租量 casual。month 为年月，day 为完整日期。',
            '评估晚高峰是否总强于早高峰，讨论缺小时与真正零需求的区别，提出复核。',
            '按非正数和平均差判断逐日断言。','区分无记录与零租量，不擅自将单侧日期补零。',
            '建议查营业、系统停机或满桩记录再按可用性复核。')
        yield task(transfer,('members','trips','year',2012),
            '共享单车运营者计划提前一天排班。小时总租量 trips 等于同期会员租量 members 加非会员租量，year 是年份。',
            '判断误差改善能否支持提前排班。解释目标构成造成的泄漏风险并设计无泄漏检验。',
            '依据两项误差给出同小时估计比较。','指出会员量是总量的一部分，排班时未知实际未来会员量。',
            '建议以发布日前历史输入预测次日，滚动按时间留出。')
    if uid == 186:
        yield task(contrast,('score','sugar',5,['white','alcoholBand']),
            '葡萄酒感官评分 score 是顺序分值。sugar 是残糖，white 为白葡萄酒指示，alcoholBand 以酒精度10和12分箱。',
            '残糖较高是否对应一致偏好？说明均分处理的假设，并提出一种顺序尺度复核。',
            '结合正负层判断是否同向。','说明均分隐含相邻分级间距可比。',
            '提出比较达到预设等级的比例、秩方法或有序回归。')
        yield task(screen,('alcohol',12,'score',7),
            '酒厂用酒精度 alcohol 筛选高感官评分 score 的候选。',
            '若试饮入选者中至少一半要达标，这个方案是否满足？解释为何跨产区会变化，如何外部验证？',
            '正确用 precision 与0.5比较而非召回率。','说明达标率或样本构成变化会改变阳性预测值。',
            '提出独立产区盲评，样本含未入选者以核查漏检。')
        yield task(transfer,('density','alcohol','white',1),
            '用密度 density 快速估算酒精度 alcohol，white=0 表示红酒、1 表示白酒。',
            '评价跨酒种校准与偏差，解释残糖的作用并设计追加标定。',
            '比较误差并按偏差符号说明校准方向。','指出残糖也影响密度，酒种构成可能改变换算关系。',
            '建议按残糖分层，以独立酒样实测酒精度核验。')
    if uid == 849:
        yield task(joint,('power',25000,'zone','slot',2),
            '三个供电区每十分钟同时计量功率 power，zone 是区域，slot 表示HHMM。',
            '同步峰能否当作独立冲击？如何估计同步峰出现频率的不确定性并检验其局限？',
            '比较同步场次与涉及日期，区分记录、时点和独立事件。','建议按日或多日整块联合重抽三个区。',
            '说明块长或季节性影响，并提出敏感性分析。')
        yield task(paired,('power','zone','day','slot',300,2100),
            '负荷调度比较各供电区 zone 凌晨与晚间的瞬时功率 power，slot 是HHMM。',
            '比较区域等权和配对等权，评估夜间差能否直接换算为全天节电量，说明还需怎样计算。',
            '按实际差值及覆盖说明两种加权有何不同。','说明功率差不等于电量或削峰后的净节电。',
            '建议对全天功率按时间积分，比较可比日期并检查转移时段。')
        yield task(transfer,('temp','z3','month',9),
            '用环境温度 temp 估算第三供电区十分钟功率 z3，month 是月份。',
            '判断夏季后的标定可靠性，说明温度范围内仍可能漂移的原因，并提出残差检验。',
            '依据 RMSE 和偏差判断后段表现。','指出相近温度时日照、作息或时段组成仍可能变化。',
            '提出按时点或月份分层比较残差，或滚动回测。')
    if uid == 501:
        yield task(joint,('ozone',160,'station','hour',6),
            '12站逐小时臭氧 ozone 记录中，网络研究区域性同步升高。',
            '评估同步场次能否作为独立污染过程的次数，指出缺测影响，并说明如何定义连续过程。',
            '比较场次与天数，说明相邻小时可能是同一过程。','说明缺测使达标站数被低估的风险。',
            '提出按连续时间或允许的中断间隔合并过程并做敏感性检验。')
        yield task(paired,('temp','station','day','hour',5,15),
            '比较监测网凌晨和下午的温度 temp。station 是站点，day 为本地自然日。',
            '能否把这个温差当成逐日日较差？结合覆盖情况说明缺口，并给出正确复核方法。',
            '结合非正次数或均差说明两个固定小时的比较。','指出固定时点一般不保证取得当日最高和最低温。',
            '建议每站日检查小时完整性后计算最高减最低并配对比较。')
        yield task(bounds,('no2',100),
            '站点小时网格的二氧化氮 no2 达标事件只按题设研究门槛界定。',
            '判断仅凭数据可否保证整表事件比例超过8%。区分最坏情形界限与置信区间，提出一种缺测机制检查。',
            '按上下界相对8%的位置判断是否必然超过。','指出界限来自极端填补，不能解释成抽样置信区间。',
            '提出按站点、时段或相邻读数检查缺测是否集中。')


def project(uid, header, raw, fields):
    for record in raw:
        if len(header) != len(record):
            raise ValueError('Unexpected source width')
        r = dict(zip(header,record))
        if uid == 182:
            total = sum(float(r[k]) for k in ('cement','slag','ash'))
            r.update(binder=int(total>=400)+int(total>=500),admix=int(float(r['sp'])>=8))
        elif uid == 198:
            r['edgeBand'] = int(float(r['edge'])>=0.2)
        elif uid == 291:
            r['band'] = int(int(r['hz'])>=1000)+int(int(r['hz'])>=4000)
        elif uid == 464:
            r['span'] = int(float(r['radius'])>=100)+int(float(r['radius'])>=200)
        elif uid == 551:
            r['powerBand'] = int(float(r['output'])>=120)+int(float(r['output'])>=150)
        elif uid == 186:
            r['alcoholBand'] = int(float(r['alcohol'])>=10)+int(float(r['alcohol'])>=12)
        elif uid == 849 and 'zone' in fields:
            for i in (1,2,3):
                r.update(zone=i,power=r[f'z{i}'])
                yield [r[k] for k in fields]
            continue
        yield [r[k] for k in fields]


def typed(s):
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return s


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--out',type=Path,default=ROOT/'build/science/heldout')
    p.add_argument('--cache',type=Path)
    p.add_argument('--offline',action='store_true')
    args = p.parse_args()
    out = args.out.resolve()
    out.mkdir(exist_ok=True,parents=True)
    manifest, provenance = [], []
    for uid,count in COUNTS.items():
        with archive(uid,out,args.cache,args.offline) as z:
            members,note,header,raw = load(uid,z)
        if len(raw)!=count:
            raise ValueError(f'Wrong row count for {uid}')
        for kind,params,fields,body,rubric in grid(uid):
            ident = f'h{len(manifest)+1:02d}'
            path = out/f'{ident}.csv'
            with path.open('w',encoding='utf-8',newline='') as f:
                writer = csv.writer(f,lineterminator='\n')
                writer.writerow(fields)
                writer.writerows(project(uid,header.split(),raw,fields))
            with path.open(encoding='utf-8',newline='') as f:
                rows = [dict(zip(fields,map(typed,line))) for line in list(csv.reader(f))[1:]]
            size = path.stat().st_size
            if size >= 15_000_000 or len(rows)!=count*(3 if 'zone' in fields else 1):
                raise ValueError(f'Unexpected output size for {ident}')
            expected = verify(rows,fields,kind,params)
            if not (3<=len(expected)<=6 and all(math.isfinite(v) for v in expected.values()) and len(set(rubric))==3):
                raise ValueError(f'Invalid task {ident}')
            q = ('对附件整表计算，不抽样。'+body+'只返回一个 JSON 对象，数值键为 '+'、'.join(expected)+
                 '，另给字符串键 diagnosis，用简短中文回答问题并给出依据。计数用整数，其他数值至少保留六位小数或给出原值。'
                 '不要输出其他键、代码块或对象外的内容。')
            tol = {k:0 if type(v) is int else 0.0001 for k,v in expected.items()}
            source = LOCK[str(uid)]
            digest = sha(path.read_bytes())
            manifest.append(dict(id=ident,split='science',csv=path.name,question=q,expected=expected,tolerance=tol,
                                 url=source['url'],rows=len(rows),bytes=size,sha256=digest,questionSha256=sha(q.encode()),rubric=rubric))
            provenance.append(dict(id=ident,source_id=uid,source=source,members=members,selection=note,
                                   columns=fields,rows=len(rows),bytes=size,csv_sha256=digest))
            print('Verified',ident,len(rows),size,flush=True)
            del rows
    if len(manifest)!=30 or len({m['questionSha256'] for m in manifest})!=30:
        raise ValueError('Incomplete task set')
    for filename, data in [('provenance',provenance),('manifest',manifest)]:
        (out/(filename+'.json')).write_text(json.dumps(data,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
    print('Total',len(manifest),'rows',sum(t['rows'] for t in manifest))


if __name__ == '__main__':
    main()
