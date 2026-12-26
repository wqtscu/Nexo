import AppKit
import SwiftUI

struct WorkflowAuthorView: View {
    @EnvironmentObject private var model: WorkspaceModel
    var editingRef: [String: Any]? = nil
    var editingFile: URL? = nil
    var initialDraftID: String? = nil
    let onPublished: () async -> Void

    @State private var instruction = ""
    @State private var draft: [String: Any] = [:]
    @State private var drafts: [Entry] = []
    @State private var selectedNode = ""
    @State private var gradio = false
    @State private var busy = false
    @State private var turns: [Turn] = []
    @State private var issue = ""
    @State private var verification: [String: Any] = [:]
    @State private var released: [String: Any] = [:]
    @State private var showingApplication = false
    @State private var trialFiles: [URL] = []
    @State private var lastTrial: [String: Any] = [:]
    @State private var preview: [String: Any] = [:]
    @State private var fields: [String: String] = [:]
    @State private var files: [String: String] = [:]
    @State private var flags: [String: Bool] = [:]
    @State private var appURL: URL?
    @State private var appPassword = ""
    @State private var appDigest = ""
    @State private var active = false
    @State private var configuringResult = false
    @State private var compactWorkspace = false
    @State private var diagramExpanded = true
    @State private var inputsExpanded = false

    private struct Turn: Identifiable {
        let id = UUID()
        let user: Bool
        let text: String
    }

    private var document: [String: Any] { draft.object("workflow") }
    private var draftID: String { draft.string("id") }
    private var editable: Bool { released.isEmpty }
    private var canSend: Bool { editable && !busy && !instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if !issue.isEmpty {
                Label(issue, systemImage: "exclamationmark.circle")
                    .font(.callout).foregroundStyle(.orange).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 18).padding(.vertical, 8)
            }
            if document.isEmpty && !showingApplication {
                conversation.frame(maxWidth: 700).frame(maxWidth: .infinity)
            } else {
                GeometryReader { geometry in
                    let compact = geometry.size.width < 740
                    let chatWidth = max(308, min(450, geometry.size.width * 0.42))
                    VStack(spacing: 0) {
                        if compact {
                            Picker(L("工具编辑器"), selection: $compactWorkspace) {
                                Text(L("对话")).tag(false)
                                Text(L("工作区")).tag(true)
                            }
                            .labelsHidden().pickerStyle(.segmented).frame(maxWidth: 260)
                            .padding(.vertical, 10).accessibilityIdentifier("workflow.pane")
                        }
                        if compact {
                            if compactWorkspace { workspace } else { conversation }
                        } else {
                            HStack(spacing: 0) {
                                conversation.frame(width: chatWidth)
                                Divider()
                                workspace.frame(maxWidth: .infinity, maxHeight: .infinity)
                            }
                        }
                    }
                }
            }
        }
        .background(Ink.canvas).foregroundStyle(Ink.text)
        .sheet(isPresented:$configuringResult) {
            MethodSettingsSheet(document:document) { updated in
                let saved=try await model.call("marketSaveDraft",["id":draftID,"revision":draft.int("revision"),"workflow":updated])
                draft=saved; verification=[:]; preview=[:]; lastTrial=[:]; diagramExpanded = true
                closeApplication()
                await reloadDrafts()
            }
        }
        .onAppear { active = true }
        .task {
            if let initialDraftID, draft.isEmpty {
                load(initialDraftID)
            } else if let editingRef, draft.isEmpty {
                perform {
                    var arguments: [String:Any] = ["ref":editingRef]
                    if let editingFile { arguments["path"] = editingFile.path }
                    draft = try await model.call("marketEditAgent", arguments)
                    gradio = document.string("interface") == "gradio"
                }
            }
            await reloadDrafts()
        }
        .task(id: appDigest) {
            guard !appDigest.isEmpty else { return }
            while !Task.isCancelled {
                await reloadTrial()
                do { try await Task.sleep(for: .seconds(2)) }
                catch { return }
            }
        }
        .onDisappear { active = false; closeApplication() }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text(document.string("title", L("新建工具")))
                .font(.system(size: 16, weight: .semibold))
                .lineLimit(1).truncationMode(.middle).accessibilityAddTraits(.isHeader)
            if !released.isEmpty {
                Label(L("已保存"), systemImage: "checkmark.circle").font(.caption).foregroundStyle(Ink.muted)
            }
            Spacer(minLength: 0)
            if busy { ProgressView().controlSize(.small) }
            if !document.isEmpty && editable {
                SmallButton(icon: "slider.horizontal.3", title: "结果说明与验收样例") { configuringResult = true }
                    .disabled(busy).accessibilityIdentifier("method.configureResult")
            }
            if showingApplication {
                SmallButton(icon: "xmark", title: "关闭配套应用", action: toggleApplication)
                    .disabled(busy).accessibilityIdentifier("workflow.form")
            }
            editorMenu
            if !document.isEmpty && editable {
                Button(L("保存到工具"), action: publish).buttonStyle(StudioButton(primary: true))
                    .disabled(busy).accessibilityIdentifier("workflow.publish")
            }
        }.padding(.horizontal, 18).padding(.vertical, 12)
    }

    private var editorMenu: some View {
        Menu {
            if !drafts.isEmpty {
                Menu(L("草稿")) {
                    ForEach(drafts) { entry in
                        Button { load(entry.id) } label: {
                            if entry.id == draftID { Label(entry.title, systemImage: "checkmark") }
                            else { Text(verbatim: entry.title) }
                        }.disabled(entry.id == draftID)
                    }
                }
                Divider()
            }
            if !showingApplication {
                Button(L("预览 Gradio 应用"), systemImage: "macwindow", action: toggleApplication)
                    .accessibilityIdentifier("workflow.form")
            }
            Button(L("复制 Codex MCP 配置"), systemImage: "doc.on.doc", action: copyMCP)
        } label: {
            Image(systemName: "ellipsis").frame(width: 30, height: 30)
                .contentShape(Rectangle()).accessibilityLabel(L("更多操作"))
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(busy)
        .help(L("更多操作")).accessibilityIdentifier("workflow.more")
    }

    private var conversation: some View {
        VStack(spacing: 0) {
            if turns.isEmpty && document.isEmpty && !showingApplication && !busy {
                Spacer(minLength: 12)
                Text(L("描述要做的研究工具"))
                    .font(.system(size: 23, weight: .semibold))
                    .multilineTextAlignment(.center).padding(.bottom, 18)
            } else {
                messages
            }
            if editable {
                WorkspaceComposer(
                    editor: ComposerEditor(text: $instruction, placeholder: L(document.isEmpty ? "描述输入、处理方式和预期结果…" : "想制作或修改什么？"),
                        contextID: draftID, onSend: author, onChange: {}, onEscape: {},
                        onSelectMention: { false }, onNavigateMention: { _ in false }),
                    editorIdentifier: "workflow.chat", modelsLocked: busy, canSend: canSend,
                    sendTitle: L("发送构建指令"), sendIdentifier: "workflow.send"
                ) {
                    if !trialFiles.isEmpty { attachments }
                } leading: {
                    ChatAttachmentMenu {
                        Button(L("添加测试文件或文件夹…"), systemImage: "paperclip", action: chooseTrialFiles).disabled(busy)
                    }.accessibilityIdentifier("workflow.attachments")
                } capacity: {
                    EmptyView()
                } stop: {
                    EmptyView()
                }
                .padding(.horizontal, 12).padding(.top, 3).padding(.bottom, 10)
            }
            if turns.isEmpty && document.isEmpty && !showingApplication && !busy {
                Spacer(minLength: 12)
            }
        }.background(Ink.canvas)
    }

    private var messages: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if turns.isEmpty && !document.isEmpty {
                        Text(document.string("description")).font(.callout).foregroundStyle(Ink.muted)
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    }
                    ForEach(turns) { turn in
                        if turn.user {
                            Text(turn.text).font(.body).textSelection(.enabled)
                                .padding(.horizontal, 14).padding(.vertical, 10)
                                .background(Ink.composer, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                                .frame(maxWidth: .infinity, alignment: .trailing)
                        } else {
                            MarkdownReply(text: turn.text).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    Color.clear.frame(height: 1).id("author.bottom")
                }.padding(16)
            }.onChange(of: turns.count) { _, _ in reader.scrollTo("author.bottom", anchor: .bottom) }
        }
    }

    private var attachments: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(trialFiles, id: \.path) { attachment in
                    HStack(spacing: 6) {
                        Image(systemName: attachment.hasDirectoryPath ? "folder" : "doc.text")
                            .foregroundStyle(Ink.muted).accessibilityHidden(true)
                        Text(attachment.lastPathComponent).lineLimit(1).truncationMode(.middle)
                            .frame(maxWidth: 145).help(attachment.lastPathComponent)
                        Button { trialFiles.removeAll { $0.path == attachment.path } } label: {
                            Image(systemName: "xmark").font(.caption).frame(width: 22, height: 26)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(busy)
                        .accessibilityLabel(L("移除附件") + " · " + attachment.lastPathComponent)
                    }.font(.callout).padding(.leading, 10).padding(.trailing, 4).padding(.vertical, 2)
                        .background(Ink.selected.opacity(0.6), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 12).padding(.top, 10)
    }

    private var workspace: some View {
        VStack(spacing: 0) {
            if lastTrial.string("status") == "failed" {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    let failure = lastTrial.object("failure")
                    let title = failure.object("step").string("title")
                    Label([title, failure.string("error")].filter { !$0.isEmpty }.joined(separator: " · "),
                          systemImage: "exclamationmark.circle")
                        .lineLimit(3).font(.caption).foregroundStyle(.orange).textSelection(.enabled)
                    Spacer(minLength: 4)
                    Button(L("修复这次失败")) {
                        if instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            instruction = L("请根据本次试跑的实际报错修复工具")
                        }
                        author()
                    }.buttonStyle(.link).disabled(busy || !editable)
                }.padding(.horizontal, 14).padding(.vertical, 10)
            }
            if showingApplication {
                if let appURL {
                    WorkflowGradioWebView(url: appURL, password: appPassword)
                        // A revised preview may be served on the same loopback port.
                        .id(appDigest).frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    Group {
                        if busy { ProgressView().controlSize(.small) }
                        else { Label(L("描述你想在界面中完成的操作"), systemImage: "macwindow") }
                    }.foregroundStyle(Ink.muted).frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else if document.isEmpty {
                Image(systemName: "point.3.connected.trianglepath.dotted")
                    .font(.system(size: 34, weight: .light)).foregroundStyle(Ink.muted.opacity(0.6))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityLabel(L("流程画布"))
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        resultPanel
                        DisclosureGroup(L("流程画布"), isExpanded: $diagramExpanded) {
                            WorkflowGraphEditor(document: document, editable: false, revision: draft.int("revision"),
                                save: { _ in }, verticalLayout: false,
                                onSelection: { selectedNode = $0 }, requestedSelection: selectedNode)
                                .id(draftID).frame(minHeight: 235).padding(.top, 10)
                        }.accessibilityIdentifier("workflow.diagram")
                    }
                    .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: .infinity)
            }
        }.background(Ink.sidebar)
    }

    private var resultPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            if editable {
                HStack(spacing: 12) {
                    Button(L("试跑"), action: testFile).buttonStyle(StudioButton()).disabled(busy)
                        .accessibilityIdentifier("workflow.preview")
                    Button(L("验证样例"), action: testExample).buttonStyle(.link).disabled(busy)
                    Spacer(minLength: 2)
                    if !verification.objects("cases").isEmpty {
                        let cases = verification.objects("cases")
                        let count = cases.filter { $0["passed"] as? Bool == true }.count
                        Label("\(count) / \(cases.count)", systemImage: count == cases.count ? "checkmark.circle" : "exclamationmark.circle")
                            .font(.caption.monospacedDigit()).foregroundStyle(Ink.muted).help(L("验证样例"))
                    }
                }
                if !document.object("inputs").isEmpty {
                    DisclosureGroup(L("试跑参数"), isExpanded: $inputsExpanded) {
                        WorkflowInputFields(ports: document.object("inputs"), fields: $fields, files: $files, flags: $flags)
                            .padding(.top, 10).disabled(busy)
                    }
                }
                Divider()
            }
            ForEach(Array(preview.objects("images").enumerated()), id: \.offset) { _, image in
                if let data = Data(base64Encoded: image.string("image")), let decoded = NSImage(data: data) {
                    Text(document.object("outputs").object(image.string("imagePort")).object("schema").string("description", image.string("imagePort")))
                        .font(.caption.weight(.medium))
                    Image(nsImage: decoded).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 9))
                }
            }
            if !preview.isEmpty {
                let inputs = preview.objects("checks").last?.object("inputs") ?? [:]
                MarketRunPreview(outputs:preview.object("summary"),inputs:inputs,workflow:document)
            }
            ForEach(Array(verification.objects("cases").filter { $0["passed"] as? Bool != true }.enumerated()), id: \.offset) { _, entry in
                Text(entry.string("error", L("验证样例有未通过的检查项"))).font(.caption).foregroundStyle(.orange)
            }
        }
    }

    private func author() {
        guard canSend else { return }
        let captured = instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        let path = pastedFile(in: captured)
        let request = path.map { captured.replacingOccurrences(of: $0.path, with: $0.lastPathComponent) } ?? captured
        let history = turns.suffix(10).map { ["role": $0.user ? "user" : "assistant", "text": String($0.text.prefix(1500))] }
        turns.append(Turn(user: true, text: request))
        instruction = ""
        perform {
            if let path { addTrialFiles([path]) }
            let trial = captured.range(of: #"^(?:请|帮我)?\s*(?:试跑|跑一下|测试一下|用.{0,180}试跑|test this\b|run this\b)"#,
                                       options: [.regularExpression, .caseInsensitive]) != nil || path?.path == captured
            if !trialFiles.isEmpty, !draftID.isEmpty, trial, lastTrial.string("status") != "failed" {
                showingApplication = false
                closeApplication()
                try await runTrial()
                turns.append(Turn(user: false, text: L("已用文件试跑，右侧可查看处理结果。")))
                return
            }
            var args: [String: Any] = ["instruction": request, "history": history]
            args["trialPaths"] = trialFiles.map(\.path)
            args["trialParameters"] = trialParameters
            if gradio { args["interface"] = "gradio" }
            if !draftID.isEmpty {
                args["id"] = draftID
                args["revision"] = draft.int("revision")
                args["selectedNode"] = selectedNode
            }
            let result = try await model.call("marketAuthor", args, timeout: 300)
            if !result.object("draft").isEmpty {
                draft = result.object("draft")
                compactWorkspace = true
                gradio = document.string("interface") == "gradio"
                if result["presentationOnly"] as? Bool != true {
                    verification = result.object("verification")
                    preview = result.object("trial")
                    diagramExpanded = preview.isEmpty
                }
                await reloadDrafts()
                await reloadTrial()
            }
            let reply = result.string("message", L("草稿已更新，可在右侧查看流程或添加数据试跑。"))
            turns.append(Turn(user: false, text: reply))
            if showingApplication && !result.object("draft").isEmpty { try await launchApplication() }
        }
    }

    private func pastedFile(in text: String) -> URL? {
        let quoted = text.range(of: #"["'“‘]/[^"'”’\r\n]+["'”’]"#, options: .regularExpression)
        let candidate = quoted.map { String(text[$0].dropFirst().dropLast()) } ?? text
        guard candidate.hasPrefix("/") else { return nil }
        var directory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: candidate, isDirectory: &directory) else { return nil }
        return URL(fileURLWithPath: candidate, isDirectory: directory.boolValue)
    }

    private func chooseTrialFiles() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        guard panel.runModal() == .OK else { return }
        addTrialFiles(panel.urls)
    }

    private func addTrialFiles(_ urls: [URL]) {
        for url in urls where trialFiles.count < 12 && !trialFiles.contains(where: { $0.path == url.path }) {
            trialFiles.append(url)
        }
    }

    private func load(_ id: String) {
        perform {
            draft = try await model.call("marketReadDraft", ["id": id])
            gradio = document.string("interface") == "gradio"
            selectedNode = ""; verification = [:]; released = [:]; preview = [:]; lastTrial = [:]
            compactWorkspace = true; diagramExpanded = true; inputsExpanded = false
            closeApplication(); showingApplication = false; trialFiles = []
            turns = []; fields = [:]; files = [:]; flags = [:]
            await reloadTrial()
        }
    }

    private func reloadDrafts() async {
        if let result = try? await model.call("marketDrafts") {
            drafts = result.objects("drafts").map { Entry(raw: $0) }
        }
    }

    private func testExample() {
        perform { verification = try await model.call("marketTestDraft", ["id": draftID], timeout: 180) }
    }

    private func testFile() {
        perform {
            do { try await runTrial() }
            catch { inputsExpanded = true; throw error }
        }
    }

    private var trialParameters: [String: Any] {
        var result: [String: Any] = [:]
        for (key, text) in fields {
            let ports = document.object("inputs")
            if let value = try? WorkflowInputFields.values(ports: [key: ports.object(key)], fields: [key: text], files: [:], flags: flags) {
                result[key] = value[key]
            }
        }
        for (key, flag) in flags { result[key] = flag }
        return result
    }

    private func reloadTrial() async {
        let id = draftID
        let revision = draft.int("revision")
        guard !id.isEmpty, let trial = try? await model.call("marketLastTrial", ["id": id]),
              id == draftID, revision == draft.int("revision") else { return }
        lastTrial = trial
    }

    private func runTrial() async throws {
        compactWorkspace = true
        var args: [String: Any] = ["id": draftID, "revision": draft.int("revision")]
        if !trialFiles.isEmpty && files.isEmpty {
            args["inputs"] = trialParameters
            args["paths"] = trialFiles.map(\.path)
        } else {
            args["inputs"] = try WorkflowInputFields.values(ports: document.object("inputs"), fields: fields, files: files, flags: flags)
            args["files"] = files
        }
        do {
            preview = try await model.call("marketPreviewDraft", args, timeout: 225)
            diagramExpanded = false; inputsExpanded = false
        }
        catch {
            await reloadTrial()
            throw error
        }
        await reloadTrial()
    }

    private func publish() {
        perform {
            let category = document.string("task").hasPrefix("microscopy/") ? "图像分析" : "科研工具"
            let result = try await model.call("marketPublishDraft", ["id": draftID, "revision": draft.int("revision"),
                "agentCategory": category], timeout: 180)
            released = result.object("ref"); verification = result.object("verification")
            turns.append(Turn(user: false, text: L("工具已保存。普通聊天会按任务和附件选择可用工具。")))
            await onPublished()
        }
    }

    private func toggleApplication() {
        showingApplication.toggle()
        if !showingApplication { closeApplication(); return }
        gradio = true
        compactWorkspace = !draftID.isEmpty
        if !draftID.isEmpty { perform { try await launchApplication() } }
    }

    private func launchApplication() async throws {
        if editable && document.string("interface") != "gradio" {
            var updated = document
            updated["interface"] = "gradio"
            draft = try await model.call("marketSaveDraft", ["workflow": updated, "id": draftID, "revision": draft.int("revision")])
        }
        let args: [String: Any] = editable ? ["id": draftID, "revision": draft.int("revision")] : ["workflow": released]
        let value = try await model.call("marketLaunchApp", args, timeout: 30)
        let digest = value.string("digest")
        guard active, showingApplication else {
            _ = try? await model.call("marketStopApp", ["digest": digest])
            return
        }
        appDigest = digest
        appPassword = value.string("password")
        appURL = URL(string: value.string("url"))
    }

    private func closeApplication() {
        let digest = appDigest
        appURL = nil; appPassword = ""; appDigest = ""
        if !digest.isEmpty { Task { _ = try? await model.call("marketStopApp", ["digest": digest]) } }
    }

    private func copyMCP() {
        perform {
            let config = try await model.call("marketMCPConfig")
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(config.string("toml"), forType: .string)
            turns.append(Turn(user: false, text: L("已复制当前工作流库的 MCP 配置。")))
        }
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true; issue = ""
        Task {
            defer { busy = false }
            do { try await operation() }
            catch { issue = error.localizedDescription }
        }
    }
}
