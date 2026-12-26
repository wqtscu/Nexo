# 系统应用科研题

从仓库根目录运行。需要 Python 3.10 及以上和支持窗口函数的 SQLite 3.25 及以上。首次运行联网下载约 75 MB，自动核对原始文件大小和 SHA-256。保留本地 raw 目录即可离线重建。

```sh
python3 -B benchmarks/frontier/systems/build.py
python3 -B benchmarks/frontier/systems/build.py --offline
```

输出位于 `build/frontier/systems/`。每个来源出三题，共 30 题。每道题先用 Python 计算，再由 SQLite 独立读取最终 CSV 核验数值。清单 `manifest.json` 含题面、答案、绝对误差和四项判据。盲测时只提供对应 CSV 和题面。计数及编码要求完全一致，其余容许绝对误差 0.000001。

封存版有 30 份 CSV，按文件内容计算有 29 份不同的表。s04 和 s05 使用相同的首尔小时记录，两题各自独立评分。按题累计 1,307,579 行，其中有同源观测复用。每次测试应隔离题目上下文，保留每行观测，避免按整行去重。

原始地址、版本、署名、许可链接、校验值、投影规则和表头保存在脚本与 `provenance.json`。上游文件变化时停止生成，复现原版本需保留匹配的原文件。情景假设与门槛由出题者设置。

| 题号 | 数据与署名 | 使用条款 |
| --- | --- | --- |
| s01–03 | John Hogue, [Metro Interstate Traffic Volume](https://doi.org/10.24432/C5X60B), UCI | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| s04–06 | Sathishkumar Veerappampalayam Easwaramoorthy, [Seoul Bike Sharing Demand](https://doi.org/10.24432/C5F62R), UCI | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| s07–09 | [NESO Historic Demand 2019](https://www.neso.energy/data-portal/historic-demand-data/historic_demand_data_2019) | Supported by National Energy SO Open Data · [NESO Open Data Licence](https://www.neso.energy/data-portal/neso-open-licence) |
| s10–12 | [BTS Reporting Carrier On-Time Performance](https://www.transtats.bts.gov/PREZIP/), 2019年1月 | [美国政府公开数据](https://catalog.data.gov/dataset/bts-flight-data) |
| s13–15 | [EIA-923](https://www.eia.gov/electricity/data/eia923/), 2019 年终修订版 | [EIA 公共领域](https://www.eia.gov/about/copyrights_reuse.php) |
| s16–18 | [EIA-861](https://www.eia.gov/electricity/data/eia861/), 2019 | [EIA 公共领域](https://www.eia.gov/about/copyrights_reuse.php) |
| s19–21 | US Census Bureau, [County Business Patterns 2021](https://www.census.gov/data/datasets/2021/econ/cbp/2021-cbp.html) | [统计数据公开使用说明](https://www.census.gov/about/policies/citation.html) |
| s22–24 | US Census Bureau, [Building Permits Survey 2019](https://www.census.gov/construction/bps/sample/cntyasc.pdf) | [统计数据公开使用说明](https://www.census.gov/about/policies/citation.html) |
| s25–27 | IMLS, [Public Libraries Survey FY 2019](https://www.imls.gov/research-evaluation/surveys/public-libraries-survey-pls) | [公开使用版说明](https://www.imls.gov/sites/default/files/2021-05/2019_pls_data_file_documentation.pdf) |
| s28–30 | UK DfT, [Road traffic by local authority 1993–2025](https://roadtraffic.dft.gov.uk/downloads) | Contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). |

所有投影均为再加工数据。筛选字段、编码、单位转换及缺测处理详见脚本。DfT 地方估计有测量及区划限制，计算保留原始精度，对外引用交通总量时按其指引取整至百万车英里。美国人口普查局仅为原始数据提供方。
