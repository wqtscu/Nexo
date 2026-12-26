# 现场决策评测 · 工业工程

在仓库根目录运行以下命令。环境为 Python 3.11、SQLite 3.32 以上和 curl。首次构建仅下载下列公开数据，后续构建复用已核验的原档。缺少缓存或原档发生变化时，离线模式会停止并报告文件名。

```sh
python3 -B benchmarks/fieldstudy/industry/build.py
python3 -B benchmarks/fieldstudy/industry/build.py --offline
```

输出在 `build/fieldstudy/industry/`，原档在其下的 `raw/`。每份 CSV 以 UTF-8 和 LF 写出。生成器从落盘文件独立读取两遍，用 Python 逐项计算并用 SQLite 查询核对。原件大小和 SHA-256 固定在源码中，`provenance.json` 记录来源、署名、使用条款、抽取成员、字段转换及原件和结果表的哈希。

`manifest.json` 收录 i01 至 i35 的题面、数值参考、绝对容差和每题四条语义判据。仅向受测方提供当前题面及其 CSV。接受机制、局限及验证设计上含义等价的论证，按证据和可检验性判断，行文格式和篇幅不计分。工程决策门槛、试点方案和损失系数都是题内假设。未明示物理单位的读数沿用原刻度。各题表格独立生成，同一来源可能复用观测，跨题汇总时应注意这种相关性。

## 资料来源

首轮测试后的口径说明。第 29 题的参考斜率以表中挠度刻度除以档号差计算。原题对斜率使用的刻度表述不够明确，换回物理单位将得到参考斜率的十万分之一。原题和原分数均保留。

UCI Machine Learning Repository 的两份数据按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用。按题目筛选记录、调整单位、重排列或标记时序。风扇试验按原配置与转速分段，电表回放保留 2007 年所选月份的完整分钟记录并保留时间缺口。

- [Accelerometer](https://doi.org/10.24432/C5Q61V)，G. Scalabrini Sampaio、A. Rabello de Aguiar Vallim Filho、L. Santos de Silva、L. Augusto da Silva。
- [Individual Household Electric Power Consumption](https://doi.org/10.24432/C58K54)，G. Hebrail、A. Berard。

[NIST/SEMATECH 工程统计手册](https://www.itl.nist.gov/div898/handbook/datasets.htm) 的八份数据按 [NIST 公开资料使用说明](https://www.nist.gov/copyrights-disclaimers) 及各文件声明使用。保留原始刻度或按题面缩放，部分问题按相同条件配对、拆分批次或对齐时间。

| 原件 | 试验与出处 |
| --- | --- |
| [BERGER1](https://www.itl.nist.gov/div898/handbook/datasets/BERGER1.DAT) | 管道超声检测，Berger，NIST |
| [SHEESLE2](https://www.itl.nist.gov/div898/handbook/datasets/SHEESLE2.DAT) | 引线焊接，J. Sheesley，General Electric，载于《Experiments in Industry》第 54–57 页 |
| [SPLETT3](https://www.itl.nist.gov/div898/handbook/datasets/SPLETT3.DAT) | 涡流探头灵敏度，NIST/SEMATECH 工程统计手册 |
| [UGIANSKY](https://www.itl.nist.gov/div898/handbook/datasets/UGIANSKY.DAT) | ASTM 应力腐蚀实验室间比对，G. Ugiansky，NIST |
| [SPLETT2](https://www.itl.nist.gov/div898/handbook/datasets/SPLETT2.DAT) | 夏比冲击试验，J. Splett，NIST |
| [PONTIUS](https://www.itl.nist.gov/div898/handbook/datasets/PONTIUS.DAT) | 载荷与挠度校准，P. Pontius，NIST |
| [CHWIRUT2](https://www.itl.nist.gov/div898/handbook/datasets/CHWIRUT2.DAT) | 超声响应校准，D. Chwirut，NIST |
| [GAS_FURNACE](https://www.itl.nist.gov/div898/handbook/datasets/GAS_FURNACE.DAT) | Box–Jenkins 燃气炉序列，9 秒采样间隔见 [Series J 说明](https://search.r-project.org/CRAN/refmans/arfima/html/SeriesJ.html) |
