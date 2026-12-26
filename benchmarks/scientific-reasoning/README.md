# 科研数据推理对照测试

共 39 道题。开发集 6 题、组合分析 3 题，另有 [30 道留出题](heldout/README.md)。每次只提供一张 CSV 和一道中文问题。每题同时检验计算和科学解释，包括分层比较、时间留出验证、观测依赖和反例。原始来源与 [数据表测试](../research-tables/README.md) 部分相同。两套测试使用不同问题，可能共享原始观测。

另有独立的 [100 道科学决策题](../frontier/README.md)，覆盖工业工程、自然科学和应用系统，使用新来源和双评审盲评规则。

## 分组

| 题组 | 题数 | 按题累计行数 | 生成脚本 |
|---|---:|---:|---|
| 分层、外推与配对 | 6 | 655,895 | [build.py](build.py) |
| 组合分析 | 3 | 21,341 | [composite.py](composite.py) |
| 留出测试 | 30 | 1,358,811 | [heldout/build.py](heldout/build.py) |

三组分别生成清单，使用同一评分器。按题累计行数包含重复观测。公开题目一经用于调试，应单列为回归，不再计入新题成绩。

## 生成和校验

以下介绍前六题。组合分析运行 `python3 -B composite.py`，默认输出到仓库下的 `build/science/second/`，含来源说明的脚本可用 `--offline` 复核已生成的数据。

在当前目录使用 Python 3.9 或更新版本的标准库。

```sh
python3 -B build.py
```

默认输出到 `corpus/`。已有原始压缩包时可完全离线运行。

```sh
python3 -B build.py --offline --raw ../research-tables/raw --out corpus
```

- `archives.py` 只下载五个指定来源，核对共享的 [快照清单](../research-tables/sources.lock.json) 中的 SHA-256。上游文件发生变化时停止。离线重建需保留对应 ZIP。
- `build.py` 保持源文件顺序，检查观测键唯一、来源文件互斥、列数、行数和大小。输出 CSV 使用 UTF-8、逗号和 LF。空白表示缺测，数值零保留。
- `reference.py` 读回每张 CSV，先按定义计算，再用独立的 SQLite 查询复核。回归分别使用中心化求和与原始矩估计。整数需完全一致，浮点交叉检查绝对误差不超过 0.0000001。
- `manifest.json` 含相对路径、原题、数值答案、逐项绝对误差、人工评审要点及文件和问题哈希。`provenance.json` 记录来源、作者、许可、版本、原始 URL、压缩包哈希、成员文件、取样规则和结果哈希。两份文件均位于输出目录。

## 数据与改动

下列 UCI 数据由原作者按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可公开。仅投影相关列，并按照下表处理。EPA 将其环境监测数据标为[公共领域](https://www.epa.gov/outdoor-air-quality-data/do-i-need-request-permission-use-monitoring-data-and-graphics-airdata)。

| 题号 | 来源与署名 | 行数 | 处理规则 |
| --- | --- | ---: | --- |
| q01 | [Superconductivity Data](https://doi.org/10.24432/C53P47)，Kam Hamidieh，2018 | 21,197 | 按 82 个原始字段完全匹配去除 66 条重复记录，保留首次出现的原始行号。质量列取组成加权平均原子质量。|
| q02 | [Steel Industry Energy Consumption](https://doi.org/10.24432/C52G8C)，Sathishkumar V E、Changsun Shin、Yongyun Cho，2021 | 35,040 | 全年时段，时间戳保留原值。|
| q03 | [Gas Turbine CO and NOx Emission Data Set](https://doi.org/10.24432/C5WC95)，UCI，2019 | 36,726 | 合并 2011 至 2015 年表。按 11 个原始字段完全匹配去除 7 条重复记录，保留年份及年表原始行号。|
| q04、q05 | [Beijing Multi-Site Air Quality](https://doi.org/10.24432/C5RK5G)，Song Chen，2017 | 各 210,384 | 按嵌套压缩包内文件名排序，前六站与后六站分别成表，站点互不重叠，各站保留完整时间序列。|
| q06 | [Air Quality System](https://aqs.epa.gov/aqsweb/airdata/download_files.html)，美国环境保护署 | 142,164 | 1980 年二氧化氮逐时数据中州代码为 42 的全部记录。仪器编号连接州、县、站、参数和观测序号，使用当地日期和小时。|

这里的行数指按上述规则得到的不同源记录。相邻时间、相近站点或同一材料族的观测可能相关。材料题的分组阈值经探索后选定，适合用来检验汇总解释，不能据此宣称验证了预先登记的科学假设。

## 评测约定

每次使用全新会话，只给受测方对应的 `csv` 与 `question`，保留原始回答及失败记录。应将源包、清单、参考代码和评审要点放在受测方无法读取的位置。

数值和解释分开评审。回答应为一个 JSON 对象，包含题目指定的全部数值键和一个非空中文字符串 `diagnosis`。拒绝额外键、重复键、非有限数值和以字符串表示的数字。29 项数值中，整数须精确匹配，其他量容许 0.0001 的绝对误差。逐题全部数值通过才算该题数值通过。

建议隐去作答方身份后评审解释。每题三个要点分别记 0 或 1 分，共 18 分。以科学含义为准，接受等效设计和合理的替代假设。缺乏依据、与数据相矛盾或仅复述问题的要点不得分。题目不要求唯一实验方案。单独报告数值与解释结果，并说明是否曾根据这些题目调试。

## 离线计分

将每次运行的第一份结果保存为 UTF-8 JSONL，每行一个对象。建议事先将受测方随机标为 A、B，并将对应关系单独保管。计分器对所有标签使用同一规则，不识别产品。以下命令在当前目录运行。

```sh
python3 -B score.py runs.jsonl --manifest corpus/manifest.json --agents A B
python3 -B test_score.py
```

- 每行包含 `id`、`agent`、`status`、`answer`、`sha256` 和 `questionSha256`。前两个字段标明题号和受测方标签，`answer` 是原始回答字符串。两个哈希分别对应 CSV 原始字节和问题的 UTF-8 字节。可附加 `elapsed` 记录秒数，耗时不影响得分。
- 指定 `--agents` 时，某组即使没有任何记录也计入分母。省略时从文件推断标签。每个标签都以完整清单为分母。缺失、状态非 `completed`、哈希不符或回答结构无效时，该题无分。数值类型错误或超出容差时，仅相应数值项不得分，整题判为未通过。
- 清单与题目或 CSV 哈希不一致、JSONL 本身损坏、出现未知题号、未声明的标签或同题同标签重复提交时，整次计分中止并返回非零退出码，不筛选较优答案。
- 标准输出为 JSON。`agents` 下每个标签的 `numbers_correct` 和 `numbers_total` 表示数值单项得分与总数，`tasks_correct` 和 `tasks_total` 表示整题得分与总数。`cases` 按题号列出判定原因和正确的数值键。程序仅检查 `diagnosis` 是非空字符串。人工评审时应另行随机排列解释原文，隐藏作答方和机器得分。
