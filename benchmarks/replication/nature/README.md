# 第三轮独立复核 · 自然科学

在仓库根用 CPython 3.11（标准库含支持窗口函数的 SQLite）与 curl 执行。

```sh
python3 -B benchmarks/replication/nature/build.py
python3 -B benchmarks/replication/nature/build.py --offline
```

输出在 `build/replication/nature/`。首次下载到 `cache/`，之后优先校验缓存；离线模式缺件即停。原始文件、生成表和含答案的清单均留在本机。保留已核验缓存以便上游订正后复算。仅脚本与本文进入源码库。

每题由 Python 按原始观测分组计算，再将实际 CSV 解析进 SQLite，用独立 SQL 重算全部指标。整数要求相等，浮点复核使用绝对容差 1e-8 和相对容差 1e-12。评分容差另见 `manifest.json`，解释按四条判据独立评定，允许等价论证和可行替代实验。同源题有相关性，统计结论需考虑来源聚类。

`provenance.json` 包含逐文件下载地址、署名、使用说明网址、首次响应的 SHA-256、校验口径和逐题指纹。默认校验完整响应。南北海冰仅校验 1990–2019 原始行，布雷斯特仅校验 1850–2019 原始行，均保留换行。CNEOS 以 JSON 键排序并消除冗余空白再校验，数组及观测顺序保持不变。任何纳入范围内的修订都会阻断生成，不自动更新指纹。

## 来源及使用说明

|原始数据|归属与条件|
|---|---|
|[Kepler DR25 KOI](https://exoplanetarchive.ipac.caltech.edu/docs/Kepler_KOI_docs.html)|NASA Kepler Mission，NASA Exoplanet Archive，Caltech/IPAC；按[档案引用要求](https://exoplanetarchive.ipac.caltech.edu/docs/acknowledge.html)使用公开任务数据。|
|[ComCat](https://earthquake.usgs.gov/data/comcat/)|USGS Earthquake Hazards Program 与贡献台网。[美国联邦数据说明](https://www.usgs.gov/data-management/data-licensing)，贡献方另有条款时从其规定。|
|[Sea Ice Index v4](https://nsidc.org/data/g02135/versions/4)|Fetterer, Knowles, Meier, Savoie, Windnagel & Stafford (2025)，NSIDC G02135；[NSIDC 数据政策](https://nsidc.org/data/data-policies)。|
|[U.S. Climate Normals](https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals)|NOAA NCEI，1991–2020 日常值；[美国联邦作品说明](https://library.noaa.gov/blogs/news-research-highlights/question-of-the-quarter-noaacopyright)。|
|[Fluctuations of Glaciers 2024-01](https://doi.org/10.5904/wgms-fog-2024-01)|World Glacier Monitoring Service，Zurich，Switzerland，及各观测团队。[CC BY 4.0](https://wgms.ch/data_policy/)。|
|[GWTC-3](https://doi.org/10.7935/b024-1886)|LIGO Scientific Collaboration、Virgo Collaboration、KAGRA Collaboration，Gravitational Wave Open Science Center。[CC BY 4.0](https://gwosc.org/GWTC-3/)。|
|[Tide Gauge Data, Brest](https://psmsl.org/data/obtaining/stations/1.php)|Permanent Service for Mean Sea Level (2026)，数据库提取日 17 Dec 2026，SHOM/SONEL；[Holgate et al. (2013)](https://doi.org/10.2112/JCOASTRES-D-12-00175.1)。遵循[PSMSL 引用要求](https://psmsl.org/data/obtaining/reference.php)。|
|[Fireball Data](https://cneos.jpl.nasa.gov/fireballs/)|美国政府传感器提供供公开发布的测量，NASA/JPL-Caltech CNEOS 分发；只使用观测摘要。|

数据处理包含选列、单位及日期格式整理、筛选和按日期对齐，详见脚本。原数据的使用条件独立于本仓库许可。公开读取和引用要求不自动授权再次分发，尤其应在另行发布 PSMSL 等资料前核实相关条款。
