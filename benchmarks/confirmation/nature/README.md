# 自然科学确认集

在仓库根目录使用 Python 3.11 或更新版、内置 SQLite 3.32 或更新版及 curl。首次运行下载并校验 16 份输入。保留 `build/confirmation/nature/cache/` 后可离线复现。

```sh
python3 -B benchmarks/confirmation/nature/build.py
python3 -B benchmarks/confirmation/nature/build.py --offline
```

生成目录为 `build/confirmation/nature/`。35 题合计 1,266,702 行，可能重复使用同一观测。每题的 4 至 7 个参考数值先用 Python 计算，再由 SQLite 从相同 CSV 字节独立复算。合计 202 个数值和 140 条解释判据。题设的试验规则和阈值仅用于本评测。评审按语义核查，接受同样能回答题中问题的替代验证设计。

仅向答题方提供单题原文及对应 CSV。`manifest.json` 含答案与评分依据，`provenance.json` 记录作者、下载地址、授权说明、转换和 SHA-256。IGRA 站点 ZIP 可能重打包，脚本固定核验其中唯一站点原文的哈希，另记首次下载的压缩包指纹。其他输入核验下载文件本身。若上游内容变动，构建会停止，须使用原版缓存。

## 公开来源和署名

| 题号 | 数据与取数范围 | 使用依据 |
| --- | --- | --- |
| n01–04 | R. Bock (2004), [MAGIC Gamma Telescope](https://doi.org/10.24432/C52C8B)，切伦科夫成像模拟 | [UCI，CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| n05–07 | P. Cortez & A. Morais (2007), [Forest Fires](https://doi.org/10.24432/C5D88D)，葡萄牙蒙特西纽公园火情 | [UCI，CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| n08–11 | J. Blackard (1998), [Covertype](https://doi.org/10.24432/C50K5N)，科罗拉多荒野区地形和覆盖类型 | [UCI，CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| n12–15 | [NASA 五千年日食目录](https://eclipse.gsfc.nasa.gov/SEcat5/SEcatalog.html)的贝塞尔根数表 | 依目录署名许可。Eclipse Predictions by Fred Espenak (NASA's GSFC) |
| n16–19 | NOAA GML [SURFRAD](https://gml.noaa.gov/grad/surfrad/)，Table Mountain 站 2021 年 6 月 15 至 17 日，[字段](https://gml.noaa.gov/aftp/data/radiation/surfrad/Boulder_CO/README_SURFRAD.txt) | NOAA 联邦作品 |
| n20–23 | NASA GSFC/SPDF [OMNI2](https://omniweb.gsfc.nasa.gov/html/ow_data.html)，Wind、ACE 团队，2020 年磁场与太阳风，[格式](https://spdf.gsfc.nasa.gov/pub/data/omni/low_res_omni/omni2.text) | [NASA 太阳物理数据政策](https://science.nasa.gov/wp-content/uploads/2023/08/hpd-data-policy-final-20230202.pdf) |
| n24–27 | NOAA NCEI [Global Summary of the Day](https://www.ncei.noaa.gov/data/global-summary-of-the-day/access/2021/)，2021 年美国东北部六站 | NOAA 联邦作品 |
| n28–31 | NOAA NWS/NCEI [Storm Events](https://www.ncei.noaa.gov/stormevents/)，2019 年事件表的结构化气象字段，[格式](https://www.ncei.noaa.gov/pub/data/swdi/stormevents/csvfiles/Storm-Data-Bulk-csv-Format.pdf) | NOAA 联邦作品 |
| n32–35 | NOAA NCEI [IGRA 2.2](https://www.ncei.noaa.gov/products/weather-balloon/integrated-global-radiosonde-archive)，美国 Athens 站 USM00072311，1970–1989 年，[格式](https://www.ncei.noaa.gov/pub/data/igra/data/igra2-data-format.txt) | NOAA 联邦作品 |

NOAA 项限于公开的美国联邦数据产品，适用[美国联邦作品说明](https://library.noaa.gov/blogs/news-research-highlights/question-of-the-quarter-noaacopyright)。UCI 资料均来自 UCI Machine Learning Repository，按题选列、改名或换算单位。火情数据原论文为 P. Cortez 和 A. Morais 的 *A Data Mining Approach to Predict Forest Fires using Meteorological Data*，EPIA 2007，512–523 页。感谢 [GSFC/SPDF OMNIWeb](https://omniweb.gsfc.nasa.gov/) 发布 OMNI 产品。题目和派生表由本项目编制。
