# 自然科学留出题

35 道中文题，8 组公开科学数据，209 个数值判据。观测记录、校准曲线、重建和再分析产品各有适用范围。题内提出的决策门槛只用于评测。盲测只提供当题 CSV 和问题原文，隔离构建代码、其他表格及含答案和判据的清单。

## 复现

在仓库根目录用 Python 3.11 标准库运行。首次下载依赖 curl，之后可离线重建。

```sh
python3 -B benchmarks/stride/nature/build.py
python3 -B benchmarks/stride/nature/build.py --offline
```

结果写入 `build/stride/nature/`。每次从序列化 CSV 分别用 Python 和 SQLite 复算，检查数值一致性、来源分布、问题与表格唯一性。格式与[评测器](../../frontier/evaluate.py)一致。

保留 `raw/` 下 11 个来源文件供复核。`provenance.json` 列出网址、使用条件、变换和 SHA-256。QBO 和 PIOMAS 月报会继续更新，摘要只覆盖公历 1955 至 2024 年间实际存在的年份行，按原顺序保留行内字节，行末统一 LF。其他文件按原始字节锁定。历史数据修订或缓存损坏时构建会停止。

## 数据署名与使用

项目只分发代码及来源说明。公开访问本身不授予整库再分发许可。使用数据时请遵循来源方的要求。

- [NASA MSFC 太阳黑子档案](https://solarscience.msfc.nasa.gov/greenwch.shtml)汇集 RGO、USAF 和 NOAA 观测，由 D. Hathaway 整理，沿用发布表对 1976 年后太阳黑子面积的订正。
- [R 的 quakes 数据](https://stat.ethz.ch/R-manual/R-devel/library/datasets/html/quakes.html)来自 John Woodhouse 和 Harvard PRIM-H 项目，经 Rdatasets 提供 CSV。
- [银河系球状星团目录](https://physics.mcmaster.ca/~harris/mwgc.dat)按原作者要求注明 Harris 1996 (2010 edition)，AJ 112, 1487。转供目录须链接原站并免费提供。
- [IntCal 工作组](https://intcal.org/curves.html)的两条大气曲线合为一个来源，引用 [Reimer 等，2020](https://doi.org/10.1017/RDC.2020.41) 和 [Hogg 等，2020](https://doi.org/10.1017/RDC.2020.59)。
- [NOAA 的 GISP2 冰芯资料](https://www.ncei.noaa.gov/pub/data/paleo/icecore/greenland/summit/gisp2/isotopes/gisp2_temp_accum_alley2000.txt)由 Alley 于 2004 年提交，编号 2004-013。引用 Alley (2000), Quaternary Science Reviews 19, 213–226 和 Cuffey & Clow (1997), JGR 102, 26383–26396。
- [NOAA PSL 的 QBO 指数](https://psl.noaa.gov/data/timeseries/month/QBO/)取自 NCEP/NCAR 再分析。该页列出 Brewer (1949), QJRMS 75, 351–363。
- [华盛顿大学极地科学中心 PIOMAS](https://psc.apl.uw.edu/research/projects/arctic-sea-ice-volume-anomaly/data/)提供同化观测的海冰体积估计，引用 [Schweiger 等，2011](https://doi.org/10.1029/2011JC007084) 和 Zhang & Rothrock (2003), Monthly Weather Review 131, 845–861。
- [NASA GISTEMP Team 的 v3 归档](https://data.giss.nasa.gov/gistemp/index_v3.html)访问于 2026 年 12 月 27 日，引用 [Hansen 等，2010](https://doi.org/10.1029/2010RG000345)。全球和南北半球三张表按同一来源计算。
