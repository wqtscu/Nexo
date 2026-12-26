# 产业工程留出集

在仓库根目录执行 `python3 -B benchmarks/frontier/industry/build.py`，需 Python 3.9+ 和支持窗口函数的 SQLite。首次生成会从原站下载到 `build/frontier/industry/raw/`，优先用系统 curl，按固定 SHA-256 核验。保留原始快照可加 `--offline` 重建。生成目录为 `build/frontier/industry/`。只读原始文本数据，不执行压缩包中的其他内容。

35 道独立决策题使用 11 份公开数据。任务之间可能复用原始观测。题设门槛仅用于研究评价。每表按需选列、展开时间点、统一编码或换算单位，保留缺测。每题从输出 CSV 分别用 Python 和 SQLite 计算并核对。盲测只提供对应题面及 CSV。来源署名、URL、处理、许可说明和哈希见生成的 `provenance.json`。

七份 UCI 数据按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用，包括 [SECOM](https://doi.org/10.24432/C54305)、[液压系统](https://doi.org/10.24432/C5CW21)、[MetroPT-3](https://doi.org/10.24432/C5VW3R)、[制衣班组](https://doi.org/10.24432/C51S6D)、[机器人执行测试](https://doi.org/10.24432/C5M89N)、[移动机器人距离记录](https://doi.org/10.24432/C57C8W)和[玻璃样品](https://doi.org/10.24432/C5WW2P)。

[NIST/SEMATECH 工程统计手册](https://www.itl.nist.gov/div898/handbook/datasets.htm)提供 JAHANMI2、LITHOGRA、MPC61 和 FURNACE 四份测量表。使用其公开数值并保留原始提供方署名，遵循 [NIST 公开信息与版权声明](https://www.nist.gov/copyrights-disclaimers)及各表单独标记。
