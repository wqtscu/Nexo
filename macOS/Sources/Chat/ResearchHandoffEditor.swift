import SwiftUI

// Keep draft edits and record searches in the sheet until the user confirms.
struct ResearchHandoffScope: Identifiable, Equatable {
    let id: String
    let projectID: String
    let projectName: String?
    let original: String
    let references: [String]

    @MainActor static func available(_ m: WorkspaceModel) -> Bool {
        !m.selectedID.isEmpty && !m.interactionBusy && !m.navigating && !m.editingPreviousPrompt &&
        !m.importingImages.contains(m.selectedID) && m.workspace.object("pendingApproval").isEmpty &&
        m.section == .chat && m.focusMode == "chat" && !m.isDots &&
        m.workspace.object("marketAgent").isEmpty && m.focusedWorkflowResult == nil
    }

    @MainActor static func capture(_ m: WorkspaceModel) -> Self {
        let projectID = m.researchProjectForChat(m.workspace)
        // Never broaden a frozen database selection, a single record or a team run.
        let projectChat = !projectID.isEmpty && projectID == m.workspace.string("researchProjectId") &&
            !m.teamEnabled && m.workspace.object("databaseContext").isEmpty &&
            m.workspace.object("experimentContext").isEmpty && m.workspace.object("labRecords").objects("records").isEmpty
        let project = projectChat ? m.folderProjects.first { $0.id == projectID } : nil
        return Self(id:m.selectedID, projectID:projectID, projectName:project?.title,
                    original:m.draft, references:m.selectedReferences.map(\.id))
    }

    @MainActor func matches(_ m: WorkspaceModel) -> Bool {
        Self.available(m) && Self.capture(m) == self
    }
}

struct HandoffRecord: Identifiable, Equatable {
    let id: String
    let title: String
    let revision: Int
    let fingerprint: String
    let summary: String

    init?(_ item: [String:Any]) {
        guard item.string("kind") == "record", !item.string("id").isEmpty,
              !item.string("fingerprint").isEmpty, item.int("version") > 0 else { return nil }
        id = item.string("id")
        revision = item.int("version")
        title = item.string("title").components(separatedBy:.newlines).joined(separator:" ")
        fingerprint = item.string("fingerprint")
        summary = item.string("summary")
    }

    var citation: String { "\(title) · v\(revision) · \(id)" }
    func matches(_ search: String) -> Bool {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return query.isEmpty || citation.localizedCaseInsensitiveContains(query) ||
            summary.localizedCaseInsensitiveContains(query)
    }
}

struct ResearchHandoffDraft {
    enum Mode: CaseIterable, Hashable {
        case handoff, hypothesis, process

        var title: String {
            switch self {
            case .handoff: return L("整理交接")
            case .hypothesis: return L("假设复核")
            case .process: return L("工艺复盘")
            }
        }
        var prompt: String {
            switch self {
            case .handoff: return L("接手的人最需要弄清什么？")
            case .hypothesis: return L("想检验哪个假设？")
            case .process: return L("哪一步工艺或哪批样品发生了变化？")
            }
        }
        var request: String {
            switch self {
            case .handoff: return L("请为接手人整理研究交接。说明已做的决定、当时的理由、失败的尝试和下一项验证。")
            case .hypothesis: return L("请复核假设。分别列出支持证据、反例和替代解释，给出能区分它们的验证方法和判断标准。")
            case .process: return L("请按批次复盘工艺。核对条件、异常、调整和结果，区分研发与量产，指出不能直接外推的条件。")
            }
        }
    }

    var mode: Mode = .handoff
    var question: String
    var rationale = ""
    var change = ""
    var evidence = ""
    var boundary = ""
    var records: [HandoffRecord] = []

    var ready: Bool { !question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty }

    func referencesAreCurrent(in items:[HandoffRecord]) -> Bool {
        records.allSatisfy { items.contains($0) }
    }

    @MainActor func place(in m:WorkspaceModel, scope:ResearchHandoffScope, verified:[HandoffRecord]) -> Bool {
        guard ready, scope.matches(m), records.isEmpty || scope.projectName != nil,
              referencesAreCurrent(in:verified) else {return false}
        m.draft = compose(project:scope.projectName)
        m.draftChanged()
        return true
    }

    func compose(project: String?) -> String {
        let fields = [(L("研究或工艺问题"),question), (L("为什么选择这个条件"),rationale),
                      (L("异常与调整"),change), (L("证据或批次"),evidence), (L("适用边界和下一步"),boundary)]
        var sections = [mode.request]
        if let project {
            sections.append(L("项目") + " · " + project)
            if records.isEmpty {
                sections.append(L("只查当前项目有权访问的本地实验记录，核对相关条件和批次。"))
            } else {
                sections.append(L("仅核对以下记录。版本不符时请标为待复核。") + "\n" +
                                records.map { "• " + $0.citation }.joined(separator:"\n"))
            }
        } else {
            sections.append(L("仅使用本次对话和已选资料。"))
        }
        sections.append(fields.compactMap { name, value -> String? in
            guard !value.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return nil }
            return name + "\n" + value
        }.joined(separator:"\n\n"))
        sections.append(L("只把有出处的观察写作事实，标明来源和版本。分开列出假设和证据缺口。不查文献，不联网搜索。仅作分析，不写入档案，不执行设备操作。"))
        return sections.joined(separator:"\n\n")
    }
}

struct ResearchHandoffEditor: View {
    @EnvironmentObject private var m: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let scope: ResearchHandoffScope
    @State private var draft: ResearchHandoffDraft
    @State private var choosing = false
    @State private var loading = false
    @State private var verifying = false
    @State private var issue = ""
    @State private var items: [HandoffRecord] = []
    @State private var search = ""
    @FocusState private var focused: Bool

    init(scope: ResearchHandoffScope) {
        self.scope = scope
        _draft = State(initialValue:ResearchHandoffDraft(question:scope.original))
    }

    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            HStack(spacing:10) {
                Text(choosing ? L("选择记录"):L("研究交接")).font(.title3.weight(.semibold)).fixedSize()
                Spacer(minLength:12)
                if let name = scope.projectName {
                    Label(name,systemImage:"folder").lineLimit(1).truncationMode(.middle)
                        .font(.callout).foregroundStyle(Ink.muted).help(name)
                }
            }
            if choosing {
                records
            } else {
                editor.disabled(verifying)
            }
            if !scope.matches(m) {
                Text(L("聊天或草稿已变更，请重新打开研究交接。")).foregroundStyle(.orange).font(.caption)
            } else if !issue.isEmpty {
                Text(issue).foregroundStyle(.orange).font(.caption)
            }
            Divider()
            HStack(spacing:10) {
                if choosing {
                    Text(L("仅引用名称、编号和版本。")).font(.caption).foregroundStyle(Ink.muted)
                    Spacer()
                    Button(L("返回")) { choosing=false; issue="" }.keyboardShortcut(.cancelAction)
                } else {
                    if verifying { ProgressView().controlSize(.small) }
                    Text(L("可在发送前修改。")).font(.caption).foregroundStyle(Ink.muted)
                    Spacer()
                    Button(L("取消")) { dismiss() }.keyboardShortcut(.cancelAction).disabled(verifying)
                    Button(L("放入输入框")) { verifying=true }
                        .keyboardShortcut(.return,modifiers:.command).buttonStyle(.borderedProminent)
                        .disabled(!draft.ready || !scope.matches(m) || verifying)
                        .accessibilityIdentifier("handoff.insert")
                }
            }
        }
        .padding(20).frame(width:512,height:464).foregroundStyle(Ink.text).background(Ink.canvas)
        .interactiveDismissDisabled(verifying)
        .task(id:verifying) { if verifying { await insert() } }
    }

    private var editor: some View {
        VStack(alignment:.leading,spacing:12) {
            Picker(L("研究交接"),selection:$draft.mode) {
                ForEach(ResearchHandoffDraft.Mode.allCases,id:\.self) { mode in
                    Text(mode.title).tag(mode)
                }
            }.pickerStyle(.segmented).labelsHidden().accessibilityIdentifier("handoff.mode")
            ScrollView {
                VStack(alignment:.leading,spacing:0) {
                    TextField(draft.mode.prompt,text:$draft.question,axis:.vertical)
                        .textFieldStyle(.plain).font(.system(size:17,weight:.medium))
                        .lineLimit(2...5).focused($focused).onAppear{focused=true}
                        .accessibilityLabel(L("研究或工艺问题")).accessibilityIdentifier("handoff.question").padding(.vertical,8)
                    detail(L("为什么选择这个条件"),text:$draft.rationale)
                    detail(L("异常与调整"),text:$draft.change)
                    detail(L("证据或批次"),text:$draft.evidence)
                    detail(L("适用边界和下一步"),text:$draft.boundary)
                    if scope.projectName != nil {
                        Divider()
                        Button { choosing=true; issue=""; search="" } label:{
                            Label(L("选择记录"),systemImage:"doc.text.magnifyingglass")
                        }.buttonStyle(.link).padding(.vertical,12).accessibilityIdentifier("handoff.records")
                        ForEach(draft.records) { row in
                            HStack {
                                Text(row.title).lineLimit(1).truncationMode(.middle)
                                Text("v\(row.revision)").foregroundStyle(Ink.muted)
                                Spacer(minLength:4)
                                SmallButton(icon:"xmark",title:"移除引用") { draft.records.removeAll{$0.id == row.id} }
                            }.font(.callout).help(row.citation)
                        }
                    }
                }.padding(.horizontal,4)
            }
        }
    }

    private func detail(_ title:String,text:Binding<String>) -> some View {
        VStack(alignment:.leading,spacing:0) {
            Divider()
            HStack(alignment:.firstTextBaseline,spacing:12) {
                Text(title).font(.callout).foregroundStyle(Ink.muted)
                    .frame(width:152,alignment:.leading).accessibilityHidden(true)
                TextField(L("可选"),text:text,axis:.vertical).textFieldStyle(.plain)
                    .lineLimit(1...4).accessibilityLabel(title)
            }.padding(.vertical,12)
        }
    }

    private var records: some View {
        VStack(alignment:.leading,spacing:10) {
            TextField(L("搜索名称、批次或记录内容"),text:$search)
                .textFieldStyle(.roundedBorder).accessibilityIdentifier("handoff.filter")
            let rows = items.filter{$0.matches(search)}
            if loading {
                ProgressView().controlSize(.small).frame(maxWidth:.infinity,maxHeight:.infinity)
            } else if rows.isEmpty {
                Text(L("没有匹配的记录")).foregroundStyle(Ink.muted)
                    .frame(maxWidth:.infinity,maxHeight:.infinity)
            } else {
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:0) {
                        ForEach(rows) { row in
                            let selected = draft.records.contains(row)
                            Button {
                                if selected { draft.records.removeAll{$0.id == row.id} }
                                else {
                                    draft.records.removeAll{$0.id == row.id}
                                    draft.records.append(row)
                                }
                                if draft.referencesAreCurrent(in:items) { issue="" }
                            } label:{
                                HStack(spacing:10) {
                                    Image(systemName:selected ? "checkmark.circle.fill":"circle")
                                        .foregroundStyle(selected ? Ink.accent:Ink.muted)
                                    VStack(alignment:.leading,spacing:4) {
                                        Text(row.title).font(.body.weight(.medium)).lineLimit(1)
                                        if !row.summary.isEmpty {
                                            Text(row.summary).font(.caption).foregroundStyle(Ink.muted).lineLimit(2)
                                        }
                                    }
                                    Spacer(minLength:4)
                                    Text("v\(row.revision)").font(.caption).foregroundStyle(Ink.muted)
                                }.padding(9).contentShape(Rectangle())
                            }.buttonStyle(NexoNavigationStyle(active:selected))
                             .accessibilityAddTraits(selected ? .isSelected:[]).help(row.citation)
                        }
                    }
                }
            }
        }.task { await load() }
    }

    private func fetch() async throws -> [HandoffRecord] {
        guard scope.projectName != nil, scope.matches(m) else {throw CancellationError()}
        let data = try await m.call("researchSpace",["action":"entries","mode":"project","sourceId":scope.projectID],timeout:15)
        try Task.checkCancellation()
        guard scope.matches(m) else {throw CancellationError()}
        return data.objects("items").compactMap(HandoffRecord.init)
    }

    private func load() async {
        loading=true
        defer {loading=false}
        items=[]
        do {
            items = try await fetch()
            if !draft.referencesAreCurrent(in:items) {
                issue=L("记录已变化或不可用，请重新选择或移除引用。")
            }
        } catch {
            if !Task.isCancelled { issue=L("无法读取项目记录，请稍后重试。") }
        }
    }

    private func insert() async {
        defer {verifying=false}
        guard draft.ready, scope.matches(m) else {return}
        var verified:[HandoffRecord] = []
        if !draft.records.isEmpty {
            do {
                verified = try await fetch()
            } catch {
                if !Task.isCancelled { issue=L("无法读取项目记录，请稍后重试。") }
                return
            }
        }
        guard !Task.isCancelled, scope.matches(m) else {return}
        if draft.place(in:m,scope:scope,verified:verified) {
            dismiss()
        } else {
            issue=L("记录已变化或不可用，请重新选择或移除引用。")
        }
    }
}
