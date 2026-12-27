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
                    VStack(alignment: .leading, spacing: 8) {
                        Label(entry.status, systemImage: entry.reviewed ? "checkmark.circle.fill" : "circle.dashed")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(entry.reviewed ? Color.secondary : Color.accentColor)
                        Text(entry.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
                        if !entry.project.isEmpty { Text(entry.project).foregroundStyle(.secondary) }
                        Text("更新于 \(entry.updatedAt.formatted(date: .abbreviated, time: .shortened))")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Divider()
                    if pendingOnly { nextStep(entry) }
                    RecordSection("观察", text: entry.observation)
                    RecordSection("判断依据", text: entry.reason)
                    if !pendingOnly { nextStep(entry) }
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
    private func nextStep(_ entry: FieldRecord) -> some View {
        if !entry.next.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            RecordSection("下一步", text: entry.next)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(18)
                .background(Color(uiColor: .secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
    }
}

struct RecordSection: View {
    let title: String
    let text: String

    init(_ title: String, text: String) {
        self.title = title
        self.text = text
    }

    var body: some View {
        if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                Text(text).lineSpacing(4)
            }
        }
    }
}

private struct SharePreviewSheet: View {
    let entry: FieldRecord
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var copied = false
    @State private var showText = false

    var body: some View {
        let text = entry.plainText
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if text.utf16.count > FieldRecord.desktopTextLimit {
                        Label("超过桌面交接上限（6000 个 UTF-16 单元）。复制和分享会保留全文，请精简后再交接。", systemImage: "exclamationmark.triangle")
                            .font(.subheadline).foregroundStyle(.secondary)
                            .accessibilityIdentifier("handoff.limit")
                    }
                    if showText {
                        Text(verbatim: text)
                            .font(.callout).lineSpacing(5).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(entry.title).font(.title2.bold()).accessibilityAddTraits(.isHeader)
                            if !entry.project.isEmpty { Text(entry.project).foregroundStyle(.secondary) }
                            Text(entry.status).font(.subheadline).foregroundStyle(.secondary)
                        }
                        Divider()
                        RecordSection("观察", text: entry.observation)
                        RecordSection("判断依据", text: entry.reason)
                        RecordSection("下一步", text: entry.next)
                        Text("分享内容含记录编号和更新时间，供桌面建议匹配原记录。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: 620, alignment: .leading).padding(24)
                .frame(maxWidth: .infinity)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                HStack(spacing: 12) {
                    Button {
                        UIPasteboard.general.string = text
                        copied = true
                    } label: {
                        Label(copied ? "已复制" : "复制记录", systemImage: copied ? "checkmark" : "doc.on.doc")
                            .foregroundStyle(scheme == .dark ? Color.black : Color.white)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("handoff.copy")
                    ShareLink(item: text) {
                        Label("分享这条记录", systemImage: "square.and.arrow.up")
                            .labelStyle(.iconOnly).frame(minWidth: 24)
                    }
                    .buttonStyle(.bordered)
                }
                .buttonBorderShape(.capsule).controlSize(.large)
                .frame(maxWidth: 620).padding(.horizontal, 24).padding(.vertical, 12)
                .frame(maxWidth: .infinity)
                .background(.bar)
            }
            .navigationTitle("分享预览")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(showText ? "预览" : "原文") { showText.toggle() }
                        .accessibilityLabel(showText ? "查看记录预览" : "查看完整分享文本")
                        .accessibilityIdentifier("handoff.format")
                }
            }
        }
    }
}
