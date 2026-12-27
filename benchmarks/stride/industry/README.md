# 工业与工程科学留出组

35 题取自 9 份原始数据，共 13,993 行。不同任务会重复使用同一试验的观测，汇总时应保留来源分组。题中阈值和代价只用于比较分析方法。

## 原始资料和使用条件

[NIST Dataplot](https://www.itl.nist.gov/div898/software/dataplot/datasets.htm) 提供了以下八份测量数据。按 [NIST 公开信息使用说明](https://www.nist.gov/copyrights-disclaimers)，未另标版权的公开资料可复制和分发，特定资料以各自声明为准。请保留 NIST 及原资料署名。

| 文件 | 测量 | 资料来源或联系人 |
| --- | --- | --- |
| TIETJEN | 分子束外延期间的衍射荧光强度 | Mike Tietjen，EEEL |
| NEGIZ4 | 喷雾干燥粒径 | Autuan Negiz，NIST SED 和 IIT |
| ALVAREZ | 跨实验室原子吸收测量 | Laura Alvarez-Rojas，NIST 联系人 |
| ESPINA4 | 双转子涡轮流量计 | Pedro Espana、Don Ward，2001 |
| TOB201 | 电阻退化试验 | Tobias 和 Trindade，Applied Reliability，第 2 版，第 201 页 |
| LEIGH4 | 钢表面的铜铬镀层厚度 | Carlos Beauchamp、Stefan Leigh，NIST，1998 |
| MANDEL8 | 木材抗压强度 | John Mandel，Evaluation and Control of Measurements，1991，表 7.1 |
| LASHMORE | 电沉积与电阻率 | Lashmore，NIST Dataplot，1993 |

第九份数据为 Tyrovolas、Aliev、Antonelli 和 Stylios（2024）在 UCI Machine Learning Repository 发布的 [UR3 CobotOps](https://doi.org/10.24432/C5J891)，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。本组选择并重命名了部分列，将时间转换为距首条记录的毫秒数，按题目需要过滤缺失值或将缺失的停机标志记为 −1。

## 重建和核查

在仓库根目录使用 Python 3.11 或更新版本及带窗口函数和 iif 的 SQLite。首次下载会核对字节数、SHA-256 和观测数。缓存完整后可离线重建。

```sh
python3 -B benchmarks/stride/industry/build.py
python3 -B benchmarks/stride/industry/build.py --offline
```

输出在 `build/stride/industry/`。原始下载保留于 `raw/`，`provenance.json` 记录来源、署名、校验值和各题的数据转换。Python 和 SQLite 分别从题目 CSV 复算参考值。盲测只向模型提供对应的 CSV 和 `manifest.json` 中的题干。
