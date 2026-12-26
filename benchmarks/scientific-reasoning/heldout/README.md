# 科研推理留出集

从仓库根目录运行 `python3 -B benchmarks/scientific-reasoning/heldout/build.py`，需 Python 3.9+ 及 SQLite。默认输出至 `build/science/heldout/`。可用 `--cache 路径` 指向已有的编号 ZIP 文件目录，配合 `--offline` 禁止下载。

30 题共 166 个数值和 90 条解释评分标准。按题合计 1,358,811 行，29 份不同 CSV，题目之间可共用观测。留出的是问题，不能据此宣称数据源彼此独立。生成器核对压缩包 SHA-256，读回投影表，以 Python 和 SQLite 复算数值。盲测时只提供单题和对应 CSV，隔离生成脚本、其他题、标准答案、评分规则及先前会话。

数据来自 UCI，依 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用。七份复用[快照清单](../../research-tables/sources.lock.json)中的 182、198、464、501、551、849、851，另三份为 [Fanaee-T 的共享单车记录](https://doi.org/10.24432/C5W894)、[Cortez 等的葡萄酒质量](https://doi.org/10.24432/C56S3T)、[Brooks 等的翼型自噪声](https://doi.org/10.24432/C5VW2C)。压缩包保持原样，按题选列、分箱、拆分时间戳或将宽表转成长表。具体来源、署名和处理方式见生成的 `provenance.json`、`sources.py` 与 `build.py`。
