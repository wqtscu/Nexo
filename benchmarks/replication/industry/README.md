# 第三轮独立验证 · 工业工程

仓库根目录运行 `python3 -B benchmarks/replication/industry/build.py`。需 Python 3.11、支持窗口函数的 SQLite 和 curl。首次下载只访问公开来源，已有文件须与固定长度和 SHA-256 相符。缓存完整后可加 `--offline` 禁止下载。

输出位于 `build/replication/industry/`。保留 `raw/` 用于离线重建。35 份 UTF-8 CSV 分别对应 i01 至 i35，`manifest.json` 含题目、标准值、绝对容差和四项二值判据。评测时仅提供当前题面和对应 CSV，按判据接受含义等价的解释和验证设计。工程门槛为题内设定。生成器逐题从落盘数据分别用 Python 与 SQLite 校验，`provenance.json` 记录原档与投影的哈希、署名、列转换和抽取范围。

UCI Machine Learning Repository 数据按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用。依据题目选择记录、调整单位、重排或聚合列，并保留模拟数据的性质。

- P. Bielski、D. Kottonau 的 [Micro Gas Turbine Electrical Energy Prediction](https://doi.org/10.24432/C58S4T) 和 F. Tian、L. Zhao、S. Deng 的 [Gas sensor array low-concentration](https://doi.org/10.24432/C5CK6F)。
- I. Alghamdi、C. Anagnostopoulos、D. Pezaros 的 [Image Recognition Task Execution Times in Mobile Edge Computing](https://doi.org/10.24432/C5N617) 和 M. Neshat、M. Wagner、B. Alexander 的 [Wave Energy Converters](https://doi.org/10.24432/C5831S)。
- UCI 的 [Synchronous Machine](https://doi.org/10.24432/C5W32R) 和 M. Adak、P. Lieberzeit、P. Jarujamrus、N. Yumusak 的 [Alcohol QCM Sensor](https://doi.org/10.24432/C5KC7M)。

[NIST/SEMATECH 工程统计手册](https://www.itl.nist.gov/div898/handbook/datasets.htm) 数据依 [NIST 公开信息使用说明](https://www.nist.gov/copyrights-disclaimers) 及各文件声明使用。HSU12 由 N. Hsu 与 D. Xiang 提供，MACHINE 来自 AMD 的 B. Hembree，BIRNSAUN 引自 Z. W. Birnbaum 与 S. C. Saunders（1958），FLICKER 来自该手册。
