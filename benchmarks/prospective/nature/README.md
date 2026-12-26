# 自然科学决策题

本组有 35 题，涉及 8 组独立观测或实验，共 216 个数值项和 140 项判断标准。同一来源的几道题会用到同一批实测记录。统计不确定性时应以来源为簇。题设的决策阈值、误差代价和候选模型仅适用于本次比较。

## 构建与复算

从仓库根目录运行。使用 Python 3.11 标准库，SQLite 需支持窗口函数和聚合 FILTER。首次取数用系统 curl，仅请求公开的 HTTPS 地址。

```sh
python3.11 -B benchmarks/prospective/nature/build.py
python3.11 -B benchmarks/prospective/nature/build.py --offline
```

- 构建目录为 `build/prospective/nature/`。缓存 `cache/` 的 16 个输入文件逐个校验 SHA-256。在线模式只下载缺失文件，离线模式缺件即停止。两个模式在哈希不符时都停止。
- 日温文件会增补后续日期，只固定 1901–2020 年的完整日记录并统一为 LF。`provenance.json` 同时保存首次下载的完整文件哈希和复算所用的历史记录哈希。其他来源固定原始下载字节。
- 题面、答案、误差界和判断标准在 `manifest.json`，来源、处理过程及表格哈希在 `provenance.json`。每次只向答题方提供该题题面和一张 CSV。原始文件、生成程序、两份清单和判断标准均与答题环境隔离。
- Python 对选定范围的所有记录计算参考值，再用 SQLite 重新读入该题 CSV，以独立查询逐项核对。整数精确核对，浮点核对采用绝对容差 1e-8 或相对容差 1e-12。计分按清单中的容差执行。
- 每道题的四项判断标准分别核对。判断依据是数值支持的结论、物理解释、偏差或替代机制，以及可区分解释的实测或对照。允许科学上等效的解释和实验，需说明什么结果会改变判断。评阅时遵循题面指定的适用范围和决策门槛。

## 原始资料与许可

| 题号 | 数据与处理 | 来源和使用条件 |
| --- | --- | --- |
| n01–n04 | [FreeSolv v0.52](https://github.com/MobleyLab/FreeSolv) 的实验水合自由能和计算结果。按结构式计元素，标记实验来源。附件省略化合物名和结构式。 | Mobley、Guthrie 等，[数据库许可](https://github.com/MobleyLab/FreeSolv/blob/master/LICENSE) 为 CC BY 4.0，原始文献的权利声明仍适用。 |
| n05–n08 | [Johnson 与 Christy，1972](https://doi.org/10.1103/PhysRevB.6.4370) 的金、银、铜室温光学常数。使用共同波长网格，将微米换为纳米。 | M. Polyanskiy 整理的 [refractiveindex.info 数据库](https://github.com/polyanskiy/refractiveindex.info-database)，数据文件标示 CC0 1.0。 |
| n09–n12 | BP Research 的岩心渗透率和 R. Katz 的[截面图像测量](https://stat.ethz.ch/R-manual/R-devel/library/datasets/html/rock.html)。按原顺序每四行编号为一根，核对同组渗透率一致，保留重复图像特征。 | 来自 R 的 datasets 包，经 [Rdatasets](https://vincentarelbundock.github.io/Rdatasets/) 发布。参见 [R 的 GPL 许可](https://www.r-project.org/Licenses/)，未另推定原始测量的再发布权。 |
| n13–n16 | Azzalini 与 Bowman（1990）的[老忠实间歇泉记录](https://stat.ethz.ch/R-manual/R-devel/library/MASS/html/geyser.html)。保持连续顺序和夜间编码，按修正后的时间定义对齐。 | [MASS](https://cran.r-project.org/package=MASS) 包经 Rdatasets 提供，包许可 GPL-2 或 GPL-3，未另推定原始测量的再发布权。 |
| n17–n21 | Met Office（2026），[Daily Mean, Minimum and Maximum Central England Temperature (HadCET) series v2.1.1.0](https://doi.org/10.5285/31819552d6764b58871507bc20f6b198)，NERC EDS Centre for Environmental Data Analysis，2026 年 3 月 18 日。使用[日值下载页](https://www.metoffice.gov.uk/hadobs/hadcet/data/download.html)，按日期连接。 | Contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). © Crown copyright. |
| n22–n26 | 美国 GO-SHIP [P16S 航次 320620140320](https://cchdo.ucsd.edu/cruise/320620140320)，2023-07-15 版瓶样。采水瓶和所选带标志的参数均取 WOCE 2。L. Talley、J. H. Swift、M. Warner、R. Feely、A. Dickson 等提供测量。 | CCHDO 公开数据，[提交政策](https://cchdo.ucsd.edu/submit) 默认 CC0。各参数提供者详见原始 Exchange 文件头。 |
| n27–n30 | ESA / Planck Collaboration 在 [NASA IRSA](https://irsa.ipac.caltech.edu/data/Planck/release_3/ancillary-data/cosmoparams/) 的 2018 年第三次发布。按多极序号连接 TT、TE、EE 与相应拟合谱。 | [Planck 公开科研档案](https://irsa.ipac.caltech.edu/onlinehelp/planck/planck/overview.html)。标明任务及档案来源，未另推定再发布许可。 |
| n31–n35 | Lelli、McGaugh 与 Schombert（2016），[SPARC](https://astroweb.cwru.edu/SPARC/)。按星系名连接目录和径向曲线，取质量等级 1 或 2 且倾角至少 30° 的星系。 | 作者公开科研下载，按站点要求引用 [SPARC 原始论文](https://doi.org/10.3847/0004-6256/152/6/157)。未另推定再发布许可。 |

仓库只包含构建程序和说明。下载地址、固定哈希和来源归属随程序保留。向外发布衍生数据前应按各原始来源的使用条件核对。

## 事后复核

n11 的 discord 按所有岩心计算。原题也容易被理解成只在高渗岩心中计算。首次比较保留原题和原评分。后续用作练习时建议明示这一口径。
