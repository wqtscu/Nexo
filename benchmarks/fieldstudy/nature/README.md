# 自然科学现场决策题

在仓库根目录运行，使用 CPython 3.11、支持窗口函数的 SQLite 和 curl。只依赖 Python 标准库。

```sh
python3 -B benchmarks/fieldstudy/nature/build.py
python3 -B benchmarks/fieldstudy/nature/build.py --offline
```

默认从 HTTPS 补齐缺少的缓存，离线模式只读取缓存。两种模式均逐件核验 SHA-256，内容变更或离线缺件即停。输出在 `build/fieldstudy/nature/`。仅脚本与本文进入源码库。保留本地 `cache/` 以防上游订正或撤下旧版本。

- `n01.csv` 到 `n35.csv` 各配一道题。作答端只读本题题面和对应 CSV。
- `manifest.json` 含题面、表格指纹、数值参考、绝对容差与四项语义判据。Python 在整理后的观测上计算，另将实际 CSV 重新解析到 SQLite，用独立 SQL 逐项复算。整数完全一致，浮点复算绝对容差 1e-8、相对容差 1e-12。答案评分对非整数使用 1e-6 绝对容差。涉及十进制相等边界时可用原始分度整数化比较。
- 每题四项分别检查决策证据、机制、偏差或失败条件、能推翻判断的实测或回测。接受等效解释与验证方案，依据内容独立评分。来自同一数据源的多题可能使用相同观测，估计不确定性时应考虑来源聚类。
- `provenance.json` 记录来源、许可或使用说明、变换、原始响应指纹 `initialDownloadSha256` 和缓存指纹 `sha256`。默认以完整响应为缓存。滚动更新的 GML 月表仅保存 1980–2020 年、CPC 月表仅保存 1950–2019 年数据行，保留原换行。GFZ 仅保存 1960–2019 年数据行，去掉太阳黑子数，分隔规范化为单空格与 LF。范围内的订正会阻止复算。

## 来源与使用条件

原始数据查阅于 2026-12-26。各数据使用条件独立于仓库许可，脚本只生成本地研究副本。

|数据|署名、处理与条件|
|---|---|
|[HYG 4.1](https://github.com/astronexus/HYG-Database/tree/main/hyg)|David Nash / Astronomy Nexus。筛除缺失或不可靠的距离标记，并按题选列。派生表沿用 [CC BY-SA 4.0](https://github.com/astronexus/HYG-Database/blob/main/LICENSE)。|
|[GFZ 地磁与太阳指标](https://kp.gfz.de/en/data)|[Matzka 等，2021](https://doi.org/10.5880/Kp.0001)，[指标论文](https://doi.org/10.1029/2020SW002641)。F10.7 由 Dominion Radio Astrophysical Observatory 与 Natural Resources Canada 提供。按下载文件头，采用的字段为 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。剔除采用另一许可的黑子数，按需展开三小时时段。|
|[IERS EOP 20 C04](https://data.iers.org/eop.php)|IERS Earth Orientation Centre / Paris Observatory，取 UTC 0 时的 1985–2019 年序列。[Astropy 镜像](https://github.com/astropy/astropy-iers-data/tree/95d00b2ebab26a70982b2aa5a01be2e81cf4f78b) 软件包采用 BSD-3-Clause。原始资料按 IERS 要求署名。|
|[WS Beutenberg](https://www.bgc-jena.mpg.de/wetter/weather_data.html)|Max Planck Institute for Biogeochemistry, Jena，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。选取站内时间戳属于 2019–2020 年的行，排除同一时刻的全部重复记录和风速无效行，不填补间断。|
|[NOAA GML 月均 CO₂](https://gml.noaa.gov/ccgg/trends/data.html)|[冒纳罗亚](https://gml.noaa.gov/ccgg/trends/)由 Xin Lan（NOAA GML）与 Ralph Keeling（SIO）提供，[全球站网](https://doi.org/10.15138/9N0H-ZH07)由 Lan、Tans 和 Thoning 提供。2026 年 12 月版本，按年月对齐。遵守数据文件首页的公开科研使用与署名说明。|
|[CPC Niño 区域月序列](https://www.cpc.ncep.noaa.gov/data/indices/ersst5.nino.mth.91-20.ascii)|NOAA Climate Prediction Center，ERSSTv5，1991–2020 基期。按年月编号并选列。采用[美国联邦作品说明](https://library.noaa.gov/blogs/news-research-highlights/question-of-the-quarter-noaacopyright)。|
|[Vostok 冰芯](https://doi.org/10.25921/kcry-ae86)|Petit 等（2001），NOAA WDS Paleoclimatology。[原论文](https://doi.org/10.1038/20859)与[档案引用要求](https://www.ncei.noaa.gov/metadata/geoportal/rest/metadata/item/noaa-icecore-2453/html)。采用氘、重建温度和 CO₂ 序列。每个气龄匹配最近的冰龄，等距时取较年轻者。|
|[Pantheon+SH0ES](https://github.com/PantheonPlusSH0ES/DataRelease/tree/82af1443540fa9e046c317545c9b93cbbad573f8/Pantheon%2B_Data/4_DISTANCES_AND_COVAR)|[Brout 等](https://arxiv.org/abs/2202.04077)与[Riess 等](https://arxiv.org/abs/2112.04510)。选取标称光变曲线表字段，编号加统一前缀以保留文本身份。仅比较样本和测量特征，不拟合宇宙学参数。公开研究数据，未见单独的再分发许可。|

如需另行发布表格，应按原始资料条款核对授权范围。IERS 与 Pantheon+SH0ES 的公开访问和镜像软件许可不代表已取得数据再分发许可。
