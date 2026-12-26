# Nexo 公共数据表测试

九份独立数据集来自 UCI Machine Learning Repository 和美国环境保护署（EPA），共 2,569,167 条原始记录。开发集和保留集按来源分开，各来源提供一道题，共 9 题、49,512 行。追加集 `fresh` 从其中三个来源另取互不重叠的记录，设计 3 道新题，共 9,648 行。全部 12 份 CSV 合计 59,160 行，不含表头。

追加集考查同一来源的其他记录和新问题。报告成绩时分别列出三个分组，避免将追加题计为独立的新数据源。测试结果只反映对应题目与截取范围。

| 分组 | 任务 | 数据来源 | 原始行数 | 测试行数 | 检查内容 |
| --- | --- | --- | ---: | ---: | --- |
| dev | concrete | [Concrete Slump Test](https://doi.org/10.24432/C5FG7D) | 103 | 103 | 反例、最低强度、样本号 |
| dev | energy | [Steel Industry Energy Consumption](https://doi.org/10.24432/C52G8C) | 35,040 | 2,976 | 分组均值和阈值 |
| dev | plates | [Steel Plates Faults](https://doi.org/10.24432/C5J88N) | 1,941 | 1,941 | 复合筛选和最大值证据 |
| holdout | air | [Beijing Multi-Site Air Quality](https://doi.org/10.24432/C5RK5G) | 420,768 | 8,760 | 缺失、比较异常、首条证据 |
| holdout | plant | [Combined Cycle Power Plant](https://doi.org/10.24432/C5002N) | 9,568 | 9,568 | 多列去重后统计 |
| holdout | materials | [Superconductivity Data](https://doi.org/10.24432/C53P47) | 21,263 | 7,000 | 组间差值、阈值和首条证据 |
| holdout | turbine | [Gas Turbine CO and NOx Emission Data Set](https://doi.org/10.24432/C5WC95) | 36,733 | 7,384 | 负荷分母、排放联动和证据行 |
| holdout | grid | [Power Consumption of Tetouan City](https://doi.org/10.24432/C5B034) | 52,416 | 4,464 | 三区同期峰值和当时占比 |
| holdout | monitor | [EPA AQS 1980 年 NO₂ 小时记录](https://aqs.epa.gov/aqsweb/airdata/download_files.html) | 1,991,335 | 7,316 | 完整日筛选和日均峰值 |

## 追加集的取样范围

每行范围都对应同一原始文件的记录编号，从 1 开始计算，不计表头，包含两端。空气质量两次均取奥体中心站。追加集沿用相应原始数据的署名和许可。

| 任务 | 原任务 | 原记录范围 | 追加记录范围 | 测试行数 | 检查内容 |
| --- | --- | ---: | ---: | ---: | --- |
| energy2 | energy | 1–2,976 | 2,977–5,664 | 2,688 | 用电与排放总量、单位换算 |
| air2 | air | 1–8,760 | 8,761–11,688 | 2,928 | 缺失值处理与线性回归 |
| grid2 | grid | 1–4,464 | 4,465–8,496 | 4,032 | 相邻时段负荷变化 |

## 复现

只需 Python 3.9 或更高版本的标准库。在本目录按顺序运行以下命令。首次下载需要访问 UCI 和 EPA。若 `raw/` 已有全部 ZIP，在第一条命令末尾加 `--offline` 即可离线复现。脚本按自身位置解析文件，可将本目录连同 `fresh/` 一起复制并从任意路径运行。

```sh
python3 -B build.py
python3 -B verify.py
python3 -B fresh/build.py
python3 -B fresh/verify.py
```

后两条命令无需联网。`fresh/build.py` 读取父目录脚本下载的 `raw/` 和共享的 `sources.lock.json`，也接受 `--raw /path/to/raw` 指定其他原始压缩包目录。追加集的清单与来源记录位于 `fresh/`。解析任一清单里的 `csv` 字段时，以该清单所在目录为基准。`fresh/verify.py` 读取两份来源记录核对原始文件、哈希及取样范围，再用 SQLite 独立校验追加题答案。

如 macOS 的 Python 未使用系统证书包，可在命令前设置 `SSL_CERT_FILE=/etc/ssl/cert.pem`。下载时逐项比对快照 SHA-256。上游文件如有变化，脚本会中止。所有 CSV 使用 UTF-8、逗号分列及 LF 换行。窗口均按源文件顺序获取，行号从第一条数据起算。原始记录数排除替代格式、重复折表、汇总副本和逐行配套表。得土安城市用电年度数据按 CSV 实际解析得到 52,416 条，UCI 页面所列 52,417 恰与包含表头的文件行数相同。EPA 的小时文件会定期刷新，当前锁定的版本对应目录标注日期 2026-06-25，原压缩包可用于离线复现。各源具体口径与改动保存在 provenance.json。

## 使用

- sources.lock.json 固定每份源数据的 URL、DOI、作者、更新时间、快照日期、授权和 SHA-256。八份 UCI 数据按各自数据页的 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 条款标注。燃气轮机数据按 UCI 的标题与年份署名。EPA [说明](https://www.epa.gov/outdoor-air-quality-data/do-i-need-request-permission-use-monitoring-data-and-graphics-airdata)将 AQS 环境监测数据归为公共领域。
- provenance.json 包含原始及处理后行列数、处理步骤、列名和测试表 SHA-256。CSV 不含答案列。
- manifest.json 保存问题、相对文件路径、标准答案和逐键绝对误差。整数必须精确，非整数允许 0.0001。每次只传递一份 CSV 和相应 question。避免将清单、脚本、标准答案或其他表提供给被测模型。
- build.py 直接对原始表投影并计算标准答案。verify.py 仅用读回的测试 CSV 和独立 SQLite 查询交叉核对每个结果。先开发调试，再固定实现运行保留集。若依据保留集测试结果继续调试，应将复测标为已知任务回归。

## 对照计分

两端固定相同模型，使用全新会话，轮换先后顺序。每次仅向一端提供对应文件和原题。保存每题两端的首个结果，含失败和超时。每行一个 JSON 对象，字段为 `id`、`agent`（`nexo` 或 `codex`）、`sha256`（原 CSV 字节）、`questionSha256`（原题 UTF-8）、`status`（成功为 `completed`）、`elapsed`（秒）和 `answer`（原始回答字符串）。

运行 `python3 -B score.py runs.jsonl`。只有完整、无重复键且各项数值均符合误差要求的 JSON 回答才得分。时延仅对双方均通过的同一批题取中位数。
