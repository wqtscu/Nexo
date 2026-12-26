# 工业工程与材料决策题

本组有 35 道题，来自 9 个独立观测或试验数据集。每个来源贡献 3 至 5 题。一个来源下的不同投影共享观测，统计比较时应按来源聚类。附件只含任务所需的观测、索引与明示的单位换算。候选策略、成本、阈值和评价标准是为本组设计的决策条件，不代表数据提供者的建议。

## 复建

在仓库根目录使用 Python 3.11 标准库运行。第一条命令获取缺少的原档，第二条只用本地缓存。

```sh
python3.11 -B benchmarks/prospective/industry/build.py
python3.11 -B benchmarks/prospective/industry/build.py --offline
```

输出目录为 `build/prospective/industry/`。首轮下载会检查 HTTPS 证书、字节数和固定的 SHA-256。已有缓存不匹配时停止。在线和离线都从原档复建，不需要电子表格软件或第三方库。SQLite 需支持窗口函数及 `iif`。

- `raw/` 保留经固定哈希验证的原档。两份 UCI 数据各自使用一个压缩包，七份 NIST 数据各自使用手册中的独立数据文件。
- `i01.csv` 至 `i35.csv` 使用 UTF-8、逗号分隔和单行表头。生成器逐一核对列数、行数、大小、有限值和字节哈希唯一性。
- `provenance.json` 逐题记录来源、作者、链接、原档哈希、成员、单位换算、行列范围和附件哈希。
- `manifest.json` 含题面、附件索引、参考值、容差和四项独立评分依据。生成器用 Python 直接计算，再从写出的 CSV 独立导入内存 SQLite，以另一套查询核对每个数值。整数精确比较，其他数值的作答容差为 0.00001。
- 给被测系统的输入仅限该题题面和对应 CSV。评分时接受满足题意且能区分竞争解释的等价机制、对照与反证方案，无须复述特定措辞。

## 试验来源与改动

前七项来自 [NIST/SEMATECH 统计方法电子手册数据目录](https://www.itl.nist.gov/div898/handbook/datasets.htm)。按 [NIST 信息使用说明](https://www.nist.gov/copyrights-disclaimers) 标明来源，保留各项原作者署名，个别资料的独立版权声明仍适用。使用的是各文件中第 25 行之后的数值数据。

| 题号 | 独立来源与署名 | 投影和解释 |
| --- | --- | --- |
| i01–i03 | Box 与 Bisgaard，1987 年 6 月《Quality Progress》第 56 页，[弹簧裂纹试验](https://www.itl.nist.gov/div898/handbook/datasets/BOXSPRIN.DAT) | 二水平设计。部分表按文件给出的实际水平解码。每格只有汇总百分数。 |
| i04–i07 | Derringer 与 Suich，1980 年《Journal of Quality Technology》12 卷 4 期，[胎面胶配方试验](https://www.itl.nist.gov/div898/handbook/datasets/IMPROVE-5_5_3_2_2.DAT) | 分开使用全设计、因子角点、轴点与中心重复。保留原试次区分重复。 |
| i08–i11 | T. Hahn，NIST，[铜热膨胀试验](https://www.itl.nist.gov/div898/handbook/datasets/HAHN1.DAT) | 文件标题与数值列次序有冲突。逐行对照 [NIST StRD 的同一研究](https://www.itl.nist.gov/div898/strd/nls/data/LINKS/DATA/Hahn1.dat)，手册原档第一列是温度，第二列是膨胀系数。系数量纲按题面约定。 |
| i12–i15 | Eva Wilcox 与 Ken Inn，[声致发光试验](https://www.itl.nist.gov/div898/handbook/datasets/INN.DAT) | 保留分数因子设计的编码，选用不同的因子列，未展示的因素仍可变化。 |
| i16–i19 | Pedro Morales，K-508，[参考样品质谱测量](https://www.itl.nist.gov/div898/handbook/datasets/MORALES.DAT) | 保留测量组别、原顺序和有符号读数。按各通道原始精度缩放为整数。 |
| i20–i23 | Bob Zarr，NIST，F29，[热流计标定与稳定性试验](https://www.itl.nist.gov/div898/handbook/datasets/ZARR13.DAT) | 按原序号提取连续区间，标定因子减 9 再乘 10⁶。 |
| i24–i26 | Box 与 Jenkins，1970 年《Time Series Analysis: Forecasting and Control》，[连续化工批次收率](https://www.itl.nist.gov/div898/handbook/datasets/F_SERIES.DAT) | 使用原批序和原收率刻度，不假定档案未注明的实际产量或批次时长。 |

两份 UCI Machine Learning Repository 数据均适用 [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/)。以下记载本组对原始数据的处理。

| 题号 | 独立来源与署名 | 投影和解释 |
| --- | --- | --- |
| i27–i31 | Pınar Tüfekci 与 Heysem Kaya，2014 年，[Combined Cycle Power Plant](https://doi.org/10.24432/C5002N) | 从 XLSX 读取第一份乱序表，将数值还原到小数点后两位，保留重复行。其余乱序副本不拼接。原表序号没有时间含义。 |
| i32–i35 | Adarsh Pal Singh 与 Sachin Chaudhari，2018 年，[Room Occupancy Estimation](https://doi.org/10.24432/C5P605) | 使用记录日期和时钟换算相对秒数，保留实际间断。按任务投影温度、照度、CO₂、被动红外和人工计数，不填补缺测时段。 |

筛选时按历史排除清单核对原始研究和数据集身份。未使用手册标注为模拟或虚构的资料。原档、附件及含参考值的构建结果均留在构建目录。

## 事后复核

i07 的“id 和”指对成员编号求和，包括新增成员的编号之和。原题容易理解为同时报告编号和个数。首次比较保留原题和原评分。后续用作练习时建议明示这一口径。
