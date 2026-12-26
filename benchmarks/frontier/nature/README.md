# 自然科学留出集

从仓库根目录执行。使用 Python 3.10 以上版本及其内置 SQLite 3.32 以上版本。首次下载使用 curl。

```sh
python3 -B benchmarks/frontier/nature/build.py
python3 -B benchmarks/frontier/nature/build.py --offline
```

脚本在 `build/frontier/nature/cache/` 缓存 11 份原文件。在线和离线两种模式均核对锁定的 SHA-256。上游若改版，保留原缓存并核对数据版本。生成目录 `build/frontier/nature/` 中，`manifest.json` 保存 35 道题和逐项评分依据，`provenance.json` 对应原始网址、作者、使用条款、转换及输入指纹。只向答题方提供当题问题及同名 CSV。

各题按需投影原始字段、整理时间和缺测、转换单位或将观测展开为长表。同一来源的题可能共用观测，不宜把累计行数当作独立样本量。参考答案由 Python 计算，再由独立 SQL 从实际导出内容复算。两者不一致时构建失败。题设门槛仅服务于研究评测。

## 来源与署名

前六项由 UCI Machine Learning Repository 按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 提供。后四项为美国 NOAA 公开观测或产品，适用[联邦作品使用说明](https://library.noaa.gov/blogs/news-research-highlights/question-of-the-quarter-noaacopyright)、[NWS 声明](https://www.weather.gov/disclaimer)及 [CO-OPS 声明](https://tidesandcurrents.noaa.gov/disclaimers.html)。转换后的表格和题目由本项目制作，无官方背书。

| 编号 | 数据及制作者 | 取数范围 |
| --- | --- | --- |
| n01–03 | R. Lyon (2015), [HTRU2](https://doi.org/10.24432/C5DK6R) | 南天巡天候选，按源列号标记形状特征 |
| n04–06 | G. Bradshaw 供稿 (1989), [Solar Flare](https://doi.org/10.24432/C5530G) | 1969 和 1978 两期记录 |
| n07–09 | V. Sigillito, S. Wing, L. Hutton, K. Baker (1989), [Ionosphere](https://doi.org/10.24432/C5W01B) | Goose Bay 复相关记录 |
| n10–12 | A. Srinivasan (1993), [Statlog Landsat Satellite](https://doi.org/10.24432/C55887) | 保留原训练集与测试集划分 |
| n13–15 | K. Zhang, W. Fan, X. Yuan (2008), [Ozone Level Detection](https://doi.org/10.24432/C5NG6W) | 八小时标签表 |
| n16–19 | TOGA、NOAA PMEL (1999), [El Nino](https://doi.org/10.24432/C5WG62) | 1992–1997 年赤道太平洋浮标选区 |
| n20–23 | NOAA [NDBC](https://www.ndbc.noaa.gov/historical_data.shtml) | 41001 站 2021 年实际可用时次，[字段说明](https://www.ndbc.noaa.gov/obsdes.shtml) |
| n24–27 | NOAA NHC [Atlantic HURDAT2](https://www.nhc.noaa.gov/data/#hurdat) | 1851–2023 版，取编号年 2004–2023 |
| n28–31 | NOAA NCEI [USCRN](https://www.ncei.noaa.gov/access/crn/products.html) | Goodwell 2 E 站 2021 年逐小时文件，[字段说明](https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/README.txt) |
| n32–35 | NOAA [CO-OPS](https://tidesandcurrents.noaa.gov/stationhome.html?id=9414290) | San Francisco 9414290 站 2018 年 UTC 逐小时审定水位和潮汐预报 |

HTRU2 的[原始发布](https://doi.org/10.6084/m9.figshare.3080389.v1)及[方法论文](https://doi.org/10.1093/mnras/stw656)分别由 R. J. Lyon 及 R. J. Lyon、B. W. Stappers、S. Cooper、J. M. Brooke、J. D. Knowles 发布。观测来自 High Time Resolution Universe Collaboration 在澳大利亚 CSIRO 管理的 Parkes Observatory 开展的巡天。
