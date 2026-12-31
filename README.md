# Nexo

**给课题组和工程团队的 AI 研究工作台。** 核对实验数据，追溯每次调整的理由，让下一位研究者从上一次的发现接着做。

## 试一个问题

> 实验保持率是 80%，论文报告了 90%。这 10 个百分点的差距能归因于材料吗？

在 Mac 的新聊天里打开 **＋ → 试用示例数据**。Nexo 会核对循环数据和论文原页。两组测试的截止电压分别是 4.3 V 和 4.5 V，仅凭这组结果无法判断材料优劣。

![Nexo 使用合成示例核对实验和论文的测试条件](docs/images/cycling-comparison.png)

## 开始使用

已配置本机运行时的 Mac 可双击 [启动调试.command](启动调试.command)。在「设置 → 模型与连接」中选择 ChatGPT 套餐，或离线试用内置示例。

通过 **＋ → 研究交接** 整理实验经验、复核组会上的猜想，或按批次复盘工艺。

## 开发入口

仓库包含 macOS、Windows、[PalmProf 移动端（iOS 和 Android）](mobile/README.md)及共享核心。桌面运行时和签名材料需另行配置。使用 Node.js 24 即可运行基础离线检查。

```sh
node --test shared/tests/provider-stream.test.cjs shared/tests/static-contract.test.cjs
```

[使用与开发指南](docs/guide.md) · [参与开发](CONTRIBUTING.md) · [科研评测](benchmarks/scientific-reasoning/README.md) · [产品愿景](docs/nexo-lab-vision.md)
