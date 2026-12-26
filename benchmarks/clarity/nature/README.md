# 自然科学留出题

35 道中文题，8 个独立来源，共 212 个数值。每题只交付对应 CSV 和问题原文。清单含答案和判据，盲测时应隔离。所有决策门槛由出题者设定，仅适用于该题。数据含实测记录及观测约束的目录、评价和统计分析产品。

## 复现

从仓库根目录使用 Python 3.11 标准库。首次下载需要系统 curl。结果写入 `build/clarity/nature/`。

```sh
python3 -B benchmarks/clarity/nature/build.py
python3 -B benchmarks/clarity/nature/build.py --offline
```

`raw/` 保存固定版本文件或按日期、记录类型截取的观测记录。`provenance.json` 中 `initialDownloadSha256` 是首次完整下载摘要，`sha256` 锁定构建实际使用的字节。上游修订若改变锁定记录，构建会拒绝，复验时应保留原缓存。每次都从序列化 CSV 分别用 Python 和 SQLite 计算，并检查行数、字节数、题目及文件唯一性。评分格式沿用 [frontier](../../frontier/README.md)。

## 数据署名与使用

只分发构建脚本和说明。公开访问不代表授予整库再分发许可。各来源页和原论文适用各自的使用条件，出处、变换和文件清单见生成的 `provenance.json`。

- [USGS NWIS](https://waterdata.usgs.gov/monitoring-location/USGS-09380000/) 提供 09380000、09402500 两站公开流量，保留审定和估算信息。
- [Rutgers Global Snow Lab](https://climate.rutgers.edu/snowcover/table_area.php?ui_set=1&ui_sort=0) 提供基于 NOAA 卫星雪图的月面积。引用时注明 Rutgers。
- NOAA 公开分析产品包括 [NCEI 海洋热含量](https://www.ncei.noaa.gov/access/global-ocean-heat-content/basin_heat_data.html)、[CPC 环流指数](https://www.cpc.ncep.noaa.gov/data/teledoc/teleindcalc.shtml)（由 PSL 提供）和 [LSA 测高](https://www.star.nesdis.noaa.gov/socd/lsa/SeaLevelRise/LSA_SLR_timeseries.php)。按测高产品要求保留以下致谢。Altimetry data are provided by NOAA Laboratory for Satellite Altimetry.
- [Swift/BAT](https://swift.gsfc.nasa.gov/results/batgrbcat/index_tables.html) 与 [Fermi LAT](https://fermi.gsfc.nasa.gov/ssc/data/access/lat/12yr_catalog/) 为 NASA 公开目录。引用 [Lien 等，2016](https://doi.org/10.3847/0004-637X/829/1/7) 与 [Abdollahi 等，2022](https://doi.org/10.3847/1538-4365/ac6751)。
- [AME2020](https://www.anl.gov/phy/atomic-mass-data-resources) 按发布方要求引用 [Huang 等](https://doi.org/10.1088/1674-1137/abddb0) 与 [Wang 等](https://doi.org/10.1088/1674-1137/abddaf) 两篇原论文。剔除标有外推符号的质量记录。
