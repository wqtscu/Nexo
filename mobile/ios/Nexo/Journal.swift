import SwiftUI

struct Journal: View {
    let pendingOnly: Bool
    @EnvironmentObject private var notebook: Notebook
    @Environment(\.calendar) private var calendar
    @State private var query = ""
    @State private var draft: RecordDraft?
    @State private var issue: String?
    @State private var path: [UUID] = []
    @State private var savedDestination: UUID?

    private var records: [FieldRecord] {
        notebook.entries.filter { (!pendingOnly || !$0.reviewed) && $0.matches(query) }
    }

    private var hasEntries: Bool {
        notebook.entries.contains { !pendingOnly || !$0.reviewed }
    }

    var body: some View {
        NavigationStack(path: $path) {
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
            .navigationTitle(pendingOnly ? "待跟进" : "现场记录")
            .toolbar {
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
            .sheet(item: $draft, onDismiss: openSavedRecord) { item in
                RecordEditor(initial: item) {
                    query = ""
                    // The updated record may be outside the pending filter.
                    if pendingOnly { savedDestination = item.id }
                }
            }
            .reportIssue($issue)
        }
    }

    private func openSavedRecord() {
        guard let id = savedDestination else { return }
        savedDestination = nil
        guard !notebook.unavailable, notebook.entries.contains(where: { $0.id == id }) else { return }
        path = [id]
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
            do { draft = try notebook.draftForPaste(strings.joined(separator: "\n")) }
            catch { issue = error.localizedDescription }
        }
        .buttonBorderShape(.capsule)
        .accessibilityLabel("粘贴桌面建议或文字")
        .accessibilityIdentifier("followup.paste")
    }

    private var emptyState: some View {
        ContentUnavailableView {
            Label(pendingOnly ? "暂无待跟进事项" : "刚刚观察到了什么？",
                  systemImage: pendingOnly ? "checkmark.circle" : "waveform.path")
        } description: {
            Text(pendingOnly ? "粘贴桌面建议，核对后追加到原记录。"
                             : "先记下变化，稍后再补充判断依据。")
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
        let days = Dictionary(grouping: matching) { calendar.startOfDay(for: $0.updatedAt) }
        return List {
            ForEach(days.keys.sorted(by: >), id: \.self) { day in
                Section {
                    ForEach(days[day] ?? []) { entry in row(entry) }
                } header: {
                    Text(day.formatted(.dateTime.year().month().day()))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Color(uiColor: .label).opacity(0.75))
                        .textCase(nil)
                }
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.interactively)
        .searchable(text: $query, placement: .navigationBarDrawer, prompt: "搜索项目、观察或依据")
        .overlay {
            if matching.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
    }

    private func row(_ entry: FieldRecord) -> some View {
        NavigationLink(value: entry.id) {
            EntryRow(entry: entry, pendingOnly: pendingOnly, query: query)
        }
        .listRowInsets(EdgeInsets(top: 15, leading: 20, bottom: 15, trailing: 16))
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
}

private struct EntryRow: View {
    let entry: FieldRecord
    let pendingOnly: Bool
    let query: String
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let preview = entry.preview(pendingOnly: pendingOnly, query: query)
        VStack(alignment: .leading, spacing: 6) {
            Text(entry.title).font(.headline).lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            if !preview.isEmpty {
                Text(preview).font(.subheadline).foregroundStyle(.secondary)
                    .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
            }
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                : AnyLayout(HStackLayout(spacing: 10))
            layout {
                if !pendingOnly {
                    Label(entry.status, systemImage: entry.reviewed ? "checkmark.circle" : "circle.dashed")
                        .foregroundStyle(entry.reviewed ? Color.secondary : Color.accentColor)
                        .layoutPriority(1)
                }
                if !entry.project.isEmpty {
                    Text(entry.project).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                }
                Text(entry.updatedAt, format: .dateTime.hour().minute()).monospacedDigit()
                    .layoutPriority(1)
            }.font(.caption).foregroundStyle(.secondary)
        }.padding(.trailing, 6).accessibilityElement(children: .combine)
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
