import SwiftUI

struct ResearchTeamNode: Identifiable {
    let id: String
    var name: String
    var instructions: String
    var model: String
    var dependsOn: [String]
    var toolId: String

    init(id: String = "node_" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: ""),
         name: String, instructions: String = "", model: String, dependsOn: [String] = [], toolId: String = "") {
        self.id = id
        self.name = name
        self.instructions = instructions
        self.model = model
        self.dependsOn = dependsOn
        self.toolId = toolId
    }
    init(raw: [String: Any]) {
        self.init(id: raw.string("id"), name: raw.string("name"), instructions: raw.string("instructions"),
                  model: raw.string("model"), dependsOn: raw["dependsOn"] as? [String] ?? [], toolId: raw.string("toolId"))
    }
    var json: [String: Any] {
        var value: [String: Any] = ["id": id, "name": name, "instructions": instructions, "model": model, "dependsOn": dependsOn]
        if !toolId.isEmpty { value["toolId"] = toolId }
        return value
    }
    static func example(model: String) -> [ResearchTeamNode] {
        let literature = ResearchTeamNode(id: "literature", name: L("文献检索"), instructions: L("检索与问题相关的研究，提取方法、实验条件和原文依据。"), model: model)
        let analysis = ResearchTeamNode(id: "analysis", name: L("数据分析"), instructions: L("检查可用的实验记录和数据，调用合适的方法并记录参数与结果。"), model: model)
        let review = ResearchTeamNode(id: "review", name: L("独立复核"), instructions: L("对照前序结果与原始依据，报告条件差异、相反证据和待验证问题。"), model: model, dependsOn: [literature.id, analysis.id])
        return [literature, analysis, review]
    }
    static func prerequisites(of id: String, in nodes: [ResearchTeamNode]) -> Set<String> {
        var seen: Set<String> = []
        var pending = nodes.first(where: { $0.id == id })?.dependsOn ?? []
        while let next = pending.popLast() {
            if seen.insert(next).inserted {
                pending += nodes.first(where: { $0.id == next })?.dependsOn ?? []
            }
        }
        return seen
    }
}

struct ResearchTeamEditor: View {
    @EnvironmentObject private var m: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let sessionID: String
    @State private var enabled: Bool
    @State private var commander: String
    @State private var nodes: [ResearchTeamNode]
    @State private var expandedNode: String?
    @State private var showingDetails = false
    @State private var instruction = ""
    @State private var busy = false
    @State private var issue = ""
    @State private var tools: [MarketListing] = []
    @State private var toolIssue = ""
    @State private var showingPreferences = false

    init(sessionID: String, initial: [String: Any], model: String) {
        self.sessionID = sessionID
        _enabled = State(initialValue: initial["enabled"] as? Bool ?? true)
        _commander = State(initialValue: initial.string("commanderModel", model))
        let initialNodes = initial.objects("nodes").map(ResearchTeamNode.init(raw:))
        let configured = initialNodes.isEmpty ? ResearchTeamNode.example(model: model) : initialNodes
        _nodes = State(initialValue: configured)
    }

    private var json: [String: Any] {
        ["enabled": enabled, "commanderModel": commander, "nodes": nodes.map(\.json)]
    }
    private var locked: Bool { busy || m.runningChats.contains(sessionID) || sessionID != m.selectedID }

    private var hasInstruction: Bool { !instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var nodeNames: String { nodes.map { $0.name.isEmpty ? L("未命名") : $0.name }.joined(separator: " · ") }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Image(systemName: "person.3").foregroundStyle(Ink.accent)
                Text(L("Agent 团队")).font(.title3.bold())
                Toggle(L("在本聊天中启用团队"), isOn: $enabled)
                    .labelsHidden().toggleStyle(.switch).controlSize(.mini)
                    .help(L("在本聊天中启用团队")).disabled(locked)
                    .accessibilityIdentifier("chat.team.enabled")
                Spacer()
                SmallButton(icon: "slider.horizontal.3", title: "对话与工具偏好") { showingPreferences = true }
                Button { dismiss() } label: { Image(systemName: "xmark") }
                    .buttonStyle(.plain).help(L("关闭")).accessibilityLabel(L("关闭"))
                    .keyboardShortcut(.cancelAction).disabled(busy)
            }
            TextField(L("描述分工，或要求调整某个节点…"), text: $instruction, axis: .vertical)
                .textFieldStyle(.plain).lineLimit(2...4).padding(12)
                .background(Ink.composer, in: RoundedRectangle(cornerRadius: 10))
                .disabled(locked || m.offline)
                .accessibilityIdentifier("chat.team.instruction")
            DisclosureGroup(isExpanded: $showingDetails) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        modelPicker("总指挥模型", selection: $commander).disabled(locked)
                        ForEach($nodes) { $node in nodeEditor($node) }
                        Button { add() } label: { Label(L("添加节点"), systemImage: "plus") }
                            .disabled(locked || nodes.count >= 16)
                        if !toolIssue.isEmpty { Text(toolIssue).font(.caption).foregroundStyle(.red).textSelection(.enabled) }
                    }.padding(.top, 10).padding(.trailing, 3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }.frame(minHeight: 110, idealHeight: 250, maxHeight: 295)
                .task { await loadTools() }
            } label: {
                HStack(spacing: 12) {
                    Text(L("分工与模型")).fontWeight(.medium)
                    Spacer()
                    if !showingDetails {
                        Text(nodeNames).font(.caption).foregroundStyle(Ink.muted)
                            .lineLimit(1).truncationMode(.tail).help(nodeNames)
                    }
                }
            }.accessibilityIdentifier("chat.team.details")
            Divider()
            HStack(spacing: 10) {
                if busy { ProgressView().controlSize(.small) }
                if !issue.isEmpty { Text(issue).foregroundStyle(.red).textSelection(.enabled).font(.caption) }
                else if m.runningChats.contains(sessionID) { Text(L("任务完成后可修改配置")).font(.caption) }
                Spacer()
                if hasInstruction {
                    Button(L("预览分工")) { Task { await submit(save: false) } }
                        .disabled(locked || m.offline)
                }
                Button(hasInstruction ? L("生成并保存") : L("保存团队")) { Task { await submit(save: true) } }
                    .buttonStyle(StudioButton(primary: true)).keyboardShortcut(.defaultAction)
                    .disabled(locked || (hasInstruction ? m.offline : nodes.contains { $0.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }))
                    .accessibilityIdentifier("chat.team.save")
            }
        }
        .padding(18).foregroundStyle(Ink.text).background(Ink.canvas)
        .frame(minWidth: 420, idealWidth: 545, maxWidth: 650)
        .sheet(isPresented: $showingPreferences) { ToolPreferencesView().environmentObject(m) }
        .interactiveDismissDisabled(busy)
    }

    private func nodeEditor(_ binding: Binding<ResearchTeamNode>) -> some View {
        let node = binding.wrappedValue
        return VStack(alignment: .leading, spacing: 10) {
            Button {
                expandedNode = expandedNode == node.id ? nil : node.id
            } label: {
                HStack {
                    Image(systemName: expandedNode == node.id ? "chevron.down" : "chevron.right")
                    Text(node.name.isEmpty ? L("未命名") : node.name).fontWeight(.medium)
                    Spacer()
                    Text(m.modelChoices.first(where: { $0.id == node.model })?.title ?? node.model)
                        .font(.caption).foregroundStyle(Ink.muted)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain)
            if expandedNode == node.id {
                VStack(alignment: .leading, spacing: 8) {
                    TextField(L("节点名称"), text: binding.name).textFieldStyle(.roundedBorder)
                    TextField(L("职责、验收要求或操作指令"), text: binding.instructions, axis: .vertical)
                        .lineLimit(2...6).textFieldStyle(.roundedBorder)
                    modelPicker("执行模型", selection: binding.model)
                    toolPicker(selection: binding.toolId)
                    dependencies(for: binding)
                    Button(role: .destructive) { remove(node.id) } label: {
                        Label(L("移除节点"), systemImage: "minus.circle")
                    }.buttonStyle(.plain).disabled(nodes.count == 1)
                }.disabled(locked)
            }
        }.padding(10)
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Ink.line))
    }

    private func loadTools() async {
        do {
            let listings = try await m.call("marketList").objects("items").map(MarketListing.init(raw:))
            guard !Task.isCancelled else { return }
            tools = listings.filter(\.installed).sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
            toolIssue = ""
        } catch {
            if !Task.isCancelled { toolIssue = error.localizedDescription }
        }
    }

    @ViewBuilder private func modelPicker(_ label: String, selection: Binding<String>) -> some View {
        Picker(L(label), selection: selection) {
            if !m.teamModelChoices.contains(where: { $0.id == selection.wrappedValue }) {
                Text(selection.wrappedValue).tag(selection.wrappedValue)
            }
            ForEach(m.teamModelChoices) { item in
                Text(item.title + (m.hasTeamCredential(item.id) ? "" : " · " + L("待连接"))).tag(item.id)
            }
        }
    }

    @ViewBuilder private func toolPicker(selection: Binding<String>) -> some View {
        Picker(L("专业工具"), selection: selection) {
            Text(L("按任务选择")).tag("")
            if !selection.wrappedValue.isEmpty && !tools.contains(where: { $0.id == selection.wrappedValue }) {
                Text(tools.first(where: { $0.raw.string("id") == selection.wrappedValue })?.title ?? selection.wrappedValue)
                    .tag(selection.wrappedValue)
            }
            ForEach(tools) { tool in Text(tool.title + " · " + tool.version).tag(tool.id) }
        }
    }

    @ViewBuilder private func dependencies(for node: Binding<ResearchTeamNode>) -> some View {
        let id = node.wrappedValue.id
        let options = nodes.filter { $0.id != id }
        let names = node.wrappedValue.dependsOn.compactMap { key in nodes.first(where: { $0.id == key })?.name }
        Menu {
            ForEach(options) { candidate in
                Toggle(candidate.name, isOn: Binding(get: {
                    node.wrappedValue.dependsOn.contains(candidate.id)
                }, set: { checked in
                    if checked { node.wrappedValue.dependsOn.append(candidate.id) }
                    else { node.wrappedValue.dependsOn.removeAll { $0 == candidate.id } }
                })).disabled(ResearchTeamNode.prerequisites(of: candidate.id, in: nodes).contains(id))
            }
        } label: {
            HStack {
                Text(L("等待节点"))
                Spacer()
                Text(names.isEmpty ? L("无需等待") : names.joined(separator: " · ")).lineLimit(2)
            }
        }.disabled(options.isEmpty)
    }

    private func add() {
        let new = ResearchTeamNode(name: L("新节点"), model: commander)
        nodes.append(new)
        expandedNode = new.id
    }
    private func remove(_ id: String) {
        nodes.removeAll { $0.id == id }
        for index in nodes.indices { nodes[index].dependsOn.removeAll { $0 == id } }
        expandedNode = nil
    }
    private func submit(save: Bool) async {
        guard !locked else { return }
        busy = true
        issue = ""
        defer { busy = false }
        do {
            if hasInstruction {
                let reply = try await m.call("teamSuggestConfig", ["id": sessionID, "text": instruction, "config": json])
                let next = reply.object("config")
                let values = next.objects("nodes").map(ResearchTeamNode.init(raw:))
                guard !values.isEmpty else { issue = L("没有返回执行节点"); return }
                commander = next.string("commanderModel", commander)
                nodes = values
                expandedNode = nil
                instruction = ""
            }
            if save {
                let session = try await m.call("teamConfigure", ["id": sessionID, "config": json])
                if m.selectedID == sessionID { m.apply(session) }
                dismiss()
            } else {
                showingDetails = true
            }
        } catch { issue = error.localizedDescription }
    }

}

extension WorkspaceModel {
    func openToolDraft(_ id: String) {
        guard !id.isEmpty else { return }
        methodDraftToEdit = id
        showSection(.market)
    }
    var teamEnabled: Bool { workspace.object("teamConfig")["enabled"] as? Bool == true }
    var teamModelChoices: [Entry] {
        let channel = settings.object("commercial")
        if channel.string("channel") == "managed" { return composerModelChoices }
        return modelChoices.filter { $0.raw["unavailable"] as? Bool != true && $0.raw["nativeTools"] as? Bool != false }
    }
    func hasTeamCredential(_ modelID: String) -> Bool {
        guard let item = teamModelChoices.first(where: { $0.id == modelID }) else { return false }
        let provider = item.raw.string("provider")
        if settings.object("commercial").string("channel") == "managed" { return hasKey }
        return (settings["configuredProviders"] as? [String] ?? []).contains(provider)
    }
    var isLocalAgentInstruction: Bool {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let localControl = #"^(?:请|帮我)?(?:用.{0,8})?(?:查看|检查|打开|验证|验收|测试|试跑|运行|保存|采用|发布).{0,12}(?:草稿|修改稿|样例|工具)|^(?:请)?(?:启用|开启|恢复|关闭|停用|禁用)(?:这个聊天的)?\s*(?:Agent\s*)?团队[。！\s]*$|(?:采用|启用|发布).*工具.*版本|(?:adopt|publish).*tool.*version"#
        if text.range(of: localControl, options: [.regularExpression, .caseInsensitive]) != nil { return true }
        let hasIntent = text.range(of: #"记住|以后|今后|每次|默认|习惯|喜欢|偏好|查看|列出|显示|忘记|清除|移除|remember|from now on|show|list|forget|always|i prefer"#,
                                   options: [.regularExpression, .caseInsensitive]) != nil
        let hasContext = !workspace.object("marketAgent").isEmpty || selectedReferences.contains { $0.kind == "workflow_result" } ||
            text.range(of: #"工具|扩展|偏好|习惯|对话|沟通|回答|回复|称呼|中文|英文|tool|extension|preference|respond|answer|replies|address me"#, options: [.regularExpression, .caseInsensitive]) != nil
        return hasContext && hasIntent
    }
    var teamModelsReady: Bool {
        !offline && hasTeamCredential(workspace.object("teamConfig").string("commanderModel"))
    }
}
