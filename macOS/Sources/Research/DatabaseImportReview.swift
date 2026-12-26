import SwiftUI
import AppKit

// Keep the review and its outcome on screen. Selecting files or records never
// changes the archive; only the explicit import button submits the queue.
struct DatabaseImportReview: View {
    @ObservedObject var n: NotebookModel
    let request: DatabaseImportRequest
    var cancelInline:(()->Void)?
    var finished: (String, [DatabaseImportPlan.Item], String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.workspaceSize) private var workspaceSize
    @StateObject private var picker = NativeFilePicker()
    @State private var plan: DatabaseImportPlan
    @State private var selectedFileID: String?
    @State private var records: [Entry] = []
    @State private var query = ""
    @State private var onlySelected = false
    @State private var loading = false
    @State private var running = false
    @State private var recordIssue = ""
    @State private var issue = ""
    @State private var generation = UUID()
    @State private var pendingProject: String?
    @State private var confirmProjectChange = false
    @State private var confirmApplyAll = false
    @State private var showNewProject = false
    @State private var newProjectName = ""
    @State private var creatingProject = false
    @State private var showingOptions = false
    @State private var reviewingAssignments = false
    @State private var showSkipped = false

    init(n: NotebookModel, request: DatabaseImportRequest, cancelInline:(()->Void)?=nil, finished: @escaping (String, [DatabaseImportPlan.Item], String) -> Void) {
        self.n = n
        self.request = request
        self.cancelInline = cancelInline
        self.finished = finished
        _plan = State(initialValue: DatabaseImportPlan(projectID: request.projectID, urls: request.urls, folders:request.folders, folderDisplayNames:request.folderDisplayNames))
    }
    private var projectTitle: String { n.projects.first { $0.id == plan.projectID }?.raw.object("payload").string("name") ?? L("选择数据库") }
    private var selectedFile: DatabaseImportPlan.Item? { plan.items.first { $0.id == selectedFileID } }
    private var selectedRecords: Set<String> { selectedFile.map { plan.records(for: $0) } ?? plan.defaultRecordIDs }
    private var editingLocked: Bool { running || selectedFile?.status.isComplete == true }
    private var hasResult: Bool { plan.hasAttempted && plan.pending.isEmpty && !running }
    private var overrideCount: Int { plan.pending.filter { $0.recordIDs != nil }.count }
    private var visibleRecords: [Entry] {
        records.filter { DatabaseImportPresentation.matches($0.raw, query: query) && (!onlySelected || selectedRecords.contains($0.id)) }
    }
    private var limitIssue: String {
        if plan.pending.count > 200 { return L("每批最多导入 200 个文件，请先移除部分文件，稍后分批导入。") }
        if plan.pending.contains(where: { plan.records(for: $0).count > 100 }) { return L("单个文件最多关联 100 条实验记录，请减少所选记录。") }
        if let item = plan.pending.first(where: {
            let value = $0.workbook
            return value.columnLetters && (value.sheet.isEmpty || value.range.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                || !value.range.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && value.sheet.isEmpty
        }) { return String(format:L("请为 %@ 选择工作表和数据范围。"),plan.displayName(for:item)) }
        return ""
    }
    private func inspectHeaders() async {
        for item in plan.pending where item.delimited && item.headerReview.isEmpty {
            guard !Task.isCancelled else {return}
            do {
                let result = try await n.rpc("notebookWorkbookPreview", ["path":item.url.path])
                let review = result.object("headerReview")
                guard let i=plan.items.firstIndex(where:{$0.id==item.id}) else {continue}
                guard ["none","labels"].contains(review.string("mode")), !review.string("sha256").isEmpty else {
                    plan.items[i].reviewError="未能核对首行，请重试或移除此项"
                    continue
                }
                plan.items[i].reviewError=""
                plan.items[i].headerReview=review
                plan.items[i].headerMode=review.string("mode")
            } catch {
                if let i=plan.items.firstIndex(where:{$0.id==item.id}) {plan.items[i].reviewError=error.localizedDescription}
            }
        }
    }
    @ViewBuilder private func headerOptions(_ item:DatabaseImportPlan.Item) -> some View {
        if item.delimited {
            if !item.reviewError.isEmpty {
                HStack {
                    Label(item.reviewError,systemImage:"exclamationmark.triangle").font(.caption).textSelection(.enabled)
                    Button("重试首行检查") {
                        if let i=plan.items.firstIndex(where:{$0.id==item.id}) {
                            plan.items[i].reviewError=""
                            Task { await inspectHeaders() }
                        }
                    }
                }
            }
            else if let i=plan.items.firstIndex(where:{$0.id==item.id}), !item.headerReview.isEmpty {
                let info=item.headerReview
                let count=info.int("records") - (item.headerMode=="labels" ? 1 : 0)
                VStack(alignment:.leading,spacing:6){
                    ScrollView(.horizontal) { Text("首行   "+((info["first"] as? [String]) ?? []).joined(separator:"   │   ")).lineLimit(1).textSelection(.enabled) }
                    HStack{
                        Picker("首行",selection:$plan.items[i].headerMode){
                            Text("计入数据").tag("none")
                            Text("作为列名").tag("labels").disabled(info["canLabel"] as? Bool != true)
                        }.pickerStyle(.segmented).frame(maxWidth:248)
                        Text("\(count) 行 × \(info.int("width")) 列").monospacedDigit()
                    }
                    Text(item.headerMode==info.string("mode") ? info.string("reason") : "按手动选择解析，原件不变").foregroundStyle(Ink.muted)
                }.font(.callout).disabled(running).padding(.bottom,8)
            } else {ProgressView("核对首行…").controlSize(.small)}
        }
    }
    private var canImport: Bool { !plan.pending.contains(where:{$0.delimited && $0.headerMode.isEmpty}) && !running && !creatingProject && !n.busy && !plan.projectID.isEmpty && !plan.pending.isEmpty && limitIssue.isEmpty }
    private var panelWidth:CGFloat { min(820,max(470,workspaceSize.width-44)) }
    private var compact:Bool { panelWidth < 700 }
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(hasResult ? L("导入结果") : L("导入数据")).font(.title2).fontWeight(.semibold)
                    if !plan.projectID.isEmpty {
                        Label(projectTitle, systemImage: "folder").font(.caption).foregroundStyle(Ink.muted)
                    }
                }
                Spacer()
                if !hasResult {
                    Button(plan.hasAttempted ? L("关闭") : L("取消"), action: close).disabled(running || creatingProject)
                }
            }
            if !request.skipped.isEmpty {
                DisclosureGroup(isExpanded:$showSkipped) {
                    ScrollView {
                        LazyVStack(alignment:.leading,spacing:4) {
                            ForEach(request.skipped.indices,id:\.self) { i in
                                let item=request.skipped[i]
                                Text(item.path+" · "+L(item.reason)).textSelection(.enabled)
                            }
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }.frame(maxHeight:85)
                } label: {
                    Text(plan.hasAttempted ? L("跳过的项目")+" · "+String(request.skipped.count) :
                        String(format:L("可导入 %d 个文件 · 已跳过 %d 项"),plan.items.count,request.skipped.count))
                }.font(.caption).accessibilityIdentifier("database.import.skipped")
            }
            if hasResult {
                fileQueue.frame(maxHeight: .infinity)
            } else {
                if plan.projectID.isEmpty || showingOptions {projectSection}
                if showingOptions {
                    reviewBody.frame(maxHeight:.infinity)
                } else {
                    ScrollView {
                        LazyVStack(alignment:.leading,spacing:9) {
                            ForEach(plan.items) { item in
                                if item.status == .queued {
                                    Label(plan.displayName(for:item),systemImage:"doc").lineLimit(1).truncationMode(.middle)
                                    headerOptions(item)
                                } else {fileDetails(item)}
                            }
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }
                }
                Button {
                    showingOptions.toggle()
                } label: {
                    Label(L("导入选项"),systemImage:showingOptions ? "chevron.up" : "chevron.down")
                }.buttonStyle(.plain).font(.caption).disabled(running)

            }
            Divider()
            footer
        }.padding(compact ? 16 : 22).frame(width:panelWidth,height:min(650,max(440,workspaceSize.height-68)))
        .background(Ink.surface)
        .task { loadRecords() }
        .task(id:plan.items.map(\.id)) { await inspectHeaders() }
        .onChange(of: plan.projectID) { _, _ in selectedFileID = nil; query = ""; onlySelected = false; loadRecords() }
        .interactiveDismissDisabled(running || creatingProject || plan.hasAttempted)
        .confirmationDialog(L("切换数据库并清空本次实验关联？"), isPresented: $confirmProjectChange, titleVisibility: .visible) {
            Button(L("切换数据库")) { if let id = pendingProject { plan.changeProject(id) }; pendingProject = nil }
            Button(L("取消"), role: .cancel) { pendingProject = nil }
        } message: { Text(L("切换后需为文件重新选择实验记录。")) }
        .confirmationDialog(L("将默认关联应用到全部未完成文件？"), isPresented: $confirmApplyAll, titleVisibility: .visible) {
            Button(L("应用到全部未完成文件")) { plan.applyDefaultToPending() }
            Button(L("取消"), role: .cancel) {}
        } message: { Text(String(format:L("将替换 %ld 个文件的关联设置。"),overrideCount)) }
    }
    @ViewBuilder private var reviewBody:some View {
        if records.isEmpty && !loading && recordIssue.isEmpty && !plan.pending.contains(where: { $0.url.pathExtension.lowercased()=="xlsx" }) {
            fileQueue
        } else if compact {
            VStack(alignment:.leading,spacing:10) {
                Picker(L("导入步骤"),selection:$reviewingAssignments) {
                    Text(L("文件队列")).tag(false)
                    Text(L("实验关联")).tag(true)
                }.pickerStyle(.segmented)
                if reviewingAssignments {
                    ScrollView { assignmentEditor.frame(minHeight:300) }
                } else { fileQueue }
            }
        } else {
            HStack(alignment: .top, spacing: 0) {
                fileQueue.frame(width:294)
                Divider().padding(.horizontal,16)
                assignmentEditor.frame(maxWidth:.infinity,alignment:.topLeading)
            }
        }
    }
    private var projectSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Label(L("数据库"), systemImage: "folder").font(.headline)
                Picker(L("数据库"), selection: Binding(get: { plan.projectID }, set: chooseProject)) {
                    Text(L("选择数据库")).tag("")
                    ForEach(n.projects) { Text($0.raw.object("payload").string("name")).tag($0.id) }
                }.labelsHidden().disabled(running || creatingProject || plan.hasAttempted)
                if !plan.hasAttempted {
                    Button(L("新建数据库…")) { showNewProject.toggle(); newProjectName = "" }.disabled(running || creatingProject)
                }
            }
            if showNewProject && !plan.hasAttempted {
                HStack {
                    TextField(L("新数据库名称"), text: $newProjectName).textFieldStyle(.roundedBorder).disabled(creatingProject)
                    Button(creatingProject ? L("创建中…") : L("创建并选择"), action: createProject)
                        .disabled(creatingProject || running || newProjectName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }.padding(12).background(Ink.sidebar, in: RoundedRectangle(cornerRadius: 9))
    }
    private var fileQueue: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(hasResult ? L("已导入文件") : L("文件队列")).font(.headline)
                Spacer()
                if !plan.hasAttempted { Button(L("继续选择…"), action: addFiles).disabled(running).font(.caption) }
            }
            if !hasResult && !records.isEmpty {
                Button { selectedFileID = nil; onlySelected = false; if compact {reviewingAssignments=true} } label: {
                    HStack {
                        Image(systemName: "square.stack")
                        VStack(alignment: .leading, spacing: 4) {
                            Text(L("批次默认关联")).fontWeight(.medium)
                            Text(DatabaseImportPresentation.associationSummary(plan.defaultRecordIDs, records: records.map(\.raw), automatic: plan.automaticByDefault)).font(.caption).lineLimit(2)
                        }
                        Spacer(minLength: 0)
                    }.padding(11).frame(maxWidth: .infinity, alignment: .leading)
                        .background(selectedFileID == nil ? Ink.selected : Ink.sidebar, in: RoundedRectangle(cornerRadius: 8))
                }.buttonStyle(.plain).disabled(running)
            }
            ScrollView {
                LazyVStack(spacing: 6) {
                    ForEach(plan.items) { item in fileRow(item) }
                    if plan.items.isEmpty {
                        Text(hasResult ? L("没有已导入的文件。") : L("还没有待导入文件。"))
                            .font(.caption).foregroundStyle(Ink.muted).padding(.vertical, 20)
                    }
                }
            }
        }
    }
    private func fileRow(_ item: DatabaseImportPlan.Item) -> some View {
        HStack(alignment: .top, spacing: 5) {
            if hasResult || (records.isEmpty && item.url.pathExtension.lowercased() != "xlsx") {
                fileDetails(item)
            } else {
                Button { selectedFileID = item.id; onlySelected = false; if compact {reviewingAssignments=true} } label: {
                    fileDetails(item)
                }.buttonStyle(.plain).disabled(running)
            }
            if !item.status.isComplete {
                Button {
                    plan.remove(item.id)
                    if selectedFileID == item.id { selectedFileID = nil }
                } label: { Image(systemName: "xmark").font(.caption) }
                .buttonStyle(.borderless).help("从队列移除，不删除原文件").accessibilityLabel(String(format:L("移除 %@"),plan.displayName(for:item))).disabled(running)
            }
        }.padding(10).background(!hasResult && selectedFileID == item.id ? Ink.selected : Ink.sidebar, in: RoundedRectangle(cornerRadius: 8))
    }
    private func fileDetails(_ item: DatabaseImportPlan.Item) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            if let notice = DatabaseImportPlan.matchNotice(item.matchStatus) {
                Text(notice).font(.caption).foregroundStyle(.orange)
            }
            HStack(spacing: 5) {
                Image(systemName: item.status.isComplete ? "checkmark.circle.fill" : item.status == .failed || item.status == .uncertain ? "exclamationmark.circle" : "doc")
                    .foregroundStyle(item.status.isComplete ? Color.green : Ink.muted)
                Text(plan.displayName(for:item)).fontWeight(.medium).lineLimit(2).truncationMode(.middle)
            }

            let count = plan.records(for: item).count
            let status = count > 0 ? item.status.title+" · "+String(format:L("关联记录 %ld"),count) : item.status.title
            Text(status).font(.caption).foregroundStyle(item.status == .failed || item.status == .uncertain ? Color.orange : Ink.muted)
            if !item.error.isEmpty { Text(L(item.error)).font(.caption).foregroundStyle(.orange).lineLimit(3) }
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
    private var assignmentEditor: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(records.isEmpty ? L("实验关联") : selectedFile == nil ? L("批次默认关联") : L("此文件的实验关联")).font(.headline)
            if let item = selectedFile {
                Text(plan.displayName(for:item)).font(.callout).fontWeight(.medium).lineLimit(2).textSelection(.enabled)
                if item.status.isComplete || !records.isEmpty {
                    Text(item.status.isComplete ? L("在数据库的“管理关联”中调整该文件。") : item.recordIDs == nil ? L("勾选记录后只更改此文件。") : L("此文件使用自己的关联设置。"))
                        .font(.caption).foregroundStyle(Ink.muted)
                }
                if !item.status.isComplete {
                    if !records.isEmpty {
                        HStack {
                            Button(L("恢复默认")) { plan.setRecords(nil, for: item.id) }.disabled(item.recordIDs == nil)
                            Button(L("稍后关联")) { plan.setRecords([], for: item.id) }
                        }.font(.caption).disabled(running)
                    }
                    headerOptions(item)
                    if item.url.pathExtension.lowercased() == "xlsx" {
                        DisclosureGroup(L("Excel 读取设置")) {
                            DatabaseWorkbookOptions(selection: Binding(
                                get: { plan.items.first(where: { $0.id == item.id })?.workbook ?? item.workbook },
                                set: { plan.setWorkbook($0, for: item.id) }
                            )) { sheet in
                                try await n.rpc("notebookWorkbookPreview", ["path": item.url.path, "sheet": sheet.isEmpty ? NSNull() as Any : sheet])
                            }.padding(.top, 5)
                        }.disabled(running).id(item.id)
                    }
                }
                if !item.error.isEmpty { Text(L(item.error)).font(.caption).foregroundStyle(.orange).textSelection(.enabled) }
            } else if !records.isEmpty {
                HStack {
                    Button(L("应用到全部未完成文件")) {
                        if overrideCount > 0 { confirmApplyAll = true } else { plan.applyDefaultToPending() }
                    }.disabled(plan.pending.isEmpty)
                    Button(L(plan.automaticByDefault ? "稍后关联" : "按样品编号匹配")) {
                        plan.defaultRecordIDs = []
                        plan.automaticByDefault.toggle()
                    }
                }.font(.caption).disabled(running)
            }
            if loading { ProgressView(L("读取实验记录…")).controlSize(.small) }
            if !recordIssue.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    Text(String(format:L("读取记录失败：%@"),recordIssue)).font(.caption).foregroundStyle(.orange)
                    Button(L("重新读取记录"), action: loadRecords).font(.caption).disabled(running)
                    Text(L("可以先导入文件，稍后关联记录。")).font(.caption).foregroundStyle(Ink.muted)
                }
            }
            if records.isEmpty {
                if !loading && recordIssue.isEmpty {
                    Text(L("此数据库暂无实验记录，可在导入后关联。")).font(.caption).foregroundStyle(Ink.muted)
                }
            } else {
                Text(DatabaseImportPresentation.associationSummary(selectedRecords, records: records.map(\.raw), automatic: selectedFile.map(plan.usesAutomaticMatch) ?? plan.automaticByDefault))
                    .font(.caption).foregroundStyle(Ink.accent).lineLimit(3)
                TextField(L("搜索记录名称、样品编号或日期"), text: $query).textFieldStyle(.roundedBorder)
                Toggle(String(format:L("只看已选（%ld）"),selectedRecords.count), isOn: $onlySelected).toggleStyle(.checkbox).font(.caption)
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 7) {
                        ForEach(visibleRecords) { record in
                            Toggle(isOn: Binding(get: { selectedRecords.contains(record.id) }, set: { setRecord(record.id, selected: $0) })) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(DatabaseImportPresentation.recordTitle(record.raw)).lineLimit(2)
                                    Text(recordSubtitle(record.raw)).font(.caption).foregroundStyle(Ink.muted)
                                }
                            }.toggleStyle(.checkbox).padding(.vertical, 4).disabled(editingLocked)
                        }
                        if visibleRecords.isEmpty {
                            Text(L("没有匹配的记录。")).font(.caption).foregroundStyle(Ink.muted).padding(.vertical, 12)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }
    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !issue.isEmpty { Text(issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled) }
            if !limitIssue.isEmpty { Text(limitIssue).font(.caption).foregroundStyle(.orange) }
            HStack(alignment: .bottom, spacing: 15) {
                VStack(alignment: .leading, spacing: 5) {
                    if running { Text(String(format:L("正在导入 %ld 个文件…"),plan.pending.count)).font(.callout).fontWeight(.semibold) }
                    else if plan.hasAttempted { Text(plan.summary).font(.callout).fontWeight(.semibold) }
                    if plan.uncertainCount > 0 { Text(L("重试时会核对已归档的文件。")).font(.caption).foregroundStyle(.orange) }
                }
                Spacer(minLength: 0)
                if running { ProgressView().controlSize(.small) }
                if !plan.pending.isEmpty {
                    Button(running ? L("正在导入…") : String(format:L(plan.hasAttempted ? "重试未完成项（%ld）" : "导入文件（%ld）"),plan.pending.count), action: commit)
                        .buttonStyle(StudioButton(primary: true)).disabled(!canImport)
                } else if hasResult {
                    Button(L("完成"), action: close).buttonStyle(StudioButton(primary: true)).keyboardShortcut(.defaultAction)
                }
            }
        }
    }
    private func chooseProject(_ id: String) {
        guard id != plan.projectID else { return }
        if !plan.defaultRecordIDs.isEmpty || plan.items.contains(where: { !($0.recordIDs ?? []).isEmpty }) {
            pendingProject = id; confirmProjectChange = true
        } else { plan.changeProject(id) }
    }
    private func createProject() {
        let name = newProjectName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !creatingProject, !running, !plan.hasAttempted else { return }
        creatingProject = true; issue = ""
        Task {
            defer { creatingProject = false }
            do {
                let project = try await n.rpc("notebookProjectCreate", ["name": name])
                guard !project.string("id").isEmpty else {
                    throw NSError(domain: "DatabaseImport", code: 1, userInfo: [NSLocalizedDescriptionKey: L("数据库创建结果不完整，请关闭后刷新数据库列表确认，避免重复创建。")])
                }
                if !n.projects.contains(where: { $0.id == project.string("id") }) { n.projects.append(Entry(raw: project)) }
                plan.changeProject(project.string("id")); showNewProject = false; newProjectName = ""
            } catch { issue = error.localizedDescription }
        }
    }
    private func setRecord(_ id: String, selected: Bool) {
        guard !editingLocked else { return }
        var ids = selectedRecords
        if selected { ids.insert(id) } else { ids.remove(id) }
        if let item = selectedFile { plan.setRecords(ids, for: item.id) }
        else { plan.defaultRecordIDs = ids; plan.automaticByDefault = false }
    }
    private func recordSubtitle(_ record: [String: Any]) -> String {
        let payload = record.object("payload")
        let sample = payload.object("structuredExperiment").string("sampleId")
        return [L(DatabaseContextPresentation.status(payload.string("status", "planned"))), payload.string("experimentDate"), sample.isEmpty ? "" : String(format:L("样品 %@"),sample)]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }
    private func addFiles() {
        picker.choose(configure: {
            $0.canChooseFiles = true; $0.canChooseDirectories = false; $0.allowsMultipleSelection = true
            $0.title = L("选择待导入的数据文件"); $0.prompt = L("加入队列")

        }) { plan.append($0) }
    }
    private func loadRecords() {
        let token = UUID(), id = plan.projectID
        generation = token; records = []; recordIssue = ""
        guard !id.isEmpty else { loading = false; return }
        loading = true
        Task {
            defer { if generation == token { loading = false } }
            do {
                let state = try await n.rpc("notebookState", ["project_id": id])
                guard generation == token, plan.projectID == id else { return }
                records = state.objects("records").filter {
                    ["experiment", "operation", "test"].contains($0.string("kind")) && $0.object("payload").string("entryType", "entry") != "protocol"
                }.map { Entry(raw: $0) }
            } catch { if generation == token { recordIssue = error.localizedDescription } }
        }
    }
    private func commit() {
        guard canImport else { return }
        running = true; issue = ""
        Task {
            defer { running = false }
            do { try await n.save() } catch { issue = String(format:L("保存当前记录失败：%@"),error.localizedDescription); return }
            let submitted = plan.begin()
            guard !submitted.isEmpty else { return }
            do {
                let result = try await n.rpc("notebookDatabaseImportBatch", plan.arguments(for: submitted))
                plan.finish(result, submitted: submitted)
                if plan.pending.isEmpty && request.skipped.isEmpty && !showingOptions {
                    running=false
                    close()
                }
            } catch { plan.interrupted(error.localizedDescription, submitted: submitted) }
        }
    }
    private func close() {
        guard !running, !creatingProject else { return }
        picker.cancel()
        if plan.hasAttempted { finished(plan.projectID, plan.completed, plan.summary) }
        if let cancelInline {cancelInline()} else {dismiss()}
    }
}
