# Nexo 竞品与 GitHub 资源调研

2026-11-18 · Nexo 0.59.3 源码

最值得先做的是**条件对照表**。从文献或实验记录打开一张表，同时看见测量值、实验条件和证据位置。比如比较百圈容量保持率时，可以一眼看到两篇论文使用的电流密度和电压窗口有何差别，再点开原页或本机数据核对。全文队列稳定性也列为优先项。补齐公开引文、保存数据库视图和导出可交换归档可以接在这两项之后。

## 当前能力与缺口

| 现有能力 | 值得补的环节 |
| --- | --- |
| 文献可按页引证，实验记录可关联方法、结果对照、支持或冲突证据。联合分析会保留选定数据、实验修订和计算结果的快照。 [原页关联](../app/notebook/notebook-evidence.cjs) · [分析快照](../app/research/research-workspace.cjs) | 将散落在聊天答复和关联卡片里的证据放进可复查的对照表，保留每项结果对应的条件。 |
| 关系图从集合内 PDF 的参考文献段提取 DOI，支持直接引用和共享参考。目前每次最多 120 篇节点。 [关系图计算](../backend/literature_analytics.py) | 让只有题录的论文也能参与公开引文探索。库外新发现可预览并由用户选入集合。 |
| 开放全文逐篇处理，遇到受限站点会在本批次跳过。开放元数据请求遇到 429 时目前按固定延时重试。 [开放来源](../app/literature/open-access.cjs) · [公开请求](../app/literature/public-request.cjs) | 在开放全文任务中保留站点的实际冷却期限和每篇结果，重开应用后可以接着处理。 |
| 数据库已有项目内搜索、实验关联筛选和结构化实验字段。现有分析归档可保存输入、副本哈希、计算配方和代码以供离线重算。 [数据库界面](../macOS/Sources/Research/ResearchDatabaseView.swift) · [结构化实验](../backend/lab_structured.py) · [归档导出](../backend/lab_export.py) · [重算](../backend/lab_replay.py) | 保存按实验条件筛选的视图，把数据和分析版本之间的关系直接呈现在数据库中，并支持与其他实验记录系统交换。 |

## 竞品功能及其在 Nexo 的用法

| 产品 | 已有做法 | 可以纳入 Nexo 的点 |
| --- | --- | --- |
| Elicit | 自定义提取列，在结果单元格打开支持引文。 [数据提取](https://support.elicit.com/en/articles/14759154-systematic-reviews-in-elicit) | 保存电化学条件模板。单元格能打开原页，每组测试条件各自占一行。 |
| Google Gemini Notebook | 回答可引用所选来源中的原文、图片，用户可点开出处。 [来源与引用](https://support.google.com/gemininotebook/answer/16179559) | 在发送前显示本次选中的论文、实验和数据版本，引用继续使用 Nexo 的固定版次。 |
| Scite | 在引用条目旁显示引用语境和支持、对照类标记。 [引用语境](https://help.researchsolutions.com/hc/en-us/articles/31949706499220-What-is-the-difference-between-Citations-and-Citation-Statements-How-is-scite-different-from-other-citation-indexes) | 在边或对照行显示那段原文，并沿用 Nexo 已有的人工「方法参考」「结果对照」「支持」「冲突」标记。 |
| ResearchRabbit | 选种子论文，展开参考与被引，查看结果后再保存。 [种子与地图](https://www.researchrabbit.ai/releases/major-release-2026-11-05) | 在现有关系图加「向外找一层」，点选库外节点看引文来源，再决定是否收藏。 |
| Litmaps、VOSviewer | Litmaps 可切换关系类型，VOSviewer 可用颜色叠加节点属性。 [Litmaps 地图视图](https://docs.litmaps.com/en/articles/17702023-map-views-semantic-map-co-citation-and-co-author-networks) · [VOSviewer 可视化](https://www.vosviewer.com/features) | 保留引用方向和共享参考两种模式，用颜色标记「仅题录」「有可核对原页」「已关联实测」。 |
| Zotero | 开放访问解析器按 DOI 查找公开版本，批量下载按站点跟踪请求时间和失败。 [开放全文](https://www.zotero.org/blog/improved-pdf-retrieval-with-unpaywall-integration/) · [队列源码](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/attachments.js#L1502-L1768) | 采用站点冷却期限和逐篇状态，在同一页面里显示可继续、需用户处理与已完成。 |
| Benchling | 按项目和结构化字段筛选，保留可重复打开的搜索。 [结构化搜索](https://help.benchling.com/hc/en-us/articles/39947872229005-Search-for-data) | 为当前研究项目保存「缺少循环条件」「符合指定电压窗口」等视图。点击结果仍打开原记录。 |
| Kadi4Mat、eLabFTW | Kadi4Mat 把材料、样品和处理记录链接起来，交互图可以打开链接详情。eLabFTW 把实验和资源相连并支持 .eln。 [Kadi4Mat 帮助](https://demo-kadi4mat.iam.kit.edu/help) · [eLabFTW 导出](https://doc.elabftw.net/docs/usage/import-export/) | 先在数据集详情显示「样品 → 测量 → 数据 → 结果」的可点选来源，并允许只导出有关记录。 |
| Origin | 分析模板可保留导入规则、计算设置和结果表，用于重复处理一批数据。 [批处理](https://docs.originlab.com/origin-help/batch-processing/) | 把 Nexo 的文件读法、字段和单位映射、计算参数及绘图样式保存为同一模板。处理前预检，处理后给出逐文件结果。 |
| AiiDA | 用有方向的链接表示输入、计算和输出。 [数据溯源](https://aiida.readthedocs.io/projects/aiida-core/en/stable/topics/provenance/concepts.html) | 在 Nexo 已冻结的输入版本与结果之间显示计算步骤及参数。打开旧图时可以定位到当时的数据和分析。 |

## 开发顺序与验收

### 优先开发条件对照表

从文献列表或关系图多选题录，从数据库选择项目内已关联的实验和计算结果。以「同一来源中的一组测试条件」为行，先实现电池循环模板，字段包含材料或样品、半电池或全电池、初始或参考循环、测试窗口、电流密度或倍率及其基准、温度、目标圈数、数值与单位。逐格保留核对状态。文献值连接固定 PDF 版本和原页，实测值连接记录修订与数据位置，计算值还应连接分析配方与结果摘要。

先交付手动确认、同条件筛选和原页复查，再加入模型提取建议。只有窗口、计量基准、指标定义等可比条件齐备的行进入同组作图。界面标明具体有差异的列，用户可以按不同条件分面查看。以公开论文样例和一组本地合成记录验收，覆盖同一论文多种测试条件、单位缺失、倍数基准不同、PDF 版本替换和引用回跳。

两条公开论文的 100 圈容量保持率很接近，录入实测条件后会清楚地落在不同组。

| 论文中的样品 | 100 圈容量保持率 | 电流密度 | 电压窗口 | 依据 |
| --- | --- | --- | --- | --- |
| Jang 等的 LL0.175 | 90% | 20 mA g⁻¹ | 2.0–4.6 V | [论文图 1c–e 及正文](https://www.nature.com/articles/s41467-024-45490-x.pdf) |
| O2-LLRO | 90.2% | 100 mA g⁻¹ | 2.2–4.7 V | [论文图 2e 及正文](https://www.nature.com/articles/s41467-024-48890-1#Fig2) |

### 优先完善全文队列续跑

在现有开放来源请求层，读取 429 和 503 返回的 Retry-After，解析秒数或 HTTP 日期，并保存该站点的下次允许时间。无有效头时用有上限的退避。把短时网络失败、找不到可核验开放版本、等待站点和需要用户认证作为独立任务状态。恢复后按 DOI 和附件状态去重，只重试符合条件的条目。原有的来源许可、正文 DOI 核对及人工认证入口可直接复用。最小验收用模拟 HTTP 响应证明冷却在重启后仍生效，且一个站点暂停时另一个开放来源仍可服务。真实命中率单独用论文清单测量。 [Zotero 站点队列](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/attachments.js#L1502-L1768) · [Crossref 限流说明](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/)

### 扩展库外引文与保存视图

- **关系图一跳探索。** 先通过现有 Crossref 通道取得向外参考 DOI，需要查看被引来源时按用户操作查询 OpenCitations。OpenAlex 的 works 邻接数据可作为覆盖补测候选。边保存来源、查询时间、方向和公开工作 ID。公开索引边显示对应来源，本地 PDF 边保留页码。先验收无 PDF、双向连线、预印本和期刊版两个 DOI、缓存复开与离线回退。大型关系图可以先对当前集合的一小部分使用现有 NetworkX，在原生图内增加稳定节点布局。 [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) · [OpenCitations Index](https://api.opencitations.net/index/v2/) · [OpenAlex 引文关系](https://help.openalex.org/data/works/citations/)
- **按条件保存视图。** 在数据库项目内先加「待补实验条件」和「相同测试条件」两种可编辑视图，保存字段标识和筛选条件，逐行打开对应数据及实验。对两次使用同一预设的运行，预览窗口、指标基准、输入哈希和计算版本，再由用户决定是否批量应用。验收覆盖更换项目、字段改名、缺失单位和混入不同协议的文件。 [Benchling 保存搜索](https://help.benchling.com/hc/en-us/articles/39947872229005-Search-for-data) · [Origin 分析模板](https://docs.originlab.com/labtalk/guide/analysis-templates/)

### 支持实验与分析交换

从用户选中的记录导出 .eln，首版带实验条件、允许分享的原始附件、结果和版本指纹，在现有可重算归档之上生成 RO-Crate 1.2 元数据。先用 Nexo 导出的合成样例做 eLabFTW 或 Kadi4Mat 实际导入，核对文件哈希、单位和对应关系。需要跨系统传播计算步骤时，再试 Workflow Run RO-Crate 的活动与输入输出模型。 [ELN 格式规范](https://github.com/TheELNConsortium/TheELNFileFormat/blob/master/SPECIFICATION.md) · [Workflow Run RO-Crate](https://www.researchobject.org/workflow-run-crate/profiles/provenance_run_crate/)

## GitHub 资源与适用范围

下列许可证对应上游代码或规范。PDF、基准问答、模型权重和开放元数据各自有来源条款。

| 资源 | 核对到的内容 | 在 Nexo 的用法 |
| --- | --- | --- |
| Zotero · AGPL-3.0 | 批量附件入口维护站点状态，读取 Retry-After。 [源码](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/attachments.js#L1502-L1768) · [许可](https://github.com/zotero/zotero/blob/main/COPYING) | 以其队列行为为参考，在本地请求层实现。 |
| OpenCitations oc_api · ISC | Index v2 提供引用和被引，关系记录有 OCI、引用方和被引方标识。 [服务仓库](https://github.com/opencitations/oc_api) · [查询样例](https://github.com/opencitations/oc_docs/blob/main/docs/api/quickstart.md) · [许可](https://github.com/opencitations/oc_api/blob/main/LICENSE) | 试接公开只读 API。每个工作可以带多个标识，关系去重优先识别工作与引文 ID。 |
| NetworkX · BSD-3-Clause | 提供带权布局与社区检测。本机 Nexo 运行时的 3.7 已可调用。 [布局源码](https://github.com/networkx/networkx/blob/main/networkx/drawing/layout.py) · [社区算法](https://github.com/networkx/networkx/blob/main/networkx/algorithms/community/louvain.py) · [许可](https://github.com/networkx/networkx/blob/main/LICENSE.txt) | 复用现有依赖。只在需要显示多组论文时使用带种子的布局。按连接得到的分组可供导航，主题名称由用户确认。 |
| GROBID · Apache-2.0 | 支持独立处理参考文献并返回结构化条目，可关闭在线元数据补全。 [服务契约](https://github.com/grobidOrg/grobid/blob/master/doc/Grobid-service.md) · [离线设置](https://github.com/grobidOrg/grobid/blob/master/doc/Frequently-asked-questions.md) · [许可](https://github.com/grobidOrg/grobid/blob/master/LICENSE) | 对 DOI 缺失或双栏参考文献做解析对照。先量化准确率和部署开销，再决定是否提供可选解析器。 |
| Docling · MIT | PDF 检测出的表格可导出为 DataFrame、CSV。 [表格源码示例](https://github.com/docling-project/docling/blob/main/docs/examples/export_tables.py) · [许可](https://github.com/docling-project/docling/blob/main/LICENSE) | 用有合并表头、跨页、上下标的材料论文表格测试。能回到原页、核对行列和单位的结果才进入候选对照表。 |
| PaperQA2 · Apache-2.0 | 提供全文证据检索与带引用的回答，仓库链接到 LitQA2 问答。 [工具及评测入口](https://github.com/Future-House/paper-qa) · [许可](https://github.com/Future-House/paper-qa/blob/main/LICENSE) | 借用评测方式，分开测「找对论文」「引对原页」「同一处原文支持该数值和条件」。 |
| LitQA · CC BY 4.0 | 题目以全文为证据，并设计干扰答案。 [评测与许可](https://github.com/Future-House/LitQA) | 为电池与腐蚀资料自建小型题集，加入单位相同但测试基准不同、作者引用他人工作的干扰项。 |
| eLabFTW · AGPL-3.0 | 开源实验记录和资源管理系统，提供 .eln 导入和导出。 [仓库](https://github.com/elabftw/elabftw) · [许可](https://github.com/elabftw/elabftw/blob/master/LICENSE) | 用作外部导入验收环境，参考实验与资源关联。 |
| TheELNFileFormat · MIT | .eln 是 ZIP，规范当前固定使用 RO-Crate 1.2。仓库附多种 ELN 的样例。 [规范与样例](https://github.com/TheELNConsortium/TheELNFileFormat) | 优先使用现有交换规范，固定导出目标版本和样例。 |
| ro-crate-py · Apache-2.0 | 可以生成 JSON-LD 文件关系及 ZIP，支持 RO-Crate 1.2。 [API 示例与许可](https://github.com/ResearchObject/ro-crate-py) | 在现有 Python 导出层做打包原型。检查最小依赖和下游导入结果。 |
| AiiDA Core · MIT | 科学工作流引擎保存计算、数据以及输入输出链接。 [仓库](https://github.com/aiidateam/aiida-core) · [许可](https://github.com/aiidateam/aiida-core/blob/main/LICENSE.txt) | 参考来源链表示。界面直接消费 Nexo 已有的记录、数据哈希与结果。 |
| Pint · BSD-3-Clause | 物理量支持量纲检查和单位转换。 [文档](https://pint.readthedocs.io/en/stable/getting/tutorial.html) · [许可](https://github.com/hgrecco/pint/blob/master/LICENSE) | 检查 mA 和 A 等合法换算。倍率基准、质量归一和参比电极仍由实验条件规则决定。 |
| cellpy · MIT | 提供新威读取、步骤表和循环汇总等接口。官方文档说明二进制读法依托 fastnda。 [仓库及许可声明](https://github.com/jepegit/cellpy/blob/master/pyproject.toml) · [新威读法](https://cellpy.readthedocs.io/en/v2.1.1.post4/examples/06_loading_different_formats/) | 用作循环与步骤处理的对照实现。解析器有共同依赖时，关键字段需再与仪器原始导出核对。 [Nexo 新威依赖](neware/dependencies.json) |

## 已核对的引文样例

2026-11-18 抽查 5 家出版社的 10 篇电池与材料论文。Crossref 和 OpenCitations 均返回了向外参考。左右两数分别为服务返回的条目和其中提取的不同 DOI，按小写完整 DOI 去重。OpenCitations 被引数来自同日单独查询，供判断入口可用性。 [Crossref 数据接口](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) · [OpenCitations 接口与字段](https://api.opencitations.net/index/v2/)

| 论文 DOI | 出版社 | Crossref 条目 / DOI | OpenCitations 条目 / DOI | OpenCitations 被引数 |
| --- | --- | --- | --- | --- |
| [10.1038/s41467-024-45490-x](https://api.crossref.org/works/10.1038/s41467-024-45490-x) | Springer Nature | 67 / 66 | 66 / 67 | 68 |
| [10.1038/s41467-024-48890-1](https://api.crossref.org/works/10.1038/s41467-024-48890-1) | Springer Nature | 69 / 67 | 67 / 67 | 42 |
| [10.1038/s41529-025-00680-w](https://api.crossref.org/works/10.1038/s41529-025-00680-w) | Springer Nature | 73 / 67 | 67 / 67 | 0 |
| [10.1039/d4ee02511c](https://api.crossref.org/works/10.1039/d4ee02511c) | RSC | 70 / 69 | 69 / 69 | 28 |
| [10.1039/d2ta04876k](https://api.crossref.org/works/10.1039/d2ta04876k) | RSC | 57 / 56 | 56 / 57 | 14 |
| [10.1002/aenm.202302957](https://api.crossref.org/works/10.1002/aenm.202302957) | Wiley | 208 / 206 | 206 / 210 | 102 |
| [10.1002/advs.202307397](https://api.crossref.org/works/10.1002/advs.202307397) | Wiley | 48 / 47 | 47 / 48 | 17 |
| [10.1021/acsmaterialslett.1c00088](https://api.crossref.org/works/10.1021/acsmaterialslett.1c00088) | ACS | 50 / 50 | 50 / 56 | 30 |
| [10.1021/ja3091438](https://api.crossref.org/works/10.1021/ja3091438) | ACS | 50 / 45 | 45 / 45 | 查询超时 |
| [10.1016/j.jpowsour.2015.01.146](https://api.crossref.org/works/10.1016/j.jpowsour.2015.01.146) | Elsevier | 24 / 24 | 24 / 24 | 44 |

第一、二篇在两源各有 17 个共同参考 DOI。十篇中，OpenCitations 的参考条目数均等于同篇 Crossref 的去重 DOI 数。五篇在 OpenCitations 响应中额外带有 13 个 DOI 标识，接入时应先核对这些标识所属的工作，再确定新增节点。首版可复用 Crossref 查参考文献，在用户点开「被引」时调用 OpenCitations，免去默认把每篇的向外参考重复取一遍。一次被引请求超时也说明两个方向需要各有状态。样例的被引数只代表该索引当时的覆盖。 [第一篇的 OpenCitations 响应](https://api.opencitations.net/index/v2/references/doi:10.1038/s41467-024-45490-x)

本机用现有 NetworkX 3.7 对 120 节点、575 条边的合成网络重复计算带权布局，相同输入和种子得到相同坐标。原生窗口的交互性能应使用真实集合另行测量。
