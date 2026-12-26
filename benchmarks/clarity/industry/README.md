# 工业工程留出组

35 题使用 9 项独立试验。数据由美国国家标准与技术研究院（NIST）[Dataplot 数据库](https://www.itl.nist.gov/div898/software/dataplot/datasets.htm)提供。[NIST 使用说明](https://www.nist.gov/copyrights-disclaimers)允许复制、分发未另标版权的公开信息，单项声明优先。请保留 NIST 及原作者署名。题目中的费用、门槛和决策规则为本次评测设定，不能用作工程标准。

| 数据文件 | 原试验或资料署名 |
| --- | --- |
| KAHN | Eric Lagergren、Arnold Kahn |
| VANGEL34 | MIL-Handbook-17 Coordination Group，1994 |
| STUTZ86 | NIST Building and Fire Research Lab、Stefan Leigh |
| OCHOA2 | Juan E. Ochoa-Saldivar |
| ROSSIT15 | Walt Rossiter、Jim Lechner |
| NELSON | Wayne Nelson，IEEE Transactions on Reliability，1981，149–155 |
| NELS393 | Wayne Nelson，Accelerated Testing，1990，表 5.1 |
| MATTINGL | George Mattingly，1993 |
| MCCOOL82 | Brown、Potts，AFAPL-TR-77-26，转引 McCool，2012，第 238 页 |

在仓库根目录用 Python 3.11 标准库运行。首次下载校验后可离线重建。

```sh
python3 -B benchmarks/clarity/industry/build.py
python3 -B benchmarks/clarity/industry/build.py --offline
```

输出位于 `build/clarity/industry/`。下载缓存 `raw/` 按字节数及 SHA-256 校验。每题从 CSV 分别用 Python 和 SQLite 复算。生成的 `provenance.json` 记录来源、原列顺序、投影、重排或汇总方法。部分题共享试验观测，按来源成簇统计。盲测只提供当题 CSV 和 `manifest.json` 内对应的 question 字段。
