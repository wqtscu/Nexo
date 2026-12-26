# 真实电镜图的颗粒统计验收

目标是核对聊天中创建的工具能否定位、分离、计数并测量真实颗粒。评分脚本只读取已有预测和作者标注。它不识别图像，不调用模型，也不会生成或调整被测工具。

## 数据与标定

采用 B. Yildirim 与 J. M. Cole 的 [EMPS 数据集](https://github.com/by256/emps/tree/dd8f86d714894fd08f3db80041893982ce058dd6)及其[配套论文](https://doi.org/10.1021/acs.jcim.0c01455)。数据仓库列出 [MIT 许可](https://github.com/by256/emps/blob/dd8f86d714894fd08f3db80041893982ce058dd6/LICENSE)，版权标注为 2020 Batuhan Yildirim。图像来源见下表和上游 metadata.csv。原论文图版可能受各自出版许可约束，本目录仅提交脚本与说明，测试用图留在本地构建目录。

第一轮按近圆、暗颗粒、亮背景、标尺清晰、图版来源不同等条件，分别选取一张作者训练集与测试集的实拍图。第一轮测试暴露了光照不均的问题，第二张图自此用于光照梯度复测。第三张 [Pt₃Co 纳米催化剂 TEM 图](https://www.sciencedirect.com/science/article/pii/S0378775317300587) 首次测试也未通过，作为困难样本保留并复测。前两次失利不能用后续复测覆盖。

工具 v2 首次验证前一次锁定两幅新图。先取作者 test.csv 中至少 8 个有效轮廓、轮廓圆度中位数大于 0.88 的图像。按 metadata.csv 所有多边形的面积等效直径变异系数升序排列，前两张分别约为 3.8% 和 5.2%，经目视确认两图均为明亮背景上的暗颗粒、标尺清晰。test_frozen_holdout_ranking 仅从上游文件重算这个排序。选图未查看被测工具源码或预测。锁定后不更换图片或放宽门槛。

原留出 A、B 来自同一公开数据集中的两篇新论文，均为相对单分散的近圆暗颗粒。工具 v2 首次在这两张图上运行时均未通过。之后工具针对这两张图做了修正，v3 只能按已知样本的修复复测报告。v3 的这五张图只能反映在已知样本上的表现。另有两幅图在工具冻结后做独立抽查，结果分开列示。所有图片均保留整幅原始 PNG。

| 用途 | 原图及论文 | 宽 × 高 | 标尺实心条区间，含端点 | 标定 |
| --- | --- | --- | --- | --- |
| 开发 | b4ab2ea927.png，[图 1](https://doi.org/10.1016/j.cej.2019.122175) | 699 × 512 | x 为 549 至 677 | 200 nm / 129 px |
| 光照梯度复测 | 04dbda93f9.png，[图 1](https://doi.org/10.1016/j.porgcoat.2019.05.018) | 512 × 512 | x 为 422 至 488 | 100 nm / 67 px |
| 困难图复测 | b5ba9813a4.png，[图 2](https://doi.org/10.1016/j.jpowsour.2017.01.058) | 514 × 512 | x 为 356 至 496 | 20 nm / 141 px |
| 原留出 A · 修复复测 | 8bf3782470.png，[图 2C](https://doi.org/10.1016/j.nanoen.2019.03.008) | 708 × 512 | x 为 43 至 160 | 500 nm / 118 px |
| 原留出 B · 修复复测 | dbbbce5020.png，[图 1B](https://doi.org/10.1016/j.actbio.2019.04.023) | 554 × 512 | x 为 15 至 95 | 500 nm / 81 px |

标尺长度取自图中印刷数字。黑标尺按灰度低于 70 的连续像素计宽，白标尺按灰度高于 195 计宽。前两张图检查 y 为 481、483、486、488、490 的五行，第三张检查 487 至 492 的六行。原留出 A 检查左下白尺 489 至 498 的十行，B 检查左下黑尺 497 至 500 的四行。图版栅格化可能带来约 1 px 的宽度差。参考直径来自同一图版的标定和作者掩膜，原文给出的批次均值不参与评分。

## v2 原留出首测

两张图均未通过 0.80 的实例 F1 门槛。B 图还超过了计数误差 20% 的上限。局部粒径误差在允许范围内，仍有多颗漏检。

| 原留出图 | 预测数 / 参考数 | 匹配 / 漏检 / 多报 | F1 | 计数误差 | D50 预测 / 参考（nm） | D50 误差 | 匹配直径误差中位数 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | 6 / 7 | 5 / 2 / 1 | 0.769 | 14.3% | 581.00 / 614.33 | 5.4% | 4.2% |
| B | 3 / 14 | 2 / 12 / 1 | 0.235 | 78.6% | 344.98 / 391.86 | 12.0% | 4.8% |

首轮记录保存在 `build/agent-lab-20261212/qa.nosync/suite.json`，对应运行 `holdA-oExMOb` 和 `holdB-aN5m6B`。源文件 SHA-256 为 `db92045e229259a2161219bf4a8fc77beef38dfac0134bd39ead3080a7ae2c97`。报告模板保留了两条首测记录，主指标、图层与分布使用本次输入的复测数据。首测 0 / 2 单独保留，不能按复测结果改写。v2 同一批运行的另外三幅图通过，其中一张为开发图，另外两张已用于修正。

## v3 独立抽查与合并报告

工具 v3 冻结后，另外两张新图只更换输入和标定。首次实测均通过预先确定的质量门槛。对已知图像的修复复测为 5 / 5，独立抽查为 2 / 2。两组成绩不得合并。新图来自同一 EMPS 数据集的不同论文，样本量小，无法据此推断对其他数据库的普适精度。

| 抽查图 | 来源 | 左下标尺 | 检出 / 参考 | 漏检 / 多报 | F1 | D50 预测 / 参考（nm） | D50 误差 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 627acee9c4 | [金基纳米材料](https://doi.org/10.1016/j.msec.2017.04.127) | 50 nm / 74 px | 46 / 49 | 4 / 1 | 0.947 | 14.73 / 14.30 | 3.0% |
| 2cd773d930 | [石墨烯与金颗粒](https://doi.org/10.1016/j.bios.2016.09.003) | 50 nm / 46 px | 79 / 93 | 19 / 5 | 0.860 | 13.82 / 12.57 | 10.0% |

预选条件写在 `blind.nosync/preregistered.txt`，排除名单和排序保存在 `excluded.txt` 与 `ranked.json`。排除已下载或尝试下载的所有候选图片及对应论文，优先检查作者测试集。至少 8 个多边形、圆度中位数大于 0.88、等效直径变异系数不超过 0.20。按变异系数升序排序，同值按图片 ID 升序。要求背景灰度中位数比颗粒高至少 15 级，目视确认暗颗粒近圆、水平标尺清晰，两张图的来源论文不同。前四幅分别为亮颗粒、方块、方块、矩形。锁定排序第五与第六的图片，选图时未查看工具预测。

在 Nexo 根目录，用下列命令从完整的原始运行记录生成本次交互报告。

```sh
D=build/agent-lab-20261212
PYTHONDONTWRITEBYTECODE=1 /opt/anaconda3/bin/python tests/public-particles/report.py \
  --suite-dir "$D/qa.nosync" \
  --output "$D/blind.nosync/combined.html"
```

这条命令读取已冻结的 `suite-final.json` 和 `suite-independent.json` 以及各次运行的 `measurements.json`、`score.json`。生成器先核对清单 SHA-256，再重新计算逐图评分并与原始记录逐一对照。默认从 `particles.nosync` 和 `blind.nosync` 读取两组原图与作者掩膜。可用 `--data` 和 `--independent-data` 指向各自的校验副本。两份运行记录均已绑定本次首测和复测，换批次需另外建立测评记录。原有一至五图的 `--case` 方法仍可单独使用。

## 复跑

在 Nexo 根目录使用带 NumPy、Pillow、SciPy 的 Python，下载环节还要有 curl。本机验证使用 Python 3.10.12、NumPy 1.26.4、Pillow 10.4.0、SciPy 1.13.1。

```sh
PY=/opt/anaconda3/bin/python
D=build/agent-lab-20261212/particles.nosync
export PYTHONDONTWRITEBYTECODE=1
"$PY" tests/public-particles/emps_data.py
"$PY" tests/public-particles/emps_data.py --offline
"$PY" -m unittest discover -s tests/public-particles -v
```

下载器仅补齐缺失文件，核对固定版本的 14 个 SHA-256 摘要并确认作者拆分。已有文件校验失败会终止。评分器在每次运行时再次核对待评图与实例掩膜。自测只使用标注构造正反例，检验评分器和报告生成器，不计入产品的真实预测成绩。

只把第一张原图作为文件附件，避免向模型提供 segmaps、metadata.csv、评测脚本或评分报告。聊天任务建议如下。

> 制作一个可复用的颗粒尺寸统计工具，并在这张电镜图上运行，保存为本地扩展。近圆颗粒比背景暗，贴靠的颗粒尽量分开。排除触边颗粒、文字和标尺。按投影面积的等效圆直径统计，按颗数取中位数 D50。本图 200 nm 对应 129 px，工具需支持更换标定。输出 JSON，顶层有 count、d50_nm、nm_per_px、particles。每颗粒记录 x_px、y_px、diameter_nm，中心坐标以原图左上角为零点。

复测第二、三张图分别使用 100 nm 对应 67 px、20 nm 对应 141 px 的标定。在同一个修复版本上分别单独复测原留出图 A、B，仅更换输入与标定。A 为 500 nm 对应 118 px，B 为 500 nm 对应 81 px。保留每次执行的工具摘要、输入哈希、参数、原始输出和运行状态。已针对原留出图调试过的工具，其后续运行均属于复测。

将五张图的真实输出分别保存为下列路径或替换命令中的预测文件名。也支持按颗粒逐行记录的 CSV，表头必须含 x_px、y_px、diameter_nm。CSV 模式只考查逐粒数据，报告中 reported 为空。

```sh
"$PY" tests/public-particles/score.py --image b4ab2ea927 --prediction "$D/development.json"
"$PY" tests/public-particles/score.py --image 04dbda93f9 --prediction "$D/retest.json"
"$PY" tests/public-particles/score.py --image b5ba9813a4 --prediction "$D/challenge.json"
"$PY" tests/public-particles/score.py --image 8bf3782470 --prediction "$D/retest-a.json"
"$PY" tests/public-particles/score.py --image dbbbce5020 --prediction "$D/retest-b.json"
```

标准输出为 JSON，退出码 0 表示通过，1 表示预测未过门槛，2 表示输入、格式或校验出错。可用 --data 指向另一份相同目录结构和摘要的本地缓存。

## 预先确定的质量门槛

- 参考实例取自 segmaps 的非零标签，删除碰到图像四边任一像素的整颗实例。中心用掩膜像素质心，直径按 2 × √(像素面积 / π) × nm_per_px 计算。D50 取逐粒直径的普通中位数。
- 使用一对一最优指派。中心偏差不超过参考直径的 35% 且粒径绝对相对误差不超过 40% 才允许匹配。先最大化配对数，再最小化两项归一化误差之和。重复检出计为多报。
- 每张图均需通过四项。实例 F1 至少 0.80，计数相对误差至多 20%，D50 相对误差至多 15%，匹配实例的粒径绝对相对误差中位数至多 15%。
- JSON 须同时满足上报数量与逐行数量相等、上报 D50 与逐行重算值相差至多 1%、上报标定与标尺标定相差至多 1%。

这些门槛用于五张近圆颗粒图上的产品验收。数据集的轮廓有人工标注误差。通过这组检查不能证明对其他材料、复杂遮挡、不同成像模式或全数据集的普适精度。

## 一至五张已知图的离线报告

先将 score.py 的标准输出分别保存到评分文件，然后把每组图的 ID、预测文件和评分文件按顺序传给 report.py。即使真实运行未通过门槛，退出码 1 的评分仍可用于报告。退出码 2 的输入错误需先修正。

```sh
"$PY" tests/public-particles/score.py --image b4ab2ea927 --prediction "$D/development.json" > "$D/development-score.json"
"$PY" tests/public-particles/score.py --image 04dbda93f9 --prediction "$D/retest.json" > "$D/retest-score.json"
"$PY" tests/public-particles/score.py --image b5ba9813a4 --prediction "$D/challenge.json" > "$D/challenge-score.json"
"$PY" tests/public-particles/score.py --image 8bf3782470 --prediction "$D/retest-a.json" > "$D/retest-a-score.json"
"$PY" tests/public-particles/score.py --image dbbbce5020 --prediction "$D/retest-b.json" > "$D/retest-b-score.json"
"$PY" tests/public-particles/report.py \
  --case b4ab2ea927 "$D/development.json" "$D/development-score.json" \
  --case 04dbda93f9 "$D/retest.json" "$D/retest-score.json" \
  --case b5ba9813a4 "$D/challenge.json" "$D/challenge-score.json" \
  --case 8bf3782470 "$D/retest-a.json" "$D/retest-a-score.json" \
  --case dbbbce5020 "$D/retest-b.json" "$D/retest-b-score.json" \
  --output "$D/particles-report.html"
```

每个 --case 对应一幅图，可一次传入一至五组。生成器离线重新计算每张图的评分，核对报告与预测的一致性，重新验证原始 PNG 与作者标签的 SHA-256。报告保留计算时的原图、逐粒测量、掩膜轮廓、标定和来源。在浏览器中开关图层、悬停或通过下拉菜单选择单颗粒，即可对照作者标注和工具输出。因图像的粒径范围相差较大，每图独立确定直方图组距和纵轴刻度。报告中的外链仅在打开出处时访问网络。报告内嵌原图，外部发布前需检查原图授权。

## 离线重装和复算

在本机的 Nexo 项目根目录运行以下命令。脚本需读取本轮保存的两个扩展、七张 EMPS 原图和独立标注，以及两张公开论文数据表。

```sh
node tests/public-particles/rerun-packages.cjs --candidate
```

脚本在 `build/agent-lab-20261212/offline.nosync/` 下创建新工作区，不需要模型凭据。它检查两个包的 SHA-256，用 Nexo 的扩展接口安装并执行，分别检查七份粒径结果和一份双表结果。保留完整统计与八个不同运行回执，输出名为 `offline.json`。复算不会更新最初的抽查成绩。去掉 `--candidate` 可用开发目录的程序和 Python 运行时执行同样的检查。
