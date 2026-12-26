# 科学决策复验

[第一轮 100 题](../frontier/README.md)已用于定位故障，修正后使用另外 100 题进行确认。两轮分别报告，不替换首次成绩。题号只在本轮内唯一。

| 题组 | 题数 | 输入和许可 |
|---|---:|---|
| 工业工程 | 35 | [来源说明](industry/README.md) |
| 自然科学 | 35 | [来源说明](nature/README.md) |
| 应用系统 | 30 | [来源说明](systems/README.md) |

沿用第一轮的时间上限、传输失败处理、数值评分和双评审盲评规则。主指标为全部数值和四条科学判断同时通过的题数。另按题组检查整题通过数、数值全对题数、正确数值字段数和科学判断分数。耗时单列。若某组整题仍落后或数值、解释指标有明显短板，整体领先也不能据此宣称全面领先。

## 复现

在仓库根目录依次运行。首次取数后可加 `--offline` 使用匹配的本地缓存。评测前先核对题目与数据的指纹，将三组清单、来源记录与 CSV 复制到独立只读目录。每次给被测系统的上下文只包含该题题面和对应的单个 CSV，不发放清单。

```sh
python3 -B benchmarks/confirmation/industry/build.py
python3 -B benchmarks/confirmation/nature/build.py
python3 -B benchmarks/confirmation/systems/build.py
python3 -B benchmarks/frontier/evaluate.py validate --root build/confirmation
```

拿到两端输出后按第一轮说明执行 `mask` 和 `score`，均带上 `--root build/confirmation`，并使用新的结果文件和盲评目录。对照时任何一组清单或输入散列变化均应停止，并核对封存版。公开题库后再次运行只能检验回归。

[第三轮独立留出](../replication/README.md)使用另一批新来源。生成三轮数据后可用下方命令核对最新一组与前两组的来源、题面及 CSV。检查会归一化题面的空白、大小写、字符宽度和 UCI 数据集地址，核对来源名、标识和文件指纹。不同网址下的近似数据、语义改写和预训练重叠仍需另行判断。

```sh
python3 -B benchmarks/frontier/check_split.py --root build/replication --prior build/frontier build/confirmation
```
