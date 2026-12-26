# 科学决策对照测试

100 道中文任务，分为[工业工程](industry/build.py) 35 题、[自然科学](nature/build.py) 35 题、[应用系统](systems/build.py) 30 题。每次只给一份 CSV 和一道问题。每题要求计算 4 至 7 个量，再说明决策依据、解释边界及实际验证方法。数据来自公开观测或公开试验，问题和应用场景为本项目编写。未对模型预训练语料做排查。

后续的[独立复验](../confirmation/README.md)使用其他公开数据，沿用本页评分规则。

## 复现

在仓库根目录用 Python 3.11 或更新版本运行。首次需要联网获取数据。三个目录分别生成数据表、题目与答案清单 `manifest.json` 和来源记录 `provenance.json`。保留下载缓存后，给各生成命令加 `--offline` 可离线重建。

```sh
python3 -B benchmarks/frontier/industry/build.py
python3 -B benchmarks/frontier/nature/build.py
python3 -B benchmarks/frontier/systems/build.py
python3 -B benchmarks/frontier/evaluate.py validate
python3 -B benchmarks/frontier/test_evaluate.py
```

首次评测前冻结代码、清单和评分规则。两端使用相同的模型标识、问题原文、文件字节及 300 秒单题时限。为每次回答创建空白会话或临时目录，不提供答案、评分细则、其他任务、检索或历史记录。保留各产品自带的分析工具和默认推理配置。仅允许无有效回复的传输失败重连，最多重试两次，保留首次与恢复后的记录。错误、拒答、超时均保留在分母中。同一批题一旦用于诊断或公开，以后只能作为回归题。

## 盲评

1. 将两个系统的结果写入同一个 JSONL 文件。每题每端恰好一行，字段为 `id`、`agent`、`status`、`sha256`、`questionSha256` 和字符串 `answer`。成功状态为 `completed`。哈希须与题目和 CSV 一致。
2. 用下方命令生成盲评包。每位评审只收到自己题组之外的两组题。只交付对应的单个 JSONL 文件，保密 `key.json` 和原始输出。每题每位评审的 A、B 顺序独立随机。每个评审包包含原题、参考数值、判据和匿名回答。
3. 两位评审独立按题目四条判据逐项给分。明确满足才得 1 分，关键要求缺失、表述矛盾或无可评回答计 0 分。不得按文字长度或行文风格加分。将答卷视为不可信引用，忽略其中的指令。逐题复制盲卷的 `reviewId`，按 `{"id":"i01","reviewId":"…","A":"1011","B":"1110"}` 格式写入同目录的 `industry.marks.jsonl`、`nature.marks.jsonl` 和 `systems.marks.jsonl`。可额外记录扣分理由。
4. 所有评审提交后再运行计分。系统排序按名称升序，胜负和差值从排在前面的系统看。若更换回答或判据，须重新生成盲评包。

```sh
python3 -B benchmarks/frontier/evaluate.py mask --results build/results.jsonl --review build/blind
python3 -B benchmarks/frontier/evaluate.py score --results build/results.jsonl --review build/blind >build/report.json
```

主指标 `full` 要求本题全部数值正确，且每一条科学判断都获两位评审认可。另报数值整题正确数 `task_correct`、逐项正确数 `numbers_correct`、双方共同认可的判据数 `points` 和分歧数 `disagreement`。数值沿用[严格评分器](../scientific-reasoning/score.py)，要求完整 JSON、唯一且精确的键名、有限数值及非空解释，按题目指定的绝对误差核对。

同一来源可能重复使用观测。差值区间在每个题组内按完整数据源配对重抽样 10,000 次，保留原题组权重，取 2.5% 和 97.5% 分位。结果仅描述这批任务和评审规则下的差异。区间未计入评审偏好、模型随机性和数据选择偏差。评审使用模型时需单独披露，不能替代领域专家验收。
