import SwiftUI

struct QuestionSheet: View {
    let entry: FieldRecord
    let receive: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var sending = false
    @State private var issue: String?

    var body: some View {
        let preview = FieldQuestion.preview(entry)
        let invalid = preview.utf16.count > 6000 || preview.contains("\0")
        NavigationStack {
            Form {
                Section {
                    Text("让 DeepSeek 根据这条记录，提出一个现场能回答的问题。")
                    SecureField("DeepSeek API Key", text: $key)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .privacySensitive().disabled(sending)
                } footer: {
                    Text("只发送下方内容，使用你的 DeepSeek 额度。密钥仅限本次请求。请先移除不宜分享的内容。")
                }
                Section("发送预览") {
                    Text(verbatim: preview).lineSpacing(4).textSelection(.enabled)
                    if invalid { Text(FieldQuestion.Failure.content.rawValue).foregroundStyle(.red) }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) {
                Button(sending ? "正在等待追问…" : "发送给 DeepSeek") { sending = true }
                    .buttonStyle(FieldAction()).disabled(invalid || key.isEmpty || sending)
                    .accessibilityIdentifier("question.send")
                    .frame(maxWidth: 620).padding()
            }
            .navigationTitle("深入追问").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
            }
            .reportIssue($issue)
            .task(id: sending) {
                guard sending else { return }
                let token = key.trimmingCharacters(in: .whitespacesAndNewlines)
                key = ""
                do {
                    let question = try await FieldQuestion.ask(entry, key: token)
                    guard !Task.isCancelled else { return }
                    receive(question)
                    dismiss()
                } catch {
                    guard !Task.isCancelled else { return }
                    issue = (error as? FieldQuestion.Failure ?? .network).rawValue
                    sending = false
                }
            }
        }
        .onDisappear { key = "" }
    }
}
