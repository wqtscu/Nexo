import AppKit
import SwiftUI

struct WorkflowWorkspace: View {
    @ObservedObject var model: WorkflowModel
    @State private var screen = "run"
    @State private var document: [String: Any] = [:]
    @State private var selected: [String: Any] = [:]
    @State private var exactWorkflow: [String: Any] = [:]
    @State private var draftID: String?
    @State private var revision = 0
    @State private var instruction = ""
    @State private var task = ""
    @State private var preference = "quality"
    @State private var files: [String: String] = [:]
    @State private var fields: [String: String] = [:]
    @State private var flags: [String: Bool] = [:]
    @State private var inputs = "{}"
    @State private var expected = ""
    @State private var result: [String: Any] = [:]
    @State private var feedback = ""
    @State private var candidates: [[String: Any]] = []
    @State private var reports: [[String: Any]] = []
    @State private var receipts: [[String: Any]] = []
    @State private var showSettings = false
    @State private var showLink = false
    @State private var link = ""
    @State private var editRequest = ""
    @State private var advanced = false

    private var currentTask: [String: Any] { model.tasks.last { $0.string("id") == task } ?? [:] }
    private var ports: [String: Any] {
        if !currentTask.isEmpty { return currentTask.object("inputs") }
        if !exactWorkflow.isEmpty { return exactWorkflow.object("inputs") }
        return ["file": ["type": "file"]]
    }

    private var usesForm: Bool { exactWorkflow.string("interface") == "form" }

    var body: some View {
        NavigationSplitView {
            List(selection: Binding<String?>(get: { screen }, set: { screen = $0 ?? "run" })) {
                Section {
                    Label("运行任务", systemImage: "play.circle").tag("run")
                    Label("执行记录", systemImage: "clock").tag("history")
                }
                Section("已发布") {
                    ForEach(model.library, id: \.workflowDigest) { item in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.string("title"))
                            Text(item.string("version")).font(.caption).foregroundStyle(.secondary)
                        }
                        .tag("release:" + item.string("digest"))
                    }
                }
                if !model.drafts.isEmpty {
                    Section("草稿") {
                        ForEach(model.drafts, id: \.workflowID) { item in
                            Label(item.string("title"), systemImage: "square.and.pencil")
                                .tag("draft:" + item.string("id"))
                        }
                    }
                }
            }
            .listStyle(.sidebar)
            .navigationSplitViewColumnWidth(min: 210, ideal: 240)
            .safeAreaInset(edge: .bottom) {
                Menu {
                    Button("导入文件…", action: model.openPackage)
                    Button("导入分享链接…") { showLink = true }
                    Button("新建草稿") { newDraft() }
                    Button("刷新工作流库") { model.perform { try await model.refresh() } }
                } label: { Label("导入", systemImage: "square.and.arrow.down") }
                .menuStyle(.borderlessButton)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(14)
            }
        } detail: {
            Group {
                if model.showCatalog { catalogPane }
                else if showLink { linkPane }
                else if showSettings { WorkflowConnections(model: model, onDone: { showSettings = false }) }
                else if screen == "run" { runPane }
                else if screen == "history" { historyPane }
                else if !document.isEmpty { definitionPane }
                else { ContentUnavailableView("选择工作流", systemImage: "point.3.connected.trianglepath.dotted") }
            }
            .toolbar {
                ToolbarItem {
                    if model.busy { ProgressView().controlSize(.small) }
                }
                ToolbarItem {
                    Button("模型与 Codex", systemImage: "gearshape") { showSettings = true }
                }
            }
        }
        .onChange(of: screen) { _, value in showLink = false; showSettings = false; model.showCatalog = false; load(value) }
        .onChange(of: task) { _, _ in files = [:]; fields = [:]; flags = [:]; inputs = "{}" }
        .safeAreaInset(edge: .bottom) {
            if let issue = model.error {
                HStack {
                    Text(issue).font(.caption).textSelection(.enabled)
                    Spacer()
                    Button("关闭提示") { model.error = nil }
                }.padding(9)
            }
        }
    }

    private var linkPane: some View {
            VStack(alignment: .leading, spacing: 16) {
                Text("导入分享链接").font(.title2.weight(.semibold))
                TextField("HTTPS 链接，包含 #sha256=…", text: $link)
                HStack {
                    Button("取消") { showLink = false }
                    Spacer()
                    Button("导入") {
                        showLink = false
                        model.openShareLink(link)
                    }.buttonStyle(.borderedProminent).disabled(link.isEmpty)
                }
            }.padding(25).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var catalogPane: some View {
            VStack(alignment: .leading, spacing: 16) {
                Text(model.catalog.string("title", "工作流目录")).font(.title2.weight(.semibold))
                List(Array(model.catalog.objects("entries").enumerated()), id: \.offset) { _, entry in
                    HStack(alignment: .firstTextBaseline) {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(entry.string("title")).font(.headline)
                            Text(entry.string("description")).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if model.library.contains(where: { $0.string("digest") == entry.object("ref").string("digest") }) {
                            Label("已安装", systemImage: "checkmark").foregroundStyle(.secondary)
                        } else { Button("导入") { model.installCatalogItem(entry) }.disabled(model.busy) }
                    }
                }
                Button("完成") { model.showCatalog = false }.frame(maxWidth: .infinity, alignment: .trailing)
            }.padding(24)
    }

    private var runPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Text("运行任务").font(.largeTitle.weight(.semibold))
                if !model.status.isEmpty { Text(model.status).foregroundStyle(.secondary) }
                if model.library.isEmpty && model.status.isEmpty {
                    HStack(spacing: 12) {
                        Image(systemName: "tray").foregroundStyle(.secondary)
                        Text("工作流库为空。导入一个工作流，或连接 Codex 创建第一个流程。")
                        Spacer()
                        Button("导入…", action: model.openPackage)
                    }.padding(14).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
                }
                VStack(alignment: .leading, spacing: 12) {
                    Text("期望输出").font(.headline)
                    if !exactWorkflow.isEmpty {
                        HStack {
                            Label(exactWorkflow.string("title"), systemImage: "pin")
                            Spacer()
                            Button("切换为自动匹配") { exactWorkflow = [:]; files = [:]; inputs = "{}" }
                        }
                    }
                    TextField("描述所需的结果", text: $instruction, axis: .vertical)
                        .lineLimit(3...8).textFieldStyle(.roundedBorder)
                    HStack {
                        Picker("任务标准", selection: $task) {
                            Text("自动匹配").tag("")
                            ForEach(taskChoices, id: \.workflowID) { item in Text(item.string("title")).tag(item.string("id")) }
                        }
                        Picker("排序偏好", selection: $preference) {
                            Text("质量优先").tag("quality")
                            Text("速度优先").tag("speed")
                        }
                    }
                    Divider()
                    Text("输入").font(.headline)
                    if usesForm {
                        WorkflowInputFields(ports: ports, fields: $fields, files: $files, flags: $flags)
                    } else {
                    ForEach(ports.keys.sorted(), id: \.self) { name in
                        if ports.object(name).string("type") == "file" {
                            HStack {
                                Label(files[name].map { URL(fileURLWithPath: $0).lastPathComponent } ?? name, systemImage: "doc")
                                Spacer()
                                Button(files[name] == nil ? "选择文件…" : "替换…") {
                                    if let file = model.chooseFile(title: "选择 \(name) 输入") { files[name] = file.path }
                                }
                                if files[name] != nil { Button("移除") { files.removeValue(forKey: name) } }
                            }
                        }
                    }
                    }
                    DisclosureGroup(usesForm ? "预期输出样例" : "输入参数与预期输出样例", isExpanded: $advanced) {
                        if !usesForm { jsonEditor("输入参数", text: $inputs, height: 100) }
                        jsonEditor("预期输出样例（可选）", text: $expected, height: 105)
                    }
                    HStack {
                        Button(exactWorkflow.isEmpty ? "匹配并运行" : "运行所选版本", systemImage: "play.fill") { runTask() }
                            .buttonStyle(.borderedProminent).disabled(exactWorkflow.isEmpty && instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.busy)
                        if !task.isEmpty {
                            Button("比较候选", systemImage: "gauge.with.dots.needle.50percent") { benchmark() }.disabled(model.busy)
                        }
                    }
                }.padding(18).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                if !feedback.isEmpty { Text(feedback).textSelection(.enabled) }
                if !candidates.isEmpty { scoreList("匹配顺序", rows: candidates) }
                if !reports.isEmpty { scoreList("共同样例验证", rows: reports) }
                if !result.isEmpty { resultPane }
            }.padding(28).frame(maxWidth: 970, alignment: .leading)
        }
    }

    private var taskChoices: [[String: Any]] {
        var byID: [String: [String: Any]] = [:]
        for item in model.tasks { byID[item.string("id")] = item }
        return byID.values.sorted { $0.string("title") < $1.string("title") }
    }

    private var resultPane: some View {
        VStack(alignment: .leading, spacing: 11) {
            Text("结果").font(.title3.weight(.semibold))
            let outputs = result.object("outputs")
            ForEach(outputs.keys.sorted(), id: \.self) { key in
                let file = outputs.object(key)
                if file["base64"] is String {
                    Button("保存 \(file.string("name"))…", systemImage: "square.and.arrow.down") {
                        if let url = model.saveURL(file.string("name")) {
                            model.perform { _ = try await model.rpc("workflow_save_output", ["file": file, "path": url.path]) }
                        }
                    }
                } else {
                    DisclosureGroup(key) {
                        Text(workflowJSON([key: outputs[key] ?? NSNull()]).prefix(18000))
                            .font(.system(.caption, design: .monospaced)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            ForEach(Array(result.objects("trace").enumerated()), id: \.offset) { _, step in
                HStack {
                    Image(systemName: "checkmark.circle").foregroundStyle(.green)
                    Text((step["path"] as? [String] ?? []).joined(separator: " › "))
                    Spacer()
                    Text(formatMs(step["milliseconds"])) .foregroundStyle(.secondary)
                }.font(.caption)
            }
        }.padding(18).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    }

    private var definitionPane: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(document.string("title")).font(.title2.weight(.semibold))
                    Text("\(document.string("id")) · \(document.string("version"))").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if draftID != nil {
                    Button("试跑样例", action: testDraft).disabled(model.busy)
                    Button("发布", action: publishDraft).buttonStyle(.borderedProminent).disabled(model.busy)
                } else {
                    Button("运行此版本") {
                        task = ""
                        files = [:]
                        inputs = "{}"
                        fields = [:]; flags = [:]; expected = ""
                        exactWorkflow = selected
                        instruction = selected.string("title")
                        screen = "run"
                    }
                    Button("派生草稿", action: fork).disabled(model.busy)
                    Button("导出…", action: exportWorkflow).disabled(model.busy)
                }
            }
            Text(document.string("description")).lineLimit(3).foregroundStyle(.secondary)
            WorkflowGraphEditor(document: document, editable: draftID != nil, revision: revision, save: saveDraft, openReference: { reference in
                screen = "release:" + reference.string("digest")
            }).id(screen)
            if !feedback.isEmpty { Text(feedback).font(.caption).textSelection(.enabled) }
            HStack {
                TextField("用语言修改这条工作流", text: $editRequest)
                Button("生成修订", systemImage: "wand.and.stars") { revise() }
                    .disabled(editRequest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.busy)
            }
        }.padding(24).frame(maxHeight: .infinity)
    }

    private var historyPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("执行记录").font(.largeTitle.weight(.semibold))
                if receipts.isEmpty { Text("暂无已记录的运行。").foregroundStyle(.secondary) }
                ForEach(receipts, id: \.workflowID) { item in
                    VStack(alignment: .leading, spacing: 7) {
                        Text(item.object("workflow").string("id")).font(.headline)
                        Text("\(item.object("workflow").string("version")) · \(formatMs(item["milliseconds"]))")
                            .font(.caption).foregroundStyle(.secondary)
                        DisclosureGroup("输入与结果指纹") {
                            Text(workflowJSON(["inputs": item.object("inputs"), "result": item.string("resultDigest")]))
                                .font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
                }
            }.padding(28)
        }
    }

    private func jsonEditor(_ title: String, text: Binding<String>, height: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            TextEditor(text: text).font(.system(.body, design: .monospaced)).frame(height: height)
                .padding(4).border(.quaternary)
        }.padding(.top, 8)
    }

    private func scoreList(_ title: String, rows: [[String: Any]]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, entry in
                let verification = entry.object("verification").isEmpty ? entry : entry.object("verification")
                HStack {
                    Text(entry.string("title", entry.object("workflow").string("id")))
                    Spacer()
                    if let quality = verification["quality"] as? Double, let success = verification["successRate"] as? Double {
                        Text("质量 \(Int((quality * 100).rounded()))% · 通过 \(Int((success * 100).rounded()))% · \(formatMs(verification["medianMs"]))")
                    } else { Text("待共同验证") }
                }.foregroundStyle(.secondary).font(.callout)
            }
        }
    }

    private func load(_ value: String) {
        feedback = ""
        if value == "history" {
            Task { do { receipts = try await model.rpc("workflow_receipts").objects("receipts") }
                catch { model.error = error.localizedDescription } }
            return
        }
        guard let split = value.firstIndex(of: ":") else { return }
        let identifier = String(value[value.index(after: split)...])
        let isDraft = value.hasPrefix("draft:")
        let item = model.library.first { $0.string("digest") == identifier } ?? [:]
        document = [:]
        selected = [:]
        Task {
            do {
                let loaded = try await model.rpc("workflow_read", isDraft ? ["id": identifier] : ["ref": workflowReference(item)])
                guard screen == value else { return }
                document = loaded.object("workflow")
                selected = item
                draftID = isDraft ? identifier : nil
                revision = loaded["revision"] as? Int ?? 0
            } catch { model.error = error.localizedDescription }
        }
    }

    private func runTask() {
        model.perform {
            let parameters = usesForm ? try WorkflowInputFields.values(ports: ports, fields: fields, files: files, flags: flags) : try workflowObject(inputs)
            var args: [String: Any] = ["instruction": instruction, "preference": preference, "inputs": parameters, "files": files]
            if !expected.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { args["expected"] = try workflowObject(expected) }
            if !exactWorkflow.isEmpty {
                args.removeValue(forKey: "instruction")
                args.removeValue(forKey: "preference")
                args["ref"] = workflowReference(exactWorkflow)
                result = try await model.rpc("workflow_run_local", args)
                candidates = []
                feedback = exactWorkflow.string("title")
                return
            }
            if !task.isEmpty { args["task"] = task }
            let response = try await model.rpc("workflow_agent", args)
            candidates = response.objects("candidates")
            result = response.object("result")
            feedback = response.string("message", response.object("selected").string("title"))
            if let newID = response.object("draft")["id"] as? String {
                try await model.refresh()
                screen = "draft:" + newID
            }
        }
    }

    private func benchmark() {
        model.perform {
            reports = try await model.rpc("workflow_benchmark", ["task": task]).objects("reports")
            try await model.refresh()
        }
    }

    private func fork() {
        var copy = document
        let slug = document.string("id").split(separator: "/").last.map { String($0.prefix(42)) } ?? "workflow"
        copy["id"] = "local/\(slug)-\(UUID().uuidString.lowercased().prefix(8))"
        copy["version"] = "1.0.0"
        copy["parent"] = workflowReference(selected)
        model.perform {
            let new = try await model.rpc("workflow_save_draft", ["workflow": copy])
            try await model.refresh()
            screen = "draft:" + new.string("id")
        }
    }

    private func newDraft() {
        let input = ["type": "string"]
        let seed: [String: Any] = ["format": "nexo.workflow/1", "id": "local/new-\(UUID().uuidString.lowercased().prefix(8))", "version": "1.0.0",
            "title": "新工作流", "description": "编辑端口、步骤及预期结果。", "task": "general/custom",
            "inputs": ["text": input], "outputs": ["text": ["schema": input, "bind": ["from": "transform.text"]]],
            "nodes": [["id": "transform", "title": "处理输入", "inputs": ["text": input], "outputs": ["text": input],
                       "bind": ["text": ["from": "inputs.text"]], "python": ["source": "def run(inputs):\n    return {'text': inputs['text']}\n"]]]]
        model.perform {
            let draft = try await model.rpc("workflow_save_draft", ["workflow": seed])
            try await model.refresh()
            screen = "draft:" + draft.string("id")
        }
    }

    private func revise() {
        let source: [String: Any] = draftID.map { ["draft": $0] } ?? workflowReference(selected)
        model.perform {
            let response = try await model.rpc("workflow_agent", ["instruction": editRequest, "source": source])
            feedback = response.string("message")
            if let id = response.object("draft")["id"] as? String {
                try await model.refresh()
                screen = "draft:" + id
            }
        }
    }

    private func saveDraft(_ newDocument: [String: Any]) {
        guard let draftID else { return }
        model.perform {
            let response = try await model.rpc("workflow_save_draft", ["workflow": newDocument, "id": draftID, "revision": revision])
            document = response.object("workflow")
            revision = response["revision"] as? Int ?? revision
            try await model.refresh()
        }
    }

    private func testDraft() {
        guard let draftID else { return }
        model.perform {
            let report = try await model.rpc("workflow_test", ["id": draftID])
            feedback = report.objects("cases").map { entry in
                "\(entry.string("id")) · \(entry["passed"] as? Bool == true ? "通过" : entry.string("error", "输出与预期不符"))"
            }.joined(separator: "\n")
        }
    }

    private func publishDraft() {
        guard let draftID else { return }
        model.perform {
            let result = try await model.rpc("workflow_publish", ["id": draftID, "revision": revision])
            try await model.refresh()
            screen = "release:" + result.object("ref").string("digest")
        }
    }

    private func exportWorkflow() {
        let name = document.string("id").split(separator: "/").last.map(String.init) ?? "workflow"
        guard let destination = model.saveURL("\(name)-\(document.string("version")).nexoworkflow") else { return }
        model.perform {
            let response = try await model.rpc("workflow_export_file", ["ref": workflowReference(selected), "path": destination.path])
            feedback = "已保存工作流包 · SHA-256 \(response.string("sha256"))"
        }
    }
}

private func formatMs(_ value: Any?) -> String {
    guard let number = value as? Double else { return "—" }
    return number < 1000 ? String(format: "%.0f ms", number) : String(format: "%.2f s", number / 1000)
}

extension Dictionary where Key == String, Value == Any {
    var workflowID: String { string("id") }
    var workflowDigest: String { string("digest") }
}

private struct WorkflowConnections: View {
    @ObservedObject var model: WorkflowModel
    let onDone: () -> Void
    @State private var chosen = ""
    @State private var key = ""
    @State private var message = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("模型与 Codex").font(.title2.weight(.semibold))
            Picker("模型", selection: $chosen) {
                ForEach(model.models, id: \.workflowID) { item in Text(item.string("label", item.string("id"))).tag(item.string("id")) }
            }
            SecureField("本次会话 API 密钥", text: $key)
            HStack {
                Button("启用模型") {
                    model.perform {
                        _ = try await model.rpc("workflow_model", ["model": chosen, "apiKey": key])
                        key = ""
                        message = "模型已为本次会话启用。"
                    }
                }.disabled(key.isEmpty || chosen.isEmpty || model.busy)
                Button("断开模型") {
                    model.perform { _ = try await model.rpc("workflow_model"); message = "已断开模型。" }
                }.disabled(model.busy)
                Text(message).font(.caption).foregroundStyle(.secondary)
            }
            Divider()
            Text("工作流附加依赖").font(.headline)
            Text(model.packagePython.isEmpty ? "当前使用随应用附带的标准库。带锁定依赖的工作流可选独立 Python 环境。" : model.packagePython)
                .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            HStack {
                Button("选择 Python 环境…", action: model.chooseRuntime).disabled(model.busy)
                if !model.packagePython.isEmpty { Button("恢复默认", action: model.clearRuntime).disabled(model.busy) }
            }
            Divider()
            Text("Codex MCP 配置").font(.headline)
            ScrollView {
                Text(model.codexConfiguration).font(.system(.caption, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
            }.frame(height: 112)
            HStack {
                Button("复制配置", systemImage: "document.on.document") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(model.codexConfiguration, forType: .string)
                }.disabled(model.codexConfiguration.isEmpty)
                Spacer()
                Button("完成", action: onDone).keyboardShortcut(.defaultAction)
            }
        }.padding(26).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .onAppear { chosen = model.modelDefault }
    }
}
