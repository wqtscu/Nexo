# Horizon 工业与测量

在仓库根目录运行 `python3 -B benchmarks/horizon/industry/build.py`。首次下载校验原始文件，随后可加 `--offline` 从缓存重建。Python 与 SQLite 分别从每张导出表复算，35 题全部通过后才写清单。

- [NIST Dataplot](https://www.itl.nist.gov/div898/software/dataplot/datasets.htm) 的 TAAM、SINHA、BOETTING、LINEWID、HICHO1、EBERHARD、NATR154、KIRBY2。见 [NIST 使用说明](https://www.nist.gov/copyrights-disclaimers)。HICHO1 的文件头写作 HICHO2，按实际下载文件和哈希识别。KIRBY2 的头部标称 153 条，文件实际含 151 条数据，全部保留。LINEWID 的 L、M、U 依序编码为 1、2、3。
- Open Power System Data. 2020. [Data Package Household Data. Version 2020-04-15](https://data.open-power-system-data.org/household_data/2020-04-15/). (Primary data from various sources, for a complete list see URL). Creative Commons Attribution-International。只投影工业分表，按相邻 UTC 整点对累计读数差分为 Wh，并记录端点插补标记。

缓存、CSV、`manifest.json` 和 `provenance.json` 位于 `build/horizon/industry/`。来源、字节数、SHA-256、投影规则及行数可在后者核对。表内读数来自原始数据，题设容差、成本和判定规则只用于评测。
