# 应用系统确认集

30 题取自 9 个独立的美国公开统计数据集，共 151 个数值指标、120 个解释判据。按题累计 493,680 行，同一来源可用于多个不同问题，累计行数包含重复投影。题中的预算、压力情景和验收阈值为研究设计，均不代表发布机构的政策。

在仓库根目录用 Python 3.10 以上版本和带窗口函数的 SQLite 运行。首次需联网，后续可仅用已校验的原始文件重建。

```sh
python3 -B benchmarks/confirmation/systems/build.py
python3 -B benchmarks/confirmation/systems/build.py --offline
```

生成物位于 `build/confirmation/systems/`。脚本以长度和 SHA-256 锁定 `raw/` 下的原始发布文件，文件变化时停止。版本对应的下载链接、许可依据、筛选与字段变换和每张表的校验值记录在 `provenance.json`。若上游修订，保留并复用符合校验值的快照。

每题只交付 `manifest.json` 中的题面和对应 CSV。参考值由 Python 计算，再用 SQLite 重新读取该 CSV 校验。整数参考值要求精确，其余绝对误差上限为 0.000001。解释按四条判据分别给 0 或 1，允许等效的机制解释和检验设计。请勿将含参考答案的清单发给答题方。

## 来源与复用依据

| 题号 | 公开数据 | 发布方及使用说明 |
| --- | --- | --- |
| s01–04 | [Business Dynamics Statistics 2020](https://www2.census.gov/programs-surveys/bds/tables/time-series/2020/) | [US Census Bureau 公开使用声明](https://www.census.gov/about/policies/citation.html) |
| s05–08 | [State Energy Data System 2018](https://www.eia.gov/state/seds/archive/) | [EIA 公共领域数据](https://www.eia.gov/about/copyrights_reuse.php) |
| s09–12 | [County Population Estimates 2020](https://www.census.gov/programs-surveys/popest/technical-documentation/research/evaluation-estimates/2020-evaluation-estimates/2010s-counties-total.html) | US Census Bureau，同上 |
| s13–15 | [Quarterly Census of Employment and Wages 2023 Q1](https://www.bls.gov/cew/additional-resources/open-data/) | [BLS 版权说明](https://www.bls.gov/opub/copyright-information.htm) |
| s16–18 | [Fuel Economy Test Car List 2024](https://www.epa.gov/compliance-and-fuel-economy-data/data-cars-used-testing-fuel-economy) | [EPA 标准开放数据许可](https://edg.epa.gov/epa_data_license.html) |
| s19–21 | [School System Finances FY 2021](https://www.census.gov/data/tables/2021/econ/school-finances/secondary-education-finance.html) | US Census Bureau，同上 |
| s22–24 | [IPEDS IC2021_AY](https://nces.ed.gov/ipeds/datacenter/DataFiles.aspx?gotoReportId=7&rtid=1&year=-1) | [NCES 联邦政府公开统计，17 USC 105](https://www.govinfo.gov/content/pkg/USCODE-2024-title17/html/USCODE-2024-title17-chap1-sec105.htm) |
| s25–27 | [State and Local Government Finances FY 2022](https://www2.census.gov/programs-surveys/gov-finances/tables/2022/) | US Census Bureau，同上 |
| s28–30 | [Gazetteer Files 2020, Places](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.2020.html) | US Census Bureau，同上 |
