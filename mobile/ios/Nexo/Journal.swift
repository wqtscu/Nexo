import SwiftUI

struct Journal: View {
    let pendingOnly: Bool
    @EnvironmentObject private var notebook: Notebook
    @State private var query = ""
    @State private var draft: RecordDraft?
    @State private var issue: String?
    @State private var path = NavigationPath()

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if notebook.unavailable {
                    NotebookUnavailable()
                } else {
                    LibraryRecords(entries: notebook.entries, pendingOnly: pendingOnly, query: $query)
                }
            }
            .navigationTitle(pendingOnly ? "待跟进" : "全部记录")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { LibraryCloseButton() }
                if !notebook.unavailable && !pendingOnly {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { draft = RecordDraft() } label: {
                            Label("新建记录", systemImage: "square.and.pencil")
                        }
                        .accessibilityIdentifier("field.create")
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                if pendingOnly && !notebook.unavailable {
                    HStack(spacing: 12) {
                        Label("桌面回复", systemImage: "desktopcomputer")
                            .font(.subheadline.weight(.medium))
                        Spacer(minLength: 0)
                        paste
                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 10)
                    .background(.bar)
                }
            }
            .libraryDestinations()
            .reportIssue($issue)
        }
        // A reply can belong to an already reviewed entry, outside this list.
        .sheet(item: $draft) { item in
            RecordEditor(initial: item) {
                query = ""
                path.append(item.id)
            }
        }
    }

    private var paste: some View {
        PasteButton(payloadType: String.self) { strings in
            do { draft = try notebook.desktopReply(strings.joined(separator: "\n")) }
            catch { issue = error.localizedDescription }
        }
        .buttonBorderShape(.capsule)
        .accessibilityLabel("粘贴桌面回复")
        .accessibilityHint("先核对内容，再追加到原记录的下一步")
        .accessibilityIdentifier("followup.paste")
    }
}

struct LibraryCloseButton: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Button { dismiss() } label: { Label("关闭", systemImage: "xmark") }
            .accessibilityIdentifier("library.close")
    }
}

// Only a direct selection from a pending list should pop after review.
// A related record opened from a detail page can have any review status.
private struct LibrarySelection: Hashable {
    let id: UUID
    let pendingOnly: Bool
}

extension View {
    func libraryDestinations() -> some View {
        navigationDestination(for: LibrarySelection.self) { item in
            RecordPreview(id: item.id, pendingOnly: item.pendingOnly)
        }
        .navigationDestination(for: UUID.self) { id in
            RecordPreview(id: id, pendingOnly: false)
        }
    }
}

struct LibraryRecords: View {
    let entries: [FieldRecord]
    let pendingOnly: Bool
    @Binding var query: String
    var inProject = false
    @EnvironmentObject private var notebook: Notebook
    @Environment(\.calendar) private var calendar
    @State private var issue: String?

    var body: some View {
        let matching = entries.filter { (!pendingOnly || !$0.reviewed) && $0.matches(query) }
        let days = Dictionary(grouping: matching) { calendar.startOfDay(for: $0.updatedAt) }
        List {
            ForEach(days.keys.sorted(by: >), id: \.self) { day in
                Section {
                    ForEach(days[day] ?? []) { entry in row(entry) }
                } header: {
                    Text(dayTitle(day))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.secondary)
                        .textCase(nil)
                }
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.interactively)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                    prompt: inProject ? "在项目中搜索" : "搜索记录或项目")
        .overlay {
            if matching.isEmpty {
                if !query.isEmpty {
                    ContentUnavailableView.search(text: query)
                } else if pendingOnly {
                    ContentUnavailableView("暂无待跟进事项", systemImage: "checkmark.circle",
                        description: Text(inProject ? "关闭筛选可查看已复核的记录。" : "已复核的记录也可以粘贴桌面回复。"))
                } else {
                    ContentUnavailableView("暂无记录", systemImage: "text.bubble",
                        description: Text("点右上角，记下一个观察或问题。"))
                }
            }
        }
        .reportIssue($issue)
    }

    private func dayTitle(_ day: Date) -> String {
        if calendar.isDateInToday(day) { return "今天" }
        if calendar.isDateInYesterday(day) { return "昨天" }
        return day.formatted(.dateTime.year().month().day())
    }

    private func row(_ entry: FieldRecord) -> some View {
        NavigationLink(value: LibrarySelection(id: entry.id, pendingOnly: pendingOnly)) {
            EntryRow(entry: entry, pendingOnly: pendingOnly, query: query, showProject: !inProject)
        }
        .listRowInsets(EdgeInsets(top: 14, leading: 20, bottom: 14, trailing: 16))
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button {
                do { try notebook.toggleReview(entry) }
                catch { issue = error.localizedDescription }
            } label: {
                Label(entry.reviewed ? "移回待跟进" : "标记已复核",
                      systemImage: entry.reviewed ? "arrow.uturn.backward" : "checkmark")
            }
            .tint(.blue)
        }
    }
}

struct NotebookUnavailable: View {
    @EnvironmentObject private var notebook: Notebook
    var body: some View {
        ContentUnavailableView {
            Label("暂时无法打开记录", systemImage: "lock.doc")
        } description: {
            Text("原文件已保留。请解锁设备后重新读取。")
        } actions: {
            Button("重新读取") { notebook.reload() }
        }
    }
}

struct EntryRow: View {
    let entry: FieldRecord
    let pendingOnly: Bool
    let query: String
    var showProject = true
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let preview = entry.preview(pendingOnly: pendingOnly, query: query)
        VStack(alignment: .leading, spacing: 6) {
            Text(entry.title).font(.headline).foregroundStyle(.primary)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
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
                        .layoutPriority(1)
                }
                if showProject && !entry.projectKey.isEmpty {
                    Text(entry.projectKey).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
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
