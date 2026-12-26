import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct MarketResultActions: View {
    @EnvironmentObject private var model: WorkspaceModel
    let message: Entry
    let sessionID: String
    let width: CGFloat
    @State private var feedback: String?
    @State private var busy = false
    @State private var preview: [String:Any]?
    @State private var previewImage: NSImage?
    @State private var previewError: String?
    @State private var previewAttempt = 0
    @State private var particleMetricsVisible = false
    @State private var expanded = false
    @State private var choosing = false
    @State private var makingMethod = false
    @State private var evidence: MethodEvidenceInput?
    @State private var destinations: [String: Any] = [:]
    private typealias Target = ResearchEvidenceRequest.Target
    @State private var project: Target = .choose
    @State private var record: Target = .choose
    @State private var projectName = ""
    @State private var recordName = ""
    @State private var loadID = UUID()

    private var result: [String: Any] { message.raw.object("marketResult") }
    private var isSample: Bool { (preview?.string("origin") ?? result.string("origin")) == "example" }
    private var savedRecord: [String: Any] { result.object("savedRecord") }
    private var projects: [Entry] { destinations.objects("projects").map { Entry(raw: $0) } }
    private var records: [Entry] { destinations.objects("records").map { Entry(raw: $0) } }
    private var imageOutput: [String:Any]? {
        guard result.string("presentation") != "data" else{return nil}
        let edited=result.object("edit").string("port")
        return result.objects("ports").first { item in
            (edited.isEmpty || item.string("port")==edited) &&
            ["png","jpg","jpeg","tif","tiff","webp","bmp"].contains(URL(fileURLWithPath:item.string("name")).pathExtension.lowercased())
        }
    }
    private var imageKey:String { "workflow-preview:"+result.string("receipt")+":"+(imageOutput?.string("port") ?? "") }

    private var inset: CGFloat { width < 380 ? 10 : 14 }
    private var contentWidth: CGFloat {
        let available=max(1,width-inset*2)
        guard let output=imageOutput,output.int("width")>0,output.int("height")>0 else {return available}
        let ratio=CGFloat(output.int("width"))/CGFloat(output.int("height"))
        return min(available,max(250,min(CGFloat(output.int("width")),560*ratio)))
    }

    private func imageHeight(_ output:[String:Any])->CGFloat {
        let width = contentWidth
        let pixels=CGSize(width:output.int("width"),height:output.int("height"))
        if pixels.width>0 && pixels.height>0 {return min(750,width*pixels.height/pixels.width)}
        // Earlier STEM runs carry the original sensor size in the summary.
        // Restore the thumbnail's slot before the archived image is decoded.
        if output.string("name")=="stem-analysis.png" {
            let summary=result.object("preview").object("summary")
            let w=CGFloat(summary.int("width_px")),h=CGFloat(summary.int("height_px"))
            if w>0 && h>0 {
                let scale=min(1,620/max(w,h))
                let w=(w*scale).rounded(),h=(h*scale).rounded()
                let layout=result.object("edit").object("style").string("layout","side_by_side")
                return min(750,width*(layout=="side_by_side" ? (h+51)/(2*w+27) : h/w))
            }
        }
        return min(500,width*0.58)
    }

    private func editOutput(_ port: String) {
        guard sessionID == model.selectedID,!model.currentChatRunning,!port.isEmpty else {return}
        model.focusWorkflowResult("workflow-result:"+message.id+":"+port)
    }

    private var isMeasuredSTEM:Bool {
        result.object("workflow").string("id")=="nexo/stem-columns" && !isSample && !result.string("sourceFileId").isEmpty
    }
    private func openImage(_ port:String) {
        Task {
            do {
                let file=try await model.call("marketImageLocation",["id":sessionID,"messageId":message.id,"port":port])
                guard !file.string("path").isEmpty,NSWorkspace.shared.open(URL(fileURLWithPath:file.string("path"))) else{throw CocoaError(.fileReadUnknown)}
            }catch{feedback=error.localizedDescription}
        }
    }
    private var header: some View {
        let title = isMeasuredSTEM ? "STEM 原子列与取向" : L(preview?.string("title") ?? result.string("title", L("处理结果")))
        return HStack(alignment:.center,spacing:8) {
            Text(title).font(.system(size:13,weight:.semibold))
                .lineLimit(2).help(title).accessibilityAddTraits(.isHeader)
            if isSample {
                Label(L("样例试跑"),systemImage:"testtube.2").font(.caption).foregroundStyle(Ink.muted)
                    .fixedSize(horizontal:true,vertical:false)
            }
            Spacer(minLength:4)
            Button { expanded.toggle() } label: {
                HStack(spacing:5) {
                    if width >= 420 { Text(L("运行详情")) }
                    Image(systemName:expanded ? "chevron.up" : "chevron.down")
                        .font(.system(size:10,weight:.semibold))
                }
                .font(.system(size:12)).frame(minWidth:28,minHeight:28).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(Ink.muted)
            .fixedSize().help(L("运行详情")).accessibilityLabel(L("运行详情"))
            .accessibilityValue(L(expanded ? "已展开" : "已收起"))
            .accessibilityIdentifier("market.result.details")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            let messageText = message.raw.string("text")
            let isEdit = !result.object("edit").isEmpty
            if isEdit, !messageText.isEmpty { Text(verbatim:messageText).font(.callout) }
            if result["particlePreview"] as? Bool == true {
                ParticleResultPreview(sessionID:sessionID,messageID:message.id,width:contentWidth,
                                      onMetricsVisible: { particleMetricsVisible = $0 })
                    .id([sessionID,message.id,result.string("receipt")])
            }
            if let output=imageOutput {
                ZStack {
                    if let image=previewImage ?? PreviewImages.cached(imageKey) {
                        Image(nsImage:image).resizable().scaledToFit()
                            .onTapGesture(count:2) {editOutput(output.string("port"))}
                            .onTapGesture {openImage(output.string("port"))}
                            .help("单击打开大图，双击在聊天中编辑结果").accessibilityLabel(L("工具输出图像"))
                    } else if previewError == nil {ProgressView("正在读取图像…").controlSize(.small)}
                    else {Button("打开原图"){openImage(output.string("port"))}}
                }
                .frame(width:contentWidth,height:imageHeight(output))
                .clipShape(RoundedRectangle(cornerRadius:10))
            }
            let summary=preview?.object("preview") ?? result.object("preview")
            let card=preview?.object("resultCard") ?? result.object("resultCard")
            if !summary.isEmpty || !card.isEmpty || (preview != nil && (messageText.isEmpty || isEdit)) {
                MarketRunPreview(outputs:summary,inputs:preview?.object("inputs") ?? result.object("inputs"),
                                 workflow:preview?.object("workflow") ?? result.object("workflow"),
                                 resultCard:card,openSource:{evidence=MethodEvidenceInput(id:$0)},
                                 originalMessage:isEdit ? "" : messageText,receipt:result.string("receipt"),
                                 showsCompactSummary: !particleMetricsVisible || summary.count > 1, externalDetails:expanded)
            } else if !isEdit, !messageText.isEmpty {
                MarkdownReply(text:messageText)
                if expanded {
                    MarketRunPreview(outputs:[:],inputs:result.object("inputs"),workflow:result.object("workflow"),
                                     receipt:result.string("receipt")).runDetails
                }
            } else if previewError == nil && imageOutput == nil {
                ProgressView().controlSize(.small)
            }
            if isMeasuredSTEM {
                Text("候选原子列与二维取向仅用于初筛。尺度沿用源文件标定，需独立复核晶相。FFT 重建为频域处理结果，不能替代原始像素。").font(.caption).foregroundStyle(Ink.muted)
            }
            if expanded {
                let version=result.object("workflow").string("version")
                if !version.isEmpty {
                    Text(verbatim:"v"+version).font(.caption).foregroundStyle(Ink.muted).textSelection(.enabled)
                }
                let digest=result.object("inputs").object("file").string("sha256")
                if !digest.isEmpty, imageOutput != nil, !isSample {
                    Text(verbatim:"SHA-256 "+digest).textSelection(.enabled).font(.caption2)
                }
            }
            if !result.object("savedPreferences").isEmpty {
                Label(L("已更新工具偏好"),systemImage:"checkmark").font(.caption).foregroundStyle(Ink.muted)
            }
            if let previewError {
                Text(previewError).font(.caption).foregroundStyle(Ink.muted)
                Button(L("重试")) { previewAttempt += 1 }.buttonStyle(.plain)
            }
            Divider().opacity(0.65)
            actions
            if makingMethod {
                MethodFromRunSheet(sessionID:sessionID,messageID:message.id,cancel:{makingMethod=false}) { session in
                    makingMethod=false
                    if model.selectedID==sessionID {model.apply(session)}
                }.environmentObject(model)
            }
            if choosing { destinationPicker }
            if let feedback { Text(feedback).font(.caption).foregroundStyle(Ink.muted) }
        }
        .frame(width:contentWidth,alignment:.leading)
        .padding(.horizontal,inset).padding(.vertical,10)
        .background(Ink.surface,in:RoundedRectangle(cornerRadius:14,style:.continuous))
        .overlay(RoundedRectangle(cornerRadius:14,style:.continuous).strokeBorder(Ink.line,lineWidth:0.75))
        .sheet(item:$evidence) { source in
            MethodEvidenceSheet(sessionID:sessionID,messageID:message.id,port:source.id).environmentObject(model)
        }
        .task(id: [sessionID,message.id,result.string("receipt"),String(previewAttempt)]) {
            previewError=nil
            let cached=PreviewImages.cached(imageKey)
            previewImage=cached
            if preview != nil && (imageOutput == nil || cached != nil) {return}
            do {
                var value=try await model.call("marketResultPreview",["id":sessionID,"messageId":message.id,"includeImage":imageOutput != nil && cached == nil])
                guard !Task.isCancelled else{return}
                if let encoded=value.removeValue(forKey:"image") as? String,let data=Data(base64Encoded:encoded) {
                    previewImage=PreviewImages.load(data,key:imageKey,pixels:1440)
                }
                if let output=imageOutput,previewImage == nil {
                    let file=try await model.call("marketImageLocation",["id":sessionID,"messageId":message.id,"port":output.string("port")],timeout:12)
                    guard !Task.isCancelled else{return}
                    previewImage=PreviewImages.load(file.string("path"),pixels:1440)
                    if previewImage==nil {previewError="预览解码失败，可打开原图或重试。"}
                }
                preview=value
            } catch {
                if !Task.isCancelled {previewError=error.localizedDescription}
            }
        }
        .onDisappear{previewImage=nil}
    }

    @ViewBuilder private var recordAction:some View {
        if savedRecord.isEmpty {
            Button {
                choosing.toggle()
                if choosing { loadDestinations() }
            } label: { Label(L("写入实验记录"), systemImage: "book.closed") }
            .buttonStyle(.plain).foregroundStyle(Ink.accent).disabled(busy || model.currentChatRunning)
            .accessibilityIdentifier("market.result.chooseRecord")
        } else {
            Button {
                let target = savedRecord
                Task {
                    do {
                        try await model.openResearchRecord(projectID:target.string("projectId"),recordID:target.string("id"),
                                                          runReceipt:result.string("receipt"),from:.chat(sessionID))
                    } catch { feedback = error.localizedDescription }
                }
            } label: { Label(savedRecord.string("title",L("查看实验记录")),systemImage:"book.closed.fill").lineLimit(1) }
            .buttonStyle(.plain).foregroundStyle(Ink.accent).help(L("查看已写入的实验记录"))
        }
    }

    private var canCreateMethod: Bool {
        !StoreConfiguration.enabled && result.object("edit").isEmpty
    }

    private var previousReceipt: String? {
        guard !StoreConfiguration.enabled,let previous=result.object("edit")["parent"] as? String,
              model.messages.contains(where:{$0.raw.object("marketResult").string("receipt")==previous})
        else {return nil}
        return previous
    }

    private var actions: some View {
        let ports = result.objects("ports")
        // Dedicated extension runs start from a method. For ordinary conversations
        // keep the derivation command alongside the other secondary actions.
        let directMethod = canCreateMethod && message.raw.string("runId").isEmpty
        return HStack(spacing:10) {
            recordAction
            Spacer(minLength:0)
            if directMethod {
                Button { makingMethod=true } label: {
                    Label(L("建立方法"),systemImage:"point.3.connected.trianglepath.dotted").labelStyle(.iconOnly)
                        .frame(width:26,height:26).contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(model.currentChatRunning).help(L("用这次分析建立方法"))
                    .accessibilityLabel(L("用这次分析建立方法")).accessibilityIdentifier("market.result.createMethod")
            }
            if !StoreConfiguration.enabled,let output=imageOutput {
                Button {
                    Task {
                        do {
                            let file=try await model.call("marketImageLocation",["id":sessionID,"messageId":message.id,"port":output.string("port")])
                            if !file.string("path").isEmpty {NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath:file.string("path"))])}
                        } catch {feedback=error.localizedDescription}
                    }
                } label:{ Image(systemName:"folder").frame(width:26,height:26).contentShape(Rectangle()) }
                .buttonStyle(.plain).help(L("在 Finder 中显示")).accessibilityLabel(L("在 Finder 中显示"))
            }
            exportAction
            if !ports.isEmpty || (canCreateMethod && !directMethod) || previousReceipt != nil {
                Menu {
                    if ports.count == 1, let output=ports.first {
                        Button(L("在聊天中编辑"),systemImage:"pencil") {editOutput(output.string("port"))}
                            .disabled(sessionID != model.selectedID || model.currentChatRunning)
                            .accessibilityIdentifier("market.result.edit")
                    } else if !ports.isEmpty {
                        Menu(L("在聊天中编辑"),systemImage:"pencil") {
                            ForEach(ports.map{Entry(raw:$0.merging(["id":$0.string("port")]){$1})}) { entry in
                                Button(entry.raw.string("name",entry.id)) {editOutput(entry.id)}
                            }
                        }.disabled(sessionID != model.selectedID || model.currentChatRunning)
                            .accessibilityIdentifier("market.result.edit")
                    }
                    if canCreateMethod && !directMethod {
                        Button(L("建立方法"),systemImage:"point.3.connected.trianglepath.dotted"){makingMethod=true}
                            .disabled(model.currentChatRunning).accessibilityIdentifier("market.result.createMethod")
                    }
                    if let previous=previousReceipt {
                        Button(L("查看编辑前的运行"),systemImage:"clock.arrow.circlepath"){model.showPreviousMethodRun(previous)}
                    }
                } label: {
                    Image(systemName:"ellipsis").frame(width:26,height:26).contentShape(Rectangle())
                }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .help(L("更多操作")).accessibilityLabel(L("更多操作")).accessibilityIdentifier("market.result.more")
            }
        }.font(.system(size:12,weight:.medium)).foregroundStyle(Ink.muted)
    }

    private var exportAction: some View {
        let outputs = result.objects("ports").compactMap { item -> Entry? in
            item.string("name").isEmpty ? nil : Entry(raw:item.merging(["id":item.string("port")]) { _,new in new })
        }
        return Group {
            if outputs.isEmpty {
                Button { save(name:"agent-result.json") } label: { exportLabel }
                    .buttonStyle(.plain).help(L("完整结果（JSON）"))
            } else {
                Menu {
                    ForEach(outputs) { output in
                        Button(output.raw.string("name")) { save(name:output.raw.string("name"),port:output.id) }
                    }
                    Button(L("完整结果（JSON）")) { save(name:"agent-result.json") }
                } label: { exportLabel }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).help(L("导出"))
            }
        }.fixedSize().disabled(busy || model.currentChatRunning)
            .accessibilityLabel(L("导出")).accessibilityIdentifier("market.result.export")
    }

    private var exportLabel: some View {
        HStack(spacing:5) {
            Image(systemName:"arrow.down.to.line")
            if width >= 420 { Text(L("导出")) }
        }.frame(minWidth:26,minHeight:26).contentShape(Rectangle())
    }

    private var canAttach: Bool {
        guard project != .choose, record != .choose else { return false }
        return (project != .create || !projectName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            && (record != .create || !recordName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    private var destinationPicker: some View {
        VStack(alignment: .leading, spacing: 6) {
            if destinations.isEmpty {
                if busy { ProgressView().controlSize(.small) }
                else { Button(L("重试")) { loadDestinations() } }
            } else {
                if destinations["fixedProject"] as? Bool == true {
                    Text(projects.first?.title ?? "").font(.caption)
                } else if !projects.isEmpty {
                    Picker(L("数据库"), selection: Binding(get: { project }, set: selectProject)) {
                        Text(L("选择数据库")).tag(Target.choose)
                        ForEach(projects) { Text($0.title).tag(Target.existing($0.id)) }
                        Text(L("新建数据库…")).tag(Target.create)
                    }
                }
                if project == .create {
                    TextField(L("新数据库名称"), text: $projectName).textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("market.result.newProject")
                }
                if project != .choose, project != .create, !records.isEmpty {
                    Picker(L("实验记录"), selection: $record) {
                        Text(L("选择实验记录")).tag(Target.choose)
                        ForEach(records) { Text($0.title).tag(Target.existing($0.id)) }
                        Text(L("新建实验记录…")).tag(Target.create)
                    }
                }
                if record == .create {
                    TextField(L("新记录名称"), text: $recordName).textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("market.result.newRecord")
                }
                HStack {
                    Button(L("取消")) { choosing = false; feedback = nil }
                    Button(record == .create ? L("创建并写入") : L("写入")) { attach() }
                        .disabled(!canAttach).accessibilityIdentifier("market.result.confirmRecord")
                }
            }
        }.controlSize(.small).frame(maxWidth: 350, alignment: .leading).disabled(busy)
    }

    private func selectProject(_ target: Target) {
        project = target
        if case .existing(let id) = target { loadDestinations(projectID: id) }
        else { record = target == .create ? .create : .choose }
    }

    private func loadDestinations(projectID: String = "") {
        let request = UUID()
        loadID = request
        busy = true
        feedback = nil
        Task {
            defer { if loadID == request { busy = false } }
            do {
                var args = ["id": sessionID, "messageId": message.id]
                if !projectID.isEmpty { args["project_id"] = projectID }
                let response = try await model.call("marketResultDestinations", args)
                guard loadID == request, model.selectedID == sessionID else { return }
                destinations = response
                let selected = response.string("projectId")
                if selected.isEmpty, projects.count == 1 {
                    loadDestinations(projectID: projects[0].id)
                    return
                }
                project = selected.isEmpty ? (projects.isEmpty ? .create : .choose) : .existing(selected)
                let suggested = response.string("suggestedRecord")
                record = suggested.isEmpty ? (project != .choose && records.isEmpty ? .create : .choose) : .existing(suggested)
                if recordName.isEmpty { recordName = L(result.string("title")) }
            } catch {
                if loadID == request { destinations = [:]; feedback = error.localizedDescription }
            }
        }
    }

    private func attach() {
        guard !busy, canAttach, model.selectedID == sessionID else { return }
        var args: [String:Any] = ["id": sessionID, "messageId": message.id]
        switch project {
        case .choose: return
        case .existing(let id): args["project_id"] = id
        case .create: args["newProjectName"] = projectName.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        busy = true
        feedback = nil
        Task {
            defer { busy = false }
            do {
                let notebook = model.notebook
                switch record {
                case .choose: return
                case .create: args["newRecordName"] = recordName.trimmingCharacters(in: .whitespacesAndNewlines)
                case .existing(let id):
                    guard let target = records.first(where: { $0.id == id }) else { return }
                    var revision = target.raw.int("revision")
                    if notebook.projectID == args["project_id"] as? String, notebook.selectedID == id, notebook.dirty {
                        guard !notebook.busy, notebook.revision == revision else {
                            throw NSError(domain: "Notebook", code: 1, userInfo: [NSLocalizedDescriptionKey: L("实验记录正在保存，请重新选择后写入")])
                        }
                        try await notebook.save()
                        guard notebook.projectID == args["project_id"] as? String, notebook.selectedID == id else { return }
                        revision = notebook.revision
                    }
                    args["record_id"] = id
                    args["expected_revision"] = revision
                }
                guard model.selectedID == sessionID else { return }
                let response = try await model.call("marketSaveResultToRecord", args)
                let saved = response.object("savedRecord")
                choosing = false
                if model.selectedID == sessionID {
                    var messages = model.workspace.objects("messages")
                    if let index = messages.firstIndex(where: { $0.string("id") == message.id }) {
                        var currentResult = messages[index].object("marketResult")
                        currentResult["savedRecord"] = saved
                        messages[index]["marketResult"] = currentResult
                        model.workspace["messages"] = messages
                    }
                }
                if notebook.projectID == saved.string("projectId") {
                    if notebook.selectedID == saved.string("id") && !notebook.dirty && !notebook.busy {
                        notebook.accept(response.object("record"))
                    }
                    try await notebook.load()
                }
                if project == .create { try await model.refreshResearchProjects() }
            } catch { feedback = error.localizedDescription }
        }
    }

    private func save(name: String, port: String? = nil) {
        let picker = NSSavePanel()
        picker.nameFieldStringValue = name
        guard picker.runModal() == .OK, let file = picker.url else { return }
        var args = ["id": sessionID, "messageId": message.id, "path": file.path]
        if let port { args["port"] = port }
        busy = true
        Task {
            defer { busy = false }
            do {
                if StoreConfiguration.enabled {
                    args.removeValue(forKey:"path")
                    let result=try await model.call("marketReadResultExport",args)
                    try await MarketResultFile.write(result,to:file)
                } else {
                    _ = try await model.call("marketExportResult", args)
                }
                feedback = String(format: L("已保存 %@"), file.lastPathComponent)
            } catch {
                feedback = error.localizedDescription
            }
        }
    }
}

enum MarketResultFile {
    static func write(_ result:[String:Any],to file:URL) async throws {
        guard let bytes=Data(base64Encoded:result.string("base64")) else {throw CocoaError(.fileReadCorruptFile)}
        let access=file.startAccessingSecurityScopedResource()
        defer {if access {file.stopAccessingSecurityScopedResource()}}
        try await Task.detached {try bytes.write(to:file,options:.atomic)}.value
    }
}

struct MarketArchivedEvidence: View {
    let run: [String: Any]

    private func formatted(_ value: Any) -> String {
        if let string = value as? String { return string }
        guard let bytes = try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys, .fragmentsAllowed]) else { return "" }
        return String(decoding: bytes, as: UTF8.self)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            let outputs = run.object("outputs")
            let sample = run.string("origin") == "example"
            if sample { Label(L("样例试跑"), systemImage: "testtube.2").font(.caption) }
            let preview = MarketRunPreview(outputs:outputs,inputs:[:],workflow:run.object("workflow"),resultCard:run.object("resultCard"),showsDetails:false)
            preview
            DisclosureGroup(L("输入、参数与运行凭据")) {
                VStack(alignment: .leading, spacing: 8) {
                    preview.runDetails
                    if sample { Text(String(format: L("内置样例 · %@"), run.string("exampleId"))) }
                    ForEach(run.object("inputs").keys.sorted(), id: \.self) { port in
                        let input = run.object("inputs").object(port)
                        if let value = run.object("parameters")[port] { Text(port + " · " + formatted(value)) }
                        else if !input.string("name").isEmpty { Text(port + " · " + input.string("name")) }
                        Text(input.string("sha256")).font(.caption2.monospaced()).foregroundStyle(Ink.muted)
                    }
                    ForEach(["agent", "workflow"], id: \.self) { key in
                        let pin = run.object(key)
                        if !pin.isEmpty {
                            Text(pin.string("id") + " · v" + pin.string("version"))
                            Text(pin.string("digest")).font(.caption2.monospaced()).foregroundStyle(Ink.muted)
                        }
                    }
                    if run.string("origin") == "legacy" { Text(L("旧版凭据中的部分来源或参数只有指纹。")).foregroundStyle(Ink.muted) }
                    Text(String(format: L("运行 %@"), run.string("receipt"))).font(.caption.monospaced())
                    Text(String(format: L("输出 SHA-256 %@"), run.string("resultDigest"))).font(.caption2.monospaced()).foregroundStyle(Ink.muted)
                }.font(.caption).padding(.top, 6)
            }
        }.frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }
}

struct MarketParameterForm: View {
    @EnvironmentObject private var model: WorkspaceModel
    let ports: [String: Any]
    var configuration: [String: Any] = [:]
    var sampleText = ""
    var buttonTitle = "运行参数"
    var iconOnly = false
    var inputOrder: [String] = []
    var propertyOrder: [String:[String]] = [:]
    @State private var showing=false
    @State private var loadedDefaults: [String: String] = [:]
    @State private var fields: [String: String] = [:]
    @State private var files: [String: String] = [:]
    @State private var flags: [String: Bool] = [:]
    @State private var error = ""

    var body: some View {
        VStack(alignment:.leading,spacing:4) {
        Button { if showing {showing=false} else {Task { await openForm() }} } label: {
            if iconOnly {
                Image(systemName:"slider.horizontal.3").frame(width:24,height:24)
            } else { Text(L(buttonTitle)) }
        }.buttonStyle(.link).font(.caption).help(L(buttonTitle)).accessibilityLabel(L(buttonTitle))
            .accessibilityIdentifier("market.run.ownInputs").disabled(model.interactionBusy)
            if showing {
                VStack(alignment:.leading,spacing:12) {
                    Text(L("运行参数")).font(.headline)
                    ScrollView {
                        WorkflowInputFields(ports:ports,fields:$fields,files:$files,flags:$flags,
                            configuredFiles:configuration.object("files"),structuredObjects:true,
                            hints:(try? JSONSerialization.jsonObject(with:Data(sampleText.utf8))) as? [String:Any] ?? [:],
                            inputOrder:inputOrder,propertyOrder:propertyOrder).padding(4)
                    }
                    if !error.isEmpty {Text(error).font(.caption).foregroundStyle(.orange).textSelection(.enabled)}
                    HStack {
                        Button(L("取消")) {showing=false}.disabled(model.interactionBusy)
                        Spacer()
                        Button(L("运行"),systemImage:"play.fill",action:run).buttonStyle(StudioButton(primary:true))
                            .disabled(model.interactionBusy).accessibilityIdentifier("market.run.submit")
                    }
                }.padding(10).frame(maxWidth:.infinity).frame(height:205)
            }
        }
    }

    @MainActor private func openForm() async {
        let ref = model.workspace.object("marketAgent").object("ref")
        var defaults = configuration.object("parameters")
        if !ref.isEmpty {
            do {
                let saved = try await model.call("marketToolPreferences", ["ref":ref])
                defaults.merge(saved.object("parameters")) { _, new in new }
            } catch { self.error = error.localizedDescription }
        }
        var display: [String:String] = [:]
        for (name, value) in defaults {
            if ports.object(name).string("type") == "boolean", let flag = value as? Bool {
                display[name] = flag ? "true" : "false"
                flags[name] = flag
            } else if let text = value as? String { display[name] = text }
            else if let number = value as? NSNumber { display[name] = number.stringValue }
        }
        for name in loadedDefaults.keys where display[name] == nil {
            if fields[name] == loadedDefaults[name] { fields.removeValue(forKey:name) }
            if ports.object(name).string("type") == "boolean" { flags.removeValue(forKey:name) }
        }
        for (name,value) in display {
            fields[name] = value
        }
        loadedDefaults = display
        showing = true
    }

    private func run() {
        let session = model.selectedID
        var values: [String: Any] = [:]
        do {
            values = try WorkflowInputFields.values(ports: ports, fields: fields, files: files, flags: flags,
                                                    configuredFiles: configuration.object("files"),structuredObjects:true)
        } catch { self.error = error.localizedDescription; return }
        error = ""
        let args: [String: Any] = ["id": session, "inputs": values, "files": files]
        model.perform {
            do {
                let result = try await model.call("marketRun", args, timeout: 240)
                if model.selectedID == session {
                    model.apply(result)
                    if let last=result.objects("messages").last,last["error"] as? Bool == true {error=last.string("text")}
                    else {showing=false}
                }
            } catch {self.error=error.localizedDescription}
        }
    }
}
