import AppKit
import SwiftUI

enum StructuredExperimentDraft {
  static func empty(domain: String = "general") -> [String: Any] {
    ["schemaVersion":1,"domain":domain,"role":"researcher","sampleId":"",
     "experimentalUnitId":"","replicateKind":"unknown","fields":[:],"steps":[]]
  }
  static func text(_ value: Any?) -> String {
    if let s = value as? String { return s }
    if let n = value as? NSNumber { return n.stringValue }
    return ""
  }
  static func number(_ text: String) -> Double? {
    guard let value = Double(text.trimmingCharacters(in: .whitespacesAndNewlines)), value.isFinite else { return nil }
    return value
  }
}


@MainActor final class NotebookModel: ObservableObject {
  @Published var domainCatalog: [String:Any] = [:]
  @Published var structuredInputDrafts: [String:String] = [:]
  @Published var structuredInputErrors: [String:String] = [:]
  func clearStructuredDrafts(path:String = "") {
    let prefix=selectedID+"/"+path
    structuredInputDrafts=structuredInputDrafts.filter{!$0.key.hasPrefix(prefix)}
    structuredInputErrors=structuredInputErrors.filter{!$0.key.hasPrefix(prefix)}
  }
  @Published var batteryCatalog: [String:Any] = [:]
  var batteryProfile:[String:Any] {projects.first{$0.id==projectID}?.raw.object("payload").object("batteryProfile") ?? [:]}
  @Published var projects: [Entry] = []
  @Published var records: [Entry] = []
  @Published var projectID = ""
  @Published var selectedID = ""
  @Published var query = ""
  @Published var filter = "全部"
  @Published var scope = "entry"
  @Published var folder = ""
  @Published var payload: [String: Any] = [:]
  @Published var revision = 0
  @Published var reviewState = "confirmed"
  private var baseline:[String:Any]=[:]
  @Published var dirty = false
  @Published private(set) var saving = false
  @Published var busy = false
  @Published var activity = ""
  @Published var issue = ""
  @Published var notice = ""
  private var autosave: Task<Void, Never>?
  private var refreshGeneration = UUID()
  private var pendingAction: (() async throws -> Void)?
  private struct ProjectNavigation {let selectedID:String;let scope:String;let folder:String;let query:String;let filter:String}
  private var navigationByProject: [String:ProjectNavigation] = [:]
  var onProjectChange: ((String) -> Void)?
  var call: ((String, [String: Any]) async throws -> [String: Any])?
  var entries: [Entry] {
    records.filter { ["experiment", "operation", "test"].contains($0.kind) }.filter { entry in
      let fields=entry.raw.object("payload")
      let status=fields.string("status","planned")
      let displayStatus=Self.displayedStatus(status,state:entry.raw.string("state"))
      let matchesStatus=filter=="全部" ? displayStatus != "archived" : displayStatus==filter
      return fields.string("entryType","entry")==scope
        && (folder.isEmpty || fields.string("folder")==folder)
        && matchesStatus
        && (query.isEmpty || (fields.string("name")+" "+fields.string("notes")+" "+fields.string("captureText")+" "+fields.object("captureAnalysis").string("summary")).localizedCaseInsensitiveContains(query))
    }.sorted { $0.raw.string("updated_at") > $1.raw.string("updated_at") }
  }
  static func displayedStatus(_ status:String,state:String)->String {
    state=="draft" && status != "archived" ? "draft" : status
  }
  func rpc(_ method: String, _ args: [String: Any] = [:]) async throws -> [String: Any] {
    guard let call else {
      throw NSError(domain: "Notebook", code: 1, userInfo: [NSLocalizedDescriptionKey: "记录服务尚未连接"])
    }
    return try await call(method, args)
  }
  func saveBatteryProfile(direction:String,role:String,enabled:Bool) async throws {
    guard let project=projects.first(where:{$0.id==projectID}) else{return}
    _ = try await rpc("notebookBatteryProfile",["project_id":projectID,"expected_revision":project.raw.int("revision"),"profile":["direction":direction,"role":role,"enabled":enabled]])
    try await load()
  }
  func load() async throws {
    // Background analyses can refresh after their sheet closes. Do not let a
    // late reply overwrite a newer refresh or a different navigation scope.
    let project = projectID, generation = UUID()
    refreshGeneration = generation
    let r = try await rpc("notebookState", project.isEmpty ? [:] : ["project_id": project])
    guard projectID == project, refreshGeneration == generation else { return }
    projects = visibleProjects(r)
    records = r.objects("records").map { Entry(raw: $0) }
  }
  private func visibleProjects(_ state: [String: Any]) -> [Entry] {
    state.objects("projects").filter{$0.object("payload").object("workspace")["sidebarArchived"] as? Bool != true}
        .map{Entry(raw:$0)}
  }
  func run(_ action: @escaping () async throws -> Void) {
    guard !busy else {
      pendingAction = action
      return
    }
    busy = true
    issue = ""
    Task {
      defer {
        busy = false
        if let next = pendingAction {
          pendingAction = nil
          run(next)
        } else if dirty && issue.isEmpty {
          scheduleSave()
        }
      }
      do { try await action() } catch { issue = error.localizedDescription }
    }
  }
  func openProject(_ id: String) {
    guard id != projectID else { return }
    run {
      try await self.switchProject(id)
    }
  }
  func switchProject(_ id:String, requiringRecord recordID:String?=nil) async throws {
    try await save()
    let state=try await rpc("notebookState",id.isEmpty ? [:]:["project_id":id])
    let incomingRecords=state.objects("records").map{Entry(raw:$0)}
    if let recordID,!incomingRecords.contains(where:{$0.id==recordID}) {
      throw NSError(domain:"Research",code:2,userInfo:[NSLocalizedDescriptionKey:"关联实验已不可用"])
    }
    try await save()
    if !projectID.isEmpty {navigationByProject[projectID] = ProjectNavigation(selectedID:selectedID,scope:scope,folder:folder,query:query,filter:filter)}
    let previous=navigationByProject[id]
    refreshGeneration = UUID()
    projectID=id;folder=previous?.folder ?? "";scope=previous?.scope ?? "entry";query=previous?.query ?? "";filter=previous?.filter ?? "全部";selectedID="";payload=[:]
    projects=visibleProjects(state);records=incomingRecords
    if let previous,let entry=records.first(where:{$0.id==previous.selectedID}) {accept(entry.raw)}
    onProjectChange?(id)
  }
  func open(_ entry: Entry) {
    guard entry.id != selectedID else { return }
    run {
      try await self.save()
      self.accept(entry.raw)
    }
  }
  func accept(_ r: [String: Any]) {
    clearStructuredDrafts()
    selectedID = r.string("id")
    if !r.string("project_id").isEmpty { projectID = r.string("project_id") }
    revision = r.int("revision")
    reviewState = r.string("state","confirmed")
    autosave?.cancel()
    payload = r.object("payload")
    baseline = payload
    scope = payload.string("entryType", "entry")
    dirty = false
    notice = ""
  }
  func edit(_ key: String, _ value: Any) {
    var next=payload
    next[key]=value
    if NSDictionary(dictionary:payload).isEqual(to:next) {return}
    payload=next
    dirty = !NSDictionary(dictionary:baseline).isEqual(to:next)
    if !dirty {autosave?.cancel();notice="";return}
    notice = "未保存"
    scheduleSave()
  }
  private func scheduleSave() {
    autosave?.cancel()
    autosave = Task {
      try? await Task.sleep(nanoseconds: 900_000_000)
      guard !Task.isCancelled else { return }
      if !busy { run { try await self.save() } }
    }
  }
  func save() async throws {
    guard dirty, !selectedID.isEmpty else { return }
    if let invalid=structuredInputErrors.first(where:{$0.key.hasPrefix(selectedID+"/")}) {
      throw NSError(domain:"Notebook",code:1,userInfo:[NSLocalizedDescriptionKey:"请先修正结构化记录中的数值："+invalid.value])
    }
    if NSDictionary(dictionary:baseline).isEqual(to:payload) {dirty=false;notice="";return}
    saving=true
    defer {saving=false}
    let snapshot = payload
    let version = revision
    let id = selectedID
    var p = snapshot
    p["notes"] = p.string("notes")
    if p.string("name").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      p["name"] = "未命名实验"
    }
    p["status"] = p.string("status", "planned")
    p["experimentDate"] = p.string("experimentDate")
    p["researchLinks"] = p.objects("researchLinks")
    let r = try await rpc(
      "notebookSave",
      ["project_id": projectID, "id": id, "expected_revision": version, "payload": p])
    if selectedID == id {
      revision = r.int("revision")
      baseline = r.object("payload")
      if NSDictionary(dictionary: payload).isEqual(to: snapshot) {
        payload = r.object("payload")
        dirty = false
        notice = "已保存"
      } else {
        notice = "有新修改待保存"
      }
    }
    try await load()
    if dirty { try await save() }
  }
  func attachFiles(_ urls: [URL], capture: Bool) async throws {
    let project = projectID, record = selectedID
    if capture && urls.filter({["png","jpg","jpeg"].contains($0.pathExtension.lowercased())}).count + (payload["captureImageIds"] as? [String] ?? []).count > 6 {throw NSError(domain:"Notebook",code:1,userInfo:[NSLocalizedDescriptionKey:L("每次整理最多使用 6 张图片")])}
    let datasetFormats:Set<String>=["csv","tsv","dat","xlsx","nda","ndax","dm4","tif","tiff","png"]
    let linkedData = capture && payload.string("entryType","entry") != "protocol"
    let attachments=urls.filter { !linkedData || !datasetFormats.contains($0.pathExtension.lowercased()) }
    guard (payload["attachment_ids"] as? [String] ?? []).count+attachments.count<=100 else{throw NSError(domain:"Notebook",code:1,userInfo:[NSLocalizedDescriptionKey:"每条记录最多添加 100 个附件，请减少本次选择。"])}
    try await save()
    var added=0
    do {
      for url in urls {
        let originalText=payload.string("captureText")
        let ext=url.pathExtension.lowercased()
        if linkedData && datasetFormats.contains(ext) {
          let result=try await rpc("notebookDatabaseImport",["project_id":project,"path":url.path,"record_ids":[record]])
          guard !result.object("dataset").string("id").isEmpty, (result["linked_record_ids"] as? [String])?.contains(record)==true else {
            throw NSError(domain:"Notebook",code:1,userInfo:[NSLocalizedDescriptionKey:L("未能确认数据关联，请刷新后重试。")])
          }
          added+=1
          continue
        }
        let isText=capture && ["txt","md","markdown"].contains(ext)
        let isImage=capture && ["png","jpg","jpeg"].contains(ext)
        let r=try await rpc("notebookAttach",["project_id":project,"id":record,"expected_revision":revision,"path":url.path,"captureImage":isImage,"captureTextFile":isText])
        added+=1
        if dirty {
          revision=r.int("revision");payload["attachment_ids"]=r.object("payload")["attachment_ids"];if capture {payload["captureImageIds"]=r.object("payload")["captureImageIds"]}
          if isText {
            let imported=r.object("payload").string("captureText")
            let addition=String(imported.dropFirst(originalText.count))
            payload["captureText"]=payload.string("captureText")+addition
          }
          try await save()
        } else {accept(r)}
      }
      try await load()
    } catch {
      // A prior file may already be durable. Refresh asset names without
      // accepting a new payload or discarding unsaved editor changes.
      if added>0 {try? await load()}
      throw NSError(domain:"Notebook",code:1,userInfo:[NSLocalizedDescriptionKey:"已添加 \(added)/\(urls.count) 个文件；已添加的附件会保留。"+error.localizedDescription])
    }
  }
  func createProject(_ name: String, created: @escaping (String) -> Void = { _ in }) {
    run {
      try await self.save()
      let project = try await self.rpc("notebookProjectCreate", ["name": name])
      let id = project.string("id")
      guard !id.isEmpty else {
        throw NSError(domain: "Notebook", code: 1, userInfo: [NSLocalizedDescriptionKey: L("请刷新数据库列表后重试")])
      }
      if !self.projects.contains(where: { $0.id == id }) { self.projects.append(Entry(raw: project)) }
      created(id)
      try await self.switchProject(id)
    }
  }
  func createEntry(_ name: String, _ structured: Bool) {
    run {
      try await self.save()
      let p: [String: Any] = [
        "name": name, "status": "planned", "experimentDate": "",
        "notes": structured ? "目的\n\n材料与条件\n\n操作步骤\n1. \n\n观察与结果\n\n下一步\n" : "",
        "researchLinks": [], "entryType": self.scope, "folder": self.folder,
        "structuredExperiment": StructuredExperimentDraft.empty(),
      ]
      let r = try await self.rpc("notebookSave", ["project_id": self.projectID, "payload": p])
      self.accept(r)
      try await self.load()
    }
  }
  static var today: String {
    let f = DateFormatter()
    f.dateFormat = "yyyy-MM-dd"
    return f.string(from: Date())
  }
}

