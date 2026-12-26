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
    @State private var copied = false

    var body: some View {
        let text = entry.plainText
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if text.utf16.count > FieldRecord.desktopTextLimit {
                        Label("超过桌面交接上限（6000 个 UTF-16 单元）。复制和分享会保留全文，请精简后再交接。", systemImage: "exclamationmark.triangle")
                            .font(.subheadline).foregroundStyle(.secondary)
                            .accessibilityIdentifier("handoff.limit")
                    }
                    Text(verbatim: text)
                        .lineSpacing(5).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        UIPasteboard.general.string = text
                        copied = true
                    } label: {
                        Label(copied ? "已复制" : "复制到剪贴板", systemImage: copied ? "checkmark" : "doc.on.doc")
                    }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
                        .accessibilityIdentifier("handoff.copy")
                    ShareLink(item: text) {
                        Label("分享这条记录", systemImage: "square.and.arrow.up")
                    }
                    Text("把全文粘贴到桌面 Nexo。收到建议后，回到「跟进」粘贴并确认。")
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
