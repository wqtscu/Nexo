import SwiftUI
import AppKit

struct DatabaseBrowsingPosition: Equatable {
    enum LinkFilter: String, CaseIterable {
        case all = "全部"
        case linked = "已关联实验"
        case unlinked = "待关联"
    }

    let archive: DatasetArchiveKey
    let offset: Int
    let query: String
    let filter: LinkFilter
    let tab: String

    func offset(in current: DatasetArchiveKey, rowCount: Int) -> Int {
        guard archive == current, offset >= 0, offset < rowCount, offset.isMultiple(of: DatasetPreviewPage.size) else { return 0 }
        return offset
    }
}

// The project database is a first-class destination. Data is archived locally;
// links are explicit and never infer sample identity or independent replication.
struct ResearchDatabaseView: View {
    @EnvironmentObject var m: WorkspaceModel
    @ObservedObject var n: NotebookModel
    @StateObject private var picker = NativeFilePicker()
    @State private var storedDatasets: [[String: Any]] = []
    @State private var loadedProject = ""
    @State private var selectedID = ""
    @State private var detailTab="relations"
    @State private var query = ""
    @State private var linkFilter: DatabaseBrowsingPosition.LinkFilter = .all
    @State private var restoredPosition: DatabaseBrowsingPosition?
    @StateObject private var preview = DatasetPreviewModel()
    @State private var analysis: [String: Any] = [:]
    @State private var expandedAnalysisSettings = false
    @State private var busy = false
    @State private var issue = ""
    @State private var notice = ""
    @State private var featureExport: FeatureExport?
    @State private var generation = UUID()
    @State private var showLink = false
    @State private var importRequest: DatabaseImportRequest?
    @State private var analysisRequest: DatabaseAnalysisRequest?
    @State private var comparison:ConditionComparisonRequest?
    @State private var projectName = ""
    @State private var showProject = false
    @State private var showDemo = false
    @State private var showingTrash=false
    @State private var x = ""
    @State private var y = ""
    @State private var pcaFeatures: Set<String> = []
    private enum FeatureExport {
        case preparing
        case saved(URL, records: Int, datasets: Int)
        case failed(String)
    }
    private var projectTitle:String {n.projects.first{$0.id==n.projectID}?.raw.object("payload").string("name") ?? L("数据库")}
    private var datasets: [[String: Any]] { loadedProject == n.projectID ? storedDatasets : [] }
    private var matching: [[String: Any]] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return datasets.filter { item in
            let links = DatabaseContextPresentation.relatedRecords(for:item)
            let matchesText = text.isEmpty || item.string("title").localizedCaseInsensitiveContains(text)
                || links.contains { $0.string("name").localizedCaseInsensitiveContains(text) }
                || (item["folderPaths"] as? [String] ?? []).contains { $0.localizedCaseInsensitiveContains(text) }
            let matchesLink = linkFilter == .all || (linkFilter == .linked ? !links.isEmpty : links.isEmpty)
            return matchesText && matchesLink
        }
    }
    private var selected: [String: Any] { datasets.first { $0.string("id") == selectedID } ?? [:] }
    private var selectedArchive: DatasetArchiveKey? { DatasetArchiveKey(projectID: n.projectID, metadata: selected) }
    private var visiblePage: DatasetPreviewPage? { selectedArchive.flatMap { preview.state(for: $0)?.page } }
    private struct PreviewStart: Equatable { let archive: DatasetArchiveKey; let offset: Int }
    private var previewStart: PreviewStart? {
        guard let archive = selectedArchive else { return nil }
        return PreviewStart(archive: archive, offset: restoredPosition?.offset(in: archive, rowCount: selected.int("rows")) ?? 0)
    }
    private var browsingPosition: DatabaseBrowsingPosition? {
        guard let archive = selectedArchive else { return nil }
        return DatabaseBrowsingPosition(archive: archive, offset: visiblePage?.offset ?? 0,
                                       query: query, filter: linkFilter, tab: detailTab)
    }
    private var projectRecords: [Entry] {
        n.records.filter { $0.raw.string("project_id") == n.projectID && ["experiment", "operation", "test"].contains($0.kind) }
    }
    private var records: [Entry] { projectRecords.filter { $0.raw.object("payload").string("entryType", "entry") != "protocol" } }
    private var disabled: Bool { busy || n.busy }
    private var offersExport: Bool { !n.projectID.isEmpty && loadedProject == n.projectID && !projectRecords.isEmpty }
    private var canExport: Bool { !disabled && offersExport }
    private var isExporting: Bool {
        if case .preparing? = featureExport { return true }
        return false
    }
    var body: some View { NavigationStack { workspaceContent } }
    private var workspaceContent: some View {
        ResearchBrowser(sidebar:{ dismiss in datasetList(dismiss:dismiss) },
                        detail:{ split,width in databaseContent(split:split,width:width) })
        .dropDestination(for:URL.self) { urls, _ in
            guard !disabled,importRequest==nil,!urls.isEmpty,urls.allSatisfy(\.isFileURL) else {return false}
            reviewImport(urls,project:n.projectID)
            return true
        }
        .task { do{try await n.load();await refresh()}catch{issue=error.localizedDescription} }
        .task(id:previewStart) {
            if let start = previewStart { await readPage(start.archive, offset: start.offset) }
        }
        .onChange(of:m.databaseNavigationRequest?.id) { _,requestID in if requestID != nil {Task {await refresh()}} }
        .onChange(of:n.projectID) { _,_ in
            clearDatasetSelection()
            query="";linkFilter = .all;issue="";notice="";featureExport=nil
            Task { await refresh() }
        }
        .workspacePage(isPresented:$showLink) {
            DatabaseLinkManager(n:n,projectID:n.projectID,dataset:selected,records:records) {
                Task {try? await n.load();await refresh()}
            }
        }
        .workspacePage(item:$comparison){ConditionComparisonView(request:$0).environmentObject(m)}
        .overlay { if let request=importRequest {
            DatabaseImportReview(n:n,request:request,cancelInline:{importRequest=nil}) {project,completed,summary in
                importRequest=nil
                run {
                    if !completed.isEmpty,n.projectID != project {try await n.switchProject(project)}
                    try await n.load();await refresh()
                    if let last=completed.last,n.projectID==project {select(last.datasetID)}
                    notice=summary+"。成功项已保留，原文件未修改。"
                }
            }.id(request.id).frame(maxWidth:.infinity,maxHeight:.infinity).background(Ink.surface)
        }}
        .workspacePage(item:$analysisRequest) {request in
            DatabaseContextReview(n:n,request:request) {session in
                m.apply(session);m.showSection(.chat)
                let prompt="结合已选数据、实验记录和计算结果进行分析。区分实测结果、实验背景与尚待验证的解释，指出缺失信息，不把关联当因果或把重复测量当独立样本。"
                if m.draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {m.draft=prompt}
                analysisRequest=nil
            }
        }
        .workspacePage(isPresented:$showingTrash,onDismiss:{Task{await refresh()}}){NotebookTrashView(n:n)}
        .workspacePage(isPresented:$showProject) {
            VStack(alignment:.leading,spacing:18) {
                Text(L("新建数据库…")).font(.title3)
                TextField(L("新数据库名称"),text:$projectName).textFieldStyle(.roundedBorder)
                HStack { Spacer();Button("取消"){showProject=false};Button("创建"){showProject=false;n.createProject(projectName)}.disabled(projectName.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty) }
            }.padding(24).frame(maxWidth:400,alignment:.leading)
        }
        .confirmationDialog("添加明确标记的合成演示数据？",isPresented:$showDemo,titleVisibility:.visible) {
            Button("添加合成演示"){run { let imported=try await n.rpc("notebookDatabaseDemo",["project_id":n.projectID]);await refresh();select(imported.object("dataset").string("id"));notice="已添加合成演示，仅用于试用，不是实测或论文数据。" }}
            Button("取消",role:.cancel){}
        } message: { Text("演示数据放入当前数据库，不关联任何真实实验。重复添加不会重复导入。") }
        .preference(key: ResearchLocationKey.self, value: browsingPosition.map(ResearchLocation.database))
    }
    private func databaseContent(split:Bool,width:CGFloat) -> some View {
            VStack(spacing: 0) {
                if !n.projectID.isEmpty || !split {
                    header(split:split,compact:width<680)
                    Divider()
                }
                if !issue.isEmpty || !n.issue.isEmpty { Text(issue.isEmpty ? n.issue : issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled).padding(10).frame(maxWidth:.infinity,alignment:.leading) }
                if !notice.isEmpty {
                    Text(notice).font(.caption).foregroundStyle(Ink.muted).padding(10)
                        .frame(maxWidth:.infinity,alignment:.leading)
                }
                featureExportFeedback
                if n.projectID.isEmpty { emptyProject(split:split) }
                else if loadedProject != n.projectID { projectLoading }
                else if datasets.isEmpty { emptyDatasets }
                else {details(compact:!split)}
            }.background(Ink.canvas)
    }

    private func header(split:Bool,compact:Bool) -> some View {
        let comparisonInMenu = compact || datasets.isEmpty
        return VStack(alignment:.leading,spacing:8) {
            HStack(spacing:8) {
                if !split && !n.projectID.isEmpty {
                    projectPicker.frame(maxWidth:220,alignment:.leading)
                } else if !split || !n.projectID.isEmpty {
                    Text(L("数据库")).font(.system(size:15,weight:.semibold))
                }
                Spacer(minLength:4)
                if busy && !isExporting {ProgressView().controlSize(.small)}
                if !comparisonInMenu {
                    Button(L("条件对照")){comparison=ConditionComparisonRequest(projectID:n.projectID)}
                        .buttonStyle(.plain).disabled(disabled)
                }
                if !datasets.isEmpty {importButton}
                if offersExport {exportButton}
                if !n.projectID.isEmpty {databaseActions(comparisonInMenu:comparisonInMenu)}
            }.frame(height:48)
            if !split && !datasets.isEmpty {datasetFilters.padding(.bottom,10)}
        }.padding(.horizontal,16)
    }

    private var datasetFilters:some View {
        HStack(spacing:6) {
            Image(systemName:"magnifyingglass").foregroundStyle(Ink.muted)
            TextField(L("搜索数据集或关联实验"),text:$query).textFieldStyle(.plain)
                .font(.system(size:12)).accessibilityIdentifier("database.search")
            if !query.isEmpty {SmallButton(icon:"xmark.circle.fill",title:"清除搜索"){query=""}}
            Menu {
                Picker(L("实验关联"),selection:$linkFilter) {
                    ForEach(DatabaseBrowsingPosition.LinkFilter.allCases,id:\.self) {filter in Text(L(filter.rawValue)).tag(filter)}
                }
            } label:{
                Image(systemName:linkFilter == .all ? "line.3.horizontal.decrease.circle":"line.3.horizontal.decrease.circle.fill")
                    .foregroundStyle(linkFilter == .all ? Ink.muted:Ink.accent).frame(width:23,height:28)
            }.menuIndicator(.hidden).menuStyle(.borderlessButton).fixedSize()
                .accessibilityLabel(L("实验关联")).accessibilityValue(L(linkFilter.rawValue))
                .help(L("实验关联")+" · "+L(linkFilter.rawValue))
        }.padding(.horizontal,9).frame(height:32)
            .background(Ink.composer,in:RoundedRectangle(cornerRadius:10,style:.continuous))
    }

    private var importButton: some View {
        Button(action: importFiles) { Label(L("导入数据"),systemImage:"square.and.arrow.down") }
            .buttonStyle(StudioButton(primary:datasets.isEmpty)).disabled(disabled).accessibilityIdentifier("database.importData")
    }

    private var exportButton: some View {
        Button(action: exportFeatures) {
            Image(systemName:"square.and.arrow.up").frame(width:28,height:30).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(!canExport)
        .help(L("导出特征包…"))
        .accessibilityLabel(L("导出特征包…"))
        .accessibilityIdentifier("database.exportFeatures")
    }

    @ViewBuilder private var featureExportFeedback: some View {
        if let featureExport {
            HStack(spacing:8) {
                switch featureExport {
                case .preparing:
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    Text("正在生成特征包…")
                    Spacer(minLength:0)
                case let .saved(folder, records, datasets):
                    Image(systemName:"checkmark.circle").foregroundStyle(Ink.accent).accessibilityHidden(true)
                    Text("已导出 \(records) 条记录和 \(datasets) 个关联数据集。")
                    Spacer(minLength:4)
                    Button("在 Finder 中显示"){NSWorkspace.shared.activateFileViewerSelecting([folder])}
                        .buttonStyle(.link).fixedSize().accessibilityIdentifier("database.revealFeatureExport")
                case let .failed(reason):
                    Image(systemName:"exclamationmark.circle").foregroundStyle(.orange).accessibilityHidden(true)
                    VStack(alignment:.leading,spacing:2) {
                        Text("特征包导出失败").fontWeight(.semibold)
                        Text(reason).textSelection(.enabled)
                    }
                    Spacer(minLength:4)
                    Button("重试…",action:exportFeatures).buttonStyle(.link).fixedSize().disabled(!canExport)
                }
                if !isExporting {
                    SmallButton(icon:"xmark",title:"关闭导出结果"){self.featureExport=nil}
                        .accessibilityIdentifier("database.dismissFeatureExport")
                }
            }.font(.caption).padding(.horizontal,16).padding(.vertical,5)
                .frame(minHeight:39).background(Ink.sidebar)
        }
    }
    @ViewBuilder private var projectLoading: some View {
        Group {
            if issue.isEmpty { ProgressView(L("正在读取数据库…")) }
            else { Button(L("重试")) { issue="";Task { await refresh() } } }
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }

    private var projectPicker: some View {
        Menu {
            ForEach(n.projects) {project in
                Button { n.openProject(project.id) } label: {
                    let name=project.raw.object("payload").string("name")
                    if project.id == n.projectID { Label(name,systemImage:"checkmark") }
                    else { Text(name) }
                }
            }
            Divider()
            Button(L("新建数据库…")) { projectName="";showProject=true }
        } label: {
            Text(n.projectID.isEmpty ? L("选择数据库"):projectTitle).lineLimit(1)
        }
        .menuStyle(.borderlessButton)
        .accessibilityLabel(L(n.projectID.isEmpty ? "选择数据库" : "切换数据库")).disabled(disabled)

    }

    private func databaseActions(comparisonInMenu: Bool) -> some View {
        Menu {
            Button(L("刷新数据与关联")){run{try await n.load();await refresh()}}
            if !n.projectID.isEmpty {
                if comparisonInMenu { Button(L("条件对照")){comparison=ConditionComparisonRequest(projectID:n.projectID)} }
                Button(L("打开实验记录")){m.openResearchProject(n.projectID,database:false)}
                Button(L("回收站")){showingTrash=true}
                Button(L("添加合成演示…")){showDemo=true}
            }
        } label:{Image(systemName:"ellipsis").frame(width:25,height:26)}
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel(L("数据库选项")).disabled(disabled)
    }

    private var comparisonRecords:[[String:Any]] {
        selected.objects("linkedRecords").filter{$0.string("entryType","entry") != "protocol"}
    }

    private func openDatasetComparison() {
        guard !selectedID.isEmpty, !comparisonRecords.isEmpty else {return}
        comparison=ConditionComparisonRequest(projectID:n.projectID,source:["kind":"dataset","title":selected.string("title"),
            "datasetId":selectedID,"datasetRevision":selected.int("revision"),"records":comparisonRecords,
            "fields":selected["fields"] as? [String] ?? [],"preview":selected.objects("preview"),"analyses":selected.objects("analyses")])
    }

    private func deleteSelectedDataset() {
        let id=selectedID, project=n.projectID
        run {
            guard let record=n.records.first(where:{$0.id==id}) else{return}
            _ = try await n.rpc("notebookDelete",["project_id":project,"id":id,"expected_revision":record.raw.int("revision")])
            guard n.projectID==project else{return}
            selectedID=""
            try await n.load()
            await refresh()
            notice="已移入回收站"
        }
    }

    private func emptyProject(split:Bool) -> some View {
        VStack(spacing:12) {
            databaseIllustration
            if n.projects.isEmpty {
                Text(L("开始整理研究数据")).font(.title3.weight(.semibold))
            }
            if !issue.isEmpty || !n.issue.isEmpty {
                Button(L("重试")){run{try await n.load();await refresh()}}
            } else if n.projects.isEmpty {
                Button(L("新建数据库…")){projectName="";showProject=true}
                    .buttonStyle(StudioButton(primary:true)).disabled(disabled)
            } else if split {
                Text(L("从左侧选择数据库")).foregroundStyle(Ink.muted)
                Button(L("新建数据库…")){projectName="";showProject=true}
                    .buttonStyle(StudioButton(primary:true)).disabled(disabled)
            } else {
                projectPicker
            }
            Button("直接导入数据",action:importFiles).buttonStyle(.link).disabled(disabled)
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }

    private var emptyDatasets: some View {
        VStack(spacing:12) {
            databaseIllustration
            Text(L("数据库暂无数据")).font(.title3.weight(.semibold))
            importButton
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }

    private var databaseIllustration: some View {
        Image(systemName:"tablecells").font(.system(size:28,weight:.light)).foregroundStyle(Ink.muted)
            .accessibilityHidden(true)
    }

    private func datasetList(dismiss:@escaping ()->Void) -> some View {
        VStack(alignment:.leading,spacing:0) {
            HStack {
                if n.projectID.isEmpty {NexoTitle(L("数据库"))}
                else {projectPicker}
                Spacer(minLength:0)
            }.padding(.horizontal,16).frame(height:48)
            if !datasets.isEmpty {
                datasetFilters.padding(.horizontal,12)
                HStack {
                    Text(L(linkFilter == .all ? "数据":linkFilter.rawValue)).fontWeight(.semibold)
                    Spacer()
                    Text(matching.count == datasets.count ? String(datasets.count) : "\(matching.count) / \(datasets.count)")
                        .monospacedDigit()
                }.font(.system(size:12)).foregroundStyle(Ink.muted).padding(.top,16)
                    .padding(.horizontal,16).padding(.bottom,6)
            }
            ScrollView {
                LazyVStack(alignment:.leading,spacing:3) {
                    if n.projectID.isEmpty {
                        ForEach(n.projects){entry in
                            Button {
                                dismiss();n.openProject(entry.id)
                            } label:{
                                Label(entry.raw.object("payload").string("name"),systemImage:"folder")
                                    .lineLimit(1).workspaceSidebarRow(selected:false)
                            }.buttonStyle(.plain).disabled(disabled)
                        }
                    } else {
                        ForEach(matching.map {Entry(raw:$0)}) {entry in
                            let item=entry.raw, active=selectedID==entry.id
                            Button {select(entry.id);dismiss()} label:{
                                VStack(alignment:.leading,spacing:5) {
                                    Label(item.string("title",L("数据")),systemImage:"tablecells")
                                        .font(.system(size:13,weight:active ? .medium:.regular)).lineLimit(1).truncationMode(.middle)
                                    datasetFolders(item)
                                    Text(datasetRowCount(item)+" · "+datasetLinkCount(item)).font(.caption).foregroundStyle(Ink.muted)
                                }.padding(.horizontal,10).padding(.vertical,8)
                                    .frame(maxWidth:.infinity,alignment:.leading)
                                    .background(active ? Ink.selected:Color.clear,in:RoundedRectangle(cornerRadius:10,style:.continuous))
                                    .contentShape(Rectangle())
                            }.buttonStyle(.plain).disabled(disabled).accessibilityAddTraits(active ? .isSelected:[])
                                .accessibilityIdentifier("database.dataset."+entry.id)
                        }
                        if matching.isEmpty {
                            Text(L(datasets.isEmpty ? "数据库暂无数据":"没有匹配的数据集"))
                                .font(.caption).foregroundStyle(Ink.muted).padding(12)
                        }
                    }
                }.padding(.horizontal,8)
            }
        }.background(Ink.sidebar)
        .onChange(of:n.projectID){_,_ in dismiss()}
    }

    private var compactDatasetPicker:some View {
        Menu {
            if matching.isEmpty { Text(L("没有匹配的数据集")) }
            ForEach(matching.map { Entry(raw: $0) }) { entry in
                let location = (entry.raw["folderPaths"] as? [String] ?? []).joined(separator: " · ")
                let title = location.isEmpty ? entry.title : entry.title + " · " + location
                Button { select(entry.id) } label: {
                    if entry.id == selectedID { Label(title, systemImage: "checkmark") }
                    else { Text(title) }
                }
            }
        } label: {
            Text(selected.string("title", L("选择数据集"))).font(.headline).lineLimit(2)
        }.menuStyle(.borderlessButton).disabled(disabled).help(L("选择数据集"))
    }
    @ViewBuilder private func details(compact: Bool) -> some View {
        if selectedID.isEmpty {
            VStack {
                if compact { compactDatasetPicker }
                else { Text("选择数据集查看详情").font(.title3.weight(.semibold)) }
            }.frame(maxWidth:.infinity,maxHeight:.infinity)
        }
        else {
            VStack(alignment:.leading,spacing:0) {
                datasetHeader(compact: compact)
                HStack(spacing:20) {
                    detailTabButton(L("实验与文献"),id:"relations")
                    detailTabButton(L("原始数据"),id:"data")
                    detailTabButton(L("本地分析"),id:"analysis")
                    Spacer(minLength:0)
                }.padding(.horizontal,20)
                Divider()
                if detailTab == "data" {
                    if let source = selectedArchive {
                        HeaderReparse(archive:source, mode:preview.state(for:source)?.page?.headerMode ?? "") { id in
                            run {try await n.load(); await refresh(); if n.projectID==source.projectID {select(id)}}
                        }.padding(.horizontal,20)
                        DatasetPreviewView(state: preview.state(for: source)) { offset in
                            Task { await readPage(source, offset: offset) }
                        }.padding(20)
                    } else {
                        Text(L("无法确认归档数据的版本。")).font(.caption).foregroundStyle(.orange)
                            .padding(20).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
                    }
                } else if detailTab == "relations" {
                    ScrollView {
                        linkedRecords.padding(20).frame(maxWidth:.infinity,alignment:.topLeading)
                    }.frame(maxWidth:.infinity,maxHeight:.infinity)
                } else {
                    ScrollViewReader { proxy in
                        ScrollView {
                            localAnalysis.padding(20).frame(maxWidth:.infinity,alignment:.topLeading)
                        }
                        .onChange(of: analysis.string("analysisId")) { _, id in
                            if !id.isEmpty { proxy.scrollTo("latest-analysis", anchor: .top) }
                        }
                    }
                }
            }
        }
    }
    private func datasetHeader(compact: Bool) -> some View {
        VStack(alignment:.leading,spacing:8) {
            ViewThatFits(in:.horizontal) {
                HStack(alignment:.top,spacing:16) {datasetIdentity(compact: compact);Spacer(minLength:8);datasetActions}
                VStack(alignment:.leading,spacing:8) {datasetIdentity(compact: compact);datasetActions}
            }
            if selected.object("source").string("source")=="synthetic_demonstration" {Text("合成演示 · 非实测").font(.caption).foregroundStyle(.orange)}
            DisclosureGroup(L("来源与版本")) {
                Text("原始归档不可变 · SHA-256  "+selected.string("sha256")).font(.system(size:10,design:.monospaced)).foregroundStyle(Ink.muted).textSelection(.enabled).padding(.top,3)
            }.font(.system(size:11)).foregroundStyle(Ink.muted)
        }.padding(.horizontal,20).padding(.top,14).padding(.bottom,8)
    }
    private func datasetIdentity(compact: Bool) -> some View {
        VStack(alignment:.leading,spacing:5) {
            if compact {
                compactDatasetPicker
                if matching.isEmpty { Text(L("没有匹配的数据集")).font(.caption).foregroundStyle(Ink.muted) }
            } else {
                Text(selected.string("title",L("数据"))).font(.system(size:18,weight:.semibold)).lineLimit(2)
            }
            datasetFolders(selected)
            HStack(spacing:8) {
                Text("v\(selected.int("revision"))")
                if detailTab != "data" { Text(datasetRowCount(selected)) }
                Text(datasetLinkCount(selected))
            }.font(.caption).foregroundStyle(Ink.muted)
        }
    }
    @ViewBuilder private func datasetFolders(_ item: [String: Any]) -> some View {
        if let paths = item["folderPaths"] as? [String], !paths.isEmpty {
            let location = paths.joined(separator: " · ")
            Label(location, systemImage: "folder").font(.caption).foregroundStyle(Ink.muted)
                .lineLimit(2).truncationMode(.middle).help(location)
        }
    }

    private func datasetRowCount(_ item: [String: Any]) -> String {
        String(format: L("%ld 行"), item.int("rows"))
    }

    private func datasetLinkCount(_ item: [String: Any]) -> String {
        String(format: L("%ld 条实验关联"), DatabaseContextPresentation.relatedRecords(for: item).count)
    }

    private var datasetActions:some View {
        HStack(spacing:8) {
            Button { analyzeWithContext() } label: {
                Label(L("在聊天中分析"),systemImage:"bubble.left.and.bubble.right")
            }.buttonStyle(StudioButton(primary:true)).disabled(disabled || selectedArchive == nil)
            Menu {
                Button(L("选择分析背景…")) {analysisRequest=DatabaseAnalysisRequest(projectID:n.projectID,projectTitle:projectTitle,dataset:selected)}
                Button(L("管理关联")){showLink=true}
                Button(L("打开绘图"),action:openCanvas)
                Button(L("交给 Codex…")) {
                    guard let task=handoffTask else {return}
                    m.codexHandoffTask=task
                    m.showingSettings=true
                }.disabled(handoffTask==nil)
                Divider()
                Button(L("用当前数据录入对照…"),action:openDatasetComparison)
                    .disabled(comparisonRecords.isEmpty || (selected["fields"] as? [String] ?? []).isEmpty)
                Button(L("删除当前数据"),role:.destructive){deleteSelectedDataset()}
            } label: {Image(systemName:"ellipsis").frame(width:28,height:30)}
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .accessibilityLabel(L("更多操作")).disabled(disabled)
        }
    }
    private var handoffTask:CodexHandoffTask? {
        let range = detailTab == "data" ? visiblePage.flatMap { $0.totalRows > DatasetPreviewPage.size ? $0.visibleRows : nil } : nil
        return CodexHandoffTask(projectID:n.projectID, datasetID:selected.string("id"), revision:selected.int("revision"),
                                sha256:selected.string("sha256"), title:selected.string("title","数据集"), visibleRows:range)
    }
    private func analyzeWithContext() {
        guard let source=selectedArchive else {return}
        let request=DatabaseAnalysisRequest(projectID:n.projectID,projectTitle:projectTitle,dataset:selected)
        let ids=DatabaseContextPresentation.analysisRecords(for:selected)
        if ids.count > 12 {analysisRequest=request;return}
        run {
            try await n.save()
            let preview=try await request.preview(n, records:ids, analyses:[])
            guard selectedArchive == source, m.showingDatabase else {return}
            let session=try await request.prepare(n, preview:preview)
            if selectedArchive == source, m.showingDatabase {m.acceptPreparedProjectChat(session)}
        }
    }
    private func detailTabButton(_ title:String,id:String)->some View {
        Button {detailTab=id} label:{Text(title).font(.system(size:12,weight:detailTab==id ? .semibold:.regular)).foregroundStyle(detailTab==id ? Ink.accent:Ink.muted).padding(.vertical,11).overlay(alignment:.bottom){if detailTab==id{Rectangle().fill(Ink.accent).frame(height:2)}}}.buttonStyle(.plain).accessibilityAddTraits(detailTab==id ? .isSelected:[])
    }
    private var localAnalysis:some View {
        VStack(alignment:.leading,spacing:16) {
            if analysis.isEmpty {
                analysisSettings
            } else {
                analysisResults.id("latest-analysis")
                DisclosureGroup(L("计算设置"), isExpanded: $expandedAnalysisSettings) {
                    analysisSettings.padding(.top,8)
                }
            }
        }
    }
    private var analysisSettings: some View {
        let fields = visiblePage?.fields ?? []
        return VStack(alignment:.leading,spacing:14) {
            Button(L("计算描述统计")) { analyze("summary") }.disabled(disabled)
            HStack {
                Picker("X",selection:$x){Text(L("选择列")).tag("");ForEach(fields,id:\.self){Text($0).tag($0)}}
                Picker("Y",selection:$y){Text(L("选择列")).tag("");ForEach(fields,id:\.self){Text($0).tag($0)}}
                Button(L("计算 Pearson 相关系数")){analyze("pearson")}.disabled(disabled || x.isEmpty || y.isEmpty || x==y)
            }
            DisclosureGroup(L("PCA 探索性降维")) {
                VStack(alignment:.leading,spacing:10) {
                    Text(L("选择 2–20 个数值字段。仅使用完整行，并按列标准化。")).font(.caption).foregroundStyle(Ink.muted)
                    LazyVGrid(columns:[GridItem(.adaptive(minimum:170),alignment:.leading)],alignment:.leading) {
                        ForEach(fields,id:\.self) { field in
                            Toggle(field,isOn:Binding(get:{pcaFeatures.contains(field)},set:{if $0{pcaFeatures.insert(field)}else{pcaFeatures.remove(field)}})).toggleStyle(.checkbox)
                        }
                    }
                    Button(L("运行 PCA")){analyze("pca")}.disabled(disabled || pcaFeatures.count<2 || pcaFeatures.count>20)
                }.padding(.top,6)
            }
        }
    }
    private var linkedRecords: some View {
        let related = DatabaseContextPresentation.relatedRecords(for: selected)
        return VStack(alignment:.leading,spacing:12) {
            ForEach(related.map { Entry(raw: $0) }) { record in
                let payload = n.records.first { $0.id == record.id }?.raw.object("payload") ?? [:]
                let references = payload.objects("researchLinks").filter { $0.string("kind") == "literature" }
                VStack(alignment:.leading,spacing:8) {
                    Button { openRecord(record.id) } label: {
                        Label(record.raw.string("name",L("实验记录")), systemImage:"book.closed")
                            .fontWeight(.medium)
                    }.buttonStyle(.link).disabled(disabled)
                    if !record.raw.string("folderName").isEmpty {
                        Label(record.raw.string("folderName"),systemImage:"folder").font(.caption).foregroundStyle(Ink.muted)
                    }
                    let excerpt=NotebookWorkflow.observationExcerpt(payload)
                    if !excerpt.isEmpty {Text(excerpt).lineLimit(2).foregroundStyle(Ink.muted)}
                    if !references.isEmpty {
                      DisclosureGroup(L("文献依据") + " · " + String(references.count)) {
                       ForEach(Array(references.enumerated()),id:\.offset){_,reference in
                        VStack(alignment:.leading,spacing:4) {
                            Text(reference.string("title",L("文献依据"))).font(.caption.weight(.medium))
                            Text(ResearchEvidencePurpose.title(reference.string("purpose"))+" · "+String(format:L("第 %ld 页"),max(1,reference.int("page")))+" · "+L("外部参考")).font(.caption).foregroundStyle(Ink.muted)
                            if !reference.string("note").isEmpty {Text(reference.string("note")).font(.caption)}
                            if !reference.string("excerpt").isEmpty {
                                DisclosureGroup(L("原文摘录")) {
                                    Text(reference.string("excerpt")).font(.caption).textSelection(.enabled)
                                        .frame(maxWidth:.infinity,alignment:.leading)
                                }.font(.caption)
                            }
                        }
                       }
                      }
                    }
                }.padding(12).frame(maxWidth:.infinity,alignment:.leading).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:8))
            }
            if let notice = DatabaseImportPlan.matchNotice(selected.string("fieldMatchStatus")) {
                Text(notice).font(.caption).foregroundStyle(.orange)
            } else if related.isEmpty {
                Text(L("暂无关联实验")).font(.caption).foregroundStyle(Ink.muted)
            }
            Button(L("新建实验记录并关联…"),action:createLinkedRecord).disabled(disabled)
        }
    }
    private var analysisResults: some View {
        let method = analysis.string("method")
        let fields = analysis.objects("summary")
        let title = method == "pearson" ? "Pearson 相关系数" : method == "pca" ? "PCA 探索性降维" : "描述统计"
        return VStack(alignment:.leading,spacing:10) {
            HStack {
                Text(L(title)).font(.headline)
                if !analysis.string("analysisId").isEmpty {
                    Label(L("已归档"),systemImage:"archivebox").font(.caption).foregroundStyle(Ink.muted)
                }
            }
            if method == "pearson" {
                let c=analysis.object("correlation")
                Text([c.string("x"),c.string("y")].filter{!$0.isEmpty}.joined(separator:" × ")).font(.subheadline)
                if c["r"] is NSNumber { Text("r = "+number(c["r"])).font(.system(size:24,weight:.semibold)) }
                if !c.string("reason").isEmpty { Text(c.string("reason")).foregroundStyle(.orange) }
                Text(String(format:L("%ld 对有效数值 · 排除 %ld 行"),c.int("n"),c.int("excluded"))).font(.caption).foregroundStyle(Ink.muted)
                Text(L("重复测量可能影响相关系数。因果关系需要独立证据。")).font(.caption).foregroundStyle(Ink.muted)
            }
            if method == "pca" {
                let result=analysis.object("pca")
                let variances=result["explainedVarianceRatio"] as? [Double] ?? []
                ForEach(Array(variances.prefix(2).enumerated()),id:\.offset){i,v in
                    Text(String(format:L("PC%ld 解释方差 %.1f%%"),i+1,v*100)).font(.system(size:16,weight:.medium))
                }
                Text(String(format:L("%ld 行完整 · 排除 %ld 行"),result.int("completeRows"),result.int("excludedRows"))).font(.caption).foregroundStyle(Ink.muted)
            }
            if !fields.isEmpty {
                if method == "summary" {
                    let missing = fields.filter { $0.int("missing") > 0 }.count
                    let nonNumeric = fields.filter { $0.int("nonNumeric") > 0 }.count
                    if missing > 0 || nonNumeric > 0 {
                        Label(String(format:L("%ld 个字段含缺失值，%ld 个字段含非数值"),missing,nonNumeric),
                              systemImage:"info.circle").font(.caption).foregroundStyle(Ink.muted)
                    }
                    summaryTable(fields)
                }
                else { DisclosureGroup(L("各字段统计")) { summaryTable(fields) } }
            }
            let limitations = analysis["limitations"] as? [String] ?? []
            if !limitations.isEmpty {
                DisclosureGroup(L("方法与限制")) {
                    VStack(alignment:.leading,spacing:5) {
                        ForEach(Array(limitations.enumerated()),id:\.offset){_,limit in Text(limit).textSelection(.enabled)}
                    }.frame(maxWidth:.infinity,alignment:.leading).padding(.top,4)
                }.font(.caption).foregroundStyle(Ink.muted)
            }
            DisclosureGroup(L("完整可追溯报告")){
                Text(reportText(analysis)).font(.system(size:11,design:.monospaced)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
            }
        }.padding(16).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:10))
    }
    private func summaryTable(_ fields: [[String:Any]]) -> some View {
        ScrollView(.horizontal) {
            VStack(alignment:.leading,spacing:0) {
                HStack(spacing:0) {
                    ForEach(["字段","数值 n","缺失","非数值","均值","标准差"],id:\.self) {
                        Text(L($0)).fontWeight(.medium).frame(width:100,alignment:.leading).padding(7)
                    }
                }.background(Ink.selected)
                ForEach(Array(fields.enumerated()),id:\.offset){_,row in
                    HStack(spacing:0) {
                        Text(row.string("field")).frame(width:100,alignment:.leading).padding(7)
                        ForEach(["n","missing","nonNumeric"],id:\.self) { key in
                            Text(String(row.int(key))).frame(width:100,alignment:.leading).padding(7)
                        }
                        ForEach(["mean","sd"],id:\.self) { key in
                            Text(number(row[key])).frame(width:100,alignment:.leading).padding(7)
                        }
                    }
                }
            }.font(.system(size:11)).textSelection(.enabled)
        }
    }
    private func run(_ action:@escaping () async throws -> Void) {
        guard !disabled else{return};busy=true;issue="";notice=""
        Task { defer{busy=false};do{try await action()}catch{notice="";issue=error.localizedDescription} }
    }
    private func refresh() async {
        let token=UUID(),project=n.projectID,request=m.databaseNavigationRequest;generation=token
        guard !project.isEmpty else{storedDatasets=[];loadedProject="";return}
        do {
            let result=try await n.rpc("notebookDatabaseState",["project_id":project])
            guard generation==token,n.projectID==project else{return}
            guard request?.id==m.databaseNavigationRequest?.id else{return}
            var folderPathsByID: [String: Set<String>] = [:]
            for folder in result.objects("folders") {
                let title = folder.string("title")
                guard !title.isEmpty else { continue }
                for member in folder.objects("members") {
                    let relative = member.string("relative").split(separator: "/").map(String.init)
                    let path = ([title] + relative.dropLast()).joined(separator: " / ")
                    folderPathsByID[member.string("id"), default: []].insert(path)
                }
            }
            storedDatasets = result.objects("datasets").map { item in
                var dataset = item
                dataset["folderPaths"] = folderPathsByID[item.string("id")]?.sorted()
                return dataset
            }
            loadedProject=project
            if let request {
                m.databaseNavigationRequest=nil
                clearDatasetSelection()
                query="";linkFilter = .all
                let target=try request.resolve(projectID:project,datasetIDs:datasets.map{$0.string("id")})
                select(target, restoring: request.position, showRawData:true)
                return
            }
            if !datasets.contains(where: { $0.string("id") == selectedID }) {
                if let first=datasets.first { select(first.string("id")) }
                else {clearDatasetSelection()}
            }
        }catch{if generation==token,n.projectID==project{issue=error.localizedDescription}}
    }
    private func clearDatasetSelection() {
        restoredPosition=nil
        selectedID="";analysis=[:];expandedAnalysisSettings=false;x="";y="";pcaFeatures=[]
    }
    private func select(_ id:String, restoring position: DatabaseBrowsingPosition? = nil, showRawData:Bool=false) {
        guard datasets.contains(where:{$0.string("id")==id}) else{return}
        m.databaseNavigationRequest=nil
        clearDatasetSelection()
        selectedID=id;issue=""
        detailTab=position?.tab ?? (showRawData ? "data" : "relations")
        if let position {
            query=position.query;linkFilter=position.filter
            restoredPosition=position
            if let start=previewStart, start.archive != position.archive || start.offset != position.offset {
                notice=L("原页不可用，已打开当前版本的第一页。")
            }
        }
    }
    private func readPage(_ source: DatasetArchiveKey, offset: Int) async {
        guard selectedArchive == source else { return }
        await preview.read(source, offset: offset) { args in
            try await n.rpc("notebookDatasetPreview", args)
        }
    }
    private func createLinkedRecord() {
        let project=n.projectID,dataset=selectedID
        let name=NotebookWorkflow.draftTitle(kind:"entry",date:NotebookModel.today,existing:n.records.map{$0.raw.object("payload").string("name")})
        let origin=browsingPosition.map(ResearchLocation.database)
        run {
            try await n.save()
            let record=try await n.rpc("notebookSave",["project_id":project,"payload":["name":name,"entryType":"entry","status":"planned","experimentDate":"","notes":"","researchLinks":[],"structuredExperiment":StructuredExperimentDraft.empty()]])
            do {_ = try await n.rpc("notebookDatabaseLink",["project_id":project,"dataset_id":dataset,"record_id":record.string("id")])}
            catch {try? await n.load();await refresh();throw NSError(domain:"Database",code:1,userInfo:[NSLocalizedDescriptionKey:"记录“"+name+"”已创建，但关联未完成。请通过管理关联重试，无需重复新建。"+error.localizedDescription])}
            guard m.showingDatabase,n.projectID==project else{return}
            try await m.openResearchRecord(projectID:project,recordID:record.string("id"),from:origin)
        }
    }
    private func importFiles() {
        let project=n.projectID
        picker.choose(configure:{
            $0.canChooseFiles=true;$0.canChooseDirectories=true;$0.allowsMultipleSelection=true
            $0.title=L("选择数据文件或文件夹");$0.prompt=L("导入数据")
        }) { urls in
            guard !urls.isEmpty,n.projectID == project else{return}
            reviewImport(urls,project:project)
        }
    }
    private func reviewImport(_ urls:[URL],project:String) {
        run {
            let request=try await DatabaseImportRequest.prepare(project:project,selection:urls,storeRoot:StoreConfiguration.enabled ? m.dataRoot:nil)
            if n.projectID==project {importRequest=request}
        }
    }
    private func exportFeatures() {
        let project=n.projectID
        guard canExport else{return}
        let title=projectTitle
        let workspace=m.settings.string("chatStoragePath")
        guard workspace.hasPrefix("/") else{featureExport = .failed("工作区尚未连接，请稍后重试。");return}
        let root=URL(fileURLWithPath:workspace,isDirectory:true)
        picker.choose(configure:{
            $0.canChooseDirectories=true;$0.canChooseFiles=false;$0.canCreateDirectories=true
            $0.title="选择特征包保存位置";$0.prompt="导出"
            $0.message="将「\(title)」的实验记录与已关联数据保存为 CSV 和 JSON，附带单位、版本和来源。"
        }) { urls in
            guard let destination=urls.first else{return}
            guard project==n.projectID else{issue="数据库已切换，请重新选择要导出的数据库。";return}
            run {
                featureExport = .preparing
                do {
                    try await n.save()
                    let report=try await n.rpc("notebookStructuredExport",["project_id":project])
                    let staged=report.string("directory")
                    let path=try await Task.detached(priority:.userInitiated){
                        try StoreExport.deliverFeaturePackage(staged:staged,root:root,to:destination)
                    }.value
                    guard project==n.projectID else{return}
                    let folder=URL(fileURLWithPath:path,isDirectory:true)
                    featureExport = .saved(folder,records:report.int("recordCount"),datasets:report.int("datasetCount"))
                } catch {
                    if project==n.projectID { featureExport = .failed(error.localizedDescription) }
                }
            }
        }
    }
    private func analyze(_ mode:String) {
        let project = n.projectID, id = selectedID
        let args: [String:Any] = ["project_id":project,"dataset_id":id,"mode":mode,
                                  "x":x,"y":y,"features":pcaFeatures.sorted()]
        run {
            let result = try await n.rpc("notebookDatasetAnalyze", args)
            guard n.projectID == project, selectedID == id else { return }
            expandedAnalysisSettings = false
            analysis = result
            await refresh()
        }
    }
    private func openRecord(_ id:String) {
        let project=n.projectID,origin=browsingPosition.map(ResearchLocation.database)
        run {try await m.openResearchRecord(projectID:project,recordID:id,from:origin)}
    }
    private func openCanvas(){let project=n.projectID,id=selectedID;run{try await n.save();m.apply(try await n.rpc("labOpenCanvas",["project_id":project,"dataset_ids":[id]]));m.showSection(.chat);try await m.refreshReferences()}}
    private func number(_ v:Any?)->String{guard let n=v as? NSNumber else{return "—"};return String(format:"%.5g",n.doubleValue)}
    private func reportText(_ r:[String:Any])->String {guard let data=try? JSONSerialization.data(withJSONObject:r,options:[.prettyPrinted,.sortedKeys,.withoutEscapingSlashes])else{return "报告无法显示"};return String(data:data,encoding:.utf8) ?? ""}
}

struct DraftDatasetSourceSheet: View {
    @EnvironmentObject var m: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let projectID: String
    let reference: [String: Any]
    var reparsed: ((String) -> Void)? = nil
    var analyze: (() -> Void)? = nil
    @StateObject private var preview = DatasetPreviewModel()
    private var archive: DatasetArchiveKey? { DatasetArchiveKey(projectID: projectID, metadata: reference) }
    private var folderPath: String { reference.string("folderPath") }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(reference.string("title", "归档数据") + " · v\(reference.int("revision"))")
                        .font(.headline).lineLimit(2)
                    if !folderPath.isEmpty {
                        Label(folderPath, systemImage: "folder")
                            .font(.caption).foregroundStyle(Ink.muted)
                            .lineLimit(1).truncationMode(.middle).help(folderPath)
                    }
                }
                Spacer()
                if let analyze {
                    Button(L("在聊天中分析"), action: analyze)
                        .buttonStyle(StudioButton(primary: true))
                        .disabled(archive == nil)
                        .accessibilityIdentifier("dataset.preview.analyze")
                }
                Button(L("完成")) { dismiss() }
            }
            if let source = archive {
                if let reparsed {
                    HeaderReparse(archive:source, mode:reference.string("headerMode"), completed:reparsed)
                }
                DatasetPreviewView(state: preview.state(for: source)) { offset in
                    Task { await readPage(source, offset: offset) }
                }
            } else {
                Text(L("无法确认归档数据的版本。")).font(.caption).foregroundStyle(.orange)
                    .frame(maxHeight: .infinity, alignment: .top)
            }
        }.padding(22).frame(maxWidth:680,maxHeight:.infinity,alignment:.topLeading)
            .task(id: archive) {
                if let source = archive { await readPage(source, offset: 0) }
            }
    }

    private func readPage(_ source: DatasetArchiveKey, offset: Int) async {
        await preview.read(source, offset: offset) { args in
            try await m.call("notebookDatasetPreview", args)
        }
    }
}

struct DatabaseAnalysisRequest:Identifiable {
    let id=UUID()
    let projectID:String
    let projectTitle:String
    let dataset:[String:Any]
    var preselectedRecords: Set<String> = []

    @MainActor func preview(_ n: NotebookModel, records:Set<String>, analyses:Set<String>) async throws -> [String:Any] {
        try await n.rpc("notebookDatabaseContextPreview",["project_id":projectID,"dataset_id":dataset.string("id"),
                                                          "record_ids":records.sorted(),"analysis_ids":analyses.sorted()])
    }

    @MainActor func prepare(_ n: NotebookModel, preview:[String:Any]) async throws -> [String:Any] {
        let snapshot=preview.object("snapshot").object("dataset")
        guard let expected=DatasetArchiveKey(projectID:projectID,metadata:dataset),
              let actual=DatasetArchiveKey(projectID:projectID,metadata:snapshot), expected==actual,
              !preview.string("contextToken").isEmpty else {throw WorkflowInputError(L("数据版本已变化，请刷新后重试。"))}
        let result=try await n.rpc("notebookDatabasePrepareChat",["contextToken":preview.string("contextToken")])
        let session=result.object("session")
        guard !session.string("id").isEmpty else {throw WorkflowInputError(L("未返回分析聊天，请重新预览。"))}
        return session
    }
}

private struct DatabaseRecordLabel:View {
    let record:[String:Any]
    var body:some View {
        let payload=record.object("payload")
        VStack(alignment:.leading,spacing:4) {
            Text(payload.string("name",record.string("name",record.string("title","实验记录")))).lineLimit(2)
            Text("v\((record["revision"] == nil ? record.int("recordRevision"):record.int("revision"))) · "+DatabaseContextPresentation.status(payload.string("status",record.string("status","planned"))))
                .font(.caption).foregroundStyle(Ink.muted)
        }
    }
}

private struct DatabaseLinkManager:View {
    @ObservedObject var n:NotebookModel
    let projectID:String
    let dataset:[String:Any]
    let records:[Entry]
    var changed:()->Void
    @Environment(\.dismiss) private var dismiss
    @State private var selected=Set<String>()
    @State private var query=""
    @State private var busy=false
    @State private var issue=""
    private var original:Set<String> {Set(dataset.objects("linkedRecords").map{$0.string("id")})}
    private var additions:Int {selected.subtracting(original).count}
    private var removals:Int {original.subtracting(selected).count}
    private var visible:[Entry] {records.filter{query.isEmpty || $0.raw.object("payload").string("name").localizedCaseInsensitiveContains(query)}}
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            Text("管理实验关联").font(.title3).fontWeight(.semibold)
            Text(dataset.string("title")).foregroundStyle(Ink.muted)
            Text("勾选建立关联，取消勾选解除关联。只有点击保存才生效；解除不会删除数据、实验记录或原文件。").font(.caption).foregroundStyle(Ink.muted)
            TextField("筛选实验记录",text:$query).textFieldStyle(.roundedBorder)
            ScrollView {
                VStack(alignment:.leading,spacing:10) {
                    ForEach(visible){record in
                        Toggle(isOn:Binding(get:{selected.contains(record.id)},set:{if $0{selected.insert(record.id)}else{selected.remove(record.id)}})) {
                            HStack {DatabaseRecordLabel(record:record.raw);Spacer();if original.contains(record.id){Text("已关联").font(.caption).foregroundStyle(Ink.muted)}}
                        }.toggleStyle(.checkbox).padding(10).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:7))
                    }
                    ForEach(dataset.objects("linkedRecords").filter{link in !records.contains{$0.id==link.string("id")}}.map{Entry(raw:$0)}){link in
                        Toggle(link.raw.string("name","已有实验关联"),isOn:Binding(get:{selected.contains(link.id)},set:{if $0{selected.insert(link.id)}else{selected.remove(link.id)}})).toggleStyle(.checkbox)
                    }
                    if visible.isEmpty {Text("没有匹配的实验记录。").font(.caption).foregroundStyle(Ink.muted)}
                }
            }.disabled(busy)
            if !issue.isEmpty {Text(issue).font(.caption).foregroundStyle(.orange)}
            HStack {
                Text("新增 \(additions) · 解除 \(removals)").font(.caption).foregroundStyle(Ink.muted)
                Spacer();Button("取消"){dismiss()}.disabled(busy)
                Button(busy ? "保存中…":"保存关联",action:save).buttonStyle(StudioButton(primary:true)).disabled(busy || n.busy || selected==original)
            }
        }.padding(24).frame(maxWidth:560,maxHeight:.infinity,alignment:.topLeading).task {selected=original}
        .interactiveDismissDisabled(busy)
    }
    private func save() {
        guard !busy else{return};busy=true;issue=""
        let desired=selected.sorted()
        Task {defer{busy=false};do {
            guard n.projectID==projectID else{throw NSError(domain:"Database",code:1,userInfo:[NSLocalizedDescriptionKey:"数据库已切换，请重新打开关联管理。"])}
            try await n.save()
            _ = try await n.rpc("notebookDatabaseSetLinks",["project_id":projectID,"dataset_id":dataset.string("id"),"record_ids":desired,"expected_links_fingerprint":dataset.string("linksFingerprint")])
            changed();dismiss()
        } catch {issue=error.localizedDescription+" 请取消后重新打开关联管理。";changed()}}
    }
}

// Only human-selected records/results enter the preview. A server token binds
// the reviewed source revisions to the later local chat preparation operation.
struct DatabaseContextReview:View {
    @ObservedObject var n:NotebookModel
    let request:DatabaseAnalysisRequest
    var prepared:([String:Any])->Void
    @Environment(\.dismiss) private var dismiss
    @State private var recordIDs=Set<String>()
    @State private var analysisIDs=Set<String>()
    @State private var response:[String:Any]=[:]
    @State private var literatureSource:LiteratureEvidenceSource?
    @State private var busy=false
    @State private var issue=""
    private var snapshot:[String:Any] {response.object("snapshot")}

    init(n: NotebookModel, request: DatabaseAnalysisRequest, prepared: @escaping ([String:Any]) -> Void) {
        self.n = n
        self.request = request
        self.prepared = prepared
        _recordIDs = State(initialValue: request.preselectedRecords)
    }
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            HStack {Text(response.isEmpty ? "选择本次分析背景":"核对本次分析上下文").font(.title3).fontWeight(.semibold);Spacer();Button("取消"){dismiss()}.disabled(busy)}
            if response.isEmpty { Text(request.projectTitle).font(.caption).foregroundStyle(Ink.muted).lineLimit(2) }
            ScrollView {
                if response.isEmpty {selectionPage}
                else {DatabaseContextSnapshotView(snapshot:snapshot,openLiterature:openLiterature)}
            }
            if !issue.isEmpty {Text(issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled)}
            Text(L("确认后准备聊天，发送时才向模型提供所选资料。")).font(.caption).foregroundStyle(Ink.muted)
            HStack {
                if !response.isEmpty {Button("返回选择"){response=[:];issue=""}.disabled(busy)}
                Spacer()
                if busy {ProgressView().controlSize(.small)}
                if response.isEmpty {Button("预览分析上下文",action:loadPreview).buttonStyle(StudioButton(primary:true)).disabled(busy || n.busy)}
                else {Button("确认并准备聊天",action:prepare).buttonStyle(StudioButton(primary:true)).disabled(busy || n.busy)}
            }
        }.padding(24).frame(maxWidth:680,maxHeight:.infinity,alignment:.topLeading).interactiveDismissDisabled(busy)
        .workspacePage(item:$literatureSource) { source in LiteratureEvidenceReader(source:source.resolved) }
    }
    private func openLiterature(_ link:[String:Any]) {
        guard !busy else{return};busy=true;issue=""
        Task {defer{busy=false};do {
            let source=try await ResearchEvidenceDraft.sourcePreview(link,in:n)
            guard !source.string("path").isEmpty else{throw NSError(domain:"Database",code:1,userInfo:[NSLocalizedDescriptionKey:"此引用暂无可打开的 PDF，关联信息仍保留。"])}
            literatureSource=LiteratureEvidenceSource(resolved:source)
        } catch {issue=error.localizedDescription}}
    }
    private var selectionPage:some View {
        VStack(alignment:.leading,spacing:14) {
            Label(request.dataset.string("title"),systemImage:"tablecells").fontWeight(.medium)
            Text("v\(request.dataset.int("revision")) · \(request.dataset.int("rows")) 行").font(.caption).foregroundStyle(Ink.muted)
            Divider()
            Text("实验背景").font(.headline)
            ForEach(DatabaseContextPresentation.relatedRecords(for:request.dataset).map{Entry(raw:$0)}){record in
                Toggle(isOn:Binding(get:{recordIDs.contains(record.id)},set:{if $0{recordIDs.insert(record.id)}else{recordIDs.remove(record.id)}})){
                    DatabaseRecordLabel(record:record.raw)
                    if !record.raw.string("folderName").isEmpty {Label(record.raw.string("folderName"),systemImage:"folder").font(.caption).foregroundStyle(Ink.muted)}
                }.toggleStyle(.checkbox).padding(.vertical,4)
            }
            if DatabaseContextPresentation.relatedRecords(for:request.dataset).isEmpty {Text("尚无实验关联。可取消后通过“管理关联”添加，或仅分析数据。").font(.caption).foregroundStyle(.orange)}
            Divider()
            Text(L("已有计算结果")).font(.headline)
            ForEach(request.dataset.objects("analyses").map{Entry(raw:$0)}){result in
                Toggle(isOn:Binding(get:{analysisIDs.contains(result.id)},set:{if $0{analysisIDs.insert(result.id)}else{analysisIDs.remove(result.id)}})) {
                    VStack(alignment:.leading,spacing:3){Text(result.raw.string("name","本地计算结果"));Text(DatabaseContextPresentation.method(result.raw.string("method"))+" · v\(result.raw.int("revision"))").font(.caption).foregroundStyle(Ink.muted)}
                }.toggleStyle(.checkbox).padding(.vertical,4)
            }
            if request.dataset.objects("analyses").isEmpty {Text("暂无已归档的本地计算结果。可以先在数据库运行统计、相关性或 PCA。").font(.caption).foregroundStyle(Ink.muted)}
            Text("选中 \(recordIDs.count) 条实验 · \(analysisIDs.count) 份结果").font(.caption).foregroundStyle(Ink.accent)
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    private func loadPreview() {
        guard !busy else{return};busy=true;issue=""
        let records=recordIDs,analyses=analysisIDs
        Task {defer{busy=false};do {
            try await n.save()
            response=try await request.preview(n,records:records,analyses:analyses)
        } catch {issue=error.localizedDescription}}
    }
    private func prepare() {
        guard !busy,!response.string("contextToken").isEmpty else{return};busy=true;issue=""
        Task {defer{busy=false};do {
            try await n.save()
            let session=try await request.prepare(n,preview:response)
            prepared(session);dismiss()
        } catch {issue=error.localizedDescription}}
    }
}

// Pure formatting helpers are shared by the review UI and synthetic tests.
enum DatabaseContextPresentation {
    static func relatedRecords(for dataset:[String:Any]) -> [[String:Any]] {
        var seen=Set<String>()
        return (dataset.objects("linkedRecords") + dataset.objects("folderRecords")).filter {
            let id=$0.string("id")
            return !id.isEmpty && seen.insert(id).inserted
        }
    }
    static func analysisRecords(for dataset:[String:Any]) -> Set<String> {
        Set(relatedRecords(for:dataset).filter { $0.string("status") != "archived" && $0.string("entryType") != "protocol" }.map { $0.string("id") })
    }
    static func status(_ value:String)->String { ["planned":"计划中","running":"进行中","complete":"已完成","failed":"未达预期","archived":"已归档"][value] ?? value }
    static func method(_ value:String)->String { ["summary":"描述统计与缺失检查","pearson":"Pearson 相关","pca":"PCA 探索性降维"][value] ?? value }
    static func display(_ value:Any?)->String {
        guard let value,!(value is NSNull) else{return "未记录"}
        if let string=value as? String {return string.isEmpty ? "未记录":string}
        if let number=value as? NSNumber {return number.stringValue}
        return String(describing:value)
    }
    static func missing(_ record:[String:Any])->[String] {
        let structured=record.object("structuredExperiment")
        var result:[String]=[]
        if record.string("status")=="planned" || record.string("reviewState")=="draft" {result.append("此记录为计划或草稿，不能当作已执行实验")}
        guard !structured.isEmpty else{return result + ["尚无结构化实验条件，请核对正文"]}
        if structured.string("sampleId").isEmpty {result.append("样品编号未记录")}
        if structured.string("experimentalUnitId").isEmpty {result.append("独立实验单元编号未记录")}
        if structured.string("replicateKind","unknown")=="unknown" {result.append("重复类型尚未确认")}
        let missingFields=record.object("structuredSchema").objects("fields").filter{display(structured.object("fields")[$0.string("key")])=="未记录"}
        if !missingFields.isEmpty {result.append("未填写条件："+missingFields.map{$0.string("label")}.joined(separator:"、"))}
        if structured.objects("steps").isEmpty {result.append("尚无结构化操作步骤")}
        return result
    }
}

struct DatabaseContextSnapshotView:View {
    let snapshot:[String:Any]
    var openLiterature:(([String:Any])->Void)? = nil
    private var dataset:[String:Any] {snapshot.object("dataset")}
    private var records:[[String:Any]] {snapshot.objects("records")}
    var body:some View {
        let analyses = snapshot.objects("analyses")
        let fields = dataset["fields"] as? [String] ?? []
        let flagged = records.compactMap { record -> (title: String, issues: [String])? in
            let issues = DatabaseContextPresentation.missing(record)
            return issues.isEmpty ? nil : (record.string("title",L("实验记录")), issues)
        }
        VStack(alignment:.leading,spacing:18) {
            GroupBox {
                VStack(alignment:.leading,spacing:8) {
                    Text(dataset.string("title","数据集")).fontWeight(.semibold)
                    Text(snapshot.object("project").string("name")+" · v\(dataset.int("revision")) · "+String(format:L("%ld 行"),dataset.int("rows"))).font(.caption).foregroundStyle(Ink.muted)
                    if dataset.object("source").string("source") == "synthetic_demonstration" {
                        Text(L("合成演示 · 非实测")).font(.caption.weight(.medium)).foregroundStyle(.orange)
                    }
                    if !dataset.string("sha256").isEmpty || !snapshot.objects("folderLinks").isEmpty {
                        DisclosureGroup(L("来源与版本")) {
                            VStack(alignment:.leading,spacing:5) {
                                if !dataset.string("sha256").isEmpty { Text("SHA-256  "+dataset.string("sha256")).font(.caption2.monospaced()) }
                                ForEach(Array(snapshot.objects("folderLinks").enumerated()),id:\.offset){_,folder in
                                    Label(folder.string("name")+" / "+folder.string("relative")+" · v\(folder.int("revision"))",systemImage:"folder")
                                }
                            }.frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
                        }.font(.caption).foregroundStyle(Ink.muted)
                    }
                    if !fields.isEmpty {
                        DisclosureGroup(L("字段与单位")+" · \(fields.count)") {
                            LazyVGrid(columns:[GridItem(.adaptive(minimum:180),alignment:.leading)],alignment:.leading) {
                                ForEach(fields,id:\.self){field in
                                    Text(field+" · "+dataset.object("units").string(field,L("单位未标注"))).textSelection(.enabled)
                                }
                            }
                        }
                            .font(.caption).foregroundStyle(Ink.muted).textSelection(.enabled)
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).padding(8)
            }
            if !flagged.isEmpty {
                VStack(alignment:.leading,spacing:6) {
                    Label(L("需核对的实验条件"),systemImage:"exclamationmark.circle").font(.subheadline.weight(.medium))
                    ForEach(Array(flagged.enumerated()),id:\.offset) { _, item in
                        VStack(alignment:.leading,spacing:2) {
                            Text(item.title).font(.caption.weight(.medium))
                            Text(item.issues.joined(separator:" · ")).font(.caption).textSelection(.enabled)
                        }
                    }
                }.foregroundStyle(.orange)
            }
            if records.isEmpty {
                Text(L("本次未选择实验记录。")).font(.caption).foregroundStyle(.orange)
            } else {
                Text(L("实验背景")+" · \(records.count)").font(.headline)
            }
            ForEach(records.map{Entry(raw:$0)}){record in recordCard(record.raw)}
            if !analyses.isEmpty {
                Text(L("已有计算结果")+" · \(analyses.count)").font(.headline)
                ForEach(analyses.map{Entry(raw:$0)}){report in reportCard(report.raw)}
            }
            let limits = snapshot["limitations"] as? [String] ?? []
            if !limits.isEmpty {
                DisclosureGroup(L("方法与限制")) {
                    VStack(alignment:.leading,spacing:7) {
                        ForEach(Array(limits.enumerated()),id:\.offset){_,limit in Text(limit).textSelection(.enabled)}
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }.font(.caption).foregroundStyle(Ink.muted)
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    private func recordCard(_ record:[String:Any])->some View {
        let structured=record.object("structuredExperiment"),schema=record.object("structuredSchema")
        return VStack(alignment:.leading,spacing:12) {
            Text(record.string("title","实验记录")).fontWeight(.semibold)
            Text("v\(record.int("revision")) · "+DatabaseContextPresentation.status(record.string("status"))+(record.string("reviewState")=="draft" ? " · 尚待审核草稿":"")).font(.caption).foregroundStyle(Ink.muted)
            if !structured.isEmpty {
                Text("样品："+DatabaseContextPresentation.display(structured["sampleId"])+" · 实验单元："+DatabaseContextPresentation.display(structured["experimentalUnitId"])).font(.caption)
                Text("重复类型："+(["unknown":"尚未确认","independent":"独立重复","repeated":"同一单元重复测量"][structured.string("replicateKind","unknown")] ?? "尚未确认")).font(.caption).foregroundStyle(Ink.muted)
                fieldRows(schema.objects("fields"),values:structured.object("fields"))
                ForEach(Array(structured.objects("steps").enumerated()),id:\.offset){index,step in
                    let operation=schema.objects("operations").first{$0.string("id")==step.string("type")} ?? [:]
                    VStack(alignment:.leading,spacing:6) {
                        Text("\(index+1). "+operation.string("title",step.string("type"))).font(.caption).fontWeight(.semibold)
                        fieldRows(operation.objects("fields"),values:step.object("values"))
                        if !step.string("observation").isEmpty {Text("观察："+step.string("observation")).font(.caption).textSelection(.enabled)}
                    }.padding(10).background(Ink.canvas,in:RoundedRectangle(cornerRadius:6))
                }
            }
            if !record.string("notes").isEmpty {DisclosureGroup("记录正文"){Text(record.string("notes")).font(.caption).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}}
            ForEach(Array(record.objects("transcripts").enumerated()),id:\.offset){index,transcript in
                DisclosureGroup("音频转写 \(index+1) · 机器识别，需人工核对"){Text(transcript.string("text")).font(.caption).textSelection(.enabled)}
            }
            if !record.objects("literatureLinks").isEmpty {
                Text(L("文献依据")+" · \(record.objects("literatureLinks").count)").font(.caption).fontWeight(.semibold)
            }
            ForEach(Array(record.objects("literatureLinks").enumerated()),id:\.offset){_,link in
                VStack(alignment:.leading,spacing:5) {
                    Text(link.string("title","关联文献")).font(.caption).fontWeight(.medium)
                    Text(ResearchEvidencePurpose.title(link.string("purpose"))+" · 第 \(max(1,link.int("page"))) 页 · 参考文献，非本实验实测").font(.caption).foregroundStyle(Ink.muted)
                    if !link.string("excerpt").isEmpty {Text(link.string("excerpt")).font(.caption).textSelection(.enabled)}
                    if !link.string("note").isEmpty {Text("关联说明："+link.string("note")).font(.caption).foregroundStyle(Ink.muted)}
                    if let openLiterature {Button("打开引用原文"){openLiterature(link)}.font(.caption)}
                }.padding(10).background(Ink.canvas,in:RoundedRectangle(cornerRadius:6))
            }
        }.padding(14).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:9))
    }
    private func fieldRows(_ definitions:[[String:Any]],values:[String:Any])->some View {
        LazyVGrid(columns:[GridItem(.adaptive(minimum:220),alignment:.leading)],alignment:.leading,spacing:7) {
            ForEach(Array(definitions.enumerated()),id:\.offset){_,field in
                HStack(alignment:.top,spacing:5) {
                    Text(field.string("label")+"：").foregroundStyle(Ink.muted)
                    Text(DatabaseContextPresentation.display(values[field.string("key")])+" "+field.string("unit")).textSelection(.enabled)
                }.font(.caption).frame(maxWidth:.infinity,alignment:.leading)
            }
        }
    }
    private func reportCard(_ report:[String:Any])->some View {
        let result=report.object("result")
        return VStack(alignment:.leading,spacing:8) {
            Text(report.string("name","计算结果")).fontWeight(.medium)
            Text(DatabaseContextPresentation.method(report.string("method"))+" · 结果 v\(report.int("revision"))").font(.caption).foregroundStyle(Ink.muted)
            if report.string("method")=="pearson" {
                let c=result.object("correlation")
                Text(c.string("x")+" × "+c.string("y")+" · r = "+DatabaseContextPresentation.display(c["r"])+" · 有效配对 \(c.int("n"))").font(.caption)
            }
            if report.string("method")=="pca" {
                let pca=result.object("pca")
                Text("有效行 \(pca.int("completeRows")) · 排除 \(pca.int("excludedRows")) 行").font(.caption)
                Text("PCA 为探索性降维，不是预测验证或实验优化。").font(.caption).foregroundStyle(Ink.muted)
            }
            ForEach(Array(result.objects("summary").enumerated()),id:\.offset){_,row in
                Text(row.string("field")+"：n=\(row.int("n"))，缺失 \(row.int("missing"))，均值 "+DatabaseContextPresentation.display(row["mean"])+" "+row.string("unit")).font(.caption)
            }
            Text("来源哈希："+report.string("sourceSHA256")).font(.system(size:10,design:.monospaced)).foregroundStyle(Ink.muted).textSelection(.enabled)
        }.padding(14).frame(maxWidth:.infinity,alignment:.leading).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:9))
    }
}
