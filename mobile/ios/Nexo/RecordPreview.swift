import SwiftUI

struct RecordPreview: View {
    let id: UUID
    let pendingOnly: Bool
    @EnvironmentObject private var notebook: Notebook
    @Environment(ReplyDrafts.self) private var drafts
    @Environment(\.dismiss) private var dismiss
    @State private var editor: RecordDraft?
    @State private var sharing: ShareRequest?
    @State private var issue: String?
    @State private var asking: FieldRecord?
    @State private var reply: (stamp: Date, question: String)?
    @FocusState private var typing: Bool

    var body: some View {
        if notebook.unavailable {
            NotebookUnavailable()
        } else if let entry = notebook.entries.first(where: { $0.id == id }) {
            let field = drafts.values[id]?.field ?? entry.missingField ?? .next
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 24) {
                        evidence(entry)
                        prompt(entry, field: field)
                        relatedRecords(entry)
                    }
                    .frame(maxWidth: 620, alignment: .leading)
                    .padding(20).frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: entry.updatedAt) {
                    if let draft = drafts.values[id] {
                        if draft.text.isEmpty { drafts.values[id] = nil }
                        else if draft.field == .project && !entry.projectKey.isEmpty {
                            issue = "项目已经填写。草稿仍在，请点「＋」选择其他补充位置。"
                        }
                    }
                    proxy.scrollTo("question", anchor: .bottom)
                }
                .onChange(of: typing) {
                    if typing { proxy.scrollTo("question", anchor: .bottom) }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { composer(entry, field: field) }
            .navigationTitle(entry.projectKey.isEmpty ? "PalmProf" : entry.projectKey)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button { preview(entry, question: nil) } label: {
                        Label("分享预览", systemImage: "square.and.arrow.up")
                    }
                    Button { editor = RecordDraft(existing: entry) } label: {
                        Label("编辑", systemImage: "pencil")
                    }
                }
            }
            .sheet(item: $editor) { edit in
                RecordEditor(initial: edit) {
                    if edit.suggestion != nil { drafts.values[id] = nil }
                }
            }
            .sheet(item: $sharing) { SharePreviewSheet(request: $0) }
            .sheet(item: $asking) { original in
                QuestionSheet(entry: original) { reply = (original.updatedAt, $0) }
            }
            .reportIssue($issue)
        } else {
            ContentUnavailableView("记录不可用", systemImage: "doc.questionmark")
        }
    }

    private func evidence(_ entry: FieldRecord) -> some View {
        VStack(alignment: .trailing, spacing: 10) {
            HStack(spacing: 8) {
                Text(entry.updatedAt, format: .dateTime.month().day().hour().minute())
                Text(entry.status)
            }
            .font(.caption).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 14) {
                if entry.observation.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(entry.title) {
                    Text(entry.observation)
                } else {
                    Text(entry.title).font(.headline)
                    RecordSection("观察", text: entry.observation)
                }
                RecordSection("判断依据", text: entry.reason)
                RecordSection("下一步", text: entry.next)
            }
            .textSelection(.enabled)
            .padding(.horizontal, 17).padding(.vertical, 13)
            .background(Color(uiColor: .secondarySystemBackground),
                        in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .padding(.leading, 24)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    private func prompt(_ entry: FieldRecord, field: RecordField) -> some View {
        let question = field == .next && !entry.next.isEmpty ? "有了新结果，下一步还想验证什么？" : field.question
        let answer = reply?.stamp == entry.updatedAt ? reply?.question : nil
        return VStack(alignment: .leading, spacing: 9) {
            let speaker = HStack(spacing: 7) {
                ReaderMark(size: 28)
                Text("PalmProf").font(.subheadline.weight(.semibold))
                Text(answer == nil ? "本机提示" : "DeepSeek 追问").font(.caption).foregroundStyle(.secondary)
            }
            let ask = Button { asking = entry } label: {
                Label("深入追问", systemImage: "sparkles")
                    .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            }
            .accessibilityIdentifier("question.open")
            ViewThatFits(in: .horizontal) {
                HStack { speaker; Spacer(); ask }
                VStack(alignment: .leading, spacing: 0) { speaker; ask }
            }
            Text(verbatim: answer ?? question).lineSpacing(4).textSelection(.enabled)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 18) { actions(entry) }
                VStack(alignment: .leading, spacing: 0) { actions(entry) }
            }
            .font(.subheadline.weight(.medium))
        }
        .id("question")
    }

    @ViewBuilder private func actions(_ entry: FieldRecord) -> some View {
        Button { preview(entry, question: entry.defaultQuestion) } label: {
            Label("请桌面核查", systemImage: "desktopcomputer").frame(minHeight: 44)
        }
        .accessibilityIdentifier("handoff.ask")
        Button {
            do {
                try notebook.toggleReview(entry)
                if pendingOnly && !entry.reviewed { dismiss() }
            } catch { issue = error.localizedDescription }
        } label: {
            Label(entry.reviewed ? "移回待跟进" : "标记已复核",
                  systemImage: entry.reviewed ? "arrow.uturn.backward" : "checkmark.circle")
                .frame(minHeight: 44)
        }
        .foregroundStyle(.secondary)
    }

    @ViewBuilder private func relatedRecords(_ entry: FieldRecord) -> some View {
        let related = entry.related(in: notebook.entries)
        if !related.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("同项目记录").font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                    .accessibilityAddTraits(.isHeader)
                ForEach(related) { other in
                    NavigationLink(value: other.id) {
                        HStack(spacing: 12) {
                            Text(other.title).multilineTextAlignment(.leading).lineLimit(2)
                            Spacer()
                            Text(other.updatedAt, style: .date).font(.caption).foregroundStyle(.secondary)
                            Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
        }
    }

    private func composer(_ entry: FieldRecord, field: RecordField) -> some View {
        let input = Binding(
            get: { drafts.values[id]?.text ?? "" },
            set: { drafts.values[id] = .init(text: $0, field: field) }
        )
        return Composer(text: input, placeholder: "补充" + field.rawValue) {
            do {
                if DesktopSuggestion.resemblesReply(input.wrappedValue) {
                    let suggestion = try notebook.desktopReply(input.wrappedValue)
                    guard suggestion.id == id else {
                        issue = "这条建议属于另一条记录。请打开原记录或在首页粘贴。"
                        return
                    }
                    editor = suggestion
                    return
                }
                let draft = try entry.appending(input.wrappedValue, to: field)
                try notebook.save(draft)
                drafts.values[id] = nil
                typing = false
            } catch { issue = error.localizedDescription }
        } options: {
            Section("补充到") {
                ForEach([RecordField.observation, .reason, .next, .project], id: \.self) { option in
                    if option != .project || entry.projectKey.isEmpty {
                        Button {
                            drafts.values[id] = .init(text: input.wrappedValue, field: option)
                        } label: {
                            if field == option { Label(option.rawValue, systemImage: "checkmark") }
                            else { Text(option.rawValue) }
                        }
                    }
                }
            }
            Button { editor = RecordDraft(existing: entry) } label: { Label("编辑记录", systemImage: "pencil") }
        }
        .focused($typing)
    }

    private func preview(_ entry: FieldRecord, question: DesktopQuestion?) {
        do {
            try entry.validateTextSize()
            sharing = ShareRequest(entry: entry, question: question)
        } catch { issue = error.localizedDescription }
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
    @State private var legacy = false

    init(request: ShareRequest) {
        entry = request.entry
        _question = State(initialValue: request.question)
    }

    var body: some View {
        let text = question?.request(for: entry, legacy: legacy) ?? entry.export(legacy: legacy)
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
                                    : "问题会另起一行，放在记录之后。粘贴到桌面新对话并附上数据。收到回复后，选「复制到手机」，在手机首页点「＋」后选择「粘贴桌面回复」。")
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(16).background(Color.ink.opacity(0.07), in: RoundedRectangle(cornerRadius: 16))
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
                        Toggle("兼容旧版桌面", isOn: $legacy)
                            .onChange(of: legacy) { copied = false }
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
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }.accessibilityIdentifier("handoff.close")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(showText ? "预览" : "原文") { showText.toggle() }
                        .accessibilityLabel(showText ? "查看记录预览" : "查看完整分享文本")
                        .accessibilityIdentifier("handoff.format")
                }
            }
        }
    }
}
