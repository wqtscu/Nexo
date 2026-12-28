# Nexo 使用与开发指南

Nexo 是本地科研工作台。用对话交代研究问题，附上数据，在结果中回看原始行、文献页和运行记录。Dots 可以在新数据到来后继续跟进。了解我们的[长期愿景](nexo-lab-vision.md)。

## 从上一次实验接着做

在 Mac 的新聊天中点「＋ → 研究交接」。选择「整理交接」「假设复核」或「工艺复盘」，写下问题。可以补充当时的取舍、异常、调整和适用条件。在项目聊天中可选定记录版本，或核对当前项目。先插入草稿，检查范围后再发送。保留交接指令时，工具只读，不会把回答自动写回项目。选择云端模型时，参与推理的资料仍会发给模型。

给单份 CSV 或 TSV 提问时，可明确要求按整表计算。例如「按整表统计 A 批次的有效样本数和平均容量」。支持的统计由模型选择列和方法，在本机对照文件指纹计算。展开「计算依据」可核对筛选条件和有效样本数。超出范围时会进入常规分析流程。

单份 CSV 需要自定义计算时，授权后在本机隔离执行，最多三次。模型可见问题、列名、字段统计、代码与汇总结果。涉及倍率时还会提供部分列的粗略数量级。请注明单位、时区和筛选边界，区分数据发布期与分析窗口。

对于输出要求清楚的复杂问题，Nexo 通常先计算，再用一次独立请求检查代码、解释结果。明确指定的数值字段由本机绑定。需要两份实现时，可写「请用两种方法独立计算并交叉核对」。复核中也可能追加第二种计算，受原授权次数限制。两份方案均有效时核对指定指标，发现分歧要说明原因。Mac 上不超过 1 MiB 的表格可并行执行两份计算。

在 Mac 或 Windows 展开「计算依据」查看输入、指标、代码和模型复核意见。重试次数不能证明两次独立计算已完成。复核仍使用同一模型。判断实验建议时，分别看什么观测能反驳解释、什么结果会改变决策。模型给出的验证方案仍需实测。

开发者可用七组各 100 道的科学决策题检查多步分析与实际判断，包括[初测](../benchmarks/frontier/README.md)、[复验](../benchmarks/confirmation/README.md)、[独立留出](../benchmarks/replication/README.md)、[决策复算](../benchmarks/fieldstudy/README.md)、[实验设计](../benchmarks/prospective/README.md)、[科学推理及用量](../benchmarks/clarity/README.md)和[科学判断与响应时间](../benchmarks/stride/README.md)。公开后均用于回归。用[公开数据表](../benchmarks/research-tables/README.md)核对数值计算，用[模拟涂布记录](../benchmarks/research-handoff/README.md)检查交接、版本和项目隔离。

## 先运行离线检查

使用 Node.js 24，在仓库根目录执行以下命令。基础检查不需要模型账号。

```sh
node --test shared/tests/provider-stream.test.cjs shared/tests/static-contract.test.cjs
```

这里提供 macOS、Windows 和共享核心的源码。预编译运行时、签名材料、本地工作区和安装包均未随源码发布。macOS 原生开发需要 Xcode、匹配的 Node.js 与 Python 运行时和签名身份，详见[科研工作台开发与回退](#科研工作台开发与回退)。

## 日常使用

以下入口适用于已配置好本机运行时的工作台。专业工具锁定工作流版本，结果保留输入指纹与运行凭据。

- 双击 [启动调试.command](../启动调试.command) 打开科研工作台。`npm run build:mac` 生成本项目运行的 `build/macos/Nexo.app`。
- 在 Mac 的空白聊天中点「＋ → 试用示例数据」。Nexo 会从合成循环 CSV 计算保持率，再读取教学 PDF 的指定页。结果卡先给出结论、两个保持率和会影响比较的条件差异，运行详情里可查文件名、原始消息和运行号。结果卡可直接打开引用的论文页和参与计算的原始行，展开「运行详情」可核对实验条件。
- 点侧栏的「Tools」，右侧整页显示工具库，保留原聊天和未发送的草稿。在「工具市场」按任务或文件格式检索，五个内置样例可离线查看。选择工具后在当前聊天里运行，参数按需展开。
- 从结果卡「建立方法」可以指定需要固定的参数。草稿留在当前对话，可发“测试工具草稿”“用附件试跑草稿”“保存工具草稿”。点「展开底层结构」才进入编辑器，查看代码、节点、结果说明和样例。已发布的工具可导出为 .nexoagent。
- 已安装工具可按名称组合，例如“合并工具「甲」和「乙」”。需要相同的输入、兼容许可与共同样例。也可以说“拆分工具「甲」，只保留 mean”，其中 mean 是输出端口。派生时复用相同计算并验证样例，保留原版。
- 在普通聊天说“创建工具”并说明输入和需要的结果。自动执行模式下，同一项目和记录中，单附件、格式与任务匹配且连续有成功依据时，第三次会尝试整理出可验证的本地工具或组合步骤。明确只需某个输出时，也会尝试拆去多余步骤。后续请求匹配版本与输入后可直接计算，不沿用上次的数值。
- 在本地版的普通聊天里，可以说“帮我做一个 CSV 均值工具，并运行这份附件”。Agent 用样例验收后调用该版本，结果卡保存输入指纹和运行凭据。若缺参数，直接回复“列名是 value”即可继续。同一任务可将一个工具生成的文件交给下一个工具。从聊天打开草稿可查阅代码和样例，说“把这个应用保存为本地工具”即可在重新验收后跨聊天复用。
- 在普通聊天里添加明暗对比清晰的近圆颗粒 PNG 图，说“做个颗粒统计工具，在附件上跑一遍，数颗粒并算中位粒径。标尺 200 nm 对应 129 px，保存到本地工具”。把示例标定改成图片实际标定。带标定和逐颗粒坐标的结果卡可切换面积等效圆、查看粒径分布。等效圆用于复核位置与大小，不代表真实轮廓。换图后可说“用上次的工具统计颗粒数和中位粒径”，并附新标定。详见[公开样本验收](../tests/public-particles/README.md)。
- 普通 Agent 任务中断后，出现「继续执行」时可点击或在原聊天发送“继续”。Nexo 核对附件、工作区和权限，并保留已有操作回执。若写入时中断且缺少回执，请先检查已保存的结果。
- 内置科学运行时固定为 Python 3.12.14。NumPy、SciPy、pandas、Matplotlib、scikit-learn、scikit-image、h5py、lmfit、SymPy 和 BM25 / FAISS 检索用库与传递依赖都在 [版本锁定清单](../requirements-verified.txt)。FAISS 接收已有向量，也可与 scikit-learn 的 TF-IDF 搭配。配套 Gradio 界面由独立的 Python 3.11.8 与 [锁定依赖](../requirements-gradio.txt) 提供，从 `work/gradio/bin/python` 或 `NEXO_GRADIO_PYTHON` 指定的环境启动。
- `npm run build:workflows` 生成可独立导入的 `.nexoworkflow` 与 `.nexotask` 文件，位于 `build/workflow-packages/`。
- 科研版文献库支持直接用中文查英文原页。构建时用 Python 3.12 运行 `scripts/prepare-multilingual-retrieval.py` 准备固定版本的 E5 模型，导入、建索引和检索均在本机完成。
- `npm run test:workflows` 测试共享版本、派生、验证和 Codex 接口。面向独立安装的使用与开发流程见 [工作流使用和接口](workflows.md)。

## 对话、记忆与续跑

- 指明本聊天已有的附件名，或已授权目录下的完整文件名，可以直接请求分析。多个同名文件需要补充相对路径。缺少权限时，从中断回复或输入框的加号选择只读文件夹。标为“继续分析”的操作会在原聊天和草稿未变时接着读取。可随时在文件夹菜单撤销。
- 普通聊天和 Dots 可以查找未归档聊天。指明主题、报告和页数，可以核对保存的 PDF 并返回原聊天与文件入口。聊天摘录不能替代文件核验。Dots 的跟进建议需要点击启用，只在 Nexo 运行时检查，可暂停、恢复或撤销。
- CSV/TSV 无表头时请在请求中注明，原始行号从 1 开始。生成报告时用 `report_pages` 按顺序提交图页。以图卡 PDF 的实读页数为准。图卡单击可打开大图，双击进入编辑。多表重绘有部分失败时，可发送“重试绘图”重跑未完成的参考图。

- 每轮结果末尾可以创建分支，在 Mac 上右键点最后一条回复可查看用时。可以在其他消息上右键创建分支，从消息下方复制原文，或输入 /fork 从最新消息分支。编辑已发送的消息时，发送会从该条之前另建对话，保留原来的问答。取消编辑会恢复未发送草稿。分支不接手运行中的任务、审批或共享可改草稿，旧图可编辑性取决于仍保留的版本。
- 粘贴时优先使用系统提供的文件引用或文件内容，只有文件名的纯文本仍作文本处理。历史默认每次加载约 80 条，保留完整轮次。可以查看更早消息或回到最新，搜索和归档继续使用完整记录。
- 在 macOS 本地版普通聊天中，把一个 Finder 数据文件夹拖入或粘贴到输入框，确认路径和任务后再发送。也可以直接粘贴带引号的完整路径。发送「可视化里面的数据，绘制电压容量曲线和循环容量保持率曲线」时，Nexo 可在本机处理最多 12 个新威 NDA/NDAX 文件。只读原件，跳过隐藏文件和符号链接，不授予长期文件夹访问权限。目录中的输入只在本轮读取，消息显示一个可展开的来源清单，不会把每个文件添加成聊天附件。手动选入的附件单独保留。
- 未指定圈次时，电压–容量图优先展示首个完整配对循环，保持率按各文件的首个完整配对循环放电容量归一化为 100%。仅静置的文件会单独说明。图表记录原文件名和 SHA-256，便于逐条核对来源。
- 直接告诉 Nexo “以后回答先给结论”。明确偏好、用户纠正以及反复出现的表达习惯可用于后续回答。分步示教可以从“我教你处理阻抗谱”开始，接着说明每一步和更正，最后说“记住这个流程”。同一研究范围只取最相关的两条。发送“查看教学记忆”“忘记第 1 条教学记忆”或“清空教学记忆”可管理这些方法和纠正。一次性要求可注明“这次”。
- 自动执行沿用文件授权和编辑锁。单个 Agent 每轮先有 24 次工具操作，在近期持续得到新结果时每次追加 12 次。自动执行的明确目标或批量任务上限为 120 次，其余为 48 次。对单图、组图、计算与工具运行会核对实际结果。相同调用无新进展时最多执行三次，缺关键输入或权限时暂停。

- 在本地 Mac 版指定 DM4 做原子列识别时，默认汇报一个有分区支持的主条纹方向。多个反射不代表多个晶粒。可要求“显示全部反射”“只保留主取向”或“给原始像素暖金染色”。工具只保存已运行验证的参数。数据库支持单帧灰度 DM4、TIFF、PNG，保留原图及可用标定，表格为逐行强度统计。
- 对已导入数据问规律或机制时，按当前项目的原文件指纹和已确认关联查实验记录。可识别主题会用预设公开术语查相关文献，自动执行模式最多为两篇匹配题录查找许可明确的开放全文。没有选库时才为匹配结果创建本聊天的文献库。可注明“仅本地”“不要查文献”或“不下载”。题录、下载状态和有页码的全文证据分别记录。

## 科研空间

侧栏的 Dots 打开持续对话。右上角「跟进」在聊天旁展开跟进、动态、记忆和对话。个人、课题组、单位分别保存记录。研究院所和高校都选择「单位」，新建课题组时可以选择所属单位，也可以独立建组。个人空间可直接离线使用。每台电脑各自建立的同名空间相互独立，多人连接同一个[单位服务](research-spaces.md)后才会看到共享空间。

在 **Dots → 跟进 → 研究进展** 选择问题或项目。个人空间可以离线使用，查看简报不会自动开始跟进。Windows 也从侧栏 Dots 进入。操作和独立复测见 [Windows 说明](../windows/README.md) 和 [Windows 验收](../windows/HANDOFF.md)。

1. 在项目聊天发送 `/研究问题 要验证的现象`，保留原消息和项目关联。也可在跟进面板里新建问题并选择项目。
2. 选中问题，在「记录进展或下一步」添加假设、证据、失败记录、决定、经验或验证事项。可以引用原对话、实验记录、数据集或文献题录。核查后记录结果，包括未能验证的原因。
3. 选择「跟进变化」，或在项目聊天说“每天跟进这个项目”。`/跟进项目 完整名称` 和 `/跟进问题 完整名称` 默认每小时检查。首次读取建立起点。有变化、来源读取失败或恢复时才生成动态。可以立即检查、暂停、恢复或撤销，撤销保留记录和历史动态。只在 Nexo 运行时本机检查，关闭时错过的周期会合并补查。
4. 组会前发送 `/组会 项目名` 或 `/研究进展 问题名`。项目聊天可以直接说“准备组会”。出现同名范围时先选择。旧版本证据标为待复核，复核前不计入当前支持或反对。数据集与实验的关联按已有记录展示，不按文件名推断。
5. `/研究动态` 查看近期变化。`/记住 内容`、`/回忆 关键词` 和 `/跟踪 关键词` 仍可用。仅在明确使用 `/结合记忆 关键词 问题` 时将匹配的个人记忆交给当前模型。个人跟进不发布到团队、不录音、不控制设备。详见 [科研空间](research-spaces.md)。

## 在聊天里使用 Agent 团队

只读团队任务因 Nexo 异常退出而中断时，可在原聊天说「继续」。Nexo 核对分工、权限和资料，复用已完成的节点及可核验的原页，再接续剩余步骤。

在 Mac 输入框打开「＋ → Agent → Agent 团队」，直接描述分工，或采用预设。展开「分工与模型」可逐个查看或调整总指挥、节点模型、职责、前置节点和工具版本。也可以直接说“配置团队：文献和数据分别处理，最后由复核节点检查来源”。保存后，在同一聊天里正常发送任务和附件。总指挥负责分工和汇总，独立节点可同时工作，后续节点可读取上游结果与运行凭据。展开聊天里的团队运行详情，可以查看每个节点的模型、分配到的指令、工具调用、产出及失败原因。

普通聊天可记录回复习惯，例如“以后回答先给结论”。在工具聊天中可以说“记住，以后保留两位小数”，或明确指定工具及其参数。本次任务指定的值优先。可在团队设置中查看和删除已记录的偏好。本地工作台还支持通过聊天修改已安装工具，检查草稿的节点和样例结果，并发布可复用的版本。

## 可选的历史样例

Windows 的完整历史验收会读取 11 组数据和 15 个工具包。公开源码省略天文、气候、地球物理三组原始数字及其对应工具包，保留[来源和校验信息](../resources/studies/index.json)。基础离线检查和 Mac 日常聊天无需这三组样例。

取得有权使用的相应历史版本后，可在本地恢复。参数可以单独使用。如果已持有对应的标准化 data.csv，可直接传入该文件，气候数据使用标准化文件时无需 --temperature。

```sh
python3 -B scripts/restore-studies.py --astronomy /path/to/Pantheon+SH0ES.dat --geophysics /path/to/geyser.csv --climatology /path/to/GISTEMP_annual_CI95.csv --temperature /path/to/GLB.Ts+dSST.csv
```

脚本在本机核对 CSV 和工具包的 SHA-256。更新后的源数据可能与历史版本不同，校验失败时请检查版本和行序。恢复的文件默认不进入 Git。

## 科研工作台开发与回退

本机试用从「应用程序」打开 Nexo。构建会沿用已安装版本的 Apple Development 签名。可以用 `NEXO_MACOS_SIGN_IDENTITY` 指定签名身份。

正式安装使用应用标识 `studio.voltfigure.native`。升级前确认旧应用的 `Contents/Resources/data-root.txt`，退出旧版并备份完整工作区。新版沿用已确认的原路径，包括历史路径的兼容入口。钥匙串按应用身份和服务商读取，设置会显示密钥来源或重新连接入口。

运行 `scripts/prepare-macos-isolated-qa.py --name <名称>` 准备独立验收目录。在该目录运行 `./run-qa.sh build` 和 `./run-qa.sh launch`。启动会核对新副本的签名，并等待旧版 Nexo 和测试执行器正常退出。也可运行 `./run-qa.sh launch <商店验收版路径>`。

真实数据验收用 `npm run test:data`。它从 `test-data` 读取「Neox test data」原件，验证 NDAX、Excel 选区、图片和导出，自动清理临时产物。可用 `NEXO_TEST_DATA` 指定该数据目录的绝对路径。Origin `.opju` 会被跳过。`npm test` 运行代码单测。聊天、项目和设置位于 `~/Library/Application Support/Nexo/native-data`。

### 多人协作

不同开发者用各自的 GitHub 和 Codex 登录，通过 [Fork 和 PR 协作](../CONTRIBUTING.md)。每个任务从官方 `develop` 创建独立分支。手机、桌面和共享逻辑在工单中分配负责人，跨端约定有变更时共同确认输入、输出和兼容性。多人不必共享一个 Dot、电脑账户或模型订阅。

### Windows 配套应用和离线试跑

「预览 Gradio 应用」和支持此界面的已安装工具使用单独的本地服务。计算仍在 Windows 科学运行时的 AppContainer 内进行。草稿按修订号回读，已发布版本按摘要匹配。关闭私密 WebView2 窗口时停止服务。其他电脑需单独准备界面依赖，普通聊天和「表单预览」无需该环境。

在 Windows x64 上用 Python 3.11 下载依赖后，即可离线安装。安装脚本核对 [锁定清单](../windows/gradio-runtime.json) 中的 CPython 包和每个 wheel 的 SHA-256，只写入新目录。默认使用启动 Nexo 的账户下的 `%LOCALAPPDATA%\Nexo\runtimes\gradio-6.8.0`。测试配置使用独立目录时，可通过 `--output` 指定新目录，并在启动前把 `NEXO_GRADIO_PYTHON` 设为其中 `python.exe` 的绝对路径。

```powershell
$source = 'build\gradio-source'
New-Item -ItemType Directory -Path "$source\wheels" -Force | Out-Null
Invoke-WebRequest -Uri 'https://api.nuget.org/v3-flatcontainer/python/3.11.8/python.3.11.8.nupkg' -OutFile "$source\python.3.11.8.nupkg"
py -3.11 -I -B -m pip --isolated download --only-binary=:all: --no-deps --dest "$source\wheels" -r requirements-gradio.txt colorama==0.4.6
py -3.11 -I -B -X utf8 windows/provision-gradio.py $source
```

在解压后的 Windows 程序目录中执行 `& .\runtime\node\node.exe --no-warnings .\windows\validation\workflow-app.cjs`。该项独立于常规离线验收，使用临时草稿和扩展检查匿名访问被拒、滑块、试跑历史、中文文件名上传、隐藏输出、CSV 下载和服务清理。原生窗口另测打开、计算、另存和返回。

### Windows 安装版与 GitHub 同步核对

推送后在干净的同名分支执行以下检查，保留本次 ZIP、同目录的 `.sha256` 文件和离线验收报告。路径替换成本机对应位置。

```powershell
python -B scripts/verify_windows_sync.py --archive <本轮ZIP> --installed <安装目录> --report <本轮report.json>
```

脚本对比当前提交、本地上游和 GitHub 同名分支。逐个核对 Git 中应随包交付的程序文件，按打包规则处理 Windows 说明文件和两个绑定原生程序摘要的模块。随后核对 ZIP、安装目录和验收报告中的清单摘要。它不读取应用账户、聊天或研究数据，也不自动提交、拉取或更新安装。打印的 JSON 可在本机留存。加 `--offline` 会跳过远端检查，省略 `--report` 会跳过验收记录核对，对应字段显示 `unchecked`。安装包验证不能替代 Mac 原生交互验收。

### Dot 协调云端开发与本地实测

每项任务只设一名开发负责人，日常 PR 选择 `develop` 作为目标分支。下方三端回执由 Codex 核对，Dot 负责安排会话和转交结果。

把以下任务交给同一个 Dot。每台电脑用单独的本地线程，Git 负责同步源码，三方用同一个 40 位提交号交接。这里只同步程序，研究数据和个人资料仍由各设备保管。

> 在仓库 wqtscu/Nexo 从 develop 开始，先读 AGENTS.md 和 docs/guide.md 的「Dot 协调云端开发与本地实测」。按我的需求在云端独立分支开发，每轮只交接一个已审查的提交。云端跑离线检查，分别请已连接的 Mac 和 Windows 在隔离目录检出同一提交实测。仅收集三个 JSON 回执。失败时说明失败阶段、复现条件和影响，修复后对新提交重新验收。离线设备标为待测。不要读取私人工作区、移动正式安装、自动合并、发布或在普通任务中调用真实密钥。最后汇报提交号、自动结果、人工待测项及回退方法。

**第一次连接**　在两台设备上的 ChatGPT 应用里，分别从同一个 Dot 的 Computers 入口允许访问。执行本地任务期间设备保持在线，应用保持开启。配置 Codex 云环境时选择该仓库和交接分支，需 Git、Python 3.10+ 和 Node 24。无需上传运行时、缓存或个人配置。仅在可信设备授权，随时可撤销。[设备授权](https://learn.chatgpt.com/docs/dots/computers-and-apps) · [任务如何交接](https://learn.chatgpt.com/docs/dots/tasks-and-memory)

**版本交接**　由 Dot 记录目标、允许的设备和数据范围、验收场景及提交号。按任务从交接分支创建 `codex/` 开头的开发分支。开发端在提交前执行 `git add -- <逐项审核的程序文件>`、`git diff --cached --stat` 和 `python3 -B scripts/repository_guard.py`。先审查新文件及历史，发现敏感内容立即停止传输。扫描覆盖暂存内容、常见密钥和本地路径，不能识别所有私密图片、文档和自定义格式。切勿把模型文件、实验原件、导出的聊天、系统凭据、演示录屏和原始日志放入 Git。

开发端用 `git rev-parse HEAD` 记录完整提交号。两台设备分别核对官方远端指向 `wqtscu/Nexo`，不要在交接记录中粘贴远端地址。以下以 Fork 的 `upstream` 为例，直接克隆官方仓库时改用 `origin`。

1. 验收尚未合并的 PR（含外部 Fork）时，按实际编号运行 `git fetch upstream refs/pull/42/head`。验收集成分支用 `git fetch upstream develop`。尚未开 PR 的任务从已核对的开发者仓库抓取对应任务分支。
2. 核对 `git rev-parse FETCH_HEAD` 与交接的 40 位提交号。若不一致，停止验收并重新确认版本。审查来源、各次提交和完整差异，尤其是脚本、工作流及文件访问权限。**未经审查的外部代码不得在本机运行。**
3. 审查通过后用 `git worktree add --detach ../nexo-qa <已核对的完整提交号>` 创建独立工作树。每次使用新的短路径，保留旧目录中的改动。进入新目录后运行下方命令，`REV` 使用交接提交号。脚本在 `build/dot/` 建立一次性 Git 快照，完成时清理。未跟踪文件不会加入快照。

**云端**　Linux 运行无密钥、无模型费用的检查。推送 `codex/**` 分支和创建 PR 时，仓库工作流也会按代码提交号运行。Actions 受仓库权限和额度限制，可直接在云电脑运行等价命令。

~~~sh
REV='<完整提交号>'
python3 -B scripts/dot_flow.py cloud --commit "$REV"
~~~

**Mac**　用本机的 Xcode 和已核对的 Apple Silicon 运行时。默认用当前检出目录的 `runtime/darwin-arm64`。独立工作树可令 `NEXO_MAC_RUNTIME` 指向原开发目录同名子目录。只在获得该批原件的读取许可且已审查此提交时使用最后一行，以此替代默认行。

~~~sh
REV='<同一提交号>'
export NEXO_MAC_RUNTIME='<本机 darwin-arm64 运行时的绝对路径>'
python3 -B scripts/dot_flow.py mac --commit "$REV"
NEXO_TEST_DATA='<只读测试数据目录>' python3 -B scripts/dot_flow.py mac --commit "$REV" --real-data
~~~

覆盖共享逻辑、临时凭据隔离、研究关联、Dots、Swift 数据库刷新及聊天界面测试。`--real-data` 额外执行本机的 `scripts/test-data.cjs` 原件校验。若需 GUI 验收，按本节上方的独立 Mac 验收流程测试。单测通过不能替代手动操作。

**Windows**　在 Windows x64 交互式桌面打开 PowerShell，Git 工作树放在短路径。使用原始完整开发 ZIP 作为离线运行时来源。保留未修改的 `Nexo-Windows-x64-0.63.6-Dots.zip`，SHA-256 为 `fa669b3a0948520a23b0e116fd7f87d4d408f9e823b8534d3cd964fa1bb53c7d`。该包单独保留，不随 Git 上传。使用 Git、Python 3.10+、.NET Framework 4.8 和 WebView2 Evergreen。

~~~powershell
$rev = '<同一提交号>'
$env:NEXO_WINDOWS_BASE = '<本地完整开发 ZIP 路径>'
py -3 -B scripts/dot_flow.py windows --commit $rev
~~~

脚本核对 ZIP，在临时目录取出三份未随仓库分发的示例 CSV，再按当前提交中的配方和摘要离线重建示例工具。应用和测试取自同一提交。只有版本、宿主和隔离源码与基准一致时才复用原生程序。若它们发生变化，请分别将 `NEXO_WEBVIEW2_SDK` 和 `NEXO_ZXING_SDK` 指向 `windows/host/build.ps1` 锁定的本机 WebView2 与 ZXing.Net 0.16.11 NuGet 包，再执行上述命令。宿主脚本会验证 SDK 摘要并编译。更换运行时版本需单独复核依赖与基准。桌面端运行 27 阶段验收，并核对本次报告的版本、清单和跳过项。原始诊断只留在目标机 `%LOCALAPPDATA%\Nexo\qa`。另按 [33 项工作流程](../windows/端侧功能对照.md) 进行人工验收。

**Codex 核查，Dot 汇总**　只交接 `build/dot/<提交号>/cloud.json`、`mac.json` 和 `windows.json`。将同次结果收齐到协调机该提交的工作树下。缺项、重复、提交不符、未完成和错误字段都会阻止全部通过。若要求本机数据验收，在汇总时追加 `--real-data`。回执用于核对进度，未提供设备签名，需核查来源。报告能证明的范围限于所运行的测试。Mac 上的 cloud 预演、Windows 交叉编译和人工体验分开记录。

~~~sh
D="build/dot/$REV"
python3 -B scripts/dot_flow.py summary --commit "$REV" "$D/cloud.json" "$D/mac.json" "$D/windows.json"
~~~

缺少某端时可以省略对应文件查看待测状态。失败后先在该设备核对失败阶段，未经脱敏不要回传日志。升级需要另行批准。回退时使用上个已验提交和保留的应用，原工作区不随源码回退。

**按需调用模型**　日常 CI 和三端离线检查均无需密钥。优先让授权本地设备通过应用已配置的系统凭据完成在线复测。云端需要真实模型时，使用以下独立入口。

- 专门建立 `nexo-model-qa` 受保护环境。仅允许受保护的 `main`，设置独立审批人，禁用自批。将只用于回归、可撤销且有预算上限的单个测试 Key 存入环境 Secrets。名称为 `NEXO_QA_DEEPSEEK_KEY`、`NEXO_QA_QWEN_KEY`、`NEXO_QA_OPENAI_KEY`、`NEXO_QA_ANTHROPIC_KEY` 或 `NEXO_QA_KIMI_KEY`。不上传个人主密钥。没有环境保护条件时保留在受信任的本地执行器。
- 经审查合入默认分支并开启保护后，在 Actions 手动运行 `Nexo controlled model check`，选择一个服务商和 `evidence` 或 `provenance`。工作流只在获批的固定步骤注入所选密钥，发一次固定的模拟科研判读请求，仅返回状态。此操作可能计费。推送、PR 和普通开发线程不会触发它。环境审批前必须核查本次实际提交的脚本、依赖和目标地址。
- 可信执行器也可以在其密钥管理器只为该进程提供相应变量后执行 `node scripts/dot-model-check.cjs --live deepseek evidence`。不通过聊天、命令行参数、源码、普通环境配置、构建日志或持久化文件传递密钥。不要向可自由改写脚本的开发代理开放生产凭据。若需其他请求范围，单独审查任务及限额。[GitHub Secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) · [Codex 云环境](https://developers.openai.com/codex/cloud/environments/)

### 聊天和研究工作区

首次绘制可识别的新图型会留下候选样式。后续同类图修改线宽、配色等外观时会逐项更新，保留其他参数。一次性调整可注明“仅这次”。提供参考图并应用，或修改后说「这版很满意」「就这样」，可以为同类图保留风格。在「绘图 Skills」可查看和删除记忆。复用时重新读取当前数据，不复制参考图的测量值。Excel 表头和结构匹配时可复用读法。

把原始导出的 PNG、SVG 或结果 JSON 作为附件发“溯源”。本机有匹配记录时可核对内容指纹。仅有文件自述时会提示尚未核实。组图按面板保留源文件和指纹，参考图与数据源分开。导出包中的 plot_data.provenance.json 单独记录数据来源。旧版产物或经过转码的文件可能缺少来源。

侧栏随时可切换聊天、Dots、文献库、数据库和 Tools。Tools 占据右侧整页，选择使用或新建工具后回到聊天，明确展开底层结构时才进入编辑器。⌘1、⌘2、⌘3、⌘4 分别打开聊天、文献库、数据库和 Tools。用 ⌃⌘S 收起或展开侧栏。点标题栏放大镜或按 ⇧⌘F 搜索，按回车打开首个匹配的聊天。项目列表默认保留前四个和当前项目，点「全部」展开。窄窗口可用左上角按钮打开侧栏。将指针移到会话上，点「…」管理会话。左下角的账户菜单提供设置入口。

在普通聊天的空输入框键入 `/`，用方向键选择操作，按回车确认，按 Esc 保留原文并收起菜单。输入 `/compare`、`/literature`、`/chart` 或 `/tool` 可插入可编辑的指令，核对后再发送。输入 `@` 引用当前工作区的对象。在 Mac 上打开「＋ → Agent」调整执行权限和团队。点模型名称查看上下文用量，用量达到 85% 后输入框会提示。运行时仍能输入补充。展开「执行过程」核对具体步骤，在结果卡的「运行详情」检查数据来源与参数。

空白聊天可直接输入问题，或把数据文件拖到输入框。文献库和数据库可从侧栏打开。离线时可保留草稿和图片，输入框旁提供模型设置入口。点击侧栏的「数据库」会打开当前聊天关联的数据库；没有关联时沿用手动选择。首次进入可以点「新建数据库…」。点「记录观察」即可写下实验内容，也可以把数据文件拖入记录。涉及多个尚未选定的项目时，先选择数据所属的项目。风格参考库与绘图记忆位于「设置 → 工作区工具」。

聊天图片显示在输入框上方，支持粘贴、拖入和多选，每条消息最多 8 张，每张不超过 12 MiB。当前模型不支持读图时，可以保留草稿并切换到已配置的读图模型。点击已发消息旁的图片进入 macOS 快速查看，同一条消息的多张图片可以切换。编辑旧消息会带回它的图片。发送失败后可找回指令与附件，再手动发送。任务进行中可补充文字和图片，停止按钮独立保留。回复中的表格、列表和代码按原生样式显示。

圈选支持内置图和 Python 代码图的文字、图例、曲线及数据点。旧代码图会在本机重建对象信息；局部外观修改保留原始坐标，可继续修改或撤销。

聊天中的图表卡片提供「复制」「导出」「进一步编辑」。复制保留原图尺寸，导出对应消息里的版本；双击图片也进入图表编辑。

首次可通过对话描述研究方向和重要变量，建立标准实验卡片。实验记录的「交给 Codex」可复制对应记录版本的核对任务。数据库可从数据集的「分析与复核」把版本和原件指纹交给 Codex，也可选择实验背景交给主聊天。文献集合菜单中的「在聊天中打开此集合」可将对应上下文交给主聊天。麦克风按钮录音后在本机转写，文字可核对后再发送。转写时可取消，取消会清理这段临时录音并保留已有草稿。数据关联建议须人工确认。记录与数据可移入回收站，每条实验记录保留最近 3 个版本。

「设置 → 工作区工具 → Codex 接入」可授权一个研究项目或文献集合。Codex 可查阅资料和来源、比较数据预览并提交待审核的实验草稿。窗口顶部的「审核 Codex 草稿」打开最近收到的记录。审核后用左上角的返回箭头继续查看原数据表、论文关系或 PDF 原页。也可在实验记录列表筛选「待审核」。连接方法与工具范围见 [Nexo MCP](codex-mcp.md)。

数据分析可主动提出有依据的额外处理建议，说明收益和局限，点击「同意并应用」后才执行。原始文件和已有图保留，建议与结果留在聊天。旧分析使用的输入另存为冻结依据，不受三条编辑历史的限制。

实验记录打开后可直接写下观察，或添加 PNG、JPEG、TXT 和 Markdown 文件。点击「保存并用 AI 整理」后，Nexo 根据本次材料生成摘要和带来源的关键量。支持视觉的模型读取选定图片，纯文本模型读取本机识别的图片文字。切回旧版本可核对当时的原始材料。

「数据库」并列显示实验记录和数据。可以导入整个文件夹，给文件夹或其中的单个文件分别连线。选中连线即可解除关联，原始数据保留。拖动连接点或依次选择两端可以建立关联，也可接受模型根据记录与文件信息给出的建议。选择关联数据后可连同实验记录在聊天中分析。项目页可以新建记录和导入数据，也能打开原有实验记录与数据详情。多表或多行表头的 Excel 可在导入时预览并指定工作表、范围和列名方式。

数据预览按归档顺序显示数据行号，每页最多 20 行。多页表可以从表格上方翻页，实验草稿中的归档依据可用相同操作查看。从多页数据预览交给 Codex 时，复制的任务也会提示当前查看的行段。查看数据集时点开新回传的草稿，可用窗口左上角的「返回数据库」保存编辑，回到原来的项目、数据集、页签、筛选和行段。

数据集的「实验与文献」可以打开关联实验。实验的「关联资料」可直接打开已关联的原始数据。沿关联跳转后，窗口左上角的返回箭头会先保存编辑，再恢复刚才的实验页签、数据库筛选和行段，或原来的 PDF 页面。

数据库和聊天共用项目列表。两处的「+」都可以新建项目、添加本地文件夹或恢复归档项目。右键可归档或删除项目。归档从两处隐藏项目，删除会将项目聊天移入回收站并保留原始文件和数据库资料。数据库左侧显示实验记录，右侧按文件夹层级显示数据。双击可编辑记录或预览数据。右键可将单条记录或已导入数据移入数据库回收站。

数据库顶部的「导出特征包」可选择保存目录，导出当前项目的实验记录和已关联数据集的 CSV、JSON、单位及来源。数据表按已确认关联中的版本导出，计算报告随匹配的原件指纹一同提供。同一数据集的多个关联版本各有一份表。早期未记下版本的关联使用导出开始时的数据版本。进度和结果显示在数据库内，失败可以重试，成功后可在 Finder 中定位。图表导出也在应用内显示结果。

在「文献库」选中题录，可补挂本地 PDF，或用 DOI 从 PMC、OpenAlex、Crossref 查找许可明确的开放全文。列表的「补缺失全文」逐篇处理当前集合或文件夹，优先使用开放仓库，范围、进度和结果显示在列表顶部。下载后的本机索引及手动补挂会更新同一个队列。切到严格离线会暂停开放全文请求，可以在队列旁重新启用文献联网，再手动继续未处理的论文。批次内遇到站点的访问限制会跳过该站点。自动核对 DOI、下载来源和正文，附件保留在原题录，网络失败可重试。出版社限制访问时可打开原文页面或手动补挂。通过身份核验的全文可按页引用。

「设置 → 模型与连接」提供严格离线、仅文献联网和云端模型与文献联网三种策略。仅文献联网可使用 DOI 查询和获取开放全文。商店版选取云端模型后，会显示本次连接的接收方及可能发送的研究材料，可在原处查阅隐私说明。点击「同意并启用」后才会切换。

本地工作台可在「设置 → 模型与连接 → 使用 ChatGPT 登录」里连接自己的账户。在官方浏览器页面授权套餐用量后，返回 Nexo 选择账户可用的模型。用「测试连接」发出一次短请求，看到「套餐连接已验证」后即可聊天。点账户旁的「…」刷新模型、添加或退出账户。聊天、Agent 匹配和使用当前模型的工作流编辑会计入该账户。额度与权限在 ChatGPT 中管理，API Key 连接可在同一设置页配置。 [OpenAI 的 ChatGPT 套餐使用说明](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)

文献列表显示期刊、发表年份与已录入的期刊影响因子。影响因子带指标年份和出处，可在「编辑题录与文件夹」补录。

「文献库 → 关系图」展示当前集合的论文。箭头表示引用方向，虚线表示共同参考，点线表示共有词项。选中论文可查看关联依据，再打开两侧论文的证据页。没有 DOI 的参考条目可通过作者、题名或期刊卷页核对。阅读器中的「查看参考文献」可以继续追踪单篇论文的参考来源。

在文献工具栏点「对照阅读」。左侧是原文 PDF，右侧按同一版面显示中文 PDF。两侧等宽，原文和译文的页边界对齐，可从任一侧连续跨页滚动。译文排好后在原页更新，保留阅读位置。原文和译文的可核对词句可互相标记。鼠标移至右侧提问入口可展开侧栏，点击回答里的页码可回到原文。同步控制也在侧栏内。

中文 PDF 在文字原位排版，保留图表、独立公式、公式编号、页码及页面尺寸。阅读模式里的「中文版 PDF」可单独查看并另存。页面中无法可靠定位或排入的内容显示原文。如果本页已完成翻译，点右上角「查看未排入的译文」可阅读和复制这类正文译段。

在 PDF 上选中文字，打开「文献操作 → 引用摘录到实验记录」。第一次引用时可以直接新建数据库和实验记录。在记录的「关联资料」中点这篇论文，即可回到选中的那处文字。引用整页时会回到对应页。

阅读时点击文献工具栏左端的侧栏图标，或按 ⌃⌘S，即可收起或展开左栏。PDF 和译文会利用腾出的宽度，保留当前阅读位置与选词。切换到聊天或数据库后再回来，或重新打开 Nexo 后进入文献库，均可续读上次的论文和页码，并恢复中英对照状态。主动返回列表时，下次会从列表开始。窄窗口可用集合菜单换库。

PDF 入库时准备各页的待译句。开启对照阅读或纯中文模式会并行翻译整篇，当前页优先。双栏并排显示原文与中文 PDF，纯中文也支持连续纵向滚动。「译文字号」调整中文，两种模式共用同一份译文缓存。右下猫头鹰悬停探头，点击打开论文提问。回答与方法后面的编号可定位原文。选段和方法保存后可到「设置 → 个人素材库」查看。

附件变更后会重新索引。文件夹支持 `主题/子主题`，可在导入菜单选择按内容分类并核对原文依据。Zotero 可点击「本机 Zotero」读取默认位置的文库，或浏览选择数据目录及 `zotero.sqlite`。搜索集合名可直接选中多层目录里的集合，并看到它所在的路径。导入只读原库。

「导入文献 → EndNote / RIS」支持 RIS 文件和以 RefMan（RIS）样式导出的 TXT。选中文件后直接预览题录。选择 PDF 附件目录可导入题录明确引用的本地 PDF。

题录可「获取开放全文」，也可从集合批量获取开放 PDF。未找到开放版本时，题录会保留在「待补」。可选择「打开出版页」在浏览器手动认证和下载，再用「补挂 PDF…」关联到原题录。已入库的 PDF 仍可阅读和索引。

已有 PDF 可在文献集合菜单重建索引，旧引用仍打开原来的版本。引用显示物理 PDF 页码和不同的印刷页标。高亮找不到完整原文时，只标出同页能核对的文字，或提示无法定位。

模型连接中断时，指令和已完成的操作留在聊天中。仍可离线查看、绘图和整理实验记录；联网后可从未完成的步骤继续。完整备份请在退出应用后复制整个数据文件夹；恢复时放回原路径。

任务执行中只显示当前状态。完成后可展开「执行详情」核对工具调用。可以随时在输入框补充要求或点停止。新聊天使用本地标题。设置优先提供系统钥匙串保存。临时密钥退出失效，明文兼容文件位于高级选项。

聊天和回收记录自动无损压缩，保留一份压缩恢复副本；新导入 PNG 无损压缩，原图尺寸和像素不变。缩略图缓存限制为 16 MB，大图缩回后释放高分辨率位图。安装验证成功后，开发目录只保留当前版和最近一个历史版。存储格式与清理入口见 [空间管理](storage.md)。

商用预留平台订阅/按量付费与买断自有 API 两条路径。当前不收费；套餐、支付回调、额度和网关接法见 [商用接入](commercial.md)。

改功能时，从表里找到入口。界面操作可以先在 Swift 源码里找到 `call("方法名")`，再用 `rg -n '方法名' app shared` 定位处理器。

| 改什么 | 从哪里看 |
| --- | --- |
| 窗口、菜单、界面 | `macOS/Sources/` 按 App、Chat、Figures、Notebook、Research、Literature、Background 分目录 |
| Swift 与本地核心通信 | `macOS/Sources/App/Bridge.swift` → `shared/server.cjs`。`shared/studio-core.cjs` 注册功能、持有会话状态 |
| 回复排版、文献对话、语音 | `Chat/MarkdownBlocks.swift` + `MarkdownReply.swift`；`app/workspace/module-conversations.cjs`；`VoiceInput.swift` → `app/notebook/local-speech.cjs` |
| Codex 接入 | `App/SettingsView.swift` → `app/automation/mcp.cjs` 和 `research-tools.cjs`，复用原生核心和工作区 |
| 图片附件与补充消息 | `Chat/ChatImages.swift` 管粘贴/拖入/多图；`app/agent/chat-supplements.cjs` 管运行中补充；`commit-session.cjs` 保留渲染期间的新输入 |
| 聊天图表操作 | `Chat/ConversationFigure.swift` 管复制、导出与双击编辑；`app/figures/export-actions.cjs` 核对消息对应的版本 |
| 代码图圈选 | `backend/custom_interaction.py` 提取对象和执行局部外观修改；`app/figures/custom-interaction.cjs` 管旧图重建与选区校验 |
| Agent 对话、工具与权限 | `app/agent/chat-runtime.cjs` 管一轮对话。工具声明、权限、上下文分别在同目录的 `agent-tools.cjs`、`agent-permissions.cjs`、`agent-context.cjs` |
| 聊天来源与执行详情 | `app/agent/local-sources.cjs` 匹配已授权文件、数据库和文献。`app/research/chat-evidence.cjs` 核查本机聊天、附件和 PDF。`app/agent/turn-evidence.cjs` 与 `app/figures/conversation-gallery.cjs` 保留每次尝试和原表位置 |
| 无表头与报告 | `backend/table_io.py`、`app/data/file-imports.cjs`、`backend/code_plot_runner.py`、`app/figures/code-plot.cjs`。运行 `python3 -B scripts/check-uci-imports.py <原版Iris.csv> <原版Wine.csv>` 复核两份无表头原件，临时目录在退出时清除 |
| 主动处理建议 | `app/data/processing-suggestions.cjs` 冻结方案并逐项确认；`Chat/AgentControls.swift` 展示确认卡片 |
| 模型与连接 | `macOS/Sources/App/ChatGPTConnectionSettings.swift` 管理套餐连接。`app/models/services.cjs` 与 `provider-stream.cjs` 校验响应。ChatGPT 流缺少类型头时仍须收到完整的结束事件，错误或中断不会触发重复请求。 |
| 等待状态与阅读动效 | `Chat/AgentWaitingView.swift`；`resources/ambient/companion/SOURCE.json` 保存模型、提示词与素材来源 |
| 双语跟随滚动、排版、选词与问答定位 | `Literature/LiteratureTranslatedPDF.swift`、`Literature/PDFReadingViewport.swift`、`Literature/PDFTranslationPane.swift`、`Literature/LiteratureQuestionDrawer.swift` → `app/literature/bilingual-reader.cjs` |
| 文献关系图 | `Literature/PaperCollectionMap.swift` → `backend/literature_analytics.py` 与 `backend/literature_map.py` |
| Dots 与聊天侧栏 | Chat/ChatSidebar.swift、Research/KnowledgeWorkspace.swift、windows/ui/research-space.js、app/research/knowledge-service.cjs |
| 问题、证据与组会跟进 | app/research/ 下的 progress-service.cjs（范围与聊天）、research-progress.cjs（摘要与复核）、knowledge-store.cjs（历史与调度）、project-links.cjs（数据关联）。回归见 shared/tests/research-progress.test.cjs |
| 历史、分支、编辑重发 | Chat/ConversationView.swift、App/WorkspaceModel.swift、windows/ui/app.js、app/workspace/chat-history.cjs 和 atomic-state.cjs |
| 目标、短期上下文、偏好和示教 | app/agent/ 下的 task-goal.cjs、agent-context.cjs、feedback-memory.cjs、taught-methods.cjs |
| Tools 与工作流 | Workflows/AgentMarketView.swift、app/workflows/ 下的 workbench-market.cjs、chat-draft.cjs、tool-habits.cjs、tool-graph.cjs |
| 原始显微图与工具纠正 | app/workflows/stem-chat.cjs、backend/stem_columns.py 和 backend/lab_parsers.py。回归测试见 shared/tests/stem-corrections.test.cjs 和 tests/lab_microscopy_test.py |
| 实验关联与公开文献检索 | app/agent/research-support.cjs、app/research/research-workspace.cjs 和 shared/tests/task-feedback.test.cjs |
| 数据与导出溯源 | app/data/provenance.cjs、backend/plot_engine.py、app/workflows/record-results.cjs |
| 回归入口 | shared/tests/ 下的 chat-continuity、chat-applications、task-recovery、composition、reference-style-application 和 market-record-results 测试。原生隔离验收选 test-chat-images.sh、test-chat-presentation.sh、test-market-examples.sh |
| 从一次分析建立方法、核对原件 | `Workflows/MethodFromRunSheet.swift`、`MethodEvidenceSheet.swift` → `app/workflows/run-method.cjs`、`record-results.cjs`。结果字段声明及显示取值在 `result-card.cjs` |
| 数据库与资料关联 | `Research/ResearchProjectHub.swift` → `app/research/project-links.cjs`，文件夹成员和关联版本由 `backend/lab_data_folders.py` 保存 |
| 开放全文队列 | `Literature/LiteratureLibraryView.swift` 显示状态与结果，`app/literature/open-batch.cjs` 保存进度，`public-cooldown.cjs` 记录站点重试时间，`open-access.cjs` 核验开放来源 |
| 电池循环条件对照 | 从 PDF 原页、实验记录或已关联的数据集录入。`Research/ConditionComparisonView.swift` 展示条件差异、同组图与出处，`app/research/condition-comparison.cjs` 保存核对结果和固定版本的证据 |
| 密钥与子进程隔离 | `app/runtime/secrets.cjs` 管文件排除、文本遮盖和工作进程环境；系统钥匙串入口在 `App/WorkspaceModel.swift` |
| 商用与计费接口 | `app/commercial/` 按平台、ChatGPT 套餐和自有 API 分别计量。`services/managed-api/` 提供账户账本与对账，见 [计价规则](commercial.md) |
| 存储与空间 | `app/workspace/atomic-state.cjs` 管聊天压缩与恢复；`app/figures/png-storage.cjs` 管无损图片压缩；`scripts/version-retention.py` 管版本保留 |
| 文件、Excel、新威 | `app/data/file-imports.cjs` 管导入。解析入口为 `backend/worker.py`，按格式查看 `workbook_io.py`、`workbook_images.py`、`neware_io.py` |
| 分隔表格首行 | `backend/table_io.py` 负责首行建议，`Research/DatabaseImportReview.swift` 展示预览，`backend/lab_structured.py` 按源哈希和版本另存解析。旧数据集与旧图保留原口径。通用表格图的 `source_row` 对应导出输入表的记录号（含表头），能定位的分隔文件原始观测另有 `original_file_row` 对应原文件行号。用 `scripts/check-uci-imports.py` 检查本机原始文件。 |
| 论文范围与原表 | `app/literature/requested-papers.cjs` 核对集合和题录。`backend/literature_tables.py` 定位同页表头、行与字体风险。`app/literature/table-evidence.cjs` 校验单位和引文。`reader-history.cjs` 按 PDF 版本保存最近 12 轮。 |
| 聊天中的文件夹绘图 | `app/agent/pasted-input.cjs` 检查一次性路径和文件范围，`app/agent/neware-overview.cjs` 调用导入和批量绘图。回归测试见 `shared/tests/neware-folder-chat.test.cjs` |
| 商店版文件暂存 | `App/WorkspaceSelectedInputs.swift` 调度受沙盒保护的文件导入，`App/StoreSelectedInputs.swift` 生成容器内副本。PDF 导入续跑和暂存清理由 `backend/literature_store.py` 处理 |
| 绘图、组图、导出 | `app/figures/` 的 `plot-actions.cjs`、`composition-actions.cjs`、`export-actions.cjs`。数值计算和绘制在 `backend/` |
| 绘图记忆与风格复刻 | `app/workspace/user-memory.cjs` 管记忆时机，`app/data/data-memory.cjs` 管读法和处理。`app/figures/style-memory.cjs` 和 `reference-style*.cjs` 管样式 |
| 实验记录、研究项目、文献 | 分别从 `app/notebook/natural-workspace.cjs`（对话卡片）、`app/notebook/notebook-handlers.cjs`（记录）、`app/research/`、`app/literature/library-handlers.cjs` 进入，对应数据模块在 `backend/` |
| 回归测试 | `tests/` 放模块和科学计算测试，`shared/tests/` 放本地核心集成测试，`macOS/Tests/` 放界面测试 |

`resources/` 是程序自带的配置、样例、字体和动效，许可证在 `docs/`。`runtime/` 和 `work/` 提供在用运行时与科学计算引擎。

本轮改动、测试证据与尚未完成的商店验收见 [产品检查记录](product-audit.md)。

后续功能优先级、竞品做法和上游资源见 [竞品与 GitHub 资源调研](product-research-20261118.md)。
