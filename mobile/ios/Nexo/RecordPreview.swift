import SwiftUI

struct RecordPreview: View {
    let id: UUID
    let pendingOnly: Bool
    @EnvironmentObject private var notebook: Notebook
    @Environment(\.dismiss) private var dismiss
    @State private var editor: RecordDraft?
    @State private var sharing: FieldRecord?
    @State private var issue: String?

    var body: some View {
        if let entry = notebook.entries.first(where: { $0.id == id }) {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 9) {
                        Text(entry.title).font(.title.bold())
                        if !entry.project.isEmpty { Text(entry.project).foregroundStyle(.secondary) }
                        Label(entry.status, systemImage: entry.reviewed ? "checkmark.circle.fill" : "circle.dashed")
                            .font(.subheadline.weight(.medium)).foregroundStyle(.tint)
                    }
                    section("观察", text: entry.observation)
                    section("判断依据", text: entry.reason)
                    section("下一步", text: entry.next)
                    Divider()
                    Text("更新于 \(entry.updatedAt.formatted(date: .abbreviated, time: .shortened))")
                        .font(.footnote).foregroundStyle(.secondary)
                    Button {
                        do {
                            try notebook.toggleReview(entry)
                            if pendingOnly && !entry.reviewed { dismiss() }
                        } catch { issue = error.localizedDescription }
                    } label: {
                        Label(entry.reviewed ? "移回待跟进" : "标记已复核",
                              systemImage: entry.reviewed ? "arrow.uturn.backward" : "checkmark")
                    }
                    .buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large)
                }
                .textSelection(.enabled).frame(maxWidth: 620, alignment: .leading)
                .padding(24).frame(maxWidth: .infinity)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        do {
                            try entry.validateTextSize()
                            sharing = entry
                        } catch { issue = error.localizedDescription }
                    } label: { Label("分享预览", systemImage: "square.and.arrow.up") }
                    Button("编辑") { editor = RecordDraft(existing: entry) }
                }
            }
            .sheet(item: $editor) { RecordEditor(initial: $0) }
            .sheet(item: $sharing) { SharePreviewSheet(entry: $0) }
            .reportIssue($issue)
        } else {
            ContentUnavailableView("记录不可用", systemImage: "doc.questionmark")
        }
    }

    @ViewBuilder
    private func section(_ title: String, text: String) -> some View {
        if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                Text(text).lineSpacing(4)
            }
        }
    }
}

private struct SharePreviewSheet: View {
    let entry: FieldRecord
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Text(verbatim: entry.plainText)
                        .lineSpacing(5).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    ShareLink(item: entry.plainText) {
                        Label("分享这条记录", systemImage: "square.and.arrow.up")
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
                    Text("可在系统分享菜单中复制文字，再粘贴到桌面的 Nexo 对话。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                .frame(maxWidth: 620, alignment: .leading).padding(24)
                .frame(maxWidth: .infinity)
            }
            .navigationTitle("纯文本预览")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
            }
        }
    }
}
