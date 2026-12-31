import SwiftUI

struct RecordEditor: View {
    @EnvironmentObject private var notebook: Notebook
    @Environment(\.dismiss) private var dismiss
    @State private var draft: RecordDraft
    @State private var confirmDiscard = false
    @State private var showContext = false
    @State private var issue: String?
    @FocusState private var focus: RecordField?
    private let saved: () -> Void

    init(initial: RecordDraft, saved: @escaping () -> Void = {}) {
        _draft = State(initialValue: initial)
        self.saved = saved
    }

    var body: some View {
        let problem = draft.suggestionProblem
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if let suggestion = Binding($draft.suggestion), let original = draft.original {
                        suggestionEditor(original, text: suggestion, problem: problem)
                    } else {
                        recordEditor
                    }
                }
                .textFieldStyle(.plain).autocorrectionDisabled()
                .frame(maxWidth: 620, alignment: .leading).padding(.horizontal, 22).padding(.vertical, 16)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.paper.ignoresSafeArea())
            .navigationTitle(editorTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        if draft.changed { confirmDiscard = true } else { dismiss() }
                    }
                    .confirmationDialog("放弃未保存的修改？", isPresented: $confirmDiscard, titleVisibility: .visible) {
                        Button("放弃修改", role: .destructive) { dismiss() }
                        Button("继续编辑", role: .cancel) {}
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(draft.suggestion == nil ? "保存" : "确认追加") {
                        do {
                            try notebook.save(draft)
                            saved()
                            dismiss()
                        } catch { issue = error.localizedDescription }
                    }
                    .disabled(!draft.entry.hasTitle || !draft.changed || problem != nil)
                    .accessibilityIdentifier("field.save")
                }
            }
            .reportIssue($issue)
            .onAppear { if !draft.entry.hasTitle { focus = .title } }
        }
        .interactiveDismissDisabled(draft.changed)
    }

    private var editorTitle: String {
        if draft.suggestion != nil { return "桌面建议" }
        return draft.original == nil ? "新建记录" : "编辑记录"
    }

    @ViewBuilder private func suggestionEditor(_ original: FieldRecord, text: Binding<String>, problem: String?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(original.title).font(.title2.weight(.semibold))
            if !original.project.isEmpty { Text(original.project).foregroundStyle(.secondary) }
            Label(original.status, systemImage: original.reviewed ? "checkmark.circle" : "circle.dashed")
                .font(.subheadline).foregroundStyle(.secondary)
        }
        if !original.observation.isEmpty || !original.reason.isEmpty || !original.next.isEmpty {
            DisclosureGroup("核对原记录", isExpanded: $showContext) {
                VStack(alignment: .leading, spacing: 16) {
                    RecordSection("观察", text: original.observation)
                    RecordSection("判断依据", text: original.reason)
                    RecordSection("原下一步", text: original.next)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 12)
                .textSelection(.enabled)
            }
            .padding(16)
            .background(Color(uiColor: .secondarySystemFill),
                        in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .accessibilityIdentifier("field.context")
        }
        VStack(alignment: .leading, spacing: 10) {
            Text("追加到「下一步」").font(.headline).accessibilityAddTraits(.isHeader)
            TextField("填写建议", text: text, axis: .vertical)
                .lineLimit(2...10)
                .padding(14)
                .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 16))
                .accessibilityLabel("桌面建议").accessibilityIdentifier("field.suggestion")
        }
        Text(problem ?? "请先核对建议来源。追加后保留原文和复核状态。")
            .font(.footnote).foregroundStyle(problem == nil ? Color.secondary : Color.red)
    }

    @ViewBuilder private var recordEditor: some View {
        let hints = draft.template?.prompts
        VStack(alignment: .leading, spacing: 8) {
            Menu {
                Button("自由记录") { draft.template = nil }
                ForEach(CaptureTemplate.allCases, id: \.self) { template in
                    Button { draft.template = template } label: {
                        Label(template.rawValue, systemImage: template.symbol)
                    }
                }
            } label: {
                HStack {
                    Label(draft.template?.rawValue ?? "自由记录", systemImage: draft.template?.symbol ?? "pencil.line")
                    Image(systemName: "chevron.down").font(.caption)
                }
                .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            }
            .accessibilityIdentifier("field.template")
            TextField(hints?.title ?? "标题", text: $draft.entry.title, axis: .vertical)
                .font(.title2.bold()).lineLimit(1...4).frame(minHeight: 44)
                .focused($focus, equals: .title).accessibilityLabel("标题，必填")
                .accessibilityIdentifier("editor.title")
            Label("仅标题必填，内容只保存在本机。", systemImage: "lock")
                .font(.footnote).foregroundStyle(.secondary)
            HStack {
                Image(systemName: "folder").foregroundStyle(.secondary).accessibilityHidden(true)
                TextField("项目或批次", text: $draft.entry.project)
                    .textInputAutocapitalization(.never).frame(minHeight: 44)
                    .focused($focus, equals: .project)
                    .accessibilityLabel("项目或批次").accessibilityIdentifier("field.project")
                    .submitLabel(.next).onSubmit { focus = .observation }
                let projects = FieldProject.groups(in: notebook.entries).filter { !$0.id.isEmpty }
                if !projects.isEmpty {
                    Menu {
                        ForEach(projects) { project in
                            Button(project.title) { draft.entry.project = project.id }
                        }
                    } label: {
                        Label("选择已有项目", systemImage: "chevron.down.circle")
                            .labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                    }
                }
            }
            .frame(minHeight: 44)
        }
        Divider()
        field(.observation, prompt: hints?.observation, text: $draft.entry.observation)
        field(.reason, prompt: hints?.reason, text: $draft.entry.reason)
        field(.next, prompt: hints?.next, text: $draft.entry.next)
    }

    private func field(_ field: RecordField, prompt: String?, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(field.rawValue).font(.headline).accessibilityAddTraits(.isHeader)
            TextField(prompt ?? field.question, text: text, axis: .vertical)
                .lineLimit(1...10).frame(minHeight: 44, alignment: .topLeading)
                .focused($focus, equals: field).accessibilityLabel(field.rawValue)
                .accessibilityIdentifier("editor.\(field)")
        }
    }
}
