import SwiftUI

struct TextImport: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var notebook: Notebook
    @State private var text = ""
    @State private var issue: String?
    @State private var discard = false
    var replyOnly = false
    let prepare: (RecordDraft) -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text(replyOnly ? "粘贴桌面「复制到手机」生成的完整建议。先核对原记录，再决定是否追加。" : "粘贴获准使用的现场笔记、组会或报告转写稿。请先去掉不宜保留的姓名与未公开内容。")
                    TextField("在这里粘贴或输入文字", text: $text, axis: .vertical)
                        .lineLimit(5...12).autocorrectionDisabled()
                        .padding(16).background(Color.ink.opacity(0.07), in: RoundedRectangle(cornerRadius: 16))
                        .accessibilityIdentifier("import.text")
                    PasteButton(payloadType: String.self) { parts in
                        text += (text.isEmpty ? "" : "\n") + parts.joined(separator: "\n")
                    }
                    .buttonBorderShape(.capsule)
                    Text(replyOnly ? "记录编号和时间用于匹配本机版本。请自行核实发送者。" : "普通文字会完整放入「观察」，首行用作标题。桌面建议将匹配原记录。核对并保存后才会写入本机。")
                        .font(.footnote).lineSpacing(3).foregroundStyle(.secondary)
                }
                .frame(maxWidth: 620, alignment: .leading).padding(22).frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.paper.ignoresSafeArea())
            .safeAreaInset(edge: .bottom) {
                Button("核对草稿") {
                    do {
                        prepare(try replyOnly ? notebook.desktopReply(text) : notebook.draftForPaste(text))
                        dismiss()
                    } catch { issue = error.localizedDescription }
                }
                .buttonStyle(FieldAction()).accessibilityIdentifier("import.prepare")
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .frame(maxWidth: 620).padding(.horizontal, 22).padding(.vertical, 10)
                .frame(maxWidth: .infinity).background(.bar)
            }
            .navigationTitle(replyOnly ? "粘贴桌面回复" : "导入文字").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        if text.isEmpty { dismiss() } else { discard = true }
                    }
                    .confirmationDialog("放弃导入的文字？", isPresented: $discard, titleVisibility: .visible) {
                        Button("放弃导入", role: .destructive) { dismiss() }
                        Button("继续核对", role: .cancel) {}
                    }
                }
            }
            .reportIssue($issue)
        }
        .interactiveDismissDisabled(!text.isEmpty)
    }
}
