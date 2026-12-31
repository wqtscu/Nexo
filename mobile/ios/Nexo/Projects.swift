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
                        Label("暂无项目", systemImage: "folder")
                    } description: {
                        Text("在记录里填入相同的项目或批次，相关观察和问题就会放在一起。")
                    }
                } else {
                    projectList
                }
            }
            .navigationTitle("项目")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { LibraryCloseButton() }
                ToolbarItem(placement: .topBarTrailing) {
                    if !notebook.unavailable {
                        Button { draft = RecordDraft() } label: {
                            Label("新建记录", systemImage: "square.and.pencil")
                        }
                        .accessibilityIdentifier("field.create")
                    }
                }
            }
            .navigationDestination(for: String.self) { name in
                ProjectRecords(name: name) { draft = RecordDraft(continuing: name) }
            }
            .libraryDestinations()
        }
        .sheet(item: $draft) { item in
            RecordEditor(initial: item) { path.append(item.id) }
        }
    }

    private var projectList: some View {
        let filter = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let groups = FieldProject.groups(in: notebook.entries).filter {
            filter.isEmpty || $0.title.localizedStandardContains(filter)
        }
        return List(groups) { project in
            NavigationLink(value: project.id) {
                HStack(alignment: .top, spacing: 16) {
                    Image(systemName: project.id.isEmpty ? "tray" : "folder")
                        .font(.title3).frame(width: 26).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 6) {
                        Text(project.title).font(.headline)
                        if project.id.isEmpty {
                            Text("补上项目或批次即可归档。").font(.subheadline).foregroundStyle(.secondary)
                        } else if let latest = project.entries.first {
                            Text(latest.title).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                        }
                        Text("\(project.entries.count) 条记录 · \(project.pendingCount) 条待跟进")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 9).accessibilityElement(children: .combine)
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.interactively)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                    prompt: "搜索项目或批次")
        .overlay { if groups.isEmpty { ContentUnavailableView.search(text: query) } }
    }
}

private struct ProjectRecords: View {
    let name: String
    let create: () -> Void
    @EnvironmentObject private var notebook: Notebook
    @State private var query = ""
    @State private var pendingOnly = false

    var body: some View {
        Group {
            if notebook.unavailable {
                NotebookUnavailable()
            } else {
                LibraryRecords(entries: notebook.entries.filter { $0.projectKey == name },
                               pendingOnly: pendingOnly, query: $query, inProject: true)
            }
        }
        .navigationTitle(name.isEmpty ? "未归档" : name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if !notebook.unavailable {
                    Toggle(isOn: $pendingOnly) {
                        Label("只看待跟进", systemImage: pendingOnly
                            ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease")
                    }
                    .toggleStyle(.button)
                    .labelStyle(.iconOnly)
                    .accessibilityIdentifier("project.pending")
                    Button(action: create) {
                        Label(name.isEmpty ? "新建记录" : "继续记录此项目", systemImage: "square.and.pencil")
                    }
                    .accessibilityIdentifier("project.create")
                }
            }
        }
    }
}
