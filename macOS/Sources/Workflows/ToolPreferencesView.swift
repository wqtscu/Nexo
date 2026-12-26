import SwiftUI

struct ToolPreferencesView: View {
    @EnvironmentObject private var model: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    @State private var items: [[String: Any]] = []
    @State private var busy = true
    @State private var issue = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(L("对话与工具偏好")).font(.headline)
                Spacer()
                Button(L("完成")) { dismiss() }
            }
            Divider()
            if busy && items.isEmpty {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if items.isEmpty {
                Text(L("在聊天中说“以后使用这个工具时……”即可保存偏好。"))
                    .foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .top) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.object("ref").isEmpty ? item.string("title") : item.string("title") + "  v" + item.object("ref").string("version")).font(.subheadline.bold())
                                    Text(item.string("text")).textSelection(.enabled)
                                    Text(L(item.string("origin") == "repeated" ? "从多次设置中学得" : item.string("origin") == "correction" ? "依据反馈纠正" : "用户指定"))
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(L("忘记")) { Task { await forget(item) } }.disabled(busy)
                            }
                            Divider()
                        }
                    }
                }
            }
            if !issue.isEmpty { Text(issue).font(.caption).foregroundStyle(.orange) }
        }
        .padding(20).frame(minWidth: 440, minHeight: 310)
        .task { await reload() }
    }

    @MainActor private func reload() async {
        busy = true
        defer { busy = false }
        do {
            items = try await model.call("marketToolPreferences",["id":model.selectedID]).objects("items")
            issue = ""
        } catch { issue = error.localizedDescription }
    }

    @MainActor private func forget(_ item: [String: Any]) async {
        busy = true
        defer { busy = false }
        do {
            _ = try await model.call("marketForgetToolPreference", ["id":model.selectedID,"projectId":item.string("projectId"),"ref":item.object("ref"), "scope":item.string("scope"), "key":item.string("key"), "updatedAt":item["updatedAt"] ?? 0])
            await reload()
        } catch { issue = error.localizedDescription }
    }
}
