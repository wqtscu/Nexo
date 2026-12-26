import AppKit
import SwiftUI

@main struct NotebookRefreshTests {
  @MainActor static func main() async throws {
    var failures: [String] = []
    func check(_ value: Bool, _ label: String) {
      print("\(value ? "PASS" : "FAIL") \(label)")
      if !value { failures.append(label) }
    }
    func state(_ project: String, _ record: String) -> [String:Any] {
      ["projects": [["id":"a"],["id":"b"]], "records": [["id":record,"project_id":project,"kind":"experiment","payload":["name":record]]]]
    }
    // A background analysis may finish after its window closes and the user
    // navigates to another project. Its refresh must not repaint the new scope.
    let switched = NotebookModel(); switched.projectID = "a"
    var pending: CheckedContinuation<[String:Any], Error>?
    switched.call = { _, args in
      if args.string("project_id") == "a" {
        return try await withCheckedThrowingContinuation { pending = $0 }
      }
      return state("b", "record-b")
    }
    let old = Task { try await switched.load() }
    while pending == nil { await Task.yield() }
    try await switched.switchProject("b")
    pending?.resume(returning: state("a", "record-a"))
    try await old.value
    check(switched.projectID == "b" && switched.records.first?.id == "record-b", "late analysis refresh cannot replace the selected project's records")

    let repeated = NotebookModel(); repeated.projectID = "a"
    var calls = 0; pending = nil
    repeated.call = { _, _ in
      calls += 1
      if calls == 1 { return try await withCheckedThrowingContinuation { pending = $0 } }
      return state("a", "newer-record")
    }
    let earlier = Task { try await repeated.load() }
    while pending == nil { await Task.yield() }
    try await repeated.load()
    pending?.resume(returning: state("a", "stale-record"))
    try await earlier.value
    check(repeated.records.first?.id == "newer-record", "overlapping refreshes retain the newer response")

    let returned = NotebookModel(); returned.projectID = "a"
    calls = 0; pending = nil
    returned.call = { _, args in
      calls += 1
      if calls == 1 { return try await withCheckedThrowingContinuation { pending = $0 } }
      return state(args.string("project_id"), "current-" + args.string("project_id"))
    }
    let beforeRoundTrip = Task { try await returned.load() }
    while pending == nil { await Task.yield() }
    try await returned.switchProject("b")
    try await returned.switchProject("a")
    pending?.resume(returning: state("a", "before-navigation"))
    try await beforeRoundTrip.value
    check(returned.projectID == "a" && returned.records.first?.id == "current-a", "returning to a project invalidates requests from the previous visit")

    let reviewing=NotebookModel()
    reviewing.projectID="a"
    reviewing.records=[
      Entry(raw:["id":"draft","kind":"experiment","state":"draft","payload":["status":"planned"]]),
      Entry(raw:["id":"confirmed","kind":"experiment","state":"confirmed","payload":["status":"planned"]]),
      Entry(raw:["id":"archived","kind":"experiment","state":"draft","payload":["status":"archived"]]),
      Entry(raw:["id":"related","kind":"dataset","state":"draft","payload":["status":"planned"]])
    ]
    reviewing.filter="draft"
    check(reviewing.entries.map(\.id)==["draft"],"review filter includes only active drafts among laboratory records")
    reviewing.filter="planned"
    check(reviewing.entries.map(\.id)==["confirmed"],"planned view excludes records that are still awaiting review")
    reviewing.filter="archived"
    check(reviewing.entries.map(\.id)==["archived"],"archived drafts appear under their archived status")
    reviewing.accept(state("a","original").objects("records")[0])
    reviewing.call={_,args in state(args.string("project_id"),"present")}
    do {
      try await reviewing.switchProject("b",requiringRecord:"missing")
      check(false,"missing draft must be reported")
    } catch {
      check(reviewing.projectID=="a" && reviewing.selectedID=="original","missing draft leaves the open record in its original project")
    }

    var savedNotes=""
    pending=nil
    reviewing.call={method,args in
      if method=="notebookSave" {
        savedNotes=args.object("payload").string("notes")
        return ["id":"original","revision":2,"payload":args.object("payload")]
      }
      if args.string("project_id")=="b" {
        return try await withCheckedThrowingContinuation{pending=$0}
      }
      return state("a","original")
    }
    let openReview=Task{try await reviewing.switchProject("b",requiringRecord:"target")}
    while pending==nil {await Task.yield()}
    reviewing.edit("notes","Edited while checking the draft")
    pending?.resume(returning:state("b","target"))
    try await openReview.value
    check(savedNotes=="Edited while checking the draft" && reviewing.projectID=="b",
          "opening another project's draft preserves edits made while loading the destination")
    let creating = NotebookModel()
    creating.projectID = "a"; creating.folder = "existing-series"; creating.query = "impedance"
    var createdID = ""
    var creationCount = 0
    creating.call = { method, args in
      if method == "notebookProjectCreate" {
        creationCount += 1
        return ["id":"b", "payload":["name":args.string("name")]]
      }
      return state(args.string("project_id"), "record-b")
    }
    creating.createProject("Surface study") { createdID = $0 }
    while creating.busy { await Task.yield() }
    check(createdID == "b" && creating.projectID == "b" && creationCount == 1,
          "inline database creation returns the same database selected for the pending record")
    check(creating.folder.isEmpty && creating.query.isEmpty,
          "a new database does not inherit another database’s folder or filter")
    try await creating.switchProject("a")
    check(creating.folder == "existing-series" && creating.query == "impedance",
          "returning to the original database restores its folder and search")
    creating.accept(state("a","in-progress").objects("records")[0])
    var saveAttempts = 0
    creating.call = { method, _ in
      if method == "notebookSave" { saveAttempts += 1 }
      if method == "notebookProjectCreate" { creationCount += 1 }
      throw NSError(domain: "Test", code: 1, userInfo: [NSLocalizedDescriptionKey:"save failed"])
    }
    creating.edit("name", "Temporary title")
    creating.edit("name", "in-progress")
    try await creating.save()
    check(!creating.dirty && saveAttempts == 0, "reverting a draft does not write to storage")
    creating.edit("notes", "Draft to keep")
    createdID = ""
    creating.createProject("Blocked while saving") { createdID = $0 }
    while creating.busy { await Task.yield() }
    check(createdID.isEmpty && creationCount == 1 && saveAttempts == 1 && creating.projectID == "a"
          && creating.dirty && creating.payload.string("notes") == "Draft to keep",
          "failed draft save preserves the old scope and cannot create a second database")
    let capturing=NotebookModel()
    capturing.accept(["id":"entry","project_id":"p","revision":1,"payload":["name":"Observation"]])
    var capturedData=false, capturedNotes=false, capturedPDF=false
    capturing.call={method,args in
      if method=="notebookDatabaseImport" {
        capturedData=args["record_ids"] as? [String] == ["entry"] && args.string("project_id")=="p"
        return ["dataset":["id":"spectrum"],"linked_record_ids":["entry"]]
      }
      if method=="notebookAttach" {
        if args.string("path").hasSuffix(".md") {capturedNotes=args["captureTextFile"] as? Bool == true}
        if args.string("path").hasSuffix(".pdf") {capturedPDF=args["captureImage"] as? Bool == false && args["captureTextFile"] as? Bool == false}
        return ["id":"entry","project_id":"p","revision":2,"payload":["name":"Observation","captureText":"Notes"]]
      }
      return [:]
    }
    let files=["readings.csv","observation.md","source.pdf"].map {URL(fileURLWithPath:"/synthetic/"+$0)}
    try await capturing.attachFiles(files,capture:true)
    check(capturedData && capturedNotes && capturedPDF,
          "record drops explicitly link tabular data, read text notes and archive other attachments")
    if !failures.isEmpty { exit(1) }
  }
}
