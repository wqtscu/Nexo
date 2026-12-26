# 应用系统科学决策留出题

30 道中文题，163 个数值项。题目、决策阈值和评审判据由本项目编写。CSV 仅抽取公开统计表中的观测，保留原表成员代码、原单位和缺报，不生成模拟观测。不同题可复用同一调查的部分数据。八项调查均来自加拿大，结果不能视为跨国验证。

## 复现

在仓库根目录用 Python 3.11 或更新版本运行。首次联网构建，若 Python 下载失败会尝试系统的 `curl`。保留下载缓存后可完全离线复现。

```sh
python3 -B benchmarks/clarity/systems/build.py
python3 -B benchmarks/clarity/systems/build.py --offline
```

输出位于 `build/clarity/systems/`。每份 CSV 都由 Python 和 SQLite 分别从文件回读计算。生成器检查数值、文件和题目唯一性、数据源及调查编号。若有本地历史清单 `build/clarity/control/used.json`，还会比对表号、旧编号、来源名称和链接。八份原始 ZIP 在 `raw/`，字节数和 SHA-256 固定。发布方更新同一下载链接后，需取回原缓存，生成器会拒绝不同版本。

`provenance.json` 逐表列出原名、参考期、署名、许可、转换和校验值。盲测只交付当题的 `sNN.csv` 与 `manifest.json` 中的 `question`。其余字段、代码和来源记录留在评审端。评分沿用[科学决策对照测试](../../frontier/README.md)。

## 署名与许可

依据 [Statistics Canada Open Licence](https://www.statcan.gc.ca/en/terms-conditions/open-licence) 改编。分发改编数据时保留来源记录及其中的逐表署名。

Adapted from Statistics Canada, Tables [25-10-0016-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2510001601) (2017–2025), [25-10-0057-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2510005701) (2016–2025), [16-10-0042-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=1610004201) (2004–2017), [23-10-0253-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2310025301) (2014–2025), [23-10-0307-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2310030701) (2023–2026), [20-10-0056-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=2010005601) (2017–2025), [38-10-0037-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=3810003701) (2007–2024), and [38-10-0179-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=3810017901) (2016–2024). This does not constitute an endorsement by Statistics Canada of this product.
