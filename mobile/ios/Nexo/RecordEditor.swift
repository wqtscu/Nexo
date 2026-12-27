import SwiftUI

struct RecordEditor: View {
    @EnvironmentObject private var notebook: Notebook
    @Environment(\.dismiss) private var dismiss
    @State private var draft: RecordDraft
    @State private var confirmDiscard = false
    @State private var showContext = false
    @State private var issue: String?
    @FocusState private var focus: Focus?
    private enum Focus { case title, observation }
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
                .frame(maxWidth: 620, alignment: .leading).padding(24)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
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
            Text(original.status).font(.subheadline).foregroundStyle(.tint)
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
            .background(Color(uiColor: .secondarySystemBackground),
                        in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .accessibilityIdentifier("field.context")
        }
        VStack(alignment: .leading, spacing: 10) {
            Text("追加到「下一步」").font(.subheadline.weight(.semibold))
            TextField("填写建议", text: text, axis: .vertical)
                .lineLimit(2...10).accessibilityLabel("桌面建议").accessibilityIdentifier("field.suggestion")
        }
        Text(problem ?? "请先核对建议来源。追加后保留原文和复核状态。")
            .font(.footnote).foregroundStyle(problem == nil ? Color.secondary : Color.red)
    }

    @ViewBuilder private var recordEditor: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("标题", text: $draft.entry.title, axis: .vertical)
                .font(.title.weight(.bold)).lineLimit(1...4)
                .focused($focus, equals: .title).accessibilityLabel("标题，必填")
            TextField("项目或批次", text: $draft.entry.project)
                .font(.subheadline).textInputAutocapitalization(.never)
                .submitLabel(.next).onSubmit { focus = .observation }
        }
        Divider()
        field("观察", prompt: "发生了什么变化？", text: $draft.entry.observation)
            .focused($focus, equals: .observation)
        field("判断依据", prompt: "哪些现象让你作出这个判断？", text: $draft.entry.reason)
        field("下一步", prompt: "怎样验证这个判断？", text: $draft.entry.next)
        Divider()
        Label("仅保存在本机，不自动备份或同步。", systemImage: "lock")
            .font(.footnote).foregroundStyle(.secondary)
    }

    private func field(_ label: String, prompt: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(label).font(.headline).accessibilityAddTraits(.isHeader)
            TextField(prompt, text: text, axis: .vertical)
                .lineLimit(2...10).accessibilityLabel(label)
        }
    }
}
