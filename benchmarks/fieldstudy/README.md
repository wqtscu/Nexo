# 科学决策复算实验

本阶段检验两份独立生成的计算方案能否帮助识别方法分歧、解释机制并设计可证伪的现场验证。上阶段的[初测](../frontier/README.md)、[复验](../confirmation/README.md)、[留出](../replication/README.md)已结束并分别保留。旧题只能做回归。本实验在新算法开发时独立出题，一次评测全部 100 题。不得重抽、改分或将已知错题回放并入新题成绩。

| 分组 | 数量 | 数据与使用说明 |
|---|---:|---|
| 工业工程 | 35 | [工业](industry/README.md) |
| 自然科学 | 35 | [自然](nature/README.md) |
| 应用系统 | 30 | [应用](systems/README.md) |

## 预先确定的比较方法

1. 三位出题人各编一组，不能查看产品代码与对照结果。每题给一份 CSV 和一个独立中文问题。问题包括可复算的定量结果、科学或工程决策、机理与替代解释、可以否定建议的验证。参考数值独立复算。冻结程序和评分方法后核对来源、题面及文件指纹。不能证明预训练时未见过公开数据。
2. 用相同订阅和 GPT-6.2-Sol。Nexo 使用桌面对话服务，对当前表格只授权一次隔离计算。Codex 使用官方 CLI、只读沙箱、临时空目录，禁用检索、记忆和子代理。两端的题面与表格字节相同，互相看不到回答。每题 300 秒，不计发题前的联网检查。只允许空答的传输故障最多重连两次。保留首次与最终答卷，所有题都在分母中。使用各自产品默认工具和推理配置，不约束为相同模型调用数。
3. 沿用[数值检查和匿名双评](../frontier/README.md#盲评)。两位未编写该组的 AI 评审各自逐项判定，随机调整答案顺序，接受等效推理和等效验证。整题通过要求所有数值正确且四项科学判据均获双方认可。分别报告整题通过、科学判据、数值全对题数、正确字段数和耗时。区间按同源题成组，在三个领域内配对重抽样 10,000 次。
4. 总体及三个组整题通过数均须严格领先、科学判据总分更高、数值全对题数不低于对照，才算本组达到各项目标。若差值区间跨零或触零，不推断该项在新数据源上稳定领先。研究问题和数据不同，不能把跨轮差异解释为某一改动的因果效果。新题公开后只供回归。

## 复现

仓库根目录下执行。缓存完整后，生成器加 `--offline` 可离线复建。核对清单后先将每组 CSV、清单和来源记录复制到独立只读目录。向被测程序提供单独的问题和数据，保密其余内容。

```sh
python3 -B benchmarks/fieldstudy/industry/build.py
python3 -B benchmarks/fieldstudy/nature/build.py
python3 -B benchmarks/fieldstudy/systems/build.py
python3 -B benchmarks/frontier/evaluate.py validate --root build/fieldstudy
```

重建前三轮数据后，可用 `python3 -B benchmarks/frontier/check_split.py --root build/fieldstudy --prior build/frontier build/confirmation build/replication` 比较来源、题面和 CSV。随后按[首轮说明](../frontier/README.md)执行 `mask` 和 `score`，均指定 `--root` 为本次只读快照。
