# 给 Windows 接力开发者

## 先证明这台电脑能运行

目标是保留 Mac 版科研聊天、可复用 Agent、数据与实验记录、文献和科研绘图体验。开发包附带可编译宿主和本地共享核心。请先用原始包完成基线验证，再在独立副本里开发。

1. 从交付 ZIP 解压到短路径。确认是 Windows x64、正常交互式桌面和本机 NTFS。使用 `Get-FileHash .\Nexo-Windows-x64-0.63.6-Dots.zip -Algorithm SHA256` 与旁边的摘要比对。
2. 在解压根目录运行 ` .\runtime\node\node.exe .\windows\acceptance.cjs `。也可双击 `windows\Check-Nexo.cmd`。先查看该次输出的 HANDOFF-STATUS.md 和 report.json，再打开未通过的同名日志。文件摘要校验后共有 27 项。通过需要所有阶段成功，无跳过项。设备首次执行没有 Windows 正式签名，请遵守组织分发策略。
3. 离线体验和在线功能须分开验收。测试用临时目录，避免删除正式工作区或清理凭据。没有账户授权时，不要替用户登录或反复消耗 API 额度。

| 阶段 | 独立运行命令 | 通过证据 |
| --- | --- | --- |
| Python | `.\runtime\python\python.exe -I -X utf8 -B .\windows\python\smoke.py --scratch "$env:LOCALAPPDATA\Nexo\qa"` | 47 个包版本、原生导入、带中文路径的 worker |
| 桌面 | `.\runtime\node\node.exe .\windows\host\smoke.cjs` | DPAPI 合成数据往返、坏密文拒绝、隔离用户目录内的 WebView2 打开并出现导航和输入框、点击菜单打开搜索、本地 PDF 工作线程绘制并校验黑白像素，再由独立 WebView2 窗口跑天文题、存档、回到来源消息 |
| 固定工具 | `.\runtime\node\node.exe .\windows\smoke.cjs` | 11 个学科 55 次计算，重启后会话、导出和输入哈希一致 |
| 跨模块重启 | ` .\runtime\node\node.exe .\windows\validation\desktop-cycle.cjs ` | 中英 OCR、归档副本防篡改检查、页码引用和目录继承、150 行样本关联、绘图锁与撤销、双图组版、合成 PDF 原件和摘录、集合偏好恢复、联合背景、条件对照、特征包、图形回收与离线拒绝 |
| 聊天录音 | runtime/node/node.exe windows/validation/voice-cycle.cjs | 标准音频、静音、撤销、真实本地引擎和草稿隔离 |
| 对照原页 | runtime/node/node.exe windows/validation/source-cycle.cjs | 证据来源和字段、页码与过期拦截 |
| 文献附件 | runtime/node/node.exe windows/validation/library-cycle.cjs | Zotero、RIS、目录选择、缺件及错误附件 |
| 实验录音 | runtime/node/node.exe windows/validation/audio-cycle.cjs --public-sample | 附件校验、转写、校对及修订冲突 |
| 聊天附件 | `.\runtime\node\node.exe .\windows\validation\attachment-cycle.cjs` | PNG/JPEG、指纹、跨聊天拒绝、122 行表格翻页和重启 |
| 公式 | `.\runtime\node\node.exe .\windows\validation\math-cycle.cjs` | 本地 KaTeX、化学式、异常降级、表格与复制内容 |
| 项目 | `.\runtime\node\node.exe .\windows\validation\project-cycle.cjs` | 本地合成目录、只读预览、归档、移动聊天、撤销授权和原始数据不变 |
| 绘图记忆 | `.\runtime\node\node.exe .\windows\validation\figure-cycle.cjs` | 23 个缩略图与首个模板渲染、离线聊天、预置参考、编辑锁、Skill、回退、数据指纹和设置重启 |
| Dots | `.\runtime\node\node.exe .\windows\validation\dots-cycle.cjs` | 临时离线工作区，核对项目范围、证据方向、来源、只读、未读、暂停及重启恢复。测试结束会清理该工作区。 |
| 项目资料 | ` .\runtime\node\node.exe .\windows\validation\research-cycle.cjs ` | 文件夹归属和集合、实验对话、项目画布多表加载、版本冲突和重启 |
| 设置与用量 | `.\runtime\node\node.exe .\windows\validation\settings-cycle.cjs` | 临时密钥和空密钥地域、清零、聊天恢复和删除、MCP stdio 真实握手与查询 |
| 组图与解读 | `.\runtime\node\node.exe .\windows\validation\assembly-cycle.cjs` | 版本、锁、局部解读、重启与 PPTX、PNG、SVG 导出 |
| 实验记录格式 | `.\runtime\node\node.exe .\windows\validation\richtext-cycle.cjs` | 格式、边界、历史及 RTF 原件。Cocoa 专项仅在 Mac 跑 |
| 粉末衍射 | `.\runtime\node\node.exe .\windows\validation\refinement-cycle.cjs` | 公开样本哈希、多谱、结构及仪器附件、模型输入摘要和重启，不运行 GSAS-II |
| 本机 MCP | ` .\runtime\node\node.exe .\windows\validation\connector-cycle.cjs ` | 真实本机 HTTP 服务、范围和令牌、只读集合、草稿幂等、断开与重启。使用测试客户端，未启动 Codex |
| 扩展 | ` .\runtime\node\node.exe .\windows\validation\market-cycle.cjs ` | 隔离检查通过后测试导入指纹、发布工作流转换、PNG 样例和最近运行预览 |
| 颗粒 | ` .\runtime\node\node.exe .\windows\validation\particle-cycle.cjs ` | 隔离检查通过后复核本地分割、标定以及实际记录。输入为合成圆盘图 |
| 电池研究包 | `.\runtime\node\node.exe .\windows\validation\battery-cycle.cjs` | 六种工具的七份合成输入、39 份归档文件，五份公开样本和按 ID01 选出 44 行并重启回读 |
| 归档证据 | `.\runtime\node\node.exe .\windows\validation\evidence-cycle.cjs` | 真实天文数据筛选，重复存档、回到精确消息、实验版本及 SHA-256、导出一致性、跨项目拒绝 |
| 沙盒 | `.\runtime\node\node.exe .\windows\isolation\smoke.cjs` | 无权限 AppContainer、单进程 Job、合成隔离哨兵和依赖检查 |
| 运行时分流 | `.\runtime\node\node.exe .\windows\isolation-smoke.cjs` | 发布哈希、自检及带中文的非固定 pandas 任务 |
| 方法复用 | `.\runtime\node\node.exe .\windows\validation\method-cycle.cjs` | 固定分析、测试、发布、重新启动、更换文件和结果追溯 |
| 代码回放 | `.\runtime\node\node.exe .\windows\validate-analysis.cjs` | 原始 53 份成功程序和 2 份补丁重测程序通过。回放不请求模型 |

## Dots 的原生复测

先执行上表中的 Dots 检查。它通过桌面协议访问实际本地服务，使用有温控异常和批次差异的模拟记录。它没有操作 WebView2。再用 Windows 的独立测试项目按以下顺序检查界面。

1. 用两个有相似名称的项目验证选择范围。新聊天使用不完整名称查看组会，核对应用要求消除歧义。项目聊天中记录问题，选中 Dots 后检查普通对话没有混入。反复点 Dots 应回到同一持续对话。
2. 打开「跟进」，选择研究问题并启用跟进。展开记录表单，输入待验证事项，先到 Dots 聊天发送 `/研究动态`，检查草稿仍在。保存后立即检查两次，同一变化应只出现一次。标为已读后，侧栏和右上角计数一起消失。
3. 输入 `/组会 完整项目名`，点击来源核对原聊天。对带已注册 PDF 的回复，确认文件定位只选择对应版本。取消系统确认应留在原聊天。原聊天移入回收站后，旧入口应提示不可用。
4. 在明暗外观、不同缩放比例和窄窗下检查键盘焦点、Esc、中文输入法与讲述人。暂停跟进后关闭窗口重开，检查状态和历史。确认撤销后再次查看研究问题，原记录应保留。

## 复查模型输入与用量

计算请求由 `app/analysis/table-solver.cjs` 的 tableRequest 组装。每个字段只传一行，字段名表头共用。每次请求仍带完整字段摘要、匹配字典和本题单位。普通 Agent 的 `app/agent/compact-request.cjs` 只处理同次请求里可验证的 list_workspace 结果，改动后的记录、权限、证据及实时 ID 不作省略。历史和本地上下文预算保持原始值。

开发机已离线拦截优化前后的首轮请求。以 [DeepSeek V4.1 官方词表](https://github.com/deepseek-ai/deepseek-recipe/tree/main/static/tokenizers/v41) 的 tokenizer.json 逐条编码 messages 中字符串 content，add_special_tokens=False，按题求和。下载文件的 SHA-256 与官方说明一致。详细测量在 windows/validation/prompt-cost.json。55 题共 39,045 → 27,778 个正文 token。一个含 8 条合成实验的 list_workspace 示例为 19,352 → 12,281。未计消息模板、工具定义、输出、缓存折扣或重试。不能用这个比例推算实际费用或模型准确率。

在解压根目录执行以下测试，无需联网或密钥。

~~~powershell
.\runtime\node\node.exe --test shared/tests/table-compute.test.cjs shared/tests/compact-request.test.cjs
~~~

27 项验收中的 recorded-analysis 同时核对 55 个请求的题目、单位、每列信息及摘要。它不需要安装分词器。摘要变化时先比对当前请求和检测基准，核对 pandas 版本、列序、浮点及语言设置。若计划更新提示，使用相同的 11 张原表和题目，在传输前拦截正文并重新分词，确认字段信息未丢失，再更新逐题 digest。digest 是对 DeepSeek 简体中文、关闭思考、JSON 输出配置下，prepareRequest 经 redact 后的 JSON.stringify(messages) 计算的 UTF-8 SHA-256。不要记录认证头。新鲜的答题质量需要另行进行真实模型盲测。

## 本轮接力时的四条人工复验

1. 在「数据库 → 项目资料」实际选择目录和文献，保存后从实验记录进入聊天，确认文献范围与记录版本。旧空白聊天可能复用旧集合。重复打开两张表检查图形数据源不重复。参见 windows/ui/research-projects.js。
2. 在扩展页导入可信的 .nexoagent，比较指纹，取消后重新选择，再用已发布工作流创建扩展。测试联网推荐时需要逐次确认。开发机只模拟推荐响应和选择器。参见 windows/ui/market-details.js 和 windows/extensions.cjs。
3. 在颗粒结果卡核对标定、原图、分箱、分页与键盘定位。开发机测试过两张合成标样，2 颗和 35 颗。两次的 D50 分别约为 12.85 nm 和 39.49 nm。尚需有可靠标定与人工标注的实拍图。参见 windows/ui/particle.js。
4. 检查「设置 → 工作区工具 → 连接 Codex」。用隔离项目分别测试拒绝复制、同意复制、草稿提醒、断开和重新启动。不要记录剪贴板原文。连接配置只经宿主私有通道传递。Chrome 测试使用模拟复制回执，另以本机 HTTP 客户端验证工具权限。需在目标设备实际检查 WebView2、系统确认框、剪贴板和 Codex 客户端。参见 windows/connector.cjs 和 windows/host/Program.cs。

## 0.63.6 交接时的验证范围

请先读解压根目录的 `AGENTS.md`。本版在 Mac 上完成交叉编译、117 项宿主策略检查、共享服务回归和模拟 WebView2 通信的浏览器界面检查。Windows 实机 27 个阶段与 33 个工作流程都需要在目标机重新验收。云端源码包只供代码修改和部分离线回归，缺少 Windows 主程序和运行时。

## 历史验证记录与边界

以下历史结果用于查找先前的测试思路。文中提到的外部报告和开发机路径不随包提供。

- Mac arm64 下交叉编译了 Windows x64 三个入口。原生宿主策略测试 117 项、运行时测试 23 项通过。Windows 的进程协议边界测试包含模拟响应，无法据此判断实机隔离成功。
- 桌面测试的第二个窗口使用 --study-smoke，退出码 10 至 17 对应八个界面步骤，详见 windows/host/README.md。已在 macOS Chromium 测试桥回放相同步骤和方法白名单。Windows 实际执行结果以目标机 desktop.log 为准。
- 使用 Mac 隔离工作区执行共享层的绘图 Skill、参考图、外观、应用、Agent 与记忆六组测试，共 27 项通过。模型响应用测试替身，渲染、数据核对、导出和重启调用真实本地模块。
- 在 Mac 上启动 windows/server.cjs 子进程，走通 55 道固定方法题和重启回读。独立 Chromium 通过测试桥连接同一后端，验证了首页、导入、权限切换、文献集合与联网控制、扩展样例、结果导出、存入实验记录、草稿测试与发布、绘图、深色与窄屏。模拟了 WebView 消息层和系统选择框。测试不包含真实用户库和密钥。
- 离线工作流设计器通过 16 组编辑与发布检查，再用 11 张论文数据表试跑 55 题，均与基准吻合。此项使用预写方法。记录与绘图另以合成工作区验证了 Excel、样品编号、版本、富文本保留、Pearson/PCA、选区、标注和组版。多 Agent 验证限配置及持久化，未发起在线协作。
- 原件阅读另用两篇真实论文测试。Grambank 可以定位到第 2 页，保存摘录后重启并校验字节。HLO 部分索引仍可以读原件。Zotero 导入使用合成库。PDF.js 6.5.438 随包离线加载，来源和许可在 windows/ui/pdfjs/distribution.json 与 LICENSE。
- 真实模型为 Nexo 的 DeepSeek Flash。每题独立请求，模型获得问题、单位和字段摘要。改版后，六组数据附加对应的公开字段字典。未传参考答案和预设公式。分析模块盲测首轮 30/55，第二轮 55/55。经过聊天导入、批准和保存的四轮完整结果依次为 52、54、54、53。最后两题被分母说明规则误挡。两题修复后定向复测 2/2，其他 53 题未重新调用模型。请勿将离线程序回放描述成一次新的模型全测。完整报告另附。
- Windows 本机登录、WebView2、系统文件对话框、DPAPI、沙盒实际资源边界和大表性能仍须实测。主导航、首页、设置和主要工作区入口已提供五种语言，部分专业面板、提示及系统菜单仍为中文。系统菜单及三种窗口尺寸已编译，仍需实机验证。麦克风按钮使用本机录音和离线转写，系统语音键入菜单保留 Win+H。与 Mac 的原生听写、富文本全格式编辑和独立 Gradio 运行环境存在差异。没有实现独立于前台进程的 Windows 后台常驻服务。可选 E5 权重、GSAS-II、CifFile 未随包交付。当前文献检索可使用本地词项索引。

- 方法复用在开发机上通过六组界面检查。原始 Pantheon+ 表得到 17 条，从符合条件的原始行取 3 条另存为测试输入，重新运行得到 3 条。错误预期阻止了发布，修正后成功，随后验证升级至 1.0.1。此项检查的是工具行为。
- 桌面菜单触发的搜索和 PDF 工作线程在开发机上只测试了页面部分，WinForms 点击仍待实机。附件使用合成和许可数据，项目目录选择已模拟。服务商网络状态测试使用离线或模拟响应，未提交模型推理。

本轮新流程的本地检查包含了受控样本、已保存的译文和模拟模型响应。实际联网推荐、AI 排版、端到端任务续跑、Crossref 联网与实验方法提取质量均未用真实在线模型或服务验收。采集、目录关联和 Zotero 附件计划已经接入 Windows 页面。常驻服务、实机录音授权、专业面板本地化和系统级交互仍需继续对照 Mac。

### 项目文件与专业工具

- `project-preview.cjs` 在读文件前后核对授权、文件归属和版本，界面应在切换项目或撤销授权后清空预览。用未导入的目录测试，核对操作前后数据库中的数据集数相同。XLSX 只读缓存值，二进制默认只给元数据。
- Windows 的电池工具共用 `backend/battery_pack.py`、`resources/toolpacks/battery` 及项目版本库。宿主只接受本次选择的文件。勾选多样品表前先核对 ID。筛选逻辑在 `windows/python/battery_groups.py`，读取上限为 32 MiB。带筛选的任务仅归档所选子集，整表哈希与筛选依据在 CSV 首行，分析报告中记录子集哈希。没有标识列时不能自动判断是否混样。
- `battery-cycle.cjs` 先运行合成基准，再调用 `battery-public.cjs` 逐点核对公开样本，最后由 `battery-selection.cjs` 验证混样拒绝、过期摘要和重启后的子集内容。三个脚本均在全新的离线目录中运行。CV、GCD、EIS 使用公开原表分别独立筛出的 8,005、5,161、44 行。XRD 对照 4,401 个数据点，STEM 对照 1,024 个中心线像素。EBSD 目前仅验证合成资料。Windows 运行时依赖和路径仍需目标设备确认。

### 采集和证据的验收边界

- 在 Mac 的 Windows 页面和本地后端验证了合成的中英文读数、UTF-16 文字和附件导出。用模拟模型测试摘要回填、引用定位、错误数值过滤和撤回失效摘要。未用真实在线模型识别图片或生成新建议。真实实验照片的准确率未知。
- 离线 OCR 在 Node 子线程载入经过摘要校验的本地 WebAssembly 和语言包。单次限时 45 秒，关闭线程后释放识别内容。组件来源、许可、文件摘要在 `windows/ocr/NOTICE.md` 和 `distribution.json`。如需升级，同时核对模型与核心版本、两处清单固定摘要和包内测试图。保持网页的内容安全策略。
- Windows 宿主仅接受由现场采集选择器返回的文件名，一次选择中每个文件只用一次。随包验证直接使用隔离的 Node 入口模拟已选择的文件，真实 Windows 对话框由人工检查。复制资料不修改原文件，云端整理仍需单独确认。
- 合成 Zotero 库验证了部分勾选、附件缺失、可用 PDF 的导入和索引。单篇开放全文的停止流程使用了可中断的模拟传输。带页码摘录、哈希不符、伪造文本、修订冲突、重复追加和关联回跳已用本地后端检查。真实 Zotero 链接文件、路径映射和联网取消仍需复核。

## 接力顺序

优先记录验收目录中的失败项和可最小化的复现步骤。窗口自检返回 8 时先更新 WebView2 Evergreen，检查模块工作线程和 Uint8Array.prototype.toHex 支持，再查菜单触发的搜索。若窗口打不开，先复核 WebView2、短路径和原生 DLL，再单独运行 host 测试。固定工具通过、自由代码失败时，核对 Nexo.Isolate.exe 的发布摘要、runtime.index、缓存权限和 AppContainer 初始化日志。保留隔离要求，严禁静默改用未隔离的 python.exe。内置算子和自由代码使用不同入口。

若验收启动中断，请看 HANDOFF-STATUS.md 中最后启动的阶段。隔离不可用时，后续方法和代码回放可能标记为跳过。中断、失败和跳过均不能作为通过。仅保留脱敏的状态摘要用于交接，日志先在本机检查。

另用一份独立项目验证下列操作。

1. 从扩展详情打开应用，分别跑原始天文数据和只保留 3 条入选记录的子集，核对两次来源、控件顺序与逐项导出。用错误的 CSV 验证失败步骤可定位。
2. 在数据库中修改一条已采纳结果的实验记录，区分原版本和当前版本。通过成果页回到唯一的聊天消息，再用不可用的历史文件确认无法误读最新输入。
3. 临时库预置参考样式，断网后预览、锁定、解除绑定、保存为 Skill 和撤销。比较前后 plot_data_sha256。预置样式通过不能证明真实图像识别有效。
4. 在输入框写入中文和上下标，切换五种语言并保存。核对内容、已选文件和公式，重启后复核语言。检查新界面在不同缩放比例下不会遮挡按钮。

5. 选择实验记录和同版本计算报告，预览后修改记录，验证旧预览拒绝创建聊天。再次预览并确认，检查聊天中保留的版本与选择指纹。将测试记录移入回收站后恢复，再检查数据关联与未保存的其他记录。
6. 录入两个条件相同的观测，用 A/g 和 mA/g 分别表达相同电流密度。第三条改变温度，核对同组图排除第三条。检查取证原页、单元格和版本。用中文路径保存项目 ZIP，核对 experiment.json 中记录、数据和报告的校验值。
7. 对一份可识别的公开 PDF 测试元数据修订、离线引用追踪、摘录移除、集合归档和恢复。未确认时应拒绝联网、模型提取和排版。只在获准后检查云端效果。
8. 本地搜索工具，添加权重、原文件及参数、执行和保存偏好。选择单个输出继续编辑，保留修改前后两个结果。新建任务时避免沿用旧的编辑目标。

9. 从「现场采集与附件」添加 `windows/validation/ocr-sample.png`，识别并核实 25.6 mA，追加到原始记录。保存、切换项目、重启，核对文字和原图。另试取消选择、重名文件、只读图片和关窗。仅在测试库进行损坏文件测试。
10. 从含子目录的授权文件夹选择两份数据，核对目录继承、手工关联与撤销授权。用 Zotero 测试库选三篇文献，至少含一份本机 PDF 和一个缺件，确认附件计划。选一段正文创建或关联记录，重新定位并核对原文和页码。

11. 点击项目文件预览，切换文件、归档和撤销授权，随后从已导入的数据集中核对快照。按使用说明中的阻抗表案例实际运行一次，再导出源子集及绘图结果。更换样品并重启，确认每个编号都能找到自己的记录和输入指纹。

通过后请手动验证 100%、125%、150% 和 200% 缩放，中文输入法组合输入、文件选择取消、多个项目切换、关窗再开和取消运行。在独立测试项目里编辑一条实验记录，切回聊天再按 Alt+F4，确认会返回原草稿，保存后再次尝试退出。核查搜索菜单、三档窗口尺寸、图片粘贴与跨窗口拖放。打开项目目录，导入 CSV 后取消关联，确认原文件和已导入记录未变且不能再读取目录。检查侧栏拖动、双击复位、回到最新、计算依据展开、表格和代码复制。验证 Ctrl+K、Ctrl+Shift+F、Ctrl+1 至 4，切换后草稿必须保留。试用工作流分支、图形套索、手绘与锁定、双图组版，再检查 PDF、CSV、PPTX 文件名和内容，比较 Mac 的图形样式与单位。用独立测试用户确认密钥可恢复、可清除，日志不含凭据。在线验证时先启用文献联网，用 DOI 10.1126/sciadv.adg6175 和 10.1038/s41586-021-03323-7 测试 RIS 导入、自动下载、离线搜索及重复导入。远端返回与许可可能变化，请保留失败原因。

新增模型评估应使用未参与这些修复的新任务。为每道题单独创建聊天并限定来源，模型调用前排除评分代码、录制程序和扩展样例。先保存完整原始响应和结果再比较基准，不要让评分器将答案返回模型。对有数据发送或费用影响的模型请求，先取得账户持有者同意。

## 代码地图

| 库或目录 | 责任 |
| --- | --- |
| windows/host | WinForms 与 WebView2、原生对话框、CurrentUser DPAPI、Job 回收，读 host/README.md |
| windows/ui | app.js 管导航与聊天，shell.js 管桌面消息，reply.js 管表格、Markdown 和复制，accounts.js 管账户，literature.js、notebook.js、market.js、author.js、figure.js 分别实现各视图 |
| windows/host/DesktopCommands.cs、windows/ui/desktop.js | 菜单与快捷键统一派发、DPI 尺寸、关窗检查、WebView2 运行检查 |
| windows/ui/projects.js、attachments.js、methods.js | 项目与目录授权、聊天附件、从工具运行结果固定新方法 |
| windows/ui/ocean、katex、math*.js | 项目已有 MIT 状态图、KaTeX 0.19.1 与化学扩展的本地分发和许可证 |
| windows/ui/team.js、workflow-editor.js、workflow-graph.js | 团队角色与依赖、节点和连线、文件试跑与发布 |
| windows/ui/reader.js、library-tools.js、windows/pdf.cjs | 阅读与摘录、Zotero、关联文献、按已登记文献分片校验原件。拒绝前端任意路径 |
| windows/ui/figure-canvas.js、figure-composition.js | 坐标映射、编辑范围、标注、固定图形版本与组版 |
| windows/ui/battery.js、windows/battery.cjs、windows/python/battery_groups.py | 研究卡片、六工具和样品分表 |
| windows/ui/projects.js、windows/project-preview.cjs | 只读文件预览、项目切换及授权检查 |
| windows/ui/notebook-capture.js、windows/capture.cjs、windows/ocr | 现场材料、原件归属、图片识别与本地模型 |
| windows/ui/notebook-folders.js、library-tools.js、reader.js | 目录继承、建议复核、Zotero 附件计划及页码关联 |
| windows/acceptance.cjs、validation/desktop-cycle.cjs | 文件校验及 27 项离线检查、跨模块重启验证 |
| windows/server.cjs、protocol.cjs、methods.json | 启动共享服务和方法白名单。不要把凭据或可任意写入的路径接口暴露给页面 |
| shared/server.cjs、studio-core.cjs | 标准输入输出 JSON Lines、锁、调度、取消及实际业务处理 |
| app/analysis/table-chat.cjs、table-solver.cjs | /计算、审批、字段摘要、按内容指纹匹配字典、模型代码、结果验证 |
| app/literature、backend/literature_pdf.py | 开放文献获取、身份核验、索引与恢复 |
| windows/ui/workflow-preview.js | 草稿和已安装工具直接复用工作流定义、界面控件与原执行路径，不注入任意 HTML，不开放回环地址 |
| windows/ui/comparison.js、windows/features.cjs | 联合背景、逐格取证、条件分组、图形管理及项目 ZIP。只打包共享后端生成的导出目录。Windows 的 notebookStructuredExport 返回受限 ZIP 字节 |
| windows/ui/workflow-chat.js | 管理扩展偏好、文件输入、模型选择、单个输出编辑及恢复提示 |
| windows/ui/records-library.js | 按项目、记录和运行凭据定位，区分已采纳的历史实验版本和当前内容 |
| windows/ui/plot-memory.js、plot-gallery.js、figure-reference.js | 绘图记忆、示例图形与参考库。仅以受控标识读取图像，复用已核验的图像字节。修改共享参考处理须保留 Mac 的图片选择接口 |
| windows/ui/locale.js | 界面语言与标签。复用 Mac 文案并补齐 Windows 专用词条。只翻译明确的程序标签，避免替换原始研究内容 |
| app/workflows、app/runtime | 草稿、执行、归档、发布，Windows 已审核算子及隔离执行分流 |
| windows/isolation、windows/python | AppContainer 与解释器缓存、CPython 离线依赖和许可。先读各自 README |
| resources/studies、resources/agent-catalog | 论文来源、复核用 CSV 与工具。测试标准仅用于验收 |
| windows/validation/recorded.json | 模型输出的已记录程序与基准结果，仅供离线回放 |

## 重建

可直接在独立解压副本中修改页面、Node 和 Python 源码，关闭开发副本再启动新进程。不要在运行中替换解释器或 EXE。宿主使用 .NET Framework 4.8 自带的 C# 编译器，构建脚本会验证 WebView2 SDK 摘要。命令从解压根目录执行。

~~~powershell
.\windows\host\build.ps1 -Test
.\windows\host\build-account.ps1 -Test
.\windows\isolation\build.ps1
.\runtime\python\python.exe -B .\windows\package.py --root . --native .\build\windows-host\bin --out .\build\Nexo-Windows-dev.zip
.\runtime\python\python.exe -B .\windows\package.py --verify .\build\Nexo-Windows-dev.zip
~~~

若只修改 UI 或共享层，打包时省略 `--native` 即可复用当前三个程序。先解压新包再执行完整验收。打包程序只收录项目文件，重算 SHA256SUMS，并将两个辅助程序的摘要绑定至包内对应模块。更改 Python 版本或依赖需同时更新锁定清单、隔离运行库索引和内置工具的要求。不要为了让测试通过而跳过摘要检查。开发包交接后再安排正式签名和更新策略。

同一工作区保留上一个可用包和验证记录，勿覆盖用户项目或上传未脱敏的日志。验收反馈建议含 Windows 版本、CPU 架构、解压路径长度、缩放、阶段、预期、实际和修复后的日志位置。

## 四个新增阶段的原生验收

使用单独的 Windows 测试账户和虚构记录，避免碰触自己的聊天、密钥或研究文件。以下交互还没有 Windows 真机结果。

1. 设置页分别验证临时和 DPAPI 模式。关闭再打开程序，只有持久密钥生效。用离线假值测试，勿在日志中打印值。应用外观页不能写入另一个页面的密钥。对单条、批量、全选删除分别取消和确认，核对保留的聊天引用。用量清零后重开刷新，取消清零不应变化。选择工作流 MCP 时核对 TOML 的命令与本机路径，勿把路径或密钥贴进工单。
2. 对照 Mac 的 AssemblyCanvas 与 AssemblyView，检查高 DPI 拖动、Alt 吸附、Ctrl+Z、锁、对比图和切回聊天。用 PowerPoint 检查面板独立可编辑。中文组图标签的 PNG 字体和图形专注状态需要额外确认。
3. 在含中英文、化学式和 emoji 的实验正文中测试组合输入、格式切换、历史恢复和重新打开。note-format.js 使用选区与预览，复杂对象保护优先。另在 Mac 用 textutil 验证 RTF 字节互通。
4. 从原始谱图单独导入，使用系统文件框添加结构、取消仪器文件、更换谱图后重试。refinement.cjs 复核文件版本和元数据。不要把此阶段的通过写成 GSAS-II 精修通过。

## 新增功能在 Windows 的复核顺序

1. 根据包内 windows/SPEECH.md 离线核验公开样音，再打开真实麦克风，测试授权、撤回、重新录制和本机识别。核对中文路径、科研词汇、自选音频、M4A 解码和修订冲突。保留系统 Win+H 的独立入口。Mac 仅验证了同版本 CPU 引擎和虚拟设备。
2. 使用独立的 Zotero 和 RIS 测试库。选中含相对链接的记录，手动指定目录。轮流测试取消、缺件、错误 PDF 和重新选中，确认旧审批不再有效。检查导入后的条目与实际附件字节。不要从正式库开始验收。
3. 从有页码来源的条件对照字段打开原文。核对跨行高亮、选文回填、草稿保留和返回时焦点，测试无值、归档和更换原件。自动定位依赖文本层，扫描页需人工核对。
