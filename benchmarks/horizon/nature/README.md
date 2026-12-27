# 自然科学留出题

35 题来自 8 组公开数据，包含 193 个参考数值和 140 项科学判断。各题 CSV 合计 492,220 行。同一来源可用于多项分析，行数按题累计。盲测仅提供当题原文和对应的完整 CSV。

## 复现

在仓库根目录使用 Python 3.11 标准库。首次用 curl 下载，保留 `build/horizon/nature/raw/` 下的 10 份原件供离线复核。

```sh
python3 -B benchmarks/horizon/nature/build.py
python3 -B benchmarks/horizon/nature/build.py --offline
```

脚本从序列化后的 CSV 分别用 Python 与 SQLite 计算，校验后写入 `build/horizon/nature/`。供[评测器](../../frontier/evaluate.py)使用的 `manifest.json` 含参考答案。`provenance.json` 记录来源、转换、原件 SHA-256 及实际输入 SHA-256。每日站值和区域月报锁定下表所列历史窗口，保留行内原字节并以 LF 换行。ATNF 锁定压缩包中的数据库原文。其余锁定完整文件。上游修订影响输入时构建会停止，应保留原版本缓存。

## 来源

| 题号 | 数据及范围 |
|---|---|
| n01–05 | [Global CMT](https://www.globalcmt.org/CMTfiles) 1976–1999 年矩张量解。Dziewonski 等 (1981)，Ekström 等 (2012) |
| n06–10 | [NOAA GHCN-Daily](https://www.ncei.noaa.gov/pub/data/ghcn/daily/readme.txt) 1870–1990 年窗口内 USW00094728 与 USW00023234 日值。Menne 等 (2012) |
| n11–15 | Meteoritical Society 陨石目录，经 NASA 和 [TidyTuesday](https://github.com/rfordatascience/tidytuesday/tree/main/data/2019/2019-06-11) 提供 |
| n16–19 | [Smithsonian GVP](https://volcano.si.edu/) 火山及喷发目录，[2020 年 5 月快照](https://github.com/rfordatascience/tidytuesday/tree/main/data/2020/2020-05-12) |
| n20–23 | [CSIRO ATNF 脉冲星目录](https://www.atnf.csiro.au/research/pulsar/psrcat/) 2.9.0。Manchester 等 (2005) 及对应条目的观测论文 |
| n24–27 | [Sesar 等 (2010)](https://doi.org/10.1088/0004-637X/708/1/717) 的 SDSS Stripe 82 变星，VizieR J/ApJ/708/717，载于 [astroML](https://github.com/astroML/astroML-data/tree/main/datasets) |
| n28–31 | [Met Office HadUKP](https://hadobs.metoffice.gov.uk/hadukp/index.html) 1766–2024 年英格兰及威尔士区域月降水 |
| n32–35 | [IAGA IGRF-14](https://www.ncei.noaa.gov/products/international-geomagnetic-reference-field) 地磁观测反演场及年变预测，由 NOAA NCEI 发布 |

仓库仅发布构建代码和来源说明。使用原数据时请遵循各来源的引用和使用条件。
