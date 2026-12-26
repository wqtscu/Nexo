import SwiftUI

enum ResearchEvidencePurpose {
    static let choices=[("related","相关文献"),("method","方法参考"),("comparison","结果对照"),("supports","支持证据"),("contradicts","相反证据"),("hypothesis","待验证假设")]
    static func title(_ id:String)->String{choices.first{$0.0==id}?.1 ?? "相关文献"}
}

// A toolbar action cites the visible page, never a stale search hit from a
// different PDF page. Full search chunks are labeled separately from selections.
enum ResearchEvidenceDraft {
    static func pageReference(projectID:String,source:[String:Any],visiblePage:Int)->[String:Any]? {
        let document=source.object("document")
        guard !projectID.isEmpty,!document.string("id").isEmpty,!document.string("sha256").isEmpty,!source.string("indexRevision").isEmpty else{return nil}
        let page=max(1,visiblePage),chunk=source.object("chunk").string("text")
        let normalized=normalize(chunk)
        let matchesPage=[source.string("pageText"),source.string("rawPageText")].contains{normalize($0).contains(normalized)}
        let useChunk=page==max(1,source.int("page")) && normalized.count>=8 && chunk.count<=12000 && matchesPage
        return ["kind":"literature","projectId":projectID,"documentId":document.string("id"),"title":document.string("title"),"sha256":document.string("sha256"),"indexRevision":source.string("indexRevision"),"page":page,"excerpt":useChunk ? chunk:"","_excerptOrigin":useChunk ? "search_chunk":"page_reference"]
    }
    @MainActor static func sourcePreview(_ link:[String:Any],in notebook:NotebookModel) async throws -> [String:Any] {
        var args:[String:Any]=["projectId":link.string("projectId"),"documentId":link.string("documentId"),
                              "page":max(1,link.int("page")),"includeArchived":true]
        if !link.string("sha256").isEmpty {args["expectedSha256"]=link.string("sha256")}
        if !link.string("indexRevision").isEmpty {args["indexRevision"]=link.string("indexRevision")}
        if args["expectedSha256"] == nil && args["indexRevision"] == nil {
            let chunk=link.string("chunkId")
            guard !chunk.isEmpty,!chunk.hasPrefix("page:") else {
                throw NSError(domain:"Evidence",code:2,userInfo:[NSLocalizedDescriptionKey:L("这条旧引用缺少原文版本，请从文献库重新核对后引用。")])
            }
            args["chunkId"]=chunk
        }
        var preview=try await notebook.rpc("literatureSource",args)
        preview["evidenceExcerpt"]=link.string("excerpt")
        preview["pdfAnchor"]=link["pdfAnchor"]
        return preview
    }
    private static func normalize(_ text:String)->String {
        text.precomposedStringWithCompatibilityMapping.replacingOccurrences(of:"\u{00ad}",with:"")
            .replacingOccurrences(of:"-\\s*\\r?\\n\\s*",with:"",options:.regularExpression)
            .replacingOccurrences(of:"\\s+",with:"",options:.regularExpression)
    }
    static func originLabel(_ link:[String:Any])->String {
        switch link.string("_excerptOrigin") {
        case "search_chunk":return "当前检索片段 · 整段引用，并非手选摘录"
        case "page_reference":return "仅引用当前页 · 未附摘录，可取消后在 PDF 中选择原句"
        case "pdf_selection":return "PDF 手选原文 · 保留精确摘录"
        default:return link.string("excerpt").isEmpty ? "页面引用 · 未附摘录":"来源原文片段 · 请核对页码和上下文"
        }
    }
}

struct ResearchEvidenceRequest: Identifiable {
    enum Target: Hashable {
        case choose
        case existing(String)
        case create
    }

    let id = UUID()
    let link: [String:Any]
    var chatProjectID = ""
    var chatRecordID = ""

    func initialProject(in projects: [Entry]) -> String {
        if !chatProjectID.isEmpty {
            return projects.contains { $0.id == chatProjectID } ? chatProjectID : ""
        }
        let collectionID = link.string("projectId")
        let matches = projects.filter { ($0.raw["literatureProjectIds"] as? [String] ?? []).contains(collectionID) }
        if matches.count == 1 { return matches[0].id }
        return projects.count == 1 ? projects[0].id : ""
    }

    func initialTarget(in projectID: String, records: [Entry]) -> Target {
        guard projectID == chatProjectID, !chatRecordID.isEmpty,
              records.contains(where: { $0.id == chatRecordID && Self.canAttach($0.raw) }) else { return .choose }
        return .existing(chatRecordID)
    }

    static func canAttach(_ record: [String:Any]) -> Bool {
        let payload = record.object("payload")
        return ["experiment", "operation", "test"].contains(record.string("kind"))
            && payload.string("entryType") != "protocol" && payload.string("status") != "archived"
    }

    @MainActor func save(in m: WorkspaceModel, projectID: String, target: Target,
                         name: String, purpose: String, note: String, newProjectName: String? = nil) async throws {
        let notebook = m.notebook
        var evidence = link
        evidence.removeValue(forKey: "_excerptOrigin")
        evidence["purpose"] = purpose
        evidence["note"] = note
        guard !projectID.isEmpty || (newProjectName != nil && target == .create) else {
            throw Self.failure("请选择数据库和实验记录")
        }

        let saved: [String:Any]
        switch target {
        case .choose:
            throw Self.failure("请选择数据库和实验记录")
        case .create:
            let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty else { throw Self.failure("请输入新记录名称") }
            var args:[String:Any] = ["requestID":id.uuidString,"name":title,"experimentDate":NotebookModel.today,"link":evidence]
            if let newProjectName {args["newProjectName"] = newProjectName}
            else {args["project_id"] = projectID}
            saved = try await m.call("notebookCreateEvidenceRecord",args)
        case .existing(let recordID):
            if notebook.projectID == projectID && notebook.selectedID == recordID {
                try await notebook.save()
            }
            let state = try await m.call("notebookState", ["project_id":projectID])
            guard let latest = state.objects("records").first(where: { $0.string("id") == recordID }),
                  Self.canAttach(latest) else {
                throw Self.failure("记录已不可关联，请重新选择")
            }
            saved = try await m.call("notebookAttachEvidence", ["project_id":projectID,"id":recordID,
                "expected_revision":latest.int("revision"),"link":evidence])
        }
        if newProjectName != nil {
            do {try await m.refreshResearchProjects(); try await notebook.load()}
            catch {notebook.issue=error.localizedDescription}
        } else if notebook.projectID == projectID {
            if notebook.selectedID == saved.string("id") { notebook.accept(saved) }
            do { try await notebook.load() }
            catch { notebook.issue = error.localizedDescription }
        }
    }

    private static func failure(_ message: String) -> NSError {
        NSError(domain:"Evidence",code:1,userInfo:[NSLocalizedDescriptionKey:L(message)])
    }
}

struct ResearchEvidenceSheet:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var n:NotebookModel
    let request: ResearchEvidenceRequest
    @State private var projects: [Entry]?
    private typealias Target = ResearchEvidenceRequest.Target
    @State private var project:Target = .choose
    @State private var projectName=""
    private var projectID:String {
        if case .existing(let id)=project {return id}
        return ""
    }
    @State private var target = ResearchEvidenceRequest.Target.choose
    @State private var records:[Entry]=[]
    @State private var purpose="related"
    @State private var note=""
    @State private var name=""
    @State private var loading=false
    @State private var saving=false
    @State private var issue=""

    private var link: [String:Any] { request.link }
    private var canSave: Bool {
        guard !saving, !loading, !n.busy, project != .choose else { return false }
        if project == .create && projectName.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {return false}
        switch target {
        case .choose: return false
        case .existing(let id): return records.contains { $0.id == id }
        case .create: return !name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:18){
            Text(L("关联到实验记录")).font(.system(size:21,weight:.semibold))
            let page = String(format:L("第 %@ 页"),String(max(1,link.int("page"))))
            Text(link.string("title",L("文献证据"))+" · "+page).font(.system(size:12,weight:.medium)).lineLimit(2)
            Text(L(ResearchEvidenceDraft.originLabel(link))).font(.caption).foregroundStyle(Ink.muted)
            if !link.string("excerpt").isEmpty {ScrollView{Text(link.string("excerpt")).font(.system(size:12)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading).padding(12)}.frame(maxHeight:140).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:8))}
            VStack(alignment:.leading,spacing:10) {
                if let projects,!projects.isEmpty {
                    Picker(L("数据库"),selection:Binding(get:{project},set:selectProject)) {
                        Text(L("选择数据库")).tag(Target.choose)
                        ForEach(projects) { Text($0.raw.string("name")).tag(Target.existing($0.id)) }
                        Text(L("新建数据库…")).tag(Target.create)
                    }.disabled(saving)
                }
                if project == .create {
                    TextField(L("新数据库名称"),text:$projectName).textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("evidence.newProject")
                }
                if case .existing = project, loading || !records.isEmpty || !issue.isEmpty {
                    Picker(L("实验记录"),selection:$target) {
                        Text(L(loading ? "正在读取实验记录…" : "选择记录")).tag(Target.choose)
                        ForEach(records) { record in
                            Text(record.raw.object("payload").string("name")).tag(Target.existing(record.id))
                        }
                        if !loading { Text(L("新建实验记录…")).tag(Target.create) }
                    }.disabled(loading || saving)
                }
                if target == .create {
                    TextField(L("新记录名称"),text:$name).textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("evidence.newRecord")
                }
                Picker(L("用途"),selection:$purpose) {
                    ForEach(ResearchEvidencePurpose.choices,id:\.0){Text(L($0.1)).tag($0.0)}
                }.disabled(saving)
                TextField(L("补充说明（可选）"),text:$note,axis:.vertical).lineLimit(2...4).textFieldStyle(.roundedBorder).disabled(saving)
            }.disabled(saving)
            if !issue.isEmpty{Text(issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled)}
            HStack {
                Button(L("取消")) { dismiss() }.disabled(saving)
                Spacer()
                if saving || projects == nil { ProgressView().controlSize(.small) }
                Button(target == .create ? L("创建并写入") : L("添加关联")) { save() }.buttonStyle(StudioButton(primary:true)).disabled(!canSave)
            }
        }.padding(26).frame(width:510)
            .task { await loadProjects() }
            .task(id:project) { [project] in await loadRecords(project) }
    }
    private func selectProject(_ next: Target) {
        guard next != project else { return }
        target = next == .create ? .create : .choose
        records = []
        issue = ""
        if case .existing = next {loading=true} else {loading=false}
        project = next
    }

    private func loadProjects() async {
        do {
            let response = try await m.call("researchProjects")
            guard !Task.isCancelled else { return }
            let available = response.objects("projects").map { Entry(raw:$0) }
            projects = available
            let initial = request.initialProject(in:available)
            selectProject(available.isEmpty ? .create : initial.isEmpty ? .choose : .existing(initial))
        } catch {
            guard !Task.isCancelled else { return }
            projects = []
            issue = error.localizedDescription
        }
    }

    private func loadRecords(_ requested: Target) async {
        guard case .existing(let id)=requested, requested == project, !Task.isCancelled else { return }
        defer { if requested == project && !Task.isCancelled { loading = false } }
        do {
            let state = try await m.call("notebookState",["project_id":id])
            guard requested == project, !Task.isCancelled else { return }
            records = state.objects("records").filter(ResearchEvidenceRequest.canAttach).map { Entry(raw:$0) }
            target = records.isEmpty ? .create : request.initialTarget(in:id,records:records)
        } catch {
            if requested == project && !Task.isCancelled { issue = error.localizedDescription }
        }
    }

    private func save() {
        guard canSave else { return }
        let destination = projectID, newProject = project == .create ? projectName : nil, selection = target, title = name, reason = purpose, explanation = note
        saving = true
        issue = ""
        n.run {
            defer { saving = false }
            do {
                try await request.save(in:m,projectID:destination,target:selection,name:title,purpose:reason,note:explanation,newProjectName:newProject)
                dismiss()
            } catch { issue = error.localizedDescription }
        }
    }
}

struct ResearchBacklinkRequest:Identifiable {
    let id=UUID()
    let projectID:String
    let kind:String
    let targetID:String
    var projectName:String=""
    var arguments:[String:Any] {
        var args:[String:Any]=["project_id":projectID,"kind":kind,"id":targetID]
        if kind=="literature" {args["documentId"]=targetID}
        return args
    }
    var scope:String {projectID+"/"+kind+"/"+targetID}
}

@MainActor final class ResearchBacklinksModel:ObservableObject {
    @Published private(set) var records:[Entry]=[]
    @Published private(set) var issue=""
    @Published private(set) var loading=true
    @Published private(set) var loaded=false
    private var generation=UUID()
    func load(_ request:ResearchBacklinkRequest,call:(String,[String:Any]) async throws->[String:Any]) async {
        let token=UUID();generation=token;loading=true;loaded=false;issue="";records=[]
        defer{if generation==token{loading=false}}
        guard !request.projectID.isEmpty,!request.targetID.isEmpty else{issue="缺少数据库或来源，请关闭后重新选择。";return}
        do {
            let response=try await call("researchBacklinks",request.arguments)
            guard generation==token,!Task.isCancelled else{return}
            guard let rows=response["records"] as? [[String:Any]] else{issue="关联查询未返回有效结果，请重试。";return}
            records=rows.map{Entry(raw:$0)};loaded=true
        } catch is CancellationError {
            // Closing or replacing a popover is not a successful empty query.
        } catch {if generation==token,!Task.isCancelled{issue=error.localizedDescription}}
    }
}

struct ResearchBacklinksView:View {
    @EnvironmentObject var m:WorkspaceModel
    let projectID:String
    let kind:String
    let targetID:String
    var projectName:String=""
    var origin:ResearchLocation?=nil
    var opened:()->Void={}
    @StateObject private var model=ResearchBacklinksModel()
    @State private var opening=false
    @State private var openIssue=""
    private var request:ResearchBacklinkRequest {ResearchBacklinkRequest(projectID:projectID,kind:kind,targetID:targetID,projectName:projectName)}
    var body:some View {
        VStack(alignment:.leading,spacing:12){
            HStack {Text("已关联实验").font(.system(size:14,weight:.semibold));Spacer();Button("刷新"){Task{await reload()}}.disabled(model.loading || opening)}
            if !projectName.isEmpty{Text(projectName).font(.caption).foregroundStyle(Ink.muted)}
            if model.loading {ProgressView("正在读取关联…").controlSize(.small)}
            else if !model.issue.isEmpty {Text(model.issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled)}
            else if model.loaded && model.records.isEmpty {Text("此数据库尚无已保存的关联。可使用“引用到实验记录”添加。").font(.caption).foregroundStyle(Ink.muted)}
            else if !model.loaded {Text("关联读取尚未完成，请刷新重试。").font(.caption).foregroundStyle(Ink.muted)}
            if !model.records.isEmpty {
                ScrollView {VStack(spacing:6){ForEach(model.records){record in
                    Button {open(record)} label:{HStack{Image(systemName:"doc.text");Text(record.title).multilineTextAlignment(.leading);Spacer();Text("v\(record.raw.int("revision"))").foregroundStyle(Ink.muted)}.padding(8).frame(maxWidth:.infinity,alignment:.leading)}.buttonStyle(.plain).disabled(opening)
                }}}.frame(maxHeight:260)
            }
            if !openIssue.isEmpty{Text(openIssue).font(.caption).foregroundStyle(.orange)}
        }.padding(18).frame(width:340).task(id:request.scope){await reload()}
    }
    private func reload() async {openIssue="";let target=request;await model.load(target){method,args in try await m.call(method,args)}}
    private func open(_ record:Entry) {
        guard !opening else{return};opening=true;openIssue=""
        let project=projectID
        Task{defer{opening=false};do{try await m.openResearchRecord(projectID:project,recordID:record.id,from:origin);opened()}catch{openIssue=error.localizedDescription}}
    }
}
