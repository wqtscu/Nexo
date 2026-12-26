# 第三轮独立复核 · 应用系统

30 道独立单表题使用 8 个公开数据集，每源 3 至 4 题。题目的业务规则、阈值和情景属于本基准，发布机构提供原始统计资料。各题可能使用同源的不同字段和时间窗。按题汇总行数包含重叠的观测，不能当作独立样本量。

## 重建与核验

在仓库根目录用 Python 3.10 或更高版本及带窗口函数的 SQLite 运行。无需第三方包，HTTPS 读取失败时可用系统 curl 重试。

```sh
python3 -B benchmarks/replication/systems/build.py
python3 -B benchmarks/replication/systems/build.py --offline
```

输出在 `build/replication/systems/`。默认补下载 `raw/` 缺少的文件，离线模式只读已有原件。两种方式都核对原件的字节数与 SHA-256。上游文件如有修订，应从已存档的同版原件恢复。请勿直接更新校验值。

- `provenance.json` 记录下载地址、授权说明、原件哈希、转换及各题投影。逐题年份为 null 时使用该来源转换后的完整时间范围。发布值保留原机构的披露保护，统计按表中给定精度进行。
- `s01.csv` 至 `s30.csv` 使用 UTF-8、逗号和英文列名。每次仅提供对应问题和单张表。
- `manifest.json` 含问题、哈希、参考值、绝对容差及四项判据，评测时隔离。数值先由 Python 计算，再独立读回导出表并以 SQLite 查询复核。计数精确比对，其他量绝对容差为 0.000001。
- 诊断按每道题的四条判据逐条独立判 0 或 1，接受有同等证据和可证伪性的替代方案。独立验证应具体说明参照、比较方式和能否决原建议或解释的结果。

## 数据署名

| 题号 | 数据集 | 发布方 |
| --- | --- | --- |
| 01–04 | [Commodity Flow Survey 2017 · Public Use File](https://www.census.gov/data/datasets/2017/econ/cfs/historical-datasets.html) | US Census Bureau and Bureau of Transportation Statistics |
| 05–08 | [VEH0270 · UK first registrations 2015–2025](https://www.gov.uk/government/statistical-data-sets/vehicle-licensing-statistics-data-files) | UK Department for Transport |
| 09–12 | [EIA-860 · 2021 solar technology](https://www.eia.gov/electricity/data/eia860/) | US Energy Information Administration |
| 13–15 | [Nonemployer Statistics 2018 · county statistics](https://www.census.gov/data/datasets/2018/econ/nonemployer-statistics/2018-ns.html) | US Census Bureau |
| 16–19 | [Subnational electricity consumption 2005–2025](https://www.gov.uk/government/statistics/regional-and-local-authority-electricity-consumption-statistics) | UK Department for Energy Security and Net Zero |
| 20–23 | [BUS01 · local bus journeys, year ending March 2026 release](https://www.gov.uk/government/statistical-data-sets/bus-statistics-data-tables) | UK Department for Transport |
| 24–26 | [June Survey of Agriculture · local authorities 2010–2025](https://www.gov.uk/government/statistical-data-sets/structure-of-the-agricultural-industry-in-england-and-the-uk-at-june) | UK Department for Environment, Food and Rural Affairs |
| 27–30 | [Renewable Energy Planning Database · Q3 2026](https://www.gov.uk/government/publications/renewable-energy-planning-database-monthly-extract) | UK Department for Energy Security and Net Zero |

美国来源的使用与署名见 [U.S. Census Bureau](https://www.census.gov/about/policies/citation.html) 和 [EIA](https://www.eia.gov/about/copyrights_reuse.php)。英国来源按 [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) 署名。

Contains public sector information licensed under the Open Government Licence v3.0.
