import SwiftUI

struct ResearchTeamRunView: View {
    @EnvironmentObject private var m: WorkspaceModel
    let run: [String: Any]
    @State private var expanded: Bool
    init(run: [String: Any], initiallyExpanded: Bool = false) {
        self.run = run
        _expanded = State(initialValue: initiallyExpanded)
    }
    private var nodes: [Entry] { run.objects("nodes").map { Entry(raw: $0) } }
    private func status(_ code: String) -> String {
        let labels = ["running":"执行中", "planning":"正在分派任务", "executing":"执行中", "synthesis":"正在汇总",
                      "completed":"已完成", "failed":"失败", "cancelled":"已取消", "blocked":"前序未完成",
                      "pending":"等待执行", "interrupted":"已中断", "incomplete":"部分完成", "skipped":"已跳过"]
        return L(labels[code] ?? code)
    }
    private func modelTitle(_ id: String) -> String { m.modelChoices.first { $0.id == id }?.title ?? id }
    private var phase: String {
        run.string("status") == "running" ? run.string("phase", "running") : run.string("status")
    }
    private var activeNames: String {
        guard phase == "executing" else { return "" }
        return nodes.filter { $0.raw.string("status") == "running" }.map { $0.raw.string("name") }.joined(separator: " · ")
    }
    private var firstError: String {
        if ["failed", "incomplete", "interrupted"].contains(phase), !run.string("error").isEmpty {
            return run.string("error")
        }
        guard let node = nodes.first(where: { $0.raw.string("status") == "failed" }) else { return "" }
        return [node.raw.string("name"), node.raw.string("error")].filter { !$0.isEmpty }.joined(separator: " · ")
    }
    private func tint(_ state: String) -> Color {
        switch state {
        case "completed": return Ink.accent
        case "running", "executing", "planning", "synthesis": return Ink.accent.opacity(0.6)
        case "failed", "interrupted", "incomplete", "blocked": return .orange
        default: return Ink.line
        }
    }

    var body: some View {
        let members = nodes
        let completed = members.filter { $0.raw.string("status") == "completed" }.count
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: 9) {
                labelAndValue("总指挥模型", modelTitle(run.string("commanderModel")))
                labelAndValue("任务", run.string("task"))
                if !run.string("error").isEmpty { Text(run.string("error")).font(.caption).foregroundStyle(.red).textSelection(.enabled) }
                ForEach(members) { node in
                    Divider()
                    nodeDetail(node)
                }
            }
            .padding(.top, 7).frame(maxWidth: .infinity, alignment: .leading)
        } label: {
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 6) {
                    Image(systemName: "person.3").accessibilityHidden(true)
                    Text(L("Agent 团队")).fontWeight(.medium)
                    Spacer(minLength: 4)
                    Text(status(phase)).lineLimit(1).fixedSize(horizontal: true, vertical: false)
                    if !members.isEmpty {
                        Text("\(completed)/\(members.count)")
                            .monospacedDigit().foregroundStyle(Ink.muted)
                            .accessibilityLabel("\(L("已完成")) \(completed)/\(members.count)")
                    }
                }
                if !members.isEmpty {
                    HStack(spacing: 3) {
                        ForEach(members) { member in
                            Capsule().fill(tint(member.raw.string("status"))).frame(height: 3)
                                .help(member.raw.string("name") + " · " + status(member.raw.string("status")))
                        }
                    }.accessibilityHidden(true)
                }
                if !expanded && !activeNames.isEmpty {
                    Text(activeNames).foregroundStyle(Ink.muted).lineLimit(1).help(activeNames)
                }
                if !expanded && !firstError.isEmpty {
                    Text(firstError).lineLimit(1).foregroundStyle(.red)
                }
            }.font(.system(size: 13)).contentShape(Rectangle())
        }
        .padding(13).background(Ink.surface, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 15, style: .continuous).strokeBorder(Ink.line))
        .accessibilityIdentifier("chat.team.trace")
    }

    @ViewBuilder private func nodeDetail(_ entry: Entry) -> some View {
        let node = entry.raw
        let parents = (node["dependsOn"] as? [String] ?? []).map { key in nodes.first { $0.id == key }?.raw.string("name") ?? key }
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 7) {
                labelAndValue("等待节点", parents.joined(separator: " · "))
                labelAndValue("职责", node.string("instructions"))
                labelAndValue("总指挥指令", node.string("assignment"))
                let title = node.string("toolTitle", node.string("toolId"))
                let version = node.string("toolVersion")
                labelAndValue("专业工具", version.isEmpty ? title : title + " · " + version)
                ForEach(Array(node.objects("steps").enumerated()), id: \.offset) { _, step in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(step.string("tool") + " · " + status(step.string("status")))
                            .font(.caption.weight(.semibold)).textSelection(.enabled)
                        ForEach(["summary","detail","error"], id: \.self) { key in
                            if !step.string(key).isEmpty { Text(step.string(key)).font(.caption).textSelection(.enabled) }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                labelAndValue("节点产出", node.string("output"))
                if !node.string("error").isEmpty { Text(node.string("error")).font(.caption).foregroundStyle(.red).textSelection(.enabled) }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 5)
        } label: {
            HStack {
                Text(node.string("name")).fontWeight(.medium)
                Spacer(minLength: 4)
                Text(modelTitle(node.string("model"))).foregroundStyle(Ink.muted)
                    .lineLimit(1).truncationMode(.middle).help(modelTitle(node.string("model")))
                Text(status(node.string("status"))).fixedSize()
            }.font(.system(size: 12))
        }
    }
    @ViewBuilder private func labelAndValue(_ label: String, _ value: String) -> some View {
        if !value.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text(L(label)).font(.caption2).foregroundStyle(Ink.muted)
                Text(value).font(.caption).textSelection(.enabled)
            }
        }
    }
}
