import AppKit
import SwiftUI

@main struct StructuredExperimentTests {
  @MainActor static func main() async throws {
    var failures=0
    func check(_ condition:Bool,_ label:String) {print("\(condition ? "PASS":"FAIL") \(label)");if !condition {failures+=1}}
    let draft=StructuredExperimentDraft.empty()
    check(draft.int("schemaVersion")==1 && draft.string("domain")=="general","new records use explicit version and domain")
    check(draft.object("fields").isEmpty && draft.objects("steps").isEmpty,"no invented experimental defaults")
    check(StructuredExperimentDraft.number("1e-3")==0.001,"scientific numeric input")
    check(StructuredExperimentDraft.number("0")==0,"zero remains a real numeric value")
    for raw in ["NaN","inf","1e999","-","1e",""] {check(StructuredExperimentDraft.number(raw)==nil,"reject incomplete/non-finite number: \(raw)")}
    let n=NotebookModel();n.selectedID="record";n.projectID="project";n.dirty=true
    n.payload=["name":"Test","notes":"preserve this","structuredExperiment":draft]
    n.structuredInputDrafts=["record/fields.mass":"1e","record/step.a.duration":"-","other/fields.mass":"2"]
    n.structuredInputErrors=["record/fields.mass":"质量","record/step.a.duration":"时长"]
    var rpcCount=0
    n.call={_,_ in rpcCount+=1;return [:]}
    do {try await n.save();check(false,"invalid drafts block save")}catch {check(rpcCount==0,"invalid drafts block save before RPC")}
    n.clearStructuredDrafts(path:"step.a.")
    check(n.structuredInputDrafts["record/fields.mass"]=="1e" && n.structuredInputErrors["record/step.a.duration"]==nil,"removing a step clears only its pending input")
    n.clearStructuredDrafts()
    check(n.structuredInputDrafts["other/fields.mass"]=="2" && n.structuredInputErrors.isEmpty,"domain change clears only current record drafts")
    check(n.payload.string("notes")=="preserve this","draft cleanup preserves prose")
    var savedPayload:[String:Any]=[:]
    n.call={method,args in
      if method=="notebookSave" {savedPayload=args.object("payload");return ["id":"record","revision":2,"payload":savedPayload]}
      return ["projects":[],"records":[]]
    }
    var incomplete=StructuredExperimentDraft.empty(domain:"battery")
    incomplete["replicateKind"]="independent"
    incomplete["fields"]=["temperature":0,"activeMass":NSNull()]
    n.payload=["name":"Incomplete synthetic record","status":"complete","notes":"Only recorded facts","structuredExperiment":incomplete]
    n.dirty=true
    try await n.save()
    check(savedPayload.string("experimentDate").isEmpty,"missing experiment date is not silently set to today")
    check(savedPayload.object("structuredExperiment").string("experimentalUnitId").isEmpty,"unknown unit ID is preserved without fabrication")
    check(savedPayload.object("structuredExperiment").object("fields")["activeMass"] is NSNull,"explicit null survives native save")
    check(savedPayload.object("structuredExperiment").object("fields").int("temperature")==0,"measured zero survives native save")
    n.payload["experimentDate"]="2024-01-03";n.dirty=true
    try await n.save()
    check(savedPayload.string("experimentDate")=="2024-01-03","explicit historical experiment date is preserved")
    if failures>0 {exit(1)}
  }
}
