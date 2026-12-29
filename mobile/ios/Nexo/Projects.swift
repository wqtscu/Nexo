import SwiftUI

struct Projects: View {
    @EnvironmentObject private var notebook: Notebook
    @State private var query = ""
    @State private var draft: RecordDraft?
    @State private var path = NavigationPath()

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if notebook.unavailable {
                    NotebookUnavailable()
                } else if notebook.entries.isEmpty {
                    ContentUnavailableView {
                        Label("把实验和讨论放在一起", systemImage: "folder")
                    } description: {
                        Text("填写相同的项目或批次，就能在这里查看相关记录和待跟进的问题。")
                    } actions: {
                        Button("新建记录") { draft = RecordDraft() }
                            .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    }
                } else {
                    projectList
                }
            }
            .navigationTitle("项目")
            .background(Color.paper.ignoresSafeArea())
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { GuideButton() }
            }
            .navigationDestination(for: String.self) { name in
                ProjectRecords(name: name) { draft = RecordDraft(continuing: name) }
            }
            .navigationDestination(for: UUID.self) { id in
                RecordPreview(id: id, pendingOnly: false)
            }
        }
        .sheet(item: $draft) { item in
            RecordEditor(initial: item) {
                // The writer can change the prefilled project. Back should open
                // the project that actually contains the saved record.
                guard let saved = notebook.entries.first(where: { $0.id == item.id }) else { return }
                query = ""
                var destination = NavigationPath()
                destination.append(saved.projectKey)
                destination.append(saved.id)
                path = destination
            }
        }
    }

    private var projectList: some View {
        let filter = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let groups = FieldProject.groups(in: notebook.entries).filter {
            filter.isEmpty || $0.title.localizedStandardContains(filter)
        }
        return List {
            ForEach(groups) { project in
                NavigationLink(value: project.id) {
                    HStack(alignment: .top, spacing: 16) {
                        Image(systemName: project.id.isEmpty ? "tray" : "folder")
                            .font(.title3).foregroundStyle(Color.lagoon).padding(.top, 3)
                        VStack(alignment: .leading, spacing: 7) {
                            Text(project.title).font(.headline).foregroundStyle(Color.ink)
                            Text("\(project.entries.count) 条记录 · \(project.pendingCount) 条待跟进")
                                .font(.subheadline).foregroundStyle(Color.lagoon)
                            if let latest = project.entries.first {
                                Text("最近 · \(latest.title)").font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                    }
                    .padding(.vertical, 9).accessibilityElement(children: .combine)
                }
                .listRowBackground(Color.clear)
            }
        }
        .listStyle(.plain).scrollContentBackground(.hidden)
        .searchable(text: $query, placement: .navigationBarDrawer, prompt: "搜索项目或批次")
        .overlay { if groups.isEmpty { ContentUnavailableView.search(text: query) } }
    }
}

private struct ProjectRecords: View {
    let name: String
    let create: () -> Void
    @EnvironmentObject private var notebook: Notebook
    @State private var pendingOnly = false

    var body: some View {
        let entries = notebook.entries.filter { $0.projectKey == name }
        let visible = entries.filter { !pendingOnly || !$0.reviewed }
        Group {
            if notebook.unavailable {
                NotebookUnavailable()
            } else {
                List {
                    VStack(alignment: .leading, spacing: 15) {
                        Text(name.isEmpty ? "未归档" : name)
                            .font(.title.bold()).foregroundStyle(Color.ink)
                            .accessibilityAddTraits(.isHeader)
                        if name.isEmpty {
                            Text("编辑记录并补上项目或批次，即可归档。")
                                .font(.callout).foregroundStyle(.secondary)
                        }
                        Button(action: create) {
                            Label(name.isEmpty ? "新建记录" : "继续记录此项目", systemImage: "square.and.pencil")
                        }
                        .buttonStyle(FieldAction()).accessibilityIdentifier("project.create")
                        Toggle("只看待跟进", isOn: $pendingOnly)
                            .accessibilityIdentifier("project.pending")
                    }
                    .padding(.vertical, 12).listRowBackground(Color.clear)
                    if visible.isEmpty {
                        Text(pendingOnly ? "暂无待跟进事项" : "此处已没有记录")
                            .foregroundStyle(.secondary).listRowBackground(Color.clear)
                    }
                    ForEach(visible) { entry in
                        NavigationLink {
                            RecordPreview(id: entry.id, pendingOnly: pendingOnly)
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(entry.updatedAt, format: .dateTime.year().month().day())
                                    .font(.caption).foregroundStyle(.secondary)
                                EntryRow(entry: entry, pendingOnly: pendingOnly, query: "")
                            }
                            .padding(.vertical, 9)
                        }
                        .listRowBackground(Color.clear)
                    }
                }
                .listStyle(.plain).scrollContentBackground(.hidden)
            }
        }
        .navigationTitle("项目记录").navigationBarTitleDisplayMode(.inline)
        .background(Color.paper.ignoresSafeArea())
    }
}
