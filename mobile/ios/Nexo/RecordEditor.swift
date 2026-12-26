import SwiftUI

struct RecordEditor: View {
    @EnvironmentObject private var notebook: Notebook
    @Environment(\.dismiss) private var dismiss
    @State private var draft: RecordDraft
    @State private var confirmDiscard = false
    @State private var issue: String?
    @FocusState private var focusTitle: Bool
    private let saved: () -> Void

    init(initial: RecordDraft, saved: @escaping () -> Void = {}) {
        _draft = State(initialValue: initial)
        self.saved = saved
    }

    var body: some View {
        let problem = draft.suggestionProblem
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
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
            .onAppear { focusTitle = !draft.entry.hasTitle }
        }
        .interactiveDismissDisabled(draft.changed)
    }

    private var editorTitle: String {
        if draft.suggestion != nil { return "确认桌面建议" }
        return draft.original == nil ? "新建待跟进记录" : "编辑记录"
    }

    @ViewBuilder private func suggestionEditor(_ original: FieldRecord, text: Binding<String>, problem: String?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(original.title).font(.title2.weight(.semibold))
            if !original.project.isEmpty { Text(original.project).foregroundStyle(.secondary) }
            Text(original.status).font(.subheadline).foregroundStyle(.tint)
        }
        if !original.next.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text("原下一步").font(.subheadline.weight(.semibold))
                Text(original.next)
            }
        }
        Divider()
        VStack(alignment: .leading, spacing: 10) {
            Text("追加到「下一步」").font(.subheadline.weight(.semibold))
            TextField("填写建议", text: text, axis: .vertical)
                .lineLimit(2...10).accessibilityLabel("桌面建议").accessibilityIdentifier("field.suggestion")
        }
        Text(problem ?? "请核对建议来源和内容。确认后保留原文和复核状态。")
            .font(.footnote).foregroundStyle(problem == nil ? Color.secondary : Color.red)
    }

    @ViewBuilder private var recordEditor: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("标题", text: $draft.entry.title, axis: .vertical)
                .font(.title2.weight(.semibold)).lineLimit(1...4)
                .focused($focusTitle).accessibilityLabel("标题，必填")
            TextField("项目或批次", text: $draft.entry.project)
                .font(.subheadline)
        }
        Divider()
        field("观察", prompt: "看到了什么？", text: $draft.entry.observation)
        field("判断依据", prompt: "为什么这样调整？", text: $draft.entry.reason)
        field("下一步", prompt: "还需要验证什么？", text: $draft.entry.next)
        Divider()
        Label("仅保存在本机，不自动备份或同步。", systemImage: "lock")
            .font(.footnote).foregroundStyle(.secondary)
    }

    private func field(_ label: String, prompt: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(label).font(.subheadline.weight(.semibold))
            TextField(prompt, text: text, axis: .vertical)
                .lineLimit(2...).accessibilityLabel(label)
        }
    }
}
