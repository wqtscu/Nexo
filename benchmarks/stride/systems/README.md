# 应用系统科学决策

30 道中文留出题，152 个数值项，14,150 行表格记录。原料为加拿大统计局八项不同调查或统计核算的公开汇总，包含估计量和缺报。一个来源提供三或四道题，同源题会复用部分记录。结果只覆盖这些加拿大数据。决策门槛、情景假设和四项评审判据由本项目编写。

## 复现

在仓库根目录使用 Python 3.11 和支持窗口函数及 `iif` 的 SQLite 3.32 或更新版本。首次下载使用标准库，必要时回退至系统 `curl`。保留原始缓存后可离线运行。

```sh
python3 -B benchmarks/stride/systems/build.py
python3 -B benchmarks/stride/systems/build.py --offline
```

生成器复用 [加拿大公开表格读取及复算程序](../../clarity/systems/build.py)，在独立模块实例内配置本轮来源、校验值和输出目录。两轮数据分开保存。原始 ZIP 存于 `build/stride/systems/raw/`，同时核验字节数和 SHA-256。若发布方更新了同址文件，须恢复对应版本的缓存。每题导出后，用 Python 和 SQLite 各自回读 CSV、独立计算数值并检查一致性。发现历史验收清单时，还会用 [check_split](../../frontier/check_split.py) 比较来源、题面和 CSV 哈希，并检查历史表号。

答题端仅收到 `build/stride/systems/manifest.json` 中本题的 `question` 和对应的 `sNN.csv`。其他字段仅在评审端使用。全部评分标准见[本轮方案](../README.md)。保留原表数值与缺报，月份和审慎使用标志的编码转换见 `provenance.json`。其中还记录每份原表的名称、参考期、调查编号、下载链接、校验值和署名。

## 来源

依据 [Statistics Canada Open Licence](https://www.statcan.gc.ca/en/terms-conditions/open-licence) 改编。分发改编表格请保留 `provenance.json` 中逐表署名。

Adapted from Statistics Canada, Tables [23-10-0055-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2310005501) (1986–2024), [23-10-0033-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2310003301) (2012–2024), [24-10-0044-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2410004401) (2014–2022), [16-10-0017-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=1610001701) (2014–2026), [32-10-0352-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=3210035201) (1971–2026), [38-10-0272-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=3810027201) (2005–2024), [38-10-0239-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=3810023901) (2010–2024), and [25-10-0041-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2510004101) (1956–2018). This does not constitute an endorsement by Statistics Canada of this product.
