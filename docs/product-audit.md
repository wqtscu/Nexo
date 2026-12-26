# 0.59.0 产品检查 · 2026-11-15

本轮针对文献下载、整库统计、等待体验和安全边界。保持原生界面、科学数据来源及现有鲨鱼动效。

| 问题 | 处理 | 主要入口 |
| --- | --- | --- |
| 只能看题录，缺少全库视图 | DOI 去重统计、年份图、期刊/作者/机构、全文覆盖、点击筛选、CSV；聊天复用同一统计 | `backend/literature_analytics.py`、`LiteratureOverviewView.swift` |
| 全文来源过少 | PMC 与 OpenAlex/Crossref 并发查找，跟随经核验的开放网页，保存许可/版本/哈希；每批并行 2 篇 | `app/literature/open-access.cjs` |
| 下载错误被当成无全文 | 403、超时等保留为可重试失败；原题录和手动附件入口保留 | `library-handlers.cjs` |
| 无反馈的等待 | 实际步骤、计时、阅读动效；取消额外标题请求，记录首段文字/模型耗时 | `AgentWaitingView.swift`、`chat-runtime.cjs` |
| 文件与环境可能夹带密钥 | 排除密钥文件、输出遮盖、工作进程环境白名单；设置优先钥匙串 | `app/runtime/secrets.cjs`、`WorkspaceModel.swift` |
| 不可信 PDF 链接 | 仅公共 HTTPS、DNS 检查并固定地址、逐跳校验、超时/取消/大小限制、正文身份与哈希检查 | `public-download.cjs`、`backend/literature_attachment.py` |
| 已知依赖漏洞 | Pillow 12.3.0 → 13.0.0；setuptools 84.0.0 → 84.2.1，官方轮子 SHA-256 校验 | `requirements-verified.txt`、运行时清单 |
| 干净环境的代码绘图失败 | 原生样式中的空调色板按默认颜色处理，显式配色保留；可移植验收发现并补充回归 | `backend/code_plot_runner.py` |

证据保存在 `build/product-audit-20261115/`：

- `real-agent-result.json`：实际 DeepSeek Flash，100 篇合成题录，主动调用整库统计；本次首段约 1.8 秒、总计约 3 秒、2 次模型请求。单次测量，不代表所有请求速度。密钥只在内存，聊天保存在隔离目录。
- `autonomous-fulltext-result.json`：自然语言请求后，Agent 自主列出题录、获取全文、检索和读原文；14.2 秒完成，原题录已有 13 页全文和 5 条可核验页引用。`autonomous-grounding-check.json` 抽查仪器与数值，不替代完整事实审查。
- `public-fulltext.json` / `public-index-and-retrieval.json`：DOI `10.1038/s41529-025-00680-w` 下载、补挂原题录、索引成功，检索返回 5 条页证据。`10.3390/met15030327` 出版社返回 403，仍可手动补挂。
- `final-unit-tests.log`、`final-native-tests.log`、`final-analytics-tests.log`：140 项模块测试、403 项核心测试和 4 项统计测试全部通过。旧电池样式测试复用上次的风格记忆，现已改为每次新建隔离数据目录。
- `ui/`：宽/窄、深/浅色概览与等待状态的原生离屏截图；修复动图缩放和卡片对齐。电脑控制工具持续超时，**尚未完成新应用窗口的端到端操作验收**。
- `dependency-audit-before.json` / `dependency-audit.json`：OSV 扫描前后结果；更新后 28 个 Python 包无匹配的已知公告。这不是无漏洞保证或完整渗透测试。
- `runtime-residue-cleanup.json` / `setuptools-residue-cleanup.json`：删除 125 个不属于官方轮子的旧重复文件；官方文件逐一核验，运行时审计不再计入不随包发布的字节码缓存。
- `palette-regressions.log`：空值、空列表、显式配色的 4 项检查通过；`outputs/v0.59.0/portable-relocated-verification.json` 保存候选自带运行时的 8 项离线验收，包含绘图、导出、文献、沙盒与包内容未变校验。
- `assets/`、`resources/ambient/companion/SOURCE.json`：Image 2.6 Flare 经 OpenAI 官方 Images API 生成 GIF/插画，保留提示词、参数和来源；随包素材共 406,703 字节。

本轮界面参考 [Litmaps](https://www.litmaps.com/features)、[ResearchRabbit](https://www.researchrabbit.ai/) 和 [Elicit](https://support.elicit.com/en/articles/14759154-systematic-reviews-in-elicit) 的集合概览、筛选与证据入口；没有根据题录虚构引用网络、影响因子或内容结论。

依赖依据：[Pillow 官方发行](https://pypi.org/project/pillow/)、[Pillow 安全公告示例](https://osv.dev/vulnerability/GHSA-wqgw-9xfh-qf2g)、[setuptools 公告](https://osv.dev/vulnerability/GHSA-xmj3-9gf7-h52w)。完整公告与轮子哈希保存在上述证据目录。

## 发布边界

本机候选与 Mac App Store 上架是两个验收环节。2026-11-15 已升级本机正式安装到 0.59.1，保留并核验原工作区。下面 0.59.0 候选证据保留其原始验收范围。

- 0.59.0 隔离预览曾用默认离线配置验证 5 条引用可打开对应 PDF。预览应用已按版本保留规则清理，合成题录、公开论文及验收聊天保存在 `build/local-candidates/review-0_59_0/native-data`。
- 独立候选包：`build/v0.59.0/Nexo-macOS-arm64.zip`，不含测试数据或密钥。仅本机临时签名，未公证；包与签名校验见 `outputs/v0.59.0/portable-archive.json`。正式升级应使用原有安装脚本保留已确认的数据目录。

商店构建默认离线，使用沙盒与只读书签，关闭动态绘图代码。正式发行需要发行签名、干净机器验收和公开隐私政策。当前候选没有购买入口。如果后续启用收费，届时核对发行地区的购买规则并验收购买流程。 [Apple 审核指南](https://developer.apple.com/app-store/review/guidelines/) · [App Store Connect 隐私政策要求](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy/)

## 0.59.3 条件对照和开放全文队列 · 2026-11-19

文献 PDF 原页、实验记录和已关联的数据集可向同一研究项目录入电池循环观测。对照表标出与参照不同的条件。条件完整且经过核对的观测可进入同组容量保持率图。点击单元格可回到固定版本的 PDF 页、实验记录快照、数据单元格或计算报告。

开放全文在文献库内显示进度和逐篇结果。队列暂停或应用重开后可以从上次进度继续。请求遇到站点限流时保存重试时间，需站点验证的条目显示待手动处理。

- 原生窗口验收使用合成项目，覆盖从文献列表打开 PDF、录入和保存观测、跳到固定的 PDF 第 2 页、查看同组图及负数报错。检查了 1000 点和 560 点宽的主窗口。截图和日志位于 `build/condition-qa/`。
- 190 项模块及核心回归通过，覆盖条件归组、替换 PDF 后打开历史来源、进程重开后的观测还原、模拟限流与暂停续跑。聊天图片另跑了原生拖入测试。
- 商店本地候选 `0.59.3 (3)` 在 macOS 27.2.1 Apple silicon 上通过严格签名校验，并在新沙盒容器完成首次启动。测试构建将签名校验移到为包添加 `.app` 后缀前，以避开 Finder 写入显示属性的竞态。 [Apple 签名技术说明](https://developer.apple.com/library/archive/qa/qa1940/_index.html)
- 本机缺少 App Store 发行签名身份和安装包签名身份。正式上架仍需发行签名、安装包和在干净 Mac 上完成已签名版本的全流程验收。 [Apple 审核指南](https://developer.apple.com/app-store/review/guidelines/)

## 0.59.3 首次使用和沙盒导入 · 2026-11-19

空白聊天提供导入研究数据、打开文献库和记录实验三项操作。输入框旁显示离线或待配置模型的状态，发送受限时保留草稿和附件。窄窗导入面板分别提供文件队列和实验关联入口，确认与导入结果固定在底部。参考了直接进入任务的引导方式、按项目记录实验的组织方式和文献导入入口。 [Apple 首次使用指南](https://developer.apple.com/design/human-interface-guidelines/onboarding?changes=_7) · [Benchling 实验记录](https://help.benchling.com/hc/en-us/articles/39971013709965-Plan-experiments-and-collect-data-in-the-Notebook) · [Zotero 导入文献](https://www.zotero.org/support/adding_items_to_zotero)

商店版在私有容器内暂存选中的研究文件。普通导入使用后清理副本。待继续的 PDF 导入保留副本，完成索引后释放，原件保持只读。应用、后台进程和暂存文件的访问结果以实测的文件交接路径为准。 [Apple App Sandbox](https://developer.apple.com/library/archive/documentation/Miscellaneous/Reference/EntitlementKeyReference/Chapters/EnablingAppSandbox.html)

- 在新工作区点击了原生聊天首页的三项入口。在 560 点主窗口中用合成选取结果走通新建项目和入库。另在隔离的商店沙盒中从真实系统文件选择器导入两行合成 CSV 到已有项目，界面显示新增 1 项。读回数据库核对项目关联、文件指纹和原件字节，暂存目录在提交后为空。
- 商店沙盒还从系统文件选择器导入两页合成 PDF，界面显示已索引。核对原件指纹、原始路径和索引页数后，确认暂存文件已清理。关系图另用两篇合成 PDF 验收，展开 DOI 后点击引用入口可定位原文第 2 页。
- 离线发送检查保留了草稿和附件。用合成的已发送消息点击历史缩略图，目视确认 Quick Look 完整渲染了对应原始附件。真实模型发送仍待验收。
- 207 项核心回归、112 项原生聊天断言、10 项 PDF 事务检查和选中文件暂存测试通过。签名沙盒探针还通过系统文档打开事件验证同一个子进程能读取授权原件和逐字节一致的暂存副本。原件和历史来源版本保留。证据位于 `build/first-run-qa/`。
- 商店本地候选 `0.59.3 (4)` 通过严格签名校验。携带 macOS 隔离属性的构建副本启动时被放到随机路径并停在启动检查阶段。在隔离区创建经核验的本地候选后，应用完成首次启动并生成独立沙盒数据。正式发行签名、安装包与干净 Mac 验收尚待完成。 [Apple 打包与验收指南](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution?changes=__3)

## 0.59.3 图片发送与重试 · 2026-11-19

聊天桥接允许 12 MiB 图片的完整编码。普通消息仍执行原有上限。支持读图的模型可接收粘贴图片和显式引用的研究图片。编辑旧消息带回原附件，切换模型保留草稿，未接收的补充等待用户找回。DeepSeek 超出请求体积上限时在本机提示拆分任务。 [Gemini 附件交互](https://support.google.com/gemini/answer/14903178?co=GENIE.Platform%3DDesktop&hl=en) · [DeepSeek 视觉与请求上限](https://api-docs.deepseek.com/guides/vision/)

- 原生窗口用 3.9 MB 合成图片通过实际桥接，检查 560 点窗口的读图提示。在隔离服务返回 503 后点击「找回指令与附件」，手动重试同一张图。核对两次显式请求的图片指纹相同，已发消息的原图可以点开 Quick Look。
- 独立核心用真实 DeepSeek Flash 发出一条合成图片请求。模型准确读出只存在于图片中的字符，返回流式文字，历史保存对应附件。隔离核心的工作区没有密钥副本。原生重试使用合成服务，真实模型单次测试使用核心入口。证据位于 `build/chat-image-qa/`。
- 199 项扩展核心回归、119 项原生聊天断言及 11 项消息桥检查通过。商店联网确认列出可用服务商，切换到云端后恢复已保存的钥匙串配置，许可入口指向随包文档。 [Apple 第三方数据共享要求](https://developer.apple.com/app-store/review/guidelines/#data-use-and-sharing)

## 原生运行时部署目标 · 2026-11-19

扫描应用可执行文件和随包原生组件的 arm64 部署信息。旧候选共发现 12 个组件高于应用声明的 macOS 14 最低版本。Whisper 原二进制要求 macOS 27.2，GSAS-II 的 11 个精修组件要求 macOS 15。商店构建现在写入部署检查结果，正式签名流程遇到此类不符时中止。 [Apple 部署目标说明](https://developer.apple.com/documentation/xcode/running-code-on-a-specific-version/)

Whisper 1.8.4 按原固定源码重编译，部署目标为 macOS 14，使用原模型权重。通过应用的转写入口识别了本机合成的录音，并用候选包内的签名辅助程序在独立沙盒复验。 [Whisper 上游版本](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.8.4)

GSAS-II 按原源码提交重编译 11 个组件，保留原有动态运行库。9 个 Python 扩展独立导入通过，公开 PbSO₄ 样例通过 11 项数值检查。项目运行时替换后再次验证了 5,697 个观测点、383 条反射、残差一致性和原始输入指纹。保留原引擎、构建配置与恢复材料于 `build/runtime-compatibility-qa/`。 [GSAS-II 源码](https://github.com/AdvancedPhotonSource/GSAS-II/tree/262382a8ecb8459d820dfd3b8c5d745d16165f47)

商店本地候选 `0.59.3 (10)` 纳入上述两套运行时，312 个 arm64 对象的部署目标检查通过。运行验收使用 macOS 27.2.1 Apple silicon。正式发行还需 macOS 14 实机验收、发行签名、公开隐私政策和干净 Mac 验收。 [App Store Connect 隐私政策要求](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy/)

## 0.59.3 (11) 语音输入与沙盒结构精修 · 2026-11-19

聊天输入框显示等待麦克风授权、准备录音和本机转写。录音可停止并转写，也可取消。切换聊天时结束录音，迟到的授权与转写结果不会启动录音或写进另一份草稿。商店构建检查签名中的麦克风权限和系统授权说明。 [Apple 麦克风权限](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.device.microphone) · [Apple 语音备忘录录制流程](https://support.apple.com/en-euro/guide/voice-memos/vmaa4b813415/4.0/mac/27)

在 macOS 27.2.1 Apple silicon 上启动了验签后的独立商店候选，首次运行写入离线设置与新聊天。隔离探针通过同一套原生桥接和随包签名运行时完成下列流程。记录在 `build/voice-release-qa/`。

- 6 个语音状态场景和 119 项原生聊天检查通过。把合成 AAC 交给实际本机语音入口转写，核对生成文字以及完成、取消后的临时录音清理。实体麦克风与首次系统授权仍待交互验收。
- 旧候选在 App Sandbox 中解析 CIF 时读取系统 MIME 表并报权限错误。改为直接读取已核对的本机 CIF 后，4 项来源与读取检查通过。在签名沙盒中通过应用样例入口生成公开 PbSO₄ 精修，图表可读，会话读取接口能取回同一结果。5,697 个观测点、383 条反射，独立重算的 Rwp 为 16.6462%，输入 SHA-256 与原件一致。 [GSAS-II 公开教程样例](https://advancedphotonsource.github.io/GSAS-II-tutorials/PythonScript/data/)
- 构建 11 的 312 个 arm64 对象通过部署目标检查。上架前仍需 macOS 14 实机验收、发行签名、干净 Mac 上的安装验收以及公开隐私政策。

## 0.59.3 (13) 参考路径与数据库切换 · 2026-11-19

关系图的「参考路径」显示中心论文引用的文献，包括集合外的条目。可以查看固定版次的 PDF 原页、打开 DOI 或收藏题录。用户主动查询时，Crossref 补充中心论文的公开参考。合并查询受限时，已取得的引用及题名仍可查看。 [ResearchRabbit 引文探索](https://www.researchrabbit.ai/releases/major-release-2026-11-05) · [Crossref 题录过滤](https://www.crossref.org/documentation/retrieve-metadata/rest-api/rest-api-filters/)

- 以公开论文 DOI `10.1038/s41467-024-45490-x` 实测，Crossref 返回 66 条带 DOI 的参考文献。首次分组查题名时遇到 429，保留了当时的数据与冷却状态。冷却结束后使用合并查询补齐 66 条题名，重开后离线可查，并成功收藏一条题录。签名沙盒另用同一份已核验的公开缓存，验证了 66 条题录的加载与收藏。
- 在隔离原生窗口点击了「参考路径」、集合外节点、「加入此集合」和「核对 PDF 原页」。数据库中模拟项目 A 的预览迟到和项目 B 的目录延迟，加载时仅显示项目 B 的状态提示，完成后仅显示项目 B 的数据。证据在 `build/reference-trails-qa/`。
- 22 项文献、队列及原生派发检查和 5 项文献分析检查通过。聊天生成中可以读关系图和操作开放全文队列，队列专用的存储与暂停处理继续独立运行。
- 本机测试构建 13 在 macOS 27.2.1 Apple silicon 上完成独立首启，应用签名和 312 个原生对象的部署目标通过检查。正式发行仍需发行签名、公开隐私政策及 macOS 14 上的安装和运行验收。

## 0.59.3 (14) 科研结果导出与文献联网 · 2026-11-19

图表的沙盒交付支持当前导出目录名和旧版目录名。研究数据库可以将当前项目导出为特征包。两条流程都在界面内显示结果，用户可以主动在 Finder 中定位。导出遇到同名目录会保留已有文件，产生的临时包会清理。导出保留图表版本、原始数据与脚本的对应关系，以及记录和数据集之间已经确认的关联。 [OriginLab 图表发布与导出](https://docs.originlab.com/user-guide/publishing-and-export/) · [eLabFTW 导入和导出](https://doc.elabftw.net/docs/usage/import-export/)

「仅文献联网」允许题录查询、开放全文及用户主动发起的机构流程。模型保持离线，商店版启用云端模型仍需单独确认。使用 DOI `10.1038/s41467-024-45490-x` 在隔离工作区向 Crossref 发起一次实际请求，取得 66 条参考。模型连接测试和服务商状态查询均被阻止，切回完全离线后文献请求也被阻止。 [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/)

- 本机使用 macOS 27.2.1 Apple silicon。构建 14 通过严格签名检查，独立预览首次启动后生成新的离线工作区与 1 个对话。20 项核心回归和原生文件交付回归通过。
- 签名沙盒在系统授予测试目录写权限前无法写入。通过 macOS 文件打开事件获得权限后，用随包运行时导出 PNG、SVG、PPTX 和实验特征包，并清理两条流程的临时目录。图表包核验了 22 个文件的 SHA-256 和当前图表版本。特征包核验了 1 条实验记录、1 份数据表、2 行原始值及文件关联。证据见 `build/release-handoff-qa/export-verification.json`。 [Apple App Sandbox](https://developer.apple.com/documentation/security/app-sandbox)
- 两次系统目录面板模拟均以取消结束。应用内实际选取目录仍待交互验收。正式发行签名、公开隐私政策、macOS 14 干净设备以及实体麦克风首次授权仍待验证。 [App Store Connect 隐私政策要求](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy/)

## 0.59.3 (17) 界面精简与系统选取验收 · 2026-11-19

数据库在空项目中显示一次「导入数据」。有数据后才显示搜索、筛选和列表，有可导出的实验记录时才显示「导出特征包」。项目选择集中为一个入口，关联页移除重复的「管理关联」。条件对照在窄窗和空项目中位于选项菜单。导出结果和重试在数据库内显示。文献关系图将刷新放到关系控制旁，聊天开始页去掉了与入口重复的说明。 [Apple 按钮指南](https://developer.apple.com/design/human-interface-guidelines/buttons) · [eLabFTW 数据导出](https://doc.elabftw.net/docs/usage/import-export/)

- 桌面路径中的 Xcode 测试执行器曾触发 macOS 桌面文件访问提示。测试工程、执行器、缓存、临时文件和 `.xcresult` 都迁到专用 Application Support 验收目录。该路径已完成系统目录选取和实际写出，测试期间未修改系统权限设置。 [Apple XCUIAutomation](https://developer.apple.com/documentation/xcuiautomation)
- 在构建 15 的签名沙盒中，从空聊天进入数据库，创建研究项目，使用系统面板导入两行合成 CSV，创建并确认实验关联。导出先用系统面板取消，然后重开并选中测试目录。独立校验确认写出 1 个特征包、1 条记录、1 份表、2 行原值，关联与 CSV 哈希相符，私有暂存目录已清空。Finder 控件的自动化定位断言未通过。导出证据见 `build/desktop-interaction-qa/export-verification.json`。
- 构建 17 通过严格签名检查，并在 macOS 27.2.1 Apple silicon 上首次启动到独立离线工作区。最新源码的无项目、空项目、540 点数据库和 560 点参考路径完成离屏渲染并逐图检查。41 项导入计划检查及 7 项核心回归通过。精简版的完整点击回归因两次 Xcode 自动化初始化超时仍待完成。证据见 `build/desktop-interaction-qa/launch17.json` 和 `build/desktop-interaction-qa/presentation17/`。
- 正式上架仍需发行签名、公开隐私政策、macOS 14 干净设备验收和实体麦克风首次授权测试。 [Apple 打包与验收](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)

## 0.59.3 (18) 开放全文续跑与身份核验 · 2026-11-19

切到严格离线会中止开放全文的进行中请求，并保存批量队列。通知栏显示队列范围与本轮进度。用户可在离线暂停栏启用文献联网，再主动继续原批次。在另一个文件夹发起时显示已有队列，用户可核对原范围后决定是否继续。 [Zotero 开放全文查找](https://www.zotero.org/blog/improved-pdf-retrieval-with-unpaywall-integration/) · [PMC 开放数据下载](https://pmc.ncbi.nlm.nih.gov/tools/pmcaws/)

- 回归复现了旧实现切到严格离线后两条进行中的请求都继续等待。修复后两条都被取消，批次可恢复，尚未完成的题录不会被误记为失败。53 项核心测试与 9 项 PDF 附件测试通过，覆盖来源限流、取消、持久重试与不相符附件的拒收。
- 在独立工作区用真实核心从 PMC 取得两篇公开论文。保存第一篇后切到严格离线并重开工作区，随后只请求第二篇。第二篇的正式发表 DOI 位于稿件首页末尾，修复后识别该发表信息并与题名共同核验。最终 11 页和 30 页正文均已索引，PDF 哈希、DOI 和题名一致，严格离线查询返回 5 条可定位原页的结果。此流程未发出打开窗口、文件选择器或外部应用的请求。证据见 `build/open-queue-qa/live-batch.json` 与 `build/open-queue-qa/live-resume.json`。 [11 页论文](https://pmc.ncbi.nlm.nih.gov/articles/PMC11437208/) · [30 页论文](https://pmc.ncbi.nlm.nih.gov/articles/PMC12393160/)
- macOS 拒绝打开从桌面复制且带隔离标记的候选。验收目录直接打包的构建 18 通过严格签名校验，并在 macOS 27.2.1 Apple silicon 上首次启动到新的严格离线工作区。运行、离线、恢复和限流在 501 点窄窗渲染检查通过，切换集合在 1000 点窗口渲染检查通过。证据见 `build/open-queue-qa/launch18.json` 与 `build/open-queue-qa/presentation/`。
- 打包运行时在签名沙盒中两次尝试同一篇公开 PDF。第二次读回了原队列与原题录。两次网络回退都遇到地址校验阻止下载，题录保留为可重试。签名沙盒里的实际联网下载仍待通过。证据见 `build/open-queue-qa/signed-probe18-initial.json` 与 `build/open-queue-qa/signed-probe18-retry.json`。

## 0.59.3 (19) 界面精简与 Codex 接入 · 2026-11-19

实验记录、数据库和文献库移除底部对话栏。有上下文的分析从各页进入主聊天，文献集合再次打开时复用该集合的对话。聊天侧栏在有置顶项时显示置顶区，空的本地文件夹区只显示一个添加入口。已选项目的实验列表保留页首新建按钮。 [Zotero 文献布局](https://www.zotero.org/support/quick_start_guide) · [Benchling 实验记录](https://help.benchling.com/hc/en-us/articles/39971013709965-Plan-experiments-and-collect-data-in-the-Notebook)

- 本机 MCP 由用户选择一个研究项目或集合后启动。可读指定版本记录、数据字段和原始行预览，以及原文索引的页码和版本。创建草稿时保留待审核状态。工具、连接方式和数据范围见 [Nexo MCP](codex-mcp.md)。 [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- 32 项核心回归和一项完整 MCP 集成测试通过，覆盖口令错误、浏览器来源、项目隔离、版本变化、并发重试和断开。签名沙盒探针使用随包原生桥接与运行时，从本机 MCP 协议客户端取得两行合成阻抗数据，重复调用只创建一份草稿。原生核心收到更新事件，确认后状态为「计划中」。证据见 `build/codex-mcp-qa/signed-mcp-client.json` 与 `build/codex-mcp-qa/signed-mcp-verification.json`。
- 常规打包曾遇到空间不足。本机验收包复用构建 18 的已验签运行时并重新封装最新界面与核心，严格验签和启动通过。原生隔离启动器在测试前退出两份旧 Nexo 候选。构建 19 随后在 macOS 27.2.1 Apple silicon 打开到新的严格离线工作区。证据见 `build/codex-mcp-qa/assemble19.log`、`build/codex-mcp-qa/launch-probe19.json` 和 `build/codex-mcp-qa/startup19.json`。
- 独立启动的 Codex App Server 初始化超时。当前已验收标准 MCP 客户端的本机调用，Codex 客户端自身的端到端连接及新版完整点击流程仍需验证。发布还需有效分发签名、公开隐私政策、macOS 14 干净设备和实体麦克风授权测试。

## 0.59.3 (20) 侧栏稳定与旧版清理 · 2026-11-19

构建 19 的原生回归定位到新建聊天等待时「添加本地文件夹」文字变灰。构建 20 在导航期间暂停接受点击并保持按钮外观，等待前后的视图像素一致。119 项原生显示及交互回归全部通过。常规流程重新打包并严格验签，启动器先退出构建 19，再确认构建 20 是唯一打开的 Nexo 实例。首启产生一个严格离线的新聊天，随包 MCP 核心字节与工作区一致。证据见 `build/codex-mcp-qa/native-presentation20.log` 和 `build/codex-mcp-qa/startup20.json`。

按核对清单删除构建 1–17 的 17 个本机测试应用包，保留其打包与验收记录。清单合计 9.2 GiB，文件系统可用空间增加约 7.5 GiB。正式安装和可启动的回退副本经检查仍在。见 `build/codex-mcp-qa/old-store-apps-plan.json` 和 `build/codex-mcp-qa/old-store-apps-result.json`。

## 0.59.3 (21) 数据导入与真实 Codex 联调 · 2026-11-19

导入页仅在有实验记录可选时显示关联筛选。全部成功后，结果页显示项目、文件状态、导入回执和一个「完成」按钮。未完成文件仍可重试。Codex 可以分批读取原始行，也可以调用 Nexo 的本机引擎计算整列描述统计。跨页读取核对数据版本和原件 SHA-256。

- 在签名的构建 21 中，通过真实窗口新建隔离项目、从系统文件选择器导入合成 CSV、查看单一完成按钮并核对数据库的两行原值。构建 20 的设置页关闭后，正常退出旧版，随后验证构建 21 是唯一运行的 Nexo 实例。
- 用界面复制的临时配置，分别从 OpenAI 官方稳定版 Codex 0.170.0 和本机自带的 0.169.0-alpha.11.1，通过 App Server 直接调用 MCP 工具。两者各读取两页，取回原值 20、40，以及 Nexo 本机计算的均值 30。重复保存只生成一份待审核草稿。测试使用隔离 Codex 配置和合成数据，未启动模型对话。 [Codex App Server](https://developers.openai.com/codex/app-server/) · [稳定版发布页](https://github.com/openai/codex/releases/tag/rust-v0.170.0)
- 回到 Nexo 界面将草稿确认为计划，保留版本 1 和版本 2。手动关联归档数据并导出特征包，独立核对输出中的 1 条记录、1 个已确认关联和两行原值。源文件、归档副本和导出清单的 SHA-256 一致。断开后旧连接被拒绝。
- 12 项核心回归和 41 项导入计划检查通过。证据见 `build/codex-mcp-qa/build21-live-verification.json`、`startup21.json` 和 `build21-regression.log`。正式上架仍需有效分发签名、公开隐私政策、macOS 14 干净设备和实体麦克风授权测试。

## 0.59.3 (22) 题录导入与签名沙盒全文验收 · 2026-11-19

构建 21 的系统文件面板选中 RIS 后仍禁用「打开」。构建 22 在选择后验证文件扩展名和题录格式，并让 RIS/TXT 直接显示题录预览，移除唯一导出分组的重复勾选。沙盒中由原生端复制用户选中的题录，预览完成后释放临时副本。可选的本地 PDF 只读取题录明确引用且位于所选目录内的文件。 [Apple 文件类型说明](https://developer.apple.com/documentation/uniformtypeidentifiers/uttype-swift.struct/init%28filenameextension%3Aconformingto%3A%29) · [Zotero RIS 导入](https://www.zotero.org/support/moving_to_zotero)

- 使用构建 22 的随包核心和原生桥接在签名沙盒中导入两条 RIS 题录，后台从 PMC 保存并索引 11 页和 30 页的 PDF。两份均通过 DOI、题名和 SHA-256 核验，切回严格离线后各返回 5 条可定位原页的结果。核心没有请求弹出窗口、文件选择器或外部应用。TXT 引用本地 PDF 的导入也通过，原件哈希一致。见 `build/open-queue-qa/signed-native22.json` 和 `package-core22.json`。 [PMC 开放数据下载](https://pmc.ncbi.nlm.nih.gov/tools/pmcaws/)
- 22 项核心回归通过，覆盖 RIS 暂存、附件路径限制、暂停续跑、下载校验和 MCP。构建 22 严格验签通过，启动前确认 21 已退出。正常版本目前为唯一运行的 Nexo。界面控制连接超时，XCUITest 也在启用系统自动化模式时超时，修复后的文件面板点击仍待复验。见 `build/open-queue-qa/regression22-loopback.log`、`ui22-startup.json`、`ui22-reopen.json` 和 `xcode-public22.log`。
- 按核对清单删除 9 个已退出的旧版和临时测试应用包，逻辑大小约 4.77 GiB，可用空间增加约 1.19 GiB。保留正式安装、构建 22、回退构建 21 和验收记录。见 `build/open-queue-qa/retire22-plan.json` 和 `retire22-result.json`。

## 0.59.3 (24) 发行预检与语音运行时 · 2026-11-19

商店打包可以先执行发行预检，核对描述文件的应用标识、团队、有效期和应用签名证书。发行包把提供的 HTTPS 隐私政策地址放到「设置 → 关于」。本机验收版可在同一位置打开随包说明。提交文案和审核操作步骤见 [商店候选](../macOS/store/README.md)。 [Apple 证书类型](https://developer.apple.com/help/account/certificates/certificates-overview/) · [App Store 隐私政策要求](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy/)

- 将一份过时的语音 Swift 文件移出编译目录。构建 23 的静态检查又发现旧语音二进制副本声明 macOS 27.2。打包脚本改为只复制本机语音引擎实际读取的可执行文件和模型。构建 24 在旧副本仍存在时重打，证实它没有进入应用。312 个 arm64 原生对象通过 macOS 14 部署目标检查，模型 SHA-256 与来源记录一致。见 `build/store-release-qa/package24-verification.json`。
- 14 项发行配置检查和 4 项原生隐私地址读取检查通过。实际签名沙盒用合成录音完成本机转写，确认转写和取消都清理了临时录音。构建 24 在 macOS 27.2.1 Apple silicon 严格验签后独立首启，确认旧应用退出。文献和 MCP 核心与构建 22 字节一致。见 `build/store-release-qa/preflight23.json`、`privacy-link23.json`、`signed-voice24.json` 和 `startup24.json`。
- 系统日志确认构建 22 的 XCUITest 在 macOS 自动化授权阶段超过 60 秒，执行器在进入 Nexo 前退出。RIS 选择器仍待窗口点选复验。实体麦克风首次授权、macOS 14 实机、发行签名与公开隐私政策仍待验收。本机现有的两份有效身份均为开发签名。文件系统容量符号清单补记于 `build/store-release-qa/required-reason-symbols22.json`。
- 清理构建 21、兼容检查失败的构建 23 和完成验证的语音探针包，共 3 个应用。可用空间增加约 1.13 GiB。保留正常运行的 24、回退 22、正式安装和验收记录。见 `build/store-release-qa/retire24-result.json`。

## 0.59.3 (26) Codex 草稿依据与资料卡精简 · 2026-11-19

Codex 提交实验草稿时可以附上实验记录版本、原始数据版本和 PDF 的物理页。Nexo 校验授权范围、版本和指纹，在草稿的资料卡里提供核对入口，并把依据写入导出的记录。实验记录按提交时的版本存档，普通编辑历史滚动后仍可打开。实验关联和草稿确认由用户在 Nexo 内完成。 [Benchling 冻结引用](https://help.benchling.com/hc/en-us/articles/33574821404557-Notebook-Timestamps-for-Frozen-Chips) · [eLabFTW 溯源与审计](https://doc.elabftw.net/docs/edge/usage/traceability-and-auditability/)

- 本机 Codex App Server 0.169.0-alpha.11.1 在签名沙盒中读取两行合成阻抗数据 20、40，以及本机计算的均值 30。重复提交沿用同一份待审核草稿。源实验记录的常规历史滚动到版本 3–5 后，草稿仍可核对版本 1；数据表和 PDF 第 2 页也通过版本核对。原生桥接确认草稿后，导出的 CSV 含 3 条依据，实验的数据关联保持由用户确认。关闭连接后，本机地址拒绝连接。验证使用合成数据和隔离 Codex 配置，证据见 `build/draft-evidence-qa/actual-codex25.json` 和 `signed-evidence25.json`。 [Codex App Server](https://developers.openai.com/codex/app-server/)
- 构建 26 移除资料数量行，将待审核草稿的「在聊天中分析」收入现有菜单。用联调产生的草稿检查了 650 和 1180 点两种宽度的离屏渲染，确认三项依据和确认按钮可见。正常窗口中的逐项点击仍待验证。4 项核心回归通过，见 `build/draft-evidence-qa/regression25.log` 和 `presentation26/`。
- 构建 26 通过严格签名和随包组件部署目标检查，与签名探针核对了 8 个 MCP 和草稿读写文件。启动器先正常退出构建 25，再开启构建 26 并确认唯一进程。首启生成独立离线设置和一个聊天。见 `build/draft-evidence-qa/startup26.json`。RIS 选取和实体麦克风授权仍待实窗测试。正式上架还需分发签名、公开隐私政策及 macOS 14 实机验收。
- 按核对清单删除 12 个已退出的旧验收应用、探针、构建外壳和空副本，文件系统可用空间增加约 1.27 GiB。保留构建 26、回退构建 25、正式安装和验收记录。见 `build/draft-evidence-qa/retire26-plan.json` 和 `retire26-result.json`。

## 0.59.3 (28) 文献与 Codex 草稿实窗验收 · 2026-11-20

在 macOS 27.2.1 Apple silicon 的独立工作区操作签名候选的真实窗口。构建 26 从系统文件面板选中 RIS 后启用「打开」，显示两条题录预览。启用仅文献联网后，从文献集合启动批量补充，进度与两条成功结果均留在文献库内。两份 PDF 分别有 11 页和 30 页，来源、许可、SHA-256 与实际归档一致。切回严格离线后，从检索结果打开了第 15 页。见 `build/actual-ui26/literature-archive-proof.json` 和 `03-offline-page.png`。 [PMC 开放数据下载](https://pmc.ncbi.nlm.nih.gov/tools/pmcaws/)

- 两条简短结果展开时按内容高度显示，长列表与有说明的记录继续在有限高度内滚动。文献全部可检索时隐藏「补缺失全文」入口，并在仅文献联网模式复验了菜单和列表。窗口截图在等宽 1000 像素比较中，结果区从 138 像素缩到 63 像素。见 `build/actual-ui26/queue-layout-comparison.json` 和 `08-compact-results28.png`。 [Apple 状态反馈指南](https://developer.apple.com/design/human-interface-guidelines/feedback)
- 在数据库通过系统文件面板导入两行 CSV，同一个研究项目在实验记录里关联了文献集合。构建 27 启用实际设置中的项目授权，本机 Codex App Server 读取数值 20、40，调用本机计算得到均值 30，再提交包含三项依据的待审核草稿。重复提交复用同一份草稿。通过设置断开后，原端口拒绝连接。见 `build/actual-ui26/live-client27.json` 和 `live-disconnected27.json`。 [Codex App Server](https://developers.openai.com/codex/app-server/)
- 升到构建 28 后，从草稿中逐项打开了实验记录 v1、数据表 v1 的两行原值和 PDF 第 15 页。点击「确认为计划」，独立回读确认状态与 3 项依据，数据关联仍由用户决定。两次升级都先正常退出旧进程，保留了同一份合成工作区。见 `build/actual-ui26/06-draft-page28.png`、`confirmed28-proof.json` 和 `launch28.json`。
- 构建 28 严格验签与随包组件部署目标检查通过，7 项文献下载、离线切换及 MCP 回归通过。构建 28 在严格离线模式运行。按清单删除了构建 25 和 27 的验收应用包，实际可用空间增加约 1.13 GiB，构建 26 留作回退。见 `build/actual-ui26/regression28.log` 和 `retire28-result.json`。
- 实体麦克风首次授权、macOS 14 实机、发行签名和公开隐私政策仍待完成。

## 0.59.3 (30) 从实验记录交给 Codex · 2026-11-20

实验记录的「交给 Codex」只显示当前记录版本、项目授权和复制操作。任务文本携带项目与记录定位及已保存版本。连接配置单独复制。通用设置仍可从设置按钮打开。电池卡片和本机计算入口称为「电池工具」。 [Notion MCP 连接](https://www.notion.com/help/connect-mcp-servers-to-your-notion-agent) · [Benchling 实验记录](https://help.benchling.com/hc/en-us/articles/39971013709965-Plan-experiments-and-collect-data-in-the-Notebook)

- 用构建 29 实测从选定记录交接。打开交接页时，另一个文献集合连接继续有效，界面只在对应项目启用后提供「复制任务」。本机 Codex 读取计划 v2 并重复提交后续草稿，应用只新增一份待审核记录。核对 v2 原文后，在 Nexo 实际确认了计划，存档仍指向 v2。两次临时连接均由界面明确断开。见 `build/codex-handoff-qa/other-scope-live.json`、`client-proof.json` 和 `approved-plan.json`。 [Codex App Server](https://developers.openai.com/codex/app-server/)
- 构建 30 的 `read_record` 返回已审核计划保存的依据。沿计划版本可读取固定的记录、数据和 PDF 索引。先从实窗为验收论文重建索引，再从构建 30 的实际交接页复制任务。本机 Codex 核对了实验记录 v1、CSV 原始值 20 和 40、旧索引的 PDF 第 15 页，三个 SHA-256 与计划中的指纹一致。项目取消关联文献集合时，相关来源停止向该项目连接提供。见 `build/codex-handoff-qa/reindex-before30.json`、`client30-proof.json` 和 `05-compact-copied30.png`。
- 22 项原生流程检查与 7 项核心回归通过。构建 30 通过严格验签和随包组件部署检查。启动器先正常退出旧版，独立工作区恢复原有记录，聊天清单核对一致，最终处于严格离线且临时监听已关闭。见 `build/codex-handoff-qa/launch30.json`、`chat-flow-proof.json` 和 `final-closed.json`。
- 按清单删除已退出的构建 26 与 29，实际可用空间增加约 1.15 GiB。构建 28 留作回退。见 `build/codex-handoff-qa/retire30-result.json`。
- 正式上架仍需发行签名、公开隐私政策、macOS 14 实机和实体麦克风首次授权验收。

## 0.59.3 (31) 首启、聊天图片与上架截图 · 2026-11-20

在 macOS 27.2.1 Apple silicon 的干净签名验收环境首启，确认只创建一个聊天并默认严格离线。通过系统文件面板添加合成阻抗曲线，点击附件打开 macOS 快速查看。加入损坏的 PNG 时，构建 31 会显示失败文件名并提示重选可打开的图片。有效附件仍在且能预览，严格离线时发送按钮保持禁用。聊天图片的实际模型发送待验收。见 `build/store-screenshot-qa/image-feedback31.json` 和 `08-corrupt-image31.png`。 [macOS 快速查看](https://support.apple.com/guide/mac-help/preview-a-file-mchlgtd_prev01/mac)

- 从系统文件面板导入 156 行合成 CSV，查看数据库的表格与本地统计，从数据集创建关联实验记录。题录导入同时带入 4 篇合成 PDF，可从实窗打开直接引用关系图。
- 从构建 30 的真实窗口采集文献关系图、研究数据库和实验记录，导出三张 1440 × 900 的无透明通道 PNG。候选图的原始帧、哈希与场景记录见 `build/store-screenshot-qa/app-store-candidates/screenshots.json`。 [App Store 截图规范](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/) · [实际使用画面要求](https://developer.apple.com/app-store/review/guidelines/#accurate-metadata)
- 构建 31 通过严格验签、随包部署目标检查和 17 项核心回归。启动器在图形库面板关闭后正常退出旧版，再打开唯一运行的构建 31。按清单清理了已退出的构建 28 和截图专用构建 30，实际可用空间增加约 1.15 GiB。保留构建 31、签名回退版 30、正式安装与验收记录。见 `build/store-screenshot-qa/launch31.json`、`regression31.log` 与 `retire31-result.json`。
- 上架还需发行签名、公开隐私政策与支持页面、macOS 14 实机和首次麦克风授权验收。

## 0.59.3 (32) 聊天图片重试与首段回复 · 2026-11-20

模型的第一段可显示文字到达后立即更新原生窗口，随后继续合并短时间内到达的更新。回归测试将时钟固定在同一个节流窗口内，旧代码没有发出首段事件，修复后通过。构建 32 的实窗测试让本机合成服务暂缓返回末段，窗口已经显示「已收到两张合成图片。」才释放末段。完整回复写入一条历史消息。见 `build/chat-window-qa/stream32/first-visible-before-final.json`、`07-first-visible-before-final.png` 与 `verified.json`。 [Apple 状态反馈指南](https://developer.apple.com/design/human-interface-guidelines/feedback)

- 构建 31 从系统文件面板添加两张合成 PNG。收到 503 后，「找回指令与附件」将两张图放回草稿，发送次数保持为一次。点击发送后，服务收到相同的文字和图片字节，两个附图的 SHA-256 与历史文件一致。720 点宽的窗口内，图片和文案都可见。见 `build/chat-window-qa/live-retry31.json`、`03-failed-503.png` 与 `06-narrow-sent.png`。
- 换到构建 32 后，旧回复仍可见。编辑历史消息会带回两张原图，点击历史缩略图可打开 macOS 快速查看。1120 点宽的窗口中，已发图片底部距对应消息文字 17 点。等待卡、流式回复标题和输入区目前会重复显示回复状态。 [SwiftUI 快速查看](https://developer.apple.com/documentation/swiftui/view/quicklookpreview(_:in:))
- 14 项回归通过，覆盖图片、流式协议、结束事件和原生核心。两份签名验收副本将模型地址指向本机合成服务，运行收据连同两个已关闭的监听保留在 `build/chat-window-qa/`。使用正式模型地址的构建 32 通过严格验签和随包部署目标检查，关闭临时副本后在严格离线模式打开。点击进入研究数据库页。见 `streaming32-verified.log`、`launch-current32.json` 与 `latest32-live.txt`。
- 按清单移除构建 30 和两个已退出的临时验收应用，实际可用空间增加约 0.62 GiB。保留构建 32、回退版 31、正式安装及验收记录。见 `build/chat-window-qa/retire32-result.json`。签名包连接真实模型的图片请求、macOS 14 实机与首次麦克风授权仍待验收。

## 0.59.3 (33) 聊天和图表的任务状态 · 2026-11-20

等待态只显示实际步骤和用时。首段到达后，状态移到回复正文上方。图表工作区收起对话时，输入区显示当前步骤。运行中的输入框提示「补充本轮任务」，待确认操作仍在原位置显示处理按钮。 [Apple 状态反馈指南](https://developer.apple.com/design/human-interface-guidelines/feedback) · [VS Code 聊天操作](https://code.visualstudio.com/docs/chat/chat-overview)

- 在 macOS 27.2.1 Apple silicon 的签名沙盒用本机合成服务实测。普通聊天在 1120 点和 720 点宽度下展示首段流式文本，实际发送照常更新当前任务。图表工作区使用内置 Iris 数据重绘散点图，实际展开对话后，任务状态从输入区移到对话。六种可见状态均只有一处任务文字。
- 在图表回复正在流式显示时点击停止，实际任务状态变为已取消。原散点图仍为同一份图表及一个版本，尚未发送的补充草稿仍在输入框。见 `build/chat-status-qa/interaction-proof.json`、`08-chart-streaming.png` 与 `09-chart-stopped.png`。
- 翻译生成首次发现源表缺失上一版随包的 149 条词条。从构建 32 核对并回填源表，保留原有 561 条，加入两条任务提示后五种语言共用 563 个键。补齐后重新封装并通过严格验签和部署目标检查。119 项原生聊天检查与 12 项核心检查通过。见 `build/chat-status-qa/locale-verification.json`、`native-tests33-verified.log` 与 `core-tests33-verified.log`。
- 合成监听已关闭。完整构建 33 在旧进程退出后以严格离线模式打开。按清单删除构建 31、翻译不完整的初次封包和合成验收副本，共释放约 1.16 GiB。保留构建 33、回退版 32、正式安装及验收记录。见 `build/chat-status-qa/launch-current33.json` 与 `retire33-result.json`。正式发行签名、真实模型图片发送与低版本系统实机验收仍待完成。

## 0.59.3 (34) 隐私说明、支持入口和发行预检 · 2026-11-20

启用云端模型前，可在确认界面选择「查看隐私说明」。进入「关于」后，保留现有联网策略。已配置发行地址时显示「隐私政策」和「联系支持」。本机验收包在设置内展开随包说明，涵盖本机文件、模型服务商、机构访问、Codex 授权和撤销。发行预检检查 `--privacy-policy-url` 与 `--support-url` 的配置。公开页面的可达性、联系信息和实际数据条款需在提交前核对。 [Apple 审核指南](https://developer.apple.com/app-store/review/guidelines/#privacy) · [App Store 支持网址](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/) · [Zotero 隐私说明](https://www.zotero.org/support/privacy)

- 用示例地址封装签名验收副本，实窗确认两个入口均为链接。打开正常构建后，从云端确认界面进入本机隐私说明并返回，联网策略和本机设置仍为严格离线。见 `build/release-links-qa/01-configured-links.png`、`02-local-privacy.png` 与 `strict-offline-after-review.txt`。
- 授权界面说明客户端可能按自身设置联网处理资料。在严格离线下，只授权一个合成研究项目。从本机 MCP 端口核对项目和两行数据，错误令牌被拒绝。点击「断开」后原端口拒绝连接。见 `build/release-links-qa/mcp34-live.json` 与 `mcp34-disconnected.json`。
- 25 项网址与模拟发行预检、8 项联网和界面本地化回归通过。本机只查到两份开发签名身份，发行应用与发行安装包签名身份均未找到。构建 34 通过本机严格验签和随包部署目标检查。公开隐私与支持地址、发行描述文件与证书、实际隐私申报和实机验收仍是发布条件。
- 正常构建 34 在旧实例退出后打开，确认当前唯一运行且处于严格离线。清理构建 32 和示例链接副本，实际可用空间增加约 1.13 GiB。保留回退构建 33、正式安装和验收记录。见 `build/release-links-qa/launch-current34.json` 与 `retire34-result.json`。

## 0.59.3 (35) 数据库与 Codex 复核 · 2026-11-20

数据库选中数据集后，从同一个「分析与复核」菜单进入 Codex 交接或实验背景分析。交接任务只复制项目、数据集、版本和原件 SHA-256。Codex 可查阅原始行、调用本机整表统计，并提交引用该版本的待审核草稿。实验记录保留原件查看和计划确认入口。 [Benchling Results](https://help.benchling.com/hc/en-us/articles/39954660101773-Capture-data-with-Results)

- 在 macOS 27.2.1 Apple silicon 的隔离签名版实测 1120 和 720 点宽窗口。两种宽度均只显示一个分析菜单。窄窗进入原有的实验背景分析流程。文献集合连接启用时，交接界面提示先断开，原连接维持原授权范围。分别从界面断开文献集合和研究项目后，两个端口均拒绝连接。见 `build/dataset-codex-qa/02-other-scope35.png`、`03-project-handoff35.png` 与 `narrow-native-analysis35.txt`。
- 从实际交接界面复制任务，由本机 Codex App Server 分两页读取合成阻抗值 20 和 40，调用 Nexo 算出均值 30，核对了版本或指纹错误时的拒绝行为。重复提交复用同一份草稿。随后在实验记录打开 v1 原表并确认为计划。只读回查确认数据指纹、已归档计算与关联均保持一致。验收使用合成数据，未开启模型对话。见 `client35-proof.json`、`04-frozen-source35.png`、`confirmed35-proof.json`。 [Codex App Server](https://developers.openai.com/codex/app-server/)
- 25 项原生流程检查及 10 项核心回归通过，五种语言共 571 条键。构建 35 通过严格验签和随包部署目标检查。启动前正常退出构建 34，目前只运行严格离线的构建 35。清理构建 33 和两份已被取代的测试包，文件系统可用空间增加约 658 MiB。构建 34 留作回退，保留正式安装、独立数据和验收记录。见 `launch35.json`、`retire35-plan.json` 和 `retire35-result.json`。
- 正式发行仍需发行签名、公开隐私与支持页面、macOS 14 实机验证、真实模型图片请求和实体麦克风首次授权。

## 0.59.3 (36) 文献关系与原页复核 · 2026-11-20

从展开的论文关系可使用「关系操作」设为中心或交给 Codex。查看 PDF 原页后返回，恢复中心论文、关系类型与展开项。研究项目已关联该集合时，交接可沿用当前授权。关系工具返回引用方向、共同参考与物理页，比较结论还要从各篇正文核对。 [ResearchRabbit 关系图](https://learn.researchrabbit.ai/en/articles/17309356-how-to-read-the-citation-map-in-researchrabbit) · [Scite 引用语境](https://help.researchsolutions.com/hc/en-us/articles/31949706499220-What-is-the-difference-between-Citations-and-Citation-Statements-How-is-scite-different-from-other-citation-indexes) · [OpenCitations 引文接口](https://github.com/opencitations/oc_docs/blob/main/docs/api/quickstart.md)

- 从原生文件面板导入两条合成 RIS 题录及其 PDF。35 号由共同参考页打开 PDF 后返回会重置为直接引用。36 号在改选中心论文后打开同一关系的 PDF 第 2 页，返回时保留了原展开项。1120 与 720 点宽度均能操作同一个关系菜单。长题名在图节点按宽度截短，详情保留完整题名。见 `build/dataset-codex-qa/baseline35-return.txt`、`build/citation-handoff-qa/02-source-page36.png`、`return-to-pair36.txt` 与 `05-narrow-relation36.png`。
- 本机 Codex App Server 通过已有的研究项目连接核对了两篇合成论文的引用方向、两处共同参考页，以及两篇正文第 1 页的测试温度。两份归档 PDF 指纹与导入前一致。过期索引被拒绝。回归还覆盖取消集合关联、错误授权集合和机构全文限本机。联调使用合成资料，模型对话未发送。关闭接口后端口拒绝连接。见 `client36-proof.json` 与 `mcp36-disconnected.json`。
- 29 项原生流程检查、5 项关系与书目检查和 18 项核心回归通过，五种语言共 576 条键。构建 36 严格验签与随包部署检查通过。启动前正常退出构建 35，目前只运行严格离线的构建 36。按清单删除了已被替代的构建 34，可用空间增加约 582 MiB。保留构建 35 回退包、正式安装与隔离验收数据。见 `launch36.json` 和 `retire36-result.json`。

## 0.59.3 (37) 文献图题名与原页返回 · 2026-11-20

只有一条连线时，两篇论文在图上横向排列，图高从 320 缩到 184 点。节点题名可用两行，超长题名居中缩略。图下详情保留完整题名。关系图内打开 PDF 时，阅读区显示「返回关系图」，回到原展开项。 [ResearchRabbit 窄范围地图](https://learn.researchrabbit.ai/en/articles/18438318-using-researchrabbit-maps-in-your-published-work) · [Zotero PDF 阅读](https://www.zotero.org/support/pdf_reader)

- 实窗用两篇题名前缀相同的合成论文验收。1280 和 720 点宽的窗口中，两节点分别横向间隔 400 和 310.5 点，题名可区分。两种宽度下均打开物理第 2 页、点「返回关系图」并保留中心论文与共同参考。普通列表能返回题录列表。回到关系图后打开「交给 Codex」，交接仍显示这两篇论文及其集合。见 `build/literature-reader-qa/graph-narrow-37.png`、`pdf-wide-37.png` 和 `route37-proof.json`。
- 18 项文献、后台任务和 MCP 回归通过。离屏渲染通过，覆盖窄窗长题名、直接引用和参考路径。五种语言有 577 条键。构建 37 严格验签与随包部署检查通过，在正常退出 36 号后打开，验收工作区全程严格离线。
- 已按清单删除被替代的 35 号测试包，文件系统可用空间增加约 582 MiB。目前只运行构建 37。保留 36 号回退版与正式安装。见 `launch37.json`、`retire37-result.json`。

## 0.59.3 (38) 本机语音取消与恢复 · 2026-11-20

「取消转写」仅在本机转写时显示。点击后语音按钮回到可录入状态，已有草稿仍在输入框。核心按录音标识停止转写，等进程关闭后清理音频与转写中间文件。退出应用时也处理进行中的录音和转写。 [Apple 进度指示指南](https://developer.apple.com/design/human-interface-guidelines/progress-indicators) · [Whisper 本机命令行](https://github.com/ggml-org/whisper.cpp/blob/master/examples/cli/README.md)

- 独立签名副本通过合成音频输入测试。包含随包 Whisper 和模型在内的 7 项运行文件与正常 38 号候选一致。看到实际 Whisper 进程后点击「取消转写」，约 0.3 秒时进程及临时文件已消失，输入框只显示原有草稿。第二次转写成功追加可编辑文字，严格离线时发送按钮维持禁用。验收期间麦克风未打开。见 `build/voice-cancel-qa/voice38-proof.json`、`01-local-transcription38.png` 和 `03-retry-editable38.png`。
- 6 个原生输入流程和 14 项核心回归通过，覆盖迟到回复、同时取消、应用退出和 MCP。正常构建 38 通过严格验签与随包部署检查。先退出 37 号，再在实际窗口验收合成副本，结束后退出该副本才打开正常 38 号。正常版仅显示待用的语音按钮。删除 36 号及已完成的合成副本，实际可用空间增加约 628 MiB。保留 37 号回退、正式安装与验收记录。见 `launch-current38.json` 和 `retire38-result.json`。
- 对照 Apple 的隐私清单文档，修正了发行说明中 Required Reason API 的平台范围。Mac 发行仍需按实际收集行为提供隐私资料。本机预检未找到应用发行签名和安装包发行签名。首次实体麦克风授权、真实模型图片发送、macOS 14 实机和公开隐私与支持页面仍待验收。 [Apple 隐私清单文档](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files)

## 0.59.3 (39) 全文队列历史 · 2026-11-20

重新进入集合时，已全部保存的批次默认收起。从原有的集合菜单选择「查看上次全文队列」即可展开逐篇结果。后台处理、暂停、限流等待和失败仍在集合内显示。在当前页面发起或看到运行的批次保留本轮反馈。 [Safari 下载记录](https://support.apple.com/en-au/guide/safari/sfri40598/27.0/mac/27) · [Apple 进度指示指南](https://developer.apple.com/design/human-interface-guidelines/progress-indicators)

- 38 号实窗收起已完成提示后，切到聊天再返回会重新显示。39 号切换页面及完整退出重启后，历史提示默认收起。在 1120 和 720 点宽窗口均能从原菜单展开两篇本机已保存的结果。点击题名定位到开放全文 PDF 第 1 页，期间应用没有弹出对话框，队列记录指纹保持一致。见 `build/open-queue-notice-qa/queue39-proof.json` 和 `05-narrow-history39.png`。
- 31 项核心回归和 16 项离屏渲染检查通过，覆盖暂停、续跑、限流等待和集合隔离。实窗使用已归档 PDF，网络回归使用合成响应。39 号通过严格验签及随包部署检查，先退出 38 号再打开 39 号，复查重启时也确认旧进程退出。
- 按清单删除 37 号旧验收包和本轮临时渲染构建，实测可用空间合计增加约 703 MiB。目前只运行 39 号，保留 38 号回退、正式安装和验收记录。见 `retire39-result.json` 和 `render39-cleanup.json`。

## 0.59.3 (41) 文献阅读与页码引用 · 2026-11-20

从已完成的全文队列打开论文时，队列随即收起。阅读栏保留题名、当前 PDF 页、章节和引用操作。DOI、许可、来源及阅读提示可按需打开。选择同页原文后，「引用此页」切换为「引用摘录」。 [Apple 预览的 PDF 阅读](https://support.apple.com/en-mide/guide/preview/prvw11470/mac) · [Zotero PDF 阅读和摘录](https://www.zotero.org/support/pdf_reader) · [Zotero Reader 源码](https://github.com/zotero/reader)

- 用同一篇已归档的开放全文对比 1120 × 700 点窗口。PDF 内容上缘提前 293 点，阅读区高 532 点。从第 1 页滚到第 2 页后，引用表单显示第 2 页。章节菜单跳到第 7 页。来源详情可查 DOI 和许可，文献操作菜单可进入条件对照。见 `build/reader-focus-qa/01-baseline-reader39.png`、`build/reader-selection-qa/02-reader41-wide.png` 与 `scroll-proof.json`。
- 在 720 点宽窗口打开关系图中的合成论文第 2 页，用鼠标选择原句并保存到隔离的合成实验记录。核对了摘录、页码、索引版本和 PDF 指纹。40 号在返回关系图后切回列表时会沿用旧选区状态。41 号复验时仍回到同一组论文关系，切回列表后保留第 2 页并恢复「引用此页」。已关联实验中的保存记录仍可回查。见 `reader-experiment-proof40.json`、`selection-reset41.json` 和 `13-reader41-experiment-link.png`。
- 118 项原生检查和 32 项核心回归通过，包含 MCP 授权范围与重试安全的草稿写入。两份开放全文原件指纹与归档时一致。41 号通过本机严格验签与随包部署目标检查。实窗使用 macOS 27.2.1 的离线验收环境。应用与安装包的发行签名、公开隐私与支持网址及 macOS 14 实机验收仍待完成。见 `reader41-proof.json`。
- 关闭 40 号后启动 41 号。按清单清理 38 号、被修复替代的 40 号及临时编译产物，实测可用空间增加约 1.29 GiB。当前只运行 41 号，保留 39 号回退版、正式安装和验收记录。见 `launch-upgrade41.json` 与 `retire41-result.json`。

## 0.59.3 (42) Codex 草稿回传与审核 · 2026-11-20

Codex 保存新草稿后，窗口顶部出现「审核 Codex 草稿」，打开最近收到的记录。用户可以留在原页面继续工作，也可以从实验记录的状态菜单筛选「待审核」。窄窗打开实验记录后，标题旁可返回列表。 [Apple 状态反馈指南](https://developer.apple.com/design/human-interface-guidelines/feedback) · [GitHub 收件箱筛选](https://docs.github.com/en/subscriptions-and-notifications/reference/inbox-filters)

- 41 号实测可保存隔离项目草稿，数据库窗口缺少回查入口。42 号在 720 点宽窗口由本机 Codex App Server 读取合成阻抗 20 和 40，调用 Nexo 得到均值 30。草稿到达后数据库留在原数据集，无自动弹窗。打开审核入口直达刚收到的草稿，可查阅原件 v1。重复提交只复用同一份记录。见 `build/codex-review-qa/baseline41.json`、`client42-proof.json`、`03-codex-receipt42.png` 和 `04b-codex-source42.png`。
- 在实窗确认草稿后，记录进入计划，数据库只读复查确认来源版本和原件 SHA-256 保持一致。返回列表后，「待审核」仍可找回 41 号保存的草稿，已确认的 42 号草稿已移出该筛选。验收全程严格离线，未启动模型对话。测试结束后在设置断开授权，端口拒绝再次连接。见 `review42-proof.json` 和 `disconnected42.json`。
- 60 项 Swift 检查、18 项核心回归和 2 项翻译检查通过。补齐了三项测试入口的商店配置编译依赖。42 号通过严格验签和部署目标检查，旧 41 号正常退出后才打开。按清单删除 39 号及本轮临时编译缓存，约回收 646 MiB。保留 41 号回退构建、正式安装及验收记录。见 `launch-upgrade42.json` 和 `retire42-result.json`。

## 0.59.3 (43) 草稿状态与窄窗精简 · 2026-11-20

42 号打开待审核的 Codex 草稿时，标题旁显示「计划中」，正文另有「待审核」。43 号把当前状态和「确认为计划」放在标题同一行，移除正文的重复状态区。窄窗列表去掉重复的「实验记录」标题。 [GitHub 草稿状态操作](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/changing-the-stage-of-a-pull-request)

- 用先前由 Codex 提交的合成草稿，在 720 与 1120 点窗口打开记录，两种宽度都只有一个「待审核」标签。确认前可在「待审核」找到草稿，确认后进入「计划中」，待审核列表显示空状态。两份审核记录的来源版本和归档数据 SHA-256 复查一致。见 `build/notebook-status-qa/02-draft-narrow43.png`、`03-draft-wide43.png`、`04-confirmed-status43.png` 和 `status43-proof.json`。
- 8 项 Swift 回归通过，覆盖草稿与计划筛选、归档状态、切换项目及保留迟到编辑。43 号通过严格验签和随包部署目标检查。42 号正常退出后启动 43 号。按清单移除 41 号，约回收 637 MiB。两轮清理合计回收约 1.25 GiB。当前只运行 43 号，保留 42 号回退、正式安装和隔离验收证据。见 `launch-upgrade43.json` 和 `retire43-result.json`。
- 实窗验收在 macOS 27.2.1 Apple silicon、严格离线下完成。43 号的本机发行预检未找到应用或安装包的发行签名身份，公开隐私及支持网址尚未配置。macOS 14 实机、真实模型图片发送和实体麦克风首次授权待验收。

## 0.59.3 (44) 归档数据翻页与 Codex 行段交接 · 2026-11-20

数据库预览和实验草稿中的归档依据按数据行号浏览，每页最多 20 行。多页表显示当前行段、总行数和两个翻页按钮。读取每页时核对数据版本及原件 SHA-256。遇到读取失败时保留上一页已核对的数据，并显示重试。 [DBeaver 分批读取](https://dbeaver.com/docs/dbeaver/Navigation/) · [Datasette 行范围显示](https://docs.datasette.io/en/latest/changelog.html)

- 经 43 号的系统文件选择器导入 47 行合成 CSV，确认数据已完整归档，原界面只展示前 20 行。44 号实窗在 720 和 1120 点宽度都能浏览末页第 41–47 行。核对了第 21 行的零值、翻页边界和本机整表统计。切换数据库页签或调整窗口宽度会保留当前页。改选旧的两行数据集只显示其数据，重新选中 47 行表时从第一页开始。见 `build/dataset-rows-qa/baseline43-proof.json`、`rows44-main.json` 和 `09-current44.png`。
- 从末页复制的 Codex 任务包含当前行段、版本和指纹。官方本机客户端按任务的 `offset=40`、`limit=7` 读取第 41–47 行，由 Nexo 计算出整表 47 行、该数值列 46 个数值和 1 个缺失值，并拒绝错误指纹。重复提交只保留一份草稿。数据库在草稿到达时留在末页，随后从审核入口打开实验记录与归档末页，确认计划后原件指纹一致。联调全程使用合成数据与严格离线，未启动模型对话。测试结束后撤销连接，端口拒绝访问。见 `client44-proof.json`、`08-frozen-draft-source44.png`、`rows44-proof.json` 和 `disconnected44.json`。
- 55 项 Swift 检查、3 项核心回归及 2 项翻译检查通过。文献关系、聊天附件、数据库与等待界面组合渲染通过。44 号通过严格验签和随包部署目标检查，正常退出 43 号后打开。按清单删除 42 号和临时渲染编译产物，实测回收约 664 MiB。当前只运行 44 号，保留 43 号回退包、正式安装及验收记录。见 `launch-upgrade44.json`、`retire44-result.json`。
- 本机发行签名身份和公开隐私及支持网址仍待配置。macOS 14 实机、真实模型图片发送及实体麦克风首次授权仍待验收。

## 0.59.3 (45) 草稿审核后返回原表 · 2026-11-20

在数据库查看数据集时打开新回传的 Codex 草稿，左上角原有后退键显示「返回数据库」。返回前保存编辑，恢复原项目、数据集、页签、搜索、关联筛选和归档行段。原数据版本变更时，提示并打开当前版本第一页。 [Apple 工具栏导航](https://developer.apple.com/design/human-interface-guidelines/toolbars) · [DBeaver 结果导航](https://dbeaver.com/docs/dbeaver/Navigation/)

- 44 号实窗完成末页依据核对后，后退键不可用。手动进入数据库再选回数据集时显示第一页。45 号在 1120 点窗口用本机 Codex 生成草稿，经实验记录打开归档末页，修改标题并按后退键。数据库恢复第 41–47 行、搜索词和关联筛选，实际筛选结果仍为两项中的一项，标题已保存在原草稿。见 `build/review-return-qa/baseline44-proof.json`、`same45-proof.json` 和 `07-restored-wide45.png`。
- 在 720 点窗口从第一个合成项目审核第二个合成项目的回传。修改仍保存在第二个项目，返回时恢复第一个项目的「实验与文献」页签、搜索及筛选。切回数据预览仍是原表末页。验收使用本机客户端和合成项目，两次连接在测试后均已撤销。见 `cross45-proof.json`、`08-restored-narrow-cross45.png` 和两份断开记录。
- 18 项导航回归和 2 项翻译检查通过，覆盖保存失败后的重试、跨项目和版本变动。另运行本机格式回归，9 个新威 NDAX 共 117,663 行，一份 Excel 的 6 个选区、6 张内嵌图和 6 张 PNG 通过，循环图生成并导出四种格式。Origin OPJU 按现有规则跳过，17 个测试原件的 SHA-256 一致。见 `navigation45.log`、`locale45.log` 和 `real-formats45.log`。
- 45 号通过本机严格验签和随包部署目标检查。44 号退出后才启动 45 号。移除已被替代的 43 号隔离测试包，实测回收约 582 MiB。保留 44 号回退包、正式安装和验收证据。见 `launch-upgrade45.json` 和 `retire45-result.json`。发行签名、公开隐私与支持网址及 macOS 14 实机验收待完成。

## 0.59.3 (46) 草稿审核后返回文献原页 · 2026-11-20

从文献库打开 Codex 草稿时，原有的左上角返回箭头显示「返回文献库」。保存编辑后恢复集合、搜索和文件夹。关系图恢复关系类型、中心论文和展开的关系。若从关系图进入 PDF，则恢复固定索引版本和物理页码，阅读器的「返回关系图」可继续查看原关联。流程参考了关系图内连续探索和按文档指纹恢复阅读位置的做法。 [ResearchRabbit 关系图指南](https://learn.researchrabbit.ai/en/articles/12439939-how-to-use-researchrabbit-a-step-by-step-guide) · [PDF.js 阅读历史源码](https://github.com/mozilla/pdf.js/blob/master/web/pdf_history.js#L89-L160)

- 45 号在合成 PDF 第 2 页打开草稿后，左上返回键不可用。用侧栏回文献库只恢复 PDF 页，原关系图入口已丢失。46 号在 1120 点窗口直接恢复展开的共享参考关系，在 720 点窗口先恢复 PDF 第 2 页，再用阅读器返回同一组论文。两份草稿的标题修改均落盘为版本 2。见 `build/literature-return-qa/baseline45-proof.json`、`graph46-proof.json` 和 `reader46-proof.json`。
- 本机 Codex 0.169.1 用 MCP 核对两份合成论文的共同参考和源 PDF 指纹，再各提交一份带两条原页依据的草稿。联调在严格离线副本完成，测试后确认连接已关闭。21 项原生导航、18 项核心及本地化回归和离屏渲染通过。见 `graph46-client.json`、`reader46-client.json`、`review46-disconnected.json`、`navigation46.log`、`core46.log` 和 `overview46.log`。
- 45 号正常退出后启动通过本机严格验签和部署目标检查的 46 号。移除 44 号隔离包、旧 XCUITest 执行器和可重建编译缓存，实测回收约 942 MiB。签名回退版保留 45 号，六份历史测试结果保留。应用及安装包发行签名、公开隐私和支持网址、macOS 14 实机、真实模型图片发送及实体麦克风首次授权待验收。见 `launch-upgrade46.json`、`retire46-result.json` 和 `release-readiness46.json`。

## 0.59.3 (48) 实验资料与原始数据往返 · 2026-11-20

实验「关联资料」显示已确认的原始数据关联。数据库打开关联实验，或从 PDF 打开已关联实验时，可用同一个左上角箭头按来路返回。编辑先保存，每一步恢复原来的记录页签、数据行段、筛选或 PDF 页。关联资料页用实验标题标明当前记录。 [eLabFTW 实验和资料关联](https://doc.elabftw.net/docs/usage/user-guide/experiments/#linked-resourcesexperiments) · [Apple 工具栏导航](https://developer.apple.com/design/human-interface-guidelines/toolbars)

- 46 号实窗中的「关联资料」缺少已确认的数据表。从数据库末页跟随实验关联后，手动循链接回数据库会打开第一页。47 和 48 号在原生窗口中显示原始数据，从一条记录继续打开数据后可以逐步返回。48 号将实验标题保存为版本 3，回到「关联资料」，再恢复数据库的搜索、关联筛选、页签和第 41–47 行。测试覆盖 1120、720 点窗口，另在 560 点核对标题。测试前后原件及归档的 SHA-256 与最初导入时一致。见 `build/linked-research-qa/baseline46-proof.json`、`database48-proof.json` 及 `07b-notebook48-compact-title.png`。
- 720 点下从共享参考图打开 PDF 第 2 页，经「已关联实验」打开合成记录后回到该 PDF 原页，再回到同一论文关系。另用本机 Codex 0.169.1 通过 MCP 核对两份合成论文，提交两条原页依据，打开草稿后回到原关系图。联调用严格离线副本，测试后连接已关闭。见 `literature48-proof.json`、`codex48-client.json`、`codex48-proof.json` 和 `codex48-disconnected.json`。
- 28 项原生导航检查通过。此前 47 号的 118 项原生聊天和 4 项核心回归通过。47 号退出后开启 48 号。清理 45、46 号测试包和早期离屏编译产物，实测回收约 1.26 GiB，保留 14 张历史渲染截图。见 `navigation48.log`、`chat47.log`、`core47.log`、`launch-upgrade48.json` 及 `retire48-result.json`。

## 0.59.3 (49) 实验记录窄窗工具栏 · 2026-11-20

560 点窗口中项目名称和保存反馈保留在页首。电池工具和版本历史进入已有的记录操作菜单。「关联资料」显示实验标题，原始数据用链接颜色标示。560 点和 720 点已用合成记录离屏渲染并检查。见 `build/linked-research-qa/toolbar49-560.png`、`toolbar49-720.png` 和 `render49.log`。

- 141 项项目测试、28 项原生导航及两项本地化检查通过。五种语言共 616 条键。49 号通过严格签名和随包部署目标检查。48 号退出后开启 49 号，本机启动日志记录工作区已连接。实窗验收阶段确认 Mac 已锁屏，菜单操作待解锁后在原进程复验。保留已完成实窗验收的 48 号及其回退包 47 号。见 `project49.log`、`navigation49.log`、`locale49.log`、`launch-upgrade49.json`、`screen-gate49.json` 和 `release-readiness49.json`。

## 聊天进入所属研究项目 · 2026-11-20

侧栏的实验记录和数据库以及空白聊天的相应快捷入口，都会进入聊天已关联的研究项目。先保存上一项目的实验修改，再打开目标。如果保存失败或项目已失效，聊天会显示原因。顶部以项目名称提示当前归属，模块切换统一使用侧栏。 [Benchling 项目和文件夹导航](https://help.benchling.com/hc/en-us/articles/9684267691021-Navigate-your-Benchling-account)

- 在独立离线本机核心中创建两个合成项目并各导入一份 CSV。从关联第二个项目的聊天进入数据库，先前项目的记录保存为版本 2。数据库只返回第二个项目的数据，切到实验记录仍在该项目。聊天的未发文本保留。两份 CSV 的 SHA-256 核对一致。用同一项目授权 MCP，读取到 20 和 40，读取前一项目的数据被拒绝。撤销后连接不可用。见 `build/chat-project-navigation-qa/bridge-proof50.json`、`ChatProjectBridgeQA.swift` 及 `bridge50.log`。
- 40 项原生导航检查和 18 项核心回归通过，覆盖旧聊天格式、按本地文件夹找到关联项目、目标删除、旧记录保存失败和已有研究项目手动选择。五种语言共 618 条键。已检查 560、720、1120 点离屏截图。Mac 仍锁屏，49 号原进程继续运行。本轮导航改动已通过源码与本机核心验收，实窗流程待解锁后续验。见 `navigation50.log`、`core50.log`、`linked-chat-560.png`、`linked-chat-720.png`、`linked-chat-1120.png` 和 `screen-gate.json`。

## 0.59.3 (50) 论文引用到指定实验 · 2026-11-20

从聊天打开文献引用，沿用该聊天的研究项目和明确关联的实验。从文献库引用，如果集合只关联一个研究项目，表单预选该项目，由用户指定实验。新增实验的入口合并到记录菜单。归档记录和实验方案不能作为此次关联的目标。 [eLabFTW 选择关联实验](https://doc.elabftw.net/docs/usage/user-guide/experiments/#linked-resourcesexperiments)

- 在两个离线合成项目中导入 PDF。核对引用写入目标记录，保留物理第 2 页、逐字摘录、索引版本及文件 SHA-256。另一个项目的未保存输入保留。在同一实验编辑后再次引用，先保存编辑，再更新原有文献关联。新建记录保存为计划。27 项原生检查、5 项核心及本地化回归、141 项项目测试通过。五种语言共 646 条键。560 和 720 点截图已检查。见 `build/evidence-project-qa/bridge-proof.json`、`native.log`、`core.log`、`project.log`、`library-link-560.png` 和 `chat-link-720.png`。
- 50 号候选通过严格验签、部署目标检查、最新 Swift 源码与随包文件核对。16 项聊天、项目和流式反馈回归通过。命令行直接启动 49 和 50 的签名运行时均返回相同的退出状态。用开发运行时执行 50 号随包代码，MCP 读到目标实验和同一物理页，拒绝前一项目的记录，撤销后端口关闭。49 号原进程仍在运行，50 号实窗验收待桌面解锁。见 `candidate50.json`、`scope-core50.log`、`standalone-runtime50.json`、`package-source-proof50.json` 和 `screen-gate.json`。
- 按清单移除 4 个过时的合成测试应用和 4 份可重建 Swift 缓存，实测释放约 741 MiB。验证 194 份保留的验收文件和应用信息的指纹。保留 47 至 49 号隔离包和正式安装。首轮联调一份合成 PDF 暂存在工作区之外，已按指纹清除，随后联调在独立目录通过。见 `retire-probes-result.json` 和 `synthetic-stage-cleanup.json`。

## Codex 断开与待审核草稿 · 2026-11-20

点击「断开」后立即撤销授权并关闭本机接口。等待依据核对的草稿请求取消。已经开始写入的草稿先完成保存，再显示「已断开」。使用原请求标识重试可取回同一份草稿。交接窗口和设置使用同一断开状态，并在原有状态行显示「正在断开」。 [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

- 在两个隔离离线项目中，通过本机 MCP 复现两个断开时机。已开始写入时，连接先关闭，草稿保存事件先于断开确认。重新授权后重试得到同一记录。还在核对依据时断开，直接切换到另一个项目，两个项目均未新增该请求的草稿。14 项核心、本地化及退出测试和 141 项项目测试通过。以真实随包标志离屏检查 560 点的交接窗口。见 `build/mcp-disconnect-qa/core.log`、`project.log`、`connected.png` 和 `disconnecting.png`。
- 改动已在当前源码验证。50 号是最近的签名候选，Mac 仍锁屏，49 号为唯一运行实例。本机系统为 macOS 27.2.1，候选声明最低为 macOS 14.0。本机当前未找到应用和安装包发行签名身份，候选的公开隐私政策与支持网址也尚未配置。见 `build/mcp-disconnect-qa/release-gate.json` 和 `build/evidence-project-qa/screen-gate.json`。

## 特征包按关联版本导出 · 2026-11-20

实验记录、已确认数据关联及报告从同一个数据库读快照中导出。每个关联数据版本解析一次，并以该版本的原件指纹生成 CSV、JSON 和关联清单。同一个数据集有两个已关联版本时，分成两份表。较早的关联缺少版本时，使用读快照中的数据版本。包写完后才可交付，写入异常会清理此次暂存。 [SQLite 快照隔离](https://sqlite.org/isolation.html#isolation_and_concurrency)

- 修复前的三个回归分别复现了旧关联拿到当前数据、导出混入并发新增的关联、写入失败留下片段。修复后核对了两份数据版本各自的完整行和文件指纹、旧版关联兼容、以同一次快照读取、失败清理和重试。20 项后端、11 项本机核心与 MCP、141 项项目测试通过。见 `build/feature-export-qa/baseline.log`、`python.log`、`core.log` 和 `project.log`。
- 在商店模式的离线本机核心中，用两个独立项目验收真实测试数据。第一包交付 9 份新威数据共 117,663 行和一份本机计算报告。第二包交付 6 个 Excel 选区共 97 行。核对每份表的单独版本、CSV 行数、JSON 末行、关联指纹和包内文件 SHA-256。10 份原件指纹一致；未关联对照表排除，临时工作区及导出副本已清理。原生交付的同名保护、越界拒绝和失败清理也通过。见 `real-export-proof.json` 和 `delivery.log`。
- 本轮源码已验证。桌面仍锁屏，49 号为唯一运行的 Nexo，50 号是最近的签名候选，实窗验收待解锁。见 `build/evidence-project-qa/screen-gate.json`。

## 文献队列的本机索引状态 · 2026-11-20

PDF 下载后仍在本机索引时，文献列表的进度条显示索引数量和已保存数量。重新打开工作区会恢复实际附件状态，手动补挂 PDF 也会更新原队列。仍在索引的条目不会重复下载，全部保存后，历史结果默认收起。 [Safari 下载状态与历史](https://support.apple.com/en-au/guide/safari/sfri40598/27.0/mac/27)

- 在严格离线的独立文献库中，用两份合成 PDF 验证了重开后恢复索引结果、在原队列记录手动补挂、附件指纹和事件写入顺序。外网请求为零。30 项下载核心、19 项 MCP 与实验记录回归、141 项项目测试通过。五种语言共 649 条键。见 `build/literature-batch-index-qa/core.log`、`mcp.log` 和 `project.log`。
- 用原生文献界面离屏检查了 540 和 1120 点的进度条及折叠行为。桌面仍锁屏，49 号是唯一运行实例。50 号候选待实窗验收，本次队列变更已在当前源码验证。见 `build/literature-batch-index-qa/local-indexing-540.png`、`local-indexing-1120.png` 和 `build/evidence-project-qa/screen-gate.json`。

## 0.59.3 (51) 合并候选与随包验收 · 2026-11-20

用 Xcode 27.2 从当前源码完整构建。51 号包含按版本导出、Codex 断开和文献队列修复。签名通过严格校验，应用的沙盒、麦克风和本机监听权限已核对。应用和 311 个内置原生组件通过 macOS 14 部署目标检查。77 个 Swift 文件在构建期间指纹一致，167 个随包核心及本地化文件与工作区逐字节一致。见 `build/current-candidate-qa/package51.log`、`staged51.json` 和 `postvalidation51.json`。

- 使用合成 PDF 和项目，在已移入隔离目录的随包代码上通过 13 项下载与 MCP 回归，覆盖索引恢复、离线手动补挂、项目隔离和草稿持久化。运行所用 Node 和 Python 来自已审核运行时。见 `package-regression51.log`。
- 用本机安装的 Codex CLI 0.169.1 读取两页阻抗数据、核对本机均值 30、提交待审核草稿并验证幂等重试。断开后端口关闭。用随包核心和原生文件交付代码另行导出 9 份 NDAX 表和 6 个 Excel 选区，逐份核对行数及指纹，10 份原件指纹一致。无模型请求。见 `installed-codex51.log` 和 `real-export51.json`。
- 51 号只有一份应用包，已在隔离验收目录重新验签。本机仍锁屏，49 号是唯一运行实例。当前未找到可用的应用及安装包分发签名，51 号也尚未配置公开隐私政策和支持地址。待完成 51 号实窗测试及最低版本 macOS 验收。见 `paths51.json`、`screen-gate.json` 和 `release-gate51.json`。 [Apple 审核指南](https://developer.apple.com/app-store/review/guidelines/#performance) · [商店描述文件](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/)

## 从 48 号升级到 51 号及回退 · 2026-11-20

以严格离线的合成工作区依次运行三个验签包的随包核心。用 48 号导入并关联 CSV、为实验固定 PDF 第 2 页，并通过 MCP 保存待审核草稿。49 号重开同一工作区后把实验编辑到版本 6。51 号能查看此版本和原文，从旧草稿取回版本 1 的内容及指纹。用原请求重试返回同一草稿，人工确认后计划更新到版本 2。跨项目读取被拒，断开后回环端口关闭。

- 旧队列在 49 号仍显示保存 0 篇。51 号重开后识别已完成本机索引的论文，补挂第二篇后显示保存 2 篇。验收通过原生暂存代码交付用户选择的文件。导出包含原关联的两行数据，版本和文件指纹一致。
- 在另一份工作区副本上用 48 号读取 51 号确认后的计划、PDF 原页和归档数据。三个应用包前后严格验签通过，三份合成 CSV/PDF 原件指纹一致，临时数据副本已清理。此项使用审核运行时执行随包核心，实窗启动状态单独核对。见 `build/current-candidate-qa/upgrade51.json` 和 `upgrade51.log`。
- 按 9,632 个文件的指纹清单，仅移除已被取代的 47 号测试应用。文件系统可用空间增加约 583 MiB。复核 9 份验收证据及正式安装的应用信息，48 号回退版和 49 至 51 号通过验签。见 `retire47-plan.json` 和 `retire47-result.json`。

## 0.59.3 (52) 商店代码布局和隔离启动 · 2026-11-20

51 号的签名封套把 311 个原生运行时文件记录为普通资源。52 号将 5 个命令行程序和 306 个动态库或扩展移到应用的标准代码目录，再从原运行时路径保留相对链接。重新核对了 39 条包内动态依赖、311 个嵌套签名及对应链接。Python 启动器按包的实际位置查标准库，继续支持隔离运行。在含中文和空格的临时路径下已完成 Python、SciPy、绘图、PDF、Excel 和子进程验证。 [Apple 包内代码布局指南](https://developer.apple.com/documentation/xcode/embedding-nonstandard-code-structures-in-a-bundle)

- 桌面目录生成的 51 号和首份 52 号存在 macOS 隔离标记。用 `--output-dir` 从源码在独立验收目录重编译 52 号，严格验签通过，应用包无该标记。按指纹清单移除了桌面目录中带隔离标记的 52 号重复包，可用空间增加约 475 MiB。见 `build/store-layout-qa/isolated52-verification.json`、`linkage52.json` 和 `quarantined-copy-retention-result.json`。
- 无窗口验证程序在真实 App Sandbox 中使用 52 号的原样签名运行时和相同权限。外部合成标记写入被拒。程序离线启动后归档两行数据、索引 PDF 并定位第 2 页、导出同一原件指纹、通过 MCP 取得均值 30、重复提交同一草稿并断开端口。合成录音完成本机转写，退出后工作区锁释放。见 `signed-runtime52.json`。此项验证不含实体麦克风授权和正式应用窗口操作。
- 52 号的启动检查确认本机仍锁屏，49 号是唯一运行实例。52 号保存在独立验收目录，实窗验收待解锁。见 `paths52.json` 和 `screen-gate.json`。
- 用 `productbuild` 生成临时本机安装包，再用 `pkgutil` 完整展开。载荷为 `/Applications/Nexo.app`，9,632 个文件与 321 个相对链接一致，311 条运行时链接指向预期代码文件，解包后的应用严格验签通过。临时安装包和解包目录已清理。复核时本机可用的应用及安装包发行签名均为零，候选尚无商店描述文件、公开隐私政策地址和支持地址。见 `installer-roundtrip52.json` 和 `release-availability52.json`。 [Apple 安装包发行流程](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)

## 0.62.1 真实文献与跨页面验收 · 2026-11-26

| 操作 | 实际验收 | 本机记录 |
| --- | --- | --- |
| 搜索多层 Zotero 集合并阅读 | 从「2024毕业设计 › 钴酸锂改性 › 表面涂层」导入 3 条并索引全部 PDF。真实窗口从关系图进入 Qian，问答返回第 6 页，鼠标反向选择 89.1% 和 185.3 都命中对应数值 | `build/zotero-reader-acceptance/` |
| 双语选词和阅读位置 | 六篇论文、四种版式、26 对词句，52 次双向选区均命中。真实 PDFKit 滚动覆盖 Horwath 同一页左右栏和 Qian 跨页。选中文词只发一次定位。旧译文的文字逐字核对，题名、摘要、正文、图注和出版信息分别排版 | `build/reader-scroll-audit/` |
| 图谱返回原页 | 两个集合共 8 篇，核对 13 对论文。查得 3 条直接引用，9 对有共同参考。无 DOI 条目保留参考页和匹配依据 | `build/zotero-graph-audit/acceptance.json` |
| 问答是否可核对 | 12 道可答题与 4 道资料不足题使用真实模型。全部 14 条引文能返回原页。第 7 页跨页表注标记为节选。资料不足题的新提示已用保存的真实响应离线复验。该表注的索引单位有间距误差，原始 PDF 保留印刷单位 | `build/zotero-rag-audit/` |
| 数据库进入聊天和记录 | 文件夹整体或单文件关联均可修改。用 9 个真实 NDAX 核对 2,028 行和版本关联。Agent 的一次真实 NDAX 质控取得 114 个完整循环，排除 1 个，结果可写回指定记录并重新打开 | `build/research-folder-chat/acceptance.json`、`build/agent-record-verification/real-ndax.json` |
| 渠道与计量 | 隔离账本复核重复回执、待核销和三条模型路由。安装版观测到自有 API 使用记录，ChatGPT 套餐和托管历史调用均为 0。真实托管余额、购买回执及发行资格仍待验收 | `build/commercial-readiness/acceptance.json` |

排版和定位的回归可用 `macOS/test-literature-overview.sh`。真实论文与译文保存在本机验收工作区。

## 文献阅读侧栏与缩放 · 2026-11-27

文献工具栏左端可收起或展开集合栏，快捷键是 ⌃⌘S。收起后 PDF 和译文可占用整行。窄窗口提供集合菜单。对于跨页的连续 PDF，页码跟随可见选区的物理页或当前阅读线。

- 在 Qian 论文第 6 页，选中“irreversible side reactions”及对应译文“不可逆副反应”。分别以自动缩放和手动 1.7 倍在 785、1000、1250 点的窗口宽度反复收放。最窄的 420 点阅读区仍能完整看到这个词组。侧栏、关系图、列表、无选区阅读与双语高亮 26 项均通过。见 `build/reader-collection-sidebar/focus-confirmed/collection-sidebar.json`。
- 安装版的默认缩放另有一例。用中文选中“89.1%”后，展开侧栏曾导致译文跳到第 7 页。修复后，在同一扇窗口按 ⌃⌘S 展开，再点工具栏收起，页码始终为 6 / 11，中文选区一直是“89.1%”。随后点“下一页”，第 7 页译文正常出现，旧选区清除。用完整工作台离线复演同一操作，22 项检查由修复前通过 20 项提升到全部通过，两侧选中同一数值。见 `build/reader-collection-sidebar/foreground.json` 及 `build/reader-sidebar-chinese-audit/repaired/sidebar-reflow.json`。
- 页内双栏、跨页、暂停与恢复、空参考页和排版共 32 项通过。英文和中文双向选择使用六篇真实论文，26 对词句、两个方向共 52 项通过。见 `build/reader-scroll-audit/sidebar-confirmed/scroll-review.json` 和 `build/reader-graphic-audit/six-native/native-reader.json`。
- Qian 第 6 页旧译文混入整幅图的刻度。读取缓存时按英中位置核对 118 个图内数值，正文、图题和图注仍可逐词选择。另核对四篇论文表格中的 92 个数字，原始缓存内容与修改时间一致。见 `build/reader-graphic-audit/results.json`。
- 商店候选 57 的主程序包含这次选区修复。与 56 逐项核对的 311 个嵌套原生文件一致，三个内置 Agent 在真实 App Sandbox 内完成运行。57 使用本地临时签名，发行证书、描述文件、公开支持与隐私网址以及 macOS 14 真机验收仍待补齐。见 `build/store-acceptance-57/catalog-and-code.json` 和 `build/store-acceptance-57/release-gate.json`。

## 阅读中断后继续 · 2026-11-27

用安装版打开 Zotero 集合「表面涂层 · Zotero 实读」中的 Qian 论文，停在第 10 / 11 页“半电池制备”。旧版从聊天或数据库返回后都会关掉译文。修复后，两条路径和关闭设置均保留原页、中文段落与收起的侧栏。用 ⌘Q 完全退出，重新打开并进入文献库，仍可直接续读。在同一页展开和收起侧栏后，中文段落仍然可见。头像 → 设置 → 关于中的「联系支持」指向 Nexo 项目反馈页。实窗记录在 `build/reader-resume-release/foreground.json`。

另用同一文献第 6 页、另一集合排在首位的隔离工作区，在完整原生工作台验证往返及双进程复开。同一组 96 项检查，旧版通过 88 项，新版全部通过，其中聊天往返 31 项、数据库往返 32 项、退出前 24 项和新进程复开 9 项。真实 PDF 的物理页、文献 SHA、索引版次、中文数值和收起状态均一致。12 项后端检查覆盖旧版次、超页、已删除论文及显式引用；自动续读可按最新可用页恢复，原有引文仍须匹配引用页和版次。见 `build/reader-restoration-audit/after/trials/final/outcomes.json` 和 `build/reader-resume-release/bookmark-source-controls.json`。

第 58 号商店验收包在 App Sandbox 中重新导入同一真实 PDF，读取第 6 页，并核对过期书签回退和显式引用的严格校验。支持链接已配置。正式发行签名、描述文件、应用隐私政策的公开地址和 macOS 14 实机验收仍待完成。见 `build/store-acceptance-58/signed-agent-runtime.json` 和 `build/store-acceptance-58/release-gate.json`。

## 从离线发现 Agent 到实验记录 · 0.62.1（59），2026-11-27

用实际商店候选的独立工作区演练首次使用。58 能跑出电池循环样例，但离线搜索只报网络错误。空库点「写入实验记录」后只有提示与灰色按钮。59 在没有模型连接时可按任务或格式搜索。「测量面积」命中图像区域测量，「CSV」命中电池循环报告。市场说明、工具名和样例聊天按用户的界面语言显示，用户自己输入的记录名称保持原样。

- 中文实窗。从电池循环报告进入聊天并跑样例，得到 2 个完整循环、1 个排除循环，末次容量保持率 80.00%。通过系统保存面板实际导出 CSV；两条数据的保持率为 100% 和 80%，文件与归档的 SHA-256 相符。从同一张结果卡创建数据库和第一条实验记录，打开关联结果后仍能核对原始运行。
- 英文实窗。切换应用偏好后，用 “Image region measurement” 搜索、打开工具、运行样例，结果是 40 µm²。选择同一条已有记录保存。在「关联资料」中能分别打开 v2 的电池报告和 v3 的面积结果。通用聊天、账户菜单和实验记录仍有中文；从聊天跳转时，实验记录目前默认展示正文。
- 取证与交付。使用独立测试工作区。重绑定同名应用时，旧 58 一度被测试连接唤起；工作区锁阻止其写入，正常退出后固定 59 的绝对路径取证。六张真实窗口候选截图为 1440 × 900、无透明 PNG，其中五张中文、一张英文市场。试用版最终恢复到真实 Zotero 论文第 10 页，中文和侧栏状态均正确。见 `build/agent-first-use-59/foreground.json`、`build/store-screenshots-59/screenshots.json` 和 `build/store-acceptance-59/release-gate.json`。 [Apple 截图规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)

### 聊天定位历史分析和双语阅读侧栏 · 0.62.1（60），2026-11-27

在独立商店工作区沿用构建 59 留下的两条聊天。在电池聊天点记录名，打开「关联资料」并选中 v2（d3d448f9）。从面积聊天点同一记录，选中 v3（951f3f6b），打开可见 40 µm²。两次都保留另一条记录并能返回原会话，英文界面的返回和归档跳转也已在前台验证。见 `build/record-return-60/foreground.json`。

在本机试用版重新打开真实 Zotero 论文，点工具栏展开集合，再按 ⌃⌘S 收起。两次均停在第 10/11 页，中文保留「半电池制备」且跟随滚动开启。进程退出后再进文献库仍能续读。见 `build/record-return-60/installed-reader.json`。

首次启动按 macOS 语言选择，已保存的应用语言优先。沙盒内验证了首次英文和手动改为韩语后的重启。已核对英文聊天输入、账户选项和关联结果。候选实窗另发现「编辑后重发」、嵌套详情的返回提示仍显示中文，单项输出用了英文复数。见 `build/store-acceptance-60/signed-agent-runtime.json`。

构建包往返逐项核对 9,666 个文件；已移除隔离 QA 58 与旧本机开发壳，各保留上一份可回退版本。发行签名、发行描述文件、公开的客户端隐私政策和最低系统实机验收仍待完成。支持页已有反馈表单，站点的信息使用说明仅覆盖网站。 [支持页](https://curious-maker-space.pages.dev/projects/nexo.html) · [网站信息使用说明](https://curious-maker-space.pages.dev/privacy.html)

### 从论文引用到实验记录 · 0.62.1（61），2026-11-27

在本机试用版用真实 Zotero 论文（Qian 等，DOI `10.1038/s41467-018-07296-6`）验证，点侧栏图标展开集合，再在前台按 ⌃⌘S 收起，PDF 和中文都停在第 10/11 页「半电池制备」。测试版退出后，重新打开本机版仍能续读这页。见 `build/privacy-61/installed-reader.json` 和 `restored-launch.json`。

首次从阅读页引用可直接新建数据库和记录。在商店候选实窗从第 6 页创建「表面涂层文献复核」和「高压循环性能 · 图 4」，能从论文找到记录，再从记录打开原图 4。PDFKit 另对第 6 页出现两次的 `LAF-LCO` 做了选词实验，两个引用各自返回原先的位置，重复保存同一引用仍为同一条。见 `build/privacy-61/paper-foreground.json`、`build/privacy-61/record-to-page.png` 和 `build/paper-citation-61/real-acceptance.json`。实窗还观察到数据库的引文预览在宽窗口右侧留白，后续可复用阅读器的宽度布局。

在候选的模型设置中，先显示 DeepSeek 接收方及双语阅读自动翻译的范围，用户可以展开和收起隐私说明，取消后仍为严格离线。使用同一篇真实论文和本机模拟模型接口，复现了旧版从实验记录、数据库或聊天历史重发受限原文的路径。新版会在发送和压缩前核对权限，权限在工具调用期间变化会停止继续发送，本机仍保留原始摘录。独立对照确认另一篇允许云端处理的论文仍可使用。见 `build/privacy-61/consent-foreground.json`、`build/privacy-61/model-before.log` 和 `build/privacy-61/model-packaged.log`。

商店沙盒内完成了原文第 6 页、实验记录和反向链接的验证。安装包展开核对 9,668 个文件。隔离候选和本机试用版均保留一份紧邻的回退版本。商店分发签名和描述文件、正式公开的应用隐私政策及 macOS 14 实机验收仍待完成。见 `build/store-acceptance-61/release-gate.json`。

### 实验记录内阅读全文 · 0.62.1（62），2026-11-27

从数据库「表面涂层文献复核」打开「高压循环性能 · 图 4」的关联资料。点击 Qian 等的论文后，PDF 在整个阅读区域显示第 6/11 页。从第 7 页翻回第 6 页，打开中英对照，再返回时仍在同一条记录的「关联资料」页签。该隔离工作区严格离线，第 6 页没有译文缓存，界面提示连接模型。见 `build/review-62/record-and-settings.json`、`record-full-reader.jpg` 和 `record-bilingual.jpg`。

在安装的试用版中，以保存有中文译文的同一篇论文复核集合侧栏。升级后首次进入显示第 9 页，手动回到第 10 页后，展开、用 ⌃⌘S 收起、切走再返回、正常退出后重新打开四种操作均保持在第 10 页「半电池制备」。退出后的本机书签也记为第 10 页。见 `build/review-62/installed-reader.json` 和 `clean-quit-bookmark.json`。

在宽 1250 点的测试窗口复核图 4 图例里第二处 `LAF-LCO`。初次打开、翻回、切换双语和恢复全宽后，对应英文字符均在 PDF 可视区。见 `build/evidence-reader-62/frozen-citation-viewport.json`。实窗还观察到数据库主页的创建按钮与空状态仍使用「研究项目」这一旧称。

未配置托管网关时，模型设置实窗提供五个自有密钥渠道和 ChatGPT 套餐。已保存的托管渠道仍可切回自有密钥。用 Foundation 在五种语言下读取最终应用的麦克风用途说明，已取得各自语言的文案。测试没有打开麦克风或发起真实计费请求。见 `build/review-62/purpose-store-after.json` 和 `build/store-review-62/`。

本机为 Apple 芯片、macOS 27.2.1。候选的离线后台沙盒和无签名安装包往返均通过，回读 9,673 个文件、321 个相对链接。为 macOS 14 准备了可携带的离线验证工具。发行身份、商店描述文件、公开的客户端隐私政策及 macOS 14 实际运行验证仍待完成。见 `build/minimum-os-62/62-runtime.json` 和 `build/store-acceptance-62/release-gate.json`。

### 从首次建库到实验记录 · 0.62.1（63），2026-11-27

在全新的商店沙盒工作区，点击 Database 时首页只显示「New database…」作为主操作。旧版导入同一文件夹时，100 MiB 超限 1 字节的 DAT 会阻断正常 CSV。新版在确认前显示可导入 1、跳过 1；展开可见失败成员的相对路径和原因。导入后文件夹内只有成功的 CSV。从它新建实验记录，再从记录点击附件回到数据，预览的三个频点与原始三个数值对逐项一致。模板记录创建页内新建第二个数据库后，保留原记录名及所选模板，并能保存至新库。见 `build/onboarding-63/build62-foreground.json`、`build63-foreground.json` 和 `build/folder-readiness-63/after.log`。

实窗同时发现英文界面的导入确认和数据详情仍有中文，文件队列副标题显示暂存目录。从空白聊天点击「记录实验」会进入上次打开的记录。用户已确认暂时没有公开的客户端隐私政策地址。正式发行仍待发行签名和描述文件、macOS 14 实测，以及两份 libquadmath 的对应源码交付与替换机制复核。候选已补齐 LGPL 2.1 正文及语音模型来源，安装包往返比对 9,675 个文件和 321 个相对链接。见 `build/license-audit-63/signed-63.json` 和 `build/store-acceptance-63/release-gate.json`。

### Agent 样例、对照阅读与实验记录 · 0.62.1 本地试用，2026-11-27

在已安装的 /Applications/Nexo.app 打开「Agent 市场 → 新威数据质控」，窗口显示五条工步、两个完整循环、100% 与 80% 的保持率。第三圈只有充电，页面列出对应记录号 5。已核对三个官方示例与内置分析器的实际输出。480 和 800 点布局均显示输入及结果，见 build/feature-64/installed-market.jpg 和 build/market-64/sample-appearance.json。既有聊天中较早的运行消息仍按当时保存的文本呈现。

用 Zotero 中 Qian 论文的第 8 页恢复截图中的选区。跨行连字符现在可以匹配原文。整句、局部词与中文反选分别核对，下一段的容量数字未被误选。宽窗的页面中段两栏首行高度差为 0 点，在页顶或页底受可滚动范围限制。窄窗为上下对照。第 6 和 8 页的 42 条已存翻译均保留。见 build/align64/after.json 和 build/parallel-reader-64/middle-layout.json。

实验记录支持直接输入文字、导入文本与图片。合成数据走实际归档、版本、聊天和模型请求适配器，模型响应采用测试替身。原生离屏窗口试用见 build/feature-64/capture.png。关键量同时核对原文中的数值边界、负号和单位。并发修改保留较新的原始输入，离线保存不会发送请求。包内装载核验见 build/feature-64/portable-core-smoke.json。

### 从 Agent 聊天结果到实验记录 · 0.62.1（65），2026-11-27

在商店候选的隔离沙盒内，用 CSV 计算出第二圈容量保持率 73%，对应原表第 4、5 行。将结果写入新建的实验记录，重启后清空合成聊天，从实验记录导出的 CSV 与首次导出的文件逐字节一致。用两条已有聊天核对运行回执，分别还原出 2 个和 22 个完整循环。在有 90 条前后消息的原生测试窗口，从记录打开聊天定位到确切的分析消息，返回时仍选中原记录。见 `build/feature-65/runtime-rehearsal.json`、`build/chat-results-65/legacy-verified.json` 和 `build/feature-65/record-nav/result.log`。

数据库导入预览现在显示选中的文件夹与相对路径。同批次选中空文件夹时，其他有效文件仍能导入。同名目录在不同层级下可区分。见 `build/feature-65/selection-final.log` 和 `build/feature-65/import-en-840.png`。

本机 macOS 27.2.1 上核对了候选安装包的 9,680 个文件、321 个符号链接及签名。测试安装包仅解包核对。最低系统运行、发行签名、公开隐私政策及商店验证状态见 `build/feature-65/installer-roundtrip.json` 和 `build/feature-65/release-gate.json`。

### Agent 市场卡片 · 0.62.1（66），2026-11-27

市场列表中，三个内置工具直接显示用途与示例结果。电池循环报告显示第二圈容量保持率 80%，新威数据质控显示两个完整循环和一个被排除的循环，图像区域测量显示 40 µm²。点击卡片可核对输入和结果。在 580 和 940 点宽度检查了列表，以及“已安装”筛选后的实际结果，见 `build/feature-66/market/catalog-940.png`、`build/feature-66/market/installed-940.png`。

### 双向滚动原文与译文 · 0.62.1（67），2026-11-27

在已安装的本机试用版打开 Qian 的 Zotero 论文第 10 页。只对中文译文向下滚动，英文 PDF 的滚动条从 0.87293 移到 0.91916；再向上滚，两栏一起回到原位置。测试后停留在第 10 页的「半电池制备」。见 `build/reader-67/install/live-reader.json`。

独立原生窗口使用已有的第 6、7 页译文。在 260% 放大下核对中英文对应的实际文本行和左右栏，验证第 7 页顶部反滚到第 6 页末尾、再向下回到第 7 页开头。暂停后两栏可独立滚动，恢复后译文对齐 PDF 当前所在栏。鼠标滚轮、滚动条拖动和 Page Up / Page Down 均经过原生测试。见 `build/reader-67/aligned/wheel-review.json` 和 `build/reader-67/inputs/inputs-review.json`。

### 双栏 PDF 的阅读位置 · 0.62.1（68），2026-11-27

将原文和译文之间的定位统一到 PDF 文字选区。在 Qian 论文第 7 页左右栏分别取词，在 99%、200% 和 260% 三种缩放下，两边往返均落在同一个原文字位。使用真实译文验证，200% 缩放的 9 项检查全部通过，260% 通过 7 项。两次未通过均为左栏前一行的末词部分超出视口，当前阅读词完整可见。既有的 32 项阅读回归全部通过。见 `build/reader-67/utf16-geometry/utf16.json` 和 `build/reader-67/final-scroll-acceptance.json`。

在已安装的 68 版中打开同一篇 Zotero 论文第 10 页，只在中文栏向下、再向上滚动，英文 PDF 的滚动位置从 0.87273 移至 0.91821，再回到 0.87273。窗口最后停在「半电池制备」。见 `build/reader-68/install/live-reader.json`。

### 版式翻译与显微扩展 · 0.62.1（70），2026-11-27

实窗使用自然语言新建「STEM 原子列与取向」，选择用户提供的 JEOL DM4 试跑后保存为本机扩展。新开普通聊天，附同一原件直接描述任务，自动调用该扩展。重启后仍能打开同一次运行的叠加图、坐标和取向结果。运行记录 `77aa91ab-b149-4f8d-986e-daa78da5efb4` 对应输入 SHA-256 `02ccf21da9204629c44ea8299adcff096c56b004ac3548da678630452d76a380`。Gradio 6.8.0 在应用内显示表单，独立回环验收用同一原件得到相同结果。见 `build/trial-70/live-verification.json` 和 `build/trial-69/gradio-proof.json`。

DM4 为 2048 × 2048，双轴标定为 0.015237 nm/px。检出 7,815 个候选原子列，与已有 AtomSegNet 坐标在 4 像素内有 7,211 对双向最近邻，匹配距离中位数为 0.82 像素。报告角度按图像正横轴逆时针计，范围为 0° 到 180°，属于二维晶格条纹取向。见 `build/trial-69/stem-comparison.json`。

用 Qian 论文已有的第 6、7 页译文验证跨页。左右栏均为 479.5 点，从第 7 页滚到第 6 页再回第 7 页，两栏页码一致，译文始终在同一滚动区域。中文版第 1、6 页裁剪框一致，第 6 页图 4 区域 99.97% 的渲染像素一致，页脚像素完全一致。第 6 页有 5 处无法可靠排入，保留英文。另在已安装程序中打开一个 20 页收藏条目的中文版，并对集合关系图验证节点详情和缩放。见 `build/trial-70/continuous-reader.json`、`build/trial-69/pdf/layout-result.json` 和 `build/trial-69/pdf/placement-review.json`。
