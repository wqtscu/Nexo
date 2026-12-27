# 城市系统数据

运行 `python3 -B benchmarks/horizon/systems/build.py`。需要 Python 3.11、SQLite 3.32 或更高版本，以及首次下载使用的 curl。已有原始快照时加 `--offline`，只读本地锁定的 CSV。脚本核对每份快照的字节数、SHA-256、列头和行数。若发布者修订历史值，保留旧快照，禁止直接更新摘要复用旧成绩。

| 来源 | 时间范围 | 原始行数 |
| --- | --- | ---: |
| [纽约州 MTA 日客流与车流](https://data.ny.gov/d/vxuj-8kew) | 2020-03 至 2025-01 | 1,776 |
| [西雅图弗里蒙特桥自行车计数](https://data.seattle.gov/d/65db-xm6k) | 2013–2019 | 61,344 |
| [纽约环卫分区收集吨数](https://data.cityofnewyork.us/d/ebb7-mvp5) | 1990–2024 | 24,057 |
| [纽约供水与人口](https://data.cityofnewyork.us/d/ia2d-e54m) | 1960–2024 | 65 |
| [芝加哥 CTA 逐站进站量](https://data.cityofchicago.org/d/5neh-572f) | 2018–2023 | 313,710 |
| [洛杉矶机场按楼客流](https://data.lacity.org/d/g3qu-7q2u) | 2006-01 至 2023-10 | 7,883 |
| [芝加哥图书馆分馆流通量](https://data.cityofchicago.org/d/97es-3tbw) | 2021 | 85 |
| [奥斯汀图书馆出入计数](https://data.austintexas.gov/d/tgsq-5m6e) | 2022-10 至 2025-12 | 1,183 |

产物在 `build/horizon/systems/`。每道题使用一张保留原始观测粒度的表，芝加哥图书馆月列按月展开。各题允许共享同一来源的观测，汇总行数包含重复使用的记录。仅将题面和对应 CSV 交给答题端。原始查询和变换记录在 `provenance.json`，双算结果、容差和判据在 `manifest.json`。

沿用 Clarity 的 CSV 读写和精度检查，对交付表分别用 Python 与 SQLite 核算。若本机有历史验收清单，调用 Frontier 检查来源、题面与输入重叠。完整核验需要前八批共 739 题。
