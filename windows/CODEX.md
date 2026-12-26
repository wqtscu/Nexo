# Nexo Windows 开发说明 · Codex 和 Dot 从这里开始

基线为 **0.63.6 x64 开发版**。目标是让研究人员在组会中能查到当时的疑问、证据、分歧和后续验证，并且能从结论返回原始记录。用户最新指定的任务优先。请从解压根目录工作，用 UTF-8 读取中文文档，先说明实际运行系统、可用运行时和收到的包。

| 看根目录 | 可以做什么 | 从哪里开始 |
| --- | --- | --- |
| 有 `CLOUD-SHA256SUMS` | 云端轻量源码。可改共享逻辑、Windows 界面和宿主源码，可跑独立 Node 测试。缺少完整资源、原生程序和运行时。 | 先读第 1、2 节。将补丁交回完整包。 |
| 有 `Nexo.exe`、`runtime`、`SHA256SUMS` | Windows 完整开发包。包含离线依赖、宿主源码、验证脚本和公开案例。 | 在 Windows x64 交互式桌面先做第 3 节，再按任务复测。 |

**证据边界**　交付前在 Apple Silicon 上交叉编译并验证过 117 项宿主策略。共享逻辑和模拟 WebView2 消息的 Chromium 页面做过回归。Windows 桌面、系统对话框、DPAPI、AppContainer、讲述人和中文输入法仍待实测。请区分通过、失败、受阻、未测，记录操作系统和证据。云端的系统与配额由宿主提供，请实际检查。

## 1. 收到任务后

- 先保留原 ZIP。如果有同名 `.sha256`，核对后再解压到新的短路径。保留一份未改的基线，只在开发副本修改。勿把本机其他同名仓库当成本版源码。
- 只读使用获准的原件，所有回归使用隔离目录。模拟样本须标明，不能当作真实实验结论。不要上传用户的聊天、密钥、工作区、原始实验数据或未经脱敏的日志。离线验证不需要登录、调用在线模型、开启录音或安装工具。
- 先按实际用户路径复现，用最小回归锁定根因，再修复并复测。不要为文件名、样本数字或单个截图写特例。改动 Windows 与共享层时保护 Mac 使用的字段和权限。保留文件指纹、版本、操作来源、撤销和失败恢复。
- 任务优先级按数据安全与结论正确性、任务能否完成、操作和视觉一致性排序。已有能力先查实现及测试。补齐一个用户流程后再扩大范围。临时文件放 `build/`，完成时只清理本次产生的临时副本。

## 2. Dot 云电脑上可立即执行的部分

在独立解压目录检查系统与工具。Node 建议使用 24.x，项目最低版本为 22.13。以下三组测试走本地逻辑，无需下载依赖、设置密钥或启动 Windows 程序。

~~~sh
node -p "process.platform + ' ' + process.arch + ' ' + process.version"
node --test shared/tests/research-progress.test.cjs shared/tests/compact-request.test.cjs shared/tests/table-compute.test.cjs
node --check windows/ui/research-space.js
node --check windows/ui/app.js
node --check windows/protocol.cjs
~~~

如有 `sha256sum`，修改前先在轻量包根目录运行 `sha256sum -c CLOUD-SHA256SUMS`。缺少 Node 时先做源码检查并说明限制。`research-space.test.cjs` 的两项集成测试需要完整 Python 环境。`dots-cycle.cjs` 也依赖完整运行时。精简包请勿运行安装器、`npm install`、打包或完整验收脚本。

**回传开发成果**　保存对原始轻量包的相对路径补丁，包含测试、新增和删除文件。可在空白的临时 Git 仓库中先记录干净基线，修改后仅暂存本次相关文件，再用 `git diff --cached --binary --output=../nexo.patch` 导出。不要推送、发布或传输整个工作目录。附上来源包版本、修改列表、复现条件、已跑命令、结果和仍需在 Windows 验证的操作。完整包接收方先在干净开发副本执行 `git apply --check ..\nexo.patch`，成功后再用 `git apply ..\nexo.patch`。如存在冲突，请对照两个包内的文件摘要，保留本地已有改动。

## 3. Windows 目标机先做基线

Windows 10/11 x64、本地 NTFS、普通用户、.NET Framework 4.8 和 WebView2 Evergreen。正式用的用户目录是 `%LOCALAPPDATA%\Nexo`，换解压路径仍可能访问同一工作区。先用验收脚本。手动打开 `Nexo.exe` 体验界面时使用独立测试账户。程序未签名，遇到系统策略拦截时保留提示并核查来源，勿关闭系统保护。

在解压根目录启动新的 PowerShell 会话。交互式替代入口为 `windows\Check-Nexo.cmd`，两种方式选一种即可。

~~~powershell
Remove-Item Env:NODE_OPTIONS, Env:NODE_PATH -ErrorAction SilentlyContinue
.\runtime\node\node.exe .\windows\acceptance.cjs
~~~

按终端输出进入 `%LOCALAPPDATA%\Nexo\qa\acceptance-*`，先看 `HANDOFF-STATUS.md` 与 `report.json`，再看同次的失败阶段日志。完整基线先校验文件摘要，接着执行 27 个阶段。失败和跳过分别报告。若原始包摘要不符，先核对解压和传输，不要手工篡改清单。开发中可单独跑下面的离线回归。

~~~powershell
.\runtime\node\node.exe .\windows\validation\dots-cycle.cjs
.\runtime\node\node.exe .\windows\validation\research-cycle.cjs
.\runtime\node\node.exe --test shared/tests/research-progress.test.cjs shared/tests/research-space.test.cjs shared/tests/compact-request.test.cjs shared/tests/table-compute.test.cjs
~~~

可选的离线验收页按当前解压包的清单生成。用浏览器打开生成的 HTML，加载同一包生成的 `report.json`。33 条人工检查逐项记录，自动检查不会代填人工结果。

~~~powershell
New-Item -ItemType Directory -Force .\build\review | Out-Null
Copy-Item -LiteralPath .\windows\端侧功能对照.md -Destination .\build\review\
.\runtime\node\node.exe .\scripts\build-windows-review.cjs . .\build\review
~~~

## 4. 优先验证的完整流程

1. **讨论和归属**　在名字相近的两个隔离项目中分别用 `/研究问题` 记录问题。通过侧栏 Dots → 跟进选中其中一个。项目不明确时应消歧，另一项目的未授权资料不应混入。
2. **证据和交接**　记录假设、支持证据、反例、失败原因、负责人、计划和下一步。发送 `/组会 完整项目名`。核对支持与反对、已知与待验证分别呈现。点击来源应返回正确对话。更改来源版本、撤销权限、取消定位 PDF 时要明确提示，禁止跳到其他文件。
3. **持续跟进**　查看简报不应自动启用定时任务。明确启用后连续检查两次，只提醒真实变化。标记已读，暂停后重启再恢复，确认撤销后原始记录仍在。现阶段跟进仅在 Nexo 运行期间执行。此处的 Nexo Dots 与接单的云端 Dot 相互独立。
4. **界面和操作**　侧栏保持稳定，Tools 独占右侧，运行中能查看 Dots。核查窄窗草稿、焦点、Esc、中文组合输入、明暗对比、系统缩放与讲述人。`windows/validation/reference/wide.png` 与 `compact.png` 是 Mac 上的 Windows 页面模拟截图，供布局参考。

## 5. 修改入口和重新打包

| 功能 | 优先定位 |
| --- | --- |
| 聊天、侧栏、跟进面板 | `windows/ui/app.js`、`shell.js`、`research-space.js`、`style.css` |
| 研究问题、活动、权限与来源 | `app/research/` 下的 `knowledge-service.cjs`、`knowledge-store.cjs`、`progress-service.cjs`、`research-progress.cjs`、`dots.cjs` 和 `chat-evidence.cjs` |
| 通信与原生确认 | `windows/methods.json`、`windows/protocol.cjs`、`windows/server.cjs`、`shared/server.cjs`、`shared/studio-core.cjs`、`app/runtime/native-dispatch.cjs` |
| 桌面宿主和隔离 | `windows/host/` 下的 `Program.cs`、`NodeSession.cs`、`Policy.cs`、`NativeDialogs.cs` 及 `windows/isolation/` |
| 验收与定位 | `windows/端侧功能对照.md` 第 33 项、`windows/HANDOFF.md`、`windows/host/README.md`、`windows/validation/` |

修改前核对方法白名单、对话状态与服务端校验。界面禁用按钮不能替代服务端权限校验。仅修改 UI 或共享代码时，可在完整开发副本直接复用已核对的宿主。

~~~powershell
.\runtime\python\python.exe -B .\windows\package.py --root . --out .\build\Nexo-Windows-dev.zip
.\runtime\python\python.exe -B .\windows\package.py --verify .\build\Nexo-Windows-dev.zip
~~~

若改 C# 宿主、账号或隔离组件，按 `windows/HANDOFF.md` 的「重建」一节重新编译三项并传入 `--native`。未获联网许可时先核对 SDK 缓存。开发说明源文件为 `windows/CODEX.md`，打包时自动生成根目录 `AGENTS.md`。最后从新包另行解压复跑基线，回报 ZIP 摘要、实际完成的测试、未解决项和回退方式。
