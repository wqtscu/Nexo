import AppKit
import CoreText
import CryptoKit
import Foundation
import PDFKit

@main struct RuntimeCheck {
    struct Failure: LocalizedError { let errorDescription: String? }
    static func require(_ value: Bool, _ message: String) throws {
        if !value { throw Failure(errorDescription: message) }
    }

    static func makePDF(at url: URL, phrases: [String]) throws {
        var media = CGRect(x: 0, y: 0, width: 470, height: 600)
        guard let pdf = CGContext(url as CFURL, mediaBox: &media, nil) else { throw Failure(errorDescription: "PDF creation failed") }
        for text in phrases {
            pdf.beginPDFPage(nil)
            let line = NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: 15)])
            pdf.textPosition = CGPoint(x: 48, y: 480)
            CTLineDraw(CTLineCreateWithAttributedString(line), pdf)
            pdf.endPDFPage()
        }
        pdf.closePDF()
    }

    struct SavedRun {
        let chat, record, project, resource, receipt, inputSHA, reportSHA: String
        var target: [String: Any] { ["project_id": project, "resourceId": resource] }
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    @MainActor static func runAgent(_ bridge: CoreBridge, in data: URL) async throws -> SavedRun {
        let file = data.appendingPathComponent("probe-cycling.csv")
        let csv = """
        cell_id,cycle_index,segment_id,phase,step_closed,capacity_source,capacity_mAh,energy_Wh
        QA-73,1,1,charge,1,recorded,11,0.04
        QA-73,1,2,discharge,1,recorded,10,0.03
        QA-73,2,3,charge,1,recorded,8,0.03
        QA-73,2,4,discharge,1,recorded,7.3,0.02
        """
        let bytes = Data(csv.utf8)
        try bytes.write(to: file)
        let inputSHA = sha256(bytes)
        let staged = try StoreSelectedInputs.file(file, root: data, maxBytes: StoreSelectedInputs.dataBytes, forceCopy: true)
        defer { staged.release() }
        let catalog = try await bridge.call("marketList")
        guard let item = catalog.objects("items").first(where: { $0.string("id") == "nexo/cycling-report" }) else {
            throw Failure(errorDescription: "Missing bundled cycling Agent")
        }
        let ref = item.object("ref")
        _ = try await bridge.call("marketInstall", ["ref": ref])
        let chat = try await bridge.call("marketStart", ["ref": ref]).string("id")
        let result = try await bridge.call("marketRun", ["id": chat, "files": ["file": staged.url.path]], timeout: 90)
        guard let message = result.objects("messages").last, !message.object("marketResult").string("receipt").isEmpty else {
            throw Failure(errorDescription: "Bundled Agent run failed: " + (result.objects("messages").last?.string("text") ?? "missing result"))
        }
        let receipt = message.object("marketResult").string("receipt")
        let source = ["id": chat, "messageId": message.string("id")]
        let preview = try await bridge.call("marketResultPreview", source)
        let cycles = preview.object("preview").object("retention")
        let last = cycles.objects("rows").last ?? [:]
        try require(preview.string("origin") == "selected" && preview.object("inputs").object("file").string("sha256") == inputSHA,
                    "Preview refers to a different input")
        try require(cycles.int("count") == 2 && last.int("cycle_index") == 2 && last.double("retention_percent") == 73 &&
                    last["source_rows"] as? [Int] == [4,5], "Expected 73% retention from input rows 4 and 5")
        let saved = try await bridge.call("marketSaveResultToRecord", source.merging([
            "newProjectName": "Offline runtime verification", "newRecordName": "Synthetic cycling 73%"
        ]) { old, _ in old })
        guard let resource = (saved.object("record").object("payload")["agentResultIds"] as? [String])?.first else {
            throw Failure(errorDescription: "Agent result did not reach the new experiment")
        }
        let record = saved.object("savedRecord")
        let exported = try await bridge.call("marketReadResultExport", source.merging(["port": "report"]) { old, _ in old })
        guard let report = Data(base64Encoded: exported.string("base64")), let content = String(data: report, encoding: .utf8) else {
            throw Failure(errorDescription: "Missing exported cycling report")
        }
        let line = content.components(separatedBy: .newlines).first { $0.hasPrefix("QA-73,2,") } ?? ""
        let columns = line.split(separator: ",")
        try require(columns.count == 7 && Double(columns[4]) == 73 && columns[5] == "4 5", "CSV export disagrees with the preview")
        return SavedRun(chat: chat, record: record.string("id"), project: record.string("projectId"),
                        resource: resource, receipt: receipt, inputSHA: inputSHA, reportSHA: sha256(report))
    }

    @MainActor static func checkArchive(_ bridge: CoreBridge, _ run: SavedRun) async throws {
        let archive = try await bridge.call("researchReadResult", run.target)
        let workflow = archive.object("analysis").object("workflowRun")
        try require(workflow.string("receipt") == run.receipt && workflow.object("inputs").object("file").string("sha256") == run.inputSHA &&
                    workflow.object("outputs").object("retention").objects("rows").last?.double("retention_percent") == 73,
                    "Archived experiment lost its output or source")
        try require(archive["sourceAvailable"] as? Bool == true, "Source chat is missing after core restart")
        let pinned = try await bridge.call("sessionGet", ["id": run.chat]).objects("messages").first {
            $0.object("marketResult").string("receipt") == run.receipt
        }
        try require(pinned?.object("marketResult").object("savedRecord").string("id") == run.record, "Chat points to a different experiment")
        _ = try await bridge.call("clearMessages", ["id": run.chat])
        let retained = try await bridge.call("researchReadResult", run.target)
        try require(retained["sourceAvailable"] as? Bool == false, "Cleared source is still marked as available")
        var target = run.target
        target["port"] = "report"
        let output = try await bridge.call("marketReadArchivedExport", target)
        guard let bytes = Data(base64Encoded: output.string("base64")) else {throw Failure(errorDescription: "Archived export failed")}
        try require(sha256(bytes) == run.reportSHA, "Archived CSV differs from the original chat export")
    }

    @MainActor static func check() async throws -> [String: Any] {
        let args = CommandLine.arguments
        try require(args.count == 6, "Expected mode, version, build, original executable digest and bundle ID")
        let host = ProcessInfo.processInfo.operatingSystemVersion
        let sonoma = host.majorVersion == 14
        try require(sonoma || args[1] == "--rehearse", "The requested minimum-system check requires macOS 14")
        #if !arch(arm64)
        throw Failure(errorDescription: "The signed runtime requires Apple silicon")
        #endif
        let fm = FileManager.default
        let support = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        try require(support.path.contains("/Containers/studio.nexo.qa.minimum-system/Data/"), "Missing isolated App Sandbox")
        let data = support.appendingPathComponent("run-" + UUID().uuidString)
        try fm.createDirectory(at: data, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: data) }
        let root = Bundle.main.resourceURL!.appendingPathComponent("voltfigure-core")
        let bridge = try CoreBridge(root: root, dataRoot: data, startupTimeout: 35)
        defer { bridge.stop(waitForExit: true) }
        let bootstrap = try await bridge.call("bootstrap", ["summaries": true])
        try require(bootstrap.object("settings").string("networkMode") == "offline", "Unexpected networking mode at launch")
        let phrases = ["Cycling protocol at ambient temperature.", "Discharge capacity retention was 87 percent."]
        let pdf = data.appendingPathComponent("Two-page-fixture.pdf")
        try makePDF(at: pdf, phrases: phrases)
        let digest = sha256(try Data(contentsOf: pdf))
        guard let original = PDFDocument(url: pdf), original.pageCount == 2,
              let second = original.page(at: 1), let pageText = second.string else { throw Failure(errorDescription: "Native PDFKit reading failed") }
        let selectionRange = (pageText as NSString).range(of: phrases[1])
        try require(selectionRange.location != NSNotFound && second.selection(for: selectionRange)?.string == phrases[1], "Native PDFKit selection failed")
        let staged = try StoreSelectedInputs.file(pdf, root: data, maxBytes: StoreSelectedInputs.pdfBytes, durablePDF: true, forceCopy: true)
        defer { staged.release() }
        let collection = try await bridge.call("literatureProjectCreate", ["name": "Offline verification"]).object("project").string("id")
        let selection = ["path": staged.url.path, "sourceKey": pdf.path, "sourceLabel": pdf.lastPathComponent]
        let job = try await bridge.call("literatureImport", ["projectId": collection, "selectedInputs": [selection]]).string("jobId")
        var state: [String: Any] = [:]
        let deadline = Date().addingTimeInterval(60)
        repeat {
            state = try await bridge.call("literatureJob", ["jobId": job])
            if ["completed", "failed", "cancelled", "interrupted"].contains(state.string("status")) { break }
            try await Task.sleep(for: .milliseconds(200))
        } while Date() < deadline
        guard state.string("status") == "completed", let document = state.objects("items").first?.string("documentId"),
              !document.isEmpty else { throw Failure(errorDescription: "Packaged PDF indexing failed: " + state.string("status")) }
        let page: [String: Any] = ["projectId": collection, "documentId": document, "page": 2, "expectedSha256": digest]
        let indexed = try await bridge.call("literatureSource", page)
        try require(indexed.int("page") == 2 && indexed.string("pageText").contains(phrases[1]) && indexed.object("document").string("sha256") == digest, "Incorrect PDF page or fingerprint")
        let revision = indexed.string("indexRevision")
        try require(!revision.isEmpty, "Missing fixed revision")
        let agent = try await runAgent(bridge, in: data)
        bridge.stop(waitForExit: true)
        let reopened = try CoreBridge(root: root, dataRoot: data, startupTimeout: 35)
        defer { reopened.stop(waitForExit: true) }
        var pinned = page
        pinned["indexRevision"] = revision
        let restored = try await reopened.call("literatureSource", pinned)
        try require(restored.int("page") == 2 && restored.string("indexRevision") == revision && restored.string("pageText").contains(phrases[1]), "Fixed page failed after restart")
        try await checkArchive(reopened, agent)
        return ["agentCheck":["receipt":agent.receipt, "inputSHA256":agent.inputSHA, "exportSHA256":agent.reportSHA,
                              "retentionPercent":73, "sourceRows":[4,5], "recordId":agent.record],
                "systemVersion":"\(host.majorVersion).\(host.minorVersion).\(host.patchVersion)", "architecture":"arm64",
                "mode":args[1], "sonomaRuntimeVerified":sonoma, "sourceBundleVersion":args[2], "sourceBundleBuild":args[3],
                "sourceExecutableSHA256":args[4], "sourceBundleID":args[5], "candidateGUIExercised":false,
                "runtimeChecks":["App Sandbox", "offline bootstrap", "PDFKit two-page selection", "bundled worker indexing",
                                 "physical page plus SHA-256", "source and exact index revision after core restart",
                                 "bundled Agent selected-file run", "receipt-bound chat preview", "result written to new experiment",
                                 "source and archive after restart", "matching archived export after clearing source chat"]]
    }
    static func main() async {
        do {
            let result = try await check()
            let json = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys, .prettyPrinted])
            FileHandle.standardOutput.write(json + Data([10]))
        } catch {
            FileHandle.standardError.write(Data(("Verification failed: " + error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }
}
