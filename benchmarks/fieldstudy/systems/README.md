# 科学决策评测 · 应用系统

本组包含 30 道单表题、156 个定量指标和 120 条诊断判据。8 份公开数据各出 3 至 4 题，共 1,086,395 行，最大单表 229,424 行。行数按题累加，同源不同题可以包含相同观测。统计发布机构只提供原始数据。题中的试点条件、门槛和反事实情景由出题人设定。

## 重建

在仓库根目录使用 Python 3.10 或更新版本及 SQLite 3.32 或更新版本。脚本使用标准库，系统 HTTPS 读取失败时可调用 curl 重试。

```sh
python3 -B benchmarks/fieldstudy/systems/build.py
python3 -B benchmarks/fieldstudy/systems/build.py --offline
```

首次运行下载缺少的原件至 `build/fieldstudy/systems/raw/`。离线模式仅读取缓存。两种方式均按锁定的字节数和 SHA-256 检查八个文件。上游同名发布件被修订时，需恢复已存档的同版原件。更换校验值会改变评测版本。

输出保存在 `build/fieldstudy/systems/`。

- 每题只交付对应中文问题和一张 UTF-8 CSV，编号为 `s01` 至 `s30`。同源表依题意选择字段、年份或快照。空白保留为缺失。数量级、方向、阈值和计量单位以题面为准。
- `manifest.json` 收录问题、题表哈希、数值参考、绝对容差与语义判据。Python 从原始记录计算，SQLite 从导出的 CSV 独立查询。计数精确匹配，其他量的绝对容差为 0.000001。诊断按四条判据各判 0 或 1，接受等效证据、机制和可证伪设计。篇幅和措辞不计分。
- `provenance.json` 记录原件出处、许可、哈希、转换过程、逐表字段和筛选窗口。`years` 为空时保留对应来源预处理后的全时段。充电设施窗口编码为 YYYYMM。
- 生成脚本、清单、判据及来源记录与答题过程隔离。Git 只保留生成脚本和说明文件。

## 出处与口径

首轮测试后的口径说明。第 1 至 4 题的「2022 上半年」指 EIA 发布文件范围。原表 UTC 小时末序号从 6 至 4351，其中 300 行晚于 UTC 自然半年的第 4344 小时。参考值按文件范围计算。若按 UTC 日历先截断，第 1 至 3 题会得到另一组可解释的结果。原题和原分数均保留。后续回归请同时检查明确规定 UTC 窗口的情形。

| 题号 | 发布资料 | 处理范围 |
| --- | --- | --- |
| 01–04 | U.S. Energy Information Administration，[EIA-930](https://www.eia.gov/electricity/930-content/about.html) | 2022 年上半年小时值，时标统一为 UTC，负荷预测保留原报值 |
| 05–08 | U.S. Environmental Protection Agency，[eGRID 2022](https://www.epa.gov/egrid/historical-egrid-data) | 公制 PLNT22，主燃料为煤或天然气的电厂 |
| 09–12 | U.S. Energy Information Administration，[RECS 2020 v7](https://www.eia.gov/consumption/residential/data/2020/index.php?view=microdata) | 公开住宅调查，保留调查权重和经校准的分项用量 |
| 13–16 | U.S. Energy Information Administration，[CBECS 2018](https://www.eia.gov/consumption/commercial/data/2018/index.php?view=microdata) | 全年运营的办公、食品零售、餐饮和教育建筑，使用建筑权重 |
| 17–20 | Department for Transport，[PORT0203](https://www.gov.uk/government/statistical-data-sets/port-and-domestic-waterborne-freight-statistics-port) | 2010–2025 年，分港分方向货运记录，排除双向合计 |
| 21–24 | Office of Rail and Road，[Table 1415](https://dataportal.orr.gov.uk/statistics/usage/estimates-of-station-usage/table-1415-time-series-of-passenger-entries-and-exits-and-interchanges-by-station/) | 2010 年 4 月至 2026 年 3 月，按站名和三字码连接进出与换乘数据 |
| 25–27 | Department for Transport，[2025 年 10 月充电设施统计](https://www.gov.uk/government/statistics/electric-vehicle-public-charging-infrastructure-statistics-october-2025) | 英格兰辖区，使用基于 Zapmap 的政府汇总统计。快档功率门槛于 2023 年 10 月变化 |
| 28–30 | Department for Environment, Food & Rural Affairs，[ENV18 2023/24](https://www.gov.uk/government/statistical-data-sets/env18-local-authority-collected-waste-annual-results-tables) | 仅取单一层级地方政府记录，排除缺报，保留拒收估计中的负值 |

美国资料的再利用说明见 [EIA](https://www.eia.gov/about/copyrights_reuse.php) 和 [EPA Standard Open Data License](https://edg.epa.gov/epa_data_license.html)。eGRID 提供 EPA 整合后的年度排放统计，[上游包括 EIA 调查和环保监测记录](https://www.epa.gov/egrid/frequent-questions-about-egrid)。数据集去重以发布数据集和本批原件为单位，不表示所有原始观测机构互相独立。

英国政府统计遵循 [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)，相关说明见 [ORR 使用条款](https://www.orr.gov.uk/terms-and-conditions) 和 [DfT 充电设施统计许可](https://findtransportdata.dft.gov.uk/dataset/electric-vehicle-charging-infrastructure-statistics-17eb4e7de79)。

Contains public sector information licensed under the Open Government Licence v3.0.
