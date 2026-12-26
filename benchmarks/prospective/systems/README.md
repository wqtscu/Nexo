# 应用系统科学决策题

本组含 s01–s30，共 8 个独立统计项目、9 个原始文件。轻轨的两张表属于同一次统计，合并计作一个来源。题面中的成本、资源上限、情景和决策阈值是评测假设，附件中的观测与统计来自下列公开资料。所有题目都按指定范围保留完整记录，不抽样。

## 重建与校验

在仓库根目录使用 Python 3.11，运行只依赖标准库。首次运行会下载本地缺少的原件。保留原件即可离线重建。

```sh
python3.11 -B benchmarks/prospective/systems/build.py
python3.11 -B benchmarks/prospective/systems/build.py --offline
```

文件只写入 `build/prospective/systems/`。生成器核对 `raw/` 内各原件的字节数与 SHA-256，包括轻轨附表。部分发布方会在原网址换版，尤其是按月更新的加拿大整表。若字节或哈希变化，构建停止，复现时需使用首次下载并核验的同版原件。离线模式不会联网补取。

生成器先从原件按题计算，再将落盘的单题 CSV 读入内存 SQLite，用另一套查询复算全部指标。整数严格相等，其余数值绝对误差不超过 0.000001。生成器还检查题号、单表行数与体积、指标与判据数量、来源覆盖及题面和附件哈希的唯一性。

- 单题输入只包含 `sNN.csv` 和对应题面。
- `manifest.json` 保存题面、附件摘要、参考数值、容差与四条判据，供评测方留存。
- `provenance.json` 记录原件链接、许可、哈希、字段投影和各附件摘要。轻轨附表的固定信息在 `companion` 中。
- 本地原件、投影、参考答案与构建记录不随脚本提交。

## 数据范围与归属

| 题号 | 公开来源 | 附件口径 |
| --- | --- | --- |
| s01–s04 | Statistics Canada [23-10-0216-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2310021601) | 2019–2025 年东西分区铁路月装载量，按实物量字段展开，排除全国合计 |
| s05–s08 | Statistics Canada [20-10-0085-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2010008501) | 2017–2025 年各地区未季调新车销售，两类车取全部产地和燃料，排除全国与车型合计 |
| s09–s12 | Statistics Canada [16-10-0047-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=1610004701) | 2015–2025 年未季调制造业月度统计，NAICS 331–337，未使用预先计算的比率 |
| s13–s16 | UK Department for Energy Security and Net Zero [DUKES 2024](https://www.gov.uk/government/statistics/digest-of-uk-energy-statistics-dukes-2024) | 商品平衡表 3.2 中六类油品 1998–2023 年数据，保留原始正负号 |
| s17–s20 | UK Ministry of Housing, Communities and Local Government [Live Table 253](https://www.gov.uk/government/statistical-data-sets/live-tables-on-house-building) | 截至 2016–2026 年 3 月的财年，保留 E06 至 E09 区级代码，排除上级与合计行 |
| s21–s24 | UK Department for Transport [RDC0321](https://www.gov.uk/government/statistical-data-sets/road-condition-statistics-data-tables-rdc) | 截至 2026 年 3 月财年，两类路网按主管区配对，去除英格兰合计。将公布到 0.1 个百分点的覆盖率转为小数 |
| s25–s27 | UK Civil Aviation Authority [202307 Punctuality Statistics Full Analysis Arrival Departure](https://www.caa.co.uk/data-and-analysis/uk-aviation-market/flight-punctuality/uk-flight-punctuality-statistics/2023/) | 仅定期航班，报告机场、对端国家、对端和航司组合编码。均延误空值保留，含对上年同月的回报 |
| s28–s30 | UK Department for Transport [LRT0101 与 LRT0105](https://www.gov.uk/government/statistical-data-sets/light-rail-and-tram-statistics-lrt) | 截至 2010–2026 年 3 月的财年，两表按同一系统及年份配对。按前八个英格兰系统原列序编码，不含汇总及地下铁路 |

加拿大三份原件的最后参考月为 2026 年 10 月。按 [Statistics Canada Open Licence](https://www.statcan.gc.ca/en/terms-conditions/open-licence) 标示改编来源。

Adapted from Statistics Canada, Railway carloadings statistics, by total tonnage transported, monthly (23-10-0216-01), New motor vehicle sales, monthly (20-10-0085-01), and Manufacturers’ sales, inventories, orders and inventory to sales ratios, by industry (16-10-0047-01), October 2026 reference period. This does not constitute an endorsement by Statistics Canada of this product.

英国政府部门的四组数据适用 [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Contains public sector information licensed under the Open Government Licence v3.0.

英国民航局统计单独适用 [CAA Statistics 使用说明](https://www.caa.co.uk/data-and-analysis/uk-aviation-market/flight-punctuality/statistics-guide/)。引用该统计的出版物须注明 UK Civil Aviation Authority (CAA Statistics)，不得向第三方出售其统计数据。
