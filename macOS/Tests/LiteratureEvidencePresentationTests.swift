import AppKit
import SwiftUI
@main struct EvidenceToolbarTests {
 @MainActor static func main() async {
  var failures=0
  func check(_ value:Bool,_ label:String){print("\(value ? "PASS":"FAIL") \(label)");if !value{failures+=1}}
  let source:[String:Any]=["document":["id":"doc","title":"Synthetic reference","sha256":"hash"],"indexRevision":"v1","page":4,"pageText":"The selected method used 30 minutes of stirring.","chunk":["text":"method used 30 minutes of stirring."]]
  let same=ResearchEvidenceDraft.pageReference(projectID:"lit",source:source,visiblePage:4)!
  check(same.int("page")==4 && same.string("excerpt")=="method used 30 minutes of stirring.","current indexed chunk preserves exact page and text")
  check(same.string("sha256")=="hash" && same.string("indexRevision")=="v1","source hash and index revision frozen")
  check(ResearchEvidenceDraft.originLabel(same).contains("并非手选"),"whole chunk not presented as user selection")
  let moved=ResearchEvidenceDraft.pageReference(projectID:"lit",source:source,visiblePage:5)!
  check(moved.int("page")==5 && moved.string("excerpt").isEmpty,"PDF page navigation does not carry stale quote")
  check(ResearchEvidenceDraft.originLabel(moved).contains("未附摘录"),"page-only reference explicitly labeled")
  var changed=source;changed["chunk"]=["text":"This fabricated quote does not appear on the page"]
  check(ResearchEvidenceDraft.pageReference(projectID:"lit",source:changed,visiblePage:4)!.string("excerpt").isEmpty,"unverifiable chunk becomes page reference, never fabricated quote")
  changed=source;changed["chunk"]=["text":String(repeating:"x",count:12001)]
  check(ResearchEvidenceDraft.pageReference(projectID:"lit",source:changed,visiblePage:4)!.string("excerpt").isEmpty,"overlong chunk does not create rejected excerpt")
  check(ResearchEvidenceDraft.pageReference(projectID:"",source:source,visiblePage:4)==nil,"missing source project blocks reference")
  changed=source;changed["indexRevision"]=""
  check(ResearchEvidenceDraft.pageReference(projectID:"lit",source:changed,visiblePage:4)==nil,"missing source version blocks reference")
  check(ResearchEvidenceDraft.originLabel(["_excerptOrigin":"pdf_selection","excerpt":"Actual selected text"]).contains("手选"),"existing PDF selection retains its origin")
  let projectA=Entry(raw:["id":"project-A","literatureProjectIds":["other"]])
  let projectB=Entry(raw:["id":"project-B","literatureProjectIds":["lit"]])
  let projectC=Entry(raw:["id":"project-C","literatureProjectIds":["lit"]])
  let active=Entry(raw:["id":"record-B","kind":"experiment","payload":["status":"running"]])
  let old=Entry(raw:["id":"old-B","kind":"test","payload":["status":"archived"]])
  let procedure=Entry(raw:["id":"protocol-B","kind":"experiment","payload":["entryType":"protocol"]])
  let fromLibrary=ResearchEvidenceRequest(link:same)
  check(fromLibrary.initialProject(in:[projectA,projectB])==projectB.id,"source collection picks its uniquely linked research project")
  check(fromLibrary.initialProject(in:[projectA,projectB,projectC]).isEmpty,"shared collection requires explicit project selection")
  check(fromLibrary.initialProject(in:[projectA])==projectA.id,"only available project is offered without choosing a record")
  check(fromLibrary.initialTarget(in:projectB.id,records:[active]) == .choose,"the library does not pick the only existing record")
  check(ResearchEvidenceRequest.canAttach(active.raw) && !ResearchEvidenceRequest.canAttach(old.raw)
        && !ResearchEvidenceRequest.canAttach(procedure.raw),"active legacy records remain eligible while archives and protocols are excluded")
  let workspace=WorkspaceModel()
  workspace.researchProjects=[projectA,projectB]
  workspace.selectedID="linked-chat"
  workspace.workspace=["researchProjectId":projectB.id,
                       "experimentContext":["projectId":projectB.id,"recordId":active.id]]
  workspace.notebook.projectID=projectA.id
  workspace.notebook.selectedID="prior-record"
  let selection=LiteratureCitationSelection(id:"citation",model:workspace)
  workspace.selectedID="another-chat"
  workspace.workspace=["researchProjectId":projectA.id]
  let fromChat=ResearchEvidenceRequest(link:same,chatProjectID:selection.researchProjectID,chatRecordID:selection.experimentRecordID)
  check(selection.chatID=="linked-chat" && fromChat.initialProject(in:[projectA,projectB])==projectB.id
        && fromChat.initialTarget(in:projectB.id,records:[active]) == .existing(active.id),"originating chat freezes its own project and exact experiment")
  check(fromChat.initialProject(in:[projectA,projectC]).isEmpty,"a vanished chat project does not silently fall back to a different research project")
  check(fromChat.initialTarget(in:projectA.id,records:[active]) == .choose
        && fromChat.initialTarget(in:projectB.id,records:[old]) == .choose,"changing scope or losing a record clears the attachment target")
  let fromArchive=ResearchEvidenceRequest(link:same,chatProjectID:projectB.id,chatRecordID:old.id)
  check(fromArchive.initialTarget(in:projectB.id,records:[active,old]) == .choose,"an archived chat experiment does not choose another record")
  let request=ResearchBacklinkRequest(projectID:"project-A",kind:"literature",targetID:"document-A",projectName:"Project A")
  let model=ResearchBacklinksModel()
  var sentMethod="",sentArgs:[String:Any]=[:]
  await model.load(request){method,args in sentMethod=method;sentArgs=args;return ["records":[["id":"record-A","title":"Synthetic method-linked record","revision":2]]]}
  check(sentMethod=="researchBacklinks" && sentArgs.string("project_id")=="project-A" && sentArgs.string("documentId")=="document-A" && sentArgs.string("id")=="document-A","backlink RPC freezes exact project and document")
  check(model.loaded && !model.loading && model.records.first?.id=="record-A","nonempty backlink response renders linked record")
  await model.load(request){_,_ in throw NSError(domain:"Synthetic",code:1,userInfo:[NSLocalizedDescriptionKey:"Synthetic read failure"])}
  check(!model.loaded && !model.issue.isEmpty && model.records.isEmpty,"read failure is not successful empty state")
  await model.load(request){_,_ in throw CancellationError()}
  check(!model.loaded && !model.loading,"cancelled request is not successful empty state")
  await model.load(request){_,_ in [:]}
  check(!model.loaded && !model.issue.isEmpty,"malformed RPC result is not empty relationship")
  await model.load(request){_,_ in ["records":[]]}
  check(model.loaded && model.records.isEmpty && model.issue.isEmpty,"only valid empty response displays no links")
  var readCount=0
  await model.load(ResearchBacklinkRequest(projectID:"",kind:"literature",targetID:"doc")){_,_ in readCount+=1;return ["records":[]]}
  check(readCount==0 && !model.loaded && !model.issue.isEmpty,"missing scope does not query wrong project")
  var pending:CheckedContinuation<[String:Any],Error>?
  let earlier=Task {await model.load(request){_,_ in try await withCheckedThrowingContinuation{pending=$0}}}
  while pending==nil {await Task.yield()}
  await model.load(ResearchBacklinkRequest(projectID:"project-B",kind:"literature",targetID:"document-B")){_,_ in ["records":[["id":"record-B","title":"Newer scope"]]]}
  pending?.resume(returning:["records":[]]);await earlier.value
  check(model.loaded && model.records.first?.id=="record-B","late response cannot erase newer project links")
  if failures>0{exit(1)}
 }
}
