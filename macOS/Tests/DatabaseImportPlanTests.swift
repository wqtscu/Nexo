import Foundation

@main struct DatabaseImportPlanTests {
    static func main() {
        var failures = 0, checks = 0
        func check(_ value: Bool, _ name: String) {
            checks += 1
            print("\(value ? "PASS" : "FAIL") \(name)")
            if !value { failures += 1 }
        }
        let a = URL(fileURLWithPath: "/tmp/synthetic-import/USB/sample-a.csv")
        let b = URL(fileURLWithPath: "/tmp/synthetic-import/USB/sample-b.xlsx")
        let c = URL(fileURLWithPath: "/tmp/synthetic-import/USB/sample-c.ndax")
        var plan = DatabaseImportPlan(projectID: "project-a", urls: [a, b, a])
        check(plan.items.count == 2, "duplicate file selection does not duplicate queue")
        check(plan.defaultRecordIDs.isEmpty && plan.items.allSatisfy { plan.records(for: $0).isEmpty }, "no record is compulsory or inferred")
        plan.append([URL(fileURLWithPath: "/tmp/synthetic-import/USB/../USB/sample-a.csv"), c])
        check(plan.items.count == 3, "standardized path dedupe preserves new file")
        let other=URL(fileURLWithPath:"/volumes/second/USB/sample-a.csv")
        var names=DatabaseImportPlan(projectID:"p",urls:[a,other])
        check(names.displayName(for:names.items[0]).hasSuffix("synthetic-import/USB/sample-a.csv") && names.displayName(for:names.items[1])=="second/USB/sample-a.csv","same filenames use only distinguishing parent components")
        names.items[0].folder=["name":"Run A","relative":"cell/observations.csv"]
        check(names.displayName(for:names.items[0])=="Run A/cell/observations.csv","archived folder rows display the original relative path")
        plan.defaultRecordIDs = ["record-a", "record-b"]
        check(plan.records(for: plan.items[0]) == ["record-a", "record-b"], "default applies to ordinary files")
        plan.setRecords(["record-c"], for: b.path)
        plan.setRecords([], for: c.path)
        plan.defaultRecordIDs = ["record-d"]
        check(plan.records(for: plan.items[1]) == ["record-c"], "editing defaults preserves explicit override")
        check(plan.records(for: plan.items[2]).isEmpty, "explicit defer remains empty after defaults change")
        plan.applyDefaultToPending()
        check(plan.items.allSatisfy { $0.recordIDs == nil && plan.records(for: $0) == ["record-d"] }, "explicit apply-all restores default inheritance")
        plan.setRecords(["record-a"], for: a.path)
        plan.changeProject("project-b")
        check(plan.projectID == "project-b" && plan.defaultRecordIDs.isEmpty, "project change clears incompatible default records")
        check(plan.items.count == 3 && plan.items.allSatisfy { $0.recordIDs == nil }, "project change preserves files and clears overrides")
        plan.remove(c.path)
        check(plan.items.count == 2, "removing queued file only changes review queue")
        plan.defaultRecordIDs = ["record-b2", "record-b1"]
        plan.setRecords([], for: b.path)
        plan.setWorkbook(.init(sheet: "Nyquist图", range: " a3:x63 ", columnLetters: true), for: b.path)
        let submitted = plan.begin()
        check(submitted.count == 2 && plan.hasAttempted, "explicit commit starts all pending files")
        check(plan.begin().isEmpty, "repeated commit while importing cannot resubmit")
        let args = plan.arguments(for: submitted)
        let files = args["files"] as? [[String: Any]] ?? []
        check(args["project_id"] as? String == "project-b", "request carries explicit reviewed project")
        check(files[0]["record_ids"] as? [String] == ["record-b1", "record-b2"], "record IDs submitted in deterministic order")
        check((files[1]["record_ids"] as? [String])?.isEmpty == true, "deferred association submits explicit empty list")
        let workbook = files[1]["options"] as? [String: String]
        check(files[0]["options"] == nil && workbook == ["sheet": "Nyquist图", "cell_range": "A3:X63", "header_mode": "column_letters"], "only the selected workbook receives its explicit read settings")
        plan.remove(a.path)
        plan.setRecords(["unreviewed"], for: a.path)
        check(plan.items.count == 2 && plan.items[0].recordIDs == nil, "in-flight file cannot be removed or reassigned")
        plan.finish(["results": [
            ["index": 0, "path": a.path, "project_id": "project-b", "status": "imported", "dataset_id": "dataset-a", "linked_record_ids": ["record-b1", "record-b2"]],
            ["index": 1, "path": b.path, "project_id": "project-b", "status": "error", "error": "Synthetic parse failure"]
        ]], submitted: submitted)
        check(plan.completed.count == 1 && plan.failedCount == 1, "partial success remains distinct from all-success and all-failure")
        check(plan.items[1].error == "Synthetic parse failure", "file-specific failure remains inspectable")
        plan.defaultRecordIDs = ["new-default"]
        plan.applyDefaultToPending()
        check(plan.records(for: plan.items[0]) == ["record-b1", "record-b2"], "completed assignment summary stays frozen")
        plan.changeProject("wrong-project")
        check(plan.projectID == "project-b", "project stays fixed after a commit")
        let retry = plan.begin()
        check(retry.count == 1 && retry[0].id == b.path, "retry never resubmits completed file")
        check((retry[0].workbook.options as? [String: String]) == workbook, "retry retains the workbook selection")
        plan.finish(["results": [["index": 0, "path": b.path, "project_id": "project-b", "status": "reused", "dataset_id": "dataset-b", "linked_record_ids": ["new-default"]]]], submitted: retry)
        check(plan.pending.isEmpty && plan.completed.count == 2, "successful retry completes only outstanding file")
        check(plan.summary == "新增 1 · 复用 1 · 未完成 0", "outcome summary distinguishes archive reuse")
        check(plan.begin().isEmpty, "completed queue cannot import again")
        plan.remove(a.path)
        check(plan.completed.count == 2, "successful rows cannot be removed from outcome ledger")

        var interrupted = DatabaseImportPlan(projectID: "project-a", urls: [a, b])
        let interruptedSubmit = interrupted.begin()
        interrupted.interrupted("Synthetic disconnect", submitted: interruptedSubmit)
        check(interrupted.uncertainCount == 2 && interrupted.failedCount == 0, "transport loss is uncertain rather than claiming failed rollback")
        check(interrupted.items.allSatisfy { $0.error.contains("复用") }, "uncertain retry explains deduplication")
        let resumed = interrupted.begin()
        interrupted.finish(["results": [["index": 0, "path": a.path, "project_id": "project-a", "status": "reused", "dataset_id": "existing", "linked_record_ids": []]]], submitted: resumed)
        check(interrupted.completed.count == 1 && interrupted.uncertainCount == 1, "missing result does not invent success")
        let wrongResult = interrupted.begin()
        interrupted.finish(["results": [["index": 0, "path": b.path, "project_id": "wrong", "status": "imported", "dataset_id": "wrong"]]], submitted: wrongResult)
        check(interrupted.uncertainCount == 1, "mismatched project result cannot confirm assignment")

        var missingLink = DatabaseImportPlan(projectID: "project-a", urls: [a])
        missingLink.defaultRecordIDs = ["required-link"]
        let linkSubmit = missingLink.begin()
        missingLink.finish(["results": [["index": 0, "path": a.path, "project_id": "project-a", "status": "imported", "dataset_id": "dataset-a", "linked_record_ids": []]]], submitted: linkSubmit)
        check(missingLink.uncertainCount == 1, "missing requested link cannot be reported as fully successful")
        let extraLinkSubmit = missingLink.begin()
        missingLink.finish(["results": [["index": 0, "path": a.path, "project_id": "project-a", "status": "reused", "dataset_id": "dataset-a", "linked_record_ids": ["required-link", "unexpected-link"]]]], submitted: extraLinkSubmit)
        check(missingLink.uncertainCount == 1, "unexpected returned association cannot confirm the reviewed assignment")
        var absentLinks = DatabaseImportPlan(projectID: "project-a", urls: [a])
        let absentSubmit = absentLinks.begin()
        absentLinks.finish(["results": [["index": 0, "path": a.path, "project_id": "project-a", "status": "imported", "dataset_id": "dataset-a"]]], submitted: absentSubmit)
        check(absentLinks.uncertainCount == 1, "missing association result is uncertain even for explicit empty selection")
        var noProject = DatabaseImportPlan(projectID: "", urls: [a])
        check(noProject.begin().isEmpty && !noProject.hasAttempted, "files may be queued before choosing required project")
        noProject.changeProject("chosen")
        check(noProject.items.count == 1 && noProject.begin().count == 1, "choosing project preserves initial queue")

        let record: [String: Any] = ["id": "r1", "payload": ["name": "合成腐蚀实验", "experimentDate": "2026-11-10", "structuredExperiment": ["sampleId": "SYN-17"]]]
        check(DatabaseImportPresentation.matches(record, query: "腐蚀 syn-17"), "record search combines title and sample words case-insensitively")
        check(DatabaseImportPresentation.matches(record, query: "2026-11"), "record search finds recorded date")
        check(!DatabaseImportPresentation.matches(record, query: "missing"), "record search has honest zero results")
        check(DatabaseImportPresentation.associationSummary([], records: [record]) == "暂不关联实验记录", "empty association is explicit and allowed")
        check(DatabaseImportPresentation.associationSummary(["r1"], records: [record]) == "合成腐蚀实验", "selection summary shows human-readable target")
        var automatic = DatabaseImportPlan(projectID:"project-a", urls:[a,b])
        automatic.setRecords([], for:b.standardizedFileURL.path)
        let autoSubmission = automatic.begin()
        let automaticFiles = automatic.arguments(for:autoSubmission)["files"] as? [[String:Any]]
        check(automaticFiles?[0]["link_mode"] as? String == "automatic" && automaticFiles?[1]["link_mode"] == nil, "default sample matching respects an explicit deferral")
        automatic.finish(["results":[["index":0,"path":a.path,"project_id":"project-a","status":"imported","dataset_id":"d","linked_record_ids":["r1"],"fieldMatch":["status":"linked","recordId":"r1"]]]],submitted:autoSubmission)
        check(automatic.completed.first?.completedRecordIDs == ["r1"], "verified automatic link enters completed results")
        print("\(checks) checks, \(failures) failures. Foundation-only; no GUI or user data accessed.")
        if failures > 0 { exit(1) }
    }
}
