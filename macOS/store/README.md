# Nexo 商店候选

在 Apple silicon Mac 的项目根目录运行 `python3 -B macOS/store/build.py --build-number 3`。候选包与报告在 `build/store/candidates/`。`npm run build:mac` 仍使用开发配置和原输出目录。商店版内置运行时，使用独立容器与钥匙串命名，默认离线，关闭动态绘图脚本与后台助手入口。

在独立本机目录生成待启动的验收包时，用 `--output-dir` 指定 `run-qa.sh` 所在目录下的 `build/store`。源文件可保留在项目原处，候选及编译中间产物直接写入所选目录。构建完成时会在最终路径严格验签，时间写在 `store-build.json` 的 `signatureCheckedAt`。桌面同步可能随后添加 Finder 元数据或隔离标记，启动验收会再次检查。遇到系统拦截时，在独立验收目录重新构建。

在装有 Xcode 的开发机运行 `scripts/macos-minimum/prepare.sh build/sonoma-check`。把生成的 `sonoma-check` 目录和原始候选包带到 Apple 芯片、运行 macOS 14 的 Mac，在有写入权限的目录运行 `./sonoma-check/verify.sh /path/to/Nexo.app receipt.json`，收据文件名须尚未使用。工具会在独立沙盒中生成两页测试 PDF，验证原文选区、离线索引、页码和重启后的来源定位，并记录实际系统和候选包摘要。工具还会用合成循环数据运行内置 Agent，核对第二圈 73% 的容量保持率及其原始数据行，将结果写入实验记录，再比较归档导出和聊天导出的 CSV 指纹。完整窗口交互仍需运行界面验收。在较新系统复跑时显式加 `--rehearse`，收据会记录该系统版本。

商店版从签名包内载入「电池循环报告」「新威数据质控」和「图像区域测量」及其算子。打开「Agent 市场 → 电池循环报告」，点「试用此 Agent」（已安装时为「在聊天中使用」）。在新聊天点「用样例试跑」，结果卡会显示两个完整循环、一个排除循环和末次保持率 80.00%。点「导出」可保存本次运行的 CSV 报告或完整 JSON。自定义 Agent 的开发、分享和外部包导入位于桌面开发版。

应用图标与本机正式版共用 `resources/brand/Nexo.png`，来自 `../keith-personal-site/design/nexo-companions/01-paper-owl.png`（源文件 SHA-256 为 `927db5e690fb8d551cdac84a71805be92c9253e742834af8e5f53923a28f6d86`）。运行 `python3 -B scripts/build-brand.py` 生成同目录的 ICNS 和界面标志。

Zotero 从「文献库 → 导入文献 → Zotero 集合」选择包含 `zotero.sqlite` 的目录。可选一个或多个集合，也可记住只读目录权限。原生端检查 DB/WAL 复制前后的文件状态，再把暂存副本交给 Python。它只复制勾选范围内存放在 Zotero `storage` 中的 PDF。外部链接、失效或不安全的附件显示缺失，可手动补挂；库变更时关闭 Zotero 后重试。图形导出先在容器内生成，原生端按保存面板选定位置提交，不覆盖同名目录。

项目文件夹使用只读书签。目录移动或权限失效时，在侧栏项目菜单选择「重新授权项目文件夹」，继续使用原来的聊天。原生端按需将所读文件暂存到容器，读取后清理。

签名环境就绪后，用注册的 App ID、Mac App Store 描述文件、Apple Distribution 与 Mac Installer Distribution 身份、已发布的 HTTPS 隐私政策地址及含联系信息的公开支持地址构建。参数见 `python3 -B macOS/store/build.py --help`。可以先加 `--preflight` 核对配置格式、证书、描述文件与应用身份，再用同组参数打包。网址内容和可达性在提交前另行核对。应用按描述文件中匹配的证书签名，并保留应用及安装包的验签结果。 [Apple 证书类型](https://developer.apple.com/help/account/certificates/certificates-overview/) · [Mac App Store 描述文件](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/)

构建报告的 `deploymentIssues` 列出 arm64 部署目标高于应用声明、或无法验证部署目标的本机组件。发行构建要求该字段为空。改善部署目标后仍需在对应系统上实际运行相关功能。

商店构建将内置可执行文件放入 `Contents/Helpers`，将动态库及 Python 扩展放入 `Contents/Frameworks`。原运行时路径使用包内相对链接。Python 启动器按实际安装位置找标准库，并保留工作进程的隔离参数。打包报告记录源文件指纹和实际代码位置，构建检查嵌套签名与相对链接都进入签名封套。 [Apple 包内代码布局指南](https://developer.apple.com/documentation/xcode/embedding-nonstandard-code-structures-in-a-bundle)

试用版和商店版的「设置 → 关于」均提供「联系支持」，默认打开 Nexo 项目页的反馈入口（来自 `package.json` 的 `bugs.url`）。构建商店包时可用 `--support-url` 覆盖该地址，并用 `--privacy-policy-url` 配置「隐私政策」。App Store Connect 使用同一组地址。选择「云端模型与文献联网」后，同一页显示当前接收方、可能发送的研究材料及自动翻译的触发条件。可以先查阅隐私政策，或在缺少公开地址的验收包内展开五语说明；只有点击「同意并启用」才会改变已生效的联网策略。公开前需确认发行主体、隐私联系邮箱和各服务商的实际留存与用途。隐私清单在 `PrivacyInfo.xcprivacy`。Apple 的隐私清单文档将 Required Reason API 申报列在 iOS、iPadOS、tvOS、visionOS 和 watchOS 的要求中。文件系统容量符号保存在运行时审计记录。Mac 发行仍需披露实际收集的数据。 [Apple 隐私清单文档](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files) · [App Store 审核指南](https://developer.apple.com/app-store/review/guidelines/#privacy) · [隐私政策要求](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy/) · [支持网址字段](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/)

提交隐私标签前，按 Apple 的收集定义核对各服务商的留存、身份关联和用途。聊天正文和发送给模型的图片分项核对。麦克风音频在本机转写，聊天发送的是用户确认后的文字。Codex 客户端按自身设置处理从本机接口读取的资料。 [Apple 隐私详情和数据类型](https://developer.apple.com/app-store/app-privacy-details/)

若发行包开放 ChatGPT 套餐调用，发行方还需核对客户端的正式接入资格，以真实授权账户验证一次模型回复和用量。提交时在 App Store Connect 的审核私有字段提供可用的测试访问方式，并说明本机和联网功能各自的试用步骤。 [OpenAI 接入要求](https://developers.openai.com/siwc/quickstart) · [Apple 审核完整性要求](https://developer.apple.com/app-store/review/guidelines/#app-completeness)

## App Store Connect 草稿

| 字段 | 内容 |
| --- | --- |
| 名称 | Nexo（内索） |
| 副标题 | 科研数据、实验记录与文献 |
| 类别 | 效率 |
| 关键词 | 科研,实验记录,数据分析,文献管理,全文检索,PDF,数据归档,实验数据库 |

Nexo 是面向研究工作的本机工作台。将原始数据导入研究项目，核对表格、记录实验并保留版本。把文献题录和 PDF 归入集合，在离线时检索全文、定位原页，沿引用和共享参考文献浏览论文关系。可以导出带来源和实验关联的数据包。内置科研工具可在本机核对电池循环数据或计算标定区域的面积，结果可导出或写入指定实验记录。

需要外部助手时，可在设置里授权一个研究项目或文献集合。支持 MCP 的客户端可以查阅这个范围的资料，并提交待审核的实验草稿。草稿确认和原始文件归档在 Nexo 中完成。

本机验收使用 Nexo 项目页的反馈入口作为支持网址。提交前以发行包「设置 → 关于 → 联系支持」的目的地址核对 App Store Connect 的支持字段。Mac 截图取自待提交版本的实际使用界面，可用 1440 × 900 像素及合成研究数据。 [平台版本字段](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information) · [Mac 截图规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications)

### 本机复测记录

- 0.62.1（59）商店 QA 实窗用随包样例完成循环分析、导出两行 CSV、新建数据库及记录，并把面积为 40 µm² 的第二次分析写入同一记录。 [实窗记录](../../build/agent-first-use-59/foreground.json)
- 本机安装版用一篇 11 页的 Zotero 论文测试了工具栏按钮和快捷键。收起、展开集合侧栏后仍在第 10 页，中文对照首段和跟随滚动状态均保留。 [阅读实测](../../build/record-return-60/reader-sidebar-live.json)
- 构建 60 的原生回归覆盖同一记录多次运行、旧聊天凭据、缺失凭据和返回聊天时保存失败。商店 QA 实窗用两条旧聊天分别打开同一记录，核对 v2 电池结果与 v3 面积结果的选中行、运行号、英文控件和返回的原会话。两行在当前窗口均可见，长列表滚动距离尚未在实窗测量。 [实窗记录](../../build/record-return-60/foreground.json) [导航回归](../../build/record-route-60/navigation.log) · [凭据匹配回归](../../build/record-route-60/refresh.log)

### Notes for App Review

Nexo runs local research workflows without an account. The bundled samples work offline. Cloud-model integrations use the selected provider's credentials and quota. This build has no Nexo checkout.

Try a bundled Agent
1. Open Agent Marketplace, search for CSV and select Battery cycling report. Click Try this Agent (Use in chat if already installed), then Run sample.
2. The result shows two complete cycles, one excluded cycle, and 80.00% final retention. Export the CSV and check its two retention values, 100 and 80.
3. Note the short Run ID on the result card. Click Save to experiment record, name a database and a record, and choose Create and save. Open the saved record title. Related materials highlights the matching run. Back to chat returns to the same conversation.
4. Run the Image region measurement sample and save its 40 µm² result to the same record. Opening the title from this second chat now selects the area measurement.

Link data and cite an original paper
Before starting, use the PDF button on the free article page for Jiawei Qian et al., “Electrochemical surface passivation of LiCoO₂ particles at ultrahigh voltage and its applications in lithium-based batteries,” Nature Communications 9, 4918 (2018), CC BY 4.0. Save the PDF locally. The following steps work offline. [Article and PDF](https://pmc.ncbi.nlm.nih.gov/articles/PMC6249257/)

1. Save a UTF-8 CSV with header time,resistance and two data rows, 1,20 and 2,40. Open Database, choose New Database, enter a name, then choose Import Data. Select the CSV and confirm the import. Data Preview shows both rows.
2. From the dataset's Experiments and Papers tab, choose New Experiment Record and Link and enter a title. Open the linked record to see the CSV under Related materials.
3. In Library, create a collection and import the Qian PDF. Search for “irreversible side reactions” and open the match on PDF page 6 (Figure 4). Select the phrase in the PDF. In the paper's More menu choose Cite Selection to an Experiment Record, pick the database and record, and add the link. Open it in Related materials to return to page 6. In a wide reader window, Control-Command-S hides or shows the collections sidebar.

Optional features
• With a separately installed MCP client on this Mac, open the record and choose Hand Off to Codex. Enable its project and copy the configuration into the client. Copy Task identifies the record revision. A draft submitted through the client awaits confirmation in Lab Records. Disconnect revokes access.
• For open-access retrieval, import an RIS file containing an open-access DOI and enable literature-only networking. For live translation, paper Q&A or cloud chat, enable cloud-model access and connect the provider. ChatGPT plan use requires separate authorization. Bundled Agent samples use no model quota.
• Click the microphone for local transcription. Cancel Transcription stops the worker and discards that recording.
• Profile → Settings → About → Contact Support opens the project's feedback form.

验证安装包时，在项目根目录执行 `python3 -B scripts/verify-macos-installer.py "/path/to/candidates/<version>-<build>-<id>/Nexo.app" build/installer-verification.json`。脚本校验实际分发包；QA 候选会生成临时无签名安装包。解包后逐项比对文件指纹、可执行位、包内相对链接和签名，验收报告注明安装包签名状态。
