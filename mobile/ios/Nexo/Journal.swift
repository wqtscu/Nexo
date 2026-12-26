import SwiftUI

struct Journal: View {
    let pendingOnly: Bool
    @EnvironmentObject private var notebook: Notebook
    @State private var query = ""
    @State private var draft: RecordDraft?
    @State private var issue: String?

    private var records: [FieldRecord] {
        notebook.entries.filter { (!pendingOnly || !$0.reviewed) && $0.matches(query) }
    }

    private var hasEntries: Bool {
        notebook.entries.contains { !pendingOnly || !$0.reviewed }
    }

    var body: some View {
        NavigationStack {
            Group {
                if notebook.unavailable {
                    ContentUnavailableView {
                        Label("暂时无法打开记录", systemImage: "lock.doc")
                    } description: {
                        Text("原文件已保留。请解锁设备后重新读取。")
                    } actions: {
                        Button("重新读取") { notebook.reload() }
                    }
                } else if !hasEntries && query.isEmpty {
                    emptyState
                } else {
                    recordList
                }
            }
            .navigationTitle(pendingOnly ? "跟进" : "现场")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Text("Nexo").font(.headline).tracking(-0.5).foregroundStyle(.primary)
                }
                if !notebook.unavailable && (hasEntries || !query.isEmpty) {
                    ToolbarItem(placement: .topBarTrailing) {
                        if pendingOnly {
                            paste
                        } else {
                            newEntry
                        }
                    }
                }
            }
            .navigationDestination(for: UUID.self) { id in
                RecordPreview(id: id, pendingOnly: pendingOnly)
            }
            .sheet(item: $draft) { item in
                RecordEditor(initial: item) { query = "" }
            }
            .reportIssue($issue)
        }
    }

    private var newEntry: some View {
        Button {
            draft = RecordDraft()
        } label: {
            Label("新建记录", systemImage: "square.and.pencil")
        }.accessibilityIdentifier("field.create")
    }

    private var paste: some View {
        PasteButton(payloadType: String.self) { strings in
            let text = strings.joined(separator: "\n")
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                issue = "剪贴板中没有可用文字。"
                return
            }
            draft = RecordDraft(pastedText: text)
        }
        .buttonBorderShape(.capsule)
        .accessibilityLabel("粘贴为待跟进草稿")
        .accessibilityIdentifier("followup.paste")
    }

    private var emptyState: some View {
        ContentUnavailableView {
            VStack(spacing: 16) {
                Image("Nexo").resizable().scaledToFit().frame(width: 76, height: 76).accessibilityHidden(true)
                Text(pendingOnly ? "暂无待跟进事项" : "记下现场的变化")
                    .font(.title2.weight(.semibold))
            }
        } description: {
            Text(pendingOnly ? "复制桌面对话中的文字，在这里粘贴并确认。"
                             : "记录观察、判断依据和下一步。")
        } actions: {
            if pendingOnly {
                paste.controlSize(.large)
            } else {
                newEntry.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
            }
        }
    }

    private var recordList: some View {
        let matching = records
        return List(matching) { entry in
            NavigationLink(value: entry.id) {
                EntryRow(entry: entry, pendingOnly: pendingOnly)
            }
            .listRowInsets(EdgeInsets(top: 16, leading: 20, bottom: 16, trailing: 16))
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button {
                    do { try notebook.toggleReview(entry) }
                    catch { issue = error.localizedDescription }
                } label: {
                    Label(entry.reviewed ? "移回跟进" : "标记已复核",
                          systemImage: entry.reviewed ? "arrow.uturn.backward" : "checkmark")
                }.tint(.accentColor)
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.interactively)
        .searchable(text: $query, placement: .navigationBarDrawer, prompt: "搜索标题、项目或记录内容")
        .overlay {
            if matching.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
    }
}

private struct EntryRow: View {
    let entry: FieldRecord
    let pendingOnly: Bool

    private var excerpt: String {
        let options = pendingOnly ? [entry.next, entry.observation, entry.reason]
                                  : [entry.observation, entry.reason, entry.next]
        return options.first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? ""
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(entry.title).font(.headline).lineLimit(2)
            if !excerpt.isEmpty && excerpt != entry.title {
                Text(excerpt).foregroundStyle(.secondary).lineLimit(2)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { metadata }
                VStack(alignment: .leading, spacing: 5) { metadata }
            }.font(.caption).foregroundStyle(.secondary)
        }.padding(.trailing, 6).accessibilityElement(children: .combine)
    }

    @ViewBuilder private var metadata: some View {
        if !pendingOnly {
            Label(entry.status, systemImage: entry.reviewed ? "checkmark.circle" : "circle.dashed")
                .foregroundStyle(entry.reviewed ? Color.secondary : Color.accentColor)
        }
        if !entry.project.isEmpty { Text(entry.project).lineLimit(1) }
        Text(entry.updatedAt, format: .dateTime.year().month().day().hour().minute())
    }
}

extension View {
    func reportIssue(_ message: Binding<String?>) -> some View {
        alert("未完成", isPresented: Binding(
            get: { message.wrappedValue != nil },
            set: { if !$0 { message.wrappedValue = nil } }
        )) {
            Button("好", role: .cancel) {}
        } message: {
            Text(message.wrappedValue ?? "")
        }
    }
}
