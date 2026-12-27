import SwiftUI

struct RecordPreview: View {
    let id: UUID
    let pendingOnly: Bool
    @EnvironmentObject private var notebook: Notebook
    @Environment(\.dismiss) private var dismiss
    @State private var editor: RecordDraft?
    @State private var sharing: ShareRequest?
    @State private var issue: String?

    var body: some View {
        if let entry = notebook.entries.first(where: { $0.id == id }) {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(entry.status, systemImage: entry.reviewed ? "checkmark.circle.fill" : "circle.dashed")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(entry.reviewed ? Color.secondary : Color.lagoon)
                        Text(entry.title).font(.title.bold()).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
                        if !entry.project.isEmpty { Text(entry.project).foregroundStyle(.secondary) }
                        Text("更新于 \(entry.updatedAt.formatted(date: .abbreviated, time: .shortened))")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Divider()
                    if pendingOnly { nextStep(entry) }
                    RecordSection("观察", text: entry.observation)
                    RecordSection("判断依据", text: entry.reason)
                    if !pendingOnly { nextStep(entry) }
                    if let missing = entry.missingField {
                        Button {
                            editor = RecordDraft(existing: entry, focusField: missing)
                        } label: {
                            VStack(alignment: .leading, spacing: 9) {
                                Label("补充\(missing.rawValue)", systemImage: "pencil.line")
                                    .font(.subheadline.bold()).foregroundStyle(Color.lagoon)
                                Text(missing.question).font(.callout).foregroundStyle(Color.ink)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(16)
                            .background(Color.lagoon.opacity(0.07), in: RoundedRectangle(cornerRadius: 16))
                        }
                        .buttonStyle(.plain).accessibilityIdentifier("field.complete")
                    }
                }
                .textSelection(.enabled).frame(maxWidth: 620, alignment: .leading)
                .padding(24).frame(maxWidth: .infinity)
            }
            .background(Color.paper.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) { reviewBar(entry) }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        preview(entry, question: nil)
                    } label: { Label("分享预览", systemImage: "square.and.arrow.up") }
                    Button("编辑") { editor = RecordDraft(existing: entry) }
                }
            }
            .sheet(item: $editor) { RecordEditor(initial: $0) }
            .sheet(item: $sharing) { SharePreviewSheet(request: $0) }
            .reportIssue($issue)
        } else {
            ContentUnavailableView("记录不可用", systemImage: "doc.questionmark")
        }
    }

    private func preview(_ entry: FieldRecord, question: DesktopQuestion?) {
        do {
            try entry.validateTextSize()
            sharing = ShareRequest(entry: entry, question: question)
        } catch { issue = error.localizedDescription }
    }

    @Environment(\.dynamicTypeSize) private var size

    private func reviewBar(_ entry: FieldRecord) -> some View {
        let layout = size > .large
            ? AnyLayout(VStackLayout(spacing: 4))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Button {
                do {
                    try notebook.toggleReview(entry)
                    if pendingOnly && !entry.reviewed { dismiss() }
                } catch { issue = error.localizedDescription }
            } label: {
                Text(entry.reviewed ? "移回待跟进" : "标记已复核")
                    .font(.subheadline.weight(.medium)).frame(minHeight: 44).padding(.horizontal, 6)
            }
            Button {
                preview(entry, question: entry.defaultQuestion)
            } label: {
                Label("请桌面核查", systemImage: "desktopcomputer")
            }
            .buttonStyle(FieldAction()).accessibilityIdentifier("handoff.ask")
        }
        .frame(maxWidth: 620).padding(.horizontal, 20).padding(.vertical, 8)
        .frame(maxWidth: .infinity).background(.bar)
    }

    @ViewBuilder
    private func nextStep(_ entry: FieldRecord) -> some View {
        if !entry.next.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            RecordSection("下一步", text: entry.next)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(18)
                .background(Color.lagoon.opacity(0.07),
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

private struct ShareRequest: Identifiable {
    let entry: FieldRecord
    let question: DesktopQuestion?
    var id: UUID { entry.id }
}

private struct SharePreviewSheet: View {
    let entry: FieldRecord
    @State private var question: DesktopQuestion?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var copied = false
    @State private var showText = false

    init(request: ShareRequest) {
        entry = request.entry
        _question = State(initialValue: request.question)
    }

    var body: some View {
        let text = question?.request(for: entry) ?? entry.plainText
        let blocked = question != nil && text.utf16.count > FieldRecord.desktopTextLimit
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if blocked {
                        Label("记录和问题合计超过桌面上限（6000 个 UTF-16 单元）。请精简内容后再核查，或选择「仅记录」复制全文。", systemImage: "exclamationmark.triangle")
                            .font(.subheadline).accessibilityIdentifier("handoff.limit")
                    } else if text.utf16.count > FieldRecord.desktopTextLimit {
                        Label("超过桌面交接上限（6000 个 UTF-16 单元）。复制和分享会保留全文，请精简后再交接。", systemImage: "exclamationmark.triangle")
                            .font(.subheadline).foregroundStyle(.secondary)
                            .accessibilityIdentifier("handoff.limit")
                    }
                    if showText {
                        Text(verbatim: text)
                            .font(.callout).lineSpacing(5).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        Picker("交接内容", selection: $question) {
                            Text("仅记录").tag(DesktopQuestion?.none)
                            ForEach(DesktopQuestion.allCases, id: \.self) { item in
                                Text(item.rawValue).tag(Optional(item))
                            }
                        }
                        .pickerStyle(.menu)
                        .accessibilityIdentifier("handoff.question")
                        .onChange(of: question) { copied = false }
                        if let question {
                            VStack(alignment: .leading, spacing: 12) {
                                Text(question.prompt).lineSpacing(3)
                                Text(question == .history
                                    ? "请先在桌面选好项目，再粘贴发送。手机的项目名不会切换桌面项目。"
                                    : "问题会另起一行，放在记录之后。粘贴到桌面新对话并附上数据。收到回复后，选「复制到手机」，回到「跟进」粘贴。")
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(16).background(Color.lagoon.opacity(0.07), in: RoundedRectangle(cornerRadius: 16))
                        }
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
            .background(Color.paper.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                HStack(spacing: 12) {
                    Button {
                        UIPasteboard.general.string = text
                        copied = true
                    } label: {
                        Label(copied ? "已复制" : question == nil ? "复制记录" : "复制记录和问题",
                              systemImage: copied ? "checkmark" : "doc.on.doc")
                            .foregroundStyle(scheme == .dark ? Color.black : Color.white)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("handoff.copy")
                    ShareLink(item: text) {
                        Label(question == nil ? "分享这条记录" : "分享记录和问题", systemImage: "square.and.arrow.up")
                            .labelStyle(.iconOnly).frame(minWidth: 24)
                    }
                    .buttonStyle(.bordered)
                }
                .disabled(blocked)
                .buttonBorderShape(.capsule).controlSize(.large)
                .frame(maxWidth: 620).padding(.horizontal, 24).padding(.vertical, 12)
                .frame(maxWidth: .infinity)
                .background(.bar)
            }
            .navigationTitle(question == nil ? "分享预览" : "请桌面核查")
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
