import SwiftUI

private enum HomePanel: String, Identifiable {
    case history, pending, projects, example, text, reply
    var id: String { rawValue }
}

struct ResearchHome: View {
    @EnvironmentObject private var notebook: Notebook
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var replies = ReplyDrafts()
    @State private var sidebar = false
    @State private var path: [UUID] = []
    @State private var panel: HomePanel?
    @State private var imported: RecordDraft?
    @State private var editor: RecordDraft?
    @State private var text = ""
    @State private var reviewingInput = false
    @State private var issue: String?
    @FocusState private var typing: Bool

    var body: some View {
        ZStack(alignment: .leading) {
            NavigationStack(path: $path) {
                Group {
                    if notebook.unavailable {
                        NotebookUnavailable()
                    } else {
                        welcome
                            .safeAreaInset(edge: .bottom, spacing: 0) { composer }
                    }
                }
                .navigationTitle("PalmProf").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            typing = false
                            sidebar = true
                        } label: {
                            Label("历史与项目", systemImage: "line.2.horizontal.decrease")
                        }.accessibilityIdentifier("home.library")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            editor = RecordDraft()
                        } label: {
                            Label("新建记录", systemImage: "square.and.pencil")
                        }.accessibilityIdentifier("field.create").disabled(notebook.unavailable)
                    }
                }
                .navigationDestination(for: UUID.self) { id in
                    RecordPreview(id: id, pendingOnly: false)
                }
                .reportIssue($issue)
            }
            .accessibilityHidden(sidebar || panel != nil || editor != nil)
            if sidebar {
                Color.black.opacity(0.22).ignoresSafeArea().transition(.opacity)
                    .onTapGesture { sidebar = false }.accessibilityHidden(true)
                HistorySidebar(close: { sidebar = false }, choose: { destination in
                    sidebar = false
                    panel = destination
                }, open: { id in
                    sidebar = false
                    path = [id]
                }, create: {
                    sidebar = false
                    editor = RecordDraft()
                })
                .transition(reduceMotion ? .opacity : .move(edge: .leading))
            }
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.26), value: sidebar)
        .sheet(item: $panel, onDismiss: {
            if let imported {
                self.imported = nil
                editor = imported
            }
        }) { item in
            switch item {
            case .history: Journal(pendingOnly: false)
            case .pending: Journal(pendingOnly: true)
            case .projects: Projects()
            case .example: FieldGuide()
            case .text, .reply: TextImport(replyOnly: item == .reply) { imported = $0 }
            }
        }
        .sheet(item: $editor, onDismiss: { reviewingInput = false }) { draft in
            RecordEditor(initial: draft) {
                if reviewingInput { text = "" }
                path = [draft.id]
            }
        }
        .environment(replies)
        .tint(Color.ink)
    }

    private var welcome: some View {
        let pending = Array(notebook.entries.lazy.filter { !$0.reviewed }.prefix(3))
        return GeometryReader { bounds in
            ScrollView {
                VStack(spacing: 0) {
                    ReaderMark().padding(.bottom, 8)
                    Text("今天想弄清什么？")
                        .font(.title.weight(.semibold))
                        .multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                    if pending.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            starter(.experiment, "记录实验观察")
                            starter(.anomaly, "排查异常")
                            starter(.meeting, "留下组会猜想")
                        }.padding(.top, 26)
                    } else {
                        VStack(alignment: .leading, spacing: 0) {
                            HStack {
                                Text("接着上次").font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                                Spacer()
                                Button("查看全部") { panel = .pending }
                                    .font(.subheadline).frame(minHeight: 44)
                            }
                            ForEach(pending) { entry in
                                Button { path = [entry.id] } label: {
                                    HStack(spacing: 14) {
                                        Image(systemName: "bubble.left").foregroundStyle(.secondary)
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(entry.title).lineLimit(1)
                                            let preview = entry.preview(pendingOnly: true, query: "")
                                            Text(preview.isEmpty ? entry.missingField?.question ?? "继续跟进" : preview)
                                                .lineLimit(1).font(.subheadline).foregroundStyle(.secondary)
                                        }
                                        Spacer(minLength: 0)
                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                                    }
                                    .padding(.vertical, 12).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }.frame(maxWidth: 460).padding(.top, 30)
                    }
                }
                .padding(.horizontal, 28).padding(.vertical, 24)
                .frame(maxWidth: .infinity, minHeight: bounds.size.height)
            }
            .scrollDismissesKeyboard(.interactively)
            .scrollBounceBehavior(.basedOnSize)
        }
    }

    private func starter(_ template: CaptureTemplate, _ title: String) -> some View {
        Button {
            editor = RecordDraft(template: template)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: template.symbol).frame(width: 24)
                Text(title)
            }
            .foregroundStyle(Color.ink.opacity(0.72)).frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    private var composer: some View {
        VStack(spacing: 2) {
            Composer(text: $text, placeholder: "记下观察或问题", submit: save) {
                Button { panel = .text } label: { Label("导入文字", systemImage: "text.badge.plus") }
                    .accessibilityIdentifier("field.import")
                Button { panel = .reply } label: { Label("粘贴桌面回复", systemImage: "doc.on.clipboard") }
                Section("按场景记录") {
                    ForEach(CaptureTemplate.allCases, id: \.self) { template in
                        Button { editor = RecordDraft(template: template) } label: {
                            Label(template.rawValue, systemImage: template.symbol)
                        }
                    }
                }
                Button { panel = .projects } label: { Label("项目", systemImage: "folder") }
                Button { panel = .example } label: { Label("交接示例", systemImage: "book.pages") }
            }
            .focused($typing)
            if !typing {
                Label("仅保存在本机", systemImage: "lock")
                    .font(.caption).foregroundStyle(.secondary).padding(.bottom, 4)
            }
        }
    }

    private func save() {
        do {
            let draft = try notebook.draftForPaste(text)
            if draft.suggestion != nil {
                reviewingInput = true
                editor = draft
                return
            }
            try notebook.save(draft)
            text = ""
            typing = false
            path = [draft.id]
        } catch { issue = error.localizedDescription }
    }
}

private struct HistorySidebar: View {
    @EnvironmentObject private var notebook: Notebook
    @State private var query = ""
    let close: () -> Void
    let choose: (HomePanel) -> Void
    let open: (UUID) -> Void
    let create: () -> Void

    var body: some View {
        GeometryReader { bounds in
            NavigationStack {
                List {
                    if !notebook.unavailable {
                        if query.isEmpty {
                            Button(action: create) { Label("新建记录", systemImage: "square.and.pencil") }
                            Button { choose(.history) } label: { Label("全部记录", systemImage: "clock") }
                                .accessibilityIdentifier("library.history")
                            Button { choose(.pending) } label: { Label("待跟进", systemImage: "circle.dashed") }
                                .accessibilityIdentifier("library.pending")
                                .badge(notebook.entries.filter { !$0.reviewed }.count)
                            Button { choose(.projects) } label: { Label("项目", systemImage: "folder") }
                                .accessibilityIdentifier("library.projects")
                        }
                        let results = notebook.entries.filter { $0.matches(query) }
                        if !results.isEmpty {
                            Section(query.isEmpty ? "最近" : "搜索结果") {
                                ForEach(query.isEmpty ? Array(results.prefix(10)) : results) { entry in
                                    Button { open(entry.id) } label: {
                                        Text(entry.title).lineLimit(2).multilineTextAlignment(.leading)
                                    }
                                }
                            }
                        } else if !query.isEmpty {
                            ContentUnavailableView.search(text: query)
                        }
                    }
                    if query.isEmpty {
                        Section {
                            Button { choose(.example) } label: { Label("交接示例", systemImage: "book.pages") }
                                .accessibilityIdentifier("field.example")
                        }
                    }
                }
                .listStyle(.plain)
                .listRowSeparator(.hidden)
                .scrollDismissesKeyboard(.interactively)
                .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索记录")
                .navigationTitle("PalmProf").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: close) { Label("关闭菜单", systemImage: "xmark") }
                    }
                }
            }
            .frame(width: min(380, bounds.size.width * 0.88))
            .accessibilityAction(.escape, close)
        }
    }
}
